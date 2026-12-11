'use strict';
/**
 * حد بسيط لعدد المحاولات في الذاكرة (يكفي لنسخة واحدة على Render).
 * يُستخدم لحماية تسجيل الدخول وإرسال رموز التحقق من التخمين والتكرار.
 */
const buckets = new Map();

function prune(now) {
  for (const [key, hits] of buckets) {
    const alive = hits.filter((t) => now - t < 60 * 60 * 1000);
    if (alive.length) buckets.set(key, alive); else buckets.delete(key);
  }
}
setInterval(() => prune(Date.now()), 10 * 60 * 1000).unref();

/**
 * يسجّل محاولة ويعيد النتيجة.
 * @returns {{ok:boolean, remaining:number, retryAfter:number}} retryAfter بالثواني
 */
function hit(key, max, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
    buckets.set(key, hits);
    return { ok: false, remaining: 0, retryAfter };
  }
  hits.push(now);
  buckets.set(key, hits);
  return { ok: true, remaining: max - hits.length, retryAfter: 0 };
}

/** يفحص بدون تسجيل محاولة */
function peek(key, max, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length < max) return { ok: true, retryAfter: 0 };
  return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
}

function reset(key) {
  buckets.delete(key);
}

module.exports = { hit, peek, reset };
