'use strict';
/**
 * اختبارات v15: التدريب الإكلينيكي — ورديات، كشف، توقيع المشرف، ساعات الطالب، تقارير الأقسام.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

process.env.DEMO_SCOPE_ENFORCE = '1';
const PORT = Number(process.env.TEST_PORT_V15 || 4705);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v15-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'v15-secret-v15-secret-v15-secret-0123456789';
process.env.APP_SECRET = SECRET;
const ADMIN_PASS = 'admin-v15-test-123';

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
    if (opts.form) {
      const usp = new URLSearchParams();
      Object.entries(opts.form).forEach(([k, v]) => {
        if (Array.isArray(v)) v.forEach((x) => usp.append(k, x));
        else usp.append(k, v);
      });
      body = usp.toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    if (opts.json) { body = JSON.stringify(opts.json); headers['content-type'] = 'application/json'; }
    const res = await fetch(BASE + p, { method: opts.method || ((opts.form !== undefined || opts.json !== undefined) ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar.set(pair.slice(0, i), pair.slice(i + 1));
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, location: res.headers.get('location'), text: buf.toString('utf8') };
  };
}
const csv = (rows) => rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

async function main() {
  const pg = require('./pg-helpers');
  if (pg.pgEnabled) await pg.resetDatabase();
  const server = spawn('node', ['server.js'], {
    cwd: '/tmp/repo/server',
    env: Object.assign({}, process.env, {
      PORT: String(PORT), DATABASE_PATH: DB, APP_SECRET: SECRET,
      ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: ADMIN_PASS, SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4', NODE_ENV: 'development', NOTIFY_EMAIL: '0',
      BACKUP_ENABLED: '0', SEED_DEMO_ACCOUNTS: '1', DEMO_PASSWORD: 'v15-demo-pass-1', PUBLIC_URL: BASE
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

  /* مادة بكشف ٣ طلاب + دكتور مسند */
  await admin('/admin/users', { form: { name: 'د. مشرف إكلينيكي', username: 'clin1', role: 'faculty', password: 'clin1-pass-1' } });
  const facId = db.prepare("SELECT id FROM users WHERE username = 'clin1'").get().id;
  await admin('/lectures', { form: { code: 'NUR-CL1', name: 'تمريض إكلينيكي', owner_user_id: String(facId), planned_clinical: '12' } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-CL1'").get();
  check('المادة اتضافت', !!lecture, lecture && lecture.id);
  const ROSTER = csv([
    ['academic_number', 'name', 'level', 'national_id'],
    ['20300001', 'سلمى إكلينيكي', 'الفرقة الثانية — أ', '30101011234567'],
    ['20300002', 'يوسف إكلينيكي', 'الفرقة الثانية — أ', '30101011234575'],
    ['20300003', 'مريم إكلينيكي', 'الفرقة الثانية — ب', '30101011234583']
  ]);
  await admin('/affairs/roster/import', { form: { lecture_id: String(lecture.id), csv: ROSTER, filename: 'cl.csv' } });
  check('الكشف اترفع', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n === 3);

  /* المطلوب إكلينيكيًا */
  await admin('/courses/' + lecture.id, { form: { clinical_required_hours: '8' } });
  const withReq = db.prepare('SELECT clinical_required_hours FROM lectures WHERE id = ?').get(lecture.id);
  check('الساعات المطلوبة اتظبطت', Number(withReq.clinical_required_hours) === 8, withReq.clinical_required_hours);

  /* الدكتور بيفتح وردية */
  const fac = client();
  await fac('/login', { form: { username: 'clin1', password: 'clin1-pass-1', door: 'faculty' } });
  await fac('/password', { form: { current: 'clin1-pass-1', next: 'clin1-pass-2', confirm: 'clin1-pass-2' } });
  r = await fac('/clinical/new');
  check('فورم الوردية بيفتح للدكتور', r.status === 200 && r.text.includes('وردية إكلينيكية'), r.status);
  r = await fac('/clinical', { form: {
    lecture_id: String(lecture.id), shift_date: '2026-12-20', start_time: '08:00', end_time: '14:00',
    hospital: 'مستشفى الجامعة', ward: 'باطنة — الدور الثالث', supervisor_name: 'أ. هدى مشرفة'
  } });
  const shiftId = (r.location || '').split('/clinical/')[1].split('?')[0];
  check('الوردية اتفتحت', r.status === 302 && !!shiftId, r.location);
  const shift = db.prepare('SELECT * FROM clinical_shifts WHERE id = ?').get(shiftId);
  check('ساعات الوردية = ٦ من ٨ لـ ٢', shift && Number(shift.hours) === 6, shift && shift.hours);
  check('المستشفى والقسم محفوظين', shift && shift.hospital === 'مستشفى الجامعة' && shift.ward === 'باطنة — الدور الثالث');
  check('الوردية مفتوحة لسه', shift && shift.status === 'open');

  r = await fac('/clinical/' + shiftId);
  check('كشف الوردية فيه الطلبة', r.status === 200 && r.text.includes('سلمى إكلينيكي') && r.text.includes('يوسف إكلينيكي'), r.status);

  /* حضور + توقيع */
  r = await fac('/clinical/' + shiftId + '/attendance', { form: { students: ['20300001', '20300002'], action: 'save' } });
  check('حفظ الحضور', r.status === 302, r.status);
  const marks = db.prepare('SELECT * FROM clinical_attendance WHERE shift_id = ?').all(shiftId);
  check('حضور ٣ صفوف (٢ حاضر و١ غايب)', marks.length === 3 && marks.filter((m) => Number(m.present) === 1).length === 2, marks.length);
  check('الساعات لسه مش معتمدة قبل التوقيع', db.prepare("SELECT status FROM clinical_shifts WHERE id = ?").get(shiftId).status === 'open');

  r = await fac('/clinical/' + shiftId + '/attendance', { form: { students: ['20300001', '20300002'], action: 'sign', supervisor_name: 'أ. هدى مشرفة' } });
  check('التوقيع نجح', r.status === 302 && String(r.location).includes('notice='), r.location);
  const signed = db.prepare('SELECT * FROM clinical_shifts WHERE id = ?').get(shiftId);
  check('الوردية بقت موقّعة', signed.status === 'signed' && !!signed.signed_at, signed.status);
  check('اسم المشرف الموقّع محفوظ', signed.signed_by_name === 'أ. هدى مشرفة', signed.signed_by_name);

  r = await fac('/clinical/' + shiftId + '/attendance', { form: { students: ['20300001'], action: 'save' } });
  check('مينفعش تعدّل وردية موقّعة', r.status === 302 && String(r.location).includes('e='), r.location);

  /* ساعات الطالب */
  const CLIN = require('../src/clinical');
  const hours = CLIN.studentClinical('20300001');
  check('الطالب عنده مادة إكلينيكية', hours.length >= 1, hours.length);
  const mine = hours.find((h) => h.code === 'NUR-CL1');
  check('ساعاته ٦ من ٨', mine && mine.done === 6 && mine.required === 8, mine);
  check('وناقص ٢', mine && mine.remaining === 2, mine && mine.remaining);
  const absent = CLIN.studentClinical('20300003');
  const absentRow = absent.find((h) => h.code === 'NUR-CL1');
  check('الغايب ساعاته ٠', absentRow && absentRow.done === 0, absentRow && absentRow.done);

  /* صفحة الطالب */
  const stu = client();
  await stu('/student/login', { form: { academic_number: '20300001', national_id: '30101011234567' } });
  await stu('/me/password', { form: { current: '30101011234567', next: 'Stu-clin-pass-1', confirm: 'Stu-clin-pass-1' } });
  await stu('/student/login', { form: { academic_number: '20300001', national_id: 'Stu-clin-pass-1' } });
  r = await stu('/me');
  check('صفحة الطالب فيها ساعات الإكلينيكي', r.status === 200 && r.text.includes('ساعات التدريب الإكلينيكي') && r.text.includes('6 / 8'), r.status);

  /* تقرير الأقسام */
  r = await admin('/affairs/clinical?lecture=' + lecture.id);
  check('تقرير الإكلينيكي بيفتح', r.status === 200 && r.text.includes('تقرير التدريب الإكلينيكي'), r.status);
  check('وفيه اسم الطالب', r.text.includes('سلمى إكلينيكي'));
  check('وفيه القسم/الجناح', r.text.includes('باطنة — الدور الثالث'));

  /* التحقق من المدخلات */
  r = await fac('/clinical', { form: { lecture_id: String(lecture.id), shift_date: '2026-12-21', hospital: '', start_time: '08:00', end_time: '14:00' } });
  check('وردية من غير مستشفى مرفوضة', r.status === 302 && String(r.location).includes('e='), r.location);
  r = await fac('/clinical', { form: { lecture_id: String(lecture.id), shift_date: 'bad-date', hospital: 'مستشفى', start_time: '08:00', end_time: '14:00' } });
  check('تاريخ غلط مرفوض', r.status === 302 && String(r.location).includes('e='), r.location);

  /* العزل التجريبي */
  const demoDoc = client();
  await demoDoc('/login', { form: { username: 'demo_doctor', password: 'v15-demo-pass-1', door: 'faculty' } });
  r = await demoDoc('/clinical', { form: { lecture_id: String(lecture.id), shift_date: '2026-12-22', hospital: 'مستشفى', start_time: '08:00', end_time: '12:00' } });
  check('الدكتور التجريبي ممنوع من وردية على مادة حقيقية',
    r.status === 403 || (r.status === 302 && String(r.location).includes('e=')), { s: r.status, l: r.location });
  check('ومفيش وردية اتعملت على المادة الحقيقية',
    db.prepare('SELECT COUNT(*) n FROM clinical_shifts WHERE lecture_id = ?').get(lecture.id).n === 1);

  console.log(`\nنتيجة: ${pass} ناجح · ${fail} فاشل`);
  if (fail) console.log('الفاشل: ' + failures.join(' | '));
  try { server.kill('SIGTERM'); } catch (e) {}
  if (fail) { process.exitCode = 1; if (process.env.DBG) console.log(out.slice(-2500)); }
}

main().catch((e) => { console.error(e); process.exit(1); });
