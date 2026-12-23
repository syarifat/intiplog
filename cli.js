'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const readline = require('node:readline/promises');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { telegram, sendMessage } = require('./notify.js');
const { loadConfig, validateConfig } = require('./server.js');
const { follow, search, LEVELS, RANGES } = require('./logs.js');

const INSTALLED = '/etc/intiplog/config.json';
const CONFIG = process.env.INTIPLOG_CONFIG || INSTALLED;
const MAX_WAITING = 5000;
const HELP = `Lihat log realtime di terminal.

  intiplog              pilih sumber log dari daftar
  intiplog <sumber>     langsung buka, pakai nomor atau nama
  intiplog --help       tampilkan bantuan ini
  intiplog --version    tampilkan nomor versi
  intiplog status       cek service, sumber log, dan Telegram

Tambahkan --error atau --warning untuk menampilkan level itu ke atas saja.

Cari log lama:
  intiplog search <nama> <kata> [1h|24h|7d|all]

Atur sumber log:
  intiplog add <nama> <file atau service>
  intiplog remove <nama>

Notifikasi error ke Telegram:
  intiplog telegram             sambungkan bot
  intiplog notify <nama> on     nyalakan untuk satu sumber, off untuk mematikan

Atur web:
  intiplog password             ganti password
  intiplog lan <on atau off>    buka atau tutup akses dari jaringan lokal

Tombol saat log terbuka:
  1-9  pindah sumber      /  filter      p  jeda atau lanjut
  c    bersihkan layar    e  pilih level  q  keluar

Contoh:
  sudo intiplog 2
  sudo intiplog "Nginx error" | grep timeout
  sudo intiplog search SSH "Failed password" 7d
  sudo intiplog add "Nginx error" /var/log/nginx/error.log
  sudo intiplog add Nginx nginx
  sudo intiplog remove Nginx
  sudo intiplog notify "Nginx error" on`;

const interactive = process.stdin.isTTY && process.stdout.isTTY;
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const color = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const red = (t) => color('91', t);
const yellow = (t) => color('93', t);
const dim = (t) => color('90', t);
// Isi log tidak boleh bisa mengendalikan terminal.
const safe = (text) => String(text).replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f]/g, '');
const print = (text) => process.stdout.write(`${text}\n`);

function fail(message) {
  console.error(message);
  process.exit(1);
}

let sources;
let current = null;
let child = null;
let filter = '';
let paused = false;
let withDate = false;
let level = 'all';
const LEVEL_LABELS = { all: 'semua level', warn: 'error dan warning', error: 'error saja' };
let waiting = [];
let typing = null; // isi kolom filter saat sedang diketik

function sourceList() {
  return sources.map((s, i) => `  ${i + 1}  ${safe(s.name)}  ${dim(safe(s.file || (s.unit === '*' ? 'semua journal' : s.unit)))}${s.notify ? dim('  notifikasi aktif') : ''}`).join('\n');
}

function findSource(wanted) {
  return sources.find((s) => s.name.toLowerCase() === wanted.toLowerCase()) || (/^\d+$/.test(wanted) && sources[wanted - 1]);
}

// Alasan sebuah sumber tidak bisa dibaca service, atau null kalau aman.
function sourceProblem({ unit, file }) {
  if (unit) {
    if (unit.includes('*') || spawnSync('systemctl', ['cat', '--', unit]).status === 0) return null;
    return `Service "${safe(unit)}" tidak ada. Untuk file, tulis path lengkapnya, diawali garis miring.`;
  }
  if (/^\/(var\/)?tmp\//.test(file)) return 'File di /tmp tidak terlihat oleh service intiplog. Pindahkan ke /var/log.';
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return `File tidak ditemukan: ${safe(file)}`;
  if (spawnSync('runuser', ['-u', 'intiplog', '--', 'test', '-r', file]).status !== 0) {
    return `User intiplog tidak punya izin membaca ${safe(file)}.\nCara memperbaikinya ada di README, bagian "Kalau ada masalah".`;
  }
  return null;
}

function saveConfig(changes) {
  const config = { ...loadConfig(CONFIG), ...changes };
  try { validateConfig(config); } catch (err) { fail(err.message); }
  // Tulis ke file sementara dulu, supaya config tidak rusak kalau prosesnya terputus.
  const { mode, uid, gid } = fs.statSync(CONFIG);
  const temp = `${CONFIG}.baru`;
  fs.rmSync(temp, { force: true });
  fs.writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.chownSync(temp, uid, gid);
  fs.chmodSync(temp, mode);
  fs.renameSync(temp, CONFIG);
  if (CONFIG === INSTALLED && spawnSync('systemctl', ['try-restart', 'intiplog']).status !== 0) {
    fail('Config tersimpan, tapi service gagal di-restart. Lihat: sudo journalctl -u intiplog -n 20');
  }
}

async function searchOld([, name, word, range]) {
  const source = findSource(name);
  if (!source) fail(`Sumber "${safe(name)}" tidak ada. Pilihannya:\n${sourceList()}`);
  if (range && !Object.hasOwn(RANGES, range)) fail(`Rentang waktu tidak dikenal. Pilihannya: ${Object.keys(RANGES).join(', ')}`);
  if (range && source.file) fail('Rentang waktu hanya berlaku untuk log systemd. Untuk file, semua isinya dicari, termasuk hasil rotasi.');
  const { items, notes } = await search(source, { word, level, range: range || '24h' });
  withDate = true;
  items.forEach(show);
  for (const note of notes) console.error(dim(safe(note)));
  if (items.length) return;
  console.error(source.file ? 'Tidak ada yang cocok.' : `Tidak ada yang cocok dalam rentang ${range || '24h'}.`);
  process.exitCode = 1;
}

function setNotify(existing, value) {
  if (!['on', 'off'].includes(value)) fail('Tulis on atau off di belakang nama sumber.');
  if (value === 'on' && !loadConfig(CONFIG).telegram) fail('Telegram belum disambungkan. Jalankan dulu: sudo intiplog telegram');
  saveConfig({ sources: sources.map((s) => (s === existing ? { ...s, notify: value === 'on' } : s)) });
  print(value === 'on' ? `Error baru di "${safe(existing.name)}" akan dikirim ke Telegram.` : `Notifikasi "${safe(existing.name)}" dimatikan.`);
}

async function setupTelegram() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('close', () => process.exit(1)); // Ctrl+C atau Ctrl+D
  print('Buat bot lewat @BotFather di Telegram, lalu salin token yang diberikannya.\n');
  const token = (await rl.question('Token bot: ')).trim();
  if (!/^\d+:[\w-]+$/.test(token)) fail('Bentuk token salah. Contohnya: 123456:ABC-def');
  const bot = await telegram(token, 'getMe');

  print(`\nBot ditemukan: @${safe(bot.username)}. Kirim pesan apa saja ke bot itu dari akun atau grup yang mau menerima notifikasi.`);
  let chat_id = (await rl.question('Tekan Enter kalau sudah, atau ketik chat ID kalau sudah tahu: ')).trim();
  if (!chat_id) {
    const updates = await telegram(token, 'getUpdates');
    const chat = updates.map((u) => (u.message || u.channel_post || u.my_chat_member)?.chat).filter(Boolean).pop();
    if (!chat) fail('Belum ada pesan yang masuk ke bot. Kirim pesan dulu, lalu ulangi perintah ini.');
    const name = safe(chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' '));
    const answer = await rl.question(`Kirim notifikasi ke "${name}"${chat.username ? ` (@${safe(chat.username)})` : ''}? [y/t] `);
    if (answer.trim().toLowerCase() !== 'y') fail('Dibatalkan, tidak ada yang diubah.');
    chat_id = String(chat.id);
  }
  await sendMessage({ token, chat_id }, `intiplog di server ${os.hostname()} sudah tersambung.`);
  saveConfig({ telegram: { token, chat_id } });
  print(`\nTersambung, pesan percobaan sudah dikirim. Sekarang pilih sumber yang mau dipantau:\n${sourceList()}\n\nContoh: sudo intiplog notify "${safe(sources[0].name)}" on`);
}

const isLocal = (host) => ['127.0.0.1', '::1', 'localhost'].includes(host);

function webAddresses({ host, port }) {
  if (host !== '0.0.0.0' && host !== '::') return [`http://${host.includes(':') ? `[${host}]` : host}:${port}`];
  return Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${port}`);
}

// Tanpa password pun server yang sehat pasti menjawab 401, atau 429 kalau alamat ini sedang ditahan.
function webAnswers({ host, port }) {
  const target = { '0.0.0.0': '127.0.0.1', '::': '::1' }[host] || host;
  return new Promise((resolve) => {
    const req = http.get({ host: target, port, timeout: 3000 }, (res) => { res.resume(); resolve([401, 429].includes(res.statusCode)); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

async function showStatus() {
  const config = loadConfig(CONFIG);
  const report = (ok, label, detail) => {
    if (!ok) process.exitCode = 1;
    print(`  ${ok ? color('92', 'ok   ') : red('gagal')}  ${label}${detail ? `  ${dim(detail)}` : ''}`);
  };
  print(`${color('1', `intiplog ${require('./package.json').version}`)}\n`);
  const active = spawnSync('systemctl', ['is-active', '--quiet', 'intiplog']).status === 0;
  report(active, 'Service', active ? '' : 'lihat: sudo journalctl -u intiplog -n 20');
  report(await webAnswers(config), 'Web', `${webAddresses(config).join(', ')}${isLocal(config.host) ? ' (hanya dari server ini)' : ''}`);

  print('\nSumber log');
  for (const source of sources) {
    const problem = sourceProblem(source);
    report(!problem, safe(source.name), problem ? problem.split('\n')[0] : source.notify ? 'notifikasi aktif' : '');
  }

  print('\nTelegram');
  if (!config.telegram) return print(dim('  belum disambungkan'));
  try {
    report(true, `@${safe((await telegram(config.telegram.token, 'getMe')).username)}`);
  } catch (err) {
    report(false, 'Bot', err.message);
  }
}

async function setPassword() {
  // terminal: false supaya stty yang mengatur tampil atau tidaknya ketikan.
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const echo = (state) => spawnSync('stty', [state], { stdio: ['inherit', 'ignore', 'ignore'] });
  process.on('exit', () => echo('echo'));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));
  rl.on('close', () => process.exit(1));
  echo('-echo');
  const typed = await rl.question('Password baru, minimal 12 karakter (kosongkan untuk dibuatkan acak): ');
  print('');
  if (typed && typed.length < 12) fail('Password minimal 12 karakter. Tidak ada yang diubah.');
  if (typed && typed !== await rl.question('Ketik sekali lagi: ')) fail('\nPassword tidak sama. Tidak ada yang diubah.');
  const password = typed || randomBytes(15).toString('base64url');
  saveConfig({ password });
  print(`\nPassword untuk user "${safe(loadConfig(CONFIG).username)}" sudah diganti.${typed ? '' : ` Password baru: ${password}`}`);
}

function setLan(value) {
  if (!['on', 'off'].includes(value)) fail('Tulis: sudo intiplog lan on, atau: sudo intiplog lan off');
  saveConfig({ host: value === 'on' ? '0.0.0.0' : '127.0.0.1' });
  const addresses = webAddresses(loadConfig(CONFIG)).join(', ');
  if (value === 'off') return print(`Web sekarang hanya bisa dibuka dari server ini: ${addresses}`);
  print(`Web sekarang bisa dibuka dari jaringan: ${addresses}\nTanpa HTTPS, password dan isi log tidak terenkripsi. Pakai hanya di jaringan yang kamu percaya.`);
}

function editSources([action, name, target]) {
  const existing = findSource(name);
  if (action !== 'add' && !existing) fail(`Sumber "${safe(name)}" tidak ada. Pilihannya:\n${sourceList()}`);
  if (action === 'notify') return setNotify(existing, target);
  if (action === 'remove') {
    saveConfig({ sources: sources.filter((s) => s !== existing) });
    return print(`Sumber "${safe(existing.name)}" dihapus dari daftar. Log aslinya tidak disentuh.`);
  }
  if (sources.some((s) => s.name.toLowerCase() === name.toLowerCase())) fail(`Nama "${safe(name)}" sudah dipakai.`);
  const source = target.startsWith('/') ? { name, file: target } : { name, unit: target };
  const problem = CONFIG === INSTALLED && sourceProblem(source);
  if (problem) fail(problem);
  saveConfig({ sources: [...sources, source] });
  print(`Sumber "${safe(name)}" ditambahkan. Muat ulang halaman web, atau buka dengan: sudo intiplog ${sources.length + 1}`);
}

function show({ time, app, text, level: own }) {
  if (!LEVELS[level].includes(own)) return;
  const clock = time ? new Date(time).toLocaleString('sv-SE').slice(withDate ? 0 : 11) : '';
  const name = app ? `${safe(app)}:` : '';
  const body = safe(text);
  if (![clock, own, name, body].filter(Boolean).join(' ').toLowerCase().includes(filter.toLowerCase())) return;
  const mark = own === 'error' ? red('●') : own === 'warn' ? yellow('◆') : ' ';
  const paint = own === 'error' ? red : own === 'warn' ? yellow : (t) => t;
  print([interactive && mark, clock && dim(clock), name && dim(name), paint(body)].filter(Boolean).join(' '));
}

function flush() {
  if (paused || typing !== null) return;
  waiting.forEach(show);
  waiting = [];
}

function open(source) {
  if (child) child.kill();
  current = source;
  waiting = [];
  paused = false;
  if (interactive) {
    print(`\n${color('1', safe(source.name))}${level === 'all' ? '' : `, ${yellow(LEVEL_LABELS[level])}`}${filter ? `, filter: ${yellow(filter)}` : ''}`);
    print(dim('1-9 pindah   / filter   e level   p jeda   c bersihkan   q keluar'));
  }
  const mine = follow(source, {
    onLines: (items) => {
      if (child !== mine) return;
      waiting = waiting.concat(items).slice(-MAX_WAITING);
      flush();
    },
    onNotice: (text) => { if (child === mine) console.error(dim(text.split('\n').map(safe).join('\n'))); },
    onEnd: () => { if (child === mine) fail('Pembacaan log berhenti.'); },
  });
  child = mine;
}

function typeFilter(input) {
  for (const char of input) {
    if (char === '\r' || char === '\n') {
      filter = typing;
      typing = null;
      print('');
      return open(current); // riwayat dibaca ulang supaya ikut tersaring
    }
    if (char === '\x7f' || char === '\b') typing = typing.slice(0, -1);
    else typing += safe(char);
  }
  process.stdout.write(`\r\x1b[Kfilter> ${typing}`);
}

function onKey(input) {
  if (input === '\x03' || input === '\x04') return process.exit(0);
  if (input === '\x1b' && typing !== null) {
    typing = null;
    process.stdout.write('\r\x1b[K');
    return flush();
  }
  if (input.startsWith('\x1b')) return; // tombol panah dan sejenisnya
  if (typing !== null) return typeFilter(input);

  const key = input.toLowerCase();
  if (key === 'q') return process.exit(0);
  if (/^[1-9]$/.test(key) && sources[key - 1]) return open(sources[key - 1]);
  if (!current) return;
  if (key === '/') {
    typing = '';
    typeFilter('');
  } else if (key === 'e') {
    level = { all: 'warn', warn: 'error', error: 'all' }[level];
    open(current);
  } else if (key === 'p') {
    paused = !paused;
    print(dim(paused ? 'Dijeda. Tekan p untuk lanjut.' : `Lanjut, ${waiting.length} baris baru.`));
    flush();
  } else if (key === 'c') {
    process.stdout.write('\x1b[H\x1b[2J\x1b[3J');
  }
}

const args = process.argv.slice(2).filter((arg) => {
  if (arg === '--error') level = 'error';
  else if (arg === '--warning') level = 'warn';
  else return true;
  return false;
});
if (args[0] === '--version' || args[0] === '-v') {
  print(`intiplog ${require('./package.json').version}`);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  print(HELP);
  process.exit(0);
}
const usage = {
  __proto__: null,
  search: 'intiplog search <nama> <kata> [1h|24h|7d|all]',
  add: 'intiplog add <nama> <file atau service>',
  remove: 'intiplog remove <nama>',
  notify: 'intiplog notify <nama> <on atau off>',
  telegram: 'intiplog telegram',
  status: 'intiplog status',
  password: 'intiplog password',
  lan: 'intiplog lan <on atau off>',
}[args[0]];
const needed = usage?.split(' <').length;
if (usage && args.length !== needed && !(usage.includes('[') && args.length === needed + 1)) fail(`Cara pakai: sudo ${usage}\nNama yang memakai spasi harus diapit tanda kutip.`);
if (!usage && args.length > 1) fail('Tulis satu sumber saja. Nama yang memakai spasi harus diapit tanda kutip.');

try {
  ({ sources } = loadConfig(CONFIG));
} catch (err) {
  if (err.code === 'EACCES') fail('Tidak ada izin membaca config. Jalankan: sudo intiplog');
  if (err.code === 'ENOENT') fail(`Config tidak ditemukan: ${CONFIG}`);
  fail(`${CONFIG}: ${err.message}`);
}

function view(wanted) {
  process.stdout.on('error', () => process.exit(0)); // misalnya: intiplog 1 | head
  process.on('exit', () => {
    if (child) child.kill();
    if (interactive) process.stdin.setRawMode(false);
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));

  const chosen = wanted && findSource(wanted);
  if (wanted && !chosen) fail(`Sumber "${safe(wanted)}" tidak ada. Pilihannya:\n${sourceList()}`);
  if (!chosen && !interactive) fail(`Tulis sumber yang mau dibuka, misalnya: intiplog 1\n${sourceList()}`);

  if (interactive) {
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', onKey);
  }
  if (chosen) open(chosen);
  else print(`${color('1', 'intiplog')}\n\n${sourceList()}\n\n${dim('Tekan nomor untuk membuka, q untuk keluar.')}`);
}

if (!usage) {
  view(args[0]);
} else if (args[0] === 'search') {
  process.stdout.on('error', () => process.exit(0)); // misalnya: intiplog search ... | head
  searchOld(args).catch((err) => fail(`Pencarian gagal: ${err.message}`));
} else {
  if (CONFIG === INSTALLED && process.getuid() !== 0) fail(`Mengubah config butuh sudo: sudo intiplog ${args[0]} ...`);
  if (args[0] === 'telegram') setupTelegram().then(() => process.exit(0), (err) => fail(`Gagal: ${err.message}`));
  else if (args[0] === 'status') showStatus().catch((err) => fail(`Gagal: ${err.message}`));
  else if (args[0] === 'password') setPassword().then(() => process.exit(0), (err) => fail(`Gagal: ${err.message}`));
  else if (args[0] === 'lan') setLan(args[1]);
  else editSources(args);
}
