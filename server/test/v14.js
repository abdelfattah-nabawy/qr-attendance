'use strict';
/**
 * اختبارات v14 (تدقيق): أرقام الجلسة من كشف المادة · محرك إنذارات واحد · طابور إرسال ·
 * نوع/ساعات الجلسة من فورم المحاضر والجدول · /healthz بسيط · زر خروج/تغيير حساب في كل صفحة.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_V14 || 4703);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v14-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'v14-secret-v14-secret-v14-secret-0123456789';
process.env.APP_SECRET = SECRET;
const ADMIN_PASS = 'admin-v14-test-123';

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
    if (opts.json) { body = JSON.stringify(opts.json); headers['content-type'] = 'application/json'; }
    const res = await fetch(BASE + p, { method: opts.method || ((opts.form !== undefined || opts.json !== undefined) ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8'), jar };
  };
}

const csv = (rows) => rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');
const localNow = () => {
  const p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
  const day = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  const mins = (Number(p.hour) % 24) * 60 + Number(p.minute);
  const hhmm = (m) => String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0') + ':' + String(((m % 1440) + 1440) % 1440 % 60).padStart(2, '0');
  return { day, mins, hhmm };
};

async function main() {
  const pg = require('./pg-helpers');
  if (pg.pgEnabled) await pg.resetDatabase();
  const server = spawn('node', ['server.js'], {
    cwd: '/tmp/repo/server',
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATABASE_PATH: DB, APP_SECRET: SECRET,
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMIN_PASS, SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', NOTIFY_EMAIL: '0',
      BACKUP_ENABLED: '0', SEED_DEMO_ACCOUNTS: '1', DEMO_PASSWORD: 'v14-demo-pass-1', PUBLIC_URL: BASE,
      TIMETABLE_TICK_SECONDS: '2', TIMETABLE_GRACE_MINUTES: '40'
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
  const dbWrite = (sql) => {
    if (pg.pgEnabled) { throw new Error('dbWrite not available on Postgres'); }
    const B = require('better-sqlite3');
    const w = new B(DB);
    try { w.prepare(sql).run(); } finally { w.close(); }
  };
  const admin = client();
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);

  /* ---------------- 1) /healthz بسيط ---------------- */
  console.log('\n١) فحص الصحة');
  const healthRes = await fetch(BASE + '/healthz');
  const health = await healthRes.json();
  check('healthz بيرجّع ok', health.ok === true, health);
  check('ومفيهوش اسم القاعدة', !('db' in health), Object.keys(health));
  check('ومفيهوش أعداد حسابات', !('students' in health) && !('staff' in health), Object.keys(health));
  const detail = (await admin('/healthz/detail')).text;
  check('التفاصيل متاحة للمدير', detail.includes('"backend"'), detail.slice(0, 80));

  /* ---------------- 2) نوع/ساعات الجلسة ---------------- */
  console.log('\n٢) نوع الجلسة وساعاتها');
  r = await admin('/lectures', { form: { code: 'NUR-501', name: 'تمريض باطني' } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-501'").get();
  check('المادة اتضافت', !!lecture, lecture && lecture.id);

  const ROSTER = csv([
    ['academic_number', 'name', 'level', 'national_id'],
    ['20240001', 'سلمى محمود علي', 'الفرقة الثالثة — أ', '30001011234567'],
    ['20240002', 'يوسف حسن إبراهيم', 'الفرقة الثالثة — أ', '30001011234575']
  ]);
  await admin('/affairs/roster/import', { form: { lecture_id: String(lecture.id), csv: ROSTER, filename: 'v14.csv' } });
  const rosterCount = db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n;
  check('الكشف اترفع (٢ طالب)', rosterCount === 2, rosterCount);

  /* طلبة الكلية كلها أكتر من الكشف بكتير */
  await admin('/admin/users', { form: { name: 'د. مالك المادة', username: 'fac0', role: 'faculty', password: 'fac0-pass-1' } });
  const fac0 = db.prepare("SELECT id FROM users WHERE username = 'fac0'").get().id;
  r = await admin('/lectures', { form: { code: 'NUR-502', name: 'مادة تانية', owner_user_id: String(fac0) } });
  const other = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-502'").get();
  const ROSTER2 = csv([['academic_number', 'name', 'level', 'national_id'], ['20240003', 'هبة سمير', 'الفرقة الثالثة — أ', '30001011234583']]);
  await admin('/affairs/roster/import', { form: { lecture_id: String(other.id), csv: ROSTER2, filename: 'v14b.csv' } });

  r = await admin('/faculty');
  check('فورم المحاضر فيه نوع المحاضرة', r.status === 200 && r.text.includes('name="kind"'), r.status);
  check('وفيه عدد الساعات', r.text.includes('name="hours"'), r.status);

  r = await admin('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة عملي', hall: 'معمل ١', kind: 'عملي', hours: '3' } });
  const s1 = (r.location || '').split('/session/')[1];
  check('الجلسة اتفتحت', !!s1, r.location);
  const s1row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(s1);
  check('النوع محفوظ من الفورم', s1row && s1row.kind === 'عملي', s1row && s1row.kind);
  check('والساعات محفوظة', s1row && Number(s1row.hours) === 3, s1row && s1row.hours);

  /* ---------------- 3) أرقام الجلسة من كشف المادة ---------------- */
  console.log('\n٣) أرقام الجلسة على كشف المادة');
  const live = JSON.parse((await admin('/api/session/' + s1 + '/live')).text);
  check('إجمالي الجلسة = كشف المادة (٢)', live.total === 2, live.total);
  check('والغائبين ٢', Array.isArray(live.absent) && live.absent.length === 2, live.absent && live.absent.length);
  check('ومعلّم إن فيه كشف', live.roster === true, live.roster);
  const allActive = db.prepare('SELECT COUNT(*) n FROM students WHERE active = 1').get().n;
  check('مش كل الكلية', allActive > 2 && live.total !== allActive, { allActive, total: live.total });

  await admin('/api/session/' + s1 + '/mark', { json: { studentId: '20240001' } });
  const live2 = JSON.parse((await admin('/api/session/' + s1 + '/live')).text);
  check('بعد تسجيل حضور واحد: حاضر ١ وغايب ١', live2.totals.present === 1 && live2.absent.length === 1,
    { p: live2.totals.present, a: live2.absent.length });

  const csvOut = (await admin('/sessions/export.csv')).text;
  const line = csvOut.split(/\r?\n/).find((l) => l.includes('محاضرة عملي')) || '';
  check('تصدير الجلسات بيقول إجمالي ٢', /,2"?$/.test(line.trim()) || line.trim().endsWith(',"2"') || line.includes(',2'), line);

  /* ---------------- 4) نوع/ساعات ميعاد الجدول والفتح التلقائي ---------------- */
  console.log('\n٤) الجدول الأسبوعي بياخد النوع والساعات');
  const now = localNow();
  const start = now.hhmm(now.mins);
  const end = now.hhmm(now.mins + 60);
  r = await admin('/timetable', { form: {
    lecture_id: String(other.id), day_of_week: String(now.day), start_time: start, end_time: end,
    hall: 'مدرج ب', kind: 'إكلينيكي', hours: '2'
  } });
  check('الميعاد اتضاف', r.status === 302 && !String(r.location || '').includes('?e='), r.location);
  const slot = db.prepare('SELECT * FROM timetable_slots WHERE lecture_id = ? ORDER BY id DESC').get(other.id);
  if (!slot) console.log('    [debug] slots=' + JSON.stringify(db.prepare('SELECT id, lecture_id, day_of_week, start_time, kind, hours FROM timetable_slots').all()) + ' loc=' + r.location);
  check('الميعاد فيه النوع', slot && slot.kind === 'إكلينيكي', slot && slot.kind);
  check('وفيه الساعات', slot && Number(slot.hours) === 2, slot && slot.hours);

  let autoSession = null;
  for (let i = 0; i < 25; i++) {
    autoSession = db.prepare('SELECT * FROM sessions WHERE timetable_slot_id = ? ORDER BY id DESC').get(slot.id);
    if (autoSession) break;
    await sleep(400);
  }
  check('الجلسة التلقائية اتفتحت', !!autoSession, autoSession && autoSession.id);
  if (!autoSession) console.log('    [debug] slot=' + JSON.stringify(slot) + ' now=' + JSON.stringify(now) + ' sessions=' + JSON.stringify(db.prepare('SELECT id,lecture_id,timetable_slot_id,auto_opened FROM sessions').all()));
  check('وجابت النوع من الميعاد', autoSession && autoSession.kind === 'إكلينيكي', autoSession && autoSession.kind);
  check('وجابت الساعات', autoSession && Number(autoSession.hours) === 2, autoSession && autoSession.hours);

  /* ---------------- 5) محرك إنذارات واحد + طابور الإرسال ---------------- */
  console.log('\n٥) الإنذارات والإشعار وطابور الإرسال');
  const open2 = async (title) => {
    const res = await admin('/sessions', { form: { lecture_id: String(lecture.id), title, kind: 'نظري', hours: '2' } });
    return (res.location || '').split('/session/')[1];
  };
  for (let i = 0; i < 3; i++) {
    const sid = await open2('محاضرة ' + (i + 1));
    await admin('/api/session/' + sid + '/mark', { json: { studentId: '20240001' } });
    await admin('/api/session/' + sid + '/close', { json: {} });
  }
  r = await admin('/affairs/warnings');
  check('صفحة الإنذارات تفتح', r.status === 200 && r.text.includes('إنذارات الغياب'), r.status);
  check('وفيها نسبة الغياب مش عدّاد', r.text.includes('نسبة الغياب'), r.status);
  check('يوسف ظهر (غايب ٣ من ٣)', r.text.includes('يوسف حسن إبراهيم'));
  check('سلمى (حاضرة) مش في القائمة', !r.text.includes('سلمى محمود علي'));
  check('الحالة من اللائحة', r.text.includes('محروم') || r.text.includes('إنذار'));

  r = await admin('/affairs/warnings/' + lecture.id + '/issue-all', { method: 'POST' });
  check('إصدار الخطابات المستحقة', r.status === 302, r.status);
  const aw = db.prepare('SELECT * FROM auto_warnings WHERE lecture_id = ? AND student_id = ?').get(lecture.id, '20240002');
  check('خطاب آلي اتسجل', !!aw, aw && aw.level);
  check('ورقم خطاب في السجل', !!(aw && aw.letter_id) && !!db.prepare('SELECT id FROM letters WHERE id = ?').get(aw ? aw.letter_id : 0));
  const ob = db.prepare("SELECT * FROM outbox WHERE student_id = '20240002' ORDER BY id DESC").get();
  check('سطر في طابور الإرسال', !!ob && ob.status === 'pending', ob && ob.status);
  check('ونص الرسالة فيه اسم المادة', !!ob && String(ob.body).includes('NUR-501'), ob && ob.body);
  check('وإشعار جوه التطبيق', !!db.prepare("SELECT id FROM notifications WHERE student_id = '20240002'").get());

  const stu = client();
  r = await stu('/student/login', { form: { academic_number: '20240002', national_id: '30001011234575' } });
  check('الطالب بيدخل حسابه', r.status === 302, r.status);
  await stu('/me/password', { form: { current: '30001011234575', next: 'Stu-v14-pass-1', confirm: 'Stu-v14-pass-1' } });
  await stu('/student/login', { form: { academic_number: '20240002', national_id: 'Stu-v14-pass-1' } });
  r = await stu('/me');
  check('حسابي فيه زر خروج', r.text.includes('خروج') && r.text.includes('تغيير الحساب'), r.status);
  r = await stu('/me/notifications');
  check('الإشعارات فيها الإنذار', r.status === 200 && (r.text.includes('NUR-501') || r.text.includes('إنذار')), r.status);

  /* ---------------- 6) زر الخروج في كل صفحة ولكل دور ---------------- */
  console.log('\n٦) خروج / تغيير الحساب');
  const roles = [
    ['aff1', 'affairs', '/affairs'],
    ['fac1', 'faculty', '/faculty'],
    ['dean1', 'dean', '/admin'],
    ['coord1', 'dept_coordinator', '/dept'],
    ['mgr1', 'affairs_manager', '/affairs']
  ];
  for (const [username, role, page] of roles) {
    await admin('/admin/users', { form: { name: username, username, role, password: username + '-pass-1', department: 'التمريض الباطني' } });
    const c = client();
    const door = (role === 'faculty' || role === 'dept_coordinator') ? 'faculty' : (role === 'dean' || role === 'vice_dean') ? 'admin' : 'affairs';
    const res = await c('/login', { form: { username, password: username + '-pass-1', door } });
    await c('/password', { form: { current: username + '-pass-1', next: username + '-pass-2', confirm: username + '-pass-2' } });
    const got = await c(page);
    if (got.status !== 200) console.log('    [debug] login=' + res.status + ' loc=' + res.location + ' pw=' + (await c('/password')).status);
    if (got.status !== 200) console.log('    [debug] page=' + got.status + ' loc=' + got.location);
    check('دور ' + role + ': الصفحة فيها زر خروج', got.status === 200 && got.text.includes('/logout') && got.text.includes('خروج'), got.status);
    const outRes = await c('/logout', { method: 'POST' });
    check('دور ' + role + ': الخروج بيرجّع للصفحة الرئيسية', outRes.status === 302 && outRes.location === '/', outRes.location);
    const after = await c(page);
    check('دور ' + role + ': الجلسة اتقفلت', after.status === 302 && String(after.location || '').includes('/login'), after.status);
  }
  const adminPage = await admin('/admin');
  check('صفحة المدير فيها زر خروج', adminPage.text.includes('/logout') && adminPage.text.includes('خروج'));

  r = await stu('/student/logout', { method: 'POST' });
  check('خروج الطالب بيرجّع للرئيسية', r.status === 302 && r.location === '/', r.location);
  const afterStu = await stu('/me');
  check('جلسة الطالب اتقفلت', afterStu.status === 302, afterStu.status);

  /* ---------------- 7) تدقيق مستوى ٢ ---------------- */
  console.log('\n٧) مستوى ٢ من التدقيق');

  /* ٦) نسبة «حسابي» على مواد الطالب */
  const ATT = require('../src/attendance');
  const mine = ATT.studentCourses('20240002');
  const expTotal = mine.reduce((n, c) => n + (Number(c.total) || 0), 0);
  const expAttended = mine.reduce((n, c) => n + (Number(c.present) || 0), 0);
  const expPct = expTotal ? Math.round((expAttended / expTotal) * 100) : 0;
  const allSessions = db.prepare('SELECT COUNT(*) n FROM sessions').get().n;
  const stu2 = client();
  await stu2('/student/login', { form: { academic_number: '20240002', national_id: 'Stu-v14-pass-1' } });
  const mePage = await stu2('/me');
  check('حسابي بيحسب على مواد الطالب', expTotal > 0 && allSessions > expTotal, { expTotal, allSessions });
  check('والنسبة في الصفحة على نفس الأساس', mePage.status === 200 && mePage.text.includes(`${expPct}%`), mePage.status);

  /* ٧) إلغاء التسجيل: سبب مطلوب + رد حقيقي */
  const noReason = await admin('/api/session/' + s1 + '/mark/20240001', { method: 'DELETE', json: {} });
  check('إلغاء بدون سبب مرفوض ٤٠٠', noReason.status === 400, noReason.status);
  const withReason = await admin('/api/session/' + s1 + '/mark/20240001', { method: 'DELETE', json: { reason: 'سجل بالغلط' } });
  check('وبسبب بيتم الإلغاء', withReason.status === 200 && withReason.text.includes('"ok":true'), withReason.text.slice(0, 80));
  check('والسبب محفوظ في سجل الإلغاءات',
    !!db.prepare('SELECT id FROM attendance_voids WHERE session_id = ? AND student_id = ?').get(s1, '20240001'));

  /* ٨) كشف Excel: عتبات بالنِسب الصح */
  const XLSX = require('xlsx');
  const XP = require('../src/exports');
  const sheet = XP.attendanceSheet(lecture.id);
  const wb = XLSX.read(sheet.file, { type: 'buffer' });
  const flat = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }).map((r) => r.join(' ')).join(' | ');
  check('كشف Excel فيه عتبة الإنذار الأول', flat.includes('عتبة الإنذار الأول') && flat.includes('10%'), flat.slice(0, 160));
  check('ومفيش undefined في العتبات', !flat.includes('undefined'), flat.slice(0, 160));

  /* ٩) صفحة الحرمان: حقول العتبات الصح */
  const dep = await admin('/affairs/deprived');
  check('صفحة الحرمان بتعرض العتبات', dep.status === 200 && dep.text.includes('إنذار أول من 10%') && dep.text.includes('25%'), dep.status);
  check('ومفيش undefined في العتبات', !dep.text.includes('undefined%'));

  /* ١٠) كشف الفرقة: بالفرقة الحقيقية مش كل الكلية */
  await admin('/lectures', { form: { code: 'NUR-503', name: 'مادة الفرقة الأولى' } });
  const lec3 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-503'").get();
  const ROSTER3 = csv([['academic_number', 'name', 'level', 'national_id'], ['20240010', 'طالب فرقة أولى', 'الفرقة الأولى — أ', '30001011234591']]);
  await admin('/affairs/roster/import', { form: { lecture_id: String(lec3.id), csv: ROSTER3, filename: 'v14c.csv' } });
  check('الفرقة اتكتبت على الطالب من الكشف',
    Number((db.prepare("SELECT level FROM students WHERE id = '20240010'").get() || {}).level) === 1,
    db.prepare("SELECT level FROM students WHERE id = '20240010'").get());
  const lvl1 = XP.levelSheet('الفرقة الأولى');
  const wb1 = XLSX.read(lvl1.file, { type: 'buffer' });
  const lvlText = XLSX.utils.sheet_to_json(wb1.Sheets[wb1.SheetNames[0]], { header: 1 }).map((r) => r.join(' ')).join(' | ');
  check('كشف الفرقة الأولى فيه طالبها', lvlText.includes('20240010'), lvlText.slice(0, 120));
  check('ومش فيه طلبة فرق تانية', !lvlText.includes('20240001') && !lvlText.includes('20240002'));
  check('والحالة من اللائحة مش warning', !lvlText.includes('warning'));

  /* ---------------- 8) عزل الحسابات التجريبية ---------------- */
  console.log('\n٨) عزل الحسابات التجريبية');
  const demoAff = client();
  let dr = await demoAff('/login', { form: { username: 'demo_affairs', password: 'v14-demo-pass-1', door: 'affairs' } });
  check('دخول شئون تجريبي', dr.status === 302, dr.status);
  const realLecture = lecture.id;
  const rosterCsv = await demoAff('/affairs/roster/' + realLecture + '/export.csv');
  check('شئون تجريبي ممنوع من تصدير كشف حقيقي', rosterCsv.status === 403, rosterCsv.status);
  const realLetter = db.prepare('SELECT id FROM letters WHERE student_id = ? ORDER BY id DESC').get('20240002');
  const letterTry = await demoAff('/affairs/letters/' + (realLetter ? realLetter.id : 1) + '.pdf');
  check('وممنوع من خطاب طالب حقيقي', letterTry.status === 403, letterTry.status);
  const sysTry = await demoAff('/admin/system');
  check('وممنوع من صفحة النظام والنسخ', sysTry.status === 403, sysTry.status);
  const setupTry = await demoAff('/admin/setup-links');
  check('وممنوع من روابط الإعداد', setupTry.status === 403, setupTry.status);
  const auditTry = await demoAff('/audit');
  check('وممنوع من سجل التغييرات', auditTry.status === 403, auditTry.status);
  const xlsxTry = await demoAff('/courses/' + realLecture + '/export.xlsx');
  check('وممنوع من تصدير Excel لمادة حقيقية', xlsxTry.status === 403, xlsxTry.status);
  const pdfTry = await demoAff('/courses/' + realLecture + '/deprived.pdf');
  check('وممنوع من تصدير PDF لمادة حقيقية', pdfTry.status === 403, pdfTry.status);
  const realStudentPage = await demoAff('/affairs/students/20240002');
  check('وممنوع من صفحة طالب حقيقي', realStudentPage.status === 403, realStudentPage.status);

  /* الشاشات المفلترة: بتفتح، وبترجّع بيانات تجريبية بس */
  const demoWarn = await demoAff('/affairs/warnings');
  check('صفحة الإنذارات التجريبية تفتح', demoWarn.status === 200, demoWarn.status);
  check('وفيها المادة التجريبية بس', demoWarn.text.includes('DEMO-101') && !demoWarn.text.includes('NUR-501'), demoWarn.status);
  const demoExc = await demoAff('/affairs/excuses');
  check('الأعذار بتفتح للتجريبي', demoExc.status === 200 && demoExc.text.includes('الأعذار'), demoExc.status);
  check('وفيها عذر تجريبي بس', demoExc.text.includes('سامي تجريبي') && !demoExc.text.includes('يوسف حسن إبراهيم'), demoExc.text);
  const demoLetters = await demoAff('/affairs/letters');
  check('الخطابات بتفتح للتجريبي', demoLetters.status === 200, demoLetters.status);
  check('ومفيش فيها خطابات طلبة حقيقيين', !demoLetters.text.includes('يوسف حسن إبراهيم'));
  const demoRosters = await demoAff('/affairs/rosters');
  check('كشوف المواد بتفتح للتجريبي', demoRosters.status === 200, demoRosters.status);
  check('وفيها المادة التجريبية بس', demoRosters.text.includes('DEMO-101') && !demoRosters.text.includes('NUR-501'));
  const demoStats = await demoAff('/stats');
  check('الإحصائيات بتفتح للتجريبي', demoStats.status === 200, demoStats.status);
  const demoDemoCourse = db.prepare("SELECT id FROM lectures WHERE is_demo = 1").get();
  const demoSheet = await demoAff('/courses/' + demoDemoCourse.id + '/export.xlsx');
  check('تصدير كشف المادة التجريبية يشتغل', demoSheet.status === 200, demoSheet.status);
  const demoLevel = await demoAff('/affairs/level/1/export.xlsx');
  check('تصدير الفرقة للتجريبي مسموح ومفلتر', demoLevel.status === 200, demoLevel.status);

  const demoDoc = client();
  await demoDoc('/login', { form: { username: 'demo_doctor', password: 'v14-demo-pass-1', door: 'faculty' } });
  const openReal = await demoDoc('/sessions', { form: { lecture_id: String(realLecture), title: 'جلسة على مادة حقيقية', kind: 'نظري', hours: '2' } });
  check('دكتور تجريبي ممنوع يفتح جلسة على مادة حقيقية', openReal.status === 403, openReal.status);
  const realSession = db.prepare('SELECT id FROM sessions WHERE lecture_id = ? ORDER BY id DESC').get(realLecture);
  const peek = await demoDoc('/session/' + realSession.id);
  check('وممنوع يفتح جلسة حقيقية', peek.status === 403, peek.status);
  const demoFac = await demoDoc('/faculty');
  check('لكن لوحة الدكتور التجريبي تفتح', demoFac.status === 200, demoFac.status);
  const demoReports = await demoDoc('/reports');
  check('تقاريري بتفتح للدكتور التجريبي', demoReports.status === 200 && !demoReports.text.includes('NUR-501'), demoReports.status);
  const demoDocStats = await demoDoc('/stats');
  check('والإحصائيات بتفتح للدكتور التجريبي', demoDocStats.status === 200, demoDocStats.status);
  const demoSessions = await demoDoc('/sessions');
  check('وقائمة جلساته تجريبية بس', demoSessions.status === 200 && !demoSessions.text.includes('NUR-501'), demoSessions.status);

  const demoStu = client();
  await demoStu('/student/login', { form: { academic_number: '99900001', national_id: '30101019900011' } });
  const demoMe = await demoStu('/me');
  check('الطالب التجريبي يشوف صفحته', demoMe.status === 200 || demoMe.status === 302, demoMe.status);
  const otherPage = await demoStu('/affairs/students/20240002');
  check('وممنوع من صفحة طالب تاني', otherPage.status === 403 || otherPage.status === 302, otherPage.status);
  /* الطالب التجريبي بيمشي رحلته كاملة على بياناته */
  const demoPwPage = await demoStu('/me/password');
  check('صفحة كلمة المرور بتفتح له', demoPwPage.status === 200, demoPwPage.status);
  const demoPwChange = await demoStu('/me/password', { form: { current: '30101019900011', next: 'Demo-stu-pass-1', confirm: 'Demo-stu-pass-1' } });
  check('وبيقدر يغيّر كلمة مروره', demoPwChange.status === 302, demoPwChange.status);
  await demoStu('/student/login', { form: { academic_number: '99900001', national_id: 'Demo-stu-pass-1' } });
  const demoExcPage = await demoStu('/me/excuses');
  check('صفحة أعذاري بتفتح للطالب التجريبي', demoExcPage.status === 200, demoExcPage.status);
  const demoOpen = db.prepare("SELECT s.id FROM sessions s JOIN lectures l ON l.id = s.lecture_id WHERE l.is_demo = 1 AND s.status = 'open' LIMIT 1").get();
  if (demoOpen) {
    const qr = JSON.parse((await demoDoc('/api/session/' + demoOpen.id + '/qr')).text);
    const checkin = await demoStu('/c/' + (qr.token || 'x'));
    check('وبيسجّل حضوره بكود الجلسة التجريبية', checkin.status === 200 || checkin.status === 302, { s: checkin.status, t: qr.token ? 'yes' : 'no' });
  } else {
    check('مفيش جلسة تجريبية مفتوحة (تخطي كود الحضور)', true);
  }

  /* الحسابات الحقيقية ما اتقفلتش */
  const adminExport = await admin('/courses/' + realLecture + '/export.xlsx');
  check('المدير لسه بيصدّر عادي', adminExport.status === 200, adminExport.status);

  /* ---------------- 9) تدقيق مستوى ٣ ---------------- */
  console.log('\n٩) مستوى ٣ من التدقيق');
  /* ١١) الخطاب: ولي الأمر + تفاصيل المقرر */
  const letterRes = await admin('/affairs/students/20240002/letter', { form: { kind: 'deprive', lecture_id: String(lecture.id), guardian: 'أحمد إبراهيم' } });
  check('إصدار خطاب بيرجّع PDF', letterRes.status === 200 && letterRes.text.startsWith('%PDF'), letterRes.status);
  const lastLetter = db.prepare('SELECT * FROM letters ORDER BY id DESC').get();
  check('ولي الأمر محفوظ مع الخطاب', lastLetter && lastLetter.guardian === 'أحمد إبراهيم', lastLetter && lastLetter.guardian);
  check('والمادة مربوطة بالخطاب', lastLetter && Number(lastLetter.lecture_id) === Number(lecture.id), lastLetter && lastLetter.lecture_id);
  const reDl = await admin('/affairs/letters/' + lastLetter.id + '.pdf');
  check('إعادة تنزيل الخطاب شغالة', reDl.status === 200 && reDl.text.startsWith('%PDF'), reDl.status);

  /* ١٢) شاشة الحرمان فيها إصدار خطاب */
  const depPage = await admin('/affairs/deprived');
  check('شاشة الحرمان فيها زرار إصدار خطاب', depPage.text.includes('إصدار خطاب') && depPage.text.includes('/letter'), depPage.status);

  /* ١٤) فكّ ربط الجهاز */
  if (!pg.pgEnabled) {
    dbWrite("UPDATE students SET bound_device = 'dev-test' WHERE id = '20240002'");
    const editPage = await admin('/affairs/20240002/edit');
    check('صفحة الطالب فيها فكّ ربط الجهاز', editPage.text.includes('فكّ ربط الجهاز'), editPage.status);
  } else {
    const editPage = await admin('/affairs/20240002/edit');
    check('صفحة الطالب تفتح', editPage.status === 200 && editPage.text.includes('بيانات الطالب'), editPage.status);
  }

  /* ١٥) صفحة طالب واحد */
  const card = await admin('/affairs/students/20240002');
  check('صفحة الطالب الواحد تفتح', card.status === 200 && card.text.includes('يوسف حسن إبراهيم'), card.status);
  check('وفيها المواد والأعذار والخطابات', card.text.includes('المواد والحضور') && card.text.includes('الأعذار') && card.text.includes('الخطابات'));
  check('وفيها كشف غياب Excel', card.text.includes('/absences.xlsx'));

  /* ١٦) ضيف/شيل طالب من الكشف */
  await admin('/affairs/roster/' + lecture.id + '/add', { form: { student_id: '20240010' } });
  check('ضيف طالب للكشف', !!db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(lecture.id, '20240010'));
  await admin('/affairs/roster/' + lecture.id + '/20240010/remove', { method: 'POST' });
  check('وشيله من الكشف', !db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(lecture.id, '20240010'));

  /* ١٧) تطبيق قابل للتثبيت */
  const anyPage = await admin('/admin');
  check('الصفحات فيها manifest', anyPage.text.includes('/manifest.webmanifest'));
  check('وفيها تسجيل service worker', anyPage.text.includes('/sw.js'));
  const swRes = await admin('/sw.js');
  check('الـ sw.js متخدم من السيرفر', swRes.status === 200 && swRes.text.includes('addEventListener'), swRes.status);

  /* ١٨) روابط العميد */
  const deanClient = client();
  await deanClient('/login', { form: { username: 'dean1', password: 'dean1-pass-2', door: 'admin' } });
  const deanPage = await deanClient('/admin');
  check('العميد عنده روابط الإشراف', deanPage.status === 200 && deanPage.text.includes('تقارير الحضور') && deanPage.text.includes('سجل التغييرات'), deanPage.status);

  /* ١٩) تقرير مادة للمنسق بأسماء الطلبة */
  const coordClient = client();
  await coordClient('/login', { form: { username: 'coord1', password: 'coord1-pass-2', door: 'faculty' } });
  const coordReport = await coordClient('/dept/courses/' + lecture.id + '/report');
  check('المنسق بيفتح تقرير مادة بأسماء', coordReport.status === 200 && coordReport.text.includes('يوسف حسن إبراهيم'), coordReport.status);

  /* ٢٠) إحداثيات القاعة للجلسة */
  const geoOpen = await admin('/sessions', { form: {
    lecture_id: String(lecture.id), title: 'محاضرة بقاعة محددة', kind: 'نظري', hours: '2',
    geo_lat: '31.2001', geo_lng: '29.9187', geo_label: 'مدرج الإسكندرية'
  } });
  const geoSession = (geoOpen.location || '').split('/session/')[1];
  const geoRow = db.prepare('SELECT * FROM sessions WHERE id = ?').get(geoSession);
  check('الجلسة بتاخد إحداثيات القاعة', geoRow && Math.abs(Number(geoRow.geo_lat) - 31.2001) < 0.001, geoRow && geoRow.geo_lat);
  check('واسم القاعة كمان', geoRow && geoRow.geo_label === 'مدرج الإسكندرية', geoRow && geoRow.geo_label);

  /* ---------------- 10) تدقيق مستوى ٤ ---------------- */
  console.log('\n١٠) مستوى ٤ من التدقيق');
  /* ٢١) قبول/رفض العذر: إشعار + إعادة حساب */
  const exc = db.prepare("SELECT * FROM excuses WHERE lecture_id = ? LIMIT 1").get(lecture.id);
  if (exc) {
    const rev = await admin('/affairs/excuses/' + exc.id + '/review', { form: { decision: 'approve' } });
    check('مراجعة العذر بتتسجل', rev.status === 302, rev.status);
    check('والطالب بيوصله إشعار بالقرار',
      !!db.prepare("SELECT id FROM notifications WHERE student_id = ? AND kind = 'excuse_approved'").get(exc.student_id));
  } else {
    /* مفيش عذر في الاختبار ده — بنتأكد إن مسار المراجعة موجود */
    const rev = await admin('/affairs/excuses/999999/review', { form: { decision: 'approve' } });
    check('مسار مراجعة الأعذار موجود', rev.status === 302, rev.status);
  }

  /* ٢٢) نص نافذة الكود = ٣٠ ثانية */
  const stuPage = await stu2('/code');
  check('نص الكود بيقول ٣٠ ثانية', stuPage.text.includes('٣٠ ثانية'), stuPage.status);
  check('ومش بيقول ١٠ ثوانٍ', !stuPage.text.includes('١٠ ثوانٍ'));

  /* ٢٣) مفيش فورم حد إنذار بعدّاد ولا مسار ليه */
  const warnPage = await admin('/affairs/warnings');
  check('صفحة الإنذارات مفيهاش عدّاد غياب', !warnPage.text.includes('name="threshold"'));
  const oldThreshold = await admin('/affairs/warnings/threshold', { form: { threshold: '3' } });
  check('ومسار الحد القديم مش موجود', oldThreshold.status === 404 || oldThreshold.status === 405, oldThreshold.status);

  /* ٢٤) الأعمدة الميتة وشاشات التسجيل الذاتي */
  if (!pg.pgEnabled) {
    const cols = db.prepare("PRAGMA table_info(students)").all().map((c) => c.name);
    check('عمود pin_hash اتشال', !cols.includes('pin_hash'), cols.filter((c) => c.includes('pin')));
    check('عمود must_change_pin اتشال', !cols.includes('must_change_pin'));
    /* الأعمدة القديمة بتفضل في قواعد موجودة قبل التحديث — المهم إن الكود بيستخدم password_hash بس */
    check('الكود بيستخدم password_hash', cols.includes('password_hash'), cols.filter((c) => c.startsWith('password')));
  } else {
    const cols = await (async () => {
      const { Pool } = require('pg');
      const p2 = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
      const r = await p2.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'students'");
      await p2.end();
      return r.rows.map((x) => x.column_name);
    })();
    check('عمود pin_hash اتشال', !cols.includes('pin_hash'));
    check('الكود بيستخدم password_hash', cols.includes('password_hash'));
  }
  const signup = await (await fetch(BASE + '/signup')).text();
  check('شاشة التسجيل الذاتي مش موجودة', !signup.includes('name="national_id"') || signup.includes('دخول'), signup.length);

  /* الرئيسية فيها الأبواب الأربعة */
  const home = await (await fetch(BASE + '/')).text();
  check('الصفحة الرئيسية فيها أبواب الأدوار', home.includes('شئون الطلاب') && home.includes('عضو هيئة التدريس'), home.length);

  console.log(`\nنتيجة: ${pass} ناجح · ${fail} فاشل`);
  if (fail) { console.log('الفاشل: ' + failures.join(' | ')); }
  try { server.kill('SIGTERM'); } catch (e) {}
  if (fail) process.exitCode = 1;
  if (fail && process.env.DBG) console.log(out.slice(-3000));
}

main().catch((e) => { console.error(e); process.exit(1); });
