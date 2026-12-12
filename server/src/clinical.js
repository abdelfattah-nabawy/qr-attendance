'use strict';
/**
 * التدريب الإكلينيكي: ورديات في مستشفى/قسم، بمشرف بيوقّع في آخر الوردية،
 * وساعات بتتراكم لكل طالب مقابل الساعات المطلوبة في المادة.
 */
const { db } = require('./db');
const audit = require('./audit');
const { getLecture } = require('./attendance');

const nowIso = () => new Date().toISOString();
const minutesOf = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
};

function shiftHours(startTime, endTime, fallback) {
  const s = minutesOf(startTime);
  const e = minutesOf(endTime);
  if (s != null && e != null && e > s) return Math.round(((e - s) / 60) * 10) / 10;
  const h = Number(fallback);
  return Number.isFinite(h) && h > 0 ? Math.min(24, Math.round(h * 10) / 10) : 0;
}

function createShift(input, actor) {
  const lecture = getLecture(input.lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const date = String(input.shiftDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'اختار تاريخ الوردية (سنة-شهر-يوم).' };
  const start = String(input.startTime || '').trim();
  const end = String(input.endTime || '').trim();
  if (start && minutesOf(start) == null) return { ok: false, error: 'وقت البداية لازم يكون HH:MM.' };
  if (end && minutesOf(end) == null) return { ok: false, error: 'وقت النهاية لازم يكون HH:MM.' };
  const hours = shiftHours(start, end, input.hours);
  if (!hours) return { ok: false, error: 'حدّد وقت البداية والنهاية (أو عدد الساعات) عشان الساعات تتحسب.' };
  const hospital = String(input.hospital || '').trim().slice(0, 80);
  if (!hospital) return { ok: false, error: 'اكتب اسم المستشفى.' };
  const ward = String(input.ward || '').trim().slice(0, 80) || null;
  const supervisor = String(input.supervisorName || '').trim().slice(0, 80) || null;
  const group = String(input.groupName || '').trim().slice(0, 80) || null;

  const info = db.prepare(`INSERT INTO clinical_shifts
    (lecture_id, hospital, ward, shift_date, start_time, end_time, hours, supervisor_user_id, supervisor_name,
     group_name, status, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'open', ?, ?)`)
    .run(lecture.id, hospital, ward, date, start || null, end || null, hours,
      input.supervisorUserId ? Number(input.supervisorUserId) : null, supervisor, group,
      actor && actor.id ? actor.id : null, nowIso());
  audit.log(db, actor, 'clinical.shift.create', `${lecture.code} ${date} ${hospital}${ward ? '/' + ward : ''}`);
  return { ok: true, id: Number(info.lastInsertRowid) };
}

function getShift(id) {
  const shift = db.prepare(`SELECT c.*, l.code AS lecture_code, l.name AS lecture_name, l.clinical_required_hours
    FROM clinical_shifts c JOIN lectures l ON l.id = c.lecture_id WHERE c.id = ?`).get(Number(id));
  return shift || null;
}

function listShifts({ lectureId = null, createdBy = null, status = '', limit = 100 } = {}) {
  let sql = `SELECT c.*, l.code AS lecture_code, l.name AS lecture_name,
      (SELECT COUNT(*) FROM clinical_attendance a WHERE a.shift_id = c.id AND a.present = 1) AS present,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = c.lecture_id) AS roster
    FROM clinical_shifts c JOIN lectures l ON l.id = c.lecture_id WHERE 1=1`;
  const params = [];
  if (lectureId) { sql += ' AND c.lecture_id = ?'; params.push(Number(lectureId)); }
  if (createdBy) { sql += ' AND c.created_by = ?'; params.push(Number(createdBy)); }
  if (status === 'open' || status === 'signed') { sql += ' AND c.status = ?'; params.push(status); }
  sql += ' ORDER BY c.shift_date DESC, c.id DESC LIMIT ?';
  params.push(Math.max(1, Math.min(500, Number(limit) || 100)));
  return db.prepare(sql).all(...params);
}

/** كشف الوردية: طلاب المادة (أو المجموعة لو اتحددت) + حالة الحضور */
function shiftRoster(shift) {
  let sql = `SELECT e.student_id AS id, s.name, COALESCE(e.group_name, s.group_name) AS group_name
    FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.lecture_id = ? AND s.active = 1`;
  const params = [shift.lecture_id];
  if (shift.group_name) { sql += " AND (e.group_name = ? OR e.group_name LIKE ?)"; params.push(shift.group_name, shift.group_name + '%'); }
  sql += ' ORDER BY group_name, s.name';
  const rows = db.prepare(sql).all(...params);
  const marks = new Map(db.prepare('SELECT student_id, present, hours, note FROM clinical_attendance WHERE shift_id = ?')
    .all(shift.id).map((r) => [r.student_id, r]));
  return rows.map((r) => ({ ...r, mark: marks.get(r.id) || null }));
}

function saveAttendance(shiftId, presentIds, actor, note) {
  const shift = getShift(shiftId);
  if (!shift) return { ok: false, error: 'الوردية غير موجودة.' };
  if (shift.status === 'signed') return { ok: false, error: 'الوردية موقّعة خلاص — مينفعش تتعدل.' };
  const roster = shiftRoster(shift).map((r) => r.id);
  const want = new Set((presentIds || []).map(String).filter((id) => roster.includes(id)));
  const at = nowIso();
  const tx = db.transaction(() => {
    roster.forEach((sid) => {
      const present = want.has(sid) ? 1 : 0;
      db.prepare(`INSERT INTO clinical_attendance (shift_id, student_id, present, hours, note, created_at)
        VALUES (?,?,?,?,?,?)
        ON CONFLICT (shift_id, student_id) DO UPDATE SET present = excluded.present, hours = excluded.hours, note = excluded.note`)
        .run(shift.id, sid, present, present ? shift.hours : 0, note ? String(note).slice(0, 200) : null, at);
    });
  });
  tx();
  audit.log(db, actor, 'clinical.attendance', `${shift.id} +${want.size}`);
  return { ok: true, present: want.size, total: roster.length };
}

/** توقيع المشرف في آخر الوردية: بيقفل الوردية ويحوّل حضورها لساعات معتمدة */
function signOff(shiftId, actor, supervisorName) {
  const shift = getShift(shiftId);
  if (!shift) return { ok: false, error: 'الوردية غير موجودة.' };
  if (shift.status === 'signed') return { ok: false, error: 'الوردية موقّعة بالفعل.' };
  const marked = db.prepare('SELECT COUNT(*) n FROM clinical_attendance WHERE shift_id = ?').get(shift.id).n;
  if (!marked) return { ok: false, error: 'سجّل حضور الطلاب الأول، بعدها وقّع.' };
  const name = String(supervisorName || shift.supervisor_name || (actor && actor.name) || '').trim().slice(0, 80);
  db.prepare(`UPDATE clinical_shifts SET status = 'signed', signed_at = ?, signed_by = ?, signed_by_name = ? WHERE id = ?`)
    .run(nowIso(), actor && actor.id ? actor.id : null, name || null, shift.id);
  audit.log(db, actor, 'clinical.shift.sign', `${shift.id} ${name || ''}`);
  return { ok: true };
}

/** ساعات الطالب المعتمدة لكل مادة مقابل المطلوب */
function studentClinical(studentId) {
  const rows = db.prepare(`SELECT l.id AS lecture_id, l.code, l.name, l.clinical_required_hours AS required,
      COALESCE(SUM(CASE WHEN a.present = 1 THEN a.hours ELSE 0 END), 0) AS done,
      COUNT(DISTINCT CASE WHEN a.present = 1 THEN c.id END) AS shifts
    FROM enrollments e
    JOIN lectures l ON l.id = e.lecture_id
    LEFT JOIN clinical_shifts c ON c.lecture_id = l.id AND c.status = 'signed'
    LEFT JOIN clinical_attendance a ON a.shift_id = c.id AND a.student_id = e.student_id
    WHERE e.student_id = ?
    GROUP BY l.id ORDER BY l.code`).all(String(studentId));
  return rows.map((r) => {
    const required = Number(r.required) || 0;
    const done = Math.round(Number(r.done) * 10) / 10;
    return {
      lecture_id: r.lecture_id, code: r.code, name: r.name, required, done,
      remaining: Math.max(0, Math.round((required - done) * 10) / 10),
      pct: required ? Math.min(100, Math.round((done / required) * 100)) : 0,
      shifts: Number(r.shifts) || 0,
      complete: required ? done >= required : false
    };
  });
}

/** تقرير لكل طالب: الساعات المعتمدة والمطلوبة */
function studentReport(lectureId) {
  const lecture = getLecture(lectureId);
  if (!lecture) return null;
  const required = Number(lecture.clinical_required_hours) || 0;
  const students = db.prepare(`SELECT e.student_id AS id, s.name, COALESCE(e.group_name, s.group_name) AS group_name,
      COALESCE(SUM(CASE WHEN a.present = 1 THEN a.hours ELSE 0 END), 0) AS done,
      COUNT(DISTINCT CASE WHEN a.present = 1 THEN c.id END) AS shifts
    FROM enrollments e JOIN students s ON s.id = e.student_id
    LEFT JOIN clinical_shifts c ON c.lecture_id = e.lecture_id AND c.status = 'signed'
    LEFT JOIN clinical_attendance a ON a.shift_id = c.id AND a.student_id = e.student_id
    WHERE e.lecture_id = ? AND s.active = 1
    GROUP BY e.student_id, s.name, e.group_name, s.group_name
    ORDER BY group_name, s.name`).all(lecture.id)
    .map((r) => {
      const done = Math.round(Number(r.done) * 10) / 10;
      return { ...r, done, required, remaining: Math.max(0, Math.round((required - done) * 10) / 10), shifts: Number(r.shifts) || 0 };
    });
  return { lecture, required, students };
}

/** تقرير لكل قسم/جناح */
function wardReport(lectureId) {
  const lecture = getLecture(lectureId);
  if (!lecture) return null;
  const wards = db.prepare(`SELECT COALESCE(ward, '—') AS ward, COALESCE(hospital, '—') AS hospital,
      COUNT(*) AS shifts, SUM(CASE WHEN status = 'signed' THEN 1 ELSE 0 END) AS signed,
      COALESCE(SUM(CASE WHEN status = 'signed' THEN hours ELSE 0 END), 0) AS hours
    FROM clinical_shifts WHERE lecture_id = ? GROUP BY COALESCE(ward, '—'), COALESCE(hospital, '—')
    ORDER BY 1`).all(lecture.id);
  const att = db.prepare(`SELECT COALESCE(c.ward, '—') AS ward, COUNT(*) AS n
    FROM clinical_attendance a JOIN clinical_shifts c ON c.id = a.shift_id
    WHERE c.lecture_id = ? AND a.present = 1 GROUP BY COALESCE(c.ward, '—')`).all(lecture.id);
  const attBy = new Map(att.map((r) => [r.ward, Number(r.n)]));
  wards.forEach((w) => { w.attendances = attBy.get(w.ward) || 0; });
  return { lecture, wards };
}

module.exports = {
  createShift, getShift, listShifts, shiftRoster, saveAttendance, signOff,
  studentClinical, studentReport, wardReport, shiftHours
};
