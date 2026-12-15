// پنل کنترل ربات روبیکا - بدون وابستگی (Node 18+)
const http = require('http');
const fs = require('fs');
const path = require('path');

const TOKEN = process.env.RUBIKA_TOKEN || '';
const PASS = process.env.ADMIN_PASSWORD || '';
const PORT = process.env.PORT || 3000;
const API = `https://botapi.rubika.ir/v3/${TOKEN}/`;

const logs = [];
const clients = new Set();
const chats = {}; // chat_id -> {id, name, unread, messages:[]}
let polling = true;
let offset = null;
let botInfo = null;

function push(ev) {
  const line = `data: ${JSON.stringify(ev)}\n\n`;
  clients.forEach(c => c.write(line));
}
function log(level, msg) {
  const e = { t: Date.now(), level, msg: String(msg) };
  logs.push(e);
  if (logs.length > 500) logs.shift();
  console.log(`[${level}] ${msg}`);
  push({ type: 'log', e });
}

async function call(method, body = {}) {
  const r = await fetch(API + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (j.status !== 'OK') throw new Error(`${method}: ${j.status || r.status} ${j.dev_message || ''}`);
  return j.data;
}

function addMsg(chatId, m) {
  const c = chats[chatId] || (chats[chatId] = { id: chatId, name: chatId.slice(0, 12), unread: 0, messages: [] });
  if (c.messages.some(x => x.id === m.id && m.id)) return;
  c.messages.push(m);
  if (c.messages.length > 200) c.messages.shift();
  if (m.dir === 'in') c.unread++;
  push({ type: 'msg', chatId, m, unread: c.unread });
}

async function pollLoop() {
  while (true) {
    if (polling && TOKEN) {
      try {
        const d = await call('getUpdates', offset ? { offset_id: offset, limit: 50 } : { limit: 50 });
        if (d.next_offset_id) offset = d.next_offset_id;
        for (const u of d.updates || []) {
          if (u.type === 'NewMessage' && u.new_message) {
            const nm = u.new_message;
            addMsg(u.chat_id, {
              id: nm.message_id, dir: 'in', text: nm.text || '[پیام غیرمتنی]',
              time: Number(nm.time) ? Number(nm.time) * 1000 : Date.now(),
            });
            log('info', `پیام جدید از ${u.chat_id.slice(0, 10)}…: ${(nm.text || '').slice(0, 60)}`);
          } else {
            log('debug', `آپدیت ${u.type}`);
          }
        }
      } catch (e) {
        log('error', e.message);
        await new Promise(r => setTimeout(r, 5000));
      }
    }
    await new Promise(r => setTimeout(r, 1500));
  }
}

function authed(req, url) {
  if (!PASS) return true;
  return (req.headers['x-pass'] || url.searchParams.get('p')) === PASS;
}
function body(req) {
  return new Promise(res => {
    let s = '';
    req.on('data', d => (s += d));
    req.on('end', () => { try { res(JSON.parse(s || '{}')); } catch { res({}); } });
  });
}
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
  }
  if (!authed(req, url)) return json(res, 401, { error: 'unauthorized' });

  if (url.pathname === '/api/state') {
    return json(res, 200, { polling, hasToken: !!TOKEN, bot: botInfo, logs, chats });
  }
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/api/send' && req.method === 'POST') {
    const { chat_id, text } = await body(req);
    if (!chat_id || !text) return json(res, 400, { error: 'chat_id و text لازم است' });
    try {
      const d = await call('sendMessage', { chat_id, text });
      addMsg(chat_id, { id: d.message_id, dir: 'out', text, time: Date.now() });
      log('info', `پاسخ ارسال شد به ${chat_id.slice(0, 10)}…`);
      return json(res, 200, { ok: true });
    } catch (e) {
      log('error', e.message);
      return json(res, 500, { error: e.message });
    }
  }
  if (url.pathname === '/api/poll' && req.method === 'POST') {
    const { on } = await body(req);
    polling = !!on;
    log('info', polling ? 'دریافت پیام‌ها روشن شد' : 'دریافت پیام‌ها متوقف شد');
    return json(res, 200, { polling });
  }
  if (url.pathname === '/api/read' && req.method === 'POST') {
    const { chat_id } = await body(req);
    if (chats[chat_id]) chats[chat_id].unread = 0;
    return json(res, 200, { ok: true });
  }
  json(res, 404, { error: 'not found' });
}).listen(PORT, async () => {
  log('info', `سرور روی پورت ${PORT} اجرا شد`);
  if (!TOKEN) return log('error', 'متغیر RUBIKA_TOKEN تنظیم نشده است');
  try {
    botInfo = (await call('getMe')).bot;
    log('info', `ربات متصل شد: ${botInfo.bot_title || botInfo.bot_id}`);
  } catch (e) { log('error', e.message); }
  pollLoop();
});
