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
      BACKUP_ENABLED: '0', SEED_DEMO_ACCOUNTS: '0', PUBLIC_URL: BASE,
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
