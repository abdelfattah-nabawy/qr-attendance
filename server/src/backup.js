'use strict';
/**
 * النسخ الاحتياطي (v6): نسخة كاملة من بيانات التطبيق مرة كل يوم، بيتحفظ آخر ١٤ نسخة،
 * وبتنزل من لوحة المدير بضغطة، والاسترجاع بضغطة كمان.
 *
 * ليه مش pg_dump؟ على الاستضافة المجانية (Render / Neon) مفيش أدوات Postgres مثبتة،
 * ولا نقدر نضمن نسخة الأداة نفسها. فبنعمل «تفريغ منطقي» بنفس الكود: كل جدول بيتقرأ
 * صفوفًا ويُكتب في ملف JSON. نفس الطريقة شغالة على القاعدتين، ومفيش أي أداة خارجية.
 *
 * SQLite: الملف نفسه بيتنسخ (بعد ما نفضّي الـ WAL، عشان النسخة تبقى كاملة)،
 *          والاسترجاع بيقرأ من الملف المنسوخ ويحوّله لنفس شكل التفريغ المنطقي.
 *
 * الملفات بتتحفظ في config.backup.dir (BACKUP_DIR)، والصفوف في جدول backups.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const Locks = require('./locks');
const { db, DB_PATH, backend, columnsOf } = require('./db');
const audit = require('./audit');
const clock = require('./clock');

/** ترتيب الإدخال: الأب قبل الابن (المفاتيح الأجنبية). الحذف بالعكس. */
const APPEND_ONLY = new Set(['audit']);

const TABLES = [
  'users',
  'students',
  'lectures',
  'enrollments',
  'timetable_slots',
  'sessions',
  'attendance',
  'absence_warnings',
  'notifications',
  'roster_conflicts',
  'weekly_reports',
  'meta',
  'audit'
];

const FORMAT = 'hudoor-backup';
const FORMAT_VERSION = 1;
const CHUNK = 100;

const nowIso = () => new Date().toISOString();

function dir() {
  fs.mkdirSync(config.backup.dir, { recursive: true });
  return config.backup.dir;
}

function filePath(row) {
  return path.join(config.backup.dir, path.basename(String(row.file_name || '')));
}

/* ---------- تخزين التفريغ جوّه القاعدة ----------
 * على الاستضافة المجانية (Render) القرص مؤقت: كل نشر أو إعادة تشغيل بيمسح مجلد
 * النسخ، وصف النسخة بيفضل في جدول backups من غير ملف — فالاسترجاع يستحيل بعد أي
 * نشر. عشان كده على Postgres بنحفظ نص النسخة (JSON) في backup_blobs كمان،
 * والقراءة بتجرّب الملف الأول وبعدين القاعدة. */

function storePayload(backupId, text) {
  try {
    db.prepare(`INSERT INTO backup_blobs (backup_id, payload, bytes, created_at) VALUES (?,?,?,?)
      ON CONFLICT (backup_id) DO UPDATE SET payload = excluded.payload, bytes = excluded.bytes`)
      .run(Number(backupId), text, Buffer.byteLength(text), nowIso());
    return true;
  } catch (e) {
    console.error('[نسخ احتياطي] تعذّر حفظ النسخة في القاعدة: ' + e.message);
    return false;
  }
}

/** نص النسخة المحفوظ في القاعدة، أو null لو مش موجود (نسخة قديمة قبل التخزين) */
function storedPayload(id) {
  try {
    const row = db.prepare('SELECT payload FROM backup_blobs WHERE backup_id = ?').get(Number(id));
    return row && row.payload ? String(row.payload) : null;
  } catch (e) {
    return null;
  }
}

function storedIds() {
  try {
    return new Set(db.prepare('SELECT backup_id FROM backup_blobs').all().map((r) => Number(r.backup_id)));
  } catch (e) {
    return new Set();
  }
}

/** بيمسح ملف النسخة وملفات WAL/SHM اللي SQLite بيعملها جنبه (لو موجودة) */
function removeFiles(row) {
  const base = filePath(row);
  [base, base + '-wal', base + '-shm'].forEach((f) => {
    try { fs.unlinkSync(f); } catch (e) { /* مش موجود */ }
  });
}

function deleteBlob(id) {
  try { db.prepare('DELETE FROM backup_blobs WHERE backup_id = ?').run(Number(id)); } catch (e) { /* ignore */ }
}

/* ---------- قراءة الجداول ---------- */
function readTable(table) {
  const columns = columnsOf(table);
  if (!columns.length) return null;
  const rows = db.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all()
    .map((r) => columns.map((c) => (r[c] === undefined ? null : r[c])));
  return { columns, rows };
}

function readAll() {
  const tables = {};
  let rowCount = 0;
  TABLES.forEach((t) => {
    const data = readTable(t);
    if (!data) return;
    tables[t] = data;
    rowCount += data.rows.length;
  });
  return { tables, rowCount };
}

/* ---------- إنشاء نسخة ---------- */
/**
 * طابع زمني في اسم الملف: ثانية + مللي ثانية + ٤ حروف عشوائية.
 * من غيرها نسختين في نفس الثانية بياخدوا نفس الاسم، فبعضهم بيمسح ملف التاني.
 */
function stamp(date = new Date()) {
  const base = String(date.toISOString()).replace(/[:.]/g, '-').replace('T', '_').slice(0, 23);
  return base + '-' + crypto.randomBytes(2).toString('hex');
}

function writeText(file, text) {
  fs.writeFileSync(file, text, 'utf8');
  return { bytes: Buffer.byteLength(text), checksum: crypto.createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

function writeJson(file, payload) {
  return writeText(file, JSON.stringify(payload));
}

/**
 * بينشئ نسخة جديدة. kind: 'auto' | 'manual' | 'pre-restore'
 * بيرجّع صف النسخة من جدول backups.
 */
function createBackup({ kind = 'manual', actor = null, note = null } = {}) {
  dir();
  const at = nowIso();
  const rowsTotal = readAll();
  let fileName;
  let meta;
  let payloadText = null;

  if (backend === 'sqlite') {
    /* نسخة الملف: نفضّي الـ WAL الأول عشان كل الصفوف تبقى جوه الملف */
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (e) { /* مش مشكلة: بنكمل */ }
    fileName = `hudoor-${stamp(new Date(at))}-${kind}.db`;
    const target = path.join(config.backup.dir, fileName);
    fs.copyFileSync(DB_PATH, target);
    const buf = fs.readFileSync(target);
    meta = { bytes: buf.length, checksum: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) };
  } else {
    fileName = `hudoor-${stamp(new Date(at))}-${kind}.json`;
    const target = path.join(config.backup.dir, fileName);
    payloadText = JSON.stringify({
      format: FORMAT,
      version: FORMAT_VERSION,
      backend,
      created_at: at,
      tables: rowsTotal.tables
    });
    meta = writeText(target, payloadText);
  }

  const info = db.prepare(`INSERT INTO backups (file_name, kind, format, bytes, tables, rows, checksum, note, created_at, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(fileName, kind, backend === 'sqlite' ? 'sqlite-file' : 'json',
      meta.bytes, Object.keys(rowsTotal.tables).length, rowsTotal.rowCount, meta.checksum, note, at,
      actor && actor.username ? String(actor.username) : 'system');

  /* على Postgres: نفس النسخة بتتحفظ جوه القاعدة كمان، عشان تعيش بعد النشر */
  if (payloadText && backend !== 'sqlite') storePayload(info.lastInsertRowid, payloadText);

  audit.log(db, actor || { username: 'system', role: 'system' }, 'backup.create',
    `${fileName} (${Object.keys(rowsTotal.tables).length} جدول، ${rowsTotal.rowCount} صف)`);

  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(info.lastInsertRowid);
  prune();
  return row;
}

/** بيحتفظ بآخر config.backup.keep نسخة، وبيحذف الأقدم (ملف + صف) */
function prune() {
  const keep = Math.max(1, Number(config.backup.keep) || 14);
  const extra = db.prepare('SELECT * FROM backups ORDER BY created_at DESC, id DESC LIMIT 500').all().slice(keep);
  let removed = 0;
  extra.forEach((row) => {
    removeFiles(row);
    deleteBlob(row.id);
    db.prepare('DELETE FROM backups WHERE id = ?').run(row.id);
    removed++;
  });
  if (removed) audit.log(db, { username: 'system', role: 'system' }, 'backup.prune', String(removed));
  return removed;
}

/* ---------- قراءة نسخة ---------- */
/**
 * بيرجّع { tables: { name: { columns, rows } } } من أي نوع نسخة.
 * الملف الأول (أسرع)، ولو اتمسح — زي بعد أي نشر على Render — بنقرا النسخة
 * المحفوظة جوّه القاعدة. النسخة القديمة اللي ملهاش الاتنين بترجع خطأ مفهوم.
 */
function readDump(row) {
  const file = filePath(row);
  if (!fs.existsSync(file)) {
    const stored = storedPayload(row.id);
    if (!stored) throw new Error('ملف النسخة مش موجود على القرص، ومفيش نسخة محفوظة في القاعدة: ' + row.file_name);
    let payload;
    try { payload = JSON.parse(stored); } catch (e) { throw new Error('النسخة المحفوظة في القاعدة تالفة: ' + e.message); }
    if (!payload || payload.format !== FORMAT) throw new Error('النسخة المحفوظة في القاعدة مش نسخة حضور صالحة.');
    return { tables: payload.tables || {} };
  }

  if (String(row.format) === 'sqlite-file' || /\.db$/i.test(String(row.file_name))) {
    const Database = require('better-sqlite3');
    const src = new Database(file, { readonly: true });
    try {
      const out = {};
      TABLES.forEach((t) => {
        let columns = [];
        try {
          columns = src.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
        } catch (e) { columns = []; }
        if (!columns.length) return;
        const rows = src.prepare(`SELECT ${columns.join(', ')} FROM ${t}`).all()
          .map((r) => columns.map((c) => (r[c] === undefined ? null : r[c])));
        out[t] = { columns, rows };
      });
      return { tables: out };
    } finally {
      src.close();
    }
  }

  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!payload || payload.format !== FORMAT) throw new Error('الملف مش نسخة حضور صالحة.');
  return { tables: payload.tables || {} };
}

/**
 * على Postgres: التسلسلات اللي بتملأ عمود id — الجداول اللي مفتاحها نص (زي students و sessions)
 * مفيش لها تسلسل خالص، ولو حاولنا نضبطه بنضرب خطأ. فبنسأل القاعدة مرة واحدة قبل المعاملة،
 * عشان الحساب يبان بره الـ transaction وما يوقفّهاش لو حصلت مشكلة.
 */
function pgIdSequences() {
  const out = [];
  TABLES.forEach((t) => {
    if (!columnsOf(t).includes('id')) return;
    try {
      const row = db.prepare("SELECT pg_get_serial_sequence(?, 'id') AS seq").get(t);
      if (row && row.seq) out.push({ table: t, seq: row.seq });
    } catch (e) {
      console.error('[نسخ احتياطي] تعذّر قراءة تسلسل ' + t + ': ' + e.message);
    }
  });
  return out;
}

/**
 * بيطبّق التفريغ على القاعدة الحالية: بيمسح صفوف الجداول المستهدفة ويكتب صفوف النسخة.
 * بيستخدم أعمدة الجدول الحالية (تقاطعها مع أعمدة النسخة) — فنسخة أقدم/أحدث بتشتغل.
 */
function applyDump(dump) {
  const summary = { tables: 0, rows: 0, skipped: [] };
  const isSqlite = backend === 'sqlite';
  if (isSqlite) { try { db.pragma('foreign_keys = OFF'); } catch (e) { /* ignore */ } }
  /* Postgres: الكتابة برقم صريح مش بتحرّك الـ sequence، فلازم نظبطه على أكبر رقم موجود.
     بنجيب قائمة التسلسلات الأول (قراءة بس) قبل ما نبدأ المعاملة. */
  const sequences = isSqlite ? [] : pgIdSequences();

  /* كل جدول في savepoint لوحده: لو تسلسل واحد فشل، الباقي بيكمّل والاسترجاع ما بيفشلش كله. */
  const resetSequence = ({ table, seq }) => {
    db.raw.query('SAVEPOINT backup_seq', []);
    try {
      db.prepare(`SELECT setval(?::regclass, (SELECT COALESCE(MAX(id), 0) + 1 FROM ${table}), false)`).run(seq);
      db.raw.query('RELEASE SAVEPOINT backup_seq', []);
    } catch (e) {
      try { db.raw.query('ROLLBACK TO SAVEPOINT backup_seq', []); } catch (e2) { /* ignore */ }
      console.error('[نسخ احتياطي] تعذّر ضبط التسلسل في ' + table + ': ' + e.message);
    }
  };

  /* سجل التغييرات للإضافة بس — الاسترجاع مابيمسحوش ومابيكتبش فيه من النسخة،
     عشان يفضل أثر كامل لكل عملية حتى بعد الرجوع لنسخة قديمة. */
  const run = () => {
    [...TABLES].reverse().forEach((t) => {
      if (APPEND_ONLY.has(t)) return;
      const live = columnsOf(t);
      if (!live.length) return;
      db.prepare(`DELETE FROM ${t}`).run();
    });

    TABLES.forEach((t) => {
      if (APPEND_ONLY.has(t)) { summary.skipped.push(t); return; }
      const data = dump.tables[t];
      const live = columnsOf(t);
      if (!live.length) return;
      if (!data || !Array.isArray(data.rows) || !data.rows.length) return;
      const idx = data.columns.map((c) => live.indexOf(c));
      const columns = data.columns.filter((c) => live.includes(c));
      if (!columns.length) { summary.skipped.push(t); return; }
      const keep = idx.filter((i) => i >= 0);
      const placeholders = '(' + columns.map(() => '?').join(',') + ')';
      const stmt = db.prepare(`INSERT INTO ${t} (${columns.join(', ')}) VALUES ${placeholders}`);
      for (let i = 0; i < data.rows.length; i += CHUNK) {
        data.rows.slice(i, i + CHUNK).forEach((r) => {
          stmt.run(...keep.map((j) => (r[j] === undefined ? null : r[j])));
        });
      }
      summary.tables++;
      summary.rows += data.rows.length;
    });

    /* Postgres: الأرقام التلقائية بتتقدّم لوحدها؛ الكتابة برقم صريح مش بتحرّك الـ sequence،
       فلازم نظبطه على أكبر رقم موجود — وإلا أول إدخال جديد يصطدم برقم قديم. */
    if (!isSqlite) sequences.forEach(resetSequence);
  };

  try {
    db.transaction(run)();
  } finally {
    if (isSqlite) {
      try { db.pragma('foreign_keys = ON'); } catch (e) { /* ignore */ }
    }
  }

  if (isSqlite) {
    try {
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length) console.error('[نسخ احتياطي] تحذير: مراجع خارجية مكسورة بعد الاسترجاع:', broken.slice(0, 5));
    } catch (e) { /* ignore */ }
  }
  return summary;
}

/**
 * استرجاع نسخة: بينشئ نسخة أمان من الوضع الحالي الأول، بعدين بيطبّق النسخة المختارة.
 * بيرجّع { ok, backup, safety, applied }
 */
function restore(id, actor) {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, error: 'النسخة غير موجودة.' };
  let dump;
  try {
    dump = readDump(row);
  } catch (err) {
    return { ok: false, error: 'تعذّر قراءة ملف النسخة: ' + err.message };
  }
  const safety = createBackup({ kind: 'pre-restore', actor, note: 'قبل استرجاع ' + row.file_name });
  const applied = applyDump(dump);
  audit.log(db, actor, 'backup.restore', `${row.file_name} (${applied.rows} صف)`);
  return { ok: true, backup: row, safety, applied };
}

function remove(id, actor) {
  const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, error: 'النسخة غير موجودة.' };
  removeFiles(row);
  deleteBlob(row.id);
  db.prepare('DELETE FROM backups WHERE id = ?').run(row.id);
  audit.log(db, actor, 'backup.delete', row.file_name);
  return { ok: true, row };
}

/** exists: النسخة متاحة للاسترجاع — ملف على القرص أو محفوظة في القاعدة */
function list() {
  const stored = storedIds();
  return db.prepare('SELECT * FROM backups ORDER BY created_at DESC, id DESC LIMIT 200').all()
    .map((r) => ({
      ...r,
      in_db: stored.has(Number(r.id)),
      exists: fs.existsSync(filePath(r)) || stored.has(Number(r.id))
    }));
}

function last(kind = null) {
  const row = kind
    ? db.prepare('SELECT * FROM backups WHERE kind = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(kind)
    : db.prepare('SELECT * FROM backups ORDER BY created_at DESC, id DESC LIMIT 1').get();
  return row || null;
}

/* ---------- الجدولة اليومية ---------- */
/** هل النهاردة (بتوقيت الكلية) فاتت ساعة النسخ ولسه مفيش نسخة تلقائية؟ */
function isDue(now = new Date()) {
  if (!config.backup.enabled) return false;
  const local = clock.localNow(now);
  if (local.hour < config.backup.hour) return false;
  const lastAuto = last('auto');
  if (!lastAuto) return true;
  return String(lastAuto.created_at).slice(0, 10) !== local.date;
}

/** بينفّذ النسخة لو مستحقة — بيستخدمه المؤقّت وفحص بدء التشغيل */
function runIfDue(now = new Date()) {
  if (!isDue(now)) return null;
  /* قفل في قاعدة البيانات: لو فيه أكتر من نسخة شغالة، واحدة بس بتعمل النسخة */
  const lock = Locks.withLock(db, 'backup-daily', 1800, () => {
    if (!isDue(new Date())) return null;
    try {
      return createBackup({ kind: 'auto', actor: { username: 'system', role: 'system' }, note: 'نسخة يومية' });
    } catch (err) {
      console.error('[نسخ احتياطي] فشل إنشاء النسخة اليومية: ' + err.message);
      return null;
    }
  });
  return lock.ran ? lock.result : null;
}

let timer = null;
const TICK_MS = Math.max(60, Number(process.env.BACKUP_TICK_SECONDS || 600)) * 1000;

function start() {
  if (!config.backup.enabled) {
    console.log('[نسخ احتياطي] مقفول (BACKUP_ENABLED=0).');
    return;
  }
  runIfDue();
  if (timer) return;
  timer = setInterval(() => { runIfDue(); }, TICK_MS);
  if (timer.unref) timer.unref();
  console.log(`[نسخ احتياطي] نسخة يومية الساعة ${config.backup.hour}:00 (${config.tz}) — بنحتفظ بآخر ${config.backup.keep}، المجلد: ${config.backup.dir}`);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

function status(now = new Date()) {
  const rows = list();
  return {
    enabled: config.backup.enabled,
    dir: config.backup.dir,
    keep: config.backup.keep,
    hour: config.backup.hour,
    backend,
    count: rows.length,
    last: rows[0] || null,
    due: isDue(now),
    next_at: dueLabel(now)
  };
}

function dueLabel(now = new Date()) {
  const local = clock.localNow(now);
  if (local.hour < config.backup.hour) return `النهاردة الساعة ${config.backup.hour}:00`;
  return `بكرة الساعة ${config.backup.hour}:00`;
}

module.exports = {
  TABLES, FORMAT, dir, filePath, createBackup, prune, list, last, readDump, applyDump, restore, remove,
  isDue, runIfDue, start, stop, status, stamp, storedPayload
};
