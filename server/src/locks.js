'use strict';
/**
 * أقفال المهام المجدولة — عشان لو التطبيق شغّال على أكتر من نسخة، المهمة اليومية
 * (نسخة احتياطية، تصدير أسبوعي، تنبيهات…) تتنفّذ مرة واحدة بس.
 *
 * الطريقة: صف في جدول scheduler_locks بمفتاح اسم المهمة. النسخة اللي بتقدر تحجز
 * الصف (إما فاضي أو القفل بتاعه انتهى) هي اللي بتنفّذ، والتانية بتتخطى بهدوء.
 * شغال على Postgres وSQLite بنفس الكود، ومابيعتمدش على أي حالة في الذاكرة.
 */
const crypto = require('crypto');
const os = require('os');

/* معرّف النسخة: بيظهر في /healthz/ready عشان نقدر نتأكد إن أكتر من نسخة بتشتغل */
const INSTANCE_ID = String(process.env.INSTANCE_ID || (os.hostname() + '-' + crypto.randomBytes(3).toString('hex'))).slice(0, 64);

/**
 * بيحاول يحجز القفل. بيرجّع true لو اتحجز (النسخة دي هي اللي تتنفّذ).
 * ttlSeconds: مدة القفل — لازم تكون أكبر من أطول تنفيذ متوقع للمهمة.
 */
function acquire(db, name, ttlSeconds = 300) {
  const now = Date.now();
  const until = new Date(now + Math.max(30, Number(ttlSeconds) || 300) * 1000).toISOString();
  const key = String(name).slice(0, 80);
  const row = db.prepare('SELECT name, owner, locked_until FROM scheduler_locks WHERE name = ?').get(key);
  if (!row) {
    try {
      db.prepare('INSERT INTO scheduler_locks (name, owner, locked_until, updated_at) VALUES (?,?,?,?)')
        .run(key, INSTANCE_ID, until, new Date(now).toISOString());
      return true;
    } catch (e) {
      /* نسخة تانية سبقتنا في نفس اللحظة → جرّب المسار العادي تحت */
    }
  }
  const expired = !row || !row.locked_until || Date.parse(row.locked_until) <= now;
  if (!expired) return false;
  const res = db.prepare(`UPDATE scheduler_locks SET owner = ?, locked_until = ?, updated_at = ?
    WHERE name = ? AND (locked_until IS NULL OR locked_until <= ?)`)
    .run(INSTANCE_ID, until, new Date(now).toISOString(), key, new Date(now).toISOString());
  return Number(res.changes) === 1;
}

/** بيفك القفل بعد ما المهمة تخلص */
function release(db, name) {
  try {
    db.prepare('UPDATE scheduler_locks SET locked_until = ?, updated_at = ? WHERE name = ? AND owner = ?')
      .run(new Date(0).toISOString(), new Date().toISOString(), String(name).slice(0, 80), INSTANCE_ID);
  } catch (e) { /* مش مشكلة: القفل هينتهي لوحده */ }
}

/** بينفّذ المهمة لو القفل اتحجز، وبيفكّه في كل الحالات */
function withLock(db, name, ttlSeconds, fn) {
  if (!acquire(db, name, ttlSeconds)) return { ran: false, skipped: true };
  try {
    return { ran: true, result: fn() };
  } finally {
    release(db, name);
  }
}

/** حالة الأقفال الحالية (للمراقبة) */
function status(db) {
  const now = Date.now();
  return db.prepare('SELECT name, owner, locked_until FROM scheduler_locks').all().map((r) => ({
    name: r.name,
    owner: r.owner,
    locked_until: r.locked_until,
    held: Boolean(r.locked_until && Date.parse(r.locked_until) > now),
    mine: r.owner === INSTANCE_ID && Boolean(r.locked_until && Date.parse(r.locked_until) > now)
  }));
}

module.exports = { INSTANCE_ID, acquire, release, withLock, status };
