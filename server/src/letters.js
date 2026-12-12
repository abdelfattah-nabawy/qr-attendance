'use strict';
/**
 * خطابات الإنذار والحرمان: ترقيم متسلسل لكل سنة، وسجل للخطاب الصادر.
 * الخطاب نفسه بيتولّد PDF في src/pdf.js (warningLetter) ومن غير نسب أو أسماء مواد.
 */
const { db } = require('./db');
const audit = require('./audit');
const config = require('./config');

const KINDS = { warn: 'إنذار بالغياب', deprive: 'حرمان من دخول الامتحان' };

function yearNow() {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, year: 'numeric' }).format(new Date()));
}

/** الرقم المسلسل: أعلى رقم في نفس النوع والسنة + ١ */
function nextSeq(kind) {
  const year = yearNow();
  const prefix = String(year) + '-';
  const rows = db.prepare('SELECT seq, created_at FROM letters WHERE kind = ?').all(kind);
  const used = rows
    .filter((r) => String(r.created_at || '').slice(0, 4) === String(year) || String(letterNoOf(year, r.seq)).startsWith(String(year)))
    .map((r) => Number(r.seq) || 0);
  return { seq: (used.length ? Math.max(...used) : 0) + 1, year, prefix };
}

function letterNoOf(year, seq) {
  return `${year}-${String(seq).padStart(4, '0')}`;
}

function letterNo(row) {
  return letterNoOf(yearNow(), row.seq);
}

function issue({ studentId, kind = 'warn', note = null, lectureId = null, guardian = null }, actor) {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(studentId || ''));
  if (!student) return { ok: false, error: 'الطالب غير موجود.' };
  const k = KINDS[kind] ? kind : 'warn';
  const { seq } = nextSeq(k);
  const at = new Date().toISOString();
  const info = db.prepare(`INSERT INTO letters (seq, kind, student_id, lecture_id, note, guardian, created_at, created_by)
    VALUES (?,?,?,?,?,?,?,?)`).run(seq, k, student.id, lectureId ? Number(lectureId) : null,
    String(note || '').slice(0, 300) || null, String(guardian || '').trim().slice(0, 80) || null,
    at, actor ? actor.username : null);
  const row = db.prepare('SELECT * FROM letters WHERE id = ?').get(info.lastInsertRowid);
  audit.log(db, actor, 'letter.issue', `${k}:${letterNo(row)}:${student.id}`);
  return { ok: true, letter: row, student, no: letterNo(row) };
}

const byId = (id) => db.prepare('SELECT * FROM letters WHERE id = ?').get(Number(id));

function list({ studentId = null, kind = null, limit = 200 } = {}) {
  let sql = 'SELECT l.*, s.name AS student_name FROM letters l LEFT JOIN students s ON s.id = l.student_id';
  const where = [];
  const params = [];
  if (studentId) { where.push('l.student_id = ?'); params.push(String(studentId)); }
  if (kind) { where.push('l.kind = ?'); params.push(String(kind)); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY l.id DESC LIMIT ?';
  params.push(Number(limit) || 200);
  return db.prepare(sql).all(...params);
}

module.exports = { KINDS, issue, byId, list, letterNo, nextSeq, yearNow };
