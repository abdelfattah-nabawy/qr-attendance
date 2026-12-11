'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/* لقطات شاشة لصفحات شئون الطلاب الجديدة (v4) — Chrome headless + CDP */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_PORT = 4631;
const CDP_PORT = 9344;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const OUT = process.env.OUT_DIR || '/downloads/shots-v4';
const DB = path.join(os.tmpdir(), `hudoor-shots4-${Date.now()}.db`);
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; ');
    let body = opts.body;
    if (opts.form) { body = new URLSearchParams(opts.form).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    else if (opts.json) { body = JSON.stringify(opts.json); headers['content-type'] = 'application/json'; }
    const res = await fetch(BASE + p, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v) jar.delete(k); else jar.set(k, v);
    });
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
  };
}

function cdpConnect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    });
    ws.addEventListener('open', () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const mid = ++id;
          pending.set(mid, { res, rej });
          ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
        });
      },
      close: () => ws.close()
    }));
    ws.addEventListener('error', reject);
  });
}

const HEAD = ['academic_number', 'name', 'level', 'national_id', 'mobile'];
const ROSTER = [HEAD,
  ['30100001', 'أحمد سامي عبد الرحمن', 'الثالثة — أ', '30101011234511', '01000000011'],
  ['30100002', 'هدى كمال منصور', 'الثالثة — أ', '30101011234528', ''],
  ['30100003', 'كريم فتحي الشريف', 'الثالثة — ب', '30101011234535', ''],
  ['30100004', 'منة الله عادل حسن', 'الثالثة — ب', '30101011234542', ''],
  ['30100005', 'يوسف رمضان محمد', 'الثالثة — ج', '30101011234559', '']
].map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(APP_PORT), DATABASE_PATH: DB,
      APP_SECRET: 'shots4-secret-shots4-secret-0123456789',
      ADMIN_PASSWORD: 'admin-shots4-123', SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) break; } catch (e) {}
    await sleep(120);
  }

  /* ---------- تهيئة بيانات واقعية ---------- */
  const admin = client(), affairs = client(), faculty = client();
  await admin('/login', { form: { username: 'admin', password: 'admin-shots4-123', door: 'admin' } });
  await admin('/admin/users', { form: { name: 'د. منى عبد الرحيم', username: 'shotfac', role: 'faculty', password: 'shot-fac-1' } });
  const fac = client();
  await fac('/login', { form: { username: 'shotfac', password: 'shot-fac-1', door: 'faculty' } });
  await fac('/password', { form: { current: 'shot-fac-1', next: 'shot-fac-2', confirm: 'shot-fac-2' } });

  const db = require('better-sqlite3')(DB, { readonly: true });
  const facId = db.prepare("SELECT id FROM users WHERE username = 'shotfac'").get().id;
  await admin('/lectures', { form: { code: 'NUR-201', name: 'تمريض باطني وجراحي', owner_user_id: String(facId) } });
  const lec = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-201'").get();

  await affairs('/login', { form: { username: '123456789', password: '123456789', door: 'affairs' } });
  await affairs('/affairs/roster/' + lec.id + '/import', { form: { csv: ROSTER, filename: 'nur201.csv' } });

  const sessions = [];
  for (let i = 1; i <= 4; i++) {
    const r = await fac('/sessions', { form: { lecture_id: String(lec.id), title: 'المحاضرة ' + i + ' — القياسات الحيوية', hall: 'مدرج ب' } });
    const sid = (r.location || '').split('/session/')[1];
    if (!sid) continue;
    const present = i === 4 ? ['30100001', '30100002'] : ['30100001', '30100003', '30100004'];
    for (const st of present) await fac('/api/session/' + sid + '/mark', { json: { studentId: st } });
    await fac('/api/session/' + sid + '/close', { json: {} });
    sessions.push(sid);
  }

  /* ---------- اللقطات ---------- */
  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/cdp-shots4-${Date.now()}`,
    '--window-size=1360,1000', 'about:blank'
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch (e) {}
    await sleep(200);
  }
  if (!target) throw new Error('chrome did not start');
  const cdp = await cdpConnect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1000, deviceScaleFactor: 1, mobile: false });

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result && r.result.value;
  };
  const goto = async (url) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1000, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url });
    await sleep(1200);
    const h = await evaluate('Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1360, height: Math.min(Math.max(Number(h) || 1000, 700), 2600), deviceScaleFactor: 1, mobile: false
    });
    await sleep(250);
  };
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot', name);
  };
  const loginPage = async (form) => {
    const body = JSON.stringify(Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'));
    return evaluate(`fetch('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:${body},redirect:'manual'}).then(r=>r.status)`);
  };

  await goto(BASE + '/login?role=affairs');
  console.log('login affairs', await loginPage({ username: '123456789', password: '123456789', door: 'affairs' }));
  await goto(BASE + '/affairs');
  await shot('01-affairs-panel');
  await goto(BASE + '/affairs/attendance');
  await shot('02-affairs-attendance');
  if (sessions[0]) {
    await goto(BASE + '/affairs/attendance/' + sessions[0]);
    await shot('03-affairs-session');
  }
  await goto(BASE + '/affairs/rosters');
  await shot('04-affairs-rosters');
  await goto(BASE + '/affairs/roster/' + lec.id);
  await shot('05-affairs-roster');
  await goto(BASE + '/affairs/warnings');
  await shot('06-affairs-warnings');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await goto(BASE + '/affairs/warnings');
  await shot('07-affairs-warnings-mobile');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 1000, deviceScaleFactor: 1, mobile: false });

  cdp.close();
  chrome.kill();
  server.kill();
  await sleep(300);
  db.close();
  console.log('done. db=' + DB);
}

main().catch((e) => { console.error(e); process.exit(1); });
