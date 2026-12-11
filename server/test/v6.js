'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبار مطلوب v6 — الخمسة:
 *   1) نسخة احتياطية يومية تلقائية (آخر ١٤) + تنزيل + استرجاع بضغطة
 *   2) لوحة إحصائيات الكلية: نسبة لكل مادة، أول ٢٠ في الغياب، الاتجاه الأسبوعي
 *   3) استيراد جدول الترم (CSV/Excel) وتقرير لكل صف
 *   4) تسجيل الدخول الطويل للطالب (٣٠ يوم متحركة) + تأكيد الحضور بضغطة واحدة
 *   5) إشعارات الإيميل: إنذار أول مرة + ملخص أسبوعي + مقفولة افتراضيًا
 *
 * التشغيل: node test/v6.js
 *           DATABASE_URL=postgres://… node test/v6.js   (نفس الاختبار على Postgres)
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');

const PORT = Number(process.env.TEST_PORT_V6 || 4641);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-v6-${Date.now()}.db`);
const BACKUP_DIR = path.join(os.tmpdir(), `hudoor-v6-backups-${Date.now()}`);
const ADMIN_PASS = 'admin-v6-test-123';
const SMTP_PORT = Number(process.env.TEST_SMTP_PORT_V6 || 4661);
const SECRET = 'v6-secret-v6-secret-v6-secret-0123456789';

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++; failures.push(name);
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 400) : ''));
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
    const res = await fetch(BASE + p, {
      method: opts.method || (opts.form !== undefined || body ? 'POST' : 'GET'),
      headers, body, redirect: 'manual'
    });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    setCookies.forEach((c) => {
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
    return { status: res.status, text, json, buf, location: res.headers.get('location'), type: res.headers.get('content-type'), setCookies };
  };
  req.jar = jar;
  return req;
}

/* ---------- سيرفر SMTP وهمي: بيسجّل الرسائل بدل ما يبعتها ---------- */
function fakeSmtp() {
  const messages = [];
  const server = net.createServer((sock) => {
    let buf = '';
    let inData = false;
    let cur = { from: '', to: [], data: '' };
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push(cur);
            cur = { from: '', to: [], data: '' };
            sock.write('250 OK queued\r\n');
          } else cur.data += line + '\n';
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith('EHLO') || up.startsWith('HELO')) {
          sock.write('250-fake\r\n250-AUTH PLAIN\r\n250-8BITMIME\r\n250 OK\r\n');
        } else if (up.startsWith('AUTH')) {
          sock.write('235 2.7.0 Authentication successful\r\n');
        } else if (up.startsWith('MAIL FROM')) {
          cur.from = line.slice(10).trim();
          sock.write('250 OK\r\n');
        } else if (up.startsWith('RCPT TO')) {
          cur.to.push(line.slice(8).trim());
          sock.write('250 OK\r\n');
        } else if (up.startsWith('DATA')) {
          inData = true;
          sock.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (up.startsWith('QUIT')) {
          sock.write('221 Bye\r\n');
          sock.end();
        } else if (up.startsWith('RSET')) {
          sock.write('250 OK\r\n');
        } else {
          sock.write('250 OK\r\n');
        }
      }
    });
    sock.on('error', () => {});
  });
  return {
    messages,
    listen: () => new Promise((resolve) => server.listen(SMTP_PORT, '127.0.0.1', resolve)),
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

/* فك تشفير رسالة SMTP (عناوين UTF-8 + body بترميز quoted-printable أو base64) */
function qpDecode(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '=' && /^[0-9A-F]{2}$/i.test(str.slice(i + 1, i + 3))) {
      bytes.push(parseInt(str.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (ch === '=' && (str[i + 1] === '\r' || str[i + 1] === '\n')) {
      if (str[i + 1] === '\r' && str[i + 2] === '\n') i += 2; else i += 1;
    } else {
      bytes.push(...Buffer.from(ch, 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function mailText(mail) {
  let text = String(mail.data || '');
  text = text.replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (m, b) => Buffer.from(b, 'base64').toString('utf8'));
  text = text.replace(/=\?UTF-8\?Q\?([^?]+)\?=/gi, (m, q) => qpDecode(q.replace(/_/g, ' ')));
  if (/Content-Transfer-Encoding:\s*quoted-printable/i.test(text)) text = qpDecode(text);
  text = text.replace(/(?:[A-Za-z0-9+/=]{40,}\r?\n)+/g, (block) => {
    try {
      const decoded = Buffer.from(block.replace(/\s/g, ''), 'base64').toString('utf8');
      return /[\u0600-\u06ff]/.test(decoded) ? decoded : block;
    } catch (e) { return block; }
  });
  return text;
}

const ROSTER = [
  ['academic_number', 'name', 'level', 'national_id', 'mobile', 'email'],
  ['20233001', 'سلمى محمود فؤاد', 'الثاني', '30101011234567', '', 'salma@example.com'],
  ['20233002', 'يوسف عبد الرحمن', 'الثاني', '30101011234575', '', 'youssef@example.com'],
  ['20233003', 'هبة الله سامي', 'الثاني', '30101011234583', '', '']
].map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n');

const TIMETABLE_CSV = [
  'كود المادة,اسم المادة,اليوم,من,إلى,القاعة,المحاضر',
  'NUR-301,تمريض باطني,السبت,08:30,10:00,مدرج أ,د. منى شاكر',
  'NUR-201,باطنة,الأحد,10:00,11:30,مدرج ب,د. منى شاكر',
  'NUR-302,جراحة,الاثنين,09:00,,مدرج ج,د. سامي غير موجود',
  'NUR-303,أطفال,يوم غريب,09:00,10:00,مدرج د,',
  'NUR-304,نساء وتوليد,الثلاثاء,وقت خطأ,10:00,مدرج هـ,',
  'NUR-301,تمريض باطني,السبت,08:30,10:00,مدرج أ,د. منى شاكر'
].join('\n');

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

/* بداية أسبوع الكلية (السبت) لتاريخ محلي */
function weekStartOf(dateStr, weekday) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const back = (weekday + 1) % 7;
  return new Date(Date.UTC(y, m - 1, d) - back * 864e5).toISOString().slice(0, 10);
}

async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(120);
  }
  return false;
}

async function main() {
  const pg = require('./pg-helpers');
  await pg.resetDatabase();

  /* ---------- سيرفر SMTP وهمي + سيرفر التطبيق ---------- */
  const smtp = fakeSmtp();
  await smtp.listen();

  console.log('• تشغيل السيرفر على المنفذ ' + PORT + (pg.pgEnabled ? ' (Postgres)' : ' (SQLite)'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATABASE_PATH: DB,
      APP_SECRET: SECRET,
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      NATIONAL_ID_MODE: 'last4',
      NODE_ENV: 'development',
      NOTIFY_EMAIL: '1',
      MAIL_MODE: 'smtp',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(SMTP_PORT),
      SMTP_SECURE: 'false',
      SMTP_USER: 'hudoor@example.com',
      SMTP_PASS: 'app-password',
      MAIL_FROM: 'حضور <hudoor@example.com>',
      PUBLIC_URL: BASE,
      BACKUP_DIR,
      BACKUP_KEEP: '3',
      BACKUP_HOUR: '0',
      BACKUP_TICK_SECONDS: '60',
      WEEKLY_SUMMARY: '1',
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

  for (let i = 0; i < 200; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) {}
    await sleep(120);
  }
  const health = await (await fetch(BASE + '/healthz/detail')).json();
  check('السيرفر يعمل', health.ok === true, health);
  check('إيميل الإشعارات مفعّل لما SMTP مضبوط', health.notifyEmail === true, health.notifyEmail);
  check('الملخص الأسبوعي مفعّل', health.weeklyEmail === true, health.weeklyEmail);

  const db = require('./pg-helpers').openDb(DB);
  const admin = client();
  const affairs = client();
  const faculty = client();
  const faculty2 = client();
  const student1 = client();
  const student2 = client();
  const guest = client();

  /* ---------- تهيئة: مدير + محاضرين + مادة + كشف ---------- */
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('دخول المدير', r.status === 302, r.status);
  await admin('/admin/users', { form: { name: 'د. منى شاكر', username: 'doc6', role: 'faculty', password: 'doc6-pass-1' } });
  await admin('/admin/users', { form: { name: 'د. طارق فؤاد', username: 'doc6b', role: 'faculty', password: 'doc6b-pass-1' } });
  r = await faculty('/login', { form: { username: 'doc6', password: 'doc6-pass-1', door: 'faculty' } });
  check('دخول عضو هيئة التدريس', r.status === 302, r.status);
  await faculty('/password', { form: { current: 'doc6-pass-1', next: 'doc6-pass-2', confirm: 'doc6-pass-2' } });
  r = await faculty2('/login', { form: { username: 'doc6b', password: 'doc6b-pass-1', door: 'faculty' } });
  check('دخول عضو هيئة تدريس تاني', r.status === 302, r.status);
  await faculty2('/password', { form: { current: 'doc6b-pass-1', next: 'doc6b-pass-2', confirm: 'doc6b-pass-2' } });
  /* حساب شئون الطلاب بقى بيتعمل صراحةً — الحسابات التجريبية اتقاعدت (v10) */
  await admin('/admin/users', { form: { name: 'أ. شئون ٦', username: 'aff6', role: 'affairs', password: 'aff6-pass-1' } });
  r = await affairs('/login', { form: { username: 'aff6', password: 'aff6-pass-1', door: 'affairs' } });
  await affairs('/password', { form: { current: 'aff6-pass-1', next: 'aff6-pass-2', confirm: 'aff6-pass-2' } });
  check('دخول شئون الطلاب', r.status === 302, r.status);

  const docId = db.prepare("SELECT id FROM users WHERE username = 'doc6'").get().id;
  const doc2Id = db.prepare("SELECT id FROM users WHERE username = 'doc6b'").get().id;
  await admin('/lectures', { form: { code: 'NUR-201', name: 'باطنة', owner_user_id: String(docId) } });
  await admin('/lectures', { form: { code: 'NUR-202', name: 'جراحة', owner_user_id: String(doc2Id) } });
  const lecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-201'").get();
  const other = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-202'").get();
  check('المادتين اتضافوا', !!(lecture && other));

  r = await affairs('/affairs/roster/' + lecture.id + '/import', { form: { csv: ROSTER, filename: 'roster.csv' } });
  check('كشف المادة اترفع', (r.status === 200 || r.status === 302) && !String(r.location).includes('e='), r.status);
  check('٣ طلاب في كشف المادة', db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n === 3);
  check('البريد الإلكتروني اتسجّل من الكشف',
    db.prepare("SELECT COUNT(*) n FROM students WHERE email IN ('salma@example.com','youssef@example.com')").get().n === 2);

  /* ٣ محاضرات لمادة NUR-201: سلمى حاضرة الأولى بس */
  const sessions = [];
  for (let i = 1; i <= 3; i++) {
    r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة ' + i, hall: 'مدرج ب' } });
    const sid = (r.location || '').split('/session/')[1];
    sessions.push(sid);
    if (i === 1) await faculty('/api/session/' + sid + '/mark', { json: { studentId: '20233001' } });
    await faculty('/api/session/' + sid + '/close', { json: {} });
  }
  check('٣ جلسات منتهية', db.prepare("SELECT COUNT(*) n FROM sessions WHERE status = 'closed' AND lecture_id = ?").get(lecture.id).n === 3);

  /* =====================================================================
     1) النسخة الاحتياطية
     ===================================================================== */
  console.log('\n1) النسخة الاحتياطية اليومية');

  const autoRow = db.prepare("SELECT * FROM backups WHERE kind = 'auto' ORDER BY id DESC LIMIT 1").get();
  check('نسخة تلقائية اتعملت لوحدها عند التشغيل', !!autoRow, autoRow);
  check('ملف النسخة موجود على القرص', !!autoRow && fs.existsSync(path.join(BACKUP_DIR, autoRow.file_name)));
  check('النسخة فيها صفوف', !!autoRow && Number(autoRow.rows) > 0, autoRow && autoRow.rows);
  if (autoRow) {
    if (pg.pgEnabled) {
      check('نسخة Postgres على شكل JSON', autoRow.format === 'json' && /\.json$/i.test(autoRow.file_name), { format: autoRow.format, file: autoRow.file_name });
    } else {
      check('نسخة SQLite على شكل ملف قاعدة', autoRow.format === 'sqlite-file' && /\.db$/i.test(autoRow.file_name), { format: autoRow.format, file: autoRow.file_name });
    }
  }

  r = await admin('/admin/system');
  check('صفحة النظام تفتح للمدير', r.status === 200 && r.text.includes('النسخ الاحتياطي'), r.status);
  check('وفيها زر «نسخ احتياطي الآن»', r.text.includes('نسخ احتياطي الآن'));
  check('وفيها زر الاسترجاع', r.text.includes('استرجاع'));
  check('وفيها حالة الإيميل', r.text.includes('إشعارات الطلاب بالإيميل'));

  const before = db.prepare('SELECT COUNT(*) n FROM backups').get().n;
  r = await admin('/admin/system/backups/now', { form: {} });
  check('النسخة اليدوية اترجعت بصفحة', r.status === 302 && String(r.location).includes('notice='), r.status);
  const after = db.prepare('SELECT COUNT(*) n FROM backups').get().n;
  check('عدد النسخ زاد بواحدة', after === before + 1, { before, after });

  const manual = db.prepare("SELECT * FROM backups WHERE kind = 'manual' ORDER BY id DESC LIMIT 1").get();
  r = await admin('/admin/system/backups/' + manual.id + '/download');
  check('تنزيل النسخة بيرجّع ملف', r.status === 200 && r.buf.length === Number(manual.bytes), { status: r.status, len: r.buf.length });
  if (!pg.pgEnabled) {
    check('الملف المنزّل قاعدة SQLite سليمة', r.buf.slice(0, 15).toString() === 'SQLite format 3');
  } else {
    check('الملف المنزّل JSON فيه الجداول', r.buf.toString('utf8').includes('"students"'));
  }

  /* استرجاع: نضيف طالب بعد النسخة، وبعد الاسترجاع يختفي */
  const studentsBaseline = db.prepare('SELECT COUNT(*) n FROM students').get().n;
  await affairs('/affairs/roster/import', {
    form: { csv: '"academic_number","name","level","national_id"\n"20233999","طالب جديد بعد النسخة","الثالث","30101019999999"', filename: 'extra.csv' }
  });
  const addedAfter = db.prepare("SELECT COUNT(*) n FROM students WHERE id = '20233999'").get().n;
  check('الطالب الجديد اتضاف بعد النسخة', addedAfter === 1, addedAfter);

  r = await admin('/admin/system/backups/' + manual.id + '/restore', { form: {} });
  check('الاسترجاع اترجع بصفحة', r.status === 302 && String(r.location).includes('notice='), { status: r.status, loc: r.location });
  check('الطالب اللي اتضاف بعد النسخة اختفى', db.prepare("SELECT COUNT(*) n FROM students WHERE id = '20233999'").get().n === 0);
  check('الطلاب الأصليين رجعوا', db.prepare('SELECT COUNT(*) n FROM students').get().n === studentsBaseline,
    { baseline: studentsBaseline, now: db.prepare('SELECT COUNT(*) n FROM students').get().n });
  check('نسخة أمان قبل الاسترجاع اتعملت', db.prepare("SELECT COUNT(*) n FROM backups WHERE kind = 'pre-restore'").get().n >= 1);
  check('الحضور لسه موجود بعد الاسترجاع', db.prepare('SELECT COUNT(*) n FROM attendance').get().n >= 1);

  /* بعد الاسترجاع: الأرقام التلقائية لازم تكون متظبطة، وإلا أول إدخال جديد يصطدم برقم قديم */
  const lecturesBefore = db.prepare('SELECT COUNT(*) n FROM lectures').get().n;
  r = await admin('/lectures', { form: { code: 'NUR-203', name: 'أطفال', owner_user_id: String(docId) } });
  const newLecture = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-203'").get();
  check('إضافة مادة جديدة بعد الاسترجاع شغالة (التسلسل متظبط)',
    !!newLecture && db.prepare('SELECT COUNT(*) n FROM lectures').get().n === lecturesBefore + 1,
    { before: lecturesBefore, now: db.prepare('SELECT COUNT(*) n FROM lectures').get().n });

  /* الاحتفاظ بآخر BACKUP_KEEP (٣ في الاختبار) */
  for (let i = 0; i < 4; i++) await admin('/admin/system/backups/now', { form: {} });
  const kept = db.prepare('SELECT COUNT(*) n FROM backups').get().n;
  check('بنسيب آخر ٣ نسخ بس', kept <= 3, kept);
  const files = fs.readdirSync(BACKUP_DIR).length;
  check('الملفات القديمة اتمسحت كمان', files <= 3, files);

  /* =====================================================================
     2) إحصائيات الكلية
     ===================================================================== */
  console.log('\n2) إحصائيات الكلية');

  r = await admin('/stats');
  check('لوحة الإحصائيات تفتح للمدير', r.status === 200 && r.text.includes('إحصائيات الكلية'), r.status);
  check('فيها جدول نسب المواد', r.text.includes('نسبة الحضور لكل مادة'));
  check('فيها ترتيب أول ٢٠ في الغياب', r.text.includes('في عدد الغياب'));
  check('فيها الاتجاه الأسبوعي', r.text.includes('الاتجاه أسبوعًا بأسبوع'));
  check('فيها اسم الطالب في الترتيب', r.text.includes('يوسف عبد الرحمن'));
  /* نسبة المادة = حضور كل الطلاب / (طلاب الكشف × المحاضرات) = ١ من ٩ = 11% */
  check('وفيها نسبة حضور المادة (11%)', r.text.includes('11%'), r.text.match(/\d+%/g));

  r = await faculty('/stats');
  check('المحاضر بيشوف إحصائياته', r.status === 200 && r.text.includes('NUR-201'), r.status);
  check('ومش شايف مادة محاضر تاني', !r.text.includes('NUR-202'));
  check('ومن غير ترتيب أسماء الطلاب', !r.text.includes('في عدد الغياب') && !r.text.includes('يوسف عبد الرحمن'));

  r = await affairs('/stats');
  check('شئون الطلاب بتشوف الإحصائيات', r.status === 200 && r.text.includes('نسبة الحضور لكل مادة'), r.status);
  check('ومن غير أسماء الطلاب', !r.text.includes('يوسف عبد الرحمن') && !r.text.includes('في عدد الغياب'));

  r = await guest('/stats');
  check('الزائر ممنوع من الإحصائيات', r.status === 302 && String(r.location).includes('/login'), r.status);

  /* الأرقام نفسها: سلمى حاضرة ١ من ٣ = 33% */
  const salma = db.prepare("SELECT COUNT(*) n FROM attendance WHERE student_id = '20233001'").get().n;
  check('سلمى حضورها ١ في القاعدة', salma === 1, salma);

  /* =====================================================================
     3) استيراد جدول الترم
     ===================================================================== */
  console.log('\n3) استيراد جدول الترم');

  r = await admin('/admin/timetable/import');
  check('صفحة الاستيراد تفتح', r.status === 200 && r.text.includes('استيراد جدول الترم'), r.status);

  r = await admin('/admin/timetable/import', { form: { csv: TIMETABLE_CSV, filename: 'term.csv' } });
  check('الاستيراد رد بتقرير', r.status === 200 && r.text.includes('نتيجة الاستيراد'), r.status);
  check('التقرير فيه عدد المواعيد اللي اتضافت', /ميعاد اتضاف/.test(r.text));
  check('الصف اللي يومه غلط مرفوض', r.text.includes('اليوم غير مفهوم'));
  check('الصف اللي وقته غلط مرفوض', r.text.includes('وقت البداية غير مفهوم'));
  check('الميعاد المكرر اتخطى', r.text.includes('الميعاد موجود بالفعل'));
  check('المحاضر اللي مش موجود اتقال عليه', r.text.includes('مفيش حساب للمحاضر'));

  const nur301 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-301'").get();
  check('مادة جديدة اتعملت من الجدول', !!nur301 && nur301.name === 'تمريض باطني', nur301);
  check('المحاضر اتربط بالمادة', !!nur301 && Number(nur301.owner_user_id) === Number(docId), nur301 && nur301.owner_user_id);
  check('المادة الموجودة استخدمت مش اتعملت تاني', db.prepare("SELECT COUNT(*) n FROM lectures WHERE code = 'NUR-201'").get().n === 1);
  check('المادة الموجودة اتربطت بالمحاضر', Number(db.prepare("SELECT owner_user_id FROM lectures WHERE code = 'NUR-201'").get().owner_user_id) === Number(docId));

  const slot301 = db.prepare('SELECT * FROM timetable_slots WHERE lecture_id = ?').get(nur301.id);
  check('الميعاد الأسبوعي اتولّد', !!slot301 && slot301.day_of_week === 6 && slot301.start_time === '08:30', slot301);
  check('القاعة اتسجلت', !!slot301 && slot301.hall === 'مدرج أ', slot301 && slot301.hall);
  check('الميعاد المكرر مش مكرر في القاعدة',
    db.prepare('SELECT COUNT(*) n FROM timetable_slots WHERE lecture_id = ?').get(nur301.id).n === 1);
  const nur302 = db.prepare("SELECT * FROM lectures WHERE code = 'NUR-302'").get();
  check('المحاضر الغائب اتسجل بالاسم على المادة', !!nur302 && nur302.lecturer === 'د. سامي غير موجود', nur302 && nur302.lecturer);
  check('المادة اللي يومها غلط مش اتعملت', !db.prepare("SELECT id FROM lectures WHERE code = 'NUR-303'").get());

  /* استيراد مع إنشاء حسابات المحاضرين */
  const csvDoctors = ['كود المادة,اسم المادة,اليوم,من,إلى,القاعة,المحاضر',
    'NUR-401,تخدير,الأربعاء,11:00,12:30,مدرج و,د. هالة كامل'].join('\n');
  r = await admin('/admin/timetable/import', { form: { csv: csvDoctors, filename: 'term2.csv', create_doctors: '1' } });
  check('الاستيراد مع إنشاء حساب المحاضر نجح', r.status === 200 && r.text.includes('حسابات المحاضرين اللي اتعملت'), r.status);
  const newDoc = db.prepare("SELECT * FROM users WHERE role = 'faculty' AND name = 'د. هالة كامل'").get();
  check('حساب المحاضر اتعمل', !!newDoc, newDoc);
  check('المحاضر الجديد اتربط بمادته',
    Number(db.prepare("SELECT owner_user_id FROM lectures WHERE code = 'NUR-401'").get().owner_user_id) === Number(newDoc.id));

  r = await faculty('/admin/timetable/import');
  check('المحاضر ممنوع من استيراد الجدول', r.status === 403, r.status);
  r = await affairs('/admin/timetable/import', { form: { csv: TIMETABLE_CSV } });
  check('شئون الطلاب ممنوعين من استيراد الجدول', r.status === 403, r.status);

  /* =====================================================================
     4) تسجيل الدخول الطويل + ضغطة واحدة
     ===================================================================== */
  console.log('\n4) تسجيل الدخول الطويل والضغطة الواحدة');

  r = await studentLogin(student1, '20233001', '30101011234567');
  check('الطالبة دخلت', r.status === 302, r.status);
  const studentCookie = r.setCookies.find((c) => c.startsWith('hudoor_student=')) || '';
  const maxAge = Number((/Max-Age=(\d+)/.exec(studentCookie) || [])[1]);
  check('مدة الجلسة ٣٠ يوم', maxAge === 30 * 24 * 60 * 60, maxAge);
  check('الكوكي HttpOnly', /HttpOnly/i.test(studentCookie));

  r = await student1('/me');
  check('الجلسة شغالة بعد الدخول', r.status === 200 && r.text.includes('سلمى محمود فؤاد'), r.status);

  /* الجلسة المتحركة: توكين فاضل منه ٢٠ يوم أو أقل بيتمدد */
  process.env.APP_SECRET = SECRET;
  const auth = require('../src/auth');
  const fresh = auth.makeSigned({ sid: '20233001', v: 0 }, auth.STUDENT_MAX_AGE);
  const old = auth.makeSigned({ sid: '20233001', v: 0 }, 24 * 60 * 60 * 1000); // يوم واحد بس
  function runAttach(token) {
    const appended = [];
    const fakeRes = { append: (k, v) => appended.push(v), setHeader: () => {}, getHeader: () => undefined };
    const fakeDb = { prepare: () => ({ get: () => ({ id: '20233001', token_version: 0, status: 'active' }) }) };
    auth.attachUser(fakeDb)({ headers: { cookie: 'hudoor_student=' + token } }, fakeRes, () => {});
    return appended;
  }
  const renewed = runAttach(old);
  check('الجلسة القريبة من الانتهاء بتتمدد لوحدها', renewed.length === 1 && /Max-Age=2592000/.test(renewed[0]), renewed);
  const notRenewed = runAttach(fresh);
  check('الجلسة الجديدة مش بتتمدد على الفاضي', notRenewed.length === 0, notRenewed);

  /* ضغطة واحدة: الصفحة بتعرف الطالب، والتأكيد بنداء واحد */
  r = await faculty('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة QR', hall: 'مدرج ب' } });
  const qrSession = (r.location || '').split('/session/')[1];
  const qr = await faculty('/api/session/' + qrSession + '/qr');
  const token = (qr.json && qr.json.token) || '';
  const tokenPath = (qr.json && qr.json.url || '').replace(BASE, '');
  check('كود QR اتولد', !!token && tokenPath.startsWith('/c/'), qr.json);

  r = await student1(tokenPath);
  check('صفحة الحضور بتعرف الطالبة من الجلسة', r.status === 200 && r.text.includes('data-sid="20233001"'), r.status);
  check('من غير ما تطلب رقمها الجامعي', !r.text.includes('name="academic_number"'));

  const hs = await student1('/api/handshake', { json: { token, device: 'DEV-A', fp: 'fp-a' } });
  check('التحقق بيتم من غير كتابة بيانات', hs.status === 200 && hs.json && hs.json.ok === true, hs.json);
  const ci = await student1('/api/checkin', { json: { ticket: hs.json.ticket, device: 'DEV-A', fp: 'fp-a' } });
  check('ضغطة واحدة سجّلت الحضور', ci.status === 200 && ci.json.ok === true, ci.json);
  check('الحضور في القاعدة', db.prepare('SELECT COUNT(*) n FROM attendance WHERE session_id = ? AND student_id = ?')
    .get(qrSession, '20233001').n === 1);

  /* قفل الجهاز لسه شغال: نفس الجهاز مع طالب تاني */
  const deviceCookie = Array.from(student1.jar.entries()).find(([k]) => k === 'hudoor_device');
  r = await studentLogin(student2, '20233002', '30101011234575');
  check('الطالب التاني دخل', r.status === 302, r.status);
  if (deviceCookie) student2.jar.set(deviceCookie[0], deviceCookie[1]);
  const hs2 = await student2('/api/handshake', { json: { token, device: 'DEV-A', fp: 'fp-a' } });
  check('قفل الجهاز بيمنع طالب تاني من نفس الجهاز',
    hs2.status === 403 && hs2.json && hs2.json.reason === 'device_lock', hs2.json);

  /* الجلسة بتفضل بعد تسجيل الحضور */
  r = await student1('/me');
  check('الطالبة لسه داخلة بعد الحضور', r.status === 200, r.status);

  /* =====================================================================
     5) إشعارات الإيميل
     ===================================================================== */
  console.log('\n5) إشعارات الإيميل');

  const warnings = db.prepare("SELECT * FROM notifications WHERE kind = 'absence_warning' ORDER BY id").all();
  check('إنذارات الغياب اتعملت جوه التطبيق', warnings.length >= 2, warnings.length);
  check('إنذار واحد لكل طالب ومادة', new Set(warnings.map((w) => w.student_id)).size === warnings.length);

  const gotWarning = await waitFor(() => smtp.messages.some((m) => /تنبيه غياب/.test(mailText(m))));
  check('إيميل الإنذار اتبعت فعليًا عبر SMTP', gotWarning, smtp.messages.map((m) => mailText(m).slice(0, 80)));
  /* يوسف غايب ٣ محاضرات = وصل الحد، وسلمى غايبة ٢ — فالإيميل بيروح للي عدّى الحد بس */
  const warningMail = smtp.messages.find((m) => /تنبيه غياب/.test(mailText(m)) && m.to.join(',').includes('youssef@example.com'));
  check('الإيميل رايح لبريد الطالب اللي عدّى الحد', !!warningMail, smtp.messages.map((m) => m.to));
  check('الإيميل فيه عدد الغياب', !!warningMail && /بقى 3/.test(mailText(warningMail)), warningMail && mailText(warningMail).slice(0, 400));
  check('الطالبة اللي تحت الحد مش واصلها إنذار',
    !smtp.messages.some((m) => /تنبيه غياب/.test(mailText(m)) && m.to.join(',').includes('salma@example.com')),
    smtp.messages.map((m) => m.to));
  /* قفل الجلسة بيشغّل الإرسال تاني: الاسترجاع في القسم 1 بيرجّع حالة الإرسال زي ما كانت وقت النسخة */
  await faculty('/api/session/' + sessions[0] + '/close', { json: {} });
  /* الحالة بتتكتب بعد ما SMTP يرد، فبنستناها بدل ما نقرا فورًا (على Postgres الرد بياخد لحظة أطول) */
  const statusSaved = await waitFor(() => db.prepare("SELECT COUNT(*) n FROM notifications WHERE email_status = 'sent'").get().n >= 1);
  check('حالة الإرسال اتسجلت في القاعدة', statusSaved,
    db.prepare('SELECT id, student_id, email_status FROM notifications').all());
  check('الإيميل مش بيتبعت مرتين', await (async () => {
    const before = smtp.messages.filter((m) => /تنبيه غياب/.test(mailText(m))).length;
    await sleep(600);
    return smtp.messages.filter((m) => /تنبيه غياب/.test(mailText(m))).length === before;
  })());

  const now = cairoNow();
  const weekStart = weekStartOf(now.date, now.weekday);
  r = await admin('/admin/system/weekly', { form: { week_start: weekStart } });
  check('زر الملخص الأسبوعي رد', r.status === 302 && String(r.location).includes('notice='), { status: r.status, loc: r.location });
  const weeklySent = await waitFor(() => smtp.messages.some((m) => /ملخص حضورك الأسبوعي/.test(mailText(m))));
  check('الملخص الأسبوعي اتبعت', weeklySent, smtp.messages.map((m) => mailText(m).slice(0, 60)));
  const weeklyMail = smtp.messages.find((m) => /ملخص حضورك الأسبوعي/.test(mailText(m)));
  check('الملخص فيه حضور المادة', !!weeklyMail && /NUR-201/.test(mailText(weeklyMail)), weeklyMail && mailText(weeklyMail).slice(0, 400));
  check('الملخص اتسجل في weekly_reports', db.prepare('SELECT COUNT(*) n FROM weekly_reports').get().n >= 1);
  const weeklyRows = db.prepare('SELECT COUNT(*) n FROM weekly_reports').get().n;
  const weeklyMails = smtp.messages.filter((m) => /ملخص حضورك الأسبوعي/.test(mailText(m))).length;
  check('ملخص واحد لكل طالب عنده بريد', weeklyMails === 2, weeklyMails);

  r = await admin('/admin/system/weekly', { form: { week_start: weekStart } });
  await sleep(700);
  check('نفس الأسبوع مش بيتبعت مرتين', db.prepare('SELECT COUNT(*) n FROM weekly_reports').get().n === weeklyRows);
  check('ومفيش ملخص مكرر في البريد',
    smtp.messages.filter((m) => /ملخص حضورك الأسبوعي/.test(mailText(m))).length === weeklyMails,
    smtp.messages.filter((m) => /ملخص حضورك الأسبوعي/.test(mailText(m))).length);

  /* الطالب بدون بريد بيتخطى */
  check('الطالب اللي مله بريد مش بيتبعتله', !smtp.messages.some((m) => m.to.join(',').includes('heba')));

  /* حالة الإيميل في لوحة المدير */
  r = await admin('/admin/system');
  check('لوحة المدير بتقول الإيميل مفعّل', r.text.includes('مفعّل'));
  check('وفيها سجل الرسائل', r.text.includes('تنبيه غياب'));

  /* ---------- إيميل مقفول افتراضيًا: سيرفر تاني بنفس الإعدادات بدون NOTIFY_EMAIL ---------- */
  const offPort = PORT + 1;
  const offBase = `http://127.0.0.1:${offPort}`;
  const offServer = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(offPort),
      DATABASE_PATH: DB + '.off',
      APP_SECRET: SECRET,
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      NODE_ENV: 'development',
      MAIL_MODE: 'dev',
      NOTIFY_EMAIL: '0',
      BACKUP_ENABLED: '0',
      BACKUP_DIR: BACKUP_DIR + '-off',
      SEED_DEMO_ACCOUNTS: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let offOut = '';
  offServer.stdout.on('data', (d) => { offOut += d.toString(); });
  offServer.stderr.on('data', (d) => { offOut += d.toString(); });
  let offHealth = null;
  for (let i = 0; i < 150; i++) {
    try {
      const res = await fetch(offBase + '/healthz/detail');
      if (res.ok) { offHealth = await res.json(); break; }
    } catch (e) {}
    await sleep(120);
  }
  check('الإيميل مقفول افتراضيًا', offHealth && offHealth.notifyEmail === false, offHealth);
  check('الملخص الأسبوعي مقفول معاه', offHealth && offHealth.weeklyEmail === false);
  const offAdmin = client();
  const offBaseClient = async (p, opts) => {
    const res = await fetch(offBase + p, {
      method: opts && opts.form ? 'POST' : 'GET',
      headers: opts && opts.form
        ? { 'content-type': 'application/x-www-form-urlencoded', cookie: Array.from(offAdmin.jar.entries()).map(([k, v]) => k + '=' + v).join('; ') }
        : { cookie: Array.from(offAdmin.jar.entries()).map(([k, v]) => k + '=' + v).join('; ') },
      body: opts && opts.form ? new URLSearchParams(opts.form).toString() : undefined,
      redirect: 'manual'
    });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i > 0) offAdmin.jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    });
    return { status: res.status, location: res.headers.get('location') };
  };
  await offBaseClient('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  const offWeekly = await offBaseClient('/admin/system/weekly', { form: {} });
  check('زر الملخص بيرفض لما الإيميل مقفول',
    offWeekly.status === 302 && /e=/.test(String(offWeekly.location)), offWeekly);
  try { offServer.kill('SIGTERM'); } catch (e) {}

  /* ---------- إعداد ناقص: NOTIFY_EMAIL=1 بدون SMTP لازم يفشل بوضوح ---------- */
  const bad = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT + 2),
      DATABASE_PATH: DB + '.bad',
      APP_SECRET: SECRET,
      NODE_ENV: 'development',
      MAIL_MODE: 'dev',
      NOTIFY_EMAIL: '1',
      BACKUP_ENABLED: '0',
      SEED_DEMO_ACCOUNTS: '0'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let badOut = '';
  bad.stdout.on('data', (d) => { badOut += d.toString(); });
  bad.stderr.on('data', (d) => { badOut += d.toString(); });
  const badCode = await new Promise((resolve) => {
    const timer = setTimeout(() => { try { bad.kill('SIGKILL'); } catch (e) {} resolve(null); }, 8000);
    bad.on('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
  check('إعداد بريد ناقص بيمنع التشغيل', badCode === 1, badCode);
  check('ورسالة الخطأ بتقول السبب', /NOTIFY_EMAIL/.test(badOut), badOut.slice(0, 200));

  /* =====================================================================
     6) إدارة المواد وأكتر من دكتور
     ===================================================================== */
  console.log('\n6) إدارة المواد والدكاترة');

  r = await admin('/courses');
  check('صفحة إدارة المواد تفتح للمدير', r.status === 200 && r.text.includes('إدارة المواد'), r.status);
  check('وفيها مادة NUR-201', r.text.includes('NUR-201'));

  r = await affairs('/courses');
  check('شئون الطلاب بيشوفوا إدارة المواد', r.status === 200 && r.text.includes('إدارة المواد'), r.status);
  r = await faculty('/courses');
  check('عضو هيئة التدريس ممنوع من إدارة المواد', r.status === 403, r.status);

  r = await admin('/courses/' + lecture.id);
  check('صفحة تعديل المادة تفتح', r.status === 200 && r.text.includes('بيانات المادة'), r.status);
  check('وفيها قسم إسناد الدكاترة', r.text.includes('إسناد دكتور'));

  /* تعديل الاسم والكود والمستوى */
  r = await admin('/courses/' + lecture.id, { form: { code: 'NUR-201', name: 'باطنة وجراحة (معدّل)', level: 'الثالثة' } });
  check('تعديل بيانات المادة نجح', r.status === 302 && String(r.location).includes('notice='), { status: r.status, loc: r.location });
  const edited = db.prepare('SELECT * FROM lectures WHERE id = ?').get(lecture.id);
  check('الاسم اتغيّر في القاعدة', edited.name === 'باطنة وجراحة (معدّل)', edited.name);
  check('المستوى اتسجّل', edited.level === 'الثالثة', edited.level);
  check('الكود فضل زي ما هو', edited.code === 'NUR-201', edited.code);

  /* شئون الطلاب بيعدّلوا كمان */
  r = await affairs('/courses/' + lecture.id, { form: { code: 'NUR-201', name: 'باطنة وجراحة', level: 'الثالثة' } });
  check('شئون الطلاب بيعدّلوا بيانات المادة', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('الاسم رجع باللي كتبته شئون الطلاب',
    db.prepare('SELECT name FROM lectures WHERE id = ?').get(lecture.id).name === 'باطنة وجراحة');

  /* كود مكرر مرفوض */
  r = await admin('/courses/' + lecture.id, { form: { code: 'NUR-202', name: 'باطنة وجراحة', level: 'الثالثة' } });
  check('كود مادة تانية مرفوض', r.status === 302 && /[?&]e=/.test(String(r.location)), r.location);
  check('والكود ما اتغيّرش', db.prepare('SELECT code FROM lectures WHERE id = ?').get(lecture.id).code === 'NUR-201');

  /* إسناد دكتور تاني */
  const sessionsBeforeAdd = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ?').get(lecture.id).n;
  r = await admin('/courses/' + lecture.id + '/teachers', { form: { user_id: String(doc2Id) } });
  check('إسناد دكتور تاني نجح', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('دكتورين على المادة',
    db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE lecture_id = ?').get(lecture.id).n === 2);
  check('الأساسي فضل زي ما هو',
    Number(db.prepare('SELECT owner_user_id FROM lectures WHERE id = ?').get(lecture.id).owner_user_id) === Number(docId));
  r = await admin('/courses/' + lecture.id + '/teachers', { form: { user_id: String(doc2Id) } });
  check('نفس الدكتور ما يتسندش مرتين', r.status === 302 && /[?&]e=/.test(String(r.location)), r.location);

  /* الدكتور المشارك بيشوف المادة وجلساتها */
  r = await faculty2('/reports/' + lecture.id);
  check('الدكتور المشارك بيشوف تقرير المادة', r.status === 200, r.status);
  r = await faculty2('/lectures');
  check('والمادة ظاهرة في مواده', r.status === 200 && r.text.includes('NUR-201'), r.status);
  r = await faculty2('/session/' + sessions[0]);
  check('وبيشوف جلسة زميله في نفس المادة', r.status === 200, r.status);
  r = await faculty2('/sessions', { form: { lecture_id: String(lecture.id), title: 'محاضرة الدكتور المشارك', hall: 'مدرج ب' } });
  const sharedSession = (r.location || '').split('/session/')[1];
  check('ويقدر يفتح جلسة للمادة', !!sharedSession, r.location);

  /* تغيير الأساسي */
  r = await admin('/courses/' + lecture.id + '/teachers/' + doc2Id + '/primary', { form: {} });
  check('تغيير الدكتور الأساسي نجح', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('owner_user_id بقى الدكتور التاني',
    Number(db.prepare('SELECT owner_user_id FROM lectures WHERE id = ?').get(lecture.id).owner_user_id) === Number(doc2Id));
  const sheet = await admin('/reports/' + lecture.id + '/sheet.pdf');
  check('كشف PDF بيتولد بعد تغيير الأساسي', sheet.status === 200 && /pdf/.test(String(sheet.type)), sheet.status);

  /* فصل دكتور: الجلسات القديمة بتفضل */
  const sessionsBeforeRemove = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ?').get(lecture.id).n;
  const attendanceBeforeRemove = db.prepare('SELECT COUNT(*) n FROM attendance').get().n;
  r = await admin('/courses/' + lecture.id + '/teachers/' + doc2Id + '/remove', { form: {} });
  check('فصل الدكتور نجح', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('فضل دكتور واحد على المادة',
    db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE lecture_id = ?').get(lecture.id).n === 1);
  const sessionsAfterRemove = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ?').get(lecture.id).n;
  check('جلسات المادة ما اتمسحتش', sessionsAfterRemove === sessionsBeforeRemove, { before: sessionsBeforeRemove, after: sessionsAfterRemove });
  check('الحضور ما اتمسحش', db.prepare('SELECT COUNT(*) n FROM attendance').get().n === attendanceBeforeRemove);
  check('جلسة الدكتور المفصول لسه موجودة',
    !!db.prepare('SELECT id FROM sessions WHERE id = ?').get(sharedSession));
  check('الأساسي رجع للدكتور الأول',
    Number(db.prepare('SELECT owner_user_id FROM lectures WHERE id = ?').get(lecture.id).owner_user_id) === Number(docId));
  r = await faculty2('/reports/' + lecture.id);
  check('الدكتور المفصول مش بيشوف تقرير المادة', r.status === 403, r.status);
  r = await faculty2('/session/' + sharedSession);
  check('بس لسه بيشوف جلساته اللي فتحها', r.status === 200, r.status);
  r = await admin('/session/' + sharedSession);
  check('والمدير لسه شايف الجلسة', r.status === 200, r.status);

  /* مادة من غير أي دكتور: التحقق بيتمنع */
  r = await admin('/courses/' + lecture.id + '/teachers/' + docId + '/remove', { form: {} });
  check('فصل آخر دكتور مسموح (المادة تفضل موجودة)', r.status === 302, r.status);
  check('المادة لسه موجودة بدون دكاترة', !!db.prepare('SELECT id FROM lectures WHERE id = ?').get(lecture.id));
  check('owner_user_id اتفضّى', db.prepare('SELECT owner_user_id FROM lectures WHERE id = ?').get(lecture.id).owner_user_id == null);
  /* نرجّع الدكتور الأساسي عشان باقي الاختبارات/التقارير */
  r = await admin('/courses/' + lecture.id + '/teachers', { form: { user_id: String(docId), primary: '1' } });
  check('إعادة إسناد الدكتور الأساسي', r.status === 302 && String(r.location).includes('notice='), r.location);
  check('ورجع أساسي في القاعدة',
    Number(db.prepare('SELECT owner_user_id FROM lectures WHERE id = ?').get(lecture.id).owner_user_id) === Number(docId));

  /* =====================================================================
     6) النسخة المحفوظة جوّه القاعدة — بعد كل حاجة، عشان الاسترجاع مش يلخبط اختبارات الإيميل
     ===================================================================== */
  console.log('\n6) النسخة المحفوظة جوّه القاعدة');

  /* ---------- النسخة المحفوظة جوّه القاعدة (Postgres): الملف المحلي بيتمسح مع كل نشر ---------- */
  if (pg.pgEnabled) {
    const baseline2 = db.prepare('SELECT COUNT(*) n FROM students').get().n;
    const storedRow = db.prepare("SELECT * FROM backups WHERE kind = 'manual' ORDER BY id DESC LIMIT 1").get();
    check('نص النسخة اتحفظ جوّه القاعدة',
      db.prepare('SELECT COUNT(*) n FROM backup_blobs WHERE backup_id = ?').get(storedRow.id).n === 1);

    const localFile = path.join(BACKUP_DIR, storedRow.file_name);
    try { fs.unlinkSync(localFile); } catch (e) { /* ممكن يكون اتمسح مع التقليم */ }
    check('الملف المحلي اتمسح (زي بعد إعادة النشر)', !fs.existsSync(localFile));

    r = await admin('/admin/system');
    check('صفحة النظام لسه بتوري النسخة متاحة', r.status === 200 && r.text.includes('محفوظة جوّه القاعدة'), r.status);
    check('وفيها زر الاسترجاع للنسخة المحفوظة', r.text.includes('/backups/' + storedRow.id + '/restore'));

    r = await admin('/admin/system/backups/' + storedRow.id + '/download');
    check('التنزيل بيجي من القاعدة بعد مسح الملف',
      r.status === 200 && r.buf.toString('utf8').includes('"students"'), { status: r.status, len: r.buf.length });

    await affairs('/affairs/roster/import', {
      form: { csv: '"academic_number","name","level","national_id"\n"20233997","طالب قبل استرجاع القاعدة","الثالث","30101019999998"', filename: 'extra2.csv' }
    });
    check('طالب جديد اتضاف قبل الاسترجاع من القاعدة',
      db.prepare("SELECT COUNT(*) n FROM students WHERE id = '20233997'").get().n === 1);

    r = await admin('/admin/system/backups/' + storedRow.id + '/restore', { form: {} });
    check('الاسترجاع من النسخة المحفوظة في القاعدة نجح',
      r.status === 302 && String(r.location).includes('notice='), { status: r.status, loc: r.location });
    check('الطالب اللي اتضاف اختفى بعد الاسترجاع من القاعدة',
      db.prepare("SELECT COUNT(*) n FROM students WHERE id = '20233997'").get().n === 0);
    check('الطلاب الأصليين رجعوا تاني',
      db.prepare('SELECT COUNT(*) n FROM students').get().n === baseline2);
  }

  /* نسخة ملهاش ملف ولا نسخة محفوظة (زي صف قديم قبل التخزين): رسالة مفهومة مش 500 */
  let orphanId;
  if (pg.pgEnabled) {
    orphanId = db.prepare(`INSERT INTO backups (file_name, kind, format, bytes, tables, rows, created_at)
      VALUES ('hudoor-missing-test.json','manual','json',0,0,0,?)`).run(new Date().toISOString()).lastInsertRowid;
  } else {
    /* على SQLite مفيش نسخة محفوظة في القاعدة، فنسخة اتمسح ملفها = نسخة مفقودة */
    await admin('/admin/system/backups/now', { form: {} });
    const gone = db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT 1').get();
    try { fs.unlinkSync(path.join(BACKUP_DIR, gone.file_name)); } catch (e) { /* ignore */ }
    orphanId = gone.id;
  }
  r = await admin('/admin/system/backups/' + orphanId + '/restore', { form: {} });
  check('نسخة مفقودة بترجع رسالة مش 500', r.status === 302 && String(r.location).includes('e='), { status: r.status, loc: r.location });
  r = await admin('/admin/system');
  check('الصفحة بتقول الملف مش موجود', r.text.includes('الملف مش موجود'));

  /* ---------- الخلاصة ---------- */
  try { smtp.close(); } catch (e) {}
  try { server.kill('SIGTERM'); } catch (e) {}
  await sleep(200);
  console.log('\n' + (fail ? '❌' : '✅') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) {
    console.log('فشل: ' + failures.join(' · '));
    if (out) console.log('سجل السيرفر:\n' + out.slice(-3000));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('خطأ في الاختبار:', err);
  process.exit(1);
});
