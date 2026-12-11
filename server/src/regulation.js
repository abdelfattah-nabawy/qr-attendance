'use strict';
/**
 * لائحة الحضور (v7): عتبات الإنذار والحرمان، حساب النسبة لكل طالب في كل مادة،
 * وحالة الطالب (مسموح / إنذار / محروم). الأعذار المقبولة بتتشال من الحساب.
 *
 * النسبة هنا بالنسبة المئوية للغياب: غياب ÷ عدد الجلسات المحسوبة.
 * العتبات في جدول meta عشان تتغيّر من غير نشر جديد.
 */
const { db } = require('./db');

const KEYS = { warn: 'absence.warn_pct', deprive: 'absence.deprive_pct' };
const DEFAULTS = { warn: 15, deprive: 25 };

const STATUS = {
  ok: { key: 'ok', label: 'مسموح', badge: 'b-ok' },
  warning: { key: 'warning', label: 'إنذار', badge: 'b-warn' },
  deprived: { key: 'deprived', label: 'محروم', badge: 'b-bad' }
};

function readPct(key, dflt) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    const n = Number(row && row.value);
    return Number.isFinite(n) && n > 0 && n <= 100 ? n : dflt;
  } catch (e) {
    return dflt;
  }
}

function thresholds() {
  return { warn: readPct(KEYS.warn, DEFAULTS.warn), deprive: readPct(KEYS.deprive, DEFAULTS.deprive) };
}

function writePct(key, value, actor, label) {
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

/** تعديل العتبات — الإنذار لازم يبقى أقل من الحرمان */
function setThresholds({ warn, deprive }, actor) {
  const t = thresholds();
  const nextWarn = warn === undefined || warn === '' ? t.warn : Number(warn);
  const nextDeprive = deprive === undefined || deprive === '' ? t.deprive : Number(deprive);
  if (!(nextWarn < nextDeprive)) return { ok: false, error: 'عتبة الإنذار لازم تكون أقل من عتبة الحرمان.' };
  const a = writePct(KEYS.warn, nextWarn, actor, 'عتبة الإنذار');
  if (!a.ok) return a;
  const b = writePct(KEYS.deprive, nextDeprive, actor, 'عتبة الحرمان');
  if (!b.ok) return b;
  const audit = require('./audit');
  audit.log(db, actor, 'settings.thresholds', `إنذار ${a.value}% · حرمان ${b.value}%`);
  return { ok: true, warn: a.value, deprive: b.value };
}

/**
 * حالة الطالب من أرقامه: حاضر، غياب محسوب، جلسات محسوبة.
 * النسبة = الغياب ÷ الجلسات المحسوبة (الأعذار المقبولة متشالة من الاتنين).
 */
function statusFor({ present = 0, absent = 0, counted = 0 } = {}) {
  const t = thresholds();
  const total = Math.max(0, Number(counted) || 0);
  const abs = Math.max(0, Math.min(total, Number(absent) || 0));
  const pct = total ? Math.round((abs / total) * 1000) / 10 : 0; // نسبة الغياب بمنزلة عشرية
  let status = STATUS.ok;
  if (total && pct >= t.deprive) status = STATUS.deprived;
  else if (total && pct >= t.warn) status = STATUS.warning;
  return {
    present: Math.max(0, Number(present) || 0),
    absent: abs,
    counted: total,
    absencePct: pct,
    attendancePct: total ? Math.round(((total - abs) / total) * 1000) / 10 : 100,
    status: status.key,
    label: status.label,
    badge: status.badge,
    thresholds: t
  };
}

/* ---------- الفرقة (المستوى) ---------- */
const LEVEL_NAMES = { 1: 'الفرقة الأولى', 2: 'الفرقة الثانية', 3: 'الفرقة الثالثة', 4: 'الفرقة الرابعة' };

/** "الفرقة الثانية — أ" / "الثانية" / "2" / "الثاني" → 2 */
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
  const exists = departments().find((d) => d.name === clean);
  if (exists) return { ok: false, error: 'القسم موجود بالفعل.' };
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

module.exports = {
  KEYS, DEFAULTS, STATUS, thresholds, setThresholds, statusFor,
  LEVEL_NAMES, levelNum, levelLabel, departments, addDepartment, removeDepartment
};
