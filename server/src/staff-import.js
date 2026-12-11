'use strict';
/**
 * استيراد حسابات الدكاترة وشئون الطلاب من كشف (CSV / Excel) — v7.
 * نفس أسلوب كشف الطلاب: معاينة الأول (كل صف وحالته)، وبعدها تنفيذ.
 *
 * الأعمدة المعروفة (أو أسماؤها العربية):
 *   name / الاسم · username / اسم المستخدم / اليوزر · role / النوع / الوظيفة · password / كلمة المرور · email / البريد
 * النوع: faculty أو دكتور/عضو هيئة تدريس · affairs أو شئون/إداري
 */
const XLSX = require('xlsx');
const users = require('./users');
const audit = require('./audit');
const { db } = require('./db');

const ROLE_WORDS = [
  { role: 'faculty', re: /faculty|doctor|دكتور|د\.|عضو\s*هيئة|هيئة\s*التدريس|مدرس|أستاذ|استاذ/i },
  { role: 'affairs', re: /affairs|staff|admin|شئون|إداري|اداري|موظف|سكرتارية/i }
];

function pick(row, keys) {
  for (const k of keys) {
    for (const rk of Object.keys(row)) {
      const norm = String(rk).replace(/[\s_-]+/g, '').toLowerCase();
      if (norm === String(k).replace(/[\s_-]+/g, '').toLowerCase()) return row[rk];
    }
  }
  return '';
}

/** بيقرا CSV أو xlsx من نص/بايتات ويرجّع صفوف كائنات */
function readTable({ text, base64, filename }) {
  if (base64) {
    const buf = Buffer.from(String(base64).replace(/^data:[^,]*,/, ''), 'base64');
    const wb = XLSX.read(buf, { type: 'buffer' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
  }
  const wb = XLSX.read(String(text || ''), { type: 'string' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
}

function normalizeRole(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  if (/^(faculty|affairs)$/i.test(s)) return s.toLowerCase();
  const hit = ROLE_WORDS.find((r) => r.re.test(s));
  return hit ? hit.role : null;
}

/** معاينة: كل صف وحالته من غير أي كتابة في القاعدة */
function preview({ text, base64, filename }) {
  let raw;
  try {
    raw = readTable({ text, base64, filename });
  } catch (err) {
    return { ok: false, error: 'تعذّر قراءة الملف: ' + err.message };
  }
  if (!raw.length) return { ok: false, error: 'الملف فاضي أو مفيهوش صفوف.' };
  if (raw.length > 500) return { ok: false, error: 'أقصى عدد صفوف في المرة ٥٠٠.' };

  const rows = raw.map((r, i) => {
    const name = String(pick(r, ['name', 'الاسم', 'اسم الموظف', 'الاسم بالكامل']) || '').replace(/\s+/g, ' ').trim();
    const username = String(pick(r, ['username', 'اسم المستخدم', 'اليوزر', 'user']) || '').trim();
    const role = normalizeRole(pick(r, ['role', 'النوع', 'الوظيفة', 'الدور', 'type']));
    const password = String(pick(r, ['password', 'كلمة المرور', 'الباسورد', 'pass']) || '').trim();
    const email = String(pick(r, ['email', 'البريد', 'البريد الإلكتروني', 'mail']) || '').trim();
    const out = { line: i + 2, name, username, role, password, email, ok: true, message: 'جاهز' };
    if (name.length < 3) { out.ok = false; out.message = 'الاسم قصير أو ناقص'; }
    else if (!/^[A-Za-z0-9._@-]{3,60}$/.test(username)) { out.ok = false; out.message = 'اسم المستخدم لازم ٣–٦٠ حرفًا إنجليزي/أرقام'; }
    else if (!role) { out.ok = false; out.message = 'النوع غير واضح (faculty / affairs)'; }
    else if (password && password.length < 8) { out.ok = false; out.message = 'كلمة المرور أقل من ٨ حروف'; }
    else if (role && db.prepare('SELECT id FROM users WHERE username = ? AND role = ?').get(username, role)) {
      out.ok = false;
      out.message = 'الحساب موجود بالفعل';
    }
    return out;
  });

  return {
    ok: true,
    rows,
    summary: {
      total: rows.length,
      ready: rows.filter((r) => r.ok).length,
      invalid: rows.filter((r) => !r.ok).length
    }
  };
}

/** تنفيذ: بينشئ الحسابات الجاهزة بس، ويرجّع كلمات المرور المولّدة مرة واحدة */
function commit({ text, base64, filename }, actor) {
  const pre = preview({ text, base64, filename });
  if (!pre.ok) return pre;
  const created = [];
  const failed = [];
  pre.rows.filter((r) => r.ok).forEach((r) => {
    const res = users.createStaff({
      name: r.name, username: r.username, role: r.role,
      password: r.password || undefined, email: r.email || undefined
    }, actor);
    if (res.ok) {
      created.push({ username: r.username, role: r.role, name: r.name, password: res.generated ? res.password : null, generated: res.generated });
    } else {
      failed.push({ username: r.username, error: res.error });
    }
  });
  audit.log(db, actor, 'staff.import', `أنشأ ${created.length} · فشل ${failed.length}`);
  return { ok: true, created, failed, skipped: pre.rows.filter((r) => !r.ok).length };
}

module.exports = { readTable, preview, commit, normalizeRole };
