'use strict';
/**
 * حسابات الطلاب.
 *
 * الطريقة الأساسية: كشف الكلية (CSV أو Excel) يُنشئ الحسابات دفعة واحدة،
 * والطالب يدخل بالرقم الجامعي + الرقم القومي. لا بريد ولا كلمة مرور ولا رمز تحقق.
 *
 * المسار الاختياري (SELF_SIGNUP=1، مغلق افتراضيًا): تسجيل ذاتي بالبريد + رمز تحقق.
 *
 * الرقم القومي: لا يُخزَّن كاملًا إلا لو طلبت الكلية ذلك.
 *   NATIONAL_ID_MODE=last4 (الافتراضي) → آخر ٤ أرقام فقط
 *   NATIONAL_ID_MODE=full               → الرقم كامل (أو STORE_FULL_NATIONAL_ID=1)
 * في الحالتين نحفظ بصمة HMAC للرقم كاملًا: تُستخدم للتحقق من تسجيل الدخول
 * ومنع تكرار نفس الرقم، ولا يمكن استرجاع الرقم منها.
 */
const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');
const audit = require('./audit');
const { hashPassword, verifyPassword, verifyPasswordAsync } = require('./auth');

const nowIso = () => new Date().toISOString();

/** اسم الفاعل كما يُحفظ في أعمدة مثل blocked_by — الموظف كائن، فبناخد اسم المستخدم */
const actorName = (a) => (a && typeof a === 'object' ? (a.username || a.name || null) : (a || null));

/* ---------- الرقم القومي ---------- */
// التنظيف والتطبيع في roster-parse.js عشان الاختبارات تشتغل من غير قاعدة بيانات
const { digitsOnly, nidCanonical, normalizeNationalId } = require('./roster-parse');

function validateNationalId(raw) {
  const id = digitsOnly(raw);
  if (id.length !== 14) return { ok: false, error: 'الرقم القومي لازم يكون ١٤ رقمًا.' };
  const century = id[0];
  if (century !== '2' && century !== '3') return { ok: false, error: 'الرقم القومي غير صحيح (خانة القرن لازم تكون ٢ أو ٣).' };
  const yy = Number(id.slice(1, 3));
  const mm = Number(id.slice(3, 5));
  const dd = Number(id.slice(5, 7));
  if (mm < 1 || mm > 12) return { ok: false, error: 'الرقم القومي غير صحيح (تاريخ الميلاد).' };
  const year = (century === '2' ? 1900 : 2000) + yy;
  const d = new Date(Date.UTC(year, mm - 1, dd));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) {
    return { ok: false, error: 'الرقم القومي غير صحيح (تاريخ الميلاد).' };
  }
  const age = (Date.now() - d.getTime()) / (365.25 * 864e5);
  if (age < 14 || age > 100) return { ok: false, error: 'الرقم القومي غير صحيح (تاريخ الميلاد غير منطقي).' };
  return { ok: true, value: id };
}

function nidHash(id) {
  return crypto.createHmac('sha256', config.appSecret).update('nid:' + nidCanonical(id)).digest('hex');
}

/** القيم التي ستُحفظ فعلًا حسب وضع الخصوصية */
function nationalIdFields(raw) {
  const id = nidCanonical(raw);
  const digits = digitsOnly(id);
  const base = {
    national_id_hash: nidHash(id),
    // لو القيمة فيها حروف (زي P08544745) بنقبل كمان كتابتها بالأرقام فقط
    national_id_hash_alt: digits && digits !== id ? nidHash(digits) : null
  };
  if (config.nationalIdMode === 'full') return { ...base, national_id_full: id, national_id_tail: id.slice(-4) };
  return { ...base, national_id_full: null, national_id_tail: id.slice(-4) };
}

function maskNationalId(row) {
  if (!row) return '—';
  if (row.national_id_full) return row.national_id_full;
  if (row.national_id_tail) return '••••••••••' + row.national_id_tail;
  return '—';
}

/* ---------- كشف الكلية: قراءة CSV / Excel / لصق من بوابة الجامعة ---------- */
// كل قواعد القراءة (سطور العنوان، العناوين العربية/الإنجليزية، NBSP، اللصق من غير عناوين)
// في roster-parse.js — بيستخدمه السيرفر هنا وبيختبره test/roster-import.js لوحده.
const { readTable, extractRoster, parseCsv } = require('./roster-parse');

/**
 * إنشاء/تحديث الحسابات من الكشف. آمن للتكرار: تشغيله مرتين لا يضاعف شيئًا ولا يمسح الحضور.
 *
 * الكشف ممكن يكون كشف الكلية (بدون مادة) أو كشف مادة معينة (lectureId).
 * الحساب واحد على مستوى الكلية: لو الطالب موجود بنفس الرقم الجامعي، أو بنفس الرقم القومي
 * (١٤ رقم) برقم جامعي مختلف، مفيش حساب تاني — بنضيف له صف في enrollments وبنقول
 * «طالب موجود — اتضافت له المادة». ولو الاسم في الكشف مختلف، الاسم المسجّل يفضل زي ما هو
 * والفرق بيتسجل في roster_conflicts عشان شئون الطلاب تراجعه.
 */
function importRoster(rows, actor, { fileName = '', lectureId = null } = {}) {
  const lecture = lectureId ? db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(lectureId)) : null;
  if (lectureId && !lecture) throw new Error('المادة غير موجودة.');
  const at = nowIso();
  const summary = {
    total: rows.length, added: 0, updated: 0, unchanged: 0,
    existingStudent: 0, enrollmentsAdded: 0, enrollmentsUnchanged: 0,
    nameConflicts: 0, mergedByNid: 0, conflicts: [],
    emptyId: 0, nonStandard: 0, errors: [], duplicates: [],
    lecture: lecture ? { id: lecture.id, code: lecture.code, name: lecture.name } : null,
    at
  };

  const levelOf = (group) => {
    try { return require('./regulation').levelNum(group) || null; } catch (e) { return null; }
  };
  const insert = db.prepare(`INSERT INTO students
    (id, name, group_name, level, mobile, status, active, source, national_id_hash, national_id_hash_alt, national_id_tail, national_id_full, roster_synced_at)
    VALUES (?,?,?,?,?,?,?, 'roster', ?,?,?,?,?)`);
  // الاسم مش في التحديث: الاسم المسجّل بيتحفظ، وأي فرق بيتسجل للمراجعة
  const updateWithId = db.prepare(`UPDATE students SET group_name = ?, level = ?, mobile = ?,
      national_id_hash = ?, national_id_hash_alt = ?, national_id_tail = ?, national_id_full = ?, roster_synced_at = ?,
      status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'active' END,
      active = CASE WHEN status = 'blocked' THEN 0 ELSE 1 END
    WHERE id = ?`);
  const updateNoId = db.prepare('UPDATE students SET group_name = ?, level = ?, mobile = ?, roster_synced_at = ? WHERE id = ?');
  const getRow = db.prepare('SELECT * FROM students WHERE id = ?');
  const findByNid = db.prepare('SELECT * FROM students WHERE national_id_hash IN (?, ?) OR national_id_hash_alt IN (?, ?) LIMIT 1');
  const getEnrollment = db.prepare('SELECT * FROM enrollments WHERE lecture_id = ? AND student_id = ?');
  const insertEnrollment = db.prepare(`INSERT INTO enrollments (lecture_id, student_id, group_name, roster_name, created_at, updated_at)
    VALUES (?,?,?,?,?,?)`);
  const touchEnrollment = db.prepare('UPDATE enrollments SET group_name = ?, roster_name = ?, updated_at = ? WHERE id = ?');
  const setEmail = db.prepare('UPDATE students SET email = ? WHERE id = ?');
  const emailOwner = db.prepare("SELECT id FROM students WHERE lower(email) = lower(?) AND id <> ? LIMIT 1");
  const insertConflict = db.prepare(`INSERT INTO roster_conflicts
    (lecture_id, student_id, academic_number, kind, kept_value, roster_value, detail, created_at)
    VALUES (?,?,?,?,?,?,?,?)`);

  const noteConflict = (c) => {
    insertConflict.run(lecture ? lecture.id : null, c.student_id, c.academic_number, c.kind, c.kept_value, c.roster_value, c.detail, at);
    if (c.kind === 'name') summary.nameConflicts++;
    if (summary.conflicts.length < 200) summary.conflicts.push({ ...c, at });
  };

  const tx = db.transaction(() => {
    rows.forEach((r) => {
      const fields = r.nationalId ? nationalIdFields(r.nationalId) : null;
      let existing = getRow.get(r.academic);
      let matchedByNid = false;

      // الدمج بالرقم القومي بس لو الرقم قياسي (١٤ رقم): الأرقام الناقصة أو اللي فيها حروف
      // ممكن تتكرر في الكشف بالغلط، فمفتاحها يفضل الرقم الجامعي.
      if (!existing && fields && r.nationalIdLength === 14) {
        const digits = digitsOnly(r.nationalId);
        const altHash = digits && digits !== r.nationalId ? nidHash(digits) : null;
        const hit = findByNid.get(fields.national_id_hash, altHash, fields.national_id_hash, altHash);
        if (hit) { existing = hit; matchedByNid = true; }
      }

      if (!fields) summary.emptyId++;
      else if (r.nationalIdLength !== 14) summary.nonStandard++;

      const existedBefore = !!existing;

      if (existing) {
        if (matchedByNid && existing.id !== r.academic) {
          summary.mergedByNid++;
          noteConflict({
            student_id: existing.id, academic_number: r.academic, kind: 'academic_number',
            kept_value: existing.id, roster_value: r.academic,
            detail: 'الرقم القومي مسجّل على حساب بالرقم الجامعي ' + existing.id + ' — الكشف فيه الرقم ' + r.academic
          });
        }
        if (existing.name !== r.name) {
          noteConflict({
            student_id: existing.id, academic_number: r.academic, kind: 'name',
            kept_value: existing.name, roster_value: r.name,
            detail: 'الاسم في الكشف مختلف — محفوظ الاسم المسجّل، راجعوه من صفحة «تعديل»'
          });
        }
        const same = (existing.group_name || null) === r.group
          && (existing.mobile || null) === r.mobile
          && (!fields || existing.national_id_hash === fields.national_id_hash);
        if (fields) {
          updateWithId.run(r.group, levelOf(r.group), r.mobile, fields.national_id_hash, fields.national_id_hash_alt,
            fields.national_id_tail, fields.national_id_full, at, existing.id);
        } else {
          updateNoId.run(r.group, levelOf(r.group), r.mobile, at, existing.id);
        }
        if (same) summary.unchanged++; else summary.updated++;
      } else {
        if (fields) {
          insert.run(r.academic, r.name, r.group, levelOf(r.group), r.mobile, 'active', 1,
            fields.national_id_hash, fields.national_id_hash_alt, fields.national_id_tail, fields.national_id_full, at);
        } else {
          insert.run(r.academic, r.name, r.group, levelOf(r.group), r.mobile, 'pending', 0, null, null, null, at);
        }
        existing = getRow.get(r.academic);
        summary.added++;
      }

      /* البريد الإلكتروني (لو الكشف فيه عمود بريد) — أساس إشعارات الإيميل */
      if (r.email && (existing.email || '').toLowerCase() !== r.email) {
        if (emailOwner.get(r.email, existing.id)) {
          summary.emailsSkipped = (summary.emailsSkipped || 0) + 1;
        } else {
          setEmail.run(r.email, existing.id);
          summary.emailsSet = (summary.emailsSet || 0) + 1;
        }
      }

      /* ربط الطالب بالمادة — ده اللي بيخلّي الكشف «كشف مادة» مش حساب جديد */
      if (lecture) {
        const current = getEnrollment.get(lecture.id, existing.id);
        if (!current) {
          insertEnrollment.run(lecture.id, existing.id, r.group, r.name, at, at);
          summary.enrollmentsAdded++;
          if (existedBefore) summary.existingStudent++;
        } else {
          if ((current.group_name || null) !== r.group || current.roster_name !== r.name) {
            touchEnrollment.run(r.group, r.name, at, current.id);
          }
          summary.enrollmentsUnchanged++;
        }
      }
    });

    audit.log(db, actor, 'roster.import',
      `${fileName || ''}${lecture ? ' [' + lecture.code + ']' : ''} +${summary.added} ~${summary.updated} =${summary.unchanged}`
      + ` !${summary.errors.length} ?${summary.emptyId}`
      + (lecture ? ` enroll+${summary.enrollmentsAdded} existing=${summary.existingStudent}` : '')
      + (summary.nameConflicts ? ` name-conflicts=${summary.nameConflicts}` : ''));
  });
  tx();
  return summary;
}

/* ---------- كشوف المواد (enrollments) ---------- */
/** ربط طالب موجود بمادة بدون كشف (تعديل يدوي من شئون الطلاب) */
function attachEnrollment(lectureId, studentId, { group = null, rosterName = null } = {}, actor) {
  const lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(lectureId));
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(studentId));
  if (!student) return { ok: false, error: 'الطالب غير موجود.' };
  const at = nowIso();
  const current = db.prepare('SELECT * FROM enrollments WHERE lecture_id = ? AND student_id = ?').get(lecture.id, student.id);
  if (current) return { ok: true, student, created: false };
  db.prepare(`INSERT INTO enrollments (lecture_id, student_id, group_name, roster_name, created_at, updated_at)
    VALUES (?,?,?,?,?,?)`).run(lecture.id, student.id, group || student.group_name || null, rosterName || student.name, at, at);
  audit.log(db, actor, 'enrollment.add', lecture.code + ':' + student.id);
  return { ok: true, student, created: true };
}

/** طلاب المادة */
function courseRoster(lectureId) {
  return db.prepare(`SELECT e.id AS enrollment_id, e.group_name AS roster_group, e.roster_name, e.created_at AS enrolled_at,
      s.id, s.name, s.status, s.active, s.group_name,
      COALESCE(e.group_name, s.group_name) AS group_label
    FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.lecture_id = ?
    ORDER BY group_label, s.name`).all(Number(lectureId));
}

const enrollmentCount = (lectureId) => db.prepare('SELECT COUNT(*) n FROM enrollments WHERE lecture_id = ?').get(Number(lectureId)).n;

/** فروق الكشوف اللي محتاجة مراجعة (اسم مختلف أو رقم جامعي مختلف لنفس الرقم القومي) */
function listConflicts({ limit = 200, openOnly = true } = {}) {
  return db.prepare(`SELECT c.*, l.code AS lecture_code, l.name AS lecture_name, s.name AS student_name
    FROM roster_conflicts c
    LEFT JOIN lectures l ON l.id = c.lecture_id
    LEFT JOIN students s ON s.id = c.student_id
    ${openOnly ? 'WHERE c.resolved_at IS NULL' : ''}
    ORDER BY c.id DESC LIMIT ?`).all(limit);
}

function resolveConflict(id, actor) {
  const row = db.prepare('SELECT * FROM roster_conflicts WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, error: 'الفارق غير موجود.' };
  db.prepare('UPDATE roster_conflicts SET resolved_at = ?, resolved_by = ? WHERE id = ?')
    .run(nowIso(), actorName(actor), row.id);
  audit.log(db, actor, 'roster.conflict.resolve', String(row.id));
  return { ok: true };
}

/** تعديل بيانات طالب من لوحة الإدارة (الاسم/الفرقة/الموبايل/الرقم القومي) */
function updateStudent(id, patch, actor) {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(id);
  if (!student) return { ok: false, error: 'الطالب غير موجود.' };

  const name = patch.name !== undefined ? String(patch.name).replace(/\s+/g, ' ').trim().slice(0, 80) : student.name;
  if (!name || name.length < 5) return { ok: false, error: 'الاسم لازم يكون ٥ حروف على الأقل.' };
  const group = patch.group !== undefined ? (String(patch.group).trim().slice(0, 60) || null) : student.group_name;
  const mobile = patch.mobile !== undefined ? (digitsOnly(patch.mobile).slice(0, 15) || null) : student.mobile;

  /* البريد الإلكتروني: أساس إشعارات الإيميل (إنذار الغياب + الملخص الأسبوعي) */
  let emailPatch = null;
  if (patch.email !== undefined && String(patch.email || '').trim() !== '') {
    emailPatch = String(patch.email).trim().toLowerCase().slice(0, 120);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(emailPatch)) {
      return { ok: false, error: 'البريد الإلكتروني غير صحيح (مثال: student@example.com).' };
    }
    const taken = db.prepare('SELECT id FROM students WHERE lower(email) = ? AND id <> ? LIMIT 1').get(emailPatch, id);
    if (taken) return { ok: false, error: 'البريد ده مستخدم لحساب تاني (الرقم الجامعي ' + taken.id + ').' };
  }

  let fields = null;
  const nidRaw = String(patch.national_id || '').trim();
  if (nidRaw) {
    const nid = normalizeNationalId(nidRaw);
    if (!nid.ok) return { ok: false, error: 'اكتب الرقم القومي كما هو في الكشف.' };
    fields = nationalIdFields(nid.value);
  }

  const tx = db.transaction(() => {
    if (fields) {
      db.prepare(`UPDATE students SET name = ?, group_name = ?, mobile = ?, national_id_hash = ?, national_id_hash_alt = ?, national_id_tail = ?,
          national_id_full = ?, status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'active' END,
          active = CASE WHEN status = 'blocked' THEN 0 ELSE 1 END WHERE id = ?`)
        .run(name, group, mobile, fields.national_id_hash, fields.national_id_hash_alt, fields.national_id_tail, fields.national_id_full, id);
    } else {
      db.prepare('UPDATE students SET name = ?, group_name = ?, mobile = ? WHERE id = ?').run(name, group, mobile, id);
    }
    if (emailPatch) db.prepare('UPDATE students SET email = ? WHERE id = ?').run(emailPatch, id);
    audit.log(db, actor, 'student.edit', id + (fields ? ' (+national id)' : '') + (emailPatch ? ' (+email)' : ''));
  });
  tx();
  return { ok: true, student: db.prepare('SELECT * FROM students WHERE id = ?').get(id) };
}

/** تعديل الطالب لبياناته: الاسم والموبايل فقط (الرقم الجامعي والرقم القومي للإدارة) */
function updateProfile(id, patch, actor) {
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(id);
  if (!student) return { ok: false, error: 'الحساب غير موجود.' };

  const name = String(patch.name == null ? student.name : patch.name).replace(/\s+/g, ' ').trim().slice(0, 80);
  if (name.length < 5) return { ok: false, error: 'الاسم لازم يكون ٥ حروف على الأقل.' };
  if (/\d/.test(name)) return { ok: false, error: 'الاسم ما ينفعش يحتوي أرقام.' };

  // الموبايل اختياري تمامًا: فاضي = مسح الرقم، ومش شرط لتسجيل الحضور
  const mobile = digitsOnly(patch.mobile == null ? (student.mobile || '') : patch.mobile).slice(0, 15) || null;

  const changes = [];
  if (name !== student.name) changes.push('الاسم: ' + student.name + ' → ' + name);
  if ((mobile || null) !== (student.mobile || null)) changes.push('الموبايل: ' + (student.mobile || '—') + ' → ' + (mobile || '—'));
  if (!changes.length) return { ok: true, student, changed: false };

  const at = nowIso();
  const tx = db.transaction(() => {
    db.prepare('UPDATE students SET name = ?, mobile = ?, profile_edited_at = ? WHERE id = ?').run(name, mobile, at, id);
    audit.log(db, { username: actor || id, role: 'student' }, 'student.profile.edit', id + ' — ' + changes.join(' · '));
  });
  tx();
  return { ok: true, student: db.prepare('SELECT * FROM students WHERE id = ?').get(id), changed: true, changes };
}

/* ---------- تسجيل دخول الطالب: الرقم الجامعي + الرقم القومي ---------- */
/**
 * كلمة المرور الخاصة بالطالب: أول دخول بيبقى بالرقم القومي، وبعدها الحساب بيتطلب
 * إنه يحطّ كلمة مرور بدل الرقم الجامعي. لو نسيها، شئون الطلاب بترجّعه للرقم الجامعي
 * والتغيير بيتطلب تاني.
 */
async function setOwnPassword(student, current, next, confirm) {
  const fresh = db.prepare('SELECT * FROM students WHERE id = ?').get(String(student && student.id));
  if (!fresh) return { ok: false, error: 'الحساب غير موجود.' };
  const cur = String(current || '');
  /* أول دخول: «الحالية» ممكن تكون الرقم القومي (اللي دخل بيه) أو الرقم الجامعي */
  /* أول دخول: «الحالية» ممكن تكون الرقم القومي (اللي دخل بيه) أو الرقم الجامعي */
  const okCurrent = fresh.password_hash
    ? await verifyPasswordAsync(cur, fresh.password_hash)
    : (digitsOnly(cur) === digitsOnly(fresh.id) || cur === String(fresh.id) || await checkSecret(fresh, cur));
  if (!okCurrent) return { ok: false, error: 'كلمة المرور الحالية غير صحيحة.' };
  const pass = String(next || '');
  if (pass.length < 8) return { ok: false, error: 'كلمة المرور الجديدة لازم ٨ حروف على الأقل.' };
  if (confirm !== undefined && pass !== String(confirm || '')) return { ok: false, error: 'كلمة المرور وتأكيدها مش متطابقين.' };
  if (digitsOnly(pass) === digitsOnly(fresh.id)) return { ok: false, error: 'لازم تختار كلمة مرور مختلفة عن الرقم الجامعي.' };
  /* token_version بيتزوّد، فكل الجلسات القديمة (بما فيها اللي اتفتحت بالرقم القومي) بتبطل فورًا */
  db.prepare('UPDATE students SET password_hash = ?, must_change_password = 0, token_version = COALESCE(token_version,0) + 1 WHERE id = ?')
    .run(hashPassword(pass), fresh.id);
  audit.log(db, { username: fresh.id, role: 'student' }, 'student.password.change', '');
  return { ok: true };
}

/** بيتحقق من كلمة مرور الطالب أو (لو لسه مفيش كلمة مرور) من الرقم القومي */
async function checkSecret(student, secret) {
  const typed = String(secret || '');
  const cand = nidCanonical(typed);
  const digits = digitsOnly(cand);
  const stored = [student.national_id_hash, student.national_id_hash_alt].filter(Boolean).map((h) => Buffer.from(h));
  /* الرقم القومي بديل دائم لكلمة المرور — بيفضل شغال بعد ما الطالب يحط كلمة مرور */
  const nidOk = [cand, digits].filter(Boolean).some((c) => {
    const given = Buffer.from(nidHash(c));
    return stored.some((exp) => exp.length === given.length && crypto.timingSafeEqual(exp, given));
  });
  if (nidOk) return true;
  if (student.password_hash) return verifyPasswordAsync(typed, student.password_hash);
  return false;
}

async function login(academicRaw, nationalIdRaw) {
  const academic = digitsOnly(academicRaw);
  const typed = nidCanonical(nationalIdRaw);
  // الرقم القومي ممكن يكون ناقصًا أو بحروف (زي P08544745) — بنقارن نفس القيمة المحفوظة
  if (!/^\d{4,14}$/.test(academic) || typed.length < 1) return { ok: false, reason: 'format' };

  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(academic);
  if (!student || !student.national_id_hash) return { ok: false, reason: 'credentials' };

  if (student.locked_until && new Date(student.locked_until).getTime() > Date.now()) {
    const minutesLeft = Math.max(1, Math.ceil((new Date(student.locked_until).getTime() - Date.now()) / 60000));
    return { ok: false, reason: 'locked', minutesLeft };
  }

  /* أول دخول (لسه مفيش كلمة مرور): الرقم الجامعي في خانة الرقم القومي = كلمة مرور مؤقتة.
     أول ما تتحط كلمة مرور، الرقم الجامعي في الخانة التانية بيبطل يشتغل تمامًا.
     (قرار المستخدم: المسار ده يفضل زي ما هو.) */
  const secondDigits = digitsOnly(nationalIdRaw);
  const viaAcademic = !student.password_hash && secondDigits === student.id;

  /* الإيميل الجامعي بديل أول دخول (لو الطالب عنده إيميل في ملفه): مقارنة بعد trim
     وتوحيد الحالة، ومفيش أي رد بيكشف الإيميل. */
  const typedEmail = String(nationalIdRaw || '').trim().toLowerCase();
  const emailOnFile = String(student.email || '').trim().toLowerCase();
  const viaEmail = !student.password_hash && !!emailOnFile && typedEmail.indexOf('@') > 0 && typedEmail === emailOnFile;

  // كلمة المرور لو الطالب حطّها، وإلا الرقم القومي / الإيميل / الرقم الجامعي (أول دخول)
  const match = viaAcademic || viaEmail || await checkSecret(student, nationalIdRaw);

  if (!match) {
    const failed = (student.failed_logins || 0) + 1;
    const lock = failed >= config.login.perAccountMax
      ? new Date(Date.now() + config.login.lockMinutes * 60000).toISOString() : null;
    db.prepare('UPDATE students SET failed_logins = ?, locked_until = ? WHERE id = ?').run(lock ? 0 : failed, lock, student.id);
    audit.log(db, { username: student.id, role: 'student' }, 'student.login.failed', '');
    return { ok: false, reason: lock ? 'locked' : 'credentials', minutesLeft: lock ? config.login.lockMinutes : 0 };
  }

  if (student.status === 'blocked') return { ok: false, reason: 'blocked' };
  if (student.status !== 'active') return { ok: false, reason: student.status };

  /* لسه مفيش كلمة مرور خاصة → نطلبها قبل أي حاجة تانية */
  /* التحقق إن كلمة المرور نفس الرقم الجامعي كان بيعمل scrypt تاني في كل دخول — اتشال،
     لأن setOwnPassword بيرفض أصلًا كلمة مرور تساوي الرقم الجامعي. */
  const mustChange = !student.password_hash || Number(student.must_change_password) === 1;
  db.prepare(`UPDATE students SET failed_logins = 0, locked_until = NULL, last_login_at = ?,
      must_change_password = ? WHERE id = ?`).run(nowIso(), mustChange ? 1 : 0, student.id);
  /* نسجّل أول مرة اتفتح فيها الحساب وبأي خانة، عشان شئون الطلاب تعرف الحسابات اللي اتفتحت وإمتى */
  if (!student.first_login_via) {
    db.prepare('UPDATE students SET first_login_via = ?, first_login_at = ? WHERE id = ?')
      .run(viaEmail ? 'email' : (viaAcademic ? 'academic' : 'secret'), nowIso(), student.id);
  }
  audit.log(db, { username: student.id, role: 'student' }, 'student.login', viaAcademic ? 'first-login-academic' : (mustChange ? 'first-login' : ''));
  return { ok: true, student: db.prepare('SELECT * FROM students WHERE id = ?').get(student.id) };
}

/* ---------- إدارة المدير ---------- */
function setStatus(studentId, status, actor, note) {
  if (!['unverified', 'pending', 'active', 'blocked'].includes(status)) throw new Error('حالة غير معروفة: ' + status);
  const at = nowIso();
  if (status === 'active') {
    db.prepare(`UPDATE students SET status = ?, active = 1, approved_at = ?, approved_by = ?,
        blocked_at = NULL, blocked_by = NULL, failed_logins = 0, locked_until = NULL WHERE id = ?`)
      .run(status, at, actorName(actor), studentId);
  } else if (status === 'blocked') {
    db.prepare('UPDATE students SET status = ?, active = 0, blocked_at = ?, blocked_by = ? WHERE id = ?')
      .run(status, at, actorName(actor), studentId);
  } else {
    db.prepare('UPDATE students SET status = ?, active = 0 WHERE id = ?').run(status, studentId);
  }
  audit.log(db, actor, 'student.status.' + status, studentId + (note ? ' — ' + note : ''));
}

/** إعادة تعيين الحساب: يلغي كل جلسات الطالب المفتوحة ويفكّ أي قفل، بدون حذف حضوره */
function resetAccount(studentId, actor) {
  const row = db.prepare('SELECT id FROM students WHERE id = ?').get(String(studentId));
  const fresh = row ? db.prepare('SELECT * FROM students WHERE id = ?').get(row.id) : null;
  db.prepare(`UPDATE students SET token_version = token_version + 1, failed_logins = 0, locked_until = NULL,
      bound_device = NULL, password_hash = ?, must_change_password = 1 WHERE id = ?`)
    .run(fresh ? hashPassword(String(fresh.id)) : null, studentId);
  audit.log(db, actor, 'student.reset', studentId);
}

/* ---------- حالات ---------- */
const STATUS_TEXT = {
  unverified: 'بانتظار تأكيد البريد',
  pending: 'بيانات ناقصة — بانتظار المراجعة',
  active: 'حساب مفعّل',
  blocked: 'حساب محظور'
};

const STATUS_HINT = {
  unverified: 'أكمل تأكيد بريدك الإلكتروني بالرمز الذي وصلك.',
  pending: 'بياناتك ناقصة (غالبًا الرقم القومي). راجع شؤون الطلاب لتصحيحها.',
  active: 'حسابك جاهز — امسح كود QR من شاشة المحاضرة.',
  blocked: 'الحساب محظور. راجع شؤون الطلاب.'
};

const statusText = (s) => STATUS_TEXT[s] || s;
const statusHint = (s) => STATUS_HINT[s] || '';

/* ---------- استعلامات ---------- */
function counts() {
  const rows = db.prepare('SELECT status, COUNT(*) n FROM students GROUP BY status').all();
  const out = { unverified: 0, pending: 0, active: 0, blocked: 0, total: 0 };
  rows.forEach((r) => { out[r.status] = r.n; out.total += r.n; });
  return out;
}

const pendingList = (limit) => db.prepare(`SELECT * FROM students WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?`).all(limit || 200);
const unverifiedList = (limit) => db.prepare(`SELECT * FROM students WHERE status = 'unverified' ORDER BY created_at DESC LIMIT ?`).all(limit || 200);

function latestDevCodes(limit) {
  if (!config.selfSignup || config.mail.mode !== 'dev') return [];
  return db.prepare(`SELECT c.*, s.name, s.status FROM email_codes c JOIN students s ON s.id = c.student_id
    WHERE c.consumed_at IS NULL AND c.dev_code IS NOT NULL AND c.expires_at > ?
    ORDER BY c.id DESC LIMIT ?`).all(nowIso(), limit || 20);
}

function listStudents({ status, q, limit } = {}) {
  let sql = 'SELECT * FROM students WHERE 1=1';
  const params = [];
  if (status && status !== 'all') { sql += ' AND status = ?'; params.push(status); }
  if (q) { sql += ' AND (name LIKE ? OR id LIKE ? OR mobile LIKE ?)'; const like = '%' + q + '%'; params.push(like, like, like); }
  sql += ` ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'unverified' THEN 1 WHEN 'blocked' THEN 3 ELSE 2 END, group_name, name LIMIT ?`;
  params.push(limit || 500);
  return db.prepare(sql).all(...params);
}

/* ---------- المسار الاختياري: تسجيل ذاتي بالبريد ---------- */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

function cleanText(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 120);
}

function validateSignup(body) {
  const errors = [];
  const name = cleanText(body.name, 80);
  const group = cleanText(body.group_name, 60);
  const academic = digitsOnly(body.academic_number).slice(0, 14);
  const email = cleanText(body.email, 120).toLowerCase();
  const nid = validateNationalId(body.national_id);

  if (name.length < 5) errors.push('اكتب الاسم بالكامل (٥ حروف على الأقل).');
  if (/\d/.test(name)) errors.push('الاسم ما ينفعش يحتوي أرقام.');
  if (group.length < 2) errors.push('اكتب الفرقة/المجموعة (مثال: الفرقة الثانية — أ).');
  if (!/^\d{4,14}$/.test(academic)) errors.push('الرقم الجامعي لازم يكون من ٤ إلى ١٤ رقمًا.');
  if (!EMAIL_RE.test(email)) errors.push('البريد الإلكتروني غير صحيح.');
  if (!nid.ok) errors.push(nid.error);
  if (!body.consent) errors.push('لازم توافق على ملاحظة الخصوصية قبل إنشاء الحساب.');

  return { ok: errors.length === 0, errors, values: { name, group, academic, email, nationalId: nid.value || null } };
}

function findByEmail(email) {
  return db.prepare('SELECT * FROM students WHERE lower(email) = lower(?)').get(String(email || ''));
}

function createAccount(values, ip) {
  const { name, group, academic, email, nationalId } = values;
  if (findByEmail(email)) return { ok: false, errors: ['هذا البريد الإلكتروني مستخدم بالفعل.'] };

  const byNid = db.prepare('SELECT id FROM students WHERE national_id_hash = ?').get(nidHash(nationalId));
  if (byNid && byNid.id !== academic) return { ok: false, errors: ['هذا الرقم القومي مسجّل بالفعل على حساب آخر. راجع شؤون الطلاب.'] };

  const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(academic);
  if (existing && existing.national_id_hash && existing.national_id_hash !== nidHash(nationalId)) {
    return { ok: false, errors: ['الرقم الجامعي مسجّل برقم قومي مختلف. راجع شؤون الطلاب.'] };
  }
  if (existing && existing.status === 'blocked') return { ok: false, errors: ['هذا الرقم الجامعي محظور. راجع شؤون الطلاب.'] };

  const fields = nationalIdFields(nationalId);
  const tx = db.transaction(() => {
    if (existing) {
      db.prepare(`UPDATE students SET name = ?, group_name = ?, email = ?, email_verified = 0,
          national_id_tail = ?, national_id_full = ?, national_id_hash = ?, national_id_hash_alt = ?, status = 'unverified',
          source = 'signup', verified_at = NULL, approved_at = NULL, approved_by = NULL, signup_ip = ?, active = 0
        WHERE id = ?`).run(name, group, email, fields.national_id_tail, fields.national_id_full,
        fields.national_id_hash, fields.national_id_hash_alt, ip || null, academic);
    } else {
      db.prepare(`INSERT INTO students (id, name, group_name, email, email_verified,
          national_id_tail, national_id_full, national_id_hash, national_id_hash_alt, status, source, signup_ip, active)
        VALUES (?,?,?,?,0,?,?,?,?, 'unverified', 'signup', ?, 0)`)
        .run(academic, name, group, email, fields.national_id_tail, fields.national_id_full,
          fields.national_id_hash, fields.national_id_hash_alt, ip || null);
    }
    audit.log(db, { username: academic, role: 'student' }, existing ? 'student.signup.claim' : 'student.signup', email);
  });
  tx();
  return { ok: true, student: db.prepare('SELECT * FROM students WHERE id = ?').get(academic) };
}

function hashCode(salt, code) {
  return crypto.createHmac('sha256', config.appSecret).update(salt + ':' + code).digest('hex');
}

function rateCheck(email) {
  const { resendSeconds, maxPerHour } = config.verification;
  const last = db.prepare('SELECT created_at FROM email_codes WHERE lower(email) = lower(?) ORDER BY id DESC LIMIT 1').get(email);
  if (last) {
    const elapsed = Date.now() - new Date(last.created_at).getTime();
    if (elapsed < resendSeconds * 1000) {
      return { ok: false, reason: 'too_soon', retryAfter: Math.ceil((resendSeconds * 1000 - elapsed) / 1000) };
    }
  }
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const count = db.prepare('SELECT COUNT(*) n FROM email_codes WHERE lower(email) = lower(?) AND created_at >= ?').get(email, since).n;
  if (count >= maxPerHour) return { ok: false, reason: 'too_many', retryAfter: 3600 };
  return { ok: true };
}

function issueCode(student, ip) {
  const gate = rateCheck(student.email);
  if (!gate.ok) return gate;
  const { ttlMinutes } = config.verification;
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const salt = crypto.randomBytes(16).toString('hex');
  const created = nowIso();
  const expires = new Date(Date.now() + ttlMinutes * 60000).toISOString();
  db.prepare('UPDATE email_codes SET consumed_at = ? WHERE student_id = ? AND consumed_at IS NULL').run(created, student.id);
  db.prepare(`INSERT INTO email_codes (student_id, email, code_hash, code_salt, dev_code, created_at, expires_at, ip)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(student.id, student.email, hashCode(salt, code), salt,
      config.mail.mode === 'dev' ? code : null, created, expires, ip || null);
  return { ok: true, code, expiresAt: expires };
}

function verifyEmailCode(studentId, rawCode) {
  const code = digitsOnly(rawCode);
  const row = db.prepare('SELECT * FROM email_codes WHERE student_id = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1').get(studentId);
  if (!row) return { ok: false, reason: 'none' };
  if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false, reason: 'expired' };
  if (row.attempts >= config.verification.maxAttempts) return { ok: false, reason: 'locked' };
  if (code.length !== 6) return { ok: false, reason: 'wrong', attemptsLeft: config.verification.maxAttempts - row.attempts };

  const expected = Buffer.from(row.code_hash);
  const given = Buffer.from(hashCode(row.code_salt, code));
  const match = expected.length === given.length && crypto.timingSafeEqual(expected, given);
  if (!match) {
    db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return { ok: false, reason: 'wrong', attemptsLeft: config.verification.maxAttempts - row.attempts - 1 };
  }

  const at = nowIso();
  const tx = db.transaction(() => {
    db.prepare('UPDATE email_codes SET consumed_at = ? WHERE id = ?').run(at, row.id);
    db.prepare(`UPDATE students SET email_verified = 1, verified_at = ?,
        status = CASE WHEN status = 'blocked' THEN 'blocked' ELSE 'pending' END WHERE id = ?`).run(at, studentId);
    audit.log(db, { username: studentId, role: 'student' }, 'student.email.verified', row.email);
  });
  tx();
  return { ok: true };
}

/* ---------- قفل الأجهزة: جهاز واحد ما يسجّلش حضور أكتر من طالب ---------- */
function activeLock(deviceKey, ip, studentId) {
  const rows = db.prepare(`SELECT * FROM device_locks
    WHERE device_key = ? AND COALESCE(ip, '') = ? AND released_at IS NULL AND expires_at > ?
    ORDER BY id DESC LIMIT 10`).all(deviceKey, String(ip || ''), nowIso());
  return rows.find((r) => r.student_id !== studentId) || null;
}

function setDeviceLock({ deviceKey, ip, studentId, sessionId, minutes }) {
  const at = Date.now();
  db.prepare('DELETE FROM device_locks WHERE expires_at < ?').run(new Date(at - 864e5).toISOString());
  db.prepare(`INSERT INTO device_locks (device_key, ip, student_id, session_id, locked_at, expires_at)
    VALUES (?,?,?,?,?,?)`).run(deviceKey, String(ip || ''), studentId, sessionId || null,
    new Date(at).toISOString(), new Date(at + minutes * 60000).toISOString());
}

function openLocks(limit) {
  return db.prepare(`SELECT l.*, s.name FROM device_locks l
    LEFT JOIN students s ON s.id = l.student_id
    WHERE l.released_at IS NULL AND l.expires_at > ?
    ORDER BY l.locked_at DESC LIMIT ?`).all(nowIso(), limit || 50);
}

function releaseLock(id, actor) {
  db.prepare('UPDATE device_locks SET released_at = ?, released_by = ? WHERE id = ? AND released_at IS NULL')
    .run(nowIso(), actorName(actor), id);
  audit.log(db, actor, 'device.lock.release', String(id));
}

function releaseAllLocks(actor) {
  const n = db.prepare('UPDATE device_locks SET released_at = ?, released_by = ? WHERE released_at IS NULL AND expires_at > ?')
    .run(nowIso(), actorName(actor), nowIso()).changes;
  audit.log(db, actor, 'device.lock.release_all', String(n));
  return n;
}

module.exports = {
  digitsOnly, validateNationalId, nidHash, nationalIdFields, maskNationalId, setOwnPassword, checkSecret,
  readTable, extractRoster, parseCsv, importRoster, updateStudent,
  attachEnrollment, courseRoster, enrollmentCount, listConflicts, resolveConflict,
  login, setStatus, resetAccount, updateProfile,
  activeLock, setDeviceLock, openLocks, releaseLock, releaseAllLocks,
  statusText, statusHint,
  counts, pendingList, unverifiedList, latestDevCodes, listStudents,
  validateSignup, findByEmail, createAccount, issueCode, verifyEmailCode, rateCheck
};
