'use strict';
/**
 * إدارة الدكاترة (أعضاء هيئة التدريس) من صفحة واحدة في شئون الطلاب:
 * إضافة بالبيانات الأكاديمية، تعديل، إسناد مواد، وإيقاف الحساب من غير ما يتشال تاريخه.
 *
 * القواعد:
 *  - الرتبة العلمية من قايمة ثابتة (معيد / مدرس مساعد / مدرس / أستاذ مساعد / أستاذ).
 *  - الرقم القومي بيتخزن مُهشَّر (HMAC) زي الطلبة، وآخره ٤ أرقام للعرض بس.
 *  - الإيقاف مش بيحذف حاجة: الحساب بيتقفل، والجلسات والحضور بتفضل زي ما هي.
 *  - كلمة المرور المؤقتة بتطلع من نفس مسار الاستيراد (users.createStaff) وتُعرض مرة واحدة.
 */
const { db } = require('./db');
const U = require('./users');
const C = require('./courses');
const S = require('./students');
const audit = require('./audit');

const TITLES = ['معيد', 'مدرس مساعد', 'مدرس', 'أستاذ مساعد', 'أستاذ'];

const clean = (v, max = 120) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

function coursesOf(userId) {
  return db.prepare(`SELECT l.id, l.code, l.name, l.level, t.is_primary
    FROM lecture_teachers t JOIN lectures l ON l.id = t.lecture_id
    WHERE t.user_id = ? ORDER BY l.level, l.code`).all(Number(userId));
}

/** قايمة الدكاترة مع بحث بالاسم/اسم المستخدم/القسم/كود المادة. */
function list({ q = '', includeInactive = true } = {}) {
  const term = clean(q).toLowerCase();
  let rows = db.prepare("SELECT * FROM users WHERE role = 'faculty' ORDER BY name").all();
  if (!includeInactive) rows = rows.filter((r) => Number(r.active) === 1);
  const out = rows.map((r) => ({ ...r, courses: coursesOf(r.id) }));
  if (!term) return out;
  return out.filter((r) => [r.name, r.username, r.department, r.title, r.email, r.phone,
    ...r.courses.map((c) => `${c.code} ${c.name}`)]
    .filter(Boolean).some((v) => String(v).toLowerCase().includes(term)));
}

const byId = (id) => db.prepare("SELECT * FROM users WHERE id = ? AND role = 'faculty'").get(Number(id));

function validate({ name, title, department, nationalId, email, phone }) {
  const out = {};
  out.name = clean(name, 80);
  if (out.name.length < 3) return { ok: false, error: 'اكتب اسم الدكتور (٣ حروف على الأقل).' };
  out.title = clean(title, 40);
  if (out.title && !TITLES.includes(out.title)) return { ok: false, error: 'اختار الرتبة العلمية من القايمة.' };
  out.department = clean(department, 80) || null;
  out.email = clean(email, 120) || null;
  if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) return { ok: false, error: 'البريد الإلكتروني مش صحيح.' };
  out.phone = S.digitsOnly(phone) || null;
  if (out.phone && (out.phone.length < 8 || out.phone.length > 15)) return { ok: false, error: 'رقم الموبايل مش صحيح.' };
  const nid = S.digitsOnly(nationalId);
  if (nid) {
    const v2 = S.validateNationalId(nid);
    if (!v2.ok) return { ok: false, error: v2.error };
    out.national_id_hash = S.nidHash(v2.value);
    out.national_id_tail = v2.value.slice(-4);
  }
  return { ok: true, data: out };
}

/** إنشاء دكتور + إسناد المواد. بيرجّع كلمة المرور المؤقتة مرة واحدة. */
function create(input, actor) {
  const v = validate(input);
  if (!v.ok) return v;
  const d = v.data;
  const username = clean(input.username || input.email, 60);
  const res = U.createStaff({ name: d.name, username, role: 'faculty', email: d.email }, actor);
  if (!res.ok) return res;
  const id = res.user.id;
  db.prepare(`UPDATE users SET title = ?, department = ?, phone = ?, national_id_hash = ?, national_id_tail = ?
    WHERE id = ?`).run(d.title || null, d.department, d.phone, d.national_id_hash || null, d.national_id_tail || null, id);
  const assigned = assignCourses(id, input.courses, actor);
  audit.log(db, actor, 'staff.doctor.create', `${username}${d.title ? ' / ' + d.title : ''}`);
  return { ok: true, user: byId(id), password: res.password, generated: res.generated, assigned };
}

/** تعديل بيانات الدكتور. الحقول الفاضية بتتشال (ما عدا الاسم). */
function update(id, input, actor) {
  const user = byId(id);
  if (!user) return { ok: false, error: 'الدكتور غير موجود.' };
  const v = validate({ ...input, name: input.name || user.name });
  if (!v.ok) return v;
  const d = v.data;
  db.prepare(`UPDATE users SET name = ?, email = ?, title = ?, department = ?, phone = ?,
      national_id_hash = COALESCE(?, national_id_hash), national_id_tail = COALESCE(?, national_id_tail)
    WHERE id = ?`).run(d.name, d.email, d.title || null, d.department, d.phone,
  d.national_id_hash || null, d.national_id_tail || null, user.id);
  let assigned = null;
  if (input.courses !== undefined) assigned = assignCourses(user.id, input.courses, actor);
  audit.log(db, actor, 'staff.doctor.update', user.username);
  return { ok: true, user: byId(user.id), assigned };
}

/** إسناد المواد: بتضيف الناقص وتشيل اللي اتشال من الاختيار (الجلسات القديمة بتفضل). */
function assignCourses(userId, lectureIds, actor) {
  const want = new Set((Array.isArray(lectureIds) ? lectureIds : [lectureIds])
    .map((x) => Number(x)).filter((n) => n > 0));
  const have = new Set(coursesOf(userId).map((c) => Number(c.id)));
  want.forEach((id) => { if (!have.has(id)) C.addTeacher(id, userId, {}, actor); });
  have.forEach((id) => { if (!want.has(id)) C.removeTeacher(id, userId, actor); });
  return coursesOf(userId);
}

const setActive = (id, active, actor) => {
  const user = byId(id);
  if (!user) return { ok: false, error: 'الدكتور غير موجود.' };
  return U.setActive(user.id, active, actor);
};

module.exports = { TITLES, list, byId, coursesOf, create, update, assignCourses, setActive, validate };
