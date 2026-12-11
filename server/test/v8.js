'use strict';
/**
 * اختبارات v8 (الجزء الأول): العتبات · النسبة بالساعات والأنواع · حالة المنسحب (W) · شاشة الطالب
 * التشغيل: node test/v8.js   أو   DATABASE_URL=postgres://… node test/v8.js
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V8 || 4681);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v8-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const ADMIN_PASS = 'admin-v8-test-123';
const SECRET = 'v8-secret-v8-secret-v8-secret-0123456789';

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
  '"20235001","سلمى محمود","الأول","30101010000011","s8@example.com"',
  '"20235002","يوسف عبد الرحمن","الأول","30101010000012","y8@example.com"',
  '"20235003","مريم أحمد","الأول","30101010000013","m8@example.com"'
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
  const faculty = client();
  const student = client();

  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. هدى سامي', username: 'doc8', role: 'faculty', password: 'doc8-pass-1' } });
  r = await faculty('/login', { form: { username: 'doc8', password: 'doc8-pass-1', door: 'faculty' } });
  await faculty('/password', { form: { current: 'doc8-pass-1', next: 'doc8-pass-2', confirm: 'doc8-pass-2' } });
  const docId = db.prepare("SELECT id FROM users WHERE username = 'doc8'").get().id;
  await admin('/lectures', { form: { code: 'NUR-401', name: 'جراحة', owner_user_id: String(docId), level: '1' } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-401'").get();
  await admin('/affairs/roster/' + lecture.id + '/import', { form: { csv: ROSTER, filename: 'r.csv' } });
  check('الكشف اترفع', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n === 3);

  /* ---------- A) العتبات ---------- */
  console.log('\nA) عتبات اللائحة');
  const REG = require('../src/regulation');
  const t0 = REG.collegeThresholds();
  check('الافتراضي ١٠ / ١٥ / ٢٥', t0.warn1 === 10 && t0.warn2 === 15 && t0.deprive === 25, t0);
  r = await admin('/admin/settings/thresholds', { form: { warn1: '12', warn2: '18', deprive: '30' } });
  check('حفظ عتبات الكلية رجع بصفحة', r.status === 302 && String(r.location).includes('notice='), r.status);
  const t1 = REG.collegeThresholds();
  check('العتبات اتغيرت', t1.warn1 === 12 && t1.warn2 === 18 && t1.deprive === 30, t1);
  r = await admin('/admin/settings/thresholds', { form: { warn1: '30', warn2: '18', deprive: '20' } });
  check('ترتيب غلط بيترفض', String(r.location).includes('e='), r.location);
  check('العتبات ما اتغيرتش بعد الرفض', REG.collegeThresholds().warn1 === 12);
  r = await admin('/courses/' + lecture.id + '/thresholds', { form: { warn1: '5', warn2: '10', deprive: '20' } });
  check('عتبات المادة اتحفظت', r.status === 302 && String(r.location).includes('notice='), r.status);
  const lec2 = db.prepare('SELECT * FROM lectures WHERE id = ?').get(lecture.id);
  check('المادة بقت بعتباتها', Number(lec2.warn1_pct) === 5 && Number(lec2.deprive_pct) === 20);
  check('thresholdsFor بيرجع عتبات المادة', REG.thresholdsFor(lec2).deprive === 20, REG.thresholdsFor(lec2));
  await admin('/admin/settings/thresholds', { form: { warn1: '10', warn2: '15', deprive: '25' } });
  await admin('/courses/' + lecture.id + '/thresholds', { form: { warn1: '', warn2: '', deprive: '' } });

  /* ---------- B) النسبة بالساعات والأنواع ---------- */
  console.log('\nB) النسبة بالساعات وأنواع المحاضرات');
  const mk = async (title, kind, hours) => {
    const res = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title, hall: 'مدرج', kind, hours: String(hours) } });
    return (res.location || '').split('/session/')[1];
  };
  const s1 = await mk('نظري ١', 'نظري', 2);
  const s2 = await mk('نظري ٢', 'نظري', 2);
  const s3 = await mk('عملي ١', 'عملي', 3);
  check('الجلسات اتفتحت بأنواعها', [s1, s2, s3].every(Boolean));
  const kindsDb = db.prepare('SELECT kind, hours FROM sessions WHERE lecture_id = ? ORDER BY opened_at').all(lecture.id);
  check('النوع والساعات اتحفظوا', kindsDb.map((k) => k.kind).join(',') === 'نظري,نظري,عملي' && Number(kindsDb[2].hours) === 3, kindsDb);

  /* مريم حاضرة النظري وغايبة العملي */
  await faculty('/api/session/' + s1 + '/mark', { json: { studentId: '20235003' } });
  await faculty('/api/session/' + s2 + '/mark', { json: { studentId: '20235003' } });
  /* يوسف حاضر الكل */
  for (const sid of [s1, s2, s3]) await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20235002' } });
  for (const sid of [s1, s2, s3]) await faculty('/api/session/' + sid + '/close', { json: {} });

  const ATT = require('../src/attendance');
  const rep = ATT.courseReport(lecture.id);
  const mariam = rep.students.find((s) => s.id === '20235003');
  const youssef = rep.students.find((s) => s.id === '20235002');
  check('إجمالي الساعات ٧', mariam.hours.total === 7, mariam.hours);
  check('غياب مريم ٣ ساعات من ٧ = ٤٢.٩٪', mariam.hours.absent === 3 && mariam.absencePct === 42.9, { a: mariam.hours.absent, p: mariam.absencePct });
  check('مريم محرومة', mariam.status === 'deprived', mariam.status);
  const prac = mariam.kinds.find((k) => k.kind === 'عملي');
  const theo = mariam.kinds.find((k) => k.kind === 'نظري');
  check('العملي ١٠٠٪ والنظري ٠٪', prac.absencePct === 100 && theo.absencePct === 0, mariam.kinds);
  check('يوسف مسموح', youssef.status === 'ok' && youssef.absencePct === 0, youssef.status);
  check('نوع واحد عدّى العتبة = محروم', ATT.regulation.worstStatus([theo.status, prac.status]) === 'deprived');

  /* ---------- C) المعذور والمنسحب ---------- */
  console.log('\nC) العذر والمنسحب (W)');
  r = await student('/student/login', { form: { academic_number: '20235003', national_id: '30101010000013' } });
  check('الطالبة دخلت', r.status === 302, r.status);
  const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  r = await student('/me/excuses', { form: { session_id: s3, reason: 'عذر مرضي من المستشفى', image_base64: IMG, image_mime: 'image/png' } });
  check('العذر اتقدم', r.status === 302 && String(r.location).includes('notice='), r.status);
  const ex = db.prepare('SELECT * FROM excuses WHERE student_id = ?').get('20235003');
  const affairs = client();
  await admin('/admin/users', { form: { name: 'أ. سعاد', username: 'aff8', role: 'affairs', password: 'aff8-pass-1' } });
  await affairs('/login', { form: { username: 'aff8', password: 'aff8-pass-1', door: 'affairs' } });
  await affairs('/password', { form: { current: 'aff8-pass-1', next: 'aff8-pass-2', confirm: 'aff8-pass-2' } });
  r = await affairs('/affairs/excuses/' + ex.id + '/review', { form: { decision: 'approve', note: '' } });
  check('شئون الطلاب قبلت العذر', r.status === 302 && String(r.location).includes('notice='), r.status);

  const rep2 = ATT.courseReport(lecture.id);
  const mariam2 = rep2.students.find((s) => s.id === '20235003');
  check('العذر شال ساعات العملي من الحساب', mariam2.hours.counted === 4 && mariam2.hours.excused === 3, mariam2.hours);
  check('والحالة بقت منسحب (W) مش محروم', mariam2.status === 'withdrawn', mariam2.status);
  check('الغياب الأصلي لسه ظاهر', mariam2.rawAbsencePct === 42.9, mariam2.rawAbsencePct);

  /* ---------- G) شاشة الطالب ---------- */
  console.log('\nG) شاشة الطالب');
  r = await student('/me');
  check('صفحة الطالب بتفتح', r.status === 200, r.status);
  check('وفيها المادة والنسبة والحالة', r.text.includes('NUR-401') && r.text.includes('منسحب'), r.text.includes('NUR-401'));
  check('وفيها نوع المحاضرة في التفصيل', r.text.includes('عملي') && r.text.includes('نظري'));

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
