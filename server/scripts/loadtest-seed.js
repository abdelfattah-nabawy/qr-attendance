'use strict';
/**
 * تهيئة قاعدة اختبار الحمل: طلبة صناعيين بس (مفيش أي صف حقيقي)، مادة واحدة، كشف، وجلسة مفتوحة.
 *   DATABASE_URL=... COUNT=5000 node scripts/loadtest-seed.js
 */
process.env.NOTIFY_EMAIL = '0';
process.env.BACKUP_ENABLED = '0';
process.env.SEED_DEMO_ACCOUNTS = '0';

const { db } = require('../src/db');
const { hashPassword } = require('../src/auth');

const COUNT = Math.max(1, Math.min(20000, Number(process.env.COUNT || 5000)));
const PASS = String(process.env.LOAD_PASSWORD || 'loadtest-pass-1');
const CODE = String(process.env.LOAD_LECTURE || 'LOAD-101');
const nowIso = () => new Date().toISOString();

function main() {
  const hash = hashPassword(PASS);
  let created = 0;

  let lecture = db.prepare('SELECT * FROM lectures WHERE code = ?').get(CODE);
  if (!lecture) {
    const info = db.prepare(`INSERT INTO lectures (code, name, level, department, lecturer, planned_theory, clinical_required_hours)
      VALUES (?,?,?,?,?,?,?)`).run(CODE, 'مادة اختبار الحمل', '1', 'اختبار', 'اختبار', 30, null);
    lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(info.lastInsertRowid);
  }

  const insStudent = db.prepare(`INSERT INTO students
    (id, name, group_name, level, status, active, source, password_hash, must_change_password, national_id_tail, is_demo)
    VALUES (?,?,?,?, 'active', 1, 'loadtest', ?, 0, ?, 0)`);
  const hasStudent = db.prepare('SELECT id FROM students WHERE id = ?');
  const insEnroll = db.prepare(`INSERT INTO enrollments (lecture_id, student_id, group_name, roster_name, created_at, updated_at)
    VALUES (?,?,?,?,?,?)`);
  const hasEnroll = db.prepare('SELECT id FROM enrollments WHERE lecture_id = ? AND student_id = ?');

  const tx = db.transaction(() => {
    for (let i = 1; i <= COUNT; i += 1) {
      const id = String(90000000 + i);
      if (!hasStudent.get(id)) {
        insStudent.run(id, 'طالب اختبار ' + i, 'الفرقة الأولى — أ', 1, hash, String(1000 + (i % 9000)).padStart(4, '0'));
        created += 1;
      }
      if (!hasEnroll.get(lecture.id, id)) insEnroll.run(lecture.id, id, 'الفرقة الأولى — أ', 'طالب اختبار ' + i, nowIso(), nowIso());
    }
  });
  tx();

  let session = db.prepare("SELECT * FROM sessions WHERE lecture_id = ? AND status = 'open' ORDER BY id DESC").get(lecture.id);
  if (!session) {
    const id = 'LT' + Math.random().toString(36).slice(2, 8).toUpperCase();
    db.prepare(`INSERT INTO sessions
      (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label,
       opened_at, created_by, hours, kind)
      VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?,?,?)`)
      .run(id, lecture.id, 'جلسة اختبار الحمل', 'قاعة اختبار', 'اختبار', Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
        JSON.stringify({ device: true, deviceLock: false, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false }),
        30.5566, 31.0106, 'قاعة اختبار', nowIso(), null, 2, 'نظري');
    session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  }

  console.log(JSON.stringify({
    ok: true,
    students_created: created,
    total_students: db.prepare('SELECT COUNT(*) n FROM students').get().n,
    lecture: { id: lecture.id, code: lecture.code },
    roster: db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n,
    session: session.id,
    password: PASS
  }));
}

main();
