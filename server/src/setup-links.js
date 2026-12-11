'use strict';
/**
 * روابط إعداد كلمة المرور لمرة واحدة.
 *
 * الفكرة: مدير البرنامج بيولّد رابط /setup/<token> لحساب معيّن. الرابط بيشتغل من غير
 * أي تسجيل دخول ومن غير حساب Instinct، وبيسمح بضبط كلمة مرور الحساب مرة واحدة بس،
 * وبعدها التوكن بيتحرق. التوكن نفسه مش بيتخزن — بيتخزن الهاش بتاعه + مدة صلاحية.
 *
 * القواعد:
 *  - التوكن مربوط بحساب واحد: الفورم مابيسألش عن الحساب، فمستحيل يغيّر حساب تاني.
 *  - صلاحية ٢٤ ساعة افتراضيًا، والاستخدام مرة واحدة.
 *  - كلمة المرور لازم ٨ حروف على الأقل ومش الرقم الجامعي/اسم المستخدم.
 */
const crypto = require('crypto');
const config = require('./config');
const { db } = require('./db');
const { hashPassword, verifyPassword } = require('./auth');
const audit = require('./audit');

const DEFAULT_HOURS = 24;
const nowIso = () => new Date().toISOString();

/**
 * التوكن ١٩٢ بت عشوائي، فالهاش السريع (SHA-256) كافي ومش محتاج مفتاح التطبيق —
 * وده اللي بيخلّي السكربت يقدر يولّد رابط من غير ما يعرف APP_SECRET.
 */
const hashToken = (raw) => crypto.createHash('sha256').update('setup:' + String(raw)).digest('hex');

function publicBase() {
  return String(config.publicUrl || '').replace(/\/+$/, '');
}

/** توليد رابط لحساب موظف أو طالب. بيرجّع التوكن الخام مرة واحدة (مش بيتخزن). */
function create({ username = null, studentId = null, hours = DEFAULT_HOURS, base = null }, actor) {
  let userId = null;
  let sid = null;
  let label = '';
  if (username) {
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
    if (!user) return { ok: false, error: 'مفيش حساب بالاسم ده.' };
    if (!user.active) return { ok: false, error: 'الحساب موقوف — فعّله الأول.' };
    userId = user.id;
    label = `${user.role}:${user.username}`;
  } else if (studentId) {
    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(String(studentId).trim());
    if (!student) return { ok: false, error: 'مفيش طالب بالرقم الجامعي ده.' };
    sid = student.id;
    label = `student:${student.id}`;
  } else {
    return { ok: false, error: 'حدد حساب موظف أو رقم طالب.' };
  }

  const raw = crypto.randomBytes(24).toString('base64url');
  const at = new Date();
  const exp = new Date(at.getTime() + Math.min(24 * 7, Math.max(1, Number(hours) || DEFAULT_HOURS)) * 3600 * 1000);
  db.prepare(`INSERT INTO setup_tokens (token_hash, user_id, student_id, label, created_at, expires_at, created_by)
    VALUES (?,?,?,?,?,?,?)`).run(hashToken(raw), userId, sid, label, at.toISOString(), exp.toISOString(),
  actor && actor.username ? actor.username : null);
  audit.log(db, actor, 'setup.link.create', label);
  const root = String(base || publicBase() || '').replace(/\/+$/, '');
  return { ok: true, token: raw, url: `${root}/setup/${raw}`, expiresAt: exp.toISOString(), label };
}

/** فحص توكن: بيرجّع الحساب المرتبط أو سبب الرفض */
function verify(raw) {
  const token = String(raw || '').trim();
  if (!token) return { ok: false, reason: 'invalid' };
  const row = db.prepare('SELECT * FROM setup_tokens WHERE token_hash = ?').get(hashToken(token));
  if (!row) return { ok: false, reason: 'invalid' };
  if (row.used_at) return { ok: false, reason: 'used' };
  if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false, reason: 'expired' };
  if (row.user_id) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
    if (!user || !user.active) return { ok: false, reason: 'account' };
    return { ok: true, row, kind: 'staff', account: user };
  }
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(row.student_id);
  if (!student) return { ok: false, reason: 'account' };
  return { ok: true, row, kind: 'student', account: student };
}

/** استهلاك التوكن وضبط كلمة المرور — مرة واحدة بس */
function consume(raw, password, confirm) {
  const check = verify(raw);
  if (!check.ok) return check;
  const pass = String(password || '');
  if (pass.length < 8) return { ok: false, reason: 'weak', error: 'كلمة المرور لازم ٨ حروف على الأقل.' };
  if (confirm !== undefined && pass !== String(confirm || '')) return { ok: false, reason: 'mismatch', error: 'كلمة المرور وتأكيدها مش متطابقين.' };
  const account = check.account;
  if (check.kind === 'staff') {
    if (pass.toLowerCase() === String(account.username).toLowerCase()) {
      return { ok: false, reason: 'weak', error: 'كلمة المرور مش ممكن تكون نفس اسم المستخدم.' };
    }
  } else if (pass === String(account.id)) {
    return { ok: false, reason: 'weak', error: 'كلمة المرور مش ممكن تكون الرقم الجامعي.' };
  }

  const at = nowIso();
  const tx = db.transaction(() => {
    /* نحرق كل توكنات نفس الحساب معاه */
    db.prepare(`UPDATE setup_tokens SET used_at = ? WHERE used_at IS NULL
        AND ((user_id IS NOT NULL AND user_id = ?) OR (student_id IS NOT NULL AND student_id = ?))`)
      .run(at, check.row.user_id, check.row.student_id);
    if (check.kind === 'staff') {
      db.prepare('UPDATE users SET password = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(pass), account.id);
      audit.log(db, { username: account.username, role: account.role }, 'setup.password.set', account.role);
    } else {
      db.prepare('UPDATE students SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?')
        .run(hashPassword(pass), account.id);
      audit.log(db, { username: account.id, role: 'student' }, 'setup.password.set', 'student');
    }
  });
  tx();
  return { ok: true, kind: check.kind, account };
}

/** قايمة التوكنات المفتوحة (بدون أي توكن خام) */
function open(limit = 50) {
  return db.prepare(`SELECT id, label, created_at, expires_at, used_at, created_by FROM setup_tokens
    ORDER BY id DESC LIMIT ?`).all(Number(limit) || 50);
}

module.exports = { create, verify, consume, open, DEFAULT_HOURS };
