'use strict';
const https = require('node:https');
const os = require('node:os');

const COLLECT_MS = 3000; // error biasanya datang beruntun, jadi tunggu sebentar
const INTERVAL_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_KINDS = 100;
const SHOWN_KINDS = 5;

function telegram(token, method, params = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 15000,
      autoSelectFamily: true, // tetap jalan di server yang IPv6-nya tidak tersambung
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        let reply;
        try { reply = JSON.parse(body); } catch { return reject(new Error(`jawaban Telegram tidak dikenal (HTTP ${res.statusCode})`)); }
        if (reply.ok) resolve(reply.result);
        else reject(new Error(`ditolak Telegram: ${reply.description}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error('Telegram tidak menjawab')));
    req.on('error', (err) => reject(new Error(`tidak bisa menghubungi Telegram (${err.code || err.message})`)));
    req.end(JSON.stringify(params));
  });
}

const sendMessage = ({ token, chat_id }, text) => telegram(token, 'sendMessage', { chat_id, text, link_preview_options: { is_disabled: true } });

function format(name, kinds, total) {
  const shown = [...kinds.values()].slice(0, SHOWN_KINDS);
  const rest = total - shown.reduce((sum, k) => sum + k.count, 0);
  const lines = shown.map(({ text, count }) => (count > 1 ? `${text}\n(${count} kali)` : text));
  if (rest) lines.push(`dan ${rest} error lainnya`);
  return `${total} error di ${name}, server ${os.hostname()}\n\n${lines.join('\n\n')}`;
}

// Merangkum error satu sumber. Error yang hanya beda angka dianggap sama.
function createAlerts(name, send, { collect = COLLECT_MS, interval = INTERVAL_MS, retry = RETRY_MS } = {}) {
  let kinds = new Map();
  let total = 0;
  let timer = null;
  let nextAt = 0;

  function add(text, count = 1) {
    total += count;
    const key = text.replace(/\d+/g, '#').slice(0, 300);
    if (kinds.has(key)) kinds.get(key).count += count;
    else if (kinds.size < MAX_KINDS) kinds.set(key, { text: text.slice(0, 500), count });
    if (!timer) timer = setTimeout(flush, Math.max(collect, nextAt - Date.now()));
  }

  async function flush() {
    const sending = kinds;
    const count = total;
    kinds = new Map();
    total = 0;
    try {
      await send(format(name, sending, count));
      nextAt = Date.now() + interval;
    } catch (err) {
      console.error(`Notifikasi gagal dikirim, dicoba lagi nanti: ${err.message}`);
      nextAt = Date.now() + retry;
      const newer = kinds;
      const newerTotal = total;
      kinds = sending;
      total = count + newerTotal;
      for (const [key, kind] of newer) {
        if (kinds.has(key)) kinds.get(key).count += kind.count;
        else if (kinds.size < MAX_KINDS) kinds.set(key, kind);
      }
    }
    timer = total ? setTimeout(flush, Math.max(collect, nextAt - Date.now())) : null;
  }

  return add;
}

module.exports = { telegram, sendMessage, createAlerts };
