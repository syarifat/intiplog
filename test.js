'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn, spawnSync } = require('node:child_process');
const { createAlerts } = require('./notify.js');
const { createServer, validateConfig } = require('./server.js');
const { command, parseFileLine, parseJournalLine, search } = require('./logs.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intiplog-'));
const file = path.join(dir, 'app.log');
fs.writeFileSync(file, 'baris lama\n');
const config = {
  host: '127.0.0.1', port: 7070, username: 'admin', password: 'password-untuk-test',
  sources: [{ name: 'App', file }],
};
const auth = { Authorization: `Basic ${Buffer.from('admin:password-untuk-test').toString('base64')}` };
const server = createServer(config);
let base;

test.before(() => new Promise((ok) => server.listen(0, '127.0.0.1', () => {
  base = `http://127.0.0.1:${server.address().port}`;
  ok();
})));
test.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true }); });

test('semua alamat butuh login', async () => {
  const wrong = { Authorization: `Basic ${Buffer.from('admin:salah').toString('base64')}` };
  for (const url of ['/', '/app.js', '/api/sources', '/api/stream?source=App']) {
    assert.equal((await fetch(base + url)).status, 401);
    assert.equal((await fetch(base + url, { headers: wrong })).status, 401);
  }
  assert.equal((await fetch(base, { headers: auth })).status, 200);
});

test('login yang salah berkali-kali ditahan per alamat', async () => {
  const limited = createServer(config);
  await new Promise((ok) => limited.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${limited.address().port}/api/sources`;
  const get = async (from, headers = {}) => (await fetch(url, { headers: { 'X-Forwarded-For': from, ...headers } })).status;
  const wrong = { Authorization: 'Basic c2FsYWg6c2FsYWg=' };

  for (let i = 0; i < 15; i++) assert.equal(await get('192.0.2.1'), 401); // tanpa password tidak dihitung
  assert.equal(await get('192.0.2.1', auth), 200);
  for (let i = 0; i < 10; i++) assert.equal(await get(`palsu-${i}, 192.0.2.1`, wrong), 401);
  assert.equal(await get('192.0.2.1', wrong), 429);
  assert.equal(await get('192.0.2.1', auth), 429);
  assert.equal(await get('192.0.2.2', auth), 200);

  for (let i = 0; i < 10; i++) await get(`2001:db8::${i + 1}`, wrong);
  assert.equal(await get('2001:db8:0:0:ffff::9', auth), 429);
  assert.equal(await get('2001:db8:0:1::1', auth), 200);
  limited.close();
  limited.closeAllConnections();
});

test('hanya sumber di config yang bisa dibuka', async () => {
  for (const url of ['/api/stream', '/api/stream?source=/etc/passwd', '/config.json', '/../config.json']) {
    assert.equal((await fetch(base + url, { headers: auth })).status, 404);
  }
});

test('mengirim baris lama, lalu baris baru secara realtime', async () => {
  const stop = new AbortController();
  const res = await fetch(`${base}/api/stream?source=App`, { headers: auth, signal: stop.signal });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let seen = '';
  const until = async (text) => {
    while (!seen.includes(text)) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'stream berhenti sebelum waktunya');
      seen += value;
    }
  };
  await until('baris lama');
  fs.appendFileSync(file, 'ERROR baris baru\n');
  await until('{"text":"ERROR baris baru","level":"error"}');
  stop.abort();
});

test('CLI menampilkan log dan membuang kode kontrol terminal', async () => {
  const conf = path.join(dir, 'config.json');
  const log = path.join(dir, 'cli.log');
  fs.writeFileSync(log, 'lama \x1b]0;judul palsu\x07\x1b[2Jselesai\n');
  fs.writeFileSync(conf, JSON.stringify({ ...config, sources: [{ name: 'Toko', file: log }] }));
  const env = { ...process.env, INTIPLOG_CONFIG: conf };
  const cli = path.join(__dirname, 'cli.js');

  const child = spawn(process.execPath, [cli, 'toko'], { env });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const until = async (text) => { while (!out.includes(text)) await new Promise((ok) => setTimeout(ok, 20)); };
  await until('selesai');
  assert.ok(!/[\x00-\x08\x0b-\x1f]/.test(out));
  fs.appendFileSync(log, 'baris baru\n');
  await until('baris baru');
  child.kill();

  const unknown = spawnSync(process.execPath, [cli, 'ngawur'], { env, encoding: 'utf8' });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Toko/);
});

test('CLI menambah dan menghapus sumber tanpa merusak config', () => {
  const conf = path.join(dir, 'edit.json');
  fs.writeFileSync(conf, JSON.stringify(config), { mode: 0o640 });
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args], { env: { ...process.env, INTIPLOG_CONFIG: conf }, encoding: 'utf8' });
  const saved = () => JSON.parse(fs.readFileSync(conf, 'utf8'));

  assert.equal(run('add', 'Nginx error', '/var/log/nginx/error.log').status, 0);
  assert.equal(run('add', 'SSH', 'ssh*').status, 0);
  assert.deepEqual(saved(), { ...config, sources: [...config.sources, { name: 'Nginx error', file: '/var/log/nginx/error.log' }, { name: 'SSH', unit: 'ssh*' }] });
  assert.equal(fs.statSync(conf).mode & 0o777, 0o640);

  const before = fs.readFileSync(conf, 'utf8');
  for (const args of [['add', 'ssh', 'x'], ['add', 'Tanpa target'], ['add', 'a', 'b', 'c'], ['remove', 'ngawur'], ['remove']]) {
    assert.equal(run(...args).status, 1, args.join(' '));
  }
  assert.equal(fs.readFileSync(conf, 'utf8'), before);

  assert.equal(run('remove', 'ssh').status, 0);
  assert.equal(run('remove', '2').status, 0);
  assert.deepEqual(saved(), config);
  assert.match(run('remove', 'App').stderr, /minimal berisi satu/);

  assert.match(run('notify', 'App', 'on').stderr, /intiplog telegram/);
  const bot = { token: '123:abc', chat_id: '-100' };
  fs.writeFileSync(conf, JSON.stringify({ ...config, telegram: bot }));
  assert.equal(run('notify', 'app', 'on').status, 0);
  assert.deepEqual(saved(), { ...config, telegram: bot, sources: [{ ...config.sources[0], notify: true }] });
  assert.equal(run('notify', 'app', 'mungkin').status, 1);
  assert.equal(run('notify', 'app', 'off').status, 0);
  assert.equal(saved().sources[0].notify, false);
});

test('notifikasi dirangkum, diberi jeda, dan dikirim ulang kalau gagal', async () => {
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const sent = [];
  let broken = false;
  const send = async (text) => { if (broken) throw new Error('sengaja gagal'); sent.push(text); };
  const add = createAlerts('App', send, { collect: 20, interval: 200, retry: 50 });

  add('timeout setelah 10 ms');
  add('timeout setelah 25 ms');
  for (let i = 0; i < 7; i++) add(`jenis ${'x'.repeat(i + 1)}`);
  await wait(80);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^9 error di App/);
  assert.match(sent[0], /timeout setelah 10 ms\n\(2 kali\)/);
  assert.match(sent[0], /dan 3 error lainnya$/);

  broken = true;
  add('error saat jeda');
  await wait(50);
  assert.equal(sent.length, 1); // masih dalam jeda
  await wait(120);
  add('error saat jeda');
  await wait(20);
  broken = false;
  await wait(150);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /^2 error di App/);
});

test('mencari di file aktif dan hasil rotasinya, tanpa mengikuti symlink', async () => {
  const old = path.join(dir, 'lama');
  fs.mkdirSync(old);
  const at = (name, content, age) => {
    const target = path.join(old, name);
    fs.writeFileSync(target, name.endsWith('.gz') ? zlib.gzipSync(content) : content);
    fs.utimesSync(target, Date.now() / 1000 - age, Date.now() / 1000 - age);
  };
  at('app.log', 'Cocok baru\nlain\ncocok tanpa enter', 0);
  at('app.log.1', 'COCOK kemarin\n', 100);
  at('app.log.2.gz', 'cocok minggu lalu\n', 200);
  at('app.log.3.gz', 'x', 300);
  fs.writeFileSync(path.join(old, 'app.log.3.gz'), 'bukan gzip');
  at('app.log.bak', 'cocok jangan dibaca\n', 50);
  at('rahasia', 'cocok rahasia\n', 0);
  fs.symlinkSync(path.join(old, 'rahasia'), path.join(old, 'app.log.4'));
  const source = { name: 'Lama', file: path.join(old, 'app.log') };

  const { items, notes } = await search(source, { word: 'cocok' });
  assert.deepEqual(items.map((i) => i.text), ['cocok minggu lalu', 'COCOK kemarin', 'Cocok baru', 'cocok tanpa enter']);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /app\.log\.3\.gz/);

  fs.writeFileSync(source.file, Array.from({ length: 5000 }, (_, i) => `banyak ${i}\n`).join(''));
  const many = await search(source, { word: 'banyak' });
  assert.equal(many.items.length, 1000);
  assert.equal(many.items[999].text, 'banyak 4999');
  assert.match(many.notes[0], /1000 hasil terbaru/);

  fs.writeFileSync(source.file, 'WARN a\nERROR b\ninfo c\n');
  const levels = async (level) => (await search(source, { word: '', level })).items.map((i) => i.text).filter((t) => !/cocok/i.test(t));
  assert.deepEqual(await levels('error'), ['ERROR b']);
  assert.deepEqual(await levels('warn'), ['WARN a', 'ERROR b']);
  assert.equal((await levels('all')).length, 3);

  const slow = await search(source, { word: 'banyak', timeout: 0 });
  assert.match(slow.notes.join(), /belum lengkap/);
});

test('pencarian lewat web dan CLI', async () => {
  const get = (query) => fetch(`${base}/api/search?${query}`, { headers: auth });
  assert.equal((await fetch(`${base}/api/search?source=App&q=lama`)).status, 401);
  assert.equal((await get('source=/etc/passwd&q=root')).status, 404);
  assert.equal((await get('source=App&range=__proto__')).status, 400);
  assert.equal((await get('source=App&level=ngawur')).status, 400);
  const found = await (await get('source=App&q=LAMA')).json();
  assert.deepEqual(found, { items: [{ text: 'baris lama', level: '' }], notes: [] });

  const conf = path.join(dir, 'cari.json');
  fs.writeFileSync(conf, JSON.stringify(config));
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), 'search', ...args], { env: { ...process.env, INTIPLOG_CONFIG: conf }, encoding: 'utf8' });
  assert.equal(run('app', 'LAMA').stdout, 'baris lama\n');
  assert.equal(run('app', 'tidak-ada').status, 1);
  assert.match(run('app', 'lama', '7d').stderr, /hanya berlaku/);
  assert.match(run('app').stderr, /Cara pakai/);
});

test('CLI mengganti password dan akses jaringan', () => {
  const conf = path.join(dir, 'web.json');
  fs.writeFileSync(conf, JSON.stringify(config));
  const run = (input, ...args) => spawnSync(process.execPath, [path.join(__dirname, 'cli.js'), ...args], { input, env: { ...process.env, INTIPLOG_CONFIG: conf }, encoding: 'utf8' });
  const saved = () => JSON.parse(fs.readFileSync(conf, 'utf8'));

  assert.equal(run('pendek\n', 'password').status, 1);
  assert.deepEqual(saved(), config);
  assert.equal(run('\n', 'password').status, 0);
  assert.match(saved().password, /^[\w-]{20}$/);
  assert.equal(run('', 'lan', 'on').status, 0);
  assert.equal(saved().host, '0.0.0.0');
  assert.equal(run('', 'lan', 'off').status, 0);
  assert.equal(saved().host, '127.0.0.1');
  assert.equal(run('', 'lan', 'mungkin').status, 1);
});

test('membaca format journald', () => {
  const line = (o) => parseJournalLine(JSON.stringify({ __REALTIME_TIMESTAMP: '1700000000123456', ...o }));
  assert.deepEqual(line({ MESSAGE: 'mati', PRIORITY: '3', SYSLOG_IDENTIFIER: 'nginx' }),
    { time: 1700000000123, app: 'nginx', text: 'mati', level: 'error' });
  assert.equal(line({ MESSAGE: [104, 105] }).text, 'hi');
  assert.match(line({ MESSAGE: null }).text, /terlalu besar/);
  assert.equal(line({ MESSAGE: 'hati-hati', PRIORITY: '4' }).level, 'warn');
});

test('menandai level dan membuang kode warna', () => {
  assert.deepEqual(parseFileLine('\x1b[33mWARN\x1b[0m disk'), { text: 'WARN disk', level: 'warn' });
  assert.equal(parseFileLine('semua normal').level, '');
});

test('nama unit tidak bisa menjadi opsi journalctl', () => {
  assert.ok(command({ unit: '--rotate' })[1].includes('--unit=--rotate'));
});

test('menolak config yang salah', () => {
  const bad = (change) => assert.throws(() => validateConfig({ ...config, ...change }), /Config salah/);
  bad({ password: '' });
  bad({ port: '7070' });
  bad({ sources: [] });
  bad({ telegram: { token: 'salah', chat_id: '1' } });
  bad({ telegram: { token: '1:a' } });
  bad({ sources: [{ name: 'A', unit: 'a', notify: true }] });
  bad({ sources: [{ name: 'A', file: 'relatif.log' }] });
  bad({ sources: [{ name: 'A', file: '/a', unit: 'b' }] });
  bad({ sources: [{ name: 'A', unit: 'a' }, { name: 'A', unit: 'b' }] });
});
