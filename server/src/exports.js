'use strict';
/**
 * كشوف Excel حقيقية (v7): ملف .xlsx بعناوين عربية واتجاه من اليمين للشمال.
 *   - كشف حضور مادة: الطلاب × الجلسات + الحضور والغياب والنسبة والحالة.
 *   - كشف فرقة: طلاب الفرقة مع نسبة كل مادة.
 *   - كشف غياب طالب: كل غياب بتاريخه وحالته (غائب / معذور).
 */
const XLSX = require('xlsx');
const { db } = require('./db');
const attendance = require('./attendance');
const regulation = require('./regulation');

function stampName(text) {
  return String(text || '').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'sheet';
}

/** بيبني workbook من صفوف (أول صف عناوين) ويرجّع Buffer */
function build(sheets) {
  const wb = XLSX.utils.book_new();
  sheets.forEach(({ name, rows, widths }) => {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    if (widths) ws['!cols'] = widths.map((w) => ({ wch: w }));
    ws['!views'] = [{ RTL: true }];
    XLSX.utils.book_append_sheet(wb, ws, String(name).slice(0, 31));
  });
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function fmtDate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** كشف حضور مادة واحدة */
function attendanceSheet(lectureId) {
  const rep = attendance.courseReport(Number(lectureId));
  if (!rep) return null;
  const sessions = rep.sessions.list || [];
  const header = ['م', 'الرقم الجامعي', 'اسم الطالب', 'الفرقة / المجموعة']
    .concat(sessions.map((s, i) => `${i + 1}. ${fmtDate(s.opened_at)}`))
    .concat(['الحضور', 'الغياب', 'غياب معذور', 'نسبة الغياب %', 'الحالة']);
  const rows = [header];
  rep.students.forEach((st, i) => {
    const presentIn = new Set();
    /* نقرأ الحضور من القاعدة مرة واحدة لكل الطلاب */
    rows.push([i + 1, st.id, st.name, st.group_name || '']
      .concat(sessions.map((s) => (presentIn.has(s.id) ? 'حاضر' : '')))
      .concat([st.present, st.absent, st.excused, st.absencePct, st.statusLabel]));
  });

  /* تعبئة خلايا الحضور: جلسة × طالب */
  const marks = db.prepare(`SELECT a.student_id, a.session_id FROM attendance a
    JOIN sessions s ON s.id = a.session_id WHERE s.lecture_id = ? AND s.status = 'closed'`).all(rep.lecture.id);
  const markSet = new Set(marks.map((m) => m.student_id + '|' + m.session_id));
  for (let r = 1; r < rows.length; r += 1) {
    const studentId = rows[r][1];
    sessions.forEach((s, i) => {
      rows[r][4 + i] = markSet.has(studentId + '|' + s.id) ? 'حاضر' : 'غائب';
    });
  }

  const head = [
    ['المادة', rep.lecture.code + ' — ' + rep.lecture.name],
    ['الفرقة', regulation.levelLabel(regulation.levelNum(rep.lecture.level)) || rep.lecture.level || '—'],
    ['القسم', rep.lecture.department || '—'],
    ['عدد الجلسات المنتهية', rep.sessions.closed],
    ['عتبة الإنذار الأول', rep.thresholds.warn1 + '%'],
    ['عتبة الإنذار التاني', rep.thresholds.warn2 + '%'],
    ['عتبة الحرمان', rep.thresholds.deprive + '%'],
    ['عدد الطلاب', rep.students.length],
    []
  ];
  return {
    file: build([{ name: 'كشف الحضور', rows: head.concat(rows), widths: [5, 14, 30, 18].concat(sessions.map(() => 14)).concat([8, 8, 12, 14, 10]) }]),
    filename: `attendance-${stampName(rep.lecture.code)}.xlsx`
  };
}

/** كشف فرقة: نسبة كل طالب في كل مادة */
function levelSheet(levelNumValue, { demoOnly = false } = {}) {
  const level = regulation.levelNum(levelNumValue);
  if (!level) return null;
  const lectures = attendance.lectureList().filter((l) => regulation.levelNum(l.level) === level);
  const students = db.prepare(`SELECT id, name, group_name FROM students
    WHERE active = 1 AND level = ? ${demoOnly ? 'AND is_demo = 1' : ''} ORDER BY group_name, name`).all(level);
  const reports = new Map();
  lectures.forEach((l) => { const rep = attendance.courseReport(l.id); if (rep) reports.set(l.id, rep); });

  const header = ['م', 'الرقم الجامعي', 'اسم الطالب', 'الفرقة / المجموعة']
    .concat(lectures.map((l) => `${l.code} — ${l.name}`))
    .concat(['إجمالي الغياب', 'أقصى نسبة غياب %', 'الحالة']);
  const rows = [header];
  students.forEach((s, i) => {
    const cells = [];
    let totalAbsent = 0;
    let worst = 0;
    let worstStatus = 'ok';
    lectures.forEach((l) => {
      const rep = reports.get(l.id);
      const st = rep && rep.students.find((x) => x.id === s.id);
      if (!st) { cells.push('—'); return; }
      cells.push(`${st.absencePct}%`);
      totalAbsent += st.absent;
      if (st.absencePct > worst) { worst = st.absencePct; worstStatus = st.status; }
      if (st.status === 'deprived' || st.status === 'withdrawn') worstStatus = 'deprived';
      else if ((st.status === 'warn1' || st.status === 'warn2') && worstStatus !== 'deprived') worstStatus = st.status;
    });
    const label = (regulation.STATUS[worstStatus] || regulation.STATUS.ok).label;
    rows.push([i + 1, s.id, s.name, s.group_name || ''].concat(cells).concat([totalAbsent, worst, label]));
  });
  return {
    file: build([{ name: 'كشف الفرقة', rows, widths: [5, 14, 30, 18].concat(lectures.map(() => 18)).concat([12, 16, 10]) }]),
    filename: `level-${level}.xlsx`
  };
}

/** كشف غياب طالب واحد */
function studentSheet(studentId) {
  const student = db.prepare('SELECT id, name, group_name FROM students WHERE id = ?').get(String(studentId));
  if (!student) return null;
  const rows = [['المادة', 'كود المادة', 'تاريخ الجلسة', 'عنوان الجلسة', 'الحالة', 'سبب العذر', 'حالة العذر']];
  const records = db.prepare(`SELECT s.id AS session_id, s.opened_at, s.title, l.code AS lecture_code, l.name AS lecture_name,
      l.id AS lecture_id,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id AND a.student_id = ?) AS present,
      e.status AS excuse_status, e.reason AS excuse_reason
    FROM sessions s
    JOIN enrollments en ON en.lecture_id = s.lecture_id AND en.student_id = ?
    LEFT JOIN lectures l ON l.id = s.lecture_id
    LEFT JOIN excuses e ON e.session_id = s.id AND e.student_id = ?
    WHERE s.status = 'closed'
    ORDER BY s.opened_at DESC`).all(student.id, student.id, student.id);

  let absent = 0;
  let excused = 0;
  records.forEach((r) => {
    if (Number(r.present) > 0) return;
    if (r.excuse_status === 'approved') { excused += 1; return; }
    absent += 1;
  });
  records.forEach((r) => {
    if (Number(r.present) > 0) return;
    const state = r.excuse_status === 'approved' ? 'معذور' : 'غائب';
    const excuseState = r.excuse_status === 'approved' ? 'مقبول' : r.excuse_status === 'rejected' ? 'مرفوض' : r.excuse_status === 'pending' ? 'قيد المراجعة' : '—';
    rows.push([r.lecture_name || '', r.lecture_code || '', fmtDate(r.opened_at), r.title || '', state, r.excuse_reason || '', excuseState]);
  });

  const head = [
    ['الطالب', student.name],
    ['الرقم الجامعي', student.id],
    ['الفرقة / المجموعة', student.group_name || '—'],
    ['غياب محسوب', absent],
    ['غياب معذور', excused],
    ['تاريخ الكشف', fmtDate(new Date().toISOString())],
    []
  ];
  return {
    file: build([{ name: 'كشف الغياب', rows: head.concat(rows), widths: [30, 14, 20, 30, 10, 30, 14] }]),
    filename: `absences-${stampName(student.id)}.xlsx`
  };
}

module.exports = { build, attendanceSheet, levelSheet, studentSheet, fmtDate };
