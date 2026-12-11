'use strict';
/**
 * قراءة الحضور + إنذارات الغياب.
 *
 * كل الدوال هنا قراءة فقط — مفيش أي كتابة على الحضور. التسجيل والتعديل والحذف
 * لصاحب الجلسة (عضو هيئة التدريس) أو المدير، وشئون الطلاب بيقروا من هنا بس.
 *
 * حساب الغياب:
 *   الغياب في مادة = جلسة «منتهية» للمادة، والطالب مربوط بالمادة (enrollments)، ومفيش
 *   صف حضور له فيها. الجلسة المفتوحة ما بتتحسبش عشان لسه ممكن يسجّل فيها.
 *   المواد اللي ملهاش كشف مرفوع ما بيطلعش لها إنذارات (مفيش قائمة طلاب مرجعية).
 */
const { db } = require('./db');
const audit = require('./audit');
const regulation = require('./regulation');
const excuses = require('./excuses');

const THRESHOLD_KEY = 'absence.threshold';
const DEFAULT_THRESHOLD = 3;
const MIN_THRESHOLD = 1;
const MAX_THRESHOLD = 30;

/* ---------- حد الإنذار ---------- */
function threshold() {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(THRESHOLD_KEY);
  const n = Number(row && row.value);
  return Number.isInteger(n) && n >= MIN_THRESHOLD && n <= MAX_THRESHOLD ? n : DEFAULT_THRESHOLD;
}

function setThreshold(value, actor) {
  const n = Number(String(value == null ? '' : value).trim());
  if (!Number.isInteger(n) || n < MIN_THRESHOLD || n > MAX_THRESHOLD) {
    return { ok: false, error: `حد الإنذار لازم يكون رقمًا صحيحًا من ${MIN_THRESHOLD} إلى ${MAX_THRESHOLD}.` };
  }
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(THRESHOLD_KEY, String(n));
  audit.log(db, actor, 'absence.threshold', String(n));
  return { ok: true, value: n };
}

/* ---------- المواد ---------- */
function lectureList({ demoOnly = false } = {}) {
  return db.prepare(`SELECT l.*, u.name AS owner_name,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = l.id) AS roster_count,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id) AS sessions_count,
      (SELECT COUNT(*) FROM sessions s WHERE s.lecture_id = l.id AND s.status = 'closed') AS closed_count
    FROM lectures l LEFT JOIN users u ON u.id = l.owner_user_id
    ${demoOnly ? 'WHERE l.is_demo = 1' : ''}
    ORDER BY l.code`).all();
}

function getLecture(id) {
  return db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(id));
}

/* ---------- قائمة طلاب الجلسة ---------- */
/**
 * طلاب الجلسة = كشف المادة. لو المادة لسه ملهاش كشف، بنرجع كل الطلاب المفعّلين
 * (زي تصدير الجلسة القديم) ونعلّم إن ده مش كشف مادة.
 */
function sessionRoster(session) {
  const enrolled = session.lecture_id ? db.prepare(`SELECT s.id, s.name, COALESCE(e.group_name, s.group_name) AS group_name
      FROM enrollments e JOIN students s ON s.id = e.student_id
      WHERE e.lecture_id = ? AND s.active = 1
      ORDER BY group_name, s.name`).all(session.lecture_id) : [];
  if (enrolled.length) return { students: enrolled, enrolled: true };
  return {
    students: db.prepare("SELECT id, name, group_name FROM students WHERE active = 1 ORDER BY group_name, name").all(),
    enrolled: false
  };
}

/* ---------- قائمة الجلسات (شئون الطلاب) ---------- */
function sessionsOverview({ lecture = null, status = '', q = '', limit = 200 } = {}) {
  let sql = `SELECT s.*, l.code AS lecture_code, l.name AS lecture_name, u.name AS owner_name,
      (SELECT COUNT(*) FROM attendance a WHERE a.session_id = s.id) AS present,
      (SELECT COUNT(*) FROM enrollments e WHERE e.lecture_id = s.lecture_id) AS roster_count,
      (SELECT COUNT(*) FROM attendance a JOIN enrollments e ON e.student_id = a.student_id AND e.lecture_id = s.lecture_id
        WHERE a.session_id = s.id) AS enrolled_present
    FROM sessions s
    LEFT JOIN lectures l ON l.id = s.lecture_id
    LEFT JOIN users u ON u.id = s.created_by
    WHERE 1=1`;
  const params = [];
  if (lecture) { sql += ' AND s.lecture_id = ?'; params.push(Number(lecture)); }
  if (status === 'open' || status === 'closed') { sql += ' AND s.status = ?'; params.push(status); }
  if (q) { sql += ' AND (s.title LIKE ? OR s.hall LIKE ? OR l.code LIKE ?)'; params.push('%' + q + '%', '%' + q + '%', '%' + q + '%'); }
  sql += ' ORDER BY s.opened_at DESC LIMIT ?';
  params.push(limit);

  const activeTotal = db.prepare('SELECT COUNT(*) n FROM students WHERE active = 1').get().n;
  const rows = db.prepare(sql).all(...params);
  rows.forEach((s) => {
    s.roster = s.roster_count > 0;
    s.total = s.roster ? s.roster_count : activeTotal;
    s.absent = s.roster
      ? Math.max(0, s.roster_count - s.enrolled_present)
      : Math.max(0, activeTotal - s.present);
  });
  return rows;
}

function overviewStats(rows) {
  const open = rows.filter((r) => r.status === 'open').length;
  return { sessions: rows.length, open, closed: rows.length - open };
}

/* ---------- حضور جلسة واحدة بالتفصيل ---------- */
function sessionDetail(sessionId) {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(String(sessionId || ''));
  if (!session) return null;
  const lecture = session.lecture_id ? getLecture(session.lecture_id) : null;
  const owner = session.created_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(session.created_by) : null;
  const roster = sessionRoster(session);

  const records = db.prepare(`SELECT a.student_id, a.checked_at, a.method, a.flag, a.distance, a.device, a.note,
      s.name, s.group_name
    FROM attendance a JOIN students s ON s.id = a.student_id
    WHERE a.session_id = ? ORDER BY a.checked_at DESC`).all(session.id);

  const presentIds = new Set(records.map((r) => r.student_id));
  const rosterIds = new Set(roster.students.map((s) => s.id));
  const absent = roster.students.filter((s) => !presentIds.has(s.id));
  const present = roster.students.filter((s) => presentIds.has(s.id))
    .map((s) => ({ ...s, record: records.find((r) => r.student_id === s.id) }));
  // حضور طلاب مش في كشف المادة (اتسجلوا قبل ما الكشف يترفع، أو كشف ناقص)
  const outside = records.filter((r) => !rosterIds.has(r.student_id));

  return {
    session, lecture, owner,
    roster,
    present, absent, outside,
    totals: {
      total: roster.students.length,
      present: present.length,
      absent: absent.length,
      outside: outside.length,
      pct: roster.students.length ? Math.round((present.length / roster.students.length) * 100) : 0
    }
  };
}

/* ---------- الغياب ---------- */
function absenceRows(lectureId, min) {
  const rows = db.prepare(`SELECT e.student_id, s.name, COALESCE(e.group_name, s.group_name) AS group_name,
      COUNT(*) AS absences, GROUP_CONCAT(sess.opened_at) AS dates
    FROM enrollments e
    JOIN students s ON s.id = e.student_id
    JOIN sessions sess ON sess.lecture_id = e.lecture_id AND sess.status = 'closed'
    LEFT JOIN attendance a ON a.session_id = sess.id AND a.student_id = e.student_id
    WHERE e.lecture_id = ? AND s.active = 1 AND a.id IS NULL
    GROUP BY e.student_id, s.name, e.group_name, s.group_name
    HAVING COUNT(*) >= ?
    ORDER BY absences DESC, s.name`).all(Number(lectureId), min);

  const issued = new Map(db.prepare('SELECT * FROM absence_warnings WHERE lecture_id = ?').all(Number(lectureId))
    .map((w) => [w.student_id, w]));

  return rows.map((r) => {
    const w = issued.get(r.student_id);
    return {
      ...r,
      dates: String(r.dates || '').split(',').filter(Boolean).sort(),
      issued_at: w ? w.issued_at : null,
      issued_by: w ? w.issued_by : null
    };
  });
}

/**
 * تقرير الإنذارات: مادة مادة، الطلاب اللي وصلوا الحد أو عدّوه.
 * بيتحسب لحظيًا، فأي غياب جديد بيظهر على طول، وأي حضور اتسجل بيرجّع الطالب تحت الحد.
 */
function report({ lecture = null, min = null } = {}) {
  const limit = min == null ? threshold() : Number(min);
  const lectures = lecture
    ? [getLecture(lecture)].filter(Boolean)
    : lectureList();
  const groups = [];
  lectures.forEach((l) => {
    if (!l.roster_count) {
      groups.push({ lecture: l, students: [], skipped: true, closedSessions: l.closed_count || 0 });
      return;
    }
    const students = absenceRows(l.id, limit);
    groups.push({ lecture: l, students, skipped: false, closedSessions: l.closed_count || 0 });
  });
  const total = groups.reduce((n, g) => n + g.students.length, 0);
  const issued = groups.reduce((n, g) => n + g.students.filter((s) => s.issued_at).length, 0);
  return { threshold: limit, groups, total, issued, pending: total - issued };
}

/* ---------- إصدار الإنذار ---------- */
function issueWarning(lectureId, studentId, actor) {
  const lecture = getLecture(lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const enrollment = db.prepare('SELECT * FROM enrollments WHERE lecture_id = ? AND student_id = ?')
    .get(lecture.id, String(studentId));
  if (!enrollment) return { ok: false, error: 'الطالب مش في كشف المادة دي.' };
  const min = threshold();
  const current = db.prepare(`SELECT COUNT(*) n FROM sessions sess
      LEFT JOIN attendance a ON a.session_id = sess.id AND a.student_id = ?
    WHERE sess.lecture_id = ? AND sess.status = 'closed' AND a.id IS NULL`).get(String(studentId), lecture.id).n;
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO absence_warnings (lecture_id, student_id, absence_count, threshold, issued_at, issued_by)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(lecture_id, student_id) DO UPDATE SET
      absence_count = excluded.absence_count, threshold = excluded.threshold,
      issued_at = excluded.issued_at, issued_by = excluded.issued_by`)
    .run(lecture.id, String(studentId), current, min, at, actor && actor.username ? actor.username : String(actor || ''));
  audit.log(db, actor, 'absence.warning.issue', `${lecture.code}:${studentId} (${current})`);
  return { ok: true, at, count: current };
}

function unissueWarning(lectureId, studentId, actor) {
  const lecture = getLecture(lectureId);
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const n = db.prepare('DELETE FROM absence_warnings WHERE lecture_id = ? AND student_id = ?')
    .run(lecture.id, String(studentId)).changes;
  if (n) audit.log(db, actor, 'absence.warning.unissue', `${lecture.code}:${studentId}`);
  return { ok: true, removed: n };
}

/* =======================================================================
   تقرير المادة (v5): نسبة حضور كل طالب + اللي وصلوا حد الغياب
   ======================================================================= */
/**
 * التقرير بيحسب على الجلسات «المنتهية» بس — الجلسة المفتوحة لسه ممكن حد يسجّل فيها.
 * الطالب اللي في كشف المادة ومفيش له حضور في جلسة منتهية = غايب فيها.
 */
function courseReport(lectureId) {
  const lecture = getLecture(lectureId);
  if (!lecture) return null;
  const limit = threshold();

  const closed = db.prepare(`SELECT id, title, opened_at, hours, kind FROM sessions
    WHERE lecture_id = ? AND status = 'closed' ORDER BY opened_at`).all(lecture.id);
  const openCount = db.prepare("SELECT COUNT(*) n FROM sessions WHERE lecture_id = ? AND status = 'open'")
    .get(lecture.id).n;

  const enrolled = db.prepare(`SELECT e.student_id AS id, s.name, COALESCE(e.group_name, s.group_name) AS group_name
    FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.lecture_id = ? AND s.active = 1
    ORDER BY group_name, s.name`).all(lecture.id);

  const attended = db.prepare(`SELECT a.student_id AS id, a.session_id AS session_id
    FROM attendance a JOIN sessions s ON s.id = a.session_id
    WHERE s.lecture_id = ? AND s.status = 'closed'`).all(lecture.id);
  const presentBy = new Map();
  const presentIn = new Map();
  attended.forEach((r) => {
    presentBy.set(r.id, (presentBy.get(r.id) || 0) + 1);
    if (!presentIn.has(r.id)) presentIn.set(r.id, new Set());
    presentIn.get(r.id).add(r.session_id);
  });

  const total = closed.length;
  const hoursOf = (row) => (Number(row.hours) > 0 ? Number(row.hours) : 1);
  const kindOf = (row) => String(row.kind || 'نظري');
  const limits = regulation.thresholdsFor(lecture);

  /* الخطة السنوية: عدد جلسات مخططة لكل نوع. لو موجودة، النسبة بتتحسب عليها،
     وبنحسب ساعات الجلسة من متوسط ساعات النوع اللي اتعمل فعلًا (افتراضي ساعة). */
  const heldByKind = {};
  closed.forEach((c) => {
    const k = kindOf(c);
    if (!heldByKind[k]) heldByKind[k] = { hours: 0, sessions: 0 };
    heldByKind[k].hours += hoursOf(c);
    heldByKind[k].sessions += 1;
  });
  const plannedOf = (k) => {
    const n = Number(lecture[regulation.PLANNED_FIELD[k]] || 0);
    const held = heldByKind[k];
    const heldHours = held ? held.hours : 0;
    if (!n) return { planned: 0, hours: 0, heldHours };
    const per = held && held.sessions ? held.hours / held.sessions : 1;
    return { planned: n, hours: Math.round(n * per * 10) / 10, heldHours };
  };
  const plan = {};
  regulation.KINDS.forEach((k) => { plan[k] = plannedOf(k); });

  const excusedBy = new Map();
  excuses.approvedSessions(null, lecture.id).forEach((r) => {
    if (!excusedBy.has(r.student_id)) excusedBy.set(r.student_id, new Set());
    excusedBy.get(r.student_id).add(r.session_id);
  });

  const students = enrolled.map((s) => {
    const mine = presentIn.get(s.id) || new Set();
    const excusedSet = excusedBy.get(s.id) || new Set();
    const kinds = {};
    let totalHours = 0;
    let presentHours = 0;
    let excusedHours = 0;
    let rawAbsentHours = 0;
    const missed = [];
    const excusedDates = [];
    closed.forEach((c) => {
      const h = hoursOf(c);
      const k = kindOf(c);
      if (!kinds[k]) kinds[k] = { kind: k, totalHours: 0, presentHours: 0, excusedHours: 0 };
      kinds[k].totalHours += h;
      totalHours += h;
      if (mine.has(c.id)) { kinds[k].presentHours += h; presentHours += h; return; }
      rawAbsentHours += h;
      if (excusedSet.has(c.id)) { kinds[k].excusedHours += h; excusedHours += h; excusedDates.push(c.opened_at); return; }
      missed.push(c.opened_at);
    });

    const perKind = Object.values(kinds).map((k) => {
      const plannedHours = plan[k.kind] && plan[k.kind].hours ? plan[k.kind].hours : 0;
      /* الغياب بيتحسب من الجلسات اللي اتعملت فعلًا.
         لو فيه خطة سنوية: النسبة على ساعات الخطة. لو مفيش: على الساعات المحسوبة (بعد الأعذار). */
      const heldCounted = Math.max(0, k.totalHours - k.excusedHours);
      const counted = heldCounted;
      const absent = Math.max(0, heldCounted - k.presentHours);
      const base = plannedHours > 0 ? plannedHours : counted;
      const st = regulation.statusFromHours({
        totalHours: base, absentHours: absent,
        rawAbsentHours: Math.max(0, k.totalHours - k.presentHours),
        rawTotalHours: k.totalHours, thresholds: limits
      });
      return {
        kind: k.kind, hours: k.totalHours, plannedHours: base, countedHours: counted, absentHours: absent,
        absencePct: st.absencePct, status: st.status, label: st.label
      };
    });

    const plannedTotal = Object.values(plan).reduce((n, p) => n + (p.hours || 0), 0);
    const countedHours = Math.max(0, totalHours - excusedHours);
    const absentHours = Math.max(0, countedHours - presentHours);
    const baseTotal = plannedTotal > 0 ? plannedTotal : countedHours;
    const overall = regulation.statusFromHours({
      totalHours: baseTotal, absentHours, rawAbsentHours, rawTotalHours: totalHours, thresholds: limits
    });
    const worst = regulation.worstStatus([overall.status].concat(perKind.map((k) => k.status)));
    const statusMeta = regulation.STATUS[worst] || regulation.STATUS.ok;
    const absentSessions = Math.max(0, total - mine.size - excusedSet.size);

    return {
      id: s.id,
      name: s.name,
      group_name: s.group_name || '',
      present: mine.size,
      absent: absentSessions,
      total,
      counted: Math.max(0, total - excusedSet.size),
      excused: excusedSet.size,
      hours: {
        total: totalHours, planned: plannedTotal, counted: countedHours,
        present: presentHours, absent: absentHours, excused: excusedHours
      },
      kinds: perKind,
      pct: total ? Math.round((mine.size / total) * 100) : 0,
      absencePct: overall.absencePct,
      rawAbsencePct: overall.rawAbsencePct,
      status: worst,
      statusLabel: statusMeta.label,
      statusBadge: statusMeta.badge,
      atLimit: worst !== 'ok',
      absenceDates: missed,
      excusedDates
    };
  });

  const atLimit = students.filter((s) => s.atLimit).sort((a, b) => b.absent - a.absent || a.name.localeCompare(b.name, 'ar'));
  const deprived = students.filter((s) => s.status === 'deprived');
  const withdrawn = students.filter((s) => s.status === 'withdrawn');
  const warned = students.filter((s) => s.status === 'warn1' || s.status === 'warn2');
  const avgPct = students.length
    ? Math.round(students.reduce((n, s) => n + s.pct, 0) / students.length)
    : 0;
  const maxAbsent = students.reduce((n, s) => Math.max(n, s.absent), 0);

  return {
    lecture,
    plan,
    plannedTotal: Object.values(plan).reduce((n, p) => n + (p.hours || 0), 0),
    threshold: limit,
    sessions: { closed: total, open: openCount, list: closed },
    students,
    atLimit,
    deprived,
    withdrawn,
    warned,
    thresholds: limits,
    summary: {
      avgPct, maxAbsent, atLimitCount: atLimit.length,
      deprivedCount: deprived.length, warnedCount: warned.length, withdrawnCount: withdrawn.length
    }
  };
}

/** كل المواد مع أرقام سريعة — لصفحة التقارير */
function courseReportList({ demoOnly = false } = {}) {
  const limit = threshold();
  return lectureList({ demoOnly }).map((l) => {
    const closed = l.closed_count || 0;
    const rep = l.roster_count ? courseReport(l.id) : null;
    return {
      lecture: l,
      closed,
      open: (l.sessions_count || 0) - closed,
      roster: l.roster_count || 0,
      avgPct: rep ? rep.summary.avgPct : null,
      atLimit: rep ? rep.atLimit.length : 0,
      threshold: limit
    };
  });
}

/** صفوف CSV لتقرير المادة */
function courseReportCsvRows(rep) {
  const rows = [
    ['المادة', rep.lecture.code + ' — ' + rep.lecture.name],
    ['عدد المحاضرات المنتهية', String(rep.sessions.closed)],
    ['حد الغياب', String(rep.threshold)],
    [],
    ['الرقم الجامعي', 'الاسم', 'الفرقة/المجموعة', 'عدد الحضور', 'عدد الغياب', 'النسبة %', 'الحالة']
  ];
  rep.students.forEach((s) => rows.push([
    s.id, s.name, s.group_name, s.present, s.absent, s.pct, s.atLimit ? 'وصل حد الغياب' : 'منتظم'
  ]));
  return rows;
}

/* ---------- تصدير ---------- */
function warningsCsvRows(rep) {
  const rows = [['المادة', 'كود المادة', 'الاسم', 'الرقم الجامعي', 'الفرقة/المجموعة', 'عدد الغياب', 'حد الإنذار', 'تواريخ الغياب', 'حالة الإنذار', 'تاريخ الإصدار']];
  rep.groups.forEach((g) => {
    g.students.forEach((s) => {
      rows.push([
        g.lecture.name, g.lecture.code, s.name, s.student_id, s.group_name || '',
        s.absences, rep.threshold, s.dates.map((d) => String(d).replace('T', ' ').slice(0, 16)).join(' | '),
        s.issued_at ? 'تم إصداره' : 'لم يُصدر', s.issued_at ? String(s.issued_at).replace('T', ' ').slice(0, 16) : ''
      ]);
    });
  });
  return rows;
}

function sessionCsvRows(detail) {
  const { session, lecture } = detail;
  const rows = [
    ['الجلسة', session.title],
    ['المادة', lecture ? lecture.code + ' — ' + lecture.name : ''],
    ['القاعة', session.hall || ''],
    ['التاريخ', new Date(session.opened_at).toISOString()],
    ['الحالة', session.status === 'open' ? 'مفتوحة' : 'منتهية'],
    [],
    ['الرقم الجامعي', 'الاسم', 'الفرقة/المجموعة', 'الحالة', 'وقت التسجيل', 'الطريقة', 'ملاحظة']
  ];
  detail.present.forEach((s) => rows.push([
    s.id, s.name, s.group_name || '', 'حاضر',
    s.record ? new Date(s.record.checked_at).toISOString() : '',
    s.record ? (s.record.method === 'qr' ? 'QR' : 'يدوي') : '',
    s.record && s.record.flag === 'device' ? 'جهاز مكرر' : s.record && s.record.flag === 'far' ? 'خارج النطاق' : ''
  ]));
  detail.absent.forEach((s) => rows.push([s.id, s.name, s.group_name || '', 'غائب', '', '', '']));
  detail.outside.forEach((r) => rows.push([
    r.student_id, r.name, r.group_name || '', 'حاضر (مش في كشف المادة)',
    new Date(r.checked_at).toISOString(), r.method === 'qr' ? 'QR' : 'يدوي', ''
  ]));
  return rows;
}

function sessionsCsvRows(rows) {
  const out = [['الجلسة', 'المادة', 'القاعة', 'المحاضر', 'التاريخ', 'الحالة', 'الحاضرون', 'الغائبون', 'الإجمالي']];
  rows.forEach((s) => out.push([
    s.title, s.lecture_code || '', s.hall || '', s.owner_name || s.lecturer_name || '',
    new Date(s.opened_at).toISOString(), s.status === 'open' ? 'مفتوحة' : 'منتهية',
    s.present, s.absent, s.total
  ]));
  return out;
}

/** حالة الطالب في كل مواده (للصفحة الشخصية) */
function studentCourses(studentId) {
  const lectures = db.prepare(`SELECT l.* FROM enrollments e JOIN lectures l ON l.id = e.lecture_id
    WHERE e.student_id = ? ORDER BY l.code`).all(String(studentId));
  return lectures.map((l) => {
    const rep = courseReport(l.id);
    const me = rep && rep.students.find((s) => s.id === String(studentId));
    return {
      lecture: l,
      total: rep ? rep.sessions.closed : 0,
      present: me ? me.present : 0,
      absent: me ? me.absent : 0,
      excused: me ? me.excused : 0,
      absencePct: me ? me.absencePct : 0,
      rawAbsencePct: me ? me.rawAbsencePct : 0,
      status: me ? me.status : 'ok',
      statusLabel: me ? me.statusLabel : 'مسموح',
      statusBadge: me ? me.statusBadge : 'b-ok',
      dates: me ? me.absenceDates : [],
      excusedDates: me ? me.excusedDates : [],
      hours: me ? me.hours : { total: 0, counted: 0, present: 0, absent: 0, excused: 0 },
      kinds: me ? me.kinds : []
    };
  });
}

/**
 * تقرير الإنذارات بالنِسب — المحرك الوحيد.
 * بيبني على courseReport (نِسب اللائحة على الخطة السنوية) وبيوصل كل صف بحالة الخطاب
 * المسجّلة في auto_warnings، فمفيش عدّاد غياب موازي.
 */
function regulationReport({ lecture = null, demoOnly = false } = {}) {
  const lectures = lecture ? [getLecture(lecture)].filter(Boolean) : lectureList({ demoOnly });
  const auto = new Map();
  db.prepare('SELECT * FROM auto_warnings').all().forEach((w) => {
    auto.set(w.lecture_id + ':' + w.student_id + ':' + w.level, w);
  });
  const groups = lectures.map((l) => {
    if (!l.roster_count) return { lecture: l, students: [], skipped: true, closedSessions: l.closed_count || 0, thresholds: null };
    const rep = courseReport(l.id);
    const students = rep.students.filter((s) => s.status !== 'ok').map((s) => {
      const level = (s.status === 'deprived' || s.status === 'withdrawn') ? 'deprive' : 'warn1';
      const w = auto.get(l.id + ':' + s.id + ':' + level) || auto.get(l.id + ':' + s.id + ':warn1')
        || auto.get(l.id + ':' + s.id + ':deprive') || null;
      return {
        student_id: s.id, name: s.name, group_name: s.group_name,
        absencePct: s.absencePct, rawAbsencePct: s.rawAbsencePct,
        absentHours: s.hours.absent, countedHours: s.hours.counted, plannedHours: s.hours.planned,
        status: s.status, statusLabel: s.statusLabel, statusBadge: s.statusBadge,
        dates: s.absenceDates, level, warning: w
      };
    }).sort((a, b) => b.absencePct - a.absencePct || a.name.localeCompare(b.name, 'ar'));
    return { lecture: l, students, skipped: false, closedSessions: rep.sessions.closed, thresholds: rep.thresholds };
  });
  const total = groups.reduce((n, g) => n + g.students.length, 0);
  const issued = groups.reduce((n, g) => n + g.students.filter((s) => s.warning).length, 0);
  const thresholds = groups.find((g) => g.thresholds) ? groups.find((g) => g.thresholds).thresholds
    : regulation.thresholdsFor(lecture ? getLecture(lecture) : null);
  return { groups, total, issued, pending: total - issued, thresholds };
}

function regulationCsvRows(rep) {
  const out = [['المادة', 'الرقم الجامعي', 'الاسم', 'المجموعة', 'نسبة الغياب', 'ساعات الغياب', 'الساعات المحسوبة', 'الحالة', 'الخطاب']];
  rep.groups.forEach((g) => g.students.forEach((s) => out.push([
    g.lecture.code, s.student_id, s.name, s.group_name || '', s.absencePct + '%',
    s.absentHours, s.countedHours || s.plannedHours, s.statusLabel, s.warning ? 'اتصدر' : 'لم يُصدر'
  ])));
  return out;
}

module.exports = {
  studentCourses,
  regulation,
  threshold, setThreshold, MIN_THRESHOLD, MAX_THRESHOLD, DEFAULT_THRESHOLD,
  lectureList, getLecture, sessionRoster, sessionsOverview, overviewStats, sessionDetail,
  report, absenceRows, issueWarning, unissueWarning,
  courseReport, courseReportList, courseReportCsvRows,
  warningsCsvRows, sessionCsvRows, sessionsCsvRows, regulationReport, regulationCsvRows
};
