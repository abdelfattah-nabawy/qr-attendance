'use strict';
/**
 * اختبار حمل على نسخة staging بس (مش الإنتاج): كل طالب بيعمل الرحلة الحقيقية —
 * تسجيل دخول، صفحة الكود، إرسال الكود، صفحة حسابي.
 *
 *   BASE_URL=https://hudoor-staging.onrender.com DATABASE_URL=... \
 *   LEVELS=50,100,200,400,800,1200,2000,3000,5000 MAX_ERROR_RATE=0.05 node scripts/loadtest.js
 *
 * بيتوقف لوحده أول ما نسبة الأخطاء تعدّي الحد، وبيطبع rps و p50/p95/p99 لكل مستوى.
 */
const { db } = require('../src/db');
const T = require('../src/tokens');
const A = require('../src/auth');

const BASE = String(process.env.BASE_URL || '').replace(/\/$/, '');
if (!BASE) {
  console.error('BASE_URL مطلوب');
  process.exit(1);
}
if (/hudoor-attendance\.onrender\.com/.test(BASE)) {
  console.error('ممنوع تشغيل اختبار الحمل على الإنتاج. استخدم نسخة staging.');
  process.exit(1);
}

const LEVELS = String(process.env.LEVELS || '50,100,200,400,800,1200,2000,3000,5000')
  .split(',').map((x) => Number(x.trim())).filter((n) => n > 0);
const MAX_ERROR_RATE = Number(process.env.MAX_ERROR_RATE || 0.05);
const PASS = String(process.env.LOAD_PASSWORD || 'loadtest-pass-1');
const CODE = String(process.env.LOAD_LECTURE || 'LOAD-101');
const TIMEOUT_MS = Number(process.env.REQ_TIMEOUT_MS || 30000);
/* checkin = طالب مسجّل دخول بالفعل (جلسة ٣٠ يوم) وبيمسح الكود ويسجّل الحضور،
   من غير أي تسجيل دخول ولا تشفير كلمة سر. ده حمل يوم المحاضرة الحقيقي. */
const MODE = String(process.env.MODE || 'login');

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
};
const round = (n) => Math.round(n * 10) / 10;

function sessionRow() {
  const lecture = db.prepare('SELECT * FROM lectures WHERE code = ?').get(CODE);
  if (!lecture) throw new Error('مادة الاختبار مش موجودة — شغّل loadtest-seed الأول.');
  const s = db.prepare("SELECT * FROM sessions WHERE lecture_id = ? AND status = 'open' ORDER BY id DESC").get(lecture.id);
  if (!s) throw new Error('مفيش جلسة مفتوحة على مادة الاختبار.');
  return s;
}

async function timed(url, opts, stats, kind) {
  const started = process.hrtime.bigint();
  let ok = false;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    const res = await fetch(url, Object.assign({ signal: ctrl.signal, redirect: 'manual' }, opts));
    clearTimeout(timer);
    ok = res.status >= 200 && res.status < 400;
    await res.text();
    if (res.status >= 500) ok = false;
  } catch (e) {
    ok = false;
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  stats[kind].push(ms);
  if (!ok) stats.errors += 1;
  stats.total += 1;
  return ok;
}

function cookiesFrom(res) {
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return raw.map((c) => c.split(';')[0]).join('; ');
}

async function studentJourney(index, session, stats) {
  const academic = String(90000000 + index);
  const jar = [];
  /* كل مستخدم وهمي بيتقدّم بعنوان IP مختلف، عشان حد تسجيل الدخول لكل IP
     ما يبقاش هو اللي بيوقف الاختبار (في الحقيقة كل طالب على شبكة مختلفة) */
  const xff = '10.' + ((index >> 8) & 255) + '.' + (index & 255) + '.' + ((index * 7) % 251 + 1);
  const H = () => ({ cookie: jar.join('; '), 'x-forwarded-for': xff });

  /* ١) تسجيل دخول */
  let started = process.hrtime.bigint();
  let res;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    res = await fetch(BASE + '/student/login', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': xff },
      body: new URLSearchParams({ academic_number: academic, national_id: PASS }).toString(),
      redirect: 'manual',
      signal: ctrl.signal
    });
    clearTimeout(timer);
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => jar.push(c.split(';')[0]));
    await res.text();
    const ok = res.status >= 200 && res.status < 400;
    stats.login.push(Number(process.hrtime.bigint() - started) / 1e6);
    stats.total += 1;
    if (!ok) { stats.errors += 1; return; }
  } catch (e) {
    stats.login.push(Number(process.hrtime.bigint() - started) / 1e6);
    stats.total += 1; stats.errors += 1; return;
  }

  /* ٢) صفحة تسجيل الكود */
  await timed(BASE + '/code', { headers: H(), redirect: 'manual' }, stats, 'code_page');

  /* ٣) إرسال الكود (نفس التوكن اللي على شاشة المحاضرة) */
  const token = T.signToken(session, T.currentWindow());
  await timed(BASE + '/api/handshake', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, H()),
    body: JSON.stringify({ token, device: 'loadtest-' + index }),
    redirect: 'manual'
  }, stats, 'handshake');

  /* ٤) صفحة حسابي */
  await timed(BASE + '/me', { headers: H(), redirect: 'manual' }, stats, 'me');
}

/* رحلة الطالب المسجّل: صفحة الكود → إرسال الكود → حسابي */
async function checkinJourney(index, session, stats) {
  const student = db.prepare('SELECT id, token_version FROM students WHERE id = ?').get(String(90000000 + index));
  if (!student) { stats.errors += 1; stats.total += 1; return; }
  const cookie = 'hudoor_student=' + encodeURIComponent(A.makeSigned({ sid: student.id, v: Number(student.token_version || 0) }, 30 * 24 * 3600 * 1000));
  const xff = '10.' + ((index >> 8) & 255) + '.' + (index & 255) + '.' + ((index * 7) % 251 + 1);
  const H = { cookie, 'x-forwarded-for': xff };
  await timed(BASE + '/code', { headers: H, redirect: 'manual' }, stats, 'code_page');
  const token = T.signToken(session, T.currentWindow());
  await timed(BASE + '/api/handshake', {
    method: 'POST',
    headers: Object.assign({ 'content-type': 'application/json' }, H),
    body: JSON.stringify({ token, device: 'loadtest-' + index }),
    redirect: 'manual'
  }, stats, 'handshake');
  await timed(BASE + '/me', { headers: H, redirect: 'manual' }, stats, 'me');
}

async function runLevel(level, session) {
  const stats = { login: [], code_page: [], handshake: [], me: [], errors: 0, total: 0 };
  const started = Date.now();
  const batches = [];
  for (let i = 1; i <= level; i += 1) batches.push(i);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(level, 500) }, async () => {
    while (cursor < batches.length) {
      const idx = batches[cursor++];
      if (MODE === 'checkin') await checkinJourney(idx, session, stats);
      else await studentJourney(idx, session, stats);
    }
  });
  await Promise.all(workers);
  const seconds = (Date.now() - started) / 1000;
  const all = [].concat(stats.login, stats.code_page, stats.handshake, stats.me);
  return {
    level,
    seconds: round(seconds),
    rps: round(stats.total / seconds),
    requests: stats.total,
    error_rate: round((stats.errors / Math.max(1, stats.total)) * 100) / 100,
    p50: round(pct(all, 50)),
    p95: round(pct(all, 95)),
    p99: round(pct(all, 99)),
    by_kind: {
      login_p95: round(pct(stats.login, 95)),
      code_p95: round(pct(stats.code_page, 95)),
      handshake_p95: round(pct(stats.handshake, 95)),
      me_p95: round(pct(stats.me, 95))
    }
  };
}

async function main() {
  const session = sessionRow();
  console.log('BASE ' + BASE + ' · session ' + session.id + ' · mode ' + MODE + ' · levels ' + LEVELS.join(','));
  const results = [];
  for (const level of LEVELS) {
    const r = await runLevel(level, session);
    results.push(r);
    console.log(JSON.stringify(r));
    if (r.error_rate > MAX_ERROR_RATE) {
      console.log('توقف: نسبة الأخطاء ' + (r.error_rate * 100).toFixed(1) + '% عدّت الحد عند ' + level + ' مستخدم متزامن.');
      break;
    }
  }
  const ok = results.filter((r) => r.error_rate <= MAX_ERROR_RATE);
  const ceiling = ok.length ? ok[ok.length - 1] : null;
  console.log('---');
  console.log(JSON.stringify({ ceiling_concurrency: ceiling ? ceiling.level : 0, ceiling: ceiling, all: results }));
}

main().catch((e) => { console.error(e); process.exit(1); });
