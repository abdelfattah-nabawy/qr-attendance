'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/* تحقق إضافي: الطلاب أصحاب الأرقام القومية غير القياسية في الكشف الحقيقي يقدرون يدخلوا */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = 4610;
const BASE = 'http://127.0.0.1:' + PORT;
const DB = path.join(os.tmpdir(), 'hudoor-short-' + Date.now() + '.db');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATABASE_PATH: DB, SEED_DEMO_ACCOUNTS: '0', SELF_SIGNUP: '0',
      APP_SECRET: 'short-secret-short-secret-short-secret-1234567',
      ADMIN_PASSWORD: 'admin-short-123', NODE_ENV: 'development', MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + '/healthz')).ok) break; } catch (e) {}
    await sleep(120);
  }

  const jar = new Map();
  const cookie = () => Array.from(jar).map(([k, v]) => k + '=' + v).join('; ');
  async function post(p, body, json) {
    const headers = { cookie: cookie() };
    let payload;
    if (json) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    else { headers['content-type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(body).toString(); }
    const res = await fetch(BASE + p, { method: 'POST', headers, body: payload, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    });
    return res;
  }

  await post('/login', { username: 'admin', password: 'admin-short-123' });
  const file = process.env.ROSTER_FILE;
  const buf = fs.readFileSync(file);
  const imp = await post('/affairs/roster/import', { filebase64: buf.toString('base64'), filename: path.basename(file) }, true);
  console.log('import status', imp.status);

  const lines = fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '').split(/\r?\n/).filter(Boolean);
  const rows = lines.slice(1).map((l) => l.split(','));
  const short = rows.filter((r) => r[3].replace(/\D/g, '').length !== 14);
  console.log('أرقام غير قياسية في الملف:', short.length);
  let ok = 0;
  for (const r of short) {
    const academic = r[0].replace(/\D/g, '');
    const printed = r[3].trim();
    const digits = printed.replace(/\D/g, '');
    const forms = printed === digits ? [printed] : [printed, digits];
    let all = true;
    const results = [];
    for (const form of forms) {
      const res = await fetch(BASE + '/student/login', {
        method: 'POST', redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ academic_number: academic, national_id: form }).toString()
      });
      const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
      const loggedIn = res.status === 302 && set.some((x) => x.startsWith('hudoor_student='));
      results.push(form + ' → ' + (loggedIn ? 'دخل ✓' : 'فشل ✗ ' + res.status));
      if (!loggedIn) all = false;
    }
    if (all) ok++;
    console.log('  ' + academic + ': ' + results.join('   |   '));
  }
  console.log('النتيجة: ' + ok + '/' + short.length);

  const health = await (await fetch(BASE + '/healthz/detail')).json();
  console.log('health', JSON.stringify(health.students));
  server.kill();
  process.exit(ok === short.length ? 0 : 1);
})();
