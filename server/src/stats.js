'use strict';
/**
 * إحصائيات الكلية (v6): صورة واحدة تقول الوضع الحالي للحضور.
 *
 *  1) نسبة الحضور لكل مادة في جدول واحد.
 *  2) أول ٢٠ طالبًا في عدد الغياب (ترتيب على مستوى الكلية أو مواد محاضر معيّن).
 *  3) الاتجاه أسبوعًا بأسبوع (نسبة الحضور لكل أسبوع).
 *
 * الأدوار:
 *   admin   → كل المواد + ترتيب الطلاب + الاتجاه.
 *   faculty → مواده هو بس، ومن غير ترتيب الطلاب (الأسماء مش من شغله).
 *   affairs → أرقام المواد والاتجاه مجمّعة، ومن غير ترتيب أسماء الطلاب.
 *
 * الحساب زي باقي التطبيق: الجلسات «المنتهية» بس، والطلاب المفعّلون في كشف المادة.
 */
const { db } = require('./db');
const clock = require('./clock');

const MAX_TOP = 20;
const MAX_WEEKS = 12;

/* «مواد المحاضر» = اللي هو أساسي فيها أو مشارك (جدول lecture_teachers)، وowner_user_id للأمان */
const MINE = "(l.owner_user_id = ? OR EXISTS (SELECT 1 FROM lecture_teachers lt WHERE lt.lecture_id = l.id AND lt.user_id = ?))";

/** نسبة الحضور لكل مادة */
function courses({ ownerId = null, demoOnly = false } = {}) {
  const rows = db.prepare(`SELECT l.id, l.code, l.name, l.owner_user_id, u.name AS owner_name,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = l.id) AS roster,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id AND s.status = 'closed') AS closed,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id AND s.status = 'open') AS open,
      (SELECT COUNT(*) FROM attendance a
        JOIN sessions s ON s.id = a.session_id
        JOIN enrollments e ON e.lecture_id = s.lecture_id AND e.student_id = a.student_id
        WHERE s.lecture_id = l.id AND s.status = 'closed') AS present
    FROM lectures l LEFT JOIN users u ON u.id = l.owner_user_id
    WHERE 1=1 ${ownerId ? 'AND ' + MINE : ''} ${demoOnly ? 'AND l.is_demo = 1' : ''}
    ORDER BY l.code`).all(...(ownerId ? [Number(ownerId), Number(ownerId)] : []));

  return rows.map((r) => {
    const expected = Number(r.roster) * Number(r.closed);
    const present = Math.min(Number(r.present), expected);
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      owner_name: r.owner_name,
      roster: Number(r.roster),
      closed: Number(r.closed),
      open: Number(r.open),
      present,
      expected,
      absences: Math.max(0, expected - present),
      pct: expected ? Math.round((present / expected) * 100) : null,
      ready: expected > 0
    };
  });
}

/** أول N طالبًا في عدد الغياب — مجموع كل المواد (أو مواد محاضر معيّن) */
function topAbsences({ limit = MAX_TOP, ownerId = null } = {}) {
  const rows = db.prepare(`SELECT e.student_id AS id, st.name, st.group_name,
      l.code AS lecture_code, COUNT(*) AS absences
    FROM enrollments e
    JOIN students st ON st.id = e.student_id AND st.active = 1
    JOIN lectures l ON l.id = e.lecture_id
    JOIN sessions s ON s.lecture_id = e.lecture_id AND s.status = 'closed'
    LEFT JOIN attendance a ON a.session_id = s.id AND a.student_id = e.student_id
    WHERE a.id IS NULL ${ownerId ? 'AND ' + MINE : ''}
    GROUP BY e.student_id, st.name, st.group_name, l.code`).all(...(ownerId ? [Number(ownerId), Number(ownerId)] : []));

  const byStudent = new Map();
  rows.forEach((r) => {
    const key = r.id;
    if (!byStudent.has(key)) {
      byStudent.set(key, { id: r.id, name: r.name, group_name: r.group_name || '', absences: 0, courses: [] });
    }
    const s = byStudent.get(key);
    s.absences += Number(r.absences);
    s.courses.push({ code: r.lecture_code, absences: Number(r.absences) });
  });

  return Array.from(byStudent.values())
    .sort((a, b) => b.absences - a.absences || String(a.name).localeCompare(String(b.name), 'ar'))
    .slice(0, Math.max(1, Math.min(MAX_TOP, Number(limit) || MAX_TOP)));
}

/**
 * الاتجاه أسبوعًا بأسبوع. الأسبوع بيبدأ السبت (زي أسبوع الكلية) بتوقيت config.tz.
 * «المتوقع» = عدد طلاب كشف المادة × عدد جلساتها المنتهية في الأسبوع.
 */
function trend({ weeks = 8, ownerId = null, now = new Date() } = {}) {
  const count = Math.max(1, Math.min(MAX_WEEKS, Number(weeks) || 8));
  const sessions = db.prepare(`SELECT s.id, s.opened_at,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = s.lecture_id) AS roster,
      (SELECT COUNT(*) FROM attendance a
        JOIN enrollments e ON e.lecture_id = s.lecture_id AND e.student_id = a.student_id
        WHERE a.session_id = s.id) AS present
    FROM sessions s JOIN lectures l ON l.id = s.lecture_id
    WHERE s.status = 'closed' ${ownerId ? 'AND ' + MINE : ''}`)
    .all(...(ownerId ? [Number(ownerId), Number(ownerId)] : []));

  const buckets = new Map();
  sessions.forEach((s) => {
    if (!s.opened_at) return;
    const at = new Date(s.opened_at);
    if (Number.isNaN(at.getTime())) return;
    const local = clock.localNow(at);
    const week = clock.weekStart(local.date, local.weekday);
    const key = week.start;
    if (!buckets.has(key)) buckets.set(key, { key, start: week.start, end: week.end, sessions: 0, present: 0, expected: 0 });
    const b = buckets.get(key);
    b.sessions += 1;
    b.expected += Number(s.roster);
    b.present += Math.min(Number(s.present), Number(s.roster));
  });

  const current = clock.weekOf(now);
  const list = [];
  for (let i = count - 1; i >= 0; i--) {
    const startDate = new Date(Date.parse(current.start + 'T00:00:00Z') - i * 7 * 864e5).toISOString().slice(0, 10);
    const b = buckets.get(startDate) || { key: startDate, start: startDate, end: null, sessions: 0, present: 0, expected: 0 };
    const end = b.end || new Date(Date.parse(startDate + 'T00:00:00Z') + 6 * 864e5).toISOString().slice(0, 10);
    list.push({
      ...b,
      end,
      pct: b.expected ? Math.round((b.present / b.expected) * 100) : null,
      current: startDate === current.start
    });
  }
  return list;
}

/** كل أرقام اللوحة حسب دور المستخدم */
function overview({ role = 'admin', userId = null, now = new Date(), demoOnly = false } = {}) {
  const ownerId = role === 'faculty' ? Number(userId) : null;
  const courseRows = courses({ ownerId, demoOnly });
  const trendRows = demoOnly ? [] : trend({ ownerId, now });
  const withData = courseRows.filter((c) => c.ready);

  const totalExpected = withData.reduce((n, c) => n + c.expected, 0);
  const totalPresent = withData.reduce((n, c) => n + c.present, 0);

  const totals = {
    students: ownerId
      ? db.prepare(`SELECT COUNT(DISTINCT e.student_id) n FROM enrollments e JOIN lectures l ON l.id = e.lecture_id
          WHERE ${MINE}`).get(ownerId, ownerId).n
      : db.prepare('SELECT COUNT(*) n FROM students WHERE active = 1').get().n,
    courses: courseRows.length,
    closed: courseRows.reduce((n, c) => n + c.closed, 0),
    open: courseRows.reduce((n, c) => n + c.open, 0),
    pct: totalExpected ? Math.round((totalPresent / totalExpected) * 100) : null,
    atRisk: 0
  };

  /* ترتيب الطلاب: للمدير بس. المحاضر بيشوف مواده، وشئون الطلاب بتشوف الأرقام المجمّعة. */
  const top = role === 'admin' ? topAbsences({ ownerId: null }) : null;
  totals.atRisk = top ? top.filter((t) => t.absences >= 3).length : 0;

  return {
    role,
    ownerId,
    courses: courseRows,
    top,
    trend: trendRows,
    totals,
    threshold: Number(db.prepare("SELECT value FROM meta WHERE key = 'absence.threshold'").get()?.value) || 3
  };
}

module.exports = { MAX_TOP, MAX_WEEKS, courses, topAbsences, trend, overview };
