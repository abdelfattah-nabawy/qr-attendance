'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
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

/** دخول طالب: بيكمّل تغيير كلمة المرور الإجباري (v9) وبيرجّع رد الدخول الأصلي */
async function studentLogin(c, academic, secret) {
  const tries = [secret, academic, academic + '-pw1'];
  let res = null;
  for (const s of tries) {
    res = await c('/student/login', { form: { academic_number: academic, national_id: s } });
    if (res.status !== 401) break;
  }
  if (res && res.status === 302 && String(res.location).startsWith('/me/password')) {
    await c('/me/password', { form: { current: academic, next: academic + '-pw1', confirm: academic + '-pw1' } });
    await c('/me/password', { form: { current: tries[0], next: academic + '-pw1', confirm: academic + '-pw1' } });
  }
  return res;
}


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
  await faculty('/api/session/' + s1 + '/mark', { json: { studentId: '20235003', reason: 'تسجيل متأخر' } });
  await faculty('/api/session/' + s2 + '/mark', { json: { studentId: '20235003', reason: 'تسجيل متأخر' } });
  /* يوسف حاضر الكل */
  for (const sid of [s1, s2, s3]) await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20235002', reason: 'تسجيل متأخر' } });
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
  r = await studentLogin(student, '20235003', '30101010000013');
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

  /* ---------- J) إدارة الدكاترة + كلمة المرور المؤقتة ---------- */
  console.log('\nJ) إدارة الدكاترة');
  const docClient = client();
  const adminList = await admin('/courses');
  check('صفحة المواد بتفتح للمدير', adminList.status === 200, adminList.status);

  await admin('/lectures', { form: { code: 'MIC-202', name: 'ميكروبيولوجي', level: '1' } });
  const courses = (await admin('/courses')).text;
  const lecIds = [...courses.matchAll(/\/courses\/(\d+)\b/g)].map((m) => m[1]);
  check('فيه مواد في النظام للاختبار', lecIds.length >= 2, lecIds.length);

  r = await admin('/admin/doctors', {
    form: {
      name: 'د. آية مصطفى', username: 'aya.doc', title: 'مدرس', department: 'قسم التمريض الباطني',
      nationalId: '28501151234567', email: 'aya.doc@example.edu', phone: '01001234567', courses: []
    }
  });
  check('إنشاء دكتور رجّع صفحته', r.status === 200, r.status);
  const pwMatch = r.text.match(/font-size:18px">([A-Z0-9]{8,12})</);
  const tempPass = pwMatch ? pwMatch[1] : null;
  check('كلمة مرور مؤقتة ظهرت مرة واحدة', !!tempPass, r.text.slice(0, 200));
  check('وفيه الرتبة والقسم في الصفحة', r.text.includes('مدرس') && r.text.includes('قسم التمريض الباطني'));
  check('والرقم القومي اتخزن آخره بس', r.text.includes('•••• 4567'));

  r = await admin('/admin/doctors?q=آية');
  check('الدكتور ظاهر في القايمة بالبحث', r.status === 200 && r.text.includes('aya.doc'), r.status);
  const doctorRowId = (r.text.match(/\/admin\/doctors\/(\d+)/) || [])[1];
  check('وليه رقم في القايمة', !!doctorRowId, doctorRowId);

  // إسناد مادتين
  r = await admin('/admin/doctors/' + doctorRowId, {
    form: { name: 'د. آية مصطفى', title: 'أستاذ مساعد', department: 'قسم التمريض الباطني',
      nationalId: '', email: 'aya.doc@example.edu', phone: '01001234567',
      courses: [lecIds[0], lecIds[1]] }
  });
  check('حفظ التعديل رجّع للصفحة', r.status === 302 && String(r.location).includes('notice='), r.status);
  const DOC = require('/tmp/repo/server/src/doctors');
  const after = DOC.byId(Number(doctorRowId));
  check('الرتبة اتعدلت', after.title === 'أستاذ مساعد', after.title);
  const assigned = DOC.coursesOf(Number(doctorRowId));
  check('اتسند لمادتين', assigned.length === 2, assigned.map((c) => c.code));

  // إيقاف
  r = await admin('/admin/doctors/' + doctorRowId + '/active', { form: { active: '0' } });
  check('الإيقاف رجّع للقايمة', r.status === 302 && String(r.location).includes('notice='), r.status);
  check('الحساب بقى موقوف', Number(DOC.byId(Number(doctorRowId)).active) === 0);
  check('والمواد لسه مسندة (التاريخ محفوظ)', DOC.coursesOf(Number(doctorRowId)).length === 2);

  const docLogin = client();
  r = await docLogin('/login', { form: { username: 'aya.doc', password: tempPass, door: 'faculty' } });
  check('الحساب الموقوف مش بيدخل', r.status === 403 || r.text.includes('موقوف'), r.status);

  // تفعيل + أول دخول بكلمة المرور المؤقتة
  await admin('/admin/doctors/' + doctorRowId + '/active', { form: { active: '1' } });
  const docFirst = client();
  r = await docFirst('/login', { form: { username: 'aya.doc', password: tempPass, door: 'faculty' } });
  check('أول دخول بكلمة المرور المؤقتة بيروح لصفحة التغيير', r.status === 302 && r.location === '/password', r.location);
  r = await docFirst('/sessions');
  check('ومش قادر يفتح أي صفحة قبل التغيير', r.status === 302 && r.location === '/password', r.location + ' ' + r.status);
  r = await docFirst('/password', { form: { current: tempPass, next: 'aya-new-pass-1', confirm: 'aya-new-pass-1' } });
  check('تغيير كلمة المرور نجح', r.status === 302 && String(r.location).includes('saved=1'), r.location);
  r = await docFirst('/sessions');
  check('بعد التغيير بقى بيفتح صفحاته', r.status === 200, r.status);

  const docOld = client();
  r = await docOld('/login', { form: { username: 'aya.doc', password: tempPass, door: 'faculty' } });
  check('كلمة المرور المؤقتة مابقتش تدخل', (r.status === 200 || r.status === 401) && r.text.includes('اسم المستخدم أو كلمة المرور غير صحيحة'), r.status);
  const docNew = client();
  r = await docNew('/login', { form: { username: 'aya.doc', password: 'aya-new-pass-1', door: 'faculty' } });
  check('والجديدة بتدخل عادي', r.status === 302 && r.location !== '/password', r.location);

  // نفس المسار لحساب شئون الطلاب من الاستيراد
  const importRes = await admin('/admin/staff/import', {
    form: { mode: 'commit', text: 'الاسم,اسم المستخدم,النوع\nأ. هدى,hodaa9,affairs' }
  });
  const affPw = (importRes.text.match(/dir="ltr">([A-Z0-9]{8,12})</) || [])[1];
  check('الاستيراد ولّد كلمة مرور مؤقتة', !!affPw, importRes.status);
  const affFirst = client();
  r = await affFirst('/login', { form: { username: 'hodaa9', password: affPw, door: 'affairs' } });
  check('حساب شئون من الاستيراد بيتطلب تغيير كلمة المرور', r.status === 302 && r.location === '/password', r.location);
  r = await affFirst('/affairs');
  check('ومش قادر يفتح شئون الطلاب قبل التغيير', r.status === 302 && r.location === '/password', r.location);

  // شئون الطلاب بتشوف قايمة الدكاترة بس مش بتعدّل
  const affView = client();
  await affView('/login', { form: { username: 'hodaa9', password: affPw, door: 'affairs' } });
  await affView('/password', { form: { current: affPw, next: 'hodaa-pass-2', confirm: 'hodaa-pass-2' } });
  r = await affView('/admin/doctors');
  check('شئون الطلاب بتفتح قايمة الدكاترة', r.status === 200 && r.text.includes('aya.doc'), r.status);
  r = await affView('/admin/doctors/new');
  check('بس مش بتفتح إضافة دكتور', r.status === 403, r.status);

  /* ---------- D) كشف المحرومين PDF ---------- */
  console.log('\nD) كشف المحرومين PDF');
  r = await admin('/courses/' + lecture.id + '/deprived.pdf');
  check('كشف المحرومين بيتولد', r.status === 200 && r.buf.slice(0, 4).toString() === '%PDF', r.status);
  check('ونوعه PDF', String(r.headersType || '').includes('pdf') || r.buf.length > 1000, r.buf.length);
  r = await faculty('/courses/' + lecture.id + '/deprived.pdf');
  check('دكتور المادة بيفتح الكشف', r.status === 200 && r.buf.slice(0, 4).toString() === '%PDF', r.status);
  await admin('/lectures', { form: { code: 'PHM-303', name: 'فارماكولوجي', level: '1' } });
  const otherLec = db.prepare("SELECT * FROM lectures WHERE code = 'PHM-303'").get();
  r = await docNew('/courses/' + otherLec.id + '/deprived.pdf');
  check('دكتور مش مسند للمادة مابيفتحهاش', r.status === 403, r.status);

  /* ---------- H) خطاب إنذار مرقّم ---------- */
  console.log('\nH) خطاب الإنذار');
  r = await affView('/affairs/students/20235003/letter', { form: { kind: 'warn', guardian: 'محمود السيد', note: 'يرجى المتابعة' } });
  check('الخطاب اتصدر PDF', r.status === 200 && r.buf.slice(0, 4).toString() === '%PDF', r.status);
  const LET = require('../src/letters');
  const letters = LET.list({ studentId: '20235003' });
  check('الخطاب اتسجل برقم مسلسل', letters.length >= 1 && Number(letters[0].seq) > 0, letters.map((l) => l.seq));
  check('والرقم بيتكتب بالشكل الصحيح', /^\d{4}-\d{4}$/.test(LET.letterNo(letters[0])), LET.letterNo(letters[0]));
  r = await affView('/affairs/letters');
  check('صفحة الخطابات بتعرض الخطاب', r.status === 200 && r.text.includes(LET.letterNo(letters[0])), r.status);
  r = await affView('/affairs/letters/' + letters[0].id + '.pdf');
  check('والخطاب بيتحمّل تاني', r.status === 200 && r.buf.slice(0, 4).toString() === '%PDF', r.status);
  r = await affView('/affairs/students/20235002/letter', { form: { kind: 'deprive', guardian: '', note: '' } });
  const letters2 = LET.list({ studentId: '20235002' });
  check('خطاب الحرمان بياخد رقم جديد', r.status === 200 && letters2[0].kind === 'deprive' && Number(letters2[0].seq) > 0, letters2[0] && letters2[0].seq);

  /* ---------- E) تسجيل من جهاز المحاضر ---------- */
  console.log('\nE) تسجيل من جهاز المحاضر (kiosk)');
  const kioskSession = (await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'كشوف سريعة', kind: 'نظري', hours: '2' } })).location.split('/session/')[1];
  r = await faculty('/session/' + kioskSession + '/kiosk');
  check('صفحة الكشوف بتفتح للمحاضر', r.status === 200 && r.text.includes('20235001'), r.status);
  r = await faculty('/session/' + kioskSession + '/kiosk', { form: { action: 'all' } });
  check('زر «الكل حاضر» سجّل الكشف كله', r.status === 302, r.status);
  const kioskRows = db.prepare('SELECT student_id, method FROM attendance WHERE session_id = ?').all(kioskSession);
  check('التلاتة اتسجلوا بطريقة kiosk', kioskRows.length === 3 && kioskRows.every((x) => x.method === 'kiosk'), kioskRows);
  r = await faculty('/session/' + kioskSession + '/kiosk', { form: { students: ['20235001', '20235002'] } });
  check('إلغاء اختيار طالب شاله', db.prepare('SELECT COUNT(*) n FROM attendance WHERE session_id = ?').get(kioskSession).n === 2, r.status);
  r = await affView('/session/' + kioskSession + '/kiosk');
  check('شئون الطلاب مابيسجلوش من هنا', r.status === 403, r.status);

  /* ---------- F) ربط الجهاز ---------- */
  console.log('\nF) ربط الجهاز بحساب الطالب');
  const kioskSession2 = (await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'جلسة تانية', kind: 'نظري', hours: '1' } })).location.split('/session/')[1];
  const qr1 = await faculty('/api/session/' + kioskSession2 + '/qr');
  const token1 = JSON.parse(qr1.text).token;
  const stuDev = client();
  await studentLogin(stuDev, '20235001', '30101010000011');
  let hs = await stuDev('/api/handshake', { json: { token: token1, device: 'DEV-V8', fp: 'fp-one' } });
  let ci = await stuDev('/api/checkin', { json: { ticket: hs.text ? JSON.parse(hs.text).ticket : null, device: 'DEV-V8', fp: 'fp-one' } });
  check('أول تسجيل بيربط الجهاز', ci.status === 200 && JSON.parse(ci.text).ok === true, ci.text.slice(0, 120));
  check('الربط اتخزن على حساب الطالب',
    !!db.prepare('SELECT bound_device FROM students WHERE id = ?').get('20235001').bound_device);

  const kioskSession3 = (await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'جلسة تالتة', kind: 'نظري', hours: '1' } })).location.split('/session/')[1];
  const qr2 = await faculty('/api/session/' + kioskSession3 + '/qr');
  const token2 = JSON.parse(qr2.text).token;
  hs = await stuDev('/api/handshake', { json: { token: token2, device: 'DEV-V8', fp: 'fp-two' } });
  ci = await stuDev('/api/checkin', { json: { ticket: JSON.parse(hs.text).ticket, device: 'DEV-V8', fp: 'fp-two' } });
  check('جهاز تاني لنفس الطالب بيترفض', ci.status === 403 && JSON.parse(ci.text).reason === 'device_bound', ci.text.slice(0, 160));
  check('ورسالة الرفض عربية وواضحة', JSON.parse(ci.text).error.includes('مربوط بجهاز تاني'), JSON.parse(ci.text).error);
  r = await affView('/affairs/students/20235001/device', { form: { action: 'release' } });
  check('شئون الطلاب بيفكّوا الربط', r.status === 302 && !db.prepare('SELECT bound_device FROM students WHERE id = ?').get('20235001').bound_device, r.status);
  hs = await stuDev('/api/handshake', { json: { token: token2, device: 'DEV-V8', fp: 'fp-two' } });
  ci = await stuDev('/api/checkin', { json: { ticket: JSON.parse(hs.text).ticket, device: 'DEV-V8', fp: 'fp-two' } });
  check('بعد فكّ الربط الجهاز التاني بيسجل', ci.status === 200 && JSON.parse(ci.text).ok === true, ci.text.slice(0, 140));

  /* ---------- I) تقوية السجل ---------- */
  console.log('\nI) تقوية السجل (void + نافذة ٤٨ ساعة + منع الحذف)');
  const markTarget = '20235002';
  r = await faculty('/api/session/' + kioskSession + '/mark/' + markTarget, { method: 'DELETE' });
  check('إلغاء الحضور من غير سبب بيترفض', r.status === 400 && JSON.parse(r.text).reason === 'reason_required', r.text.slice(0, 120));
  r = await faculty('/api/session/' + kioskSession + '/mark/' + markTarget, { method: 'DELETE', json: { reason: 'تسجيل بالغلط' } });
  check('بسبب بيتلغي', r.status === 200 && JSON.parse(r.text).voided === true, r.text.slice(0, 140));
  const voids = db.prepare('SELECT * FROM attendance_voids WHERE session_id = ?').all(kioskSession);
  check('والتسجيل بيتحفظ في سجل الإلغاءات بسبب', voids.length === 1 && voids[0].void_reason === 'تسجيل بالغلط', voids.length);
  check('والتسجيل اتشال من الحضور', db.prepare('SELECT COUNT(*) n FROM attendance WHERE session_id = ? AND student_id = ?')
    .get(kioskSession, markTarget).n === 0);

  /* نافذة ٤٨ ساعة على الجلسة المقفولة (كتابة مباشرة — القاعدة في الاختبار للقراءة بس) */
  const wdb = pg.pgEnabled ? db : new (require('better-sqlite3'))(DB);
  wdb.prepare("UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 3 * 864e5).toISOString(), kioskSession);
  r = await faculty('/api/session/' + kioskSession + '/mark', { json: { studentId: markTarget, reason: 'نسيان' } });
  check('تعديل جلسة مقفولة من ٣ أيام بيترفض', r.status === 409 && JSON.parse(r.text).reason === 'closed_window', r.text.slice(0, 160));
  wdb.prepare("UPDATE sessions SET closed_at = ? WHERE id = ?").run(new Date(Date.now() - 2 * 36e5).toISOString(), kioskSession);
  r = await faculty('/api/session/' + kioskSession + '/mark', { json: { studentId: markTarget } });
  check('جلسة مقفولة من ساعتين محتاجة سبب', r.status === 400 && JSON.parse(r.text).reason === 'reason_required', r.text.slice(0, 140));
  r = await faculty('/api/session/' + kioskSession + '/mark', { json: { studentId: markTarget, reason: 'اتأخر في التسجيل' } });
  check('وبسبب بيتسجل التعديل', r.status === 200 && JSON.parse(r.text).ok === true, r.text.slice(0, 140));
  const auditRow = db.prepare("SELECT * FROM audit WHERE action = 'attendance.manual' ORDER BY id DESC LIMIT 1").get();
  check('والسبب متسجل في السجل', auditRow && String(auditRow.detail).includes('اتأخر في التسجيل'), auditRow && auditRow.detail);

  let deleteBlocked = false;
  try { db.prepare('DELETE FROM audit WHERE id = ?').run(auditRow.id); } catch (e) { deleteBlocked = true; }
  check('سجل التغييرات مابيتحذفش منه', deleteBlocked);
  check('والسجل لسه فيه الصف', !!db.prepare('SELECT id FROM audit WHERE id = ?').get(auditRow.id));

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
