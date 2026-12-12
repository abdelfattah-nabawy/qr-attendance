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
const Locks = require('./locks');
const attendance = require('./attendance');
const mailer = require('./mailer');
const clock = require('./clock');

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

/* ---------- الإيميل (اختياري، مقفول افتراضيًا) ---------- */
const baseUrl = () => String(config.publicUrl || '').replace(/\/$/, '');

function logMail(to, subject, sent) {
  db.prepare('INSERT INTO mail_log (to_email, subject, mode, ok, error) VALUES (?,?,?,?,?)')
    .run(to, subject, sent.mode || config.mail.mode, sent.ok ? 1 : 0, sent.error || null);
}

/**
 * بيبعت الإيميل للإشعارات اللي لسه ما اتبعتش — بس لو NOTIFY_EMAIL=1 و SMTP مضبوط.
 * كل إشعار بيتبعت مرة واحدة: الإشعار نفسه صف واحد لكل (طالب + مادة + نوع)،
 * وبعد الإرسال بيتعلّم email_status = 'sent' فمش بيتكرر.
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
    const lectureName = row.lecture_name || row.lecture_code || 'المادة';
    const mail = mailer.warningEmail({
      name: row.student_name || '',
      lecture: lectureName,
      absent: row.absence_count == null ? '' : row.absence_count,
      threshold: row.threshold == null ? attendance.threshold() : row.threshold,
      url: baseUrl() ? baseUrl() + '/me' : null
    });
    const sent = await mailer.sendMail({ to: row.email, ...mail });
    logMail(row.email, mail.subject, sent);
    if (sent.ok) {
      db.prepare("UPDATE notifications SET email_status = 'sent', email_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      out.sent++;
    } else {
      db.prepare("UPDATE notifications SET email_status = 'failed', email_at = ? WHERE id = ?")
        .run(new Date().toISOString(), row.id);
      console.error('[إشعارات] فشل إرسال إيميل: ' + (sent.error || ''));
      out.failed++;
    }
  }
  return out;
}

/* ---------- الملخص الأسبوعي ---------- */
/**
 * ملخص أسبوع واحد لطالب: لكل مادة هو في كشفها، الجلسات المنتهية في الأسبوع وغيابه فيها.
 * «الأسبوع» بيتحسب بتوقيت الكلية (السبت → الجمعة).
 */
function weeklySummaryFor(studentId, week) {
  /* التواريخ في القاعدة UTC، والأسبوع بتوقيت الكلية — بنقارن بالتاريخ المحلي،
     وإلا الجلسات بين نص الليل والساعة ٢ بتتحسب على اليوم اللي قبله. */
  const rows = db.prepare(`SELECT s.id AS session_id, s.opened_at, a.id AS attendance_id, l.code, l.name
    FROM enrollments e
    JOIN lectures l ON l.id = e.lecture_id
    JOIN sessions s ON s.lecture_id = e.lecture_id AND s.status = 'closed'
    LEFT JOIN attendance a ON a.session_id = s.id AND a.student_id = e.student_id
    WHERE e.student_id = ?
    ORDER BY l.code, s.opened_at`).all(String(studentId));

  const byLecture = new Map();
  rows.forEach((r) => {
    const day = clock.localNow(new Date(r.opened_at)).date;
    if (day < week.start || day > week.end) return;
    if (!byLecture.has(r.code)) byLecture.set(r.code, { code: r.code, name: r.name, sessions: 0, absent: 0 });
    const agg = byLecture.get(r.code);
    agg.sessions += 1;
    if (r.attendance_id == null) agg.absent += 1;
  });

  const lectures = Array.from(byLecture.values()).map((l) => ({
    code: l.code, name: l.name, sessions: l.sessions, absent: l.absent, present: l.sessions - l.absent
  }));
  return {
    lectures,
    sessions: lectures.reduce((n, l) => n + l.sessions, 0),
    absent: lectures.reduce((n, l) => n + l.absent, 0)
  };
}

/** أسبوع الملخص: الأسبوع اللي فيه «امبارح» — يعني يوم السبت بيلخّص الأسبوع اللي خلص */
function targetWeek(now = new Date()) {
  const yesterday = new Date(now.getTime() - 864e5);
  const local = clock.localNow(yesterday);
  return clock.weekStart(local.date, local.weekday);
}

function weekLabel(week) {
  const fmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', day: 'numeric', month: 'long' });
  const a = fmt.format(new Date(week.start + 'T00:00:00Z'));
  const b = fmt.format(new Date(week.end + 'T00:00:00Z'));
  return `${a} — ${b}`;
}

/**
 * بيبعت الملخص الأسبوعي للطلاب اللي ليهم بريد ومادة واحدة على الأقل.
 * صف واحد لكل (طالب + أسبوع) في weekly_reports، فمفيش تكرار لو اتنادى أكتر من مرة.
 * force: يبعت حتى لو الإرسال المجدول لسه مش مستحق (زر «ابعت الآن» في لوحة المدير).
 */
async function sendWeeklySummaries({ now = new Date(), force = false, limit = 500, week = null } = {}) {
  const out = { enabled: emailEnabled(), week: week || targetWeek(now), sent: 0, failed: 0, skipped: 0, empty: 0 };
  out.label = weekLabel(out.week);
  if (!out.enabled) return out;
  if (!force && !weeklyDue(now)) return out;

  const students = db.prepare(`SELECT s.id, s.name, s.email FROM students s
    WHERE s.active = 1 AND s.email IS NOT NULL AND s.email <> ''
      AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = s.id)
    ORDER BY s.id LIMIT ?`).all(limit);

  const threshold = attendance.threshold();
  for (const st of students) {
    const done = db.prepare('SELECT id FROM weekly_reports WHERE student_id = ? AND week_start = ?')
      .get(st.id, out.week.start);
    if (done) { out.skipped++; continue; }

    const summary = weeklySummaryFor(st.id, out.week);
    if (!summary.sessions) { out.empty++; continue; }

    const mail = mailer.weeklyEmail({
      name: st.name, weekLabel: out.label, rows: summary.lectures, threshold,
      url: baseUrl() ? baseUrl() + '/me' : null
    });
    const sent = await mailer.sendMail({ to: st.email, ...mail });
    logMail(st.email, mail.subject, sent);
    db.prepare(`INSERT INTO weekly_reports (student_id, week_start, week_end, sessions, absent, email_status, email_at, created_at)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(student_id, week_start) DO UPDATE SET
        email_status = excluded.email_status, email_at = excluded.email_at,
        sessions = excluded.sessions, absent = excluded.absent`)
      .run(st.id, out.week.start, out.week.end, summary.sessions, summary.absent,
        sent.ok ? 'sent' : 'failed', new Date().toISOString(), new Date().toISOString());
    if (sent.ok) out.sent++; else out.failed++;
  }
  return out;
}

/** هل الإرسال الأسبوعي مستحق دلوقتي؟ (يوم الساعة المحددين بتوقيت الكلية، ومرة واحدة للأسبوع) */
function weeklyDue(now = new Date()) {
  if (!emailEnabled() || !config.weekly.enabled) return false;
  const local = clock.localNow(now);
  if (local.weekday !== config.weekly.day || local.hour < config.weekly.hour) return false;
  const week = targetWeek(now);
  const any = db.prepare('SELECT COUNT(*) n FROM weekly_reports WHERE week_start = ?').get(week.start).n;
  return Number(any) === 0;
}

let timer = null;
const WEEKLY_TICK_MS = Math.max(60, Number(process.env.WEEKLY_TICK_SECONDS || 900)) * 1000;

function startWeekly() {
  if (!config.weekly.enabled) return;
  if (timer) return;
  const run = () => {
    /* قفل في قاعدة البيانات: نسخة واحدة بس تبعت الملخص الأسبوعي */
    const lock = Locks.withLock(db, 'weekly-summaries', 1800, () => {
      sendWeeklySummaries().catch((e) => console.error('[إشعارات] فشل الملخص الأسبوعي: ' + e.message));
    });
    if (!lock.ran) return;
  };
  run();
  timer = setInterval(run, WEEKLY_TICK_MS);
  if (timer.unref) timer.unref();
}

function stopWeekly() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** حالة الإيميل للوحة المدير */
function emailStats() {
  const counts = { pending: 0, sent: 0, failed: 0, 'no-email': 0 };
  db.prepare('SELECT email_status, COUNT(*) n FROM notifications GROUP BY email_status').all()
    .forEach((r) => { counts[r.email_status || 'pending'] = r.n; });
  const weekly = db.prepare('SELECT COUNT(*) n FROM weekly_reports').get().n;
  const lastWeekly = db.prepare('SELECT * FROM weekly_reports ORDER BY week_start DESC, id DESC LIMIT 1').get();
  const mailLog = db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 8').all();
  return { enabled: emailEnabled(), counts, weekly, lastWeekly: lastWeekly || null, mailLog };
}

module.exports = {
  KIND_WARNING, emailEnabled, upsertWarning, syncWarnings, notifyIssued,
  forStudent, unreadCount, markRead, markAllRead, sendPendingEmails,
  weeklySummaryFor, targetWeek, weekLabel, sendWeeklySummaries, weeklyDue,
  startWeekly, stopWeekly, emailStats
};
