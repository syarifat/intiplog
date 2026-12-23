'use strict';
const http = require('node:http');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, timingSafeEqual } = require('node:crypto');
const { sendMessage, createAlerts } = require('./notify.js');

const HISTORY = '200';
const MAX_STREAMS = 30;
const MAX_LINE = 64 * 1024;
const MAX_FAILURES = 10;
const BLOCK_MS = 5 * 60 * 1000;
const MAX_TRACKED = 10000;

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
};

function validateConfig(c) {
  const fail = (msg) => { throw new Error(`Config salah: ${msg}`); };
  if (!c || typeof c !== 'object') fail('isinya harus objek JSON');
  if (typeof c.host !== 'string' || !c.host) fail('"host" wajib diisi, misalnya "127.0.0.1"');
  if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) fail('"port" harus angka 1 sampai 65535');
  if (typeof c.username !== 'string' || !c.username || c.username.includes(':')) fail('"username" wajib diisi dan tidak boleh memakai titik dua');
  if (typeof c.password !== 'string' || c.password.length < 12) fail('"password" minimal 12 karakter');
  if (!Array.isArray(c.sources) || !c.sources.length) fail('"sources" minimal berisi satu sumber log');
  if (c.telegram !== undefined) {
    if (!/^\d+:[\w-]+$/.test(c.telegram?.token)) fail('"telegram.token" bukan token bot yang benar');
    if (!/^(-?\d+|@\w+)$/.test(c.telegram.chat_id)) fail('"telegram.chat_id" harus angka atau @namachannel');
  }
  const names = new Set();
  for (const s of c.sources) {
    if (!s || typeof s.name !== 'string' || !s.name) fail('setiap sumber wajib punya "name"');
    if (names.has(s.name)) fail(`nama sumber "${s.name}" dipakai dua kali`);
    names.add(s.name);
    const unit = typeof s.unit === 'string' && s.unit !== '';
    const file = typeof s.file === 'string' && path.isAbsolute(s.file);
    if (s.notify !== undefined && typeof s.notify !== 'boolean') fail(`"notify" di sumber "${s.name}" harus true atau false`);
    if (s.notify && !c.telegram) fail(`sumber "${s.name}" memakai "notify", tapi "telegram" belum diatur`);
    if (unit === file) fail(`sumber "${s.name}" harus punya salah satu: "unit", atau "file" dengan path lengkap`);
  }
  return c;
}

const loadConfig = (file) => validateConfig(JSON.parse(fs.readFileSync(file, 'utf8')));

function command(source, history = HISTORY) {
  if (source.file) return ['tail', ['-n', history, '-F', '--', source.file]];
  const args = ['-f', '-n', history, '-o', 'json', '--output-fields=MESSAGE,PRIORITY,SYSLOG_IDENTIFIER'];
  if (source.unit !== '*') args.push(`--unit=${source.unit}`);
  return ['journalctl', args];
}

function guessLevel(text) {
  if (/\b(error|err|fatal|panic|critical|crit|emerg|alert|failed|exception)\b/i.test(text)) return 'error';
  if (/\b(warning|warn)\b/i.test(text)) return 'warn';
  return '';
}

const clean = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function parseFileLine(line) {
  const text = clean(line);
  return { text, level: guessLevel(text) };
}

function parseJournalLine(line) {
  let e;
  try { e = JSON.parse(line); } catch { return parseFileLine(line); }
  // journald mengirim pesan non-UTF-8 sebagai array byte, dan null bila terlalu besar.
  const raw = Array.isArray(e.MESSAGE) ? Buffer.from(e.MESSAGE).toString() : e.MESSAGE;
  const text = clean(String(raw ?? '(pesan terlalu besar untuk ditampilkan)'));
  const priority = Number(e.PRIORITY ?? 6);
  const level = priority <= 3 ? 'error' : priority === 4 ? 'warn' : guessLevel(text);
  return { time: Math.floor(Number(e.__REALTIME_TIMESTAMP) / 1000), app: e.SYSLOG_IDENTIFIER, text, level };
}

// Mengikuti satu sumber log. Dipakai oleh web dan CLI.
function follow(source, { onLines, onNotice, onEnd, history }) {
  const [cmd, args] = command(source, history);
  const parse = source.file ? parseFileLine : parseJournalLine;
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });

  let rest = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    if (rest.length > MAX_LINE) { lines.push(rest); rest = ''; }
    if (lines.length) onLines(lines.map(parse));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => onNotice(text.trim()));
  child.on('error', (err) => onNotice(`${cmd} tidak bisa dijalankan: ${err.message}`));
  child.on('close', onEnd);
  return child;
}

function stream(source, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');

  const child = follow(source, {
    onLines: (items) => {
      if (res.write(`data: ${JSON.stringify(items)}\n\n`)) return;
      child.stdout.pause();
      res.once('drain', () => child.stdout.resume());
    },
    onNotice: (text) => res.write(`event: notice\ndata: ${JSON.stringify(text)}\n\n`),
    onEnd: () => res.end(),
  });

  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => { clearInterval(ping); child.kill(); });
}

// Alamat pengunjung untuk membatasi percobaan login.
function clientKey(req) {
  const plain = (ip = '') => ip.trim().replace(/^::ffff:/i, '');
  let ip = plain(req.socket.remoteAddress);
  // Header ini bisa dipalsukan, jadi hanya dipercaya dari proxy di server yang sama,
  // dan hanya isi terakhir, yaitu yang ditambahkan proxy itu.
  if (ip === '::1' || ip.startsWith('127.')) {
    const forwarded = plain((req.headers['x-forwarded-for'] || '').split(',').pop());
    if (net.isIP(forwarded)) ip = forwarded;
  }
  if (!net.isIPv6(ip)) return ip;
  // Satu pelanggan IPv6 biasanya memegang satu blok /64 penuh.
  const [head, tail] = ip.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return `${groups.slice(0, 4).join(':')}::/64`;
}

function createServer(config) {
  validateConfig(config);
  const hash = (s) => createHash('sha256').update(s).digest();
  const expected = hash(`${config.username}:${config.password}`);
  const authorized = (header = '') => {
    const [scheme, value = ''] = header.split(' ');
    const given = hash(Buffer.from(value, 'base64').toString());
    return timingSafeEqual(given, expected) && scheme.toLowerCase() === 'basic';
  };
  let streams = 0;
  const failures = new Map();
  const isBlocked = (key) => {
    const entry = failures.get(key);
    return Boolean(entry) && entry.count >= MAX_FAILURES && entry.until > Date.now();
  };
  const recordFailure = (key) => {
    const old = failures.get(key);
    const count = old && old.until > Date.now() ? old.count + 1 : 1;
    failures.delete(key);
    if (failures.size >= MAX_TRACKED) failures.delete(failures.keys().next().value);
    failures.set(key, { count, until: Date.now() + BLOCK_MS });
    if (count === MAX_FAILURES) console.error(`Login dari ${key} ditahan 5 menit setelah ${count} kali salah.`);
  };

  return http.createServer((req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const send = (status, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(body);
    };

    const key = clientKey(req);
    // Password yang benar pun ditolak selama ditahan, supaya tebakan tidak bisa diteruskan.
    if (isBlocked(key)) {
      res.setHeader('Retry-After', BLOCK_MS / 1000);
      return send(429, 'Terlalu banyak percobaan login yang salah. Coba lagi dalam 5 menit.');
    }
    if (!authorized(req.headers.authorization)) {
      // Browser selalu mencoba tanpa password dulu, itu tidak dihitung.
      if (req.headers.authorization) recordFailure(key);
      res.setHeader('WWW-Authenticate', 'Basic realm="intiplog", charset="UTF-8"');
      return send(401, 'Login dulu untuk melihat log.');
    }
    if (req.method !== 'GET') return send(405, 'Hanya GET yang didukung.');

    const [pathname, query] = req.url.split('?');
    if (Object.hasOwn(STATIC, pathname)) {
      const [file, type] = STATIC[pathname];
      return send(200, fs.readFileSync(path.join(__dirname, 'public', file)), type);
    }
    if (pathname === '/api/sources') {
      const list = config.sources.map((s) => ({ name: s.name, detail: s.file || (s.unit === '*' ? 'semua journal' : s.unit) }));
      return send(200, JSON.stringify(list), 'application/json');
    }
    if (pathname === '/api/stream') {
      const name = new URLSearchParams(query).get('source');
      const source = config.sources.find((s) => s.name === name);
      if (!source) return send(404, 'Sumber log tidak terdaftar di config.');
      if (streams >= MAX_STREAMS) return send(503, 'Terlalu banyak log yang sedang dibuka.');
      streams++;
      res.on('close', () => streams--);
      return stream(source, res);
    }
    send(404, 'Halaman tidak ditemukan.');
  });
}

function watchErrors(source, add) {
  follow(source, {
    history: '0',
    onLines: (items) => {
      for (const { level, app, text } of items) {
        // Log intiplog sendiri dilewati supaya notifikasi yang gagal tidak memicu notifikasi baru.
        if (level === 'error' && app !== 'intiplog') add(app ? `${app}: ${text}` : text);
      }
    },
    onNotice: () => {},
    onEnd: () => setTimeout(watchErrors, 5000, source, add),
  });
}

if (require.main === module) {
  const file = process.argv[2] || path.join(__dirname, 'config.json');
  try {
    const config = loadConfig(file);
    createServer(config)
      .on('error', (err) => { console.error(`Gagal membuka port: ${err.message}`); process.exit(1); })
      .listen(config.port, config.host, () => console.log(`intiplog jalan di http://${config.host}:${config.port}`));
    for (const source of config.sources.filter((s) => s.notify)) {
      watchErrors(source, createAlerts(source.name, (text) => sendMessage(config.telegram, text)));
    }
  } catch (err) {
    console.error(`${file}: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { createServer, validateConfig, loadConfig, follow, command, parseFileLine, parseJournalLine };
