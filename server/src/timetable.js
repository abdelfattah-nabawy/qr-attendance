'use strict';
/**
 * الجدول الأسبوعي (v5): كل مادة ليها مواعيد محاضرات ثابتة (يوم، وقت، قاعة).
 *
 * الفكرة: الجلسة بتفتح لوحدها في ميعاد المحاضرة — المحاضر مش لازم يفتحها بإيده
 * كل مرة (ولو حب يفتح جلسة إضافية، الطريق القديم زي ما هو).
 *
 * إزاي بتفتح؟
 *   - مهمة مجدولة بتشتغل كل دقيقة وهي شغالة (setInterval).
 *   - وكمان فحص «عند الطلب» على أول طلب بيوصل للسيرفر بعد فوات دقيقة —
 *     عشان لو الاستضافة كانت نايمة وصحيت، المحاضرة ما تتأخرش.
 * الاتنين بينادوا نفس الدالة، والمنع من التكرار في القاعدة نفسها (جلسة واحدة لكل ميعاد في اليوم).
 *
 * التوقيت: بتوقيت config.tz (أفريقيا/القاهرة افتراضيًا) مش توقيت السيرفر.
 */
const { db } = require('./db');
const config = require('./config');
const audit = require('./audit');
const T = require('./tokens');

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const GRACE_MINUTES = Math.max(1, Number(process.env.TIMETABLE_GRACE_MINUTES || 20));
const TICK_MS = Math.max(1, Number(process.env.TIMETABLE_TICK_SECONDS || 60)) * 1000;
const CLOSE_GRACE_MINUTES = Math.max(0, Number(process.env.TIMETABLE_CLOSE_GRACE_MINUTES || 15));

/* ---------- التوقيت المحلي ---------- */
const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: config.tz, hour12: false, weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
});
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** { weekday: 0..6, minutes: دقائق من نص الليل, date: 'YYYY-MM-DD' } بتوقيت الكلية */
function localNow(date = new Date()) {
  const parts = {};
  partsFmt.formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
  const hour = Number(parts.hour) % 24;
  return {
    weekday: WEEKDAY_INDEX[parts.weekday] != null ? WEEKDAY_INDEX[parts.weekday] : 0,
    minutes: hour * 60 + Number(parts.minute),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: Number(parts.minute)
  };
}

const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
};
const pad = (n) => String(n).padStart(2, '0');
const toHHMM = (mins) => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;

/* ---------- قراءة المواعيد ---------- */
function listSlots({ ownerId = null, lectureId = null } = {}) {
  let sql = `SELECT t.*, l.code AS lecture_code, l.name AS lecture_name, l.owner_user_id, u.name AS owner_name
    FROM timetable_slots t
    JOIN lectures l ON l.id = t.lecture_id
    LEFT JOIN users u ON u.id = l.owner_user_id
    WHERE 1=1`;
  const params = [];
  if (ownerId) { sql += ' AND l.owner_user_id = ?'; params.push(Number(ownerId)); }
  if (lectureId) { sql += ' AND t.lecture_id = ?'; params.push(Number(lectureId)); }
  sql += ' ORDER BY t.day_of_week, t.start_time, l.code';
  return db.prepare(sql).all(...params).map((s) => ({ ...s, day_name: DAY_NAMES[s.day_of_week] || '' }));
}

function getSlot(id) {
  return db.prepare('SELECT * FROM timetable_slots WHERE id = ?').get(Number(id));
}

function addSlot({ lectureId, dayOfWeek, startTime, endTime, hall }, actor) {
  const lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(Number(lectureId));
  if (!lecture) return { ok: false, error: 'المادة غير موجودة.' };
  const day = Number(dayOfWeek);
  if (!Number.isInteger(day) || day < 0 || day > 6) return { ok: false, error: 'اختار يوم من أيام الأسبوع.' };
  const start = toMinutes(startTime);
  if (start == null) return { ok: false, error: 'وقت البداية لازم يكون بالشكل HH:MM (مثال 08:30).' };
  const end = endTime ? toMinutes(endTime) : null;
  if (endTime && end == null) return { ok: false, error: 'وقت النهاية لازم يكون بالشكل HH:MM.' };
  if (end != null && end <= start) return { ok: false, error: 'وقت النهاية لازم يكون بعد البداية.' };

  const clash = db.prepare('SELECT id FROM timetable_slots WHERE lecture_id = ? AND day_of_week = ? AND start_time = ?')
    .get(lecture.id, day, toHHMM(start));
  if (clash) return { ok: false, error: 'فيه ميعاد بنفس اليوم والوقت للمادة دي بالفعل.' };

  const info = db.prepare(`INSERT INTO timetable_slots (lecture_id, day_of_week, start_time, end_time, hall, active, created_by)
    VALUES (?,?,?,?,?,1,?)`)
    .run(lecture.id, day, toHHMM(start), end == null ? null : toHHMM(end),
      String(hall || '').trim().slice(0, 60) || null, actor && actor.id ? actor.id : null);
  audit.log(db, actor, 'timetable.add', `${lecture.code} ${DAY_NAMES[day]} ${toHHMM(start)}`);
  return { ok: true, id: info.lastInsertRowid };
}

function removeSlot(id, actor) {
  const slot = getSlot(id);
  if (!slot) return { ok: false, error: 'الميعاد غير موجود.' };
  db.prepare('DELETE FROM timetable_slots WHERE id = ?').run(slot.id);
  audit.log(db, actor, 'timetable.remove', `${slot.lecture_id} ${slot.day_of_week} ${slot.start_time}`);
  return { ok: true };
}

function setActive(id, active, actor) {
  const slot = getSlot(id);
  if (!slot) return { ok: false, error: 'الميعاد غير موجود.' };
  db.prepare('UPDATE timetable_slots SET active = ? WHERE id = ?').run(active ? 1 : 0, slot.id);
  audit.log(db, actor, active ? 'timetable.enable' : 'timetable.disable', String(slot.id));
  return { ok: true };
}

/** مواعيد النهاردة للمادة/المحاضر */
function todaySlots({ ownerId = null } = {}) {
  const now = localNow();
  return listSlots({ ownerId }).filter((s) => s.day_of_week === now.weekday && s.active);
}

/* ---------- الفتح والإغلاق التلقائي ---------- */
function sessionSettings() {
  return JSON.stringify({
    device: true, deviceLock: true, deviceLockMinutes: 30, gps: false, radius: 150, strictGps: false
  });
}

/**
 * بيفتح جلسة لكل ميعاد بدأ خلال آخر GRACE_MINUTES دقيقة ولسه مفتوحتش النهاردة.
 * بيرجّع الجلسات اللي فتحها.
 */
function openDueSessions(now = new Date()) {
  const local = localNow(now);
  const slots = db.prepare(`SELECT t.*, l.code AS lecture_code, l.name AS lecture_name, l.owner_user_id
    FROM timetable_slots t JOIN lectures l ON l.id = t.lecture_id
    WHERE t.active = 1 AND t.day_of_week = ?`).all(local.weekday);

  const opened = [];
  slots.forEach((slot) => {
    const start = toMinutes(slot.start_time);
    if (start == null) return;
    if (local.minutes < start || local.minutes > start + GRACE_MINUTES) return;
    if (!slot.owner_user_id) return; // من غير محاضر مسند، مينفعش تفتح جلسة باسمه

    const already = db.prepare(`SELECT id FROM sessions WHERE timetable_slot_id = ?
      AND substr(opened_at, 1, 10) = ?`).get(slot.id, local.date);
    if (already) return;

    const id = T.randomId(6);
    db.prepare(`INSERT INTO sessions
      (id, lecture_id, title, hall, lecturer_name, status, token_secret, settings, geo_lat, geo_lng, geo_label,
       opened_at, created_by, timetable_slot_id, auto_opened)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
      .run(id, slot.lecture_id, `${slot.lecture_name} — ${slot.start_time}`,
        slot.hall || null, null, 'open', T.newSecret(), sessionSettings(),
        config.hallLat, config.hallLng, 'القاعة', now.toISOString(), slot.owner_user_id, slot.id);
    audit.log(db, { username: 'system', role: 'system' }, 'session.auto_open', `${id} ${slot.lecture_code} ${slot.start_time}`);
    opened.push({ id, lecture_id: slot.lecture_id, slot_id: slot.id, title: slot.lecture_name });
  });
  return opened;
}

/**
 * بيقفل الجلسات اللي فتحت لوحدها بعد ما ميعاد المحاضرة يخلص (+ سماحية).
 * الجلسات اللي المحاضر فتحها بإيده مش بتتقفل تلقائيًا.
 */
function closeFinishedSessions(now = new Date()) {
  const local = localNow(now);
  const rows = db.prepare(`SELECT s.id, t.end_time, t.start_time FROM sessions s
    JOIN timetable_slots t ON t.id = s.timetable_slot_id
    WHERE s.status = 'open' AND s.auto_opened = 1`).all();
  const closed = [];
  rows.forEach((r) => {
    const end = toMinutes(r.end_time || r.start_time);
    if (end == null) return;
    const limit = (r.end_time ? end : end + 60) + CLOSE_GRACE_MINUTES;
    if (local.minutes < limit) return;
    db.prepare("UPDATE sessions SET status = 'closed', closed_at = ? WHERE id = ?").run(now.toISOString(), r.id);
    audit.log(db, { username: 'system', role: 'system' }, 'session.auto_close', r.id);
    closed.push(r.id);
  });
  return closed;
}

/* ---------- التشغيل ---------- */
let timer = null;
let lastTick = 0;

let onTick = null;

function tick(now = new Date()) {
  let opened = [];
  let closed = [];
  try {
    opened = openDueSessions(now);
    closed = closeFinishedSessions(now);
  } catch (err) {
    console.error('[الجدول] خطأ في الفحص الدوري: ' + err.message);
  }
  const result = { opened, closed };
  if (onTick) { try { onTick(result); } catch (e) { console.error('[الجدول] خطأ في المعالج: ' + e.message); } }
  return result;
}

/** فحص عند الطلب — مرة كل دقيقة بالكتير، عشان ميعملش استعلامات مع كل طلب */
function onDemand() {
  const now = Date.now();
  if (now - lastTick < Math.min(60000, TICK_MS)) return;
  lastTick = now;
  tick();
}

function start(cb) {
  if (timer) return;
  onTick = cb || null;
  lastTick = Date.now();
  tick();
  timer = setInterval(() => { lastTick = Date.now(); tick(); }, TICK_MS);
  if (timer.unref) timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = {
  DAY_NAMES, GRACE_MINUTES, TICK_MS, localNow, toMinutes, toHHMM,
  listSlots, getSlot, addSlot, removeSlot, setActive, todaySlots,
  openDueSessions, closeFinishedSessions, tick, onDemand, start, stop
};
