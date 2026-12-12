'use strict';
/**
 * حد عدد المحاولات — مخزّن في قاعدة البيانات مش في الذاكرة.
 *
 * ليه؟ لو التطبيق شغّال على أكتر من نسخة، كل نسخة بذاكرتها لوحدها كانت هتسمح
 * بالحد كامل، فيبقى الحد الحقيقي مضروب في عدد النسخ. الصفوف هنا مشتركة، فالحد
 * واحد مهما كان عدد النسخ.
 *
 * كل مفتاح (زي student-login:1.2.3.4) له صفوف بتوقيتات المحاولات، والقديم بيتنضف.
 */
const { db } = require('./db');

const pruneIfOld = () => {
  try {
    db.prepare('DELETE FROM rate_hits WHERE ts < ?').run(Date.now() - 6 * 60 * 60 * 1000);
  } catch (e) { /* التنضيف اختياري */ }
};

/* ذاكرة سريعة لكل عملية: القرار من الذاكرة بدون أي استعلام، والكتابة في القاعدة
   بتتأجل لحد ثانيتين لكل مفتاح — عشان كل طلب API ما يعملش ٣ استعلامات على القاعدة.
   القاعدة تفضل المرجع المشترك بين النسخ. */
const MEM = new Map();
const DB_WRITE_EVERY_MS = 2000;

/** يسجّل محاولة ويعيد النتيجة */
function hit(key, max, windowMs) {
  const now = Date.now();
  const k = String(key).slice(0, 160);
  const m = MEM.get(k);
  if (m && now - m.first < windowMs) {
    if (m.count >= max) {
      return { ok: false, remaining: 0, retryAfter: Math.max(1, Math.ceil((windowMs - (now - m.first)) / 1000)) };
    }
    m.count += 1;
    /* الحد العام للـ API (كل طلب) بيتكتب كل ثانيتين بس؛ حدود الأمان (دخول، كود، تحقق)
       بتتكتب فورًا عشان تفضل مشتركة بين النسخ. */
    const throttled = k.indexOf('api:') === 0;
    if (!throttled || now - m.lastWrite >= DB_WRITE_EVERY_MS) {
      m.lastWrite = now;
      try { db.prepare('INSERT INTO rate_hits (token_key, ts) VALUES (?,?)').run(k, now); } catch (e) { /* الذاكرة كفاية */ }
    }
    return { ok: true, remaining: max - m.count, retryAfter: 0 };
  }
  db.prepare('DELETE FROM rate_hits WHERE token_key = ? AND ts <= ?').run(k, now - windowMs);
  const row = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first FROM rate_hits WHERE token_key = ?').get(k) || { n: 0 };
  const used = Number(row.n) || 0;
  if (used >= max) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - Number(row.first || now))) / 1000));
    return { ok: false, remaining: 0, retryAfter };
  }
  db.prepare('INSERT INTO rate_hits (token_key, ts) VALUES (?,?)').run(k, now);
  MEM.set(k, { count: used + 1, first: now, lastWrite: now });
  if (MEM.size > 5000) MEM.clear();
  return { ok: true, remaining: max - used - 1, retryAfter: 0 };
}

/** يفحص بدون تسجيل محاولة */
function peek(key, max, windowMs) {
  const now = Date.now();
  const k = String(key).slice(0, 160);
  const row = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first FROM rate_hits WHERE token_key = ? AND ts > ?')
    .get(k, now - windowMs) || { n: 0 };
  /* الذاكرة بتحمل أحدث المحاولات اللي لسه ما اتكتبتش في القاعدة، فبناخد الأعلى */
  const m = MEM.get(k);
  const memCount = m && now - m.first < windowMs ? m.count : 0;
  const used = Math.max(Number(row.n) || 0, memCount);
  const first = m && memCount ? Math.min(Number(row.first || now), m.first) : Number(row.first || now);
  if (used < max) return { ok: true, retryAfter: 0 };
  return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - first)) / 1000)) };
}

function reset(key) {
  const k = String(key).slice(0, 160);
  db.prepare('DELETE FROM rate_hits WHERE token_key = ?').run(k);
  MEM.delete(k);   /* الذاكرة كمان، وإلا العدّاد القديم يفضل شغال */
}

module.exports = { hit, peek, reset, prune: pruneIfOld };
