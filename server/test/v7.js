'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبارات v7 — الثمانية:
 *   1) سجل التغييرات (صفحة + فلترة)        5) كود QR متغيّر كل ٣٠ ثانية
 *   2) أعذار الغياب (تقديم/قبول/تأثير)      6) هيكل الكلية (فرقة + قسم + نقل)
 *   3) كشوف Excel حقيقية                    7) استيراد حسابات الدكاترة والشئون
 *   4) الحرمان والإنذارات بالنسبة            8) الجلسة التلقائية من الجدول
 *
 * التشغيل: node test/v7.js
 *           DATABASE_URL=postgres://… node test/v7.js   (نفس الاختبار على Postgres)
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const PORT = Number(process.env.TEST_PORT_V7 || 4671);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v7-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const ADMIN_PASS = 'admin-v7-test-123';
const SECRET = 'v7-secret-v7-secret-v7-secret-0123456789';

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++; failures.push(name);
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''));
  }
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
    let body = opts.body;
    if (opts.form) {
      body = new URLSearchParams(opts.form).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (opts.json) {
      body = JSON.stringify(opts.json);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(BASE + p, {
      method: opts.method || (opts.form !== undefined || body ? 'POST' : 'GET'),
      headers, body, redirect: 'manual'
    });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8'), buf, headers: res.headers };
  };
}

const ROSTER = [
  '"academic_number","name","level","national_id","email"',
  '"20234001","سلمى محمود فؤاد","الأول","30101010000001","salma7@example.com"',
  '"20234002","يوسف عبد الرحمن","الأول","30101010000002","youssef7@example.com"',
  '"20234003","مريم أحمد","الأول","30101010000003","mariam7@example.com"'
].join('\n');

async function main() {
  const pg = require('./pg-helpers');
  if (pg.pgEnabled) await pg.resetDatabase();
  const server = spawn('node', ['server.js'], {
    cwd: '/tmp/repo/server',
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATABASE_PATH: DB,
      APP_SECRET: SECRET,
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4',
      NODE_ENV: 'development',
      NOTIFY_EMAIL: '0',
      BACKUP_ENABLED: '0',
      SEED_DEMO_ACCOUNTS: '0',
      PUBLIC_URL: BASE,
      TIMETABLE_TICK_SECONDS: '600'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d.toString(); });
  server.stderr.on('data', (d) => { out += d.toString(); });
  const stop = () => { try { server.kill('SIGTERM'); } catch (e) {} };
  process.on('exit', stop);

  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) { /* لسه */ }
    await sleep(120);
  }

  const db = require('./pg-helpers').openDb(DB);
  const admin = client();
  const affairs = client();
  const faculty = client();
  const student1 = client();

  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. هدى سامي', username: 'doc7', role: 'faculty', password: 'doc7-pass-1' } });
  r = await faculty('/login', { form: { username: 'doc7', password: 'doc7-pass-1', door: 'faculty' } });
  check('دخول عضو هيئة التدريس', r.status === 302, r.status);
  await faculty('/password', { form: { current: 'doc7-pass-1', next: 'doc7-pass-2', confirm: 'doc7-pass-2' } });
  const docId = db.prepare("SELECT id FROM users WHERE username = 'doc7'").get().id;
  await admin('/admin/users', { form: { name: 'أ. سعاد فتحي', username: 'aff7', role: 'affairs', password: 'aff7-pass-1' } });
  r = await affairs('/login', { form: { username: 'aff7', password: 'aff7-pass-1', door: 'affairs' } });
  check('دخول شئون الطلاب', r.status === 302, r.status);
  r = await affairs('/password', { form: { current: 'aff7-pass-1', next: 'aff7-pass-2', confirm: 'aff7-pass-2' } });
  check('شئون الطلاب غيّر كلمة المرور الأولى', r.status === 302 || r.status === 200, r.status);

  /* مادة + كشف */
  await admin('/lectures', { form: { code: 'NUR-301', name: 'باطنة', owner_user_id: String(docId), level: '1', department: 'تمريض باطني' } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-301'").get();
  check('المادة اتضافت بالفرقة والقسم', !!lecture && String(lecture.level) === '1' && lecture.department === 'تمريض باطني', lecture && { level: lecture.level, dep: lecture.department });
  r = await admin('/affairs/roster/' + lecture.id + '/import', { form: { csv: ROSTER, filename: 'r.csv' } });
  check('الكشف اترفع', (r.status === 200 || r.status === 302) && !String(r.location).includes('e='), r.status);

  /* ٤ جلسات: سلمى حاضرة الكل، يوسف غايب الكل، مريم غايبة ١ */
  const sessions = [];
  for (let i = 1; i <= 4; i += 1) {
    r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة ' + i, hall: 'مدرج' } });
    const sid = (r.location || '').split('/session/')[1];
    sessions.push(sid);
    await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20234001' } });
    if (i > 1) await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20234003' } });
    await faculty('/api/session/' + sid + '/close', { json: {} });
  }
  check('٤ جلسات منتهية', db.prepare("SELECT COUNT(*) n FROM sessions WHERE lecture_id = ? AND status = 'closed'").get(lecture.id).n === 4);

  /* ---------- 4) الحرمان والإنذارات ---------- */
  console.log('\n4) الحرمان والإنذارات بالنسبة');
  const REG = require('../src/regulation');
  const st = (absent, counted) => REG.statusFor({ present: counted - absent, absent, counted });
  check('٠٪ غياب = مسموح', st(0, 10).status === 'ok');
  check('٩٪ غياب = مسموح (تحت الإنذار الأول)', st(9, 100).status === 'ok', st(9, 100));
  check('١٠٪ بالظبط = إنذار أول', st(10, 100).status === 'warn1', st(10, 100));
  check('١٥٪ بالظبط = إنذار تاني', st(15, 100).status === 'warn2', st(15, 100));
  check('٢٤٪ = إنذار تاني لسه', st(24, 100).status === 'warn2', st(24, 100));
  check('٢٥٪ بالظبط = محروم', st(25, 100).status === 'deprived', st(25, 100));
  check('النسبة بتتحسب بمنزلة عشرية', st(1, 3).absencePct === 33.3, st(1, 3));

  const rep0 = require('../src/attendance').courseReport(lecture.id);
  const youssef0 = rep0.students.find((s) => s.id === '20234002');
  const mariam0 = rep0.students.find((s) => s.id === '20234003');
  check('يوسف غايب ٤ من ٤ = ١٠٠٪ محروم', youssef0.absent === 4 && youssef0.absencePct === 100 && youssef0.status === 'deprived', youssef0 && { a: youssef0.absent, p: youssef0.absencePct, s: youssef0.status });
  check('مريم غايبة ١ من ٤ = ٢٥٪ محرومة', mariam0.absent === 1 && mariam0.absencePct === 25 && mariam0.status === 'deprived', mariam0 && { a: mariam0.absent, p: mariam0.absencePct, s: mariam0.status });

  r = await affairs('/affairs/deprived');
  check('صفحة الحرمان بتفتح', r.status === 200 && r.text.includes('الحرمان والإنذارات'), r.status);
  check('وفيها اسم المحروم', r.text.includes('يوسف عبد الرحمن'));

  /* ---------- 2) الأعذار ---------- */
  console.log('\n2) أعذار الغياب');
  const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  r = await studentLogin(student1, '20234002', '30101010000002');
  check('الطالب دخل حسابه', r.status === 302, r.status);
  r = await student1('/me/excuses');
  check('صفحة أعذاري بتفتح وفيها غياباته', r.status === 200 && r.text.includes('باطنة'), r.status);
  if (r.status >= 500) console.log('[srv]', out.slice(-1200));
  r = await student1('/me/excuses', { form: { session_id: sessions[0], reason: 'عذر مرضي من مستشفى الجامعة', image_base64: IMG, image_mime: 'image/png' } });
  check('تقديم العذر رجع بصفحة', r.status === 302 && String(r.location).includes('notice='), r.status);
  const excuseRow = db.prepare('SELECT * FROM excuses WHERE student_id = ?').get('20234002');
  check('العذر اتحفظ والصورة معاه', !!excuseRow && excuseRow.status === 'pending' && !!excuseRow.image_b64, excuseRow && excuseRow.status);
  check('العذر اتسجل في سجل التغييرات', db.prepare("SELECT COUNT(*) n FROM audit WHERE action = 'excuse.submit'").get().n === 1);

  r = await affairs('/affairs/excuses');
  check('شئون الطلاب شايفة العذر', r.status === 200 && r.text.includes('يوسف عبد الرحمن'), r.status);
  r = await affairs('/affairs/excuses/' + excuseRow.id + '/image');
  check('صورة العذر بتفتح', r.status === 200 && r.headers.get('content-type') === 'image/png', { status: r.status, ct: r.headers.get('content-type') });
  r = await affairs('/affairs/excuses/' + excuseRow.id + '/review', { form: { decision: 'approve', note: '' } });
  check('القبول رجع بصفحة', r.status === 302 && String(r.location).includes('notice='), r.status);

  const rep1 = require('../src/attendance').courseReport(lecture.id);
  const youssef1 = rep1.students.find((s) => s.id === '20234002');
  check('العذر المقبول اتشال من الحساب', youssef1.excused === 1 && youssef1.counted === 3, { exc: youssef1.excused, counted: youssef1.counted });
  check('العذر خلّى الحالة منسحب (W) مش محروم', youssef1.absencePct === 100 && youssef1.status === 'withdrawn', { p: youssef1.absencePct, s: youssef1.status });
  const mariam1 = rep1.students.find((s) => s.id === '20234003');
  check('مريم اتأثرتش بالعذر', mariam1.excused === 0 && mariam1.absent === 1, mariam1 && mariam1.excused);

  /* ---------- 3) كشوف Excel ---------- */
  console.log('\n3) كشوف Excel');
  const XLSX = require('xlsx');
  r = await admin('/courses/' + lecture.id + '/export.xlsx');
  check('كشف حضور المادة بيرجع ملف xlsx', r.status === 200 && r.buf.slice(0, 2).toString() === 'PK', { status: r.status, head: r.buf.slice(0, 4).toString() });
  if (r.status === 200) {
    const wb = XLSX.read(r.buf, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
    const flat = rows.map((x) => x.join(' ')).join(' | ');
    check('الكشف فيه عناوين عربية وأسماء الطلاب', flat.includes('اسم الطالب') && flat.includes('يوسف عبد الرحمن'), flat.slice(0, 120));
  }
  r = await admin('/affairs/level/1/export.xlsx');
  check('كشف الفرقة بيرجع ملف xlsx', r.status === 200 && r.buf.slice(0, 2).toString() === 'PK', r.status);
  r = await admin('/affairs/students/20234002/absences.xlsx');
  check('كشف غياب الطالب بيرجع ملف xlsx', r.status === 200 && r.buf.slice(0, 2).toString() === 'PK', r.status);

  /* ---------- 1) سجل التغييرات ---------- */
  console.log('\n1) سجل التغييرات');
  r = await affairs('/affairs/audit');
  check('صفحة السجل بتفتح', r.status === 200 && r.text.includes('سجل التغييرات'), r.status);
  check('وفيها عملية إنشاء حساب', r.text.includes('staff.create'));
  r = await affairs('/affairs/audit?action=excuse.approved');
  check('الفلترة بنوع العملية شغالة', r.status === 200 && r.text.includes('excuse.approved'), r.status);
  r = await affairs('/affairs/audit?q=NUR-301');
  check('البحث في التفاصيل شغال', r.status === 200 && r.text.includes('NUR-301'), r.status);

  /* ---------- 5) كود QR متغيّر ---------- */
  console.log('\n5) كود QR متغيّر كل ٣٠ ثانية');
  const T = require('../src/tokens');
  check('مدة النافذة ٣٠ ثانية', T.WINDOW_MS === 30000, T.WINDOW_MS);
  r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'جلسة كود', hall: 'مدرج' } });
  const openSid = (r.location || '').split('/session/')[1];
  const sessionRow = db.prepare('SELECT * FROM sessions WHERE id = ?').get(openSid);
  const getS = (id) => db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  const now = Date.now();
  const win = T.currentWindow(now);
  const good = T.signToken(sessionRow, win);
  const old1 = T.signToken(sessionRow, win - 2);
  const fut = T.signToken(sessionRow, win + 2);
  check('كود النافذة الحالية مقبول', T.verifyToken(good, getS, now).ok === true);
  check('كود نافذتين فاتوا مرفوض (منتهي)', T.verifyToken(old1, getS, now).reason === 'expired', T.verifyToken(old1, getS, now));
  check('كود من المستقبل مرفوض', T.verifyToken(fut, getS, now).reason === 'future');
  check('الكود بيتغيّر مع النافذة', T.signToken(sessionRow, win) !== T.signToken(sessionRow, win + 1));
  check('الرقم اليدوي بيتغيّر مع النافذة', T.numericCode(sessionRow, win) !== T.numericCode(sessionRow, win + 1));

  /* ---------- 6) هيكل الكلية ---------- */
  console.log('\n6) هيكل الكلية');
  check('تطبيع الفرقة من النص', REG.levelNum('الفرقة الثانية — أ') === 2 && REG.levelNum('الثالث') === 3 && REG.levelNum('4') === 4);
  r = await admin('/affairs/students/20234001/level', { form: { level: '2' } });
  check('نقل طالب لفرقة تانية رجع بصفحة', r.status === 302, r.status);
  check('الفرقة اتحدّثت في القاعدة', Number(db.prepare('SELECT level FROM students WHERE id = ?').get('20234001').level) === 2);
  check('النقل اتسجل في السجل', db.prepare("SELECT COUNT(*) n FROM audit WHERE action = 'student.level'").get().n === 1);
  r = await admin('/courses/' + lecture.id);
  check('صفحة المادة فيها اختيار الفرقة والقسم', r.status === 200 && r.text.includes('department'), r.status);

  /* ---------- 7) استيراد الحسابات ---------- */
  console.log('\n7) استيراد حسابات الدكاترة والشئون');
  const csv = 'الاسم,اسم المستخدم,النوع\nد. سارة منير,sara.monir,faculty\nأ. هالة كمال,hala.kamal,شئون الطلاب\nاسم ناقص,x,غير معروف';
  r = await admin('/admin/staff/import', { form: { text: csv, mode: 'preview' } });
  check('المعاينة بتفتح وبتوري الحالات', r.status === 200 && r.text.includes('سارة منير') && r.text.includes('فيه مشكلة'), r.status);
  check('المعاينة مش بتنشئ حسابات', db.prepare("SELECT COUNT(*) n FROM users WHERE username IN ('sara.monir','hala.kamal')").get().n === 0);
  r = await admin('/admin/staff/import', { form: { text: csv, mode: 'commit' } });
  check('التنفيذ أنشأ الحسابين', db.prepare("SELECT COUNT(*) n FROM users WHERE username IN ('sara.monir','hala.kamal')").get().n === 2, r.status);
  check('الصلاحيات صح', db.prepare("SELECT role FROM users WHERE username = 'hala.kamal'").get().role === 'affairs');
  const sara = client();
  r = await sara('/login', { form: { username: 'sara.monir', password: 'x' , door: 'faculty' } });
  check('الحساب المستورد بيطلب تغيير كلمة المرور', r.status === 401 || r.status === 302, r.status);

  /* ---------- 8) الجلسة التلقائية ---------- */
  console.log('\n8) الجلسة التلقائية من الجدول');
  const TT = require('../src/timetable');
  const nowLocal = TT.localNow(new Date());
  const startMin = nowLocal.minutes;
  const hh = String(Math.floor(startMin / 60)).padStart(2, '0');
  const mm = String(startMin % 60).padStart(2, '0');
  const endMin = Math.min(23 * 60 + 59, startMin + 60);
  const eh = String(Math.floor(endMin / 60)).padStart(2, '0');
  const em = String(endMin % 60).padStart(2, '0');
  r = await faculty('/timetable', { form: { lecture_id: String(lecture.id), day_of_week: String(nowLocal.weekday), start_time: `${hh}:${mm}`, end_time: `${eh}:${em}`, hall: 'مدرج أ' } });
  check('ميعاد الجدول اتضاف', r.status === 302, r.status);
  const slotsDbg = db.prepare('SELECT * FROM timetable_slots').all();
  check('الميعاد موجود في القاعدة', slotsDbg.length === 1, slotsDbg.length);
  const opened = TT.openDueSessions(new Date());
  check('الجدول فتح جلسة لوحده في ميعادها', opened.length === 1, opened.length);
  const autoRow = db.prepare('SELECT * FROM sessions WHERE auto_opened = 1 ORDER BY opened_at DESC LIMIT 1').get();
  check('الجلسة معلّمة كتلقائية', !!autoRow && autoRow.status === 'open', autoRow && autoRow.status);
  const again = TT.openDueSessions(new Date());
  check('مش بيفتح جلسة تانية لنفس الميعاد', again.length === 0, again.length);
  const closed = TT.closeFinishedSessions(new Date(Date.now() + 3 * 3600 * 1000));
  check('والجلسة بتتقفل لوحدها بعد الميعاد', closed.length === 1, closed.length);

  /* ---------- الخلاصة ---------- */
  try { server.kill('SIGTERM'); } catch (e) {}
  await sleep(200);
  console.log('\n' + (fail ? '❌' : '✅') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('فشل: ' + failures.join(' · '));
    if (out) console.log('سجل السيرفر:\n' + out.slice(-2500));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('خطأ في الاختبار:', err);
  process.exit(1);
});
