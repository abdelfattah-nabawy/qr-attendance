'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v11: روابط إعداد كلمة المرور لمرة واحدة.
 * التشغيل: node test/v11.js   أو   DATABASE_URL=postgres://… node test/v11.js
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V11 || 4695);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v11-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const ADMIN_PASS = 'admin-v11-test-123';
const SECRET = 'v11-secret-v11-secret-v11-secret-0123456789';

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; ');
    let body;
    if (opts.form) { body = new URLSearchParams(opts.form).toString(); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const res = await fetch(BASE + p, { method: opts.method || (opts.form !== undefined ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8') };
  };
}

async function main() {
  const pg = require('./pg-helpers');
  if (pg.pgEnabled) await pg.resetDatabase();
  const server = spawn('node', ['server.js'], {
    cwd: '/tmp/repo/server',
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATABASE_PATH: DB, APP_SECRET: SECRET,
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMIN_PASS, SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', NOTIFY_EMAIL: '0',
      BACKUP_ENABLED: '0', SEED_DEMO_ACCOUNTS: '0', PUBLIC_URL: BASE
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d.toString(); });
  server.stderr.on('data', (d) => { out += d.toString(); });
  process.on('exit', () => { try { server.kill('SIGTERM'); } catch (e) {} });
  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) { /* لسه */ }
    await sleep(120);
  }

  const db = pg.openDb(DB);
  const admin = client();
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول مدير البرنامج', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. رابط', username: 'link11', role: 'faculty', password: 'link11-pass-1' } });
  await admin('/admin/users', { form: { name: 'د. تاني', username: 'other11', role: 'faculty', password: 'other11-pass-1' } });

  console.log('\nأ) توليد رابط من صفحة المدير');
  r = await admin('/admin/setup-links');
  check('صفحة روابط الإعداد بتفتح للمدير', r.status === 200, r.status);
  r = await admin('/admin/setup-links', { form: { username: 'link11', hours: '24' } });
  const url = (r.text.match(/https?:\/\/[^\s"<]+\/setup\/[A-Za-z0-9_-]+/) || [])[0];
  check('الرابط اتولد واتعرض مرة واحدة', !!url && url.includes('/setup/'), r.status);
  const token = url ? url.split('/setup/')[1] : '';

  const anon = client();
  r = await anon('/setup/' + token);
  check('الرابط بيفتح من غير تسجيل دخول', r.status === 200 && r.text.includes('حطّ كلمة المرور'), r.status);
  r = await anon('/setup/' + token, { form: { password: 'short', confirm: 'short' } });
  check('كلمة مرور قصيرة بتترفض', r.status === 400 && r.text.includes('٨ حروف'), r.status);
  r = await anon('/setup/' + token, { form: { password: 'link11-new-1', confirm: 'link11-new-2' } });
  check('تأكيد مختلف بيترفض', r.status === 400 && r.text.includes('مش متطابقين'), r.status);

  console.log('\nب) الاستخدام مرة واحدة');
  r = await anon('/setup/' + token, { form: { password: 'link11-new-1', confirm: 'link11-new-1' } });
  check('ضبط كلمة المرور نجح', r.status === 200 && r.text.includes('تم ضبط كلمة المرور'), r.status);
  r = await anon('/setup/' + token);
  check('الرابط التاني مرفوض', r.status === 410 && r.text.includes('اتستخدم قبل كده'), r.status);
  r = await anon('/setup/' + token, { form: { password: 'link11-new-9', confirm: 'link11-new-9' } });
  check('ومش ممكن يغيّر كلمة المرور تاني بيه', r.status === 410, r.status);

  const staff = client();
  r = await staff('/login', { form: { username: 'link11', password: 'link11-new-1', door: 'faculty' } });
  check('الحساب بيدخل بكلمة المرور الجديدة', r.status === 302, r.status);
  const old = client();
  r = await old('/login', { form: { username: 'link11', password: 'link11-pass-1', door: 'faculty' } });
  check('وكلمة المرور القديمة مابقتش تدخل', r.status === 401, r.status);

  console.log('\nج) الصلاحية والتقييد بحساب واحد');
  const SETUP = require('../src/setup-links');
  const created = SETUP.create({ username: 'other11', hours: 1 }, { username: 'admin' });
  check('توليد رابط لحساب تاني', created.ok === true, created.error);
  const wdb = pg.pgEnabled ? db : new (require('better-sqlite3'))(DB);
  wdb.prepare('UPDATE setup_tokens SET expires_at = ? WHERE label = ?').run(new Date(Date.now() - 60000).toISOString(), 'faculty:other11');
  r = await anon('/setup/' + created.token);
  check('الرابط المنتهي مرفوض', r.status === 410, r.status);
  r = await anon('/setup/' + created.token, { form: { password: 'other11-new-1', confirm: 'other11-new-1' } });
  check('ومش بيضبط كلمة مرور', r.status === 410, r.status);
  const otherLogin = client();
  r = await otherLogin('/login', { form: { username: 'other11', password: 'other11-pass-1', door: 'faculty' } });
  check('وحساب التاني زي ما هو', r.status === 302, r.status);

  const freshRes = await admin('/admin/setup-links', { form: { username: 'other11', hours: '24' } });
  const freshUrl = (freshRes.text.match(/https?:\/\/[^\s"<]+\/setup\/[A-Za-z0-9_-]+/) || [])[0];
  const freshToken = freshUrl ? freshUrl.split('/setup/')[1] : '';
  check('رابط جديد للحساب التاني', !!freshToken, freshRes.status);
  r = await anon('/setup/' + freshToken, { form: { password: 'link11-hack-1', confirm: 'link11-hack-1' } });
  check('رابط التاني بيغيّر حساب التاني بس', r.status === 200, r.status);
  const link11Again = client();
  r = await link11Again('/login', { form: { username: 'link11', password: 'link11-new-1', door: 'faculty' } });
  check('وحساب الأول ما اتغيّرش', r.status === 302, r.status);
  const hackTry = client();
  r = await hackTry('/login', { form: { username: 'link11', password: 'link11-hack-1', door: 'faculty' } });
  check('كلمة المرور اللي اتكتبت في رابط التاني مش شغالة على الأول', r.status === 401, r.status);

  console.log('\nد) رابط الطالب');
  const stuToken = SETUP.create({ studentId: '99999' }, { username: 'admin' });
  check('رابط لطالب مش موجود بيترفض', stuToken.ok === false, stuToken);

  console.log('\nهـ) الرابط غير الصالح');
  r = await anon('/setup/not-a-real-token');
  check('توكن غلط بيرجع صفحة رفض', r.status === 410 && r.text.includes('مش صحيح'), r.status);

  try { server.kill('SIGTERM'); } catch (e) {}
  await sleep(200);
  console.log('\n' + (fail ? '❌' : '✅') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('فشل: ' + failures.join(' · '));
    if (out) console.log('سجل السيرفر:\n' + out.slice(-2000));
    process.exit(1);
  }
}

main().catch((err) => { console.error('خطأ في الاختبار:', err); process.exit(1); });
