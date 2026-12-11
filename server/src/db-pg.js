'use strict';
/**
 * قاعدة البيانات على Postgres (الإنتاج) — نفس واجهة نسخة SQLite بالظبط.
 *
 * ليه Postgres؟ على استضافة مجانية زي Render، القرص المؤقت بيتمسح مع كل
 * إعادة نشر أو نوم للتطبيق، فالبيانات كانت بتضيع. Postgres (Neon / Supabase
 * free tier) بيفضل شغال بره التطبيق، فالحضور والكشوف بتفضل موجودة.
 *
 * التفعيل: حط DATABASE_URL في البيئة. لو مش موجود، التطبيق بيشتغل على SQLite
 * محليًا زي الأول — نفس الكود، نفس الجداول، نفس الاختبارات.
 */
const { createPgDb } = require('./pg');
const { PG_SCHEMA } = require('./schema-pg');
const { makeBootstrapAdmin } = require('./db-shared');
const config = require('./config');

function describe(url) {
  try {
    const u = new URL(url);
    return `postgres://${u.hostname}${u.port ? ':' + u.port : ''}${u.pathname}`;
  } catch (e) {
    return 'postgres';
  }
}

const DB_PATH = describe(config.databaseUrl);

const db = createPgDb(config.databaseUrl, PG_SCHEMA);

/* قيم افتراضية لازم تكون موجودة في كل قاعدة جديدة */
db.prepare("INSERT INTO meta (key, value) VALUES ('absence.threshold', '3') ON CONFLICT (key) DO NOTHING").run();
db.prepare("INSERT INTO meta (key, value) VALUES ('schema.version', '5') ON CONFLICT (key) DO NOTHING").run();

const bootstrapAdmin = makeBootstrapAdmin(db);

/** نفس الدالة اللي في نسخة SQLite — قراءة أسماء أعمدة جدول */
function columnsOf(table) {
  return db.prepare(`SELECT column_name AS name FROM information_schema.columns
    WHERE table_name = ? AND table_schema = current_schema() ORDER BY ordinal_position`).all(String(table)).map((c) => c.name);
}

console.log('[قاعدة البيانات] Postgres: ' + DB_PATH);

module.exports = { db, DB_PATH, bootstrapAdmin, columnsOf, backend: 'postgres' };
