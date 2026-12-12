'use strict';
/**
 * أعذار الغياب (v7): الطالب يقدّم عذرًا لجلسة معيّنة مع صورة، وشئون الطلاب
 * توافق أو ترفض. العذر المقبول بيشيل الغياب من حساب النسبة.
 *
 * الصورة بتتحفظ جوّه القاعدة (base64) — نفس سبب النسخ الاحتياطي: قرص Render
 * المؤقت بيتمسح مع كل نشر.
 */
const { db } = require('./db');
const audit = require('./audit');

const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // ٣ ميجا للصورة
const MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

const nowIso = () => new Date().toISOString();

function cleanReason(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500);
}

/** بيرجّع { ok, id } أو { ok:false, error } */
function submit({ studentId, sessionId, reason, imageBase64, imageMime }) {
  const student = db.prepare('SELECT id, name FROM students WHERE id = ?').get(String(studentId || ''));
  if (!student) return { ok: false, error: 'الطالب غير موجود.' };
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return { ok: false, error: 'الجلسة غير موجودة.' };
  if (session.status !== 'closed') return { ok: false, error: 'الجلسة لسه مفتوحة — استنى تقفل الأول.' };

  const attended = db.prepare('SELECT id FROM attendance WHERE session_id = ? AND student_id = ?').get(session.id, student.id);
  if (attended) return { ok: false, error: 'إنت مسجّل حضور في الجلسة دي، مفيش غياب تعتذر عنه.' };

  const reasonText = cleanReason(reason);
  if (reasonText.length < 5) return { ok: false, error: 'اكتب سبب العذر (٥ حروف على الأقل).' };

  let b64 = String(imageBase64 || '');
  const mime = String(imageMime || '').toLowerCase();
  if (!b64) return { ok: false, error: 'ارفع صورة العذر (صورة الإثبات).' };
  const comma = b64.indexOf(',');
  if (comma >= 0 && /^data:/i.test(b64)) b64 = b64.slice(comma + 1);
  if (!MIMES.includes(mime)) return { ok: false, error: 'الصورة لازم تكون JPG أو PNG أو WEBP أو GIF.' };
  /* نتأكد إن البايتات نفسها صورة من النوع المكتوب، مش مجرد اسم MIME من العميل */
  const head = Buffer.from(b64.slice(0, 24), 'base64');
  const magicOk = (
    (mime === 'image/jpeg' && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    || (mime === 'image/png' && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47)
    || (mime === 'image/gif' && head.slice(0, 4).toString('latin1') === 'GIF8')
    || (mime === 'image/webp' && head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP')
  );
  if (!magicOk) return { ok: false, error: 'الملف مش صورة صحيحة من النوع اللي اخترته.' };
  const bytes = Math.floor((b64.length * 3) / 4);
  if (bytes > MAX_IMAGE_BYTES) return { ok: false, error: 'الصورة كبيرة — أقصى حجم ٣ ميجا.' };

  const existing = db.prepare('SELECT * FROM excuses WHERE student_id = ? AND session_id = ?').get(student.id, session.id);
  if (existing && existing.status === 'approved') return { ok: false, error: 'العذر ده مقبول بالفعل.' };

  if (existing) {
    db.prepare(`UPDATE excuses SET reason = ?, image_b64 = ?, image_mime = ?, status = 'pending',
      submitted_at = ?, reviewed_at = NULL, reviewed_by = NULL, review_note = NULL WHERE id = ?`)
      .run(reasonText, b64, mime, nowIso(), existing.id);
    audit.log(db, { username: student.id, role: 'student' }, 'excuse.resubmit', session.id);
    return { ok: true, id: existing.id };
  }

  const info = db.prepare(`INSERT INTO excuses (student_id, session_id, lecture_id, reason, image_b64, image_mime,
    status, submitted_at) VALUES (?,?,?,?,?,?, 'pending', ?)`)
    .run(student.id, session.id, session.lecture_id || null, reasonText, b64, mime, nowIso());
  audit.log(db, { username: student.id, role: 'student' }, 'excuse.submit', session.id);
  return { ok: true, id: info.lastInsertRowid };
}

function byId(id) {
  return db.prepare('SELECT * FROM excuses WHERE id = ?').get(Number(id));
}

/** صورة العذر للعرض (مش بنجيبها مع القوايم عشان الحجم) */
function image(id) {
  const row = db.prepare('SELECT image_b64, image_mime FROM excuses WHERE id = ?').get(Number(id));
  if (!row || !row.image_b64) return null;
  return { mime: row.image_mime || 'image/jpeg', buffer: Buffer.from(row.image_b64, 'base64') };
}

function list({ status = 'pending', studentId = null, lectureId = null, limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('e.status = ?'); params.push(String(status)); }
  if (studentId) { where.push('e.student_id = ?'); params.push(String(studentId)); }
  if (lectureId) { where.push('e.lecture_id = ?'); params.push(Number(lectureId)); }
  return db.prepare(`SELECT e.id, e.student_id, e.session_id, e.lecture_id, e.reason, e.status,
      e.submitted_at, e.reviewed_at, e.reviewed_by, e.review_note, e.image_mime,
      s.name AS student_name, COALESCE(en.group_name, s.group_name) AS group_name,
      l.code AS lecture_code, l.name AS lecture_name, sess.opened_at AS session_at
    FROM excuses e
    JOIN students s ON s.id = e.student_id
    LEFT JOIN lectures l ON l.id = e.lecture_id
    LEFT JOIN sessions sess ON sess.id = e.session_id
    LEFT JOIN enrollments en ON en.lecture_id = e.lecture_id AND en.student_id = e.student_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY e.submitted_at DESC LIMIT ?`).all(...params, Math.max(1, Math.min(500, Number(limit) || 200)));
}

function counts() {
  const rows = db.prepare('SELECT status, COUNT(*) n FROM excuses GROUP BY status').all();
  const out = { pending: 0, approved: 0, rejected: 0 };
  rows.forEach((r) => { out[r.status] = Number(r.n); });
  return out;
}

function review(id, decision, actor, note) {
  const row = byId(id);
  if (!row) return { ok: false, error: 'العذر غير موجود.' };
  const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : null;
  if (!status) return { ok: false, error: 'القرار لازم يكون قبول أو رفض.' };
  db.prepare('UPDATE excuses SET status = ?, reviewed_at = ?, reviewed_by = ?, review_note = ? WHERE id = ?')
    .run(status, nowIso(), actor && actor.username ? String(actor.username) : 'system', cleanReason(note) || null, row.id);
  audit.log(db, actor, 'excuse.' + status, `${row.student_id}:${row.session_id}`);
  return { ok: true, row: byId(row.id) };
}

/** الجلسات المعذورة المقبولة لطالب (أو لكل الطلاب في مادة) */
function approvedSessions(studentId = null, lectureId = null) {
  const where = ["status = 'approved'"];
  const params = [];
  if (studentId) { where.push('student_id = ?'); params.push(String(studentId)); }
  if (lectureId) { where.push('lecture_id = ?'); params.push(Number(lectureId)); }
  return db.prepare(`SELECT student_id, session_id FROM excuses WHERE ${where.join(' AND ')}`).all(...params);
}

/** غياب الطالب في الجلسات المنتهية */
function absencesFor(studentId) {
  return db.prepare(`SELECT s.id AS session_id, s.opened_at, s.title,
      l.code AS lecture_code, l.name AS lecture_name, l.id AS lecture_id
    FROM sessions s
    JOIN enrollments en ON en.lecture_id = s.lecture_id AND en.student_id = ?
    LEFT JOIN lectures l ON l.id = s.lecture_id
    WHERE s.status = 'closed'
      AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.session_id = s.id AND a.student_id = ?)
    ORDER BY s.opened_at DESC LIMIT 200`).all(String(studentId), String(studentId));
}

module.exports = {
  absencesFor, MAX_IMAGE_BYTES, MIMES, submit, byId, image, list, counts, review, approvedSessions };
