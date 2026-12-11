'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v13: البيانات التجريبية لكل الأدوار + الحذف بضغطة.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V13 || 4699);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v13-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'v13-secret-v13-secret-v13-secret-0123456789';
process.env.APP_SECRET = SECRET;
const ADMIN_PASS = 'admin-v13-test-123';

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
      BACKUP_ENABLED: '0', SEED_DEMO_ACCOUNTS: '1', PUBLIC_URL: BASE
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

  console.log('\nأ) البذرة التجريبية');
  const roles = ['faculty', 'dept_coordinator', 'affairs', 'affairs_manager', 'dean', 'vice_dean'];
  roles.forEach((role) => {
    const row = db.prepare('SELECT * FROM users WHERE role = ? AND is_demo = 1').get(role);
    check('حساب تجريبي لدور ' + role, !!row, role);
    if (row) {
      check('  ومعلّم إنه تجريبي وبيتطلب تغيير كلمة المرور', Number(row.is_demo) === 1 && Number(row.must_change_password) === 1);
    }
  });
  const demoStudents = db.prepare('SELECT * FROM students WHERE is_demo = 1 ORDER BY id').all();
  check('٣ طلبة تجريبيين', demoStudents.length === 3, demoStudents.map((s) => s.id));
  const demoLec = db.prepare("SELECT * FROM lectures WHERE is_demo = 1").get();
  check('مادة تجريبية بخطة جلسات', demoLec && Number(demoLec.planned_theory) === 10,
    demoLec && { t: demoLec.planned_theory, p: demoLec.planned_practical });
  const demoSessions = db.prepare('SELECT * FROM sessions WHERE is_demo = 1').all();
  const demoClosed = demoSessions.filter((x) => x.status === 'closed');
  const demoOpen = demoSessions.filter((x) => x.status === 'open');
  check('جلسات تجريبية بحضور', demoClosed.length === 3 && demoOpen.length === 1 &&
    db.prepare('SELECT COUNT(*) n FROM attendance WHERE is_demo = 1').get().n > 0,
    { closed: demoClosed.length, open: demoOpen.length });
  const excuse = db.prepare("SELECT * FROM excuses WHERE is_demo = 1").get();
  check('عذر تجريبي مستني الموافقة', excuse && excuse.status === 'pending', excuse && excuse.status);

  console.log('\nب) النِسب والإنذارات على البيانات التجريبية');
  const ATT = require('../src/attendance');
  const rep = ATT.courseReport(demoLec.id);
  const nour = rep.students.find((s) => s.id === '99900001');
  const samy = rep.students.find((s) => s.id === '99900002');
  check('نور عند ١٠٪ (إنذار أول)', nour && nour.absencePct === 10 && nour.status === 'warn1', nour && { p: nour.absencePct, s: nour.status });
  check('سامي عدّى ٢٥٪ (حرمان)', samy && samy.absencePct >= 25 && samy.status !== 'ok', samy && { p: samy.absencePct, s: samy.status });
  const auto = db.prepare('SELECT COUNT(*) n FROM auto_warnings').get().n;
  check('الإنذارات التلقائية اشتغلت على البيانات التجريبية', auto >= 2, auto);

  console.log('\nج) الدخول بكل دور');
  const DEMOSEED = require('../src/demo-seed');
  const SETUP = require('../src/setup-links');
  for (const spec of DEMOSEED.DEMO_USERS) {
    const link = SETUP.create({ username: spec.username, hours: 1 }, { username: 'admin' });
    check('رابط إعداد لـ ' + spec.username, link.ok === true, link.error);
    const c = client();
    r = await c('/setup/' + link.token, { form: { password: 'demo-' + spec.username + '-1', confirm: 'demo-' + spec.username + '-1' } });
    check('  وضبط كلمة المرور', r.status === 200, r.status);
    const door = spec.role === 'faculty' || spec.role === 'dept_coordinator' ? 'faculty'
      : spec.role === 'affairs' || spec.role === 'affairs_manager' ? 'affairs' : 'admin';
    const c2 = client();
    r = await c2('/login', { form: { username: spec.username, password: 'demo-' + spec.username + '-1', door } });
    check('  وبيدخل', r.status === 302 && r.location !== '/password', { s: r.status, l: r.location });
  }

  console.log('\nد) الحذف بضغطة');
  r = await admin('/admin/system');
  check('صفحة النظام فيها بلوك البيانات التجريبية', r.status === 200 && r.text.includes('البيانات التجريبية'), r.status);
  r = await admin('/admin/demo/purge', { form: {} });
  check('الحذف رجع بصفحة', r.status === 302, r.status);
  check('مفيش حسابات تجريبية', db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n === 0);
  check('مفيش طلبة تجريبيين', db.prepare('SELECT COUNT(*) n FROM students WHERE is_demo = 1').get().n === 0);
  check('مفيش مواد تجريبية', db.prepare('SELECT COUNT(*) n FROM lectures WHERE is_demo = 1').get().n === 0);
  check('مدير البرنامج الحقيقي لسه موجود', db.prepare("SELECT id FROM users WHERE username = 'admin'").get() !== undefined);

  r = await admin('/admin/demo/seed', { form: {} });
  check('التجهيز التاني بيرجّع البيانات', db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n === 6);

  try { server.kill('SIGTERM'); } catch (e) {}
  await sleep(200);
  console.log('\n' + (fail ? '❌' : '✅') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('فشل: ' + failures.join(' · '));
    if (out) console.log('سجل السيرفر:\n' + out.slice(-2500));
    process.exit(1);
  }
}

main().catch((err) => { console.error('خطأ في الاختبار:', err); process.exit(1); });
