'use strict';
/**
 * استيراد جدول الترم (v6): ملف واحد فيه المواد ومواعيدها وأسماء المحاضرين.
 *
 * بيعمل تلات حاجات مرة واحدة:
 *   1) بينشئ المواد اللي مش موجودة (كود + اسم).
 *   2) بيربط المادة بعضو هيئة التدريس لو اسمه موجود في الحسابات.
 *   3) بيولّد مواعيد الجدول الأسبوعية (يوم/من/إلى/قاعة) — واللي عليها بتفتح الجلسة لوحدها.
 *
 * كل صف بيتفحص لوحده، والتقرير بيقول لكل سطر: اتضاف، اتخطى، ولا مرفوض وليه.
 * الملف ممكن يكون CSV أو Excel، وعناوين الأعمدة عربي أو إنجليزي، والترتيب مش مهم.
 */
const { db } = require('./db');
const audit = require('./audit');
const TT = require('./timetable');
const U = require('./users');
const { readTable, cleanCell, normalizeHeader } = require('./roster-parse');

/* ---------- أعمدة الجدول ---------- */
const ALIASES = {
  code: ['كود المادة', 'كود المقرر', 'كود', 'الكود', 'رمز المادة', 'رقم المادة', 'code', 'course code', 'course_code', 'course id', 'subject code'],
  name: ['المادة', 'اسم المادة', 'اسم المقرر', 'المقرر', 'مقرر', 'course', 'course name', 'subject', 'title'],
  day: ['اليوم', 'يوم', 'يوم الأسبوع', 'day', 'weekday', 'day of week'],
  start: ['من', 'من الساعة', 'البداية', 'بداية', 'وقت البداية', 'start', 'start time', 'start_time', 'from', 'time'],
  end: ['إلى', 'الى', 'النهاية', 'نهاية', 'وقت النهاية', 'end', 'end time', 'end_time', 'to'],
  hall: ['القاعة', 'قاعة', 'المدرج', 'مكان', 'hall', 'room', 'location', 'classroom'],
  doctor: ['المحاضر', 'الدكتور', 'دكتور', 'أستاذ المادة', 'استاذ المادة', 'عضو هيئة التدريس', 'اسم المحاضر',
    'doctor', 'lecturer', 'teacher', 'instructor', 'staff', 'professor']
};

const KEYS = Object.keys(ALIASES);
const NORMALIZED = KEYS.reduce((acc, key) => {
  acc[key] = ALIASES[key].map((a) => normalizeHeader(a)).filter(Boolean);
  return acc;
}, {});

function columnKey(cell) {
  const h = normalizeHeader(cell);
  if (!h) return null;
  for (const key of KEYS) {
    if (NORMALIZED[key].includes(h)) return key;
  }
  return null;
}

/** سطر عناوين حقيقي: ٣ أعمدة معروفة على الأقل، ومنهم اليوم والمادة (كود أو اسم) */
function headerRow(row) {
  const cols = {};
  let hits = 0;
  (Array.isArray(row) ? row : []).forEach((cell, i) => {
    const key = columnKey(cell);
    if (!key) return;
    hits++;
    if (cols[key] === undefined) cols[key] = i;
  });
  if (hits < 3) return null;
  if (cols.day === undefined) return null;
  if (cols.code === undefined && cols.name === undefined) return null;
  return { cols, hits };
}

function detectHeader(table) {
  const limit = Math.min(table.length, 10);
  let best = null;
  for (let i = 0; i < limit; i++) {
    const found = headerRow(table[i]);
    if (found && (!best || found.hits > best.hits)) best = { index: i, cols: found.cols, hits: found.hits };
  }
  return best;
}

/* ---------- قراءة اليوم والوقت ---------- */
const AR_DAYS = [
  [/الاحد|الأحد|احد|أحد|sun/i, 0],
  [/الاثنين|الاتنين|اثنين|اتنين|mon/i, 1],
  [/الثلاثاء|التلات|ثلاثاء|تلات|tue/i, 2],
  [/الاربعاء|الأربعاء|الاربع|اربع|أربع|wed/i, 3],
  [/الخميس|خميس|thu/i, 4],
  [/الجمعة|الجمعه|جمعة|جمعه|fri/i, 5],
  [/السبت|سبت|sat/i, 6]
];

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9', '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
const latinDigits = (v) => String(v == null ? '' : v).replace(/[٠-٩۰-۹]/g, (d) => AR_DIGITS[d] || d);

/** يوم الأسبوع: اسم عربي/إنجليزي أو رقم 0..6 (الأحد = 0) */
function parseDay(value) {
  const raw = cleanCell(value);
  if (!raw) return null;
  const digits = latinDigits(raw).replace(/[^\d]/g, '');
  if (digits && digits.length <= 1) {
    const n = Number(digits);
    if (n >= 0 && n <= 6) return n;
  }
  for (const [re, idx] of AR_DAYS) {
    if (re.test(raw)) return idx;
  }
  return null;
}

/** وقت: '08:30' / '8:30' / '8.30' / '8' / '8:30 ص' / كسر إكسل (0.354) */
function parseTime(value) {
  const raw = latinDigits(cleanCell(value));
  if (!raw) return null;

  const numeric = Number(raw.replace(',', '.'));
  if (/^\d*\.?\d+$/.test(raw) && numeric > 0 && numeric < 1) {
    const mins = Math.round(numeric * 24 * 60);
    return mins >= 0 && mins < 1440 ? mins : null;
  }

  const m = /^(\d{1,2})\s*[:.\s]\s*(\d{1,2})?\s*(am|pm|ص|م|صباحا|صباحًا|مساء|مساءً)?$/i.exec(raw);
  if (!m) {
    const hourOnly = /^(\d{1,2})\s*(am|pm|ص|م)?$/i.exec(raw);
    if (!hourOnly) return null;
    const h = Number(hourOnly[1]);
    if (h > 23) return null;
    return h * 60;
  }
  let h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  if (mi > 59) return null;
  const suffix = String(m[3] || '').toLowerCase();
  if (['pm', 'م', 'مساء', 'مساءً'].includes(suffix) && h < 12) h += 12;
  if (['am', 'ص', 'صباحا', 'صباحًا'].includes(suffix) && h === 12) h = 0;
  if (h > 23) return null;
  return h * 60 + mi;
}

/* ---------- مطابقة المحاضر بحساب موجود ---------- */
const fold = (v) => String(v == null ? '' : v)
  .replace(/[إأآا]/g, 'ا').replace(/[ىي]/g, 'ي').replace(/ة/g, 'ه')
  .replace(/[ًٌٍَُِّْـ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

function findFaculty(doctor) {
  const wanted = cleanCell(doctor);
  if (!wanted) return null;
  const rows = db.prepare("SELECT * FROM users WHERE role = 'faculty' AND active = 1").all();
  const exact = rows.find((u) => fold(u.name) === fold(wanted) || String(u.username).toLowerCase() === wanted.toLowerCase()
    || (u.email && String(u.email).toLowerCase() === wanted.toLowerCase()));
  if (exact) return exact;
  /* «د. منى شاكر» في الملف مقابل «منى شاكر» في الحساب (والعكس) */
  const loose = fold(wanted).replace(/^د\.?\s+/, '').replace(/^dr\.?\s+/, '');
  return rows.find((u) => fold(u.name).replace(/^د\.?\s+/, '').replace(/^dr\.?\s+/, '') === loose) || null;
}

function usernameFor(doctor) {
  const clean = cleanCell(doctor);
  if (/^[\w.@-]{3,60}$/.test(clean)) return clean.toLowerCase();
  const base = 'doc' + Math.abs([...String(clean)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100000, 7));
  let candidate = base;
  let n = 1;
  while (db.prepare("SELECT id FROM users WHERE username = ? AND role = 'faculty'").get(candidate)) {
    candidate = base + '-' + n++;
  }
  return candidate;
}

/* ---------- الاستيراد ---------- */
/**
 * table: مصفوفة صفوف (من readTable)
 * opts.createDoctors: أنشئ حساب لعضو هيئة التدريس اللي مش موجود (افتراضيًا لأ)
 * بيرجّع { rows, summary }
 */
function importTimetable(table, actor, { createDoctors = false, fileName = '' } = {}) {
  const out = {
    rows: [],
    summary: {
      total: 0, coursesCreated: 0, coursesExisting: 0, slotsCreated: 0, slotsSkipped: 0,
      doctorsLinked: 0, doctorsMissing: 0, doctorsCreated: 0, errors: 0, accounts: [],
      fileName, usedHeader: false
    }
  };
  if (!Array.isArray(table) || !table.length) {
    out.rows.push({ row: 0, status: 'error', messages: ['الملف فاضي.'] });
    out.summary.errors = 1;
    return out;
  }

  const header = detectHeader(table);
  const map = header
    ? { ...header.cols }
    : { code: 0, name: 1, day: 2, start: 3, end: 4, hall: 5, doctor: 6 };
  const start = header ? header.index + 1 : 0;
  out.summary.usedHeader = !!header;
  if (header) out.summary.headerRow = header.index + 1;

  const cell = (row, key) => (map[key] === undefined ? '' : cleanCell(row[map[key]]));

  for (let i = start; i < table.length; i++) {
    const raw = Array.isArray(table[i]) ? table[i] : [];
    const rowNo = i + 1;
    if (!raw.some((c) => cleanCell(c) !== '')) continue;
    if (headerRow(raw)) continue; // سطر عناوين مكرر

    out.summary.total++;
    const code = cell(raw, 'code').slice(0, 20);
    const name = cell(raw, 'name').slice(0, 120);
    const doctor = cell(raw, 'doctor').slice(0, 80);
    const hall = cell(raw, 'hall').slice(0, 60);
    const day = parseDay(cell(raw, 'day'));
    const startMin = parseTime(cell(raw, 'start'));
    const endMin = parseTime(cell(raw, 'end'));

    const entry = { row: rowNo, code, name, doctor, hall, status: 'ok', messages: [] };
    if (day != null) entry.day = TT.DAY_NAMES[day];
    if (startMin != null) entry.start = TT.toHHMM(startMin);
    if (endMin != null) entry.end = TT.toHHMM(endMin);

    const problems = [];
    if (!code && !name) problems.push('الصف ملهوش كود مادة ولا اسم.');
    if (day == null) problems.push('اليوم غير مفهوم — اكتب مثلًا «السبت» أو 6.');
    if (startMin == null) problems.push('وقت البداية غير مفهوم — اكتب مثلًا 08:30.');
    if (endMin != null && startMin != null && endMin <= startMin) problems.push('وقت النهاية قبل البداية.');

    if (problems.length) {
      entry.status = 'error';
      entry.messages = problems;
      out.summary.errors++;
      out.rows.push(entry);
      continue;
    }

    /* 1) المادة */
    let lecture = code
      ? db.prepare('SELECT * FROM lectures WHERE lower(code) = lower(?)').get(code)
      : db.prepare('SELECT * FROM lectures WHERE lower(name) = lower(?)').get(name);
    if (!lecture) {
      if (!name) {
        entry.status = 'error';
        entry.messages.push('المادة مش موجودة، ومفيش اسم ليها عشان تتعمل.');
        out.summary.errors++;
        out.rows.push(entry);
        continue;
      }
      const info = db.prepare('INSERT INTO lectures (code, name, lecturer) VALUES (?,?,?)')
        .run(code || name.slice(0, 20), name, doctor || null);
      lecture = db.prepare('SELECT * FROM lectures WHERE id = ?').get(info.lastInsertRowid);
      entry.status = 'created';
      out.summary.coursesCreated++;
      entry.messages.push('اتعملت مادة جديدة: ' + lecture.code + ' — ' + lecture.name);
      audit.log(db, actor, 'lecture.create', lecture.code + ' (استيراد جدول)');
    } else {
      out.summary.coursesExisting++;
      if (!code) entry.messages.push('المادة اتلاقت بالاسم: ' + lecture.code);
    }

    /* 2) المحاضر */
    if (doctor) {
      let user = findFaculty(doctor);
      if (!user && createDoctors) {
        const created = U.createStaff({ name: doctor, username: usernameFor(doctor), role: 'faculty' }, actor);
        if (created.ok) {
          user = created.user;
          out.summary.doctorsCreated++;
          out.summary.accounts.push({ name: user.name, username: user.username, password: created.password });
          entry.messages.push('اتعمل حساب للمحاضر: ' + user.username + ' (كلمة مرور مؤقتة في التقرير تحت)');
        } else {
          entry.messages.push('تعذّر عمل حساب للمحاضر: ' + created.error);
        }
      }
      if (user) {
        if (Number(lecture.owner_user_id) !== Number(user.id)) {
          db.prepare('UPDATE lectures SET owner_user_id = ?, lecturer = ? WHERE id = ?').run(user.id, user.name, lecture.id);
          audit.log(db, actor, 'lecture.owner', `${lecture.code} → ${user.username} (استيراد جدول)`);
          entry.messages.push('اتربطت بالمحاضر: ' + user.name);
        }
        out.summary.doctorsLinked++;
      } else {
        out.summary.doctorsMissing++;
        if (String(lecture.lecturer || '') !== doctor) {
          db.prepare('UPDATE lectures SET lecturer = ? WHERE id = ?').run(doctor, lecture.id);
        }
        entry.messages.push('مفيش حساب للمحاضر «' + doctor + '» — اتسجل اسمه على المادة، وتقدر تنشئ حسابه من «حسابات الموظفين».');
      }
    }

    /* 3) الميعاد */
    const slot = TT.addSlot({
      lectureId: lecture.id, dayOfWeek: day, startTime: TT.toHHMM(startMin),
      endTime: endMin == null ? null : TT.toHHMM(endMin), hall
    }, actor);

    if (slot.ok) {
      out.summary.slotsCreated++;
      if (entry.status !== 'created') entry.status = 'created';
      entry.messages.push(`اتضاف ميعاد ${TT.DAY_NAMES[day]} ${TT.toHHMM(startMin)}`);
    } else if (/بالفعل/.test(String(slot.error))) {
      out.summary.slotsSkipped++;
      entry.status = entry.status === 'created' ? 'created' : 'skip';
      entry.messages.push('الميعاد موجود بالفعل — اتخطى.');
    } else {
      entry.status = 'error';
      out.summary.errors++;
      entry.messages.push(slot.error || 'تعذّر إضافة الميعاد.');
    }
    out.rows.push(entry);
  }

  audit.log(db, actor, 'timetable.import',
    `${fileName || 'ملف'} — ${out.summary.slotsCreated} ميعاد، ${out.summary.coursesCreated} مادة جديدة، ${out.summary.errors} خطأ`);
  return out;
}

/** من بافر ملف (CSV/Excel) أو نص ملصوق */
function importFile(buffer, filename, actor, opts = {}) {
  const table = readTable(buffer, filename || 'timetable.csv');
  return importTimetable(table, actor, { ...opts, fileName: filename || 'لصق مباشر' });
}

module.exports = { ALIASES, columnKey, headerRow, detectHeader, parseDay, parseTime, findFaculty, importTimetable, importFile };
