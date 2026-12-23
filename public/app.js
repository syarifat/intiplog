'use strict';
const MAX_ROWS = 5000;
const $ = (id) => document.getElementById(id);
const paper = $('paper');
const lines = $('lines');

// location.origin dipakai karena fetch menolak alamat relatif bila halaman dibuka lewat http://user:pass@server.
let source = null;
let events = null;
let waiting = [];
let paused = false;
let scheduled = false;
let following = true;
let connected = false;
let selected = null;
let lastNumber = 0;
let counts = { error: 0, warn: 0 };
let arrivals = [];
let liveSince = Infinity;
let searching = null; // AbortController selama tab pencarian terbuka
let searchDone = false;
let level = 'all';
const LEVELS = {
  all: { label: 'Semua level', next: 'warn' },
  warn: { label: 'Error dan warning', next: 'error' },
  error: { label: 'Error saja', next: 'all' },
};

function setStatus(text, problem = false) {
  $('status').textContent = text;
  document.querySelector('footer').classList.toggle('problem', problem);
}

function span(className, text) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

// Log lama bisa berasal dari hari lain, jadi tanggalnya ikut ditampilkan.
const clock = (time) => new Date(time).toLocaleString('sv-SE').slice(searching ? 0 : 11);

function matches({ time, app, text, level: own, notice }) {
  if (!notice && level !== 'all' && own !== 'error' && own !== level) return false;
  const line = [time && clock(time), own, app && `${app}:`, text].filter(Boolean).join(' ');
  return line.toLowerCase().includes($('filter').value.toLowerCase());
}

const TOKENS = /\b(?<method>GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|\b(?<ip>\d{1,3}(?:\.\d{1,3}){3})\b|\b(?<duration>\d+(?:\.\d+)?ms)\b|(?<= )(?<code>[1-5]\d\d)(?= |$)/g;

function highlight(text) {
  const parts = [];
  let end = 0;
  let isRequest = false;
  for (const match of text.matchAll(TOKENS)) {
    let [type] = Object.entries(match.groups).find(([, value]) => value);
    if (type === 'method') isRequest = true;
    // Angka tiga digit baru dianggap kode HTTP kalau barisnya memang request.
    if (type === 'code') {
      if (!isRequest) continue;
      type = match[0] < '400' ? 'good' : 'bad';
    }
    parts.push(text.slice(end, match.index), span(type, match[0]));
    end = match.index + match[0].length;
  }
  parts.push(text.slice(end));
  return parts;
}

function makeRow(item) {
  const { time, app, text, level, notice } = item;
  const row = document.createElement('div');
  row.item = item;
  row.className = notice ? 'notice' : level;
  const mark = span('mark', '');
  if (level) {
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', level);
    counts[level]++;
  }
  if (!notice) item.number = ++lastNumber;
  row.append(mark, span('number', item.number ?? ''));
  if (time) {
    const el = document.createElement('time');
    el.dateTime = new Date(time).toISOString();
    el.textContent = clock(time);
    row.append(el);
  }
  const body = span('text', '');
  if (app) body.append(span('app', `${app}: `));
  body.append(...highlight(text));
  row.append(body);
  row.hidden = !matches(item);
  return row;
}

function updateCounts() {
  $('errors').textContent = `${counts.error} error`;
  $('warnings').textContent = `${counts.warn} warning`;
  $('total').textContent = `${lines.children.length} baris`;
}

function updateRate() {
  const now = Date.now();
  const since = Math.max(liveSince, now - 10000);
  arrivals = arrivals.filter((a) => a.at >= since);
  const seconds = (now - since) / 1000;
  const perSecond = seconds > 0 ? arrivals.reduce((sum, a) => sum + a.count, 0) / Math.max(seconds, 1) : 0;
  $('rate').textContent = `${perSecond.toLocaleString('id-ID', { maximumFractionDigits: 1 })} baris/detik`;
}

function select(row) {
  if (selected) selected.classList.remove('selected');
  selected = row;
  $('detail').hidden = !row;
  if (!row) return;
  row.classList.add('selected');
  following = false;
  $('latest').hidden = false;
  const { number, time, level, app, text } = row.item;
  $('detail-title').textContent = number ? `Baris ${number}` : 'Pesan intiplog';
  const info = [['waktu', time && new Date(time).toLocaleString('id-ID')], ['level', level], ['aplikasi', app], ['sumber', source.name]];
  $('detail-info').replaceChildren(...info.filter(([, value]) => value).flatMap(([label, value]) => {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    return [dt, dd];
  }));
  $('detail-text').textContent = text;
  $('copy').textContent = 'Salin baris';
  row.scrollIntoView({ block: 'nearest' });
}

function moveSelection(step) {
  let row = selected?.isConnected ? selected : null;
  if (row) {
    do row = step > 0 ? row.nextElementSibling : row.previousElementSibling; while (row?.hidden);
  } else {
    row = [...lines.children].findLast((r) => !r.hidden);
  }
  if (row) select(row);
}

function updateEmpty() {
  let text = '';
  if (!lines.querySelector(':scope > :not([hidden])')) {
    if (lines.children.length) text = 'Tidak ada baris yang cocok dengan filter.';
    else if (searching) text = searchDone ? 'Tidak ada log lama yang cocok.' : 'Isi kata yang dicari, lalu tekan Enter. Kosongkan untuk melihat semua baris.';
    else if (connected) text = 'Belum ada baris. Log baru akan langsung muncul di sini.';
  }
  $('empty').textContent = text;
}

function scrollToLatest() {
  following = true;
  $('latest').hidden = true;
  paper.scrollTop = paper.scrollHeight;
}

function draw() {
  scheduled = false;
  if (paused) {
    $('pause-label').textContent = waiting.length ? `Lanjutkan (${waiting.length} baris baru)` : 'Lanjutkan';
    return;
  }
  lines.append(...waiting.map(makeRow));
  waiting = [];
  while (lines.children.length > MAX_ROWS) {
    const { level } = lines.firstChild.item;
    if (level) counts[level]--;
    lines.firstChild.remove();
  }
  updateCounts();
  updateEmpty();
  if (following) scrollToLatest();
}

function add(items) {
  waiting.push(...items);
  arrivals.push({ at: Date.now(), count: items.length });
  if (waiting.length > MAX_ROWS) waiting = waiting.slice(-MAX_ROWS);
  if (!scheduled) { scheduled = true; requestAnimationFrame(draw); }
}

function setPaused(value) {
  paused = value;
  $('pause').setAttribute('aria-pressed', String(value));
  if (!value) $('pause-label').textContent = 'Jeda';
  draw();
}

function clearScreen() {
  waiting = [];
  select(null);
  lines.replaceChildren();
  counts = { error: 0, warn: 0 };
  updateCounts();
  updateEmpty();
  if (paused) draw();
  scrollToLatest();
}

function applyFilter() {
  for (const row of lines.children) row.hidden = !matches(row.item);
  updateEmpty();
  if (following) scrollToLatest();
}

function cycleLevel() {
  level = LEVELS[level].next;
  $('level-label').textContent = LEVELS[level].label;
  $('level').classList.toggle('active', level !== 'all');
  if (searching && searchDone) runSearch(); // hasil dibatasi server, jadi harus dicari ulang
  else applyFilter();
}

function download() {
  const rows = [...lines.children].filter((row) => !row.hidden && !row.item.notice);
  if (!rows.length) return setStatus('Tidak ada baris untuk diunduh');
  const now = new Date().toLocaleString('sv-SE');
  const content = rows.map(({ item: { time, app, text, level: own } }) => [
    time && new Date(time).toLocaleString('sv-SE'), time && own && `[${own}]`, app && `${app}:`, text,
  ].filter(Boolean).join(' ')).join('\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([`${content}\n`], { type: 'text/plain' }));
  link.download = `${source.name.replace(/[^\p{L}\p{N}]+/gu, '-')}-${now.replace(/\D+/g, '-')}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  setStatus(`${rows.length} baris diunduh`);
}

function showTab(search) {
  $('search').hidden = !search;
  $('pause').hidden = search;
  $('rate').hidden = search;
  $('tab-live').setAttribute('aria-current', String(!search));
  $('tab-search').setAttribute('aria-current', String(search));
}

function openSearch() {
  if (!source) return;
  if (!searching) {
    events.close();
    connected = false;
    searching = new AbortController();
    searchDone = false;
    setPaused(false);
    lastNumber = 0;
    clearScreen();
    showTab(true);
    $('range').hidden = source.isFile;
    $('file-scope').hidden = !source.isFile;
    setStatus('Pencarian log lama');
  }
  $('word').focus();
}

async function runSearch() {
  searching.abort();
  const mine = searching = new AbortController();
  searchDone = false;
  lastNumber = 0;
  clearScreen();
  $('empty').textContent = 'Mencari…';
  setStatus('Mencari…');
  try {
    const params = new URLSearchParams({ source: source.name, q: $('word').value, level, range: source.isFile ? 'all' : $('range').value });
    const res = await fetch(`${location.origin}/api/search?${params}`, { signal: mine.signal });
    if (!res.ok) throw new Error(await res.text());
    const { items, notes } = await res.json();
    if (mine !== searching) return;
    searchDone = true;
    setStatus(`${items.length} baris ditemukan`);
    add([...items, ...notes.map((text) => ({ notice: true, text }))]);
  } catch (err) {
    if (mine !== searching) return;
    $('empty').textContent = '';
    setStatus(err.message, true);
  }
}

function open(next) {
  if (events) events.close();
  if (searching) searching.abort();
  searching = null;
  showTab(false);
  source = next;
  connected = false;
  let opened = false;
  lastNumber = 0;
  liveSince = Infinity;
  clearScreen();
  setPaused(false);
  $('name').textContent = next.name;
  document.title = `${next.name} | intiplog`;
  location.hash = encodeURIComponent(next.name);
  for (const button of $('sources').querySelectorAll('button')) {
    if (button.dataset.name === next.name) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
  setStatus('Menyambungkan…');

  events = new EventSource(`${location.origin}/api/stream?source=${encodeURIComponent(next.name)}`);
  events.onopen = () => {
    connected = true;
    liveSince = Date.now() + 1000; // riwayat awal tidak dihitung sebagai baris per detik
    setStatus('Tersambung');
    if (opened) add([{ notice: true, text: 'Tersambung lagi. 200 baris terakhir ditampilkan ulang.' }]);
    opened = true;
    updateEmpty();
  };
  events.onmessage = (e) => add(JSON.parse(e.data));
  events.addEventListener('notice', (e) => add([{ notice: true, text: JSON.parse(e.data) }]));
  events.onerror = () => {
    connected = false;
    if (events.readyState === EventSource.CLOSED) setStatus('Server menolak sambungan. Muat ulang halaman untuk mencoba lagi.', true);
    else setStatus('Sambungan terputus, mencoba lagi…', true);
  };
}

paper.addEventListener('scroll', () => {
  following = paper.scrollHeight - paper.scrollTop - paper.clientHeight < 40 && !selected;
  $('latest').hidden = following;
});
new ResizeObserver(() => { if (following) scrollToLatest(); }).observe(paper);
lines.addEventListener('click', (e) => {
  const row = e.target.closest('#lines > div');
  if (row && getSelection().isCollapsed) select(row === selected ? null : row);
});
$('latest').addEventListener('click', () => { select(null); scrollToLatest(); paper.focus(); });
$('detail-close').addEventListener('click', () => { select(null); paper.focus(); });
$('copy').addEventListener('click', () => {
  // navigator.clipboard tidak tersedia di http://ip-server, jadi pakai seleksi biasa.
  getSelection().selectAllChildren($('detail-text'));
  const copied = document.execCommand('copy');
  if (copied) getSelection().removeAllRanges();
  $('copy').textContent = copied ? 'Baris disalin' : 'Tekan Ctrl+C untuk menyalin';
});
$('pause').addEventListener('click', () => setPaused(!paused));
$('clear').addEventListener('click', clearScreen);
$('tab-live').addEventListener('click', () => { if (searching) open(source); });
$('tab-search').addEventListener('click', openSearch);
$('search').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
$('filter').addEventListener('input', applyFilter);
$('level').addEventListener('click', cycleLevel);
$('download').addEventListener('click', download);

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target.matches('input, select');
  if (e.key === 'Escape') {
    if (typing) paper.focus();
    else select(null);
    return;
  }
  if (typing) return;
  const key = e.key.toLowerCase();
  if (key === 'p') { if (!searching) $('pause').click(); }
  else if (key === 's') openSearch();
  else if (key === 'e') cycleLevel();
  else if (key === 'd') download();
  else if (key === 'c') $('clear').click();
  else if (key === '/') $('filter').focus();
  else if (key === 'arrowdown') moveSelection(1);
  else if (key === 'arrowup') moveSelection(-1);
  else if (/^[1-9]$/.test(key)) $('sources').querySelectorAll('button')[key - 1]?.click();
  else return;
  e.preventDefault();
});

setInterval(updateRate, 1000);

(async () => {
  try {
    const res = await fetch(`${location.origin}/api/sources`);
    if (!res.ok) throw new Error(await res.text());
    const sources = await res.json();
    for (const [index, item] of sources.entries()) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      const detail = document.createElement('small');
      button.type = 'button';
      button.dataset.name = item.name;
      detail.textContent = item.detail;
      button.append(span('', item.name));
      if (index < 9) {
        const kbd = document.createElement('kbd');
        kbd.textContent = index + 1;
        button.append(kbd);
        button.setAttribute('aria-keyshortcuts', index + 1);
      }
      button.append(detail);
      button.addEventListener('click', () => { if (item !== source || searching) open(item); });
      li.append(button);
      $('sources').append(li);
    }
    const fromAddress = () => sources.find((s) => `#${encodeURIComponent(s.name)}` === location.hash) || sources[0];
    window.addEventListener('hashchange', () => { if (fromAddress() !== source) open(fromAddress()); });
    open(fromAddress());
  } catch (err) {
    $('name').textContent = 'Sumber log tidak bisa dimuat';
    setStatus(`${err.message}. Cek service intiplog, lalu muat ulang halaman.`, true);
  }
})();
