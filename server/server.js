'use strict';
/**
 * حضور — نظام حضور المحاضرات بالـ QR
 * Node.js + Express + SQLite (better-sqlite3). يعمل بأمر واحد: npm start
 *
 * الأدوار:
 *   admin   — كل حاجة: الطلاب، الموظفين، المواد، الجلسات، سجل التدقيق.
 *   affairs — شئون الطلاب: كشف الطلاب والحسابات فقط. مفيش جلسات ولا حضور ولا حسابات موظفين.
 *   faculty — عضو هيئة تدريس: مواده وجلساته هو بس.
 *   طالب    — يدخل بالرقم الجامعي + الرقم القومي، ويسجّل حضوره.
 *
 * كل مسار محمي بـ requireRole على السيرفر — مش مجرد رابط مخفي في القائمة.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');

const crypto = require('crypto');
const config = require('./src/config');
const { db, DB_PATH, bootstrapAdmin, backend: dbBackend } = require('./src/db');
const A = require('./src/audit');
const {
  attachUser, attachDevice, deviceKey, requireAuth, requireStudent, isApi, csrfToken,
  setSession, clearSession, setStudentSession, clearStudentSession, verifyPassword
} = require('./src/auth');
const T = require('./src/tokens');
const V = require('./src/views');
const VS = require('./src/views-session');
const VStu = require('./src/views-student');
const VHelp = require('./src/views-help');
const HELP = require('./src/help');
const Locks = require('./src/locks');
const VAdmin = require('./src/views-admin');
const VStaff = require('./src/views-staff');
const VAff = require('./src/views-affairs');
const S = require('./src/students');
const ATT = require('./src/attendance');
const U = require('./src/users');
const D = require('./src/demo');
const mailer = require('./src/mailer');
const rl = require('./src/ratelimit');
const TT = require('./src/timetable');
const N = require('./src/notifications');
const P = require('./src/pdf');
const VR = require('./src/views-reports');
const VO = require('./src/views-ops');
const B = require('./src/backup');
const STATS = require('./src/stats');
const TI = require('./src/timetable-import');
const REG = require('./src/regulation');
const C = require('./src/courses');
const VC = require('./src/views-courses');

const adminInfo = bootstrapAdmin();
const demoInfo = D.seedDemoAccounts();

/* أرقام عربية-هندية للرسائل */
const arDigits = (v) => String(v).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

const app = express();

/* رؤوس أمان أساسية: مفيش CSP (الصفحات فيها سكربتات inline كتير، وCSP صارم محتاج مراجعة
   منفصلة)، بس nosniff ومنع التأطير والـ referrer بيقفلوا الثغرات الرخيصة. */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  /* CSP مفروض: بيمنع أي سكربت/ستايل/صورة من أصل خارجي، ويمنع التأطير وتغيير الـ base.
     'unsafe-inline' في script-src موجود لأن الصفحات فيها معالجات inline (onclick)،
     والسياسة الصارمة بالـ nonce اتحطت Report-Only لحد ما المعالجات دي تتحول لـ data-attributes. */
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "object-src 'none'"
  ].join('; '));
  res.setHeader('Content-Security-Policy-Report-Only', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "object-src 'none'"
  ].join('; '));
  next();
});
const PORT = config.port;

app.disable('x-powered-by');
app.set('trust proxy', 1);
/* الحد العام ١٠٠ كيلوبايت. المسارات اللي بترفع ملف (كشف، أعذار، جدول، موظفين) بتاخد
   الحد الكبير بنفسها، فالرفع مش متاح لباقي المسارات. */
const bigBody = [express.urlencoded({ extended: true, limit: '12mb' }), express.json({ limit: '12mb' })];
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(attachUser(db));

/* ---------- CSRF ----------
   توكن مربوط بجلسة المستخدم: HMAC على قيمة كوكي الجلسة الموقّعة (HttpOnly، فمفيش سكربت
   خارجي يقدر يقراه). بيتحقق منه على أي طلب بيغيّر حاجة، وبيتحقن تلقائيًا في كل <form>
   وفي <meta name="csrf-token"> عشان نداءات fetch. */
const CSRF_EXEMPT = [
  /^\/login$/, /^\/logout$/, /^\/student\/login$/, /^\/student\/logout$/,
  /^\/signup$/, /^\/verify(\/|$)/, /^\/setup(\/|$)/,
  /^\/api\/checkin$/, /^\/api\/handshake$/, /^\/healthz(\/|$)/
];
app.use((req, res, next) => {
  if (!/^(POST|PUT|PATCH|DELETE)$/i.test(req.method)) return next();
  if (CSRF_EXEMPT.some((rx) => rx.test(req.path))) return next();
  /* طبقة تانية: أي Origin جاي من موقع تاني بيترفض قبل أي حاجة، حتى لو معاه توكن */
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch (e) { host = 'x'; }
    if (host !== String(req.get('host') || '')) {
      A.log(db, req.user || 'anonymous', 'csrf.origin_reject', req.method + ' ' + req.path + ' ' + host);
      if (isApi(req)) return res.status(403).json({ ok: false, reason: 'origin', error: 'الطلب جاي من موقع تاني.' });
      return res.status(403).send(V.errorPage({ user: req.user, code: 403, message: 'الطلب جاي من موقع تاني، فما اتنفذش.' }));
    }
  }
  const expected = csrfToken(req);
  if (!expected) return next();            /* مفيش جلسة — المسار نفسه هو اللي بيرفض */
  const given = String((req.body && req.body._csrf) || req.get('x-csrf-token') || '');
  if (given && given.length === expected.length
      && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return next();
  /* المتصفح دايمًا بيبعت Origin أو Sec-Fetch-Site مع POST، فالطلب اللي جاي من غيرهم
     مش متصفح (سكربت إدارة، اختبار، curl) — ومفيش CSRF من غير متصفح. أي طلب من متصفح
     من غير توكن بيترفض. */
  const browserRequest = !!(req.get('origin') || req.get('sec-fetch-site'));
  if (!browserRequest && !given) return next();
  A.log(db, req.user || 'anonymous', 'csrf.reject', req.method + ' ' + req.path);
  const message = 'الصفحة دي قديمة أو اتفتحت من مكان تاني، فالعملية ما اتنفذتش. اعمل تحديث للصفحة وجرّب تاني — ولو فضلت، سجّل خروج وادخل من جديد.';
  if (isApi(req)) return res.status(403).json({ ok: false, reason: 'csrf', error: message });
  return res.status(403).send(V.errorPage({ user: req.user, code: 403, message }));
});

app.use((req, res, next) => {
  const token = csrfToken(req);
  if (!token) return next();
  const original = res.send.bind(res);
  res.send = (body) => {
    if (typeof body === 'string' && (body.indexOf('<form') !== -1 || body.indexOf('</head>') !== -1)) {
      let out = body.replace(/<form\b[^>]*>/g, (tag) => tag + '<input type="hidden" name="_csrf" value="' + token + '">');
      if (out.indexOf('</head>') !== -1) {
        out = out.replace('</head>', '<meta name="csrf-token" content="' + token + '"></head>');
      }
      return original(out);
    }
    return original(body);
  };
  next();
});

/* =======================================================================
   حدود الحساب التجريبي: بيشتغل على البيانات التجريبية بس — إنفاذ من السيرفر
   ======================================================================= */
const isDemoLecture = (lectureId) => {
  const row = lectureId ? db.prepare('SELECT is_demo FROM lectures WHERE id = ?').get(Number(lectureId)) : null;
  return !!(row && Number(row.is_demo) === 1);
};
const demoScoped = (req) => process.env.DEMO_SCOPE_ENFORCE !== '0'
  && !!(req && req.user && Number(req.user.is_demo) === 1);
/* الحساب التجريبي بيفتح الشاشات كلها، بس كل صف/تقرير/كشف بيرجع منه بيانات تجريبية بس.
   الرفض المطلق للأشياء اللي بتقرأ أو تكتب سجلات حقيقية بالمعرّف: الإدارة، النسخ، الروابط، السجل. */
const DEMO_HARD_DENY = [
  /^\/admin(\/|$)/, /^\/audit(\/|$)/, /^\/affairs\/audit(\/|$)/, /^\/healthz\/detail$/
];

function demoDenied(req, res, message) {
  if (isApi(req)) return res.status(403).json({ ok: false, reason: 'demo_scope', error: message });
  return res.status(403).send(V.errorPage({ user: req.user, code: 403, message }));
}

function demoGuard(req, res, next) {
  /* الاختبارات اللي بتلف الرحلة كلها بحساب تجريبي بتقفل الإنفاذ صراحةً؛ الافتراضي مفعّل دايمًا */
  if (process.env.DEMO_SCOPE_ENFORCE === '0') return next();
  const demoStaff = !!(req.user && Number(req.user.is_demo) === 1);
  const demoStudent = !!(req.student && Number(req.student.is_demo) === 1);
  if (!demoStaff && !demoStudent) return next();
  const p = req.path;
  if (p === '/' || p === '/healthz' || p === '/logout' || p === '/student/logout'
    || p === '/password' || p === '/me/password') return next();
  /* الطالب التجريبي بيمشي رحلته كاملة على بياناته هو: صفحاته، أعذاره، كلمة مروره، وتسجيل الحضور بكود جلسة تجريبية.
     الرفض بيتحقق في المسارات نفسها (كل مسار طالب مربوط بجلسته هو، ومسارات الموظفين بترفضه أصلًا). */
  if (demoStudent) return next();
  if (DEMO_HARD_DENY.some((r) => r.test(p))) {
    return demoDenied(req, res, 'الحساب التجريبي مش بيفتح إدارة النظام أو النسخ الاحتياطي أو سجل التغييرات.');
  }
  return next();
}
app.use(demoGuard);

/** السجل حقيقي؟ بيوقف الطلب لو الحساب تجريبي */
function demoRefuseReal(req, res, isDemo, message) {
  if (!demoScoped(req)) return false;
  if (isDemo) return false;
  demoDenied(req, res, message || 'الحساب التجريبي بيشتغل على السجلات التجريبية بس.');
  return true;
}

const isDemoStudent = (id) => {
  const row = db.prepare('SELECT is_demo FROM students WHERE id = ?').get(String(id));
  return !!(row && Number(row.is_demo) === 1);
};
const isDemoLetter = (id) => {
  const row = db.prepare('SELECT l.id, s.is_demo FROM letters l LEFT JOIN students s ON s.id = l.student_id WHERE l.id = ?').get(Number(id));
  return !!(row && Number(row.is_demo) === 1);
};

app.use(attachDevice());
/* فحص الجدول عند الطلب — مرة كل دقيقة بالكتير (لو الاستضافة كانت نايمة وصحيت) */
app.use((req, res, next) => { TT.onDemand(); next(); });

/* شارة عدد الطلبات في القائمة */
app.use((req, res, next) => {
  if (req.user && (req.user.role === 'admin' || req.user.role === 'affairs')) {
    try { V.setPendingBadge(S.counts().pending); } catch { V.setPendingBadge(0); }
  }
  next();
});

/* ---------- helpers ---------- */
const getSessionRow = (id) => db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
const settingsOf = (row) => ({
  device: true, deviceLock: true, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false,
  ...(JSON.parse(row.settings || '{}'))
});
/* عنوان العميل الحقيقي خلف Cloudflare + Render:
   - cf-connecting-ip لو موجود (بيحطه Cloudflare، مفيش تزوير).
   - غير كده أول قيمة في X-Forwarded-For: الوكلاء هنا بيضيفوا عنوان العميل في الأول
     (اتأكدت بالتجربة على الإنتاج: تغيير قيمة الهيدر اللي بيبعتها العميل ما بيغيّرش
     العدّاد، وقيمة العنوان الحقيقي بتتضاف في الأول).
   - آخر حل: عنوان السوكيت. */
const clientIp = (req) => {
  const cf = String(req.get('cf-connecting-ip') || '').trim();
  if (cf) return cf;
  const xff = String(req.get('x-forwarded-for') || '').split(',').map((v) => v.trim()).filter(Boolean);
  if (xff.length) return xff[0];
  return String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
};

const nowIso = () => new Date().toISOString();
/* خلية CSV: أي قيمة بتبدأ بـ = + - @ تاب أو CR بتتسبق بفاصلة عليا عشان Excel
   ما ينفّذهاش كمعادلة (طالب يقدر يحدد اسمه الظاهر). */
/* اسم ملف آمن: ASCII للتوافق + filename* بترميز UTF-8 للأسماء العربية */
const attachName = (name, inline = false) => {
  const safe = String(name || 'file').replace(/[\r\n"]/g, '_');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_');
  return (inline ? 'inline' : 'attachment') + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(safe);
};

const csvCell = (v) => {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
};
const csvRows = (rows) => '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/**
 * أرقام الجلسة = كشف المادة، مش كل الكلية.
 * الطالب اللي مش في الكشف ما بيتحسبش في المقام، وبنرجّع عدّاد «خارج الكشف» للمحاضر.
 */
function sessionTotals(sessionId) {
  const session = getSessionRow(sessionId);
  if (!session) return { total: 0, present: 0, qr: 0, manual: 0, pct: 0, roster: false, outside: 0 };
  const roster = ATT.sessionRoster(session);
  const ids = new Set(roster.students.map((s) => s.id));
  const records = db.prepare('SELECT student_id, method FROM attendance WHERE session_id = ?').all(session.id);
  const mine = records.filter((r) => ids.has(r.student_id));
  const present = mine.length;
  const qr = mine.filter((r) => r.method === 'qr').length;
  const total = roster.students.length;
  return {
    total, present, qr, manual: present - qr,
    pct: total ? Math.round((present / total) * 100) : 0,
    roster: roster.enrolled, outside: records.length - present
  };
}

function publicUrl(req, token) {
  const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
  return `${base.replace(/\/$/, '')}/c/${token}`;
}

/** مسار داخلي آمن فقط (لمنع تحويلات مفتوحة) */
function safeNext(next, fallback = '/') {
  const v = String(next || '');
  if (!v.startsWith('/') || v.startsWith('//')) return fallback;
  return v;
}

function reloadStudent(id) {
  return db.prepare('SELECT * FROM students WHERE id = ?').get(id);
}

const panelFor = (user) => (!user ? '/' : user.role === 'admin' ? '/admin'
  : (user.role === 'affairs' || user.role === 'affairs_manager') ? '/affairs'
  : OVERSIGHT.includes(user.role) ? '/admin'
  : user.role === 'dept_coordinator' ? '/dept' : '/faculty');

function forbidden(req, res, message) {
  if (isApi(req)) return res.status(403).json({ ok: false, reason: 'forbidden', error: message });
  return res.status(403).send(V.errorPage({ user: req.user, code: 403, message }));
}

/** الدور المطلوب — يُفحص على السيرفر في كل مسار، مش في الواجهة بس */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return requireAuth(req, res, next);
    if (roles.includes(req.user.role)) return next();
    /* العميد والوكيل ليهم نفس صلاحيات مدير البرنامج */
    if ((req.user.role === 'dean' || req.user.role === 'vice_dean') && roles.includes('admin')) return next();
    return forbidden(req, res, 'العملية دي مش متاحة لنوع حسابك (' + (V.roleLabel(req.user.role) || req.user.role) + ').');
  };
}

/* =======================================================================
   شئون الطلاب: قراءة فقط على مسارات الحضور والجلسات والمواد.
   الحماية الحقيقية في requireRole على كل مسار؛ وده حزام زيادة بيرفض أي محاولة
   كتابة من شئون الطلاب على المسارات دي برسالة واضحة.
   ======================================================================= */
const ATTENDANCE_PATHS = /^\/(sessions?|lectures?|api\/session)(\/|$)/;
app.use((req, res, next) => {
  if (!req.user || req.user.role !== 'affairs') return next();
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (ATTENDANCE_PATHS.test(req.path)) {
    return forbidden(req, res, 'شئون الطلاب بيشوفوا الحضور بس — التسجيل والتعديل والحذف لصاحب المحاضرة أو المدير.');
  }
  next();
});

/** الطالب: تغيير كلمة المرور إجباري قبل أي صفحة تانية */
app.use((req, res, next) => {
  if (!req.student || !req.student.must_change_password) return next();
  if (req.path === '/me/password' || req.path === '/student/logout' || req.path === '/logout') return next();
  if (isApi(req)) {
    return res.status(403).json({ ok: false, reason: 'password_change', error: 'لازم تحطّ كلمة مرور خاصة بك الأول.' });
  }
  return res.redirect('/me/password');
});

/** تغيير كلمة المرور الإجباري عند أول دخول */
app.use((req, res, next) => {
  if (!req.user || !req.user.must_change_password) return next();
  if (req.path === '/password' || req.path === '/logout') return next();
  if (isApi(req)) {
    return res.status(403).json({ ok: false, reason: 'password_change', error: 'لازم تغيّر كلمة المرور المؤقتة الأول.' });
  }
  return res.redirect('/password');
});

/* حد معدل الطلبات على واجهات الـ API — في قاعدة البيانات عشان يبقى واحد لكل النسخ */
app.use('/api/', (req, res, next) => {
  const gate = rl.hit('api:' + clientIp(req), 240, 60000);
  if (!gate.ok) return res.status(429).json({ error: 'طلبات كثيرة جدًا، حاول بعد دقيقة.' });
  res.setHeader('Cache-Control', 'no-store');
  next();
});

/* =======================================================================
   صفحة البداية + الدخول
   ======================================================================= */
app.get('/', (req, res) => {
  if (req.user) return res.redirect(panelFor(req.user));
  if (req.student) return res.redirect('/me');
  res.send(V.landingPage());
});

const DOORS = ['admin', 'affairs', 'affairs_manager', 'vice_dean', 'dean', 'faculty'];
const OVERSIGHT = ['vice_dean', 'dean'];
const AFFAIRS_LIKE = ['admin', 'affairs', 'affairs_manager'];

app.get('/login', (req, res) => {
  if (req.user) return res.redirect(panelFor(req.user));
  const door = DOORS.includes(String(req.query.role)) ? String(req.query.role) : null;
  res.send(V.loginPage({
    door,
    next: safeNext(req.query.next),
    error: req.query.e === '1' ? 'اسم المستخدم أو كلمة المرور غير صحيحة.' : null
  }));
});

app.post('/login', async (req, res) => {
  const door = DOORS.includes(String(req.body.door)) ? String(req.body.door) : null;
  const next = safeNext(req.body.next);
  const gate = rl.hit('staff-login:' + clientIp(req), 20, 15 * 60000);
  if (!gate.ok) {
    return res.status(429).send(V.loginPage({ door, next, error: 'محاولات دخول كثيرة من الجهاز ده. استنى ربع ساعة وجرّب تاني.' }));
  }

  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  /* حد تاني على اسم المستخدم نفسه، مش على الـ IP بس — ده بيمنع تخمين كلمة المرور من عناوين متغيرة */
  const userGate = rl.hit('staff-user:' + username.toLowerCase(), 10, 15 * 60000);
  if (!userGate.ok) {
    return res.status(429).send(V.loginPage({ door, next, error: 'محاولات دخول كثيرة على الحساب ده. استنى ربع ساعة وجرّب تاني.' }));
  }
  let user = null;

  if (door) {
    const check = await U.authenticate(username, password, door);
    if (check.ok) user = check.user;
    /* البوابات أربعة بس: كل بوابة بتقبل الأدوار اللي تحتها */
    else {
      const alt = {
        admin: ['dean', 'vice_dean'],
        affairs: ['affairs_manager'],
        faculty: ['dept_coordinator']
      }[door] || [];
      for (const r of alt) {
        const a = await U.authenticate(username, password, r);
        if (a.ok) { user = a.user; break; }
      }
    }
  } else {
    // بوابة غير محددة (رابط قديم): نجرب الأدوار بالترتيب
    for (const role of DOORS) {
      const check = await U.authenticate(username, password, role);
      if (check.ok) { user = check.user; break; }
    }
  }

  if (!user) {
    A.log(db, 'anonymous', 'login.failed', `${door || 'any'}:${username.slice(0, 40)}`);
    return res.status(401).send(V.loginPage({
      door, next,
      error: door ? 'اسم المستخدم أو كلمة المرور غير صحيحة لهذه البوابة.' : 'اسم المستخدم أو كلمة المرور غير صحيحة.'
    }));
  }
  if (!user.active) {
    return res.status(403).send(V.loginPage({ door, next, error: 'الحساب موقوف — راجع مدير النظام.' }));
  }

  rl.reset('staff-login:' + clientIp(req));
  rl.reset('staff-user:' + username.toLowerCase());
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowIso(), user.id);
  setSession(res, user);
  A.log(db, user, 'login', clientIp(req));
  if (user.must_change_password) return res.redirect('/password');
  res.redirect(next && next !== '/' ? next : panelFor(user));
});

app.post('/logout', (req, res) => {
  if (req.user) A.log(db, req.user, 'logout', clientIp(req));
  clearSession(res);
  res.redirect('/');
});

/* ---------- تغيير كلمة المرور ---------- */
app.get('/password', requireRole(...U.ROLES), (req, res) => {
  res.send(VStaff.passwordPage({
    user: req.user,
    required: !!req.user.must_change_password,
    notice: req.query.saved === '1' ? 'تم تغيير كلمة المرور.' : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/password', requireRole(...U.ROLES), (req, res) => {
  const result = U.changeOwnPassword(req.user, req.body.current, req.body.next, req.body.confirm);
  if (!result.ok) return res.redirect('/password?e=' + encodeURIComponent(result.error));
  const fresh = U.byId(req.user.id);
  setSession(res, fresh);
  res.redirect('/password?saved=1');
});

/* =======================================================================
   حسابات الطلاب: تسجيل ← تأكيد بريد ← موافقة (مسار اختياري، مغلق افتراضيًا)
   ======================================================================= */
function selfSignupOnly(req, res, next) {
  if (config.selfSignup) return next();
  return res.redirect('/student/login?next=' + encodeURIComponent(safeNext(req.query.next || req.body.next, '')));
}

/* التسجيل الذاتي اتقفل نهائيًا: الحسابات بتتعمل من كشف الكلية أو من شئون الطلاب.
   /signup بيفضل بيحوّل لتسجيل دخول الطالب عشان أي لينك قديم ما يبوظش. */
app.get('/signup', (req, res) => {
  res.redirect('/student/login' + (req.query.next ? '?next=' + encodeURIComponent(safeNext(req.query.next, '')) : ''));
});
app.post('/signup', (req, res) => res.redirect('/student/login'));

function verifyView(req, res, { error = null, info = null, status = 200 } = {}) {
  const email = String(req.query.email || req.body.email || '').trim();
  const next = safeNext(req.query.next || req.body.next, '');
  if (!email) return res.redirect('/signup');
  const student = S.findByEmail(email);
  if (!student) return res.redirect('/signup');
  if (student.email_verified) {
    return res.redirect(next ? safeNext(next, '/me') : '/me');
  }
  let retryAfter = 0;
  const gate = S.rateCheck(email);
  if (!gate.ok && gate.reason === 'too_soon') retryAfter = gate.retryAfter;
  res.status(status).send(VStu.verifyPage({
    email, next, error, info, retryAfter: Number(req.query.wait || 0) || retryAfter
  }));
}

app.get('/verify', selfSignupOnly, (req, res) => {
  const info = req.query.sent === '1' ? 'بعتنالك رمز جديد على بريدك.' : null;
  const error = req.query.mailerr === '1' ? 'الحساب اتعمل، لكن إرسال البريد فشل. اطلب رمزًا جديدًا أو راجع الإدارة.' : null;
  verifyView(req, res, { info, error });
});

app.post('/verify', selfSignupOnly, (req, res) => {
  const ip = clientIp(req);
  const gate = rl.hit('verify:' + ip, 40, 60 * 60000);
  if (!gate.ok) return verifyView(req, res, { error: 'محاولات كثيرة من هذا الجهاز. حاول بعد قليل.', status: 429 });

  const email = String(req.body.email || '').trim();
  const student = S.findByEmail(email);
  if (!student) return res.redirect('/signup');

  const result = S.verifyEmailCode(student.id, req.body.code);
  if (!result.ok) {
    const messages = {
      none: 'مفيش رمز فعّال لهذا البريد. اطلب رمزًا جديدًا.',
      expired: 'الرمز انتهت صلاحيته (١٥ دقيقة). اطلب رمزًا جديدًا.',
      locked: 'محاولات كثيرة على هذا الرمز. اطلب رمزًا جديدًا.',
      wrong: 'الرمز غير صحيح.' + (result.attemptsLeft != null ? ` باقي ${result.attemptsLeft} محاولات.` : '')
    };
    return verifyView(req, res, { error: messages[result.reason] || 'تعذّر التحقق من الرمز.', status: 400 });
  }

  const fresh = reloadStudent(student.id);
  setStudentSession(res, fresh);
  const next = safeNext(req.body.next, '');
  res.redirect(next || '/me');
});

app.post('/verify/resend', selfSignupOnly, async (req, res) => {
  const ip = clientIp(req);
  const email = String(req.body.email || '').trim();
  const student = S.findByEmail(email);
  if (!student) return res.redirect('/signup');
  if (student.email_verified) return res.redirect(safeNext(req.body.next, '/me'));

  const gate = rl.hit('resend:' + ip, 20, 60 * 60000);
  if (!gate.ok) return verifyView(req, res, { error: 'محاولات كثيرة من هذا الجهاز. حاول بعد قليل.', status: 429 });

  const issued = S.issueCode(student, ip);
  if (!issued.ok) {
    const msg = issued.reason === 'too_many'
      ? 'وصلت للحد الأقصى (٥ رموز في الساعة). جرّب بعد ساعة أو راجع الإدارة.'
      : `الرمز اتبعت قريب جدًا. جرّب بعد ${issued.retryAfter} ثانية.`;
    return verifyView(req, res, { error: msg, status: 429 });
  }

  const mail = mailer.verificationEmail({ name: student.name, code: issued.code, minutes: config.verification.ttlMinutes });
  const sent = await mailer.sendMail({ to: student.email, ...mail });
  db.prepare('INSERT INTO mail_log (to_email, subject, mode, ok, error) VALUES (?,?,?,?,?)')
    .run(student.email, mail.subject, sent.mode, sent.ok ? 1 : 0, sent.error || null);

  const q = '?email=' + encodeURIComponent(student.email) + '&next=' + encodeURIComponent(safeNext(req.body.next, ''));
  res.redirect('/verify' + q + (sent.ok ? '&sent=1' : '&mailerr=1'));
});

/* ---------- دخول وخروج الطالب ---------- */
app.get('/student/login', (req, res) => {
  if (req.student) return res.redirect(safeNext(req.query.next, '/me'));
  res.send(VStu.studentLoginPage({
    next: safeNext(req.query.next, ''),
    notice: req.query.reset === '1' ? 'تمت إعادة تعيين حسابك. ادخل من جديد بالرقم الجامعي والرقم القومي.' : null
  }));
});

app.post('/student/login', async (req, res) => {
  const ip = clientIp(req);
  const academic = String(req.body.academic_number || '').replace(/\D/g, '');
  const next = safeNext(req.body.next, '');

  const ipGate = rl.hit('student-login:' + ip, config.login.perIpMax, config.login.perIpWindowMs);
  const acctGate = rl.peek('student-acct:' + academic, config.login.perAccountMax * 2, config.login.perIpWindowMs);
  if (!ipGate.ok || !acctGate.ok) {
    return res.status(429).send(VStu.studentLoginPage({
      next, academic,
      error: 'محاولات دخول كثيرة. استنى ربع ساعة وجرّب تاني، أو راجع شؤون الطلاب.'
    }));
  }
  rl.hit('student-acct:' + academic, config.login.perAccountMax * 2, config.login.perIpWindowMs);

  let result;
  try {
    result = await S.login(academic, req.body.national_id);
  } catch (e) {
    console.error('student login failed', e && e.message);
    return res.status(500).send(VStu.studentLoginPage({ next, academic, error: 'تعذّر تسجيل الدخول، جرّب تاني.' }));
  }
  if (!result.ok) {
    const messages = {
      format: 'الرقم الجامعي أو الرقم القومي غير مكتمل. الرقم القومي ١٤ رقمًا.',
      credentials: 'الرقم الجامعي أو الرقم القومي غير صحيح. راجع البيانات في كارت الكلية.',
      locked: 'الحساب مقفول مؤقتًا بعد محاولات خاطئة. جرّب بعد ' + (result.minutesLeft || 15) + ' دقيقة أو راجع شؤون الطلاب.',
      blocked: 'هذا الحساب محظور. راجع شؤون الطلاب.',
      unverified: 'الحساب بانتظار تأكيد البريد الإلكتروني.',
      pending: 'الحساب بانتظار موافقة الإدارة.'
    };
    /* رسالة عامة واحدة: مفيش أي تلميح عن الرقم القومي ولا عن وجود الرقم الجامعي */
    return res.status(result.reason === 'locked' ? 429 : 401).send(VStu.studentLoginPage({
      next, academic, error: messages[result.reason] || 'تعذّر تسجيل الدخول.'
    }));
  }

  rl.reset('student-login:' + ip);
  setStudentSession(res, result.student);
  /* أول دخول (أو بعد إعادة تعيين) → كلمة المرور الأول */
  if (result.student.must_change_password) return res.redirect('/me/password');
  res.redirect(next || '/me');
});

app.post('/student/logout', (req, res) => {
  clearStudentSession(res);
  res.redirect('/');
});

/* ---------- حسابي ---------- */
app.get('/me', requireStudent, (req, res) => {
  const student = reloadStudent(req.student.id);
  /* النسبة على مواد الطالب نفسه، مش على كل جلسات الكلية */
  const myCourses = ATT.studentCourses(student.id);
  const attended = myCourses.reduce((n, c) => n + (Number(c.present) || 0), 0);
  const total = myCourses.reduce((n, c) => n + (Number(c.total) || 0), 0);
  const records = db.prepare(`SELECT a.checked_at, a.method, s.title, s.hall, s.opened_at, l.code AS lecture_code
    FROM attendance a JOIN sessions s ON s.id = a.session_id LEFT JOIN lectures l ON l.id = s.lecture_id
    WHERE a.student_id = ? ORDER BY a.checked_at DESC LIMIT 100`).all(student.id);
  const inbox = N.forStudent(student.id, { limit: 5 });
  res.send(VStu.mePage({
    student: { ...student, statusHint: S.statusHint(student.status), nationalMasked: S.maskNationalId(student) },
    courses: myCourses,
    clinical: CLIN.studentClinical(student.id),
    stats: { attended, total, pct: total ? Math.round((attended / total) * 100) : 0 },
    records,
    unread: inbox.unread,
    warnings: inbox.rows.filter((r) => !r.read_at).slice(0, 3),
    notice: req.query.saved === '1' ? 'تم حفظ بياناتك.' : null,
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.post('/me/profile', requireStudent, (req, res) => {
  const result = S.updateProfile(req.student.id, { name: req.body.name, mobile: req.body.mobile }, req.student.id);
  if (!result.ok) return res.redirect('/me?e=' + encodeURIComponent(result.error));
  res.redirect('/me?saved=1');
});

/* ---------- مركز الإشعارات ---------- */
app.get('/me/notifications', requireStudent, (req, res) => {
  const inbox = N.forStudent(req.student.id);
  res.send(VStu.notificationsPage({ student: req.student, rows: inbox.rows, unread: inbox.unread }));
});

app.post('/me/notifications/read-all', requireStudent, (req, res) => {
  N.markAllRead(req.student.id);
  res.redirect('/me/notifications');
});

app.post('/me/notifications/:id/read', requireStudent, (req, res) => {
  N.markRead(req.params.id, req.student.id);
  res.redirect('/me/notifications');
});

/* ---------- إدخال الكود اليدوي ---------- */
app.get('/code', requireStudent, (req, res) => {
  if (req.student.status !== 'active') return res.redirect('/me');
  res.send(VStu.codePage({ student: req.student }));
});

function openSessionPayload(req, session) {
  const lecture = session.lecture_id ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(session.lecture_id) : null;
  return {
    id: session.id, title: session.title, hall: session.hall,
    lecture: lecture ? lecture.code : '', lecturer: lecture ? lecture.lecturer : '',
    opened_at: session.opened_at, settings: settingsOf(session), present: sessionTotals(session.id).present
  };
}

app.post('/api/code', (req, res) => {
  if (!req.student) return res.status(401).json({ ok: false, reason: 'login', error: 'سجّل الدخول بحسابك أولًا.' });
  const student = reloadStudent(req.student.id);
  if (student.status !== 'active') {
    return res.status(403).json({ ok: false, reason: student.status, error: S.statusHint(student.status) });
  }
  const code = String(req.body.code || '').replace(/\D/g, '');
  if (code.length !== 6) return res.status(400).json({ ok: false, error: 'الكود ٦ أرقام.' });

  /* حد على الطالب نفسه مش على الـ IP بس: ١٠ محاولات كل ٥ دقايق، وبعدها قفل قصير
     (نفس النافذة) — ده بيمنع تخمين كود محاضرة من حساب واحد. */
  const perStudent = rl.hit('code-student:' + student.id, 10, 5 * 60000);
  if (!perStudent.ok) {
    return res.status(429).json({
      ok: false, reason: 'code_limit',
      error: 'محاولات كتير على الكود. استنى ' + Math.max(1, Math.ceil(perStudent.retryAfter / 60)) + ' دقيقة وجرّب تاني.'
    });
  }
  const gate = rl.hit('code:' + clientIp(req), 30, 5 * 60000);
  if (!gate.ok) return res.status(429).json({ ok: false, error: 'محاولات كثيرة، استنى دقيقة.' });

  const win = T.currentWindow();
  const sessions = db.prepare("SELECT * FROM sessions WHERE status = 'open'").all();
  for (const session of sessions) {
    for (const w of [win, win - 1]) {
      if (T.numericCode(session, w) === code) {
        const settings = settingsOf(session);
        const key = deviceKey(req.deviceId, req.body.fp || '');
        if (settings.deviceLock) {
          const lock = S.activeLock(key, clientIp(req), student.id);
          if (lock) {
            return res.status(403).json({
              ok: false, reason: 'device_lock',
              error: 'هذا الجهاز سجّل حضور طالب بالفعل — جرّب من جهازك.'
            });
          }
        }
        const ticket = T.issueTicket(config.appSecret, {
          sid: session.id, st: student.id, device: req.body.device || null, fp: req.body.fp || null
        });
        return res.json({ ok: true, ticket, session: openSessionPayload(req, session) });
      }
    }
  }
  res.status(400).json({ ok: false, error: 'الكود غير صحيح أو انتهت صلاحيته. اكتب الكود الظاهر الآن على الشاشة.' });
});

/* =======================================================================
   شئون الطلاب (مدير + شئون الطلاب)
   ======================================================================= */
const studentAdmin = requireRole(...AFFAIRS_LIKE);
/* نفس صفحات شئون الطلاب بس للعرض، ومعاها أدوار الإشراف */
const oversightView = requireRole('admin', 'affairs', 'affairs_manager', 'vice_dean', 'dean');

/* الحساب التجريبي بيعرض بس: أي مسار كتابة في شئون الطلاب لازم يتأكد إن الطالب تجريبي،
   والعمليات الجماعية (استيراد كشف، تحرير كل الأقفال) مقفولة عليه خالص.
   (قبل كده كانت الحماية على القراءة بس، فحساب تجريبي كان يقدر يحظر/يعدّل طالب حقيقي بالـ id.) */
function demoGuardStudent(param = 'id') {
  return (req, res, next) => {
    if (demoRefuseReal(req, res, isDemoStudent(req.params[param]), 'الحساب التجريبي بيعدّل الطلبة التجريبيين بس.')) return;
    next();
  };
}
function demoRefuseBulk(req, res, next) {
  if (demoScoped(req)) return forbidden(req, res, 'الحساب التجريبي مش بينفّذ عمليات جماعية على بيانات الكلية.');
  next();
}

function affairsOverview() {
  const lectures = ATT.lectureList();
  const rep = ATT.report();
  return {
    lectures,
    overview: {
      sessions: db.prepare('SELECT COUNT(*) n FROM sessions').get().n,
      rosters: lectures.filter((l) => l.roster_count > 0).length,
      warnings: rep.total
    },
    conflicts: S.listConflicts({ limit: 20 })
  };
}

function renderAffairs(req, res, extra = {}) {
  const filter = ['all', 'pending', 'active', 'unverified', 'blocked'].includes(String(req.query.status))
    ? String(req.query.status) : 'all';
  const q = String(req.query.q || '').trim().slice(0, 60);
  const bits = affairsOverview();
  res.send(VAdmin.adminStudentsPage({
    user: req.user,
    counts: S.counts(),
    students: S.listStudents({ status: filter, q }),
    filter, q,
    summary: extra.summary || null,
    locks: S.openLocks(30),
    lectures: bits.lectures,
    overview: bits.overview,
    conflicts: bits.conflicts,
    notice: extra.notice || (req.query.notice ? String(req.query.notice).slice(0, 160) : null)
  }));
}

app.get('/affairs', studentAdmin, (req, res) => renderAffairs(req, res));

function adminAction(status, notice) {
  return (req, res) => {
    const student = reloadStudent(req.params.id);
    if (!student) return res.redirect('/affairs?notice=' + encodeURIComponent('الطالب غير موجود.'));
    S.setStatus(student.id, status, req.user);
    res.redirect('/affairs?status=' + status + '&notice=' + encodeURIComponent(notice(student)));
  };
}

app.post('/affairs/approve/:id', studentAdmin, demoGuardStudent('id'), adminAction('active', (s) => `تم تفعيل حساب ${s.name}.`));
app.post('/affairs/block/:id', studentAdmin, demoGuardStudent('id'), adminAction('blocked', (s) => `تم حظر حساب ${s.name}.`));
app.post('/affairs/pending/:id', studentAdmin, demoGuardStudent('id'), adminAction('pending', (s) => `تم رفع الحظر عن ${s.name} — الحساب الآن بانتظار الموافقة.`));

app.post('/affairs/reset/:id', studentAdmin, demoGuardStudent('id'), (req, res) => {
  const student = reloadStudent(req.params.id);
  if (student) S.resetAccount(student.id, req.user);
  res.redirect('/affairs?notice=' + encodeURIComponent(student
    ? `تمت إعادة تعيين حساب ${student.name}: كل جلساته المفتوحة اتلغت وحضوره زي ما هو.`
    : 'الطالب غير موجود.'));
});

app.post('/affairs/verify-email/:id', studentAdmin, demoGuardStudent('id'), (req, res) => {
  const student = reloadStudent(req.params.id);
  if (!student) return res.redirect('/affairs');
  db.prepare("UPDATE students SET email_verified = 1, verified_at = ?, status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'pending' END WHERE id = ?")
    .run(nowIso(), student.id);
  A.log(db, req.user, 'student.email.manual', student.id);
  res.redirect('/affairs?notice=' + encodeURIComponent(`تم تأكيد بريد ${student.name} يدويًا.`));
});

/* ---------- استيراد كشف الكلية ---------- */
const ROSTER_MAX_BYTES = 8 * 1024 * 1024;
const ROSTER_MAX_ROWS = 5000;

/** شاشة نتيجة الاستيراد: صفحة المادة لو الكشف لكشف مادة، وإلا صفحة الحسابات */
function rosterFeedback(req, res, lectureId, extra = {}) {
  if (lectureId) {
    const lecture = ATT.getLecture(lectureId);
    if (!lecture) return renderAffairs(req, res, { notice: 'المادة غير موجودة.' });
    return res.send(VAff.affairsRosterPage({
      user: req.user, lecture, roster: S.courseRoster(lecture.id),
      summary: extra.summary || null, notice: extra.notice || null
    }));
  }
  return renderAffairs(req, res, extra);
}

function doRosterImport(req, res, lectureId) {
  const b64 = String(req.body.filebase64 || '');
  const pasted = String(req.body.csv || '');
  const filename = String(req.body.filename || 'roster.csv').slice(0, 120);

  let table;
  try {
    if (b64) {
      const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ''), 'base64');
      if (!buf.length) throw new Error('الملف فاضي.');
      if (buf.length > ROSTER_MAX_BYTES) throw new Error('الملف أكبر من ٨ ميجا — قسّمه أو صدّره CSV.');
      table = S.readTable(buf, filename);
    } else if (pasted.trim()) {
      table = S.readTable(Buffer.from(pasted, 'utf8'), 'paste.csv');
    } else {
      return rosterFeedback(req, res, lectureId, { notice: 'اختار ملف الكشف أو الصق الصفوف الأول.' });
    }
  } catch (err) {
    return rosterFeedback(req, res, lectureId, { notice: 'تعذّر قراءة الملف: ' + err.message });
  }

  const extracted = S.extractRoster(table);
  if (extracted.rows.length > ROSTER_MAX_ROWS) {
    return rosterFeedback(req, res, lectureId, { notice: `الكشف فيه ${extracted.rows.length} صف — الحد ${ROSTER_MAX_ROWS}. قسّمه على ملفات.` });
  }
  if (!extracted.rows.length) {
    return rosterFeedback(req, res, lectureId, { summary: { added: 0, updated: 0, unchanged: 0, errors: extracted.errors } });
  }

  const summary = S.importRoster(extracted.rows, req.user, { fileName: filename, lectureId });
  summary.errors = extracted.errors.concat(summary.errors);
  summary.duplicates = extracted.duplicates;
  rosterFeedback(req, res, lectureId, { summary });
}

app.post('/affairs/roster/import', studentAdmin, demoRefuseBulk, ...bigBody, (req, res) => {
  const lectureId = req.body.lecture_id ? Number(req.body.lecture_id) : null;
  if (lectureId && !ATT.getLecture(lectureId)) return renderAffairs(req, res, { notice: 'المادة غير موجودة.' });
  doRosterImport(req, res, lectureId);
});

app.get('/affairs/roster/sample.csv', studentAdmin, (req, res) => {
  const rows = [
    ['الاسم', 'الفرقة', 'الرقم الجامعي', 'الرقم القومي'],
    ['مريم أحمد عبد الله', 'الفرقة الثانية — أ', '20231001', '30501010112345'],
    ['محمد إبراهيم سيد', 'الفرقة الثانية — أ', '20231002', '30501010112352'],
    ['سارة مصطفى كامل', 'الفرقة الثانية — ب', '20231003', '30501010112369']
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="roster-sample.csv"');
  res.send(csvRows(rows));
});

/* =======================================================================
   شئون الطلاب: مشاهدة الحضور والغياب (قراءة فقط — مفيش أي مسار كتابة هنا)
   ======================================================================= */
function csvSend(res, filename, rows) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', attachName(filename));
  res.send(csvRows(rows));
}

app.get('/affairs/attendance', studentAdmin, (req, res) => {
  const filters = {
    lecture: req.query.lecture ? Number(req.query.lecture) : '',
    status: ['open', 'closed'].includes(String(req.query.status)) ? String(req.query.status) : '',
    q: String(req.query.q || '').trim().slice(0, 60)
  };
  const sessions = ATT.sessionsOverview(filters);
  res.send(VAff.affairsSessionsPage({
    user: req.user, sessions, filters, lectures: ATT.lectureList(),
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

app.get('/affairs/attendance/export.csv', studentAdmin, (req, res) => {
  csvSend(res, 'attendance-sessions.csv', ATT.sessionsCsvRows(ATT.sessionsOverview({ limit: 2000 })));
});

app.get('/affairs/attendance/:id/export.csv', studentAdmin, (req, res) => {
  const detail = ATT.sessionDetail(req.params.id);
  if (!detail) return res.redirect('/affairs/attendance?notice=' + encodeURIComponent('الجلسة غير موجودة.'));
  csvSend(res, `attendance-${detail.session.id}.csv`, ATT.sessionCsvRows(detail));
});

app.get('/affairs/attendance/:id', studentAdmin, (req, res) => {
  const detail = ATT.sessionDetail(req.params.id);
  if (!detail) return res.redirect('/affairs/attendance?notice=' + encodeURIComponent('الجلسة غير موجودة.'));
  res.send(VAff.affairsSessionPage({
    user: req.user, detail,
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

/* ---------- كشوف المواد ---------- */
app.get('/affairs/rosters', studentAdmin, (req, res) => {
  res.send(VAff.affairsRostersPage({
    user: req.user,
    lectures: ATT.lectureList({ demoOnly: demoScoped(req) }),
    conflicts: S.listConflicts({ limit: 50 }),
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

app.get('/affairs/roster/:lectureId/export.csv', studentAdmin, (req, res) => {
  if (demoRefuseReal(req, res, isDemoLecture(req.params.lectureId), 'الحساب التجريبي مش بيصدّر كشوف حقيقية.')) return;
  const lecture = ATT.getLecture(req.params.lectureId);
  if (!lecture) return res.redirect('/affairs/rosters');
  const rows = [['الرقم الجامعي', 'الاسم', 'المجموعة', 'الحالة', 'اسم الطالب في الكشف']];
  S.courseRoster(lecture.id).forEach((r) => rows.push([
    r.id, r.name, r.group_label || '', S.statusText(r.status), r.roster_name || ''
  ]));
  csvSend(res, `roster-${lecture.code}.csv`, rows);
});

app.post('/affairs/roster/:lectureId/add', studentAdmin, demoRefuseBulk, (req, res) => {
  const lecture = ATT.getLecture(req.params.lectureId);
  if (!lecture) return res.redirect('/affairs/rosters?e=' + encodeURIComponent('المادة غير موجودة.'));
  const sid = String(req.body.student_id || '').trim();
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(sid);
  if (!student) {
    return res.redirect('/affairs/roster/' + lecture.id + '?notice=' + encodeURIComponent('مفيش طالب بالرقم الجامعي ده.'));
  }
  const exists = db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(lecture.id, student.id);
  if (!exists) {
    db.prepare('INSERT INTO enrollments (lecture_id, student_id, group_name, roster_name, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run(lecture.id, student.id, student.group_name || null, student.name, nowIso(), nowIso());
    A.log(db, req.user, 'roster.add_one', lecture.code + ':' + student.id);
  }
  res.redirect('/affairs/roster/' + lecture.id + '?notice=' + encodeURIComponent(
    exists ? 'الطالب في الكشف بالفعل.' : `اتضاف ${student.name} للكشف.`));
});

app.post('/affairs/roster/:lectureId/:studentId/remove', studentAdmin, demoRefuseBulk, (req, res) => {
  const lecture = ATT.getLecture(req.params.lectureId);
  if (!lecture) return res.redirect('/affairs/rosters?e=' + encodeURIComponent('المادة غير موجودة.'));
  const n = db.prepare('DELETE FROM enrollments WHERE lecture_id = ? AND student_id = ?')
    .run(lecture.id, String(req.params.studentId)).changes;
  if (n) A.log(db, req.user, 'roster.remove_one', lecture.code + ':' + req.params.studentId);
  res.redirect('/affairs/roster/' + lecture.id + '?notice=' + encodeURIComponent(n ? 'اتشال من الكشف.' : 'الطالب مش في الكشف.'));
});

app.get('/affairs/roster/:lectureId', studentAdmin, (req, res) => {
  const lecture = ATT.getLecture(req.params.lectureId);
  if (!lecture) return res.redirect('/affairs/rosters');
  res.send(VAff.affairsRosterPage({
    user: req.user, lecture, roster: S.courseRoster(lecture.id), summary: null,
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

app.post('/affairs/roster/:lectureId/import', studentAdmin, demoRefuseBulk, ...bigBody, (req, res) => {
  const lectureId = Number(req.params.lectureId);
  if (!ATT.getLecture(lectureId)) return res.redirect('/affairs/rosters');
  doRosterImport(req, res, lectureId);
});

app.post('/affairs/conflicts/:id/resolve', studentAdmin, demoRefuseBulk, (req, res) => {
  S.resolveConflict(req.params.id, req.user);
  res.redirect('/affairs/rosters?notice=' + encodeURIComponent('تم تعليم الفرق كمراجَع.'));
});

/* ---------- إنذارات الغياب ---------- */
function warningsRedirect(lectureId, params) {
  const q = new URLSearchParams();
  if (lectureId) q.set('lecture', String(lectureId));
  Object.entries(params).forEach(([k, v]) => { if (v != null && v !== '') q.set(k, String(v)); });
  return '/affairs/warnings' + (q.toString() ? '?' + q.toString() : '');
}

app.get('/affairs/warnings', studentAdmin, (req, res) => {
  const lectureFilter = req.query.lecture ? Number(req.query.lecture) : null;
  res.send(VAff.affairsWarningsPage({
    user: req.user,
    report: ATT.regulationReport({ lecture: lectureFilter, demoOnly: demoScoped(req) }),
    autoWarnings: AUTO.list({ lectureId: lectureFilter, limit: 200 }),
    lectureFilter,
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null,
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.get('/affairs/warnings/export.csv', studentAdmin, (req, res) => {
  const rep = ATT.regulationReport({ lecture: req.query.lecture ? Number(req.query.lecture) : null, demoOnly: demoScoped(req) });
  csvSend(res, 'absence-warnings.csv', ATT.regulationCsvRows(rep));
});

/* محرك واحد للإنذارات: النِسب من اللائحة (auto-warnings) — مفيش عدّاد غياب تاني */
app.post('/affairs/warnings/:lectureId/issue-all', studentAdmin, (req, res) => {
  if (demoScoped(req) && !isDemoLecture(req.params.lectureId)) {
    return demoDenied(req, res, 'الحساب التجريبي مش بيصدر خطابات على مواد حقيقية.');
  }
  const out = AUTO.run(req.params.lectureId, req.user);
  if (!out || out.ok === false) {
    return res.redirect(warningsRedirect(req.params.lectureId, { e: (out && out.error) || 'تعذّر إصدار الخطابات.' }));
  }
  const n = (out.created || []).length;
  res.redirect(warningsRedirect(req.params.lectureId, {
    notice: n ? `اتصدر ${n} خطاب إنذار/حرمان بالقواعد الجديدة.` : 'مفيش حد مستحق جديد — الخطابات بتتصدر تلقائيًا أول ما النسبة تعدّي الحد.'
  }));
});

app.post('/affairs/warnings/:lectureId/:studentId/issue', studentAdmin, (req, res) => {
  if (demoScoped(req) && !isDemoLecture(req.params.lectureId)) {
    return demoDenied(req, res, 'الحساب التجريبي مش بيصدر خطابات على مواد حقيقية.');
  }
  const out = AUTO.run(req.params.lectureId, req.user);
  if (!out || out.ok === false) {
    return res.redirect(warningsRedirect(req.params.lectureId, { e: (out && out.error) || 'تعذّر إصدار الخطاب.' }));
  }
  res.redirect(warningsRedirect(req.params.lectureId, {
    notice: (out.created || []).length ? 'اتصدر الخطاب المستحق على المادة.' : 'الطالب مش فوق الحد، أو الخطاب اتصدر قبل كده.'
  }));
});

app.get('/affairs/:id/edit', studentAdmin, (req, res) => {
  if (demoRefuseReal(req, res, isDemoStudent(req.params.id), 'الحساب التجريبي بيشوف الطلبة التجريبيين بس.')) return;
  const student = reloadStudent(req.params.id);
  if (!student) return res.redirect('/affairs?notice=' + encodeURIComponent('الطالب غير موجود.'));
  res.send(VAdmin.studentEditPage({ user: req.user, student, error: null }));
});

app.post('/affairs/:id/edit', studentAdmin, demoGuardStudent('id'), (req, res) => {
  const result = S.updateStudent(req.params.id, {
    name: req.body.name, group: req.body.group, mobile: req.body.mobile, email: req.body.email,
    national_id: req.body.national_id
  }, req.user);
  if (!result.ok) {
    const student = reloadStudent(req.params.id);
    if (!student) return res.redirect('/affairs');
    return res.status(400).send(VAdmin.studentEditPage({ user: req.user, student, error: result.error }));
  }
  res.redirect('/affairs?notice=' + encodeURIComponent(`تم تحديث بيانات ${result.student.name}.`));
});

app.post('/affairs/locks/:id/release', studentAdmin, demoRefuseBulk, (req, res) => {
  S.releaseLock(Number(req.params.id), req.user);
  res.redirect('/affairs?notice=' + encodeURIComponent('تم تحرير قفل الجهاز.'));
});

app.post('/affairs/locks/release-all', studentAdmin, demoRefuseBulk, (req, res) => {
  const n = S.releaseAllLocks(req.user);
  res.redirect('/affairs?notice=' + encodeURIComponent(`تم تحرير ${n} قفل جهاز.`));
});

app.get('/affairs/export.csv', studentAdmin, (req, res) => {
  const students = db.prepare(`SELECT s.*, (SELECT COUNT(*) FROM attendance a WHERE a.student_id = s.id) AS attended
    FROM students s ORDER BY s.status, s.group_name, s.name`).all();
  const rows = [[
    'الرقم الجامعي', 'الاسم', 'الفرقة/المستوى', 'الموبايل', 'البريد الإلكتروني',
    'الحالة', 'الرقم القومي', 'تاريخ التسجيل', 'مرات الحضور'
  ]];
  students.forEach((s) => rows.push([
    s.id, s.name, s.group_name || '', s.mobile || '', s.email || '',
    S.statusText(s.status), S.maskNationalId(s),
    s.created_at || '', s.attended
  ]));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="students-accounts.csv"');
  res.send(csvRows(rows));
});

/* =======================================================================
   المدير: الحسابات، سجل التدقيق، الحسابات التجريبية
   ======================================================================= */
const adminOnly = requireRole('admin');

/* ---------- مساعد المساعدة (محلي بالكامل: قاعدة معرفة + مطابقة، بدون أي شبكة) ---------- */
app.post('/help/ask', (req, res) => {
  const role = req.user ? req.user.role : (req.student ? 'student' : null);
  if (!role) return res.status(401).json({ ok: false, text: 'سجّل الدخول الأول.' });
  const q = String((req.body && req.body.q) || '').slice(0, 300);
  const out = HELP.answer(role, q);
  try {
    if (!out.ok) HELP.record(db, role, q, null);
  } catch (e) { console.error('help log failed', e && e.message); }
  res.json(out);
});

app.get('/admin/help', adminOnly, (req, res) => {
  res.send(V.layout({
    title: 'أسئلة المساعدة',
    user: req.user,
    active: 'admin',
    body: VHelp.helpAdminPage({ rows: HELP.unanswered(db, 200) })
  }));
});
const asArray = (v) => [].concat(v == null ? [] : v).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean);

function demoView() {
  const demo = D.listDemoAccounts();
  return {
    total: demo.users.length + demo.students.length,
    rows: [
      ...demo.users.map((u) => ({ kind: 'user', id: u.id, name: u.name, label: V.roleLabel(u.role), username: u.username })),
      ...demo.students.map((s) => ({ kind: 'student', id: s.id, name: s.name, label: 'طالب', username: s.id }))
    ]
  };
}

app.get('/admin', adminOnly, (req, res) => {
  const openSession = db.prepare(`SELECT s.*, l.code AS lecture_code FROM sessions s
    LEFT JOIN lectures l ON l.id = s.lecture_id WHERE s.status = 'open' ORDER BY s.opened_at DESC LIMIT 1`).get();
  if (openSession) openSession.present = sessionTotals(openSession.id).present;

  const totalStudents = db.prepare('SELECT COUNT(*) n FROM students WHERE active = 1').get().n;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayRows = db.prepare('SELECT s.id FROM sessions s WHERE s.opened_at >= ?').all(today.toISOString());
  let todayPresent = 0, todayTotal = 0;
  todayRows.forEach((r) => { const t = sessionTotals(r.id); todayPresent += t.present; todayTotal += t.total; });

  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const weekSessions = db.prepare('SELECT COUNT(*) n FROM sessions WHERE opened_at >= ?').get(weekAgo).n;
  const flags = db.prepare(`SELECT COUNT(*) n FROM attendance a JOIN sessions s ON s.id = a.session_id
    WHERE a.flag IS NOT NULL AND s.opened_at >= ?`).get(weekAgo).n;

  const recent = db.prepare(`SELECT s.*, l.code AS lecture_code,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS present
    FROM sessions s LEFT JOIN lectures l ON l.id = s.lecture_id ORDER BY s.opened_at DESC LIMIT 6`).all();
  const lectures = db.prepare('SELECT * FROM lectures ORDER BY code').all();

  res.send(V.dashboardPage({
    user: req.user,
    stats: {
      students: totalStudents, todayPresent, todayPct: todayTotal ? Math.round((todayPresent / todayTotal) * 100) : 0,
      weekSessions, flags
    },
    review: S.counts(),
    staff: U.countByRole(),
    demo: demoView(),
    openSession, sessions: recent, lectures
  }));
});

app.get('/admin/users', adminOnly, (req, res) => {
  res.send(VStaff.adminUsersPage({
    user: req.user,
    staff: U.listStaff(),
    counts: U.countByRole(),
    flash: req.query.created ? U.takeOnce(req.query.created) : null,
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/users', adminOnly, (req, res) => {
  const result = U.createStaff({
    name: req.body.name, username: req.body.username, role: req.body.role,
    password: req.body.password, email: req.body.email,
    department: req.body.department, deptLevel: req.body.dept_level
  }, req.user);
  if (!result.ok) return res.redirect('/admin/users?e=' + encodeURIComponent(result.error));
  const key = U.putOnce({
    username: result.user.username, password: result.password,
    name: result.user.name, role: result.user.role
  });
  res.redirect('/admin/users?created=' + encodeURIComponent(key));
});

app.post('/admin/users/:id/reset-password', adminOnly, (req, res) => {
  const result = U.resetPassword(Number(req.params.id), req.user);
  if (!result.ok) return res.redirect('/admin/users?e=' + encodeURIComponent(result.error));
  const key = U.putOnce({
    username: result.user.username, password: result.password,
    name: result.user.name, role: result.user.role
  });
  res.redirect('/admin/users?created=' + encodeURIComponent(key));
});

app.post('/admin/users/:id/activate', adminOnly, (req, res) => {
  const result = U.setActive(Number(req.params.id), true, req.user);
  res.redirect('/admin/users?' + (result.ok ? 'notice=' + encodeURIComponent('تم تفعيل الحساب.') : 'e=' + encodeURIComponent(result.error)));
});

app.post('/admin/users/:id/deactivate', adminOnly, (req, res) => {
  const result = U.setActive(Number(req.params.id), false, req.user);
  res.redirect('/admin/users?' + (result.ok ? 'notice=' + encodeURIComponent('تم إيقاف الحساب.') : 'e=' + encodeURIComponent(result.error)));
});

app.post('/admin/users/:id/delete', adminOnly, (req, res) => {
  const result = U.deleteStaff(Number(req.params.id), req.user);
  res.redirect('/admin/users?' + (result.ok ? 'notice=' + encodeURIComponent('تم حذف الحساب وجلساته.') : 'e=' + encodeURIComponent(result.error)));
});

app.get('/admin/audit', adminOnly, (req, res) => {
  const rows = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 200').all();
  res.send(VStaff.auditPage({ user: req.user, rows }));
});

app.post('/admin/demo/user/:id', adminOnly, (req, res) => {
  const user = U.byId(Number(req.params.id));
  if (!user || !user.is_demo) return res.redirect('/admin?notice=' + encodeURIComponent('الحساب مش تجريبي.'));
  const result = U.deleteStaff(user.id, req.user);
  res.redirect('/admin?' + (result.ok ? 'notice=' + encodeURIComponent('تم حذف الحساب التجريبي.') : 'e=' + encodeURIComponent(result.error)));
});

app.post('/admin/demo/student/:id', adminOnly, (req, res) => {
  const result = D.deleteDemoStudent(req.params.id, req.user);
  res.redirect('/admin?' + (result.ok ? 'notice=' + encodeURIComponent('تم حذف حساب الطالب التجريبي.') : 'e=' + encodeURIComponent(result.error)));
});

app.post('/admin/demo/delete-all', adminOnly, (req, res) => {
  const n = D.deleteAllDemo(req.user);
  res.redirect('/admin?notice=' + encodeURIComponent(`تم حذف ${n.users} حساب موظف و${n.students} حساب طالب تجريبي.`));
});

/* =======================================================================
   v6 — إحصائيات الكلية، النسخ الاحتياطي، استيراد جدول الترم، الملخص الأسبوعي
   ======================================================================= */

/* ---------- إحصائيات: المدير كل حاجة، المحاضر مواده، شئون الطلاب الأرقام المجمّعة ---------- */
app.get('/stats', requireRole(...U.ROLES), (req, res) => {
  const data = STATS.overview({ role: req.user.role, userId: req.user.id, demoOnly: demoScoped(req) });
  res.send(VO.statsPage({ user: req.user, data }));
});

/* ---------- النظام: النسخ الاحتياطي + حالة الإيميل ---------- */
function systemView(req, res, extra = {}) {
  res.send(VO.systemPage({
    user: req.user,
    backup: B.status(),
    backups: B.list(),
    email: N.emailStats(),
    weekly: config.weekly,
    thresholds: REG.collegeThresholds(),
    demo: DEMOSEED.counts(),
    outbox: {
      pending: db.prepare("SELECT COUNT(*) n FROM outbox WHERE status = 'pending'").get().n,
      rows: db.prepare("SELECT o.*, s.name AS student_name FROM outbox o LEFT JOIN students s ON s.id = o.student_id WHERE o.status = 'pending' ORDER BY o.id DESC LIMIT 20").all()
    },
    notice: extra.notice || (req.query.notice ? String(req.query.notice).slice(0, 200) : null),
    error: extra.error || (req.query.e ? String(req.query.e).slice(0, 200) : null)
  }));
}

app.get('/admin/system', adminOnly, (req, res) => systemView(req, res));

app.post('/admin/settings/thresholds', adminOnly, (req, res) => {
  const out = REG.setThresholds({ warn1: req.body.warn1, warn2: req.body.warn2, deprive: req.body.deprive }, req.user);
  res.redirect('/admin/system?' + (out.ok
    ? 'notice=' + encodeURIComponent('تم حفظ العتبات: ' + out.warn1 + '% / ' + out.warn2 + '% / ' + out.deprive + '%')
    : 'e=' + encodeURIComponent(out.error)));
});


app.post('/admin/system/backups/now', adminOnly, (req, res) => {
  try {
    const row = B.createBackup({ kind: 'manual', actor: req.user, note: 'نسخة يدوية من لوحة المدير' });
    return res.redirect('/admin/system?notice=' + encodeURIComponent(
      `تم إنشاء نسخة (${row.tables} جدول، ${row.rows} صف) — ${row.file_name}`));
  } catch (err) {
    console.error('[نسخ احتياطي] فشل:', err);
    return res.redirect('/admin/system?e=' + encodeURIComponent('تعذّر إنشاء النسخة: ' + err.message));
  }
});

app.get('/admin/system/backups/:id/download', adminOnly, (req, res) => {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'النسخة غير موجودة.' }));
  const file = B.filePath(row);
  const isJson = String(row.format) === 'json';
  const name = isJson ? path.basename(String(row.file_name)) : path.basename(String(row.file_name)) + '.json';
  A.log(db, req.user, 'backup.download', row.file_name);
  if (fs.existsSync(file)) {
    res.setHeader('Content-Type', isJson ? 'application/json; charset=utf-8' : 'application/octet-stream');
    res.setHeader('Content-Disposition', attachName(path.basename(row.file_name)));
    res.setHeader('Cache-Control', 'no-store');
    return res.send(fs.readFileSync(file));
  }
  /* الملف اتمسح مع إعادة النشر — بننزّل النسخة المحفوظة جوّه القاعدة */
  const stored = B.storedPayload(row.id);
  if (!stored) {
    return res.status(410).send(V.errorPage({ user: req.user, code: 410, message: 'ملف النسخة مش موجود على القرص، ومفيش نسخة محفوظة في القاعدة.' }));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', attachName(name));
  res.setHeader('Cache-Control', 'no-store');
  res.send(stored);
});

app.post('/admin/system/backups/:id/restore', adminOnly, (req, res) => {
  const result = B.restore(Number(req.params.id), req.user);
  if (!result.ok) return res.redirect('/admin/system?e=' + encodeURIComponent(result.error));
  /* لو النسخة القديمة مفيهاش حساب المدير الحالي، الجلسة بتبقى بلا صاحب — بنطلبه يدخل تاني */
  const still = db.prepare('SELECT id FROM users WHERE id = ? AND role = ?').get(req.user.id, req.user.role);
  if (!still) {
    clearSession(res);
    return res.redirect('/login?restored=1');
  }
  res.redirect('/admin/system?notice=' + encodeURIComponent(
    `تم الاسترجاع: ${result.applied.tables} جدول و${result.applied.rows} صف. نسخة أمان الوضع السابق محفوظة في القائمة.`));
});

app.post('/admin/system/backups/:id/delete', adminOnly, (req, res) => {
  const result = B.remove(Number(req.params.id), req.user);
  res.redirect('/admin/system?' + (result.ok
    ? 'notice=' + encodeURIComponent('تم حذف النسخة.')
    : 'e=' + encodeURIComponent(result.error)));
});

app.post('/admin/system/weekly', adminOnly, (req, res, next) => {
  if (!N.emailEnabled()) {
    return res.redirect('/admin/system?e=' + encodeURIComponent(
      'الإيميل مقفول (NOTIFY_EMAIL=0). اضبط SMTP في متغيّرات البيئة وشغّل NOTIFY_EMAIL=1 الأول.'));
  }
  /* ممكن تحدد أسبوعًا معيّن (YYYY-MM-DD) لو عايز تبعت ملخص أسبوع فات */
  const weekStart = String(req.body.week_start || '').trim();
  const week = /^\d{4}-\d{2}-\d{2}$/.test(weekStart)
    ? { start: weekStart, end: new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 864e5).toISOString().slice(0, 10) }
    : null;
  N.sendWeeklySummaries({ force: true, week })
    .then((out) => {
      res.redirect('/admin/system?notice=' + encodeURIComponent(
        `الملخص الأسبوعي (${out.label}): اتبعت ${out.sent}، فشل ${out.failed}، اتخطى ${out.skipped + out.empty}.`));
    })
    .catch(next);
});

/* ---------- استيراد جدول الترم ---------- */
app.get('/admin/timetable/import', adminOnly, (req, res) => {
  res.send(VO.timetableImportPage({
    user: req.user,
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/timetable/import', adminOnly, ...bigBody, (req, res) => {
  const filename = String(req.body.filename || 'timetable.csv').slice(0, 120);
  const createDoctors = /^(1|true|yes|on)$/i.test(String(req.body.create_doctors || ''));
  let buffer = null;
  let label = filename;

  if (req.body.filebase64) {
    try {
      buffer = Buffer.from(String(req.body.filebase64), 'base64');
    } catch (err) {
      return res.redirect('/admin/timetable/import?e=' + encodeURIComponent('تعذّر قراءة الملف المرسل.'));
    }
  } else if (String(req.body.csv || '').trim()) {
    buffer = Buffer.from(String(req.body.csv), 'utf8');
    label = 'paste.csv';
  }
  if (!buffer || !buffer.length) {
    return res.redirect('/admin/timetable/import?e=' + encodeURIComponent('اختار ملف الجدول أو الصق الصفوف الأول.'));
  }

  let result;
  try {
    result = TI.importFile(buffer, label, req.user, { createDoctors });
  } catch (err) {
    console.error('[استيراد جدول] فشل:', err);
    return res.redirect('/admin/timetable/import?e=' + encodeURIComponent('تعذّر قراءة الملف: ' + err.message));
  }
  res.send(VO.timetableImportPage({ user: req.user, result }));
});

/* =======================================================================
   v6.1 — إدارة المواد: تعديل البيانات + إسناد أكتر من دكتور (مدير + شئون طلاب)
   ======================================================================= */
const courseAdmin = requireRole('admin', 'affairs');

function courseFlash(req, extra = {}) {
  return {
    notice: extra.notice || (req.query.notice ? String(req.query.notice).slice(0, 200) : null),
    error: extra.error || (req.query.e ? String(req.query.e).slice(0, 200) : null)
  };
}

app.get('/courses', oversightView, (req, res) => {
  res.send(VC.coursesPage({
    user: req.user,
    rows: C.list(),
    ...courseFlash(req)
  }));
});

function renderCourse(req, res, extra = {}) {
  const lecture = C.getLecture(req.params.id);
  if (!lecture) {
    return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
  }
  const roster = db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n;
  res.send(VC.courseEditPage({
    user: req.user,
    lecture: { ...lecture, roster_count: roster },
    teachers: C.teachersOf(lecture.id),
    faculty: U.listFaculty(),
    ...courseFlash(req, extra)
  }));
}

app.get('/courses/:id', courseAdmin, (req, res) => {
  if (demoRefuseReal(req, res, isDemoLecture(req.params.id), 'الحساب التجريبي بيفتح مواد تجريبية بس.')) return;
  renderCourse(req, res);
});

app.post('/courses/:id', courseAdmin, (req, res) => {
  const result = C.update(req.params.id, {
    code: req.body.code, name: req.body.name, level: req.body.level, department: req.body.department,
    planned_theory: req.body.planned_theory, planned_practical: req.body.planned_practical,
    planned_clinical: req.body.planned_clinical, clinical_required_hours: req.body.clinical_required_hours
  }, req.user);
  if (!result.ok) return res.redirect('/courses/' + Number(req.params.id) + '?e=' + encodeURIComponent(result.error));
  res.redirect('/courses/' + Number(req.params.id) + '?notice=' + encodeURIComponent(
    result.changed ? 'تم حفظ بيانات المادة: ' + result.changes.join(' · ') : 'مفيش تغيير في البيانات.'));
});

app.post('/courses/:id/thresholds', courseAdmin, (req, res) => {
  const out = REG.setCourseThresholds(req.params.id, { warn1: req.body.warn1, warn2: req.body.warn2, deprive: req.body.deprive }, req.user);
  res.redirect('/courses/' + Number(req.params.id) + '?' + (out.ok
    ? 'notice=' + encodeURIComponent('تم حفظ عتبات المادة.')
    : 'e=' + encodeURIComponent(out.error)));
});

app.post('/courses/:id/teachers', courseAdmin, (req, res) => {
  const result = C.addTeacher(req.params.id, req.body.user_id, { primary: !!req.body.primary }, req.user);
  if (!result.ok) return res.redirect('/courses/' + Number(req.params.id) + '?e=' + encodeURIComponent(result.error));
  res.redirect('/courses/' + Number(req.params.id) + '?notice=' + encodeURIComponent(
    `اتسند ${result.user.name} للمادة${result.primary ? ' كدكتور أساسي' : ''}.`));
});

app.post('/courses/:id/teachers/:userId/remove', courseAdmin, (req, res) => {
  const result = C.removeTeacher(req.params.id, req.params.userId, req.user);
  if (!result.ok) return res.redirect('/courses/' + Number(req.params.id) + '?e=' + encodeURIComponent(result.error));
  res.redirect('/courses/' + Number(req.params.id) + '?notice=' + encodeURIComponent(
    `اتفصل ${result.user ? result.user.name : 'الدكتور'} عن المادة — ${result.sessionsAfter} جلسة لسه محفوظة زي ما هي.`));
});

app.post('/courses/:id/teachers/:userId/primary', courseAdmin, (req, res) => {
  const result = C.setPrimary(req.params.id, req.params.userId, req.user);
  if (!result.ok) return res.redirect('/courses/' + Number(req.params.id) + '?e=' + encodeURIComponent(result.error));
  res.redirect('/courses/' + Number(req.params.id) + '?notice=' + encodeURIComponent('اتغيّر الدكتور الأساسي للمادة.'));
});

/* =======================================================================
   المواد والجلسات (مدير + عضو هيئة تدريس)
   ======================================================================= */
const teaching = requireRole('admin', 'faculty', 'dept_coordinator');

/* =======================================================================
   v5 — تقارير الحضور، كشوف PDF، الجدول الأسبوعي
   ======================================================================= */
function sendPdf(res, buffer, filename) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', attachName(filename, true));
  res.setHeader('Cache-Control', 'no-store');
  res.send(buffer);
}

function lectureOwnerName(lecture) {
  if (!lecture || !lecture.owner_user_id) return null;
  const row = db.prepare('SELECT name FROM users WHERE id = ?').get(lecture.owner_user_id);
  return row ? row.name : null;
}

async function sendSessionSheet(res, sessionId) {
  const detail = ATT.sessionDetail(sessionId);
  if (!detail) return false;
  const buffer = await P.sessionSheet({
    session: detail.session,
    lecture: detail.lecture,
    owner: detail.owner ? detail.owner.name : null,
    present: detail.present,
    absent: detail.absent,
    outside: detail.outside,
    totals: detail.totals,
    roster: detail.roster
  });
  sendPdf(res, buffer, `attendance-${detail.session.id}.pdf`);
  return true;
}

async function sendCourseSheet(res, lectureId) {
  const report = ATT.courseReport(lectureId);
  if (!report) return false;
  const buffer = await P.courseSheet({
    lecture: report.lecture, report, owner: lectureOwnerName(report.lecture)
  });
  sendPdf(res, buffer, `course-${report.lecture.code || report.lecture.id}.pdf`);
  return true;
}

/* ---------- شئون الطلاب: تقارير كل المواد ---------- */
app.get('/affairs/reports', oversightView, (req, res) => {
  res.send(VR.reportsListPage({
    user: req.user, rows: ATT.courseReportList(), base: '/affairs/reports',
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

app.get('/affairs/reports/:id', studentAdmin, (req, res) => {
  const report = ATT.courseReport(req.params.id);
  if (!report) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
  res.send(VR.courseReportPage({ user: req.user, report, base: '/affairs/reports' }));
});

app.get('/affairs/reports/:id/export.csv', studentAdmin, (req, res) => {
  const report = ATT.courseReport(req.params.id);
  if (!report) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
  csvSend(res, `course-report-${report.lecture.code || report.lecture.id}.csv`, ATT.courseReportCsvRows(report));
});

app.get('/affairs/reports/:id/sheet.pdf', studentAdmin, (req, res, next) => {
  sendCourseSheet(res, req.params.id)
    .then((ok) => { if (!ok) res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' })); })
    .catch(next);
});

app.get('/affairs/attendance/:id/sheet.pdf', studentAdmin, (req, res, next) => {
  sendSessionSheet(res, req.params.id)
    .then((ok) => { if (!ok) res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الجلسة غير موجودة.' })); })
    .catch(next);
});

/* ---------- عضو هيئة التدريس: تقارير مواده ---------- */
const reportRoles = requireRole('admin', 'faculty');

function visibleLecture(req, res) {
  const lecture = ATT.getLecture(req.params.id);
  if (!lecture) {
    res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
    return null;
  }
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    forbidden(req, res, 'التقرير ده لمادة مش مسندة لحسابك.');
    return null;
  }
  return lecture;
}

app.get('/reports', reportRoles, (req, res) => {
  const mine = req.user.role === 'faculty' ? new Set(C.coursesOf(req.user.id).map(Number)) : null;
  const rows = ATT.courseReportList({ demoOnly: demoScoped(req) }).filter((r) => !mine || mine.has(Number(r.lecture.id)));
  res.send(VR.reportsListPage({ user: req.user, rows, base: '/reports' }));
});

app.get('/reports/:id', reportRoles, (req, res) => {
  if (demoRefuseReal(req, res, isDemoLecture(req.params.id))) return;
  const lecture = visibleLecture(req, res);
  if (!lecture) return;
  const report = ATT.courseReport(lecture.id);
  res.send(VR.courseReportPage({ user: req.user, report, base: '/reports' }));
});

app.get('/reports/:id/export.csv', reportRoles, (req, res) => {
  const lecture = visibleLecture(req, res);
  if (!lecture) return;
  csvSend(res, `course-report-${lecture.code || lecture.id}.csv`, ATT.courseReportCsvRows(ATT.courseReport(lecture.id)));
});

app.get('/reports/:id/sheet.pdf', reportRoles, (req, res, next) => {
  const lecture = visibleLecture(req, res);
  if (!lecture) return;
  sendCourseSheet(res, lecture.id).catch(next);
});

/* ---------- كشف حضور جلسة (المحاضر أو المدير) ---------- */
app.get('/session/:id/sheet.pdf', teaching, loadOwnSession, (req, res, next) => {
  sendSessionSheet(res, req.sessionRow.id).catch(next);
});

/* ---------- الجدول الأسبوعي ---------- */
app.get('/timetable', teaching, (req, res) => {
  const ownerId = req.user.role === 'faculty' ? req.user.id : null;
  res.send(VR.timetablePage({
    user: req.user,
    slots: TT.listSlots({ ownerId }),
    lectures: myLectures(req.user),
    base: '/timetable',
    today: TT.DAY_NAMES[TT.localNow().weekday],
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null,
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.post('/timetable', teaching, (req, res) => {
  const lecture = ATT.getLecture(req.body.lecture_id);
  if (!lecture) return res.redirect('/timetable?e=' + encodeURIComponent('المادة غير موجودة.'));
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    return res.redirect('/timetable?e=' + encodeURIComponent('الجدول ده لمادة مش مسندة لحسابك.'));
  }
  if (demoScoped(req) && !isDemoLecture(lecture.id)) {
    return res.redirect('/timetable?e=' + encodeURIComponent('الحساب التجريبي بيضيف مواعيد لمواد تجريبية بس.'));
  }
  const result = TT.addSlot({
    lectureId: lecture.id,
    dayOfWeek: req.body.day_of_week,
    startTime: req.body.start_time,
    endTime: req.body.end_time,
    hall: req.body.hall,
    kind: req.body.kind,
    hours: req.body.hours
  }, req.user);
  if (!result.ok) return res.redirect('/timetable?e=' + encodeURIComponent(result.error));
  res.redirect('/timetable?notice=' + encodeURIComponent('اتضاف الميعاد — الجلسة هتفتح لوحدها في ميعادها.'));
});

app.post('/timetable/:id/toggle', teaching, (req, res) => {
  const slot = TT.getSlot(req.params.id);
  const lecture = slot ? ATT.getLecture(slot.lecture_id) : null;
  if (!slot || !lecture) return res.redirect('/timetable?e=' + encodeURIComponent('الميعاد غير موجود.'));
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    return res.redirect('/timetable?e=' + encodeURIComponent('الجدول ده لمادة مش مسندة لحسابك.'));
  }
  TT.setActive(slot.id, !slot.active, req.user);
  res.redirect('/timetable?notice=' + encodeURIComponent(slot.active ? 'اتوقف الميعاد.' : 'اتفعّل الميعاد.'));
});

app.post('/timetable/:id/delete', teaching, (req, res) => {
  const slot = TT.getSlot(req.params.id);
  const lecture = slot ? ATT.getLecture(slot.lecture_id) : null;
  if (!slot || !lecture) return res.redirect('/timetable?e=' + encodeURIComponent('الميعاد غير موجود.'));
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    return res.redirect('/timetable?e=' + encodeURIComponent('الجدول ده لمادة مش مسندة لحسابك.'));
  }
  TT.removeSlot(slot.id, req.user);
  res.redirect('/timetable?notice=' + encodeURIComponent('اتحذف الميعاد.'));
});


function myLectures(user) {
  if (user.role === 'admin' || user.role === 'affairs') {
    return db.prepare(`SELECT l.*, u.name AS owner_name,
        (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id) AS sessions_count,
        (SELECT COUNT(*) FROM lecture_teachers t WHERE t.lecture_id = l.id) AS teachers_count
      FROM lectures l LEFT JOIN users u ON u.id = l.owner_user_id
      ${demoScoped({ user }) ? 'WHERE l.is_demo = 1' : ''} ORDER BY l.code`).all();
  }
  /* عضو هيئة التدريس: كل مادة مسند لها — أساسي أو مشارك */
  return db.prepare(`SELECT l.*, u.name AS owner_name,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id) AS sessions_count,
      (SELECT COUNT(*) FROM lecture_teachers t WHERE t.lecture_id = l.id) AS teachers_count
    FROM lectures l LEFT JOIN users u ON u.id = l.owner_user_id
    WHERE l.owner_user_id = ?
       OR EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = l.id AND t.user_id = ?)
    ORDER BY l.code`).all(user.id, user.id);
}

app.get('/lectures', teaching, (req, res) => {
  res.send(V.lecturesPage({
    user: req.user,
    lectures: myLectures(req.user),
    faculty: req.user.role === 'admin' ? U.listFaculty() : [],
    canManage: req.user.role === 'admin'
  }));
});

app.post('/lectures', adminOnly, (req, res) => {
  const code = String(req.body.code || '').trim().slice(0, 20);
  const name = String(req.body.name || '').trim().slice(0, 120);
  if (!code || !name) return res.redirect('/lectures');
  const owner = req.body.owner_user_id ? Number(req.body.owner_user_id) : null;
  const ownerUser = owner ? U.byId(owner) : null;
  const num = (v) => { const n = Number(String(v || '').trim()); return Number.isFinite(n) && n > 0 ? Math.min(400, Math.round(n)) : null; };
  const created = db.prepare(`INSERT INTO lectures (code, name, level, department, lecturer, owner_user_id,
      planned_theory, planned_practical, planned_clinical) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(code, name, String(req.body.level || '').trim().slice(0, 40) || null,
      String(req.body.department || '').trim().slice(0, 80) || null,
      ownerUser ? ownerUser.name : null, ownerUser && ownerUser.role === 'faculty' ? ownerUser.id : null,
      num(req.body.planned_theory), num(req.body.planned_practical), num(req.body.planned_clinical));
  if (ownerUser && ownerUser.role === 'faculty') C.attachOwner(created.lastInsertRowid, ownerUser.id, req.user);
  A.log(db, req.user, 'lecture.create', code);
  res.redirect('/lectures');
});

app.post('/lectures/:id/owner', adminOnly, (req, res) => {
  const lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(req.params.id));
  if (!lecture) return res.redirect('/lectures');
  const owner = req.body.owner_user_id ? U.byId(Number(req.body.owner_user_id)) : null;
  const ownerId = owner && owner.role === 'faculty' ? owner.id : null;
  db.prepare('UPDATE lectures SET owner_user_id = ?, lecturer = ? WHERE id = ?')
    .run(ownerId, ownerId ? owner.name : lecture.lecturer, lecture.id);
  if (ownerId) C.attachOwner(lecture.id, ownerId, req.user);
  else db.prepare('UPDATE lecture_teachers SET is_primary = 0 WHERE lecture_id = ?').run(lecture.id);
  A.log(db, req.user, 'lecture.owner', `${lecture.code} → ${ownerId ? owner.username : 'none'}`);
  res.redirect('/lectures');
});

app.get('/sessions', teaching, (req, res) => {
  const { lecture, q } = req.query;
  let sql = `SELECT s.*, l.code AS lecture_code, l.name AS lecture_name,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS present
    FROM sessions s LEFT JOIN lectures l ON l.id = s.lecture_id WHERE 1=1`;
  const params = [];
  if (req.user.role === 'faculty') {
    sql += ' AND (s.created_by = ? OR EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = s.lecture_id AND t.user_id = ?))';
    params.push(req.user.id, req.user.id);
  }
  if (demoScoped(req)) {
    sql += ' AND s.lecture_id IN (SELECT id FROM lectures WHERE is_demo = 1)';
  }
  if (lecture) { sql += ' AND s.lecture_id = ?'; params.push(lecture); }
  if (q) { sql += ' AND (s.title LIKE ? OR s.hall LIKE ?)'; params.push('%' + q + '%', '%' + q + '%'); }
  sql += ' ORDER BY s.opened_at DESC LIMIT 200';
  const sessions = db.prepare(sql).all(...params);
  sessions.forEach((s) => {
    const t = sessionTotals(s.id);
    s.total = t.total;
    s.present = t.present;
    s.absent = Math.max(0, t.total - t.present);
    s.roster = t.roster;
  });
  res.send(V.sessionsPage({ user: req.user, sessions, lectures: myLectures(req.user), filters: { lecture, q } }));
});

app.post('/sessions', teaching, (req, res) => {
  const lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(req.body.lecture_id);
  if (!lecture) return res.status(400).send(V.errorPage({ user: req.user, code: 400, message: 'المادة غير موجودة.' }));
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    return forbidden(req, res, 'المادة دي مش مسندة لحسابك — بتفتح جلسات لموادك أنت بس.');
  }
  if (demoScoped(req) && !isDemoLecture(lecture.id)) {
    return forbidden(req, res, 'الحساب التجريبي بيفتح جلسات على المواد التجريبية بس.');
  }
  if (demoScoped(req) && !isDemoLecture(lecture.id)) {
    return forbidden(req, res, 'الحساب التجريبي بيفتح جلسات على المواد التجريبية بس.');
  }
  const id = T.randomId(6);
  const settings = JSON.stringify({
    device: true, deviceLock: true, deviceLockMinutes: 30, gps: false,
    radius: Math.max(20, Number(req.body.radius) || 150), strictGps: false
  });
  const closeOpen = req.user.role === 'admin'
    ? db.prepare("UPDATE sessions SET status = 'closed', closed_at = ? WHERE status = 'open'")
    : db.prepare("UPDATE sessions SET status = 'closed', closed_at = ? WHERE status = 'open' AND created_by = ?");
  const insert = db.prepare(`INSERT INTO sessions
    (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label, opened_at, created_by, hours, kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const tx = db.transaction(() => {
    if (req.user.role === 'admin') closeOpen.run(nowIso()); else closeOpen.run(nowIso(), req.user.id);
    const hours = Math.min(12, Math.max(0.5, Number(req.body.hours) || 1));
    const kind = REG.KINDS.includes(String(req.body.kind)) ? String(req.body.kind) : 'نظري';
    /* إحداثيات القاعة: الجلسة بتاخد إحداثياتها هي، ولو مفيش بترجع لإحداثيات الكلية */
    const lat = Number.isFinite(Number(req.body.geo_lat)) && String(req.body.geo_lat || '').trim() !== ''
      ? Number(req.body.geo_lat) : config.hallLat;
    const lng = Number.isFinite(Number(req.body.geo_lng)) && String(req.body.geo_lng || '').trim() !== ''
      ? Number(req.body.geo_lng) : config.hallLng;
    const geoLabel = String(req.body.geo_label || '').trim().slice(0, 60) || 'القاعة';
    insert.run(id, lecture.id, String(req.body.title || 'محاضرة').trim(), String(req.body.hall || '').trim() || null,
      req.user.name, 'open', T.newSecret(), settings, lat, lng, geoLabel, nowIso(), req.user.id, hours, kind);
    A.log(db, req.user, 'session.open', id + ' ' + lecture.code);
  });
  tx();
  res.redirect('/session/' + id);
});

/**
 * نافذة تعديل الجلسة المقفولة: ٤٨ ساعة من القفل وبس، ولازم سبب متسجل.
 * الجلسة المفتوحة مفيش عليها قيد.
 */
const CLOSED_EDIT_HOURS = 48;
function closedEditWindow(session) {
  if (!session || session.status === 'open') return { ok: true, closed: false };
  const closedAt = session.closed_at ? new Date(session.closed_at).getTime() : NaN;
  if (!Number.isFinite(closedAt)) return { ok: true, closed: true };
  const hours = (Date.now() - closedAt) / 36e5;
  if (hours > CLOSED_EDIT_HOURS) {
    return {
      ok: false,
      closed: true,
      error: `الجلسة مقفولة من أكتر من ${CLOSED_EDIT_HOURS} ساعة — التعديل بقى مش متاح، راجع شئون الطلاب أو المدير.`
    };
  }
  return { ok: true, closed: true };
}

/** صلاحية الجلسة: المدير يشوف الكل، وعضو هيئة التدريس يشوف جلساته هو بس */
function canManageSession(user, session) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'faculty') return false;
  /* اللي فتح الجلسة، أو أي دكتور مسند لمادة الجلسة (مش الأساسي بس) */
  if (Number(session.created_by) === Number(user.id)) return true;
  return !!session.lecture_id && C.teaches(session.lecture_id, user.id);
}

function loadOwnSession(req, res, next) {
  const session = getSessionRow(req.params.id);
  if (!session) {
    if (isApi(req)) return res.status(404).json({ ok: false, error: 'الجلسة غير موجودة' });
    return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الجلسة غير موجودة.' }));
  }
  if (!canManageSession(req.user, session)) {
    return forbidden(req, res, 'الجلسة دي مش بتاعتك — كل عضو هيئة تدريس بيشوف جلساته هو بس.');
  }
  if (req.user && demoScoped(req) && !isDemoLecture(session.lecture_id)) {
    return forbidden(req, res, 'الجلسة دي على مادة حقيقية — الحساب التجريبي بيشتغل على المواد التجريبية بس.');
  }
  req.sessionRow = session;
  next();
}

app.get('/session/:id', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const lecture = session.lecture_id ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(session.lecture_id) : null;
  session.settings = settingsOf(session);
  res.send(VS.sessionPage({ user: req.user, session, lecture, totals: sessionTotals(session.id) }));
});

app.get('/session/:id/screen', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const lecture = session.lecture_id ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(session.lecture_id) : null;
  res.send(VS.screenPage({ session, lecture }));
});

/* ---------- تسجيل الحضور من جهاز المحاضر (kiosk) ---------- */
app.get('/session/:id/kiosk', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const lecture = session.lecture_id ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(session.lecture_id) : null;
  const roster = ATT.sessionRoster(session).students;
  const present = db.prepare('SELECT student_id FROM attendance WHERE session_id = ?').all(session.id).map((r) => r.student_id);
  res.send(VS.kioskPage({
    user: req.user, session, lecture, roster, present,
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/session/:id/kiosk', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const roster = ATT.sessionRoster(session).students.map((s2) => s2.id);
  const all = String(req.body.action || '') === 'all';
  const want = all ? new Set(roster) : new Set(asArray(req.body.students));
  const have = new Map(db.prepare('SELECT student_id, method FROM attendance WHERE session_id = ?').all(session.id)
    .map((r) => [r.student_id, r.method]));
  let added = 0;
  let removed = 0;
  const tx = db.transaction(() => {
    want.forEach((sid) => {
      if (have.has(sid) || !roster.includes(sid)) return;
      db.prepare(`INSERT INTO attendance (session_id, student_id, checked_at, method, device, ip, note)
        VALUES (?,?,?,?,?,?,?)`).run(session.id, sid, nowIso(), 'kiosk', null, clientIp(req), 'تسجيل من جهاز المحاضر ' + req.user.name);
      added++;
    });
    have.forEach((method, sid) => {
      if (want.has(sid) || method !== 'kiosk') return;
      db.prepare('DELETE FROM attendance WHERE session_id = ? AND student_id = ?').run(session.id, sid);
      removed++;
    });
    A.log(db, req.user, 'attendance.kiosk', `${session.id} +${added} -${removed}`);
  });
  tx();
  if (session.lecture_id) { try { AUTO.run(session.lecture_id, req.user); } catch (e) { console.error('[إنذار آلي]', e.message); } }
  res.redirect('/session/' + session.id + '/kiosk?notice=' + encodeURIComponent(`اتسجل ${added} واتشال ${removed}.`));
});

app.get('/session/:id/export.csv', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const lecture = session.lecture_id ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(session.lecture_id) : null;
  const students = db.prepare('SELECT * FROM students ORDER BY group_name, name').all();
  const att = db.prepare('SELECT * FROM attendance WHERE session_id = ?').all(session.id);
  const byId = new Map(att.map((a) => [a.student_id, a]));
  const rows = [
    ['الجلسة', session.title],
    ['المادة', lecture ? lecture.code + ' — ' + lecture.name : ''],
    ['القاعة', session.hall || ''],
    ['التاريخ', new Date(session.opened_at).toISOString()],
    [],
    ['الرقم الجامعي', 'الاسم', 'الفرقة/المجموعة', 'الحالة', 'وقت التسجيل', 'الطريقة', 'الجهاز', 'المسافة (م)', 'ملاحظة']
  ];
  students.forEach((st) => {
    const a = byId.get(st.id);
    rows.push([st.id, st.name, st.group_name || '', a ? 'حاضر' : 'غائب',
      a ? new Date(a.checked_at).toISOString() : '', a ? (a.method === 'qr' ? 'QR' : 'يدوي') : '',
      a ? a.device || '' : '', a && a.distance != null ? a.distance : '',
      a ? (a.flag === 'device' ? 'جهاز مكرر' : a.flag === 'far' ? 'خارج النطاق' : '') : '']);
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="attendance-${session.id}.csv"`);
  res.send(csvRows(rows));
});

app.get('/sessions/export.csv', teaching, (req, res) => {
  const own = req.user.role === 'faculty';
  const rows = [['الجلسة', 'المادة', 'القاعة', 'التاريخ', 'الحاضرون', 'الغائبون', 'الإجمالي']];
  db.prepare(`SELECT s.*, l.code AS lecture_code, l.name AS lecture_name,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS present
    FROM sessions s LEFT JOIN lectures l ON l.id = s.lecture_id
    ${own ? 'WHERE s.created_by = ?' : ''} ORDER BY s.opened_at DESC`).all(...(own ? [req.user.id] : []))
    .forEach((s) => {
      const t = sessionTotals(s.id);
      rows.push([s.title, s.lecture_code || '', s.hall || '', new Date(s.opened_at).toISOString(),
        t.present, Math.max(0, t.total - t.present), t.total]);
    });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sessions.csv"');
  res.send(csvRows(rows));
});

/* ---------- session API (نفس حدود الملكية) ---------- */
app.get('/api/session/:id/qr', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  if (session.status !== 'open') return res.json({ status: 'closed' });
  const win = T.currentWindow();
  const token = T.signToken(session, win);
  res.json({
    status: 'open', token, window: win,
    code: T.numericCode(session, win),
    url: publicUrl(req, token),
    expires_in: T.WINDOW_MS - (Date.now() % T.WINDOW_MS)
  });
});

app.get('/api/session/:id/live', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const records = db.prepare(`SELECT a.student_id, a.checked_at, a.method, a.flag, a.distance, a.device, s.name, s.group_name
    FROM attendance a JOIN students s ON s.id = a.student_id WHERE a.session_id = ? ORDER BY a.checked_at DESC`).all(session.id);
  const roster = ATT.sessionRoster(session);
  const presentIds = new Set(records.map((r) => r.student_id));
  const absent = roster.students.filter((s) => !presentIds.has(s.id));
  const total = roster.students.length;
  res.json({ status: session.status, totals: sessionTotals(session.id), records, absent, total, roster: roster.enrolled });
});

app.post('/api/session/:id/settings', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const current = settingsOf(session);
  const body = req.body || {};
  const next = {
    device: body.device !== undefined ? !!body.device : current.device,
    deviceLock: body.deviceLock !== undefined ? !!body.deviceLock : current.deviceLock,
    deviceLockMinutes: body.deviceLockMinutes !== undefined
      ? Math.min(240, Math.max(5, Number(body.deviceLockMinutes) || current.deviceLockMinutes))
      : current.deviceLockMinutes,
    gps: body.gps !== undefined ? !!body.gps : current.gps,
    radius: body.radius !== undefined ? Math.max(20, Number(body.radius) || current.radius) : current.radius,
    strictGps: body.strictGps !== undefined ? !!body.strictGps : current.strictGps
  };
  db.prepare('UPDATE sessions SET settings = ? WHERE id = ?').run(JSON.stringify(next), session.id);
  A.log(db, req.user, 'session.settings', session.id);
  res.json({ ok: true, settings: next });
});

app.post('/api/session/:id/close', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  db.prepare("UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(nowIso(), session.id);
  A.log(db, req.user, 'session.close', session.id);
  /* الجلسة اتقفلت = الغياب بقى نهائي، فبنحدّث إشعارات الطلاب والإنذارات التلقائية */
  const warnings = session.lecture_id ? N.syncWarnings(session.lecture_id) : { created: 0 };
  if (session.lecture_id) { try { AUTO.run(session.lecture_id, req.user); } catch (e) { console.error('[إنذار آلي]', e.message); } }
  N.sendPendingEmails().catch(() => {});
  res.json({ ok: true, warnings });
});

app.post('/api/session/:id/mark', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const window = closedEditWindow(session);
  if (!window.ok) return res.status(409).json({ ok: false, reason: 'closed_window', error: window.error });
  const reason = String((req.body && req.body.reason) || '').trim().slice(0, 200);
  if (window.closed && !reason) return res.status(400).json({ ok: false, reason: 'reason_required', error: 'الجلسة مقفولة — لازم تكتب سبب التعديل.' });
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(req.body.studentId || ''));
  if (!student) return res.status(404).json({ error: 'الطالب غير موجود' });
  const exists = db.prepare('SELECT id FROM attendance WHERE session_id = ? AND student_id = ?').get(session.id, student.id);
  if (exists) return res.status(409).json({ error: 'الطالب مسجّل بالفعل' });
  db.prepare(`INSERT INTO attendance (session_id, student_id, checked_at, method, device, ip, note)
    VALUES (?,?,?,?,?,?,?)`).run(session.id, student.id, nowIso(), 'manual', null, clientIp(req),
    'تسجيل يدوي بواسطة ' + req.user.name + (reason ? ' — ' + reason : ''));
  A.log(db, req.user, 'attendance.manual', session.id + ':' + student.id + (reason ? ' — ' + reason : ''));
  if (session.lecture_id) { try { AUTO.run(session.lecture_id, req.user); } catch (e) { console.error('[إنذار آلي]', e.message); } }
  res.json({ ok: true, totals: sessionTotals(session.id) });
});

app.delete('/api/session/:id/mark/:sid', teaching, loadOwnSession, (req, res) => {
  const session = req.sessionRow;
  const reason = String((req.body && req.body.reason) || req.query.reason || '').trim().slice(0, 200);
  const window = closedEditWindow(session);
  if (!window.ok) return res.status(409).json({ ok: false, reason: 'closed_window', error: window.error });
  if (!reason) return res.status(400).json({ ok: false, reason: 'reason_required', error: 'لازم تكتب سبب الإلغاء.' });
  const row = db.prepare('SELECT * FROM attendance WHERE session_id = ? AND student_id = ?').get(session.id, req.params.sid);
  if (!row) return res.status(404).json({ ok: false, error: 'مفيش تسجيل حضور للطالب ده في الجلسة.' });
  const tx = db.transaction(() => {
    db.prepare(`INSERT INTO attendance_voids (session_id, student_id, checked_at, method, device, ip, note, voided_at, void_reason, voided_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(row.session_id, row.student_id, row.checked_at, row.method, row.device, row.ip,
      row.note, nowIso(), reason, req.user ? req.user.username : null);
    db.prepare('DELETE FROM attendance WHERE id = ?').run(row.id);
    A.log(db, req.user, 'attendance.void', `${session.id}:${req.params.sid} — ${reason}`);
  });
  tx();
  if (session.lecture_id) { try { AUTO.run(session.lecture_id, req.user); } catch (e) { console.error('[إنذار آلي]', e.message); } }
  res.json({ ok: true, voided: true, reason, totals: sessionTotals(session.id) });
});

/* =======================================================================
   لوحة عضو هيئة التدريس
   ======================================================================= */
app.get('/faculty', requireRole('admin', 'faculty'), (req, res) => {
  const lectures = myLectures(req.user);
  const openSession = db.prepare(`SELECT s.*, l.code AS lecture_code FROM sessions s
    LEFT JOIN lectures l ON l.id = s.lecture_id
    WHERE s.status = 'open' AND s.created_by = ? ORDER BY s.opened_at DESC LIMIT 1`).get(req.user.id);
  if (openSession) openSession.present = sessionTotals(openSession.id).present;

  const recent = db.prepare(`SELECT s.*, l.code AS lecture_code,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS present
    FROM sessions s LEFT JOIN lectures l ON l.id = s.lecture_id
    WHERE s.created_by = ? ORDER BY s.opened_at DESC LIMIT 6`).all(req.user.id);

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayRows = db.prepare('SELECT id FROM sessions WHERE created_by = ? AND opened_at >= ?')
    .all(req.user.id, today.toISOString());
  let todayPresent = 0, todayTotal = 0;
  todayRows.forEach((r) => { const t = sessionTotals(r.id); todayPresent += t.present; todayTotal += t.total; });

  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const weekSessions = db.prepare('SELECT COUNT(*) n FROM sessions WHERE created_by = ? AND opened_at >= ?')
    .get(req.user.id, weekAgo).n;
  const flags = db.prepare(`SELECT COUNT(*) n FROM attendance a JOIN sessions s ON s.id = a.session_id
    WHERE s.created_by = ? AND a.flag IS NOT NULL AND s.opened_at >= ?`).get(req.user.id, weekAgo).n;

  /* افتراضي نوع/ساعات الجلسة من سجل المادة نفسها (متوسط ساعات النوع) */
  const planDefaults = {};
  lectures.forEach((l) => {
    const per = {};
    db.prepare('SELECT kind, AVG(hours) AS h, COUNT(*) AS n FROM sessions WHERE lecture_id = ? GROUP BY kind').all(l.id)
      .forEach((r) => { per[String(r.kind || 'نظري')] = Math.round((Number(r.h) || 1) * 2) / 2; });
    planDefaults[l.id] = per;
  });

  res.send(VStaff.facultyHomePage({
    user: req.user, lectures, openSession, sessions: recent, planDefaults,
    stats: {
      lectures: lectures.length, todayPresent,
      todayPct: todayTotal ? Math.round((todayPresent / todayTotal) * 100) : 0,
      weekSessions, flags
    },
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

/* =======================================================================
   تسجيل الحضور للطالب (يحتاج حسابًا مفعّلًا)
   ======================================================================= */
app.get('/c/:token', (req, res) => {
  res.send(VS.checkinPage({ token: req.params.token, student: req.student || null }));
});

app.post('/api/handshake', (req, res) => {
  if (!req.student) {
    return res.status(401).json({ ok: false, reason: 'login', error: 'سجّل الدخول بحسابك الجامعي الأول، وبعدها ارجع للكود.' });
  }
  const student = reloadStudent(req.student.id);
  if (student.status !== 'active') {
    return res.status(403).json({ ok: false, reason: student.status, error: S.statusHint(student.status) });
  }

  const { token, device } = req.body || {};
  const check = T.verifyToken(token, getSessionRow);
  if (!check.ok) {
    const messages = {
      expired: 'انتهت صلاحية الكود (أقدم من ٣٠ ثانية). امسح الكود الظاهر الآن على الشاشة.',
      bad: 'تعذّر التحقق من الكود. تأكد أنك مسحت الكود من شاشة المحاضرة.',
      malformed: 'الرابط لا يحتوي على كود حضور صالح.',
      closed: 'انتهت جلسة الحضور هذه.',
      nosession: 'الجلسة غير موجودة.',
      future: 'ساعة الجهاز غير مضبوطة، اطلب من المحاضر كودًا جديدًا.'
    };
    return res.status(400).json({ ok: false, reason: check.reason, error: messages[check.reason] || 'كود غير صالح' });
  }

  const session = check.session;
  const settings = settingsOf(session);
  if (settings.deviceLock) {
    const key = deviceKey(req.deviceId, (req.body && req.body.fp) || '');
    const lock = S.activeLock(key, clientIp(req), student.id);
    if (lock) {
      return res.status(403).json({
        ok: false, reason: 'device_lock',
        error: 'هذا الجهاز سجّل حضور طالب بالفعل — جرّب من جهازك.',
        retry_at: lock.expires_at
      });
    }
  }

  const ticket = T.issueTicket(config.appSecret, { sid: session.id, st: student.id, device: device || null, fp: (req.body && req.body.fp) || null });
  res.json({ ok: true, ticket, student: { id: student.id, name: student.name }, session: openSessionPayload(req, session) });
});

app.post('/api/checkin', (req, res) => {
  const { ticket, lat, lng, device } = req.body || {};
  /* الإحداثيات أرقام بس، ولو جت قيمة مش رقم بنرفض بدل ما نخزّن NaN */
  const latNum = lat === undefined || lat === null || lat === '' ? null : Number(lat);
  const lngNum = lng === undefined || lng === null || lng === '' ? null : Number(lng);
  if ((latNum !== null && (!Number.isFinite(latNum) || Math.abs(latNum) > 90))
      || (lngNum !== null && (!Number.isFinite(lngNum) || Math.abs(lngNum) > 180))) {
    return res.status(400).json({ ok: false, error: 'إحداثيات الموقع غير صحيحة.' });
  }
  if (!req.student) return res.status(401).json({ ok: false, reason: 'login', error: 'سجّل الدخول الأول.' });
  const data = T.readTicket(config.appSecret, ticket);
  if (!data) return res.status(400).json({ ok: false, error: 'انتهت مهلة التسجيل. امسح الكود من جديد.' });
  if (data.st !== req.student.id) return res.status(403).json({ ok: false, error: 'التذكرة مش بتاعت حسابك.' });

  const session = getSessionRow(data.sid);
  if (!session) return res.status(404).json({ ok: false, error: 'الجلسة غير موجودة.' });
  if (session.status !== 'open') return res.status(409).json({ ok: false, error: 'انتهت الجلسة، تعذّر تسجيل الحضور.' });

  const student = reloadStudent(req.student.id);
  if (!student) return res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
  if (student.status !== 'active') {
    return res.status(403).json({ ok: false, reason: student.status, error: S.statusHint(student.status) });
  }

  const settings = settingsOf(session);
  const dKey = deviceKey(req.deviceId, data.fp || (req.body && req.body.fp) || '');
  if (settings.deviceLock) {
    const lock = S.activeLock(dKey, clientIp(req), student.id);
    if (lock) {
      return res.status(403).json({
        ok: false, reason: 'device_lock',
        error: 'هذا الجهاز سجّل حضور طالب بالفعل — جرّب من جهازك.',
        retry_at: lock.expires_at
      });
    }
  }

  const existing = db.prepare('SELECT * FROM attendance WHERE session_id = ? AND student_id = ?').get(session.id, student.id);
  if (existing) {
    const at = new Date(existing.checked_at).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit', timeZone: config.tz });
    return res.status(409).json({ ok: false, error: `حضورك مسجّل بالفعل في المحاضرة دي الساعة ${at}.` });
  }

  let flag = null, distance = null;
  if (settings.gps) {
    const hasGeo = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && lat !== null && lng !== null;
    if (!hasGeo) {
      if (settings.strictGps) return res.status(422).json({ ok: false, error: 'تعذّر الحصول على موقعك، والمحاضرة تشترط التحقق من الموقع.' });
      flag = 'far';
    } else {
      const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
      const dLat = toRad(lat - session.geo_lat), dLng = toRad(lng - session.geo_lng);
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(session.geo_lat)) * Math.cos(toRad(lat)) * Math.sin(dLng / 2) ** 2;
      distance = Math.round(2 * R * Math.asin(Math.sqrt(h)));
      if (distance > settings.radius) {
        if (settings.strictGps) return res.status(422).json({ ok: false, error: `أنت خارج نطاق المحاضرة (${distance} متر). اطلب من المحاضر تسجيلك يدويًا.` });
        flag = 'far';
      }
    }
  }
  if (settings.device && device) {
    const clash = db.prepare(`SELECT a.student_id FROM attendance a WHERE a.session_id = ? AND a.device = ? AND a.student_id <> ? LIMIT 1`)
      .get(session.id, device, student.id);
    if (clash) flag = 'device';
  }

  /* ربط الجهاز: كل حساب طالب بيتربط بأول جهاز يسجّل منه */
  const bound = String(student.bound_device || '').trim();
  if (!bound) {
    db.prepare('UPDATE students SET bound_device = ? WHERE id = ?').run(dKey, student.id);
  } else if (bound !== dKey) {
    return res.status(403).json({
      ok: false, reason: 'device_bound',
      error: 'الحساب مربوط بجهاز تاني — سجّل من نفس الموبايل اللي سجلت منه أول مرة، أو اطلب من شئون الطلاب فكّ الربط.'
    });
  }

  db.prepare(`INSERT INTO attendance (session_id, student_id, checked_at, method, device, ip, lat, lng, distance, flag)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(session.id, student.id, nowIso(), 'qr', device || null, clientIp(req),
    lat ?? null, lng ?? null, distance, flag);

  const totals = sessionTotals(session.id);
  const row = db.prepare('SELECT checked_at FROM attendance WHERE session_id = ? AND student_id = ?').get(session.id, student.id);

  if (session.lecture_id) { try { AUTO.run(session.lecture_id, null); } catch (e) { console.error('[إنذار آلي]', e.message); } }

  if (settings.deviceLock) {
    S.setDeviceLock({
      deviceKey: dKey,
      ip: clientIp(req),
      studentId: student.id,
      sessionId: session.id,
      minutes: settings.deviceLockMinutes || 30
    });
  }

  res.json({ ok: true, name: student.name, studentId: student.id, at: row.checked_at, seq: totals.present, total: totals.total, flag, distance });
});

app.get('/favicon.ico', (req, res) => res.status(204).end());

/** فحص صحة بسيط على النت: مفيش أي تفاصيل عن القاعدة أو الأرقام */
app.get('/healthz', (req, res) => {
  res.json({ ok: true });
});

/** جاهزية النشر على أكتر من نسخة: معرّف النسخة + الأقفال المشتركة (بدون أي بيانات حساسة) */
app.get('/healthz/ready', (req, res) => {
  let locks = [];
  try { locks = Locks.status(db); } catch (e) { locks = []; }
  res.json({
    ok: true,
    instance: Locks.INSTANCE_ID,
    backend: db.kind || 'sqlite',
    scheduler: locks.map((l) => ({ name: l.name, held: l.held, mine: l.mine })),
    now: new Date().toISOString()
  });
});

/** تفاصيل التشخيص: للمدير بعد الدخول، أو في التطوير/الاختبار بس */
app.get('/healthz/detail', (req, res) => {
  const devLike = !config.isProd;
  if (!devLike && !(req.user && req.user.role === 'admin')) return res.status(404).json({ ok: false });
  res.json({
    ok: true,
    db: DB_PATH,
    backend: dbBackend,
    notifyEmail: config.notifyEmail,
    weeklyEmail: config.weekly.enabled && N.emailEnabled(),
    backups: db.prepare('SELECT COUNT(*) n FROM backups').get().n,
    mail: config.mail.mode,
    nationalId: config.nationalIdMode,
    students: S.counts(),
    staff: U.countByRole(),
    demo: D.demoCount()
  });
});

/* =======================================================================
   v7: الأعذار · سجل التغييرات · الحرمان · كشوف Excel · استيراد الموظفين
   ======================================================================= */
const EX = require('./src/excuses');
const XP = require('./src/exports');
const SI = require('./src/staff-import');
const V7 = require('./src/views-v7');
const CLIN = require('./src/clinical');
const VCL = require('./src/views-clinical');
const DOC = require('./src/doctors');
const VD = require('./src/views-doctors');
const DEPT = require('./src/dept');
const VDept = require('./src/views-dept');
const SETUP = require('./src/setup-links');
const AUTO = require('./src/auto-warnings');
const DEMOSEED = require('./src/demo-seed');
const VSetup = require('./src/views-setup');
const LETTERS = require('./src/letters');
const PDF = require('./src/pdf');

function xlsx(res, out) {
  if (!out) return res.status(404).send(V.errorPage({ user: null, code: 404, message: 'مفيش بيانات للكشف ده.' }));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(out.file);
}

/* ---------- أعذار الغياب (شئون الطلاب) ---------- */
app.get('/affairs/excuses', studentAdmin, (req, res) => {
  const status = String(req.query.status || 'pending');
  const demoIds = demoScoped(req)
    ? new Set(db.prepare('SELECT id FROM students WHERE is_demo = 1').all().map((r) => String(r.id)))
    : null;
  const excuseRows = EX.list({ status, limit: 300 }).filter((r) => !demoIds || demoIds.has(String(r.student_id)));
  res.send(V7.affairsExcusesPage({
    user: req.user,
    rows: excuseRows,
    counts: EX.counts(),
    filters: { status },
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.get('/affairs/excuses/:id/image', studentAdmin, (req, res) => {
  const img = EX.image(Number(req.params.id));
  if (!img) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'مفيش صورة للعذر ده.' }));
  res.setHeader('Content-Type', img.mime);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.send(img.buffer);
});

app.post('/affairs/excuses/:id/review', studentAdmin, (req, res) => {
  const out = EX.review(Number(req.params.id), String(req.body.decision || ''), req.user, req.body.note);
  if (out.ok) {
    const row = out.row;
    /* العذر بيغيّر نسبة الغياب، فلازم إشعار للطالب + إعادة حساب الإنذارات على المادة */
    try {
      const approved = row.status === 'approved';
      db.prepare(`INSERT INTO notifications (student_id, lecture_id, kind, title, body, link, created_at, email_status)
        VALUES (?,?,?,?,?,?,?, 'in-app')
        ON CONFLICT (student_id, lecture_id, kind) DO UPDATE SET
          title = excluded.title, body = excluded.body, created_at = excluded.created_at, read_at = NULL`)
        .run(row.student_id, row.lecture_id || null, 'excuse_' + row.status,
          approved ? 'تم قبول عذرك' : 'تم رفض عذرك',
          approved ? 'العذر اتحسب في نسبة الغياب.' : 'العذر اترفض — الغياب اتحسب في النسبة.',
          '/me', nowIso());
    } catch (e) { console.error('[عذر] إشعار:', e.message); }
    if (row.lecture_id) { try { AUTO.run(row.lecture_id, req.user); } catch (e) { console.error('[إنذار آلي]', e.message); } }
  }
  res.redirect('/affairs/excuses?' + (out.ok
    ? 'notice=' + encodeURIComponent('تم تحديث حالة العذر، واتحسبت النسبة من جديد.')
    : 'e=' + encodeURIComponent(out.error)));
});

/* ---------- سجل التغييرات ---------- */
app.get('/affairs/audit', studentAdmin, (req, res) => {
  const filters = {
    action: String(req.query.action || '').slice(0, 60),
    actor: String(req.query.actor || '').slice(0, 60),
    q: String(req.query.q || '').slice(0, 80),
    from: String(req.query.from || '').slice(0, 10),
    to: String(req.query.to || '').slice(0, 10)
  };
  const where = [];
  const params = [];
  if (filters.action) { where.push('action = ?'); params.push(filters.action); }
  if (filters.actor) { where.push('actor = ?'); params.push(filters.actor); }
  if (filters.q) { where.push('detail LIKE ?'); params.push('%' + filters.q + '%'); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.from)) { where.push('at >= ?'); params.push(filters.from + 'T00:00:00'); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) { where.push('at <= ?'); params.push(filters.to + 'T23:59:59'); }
  const rows = db.prepare(`SELECT * FROM audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY id DESC LIMIT 300`).all(...params);
  const actions = db.prepare('SELECT DISTINCT action FROM audit ORDER BY action').all().map((r) => r.action);
  res.send(V7.affairsAuditPage({ user: req.user, rows, filters, actions }));
});

/* ---------- الحرمان والإنذارات ---------- */
app.get('/affairs/deprived', oversightView, (req, res) => {
  const t = REG.thresholds();
  const reports = ATT.lectureList().map((l) => {
    if (!l.roster_count) return { lecture: l, skipped: true };
    const rep = ATT.courseReport(l.id);
    return rep || { lecture: l, skipped: true };
  });
  res.send(V7.affairsDeprivedPage({ user: req.user, reports, filters: t }));
});

/* ---------- كشوف Excel ---------- */
app.get('/courses/:id/export.xlsx', courseAdmin, (req, res) => {
  if (demoRefuseReal(req, res, isDemoLecture(req.params.id), 'الحساب التجريبي بيصدّر مواد تجريبية بس.')) return;
  A.log(db, req.user, 'export.attendance_xlsx', String(req.params.id));
  xlsx(res, XP.attendanceSheet(Number(req.params.id)));
});

app.get('/affairs/level/:level/export.xlsx', studentAdmin, (req, res) => {
  A.log(db, req.user, 'export.level_xlsx', String(req.params.level));
  xlsx(res, XP.levelSheet(String(req.params.level), { demoOnly: demoScoped(req) }));
});

app.get('/affairs/students/:id/absences.xlsx', studentAdmin, (req, res) => {
  if (demoRefuseReal(req, res, isDemoStudent(req.params.id), 'الحساب التجريبي بيصدّر طلبة تجريبيين بس.')) return;
  A.log(db, req.user, 'export.student_xlsx', String(req.params.id));
  xlsx(res, XP.studentSheet(String(req.params.id)));
});

/* ---------- نقل طالب بين الفرق ---------- */
app.post('/affairs/students/:id/level', studentAdmin, (req, res) => {
  const level = REG.levelNum(req.body.level);
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(req.params.id));
  if (!student) return res.redirect('/affairs?e=' + encodeURIComponent('الطالب غير موجود.'));
  if (!level) return res.redirect('/affairs/' + encodeURIComponent(student.id) + '/edit?e=' + encodeURIComponent('اختار الفرقة.'));
  db.prepare('UPDATE students SET level = ? WHERE id = ?').run(level, student.id);
  A.log(db, req.user, 'student.level', `${student.id} → ${level}`);
  res.redirect('/affairs/' + encodeURIComponent(student.id) + '/edit?notice=' + encodeURIComponent('تم نقل الطالب إلى ' + REG.levelLabel(level) + '.'));
});

/* ---------- استيراد حسابات الدكاترة وشئون الطلاب ---------- */
app.get('/admin/staff/import', adminOnly, (req, res) => {
  res.send(V7.staffImportPage({
    user: req.user,
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/staff/import', adminOnly, ...bigBody, (req, res) => {
  const payload = { text: req.body.text, base64: req.body.filebase64, filename: req.body.filename };
  if (!String(payload.text || '').trim() && !String(payload.base64 || '').trim()) {
    return res.redirect('/admin/staff/import?e=' + encodeURIComponent('ارفع ملف أو الصق الصفوف الأول.'));
  }
  if (String(req.body.mode || 'preview') === 'commit') {
    const out = SI.commit(payload, req.user);
    if (!out.ok) return res.redirect('/admin/staff/import?e=' + encodeURIComponent(out.error));
    return res.send(V7.staffImportPage({ user: req.user, result: out }));
  }
  const pre = SI.preview(payload);
  if (!pre.ok) return res.redirect('/admin/staff/import?e=' + encodeURIComponent(pre.error));
  res.send(V7.staffImportPage({ user: req.user, preview: pre }));
});

/* ---------- الطالب: أعذاري ---------- */
app.get('/me/excuses', requireStudent, (req, res) => {
  const inbox = N.forStudent(req.student.id, { limit: 1 });
  res.send(V7.studentExcusesPage({
    student: req.student,
    absences: EX.absencesFor(req.student.id),
    excuses: EX.list({ status: 'all', studentId: req.student.id }),
    unread: inbox.unread,
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/me/excuses', requireStudent, ...bigBody, (req, res) => {
  const out = EX.submit({
    studentId: req.student.id,
    sessionId: req.body.session_id,
    reason: req.body.reason,
    imageBase64: req.body.image_base64,
    imageMime: req.body.image_mime
  });
  if (!out.ok) return res.redirect('/me/excuses?e=' + encodeURIComponent(out.error));
  res.redirect('/me/excuses?notice=' + encodeURIComponent('تم إرسال العذر — شئون الطلاب هتراجعه.'));
});

/* ---------- إدارة الدكاترة (شئون الطلاب) ---------- */
app.get('/admin/doctors', requireRole('admin', 'affairs'), (req, res) => {
  const q = req.query.q ? String(req.query.q).slice(0, 80) : '';
  const state = req.query.state === 'active' ? 'active' : '';
  res.send(VD.doctorsPage({
    user: req.user,
    rows: DOC.list({ q, includeInactive: state !== 'active' }),
    filters: { q, state },
    canEdit: req.user.role === 'admin',
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.get('/admin/doctors/new', adminOnly, (req, res) => {
  res.send(VD.doctorFormPage({
    user: req.user,
    lectures: C.list({}),
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/doctors', adminOnly, (req, res) => {
  const out = DOC.create({
    name: req.body.name, username: req.body.username, title: req.body.title,
    department: req.body.department, nationalId: req.body.nationalId,
    email: req.body.email, phone: req.body.phone, courses: asArray(req.body.courses)
  }, req.user);
  if (!out.ok) return res.redirect('/admin/doctors/new?e=' + encodeURIComponent(out.error));
  res.send(VD.doctorFormPage({
    user: req.user,
    doctor: { ...out.user, courses: out.assigned || [] },
    lectures: C.list({}),
    password: out.password,
    notice: 'تم إنشاء حساب الدكتور.'
  }));
});

app.get('/admin/doctors/:id', adminOnly, (req, res) => {
  const doctor = DOC.byId(req.params.id);
  if (!doctor) return res.redirect('/admin/doctors?e=' + encodeURIComponent('الدكتور غير موجود.'));
  res.send(VD.doctorFormPage({
    user: req.user,
    doctor: { ...doctor, courses: DOC.coursesOf(doctor.id) },
    lectures: C.list({}),
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/doctors/:id', adminOnly, (req, res) => {
  const out = DOC.update(req.params.id, {
    name: req.body.name, title: req.body.title, department: req.body.department,
    nationalId: req.body.nationalId, email: req.body.email, phone: req.body.phone,
    courses: asArray(req.body.courses)
  }, req.user);
  if (!out.ok) return res.redirect('/admin/doctors/' + encodeURIComponent(req.params.id) + '?e=' + encodeURIComponent(out.error));
  res.redirect('/admin/doctors/' + out.user.id + '?notice=' + encodeURIComponent('تم حفظ التعديلات.'));
});

app.post('/admin/doctors/:id/active', adminOnly, (req, res) => {
  const active = String(req.body.active || '') === '1';
  const out = DOC.setActive(req.params.id, active, req.user);
  res.redirect('/admin/doctors?' + (out.ok
    ? 'notice=' + encodeURIComponent(active ? 'تم تفعيل الحساب.' : 'تم إيقاف الحساب — تاريخه وجلساته زي ما هي.')
    : 'e=' + encodeURIComponent(out.error)));
});

/* ---------- كشف المحرومين PDF لمادة ---------- */
app.get('/courses/:id/deprived.pdf', teaching, (req, res, next) => {
  if (demoRefuseReal(req, res, isDemoLecture(req.params.id), 'الحساب التجريبي بيصدّر مواد تجريبية بس.')) return;
  const lecture = C.getLecture(req.params.id);
  if (!lecture) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
  if (!DEPT.canReadLecture(req.user, lecture)) {
    return forbidden(req, res, 'المادة دي مش من مواد قسمك.');
  }
  const rep = ATT.courseReport(lecture.id);
  const teachers = C.teachersOf(lecture.id).map((t) => t.name).join(' / ');
  PDF.deprivedSheet({ lecture, report: rep, owner: teachers })
    .then((buf) => {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="deprived-${encodeURIComponent(lecture.code)}.pdf"`);
      res.send(buf);
    })
    .catch(next);
});

/* ---------- خطابات الإنذار والحرمان ---------- */
/* =======================================================================
   التدريب الإكلينيكي: ورديات + توقيع المشرف + ساعات الطالب
   ======================================================================= */
const clinicalRoles = requireRole('admin', 'faculty', 'dept_coordinator', 'affairs', 'affairs_manager', 'dean', 'vice_dean');

app.get('/clinical', clinicalRoles, (req, res) => {
  const onlyMine = req.user.role === 'faculty';
  const shifts = CLIN.listShifts({ createdBy: onlyMine ? req.user.id : null });
  res.send(VCL.shiftsPage({
    user: req.user, shifts,
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null,
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.get('/clinical/new', clinicalRoles, (req, res) => {
  res.send(VCL.newShiftPage({
    user: req.user, lectures: myLectures(req.user),
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.post('/clinical', clinicalRoles, (req, res) => {
  const lecture = ATT.getLecture(req.body.lecture_id);
  if (!lecture) return res.redirect('/clinical/new?e=' + encodeURIComponent('المادة غير موجودة.'));
  if (req.user.role === 'faculty' && !C.teaches(lecture.id, req.user.id)) {
    return res.redirect('/clinical/new?e=' + encodeURIComponent('المادة دي مش مسندة لحسابك.'));
  }
  if (demoScoped(req) && !isDemoLecture(lecture.id)) {
    return demoDenied(req, res, 'الحساب التجريبي بيعمل ورديات على مواد تجريبية بس.');
  }
  const out = CLIN.createShift({
    lectureId: lecture.id,
    shiftDate: req.body.shift_date,
    startTime: req.body.start_time,
    endTime: req.body.end_time,
    hours: req.body.hours,
    hospital: req.body.hospital,
    ward: req.body.ward,
    supervisorName: req.body.supervisor_name,
    groupName: req.body.group_name
  }, req.user);
  if (!out.ok) return res.redirect('/clinical/new?e=' + encodeURIComponent(out.error));
  res.redirect('/clinical/' + out.id + '?notice=' + encodeURIComponent('الوردية اتفتحت — سجّل الحضور ووقّع في آخرها.'));
});

app.get('/clinical/:id', clinicalRoles, (req, res) => {
  const shift = CLIN.getShift(req.params.id);
  if (!shift) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الوردية غير موجودة.' }));
  if (demoScoped(req) && !isDemoLecture(shift.lecture_id)) {
    return demoDenied(req, res, 'الحساب التجريبي بيشتغل على الورديات التجريبية بس.');
  }
  res.send(VCL.shiftPage({
    user: req.user, shift, roster: CLIN.shiftRoster(shift),
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null,
    error: req.query.e ? String(req.query.e).slice(0, 160) : null
  }));
});

app.post('/clinical/:id/attendance', clinicalRoles, (req, res) => {
  const shift = CLIN.getShift(req.params.id);
  if (!shift) return res.redirect('/clinical?e=' + encodeURIComponent('الوردية غير موجودة.'));
  if (demoScoped(req) && !isDemoLecture(shift.lecture_id)) {
    return demoDenied(req, res, 'الحساب التجريبي بيشتغل على الورديات التجريبية بس.');
  }
  const students = Array.isArray(req.body.students) ? req.body.students : (req.body.students ? [req.body.students] : []);
  const saved = CLIN.saveAttendance(shift.id, students, req.user);
  if (!saved.ok) return res.redirect('/clinical/' + shift.id + '?e=' + encodeURIComponent(saved.error));
  if (String(req.body.action || '') === 'sign') {
    const out = CLIN.signOff(shift.id, req.user, req.body.supervisor_name);
    if (!out.ok) return res.redirect('/clinical/' + shift.id + '?e=' + encodeURIComponent(out.error));
    return res.redirect('/clinical/' + shift.id + '?notice=' + encodeURIComponent(
      `اتوقّعت الوردية — ${saved.present} طالب حاضر من ${saved.total}، والساعات اتحسبت.`));
  }
  res.redirect('/clinical/' + shift.id + '?notice=' + encodeURIComponent(`اتحفظ الحضور: ${saved.present} من ${saved.total}.`));
});

/* تقرير الأقسام والساعات لكل طالب */
app.get('/affairs/clinical', oversightView, (req, res) => {
  const lectures = ATT.lectureList({ demoOnly: demoScoped(req) });
  const lectureId = req.query.lecture ? Number(req.query.lecture) : (lectures[0] ? lectures[0].id : null);
  const lecture = lectureId ? ATT.getLecture(lectureId) : null;
  res.send(VCL.clinicalReportPage({
    user: req.user,
    lecture,
    studentRep: lecture ? CLIN.studentReport(lecture.id) : null,
    wardRep: lecture ? CLIN.wardReport(lecture.id) : null,
    lectures
  }));
});

app.get('/affairs/letters', oversightView, (req, res) => {
  const demoIds = demoScoped(req)
    ? new Set(db.prepare('SELECT id FROM students WHERE is_demo = 1').all().map((r) => String(r.id)))
    : null;
  res.send(V7.affairsLettersPage({
    user: req.user,
    rows: LETTERS.list({ kind: req.query.kind || null, studentId: req.query.student || null })
      .filter((r) => !demoIds || demoIds.has(String(r.student_id))),
    letterPrefill: String(req.query.student || ''),
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

/** تفاصيل المقرر والغياب اللي بتتطبع في الخطاب (ولو المادة اتحددت) */
function letterDetails(letter) {
  if (!letter || !letter.lecture_id) return null;
  try {
    const rep = ATT.courseReport(letter.lecture_id);
    if (!rep) return null;
    const me = rep.students.find((s) => s.id === String(letter.student_id));
    if (!me) return { course: rep.lecture.code + ' — ' + rep.lecture.name, absences: null, counted: null, pct: null };
    return {
      course: rep.lecture.code + ' — ' + rep.lecture.name,
      absences: me.absent, counted: me.counted, pct: me.absencePct
    };
  } catch (e) { return null; }
}

app.post('/affairs/students/:id/letter', studentAdmin, (req, res, next) => {
  if (demoRefuseReal(req, res, isDemoStudent(req.params.id), 'الحساب التجريبي مش بيصدر خطابات لطلبة حقيقيين.')) return;
  const guardian = String(req.body.guardian || '').trim().slice(0, 80) || null;
  const out = LETTERS.issue({
    studentId: req.params.id,
    kind: req.body.kind === 'deprive' ? 'deprive' : 'warn',
    note: req.body.note,
    lectureId: req.body.lecture_id || null,
    guardian
  }, req.user);
  if (!out.ok) return res.redirect('/affairs/letters?e=' + encodeURIComponent(out.error));
  PDF.warningLetter({
    student: out.student,
    letterNo: out.no,
    kind: out.letter.kind,
    note: out.letter.note,
    guardian: guardian || out.student.guardian_name || null,
    details: letterDetails(out.letter)
  }).then((buf) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="letter-${out.no}.pdf"`);
    res.send(buf);
  }).catch(next);
});

app.get('/affairs/letters/:id.pdf', oversightView, (req, res, next) => {
  if (demoRefuseReal(req, res, isDemoLetter(req.params.id), 'الحساب التجريبي مش بيفتح خطابات طلبة حقيقيين.')) return;
  const letter = LETTERS.byId(req.params.id);
  if (!letter) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الخطاب غير موجود.' }));
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(letter.student_id);
  if (!student) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الطالب غير موجود.' }));
  PDF.warningLetter({
    student, letterNo: LETTERS.letterNo(letter), kind: letter.kind, note: letter.note,
    guardian: letter.guardian || student.guardian_name || null,
    details: letterDetails(letter)
  }).then((buf) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="letter-${LETTERS.letterNo(letter)}.pdf"`);
    res.send(buf);
  }).catch(next);
});

/* ---------- صفحة طالب واحد ---------- */
app.get('/affairs/students/:id', oversightView, (req, res) => {
  if (demoRefuseReal(req, res, isDemoStudent(req.params.id), 'الحساب التجريبي بيشوف الطلبة التجريبيين بس.')) return;
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(req.params.id));
  if (!student) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الطالب غير موجود.' }));
  res.send(V7.studentCardPage({
    user: req.user,
    student,
    courses: ATT.studentCourses(student.id),
    excuses: EX.list({ studentId: student.id, status: null, limit: 50 }),
    letters: LETTERS.list({ studentId: student.id, limit: 50 }),
    notice: req.query.notice ? String(req.query.notice).slice(0, 160) : null
  }));
});

/* ---------- فكّ ربط جهاز الطالب ---------- */
app.post('/affairs/students/:id/device', studentAdmin, (req, res) => {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(req.params.id));
  if (!student) return res.redirect('/affairs?e=' + encodeURIComponent('الطالب غير موجود.'));
  if (String(req.body.action || '') === 'release') {
    db.prepare('UPDATE students SET bound_device = NULL WHERE id = ?').run(student.id);
    A.log(db, req.user, 'student.device.release', student.id);
    return res.redirect('/affairs/' + encodeURIComponent(student.id) + '/edit?notice=' +
      encodeURIComponent('اتفكّ ربط الجهاز — الطالب يقدر يسجل من جهاز جديد.'));
  }
  res.redirect('/affairs/' + encodeURIComponent(student.id) + '/edit');
});

/* ---------- كلمة مرور الطالب ---------- */
app.get('/me/password', requireStudent, (req, res) => {
  res.send(VStu.studentPasswordPage({
    student: req.student,
    required: !!req.student.must_change_password,
    notice: req.query.saved === '1' ? 'تم حفظ كلمة المرور.' : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/me/password', requireStudent, async (req, res) => {
  let out;
  try {
    out = await S.setOwnPassword(req.student, req.body.current, req.body.next, req.body.confirm);
  } catch (e) {
    console.error('student password change failed', e && e.message);
    return res.redirect('/me/password?e=' + encodeURIComponent('تعذّر حفظ كلمة المرور، جرّب تاني.'));
  }
  if (!out.ok) return res.redirect('/me/password?e=' + encodeURIComponent(out.error));
  /* كلمة المرور بتزوّد token_version، فبنصدر جلسة جديدة فورًا وإلا الطالب هيتقفل بره بنفسه */
  const fresh = reloadStudent(req.student.id);
  if (fresh) setStudentSession(res, fresh);
  res.redirect('/me/password?saved=1');
});

/* ---------- إعادة تعيين كلمة مرور الطالب (شئون الطلاب / مدير شئون الطلاب) ---------- */
app.post('/affairs/students/:id/reset-password', studentAdmin, (req, res) => {
  const student = reloadStudent(req.params.id);
  if (!student) return res.redirect('/affairs?e=' + encodeURIComponent('الطالب غير موجود.'));
  S.resetAccount(student.id, req.user);
  res.redirect('/affairs?notice=' + encodeURIComponent(
    `تمت إعادة تعيين كلمة مرور ${student.name}: الرقم الجامعي مؤقتًا، وهيتطلب تغييرها عند أول دخول.`));
});

/* ---------- منسق القسم ---------- */
const deptOnly = requireRole('dept_coordinator');

app.get('/dept', deptOnly, (req, res) => {
  res.send(VDept.deptPage({
    user: req.user,
    data: DEPT.stats(req.user),
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.get('/dept/doctors/new', deptOnly, (req, res) => {
  res.send(VDept.deptDoctorFormPage({
    user: req.user,
    lectures: DEPT.courses(req.user),
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/dept/doctors', deptOnly, (req, res) => {
  const out = DEPT.createDoctor(req.user, {
    name: req.body.name, username: req.body.username, title: req.body.title,
    nationalId: req.body.nationalId, email: req.body.email, phone: req.body.phone,
    courses: asArray(req.body.courses)
  }, req.user);
  if (!out.ok) return res.redirect('/dept/doctors/new?e=' + encodeURIComponent(out.error));
  res.send(VDept.deptDoctorFormPage({
    user: req.user,
    lectures: DEPT.courses(req.user),
    doctor: { ...out.user, courses: out.assigned || [] },
    password: out.password,
    notice: 'تم إنشاء حساب الدكتور — سلّمه كلمة المرور المؤقتة.'
  }));
});

/* ---------- روابط إعداد كلمة المرور (من غير تسجيل دخول) ---------- */
app.get('/setup/:token', (req, res) => {
  const check = SETUP.verify(req.params.token);
  if (!check.ok) return res.status(410).send(VSetup.setupPage({ token: req.params.token, state: check.reason }));
  res.send(VSetup.setupPage({ token: req.params.token, state: 'ok', account: check.account }));
});

app.post('/setup/:token', (req, res) => {
  const out = SETUP.consume(req.params.token, req.body.password, req.body.confirm);
  if (!out.ok) {
    if (['invalid', 'used', 'expired', 'account'].includes(out.reason)) {
      return res.status(410).send(VSetup.setupPage({ token: req.params.token, state: out.reason }));
    }
    const check = SETUP.verify(req.params.token);
    return res.status(400).send(VSetup.setupPage({
      token: req.params.token, state: 'ok',
      account: check.ok ? check.account : null, error: out.error
    }));
  }
  const loginPath = out.kind === 'student' ? '/student/login' : '/login';
  res.send(VSetup.setupPage({
    token: req.params.token, state: 'done',
    notice: 'تم ضبط كلمة المرور. تقدر تدخل بيها دلوقتي من ' + loginPath
  }));
});

app.get('/admin/setup-links', adminOnly, (req, res) => {
  res.send(VSetup.setupAdminPage({
    user: req.user,
    rows: SETUP.open(50),
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/admin/setup-links', adminOnly, (req, res) => {
  const base = (config.publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const out = SETUP.create({
    username: String(req.body.username || '').trim() || null,
    studentId: String(req.body.student || '').trim() || null,
    hours: req.body.hours,
    base
  }, req.user);
  if (!out.ok) return res.redirect('/admin/setup-links?e=' + encodeURIComponent(out.error));
  res.send(VSetup.setupAdminPage({ user: req.user, created: out, rows: SETUP.open(50) }));
});

/* ---------- منسق القسم: إنشاء وتعديل مواد القسم ---------- */
app.get('/dept/courses/new', deptOnly, (req, res) => {
  res.send(VDept.deptCourseFormPage({
    user: req.user,
    lecture: null,
    doctors: DEPT.doctors(req.user).filter((d) => Number(d.active)),
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/dept/courses', deptOnly, (req, res) => {
  const out = DEPT.createCourse(req.user, req.body, req.user);
  if (!out.ok) return res.redirect('/dept/courses/new?e=' + encodeURIComponent(out.error));
  res.redirect('/dept?notice=' + encodeURIComponent('تم إنشاء المادة ' + out.lecture.code + '.'));
});

app.get('/dept/courses/:id/report', deptOnly, (req, res) => {
  const lecture = ATT.getLecture(req.params.id);
  if (!lecture) return res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'المادة غير موجودة.' }));
  res.send(VR.courseReportPage({
    user: req.user, report: ATT.courseReport(lecture.id), base: '/dept/courses', notice: null
  }));
});

app.get('/dept/courses/:id', deptOnly, (req, res) => {
  const lecture = C.getLecture(req.params.id);
  if (!lecture || !DEPT.canReadLecture(req.user, lecture)) {
    return res.status(403).send(V.errorPage({ user: req.user, code: 403, message: 'المادة دي مش من مواد قسمك.' }));
  }
  res.send(VDept.deptCourseFormPage({
    user: req.user,
    lecture: { ...lecture, teachers: C.teachersOf(lecture.id) },
    doctors: DEPT.doctors(req.user).filter((d) => Number(d.active)),
    notice: req.query.notice ? String(req.query.notice).slice(0, 200) : null,
    error: req.query.e ? String(req.query.e).slice(0, 200) : null
  }));
});

app.post('/dept/courses/:id', deptOnly, (req, res) => {
  const out = DEPT.updateCourse(req.user, req.params.id, req.body, req.user);
  if (!out.ok) return res.redirect('/dept/courses/' + encodeURIComponent(req.params.id) + '?e=' + encodeURIComponent(out.error));
  res.redirect('/dept/courses/' + out.lecture.id + '?notice=' + encodeURIComponent('تم حفظ المادة.'));
});

/* ---------- البيانات التجريبية: توليد وحذف بضغطة ---------- */
app.post('/admin/demo/seed', adminOnly, (req, res) => {
  const out = DEMOSEED.seed();
  res.redirect('/admin/system?notice=' + encodeURIComponent(
    'البيانات التجريبية جاهزة: ' + (out.created.length ? out.created.join(' · ') : 'موجودة بالفعل')));
});

app.post('/admin/demo/purge', adminOnly, (req, res) => {
  const out = DEMOSEED.purge(req.user);
  res.redirect('/admin/system?notice=' + encodeURIComponent(
    `اتشال ${out.users} حساب و${out.students} طالب و${out.lectures} مادة تجريبية — الكشف الحقيقي زي ما هو.`));
});

/* ---------- errors ---------- */
app.use((req, res) => res.status(404).send(V.errorPage({ user: req.user, code: 404, message: 'الصفحة غير موجودة.' })));
app.use((err, req, res, next) => {
  console.error('[error]', err);
  res.status(500).send(V.errorPage({ user: req.user, code: 500, message: 'حدث خطأ غير متوقع. راجع سجل السيرفر.' }));
});

app.listen(PORT, () => {
  console.log(`حضور يعمل على http://localhost:${PORT}`);
  console.log(`قاعدة البيانات: ${DB_PATH}`);
  if (adminInfo) {
    console.log('──────────────────────────────────────────────');
    console.log(' حساب المدير الأول: ' + adminInfo.username);
    if (adminInfo.generated) {
      console.log(' كلمة المرور المؤقتة: ' + adminInfo.password);
      console.log(' (تظهر مرة واحدة هنا فقط — غيّرها أو احفظها الآن)');
    } else {
      console.log(' كلمة المرور: من متغيّر ADMIN_PASSWORD');
    }
    console.log('──────────────────────────────────────────────');
  }
  if (demoInfo && demoInfo.created && demoInfo.created.length) {
    console.log('[تجريبي] حسابات جاهزة للتجربة (اسم المستخدم = كلمة المرور = 123456789):');
    console.log('  شئون الطلاب · عضو هيئة تدريس · طالب (رقم جامعي + رقم قومي)');
    console.log('  احذفها من لوحة المدير قبل الاستخدام الحقيقي.');
  }
  TT.start((result) => {
    if (result.closed.length) {
      N.syncWarnings();
      N.sendPendingEmails().catch(() => {});
    }
  });
  if (config.notifyEmail) {
    setInterval(() => { N.sendPendingEmails().catch(() => {}); }, 5 * 60000).unref();
    N.startWeekly();
    console.log('[إشعارات] إيميل إشعارات الغياب مفعّل + ملخص أسبوعي يوم ' +
      ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][config.weekly.day] +
      ' الساعة ' + config.weekly.hour + ':00.');
  } else {
    console.log('[إشعارات] الإشعارات داخل التطبيق مفعّلة؛ الإيميل مقفول (NOTIFY_EMAIL=0).');
  }
  B.start();
  mailer.verify().then((r) => {
    if (!r.ok) console.error('[بريد] تحذير: إعدادات SMTP لا تعمل — ' + r.error);
  });
});
