'use strict';
/**
 * إعدادات التطبيق في مكان واحد — كل ما يُقرأ من متغيّرات البيئة يمر من هنا.
 * الهدف: لو فيه إعداد ناقص أو خطر، التطبيق يرفض يشتغل ويقول السبب بوضوح،
 * بدل ما يشتغل بنصف إعداد ويظهر خطأ غامض بعد أسبوع.
 */
const path = require('path');

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function fail(msg) {
  console.error('\n[إعداد غير صالح] ' + msg + '\n');
  process.exit(1);
}

const APP_SECRET = String(env.APP_SECRET || '');
if (isProd && APP_SECRET.length < 32) {
  fail('APP_SECRET مطلوب في وضع الإنتاج بقيمة عشوائية طولها 32 حرفًا على الأقل.\n' +
    '  أنشئه بأمر: openssl rand -hex 32\n' +
    '  على Render: اتركه generateValue: true في render.yaml.');
}

/* ---------- التسجيل الذاتي بالبريد (اختياري — مغلق افتراضيًا) ---------- */
const SELF_SIGNUP = /^(1|true|yes|on)$/i.test(String(env.SELF_SIGNUP || ''));
const MAIL_MODE = String(env.MAIL_MODE || (env.SMTP_HOST ? 'smtp' : 'dev')).toLowerCase();
if (!['smtp', 'dev'].includes(MAIL_MODE)) fail('MAIL_MODE يقبل smtp أو dev فقط.');

const SMTP_PORT = Number(env.SMTP_PORT || 587);
const SMTP_SECURE = env.SMTP_SECURE === undefined || env.SMTP_SECURE === ''
  ? SMTP_PORT === 465
  : /^(1|true|yes|on)$/i.test(env.SMTP_SECURE);

const smtp = {
  host: String(env.SMTP_HOST || ''),
  port: SMTP_PORT,
  secure: SMTP_SECURE,
  user: String(env.SMTP_USER || ''),
  pass: String(env.SMTP_PASS || '')
};
const MAIL_FROM = String(env.MAIL_FROM || (smtp.user ? `حضور <${smtp.user}>` : 'حضور <no-reply@localhost>'));

if (SELF_SIGNUP && MAIL_MODE === 'smtp') {
  const missing = [];
  if (!smtp.host) missing.push('SMTP_HOST');
  if (!smtp.user) missing.push('SMTP_USER');
  if (!smtp.pass) missing.push('SMTP_PASS');
  if (missing.length) {
    fail('MAIL_MODE=smtp لكن هذه المتغيّرات ناقصة: ' + missing.join(', ') + '\n' +
      '  أو اترك MAIL_MODE=dev مؤقتًا لعرض رمز التحقق في لوحة المدير.');
  }
}

/* ---------- الرقم القومي ---------- */
const idModeRaw = String(env.NATIONAL_ID_MODE || '').toLowerCase();
const storeFullFlag = /^(1|true|yes|on)$/i.test(String(env.STORE_FULL_NATIONAL_ID || ''));
const NATIONAL_ID_MODE = idModeRaw === 'full' || storeFullFlag ? 'full' : 'last4';

/* ---------- الحسابات التجريبية (حسابات دخول جاهزة للتجربة) ---------- */
const flag = (v, dflt) => (v === undefined || v === '' ? dflt : /^(1|true|yes|on)$/i.test(String(v)));
const SEED_DEMO_ACCOUNTS = flag(env.SEED_DEMO_ACCOUNTS, true);
const DEMO_URL = String(env.DEMO_URL || 'https://abdelfattah-nabawy.github.io/qr-attendance/');

/* ---------- قاعدة البيانات ---------- */
const DATABASE_URL = String(env.DATABASE_URL || '').trim();
if (DATABASE_URL && !/^postgres(ql)?:\/\//i.test(DATABASE_URL)) {
  fail('DATABASE_URL لازم يبدأ بـ postgres:// أو postgresql:// (نسخة Neon أو Supabase).\n' +
    '  سيب المتغيّر فاضي لو عايز تشتغل على SQLite محليًا.');
}

/* ---------- إشعارات الطلاب ---------- */
/* إيميل إشعارات الغياب: مقفول افتراضيًا، وبيتفتح بـ NOTIFY_EMAIL=1 + إعدادات SMTP. */
const NOTIFY_EMAIL = flag(env.NOTIFY_EMAIL, false);

const config = {
  isProd,
  databaseUrl: DATABASE_URL,
  notifyEmail: NOTIFY_EMAIL,
  appSecret: APP_SECRET || 'dev-secret-change-me',
  port: Number(env.PORT || 3000),
  dbPath: env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'hudoor.db'),
  tz: env.TZ || 'Africa/Cairo',
  publicUrl: String(env.PUBLIC_URL || '').replace(/\/$/, ''),
  hallLat: Number(env.HALL_LAT || 30.5566),
  hallLng: Number(env.HALL_LNG || 31.0106),
  seedDemoAccounts: SEED_DEMO_ACCOUNTS,
  demoUrl: DEMO_URL,
  adminUsername: String(env.ADMIN_USERNAME || 'admin'),
  adminPassword: String(env.ADMIN_PASSWORD || ''),
  selfSignup: SELF_SIGNUP,
  mail: { mode: MAIL_MODE, from: MAIL_FROM, smtp },
  nationalIdMode: NATIONAL_ID_MODE,
  login: {
    perIpMax: Math.max(5, Number(env.LOGIN_PER_IP_MAX || 20)),
    perIpWindowMs: 15 * 60000,
    perAccountMax: Math.max(3, Number(env.LOGIN_PER_ACCOUNT_MAX || 10)),
    lockMinutes: Math.max(1, Number(env.LOGIN_LOCK_MINUTES || 15))
  },
  verification: {
    ttlMinutes: Math.max(5, Number(env.CODE_TTL_MINUTES || 15)),
    resendSeconds: Math.max(30, Number(env.CODE_RESEND_SECONDS || 60)),
    maxPerHour: Math.max(1, Number(env.CODE_MAX_PER_HOUR || 5)),
    maxAttempts: Math.max(3, Number(env.CODE_MAX_ATTEMPTS || 5))
  }
};

if (!SELF_SIGNUP) {
  console.log('[حسابات] التسجيل الذاتي بالبريد مغلق (SELF_SIGNUP=0) — الحسابات تُنشأ من كشف الكلية.');
} else if (MAIL_MODE === 'dev') {
  console.log('[بريد] وضع التطوير: رمز التحقق يظهر في لوحة المدير بدل إرساله بالإيميل.');
} else {
  console.log(`[بريد] SMTP: ${smtp.host}:${smtp.port} (${smtp.secure ? 'TLS' : 'STARTTLS'}) من ${MAIL_FROM}`);
}
console.log(`[الرقم القومي] وضع التخزين: ${NATIONAL_ID_MODE === 'full' ? 'الرقم كامل (بناءً على طلب الكلية)' : 'آخر ٤ أرقام فقط (الافتراضي)'}`);
if (NATIONAL_ID_MODE === 'full') {
  console.log('[تحذير] تخزين الرقم القومي كاملًا يعني أن نسخة قاعدة البيانات وتصدير CSV تحتويان بيانات شخصية حساسة.');
}

module.exports = config;
