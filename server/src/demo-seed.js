'use strict';
/**
 * بيانات تجريبية كاملة لكل الأدوار — عشان أي حد يقدر يمشي كل الرحلة من غير بيانات حقيقية.
 *
 * القواعد:
 *  - كل حاجة معلّمة is_demo = 1 (موظفين، طلبة، مادة، جلسات، أعذار) وبتتشال بزر واحد أو من CLI.
 *  - العلم SEED_DEMO_ACCOUNTS هو اللي بيشغّلها؛ لو مقفول مفيش أي حساب تجريبي بيتعمل،
 *    وأي حساب قديم بيتقاعد (بيتوقف مش بيتحذف).
 *  - كلمات المرور عشوائية ومابتتعرضش؛ الدخول بروابط الإعداد /setup/<token>.
 *  - المادة التجريبية ليها خطة جلسات، وفيها طلبة قريبين من ١٠٪ و٢٥٪ عشان الإنذارات والحرمان يشتغلوا.
 */
const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');
const { hashPassword } = require('./auth');
const { nationalIdFields } = require('./students');
const audit = require('./audit');

const nowIso = () => new Date().toISOString();
const randomPass = () => crypto.randomBytes(18).toString('base64url');

const DEMO_USERS = [
  { username: 'demo_doctor', role: 'faculty', name: 'د. محمد التجريبي', department: 'التمريض الباطني' },
  { username: 'demo_coord', role: 'dept_coordinator', name: 'د. منسق القسم التجريبي', department: 'التمريض الباطني' },
  { username: 'demo_affairs', role: 'affairs', name: 'أ. شئون الطلاب التجريبي' },
  { username: 'demo_affairs_mgr', role: 'affairs_manager', name: 'أ. مدير شئون الطلاب التجريبي' },
  { username: 'demo_dean', role: 'dean', name: 'أ.د. عميد الكلية التجريبي' },
  { username: 'demo_vice', role: 'vice_dean', name: 'أ.د. وكيل الكلية التجريبي' }
];

const DEMO_STUDENTS = [
  { id: '99900001', name: 'نور تجريبي (قريب من ١٠٪)', nid: '30101019900011', group: 'الفرقة الأولى — أ' },
  { id: '99900002', name: 'سامي تجريبي (قريب من ٢٥٪)', nid: '30101019900012', group: 'الفرقة الأولى — أ' },
  { id: '99900003', name: 'مريم تجريبية (منتظمة)', nid: '30101019900013', group: 'الفرقة الأولى — أ' }
];

const LECTURE = { code: 'DEMO-101', name: 'مادة تجريبية — تمريض باطني', department: 'التمريض الباطني', level: '1' };

function ensureUser(spec) {
  const existing = db.prepare('SELECT * FROM users WHERE username = ? AND role = ?').get(spec.username, spec.role);
  if (existing) {
    /* موجود وموقوف؟ نرجّعه شغّال — الزرع من لوحة المدير لازم يرجّع الحسابات التجريبية زي ما كانت */
    if (!existing.active) db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(existing.id);
    return { user: db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id), created: false, reactivated: !existing.active };
  }
  /* DEMO_PASSWORD للاختبارات بس — في الإنتاج كلمة المرور عشوائية والدخول برابط إعداد */
  const fixed = String(spec.password || process.env.DEMO_PASSWORD || '');
  const pass = fixed || randomPass();
  const info = db.prepare(`INSERT INTO users
    (username, password, name, role, active, must_change_password, is_demo, created_by, department)
    VALUES (?,?,?,?,1,?,1,'seed',?)`)
    .run(spec.username, hashPassword(pass), spec.name, spec.role, fixed ? 0 : 1, spec.department || null);
  return { user: db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid), created: true };
}

function ensureStudent(spec) {
  const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(spec.id);
  if (existing) {
    /* نفس الفكرة: طالب تجريبي متوقف بيرجع شغّال لما نزرع الحسابات التجريبية تاني */
    if (!existing.active || existing.status !== 'active') {
      db.prepare("UPDATE students SET active = 1, status = 'active' WHERE id = ?").run(existing.id);
    }
    return { student: db.prepare('SELECT * FROM students WHERE id = ?').get(existing.id), created: false };
  }
  const f = nationalIdFields(spec.nid);
  db.prepare(`INSERT INTO students
    (id, name, group_name, status, active, source, national_id_hash, national_id_hash_alt, national_id_tail, is_demo)
    VALUES (?,?,?, 'active', 1, 'demo', ?,?,?,1)`)
    .run(spec.id, spec.name, spec.group, f.national_id_hash, f.national_id_hash_alt, f.national_id_tail);
  return { student: db.prepare('SELECT * FROM students WHERE id = ?').get(spec.id), created: true };
}

/** تزويد المادة التجريبية بجلسة منتهية + حضور/غياب حسب الخريطة */
function addSession(lectureId, teacherId, teacherName, title, kind, hours, absentIds, seq) {
  const id = 'dm' + seq + crypto.randomBytes(2).toString('hex');
  const settings = JSON.stringify({ device: true, deviceLock: true, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false });
  db.prepare(`INSERT INTO sessions
    (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label,
     opened_at, closed_at, created_by, hours, kind, is_demo)
    VALUES (?,?,?,?,?, 'closed', ?,?,?,?,?,?,?,?,?,?,1)`)
    .run(id, lectureId, title, 'مدرج أ', teacherName, crypto.randomBytes(8).toString('hex'), settings,
      config.hallLat, config.hallLng, 'مدرج الكلية', nowIso(), nowIso(), teacherId, hours, kind);
  DEMO_STUDENTS.forEach((s) => {
    if (absentIds.includes(s.id)) return;
    db.prepare(`INSERT INTO attendance (session_id, student_id, checked_at, method, note, is_demo)
      VALUES (?,?,?,?,?,1)`).run(id, s.id, nowIso(), 'kiosk', 'حضور تجريبي');
  });
  return id;
}

function seed() {
  const created = [];

  /* للاختبارات المحلية بس: الحساب القديم (123456789) بكلمة مرور ثابتة عشان الاختبارات القديمة تفضل شغالة.
     ما بيتعملش أبدًا في الإنتاج (الشرط فوق بيمنع demoPassOk هناك). */
  /* DEMO_PASSWORD للاختبارات بس: مرفوض في الإنتاج، ولازم ١٢ حرفًا على الأقل */
  const demoPass = String(process.env.DEMO_PASSWORD || '');
  const demoPassOk = !!demoPass && demoPass.length >= 12 && !config.isProd;
  if (demoPass && !demoPassOk) {
    console.warn('[حسابات تجريبية] DEMO_PASSWORD اتجاهل: لازم ١٢ حرفًا على الأقل، ومش مسموح في الإنتاج.');
  }
  if (demoPassOk) {
    [['affairs', 'شئون الطلاب — حساب تجريبي'], ['faculty', 'د. محمد التجريبي']].forEach(([role, name]) => {
      const out = ensureUser({ username: '123456789', role, name, password: '123456789' });
      if (out.created) created.push('legacy:' + role);
    });
    const legacyStudent = ensureStudent({ id: '123456789', name: 'طالب تجريبي', nid: '123456789', group: 'الفرقة الثانية — أ' });
    if (legacyStudent.created) created.push('legacy:student');
  }
  const users = {};
  DEMO_USERS.forEach((spec) => {
    const out = ensureUser(spec);
    users[spec.role] = out.user;
    if (out.created) created.push(spec.role);
  });
  DEMO_STUDENTS.forEach((spec) => {
    const out = ensureStudent(spec);
    if (out.created) created.push('student:' + spec.id);
  });

  let lecture = db.prepare('SELECT * FROM lectures WHERE code = ?').get(LECTURE.code);
  if (!lecture) {
    const info = db.prepare(`INSERT INTO lectures
      (code, name, level, department, lecturer, owner_user_id, planned_theory, planned_practical, planned_clinical, is_demo)
      VALUES (?,?,?,?,?,?,10,0,0,1)`)
      .run(LECTURE.code, LECTURE.name, LECTURE.level, LECTURE.department, users.faculty.name, users.faculty.id);
    lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(info.lastInsertRowid);
    created.push('lecture');
  }

  /* الكشف */
  DEMO_STUDENTS.forEach((s) => {
    const link = db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(lecture.id, s.id);
    if (!link) {
      db.prepare('INSERT INTO enrollments (lecture_id, student_id, group_name, created_at) VALUES (?,?,?,?)')
        .run(lecture.id, s.id, s.group, nowIso());
      created.push('enroll:' + s.id);
    }
  });

  /* الدكتور والمنسق على المادة */
  [users.faculty, users.coord].forEach((u) => {
    if (!u) return;
    const link = db.prepare('SELECT id FROM lecture_teachers WHERE lecture_id = ? AND user_id = ?').get(lecture.id, u.id);
    if (!link) {
      const any = db.prepare('SELECT COUNT(*) n FROM lecture_teachers WHERE lecture_id = ?').get(lecture.id).n;
      db.prepare('INSERT INTO lecture_teachers (lecture_id, user_id, is_primary, created_at, created_by) VALUES (?,?,?,?,?)')
        .run(lecture.id, u.id, any === 0 ? 1 : 0, nowIso(), 'seed');
      created.push('teacher:' + u.username);
    }
  });

  /* ٣ جلسات منتهية: نور غايبة واحدة (١٠٪)، سامي غايب التلاتة (٣٠٪) */
  const already = db.prepare('SELECT COUNT(*) n FROM sessions WHERE lecture_id = ? AND is_demo = 1').get(lecture.id).n;
  if (!already) {
    addSession(lecture.id, users.faculty.id, users.faculty.name, 'محاضرة تجريبية ١', 'نظري', 2, ['99900001', '99900002'], 1);
    addSession(lecture.id, users.faculty.id, users.faculty.name, 'محاضرة تجريبية ٢', 'نظري', 2, ['99900002'], 2);
    addSession(lecture.id, users.faculty.id, users.faculty.name, 'محاضرة تجريبية ٣', 'نظري', 2, ['99900002'], 3);
    /* جلسة مفتوحة عشان تجربة الكود والكشوف من جهاز المحاضر */
    const openId = 'dmopen' + crypto.randomBytes(2).toString('hex');
    db.prepare(`INSERT INTO sessions
      (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label,
       opened_at, created_by, hours, kind, is_demo)
      VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?,?,?,1)`)
      .run(openId, lecture.id, 'محاضرة تجريبية مفتوحة', 'مدرج أ', users.faculty.name,
        crypto.randomBytes(8).toString('hex'),
        JSON.stringify({ device: true, deviceLock: true, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false }),
        config.hallLat, config.hallLng, 'مدرج الكلية', nowIso(), users.faculty.id, 2, 'نظري');
    created.push('sessions');
  }

  /* عذر مستني موافقة لسامي */
  const excuse = db.prepare("SELECT id FROM excuses WHERE student_id = '99900002' AND lecture_id = ?").get(lecture.id);
  if (!excuse) {
    const sess = db.prepare('SELECT id FROM sessions WHERE lecture_id = ? AND is_demo = 1 ORDER BY id LIMIT 1').get(lecture.id);
    if (sess) {
      db.prepare(`INSERT INTO excuses (student_id, session_id, lecture_id, reason, status, submitted_at, is_demo)
        VALUES ('99900002', ?, ?, 'عذر تجريبي — ظرف عائلي', 'pending', ?, 1)`)
        .run(sess.id, lecture.id, nowIso());
      created.push('excuse');
    }
  }

  /* الإنذارات التلقائية على البيانات التجريبية عشان الشاشات تبقى مليانة */
  try { require('./auto-warnings').run(lecture.id, { username: 'seed', role: 'system' }); } catch (e) { console.error('[تجريبي] إنذار آلي:', e.message); }

  if (created.length) audit.log(db, { username: 'seed', role: 'system' }, 'demo.seed.v2', created.join(','));
  return { ok: true, created, lectureId: lecture.id };
}

/** حذف كل البيانات التجريبية — بيسيب الكشف الحقيقي زي ما هو */
function purge(actor) {
  const out = { students: 0, users: 0, lectures: 0 };
  const demoStudents = db.prepare('SELECT id FROM students WHERE is_demo = 1').all().map((r) => r.id);
  const demoLectures = db.prepare('SELECT id FROM lectures WHERE is_demo = 1').all().map((r) => r.id);
  const tx = db.transaction(() => {
    demoLectures.forEach((id) => {
      db.prepare('DELETE FROM attendance WHERE session_id IN (SELECT id FROM sessions WHERE lecture_id = ?)').run(id);
      db.prepare('DELETE FROM sessions WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM excuses WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM auto_warnings WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM absence_warnings WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM lecture_teachers WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM enrollments WHERE lecture_id = ?').run(id);
      db.prepare('DELETE FROM lectures WHERE id = ?').run(id);
      out.lectures++;
    });
    demoStudents.forEach((id) => {
      db.prepare('DELETE FROM attendance WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM excuses WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM auto_warnings WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM absence_warnings WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM notifications WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM letters WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM device_locks WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM enrollments WHERE student_id = ?').run(id);
      db.prepare('DELETE FROM students WHERE id = ?').run(id);
      out.students++;
    });
    db.prepare('SELECT id, username FROM users WHERE is_demo = 1').all().forEach((u) => {
      db.prepare('DELETE FROM setup_tokens WHERE user_id = ?').run(u.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
      out.users++;
    });
    db.prepare("DELETE FROM meta WHERE key IN ('demo.seeded','demo.v2.seeded')").run();
  });
  tx();
  audit.log(db, actor, 'demo.purge', `users=${out.users} students=${out.students} lectures=${out.lectures}`);
  return { ok: true, ...out };
}

function counts() {
  return {
    users: db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n,
    students: db.prepare('SELECT COUNT(*) n FROM students WHERE is_demo = 1').get().n,
    lectures: db.prepare('SELECT COUNT(*) n FROM lectures WHERE is_demo = 1').get().n,
    sessions: db.prepare('SELECT COUNT(*) n FROM sessions WHERE is_demo = 1').get().n
  };
}

module.exports = { seed, purge, counts, DEMO_USERS, DEMO_STUDENTS, LECTURE };
