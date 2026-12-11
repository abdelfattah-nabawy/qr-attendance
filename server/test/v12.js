'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v12: خطة الجلسات السنوية · إنشاء مواد القسم بواسطة المنسق · الإنذارات التلقائية بالنِسب.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V12 || 4697);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v12-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'v12-secret-v12-secret-v12-secret-0123456789';
process.env.APP_SECRET = SECRET;
const ADMIN_PASS = 'admin-v12-test-123';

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
  '"20238001","هبة منصور","الأول","30101010000051","h12@example.com"',
  '"20238002","رامي فتحي","الأول","30101010000052","r12@example.com"'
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

  /* ---------- أ) خطة الجلسات والنسبة ---------- */
  console.log('\nأ) خطة الجلسات السنوية');
  await admin('/admin/users', { form: { name: 'د. خطة', username: 'fac12', role: 'faculty', password: 'fac12-pass-1', department: 'التمريض الباطني' } });
  const facId = db.prepare("SELECT id FROM users WHERE username = 'fac12'").get().id;
  await admin('/lectures', {
    form: { code: 'PLN-101', name: 'تخطيط', level: '1', department: 'التمريض الباطني',
      owner_user_id: String(facId), planned_theory: '10', planned_practical: '0' }
  });
  const lec = db.prepare("SELECT * FROM lectures WHERE code = 'PLN-101'").get();
  check('خطة النظري اتحفظت', Number(lec.planned_theory) === 10, lec && lec.planned_theory);
  await admin('/affairs/roster/' + lec.id + '/import', { form: { csv: ROSTER, filename: 'r.csv' } });
  check('الكشف اترفع', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lec.id).n === 2);

  const faculty = client();
  await faculty('/login', { form: { username: 'fac12', password: 'fac12-pass-1', door: 'faculty' } });
  await faculty('/password', { form: { current: 'fac12-pass-1', next: 'fac12-pass-2', confirm: 'fac12-pass-2' } });

  const mkSession = async (title) => {
    const res = await faculty('/sessions', { form: { lecture_id: String(lec.id), title, hall: 'مدرج', kind: 'نظري', hours: '2' } });
    return (res.location || '').split('/session/')[1];
  };
  const s1 = await mkSession('نظري ١');
  await faculty('/api/session/' + s1 + '/close', { json: {} });

  const ATT = require('../src/attendance');
  let rep = ATT.courseReport(lec.id);
  const heba = rep.students.find((s) => s.id === '20238001');
  check('الساعات المخططة ٢٠ (١٠ جلسات × ٢ ساعة)', heba.hours.planned === 20 && heba.hours.absent === 2, heba.hours);
  check('غياب ٢ ساعة من ٢٠ = ١٠٪', heba.absencePct === 10, heba.absencePct);
  check('والحالة إنذار أول', heba.status === 'warn1', heba.status);
  check('الخطة ظاهرة في التقرير', rep.plannedTotal === 20, rep.plannedTotal);

  /* ---------- ب) إنذار تلقائي عند ١٠٪ ---------- */
  console.log('\nب) الإنذار التلقائي عند ١٠٪');
  const AUTO = require('../src/auto-warnings');
  let rows = AUTO.list({ lectureId: lec.id });
  check('اتعمل إنذار آلي واحد لكل طالب', rows.filter((x) => x.level === 'warn1').length === 2, rows.length);
  check('وخطاب مرقّم لكل إنذار', rows.every((x) => x.letter_id), rows.map((x) => x.letter_id));
  const letters = require('../src/letters').list({ kind: 'warn' });
  check('الخطابات اتسجلت', letters.length >= 2, letters.length);
  const notif = db.prepare("SELECT COUNT(*) n FROM notifications WHERE lecture_id = ? AND kind = 'warn1'").get(lec.id).n;
  check('وإشعار جوه التطبيق لكل طالب', notif === 2, notif);

  const before = AUTO.list({ lectureId: lec.id }).length;
  AUTO.run(lec.id, null);
  AUTO.run(lec.id, null);
  check('إعادة التشغيل مابتكررش الإنذار', AUTO.list({ lectureId: lec.id }).length === before, AUTO.list({ lectureId: lec.id }).length);

  /* ---------- ج) ٢٥٪ = حرمان ---------- */
  console.log('\nج) الحرمان عند ٢٥٪');
  for (const title of ['نظري ٢', 'نظري ٣']) {
    const sid = await mkSession(title);
    await faculty('/api/session/' + sid + '/close', { json: {} });
  }
  rep = ATT.courseReport(lec.id);
  const heba2 = rep.students.find((s) => s.id === '20238001');
  check('٦ ساعات من ٢٠ = ٣٠٪', heba2.absencePct === 30, heba2.absencePct);
  check('والحالة بقت محروم', heba2.status === 'deprived', heba2.status);
  rows = AUTO.list({ lectureId: lec.id });
  const hebaRows = rows.filter((x) => x.student_id === '20238001');
  check('بقى ليها سجل حرمان زيادة', hebaRows.some((x) => x.level === 'deprive'), hebaRows.map((x) => x.level));
  check('ولسه سجل إنذار واحد', hebaRows.filter((x) => x.level === 'warn1').length === 1, hebaRows.length);
  check('وخطاب الحرمان اتعمل', hebaRows.filter((x) => x.level === 'deprive').every((x) => x.letter_id));

  /* ---------- د) منسق القسم: مواد القسم ---------- */
  console.log('\nد) منسق القسم والمواد');
  await admin('/admin/users', { form: { name: 'منسق', username: 'coord12', role: 'dept_coordinator', password: 'coord12-pass-1', department: 'التمريض الباطني' } });
  await admin('/admin/users', { form: { name: 'د. تاني', username: 'other12', role: 'faculty', password: 'other12-pass-1', department: 'الميكروبيولوجي' } });
  await admin('/lectures', { form: { code: 'OTH-101', name: 'مادة قسم تاني', level: '1', department: 'الميكروبيولوجي' } });
  const otherLec = db.prepare("SELECT * FROM lectures WHERE code = 'OTH-101'").get();
  const coord = client();
  await coord('/login', { form: { username: 'coord12', password: 'coord12-pass-1', door: 'faculty' } });
  await coord('/password', { form: { current: 'coord12-pass-1', next: 'coord12-pass-2', confirm: 'coord12-pass-2' } });

  r = await coord('/dept/courses/new');
  check('فورم مادة القسم بيفتح للمنسق', r.status === 200, r.status);
  r = await coord('/dept/courses', {
    form: { code: 'NEW-101', name: 'مادة جديدة', level: '2', planned_theory: '12', planned_practical: '6' }
  });
  check('المنسق بيعمل مادة في قسمه', r.status === 302 && String(r.location).includes('notice='), { s: r.status, l: r.location, body: r.text.slice(0, 200) });
  const newLec = db.prepare("SELECT * FROM lectures WHERE code = 'NEW-101'").get();
  check('والقسم اتفرض من حسابه', newLec && newLec.department === 'التمريض الباطني', newLec && newLec.department);
  check('وخطة الجلسات اتحفظت', Number(newLec.planned_theory) === 12 && Number(newLec.planned_practical) === 6);

  r = await coord('/dept/courses', { form: { code: 'BAD-101', name: 'مادة قسم تاني', department: 'الميكروبيولوجي' } });
  check('قسم تاني في الفورم مابيتاخدش', db.prepare("SELECT department FROM lectures WHERE code = 'BAD-101'").get().department === 'التمريض الباطني');

  const otherDoc = db.prepare("SELECT id FROM users WHERE username = 'other12'").get().id;
  const myDoc = db.prepare("SELECT id FROM users WHERE username = 'fac12'").get().id;
  r = await coord('/dept/courses/' + newLec.id, { form: { code: 'NEW-101', name: 'مادة جديدة', level: '2', teachers: [String(myDoc)] } });
  check('المنسق بيسند دكتور من قسمه', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('والإسناد اتحفظ', db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?').get(newLec.id, myDoc).n === 1);
  r = await coord('/dept/courses/' + newLec.id, { form: { code: 'NEW-101', name: 'مادة جديدة', level: '2', teachers: [String(otherDoc)] } });
  check('ومابيسندش دكتور من قسم تاني', String(r.location || '').includes('e='), r.location);
  r = await coord('/dept/courses/' + otherLec.id, { form: { code: 'OTH-101', name: 'تعديل ممنوع' } });
  check('ومابيعدّلش مادة قسم تاني', r.status === 403 || String(r.location || '').includes('e='), { s: r.status, l: r.location });

  /* ---------- هـ) شئون الطلاب زي ما هي ---------- */
  console.log('\nهـ) شئون الطلاب');
  const am = client();
  await admin('/admin/users', { form: { name: 'شئون ١٢', username: 'aff12', role: 'affairs', password: 'aff12-pass-1' } });
  await am('/login', { form: { username: 'aff12', password: 'aff12-pass-1', door: 'affairs' } });
  await am('/password', { form: { current: 'aff12-pass-1', next: 'aff12-pass-2', confirm: 'aff12-pass-2' } });
  r = await am('/courses');
  check('شئون الطلاب بيديروا المواد', r.status === 200, r.status);
  r = await am('/affairs/warnings');
  check('وصفحة الإنذارات بتعرض الحالة من المحرك الآلي', r.status === 200 && r.text.includes('نسبة الغياب') && r.text.includes('/affairs/letters/'), r.status);
  r = await am('/courses/' + lec.id);
  check('وبيفتحوا المادة', r.status === 200, r.status);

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
