'use strict';
/**
 * الإنذارات التلقائية: أول ما نسبة غياب الطالب تعدّي حد الإنذار الأول (١٠٪ افتراضيًا)
 * أو حد الحرمان (٢٥٪)، النظام بيعمل بنفسه:
 *   - سجل في auto_warnings (صف واحد لكل طالب/مادة/عتبة — مفيش تكرار)
 *   - إشعار للطالب جوه التطبيق
 *   - خطاب مرقّم (إنذار أو حرمان) في سجل الخطابات
 *
 * التشغيل بيتنادى بعد أي تغيير في الحضور أو الغياب، ومن صفحة المادة كمان،
 * والتصميم idempotent: إعادة التشغيل ما بتعملش صفوف مكررة.
 */
const { db } = require('./db');
const attendance = require('./attendance');
const letters = require('./letters');
const audit = require('./audit');

const LEVELS = [
  { level: 'warn1', thresholdKey: 'warn1', letterKind: 'warn', title: 'إنذار بالغياب', body: 'نسبة غيابك عدّت حد الإنذار الأول. راجع صفحة المادة.' },
  { level: 'deprive', thresholdKey: 'deprive', letterKind: 'deprive', title: 'حرمان من دخول الامتحان', body: 'نسبة غيابك عدّت حد الحرمان. راجع شئون الطلاب.' }
];

function run(lectureId, actor) {
  const id = Number(lectureId);
  if (!id) return { ok: false, error: 'المادة غير معروفة.' };
  let rep;
  try {
    rep = attendance.courseReport(id);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const created = [];
  rep.students.forEach((s) => {
    LEVELS.forEach((L) => {
      const limit = Number(rep.thresholds[L.thresholdKey]) || 0;
      if (!limit || s.absencePct < limit) return;
      const exists = db.prepare('SELECT id FROM auto_warnings WHERE lecture_id = ? AND student_id = ? AND level = ?')
        .get(id, s.id, L.level);
      if (exists) return;
      const at = new Date().toISOString();
      const tx = db.transaction(() => {
        const letter = letters.issue({
          studentId: s.id,
          kind: L.letterKind,
          lectureId: id,
          note: `${rep.lecture.code} — ${L.level === 'deprive' ? 'حرمان' : 'إنذار'} آلي (${s.absencePct}%)`
        }, actor);
        db.prepare(`INSERT INTO auto_warnings (lecture_id, student_id, level, pct, absent_hours, total_hours, letter_id, created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(id, s.id, L.level, s.absencePct, s.hours.absent, s.hours.counted,
        letter.ok ? letter.letter.id : null, at);
        /* إشعار جوه التطبيق بس — الإيميل بيفضل على مساره القديم (إنذار حد الغياب) */
        db.prepare(`INSERT INTO notifications (student_id, lecture_id, kind, title, body, link, absence_count, threshold, created_at, email_status)
          VALUES (?,?,?,?,?,?,?,?,?, 'in-app')
          ON CONFLICT (student_id, lecture_id, kind) DO NOTHING`).run(
          s.id, id, L.level, L.title,
          `${rep.lecture.code} — ${rep.lecture.name}: نسبة الغياب ${s.absencePct}%`,
          '/me/notifications', Math.round(s.hours.absent), limit, at);
        /* طابور إرسال خارجي: بيتفضّى بعدين بواتساب أو SMS — مفيش إيميل ومفيش بنية تحتية مدفوعة */
        try {
          db.prepare(`INSERT INTO outbox (student_id, lecture_id, kind, channel, target, body, created_at, status)
            VALUES (?,?,?,?,?,?,?, 'pending')`).run(
            s.id, id, L.level, 'whatsapp', null,
            `${rep.lecture.code} — ${L.title}: نسبة الغياب ${s.absencePct}% (${s.absencePct >= (Number(rep.thresholds.deprive) || 25) ? 'حرمان' : 'إنذار'})`,
            at);
        } catch (e) { console.error('[outbox]', e.message); }
        audit.log(db, actor, 'auto.warning', `${rep.lecture.code}:${s.id}:${L.level} (${s.absencePct}%)`);
      });
      tx();
      created.push({ studentId: s.id, level: L.level, pct: s.absencePct });
    });
  });
  return { ok: true, created, lecture: rep.lecture.code };
}

/** قايمة الإنذارات الآلية (لصفحة الإنذارات) */
function list({ lectureId = null, level = null, limit = 300 } = {}) {
  let sql = `SELECT w.*, s.name AS student_name, l.code AS lecture_code, l.name AS lecture_name
    FROM auto_warnings w
    LEFT JOIN students s ON s.id = w.student_id
    LEFT JOIN lectures l ON l.id = w.lecture_id`;
  const where = [];
  const params = [];
  if (lectureId) { where.push('w.lecture_id = ?'); params.push(Number(lectureId)); }
  if (level) { where.push('w.level = ?'); params.push(String(level)); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY w.id DESC LIMIT ?';
  params.push(Number(limit) || 300);
  return db.prepare(sql).all(...params);
}

module.exports = { run, list, LEVELS };
