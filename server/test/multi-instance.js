'use strict';
/* الاستعداد لأكتر من نسخة: أقفال المهام المجدولة، والحالة المشتركة (حد المحاولات والقيم لمرة واحدة). */
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DATABASE_PATH = path.join(os.tmpdir(), 'hudoor-mi-' + Date.now() + '.db');
process.env.APP_SECRET = process.env.APP_SECRET || 'mi-secret-mi-secret-0123456789abc';
delete process.env.DATABASE_URL;

const { db } = require('../src/db');
const Locks = require('../src/locks');
const rl = require('../src/ratelimit');
const U = require('../src/users');

let pass = 0;
const ok = (cond, label) => { if (!cond) { console.error('❌ ' + label); process.exitCode = 1; return; } pass += 1; console.log('  ✓ ' + label); };

/* ---------- أقفال المهام المجدولة ---------- */
ok(Locks.acquire(db, 'backup-daily', 60) === true, 'النسخة الأولى بتحجز القفل');
ok(Locks.acquire(db, 'backup-daily', 60) === false, 'نسخة تانية مابتقدرش تحجز نفس القفل');

let ran = 0;
const second = Locks.withLock(db, 'backup-daily', 60, () => { ran += 1; });
ok(second.skipped === true && ran === 0, 'المهمة اليومية مابتتنفّذش على النسخة التانية');

Locks.release(db, 'backup-daily');
const again = Locks.withLock(db, 'backup-daily', 60, () => { ran += 1; return 'done'; });
ok(again.ran === true && ran === 1 && again.result === 'done', 'بعد فك القفل المهمة بتتنفّذ تاني');

/* القفل المنتهي بيتاخد */
db.prepare('UPDATE scheduler_locks SET owner = ?, locked_until = ? WHERE name = ?')
  .run('instance-old', new Date(Date.now() - 5000).toISOString(), 'backup-daily');
ok(Locks.acquire(db, 'backup-daily', 60) === true, 'القفل المنتهي بيتاخد من النسخة اللي سابته');

const st = Locks.status(db);
ok(st.some((l) => l.name === 'backup-daily' && l.held && l.mine), 'حالة الأقفال بتوضّح مين ماسك القفل');

/* ---------- حد المحاولات مشترك ---------- */
rl.reset('login:test-ip');
ok(rl.hit('login:test-ip', 2, 60000).ok, 'المحاولة الأولى مسموحة');
ok(rl.hit('login:test-ip', 2, 60000).ok, 'المحاولة التانية مسموحة');
const third = rl.hit('login:test-ip', 2, 60000);
ok(third.ok === false && third.retryAfter > 0, 'المحاولة التالتة مرفوضة — الحد واحد مهما كان عدد النسخ');
ok(rl.peek('login:test-ip', 2, 60000).ok === false, 'الفحص بدون تسجيل بيقرا نفس الحالة');
rl.reset('login:test-ip');
ok(rl.peek('login:test-ip', 2, 60000).ok === true, 'إعادة الضبط بتشتغل');

/* ---------- القيم لمرة واحدة (كلمة مرور مؤقتة) ---------- */
const key = U.putOnce({ user: 'doctor1', pass: 'Temp-1234' });
const first = U.takeOnce(key);
ok(first && first.user === 'doctor1', 'القيمة لمرة واحدة بتتقري من أي نسخة');
ok(U.takeOnce(key) === null, 'ومابتتقريش مرتين');
ok(U.takeOnce('مفتاح-مش-موجود') === null, 'مفتاح غير موجود بيرجّع null');

/* ---------- الجداول موجودة في القاعدتين ---------- */
['scheduler_locks', 'rate_hits', 'once_tokens'].forEach((t) => {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(t);
  ok(Boolean(row), `جدول ${t} موجود`);
});
const pgSchema = require('../src/schema-pg').PG_SCHEMA.join('\n');
['scheduler_locks', 'rate_hits', 'once_tokens'].forEach((t) => {
  ok(pgSchema.includes(t), `جدول ${t} موجود في مخطط Postgres`);
});

console.log(`\n✅  نجح ${pass} · فشل ${process.exitCode ? 1 : 0}`);
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch (e) { /* */ }
