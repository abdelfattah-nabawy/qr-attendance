'use strict';
/**
 * إدارة المواد (v6.1): تعديل بيانات المادة، وأكتر من عضو هيئة تدريس مسؤول عنها.
 *
 * القواعد:
 *  - المادة ليها **أكتر من دكتور**، وواحد منهم **أساسي** (primary).
 *  - الأساسي هو اللي اسمه بيطلع على كشف PDF، واللي الجلسة التلقائية بتتفتح باسمه،
 *    وهو اللي بيفضل `lectures.owner_user_id` عشان أي كود قديم يشتغل زي ما هو.
 *  - كل الدكاترة المسندين ليهم المادة بيشوفوها هي وجلساتها وتقاريرها.
 *  - **فصل دكتور من مادة مش بيمسح جلساته القديمة**: الجلسات مرتبطة بالمادة وباللي فتحها
 *    (`sessions.created_by`)، والفصل بيشيل الربط بس.
 */
const { db } = require('./db');
const audit = require('./audit');
const U = require('./users');

const nowIso = () => new Date().toISOString();

/* ---------- قراءات ---------- */
const getLecture = (id) => db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(id));

function teachersOf(lectureId) {
  return db.prepare(`SELECT t.id AS link_id, t.is_primary, t.created_at AS added_at,
      u.id AS user_id, u.name, u.username, u.role, u.active, u.is_demo
    FROM lecture_teachers t JOIN users u ON u.id = t.user_id
    WHERE t.lecture_id = ?
    ORDER BY t.is_primary DESC, u.name`).all(Number(lectureId));
}

/** المواد اللي المستخدم مسند لها (أساسي أو مشارك) */
function coursesOf(userId) {
  return db.prepare(`SELECT DISTINCT l.id FROM lectures l
    WHERE l.owner_user_id = ?
       OR EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = l.id AND t.user_id = ?)`).all(Number(userId), Number(userId))
    .map((r) => r.id);
}

function teaches(lectureId, userId) {
  if (!userId) return false;
  const row = db.prepare('SELECT 1 AS ok FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?')
    .get(Number(lectureId), Number(userId));
  if (row) return true;
  const lecture = getLecture(lectureId);
  return !!lecture && Number(lecture.owner_user_id) === Number(userId);
}

function list({ userId = null } = {}) {
  let sql = `SELECT l.*, u.name AS owner_name,
      (SELECT COUNT(*) FROM lecture_teachers t WHERE t.lecture_id = l.id) AS teachers_count,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = l.id) AS roster_count,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id) AS sessions_count
    FROM lectures l LEFT JOIN users u ON u.id = l.owner_user_id`;
  const params = [];
  if (userId) {
    sql += ` WHERE l.owner_user_id = ?
      OR EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = l.id AND t.user_id = ?)`;
    params.push(Number(userId), Number(userId));
  }
  sql += ' ORDER BY l.code';
  return db.prepare(sql).all(...params);
}

/* ---------- تعديل بيانات المادة ---------- */
function update(id, patch, actor) {
  const lecture = getLecture(id);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };

  const code = patch.code !== undefined ? String(patch.code).trim().slice(0, 20) : lecture.code;
  const name = patch.name !== undefined ? String(patch.name).replace(/\s+/g, ' ').trim().slice(0, 120) : lecture.name;
  const level = patch.level !== undefined ? (String(patch.level).trim().slice(0, 40) || null) : lecture.level;
  const department = patch.department !== undefined ? (String(patch.department).trim().slice(0, 80) || null) : lecture.department;
  const planned = (key) => {
    if (patch[key] === undefined) return lecture[key] == null ? null : Number(lecture[key]);
    const n = Number(String(patch[key]).trim());
    return Number.isFinite(n) && n > 0 ? Math.min(400, Math.round(n)) : null;
  };

  if (!code) return { ok: false, error: 'كود المادة مطلوب.' };
  if (!name) return { ok: false, error: 'اسم المادة مطلوب.' };

  const clash = db.prepare('SELECT id, code FROM lectures WHERE lower(code) = lower(?) AND id <> ? LIMIT 1').get(code, lecture.id);
  if (clash) return { ok: false, error: 'الكود ده مستخدم لمادة تانية (' + clash.code + ').' };

  const clinicalReq = (() => {
    if (patch.clinical_required_hours === undefined) {
      return lecture.clinical_required_hours == null ? null : Number(lecture.clinical_required_hours);
    }
    const n = Number(String(patch.clinical_required_hours).trim());
    return Number.isFinite(n) && n > 0 ? Math.min(2000, Math.round(n * 10) / 10) : null;
  })();

  const changes = [];
  if (Number(clinicalReq || 0) !== Number(lecture.clinical_required_hours || 0)) {
    changes.push('الساعات الإكلينيكية المطلوبة: ' + (lecture.clinical_required_hours || '—') + ' → ' + (clinicalReq || '—'));
  }
  if (code !== lecture.code) changes.push('الكود: ' + lecture.code + ' → ' + code);
  if (name !== lecture.name) changes.push('الاسم: ' + lecture.name + ' → ' + name);
  if ((level || null) !== (lecture.level || null)) changes.push('المستوى: ' + (lecture.level || '—') + ' → ' + (level || '—'));
  if ((department || null) !== (lecture.department || null)) changes.push('القسم: ' + (lecture.department || '—') + ' → ' + (department || '—'));
  if (!changes.length) return { ok: true, lecture, changed: false, changes };

  db.prepare(`UPDATE lectures SET code = ?, name = ?, level = ?, department = ?,
      planned_theory = ?, planned_practical = ?, planned_clinical = ?, clinical_required_hours = ? WHERE id = ?`)
    .run(code, name, level, department, planned('planned_theory'), planned('planned_practical'),
      planned('planned_clinical'), clinicalReq, lecture.id);
  audit.log(db, actor, 'course.edit', lecture.id + ' — ' + changes.join(' · '));
  return { ok: true, lecture: getLecture(lecture.id), changed: true, changes };
}

/* ---------- الدكاترة ---------- */
function syncOwner(lectureId) {
  const primary = db.prepare(`SELECT u.id, u.name FROM lecture_teachers t JOIN users u ON u.id = t.user_id
    WHERE t.lecture_id = ? AND t.is_primary = 1 LIMIT 1`).get(Number(lectureId));
  const lecture = getLecture(lectureId);
  if (!lecture) return null;
  if (primary) {
    db.prepare('UPDATE lectures SET owner_user_id = ?, lecturer = ? WHERE id = ?').run(primary.id, primary.name, lecture.id);
    return primary;
  }
  db.prepare('UPDATE lectures SET owner_user_id = NULL WHERE id = ?').run(lecture.id);
  return null;
}

/** إضافة دكتور للمادة. أول دكتور بيبقى أساسي تلقائيًا. */
function addTeacher(lectureId, userId, { primary = false } = {}, actor) {
  const lecture = getLecture(lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const user = U.byId(Number(userId));
  if (!user || user.role !== 'faculty') return { ok: false, error: 'اختار عضو هيئة تدريس.' };
  if (!user.active) return { ok: false, error: 'حساب عضو هيئة التدريس موقوف — فعّله الأول.' };

  const exists = db.prepare('SELECT * FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?').get(lecture.id, user.id);
  if (exists) return { ok: false, error: 'الدكتور ده مسند للمادة بالفعل.' };

  const any = db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE lecture_id = ?').get(lecture.id).n;
  const makePrimary = !!primary || Number(any) === 0;

  const tx = db.transaction(() => {
    if (makePrimary) db.prepare('UPDATE lecture_teachers SET is_primary = 0 WHERE lecture_id = ?').run(lecture.id);
    db.prepare('INSERT INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by) VALUES (?,?,?,?,?)')
      .run(lecture.id, user.id, makePrimary ? 1 : 0, nowIso(), actor && actor.username ? actor.username : null);
    if (makePrimary) syncOwner(lecture.id);
    audit.log(db, actor, 'course.teacher.add', `${lecture.code} ← ${user.username}${makePrimary ? ' (أساسي)' : ''}`);
  });
  tx();
  return { ok: true, user, primary: makePrimary };
}

/**
 * فصل دكتور عن المادة. **الجلسات القديمة مش بتتمسح** — بتفضل مربوطة بالمادة
 * وباللي فتحها. لو كان هو الأساسي، بنرقّي أول دكتور تاني.
 */
function removeTeacher(lectureId, userId, actor) {
  const lecture = getLecture(lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const user = U.byId(Number(userId));
  const link = db.prepare('SELECT * FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?')
    .get(lecture.id, Number(userId));
  if (!link) return { ok: false, error: 'الدكتور مش مسند للمادة دي.' };

  const sessionsBefore = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ?').get(lecture.id).n;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM lecture_teachers WHERE id = ?').run(link.id);
    if (Number(link.is_primary) === 1) {
      const next = db.prepare('SELECT * FROM lecture_teachers WHERE lecture_id = ? ORDER BY id LIMIT 1').get(lecture.id);
      if (next) {
        db.prepare('UPDATE lecture_teachers SET is_primary = 1 WHERE id = ?').run(next.id);
      }
      syncOwner(lecture.id);
    }
    audit.log(db, actor, 'course.teacher.remove', `${lecture.code} ✕ ${user ? user.username : userId}`);
  });
  tx();
  const sessionsAfter = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ?').get(lecture.id).n;
  return { ok: true, user, sessionsBefore, sessionsAfter };
}

function setPrimary(lectureId, userId, actor) {
  const lecture = getLecture(lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const link = db.prepare('SELECT * FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?')
    .get(lecture.id, Number(userId));
  if (!link) return { ok: false, error: 'الدكتور مش مسند للمادة دي.' };
  const tx = db.transaction(() => {
    db.prepare('UPDATE lecture_teachers SET is_primary = 0 WHERE lecture_id = ?').run(lecture.id);
    db.prepare('UPDATE lecture_teachers SET is_primary = 1 WHERE id = ?').run(link.id);
    syncOwner(lecture.id);
    audit.log(db, actor, 'course.teacher.primary', `${lecture.code} → ${userId}`);
  });
  tx();
  return { ok: true };
}

/** ربط دكتور أساسي عند إنشاء مادة (بيستخدمه مسار /lectures) */
function attachOwner(lectureId, userId, actor) {
  if (!userId) return { ok: true, skipped: true };
  const user = U.byId(Number(userId));
  if (!user || user.role !== 'faculty') return { ok: false, error: 'اختار عضو هيئة تدريس.' };
  const exists = db.prepare('SELECT 1 AS ok FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?')
    .get(Number(lectureId), user.id);
  if (exists) return { ok: true, existing: true };
  db.prepare('INSERT INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by) VALUES (?,?,1,?,?)')
    .run(Number(lectureId), user.id, nowIso(), actor && actor.username ? actor.username : null);
  db.prepare('UPDATE lecture_teachers SET is_primary = 0 WHERE lecture_id = ? AND user_id <> ?')
    .run(Number(lectureId), user.id);
  syncOwner(Number(lectureId));
  return { ok: true };
}

/** ملء جدول الربط من owner_user_id للمواد القديمة (ترحيل عند التشغيل) */
function backfill() {
  const rows = db.prepare(`SELECT l.id, l.owner_user_id FROM lectures l
    WHERE l.owner_user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM lecture_teachers t WHERE t.lecture_id = l.id)`).all();
  rows.forEach((r) => {
    db.prepare('INSERT INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by) VALUES (?,?,1,?,?)')
      .run(r.id, r.owner_user_id, nowIso(), 'system');
  });
  return rows.length;
}

module.exports = {
  list, getLecture, teachersOf, coursesOf, teaches,
  update, addTeacher, removeTeacher, setPrimary, attachOwner, syncOwner, backfill
};
