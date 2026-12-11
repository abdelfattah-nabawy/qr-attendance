'use strict';
/**
 * لائحة الحضور (v7 + v8):
 *   - تلات عتبات: إنذار أول ١٠٪، إنذار تاني ١٥٪، حرمان ٢٥٪ (قابلة للتعديل على مستوى الكلية
 *     أو على مستوى المادة — المادة بتغلب).
 *   - النسبة بالساعات وبحسب نوع الجلسة (نظري / عملي / إكلينيكي)، والحالة بتتحدد
 *     لو أي نوع لوحده عدّى العتبة، وكذلك النسبة الإجمالية.
 *   - العذر المقبول بيشيل الغياب من الحساب. لو الغياب نفسه (بالأعذار) عدّى عتبة الحرمان
 *     والطالب معاه أعذار، حالته «منسحب (W)» مش «محروم».
 *
 * حالات الطالب: ok · warn1 · warn2 · deprived · withdrawn
 */
const { db } = require('./db');

const KEYS = { warn1: 'absence.warn1_pct', warn2: 'absence.warn2_pct', deprive: 'absence.deprive_pct' };
const DEFAULTS = { warn1: 10, warn2: 15, deprive: 25 };

const STATUS = {
  ok: { key: 'ok', label: 'مسموح', badge: 'b-ok' },
  warn1: { key: 'warn1', label: 'إنذار أول', badge: 'b-warn' },
  warn2: { key: 'warn2', label: 'إنذار تاني', badge: 'b-warn' },
  deprived: { key: 'deprived', label: 'محروم', badge: 'b-bad' },
  withdrawn: { key: 'withdrawn', label: 'منسحب (W)', badge: 'b-mute' }
};

const KINDS = ['نظري', 'عملي', 'إكلينيكي'];

function readPct(key, dflt) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    const n = Number(row && row.value);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n : dflt;
  } catch (e) {
    return dflt;
  }
}

/** عتبات الكلية */
function collegeThresholds() {
  return {
    warn1: readPct(KEYS.warn1, DEFAULTS.warn1),
    warn2: readPct(KEYS.warn2, DEFAULTS.warn2),
    deprive: readPct(KEYS.deprive, DEFAULTS.deprive)
  };
}

/** عتبات مادة معيّنة: لو المادة محددة عتبة بتغلب، وإلا عتبات الكلية */
function thresholdsFor(lecture = null) {
  const base = collegeThresholds();
  if (!lecture) return base;
  const num = (v, dflt) => (v == null || v === '' || !Number.isFinite(Number(v)) ? dflt : Number(v));
  return {
    warn1: num(lecture.warn1_pct, base.warn1),
    warn2: num(lecture.warn2_pct, base.warn2),
    deprive: num(lecture.deprive_pct, base.deprive)
  };
}

/* توافق مع النسخة القديمة */
const thresholds = () => collegeThresholds();

function writePct(key, value, label) {
  const n = Number(String(value == null ? '' : value).trim());
  if (!Number.isFinite(n) || n < 1 || n > 100) return { ok: false, error: label + ' لازم تكون رقم من ١ إلى ١٠٠.' };
  const val = String(Math.round(n));
  if (db.prepare('SELECT key FROM meta WHERE key = ?').get(key)) {
    db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(val, key);
  } else {
    db.prepare('INSERT INTO meta (key, value) VALUES (?,?)').run(key, val);
  }
  return { ok: true, value: Math.round(n) };
}

/** عتبات الكلية */
function setThresholds({ warn1, warn2, deprive }, actor) {
  const t = collegeThresholds();
  const w1 = warn1 === undefined || warn1 === '' ? t.warn1 : Number(warn1);
  const w2 = warn2 === undefined || warn2 === '' ? t.warn2 : Number(warn2);
  const dp = deprive === undefined || deprive === '' ? t.deprive : Number(deprive);
  if (!(w1 < w2 && w2 < dp)) return { ok: false, error: 'الترتيب لازم يكون: إنذار أول < إنذار تاني < حرمان.' };
  const a = writePct(KEYS.warn1, w1, 'عتبة الإنذار الأول');
  if (!a.ok) return a;
  const b = writePct(KEYS.warn2, w2, 'عتبة الإنذار التاني');
  if (!b.ok) return b;
  const c = writePct(KEYS.deprive, dp, 'عتبة الحرمان');
  if (!c.ok) return c;
  require('./audit').log(db, actor, 'settings.thresholds', `إنذار أول ${a.value}% · تاني ${b.value}% · حرمان ${c.value}%`);
  return { ok: true, warn1: a.value, warn2: b.value, deprive: c.value };
}

/** عتبات مادة (null = امسح الخاص بالمادة وارجع لعتبات الكلية) */
function setCourseThresholds(lectureId, { warn1, warn2, deprive }, actor) {
  const lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(lectureId));
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const pick = (v) => (v === undefined || v === '' || v == null ? null : Math.round(Number(v)));
  const w1 = pick(warn1);
  const w2 = pick(warn2);
  const dp = pick(deprive);
  [['warn1', w1], ['warn2', w2], ['deprive', dp]].forEach(([k, v]) => {
    if (v != null && (!Number.isFinite(v) || v < 1 || v > 100)) throw new Error('bad');
  });
  const base = collegeThresholds();
  const eff = { warn1: w1 == null ? base.warn1 : w1, warn2: w2 == null ? base.warn2 : w2, deprive: dp == null ? base.deprive : dp };
  if (!(eff.warn1 < eff.warn2 && eff.warn2 < eff.deprive)) {
    return { ok: false, error: 'الترتيب لازم يكون: إنذار أول < إنذار تاني < حرمان.' };
  }
  db.prepare('UPDATE lectures SET warn1_pct = ?, warn2_pct = ?, deprive_pct = ? WHERE id = ?').run(w1, w2, dp, lecture.id);
  require('./audit').log(db, actor, 'course.thresholds', `${lecture.code}: ${eff.warn1}/${eff.warn2}/${eff.deprive}`);
  return { ok: true, thresholds: eff };
}

/**
 * حالة من أرقام الساعات.
 *   totalHours   : ساعات النوع (أو الإجمالي) بعد استثناء المعذور
 *   absentHours  : ساعات الغياب المحسوبة (بدون المعذور)
 *   rawAbsentHours: ساعات الغياب لو المعذور اتحسب غياب (لحساب منسحب)
 */
function statusFromHours({ totalHours = 0, absentHours = 0, rawAbsentHours = null, rawTotalHours = null, thresholds: t = DEFAULTS } = {}) {
  const total = Math.max(0, Number(totalHours) || 0);
  const abs = Math.max(0, Math.min(total, Number(absentHours) || 0));
  const rawTotal = Math.max(total, Number(rawTotalHours) || total);
  const raw = rawAbsentHours == null ? abs : Math.max(0, Math.min(rawTotal, Number(rawAbsentHours) || 0));
  const pct = total ? Math.round((abs / total) * 1000) / 10 : 0;
  const rawPct = rawTotal ? Math.round((raw / rawTotal) * 1000) / 10 : 0;
  let status = STATUS.ok;
  if (rawTotal) {
    if (rawPct >= t.deprive && raw > abs) status = STATUS.withdrawn;
    else if (pct >= t.deprive) status = STATUS.deprived;
    else if (pct >= t.warn2) status = STATUS.warn2;
    else if (pct >= t.warn1) status = STATUS.warn1;
  }
  return {
    totalHours: total,
    rawTotalHours: rawTotal,
    absentHours: abs,
    absencePct: pct,
    rawAbsencePct: rawPct,
    attendancePct: total ? Math.round(((total - abs) / total) * 1000) / 10 : 100,
    status: status.key,
    label: status.label,
    badge: status.badge,
    thresholds: t
  };
}

/** توافق قديم: statusFor({present, absent, counted}) */
function statusFor({ present = 0, absent = 0, counted = 0 } = {}) {
  const out = statusFromHours({ totalHours: counted, absentHours: absent });
  return { ...out, present: Math.max(0, Number(present) || 0), absent: Math.max(0, Math.min(counted, Number(absent) || 0)), counted: Math.max(0, Number(counted) || 0) };
}

/** أعلى حالة من مجموعة حالات (للترتيب في الكشوف) */
function worstStatus(statuses) {
  const order = ['ok', 'warn1', 'warn2', 'withdrawn', 'deprived'];
  return statuses.reduce((worst, s) => (order.indexOf(s) > order.indexOf(worst) ? s : worst), 'ok');
}

/* ---------- الفرقة (المستوى) ---------- */
const LEVEL_NAMES = { 1: 'الفرقة الأولى', 2: 'الفرقة الثانية', 3: 'الفرقة الثالثة', 4: 'الفرقة الرابعة' };

function levelNum(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  const digit = /(^|[^\d])([1-4])([^\d]|$)/.exec(s);
  if (digit) return Number(digit[2]);
  if (/الأول|الاولى|الأولى|اولى/.test(s)) return 1;
  if (/الثاني|الثانية|ثانية/.test(s)) return 2;
  if (/الثالث|الثالثة|ثالثة/.test(s)) return 3;
  if (/الرابع|الرابعة|رابعة/.test(s)) return 4;
  return null;
}

function levelLabel(n) {
  return LEVEL_NAMES[Number(n)] || '';
}

/* ---------- الأقسام ---------- */
function departments() {
  try {
    return db.prepare('SELECT * FROM departments ORDER BY name').all();
  } catch (e) {
    return [];
  }
}

function addDepartment(name, actor) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (clean.length < 2) return { ok: false, error: 'اكتب اسم القسم.' };
  if (departments().some((d) => d.name === clean)) return { ok: false, error: 'القسم موجود بالفعل.' };
  db.prepare('INSERT INTO departments (name, created_at) VALUES (?,?)').run(clean, new Date().toISOString());
  require('./audit').log(db, actor, 'department.create', clean);
  return { ok: true };
}

function removeDepartment(id, actor) {
  const row = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, error: 'القسم غير موجود.' };
  db.prepare('DELETE FROM departments WHERE id = ?').run(row.id);
  db.prepare('UPDATE lectures SET department = NULL WHERE department = ?').run(row.name);
  require('./audit').log(db, actor, 'department.delete', row.name);
  return { ok: true };
}

/** خطة الجلسات لكل نوع → عمودها في جدول المواد */
const PLANNED_FIELD = { 'نظري': 'planned_theory', 'عملي': 'planned_practical', 'إكلينيكي': 'planned_clinical' };

module.exports = {
  PLANNED_FIELD,
  KEYS, DEFAULTS, STATUS, KINDS,
  collegeThresholds, thresholdsFor, thresholds, setThresholds, setCourseThresholds,
  statusFromHours, statusFor, worstStatus,
  LEVEL_NAMES, levelNum, levelLabel, departments, addDepartment, removeDepartment
};
