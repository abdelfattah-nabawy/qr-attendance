'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبار مطلوب v5 (الأربعة اللي بعد قاعدة البيانات):
 *   2) تقارير الحضور: نسبة كل طالب في المادة + اللي وصلوا حد الغياب، جاهزة للطباعة
 *   3) الجدول الأسبوعي: الميعاد بيفتح الجلسة لوحده، وبيقفلها لوحده بعد النهاية
 *   4) تصدير PDF عربي حقيقي (كشف جلسة + كشف مادة) من غير أي خدمة خارجية
 *   5) إشعارات الطلاب عند حد الغياب + مركز إشعارات + الإيميل مقفول افتراضيًا
 *
 * التشغيل: node test/v5.js
 *           DATABASE_URL=postgres://… node test/v5.js   (نفس الاختبار على Postgres)
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const PORT = Number(process.env.TEST_PORT_V5 || 4631);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v5-${Date.now()}.db`);
const ADMIN_PASS = 'admin-v5-test-123';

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
  for (const s2 of tries) {
    res = await c('/student/login', { form: { academic_number: academic, national_id: s2 } });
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
  const req = async function (p, opts = {}) {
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
    if (body === '') body = undefined;
    const res = await fetch(BASE + p, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v) jar.delete(k); else jar.set(k, v);
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text, json, buf, location: res.headers.get('location'), type: res.headers.get('content-type') };
  };
  req.jar = jar;
  return req;
}

const ROSTER = [
  ['academic_number', 'name', 'level', 'national_id', 'mobile'],
  ['20232001', 'سلمى محمود فؤاد', 'الثاني', '30101011234567', ''],
  ['20232002', 'يوسف عبد الرحمن', 'الثاني', '30101011234575', ''],
  ['20232003', 'هبة الله سامي', 'الثاني', '30101011234583', '']
].map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

/* توقيت القاهرة — نفس اللي السيرفر بيحسب بيه */
function cairoNow() {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', hour12: false, weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  });
  const p = {};
  fmt.formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
  const idx = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  return { weekday: idx, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute), date: `${p.year}-${p.month}-${p.day}` };
}
const hhmm = (mins) => {
  const m = ((mins % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
};

async function main() {
  const pg = require('./pg-helpers');
  await pg.resetDatabase();
  console.log('• تشغيل السيرفر على المنفذ ' + PORT + (pg.pgEnabled ? ' (Postgres)' : ' (SQLite)'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATABASE_PATH: DB,
      APP_SECRET: 'v5-secret-v5-secret-v5-secret-0123456789',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      SEED_DEMO_ACCOUNTS: '1',
      DEMO_PASSWORD: 'v5-demo-pass-1',
      NATIONAL_ID_MODE: 'last4',
      NODE_ENV: 'development',
      MAIL_MODE: 'dev',
      NOTIFY_EMAIL: '0',
      TIMETABLE_TICK_SECONDS: '2',
      TIMETABLE_GRACE_MINUTES: '40',
      TIMETABLE_CLOSE_GRACE_MINUTES: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d.toString(); });
  server.stderr.on('data', (d) => { out += d.toString(); });
  const stop = () => { try { server.kill('SIGTERM'); } catch (e) {} };
  process.on('exit', stop);

  for (let i = 0; i < 150; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) {}
    await sleep(120);
  }
  const health = await (await fetch(BASE + '/healthz/detail')).json();
  check('السيرفر يعمل', health.ok === true, health);
  check('القاعدة معروفة', typeof health.db === 'string' && health.db.length > 0, health.db);
  check('إيميل الإشعارات مقفول افتراضيًا', health.notifyEmail === false, health.notifyEmail);

  const db = require('./pg-helpers').openDb(DB);
  const admin = client();
  const affairs = client();
  const faculty = client();
  const faculty2 = client();
  const student1 = client();
  const student2 = client();

  /* ---------- تهيئة ---------- */
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. منى شاكر', username: 'doc5', role: 'faculty', password: 'doc5-pass-1' } });
  await admin('/admin/users', { form: { name: 'د. طارق فؤاد', username: 'doc5b', role: 'faculty', password: 'doc5b-pass-1' } });
  r = await faculty('/login', { form: { username: 'doc5', password: 'doc5-pass-1', door: 'faculty' } });
  check('عضو هيئة التدريس يدخل', r.status === 302, r.status);
  await faculty('/password', { form: { current: 'doc5-pass-1', next: 'doc5-pass-2', confirm: 'doc5-pass-2' } });
  r = await faculty2('/login', { form: { username: 'doc5b', password: 'doc5b-pass-1', door: 'faculty' } });
  check('عضو هيئة تدريس تاني يدخل', r.status === 302, r.status);
  await faculty2('/password', { form: { current: 'doc5b-pass-1', next: 'doc5b-pass-2', confirm: 'doc5b-pass-2' } });

  r = await affairs('/login', { form: { username: '123456789', password: '123456789', door: 'affairs' } });
  check('دخول شئون الطلاب', r.status === 302, r.status);

  const docId = db.prepare("SELECT id FROM users WHERE username = 'doc5'").get().id;
  await admin('/lectures', { form: { code: 'NUR-201', name: 'باطنة', owner_user_id: String(docId) } });
  await admin('/lectures', { form: { code: 'NUR-202', name: 'جراحة', owner_user_id: String(docId) } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-201'").get();
  const other = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-202'").get();
  check('المادتين اتضافوا', !!(lecture && other));

  r = await affairs('/affairs/roster/' + lecture.id + '/import', { form: { csv: ROSTER, filename: 'roster.csv' } });
  check('كشف المادة اترفع', (r.status === 200 || r.status === 302) && !String(r.location).includes('e='), r.status);
  const enrolled = db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n;
  check('٣ طلاب في كشف المادة', enrolled === 3, enrolled);

  /* =====================================================================
     2) تقارير الحضور
     ===================================================================== */
  console.log('\n2) تقارير الحضور');

  /* ٣ محاضرات: سلمى حاضرة الأولى بس، يوسف وهبة غايبين التلاتة */
  const sessions = [];
  for (let i = 1; i <= 3; i++) {
    r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة ' + i, hall: 'مدرج ب' } });
    const sid = (r.location || '').split('/session/')[1];
    sessions.push(sid);
    if (i === 1) {
      const mark = await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20232001' } });
      check('تسجيل حضور يدوي لسلمى في المحاضرة الأولى', mark.status === 200, mark.status);
    }
    const close = await faculty('/api/session/' + sid + '/close', { json: {} });
    check('قفل المحاضرة ' + i, close.status === 200, close.status);
  }

  r = await affairs('/affairs/reports');
  check('صفحة التقارير تفتح لشئون الطلاب', r.status === 200 && r.text.includes('تقارير الحضور'), r.status);
  check('وفيها مادة NUR-201', r.text.includes('NUR-201'));

  r = await affairs('/affairs/reports/' + lecture.id);
  check('تقرير المادة يفتح', r.status === 200, r.status);
  check('فيه اسم الطالبة', r.text.includes('سلمى محمود فؤاد'));
  check('وفيه نسبة الحضور 33% لسلمى', r.text.includes('33%'));
  check('وفيه 0% ليوسف', r.text.includes('0%'));
  check('وفيه قسم اللي وصلوا حد الغياب', r.text.includes('وصلوا حد الغياب'));
  check('يوسف مذكور بحالة من اللائحة', /(محروم|إنذار أول|إنذار)/.test(r.text));
  check('فيه زر طباعة', r.text.includes('window.print()'));
  check('فيه لينك PDF', r.text.includes('/affairs/reports/' + lecture.id + '/sheet.pdf'));
  check('فيه سطور توقيع', r.text.includes('توقيع عضو هيئة التدريس') && r.text.includes('توقيع شئون الطلاب'));

  /* الأرقام من القاعدة، مش من الصفحة */
  const present = db.prepare('SELECT COUNT(*) n FROM attendance WHERE student_id = ?').get('20232001').n;
  check('سلمى حضورها ١ في القاعدة', present === 1, present);

  r = await affairs('/affairs/reports/' + lecture.id + '/export.csv');
  check('تصدير تقرير المادة CSV', r.status === 200 && r.text.includes('النسبة'), r.status);
  check('والـ CSV فيه حالة الإنذار', r.text.includes('وصل حد الغياب'));

  r = await faculty('/reports/' + lecture.id);
  check('عضو هيئة التدريس يشوف تقرير مادته', r.status === 200 && r.text.includes('سلمى'), r.status);
  r = await faculty2('/reports/' + lecture.id);
  check('وممنوع من تقرير مادة مش بتاعته', r.status === 403, r.status);
  r = await student1('/affairs/reports/' + lecture.id);
  check('الطالب ممنوع من التقارير', r.status === 302, r.status);

  /* =====================================================================
     4) PDF عربي
     ===================================================================== */
  console.log('\n4) تصدير PDF عربي');

  const pdfs = {};
  r = await affairs('/affairs/attendance/' + sessions[0] + '/sheet.pdf');
  pdfs.session = r;
  check('كشف حضور الجلسة PDF يشتغل', r.status === 200, r.status);
  check('نوعه application/pdf', /application\/pdf/.test(r.type || ''), r.type);
  check('ملف PDF حقيقي (%PDF)', r.buf.slice(0, 4).toString() === '%PDF', r.buf.slice(0, 8).toString());
  check('حجمه معقول', r.buf.length > 4000, r.buf.length);
  let pdfPages = 0;
  try { pdfPages = (await require('pdf-lib').PDFDocument.load(r.buf)).getPageCount(); } catch (e) { pdfPages = -1; }
  check('ملف PDF مقروء وفيه صفحات', pdfPages >= 1, pdfPages);

  r = await affairs('/affairs/reports/' + lecture.id + '/sheet.pdf');
  pdfs.course = r;
  check('كشف حضور المادة PDF يشتغل', r.status === 200, r.status);
  check('ونوعه PDF', r.buf.slice(0, 4).toString() === '%PDF', r.buf.slice(0, 8).toString());
  check('حجمه معقول', r.buf.length > 4000, r.buf.length);

  r = await faculty('/session/' + sessions[0] + '/sheet.pdf');
  check('المحاضر يقدر ينزّل كشف جلسته', r.status === 200, r.status);
  r = await faculty2('/session/' + sessions[0] + '/sheet.pdf');
  check('وممنوع من كشف جلسة مش بتاعته', r.status === 403, r.status);
  r = await student1('/affairs/reports/' + lecture.id + '/sheet.pdf');
  check('الطالب ممنوع من كشوف PDF', r.status === 302, r.status);

  /* كشف طويل: لازم يتقسم على أكتر من صفحة */
  const bigRoster = [['academic_number', 'name', 'level', 'national_id', 'mobile']];
  for (let i = 1; i <= 45; i++) {
    bigRoster.push([String(20233000 + i), 'طالب رقم ' + i, 'الثالث', String(30000000000000 + i), '']);
  }
  r = await affairs('/affairs/roster/' + other.id + '/import', {
    form: { csv: bigRoster.map((row) => row.map((c) => '"' + c + '"').join(',')).join('\n'), filename: 'big.csv' }
  });
  check('كشف كبير (٤٥ طالب) اترفع', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(other.id).n === 45,
    db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(other.id).n);
  r = await affairs('/affairs/reports/' + other.id + '/sheet.pdf');
  let bigPages = 0;
  try { bigPages = (await require('pdf-lib').PDFDocument.load(r.buf)).getPageCount(); } catch (e) { bigPages = -1; }
  check('الكشف الطويل اتقسم على صفحتين أو أكتر', bigPages >= 2, bigPages);
  var bigPdfBuf = r.buf;

  /* نسخة للمراجعة البصرية لو /downloads موجود */
  try {
    if (fs.existsSync('/downloads')) {
      fs.writeFileSync('/downloads/v5-session-sheet.pdf', pdfs.session.buf);
      fs.writeFileSync('/downloads/v5-course-sheet.pdf', pdfs.course.buf);
      if (bigPdfBuf) fs.writeFileSync('/downloads/v5-big-course.pdf', bigPdfBuf);
    }
  } catch (e) { /* مش مهم */ }

  /* =====================================================================
     3) الجدول الأسبوعي
     ===================================================================== */
  console.log('\n3) الجدول الأسبوعي والفتح التلقائي');

  const now = cairoNow();
  const startA = Math.max(0, now.minutes - 2);
  const endA = startA + 40 <= 1439 ? hhmm(startA + 40) : '';
  r = await faculty('/timetable');
  check('صفحة الجدول تفتح للمحاضر', r.status === 200 && r.text.includes('الجدول الأسبوعي'), r.status);

  r = await faculty('/timetable', {
    form: {
      lecture_id: String(lecture.id),
      day_of_week: String(now.weekday),
      start_time: hhmm(startA),
      end_time: endA,
      hall: 'مدرج ج'
    }
  });
  check('إضافة ميعاد للنهاردة', r.status === 302 && String(r.location).includes('notice='), r.location);
  const slot = db.prepare('SELECT * FROM timetable_slots WHERE lecture_id = ?').get(lecture.id);
  check('الميعاد محفوظ في القاعدة', !!slot && slot.start_time === hhmm(startA), slot && slot.start_time);
  if (!slot) { console.log('\n❌  فشل: الميعاد ما اتحفظش'); stop(); process.exit(1); }

  r = await faculty('/timetable');
  check('الميعاد ظاهر في الصفحة', r.text.includes('مدرج ج') && r.text.includes('NUR-201'));

  /* السيرفر بيشتغل كل ثانيتين في الاختبار — الجلسة لازم تفتح لوحدها */
  let auto = null;
  for (let i = 0; i < 20 && !auto; i++) {
    await sleep(500);
    auto = db.prepare('SELECT * FROM sessions WHERE timetable_slot_id = ?').get(slot.id);
  }
  check('الجلسة اتفتحت لوحدها في ميعادها', !!auto, auto);
  check('ومعلّمة إنها تلقائية', !!auto && Number(auto.auto_opened) === 1, auto && auto.auto_opened);
  check('وحالتها مفتوحة', !!auto && auto.status === 'open', auto && auto.status);
  check('ومن غير ما المحاضر يفتحها بإيده', !!auto && Number(auto.created_by) === Number(docId));

  /* ميعاد تاني خلص — لازم يقفل لوحده */
  if (now.minutes >= 12) {
    r = await faculty('/timetable', {
      form: {
        lecture_id: String(other.id),
        day_of_week: String(now.weekday),
        start_time: hhmm(now.minutes - 10),
        end_time: hhmm(now.minutes - 5),
        hall: 'مدرج د'
      }
    });
    check('إضافة ميعاد تاني (خلص خلاص)', r.status === 302 && String(r.location).includes('notice='), r.location);
    const slot2 = db.prepare('SELECT * FROM timetable_slots WHERE lecture_id = ?').get(other.id);
    let autoClosed = null;
    for (let i = 0; i < 24 && !autoClosed; i++) {
      await sleep(500);
      autoClosed = db.prepare("SELECT * FROM sessions WHERE timetable_slot_id = ? AND status = 'closed'").get(slot2.id);
    }
    check('الجلسة التانية اتقفلت لوحدها بعد النهاية', !!autoClosed, autoClosed);
  } else {
    console.log('  ⏭  تخطي اختبار القفل التلقائي (الوقت قريب من نص الليل)');
  }

  /* منع التكرار: نفس الميعاد تاني */
  r = await faculty('/timetable', {
    form: {
      lecture_id: String(lecture.id),
      day_of_week: String(now.weekday),
      start_time: hhmm(startA),
      end_time: endA,
      hall: 'مدرج ج'
    }
  });
  check('نفس اليوم والوقت مرفوض', String(r.location).includes('e='), r.location);

  /* مادة مش بتاعته */
  r = await faculty2('/timetable', {
    form: { lecture_id: String(lecture.id), day_of_week: '1', start_time: '09:00', end_time: '10:00', hall: 'x' }
  });
  check('ممنوع يضيف ميعاد لمادة مش بتاعته', String(r.location).includes('e='), r.location);
  check('والميعاد ما اتضافش', db.prepare('SELECT COUNT(*) n FROM timetable_slots WHERE lecture_id = ? AND start_time = ?')
    .get(lecture.id, '09:00').n === 0);

  /* المحاضر لسه يقدر يفتح جلسة إضافية بإيده */
  r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'جلسة إضافية', hall: 'مدرج ب' } });
  check('يقدر يفتح جلسة إضافية بإيده', r.status === 302 && String(r.location).startsWith('/session/'), r.location);

  /* =====================================================================
     5) الإشعارات
     ===================================================================== */
  console.log('\n5) إشعارات الطلاب');

  const notifs = db.prepare("SELECT * FROM notifications WHERE lecture_id = ? AND kind = 'absence_warning' ORDER BY student_id").all(lecture.id);
  check('إشعارين اتعملوا (يوسف وهبة)', notifs.length === 2, notifs.map((n) => n.student_id));
  check('يوسف عنده إشعار', notifs.some((n) => n.student_id === '20232002'));
  check('هبة عندها إشعار', notifs.some((n) => n.student_id === '20232003'));
  check('سلمى (غياب ٢) مش عندها إشعار', !notifs.some((n) => n.student_id === '20232001'));
  check('الإشعار فيه عدد الغياب', notifs.every((n) => Number(n.absence_count) === 3), notifs.map((n) => n.absence_count));
  check('الإيميل ما اتبعتش (مقفول)', notifs.every((n) => n.email_status == null), notifs.map((n) => n.email_status));

  r = await studentLogin(student2, '20232002', '30101011234575');
  check('الطالب يدخل حسابه', r.status === 302, r.status);

  r = await student2('/me/notifications');
  check('مركز الإشعارات يفتح للطالب', r.status === 200 && r.text.includes('الإشعارات'), r.status);
  check('وفيه إنذار مادة باطنة', r.text.includes('باطنة'), r.text.slice(0, 200));
  check('وفيه عدد الغياب', r.text.includes('3'));

  r = await student2('/me');
  check('حسابي بيقول فيه إشعار جديد', r.text.includes('إشعار'), r.text.slice(0, 200));

  const notifRow = db.prepare('SELECT id FROM notifications WHERE student_id = ?').get('20232002');
  check('فيه صف إشعار ليوسف في القاعدة', !!notifRow, notifRow);
  const nid = notifRow ? notifRow.id : 0;
  r = await student2('/me/notifications/' + nid + '/read', { method: 'POST' });
  check('تعليم الإشعار كمقروء', r.status === 302, r.status);
  const after = db.prepare('SELECT read_at FROM notifications WHERE id = ?').get(nid);
  check('واتسجل إنه مقروء', !!after.read_at, after);

  r = await studentLogin(student1, '20232001', '30101011234567');
  check('الطالبة التانية تدخل', r.status === 302, r.status);
  r = await student1('/me/notifications');
  check('سلمى عندها إشعار إنذار آلي بالنِسبة', r.text.includes('إنذار بالغياب'), r.text.slice(0, 300));

  r = await affairs('/affairs/warnings');
  check('قائمة إنذارات شئون الطلاب لسه شغالة', r.status === 200 && r.text.includes('يوسف'), r.status);

  /* حد الغياب تغيّر: إشعارات جديدة تتبع نفس القاعدة */
  const before = db.prepare('SELECT COUNT(*) n FROM notifications').get().n;
  await affairs('/affairs/warnings/threshold', { form: { threshold: '2' } });
  r = await affairs('/affairs/reports/' + lecture.id);
  check('عند الحد ٢ سلمى بقت في القائمة', r.text.includes('وصلوا حد الغياب') && r.text.includes('سلمى'), r.status);
  await affairs('/affairs/warnings/threshold', { form: { threshold: '3' } });
  check('الحد رجع ٣', db.prepare("SELECT value FROM meta WHERE key = 'absence.threshold'").get().value === '3');
  check('مفيش إشعارات اتلغت أو اتكررت', db.prepare('SELECT COUNT(*) n FROM notifications').get().n === before);

  /* إشعار ما بيتكررش لما الجلسة تتقفل تاني */
  const yusufBefore = db.prepare('SELECT COUNT(*) n FROM notifications WHERE student_id = ?').get('20232002').n;
  r = await faculty('/api/session/' + sessions[0] + '/close', { json: {} });
  check('قفل جلسة مقفولة مش بيكرر إشعار',
    db.prepare('SELECT COUNT(*) n FROM notifications WHERE student_id = ?').get('20232002').n === yusufBefore, yusufBefore);
  check('مفيش إشعار مكرر في الجدول',
    db.prepare('SELECT COUNT(*) n FROM (SELECT student_id, lecture_id, kind FROM notifications GROUP BY 1,2,3 HAVING COUNT(*) > 1) d').get().n === 0);

  console.log(fail ? `\n❌  نجح ${pass} · فشل ${fail}` : `\n✅  نجح ${pass} · فشل 0`);
  if (fail) {
    console.log('\nفشل: ' + failures.join(' · '));
    console.log('\n--- آخر مخرجات السيرفر ---\n' + out.slice(-3000));
  }
  stop();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
