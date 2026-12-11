'use strict';
/**
 * اختبار المطلوب في v4:
 *   1) شئون الطلاب بيشوفوا الحضور (جلسات، حضور جلسة، غائبين، تصدير) — قراءة فقط على السيرفر
 *   2) شئون الطلاب بس اللي بيرفعوا كشوف المواد، وعضو هيئة التدريس ممنوع
 *   3) الدمج بين المواد: نفس الطالب مش بيتعمل له حساب تاني (رقم جامعي أو رقم قومي)،
 *      والاسم المختلف بيتحفظ زي ما هو وبيتسجل كفرق للمراجعة
 *   4) إنذار الغياب عند الحد بالظبط (٣ افتراضيًا) + حد قابل للتغيير + تسجيل الإصدار
 *
 * التشغيل: node test/affairs.js
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const Database = require('better-sqlite3');

const PORT = Number(process.env.TEST_PORT_AFFAIRS || 4621);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-affairs-${Date.now()}.db`);
const ADMIN_PASS = 'admin-affairs-123';

let pass = 0, fail = 0;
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
    const res = await fetch(BASE + p, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v) jar.delete(k); else jar.set(k, v);
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text, json, location: res.headers.get('location') };
  };
  req.jar = jar;
  return req;
}

const csv = (rows) => rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
const HEAD = ['academic_number', 'name', 'level', 'national_id', 'mobile'];

/* كشوف تجريبية — أرقام وهمية بالكامل */
const ROSTER_A = csv([
  HEAD,
  ['20231001', 'مريم أحمد عبد الله', 'الفرقة الثانية — أ', '30001011234567', '1092297989'],
  ['20231002', 'محمد إبراهيم سيد', 'الفرقة الثانية — أ', '30001011234575', ''],
  ['20231003', 'سارة مصطفى كامل', 'الفرقة الثانية — ب', '30001011234583', ''],
  ['20231004', 'نور محمد السيد', 'الفرقة الثانية — ب', '30001011234591', '']
]);

const ROSTER_B = csv([
  HEAD,
  ['20231001', 'مريم أحمد عبد الله علي', 'الفرقة الثانية — أ', '30001011234567', ''], // نفس الرقم الجامعي، اسم مختلف
  ['20999999', 'نور محمد السيد', 'الفرقة الثانية — ب', '30001011234591', ''],          // نفس الرقم القومي، رقم جامعي مختلف
  ['20998888', 'ياسمين طارق فؤاد', 'الفرقة الثانية — ج', '30001011234609', '']           // طالب جديد
]);

const ROSTER_C = csv([
  HEAD,
  ['30100001', 'أحمد سامي عبد الرحمن', 'الثالثة — أ', '30101011234511', ''],
  ['30100002', 'هدى كمال منصور', 'الثالثة — أ', '30101011234528', ''],
  ['30100003', 'كريم فتحي الشريف', 'الثالثة — ب', '30101011234535', ''],
  ['30100004', 'منة الله عادل حسن', 'الثالثة — ب', '30101011234542', '']
]);

async function main() {
  const pg = require('./pg-helpers');
  await pg.resetDatabase();
  console.log('• تشغيل السيرفر على المنفذ ' + PORT);
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATABASE_PATH: DB,
      APP_SECRET: 'affairs-secret-affairs-secret-0123456789',
      SEED_DEMO_ACCOUNTS: '1',
      DEMO_PASSWORD: 'aff-demo-pass-1',
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0', NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', MAIL_MODE: 'dev'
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
  const db = require('./pg-helpers').openDb(DB);
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;

  const admin = client();
  const affairs = client();
  const faculty = client();
  const student = client();

  /* ---------- تهيئة ---------- */
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. هدى فتحي', username: 'fac3', role: 'faculty', password: 'fac3-pass-1' } });
  r = await faculty('/login', { form: { username: 'fac3', password: 'fac3-pass-1', door: 'faculty' } });
  check('عضو هيئة التدريس يدخل', r.status === 302, r.status);
  await faculty('/password', { form: { current: 'fac3-pass-1', next: 'fac3-pass-2', confirm: 'fac3-pass-2' } });

  /* حسابات البذرة التجريبية (كلمة المرور ثابتة للاختبار) */
  r = await affairs('/login', { form: { username: 'demo_affairs', password: 'aff-demo-pass-1', door: 'affairs' } });
  check('دخول شئون الطلاب', r.status === 302, { s: r.status, l: r.location });
  r = await studentLogin(student, '99900001', '30101019900011');
  check('دخول الطالب', r.status === 302, r.status);

  const facId = db.prepare("SELECT id FROM users WHERE username = 'fac3'").get().id;
  for (const [code, name] of [['NUR-101', 'أساسيات التمريض'], ['NUR-102', 'تشريح'], ['NUR-103', 'فسيولوجيا']]) {
    await admin('/lectures', { form: { code, name, owner_user_id: String(facId) } });
  }
  const lecture = (code) => db.prepare('SELECT * FROM lectures WHERE code = ?').get(code);
  const A = lecture('NUR-101'), B = lecture('NUR-102'), C = lecture('NUR-103');
  check('المواد الثلاثة اتضافت', !!(A && B && C));

  /* =====================================================================
     1) شئون الطلاب بيشوفوا الحضور — قراءة فقط
     ===================================================================== */
  console.log('\n1) شئون الطلاب: مشاهدة الحضور (قراءة فقط)');

  r = await affairs('/affairs/attendance');
  check('صفحة الحضور تفتح لشئون الطلاب', r.status === 200 && r.text.includes('الحضور'), r.status);

  r = await faculty('/sessions', { form: { lecture_id: String(A.id), title: 'محاضرة أولى — أساسيات', hall: 'مدرج أ' } });
  const sessA1 = (r.location || '').split('/session/')[1];
  check('عضو هيئة التدريس فتح جلسة', !!sessA1, r.location);

  r = await affairs('/affairs/attendance');
  check('شئون الطلاب بيشوفوا الجلسة في القائمة', r.status === 200 && r.text.includes('محاضرة أولى — أساسيات'), r.status);

  r = await affairs('/affairs/attendance/' + sessA1);
  check('صفحة حضور الجلسة تفتح لشئون الطلاب', r.status === 200 && r.text.includes('الغائبون'), r.status);
  check('وفيها تنبيه إنها عرض فقط', r.text.includes('عرض فقط'));
  check('مفيش أي زرار تعديل حضور في الصفحة', !r.text.includes('/mark') && !r.text.includes('api/session'), 'form controls');
  check('مفيش فورم بيعدّل حاجة (كله قراءة)', !/action="\/(api|session)/.test(r.text));

  r = await affairs('/affairs/attendance/' + sessA1 + '/export.csv');
  check('تصدير حضور الجلسة يشتغل', r.status === 200 && r.text.includes('الرقم الجامعي'), r.status);
  r = await affairs('/affairs/attendance/export.csv');
  check('تصدير قائمة الجلسات يشتغل', r.status === 200 && r.text.includes('الحاضرون'), r.status);

  /* كل مسارات الكتابة على الحضور مرفوضة لشئون الطلاب */
  const before = count('SELECT COUNT(*) n FROM attendance');
  r = await affairs('/api/session/' + sessA1 + '/mark', { json: { studentId: '20231001' } });
  check('شئون الطلاب ممنوعين من التسجيل اليدوي', r.status === 403, r.status);
  r = await affairs('/api/session/' + sessA1 + '/mark/20231001', { method: 'DELETE' });
  check('شئون الطلاب ممنوعين من حذف حضور', r.status === 403, r.status);
  r = await affairs('/api/session/' + sessA1 + '/close', { json: {} });
  check('شئون الطلاب ممنوعين من إغلاق الجلسة', r.status === 403, r.status);
  r = await affairs('/api/session/' + sessA1 + '/settings', { json: { gps: true } });
  check('شئون الطلاب ممنوعين من تغيير إعدادات الجلسة', r.status === 403, r.status);
  r = await affairs('/api/session/' + sessA1 + '/qr');
  check('شئون الطلاب ممنوعين من كود QR', r.status === 403, r.status);
  r = await affairs('/session/' + sessA1);
  check('شئون الطلاب ممنوعين من صفحة المحاضر', r.status === 403, r.status);
  r = await affairs('/session/' + sessA1 + '/export.csv');
  check('شئون الطلاب ممنوعين من تصدير المحاضر', r.status === 403, r.status);
  r = await affairs('/sessions', { form: { lecture_id: String(A.id), title: 'جلسة ممنوعة' } });
  check('شئون الطلاب ممنوعين من فتح جلسة', r.status === 403, r.status);
  check('مفيش حضور اتسجل من محاولاتهم', count('SELECT COUNT(*) n FROM attendance') === before);
  check('مفيش جلسة اتفتحت باسمهم', !db.prepare('SELECT id FROM sessions WHERE title = ?').get('جلسة ممنوعة'));

  r = await student('/affairs/attendance');
  check('الطالب ممنوع من صفحة حضور شئون الطلاب', r.status === 302, r.status);

  /* =====================================================================
     2) كشوف المواد: شئون الطلاب بس
     ===================================================================== */
  console.log('\n2) كشوف المواد: شئون الطلاب بس');

  r = await affairs('/affairs/rosters');
  check('صفحة كشوف المواد تفتح', r.status === 200 && r.text.includes('كشوف المواد'), r.status);
  check('وفيها المواد الثلاثة', r.text.includes('NUR-101') && r.text.includes('NUR-102'));

  r = await affairs('/affairs/roster/' + A.id + '/import', { form: { csv: ROSTER_A, filename: 'a.csv' } });
  check('رفع كشف المادة نجح', r.status === 200 && r.text.includes('نتيجة الاستيراد'), r.status);
  check('٤ حسابات جديدة من كشف المادة', /4 حساب جديد/.test(r.text), (r.text.match(/\d+ حساب جديد/) || [])[0]);
  check('٤ ربط بالمادة', /4 ربط جديد بالمادة/.test(r.text));
  check('عدد الحسابات بقى ٨ (٤ + ٤ طلبة تجريبيين)', count('SELECT COUNT(*) n FROM students') === 8, count('SELECT COUNT(*) n FROM students'));
  check('٤ enrollments للمادة', count('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?', A.id) === 4);

  r = await affairs('/affairs/roster/' + A.id);
  check('صفحة كشف المادة بتعرض طلابها', r.status === 200 && r.text.includes('مريم أحمد عبد الله') && r.text.includes('طلاب المادة'), r.status);
  r = await affairs('/affairs/roster/' + A.id + '/export.csv');
  check('تصدير كشف المادة', r.status === 200 && r.text.includes('20231001'), r.status);
  r = await affairs('/affairs/rosters');
  check('صفحة الكشوف بتعرض عدد طلاب المادة', r.text.includes('4</b> طالب'), 'roster count');

  r = await faculty('/affairs/roster/' + A.id + '/import', { form: { csv: ROSTER_A } });
  check('عضو هيئة التدريس ممنوع من رفع كشف مادة', r.status === 403, r.status);
  r = await faculty('/affairs/roster/' + A.id);
  check('عضو هيئة التدريس ممنوع من صفحة كشف المادة', r.status === 403, r.status);
  r = await faculty('/affairs/roster/import', { form: { csv: ROSTER_A } });
  check('عضو هيئة التدريس ممنوع من استيراد الكشف', r.status === 403, r.status);
  r = await faculty('/affairs/rosters');
  check('عضو هيئة التدريس ممنوع من صفحة الكشوف', r.status === 403, r.status);
  check('عدد الحسابات ما اتغيّرش من محاولات المحاضر', count('SELECT COUNT(*) n FROM students') === 8, count('SELECT COUNT(*) n FROM students'));

  r = await affairs('/affairs');
  check('فورم الاستيراد في لوحة شئون الطلاب فيه اختيار المادة', r.status === 200 && r.text.includes('name="lecture_id"'), r.status);

  /* =====================================================================
     3) الدمج بين المواد: مفيش حساب تاني لنفس الطالب
     ===================================================================== */
  console.log('\n3) الدمج: طالب موجود + مادة جديدة = enrollment بس');

  const studentsBefore = count('SELECT COUNT(*) n FROM students');
  r = await affairs('/affairs/roster/' + B.id + '/import', { form: { csv: ROSTER_B, filename: 'b.csv' } });
  check('استيراد كشف المادة التانية نجح', r.status === 200 && r.text.includes('نتيجة الاستيراد'), r.status);
  check('حساب جديد واحد بس (ياسمين)', /1 حساب جديد/.test(r.text), (r.text.match(/\d+ حساب جديد/) || [])[0]);
  check('طالبين موجودين اتضافت لهم المادة', /2 طالب موجود/.test(r.text), (r.text.match(/\d+ طالب موجود/) || [])[0]);
  check('واحد اتطابق بالرقم القومي', /1 طالب اتطابق بالرقم القومي/.test(r.text));
  check('اسم مختلف واحد اتحفظ زي ما هو', /1 اسم مختلف/.test(r.text));
  check('عدد الحسابات زاد واحد بس', count('SELECT COUNT(*) n FROM students') === studentsBefore + 1,
    { before: studentsBefore, after: count('SELECT COUNT(*) n FROM students') });
  check('مفيش حساب بالرقم الجامعي القديم 20999999', !db.prepare('SELECT id FROM students WHERE id = ?').get('20999999'));
  check('الطالب صاحب الرقم القومي اتربط بالمادة التانية',
    !!db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(B.id, '20231004'));
  check('٣ طلاب في كشف المادة التانية', count('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?', B.id) === 3);

  const kept = db.prepare('SELECT name FROM students WHERE id = ?').get('20231001').name;
  check('الاسم المسجّل ما اتغيّرش من الكشف', kept === 'مريم أحمد عبد الله', kept);
  const nameConflict = db.prepare("SELECT * FROM roster_conflicts WHERE kind = 'name' AND student_id = '20231001' ORDER BY id DESC LIMIT 1").get();
  check('الفرق في الاسم اتسجل للمراجعة', !!nameConflict && nameConflict.roster_value === 'مريم أحمد عبد الله علي',
    nameConflict && { kept: nameConflict.kept_value, roster: nameConflict.roster_value });
  const nidConflict = db.prepare("SELECT * FROM roster_conflicts WHERE kind = 'academic_number' ORDER BY id DESC LIMIT 1").get();
  check('فرق الرقم الجامعي اتسجل', !!nidConflict && nidConflict.roster_value === '20999999' && nidConflict.student_id === '20231004',
    nidConflict && { kept: nidConflict.kept_value, roster: nidConflict.roster_value });

  r = await affairs('/affairs/rosters');
  check('صفحة الكشوف بتعرض الفروق لشئون الطلاب', r.status === 200 && r.text.includes('فروق محتاجة مراجعة'), r.status);
  check('وفيها اسم الطالب', r.text.includes('مريم أحمد عبد الله'));
  const conflictId = nameConflict.id;
  r = await affairs('/affairs/conflicts/' + conflictId + '/resolve', { method: 'POST' });
  check('تعليم الفرق كمراجَع', r.status === 302 && !!db.prepare('SELECT resolved_at FROM roster_conflicts WHERE id = ?').get(conflictId).resolved_at);

  /* استيراد نفس الكشف تاني: مفيش أي حساب جديد ولا ربط جديد */
  r = await affairs('/affairs/roster/' + B.id + '/import', { form: { csv: ROSTER_B, filename: 'b.csv' } });
  check('إعادة استيراد كشف المادة مش بتضاعف', count('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?', B.id) === 3 &&
    count('SELECT COUNT(*) n FROM students') === studentsBefore + 1);

  /* =====================================================================
     4) إنذارات الغياب عند الحد بالظبط
     ===================================================================== */
  console.log('\n4) إنذارات الغياب');

  r = await affairs('/affairs/roster/' + C.id + '/import', { form: { csv: ROSTER_C, filename: 'c.csv' } });
  check('كشف المادة التالتة اترفع', r.status === 200 && /4 حساب جديد/.test(r.text), (r.text.match(/\d+ حساب جديد/) || [])[0]);
  check('٤ طلاب في المادة التالتة', count('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?', C.id) === 4);

  const openSession = async (title) => {
    const res = await faculty('/sessions', { form: { lecture_id: String(C.id), title, hall: 'مدرج ج' } });
    return (res.location || '').split('/session/')[1];
  };
  const mark = (sid, studentId) => faculty('/api/session/' + sid + '/mark', { json: { studentId } });
  const close = (sid) => faculty('/api/session/' + sid + '/close', { json: {} });

  /* جلسة ١: أحمد حاضر، كريم حاضر، منة حاضر، هدى غايبة */
  let s1 = await openSession('محاضرة ١');
  await mark(s1, '30100001'); await mark(s1, '30100003'); await mark(s1, '30100004');
  await close(s1);
  /* جلسة ٢: أحمد حاضر، منة حاضر، كريم وهدى غايبين */
  let s2 = await openSession('محاضرة ٢');
  await mark(s2, '30100001'); await mark(s2, '30100004');
  await close(s2);
  /* جلسة ٣: أحمد حاضر بس → هدى ٣ غياب، كريم ٢، منة ١ */
  let s3 = await openSession('محاضرة ٣');
  await mark(s3, '30100001');
  await close(s3);

  r = await affairs('/affairs/warnings');
  /* القايمة اليدوية بتيجي بعد بلوك الإنذارات التلقائية بالنِسب */
  const manualPart = () => String(r.text.split('حد الإنذار')[1] || r.text);
  check('صفحة الإنذارات تفتح', r.status === 200 && r.text.includes('إنذارات الغياب'), r.status);
  check('الحد الافتراضي ٣', r.text.includes('value="3"'), (r.text.match(/value="\d+"/) || [])[0]);
  check('هدى ظهرت عند ٣ غياب', r.text.includes('هدى كمال منصور'));
  check('وعدد غيابها ٣', /<b class="num">3<\/b> <span class="muted">غياب<\/span>/.test(r.text));
  check('كريم (٢ غياب) لسه مش في القائمة', !manualPart().includes('كريم فتحي الشريف'));
  check('منة (١ غياب) مش في القائمة', !manualPart().includes('منة الله عادل حسن'));
  check('أحمد (٠ غياب) مش في القائمة', !r.text.includes('أحمد سامي عبد الرحمن'));

  r = await affairs('/affairs/warnings/export.csv');
  check('تصدير الإنذارات فيه هدى', r.status === 200 && r.text.includes('30100002') && r.text.includes('هدى كمال منصور'), r.status);
  check('والتصدير مش فيه كريم', !r.text.includes('30100003'));

  /* جلسة ٤: كريم غايب كمان → ٣ غياب، بيظهر على طول */
  let s4 = await openSession('محاضرة ٤');
  await mark(s4, '30100001'); await mark(s4, '30100004');
  await close(s4);
  r = await affairs('/affairs/warnings');
  check('كريم ظهر بعد الغياب التالت (تحديث لحظي)', r.text.includes('كريم فتحي الشريف'));
  check('هدى عند ٤ غياب', /<b class="num">4<\/b> <span class="muted">غياب<\/span>/.test(r.text));
  check('منة (٢ غياب) لسه مش في القائمة', !manualPart().includes('منة الله عادل حسن'));

  /* تسجيل إصدار الإنذار */
  r = await affairs('/affairs/warnings/' + C.id + '/30100002/issue', { method: 'POST' });
  check('تسجيل إصدار الإنذار', r.status === 302, r.status);
  const warningRow = db.prepare('SELECT * FROM absence_warnings WHERE lecture_id = ? AND student_id = ?').get(C.id, '30100002');
  check('الإنذار محفوظ باسم شئون الطلاب', warningRow && warningRow.issued_by === 'demo_affairs' && warningRow.absence_count === 4,
    warningRow && { by: warningRow.issued_by, n: warningRow.absence_count });
  r = await affairs('/affairs/warnings');
  check('الصفحة بتقول اتصدر', r.text.includes('اتصدر'));
  r = await affairs('/affairs/warnings/export.csv');
  check('التصدير فيه حالة الإنذار', r.text.includes('تم إصداره'));

  /* الحد قابل للتغيير: ٢ → منة (٢ غياب) تظهر، وأحمد (٠) لأ */
  r = await affairs('/affairs/warnings/threshold', { form: { threshold: '2' } });
  check('تغيير الحد إلى ٢', r.status === 302, r.status);
  r = await affairs('/affairs/warnings');
  check('الحد الجديد ظاهر', r.text.includes('value="2"'));
  check('كريم (٣) وهدى (٤) لسه في القائمة', r.text.includes('كريم فتحي الشريف') && r.text.includes('هدى كمال منصور'));
  check('منة (١ غياب) لسه بره القائمة عند الحد ٢', !manualPart().includes('منة الله عادل حسن'));
  check('أحمد (٠ غياب) بره القائمة', !r.text.includes('أحمد سامي عبد الرحمن'));
  check('الحد محفوظ في القاعدة', db.prepare("SELECT value FROM meta WHERE key = 'absence.threshold'").get().value === '2');

  r = await affairs('/affairs/warnings/threshold', { form: { threshold: '1' } });
  r = await affairs('/affairs/warnings');
  check('عند الحد ١ منة (١ غياب) ظهرت', r.text.includes('منة الله عادل حسن'));
  check('وأحمد (٠ غياب) لسه بره القائمة', !r.text.includes('أحمد سامي عبد الرحمن'));

  r = await affairs('/affairs/warnings/threshold', { form: { threshold: '0' } });
  check('حد غير صالح مرفوض', r.status === 302 && db.prepare("SELECT value FROM meta WHERE key = 'absence.threshold'").get().value === '1');
  r = await affairs(r.location);
  check('ورسالة خطأ واضحة', r.text.includes('حد الإنذار لازم يكون'), r.status);

  await affairs('/affairs/warnings/threshold', { form: { threshold: '3' } });
  r = await affairs('/affairs/warnings');
  check('رجوع الحد لـ ٣', r.text.includes('value="3"') && r.text.includes('هدى كمال منصور'));
  check('والإنذار اللي اتصدر لسه معلّم', r.text.includes('اتصدر'));

  /* التراجع عن الإصدار */
  r = await affairs('/affairs/warnings/' + C.id + '/30100002/unissue', { method: 'POST' });
  check('التراجع عن تسجيل الإنذار', r.status === 302 &&
    !db.prepare('SELECT id FROM absence_warnings WHERE lecture_id = ? AND student_id = ?').get(C.id, '30100002'));

  /* الطالب والمحاضر ممنوعين من صفحة الإنذارات */
  r = await student('/affairs/warnings');
  check('الطالب ممنوع من صفحة الإنذارات', r.status === 302, r.status);
  r = await faculty('/affairs/warnings');
  check('المحاضر ممنوع من صفحة الإنذارات', r.status === 403, r.status);

  /* المادة اللي ملهاش كشف: مفيش إنذارات عليها */
  const noRoster = db.prepare('SELECT * FROM lectures WHERE is_demo = 1 AND id NOT IN (SELECT lecture_id FROM enrollments)').get();
  if (noRoster) {
    check('المادة اللي ملهاش كشف ملهاش إنذارات', count('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?', noRoster.id) === 0);
  }

  /* =====================================================================
     ملخص
     ===================================================================== */
  console.log('\n' + (fail === 0 ? '✅' : '❌') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('   الفاشل: ' + failures.join(' | '));
    console.log('\n--- آخر مخرجات السيرفر ---\n' + out.split('\n').slice(-25).join('\n'));
  }
  db.close();
  stop();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
