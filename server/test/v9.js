'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v9: الأدوار الجديدة (مدير شؤون الطلاب / وكيل الكلية / عميد الكلية)،
 * صلاحيات العرض للإشراف، تغيير كلمة المرور، إعادة التعيين، وأول دخول للطالب.
 * التشغيل: node test/v9.js   أو   DATABASE_URL=postgres://… node test/v9.js
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V9 || 4691);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v9-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
process.env.APP_SECRET = 'v9-secret-v9-secret-v9-secret-0123456789';
const ADMIN_PASS = 'admin-v9-test-123';
const SECRET = 'v9-secret-v9-secret-v9-secret-0123456789';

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
    else if (opts.json) { body = JSON.stringify(opts.json); headers['content-type'] = 'application/json'; }
    const res = await fetch(BASE + p, { method: opts.method || (opts.form !== undefined || body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8'), buf, jar };
  };
}

const ROSTER = [
  '"academic_number","name","level","national_id","email"',
  '"20236001","نور محمد","الأول","30101010000031","n9@example.com"',
  '"20236002","خالد سمير","الأول","30101010000032","k9@example.com"'
].join('\n');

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

  /* ---------- 1) الأدوار الجديدة ---------- */
  console.log('\n1) الأدوار الجديدة');
  const roles = [
    ['am9', 'affairs_manager', 'مدير شؤون الطلاب'],
    ['vd9', 'vice_dean', 'وكيل الكلية'],
    ['dn9', 'dean', 'عميد الكلية'],
    ['fac9', 'faculty', 'عضو هيئة تدريس']
  ];
  for (const [u, role] of roles) {
    r = await admin('/admin/users', { form: { name: 'أ. ' + u, username: u, role, password: u + '-pass-1' } });
    check('إنشاء حساب ' + role, r.status === 302, r.status);
  }
  const labels = require('../src/users').ROLE_LABEL;
  check('أسماء الأدوار عربية', labels.affairs_manager === 'مدير شؤون الطلاب' && labels.vice_dean === 'وكيل الكلية' && labels.dean === 'عميد الكلية', labels);

  const am = client();
  r = await am('/login', { form: { username: 'am9', password: 'am9-pass-1', door: 'affairs' } });
  check('مدير شئون الطلاب بيدخل من بوابته', r.status === 302 && r.location === '/password', r.location);
  await am('/password', { form: { current: 'am9-pass-1', next: 'am9-pass-2', confirm: 'am9-pass-2' } });
  r = await am('/affairs');
  check('وبيوصل صفحة شئون الطلاب', r.status === 200, r.status);

  const vd = client();
  r = await vd('/login', { form: { username: 'vd9', password: 'vd9-pass-1', door: 'admin' } });
  check('وكيل الكلية بيدخل', r.status === 302 && r.location === '/password', r.location);
  await vd('/password', { form: { current: 'vd9-pass-1', next: 'vd9-pass-2', confirm: 'vd9-pass-2' } });

  const dn = client();
  r = await dn('/login', { form: { username: 'dn9', password: 'dn9-pass-1', door: 'admin' } });
  check('عميد الكلية بيدخل', r.status === 302 && r.location === '/password', r.location);
  await dn('/password', { form: { current: 'dn9-pass-1', next: 'dn9-pass-2', confirm: 'dn9-pass-2' } });

  /* ---------- 2) صلاحيات الإشراف: عرض بس ---------- */
  console.log('\n2) صلاحيات الإشراف (قراءة فقط)');
  const facId = db.prepare("SELECT id FROM users WHERE username = 'fac9'").get().id;
  await admin('/lectures', { form: { code: 'NUR-901', name: 'تمريض باطني', owner_user_id: String(facId), level: '1' } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-901'").get();
  await admin('/affairs/roster/' + lecture.id + '/import', { form: { csv: ROSTER, filename: 'r.csv' } });
  check('كشف المادة اترفع', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n === 2);

  for (const [who, c] of [['وكيل الكلية', vd], ['عميد الكلية', dn]]) {
    r = await c('/stats');
    check(who + ' بيشوف الإحصائيات', r.status === 200, r.status);
    r = await c('/affairs/deprived');
    check(who + ' بيشوف كشف الحرمان', r.status === 200, r.status);
    r = await c('/affairs/reports');
    check(who + ' بيشوف التقارير', r.status === 200, r.status);
    r = await c('/affairs/letters');
    check(who + ' بيشوف الخطابات', r.status === 200, r.status);
    r = await c('/admin/doctors');
    check(who + ' بيدخل إدارة الدكاترة', r.status === 200, r.status);
    r = await c('/admin/users');
    check(who + ' بيدخل حسابات الموظفين', r.status === 200, r.status);
    r = await c('/affairs');
    check(who + ' بيدخل شئون الطلاب', r.status === 200, r.status);
  }
  r = await vd('/affairs/students/20236002/reset-password', { form: {} });
  check('وكيل الكلية بيعمل إعادة تعيين', r.status === 302 && String(r.location).includes('notice='), r.location);
  r = await dn('/admin/doctors', { form: { name: 'د. عميد', username: 'dn_doc9', title: 'مدرس', department: 'التمريض', courses: [] } });
  check('العميد بيعمل دكتور', r.status === 200, r.status);

  /* ---------- 3) تغيير كلمة المرور ---------- */
  console.log('\n3) تغيير كلمة المرور');
  r = await vd('/password', { form: { current: 'غلط-خالص', next: 'vd9-pass-3', confirm: 'vd9-pass-3' } });
  check('كلمة المرور الحالية الغلط بتترفض', r.status === 302 && String(r.location).includes('e='), r.location);
  r = await vd('/password', { form: { current: 'vd9-pass-2', next: 'vd9-pass-3', confirm: 'vd9-pass-3' } });
  check('التغيير بكلمة المرور الصح بينجح', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  const vdOld = client();
  r = await vdOld('/login', { form: { username: 'vd9', password: 'vd9-pass-2', door: 'admin' } });
  check('كلمة المرور القديمة مابقتش تدخل', r.status === 401, r.status);
  const vdNew = client();
  r = await vdNew('/login', { form: { username: 'vd9', password: 'vd9-pass-3', door: 'admin' } });
  check('والجديدة بتدخل', r.status === 302 && r.location !== '/password', r.location);

  /* ---------- 4) أول دخول للطالب + إعادة التعيين ---------- */
  console.log('\n4) الطالب: أول دخول وإعادة التعيين');
  const stu = client();
  r = await stu('/student/login', { form: { academic_number: '20236001', national_id: '30101010000031' } });
  check('أول دخول بالرقم القومي بيروح لكلمة المرور', r.status === 302 && r.location === '/me/password', r.location);
  r = await stu('/me');
  check('ومش قادر يفتح صفحته قبل ما يحط كلمة مرور', r.status === 302 && r.location === '/me/password', r.location);
  r = await stu('/me/password', { form: { current: 'رقم-غلط', next: 'nour-pass-1', confirm: 'nour-pass-1' } });
  check('كلمة المرور الحالية الغلط بتترفض', r.status === 302 && String(r.location).includes('e='), r.location);
  r = await stu('/me/password', { form: { current: '20236001', next: 'nour-pass-1', confirm: 'nour-pass-1' } });
  check('تغيير كلمة المرور بالرقم الجامعي بينجح', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  r = await stu('/me');
  check('وبعدها بيفتح صفحته', r.status === 200, r.status);
  const stuPw = client();
  r = await stuPw('/student/login', { form: { academic_number: '20236001', national_id: 'nour-pass-1' } });
  check('الدخول بقى بكلمة المرور الجديدة', r.status === 302 && r.location === '/me', r.location);
  const stuNid = client();
  r = await stuNid('/student/login', { form: { academic_number: '20236001', national_id: '30101010000031' } });
  check('الرقم القومي مابقاش يدخل بعد ما حط كلمة مرور', r.status === 401, r.status);

  /* طالب برقم قومي فيه حروف: لازم يدخل ويحطّ كلمة مرور */
  const wdb9 = pg.pgEnabled ? db : new (require('better-sqlite3'))(DB);
  const S9 = require('../src/students');
  const f9 = S9.nationalIdFields('P08544745');
  wdb9.prepare(`INSERT INTO students (id, name, status, active, source, national_id_hash, national_id_hash_alt, national_id_tail)
    VALUES ('20236009', 'طالب حروف', 'active', 1, 'roster', ?, ?, ?)`)
    .run(f9.national_id_hash, f9.national_id_hash_alt, f9.national_id_tail);
  const stuLetter = client();
  r = await stuLetter('/student/login', { form: { academic_number: '20236009', national_id: 'P08544745' } });
  check('رقم قومي فيه حروف بيدخل', r.status === 302 && r.location === '/me/password', r.location);
  r = await stuLetter('/me/password', { form: { current: 'P08544745', next: 'letters-pass-1', confirm: 'letters-pass-1' } });
  check('وبيحطّ كلمة مرور والرقم القومي هو «الحالية»', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  r = await stuLetter('/me');
  check('وبيوصل صفحته', r.status === 200, r.status);

  /* إعادة تعيين من مدير شئون الطلاب */
  r = await am('/affairs/students/20236001/reset-password', { form: {} });
  check('مدير شئون الطلاب بيعمل إعادة تعيين', r.status === 302 && String(r.location).includes('notice='), r.location);
  const stuReset = client();
  r = await stuReset('/student/login', { form: { academic_number: '20236001', national_id: '20236001' } });
  check('بعد الإعادة الدخول بالرقم الجامعي وبيتطلب تغيير', r.status === 302 && r.location === '/me/password', r.location);
  r = await stuReset('/me/password', { form: { current: '20236001', next: 'nour-pass-2', confirm: 'nour-pass-2' } });
  check('ويغيّرها تاني', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  const stuOld = client();
  r = await stuOld('/student/login', { form: { academic_number: '20236001', national_id: 'nour-pass-1' } });
  check('كلمة المرور القديمة بعد الإعادة مابقتش تدخل', r.status === 401, r.status);
  const stuFinal = client();
  r = await stuFinal('/student/login', { form: { academic_number: '20236001', national_id: 'nour-pass-2' } });
  check('والجديدة بتدخل عادي', r.status === 302 && r.location === '/me', r.location);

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
