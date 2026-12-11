'use strict';
/**
 * منسق القسم: بيشوف مواد قسمه ودكاترة قسمه وإحصائيات القسم، وبيعمل دكاترة جوه قسمه بس.
 *
 * القواعد:
 *  - القسم إلزامي على حساب المنسق، والفرقة اختيارية (منسق لقسم كامل أو لفرقة واحدة جوّه القسم).
 *  - المنسق ما بيشوفش ولا بيعدّل حاجة بره قسمه.
 *  - إنشاء الدكاترة من هنا بيفرض قسم المنسق، والمواد المعروضة مواد القسم بس.
 *  - المنسق ما بيعملش منسقين ولا شئون طلاب ولا إدارة، وما بيحذفش أي حاجة.
 */
const { db } = require('./db');
const DOC = require('./doctors');
const C = require('./courses');
const ATT = require('./attendance');
const REG = require('./regulation');

const deptOf = (user) => String((user && user.department) || '').trim();
const levelOf = (user) => String((user && user.dept_level) || '').trim();

/** مواد القسم (ولو المنسق لفرقة واحدة، مواد الفرقة دي بس) */
function courses(user) {
  const dept = deptOf(user);
  if (!dept) return [];
  const level = levelOf(user);
  return C.list({}).filter((l) => String(l.department || '').trim() === dept
    && (!level || String(l.level || '').trim() === level));
}

const courseIds = (user) => new Set(courses(user).map((l) => Number(l.id)));

/** المنسق يقدر يقرا مادة لو من مواد قسمه */
function canReadLecture(user, lecture) {
  if (!user || !lecture) return false;
  if (user.role === 'admin' || user.role === 'affairs' || user.role === 'affairs_manager'
    || user.role === 'vice_dean' || user.role === 'dean') return true;
  if (user.role === 'faculty') return C.teaches(lecture.id, user.id) || Number(lecture.owner_user_id) === Number(user.id);
  if (user.role === 'dept_coordinator') return courseIds(user).has(Number(lecture.id));
  return false;
}

/** دكاترة القسم + مواد كل واحد فيهم */
function doctors(user) {
  const dept = deptOf(user);
  if (!dept) return [];
  return DOC.list({ includeInactive: true })
    .filter((d) => String(d.department || '').trim() === dept);
}

/** إحصائيات القسم: كل مادة بنِسبها، وكل دكتور بمتوسط طلابه */
function stats(user) {
  const list = courses(user);
  const reports = list.map((l) => {
    const rep = ATT.courseReport(l.id);
    const teachers = C.teachersOf(l.id).map((t) => t.name).join(' / ');
    return {
      id: l.id,
      code: l.code,
      name: l.name,
      level: l.level,
      teachers,
      students: rep.students.length,
      sessions: rep.sessions.closed,
      avgPct: rep.summary.avgPct,
      warned: rep.summary.warnedCount,
      deprived: rep.summary.deprivedCount,
      withdrawn: rep.summary.withdrawnCount,
      skipped: !rep.sessions.closed
    };
  });
  const totals = reports.reduce((acc, r) => {
    acc.students += r.students;
    acc.warned += r.warned;
    acc.deprived += r.deprived;
    acc.withdrawn += r.withdrawn;
    return acc;
  }, { students: 0, warned: 0, deprived: 0, withdrawn: 0 });
  const perDoctor = doctors(user).map((d) => {
    const mine = reports.filter((r) => d.courses.some((c) => Number(c.id) === Number(r.id)));
    const avg = mine.length ? Math.round(mine.reduce((n, r) => n + r.avgPct, 0) / mine.length) : 0;
    return { name: d.name, id: d.id, title: d.title, active: Number(d.active), courses: mine.length, avgPct: avg };
  });
  return { reports, totals, perDoctor, thresholds: REG.collegeThresholds() };
}

/** إنشاء دكتور جوه قسم المنسق — القسم مفروض، والمواد لازم تكون من القسم */
function createDoctor(user, input, actor) {
  const dept = deptOf(user);
  if (!dept) return { ok: false, error: 'حسابك مش مربوط بقسم — راجع مدير البرنامج.' };
  const allowed = courseIds(user);
  const wanted = [].concat(input.courses || []).map((x) => Number(x)).filter((n) => n > 0);
  const outside = wanted.filter((id) => !allowed.has(id));
  if (outside.length) return { ok: false, error: 'فيه مواد مش من مواد قسمك — تقدر تسند مواد قسمك بس.' };
  return DOC.create({ ...input, department: dept, courses: wanted }, actor);
}

module.exports = { deptOf, levelOf, courses, courseIds, canReadLecture, doctors, stats, createDoctor };
