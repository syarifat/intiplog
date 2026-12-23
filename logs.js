'use strict';
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const HISTORY = '200';
const MAX_LINE = 64 * 1024;
const MAX_RESULTS = 1000;
const SEARCH_MS = 20000;
const LEVELS = { all: ['', 'warn', 'error'], warn: ['warn', 'error'], error: ['error'] };
const RANGES = { '1h': '-1h', '24h': '-24h', '7d': '-7d', all: null };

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

// Memotong aliran teks menjadi baris. Baris yang terlalu panjang dipecah supaya memori aman.
function lineSplitter() {
  let rest = '';
  return (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    if (rest.length > MAX_LINE) { lines.push(rest); rest = ''; }
    return lines;
  };
}

// Mengikuti satu sumber log. Dipakai oleh web dan CLI.
function follow(source, { onLines, onNotice, onEnd, history }) {
  const [cmd, args] = command(source, history);
  const parse = source.file ? parseFileLine : parseJournalLine;
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });

  const split = lineSplitter();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const lines = split(chunk);
    if (lines.length) onLines(lines.map(parse));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => onNotice(text.trim()));
  child.on('error', (err) => onNotice(`${cmd} tidak bisa dijalankan: ${err.message}`));
  child.on('close', onEnd);
  return child;
}

const lineText = ({ app, text }) => (app ? `${app}: ${text}` : text).toLowerCase();

function matcher(word, level) {
  const wanted = word.toLowerCase();
  return (item) => LEVELS[level].includes(item.level) && lineText(item).includes(wanted);
}

// Dari yang terbaru, jadi kalau dihentikan di tengah jalan yang hilang adalah yang paling lama.
function searchJournal(source, matches, range, signal) {
  const args = ['-r', '-o', 'json', '--output-fields=MESSAGE,PRIORITY,SYSLOG_IDENTIFIER'];
  if (RANGES[range]) args.push(`--since=${RANGES[range]}`);
  if (source.unit !== '*') args.push(`--unit=${source.unit}`);
  return new Promise((resolve, reject) => {
    const child = spawn('journalctl', args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
    const items = [];
    const split = lineSplitter();
    let full = false;
    let problem = '';
    const stop = () => child.kill();
    signal.addEventListener('abort', stop);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      for (const line of split(chunk)) {
        if (full) return;
        const item = parseJournalLine(line);
        if (!matches(item)) continue;
        items.push(item);
        if (items.length >= MAX_RESULTS) { full = true; child.kill(); }
      }
    });
    child.stderr.on('data', (text) => { problem += text; });
    child.on('error', reject);
    child.on('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (code && !full && !signal.aborted) reject(new Error(problem.trim() || `journalctl berhenti dengan kode ${code}`));
      else resolve({ items: items.reverse(), full, skipped: [] });
    });
  });
}

// File aslinya, lalu hasil rotasinya: app.log.1, app.log.2.gz, app.log-20260101.gz, dan sejenisnya.
function logFiles(file) {
  const dir = path.dirname(file);
  const base = path.basename(file);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { /* folder boleh tidak bisa didaftar, file aslinya tetap dicoba */ }
  const rotated = names
    .filter((name) => name.startsWith(base) && /^[.-]\d+(\.gz)?$/.test(name.slice(base.length)))
    .map((name) => ({ file: path.join(dir, name), stat: fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false }) }))
    // Symlink dilewati: aplikasi yang boleh menulis di folder ini bisa mengarahkannya ke file rahasia.
    .filter(({ stat }) => stat?.isFile())
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .map((entry) => entry.file);
  return [file, ...rotated];
}

async function searchFile(file, matches, limit, flags, signal) {
  const raw = fs.createReadStream(file, { flags, signal });
  const input = file.endsWith('.gz') ? raw.pipe(zlib.createGunzip()) : raw;
  if (input !== raw) raw.on('error', (err) => input.destroy(err));
  input.setEncoding('utf8');
  const split = lineSplitter();
  let found = [];
  const check = (line) => {
    const item = parseFileLine(line);
    if (matches(item)) found.push(item);
  };
  try {
    for await (const chunk of input) {
      split(chunk).forEach(check);
      if (found.length > limit * 2) found = found.slice(-limit - 1);
    }
    split('\n').filter(Boolean).forEach(check);
  } catch (err) {
    if (!signal.aborted) throw err;
  }
  return found;
}

async function searchFiles(source, matches, signal) {
  let items = [];
  const skipped = [];
  for (const file of logFiles(source.file)) {
    if (signal.aborted) break;
    const flags = file === source.file ? fs.constants.O_RDONLY : fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW;
    try {
      items = [...await searchFile(file, matches, MAX_RESULTS - items.length, flags, signal), ...items];
    } catch (err) {
      skipped.push(`${file} (${err.code || err.message})`);
    }
    if (items.length > MAX_RESULTS) return { items: items.slice(-MAX_RESULTS), full: true, skipped };
  }
  return { items, full: false, skipped };
}

// Mencari di log lama. Hasilnya paling banyak MAX_RESULTS baris terbaru, urut dari yang lama.
async function search(source, { word, level = 'all', range = 'all', signal: cancelled, timeout = SEARCH_MS }) {
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop.abort(); }, timeout);
  cancelled?.addEventListener('abort', () => stop.abort());
  try {
    const matches = matcher(word, level);
    const { items, full, skipped } = await (source.file ? searchFiles(source, matches, stop.signal) : searchJournal(source, matches, range, stop.signal));
    const notes = [];
    if (full) notes.push(`Hanya ${MAX_RESULTS} hasil terbaru yang ditampilkan. Persempit kata atau rentang waktunya.`);
    if (timedOut) notes.push(`Pencarian dihentikan setelah ${timeout / 1000} detik, jadi hasilnya belum lengkap.`);
    if (skipped.length) notes.push(`Tidak bisa dibaca: ${skipped.join(', ')}`);
    return { items, notes };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { command, parseFileLine, parseJournalLine, follow, search, LEVELS, RANGES };
