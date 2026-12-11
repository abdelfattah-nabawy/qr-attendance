'use strict';
/**
 * اختبار شامل محلي:
 *   1) صفحة البداية والبوابات التلاتة (ومن غير دخول تلقائي)
 *   2) حسابات الموظفين: إنشاء من المدير + كلمة مرور مؤقتة تظهر مرة واحدة + تغيير إجباري
 *   3) شئون الطلاب: استيراد الكشف، التعديل، الحظر، إعادة التعيين، التصدير، سجل التدقيق
 *   4) صلاحيات: شئون الطلاب ممنوع من الجلسات، عضو هيئة التدريس بيشوف جلساته بس، الطالب ممنوع من مسارات الإدارة
 *   5) حضور كامل: QR + كود يدوي + منع التكرار + قفل الجهاز
 *   6) الحسابات التجريبية: بتتحذف بضغطة، واستيراد الكشف الحقيقي مش بيتأثر
 *
 * التشغيل: node test/e2e.js
 *           ROSTER_FILE=/path/roster.csv node test/e2e.js   (كشف حقيقي كمان)
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const PORT = Number(process.env.TEST_PORT || 4599);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-e2e-${Date.now()}.db`);
const ADMIN_PASS = 'admin-test-123';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++; failures.push(name);
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''));
  }
}

/* عميل بسيط بكوكيز */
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
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    set.forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v) jar.delete(k); else jar.set(k, v);
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text, json, location: res.headers.get('location'), headers: res.headers };
  };
  req.jar = jar;
  return req;
}

/* كشف تجريبي مُولَّد بالكامل — مفيش أي رقم قومي حقيقي */
const ROSTER = [
  ['academic_number', 'name', 'level', 'national_id', 'mobile'],
  ['20231001', 'مريم أحمد عبد الله', 'الأول', '30001011234567', '1092297989'],
  ['20231002', 'محمد إبراهيم سيد', 'الأول', '30001011234575', ''],
  ['20231003', 'سارة مصطفى كامل', 'الأول', '3000101123', '1000000000'],   // رقم قومي ١٠ أرقام (غير قياسي)
  ['20231004', 'نور محمد السيد', 'الأول', '30001011234583', ''],
  ['20231004', 'نور محمد السيد', 'الأول', '30001011234583', ''],          // تكرار في الملف
  ['', 'بدون رقم جامعي', 'الأول', '30001011234591', '']                   // صف مرفوض
].map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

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


async function main() {
  const pg = require('./pg-helpers');
  await pg.resetDatabase();
  console.log('• تشغيل السيرفر على المنفذ ' + PORT + ' وقاعدة ' + DB);
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATABASE_PATH: DB,
      APP_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0123456789',
      SEED_DEMO_ACCOUNTS: '1',
      DEMO_PASSWORD: 'e2e-demo-pass-1',
      DEMO_SCOPE_ENFORCE: '0',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4',
      NODE_ENV: 'development',
      MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d.toString(); });
  server.stderr.on('data', (d) => { out += d.toString(); });

  const stop = () => { try { server.kill('SIGTERM'); } catch (e) {} };
  process.on('exit', stop);

  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) {}
    await sleep(120);
  }
  const health = await (await fetch(BASE + '/healthz/detail')).json();
  check('السيرفر يعمل', health.ok === true, health);

  const db = require('./pg-helpers').openDb(DB);

  const admin = client();
  const anon = client();

  /* =====================================================================
     1) صفحة البداية والبوابات
     ===================================================================== */
  console.log('\n1) صفحة البداية والبوابات');
  let r = await anon('/');
  check('الصفحة الرئيسية صفحة دخول (200)', r.status === 200, r.status);
  check('فيها بوابة شئون الطلاب', r.text.includes('شئون الطلاب') && r.text.includes('/login?role=affairs'));
  check('فيها بوابة عضو هيئة التدريس', r.text.includes('عضو هيئة التدريس') && r.text.includes('/login?role=faculty'));
  check('فيها بوابة الطالب', r.text.includes('/student/login'));
  check('فيها دخول المدير (مخفي شوية)', r.text.includes('دخول مدير النظام') && r.text.includes('/login?role=admin'));
  check('مفيش أي رابط GitHub في الصفحة', !/github|gitlab/i.test(r.text), (r.text.match(/github[^"'<> ]*/gi) || []).slice(0, 5));
  check('مفيش دخول تلقائي ولا بيانات على الصفحة', !r.text.includes('لوحة التحكم') && !r.text.includes('جلسة مفتوحة'));

  r = await anon('/login?role=affairs');
  check('صفحة دخول شئون الطلاب', r.status === 200 && r.text.includes('دخول شئون الطلاب'), r.status);
  r = await anon('/login?role=faculty');
  check('صفحة دخول هيئة التدريس', r.status === 200 && r.text.includes('دخول عضو هيئة التدريس'), r.status);
  r = await anon('/login?role=admin');
  check('صفحة دخول المدير', r.status === 200 && r.text.includes('دخول مدير البرنامج'), r.status);

  /* الحسابات التجريبية (البذرة الكاملة: دكتور / شئون / طالب) — DEMO_PASSWORD بيخلي كلمة المرور ثابتة للاختبار */
  const DEMO_PASS = { 'demo_affairs': 'e2e-demo-pass-1', 'demo_doctor': 'e2e-demo-pass-1' };
  const affairs = client();
  r = await affairs('/login', { form: { username: 'demo_affairs', password: DEMO_PASS.demo_affairs, door: 'affairs' } });
  check('دخول شئون الطلاب التجريبي (demo_affairs)', r.status === 302 && r.location === '/affairs', { s: r.status, l: r.location });

  const faculty = client();
  r = await faculty('/login', { form: { username: 'demo_doctor', password: DEMO_PASS.demo_doctor, door: 'faculty' } });
  check('دخول عضو هيئة التدريس التجريبي (demo_doctor)', r.status === 302 && r.location === '/faculty', { s: r.status, l: r.location });

  const student = client();
  r = await studentLogin(student, '99900001', '30101019900011');
  check('دخول الطالب التجريبي (رقم جامعي + رقم قومي)', r.status === 302 && ['/me', '/me/password'].includes(r.location), { s: r.status, l: r.location });

  r = await affairs('/');
  check('شئون الطلاب المسجّل يروح لوحته', r.status === 302 && r.location === '/affairs', r.location);
  r = await faculty('/');
  check('عضو هيئة التدريس المسجّل يروح لوحته', r.status === 302 && r.location === '/faculty', r.location);
  r = await student('/');
  check('الطالب المسجّل يروح لحسابه', r.status === 302 && r.location === '/me', r.location);

  const wrongDoor = client();
  r = await wrongDoor('/login', { form: { username: 'demo_affairs', password: DEMO_PASS.demo_affairs, door: 'admin' } });
  check('حساب شئون الطلاب على بوابة المدير مرفوض', r.status === 401, r.status);

  r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302 && r.location === '/admin', { s: r.status, l: r.location });

  r = await admin('/admin');
  check('لوحة المدير تفتح', r.status === 200 && r.text.includes('لوحة التحكم'), r.status);
  check('لوحة المدير بتنبّه على الحسابات التجريبية', r.text.includes('حسابات تجريبية مفتوحة'));

  /* الحساب التجريبي ممنوع من الكشوف والبيانات الحقيقية — باقي الاختبارات بحساب شئون حقيقي */
  await admin('/admin/users', { form: { name: 'أ. شئون حقيقية', username: 'affreal', role: 'affairs', password: 'affreal-pass-1' } });
  await affairs('/logout', { method: 'POST' });
  r = await affairs('/login', { form: { username: 'affreal', password: 'affreal-pass-1', door: 'affairs' } });
  if (r.location === '/password' || r.status === 302) {
    await affairs('/password', { form: { current: 'affreal-pass-1', next: 'affreal-pass-2', confirm: 'affreal-pass-2' } });
  }
  r = await affairs('/affairs');
  check('دخول حساب شئون حقيقي للاختبارات', r.status === 200, r.status);

  /* =====================================================================
     2) حسابات الموظفين
     ===================================================================== */
  console.log('\n2) إنشاء حسابات الموظفين وكلمة المرور المؤقتة');
  r = await admin('/admin/users');
  check('صفحة حسابات الموظفين تفتح', r.status === 200 && r.text.includes('حسابات الموظفين'), r.status);

  r = await admin('/admin/users', { form: { name: 'أ. سامية عبد الله', username: 'affairs2', role: 'affairs', password: '' } });
  check('إنشاء حساب شئون طلاب بكلمة مرور مولّدة', r.status === 302 && /created=/.test(r.location || ''), r.location);
  const createdUrl = r.location;
  r = await admin(createdUrl);
  const tempMatch = r.text.match(/<code dir="ltr">affairs2<\/code>\s*<span>كلمة المرور المؤقتة<\/span>\s*<code dir="ltr">([^<]+)<\/code>/);
  check('كلمة المرور المؤقتة تظهر مرة واحدة', r.status === 200 && !!tempMatch, r.text.includes('كلمة المرور المؤقتة'));
  const tempPass = tempMatch ? tempMatch[1] : 'X';
  r = await admin(createdUrl);
  check('إعادة تحميل الصفحة مش بتعرض كلمة المرور تاني', r.status === 200 && !r.text.includes('كلمة المرور المؤقتة'));

  const affairs2 = client();
  r = await affairs2('/login', { form: { username: 'affairs2', password: tempPass, door: 'affairs' } });
  check('الحساب الجديد يدخل بكلمة المرور المؤقتة', r.status === 302 && r.location === '/password', { s: r.status, l: r.location });
  r = await affairs2('/affairs');
  check('ممنوع يشتغل قبل تغيير كلمة المرور', r.status === 302 && r.location === '/password', { s: r.status, l: r.location });
  r = await affairs2('/api/session/any/live');
  check('واجهات API كمان مقفولة قبل التغيير', r.status === 403 && r.json && r.json.reason === 'password_change', r.status);
  r = await affairs2('/password', { form: { current: 'wrong-pass-1', next: 'new-pass-123', confirm: 'new-pass-123' } });
  check('كلمة المرور الحالية الغلط مرفوضة', r.status === 302 && /e=/.test(r.location || ''), r.location);
  r = await affairs2('/password', { form: { current: tempPass, next: 'new-pass-123', confirm: 'new-pass-123' } });
  check('تغيير كلمة المرور نجح', r.status === 302 && r.location === '/password?saved=1', r.location);
  r = await affairs2('/affairs');
  check('بعد التغيير الحساب شغّال', r.status === 200 && r.text.includes('استيراد كشف الطلاب'), r.status);

  r = await admin('/admin/users', { form: { name: 'د. هدى فتحي', username: 'faculty2', role: 'faculty', password: 'fac2-pass-1' } });
  check('إنشاء حساب عضو هيئة تدريس', r.status === 302 && /created=/.test(r.location || ''), r.location);
  r = await admin(r.location);
  check('كلمة المرور اللي كتبها المدير تظهر مرة واحدة', r.text.includes('fac2-pass-1'));

  const faculty2 = client();
  r = await faculty2('/login', { form: { username: 'faculty2', password: 'fac2-pass-1', door: 'faculty' } });
  check('عضو هيئة التدريس الجديد يدخل ويُطلب منه التغيير', r.status === 302 && r.location === '/password', r.location);
  r = await faculty2('/password', { form: { current: 'fac2-pass-1', next: 'fac2-pass-2', confirm: 'fac2-pass-2' } });
  check('غيّر كلمة المرور', r.status === 302 && r.location === '/password?saved=1', r.location);

  /* =====================================================================
     3) شئون الطلاب: الكشف والحسابات
     ===================================================================== */
  console.log('\n3) استيراد الكشف وإدارة الحسابات (شئون الطلاب)');
  r = await affairs('/affairs');
  check('صفحة شئون الطلاب تفتح', r.status === 200 && r.text.includes('استيراد كشف الطلاب'), r.status);

  /* كل نموذج في الصفحة لازم يشاور على مسار الدور الصح — مش مسار إدارة قديم */
  const formActions = (html) => Array.from(html.matchAll(/action="([^"]+)"/g)).map((m) => m[1]);
  const badForms = (html, allowed) => formActions(html).filter((a) => !allowed.some((p) => a.startsWith(p)));
  const affairsBad = badForms(r.text, ['/affairs', '/logout']);
  check('نماذج صفحة شئون الطلاب كلها على مسارات /affairs', affairsBad.length === 0, affairsBad);
  const usersPage = await admin('/admin/users');
  const usersBad = badForms(usersPage.text, ['/admin/users', '/logout', '/lectures']);
  check('نماذج صفحة الموظفين على مسارات /admin/users', usersBad.length === 0, usersBad);

  r = await affairs('/affairs/roster/import', { form: { csv: ROSTER, filename: 'test.csv' } });
  const t1 = r.text;
  check('الاستيراد نجح', r.status === 200 && t1.includes('نتيجة الاستيراد'), r.status);
  check('٤ حسابات جديدة', /4 حساب جديد/.test(t1), (t1.match(/\d+ حساب جديد/) || [])[0]);
  check('مكرر واحد مدموج', /1 مكرر مدموج/.test(t1));
  check('صف مرفوض واحد', /1 مرفوض/.test(t1));
  check('رقم غير قياسي واحد', /1 رقم قومي غير قياسي/.test(t1));

  const row = db.prepare('SELECT * FROM students WHERE id = ?').get('20231001');
  check('الحساب اتعمل', !!row);
  check('الرقم القومي محفوظ كبصمة + آخر ٤ أرقام بس', row.national_id_full === null && row.national_id_hash.length === 64 && row.national_id_tail === '4567',
    { full: row.national_id_full, tail: row.national_id_tail });
  check('الموبايل الفاضي مقبول', db.prepare('SELECT mobile FROM students WHERE id = ?').get('20231002').mobile === null);
  check('عدد الحسابات = ٨ (٤ من الكشف + ٤ طلبة تجريبيين)', db.prepare('SELECT COUNT(*) n FROM students').get().n === 8, db.prepare('SELECT COUNT(*) n FROM students').get().n);

  r = await affairs('/affairs/roster/import', { form: { csv: ROSTER, filename: 'test.csv' } });
  check('إعادة الاستيراد لا تضاعف', /4 بدون تغيير/.test(r.text), (r.text.match(/\d+ بدون تغيير/) || [])[0]);

  const auditRow = db.prepare("SELECT * FROM audit WHERE action = 'roster.import' ORDER BY id DESC LIMIT 1").get();
  check('سجل التدقيق فيه الفاعل ودوره', auditRow && auditRow.actor === 'affreal' && auditRow.role === 'affairs',
    auditRow && { actor: auditRow.actor, role: auditRow.role });

  /* تعديل + حظر + إعادة تعيين + تصدير */
  r = await affairs('/affairs/20231002/edit', { form: { name: 'محمد إبراهيم سيد أحمد', group: 'الأول', mobile: '01000000001', national_id: '' } });
  check('تعديل بيانات طالب', r.status === 302, r.status);
  check('التعديل محفوظ', db.prepare('SELECT name, mobile FROM students WHERE id = ?').get('20231002').mobile === '01000000001');

  r = await affairs('/affairs/block/20231002', { method: 'POST' });
  check('حظر حساب', r.status === 302);
  r = await affairs('/affairs/approve/20231002', { method: 'POST' });
  check('رفع الحظر', r.status === 302);
  check('الحساب رجع مفعّل', db.prepare('SELECT status FROM students WHERE id = ?').get('20231002').status === 'active');

  r = await affairs('/affairs/reset/20231001', { method: 'POST' });
  check('إعادة تعيين حساب', r.status === 302);
  check('إعادة التعيين زوّدت نسخة الجلسات', db.prepare('SELECT token_version FROM students WHERE id = ?').get('20231001').token_version === 1);

  r = await affairs('/affairs/export.csv');
  check('تصدير الكشف يشتغل', r.status === 200 && r.text.includes('الرقم الجامعي'));
  check('التصدير مش فيه الرقم القومي كامل', !r.text.includes('30001011234567'));

  r = await affairs('/admin/audit');
  check('شئون الطلاب ممنوع من سجل التدقيق', r.status === 403, r.status);

  /* =====================================================================
     4) الصلاحيات
     ===================================================================== */
  console.log('\n4) صلاحيات الأدوار (سيرفر، مش واجهة)');

  /* شئون الطلاب: ممنوع من الجلسات والحضور وحسابات الموظفين */
  r = await affairs('/sessions');
  check('شئون الطلاب ممنوع من قائمة الجلسات', r.status === 403, r.status);
  r = await affairs('/faculty');
  check('شئون الطلاب ممنوع من لوحة هيئة التدريس', r.status === 403, r.status);
  r = await affairs('/lectures');
  check('شئون الطلاب ممنوع من المواد', r.status === 403, r.status);
  r = await affairs('/admin');
  check('شئون الطلاب ممنوع من لوحة المدير', r.status === 403, r.status);
  r = await affairs('/admin/users');
  check('شئون الطلاب ممنوع من حسابات الموظفين', r.status === 403, r.status);
  r = await affairs('/admin/users', { form: { name: 'x y z', username: 'hacker1', role: 'faculty', password: 'hack-pass-1' } });
  check('شئون الطلاب ممنوع من إنشاء حسابات موظفين', r.status === 403, r.status);
  check('مفيش حساب اتعمل', !db.prepare("SELECT id FROM users WHERE username = 'hacker1'").get());

  const demoSession = db.prepare("SELECT * FROM sessions WHERE status = 'open' ORDER BY opened_at DESC LIMIT 1").get();
  check('فيه جلسة تجريبية مفتوحة', !!demoSession);

  r = await affairs('/session/' + demoSession.id);
  check('شئون الطلاب ممنوع من فتح جلسة', r.status === 403, r.status);
  r = await affairs('/api/session/' + demoSession.id + '/live');
  check('شئون الطلاب ممنوع من الحضور المباشر', r.status === 403, r.status);
  r = await affairs('/api/session/' + demoSession.id + '/qr');
  check('شئون الطلاب ممنوع من كود QR', r.status === 403, r.status);
  r = await affairs('/session/' + demoSession.id + '/export.csv');
  check('شئون الطلاب ممنوع من تصدير الحضور', r.status === 403, r.status);
  r = await affairs('/sessions', { form: { lecture_id: '1', title: 'جلسة ممنوعة' } });
  check('شئون الطلاب ممنوع من فتح جلسة (POST)', r.status === 403, r.status);
  r = await affairs('/lectures', { form: { code: 'X-1', name: 'مادة ممنوعة' } });
  check('شئون الطلاب ممنوع من إضافة مواد', r.status === 403, r.status);

  /* المدير بيسند مادة تانية لعضو هيئة التدريس التاني + جلسة بتاعته */
  r = await admin('/lectures', { form: { code: 'NUR-233', name: 'تمريض نفسي', owner_user_id: String(db.prepare("SELECT id FROM users WHERE username='faculty2'").get().id) } });
  check('المدير أضاف مادة وأسندها لعضو هيئة التدريس', r.status === 302, r.status);
  const lec2 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-233'").get();
  check('المادة مربوطة بعضو هيئة التدريس', lec2 && lec2.owner_user_id > 0);

  r = await faculty2('/sessions', { form: { lecture_id: String(lec2.id), title: 'جلسة د. هدى السرية', hall: 'مدرج ب' } });
  check('عضو هيئة التدريس فتح جلسة لمادته', r.status === 302 && /\/session\//.test(r.location || ''), r.location);
  const session2 = (r.location || '').split('/session/')[1];

  /* عضو هيئة التدريس الأول مايشوفش جلسة التاني */
  const facHome = await faculty('/faculty');
  check('لوحة عضو هيئة التدريس بتفتح', facHome.status === 200 && facHome.text.includes('أهلًا'), facHome.status);
  const facultyBad = badForms(facHome.text, ['/sessions', '/logout', '/password']);
  check('نماذج لوحة عضو هيئة التدريس على مساراته', facultyBad.length === 0, facultyBad);
  const adminHome = await admin('/admin');
  const adminBad = badForms(adminHome.text, ['/sessions', '/admin', '/affairs', '/logout', '/lectures']);
  check('نماذج لوحة المدير على مسارات مسموحة', adminBad.length === 0, adminBad);
  r = await faculty('/sessions');
  check('جلساتي بتعرض جلساتي أنا بس', r.status === 200 && !r.text.includes('جلسة د. هدى السرية'), r.status);
  check('وجلساتي فيها الجلسة التجريبية', r.text.includes('محاضرة تجريبية'));
  r = await faculty('/session/' + session2);
  check('ممنوع يفتح جلسة زميله', r.status === 403, r.status);
  r = await faculty('/api/session/' + session2 + '/live');
  check('ممنوع يشوف حضور جلسة زميله', r.status === 403, r.status);
  r = await faculty('/api/session/' + session2 + '/qr');
  check('ممنوع ياخد كود QR لجلسة زميله', r.status === 403, r.status);
  r = await faculty('/session/' + session2 + '/export.csv');
  check('ممنوع يصدّر حضور جلسة زميله', r.status === 403, r.status);
  r = await faculty('/api/session/' + session2 + '/close', { json: {} });
  check('ممنوع يقفل جلسة زميله', r.status === 403, r.status);
  r = await faculty('/api/session/' + session2 + '/mark', { json: { studentId: '20231001' } });
  check('ممنوع يسجّل حضور في جلسة زميله', r.status === 403, r.status);
  r = await faculty('/sessions', { form: { lecture_id: String(lec2.id), title: 'جلسة على مادة الغير' } });
  check('ممنوع يفتح جلسة على مادة مش بتاعته', r.status === 403, r.status);
  check('مفيش جلسة اتفتحت على مادة الغير', !db.prepare('SELECT id FROM sessions WHERE title = ?').get('جلسة على مادة الغير'));

  /* عضو هيئة التدريس ممنوع من شئون الطلاب */
  r = await faculty('/affairs');
  check('عضو هيئة التدريس ممنوع من شئون الطلاب', r.status === 403, r.status);
  r = await faculty('/affairs/roster/import', { form: { csv: ROSTER } });
  check('ممنوع من استيراد الكشف', r.status === 403, r.status);
  r = await faculty('/admin/users');
  check('ممنوع من حسابات الموظفين', r.status === 403, r.status);

  /* جلسة عضو هيئة التدريس على مادته: شغالة بالكامل */
  r = await faculty('/sessions', { form: { lecture_id: String(db.prepare('SELECT id FROM lectures WHERE is_demo = 1').get().id), title: 'محاضرة اختبار الصلاحيات', hall: 'مدرج أ' } });
  check('عضو هيئة التدريس فتح جلسة على مادته', r.status === 302 && /\/session\//.test(r.location || ''), r.location);
  const session1 = (r.location || '').split('/session/')[1];
  r = await faculty('/api/session/' + session1 + '/qr');
  const qr = r.json;
  check('كود QR لجلسة بتاعته', r.status === 200 && qr.status === 'open' && !!qr.token, r.status);
  r = await faculty('/api/session/' + session1 + '/live');
  check('الحضور المباشر لجلسة بتاعته', r.status === 200 && Array.isArray(r.json.records), r.status);

  /* الطالب: ممنوع من كل مسارات الإدارة */
  r = await student('/admin');
  check('الطالب ممنوع من لوحة المدير', (r.status === 302 && /^\/login/.test(r.location || '')) || r.status === 403, { s: r.status, l: r.location });
  r = await student('/affairs');
  check('الطالب ممنوع من شئون الطلاب', (r.status === 302 && /^\/login/.test(r.location || '')) || r.status === 403, { s: r.status, l: r.location });
  r = await student('/admin/users');
  check('الطالب ممنوع من حسابات الموظفين', r.status === 302 || r.status === 403, r.status);
  r = await student('/api/session/' + session1 + '/live');
  check('الطالب ممنوع من API الحضور', r.status === 401 || r.status === 403, r.status);
  r = await student('/sessions');
  check('الطالب ممنوع من الجلسات', r.status === 302 || r.status === 403, r.status);
  check('ردود المنع مش بتسرّب بيانات', !r.text.includes('لوحة التحكم'));

  /* =====================================================================
     5) حضور الطالب
     ===================================================================== */
  console.log('\n5) حضور الطالب بالكود');
  const token = (qr.url || '').split('/c/')[1];
  check('رابط الحضور جاهز', !!token);

  r = await anon('/api/handshake', { json: { token } });
  check('بدون دخول: يطلب تسجيل الدخول', r.status === 401 && r.json.reason === 'login');

  const studentA = client();
  r = await studentLogin(studentA, '20231001', '30001011234567');
  check('الطالب يدخل بالرقم الجامعي + الرقم القومي', r.status === 302 && ['/me', '/me/password'].includes(r.location), { s: r.status, l: r.location });
  r = await studentA('/me');
  check('صفحة حسابي بتعرض اسمه', r.status === 200 && r.text.includes('مريم أحمد عبد الله'));
  check('الرقم القومي معروض مموّه', r.text.includes('••••••••••4567') && !r.text.includes('30001011234567'));

  r = await studentA('/api/handshake', { json: { token, device: 'DEV-TEST' } });
  check('التذكرة اتصرفت', r.status === 200 && !!r.json.ticket, r.json);
  const ticket = r.json.ticket;
  r = await studentA('/api/checkin', { json: { ticket, device: 'DEV-TEST' } });
  check('تسجيل الحضور نجح', r.status === 200 && r.json.ok === true, r.json);
  check('الحضور مربوط بالحساب', db.prepare('SELECT student_id FROM attendance WHERE session_id = ?').get(session1).student_id === '20231001');
  r = await studentA('/api/checkin', { json: { ticket, device: 'DEV-TEST' } });
  check('ممنوع يسجّل مرتين', r.status === 409, r.status);

  /* الكود اليدوي */
  r = await faculty('/api/session/' + session1 + '/qr');
  const code = r.json.code;
  const studentB = client();
  await studentLogin(studentB, '20231002', '30001011234575');
  r = await studentB('/api/code', { json: { code, device: 'DEV-2' } });
  check('الكود اليدوي بيصرف تذكرة', r.status === 200 && !!r.json.ticket, r.json);
  r = await studentB('/api/checkin', { json: { ticket: r.json.ticket, device: 'DEV-2' } });
  check('حضور الطالب التاني بالكود اليدوي', r.status === 200 && r.json.ok === true);

  /* قفل الجهاز */
  const lockRow = db.prepare('SELECT * FROM device_locks WHERE student_id = ? AND released_at IS NULL').get('20231001');
  check('قفل الجهاز اتسجّل بعد الحضور', !!lockRow);
  const sameDevice = client();
  sameDevice.jar.set('hudoor_device', studentA.jar.get('hudoor_device'));
  await studentLogin(sameDevice, '20231004', '30001011234583');
  r = await sameDevice('/api/handshake', { json: { token, device: 'DEV-TEST', fp: '' } });
  check('نفس الجهاز ممنوع يسجّل طالبًا تاني', r.status === 403 && r.json.reason === 'device_lock', r.json);
  r = await affairs('/affairs/locks/release-all', { method: 'POST' });
  check('شئون الطلاب بتحرر أقفال الأجهزة', r.status === 302, r.status);
  r = await sameDevice('/api/handshake', { json: { token, device: 'DEV-TEST', fp: '' } });
  check('بعد التحرير الجهاز يقدر يسجّل', r.status === 200 && !!r.json.ticket, r.status);

  /* التسجيل اليدوي من المحاضر */
  r = await faculty('/api/session/' + session1 + '/mark', { json: { studentId: '20231003' } });
  check('المحاضر يسجّل حضور يدوي في جلسة بتاعته', r.status === 200 && r.json.ok === true, r.json);

  /* =====================================================================
     6) الحسابات التجريبية: الحذف بضغطة + استيراد الكشف الحقيقي
     ===================================================================== */
  console.log('\n6) الحسابات التجريبية والحذف بضغطة');
  const demoStudentRow = db.prepare('SELECT * FROM students WHERE id = ?').get('99900003');
  check('الطالب التجريبي معلّم is_demo', demoStudentRow && demoStudentRow.is_demo === 1);
  check('حسابات الموظفين التجريبية معلّمة', db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n === 8,
    db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n);

  r = await affairs('/affairs');
  check('شئون الطلاب بتشوف الطالب التجريبي بشارة', r.status === 200 && r.text.includes('تجريبي'));

  if (process.env.ROSTER_FILE && fs.existsSync(process.env.ROSTER_FILE)) {
    const buf = fs.readFileSync(process.env.ROSTER_FILE);
    const before = db.prepare('SELECT COUNT(*) n FROM students').get().n;
    const started = Date.now();
    r = await affairs('/affairs/roster/import', { json: { filebase64: buf.toString('base64'), filename: path.basename(process.env.ROSTER_FILE) } });
    const ms = Date.now() - started;
    const m = r.text.match(/نتيجة الاستيراد:<\/b>\s*(\d+) حساب جديد · (\d+) معدّل · (\d+) بدون تغيير/);
    console.log(`   الكشف الحقيقي: ${m ? m[1] : '?'} جديد · ${m ? m[2] : '?'} معدّل · ${m ? m[3] : '?'} بدون تغيير · ${ms}ms`);
    check('استيراد الكشف الحقيقي نجح مع وجود الحسابات التجريبية', r.status === 200 && !!m, r.status);
    const after = db.prepare('SELECT COUNT(*) n FROM students').get().n;
    check('كل صفوف الكشف اتحوّلت لحسابات', after - before === Number(m ? m[1] : -1), { before, after });
  } else {
    // بديل: كشف تاني بأرقام جلوس مختلفة للتأكد إن الاستيراد مش بيتأثر بالحسابات التجريبية
    const extra = ['academic_number,name,level,national_id',
      '20239999,طالب إضافي,الأول,30001011234609'].join('\n');
    const before = db.prepare('SELECT COUNT(*) n FROM students').get().n;
    r = await affairs('/affairs/roster/import', { form: { csv: extra, filename: 'extra.csv' } });
    check('استيراد كشف إضافي مع وجود الحسابات التجريبية', r.status === 200 && /1 حساب جديد/.test(r.text), r.status);
    check('الطالب التجريبي موجود زي ما هو', db.prepare('SELECT COUNT(*) n FROM students WHERE id = ?').get('99900003').n === 1);
    check('عدد الحسابات زاد واحد بس', db.prepare('SELECT COUNT(*) n FROM students').get().n === before + 1);
  }

  /* حذف الطالب التجريبي */
  r = await admin('/admin/demo/student/99900003', { method: 'POST' });
  check('حذف الطالب التجريبي بضغطة', r.status === 302, r.status);
  check('الطالب التجريبي اتشال من القاعدة', !db.prepare('SELECT id FROM students WHERE id = ?').get('99900003'));
  const afterDelete = client();
  r = await studentLogin(afterDelete, '99900003', '30101019900013');
  check('دخول الطالب التجريبي بقى مرفوض', r.status === 401, r.status);

  /* حذف حساب عضو هيئة التدريس التجريبي (ومعاه جلساته) */
  const demoFaculty = db.prepare("SELECT * FROM users WHERE role = 'faculty' AND is_demo = 1").get();
  r = await admin('/admin/demo/user/' + demoFaculty.id, { method: 'POST' });
  check('حذف عضو هيئة التدريس التجريبي بضغطة', r.status === 302, r.status);
  check('حسابه اتشال', !db.prepare('SELECT id FROM users WHERE id = ?').get(demoFaculty.id));
  check('جلساته اتشالت', db.prepare('SELECT COUNT(*) n FROM sessions WHERE created_by = ?').get(demoFaculty.id).n === 0);
  check('جلسات المادة التجريبية اتشالت', db.prepare('SELECT COUNT(*) n FROM sessions WHERE created_by = ?').get(demoFaculty.id).n === 0);

  /* المدير مش بيتحذف */
  const adminUser = db.prepare("SELECT * FROM users WHERE role = 'admin'").get();
  r = await admin('/admin/users/' + adminUser.id + '/delete', { method: 'POST' });
  check('حساب المدير مش بيتحذف', r.status === 302 && db.prepare('SELECT COUNT(*) n FROM users WHERE role = ?').get('admin').n === 1);

  /* حذف كل المتبقي بضغطة واحدة */
  r = await admin('/admin/demo/delete-all', { method: 'POST' });
  check('حذف كل الحسابات التجريبية بضغطة', r.status === 302, r.status);
  check('مفيش حسابات تجريبية باقية', db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n === 0 &&
    db.prepare('SELECT COUNT(*) n FROM students WHERE is_demo = 1').get().n === 0);

  /* الحسابات التجريبية المحذوفة مش بترجع مع إعادة التشغيل */
  stop();
  await sleep(400);
  const server2 = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT + 1), DATABASE_PATH: DB,
      APP_SECRET: 'e2e-secret-e2e-secret-e2e-secret-0123456789',
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0', NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (let i = 0; i < 120; i++) {
    try { const h = await fetch(`http://127.0.0.1:${PORT + 1}/healthz`); if (h.ok) break; } catch (e) {}
    await sleep(120);
  }
  const health2 = await (await fetch(`http://127.0.0.1:${PORT + 1}/healthz/detail`)).json();
  check('بعد إعادة التشغيل: مفيش تكرار للحسابات التجريبية', health2.demo <= 9, health2.demo);
  server2.kill('SIGTERM');
  await sleep(200);

  /* =====================================================================
     ملخص
     ===================================================================== */
  console.log('\n' + (fail === 0 ? '✅' : '❌') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('   الاختبارات الفاشلة: ' + failures.join(' | '));
    console.log('\n--- آخر مخرجات السيرفر ---\n' + out.split('\n').slice(-30).join('\n'));
  }
  db.close();
  stop();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
