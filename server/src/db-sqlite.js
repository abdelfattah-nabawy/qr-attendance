'use strict';
/**
 * قاعدة البيانات (SQLite) + المخطط + الترقية الآمنة لقواعد النسخ السابقة + حساب المدير الأول.
 *
 * الأدوار في جدول users:
 *   admin   — مدير النظام (كل حاجة)
 *   affairs — شئون الطلاب (كشف الطلاب والحسابات فقط)
 *   faculty — عضو هيئة التدريس (مواده وجلساته فقط)
 * الطالب مش في users خالص: حسابه في students ويدخل بالرقم الجامعي + الرقم القومي.
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');
const { makeBootstrapAdmin } = require('./db-shared');

const DB_PATH = config.dbPath;
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/* ---------- جدول الموظفين: الاسم المستخدم فريد داخل الدور، مش على مستوى النظام ----------
   ليه؟ عشان «شئون الطلاب» و«عضو هيئة التدريس» يقدروا يبقى لهم نفس اسم المستخدم
   (زي الحسابات التجريبية 123456789)، والدخول بيتم من بوابة الدور نفسه. */
const usersTable = (name) => `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  password TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'faculty',
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  is_demo INTEGER NOT NULL DEFAULT 0,
  email TEXT,
  last_login_at TEXT,
  password_changed_at TEXT,
  created_by TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (username, role)
)`;

/* ---------- المخطط الأساسي ---------- */
db.exec(usersTable('users'));
db.exec(`
CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_name TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  national_id_tail TEXT,
  national_id_full TEXT,
  national_id_hash TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'admin',
  verified_at TEXT,
  approved_at TEXT,
  approved_by TEXT,
  blocked_at TEXT,
  blocked_by TEXT,
  signup_ip TEXT,
  last_login_at TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  roster_synced_at TEXT,
  mobile TEXT,
  profile_edited_at TEXT,
  national_id_hash_alt TEXT,
  first_login_via TEXT,
  first_login_at TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS lectures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  lecturer TEXT,
  owner_user_id INTEGER REFERENCES users(id),
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  lecture_id INTEGER REFERENCES lectures(id),
  title TEXT NOT NULL,
  hall TEXT,
  lecturer_name TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  token_secret TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  geo_lat REAL,
  geo_lng REAL,
  geo_label TEXT,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  created_by INTEGER REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id),
  checked_at TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'qr',
  device TEXT,
  ip TEXT,
  lat REAL,
  lng REAL,
  distance INTEGER,
  flag TEXT,
  note TEXT,
  UNIQUE (session_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_att_session ON attendance(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_opened ON sessions(opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_owner ON sessions(created_by);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  actor TEXT,
  role TEXT,
  action TEXT NOT NULL,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at DESC);
CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_salt TEXT NOT NULL,
  dev_code TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_codes_email ON email_codes(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_codes_student ON email_codes(student_id, created_at DESC);
CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  to_email TEXT,
  subject TEXT,
  mode TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS setup_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER,
  student_id TEXT,
  label TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by TEXT
);
CREATE TABLE IF NOT EXISTS attendance_voids (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  checked_at TEXT,
  method TEXT,
  device TEXT,
  ip TEXT,
  note TEXT,
  voided_at TEXT NOT NULL,
  void_reason TEXT,
  voided_by TEXT
);
CREATE TABLE IF NOT EXISTS rate_hits (
  token_key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_hits_key ON rate_hits(token_key, ts);

CREATE TABLE IF NOT EXISTS scheduler_locks (
  name TEXT PRIMARY KEY,
  owner TEXT,
  locked_until TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS once_tokens (
  token_key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS help_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  question TEXT NOT NULL,
  matched_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_help_unanswered ON help_questions(matched_id, created_at DESC);

CREATE TABLE IF NOT EXISTS letters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  student_id TEXT NOT NULL,
  lecture_id INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE TABLE IF NOT EXISTS clinical_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE,
  hospital TEXT,
  ward TEXT,
  shift_date TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  hours REAL NOT NULL DEFAULT 0,
  supervisor_user_id INTEGER,
  supervisor_name TEXT,
  group_name TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_by INTEGER,
  created_at TEXT NOT NULL,
  signed_at TEXT,
  signed_by INTEGER,
  signed_by_name TEXT,
  is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_clinical_lecture ON clinical_shifts(lecture_id, shift_date);
CREATE TABLE IF NOT EXISTS clinical_attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shift_id INTEGER NOT NULL REFERENCES clinical_shifts(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  present INTEGER NOT NULL DEFAULT 1,
  hours REAL NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (shift_id, student_id)
);
CREATE TABLE IF NOT EXISTS device_locks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_key TEXT NOT NULL,
  ip TEXT,
  student_id TEXT NOT NULL,
  session_id TEXT,
  locked_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT,
  released_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_locks ON device_locks(device_key, ip, expires_at);
CREATE INDEX IF NOT EXISTS idx_device_locks_open ON device_locks(released_at, expires_at);
`);

/* ---------- كشوف المواد والإنذارات (v4) ----------
   enrollments: الطالب في مادة. الحساب واحد للكلية (students.id = الرقم الجامعي)،
   والانتماء للمادة صف هنا. عشان كده استيراد كشف مادة تانية لنفس الطالب مش بيعمل حساب تاني.
   absence_warnings: إنذار غياب «اتصدر» — مجرد علامة على (المادة + الطالب)،
   والقائمة نفسها بتتحسب لحظيًا من الغياب الفعلي. */
db.exec(`
CREATE TABLE IF NOT EXISTS enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  group_name TEXT,
  roster_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (lecture_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_enroll_lecture ON enrollments(lecture_id);
CREATE INDEX IF NOT EXISTS idx_enroll_student ON enrollments(student_id);

CREATE TABLE IF NOT EXISTS roster_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER,
  student_id TEXT,
  academic_number TEXT,
  kind TEXT NOT NULL,
  kept_value TEXT,
  roster_value TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_conflicts_open ON roster_conflicts(resolved_at, created_at DESC);

CREATE TABLE IF NOT EXISTS auto_warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  level TEXT NOT NULL,
  pct REAL,
  absent_hours REAL,
  total_hours REAL,
  letter_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (lecture_id, student_id, level)
);
CREATE INDEX IF NOT EXISTS idx_auto_warnings_lecture ON auto_warnings(lecture_id);
CREATE TABLE IF NOT EXISTS absence_warnings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL,
  student_id TEXT NOT NULL,
  absence_count INTEGER NOT NULL,
  threshold INTEGER NOT NULL,
  issued_at TEXT NOT NULL,
  issued_by TEXT,
  note TEXT,
  UNIQUE (lecture_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_warnings_lecture ON absence_warnings(lecture_id);
`);

/* ---------- v5: جدول المحاضرات الأسبوعية + إشعارات الطلاب ---------- */
db.exec(`
CREATE TABLE IF NOT EXISTS timetable_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE,
  day_of_week INTEGER NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT,
  hall TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (lecture_id, day_of_week, start_time)
);
CREATE INDEX IF NOT EXISTS idx_slots_day ON timetable_slots(day_of_week, start_time);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT,
  lecture_id INTEGER,
  kind TEXT,
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  target TEXT,
  body TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  status TEXT NOT NULL DEFAULT 'pending',
  sent_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  lecture_id INTEGER,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  absence_count INTEGER,
  threshold INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  read_at TEXT,
  email_status TEXT,
  email_at TEXT,
  UNIQUE (student_id, lecture_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_notif_student ON notifications(student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_unread ON notifications(student_id, read_at);
`);

/* ---------- v6: النسخ الاحتياطي + الملخص الأسبوعي ----------
   backups: فهرس النسخ الموجودة على القرص (الملف نفسه في config.backup.dir).
   weekly_reports: منع تكرار الملخص الأسبوعي — صف واحد لكل (طالب + أسبوع). */
db.exec(`
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'auto',
  format TEXT NOT NULL DEFAULT 'json',
  bytes INTEGER NOT NULL DEFAULT 0,
  tables INTEGER NOT NULL DEFAULT 0,
  rows INTEGER NOT NULL DEFAULT 0,
  checksum TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_backups_created ON backups(created_at DESC);

/* تفريغ النسخة نفسه — على Postgres بيتستخدم فعليًا (القرص هناك مؤقت)،
   وموجود هنا كمان عشان المخططين يفضلوا متطابقين. */
CREATE TABLE IF NOT EXISTS backup_blobs (
  backup_id INTEGER PRIMARY KEY REFERENCES backups(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weekly_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  week_end TEXT,
  sessions INTEGER NOT NULL DEFAULT 0,
  absent INTEGER NOT NULL DEFAULT 0,
  email_status TEXT,
  email_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (student_id, week_start)
);
CREATE INDEX IF NOT EXISTS idx_weekly_week ON weekly_reports(week_start);
`);

/* ---------- v6.1: أكتر من دكتور للمادة + مستوى المادة ----------
   lecture_teachers: الدكاترة المسندين للمادة. واحد منهم أساسي (is_primary = 1)،
   و`lectures.owner_user_id` بيفضل متزامن معاه عشان أي كود قديم يشتغل زي ما هو.
   فصل دكتور = حذف صف هنا بس — الجلسات القديمة بتفضل زي ما هي. */
db.exec(`
CREATE TABLE IF NOT EXISTS lecture_teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lecture_id INTEGER NOT NULL REFERENCES lectures(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  UNIQUE (lecture_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_lecture_teachers_user ON lecture_teachers(user_id);
CREATE INDEX IF NOT EXISTS idx_lecture_teachers_lecture ON lecture_teachers(lecture_id, is_primary);
`);

/* ---------- أدوات الترقية ---------- */
function columnsOf(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function addColumn(table, col, def) {
  if (columnsOf(table).includes(col)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

function uniqueIndexColumns(table) {
  return db.prepare(`PRAGMA index_list(${table})`).all()
    .filter((i) => i.unique)
    .map((i) => db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name));
}

/**
 * النسخة السابقة كان فيها UNIQUE(username) — يعني مستحيل يبقى فيه «شئون طلاب» و«عضو هيئة تدريس»
 * بنفس اسم المستخدم. الترقية بتعيد بناء الجدول بنفس الـ id (فالجلسات القديمة تفضل مربوطة)،
 * وبتحوّل دور lecturer القديم لـ faculty.
 */
function upgradeUsersTable() {
  const single = uniqueIndexColumns('users').some((cols) => cols.length === 1 && cols[0] === 'username');
  if (!single) {
    db.exec("UPDATE users SET role = 'faculty' WHERE role = 'lecturer'");
    return false;
  }
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    db.exec('BEGIN');
    db.exec(usersTable('users_new'));
    db.exec(`INSERT INTO users_new (id, username, password, name, role, active, must_change_password, is_demo, created_at)
      SELECT id, username, password, name,
        CASE WHEN role = 'lecturer' THEN 'faculty' ELSE role END, 1, 0, 0, created_at
      FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_new RENAME TO users');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
  const broken = db.prepare('PRAGMA foreign_key_check').all();
  if (broken.length) console.error('[ترقية] تحذير: مراجع خارجية مكسورة بعد ترقية جدول الموظفين:', broken.slice(0, 5));
  console.log('[ترقية] جدول الموظفين اتحوّل إلى (اسم المستخدم + الدور) — الأدوار القديمة lecturer بقت faculty.');
  return true;
}

(function migrate() {
  upgradeUsersTable();

  /* students: أعمدة النسخ القديمة */
  [
    ['email', 'TEXT'],
    ['email_verified', 'INTEGER NOT NULL DEFAULT 0'],
    ['password', 'TEXT'],
    ['national_id_tail', 'TEXT'],
    ['national_id_full', 'TEXT'],
    ['national_id_hash', 'TEXT'],
    ['status', "TEXT NOT NULL DEFAULT 'active'"],
    ['source', "TEXT NOT NULL DEFAULT 'admin'"],
    ['verified_at', 'TEXT'],
    ['approved_at', 'TEXT'],
    ['approved_by', 'TEXT'],
    ['blocked_at', 'TEXT'],
    ['blocked_by', 'TEXT'],
    ['signup_ip', 'TEXT'],
    ['last_login_at', 'TEXT'],
    ['token_version', 'INTEGER NOT NULL DEFAULT 0'],
    ['failed_logins', 'INTEGER NOT NULL DEFAULT 0'],
    ['locked_until', 'TEXT'],
    ['roster_synced_at', 'TEXT'],
    ['mobile', 'TEXT'],
    ['profile_edited_at', 'TEXT'],
    ['national_id_hash_alt', 'TEXT'],
    ['first_login_via', 'TEXT'],
    ['first_login_at', 'TEXT'],
    ['is_demo', 'INTEGER NOT NULL DEFAULT 0']
  ].forEach(([col, def]) => addColumn('students', col, def));

  /* users: أعمدة الأدوار الجديدة */
  [
    ['active', 'INTEGER NOT NULL DEFAULT 1'],
    ['must_change_password', 'INTEGER NOT NULL DEFAULT 0'],
    ['is_demo', 'INTEGER NOT NULL DEFAULT 0'],
    ['email', 'TEXT'],
    ['last_login_at', 'TEXT'],
    ['password_changed_at', 'TEXT'],
    ['created_by', 'TEXT'],
    ['token_version', 'INTEGER NOT NULL DEFAULT 0']
  ].forEach(([col, def]) => addColumn('users', col, def));

  /* lectures: المادة بقت مسندة لعضو هيئة تدريس */
  addColumn('lectures', 'owner_user_id', 'INTEGER REFERENCES users(id)');
  addColumn('lectures', 'is_demo', 'INTEGER NOT NULL DEFAULT 0');

  /* audit: الدور جزء من كل صف */
  addColumn('audit', 'role', 'TEXT');

  // صفوف قديمة: الحالة تُشتق من active
  db.exec("UPDATE students SET status = CASE WHEN active = 1 THEN 'active' ELSE 'blocked' END WHERE status IS NULL OR status = ''");
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_students_email ON students(lower(email))
    WHERE email IS NOT NULL AND email <> ''`);
  // الرقم القومي مش فريد: ممكن طالبين بنفس الرقم في الكشف (خطأ إدخال أو توأم).
  // التمييز بينهم بيحصل بالرقم الجامعي، فبنخلي الفهرس عادي.
  db.exec('DROP INDEX IF EXISTS idx_students_nid');
  db.exec('CREATE INDEX IF NOT EXISTS idx_students_nid ON students(national_id_hash)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_students_status ON students(status)');

/* ---------- v7: الأقسام + الأعذار ---------- */
db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS excuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  lecture_id INTEGER,
  reason TEXT NOT NULL,
  image_b64 TEXT,
  image_mime TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewed_by TEXT,
  review_note TEXT,
  UNIQUE (student_id, session_id)
);
CREATE INDEX IF NOT EXISTS idx_excuses_status ON excuses(status, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_excuses_student ON excuses(student_id, submitted_at DESC);
`);

  /* v5: جدول المحاضرات الأسبوعية + إشعارات الطلاب */
  addColumn('sessions', 'timetable_slot_id', 'INTEGER');
  addColumn('sessions', 'auto_opened', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_slot ON sessions(timetable_slot_id)');

  /* v6.1: مستوى المادة + ربط الدكاترة القدامى (owner_user_id) بجدول الربط */
  addColumn('lectures', 'level', 'TEXT');
  addColumn('lectures', 'department', 'TEXT');
  addColumn('students', 'level', 'INTEGER');
  addColumn('sessions', 'hours', 'REAL NOT NULL DEFAULT 1');
  addColumn('sessions', 'kind', "TEXT NOT NULL DEFAULT 'نظري'");
  addColumn('lectures', 'warn1_pct', 'INTEGER');
  addColumn('lectures', 'planned_theory', 'INTEGER');
  addColumn('sessions', 'is_demo', 'INTEGER');
  addColumn('excuses', 'is_demo', 'INTEGER');
  addColumn('timetable_slots', 'kind', 'TEXT');
  addColumn('letters', 'guardian', 'TEXT');
  addColumn('lectures', 'clinical_required_hours', 'REAL');
  addColumn('letters', 'lecture_id', 'INTEGER');
  addColumn('timetable_slots', 'hours', 'REAL');
  addColumn('enrollments', 'is_demo', 'INTEGER');
  addColumn('attendance', 'is_demo', 'INTEGER');
  addColumn('lectures', 'planned_practical', 'INTEGER');
  addColumn('lectures', 'planned_clinical', 'INTEGER');
  addColumn('students', 'bound_device', 'TEXT');
  addColumn('students', 'password_hash', 'TEXT');
  addColumn('students', 'must_change_password', 'INTEGER');
  try {
    db.exec(`CREATE TRIGGER IF NOT EXISTS audit_append_only BEFORE DELETE ON audit
      BEGIN SELECT RAISE(ABORT, 'سجل التغييرات للإضافة فقط'); END`);
  } catch (e) { /* موجود */ }
  addColumn('users', 'title', 'TEXT');
  addColumn('users', 'department', 'TEXT');
  addColumn('users', 'dept_level', 'TEXT');
  addColumn('users', 'phone', 'TEXT');
  addColumn('users', 'national_id_hash', 'TEXT');
  addColumn('users', 'national_id_tail', 'TEXT');
  addColumn('lectures', 'warn2_pct', 'INTEGER');
  addColumn('lectures', 'deprive_pct', 'INTEGER');

  /* حد إنذار الغياب: ٣ افتراضيًا، وبيتغيّر من لوحة شئون الطلاب */
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('absence.threshold', '3')").run();

  /* كل مادة ليها owner_user_id من النسخ القديمة بتتضاف لجدول الدكاترة كأساسي */
  db.prepare(`INSERT OR IGNORE INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by)
    SELECT id, owner_user_id, 1, datetime('now'), 'system' FROM lectures WHERE owner_user_id IS NOT NULL`).run();
})();

/* ---------- حساب المدير الأول ---------- */
const bootstrapAdmin = makeBootstrapAdmin(db);

module.exports = { db, DB_PATH, bootstrapAdmin, columnsOf, backend: 'sqlite' };
