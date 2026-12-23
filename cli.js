'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { loadConfig, validateConfig, follow } = require('./server.js');

const INSTALLED = '/etc/intiplog/config.json';
const CONFIG = process.env.INTIPLOG_CONFIG || INSTALLED;
const MAX_WAITING = 5000;
const HELP = `Lihat log realtime di terminal.

  intiplog              pilih sumber log dari daftar
  intiplog <sumber>     langsung buka, pakai nomor atau nama
  intiplog --help       tampilkan bantuan ini
  intiplog --version    tampilkan nomor versi

Atur sumber log:
  intiplog add <nama> <file atau service>
  intiplog remove <nama>

Tombol saat log terbuka:
  1-9  pindah sumber      /  filter      p  jeda atau lanjut
  c    bersihkan layar    q  keluar

Contoh:
  sudo intiplog 2
  sudo intiplog "Nginx error" | grep timeout
  sudo intiplog add "Nginx error" /var/log/nginx/error.log
  sudo intiplog add Nginx nginx
  sudo intiplog remove Nginx`;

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
let waiting = [];
let typing = null; // isi kolom filter saat sedang diketik

function sourceList() {
  return sources.map((s, i) => `  ${i + 1}  ${safe(s.name)}  ${dim(safe(s.file || (s.unit === '*' ? 'semua journal' : s.unit)))}`).join('\n');
}

function findSource(wanted) {
  return sources.find((s) => s.name.toLowerCase() === wanted.toLowerCase()) || (/^\d+$/.test(wanted) && sources[wanted - 1]);
}

function checkTarget(target) {
  if (!target.startsWith('/')) {
    if (target.includes('*')) return;
    if (spawnSync('systemctl', ['cat', '--', target]).status !== 0) fail(`Service "${safe(target)}" tidak ada. Untuk file, tulis path lengkapnya, diawali garis miring.`);
    return;
  }
  if (/^\/(var\/)?tmp\//.test(target)) fail('File di /tmp tidak terlihat oleh service intiplog. Pindahkan ke /var/log.');
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile()) fail(`File tidak ditemukan: ${safe(target)}`);
  if (spawnSync('runuser', ['-u', 'intiplog', '--', 'test', '-r', target]).status !== 0) {
    fail(`User intiplog tidak punya izin membaca ${safe(target)}.\nCara memperbaikinya ada di README, bagian "Kalau ada masalah".`);
  }
}

function saveSources(next) {
  const config = { ...loadConfig(CONFIG), sources: next };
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

function editSources([action, name, target]) {
  if (CONFIG === INSTALLED && process.getuid() !== 0) fail(`Mengubah sumber log butuh sudo: sudo intiplog ${action} ...`);
  const existing = findSource(name);
  if (action === 'remove') {
    if (!existing) fail(`Sumber "${safe(name)}" tidak ada. Pilihannya:\n${sourceList()}`);
    saveSources(sources.filter((s) => s !== existing));
    return print(`Sumber "${safe(existing.name)}" dihapus dari daftar. Log aslinya tidak disentuh.`);
  }
  if (sources.some((s) => s.name.toLowerCase() === name.toLowerCase())) fail(`Nama "${safe(name)}" sudah dipakai.`);
  if (CONFIG === INSTALLED) checkTarget(target);
  saveSources([...sources, target.startsWith('/') ? { name, file: target } : { name, unit: target }]);
  print(`Sumber "${safe(name)}" ditambahkan. Muat ulang halaman web, atau buka dengan: sudo intiplog ${sources.length + 1}`);
}

function show({ time, app, text, level }) {
  const clock = time ? new Date(time).toLocaleTimeString('en-GB') : '';
  const name = app ? `${safe(app)}:` : '';
  const body = safe(text);
  if (![clock, level, name, body].filter(Boolean).join(' ').toLowerCase().includes(filter.toLowerCase())) return;
  const mark = level === 'error' ? red('●') : level === 'warn' ? yellow('◆') : ' ';
  const paint = level === 'error' ? red : level === 'warn' ? yellow : (t) => t;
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
    print(`\n${color('1', safe(source.name))}${filter ? `, filter: ${yellow(filter)}` : ''}`);
    print(dim('1-9 pindah   / filter   p jeda   c bersihkan   q keluar'));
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
  } else if (key === 'p') {
    paused = !paused;
    print(dim(paused ? 'Dijeda. Tekan p untuk lanjut.' : `Lanjut, ${waiting.length} baris baru.`));
    flush();
  } else if (key === 'c') {
    process.stdout.write('\x1b[H\x1b[2J\x1b[3J');
  }
}

const args = process.argv.slice(2);
if (args[0] === '--version' || args[0] === '-v') {
  print(`intiplog ${require('./package.json').version}`);
  process.exit(0);
}
if (args.includes('--help') || args.includes('-h')) {
  print(HELP);
  process.exit(0);
}
const usage = { add: 'intiplog add <nama> <file atau service>', remove: 'intiplog remove <nama>' }[args[0]];
if (usage && args.length !== usage.split(' <').length) fail(`Cara pakai: sudo ${usage}\nNama yang memakai spasi harus diapit tanda kutip.`);
if (!usage && args.length > 1) fail('Tulis satu sumber saja. Nama yang memakai spasi harus diapit tanda kutip.');

try {
  ({ sources } = loadConfig(CONFIG));
} catch (err) {
  if (err.code === 'EACCES') fail('Tidak ada izin membaca config. Jalankan: sudo intiplog');
  if (err.code === 'ENOENT') fail(`Config tidak ditemukan: ${CONFIG}`);
  fail(`${CONFIG}: ${err.message}`);
}

if (usage) {
  editSources(args);
  process.exit(0);
}

process.stdout.on('error', () => process.exit(0)); // misalnya: intiplog 1 | head
process.on('exit', () => {
  if (child) child.kill();
  if (interactive) process.stdin.setRawMode(false);
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));

const [wanted] = args;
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
