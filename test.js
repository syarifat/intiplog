'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer, validateConfig, command, parseFileLine, parseJournalLine } = require('./server.js');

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
  bad({ sources: [{ name: 'A', file: 'relatif.log' }] });
  bad({ sources: [{ name: 'A', file: '/a', unit: 'b' }] });
  bad({ sources: [{ name: 'A', unit: 'a' }, { name: 'A', unit: 'b' }] });
});
