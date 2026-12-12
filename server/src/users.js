'use strict';
/**
 * حسابات الموظفين (مدير / شئون طلاب / عضو هيئة تدريس).
 *
 * القواعد:
 *  - المدير هو الوحيد اللي ينشئ حسابات شئون الطلاب وأعضاء هيئة التدريس.
 *  - كلمة المرور المؤقتة تظهر مرة واحدة بس (تُسلَّم في رد واحد ثم تختفي من الذاكرة)،
 *    والحساب بيتطلب تغييرها عند أول دخول.
 *  - اسم المستخدم فريد داخل الدور: ممكن «شئون الطلاب» و«عضو هيئة تدريس» بنفس الاسم،
 *    والدخول من بوابة الدور بتحدد مين فيهم.
 */
const crypto = require('crypto');
const { db } = require('./db');
const { hashPassword, verifyPassword, verifyPasswordAsync } = require('./auth');
const audit = require('./audit');

const ROLES = ['admin', 'affairs', 'affairs_manager', 'vice_dean', 'dean', 'faculty', 'dept_coordinator'];
const ASSIGNABLE = ['affairs', 'affairs_manager', 'vice_dean', 'dean', 'faculty', 'dept_coordinator'];
/* منسق القسم: بيشوف قسمه وبس، وبيعمل دكاترة جوه قسمه */
const DEPT_ROLE = 'dept_coordinator';
/* أدوار إشراف: بتشوف التقارير والكشوف والخطابات — قراءة بس، مفيش تعديل */
const OVERSIGHT = ['vice_dean', 'dean'];
/* كل الأدوار اللي بتشوف شغل شئون الطلاب */
const AFFAIRS_LIKE = ['admin', 'affairs', 'affairs_manager'];
const ROLE_LABEL = {
  admin: 'مدير البرنامج',
  affairs: 'شئون الطلاب',
  affairs_manager: 'مدير شؤون الطلاب',
  vice_dean: 'وكيل الكلية',
  dean: 'عميد الكلية',
  faculty: 'عضو هيئة تدريس',
  dept_coordinator: 'منسق القسم'
};

/* ---------- كلمة مرور مؤقتة تُعرض مرة واحدة ---------- */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function tempPassword(len = 10) {
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

/* قيم لمرة واحدة (زي كلمة المرور المؤقتة اللي بتتعرض مرة واحدة) —
   بتتخزن في قاعدة البيانات مش في الذاكرة، عشان تبقى شغالة لو التطبيق على أكتر من نسخة. */
const ONCE_TTL = 10 * 60 * 1000;
function putOnce(value) {
  const key = crypto.randomBytes(12).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO once_tokens (token_key, value, expires_at) VALUES (?,?,?)')
    .run(key, JSON.stringify(value === undefined ? null : value), new Date(now + ONCE_TTL).toISOString());
  try {
    db.prepare('DELETE FROM once_tokens WHERE expires_at < ?').run(new Date(now).toISOString());
  } catch (e) { /* التنضيف اختياري */ }
  return key;
}
function takeOnce(key) {
  const k = String(key || '');
  if (!k) return null;
  const row = db.prepare('SELECT value, expires_at FROM once_tokens WHERE token_key = ?').get(k);
  if (!row) return null;
  db.prepare('DELETE FROM once_tokens WHERE token_key = ?').run(k);
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  try { return JSON.parse(row.value); } catch (e) { return null; }
}

/* ---------- قراءات ---------- */
const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{2,59}$/;

const findByLogin = (username, role) => db.prepare('SELECT * FROM users WHERE username = ? AND role = ?').get(String(username || '').trim(), role);
const byId = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
const listStaff = () => db.prepare(`SELECT * FROM users ORDER BY
  CASE role WHEN 'admin' THEN 0 WHEN 'affairs' THEN 1 ELSE 2 END, name`).all();
const listFaculty = () => db.prepare("SELECT * FROM users WHERE role = 'faculty' AND active = 1 ORDER BY name").all();
const countByRole = () => {
  const out = { admin: 0, affairs: 0, faculty: 0, demo: 0, mustChange: 0 };
  db.prepare('SELECT role, COUNT(*) n FROM users GROUP BY role').all().forEach((r) => { out[r.role] = r.n; });
  out.demo = db.prepare('SELECT COUNT(*) n FROM users WHERE is_demo = 1').get().n;
  out.mustChange = db.prepare('SELECT COUNT(*) n FROM users WHERE must_change_password = 1').get().n;
  return out;
};

/* ---------- إنشاء وتعديل ---------- */
function createStaff({ name, username, password, role, email, department, deptLevel: deptLevelIn }, actor) {
  const cleanName = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const user = String(username || '').trim();
  const cleanRole = String(role || '');
  if (cleanName.length < 3) return { ok: false, error: 'اكتب اسم الموظف (٣ حروف على الأقل).' };
  if (!USERNAME_RE.test(user)) {
    return { ok: false, error: 'اسم المستخدم لازم يكون ٣–٦٠ حرفًا إنجليزي/أرقام (بدون مسافات) — ممكن يكون بريدًا إلكترونيًا.' };
  }
  if (!ASSIGNABLE.includes(cleanRole)) return { ok: false, error: 'النوع لازم يكون شئون الطلاب أو عضو هيئة تدريس.' };
  if (findByLogin(user, cleanRole)) return { ok: false, error: 'الاسم ده مستخدم بالفعل في نفس النوع.' };
  const dept = String(department || '').replace(/\s+/g, ' ').trim().slice(0, 80) || null;
  const deptLevel = String(deptLevelIn || '').trim().slice(0, 20) || null;
  if (cleanRole === 'dept_coordinator' && !dept) {
    return { ok: false, error: 'منسق القسم لازم يكون له قسم — اكتب اسم القسم.' };
  }

  const generated = !String(password || '').trim();
  const pass = generated ? tempPassword() : String(password);
  if (pass.length < 8) return { ok: false, error: 'كلمة المرور لازم ٨ حروف على الأقل.' };

  const info = db.prepare(`INSERT INTO users (username, password, name, role, active, must_change_password, is_demo, email, created_by, department, dept_level)
    VALUES (?,?,?,?,1,1,0,?,?,?,?)`).run(user, hashPassword(pass), cleanName, cleanRole,
    String(email || '').trim() || null, actor ? actor.username : null, dept, deptLevel);
  audit.log(db, actor, 'staff.create', `${cleanRole}:${user}`);
  return { ok: true, user: byId(info.lastInsertRowid), password: pass, generated };
}

function setActive(id, active, actor) {
  const user = byId(id);
  if (!user) return { ok: false, error: 'الحساب غير موجود.' };
  if (user.role === 'admin') return { ok: false, error: 'حساب المدير مش بيتوقف من هنا.' };
  db.prepare('UPDATE users SET active = ? WHERE id = ?').run(active ? 1 : 0, user.id);
  audit.log(db, actor, active ? 'staff.activate' : 'staff.deactivate', `${user.role}:${user.username}`);
  return { ok: true, user };
}

function resetPassword(id, actor) {
  const user = byId(id);
  if (!user) return { ok: false, error: 'الحساب غير موجود.' };
  const pass = tempPassword();
  /* token_version + ١: كل جلسات الحساب القديمة بتبطل في نفس اللحظة */
  db.prepare('UPDATE users SET password = ?, must_change_password = 1, token_version = COALESCE(token_version,0) + 1 WHERE id = ?').run(hashPassword(pass), user.id);
  audit.log(db, actor, 'staff.password.reset', `${user.role}:${user.username}`);
  return { ok: true, user, password: pass };
}

function changeOwnPassword(user, current, next, confirm) {
  const fresh = byId(user.id);
  if (!fresh) return { ok: false, error: 'الحساب غير موجود.' };
  if (!verifyPassword(String(current || ''), fresh.password)) return { ok: false, error: 'كلمة المرور الحالية غير صحيحة.' };
  const pass = String(next || '');
  if (pass.length < 8) return { ok: false, error: 'كلمة المرور الجديدة لازم ٨ حروف على الأقل.' };
  if (confirm !== undefined && pass !== String(confirm || '')) return { ok: false, error: 'كلمة المرور وتأكيدها مش متطابقين.' };
  if (pass === String(current || '')) return { ok: false, error: 'كلمة المرور الجديدة لازم تكون مختلفة عن الحالية.' };
  if (pass.toLowerCase() === String(fresh.username).toLowerCase()) return { ok: false, error: 'كلمة المرور مش ممكن تكون نفس اسم المستخدم.' };
  db.prepare('UPDATE users SET password = ?, must_change_password = 0, password_changed_at = ?, token_version = COALESCE(token_version,0) + 1 WHERE id = ?')
    .run(hashPassword(pass), new Date().toISOString(), fresh.id);
  audit.log(db, fresh, 'staff.password.change', `${fresh.role}:${fresh.username}`);
  return { ok: true };
}

/** حذف حساب موظف: جلساته وحضورها بتتشال، والمواد التجريبية بتتشال، والباقي بيتفكّ عنه. */
function deleteStaff(id, actor) {
  const user = byId(id);
  if (!user) return { ok: false, error: 'الحساب غير موجود.' };
  if (actor && Number(actor.id) === Number(user.id)) return { ok: false, error: 'مش ممكن تحذف حسابك أنت.' };
  if (user.role === 'admin') return { ok: false, error: 'حساب المدير مش بيتحذف.' };
  const tx = db.transaction(() => {
    db.prepare('SELECT id FROM sessions WHERE created_by = ?').all(user.id).forEach((s) => {
      db.prepare('DELETE FROM attendance WHERE session_id = ?').run(s.id);
      db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
    });
    db.prepare('DELETE FROM lectures WHERE owner_user_id = ? AND is_demo = 1').run(user.id);
    db.prepare('UPDATE lectures SET owner_user_id = NULL WHERE owner_user_id = ?').run(user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  });
  tx();
  audit.log(db, actor, 'staff.delete', `${user.role}:${user.username}`);
  return { ok: true, user };
}

/** يتحقق من كلمة المرور ويرجّع صف الموظف لو صحّت */
/* هاش وهمي بنتحقق منه لما الاسم مش موجود، عشان زمن الرد يبقى زي الحالة اللي الاسم فيها موجود
   (مفيش مؤشر بالاسم موجود ولا لأ من فرق التوقيت). */
const DUMMY_HASH = hashPassword('dummy-' + Math.random().toString(36).slice(2) + '-no-account');

async function authenticate(username, password, role) {
  const user = findByLogin(username, role);
  if (!user) {
    await verifyPasswordAsync(String(password || ''), DUMMY_HASH);
    return { ok: false };
  }
  if (!(await verifyPasswordAsync(String(password || ''), user.password))) return { ok: false, user };
  return { ok: true, user };
}

module.exports = {
  ROLES, ASSIGNABLE, OVERSIGHT, AFFAIRS_LIKE, DEPT_ROLE, ROLE_LABEL, USERNAME_RE,
  tempPassword, putOnce, takeOnce,
  findByLogin, byId, listStaff, listFaculty, countByRole,
  createStaff, setActive, resetPassword, changeOwnPassword, deleteStaff, authenticate
};
