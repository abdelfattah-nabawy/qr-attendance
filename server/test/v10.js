'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v10: منسق القسم — نطاق القسم، إحصائياته، وإنشاء دكاترة جوه قسمه.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V10 || 4693);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v10-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const ADMIN_PASS = 'admin-v10-test-123';
const SECRET = 'v10-secret-v10-secret-v10-secret-0123456789';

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
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8'), buf };
  };
}

const ROSTER = [
  '"academic_number","name","level","national_id","email"',
  '"20237001","آية سمير","الأول","30101010000041","a10@example.com"',
  '"20237002","عمر طارق","الأول","30101010000042","o10@example.com"'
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

  /* ---------- بيانات: قسمين ومواد ---------- */
  console.log('\nأ) التجهيز: قسمين وموادهم');
  r = await admin('/admin/users', { form: { name: 'د. هشام', username: 'fac10', role: 'faculty', password: 'fac10-pass-1' } });
  const facId = db.prepare("SELECT id FROM users WHERE username = 'fac10'").get().id;
  await admin('/lectures', { form: { code: 'MIC-101', name: 'ميكروبيولوجي', level: '1', department: 'الميكروبيولوجي', owner_user_id: String(facId) } });
  await admin('/lectures', { form: { code: 'MIC-201', name: 'مناعة', level: '2', department: 'الميكروبيولوجي' } });
  await admin('/lectures', { form: { code: 'NUR-101', name: 'تمريض باطني', level: '1', department: 'التمريض الباطني' } });
  const mic = db.prepare("SELECT * FROM lectures WHERE code = 'MIC-101'").get();
  const mic2 = db.prepare("SELECT * FROM lectures WHERE code = 'MIC-201'").get();
  const nur = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-101'").get();
  check('المواد اتضافت بأقسامها', mic.department === 'الميكروبيولوجي' && nur.department === 'التمريض الباطني');
  await admin('/affairs/roster/' + mic.id + '/import', { form: { csv: ROSTER, filename: 'r.csv' } });

  /* ---------- ب) إنشاء منسق القسم ---------- */
  console.log('\nب) حساب منسق القسم');
  r = await admin('/admin/users', { form: { name: 'د. منسق', username: 'coord10', role: 'dept_coordinator', password: 'coord10-pass-1', department: '' } });
  check('المنسق من غير قسم بيترفض', String(r.location || '').includes('e='), r.location);
  r = await admin('/admin/users', { form: { name: 'د. منسق', username: 'coord10', role: 'dept_coordinator', password: 'coord10-pass-1', department: 'الميكروبيولوجي' } });
  check('المنسق اتعمل بقسمه', r.status === 302, r.status);
  const coordRow = db.prepare("SELECT * FROM users WHERE username = 'coord10'").get();
  check('القسم اتخزن على الحساب', coordRow && coordRow.department === 'الميكروبيولوجي', coordRow && coordRow.department);

  const coord = client();
  r = await coord('/login', { form: { username: 'coord10', password: 'coord10-pass-1', door: 'faculty' } });
  check('المنسق بيدخل من بوابة هيئة التدريس', r.status === 302 && r.location === '/password', r.location);
  await coord('/password', { form: { current: 'coord10-pass-1', next: 'coord10-pass-2', confirm: 'coord10-pass-2' } });
  r = await coord('/dept');
  check('وبيوصل لوحة قسمه', r.status === 200, r.status);
  check('وفيها مواد القسم', r.text.includes('MIC-101') && r.text.includes('MIC-201'));
  check('ومابيبانش فيها مواد قسم تاني', !r.text.includes('NUR-101'));

  /* ---------- ج) حدود القسم ---------- */
  console.log('\nج) حدود القسم');
  r = await coord('/courses/' + mic.id + '/deprived.pdf');
  check('بياخد كشف المحرومين لمادة قسمه', r.status === 200 && r.buf.slice(0, 4).toString() === '%PDF', r.status);
  r = await coord('/courses/' + nur.id + '/deprived.pdf');
  check('ومابياخدش كشف مادة بره قسمه', r.status === 403, r.status);
  r = await coord('/affairs/deprived');
  check('ومابيدخلش صفحات شئون الطلاب', r.status === 403, r.status);
  r = await coord('/admin/doctors');
  check('ومابيدخلش إدارة الدكاترة العامة', r.status === 403, r.status);

  /* ---------- د) إنشاء دكتور جوه القسم ---------- */
  console.log('\nد) إنشاء دكتور في القسم');
  r = await coord('/dept/doctors/new');
  check('فورم الدكتور بيفتح للمنسق', r.status === 200 && r.text.includes('MIC-101'), r.status);
  r = await coord('/dept/doctors', {
    form: { name: 'د. رانيا', username: 'rania10', title: 'مدرس', nationalId: '28501151234567',
      email: 'rania10@example.edu', phone: '01001112223', courses: [String(mic.id)] }
  });
  check('الدكتور اتعمل', r.status === 200 && r.text.includes('كلمة المرور المؤقتة'), r.status);
  const newDoc = db.prepare("SELECT * FROM users WHERE username = 'rania10'").get();
  check('وقسمه قسم المنسق', newDoc && newDoc.department === 'الميكروبيولوجي', newDoc && newDoc.department);
  check('والمواد اتسندت', db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE user_id = ?').get(newDoc.id).n === 1);
  const pw = (r.text.match(/font-size:18px">([A-Z0-9]{8,12})</) || [])[1];
  check('وكلمة المرور المؤقتة ظهرت مرة واحدة', !!pw, r.text.slice(0, 120));

  r = await coord('/dept/doctors', {
    form: { name: 'د. غلط', username: 'wrong10', title: 'مدرس', courses: [String(nur.id)] }
  });
  check('مادة من قسم تاني بتترفض', String(r.location || '').includes('e='), r.location);
  check('والحساب ما اتعملش', !db.prepare("SELECT id FROM users WHERE username = 'wrong10'").get());

  r = await coord('/admin/users', { form: { name: 'منسق تاني', username: 'coord11', role: 'dept_coordinator', department: 'الميكروبيولوجي' } });
  check('المنسق مابيعملش منسق تاني', r.status === 403, r.status);
  r = await coord('/admin/users', { form: { name: 'شئون', username: 'aff10', role: 'affairs' } });
  check('ولا شئون طلاب', r.status === 403, r.status);
  r = await coord('/admin/doctors/' + newDoc.id, { form: { name: 'تعديل', title: 'أستاذ' } });
  check('ومابيعدّلش بيانات دكتور من صفحة الإدارة', r.status === 403, r.status);
  r = await coord('/admin/doctors/' + newDoc.id + '/active', { form: { active: '0' } });
  check('ومابيوقفش حسابات', r.status === 403, r.status);

  /* ---------- هـ) دخول الدكتور الجديد ---------- */
  console.log('\nهـ) الدكتور الجديد');
  const docC = client();
  r = await docC('/login', { form: { username: 'rania10', password: pw, door: 'faculty' } });
  check('الدكتور بيدخل بكلمة المرور المؤقتة', r.status === 302 && r.location === '/password', r.location);
  r = await docC('/lectures');
  check('ومابيوصلش صفحة قبل ما يغيّرها', r.status === 302 && r.location === '/password', r.location);
  r = await docC('/password', { form: { current: pw, next: 'rania-pass-2', confirm: 'rania-pass-2' } });
  check('وبعد التغيير بيدخل عادي', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  r = await docC('/lectures');
  check('وبيشوف مواده', r.status === 200, r.status);

  /* ---------- و) أدوار تانية زي ما هي ---------- */
  console.log('\nو) الأدوار التانية');
  const dn = client();
  await admin('/admin/users', { form: { name: 'عميد', username: 'dn10', role: 'dean', password: 'dn10-pass-1' } });
  r = await dn('/login', { form: { username: 'dn10', password: 'dn10-pass-1', door: 'admin' } });
  await dn('/password', { form: { current: 'dn10-pass-1', next: 'dn10-pass-2', confirm: 'dn10-pass-2' } });
  r = await dn('/affairs/deprived');
  check('العميد لسه بيشوف كشف الحرمان', r.status === 200, r.status);
  r = await dn('/admin/users');
  check('والعميد بقى ليه صلاحيات كاملة', r.status === 200, r.status);
  r = await dn('/dept');
  check('ومابيدخلش لوحة منسق القسم', r.status === 403, r.status);
  const am = client();
  await admin('/admin/users', { form: { name: 'مدير شئون', username: 'am10', role: 'affairs_manager', password: 'am10-pass-1' } });
  await am('/login', { form: { username: 'am10', password: 'am10-pass-1', door: 'affairs' } });
  await am('/password', { form: { current: 'am10-pass-1', next: 'am10-pass-2', confirm: 'am10-pass-2' } });
  r = await am('/affairs');
  check('مدير شئون الطلاب لسه شغال', r.status === 200, r.status);
  r = await am('/dept');
  check('ومابيدخلش لوحة منسق القسم', r.status === 403, r.status);

  /* ---------- ز) الحسابات التجريبية اتشالت + حساب كامل الصلاحيات ---------- */
  console.log('\nز) الحسابات التجريبية والحساب الكامل');
  check('مفيش حسابات موظفين تجريبية', db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n === 0);
  check('مفيش طلبة تجريبيين', db.prepare('SELECT COUNT(*) n FROM students WHERE is_demo = 1').get().n === 0);
  const demoLogin = client();
  r = await demoLogin('/student/login', { form: { academic_number: '123456789', national_id: '123456789' } });
  check('بيانات الحساب التجريبي القديم مابتدخلش', r.status === 401, r.status);

  const auth = require('../src/auth');
  const wdb2 = pg.pgEnabled ? db : new (require('better-sqlite3'))(DB);
  wdb2.prepare(`INSERT INTO users (username, password, name, role, active, must_change_password, is_demo)
    VALUES ('olddemo', ?, 'حساب تجريبي', 'admin', 1, 0, 1)`).run(auth.hashPassword('olddemo-pass-1'));
  const demoAdmin = client();
  r = await demoAdmin('/login', { form: { username: 'olddemo', password: 'olddemo-pass-1', door: 'admin' } });
  check('الحساب التجريبي القديم بيدخل قبل التقاعد', r.status === 302, r.status);
  const retired = require('../src/demo').retireDemoAccounts({ username: 'test', role: 'admin' });
  check('التقاعد وقّف الحساب التجريبي', retired.users >= 1, retired);
  const demoAdmin2 = client();
  r = await demoAdmin2('/login', { form: { username: 'olddemo', password: 'olddemo-pass-1', door: 'admin' } });
  check('وبعد التقاعد مابقاش يدخل', r.status === 403 || r.status === 401, r.status);

  wdb2.prepare(`INSERT INTO users (username, password, name, role, active, must_change_password, is_demo)
    VALUES ('hudoor_admin', ?, 'مدير الحضور', 'admin', 1, 1, 0)`).run(auth.hashPassword('hudoor-temp-pass-1'));
  const full = client();
  r = await full('/login', { form: { username: 'hudoor_admin', password: 'hudoor-temp-pass-1', door: 'admin' } });
  check('الحساب الكامل بيدخل وبيتطلب تغيير كلمة المرور', r.status === 302 && r.location === '/password', r.location);
  r = await full('/password', { form: { current: 'hudoor-temp-pass-1', next: 'hudoor-strong-2', confirm: 'hudoor-strong-2' } });
  check('وبيغيّرها', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  const facC = client();
  await facC('/login', { form: { username: 'fac10', password: 'fac10-pass-1', door: 'faculty' } });
  await facC('/password', { form: { current: 'fac10-pass-1', next: 'fac10-pass-2', confirm: 'fac10-pass-2' } });
  r = await facC('/admin/users');
  check('عضو هيئة التدريس لسه ممنوع من حسابات الموظفين', r.status === 403, r.status);
  r = await facC('/admin/doctors');
  check('وممنوع من إدارة الدكاترة', r.status === 403, r.status);
  const adminRoutes = ['/admin', '/sessions', '/courses', '/affairs', '/admin/users', '/admin/doctors', '/admin/staff/import',
    '/timetable', '/stats', '/admin/system', '/admin/setup-links',
    '/faculty', '/lectures', '/reports',
    '/affairs/attendance', '/affairs/rosters', '/affairs/warnings', '/affairs/deprived', '/affairs/excuses',
    '/affairs/reports', '/affairs/letters', '/affairs/audit'];
  for (const path of adminRoutes) {
    r = await full(path);
    check('الحساب الكامل بيفتح ' + path, r.status === 200, r.status);
  }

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
