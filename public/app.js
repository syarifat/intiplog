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

function setStatus(text, problem = false) {
  $('status').textContent = text;
  $('status').classList.toggle('problem', problem);
}

function span(className, text) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

function matches(row) {
  return row.textContent.toLowerCase().includes($('filter').value.toLowerCase());
}

function makeRow({ time, app, text, level, notice }) {
  const row = document.createElement('div');
  row.className = notice ? 'notice' : level;
  if (time) {
    const date = new Date(time);
    const el = document.createElement('time');
    el.dateTime = date.toISOString();
    el.title = date.toLocaleString('id-ID');
    el.textContent = date.toLocaleTimeString('en-GB');
    row.append(el);
  }
  row.append(span('level', notice ? 'info' : level));
  const body = span('text', '');
  if (app) body.append(span('app', `${app}: `));
  body.append(text);
  row.append(body);
  row.hidden = !matches(row);
  return row;
}

function updateEmpty() {
  let text = '';
  if (!lines.querySelector(':scope > :not([hidden])')) {
    if (lines.children.length) text = 'Tidak ada baris yang cocok dengan filter.';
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
    $('pause').textContent = waiting.length ? `Lanjutkan (${waiting.length} baris baru)` : 'Lanjutkan';
    return;
  }
  lines.append(...waiting.map(makeRow));
  waiting = [];
  while (lines.children.length > MAX_ROWS) lines.firstChild.remove();
  updateEmpty();
  if (following) scrollToLatest();
}

function add(items) {
  waiting.push(...items);
  if (waiting.length > MAX_ROWS) waiting = waiting.slice(-MAX_ROWS);
  if (!scheduled) { scheduled = true; requestAnimationFrame(draw); }
}

function setPaused(value) {
  paused = value;
  $('pause').setAttribute('aria-pressed', String(value));
  if (!value) $('pause').textContent = 'Jeda';
  draw();
}

function clearScreen() {
  waiting = [];
  lines.replaceChildren();
  updateEmpty();
  if (paused) draw();
  scrollToLatest();
}

function open(next) {
  if (events) events.close();
  source = next;
  connected = false;
  let opened = false;
  setPaused(false);
  clearScreen();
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
    setStatus('Tersambung, log mengalir langsung');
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
  following = paper.scrollHeight - paper.scrollTop - paper.clientHeight < 40;
  $('latest').hidden = following;
});
new ResizeObserver(() => { if (following) scrollToLatest(); }).observe(paper);
$('latest').addEventListener('click', () => { scrollToLatest(); paper.focus(); });
$('pause').addEventListener('click', () => setPaused(!paused));
$('clear').addEventListener('click', clearScreen);
$('filter').addEventListener('input', () => {
  for (const row of lines.children) row.hidden = !matches(row);
  updateEmpty();
  if (following) scrollToLatest();
});

(async () => {
  try {
    const res = await fetch(`${location.origin}/api/sources`);
    if (!res.ok) throw new Error(await res.text());
    const sources = await res.json();
    for (const item of sources) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      const detail = document.createElement('small');
      button.type = 'button';
      button.dataset.name = item.name;
      detail.textContent = item.detail;
      button.append(item.name, detail);
      button.addEventListener('click', () => { if (item !== source) open(item); });
      li.append(button);
      $('sources').append(li);
    }
    open(sources.find((s) => `#${encodeURIComponent(s.name)}` === location.hash) || sources[0]);
  } catch (err) {
    $('name').textContent = 'Sumber log tidak bisa dimuat';
    setStatus(`${err.message}. Cek service intiplog, lalu muat ulang halaman.`, true);
  }
})();
