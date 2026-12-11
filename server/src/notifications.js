'use strict';
/**
 * إشعارات الطالب (v5): أول ما الطالب يوصل حد الغياب في مادة، بيوصله إشعار
 * في «مركز الإشعارات» جوه حسابه، واختياريًا إيميل.
 *
 * الإيميل متقفل افتراضيًا: لازم NOTIFY_EMAIL=1 وإعدادات SMTP شغالة.
 * (عشان محدش يبعت مئات الرسائل بالغلط من غير ما يقصد.)
 *
 * الإشعار نفسه مش بيتكرر: صف واحد لكل (طالب + مادة + نوع)، وبيتحدّث عدد الغياب
 * لو زاد. ولو الطالب حضّر ورجع تحت الحد، الإشعار القديم بيفضل في السجل —
 * السجل بيقول إيه اللي حصل، مش الوضع اللحظي.
 */
const { db } = require('./db');
const config = require('./config');
const attendance = require('./attendance');
const mailer = require('./mailer');

const KIND_WARNING = 'absence_warning';
const LINK = '/me/notifications';

function flag(v) {
  return /^(1|true|yes|on)$/i.test(String(v == null ? '' : v));
}

const emailEnabled = () => flag(config.notifyEmail) && config.mail.mode === 'smtp';

/** إنشاء/تحديث إشعار واحد. بيرجّع { created, updated, row } */
function upsertWarning({ studentId, lecture, absent, threshold }) {
  const existing = db.prepare(`SELECT * FROM notifications WHERE student_id = ? AND lecture_id = ? AND kind = ?`)
    .get(String(studentId), lecture.id, KIND_WARNING);
  const title = `وصلت حد الغياب في ${lecture.name}`;
  const body = `عدد غيابك في مادة ${lecture.name} بقى ${absent}، والحد المسموح ${threshold} غياب. `
    + 'راجع شئون الطلاب قبل ما توصل للحرمان.';
  const now = new Date().toISOString();

  if (!existing) {
    const info = db.prepare(`INSERT INTO notifications
      (student_id, lecture_id, kind, title, body, link, absence_count, threshold, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(String(studentId), lecture.id, KIND_WARNING, title, body, LINK, absent, threshold, now);
    return { created: true, updated: false, id: info.lastInsertRowid };
  }
  if (Number(existing.absence_count) >= Number(absent)) return { created: false, updated: false, id: existing.id };
  db.prepare(`UPDATE notifications SET absence_count = ?, threshold = ?, body = ?, title = ? WHERE id = ?`)
    .run(absent, threshold, body, title, existing.id);
  return { created: false, updated: true, id: existing.id };
}

/**
 * فحص كل المواد (أو مادة واحدة) وتحديث الإشعارات.
 * بيستخدم نفس حساب تقرير الإنذارات، فاللي ظاهر لشئون الطلاب هو اللي بيتبعت للطالب.
 */
function syncWarnings(lectureId = null) {
  const limit = attendance.threshold();
  const lectures = lectureId
    ? [attendance.getLecture(lectureId)].filter(Boolean)
    : attendance.lectureList();
  const out = { created: 0, updated: 0, checked: 0 };
  lectures.forEach((lecture) => {
    /* المادة من غير كشف طلاب مالهاش إنذارات — القائمة المرجعية هي الكشف */
    const hasRoster = db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(lecture.id).n > 0;
    if (!hasRoster) return;
    const rows = attendance.absenceRows(lecture.id, limit);
    rows.forEach((s) => {
      out.checked++;
      const r = upsertWarning({ studentId: s.student_id, lecture, absent: Number(s.absences), threshold: limit });
      if (r.created) out.created++;
      if (r.updated) out.updated++;
    });
  });
  return out;
}

/** إشعار يدوي: لما شئون الطلاب تصدر إنذارًا من صفحة الإنذارات */
function notifyIssued(lectureId, studentId, absentCount, threshold, actor) {
  const lecture = attendance.getLecture(lectureId);
  if (!lecture) return null;
  const r = upsertWarning({ studentId, lecture, absent: Number(absentCount), threshold: Number(threshold) });
  if (r.created || r.updated) {
    const audit = require('./audit');
    audit.log(db, actor, 'notification.absence', `${lecture.code}:${studentId}`);
  }
  return r;
}

/* ---------- قراءة الطالب ---------- */
function forStudent(studentId, { limit = 50 } = {}) {
  const rows = db.prepare(`SELECT n.*, l.code AS lecture_code, l.name AS lecture_name
    FROM notifications n LEFT JOIN lectures l ON l.id = n.lecture_id
    WHERE n.student_id = ? ORDER BY n.created_at DESC LIMIT ?`).all(String(studentId), limit);
  const unread = db.prepare('SELECT COUNT(*) n FROM notifications WHERE student_id = ? AND read_at IS NULL')
    .get(String(studentId)).n;
  return { rows, unread };
}

function unreadCount(studentId) {
  if (!studentId) return 0;
  return db.prepare('SELECT COUNT(*) n FROM notifications WHERE student_id = ? AND read_at IS NULL')
    .get(String(studentId)).n;
}

function markRead(id, studentId) {
  const info = db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND student_id = ? AND read_at IS NULL')
    .run(new Date().toISOString(), Number(id), String(studentId));
  return info.changes > 0;
}

function markAllRead(studentId) {
  const info = db.prepare('UPDATE notifications SET read_at = ? WHERE student_id = ? AND read_at IS NULL')
    .run(new Date().toISOString(), String(studentId));
  return info.changes;
}

/* ---------- الإيميل (اختياري) ---------- */
/**
 * بيبعت الإيميل للإشعارات اللي لسه ما اتبعتش — بس لو NOTIFY_EMAIL=1 و SMTP مضبوط.
 * بيرجّع { enabled, sent, failed, skipped }
 */
async function sendPendingEmails(limit = 50) {
  const out = { enabled: emailEnabled(), sent: 0, failed: 0, skipped: 0 };
  if (!out.enabled) return out;
  const rows = db.prepare(`SELECT n.*, s.email, s.name AS student_name, l.code AS lecture_code
    FROM notifications n
    JOIN students s ON s.id = n.student_id
    LEFT JOIN lectures l ON l.id = n.lecture_id
    WHERE n.email_status IS NULL AND n.read_at IS NULL
    ORDER BY n.created_at LIMIT ?`).all(limit);

  for (const row of rows) {
    if (!row.email) {
      db.prepare("UPDATE notifications SET email_status = 'no-email', email_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      out.skipped++;
      continue;
    }
    try {
      await mailer.sendMail({
        to: row.email,
        subject: row.title,
        text: `مرحبًا ${row.student_name || ''}\n\n${row.body}\n\nحضور — كلية التمريض`
      });
      db.prepare("UPDATE notifications SET email_status = 'sent', email_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      out.sent++;
    } catch (err) {
      db.prepare("UPDATE notifications SET email_status = 'failed', email_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      console.error('[إشعارات] فشل إرسال إيميل: ' + err.message);
      out.failed++;
    }
  }
  return out;
}

module.exports = {
  KIND_WARNING, emailEnabled, upsertWarning, syncWarnings, notifyIssued,
  forStudent, unreadCount, markRead, markAllRead, sendPendingEmails
};
