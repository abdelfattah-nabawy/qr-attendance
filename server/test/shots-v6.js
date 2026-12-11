'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * لقطات شاشة لصفحات v6 (الإحصائيات + النظام/النسخ الاحتياطي + استيراد الجدول + صفحة الحضور)
 * عبر Chrome headless + CDP.
 * التشغيل: node test/shots-v6.js    → اللقطات في /downloads/shots-v6
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const APP_PORT = Number(process.env.SHOTS_V6_PORT || 4651);
const CDP_PORT = Number(process.env.SHOTS_V6_CDP || 9353);
const BASE = `http://127.0.0.1:${APP_PORT}`;
const OUT = process.env.OUT_DIR || '/downloads/shots-v6';
const DB = path.join(os.tmpdir(), `hudoor-shots6-${Date.now()}.db`);
const BACKUPS = path.join(os.tmpdir(), `hudoor-shots6-backups-${Date.now()}`);
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; ');
    let body = opts.body;
    if (opts.form) {
      body = new URLSearchParams(opts.form).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (opts.json) {
      body = JSON.stringify(opts.json);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(BASE + p, {
      method: opts.method || (opts.form !== undefined || body ? 'POST' : 'GET'), headers, body, redirect: 'manual'
    });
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

const ROSTER = [
  ['academic_number', 'name', 'level', 'national_id', 'mobile', 'email'],
  ['40100001', 'أحمد سامي عبد الرحمن', 'الثالثة — أ', '30101011234511', '', 'ahmed@example.com'],
  ['40100002', 'هدى كمال منصور', 'الثالثة — أ', '30101011234528', '', 'hoda@example.com'],
  ['40100003', 'كريم فتحي الشريف', 'الثالثة — ب', '30101011234535', '', ''],
  ['40100004', 'منة الله عادل حسن', 'الثالثة — ب', '30101011234542', '', ''],
  ['40100005', 'يوسف رمضان محمد', 'الثالثة — ج', '30101011234559', '', ''],
  ['40100006', 'سارة إبراهيم عوض', 'الثالثة — ج', '30101011234566', '', '']
].map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

const TIMETABLE = [
  'كود المادة,اسم المادة,اليوم,من,إلى,القاعة,المحاضر',
  'NUR-201,تمريض باطني وجراحي,السبت,08:30,10:00,مدرج ب,د. منى عبد الرحيم',
  'NUR-205,صحة نفسية,السبت,10:00,11:30,مدرج أ,د. منى عبد الرحيم',
  'NUR-210,تمريض أطفال,الأحد,09:00,10:30,مدرج ج,د. سامي فؤاد',
  'NUR-211,نساء وتوليد,يوم غير معروف,09:00,10:00,مدرج د,'
].join('\n');

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(APP_PORT), DATABASE_PATH: DB,
      APP_SECRET: 'shots6-secret-shots6-secret-0123456789',
      ADMIN_PASSWORD: 'admin-shots6-123', SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', MAIL_MODE: 'dev', NOTIFY_EMAIL: '0',
      BACKUP_DIR: BACKUPS, BACKUP_HOUR: '0', BACKUP_KEEP: '14'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 150; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) break; } catch (e) {}
    await sleep(120);
  }

  /* ---------- بيانات واقعية ---------- */
  const admin = client();
  const affairs = client();
  const fac = client();
  await admin('/login', { form: { username: 'admin', password: 'admin-shots6-123', door: 'admin' } });
  await admin('/admin/users', { form: { name: 'د. منى عبد الرحيم', username: 'shotfac6', role: 'faculty', password: 'shot-fac-1' } });
  await admin('/admin/users', { form: { name: 'د. طارق فؤاد', username: 'shotfac6b', role: 'faculty', password: 'shot-fac-9' } });
  await fac('/login', { form: { username: 'shotfac6', password: 'shot-fac-1', door: 'faculty' } });
  await fac('/password', { form: { current: 'shot-fac-1', next: 'shot-fac-2', confirm: 'shot-fac-2' } });

  const db = require('better-sqlite3')(DB, { readonly: true });
  const facId = db.prepare("SELECT id FROM users WHERE username = 'shotfac6'").get().id;
  const fac2Id = db.prepare("SELECT id FROM users WHERE username = 'shotfac6b'").get().id;
  await admin('/lectures', { form: { code: 'NUR-201', name: 'تمريض باطني وجراحي', owner_user_id: String(facId) } });
  await admin('/lectures', { form: { code: 'NUR-205', name: 'صحة نفسية', owner_user_id: String(facId) } });
  await admin('/lectures', { form: { code: 'NUR-212', name: 'إدارة التمريض', owner_user_id: String(fac2Id) } });
  const lec = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-201'").get();
  const lec2 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-205'").get();
  const lec3 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-212'").get();

  await affairs('/login', { form: { username: '123456789', password: '123456789', door: 'affairs' } });
  await affairs('/affairs/roster/' + lec.id + '/import', { form: { csv: ROSTER, filename: 'nur201.csv' } });
  await affairs('/affairs/roster/' + lec2.id + '/import', { form: { csv: ROSTER, filename: 'nur205.csv' } });
  await affairs('/affairs/roster/' + lec3.id + '/import', { form: { csv: ROSTER, filename: 'nur212.csv' } });

  for (let i = 1; i <= 5; i++) {
    const r = await fac('/sessions', { form: { lecture_id: String(lec.id), title: 'المحاضرة ' + i + ' — القياسات الحيوية', hall: 'مدرج ب' } });
    const sid = (r.location || '').split('/session/')[1];
    if (!sid) continue;
    const present = i === 5 ? ['40100001', '40100002', '40100003', '40100004']
      : i === 4 ? ['40100001', '40100003'] : ['40100001', '40100002', '40100003', '40100004', '40100005'];
    for (const st of present) await fac('/api/session/' + sid + '/mark', { json: { studentId: st } });
    await fac('/api/session/' + sid + '/close', { json: {} });
  }
  for (let i = 1; i <= 3; i++) {
    const r = await fac('/sessions', { form: { lecture_id: String(lec2.id), title: 'محاضرة صحة نفسية ' + i, hall: 'مدرج أ' } });
    const sid = (r.location || '').split('/session/')[1];
    if (!sid) continue;
    for (const st of ['40100001', '40100002', '40100005', '40100006']) await fac('/api/session/' + sid + '/mark', { json: { studentId: st } });
    await fac('/api/session/' + sid + '/close', { json: {} });
  }

  /* النسخ الاحتياطي: نسخة تلقائية عند التشغيل + نسختين يدوية */
  await admin('/admin/system/backups/now', { form: {} });
  await admin('/admin/system/backups/now', { form: {} });

  /* استيراد الجدول (عشان صفحة التقرير تبان) */
  const importResult = await admin('/admin/timetable/import', { form: { csv: TIMETABLE, filename: 'term-2026-1.csv' } });

  /* ---------- Chrome ---------- */
  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/cdp-shots6-${Date.now()}`,
    '--window-size=1400,1000', 'about:blank'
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

  const evaluate = async (expr) => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    return r.result && r.result.value;
  };
  const goto = async (url, width = 1400) => {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 });
    await cdp.send('Page.navigate', { url });
    await sleep(900);
    const h = await evaluate('Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width, height: Math.min(Math.max(Number(h) || 1000, 700), 3200), deviceScaleFactor: 1, mobile: width < 600
    });
    await sleep(250);
  };
  const shot = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(data, 'base64'));
    console.log('shot', name);
  };
  const login = async (form) => {
    const body = JSON.stringify(Object.entries(form).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'));
    return evaluate(`fetch('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:${body},redirect:'manual'}).then(r=>r.status)`);
  };

  await goto(BASE + '/login?role=admin');
  console.log('login admin', await login({ username: 'admin', password: 'admin-shots6-123', door: 'admin' }));
  await goto(BASE + '/stats');
  await shot('01-stats-admin');
  await goto(BASE + '/admin/system');
  await shot('02-system-backups');
  await goto(BASE + '/admin/timetable/import');
  await shot('03-timetable-import-form');

  /* صفحة نتيجة الاستيراد: بنكتب HTML اللي رجع من الـ POST في نفس الصفحة */
  const html = JSON.stringify(importResult.text);
  await evaluate(`document.open();document.write(${html});document.close();`);
  await sleep(500);
  const h2 = await evaluate('Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: Math.min(Math.max(Number(h2) || 1000, 700), 3200), deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await shot('04-timetable-import-result');

  await goto(BASE + '/login?role=faculty');
  console.log('login faculty', await login({ username: 'shotfac6', password: 'shot-fac-2', door: 'faculty' }));
  await goto(BASE + '/stats');
  await shot('05-stats-faculty');

  /* إدارة المواد (مدير) */
  await goto(BASE + '/login?role=admin');
  console.log('login admin 2', await login({ username: 'admin', password: 'admin-shots6-123', door: 'admin' }));
  await admin('/courses/' + lec.id + '/teachers', { form: { user_id: String(fac2Id) } });
  await goto(BASE + '/courses');
  await shot('09-courses-list');
  await goto(BASE + '/courses/' + lec.id);
  await shot('10-course-edit-doctors');

  await goto(BASE + '/login?role=affairs');
  console.log('login affairs', await login({ username: '123456789', password: '123456789', door: 'affairs' }));
  await goto(BASE + '/stats');
  await shot('06-stats-affairs');

  /* صفحة الحضور من كود QR — على موبايل، والطالب داخل بالفعل */
  const qr = await fac('/sessions', { form: { lecture_id: String(lec.id), title: 'محاضرة QR — القياسات الحيوية', hall: 'مدرج ب' } });
  const qrSession = (qr.location || '').split('/session/')[1];
  const qrData = await fac('/api/session/' + qrSession + '/qr', { method: 'GET' });
  let token = '';
  try { token = JSON.parse(qrData.text).token; } catch (e) {}
  await goto(BASE + '/student/login', 390);
  console.log('login student', await evaluate(`fetch('/student/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'academic_number=40100005&national_id=30101011234559',redirect:'manual'}).then(r=>r.status)`));
  await goto(BASE + '/c/' + token, 390);
  await sleep(1200);
  await shot('07-student-one-tap-checkin');
  await evaluate(`document.querySelector('#sub') && document.querySelector('#sub').click()`);
  await sleep(1200);
  await shot('08-student-checkin-success');

  cdp.close();
  chrome.kill();
  server.kill();
  await sleep(300);
  db.close();
  console.log('done → ' + OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
