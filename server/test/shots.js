'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/* لقطات شاشة للتحقق البصري عبر Chrome headless + CDP */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const APP_PORT = 4601;
const CDP_PORT = 9333;
const BASE = `http://127.0.0.1:${APP_PORT}`;
const OUT = process.env.OUT_DIR || '/downloads/shots';
const DB = path.join(os.tmpdir(), `hudoor-shots-${Date.now()}.db`);
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(APP_PORT), DATABASE_PATH: DB,
      APP_SECRET: 'shots-secret-shots-secret-shots-secret-123456',
      ADMIN_PASSWORD: 'admin-shots-123', SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) break; } catch (e) {}
    await sleep(120);
  }

  const db = new Database(DB, { readonly: true });
  const demoSession = db.prepare("SELECT id FROM sessions WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1").get();

  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/cdp-shots-${Date.now()}`,
    '--window-size=1280,900', 'about:blank'
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 60; i++) {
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
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  async function goto(url) {
    await cdp.send('Page.navigate', { url });
    await sleep(1100);
  }
  async function shot(name) {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot', name);
  }
  async function evaluate(expr) {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result && r.result.value;
  }
  async function login(form) {
    const body = JSON.stringify(Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'));
    const status = await evaluate(`fetch('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:${body},redirect:'manual'}).then(r=>r.status)`);
    return status;
  }
  async function logout() { await evaluate("fetch('/logout',{method:'POST',redirect:'manual'}).then(r=>r.status)"); }

  /* 1) صفحة البداية */
  await goto(BASE + '/');
  await shot('01-landing');

  /* 2) نفس الصفحة على الموبايل */
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await goto(BASE + '/');
  await shot('02-landing-mobile');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

  /* 3) شاشة دخول شئون الطلاب */
  await goto(BASE + '/login?role=affairs');
  await shot('03-login-affairs');

  /* 4) شئون الطلاب */
  console.log('login affairs', await login({ username: '123456789', password: '123456789', door: 'affairs' }));
  await goto(BASE + '/affairs');
  await shot('04-affairs-panel');

  /* 5) لوحة المدير */
  await logout();
  console.log('login admin', await login({ username: 'admin', password: 'admin-shots-123', door: 'admin' }));
  await goto(BASE + '/admin');
  await shot('05-admin-dashboard');
  await goto(BASE + '/admin/users');
  await shot('06-admin-users');
  await goto(BASE + '/admin/audit');
  await shot('07-admin-audit');

  /* 6) عضو هيئة التدريس */
  await logout();
  console.log('login faculty', await login({ username: '123456789', password: '123456789', door: 'faculty' }));
  await goto(BASE + '/faculty');
  await shot('08-faculty-home');
  if (demoSession) {
    await goto(BASE + '/session/' + demoSession.id);
    await sleep(1200);
    await shot('09-session');
    await goto(BASE + '/session/' + demoSession.id + '/screen');
    await sleep(1200);
    await shot('10-screen');
  }
  await goto(BASE + '/password');
  await shot('11-password');

  /* 7) دخول الطالب */
  await goto(BASE + '/student/login');
  await shot('12-student-login');

  cdp.close();
  chrome.kill();
  server.kill();
  await sleep(300);
  db.close();
  console.log('done. db=' + DB);
}

main().catch((e) => { console.error(e); process.exit(1); });
