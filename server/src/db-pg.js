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
db.prepare("INSERT INTO meta (key, value) VALUES ('schema.version', '6.1') ON CONFLICT (key) DO NOTHING").run();

/* ترقية آمنة: عمود مستوى المادة + ربط الدكاترة القدامى بجدول الربط */
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS level TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS department TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS level INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('CREATE INDEX IF NOT EXISTS idx_students_level ON students(level)').run(); } catch (e) { /* موجود */ }
try { db.prepare("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS hours DOUBLE PRECISION NOT NULL DEFAULT 1").run(); } catch (e) { /* موجود */ }
try { db.prepare("ALTER TABLE sessions ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'نظري'").run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS warn1_pct INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS warn2_pct INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS deprive_pct INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS planned_theory INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE sessions ADD COLUMN IF NOT EXISTS is_demo INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE excuses ADD COLUMN IF NOT EXISTS is_demo INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE timetable_slots ADD COLUMN IF NOT EXISTS kind TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE letters ADD COLUMN IF NOT EXISTS guardian TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS clinical_required_hours DOUBLE PRECISION').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE letters ADD COLUMN IF NOT EXISTS lecture_id INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE timetable_slots ADD COLUMN IF NOT EXISTS hours DOUBLE PRECISION').run(); } catch (e) { /* موجود */ }
try {
  db.prepare(`CREATE TABLE IF NOT EXISTS outbox (
    id SERIAL PRIMARY KEY, student_id TEXT, lecture_id INTEGER, kind TEXT,
    channel TEXT NOT NULL DEFAULT 'whatsapp', target TEXT, body TEXT,
    created_at TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
    status TEXT NOT NULL DEFAULT 'pending', sent_at TEXT, error TEXT)`).run();
  db.prepare('CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, id)').run();
} catch (e) { console.error('[outbox]', e.message); }
try { db.prepare('ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS is_demo INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE attendance ADD COLUMN IF NOT EXISTS is_demo INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS planned_practical INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE lectures ADD COLUMN IF NOT EXISTS planned_clinical INTEGER').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS bound_device TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS password_hash TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS must_change_password INTEGER').run(); } catch (e) { /* موجود */ }
try {
  db.prepare(`CREATE OR REPLACE FUNCTION audit_append_only() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'audit is append-only'; END; $$ LANGUAGE plpgsql`).run();
  db.prepare('DROP TRIGGER IF EXISTS audit_no_delete ON audit').run();
  db.prepare('CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit FOR EACH ROW EXECUTE FUNCTION audit_append_only()').run();
} catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS title TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS department TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS dept_level TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS national_id_hash TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS national_id_tail TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS first_login_via TEXT').run(); } catch (e) { /* موجود */ }
try { db.prepare('ALTER TABLE students ADD COLUMN IF NOT EXISTS first_login_at TEXT').run(); } catch (e) { /* موجود */ }
try {
  db.prepare(`INSERT INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by)
    SELECT l.id, l.owner_user_id, 1, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS'), 'system'
    FROM lectures l WHERE l.owner_user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = l.id)
    ON CONFLICT (lecture_id, user_id) DO NOTHING`).run();
} catch (e) { console.error('[ترقية] تعذّر ربط الدكاترة بالمواد: ' + e.message); }

const bootstrapAdmin = makeBootstrapAdmin(db);

/** نفس الدالة اللي في نسخة SQLite — قراءة أسماء أعمدة جدول */
function columnsOf(table) {
  return db.prepare(`SELECT column_name AS name FROM information_schema.columns
    WHERE table_name = ? AND table_schema = current_schema() ORDER BY ordinal_position`).all(String(table)).map((c) => c.name);
}

console.log('[قاعدة البيانات] Postgres: ' + DB_PATH);

module.exports = { db, DB_PATH, bootstrapAdmin, columnsOf, backend: 'postgres' };
