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

/** يسجّل محاولة ويعيد النتيجة */
function hit(key, max, windowMs) {
  const now = Date.now();
  const k = String(key).slice(0, 160);
  db.prepare('DELETE FROM rate_hits WHERE token_key = ? AND ts <= ?').run(k, now - windowMs);
  const row = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first FROM rate_hits WHERE token_key = ?').get(k) || { n: 0 };
  const used = Number(row.n) || 0;
  if (used >= max) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - Number(row.first || now))) / 1000));
    return { ok: false, remaining: 0, retryAfter };
  }
  db.prepare('INSERT INTO rate_hits (token_key, ts) VALUES (?,?)').run(k, now);
  return { ok: true, remaining: max - used - 1, retryAfter: 0 };
}

/** يفحص بدون تسجيل محاولة */
function peek(key, max, windowMs) {
  const now = Date.now();
  const k = String(key).slice(0, 160);
  const row = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS first FROM rate_hits WHERE token_key = ? AND ts > ?')
    .get(k, now - windowMs) || { n: 0 };
  if (Number(row.n) < max) return { ok: true, retryAfter: 0 };
  return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - Number(row.first || now))) / 1000)) };
}

function reset(key) {
  db.prepare('DELETE FROM rate_hits WHERE token_key = ?').run(String(key).slice(0, 160));
}

module.exports = { hit, peek, reset, prune: pruneIfOld };
