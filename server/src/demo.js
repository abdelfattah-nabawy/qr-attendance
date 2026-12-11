'use strict';
/**
 * الحسابات التجريبية: تلات حسابات دخول جاهزة للتجربة (شئون طلاب، عضو هيئة تدريس، طالب)
 * بكلمة المرور 123456789، + مادة وجلسة مفتوحة لعضو هيئة التدريس عشان شاشة الجلسة ما تبقاش فاضية.
 *
 * - معلّمة بـ is_demo = 1 في القاعدة، وبتظهر في لوحة المدير بشارة «تجريبي».
 * - بتتحذف بضغطة واحدة من لوحة المدير (حذف حساب + جلساته + المادة التجريبية).
 * - مفاتيحها مختلفة عن كشف الكلية الحقيقي (الرقم الجامعي 123456789 مش رقم جلوس)،
 *   فاستيراد الكشف لاحقًا مش بيتأثر بيها.
 */
const { db } = require('./db');
const config = require('./config');
const { hashPassword } = require('./auth');
const { nationalIdFields } = require('./students');
const { randomId, newSecret } = require('./tokens');
const audit = require('./audit');
const U = require('./users');

const DEMO = {
  username: '123456789',
  password: '123456789',
  studentId: '123456789',
  nationalId: '123456789',
  affairsName: 'شئون الطلاب — حساب تجريبي',
  facultyName: 'د. محمد التجريبي',
  studentName: 'طالب تجريبي',
  lectureCode: 'NUR-DEMO',
  lectureName: 'مادة تجريبية — تمريض باطني وجراحي'
};

const nowIso = () => new Date().toISOString();

function ensureUser(role, name) {
  const existing = db.prepare('SELECT * FROM users WHERE username = ? AND role = ?').get(DEMO.username, role);
  if (existing) {
    // حساب موجود بنفس الاسم والدور: منلمسوش خالص (ممكن يكون حساب حقيقي اتعمل بعد حذف التجريبي)
    return { user: existing, created: false };
  }
  const info = db.prepare(`INSERT INTO users (username, password, name, role, active, must_change_password, is_demo, created_by)
    VALUES (?,?,?,?,1,0,1,'seed')`).run(DEMO.username, hashPassword(DEMO.password), name, role);
  return { user: db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid), created: true };
}

/**
 * تقاعد الحسابات التجريبية: لما العلم يكون مقفول، أي حساب تجريبي قديم بيتوقف
 * (مش بيتحذف، عشان تاريخه يفضل)، وما بيقدرش يدخل.
 */
function retireDemoAccounts(actor) {
  const users = db.prepare('SELECT id, username, role FROM users WHERE is_demo = 1 AND active = 1').all();
  const students = db.prepare("SELECT id FROM students WHERE is_demo = 1 AND active = 1").all();
  const tx = db.transaction(() => {
    users.forEach((u) => {
      db.prepare('UPDATE users SET active = 0, must_change_password = 0 WHERE id = ?').run(u.id);
      audit.log(db, actor || { username: 'system', role: 'system' }, 'demo.retire', u.role + ':' + u.username);
    });
    students.forEach((s2) => {
      db.prepare("UPDATE students SET active = 0, status = 'blocked', blocked_at = ?, blocked_by = 'demo-retire', token_version = token_version + 1 WHERE id = ?")
        .run(nowIso(), s2.id);
      audit.log(db, actor || { username: 'system', role: 'system' }, 'demo.retire.student', s2.id);
    });
  });
  tx();
  return { users: users.length, students: students.length };
}

function seedDemoAccounts() {
  if (config.seedDemoAccounts) {
    /* البذرة الكاملة (كل الأدوار + مادة + جلسات + أعذار) */
    const full = require('./demo-seed');
    const out = full.seed();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('demo.seeded', ?)").run(nowIso());
    return { ok: true, created: out.created, lectureId: out.lectureId, full: true };
  }
  if (!config.seedDemoAccounts) {
    const retired = retireDemoAccounts(null);
    return { ok: false, reason: 'SEED_DEMO_ACCOUNTS off', created: [], retired };
  }
  // الحسابات التجريبية بتتنشأ مرة واحدة بس: لو المدير حذفها، مش بترجع مع إعادة التشغيل
  if (db.prepare("SELECT value FROM meta WHERE key = 'demo.seeded'").get()) {
    return { ok: true, created: [], skipped: 'already seeded' };
  }
  const created = [];

  const affairs = ensureUser('affairs', DEMO.affairsName);
  if (affairs.created) created.push('affairs');
  const faculty = ensureUser('faculty', DEMO.facultyName);
  if (faculty.created) created.push('faculty');

  /* الطالب التجريبي */
  if (!db.prepare('SELECT id FROM students WHERE id = ?').get(DEMO.studentId)) {
    const f = nationalIdFields(DEMO.nationalId);
    db.prepare(`INSERT INTO students
      (id, name, group_name, status, active, source, national_id_hash, national_id_hash_alt, national_id_tail, national_id_full, is_demo)
      VALUES (?,?,?, 'active', 1, 'demo', ?,?,?,?,1)`)
      .run(DEMO.studentId, DEMO.studentName, 'الفرقة الثانية — أ',
        f.national_id_hash, f.national_id_hash_alt, f.national_id_tail, f.national_id_full);
    created.push('student');
  }

  /* مادة وجلسة مفتوحة لعضو هيئة التدريس التجريبي */
  let lecture = db.prepare('SELECT * FROM lectures WHERE is_demo = 1').get();
  if (!lecture) {
    const info = db.prepare('INSERT INTO lectures (code, name, lecturer, owner_user_id, is_demo) VALUES (?,?,?,?,1)')
      .run(DEMO.lectureCode, DEMO.lectureName, faculty.user.name, faculty.user.id);
    lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(info.lastInsertRowid);
    created.push('lecture');
  }
  const openDemo = db.prepare("SELECT id FROM sessions WHERE created_by = ? AND status = 'open'").get(faculty.user.id);
  if (!openDemo) {
    const id = randomId(6);
    const settings = JSON.stringify({ device: true, deviceLock: true, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false });
    db.prepare(`INSERT INTO sessions
      (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label, opened_at, created_by)
      VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?)`)
      .run(id, lecture.id, 'محاضرة تجريبية — جلسة مفتوحة', 'مدرج أ — الدور الثاني', faculty.user.name,
        newSecret(), settings, config.hallLat, config.hallLng, 'مدرج الكلية', nowIso(), faculty.user.id);
    created.push('session');
  }

  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('demo.seeded', ?)").run(nowIso());
  if (created.length) {
    audit.log(db, { username: 'seed', role: 'system' }, 'demo.seed', created.join(','));
    console.log('[تجريبي] حسابات التجربة جاهزة: ' + created.join(' · '));
  }
  return { ok: true, created, facultyId: faculty.user.id, lectureId: lecture.id };
}

/** الحسابات التجريبية الموجودة حاليًا */
function listDemoAccounts() {
  return {
    users: db.prepare('SELECT * FROM users WHERE is_demo = 1 ORDER BY CASE role WHEN \'affairs\' THEN 0 ELSE 1 END').all(),
    students: db.prepare('SELECT * FROM students WHERE is_demo = 1 ORDER BY id').all()
  };
}

const demoCount = () => {
  const d = listDemoAccounts();
  return d.users.length + d.students.length;
};

function deleteDemoStudent(id, actor) {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(id));
  if (!student) return { ok: false, error: 'الحساب غير موجود.' };
  if (!student.is_demo) return { ok: false, error: 'ده مش حساب تجريبي — اتحذف من صفحة الطلاب بالحظر.' };
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM attendance WHERE student_id = ?').run(student.id);
    db.prepare('DELETE FROM device_locks WHERE student_id = ?').run(student.id);
    db.prepare('DELETE FROM email_codes WHERE student_id = ?').run(student.id);
    db.prepare('DELETE FROM students WHERE id = ?').run(student.id);
  });
  tx();
  audit.log(db, actor, 'demo.delete.student', student.id);
  return { ok: true, student };
}

/** حذف كل الحسابات التجريبية (الموظفين والطلاب) */
function deleteAllDemo(actor) {
  let users = 0, students = 0;
  listDemoAccounts().students.forEach((s) => { if (deleteDemoStudent(s.id, actor).ok) students++; });
  listDemoAccounts().users.forEach((u) => { if (U.deleteStaff(u.id, actor).ok) users++; });
  return { users, students };
}

module.exports = { DEMO, seedDemoAccounts, retireDemoAccounts, listDemoAccounts, demoCount, deleteDemoStudent, deleteAllDemo };
