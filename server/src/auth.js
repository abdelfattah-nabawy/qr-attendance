'use strict';
/** تسجيل الدخول: كلمات مرور scrypt + كوكيز موقّعة (بدون أي مكتبة إضافية). */
const crypto = require('crypto');
const config = require('./config');

const APP_SECRET = config.appSecret;
const STAFF_COOKIE = 'hudoor_session';
const STUDENT_COOKIE = 'hudoor_student';
const DEVICE_COOKIE = 'hudoor_device';
const DEVICE_MAX_AGE = 2 * 365 * 24 * 60 * 60 * 1000; // سنتان
const STAFF_MAX_AGE = 12 * 60 * 60 * 1000;      // 12 ساعة
const STUDENT_MAX_AGE = 30 * 24 * 60 * 60 * 1000; // 30 يومًا (الطالب يفتح من هاتفه كل محاضرة)
/* الجلسة «متحركة»: كل ما الطالب يستخدم التطبيق وفاضل أقل من ٢٠ يوم، بنمدّها ٣٠ يوم من جديد.
   يعني الطالب اللي بيدخل كل أسبوع أو أسبوعين بيفضل داخل على طول — وده اللي بيخلي
   مسح الكود يوصل لصفحة تعرفه وتأكيد بضغطة واحدة بدل ما يكتب رقمه القومي كل محاضرة. */
const STUDENT_RENEW_BELOW_MS = 20 * 24 * 60 * 60 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored || '').split(':');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

/** نفس التحقق لكن من غير ما يقفل الـ event loop — scrypt بيتشغّل على pool الـ threads
 *  بدل ما يوقف السيرفر كله لمدة التحقق. ده مسار تسجيل دخول الطلبة. */
function verifyPasswordAsync(password, stored) {
  const [saltHex, hashHex] = String(stored || '').split(':');
  if (!saltHex || !hashHex) return Promise.resolve(false);
  const expected = Buffer.from(hashHex, 'hex');
  return new Promise((resolve) => {
    crypto.scrypt(String(password), Buffer.from(saltHex, 'hex'), 64, (err, hash) => {
      if (err || !hash) return resolve(false);
      resolve(hash.length === expected.length && crypto.timingSafeEqual(hash, expected));
    });
  });
}

function sign(value) {
  return crypto.createHmac('sha256', APP_SECRET).update(value).digest('base64url').slice(0, 32);
}

/** يبني قيمة موقّعة تحمل أي بيانات + تاريخ انتهاء */
function makeSigned(payload, ttlMs) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${sign(body)}`;
}

function readSigned(token) {
  const [body, mac] = String(token || '').split('.');
  if (!body || !mac) return null;
  const expected = sign(body);
  if (expected.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

/* توافق مع الاستخدام القديم */
const makeToken = (user) => makeSigned({ uid: user.id, v: Number(user.token_version || 0) }, STAFF_MAX_AGE);
const readToken = (token) => {
  const data = readSigned(token);
  return data && data.uid ? data : null;
};


function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i <= 0) return;
    const raw = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(raw); }
    catch (e) { out[part.slice(0, i).trim()] = raw; }   /* كوكي بايت مكسور ميكسرش الطلب */
  });
  return out;
}

function cookie(name, value, maxAgeMs) {
  const secure = config.isProd ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure}`;
}

function setSession(res, user) {
  res.setHeader('Set-Cookie', cookie(STAFF_COOKIE, makeToken(user), STAFF_MAX_AGE));
}

function clearSession(res) {
  res.setHeader('Set-Cookie', `${STAFF_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function studentCookieValue(student) {
  const v = Number(student.token_version || 0);
  return cookie(STUDENT_COOKIE, makeSigned({ sid: student.id, v }, STUDENT_MAX_AGE), STUDENT_MAX_AGE);
}

function setStudentSession(res, student) {
  res.setHeader('Set-Cookie', studentCookieValue(student));
}

/** تمديد الجلسة المتحركة — بيضيف كوكي جديد جنب أي كوكي تاني (مش بيستبدله) */
function renewStudentSession(res, student) {
  res.append('Set-Cookie', studentCookieValue(student));
}

function clearStudentSession(res) {
  res.setHeader('Set-Cookie', `${STUDENT_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/** يربط req.user (موظف) و req.student (طالب) بالكوكيز الحالية إن وُجدت */
function attachUser(db) {
  const staffStmt = db.prepare('SELECT id, username, name, role, active, must_change_password, is_demo, email, department, dept_level, token_version FROM users WHERE id = ?');
  const studentStmt = db.prepare('SELECT * FROM students WHERE id = ?');
  return (req, res, next) => {
    const cookies = parseCookies(req);
    req.user = null;
    req.student = null;

    const staffToken = cookies[STAFF_COOKIE];
    const staffData = staffToken ? readToken(staffToken) : null;
    if (staffData) {
      const user = staffStmt.get(staffData.uid);
      // الحساب الموقوف بيفقد جلسته فورًا، وكمان أي جلسة اتفتحت قبل تغيير/إعادة تعيين كلمة المرور
      if (user && user.active && Number(staffData.v || 0) === Number(user.token_version || 0)) req.user = user;
    }

    const studentToken = cookies[STUDENT_COOKIE];
    const studentData = studentToken ? readSigned(studentToken) : null;
    if (studentData && studentData.sid) {
      const student = studentStmt.get(studentData.sid);
      // v يطابق token_version: إعادة تعيين الحساب تُلغي كل الجلسات القديمة فورًا
      if (student && Number(studentData.v || 0) === Number(student.token_version || 0)) {
        req.student = student;
        const remaining = Number(studentData.exp || 0) - Date.now();
        if (remaining > 0 && remaining < STUDENT_RENEW_BELOW_MS) renewStudentSession(res, student);
      }
    }
    next();
  };
}

/**
 * هوية الجهاز: كوكي موقّع طويل العمر + بصمة المتصفح اللي يبعتها العميل.
 * مفتاح الجهاز = HMAC(المفتاح السري, deviceId + "|" + بصمة المتصفح)
 * ليه؟ عشان حد ما يقدرش يزوّر الهوية بمجرد نسخ الكوكي لجهاز تاني.
 */
function attachDevice() {
  return (req, res, next) => {
    const cookies = parseCookies(req);
    const existing = readSigned(cookies[DEVICE_COOKIE]);
    if (existing && existing.d) {
      req.deviceId = existing.d;
    } else {
      req.deviceId = crypto.randomBytes(12).toString('base64url');
      res.append('Set-Cookie', cookie(DEVICE_COOKIE, makeSigned({ d: req.deviceId }, DEVICE_MAX_AGE), DEVICE_MAX_AGE));
    }
    next();
  };
}

/** مفتاح الجهاز المستخدم في قفل الأجهزة (جهاز + بصمة) */
function deviceKey(deviceId, fingerprint) {
  const fp = String(fingerprint || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return crypto.createHmac('sha256', APP_SECRET).update('device:' + String(deviceId || '') + '|' + fp).digest('hex').slice(0, 40);
}

const isApi = (req) => String(req.originalUrl || req.path || '').startsWith('/api/');

function requireAuth(req, res, next) {
  if (req.user) return next();
  if (isApi(req)) return res.status(401).json({ error: 'انتهت الجلسة، سجّل الدخول من جديد.' });
  return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl || '/'));
}

/** صفحات الطالب: تحتاج حسابًا مسجّلًا (بأي حالة) — الحالة تُفحص في كل صفحة */
function requireStudent(req, res, next) {
  if (req.student) return next();
  if (isApi(req)) {
    return res.status(401).json({ ok: false, reason: 'login', error: 'سجّل الدخول بحسابك الجامعي أولًا.' });
  }
  const next_ = req.originalUrl && req.originalUrl !== '/' ? req.originalUrl : '/me';
  return res.redirect('/student/login?next=' + encodeURIComponent(next_));
}

/* توكن CSRF مربوط بجلسة المستخدم: HMAC على قيمة الكوكي الموقّعة.
   الكوكي HttpOnly فالسكربت الخارجي ما يقدرش يقراه، والتوكن ما ينفعش يتحسب من غيره. */
function csrfToken(req) {
  const c = parseCookies(req);
  const base = c[STAFF_COOKIE] || c[STUDENT_COOKIE] || '';
  if (!base) return null;
  return crypto.createHmac('sha256', APP_SECRET).update('csrf:' + base).digest('base64url');
}

module.exports = {
  hashPassword, verifyPassword, verifyPasswordAsync, parseCookies, makeSigned, readSigned,
  setSession, clearSession, setStudentSession, clearStudentSession, renewStudentSession,
  attachUser, attachDevice, deviceKey, requireAuth, requireStudent, isApi, csrfToken,
  COOKIE: STAFF_COOKIE, STUDENT_COOKIE, DEVICE_COOKIE, STUDENT_MAX_AGE, STUDENT_RENEW_BELOW_MS
};
