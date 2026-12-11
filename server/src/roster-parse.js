'use strict';
/**
 * قراءة كشوف الكلية: CSV / Excel / لصق مباشر من بوابة الجامعة.
 *
 * البوابة بتصدّر الكشف بالشكل ده:
 *   كام سطر عنوان (اسم التقرير، البرنامج، الفصل، «المقبول تسجيلهم»، «المجموعة 1 - محاضرة ...»)
 *   سطر عناوين عربي:
 *     م | كود الطالب | اسم الطالب | المستوى | برنامج الطالب | حالة القيد للفصل | أخر حالة قيد | الرقم القومى | رقم المحمول | ملاحظات
 *   صفوف كل خانة فيها متلفلفة بمسافات غير قابلة للكسر (NBSP).
 *
 * القواعد اللي بنمشي عليها:
 *   - سطر العناوين بيتلاقى في أول ١٠ سطور، عربي أو إنجليزي، بأي ترتيب. الأعمدة الغريبة بتتجاهل.
 *   - لو اللصق مفيهوش عناوين خالص: بنستنتج الأعمدة من شكل البيانات
 *     (عمود ٨ أرقام = الرقم الجامعي، عمود ١٤ رقم = الرقم القومي، أطول نص عربي = الاسم).
 *   - كل خانة بتتنضّف من NBSP والمسافات والعلامات الخفية. الفواصل المقبولة: تاب، |، فاصلة، فاصلة منقوطة.
 *   - الصف اللي مالوش رقم جامعي هو الوحيد اللي بيترفض. الاسم القصير بيتستورد وبيتعلم للمراجعة.
 *
 * الموديول ده مالوش أي اعتماد على قاعدة البيانات ولا Express، عشان الاختبارات تشتغل لوحدها.
 */

/* ---------- تنظيف الخانات ---------- */
// NBSP + مسافات رقيقة + علامات اتجاه + BOM + فواصل أسطر غريبة
const INVISIBLE = /[\u00a0\u1680\u2000-\u200a\u200b\u200e\u200f\u2028\u2029\u202f\u205f\u2066-\u2069\ufeff]/g;

function cleanCell(v) {
  if (v == null) return '';
  return String(v).replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
}

function digitsOnly(v) {
  return String(v == null ? '' : v).replace(/[^\d]/g, '');
}

/** الشكل القياسي للرقم القومي: زي ما هو في الكشف (بدون مسافات، حروف كبيرة) — ممكن يحتوي حروف زي P08544745 */
function nidCanonical(raw) {
  return cleanCell(raw).replace(/\s+/g, '').replace(/[\u200c-\u200f]/g, '').toUpperCase().slice(0, 20);
}

function normalizeNationalId(raw) {
  const value = nidCanonical(raw);
  const digits = digitsOnly(value);
  return { ok: value.length > 0, value: value || null, length: digits.length, standard: digits.length === 14 };
}

/* ---------- العناوين ---------- */
const HEADER_ALIASES = {
  academic: [
    'كود الطالب', 'الكود', 'كود', 'الرقم الجامعي', 'الرقم الجامعى', 'رقم الطالب', 'رقم الجلوس',
    'academic_number', 'academic number', 'academic id', 'academic', 'student_id', 'student id',
    'student code', 'student number', 'code', 'id'
  ],
  name: [
    'اسم الطالب', 'الاسم', 'اسم', 'الاسم بالكامل', 'اسم الطالب بالكامل', 'الطالب',
    'name', 'student name', 'full name', 'fullname', 'student'
  ],
  national: [
    'الرقم القومى', 'الرقم القومي', 'رقم قومى', 'رقم قومي', 'القومى', 'القومي',
    'national_id', 'national id', 'national id number', 'national', 'nid'
  ],
  mobile: [
    'رقم المحمول', 'المحمول', 'رقم الموبايل', 'الموبايل', 'موبايل', 'الهاتف', 'رقم الهاتف',
    'التليفون', 'رقم التليفون', 'تليفون',
    'mobile', 'mobile_number', 'mobile number', 'phone', 'phone_number', 'phone number',
    'tel', 'telephone', 'cell'
  ],
  email: [
    'البريد الالكتروني', 'البريد الإلكتروني', 'البريد', 'بريد', 'ايميل', 'إيميل', 'الايميل', 'الإيميل',
    'email', 'e-mail', 'mail', 'email address', 'student email'
  ],
  level: ['المستوى', 'المستوي', 'الفرقة', 'فرقة', 'الصف', 'level', 'year', 'grade', 'class'],
  group: ['المجموعة', 'المجموعه', 'مجموعة', 'شعبة', 'group', 'group_name', 'group name', 'section']
};

const HEADER_KEYS = Object.keys(HEADER_ALIASES);

function normalizeHeader(v) {
  return cleanCell(v)
    .toLowerCase()
    .replace(/[\u0640]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NORMALIZED_ALIASES = HEADER_KEYS.reduce((acc, key) => {
  acc[key] = HEADER_ALIASES[key].map(normalizeHeader).filter(Boolean);
  return acc;
}, {});

/**
 * مفتاح العمود اللي الخانة دي بتدل عليه، أو null.
 * مطابقة تامة الأول، وبعدها مطابقة جزئية محافظة: الخانة تبدأ بكلمة العمود ومالهاش أرقام ولا نقطتين
 * (زي «الرقم القومى للطالب» أو «اسم الطالب رباعي»)، عشان أسماء طلاب زي «ياسمين» ما تتاخدش كلمة «اسم».
 */
function headerMatch(cell) {
  const h = normalizeHeader(cell);
  if (!h || h.length < 3) return null;
  for (const key of HEADER_KEYS) {
    if (NORMALIZED_ALIASES[key].some((a) => a === h)) return { key, exact: true };
  }
  if (h.length > 40 || /[\d:،؛]/.test(h)) return null;
  let best = null;
  for (const key of HEADER_KEYS) {
    for (const a of NORMALIZED_ALIASES[key]) {
      if (a.length < 4 || !h.startsWith(a)) continue;
      if (h.slice(a.length).trim().split(' ').length > 3) continue;
      if (!best || a.length > best.aliasLength) best = { key, exact: false, aliasLength: a.length };
    }
  }
  return best;
}

function headerKey(cell) {
  const m = headerMatch(cell);
  return m ? m.key : null;
}

/** أعمدة سطر واحد: { name: 2, academic: 1, ... } + عدد المطابقات التامة */
function rowColumns(row) {
  const cols = {};
  let exact = 0;
  (Array.isArray(row) ? row : []).forEach((cell, i) => {
    const m = headerMatch(cell);
    if (!m) return;
    if (m.exact) exact++;
    if (cols[m.key] === undefined) cols[m.key] = i;
  });
  return { cols, exact };
}

/**
 * سطر عناوين حقيقي: عمودين معروفين على الأقل، منهم الاسم أو الرقم الجامعي،
 * ومطابقتين تامتين على الأقل — عشان صفوف الطلاب ما تتاخدش عناوين بالغلط.
 */
function isHeaderColumns(cols, exact) {
  const keys = Object.keys(cols);
  if (keys.length < 2 || exact < 2) return false;
  return cols.name !== undefined || cols.academic !== undefined;
}

function looksLikeHeaderRow(row) {
  const { cols, exact } = rowColumns(row);
  return isHeaderColumns(cols, exact);
}

/** بيدوّر على سطر العناوين في أول maxLines سطر */
function scanHeader(table, maxLines = 10) {
  let best = null;
  const limit = Math.min(table.length, maxLines);
  for (let i = 0; i < limit; i++) {
    const { cols, exact } = rowColumns(table[i]);
    if (!isHeaderColumns(cols, exact)) continue;
    const score = Object.keys(cols).length
      + (cols.academic !== undefined ? 2 : 0)
      + (cols.name !== undefined ? 2 : 0);
    if (!best || score > best.score) best = { index: i, cols, score };
  }
  return best;
}

/* ---------- استنتاج الأعمدة من غير عناوين ---------- */
const LEVEL_WORDS = /(الاول|الثاني|الثالث|الرابع|الخامس|السادس|مستوي|فرقه|مجموعه|level|year|grade|group|section)/;

function columnStats(table, start, taken) {
  const sample = table.slice(start, start + 300)
    .filter((r) => Array.isArray(r) && r.some((c) => cleanCell(c) !== ''));
  const width = sample.reduce((m, r) => Math.max(m, r.length), 0);
  const cols = [];
  for (let j = 0; j < width; j++) {
    const st = { index: j, filled: 0, digitLengths: {}, arabic: 0, arabicChars: 0, levelish: 0 };
    if (taken.has(j)) { cols.push(st); continue; }
    sample.forEach((r) => {
      const v = cleanCell(r[j]);
      if (!v) return;
      st.filled++;
      const digits = v.replace(/[^\d]/g, '');
      if (digits && digits.length === v.replace(/\s/g, '').length) {
        st.digitLengths[digits.length] = (st.digitLengths[digits.length] || 0) + 1;
      }
      if (/[\u0600-\u06ff]/.test(v)) {
        st.arabic++;
        st.arabicChars += v.length;
        if (LEVEL_WORDS.test(normalizeHeader(v))) st.levelish++;
      }
    });
    st.avgArabic = st.arabic ? st.arabicChars / st.arabic : 0;
    cols.push(st);
  }
  return cols;
}

function digitsBetween(st, from, to) {
  let n = 0;
  Object.keys(st.digitLengths).forEach((len) => {
    const L = Number(len);
    if (L >= from && L <= to) n += st.digitLengths[len];
  });
  return n;
}

function bestColumn(cols, taken, score) {
  let best = null;
  let bestScore = 0;
  cols.forEach((c) => {
    if (taken.has(c.index)) return;
    const s = score(c);
    if (s > bestScore) { bestScore = s; best = c; }
  });
  return best;
}

/**
 * استنتاج الأعمدة من شكل البيانات (لصق مفيهوش عناوين).
 * بيرجع { academic, name, national, mobile, group } — أي عمود مش متأكد منه بيكون null.
 */
function detectPositional(table, start = 0, taken = new Set(), roles = null) {
  const cols = columnStats(table, start, taken);
  const map = { academic: null, name: null, national: null, mobile: null, group: null };
  const used = new Set(taken);
  // لما نكون بنكمل عمود ناقص في كشف عنده عناوين، بنسأل عن الأدوار الناقصة بس
  const want = (key) => !roles || roles.indexOf(key) !== -1;

  // الرقم القومي: عمود أغلب قيمه ١٤ رقم
  const national = want('national') ? bestColumn(cols, used, (c) => digitsBetween(c, 14, 14)) : null;
  if (national && digitsBetween(national, 14, 14) >= Math.max(1, Math.ceil(national.filled * 0.3))) {
    map.national = national.index;
    used.add(national.index);
  }

  // الرقم الجامعي: عمود أغلب قيمه ٤–٩ أرقام (٨ عندنا)، ومعاه وزنة أقل للـ ١٠ أرقام
  const academic = want('academic')
    ? bestColumn(cols, used, (c) => digitsBetween(c, 4, 9) * 2 + digitsBetween(c, 10, 10))
    : null;
  if (academic && digitsBetween(academic, 4, 10) >= Math.max(1, Math.ceil(academic.filled * 0.5))) {
    map.academic = academic.index;
    used.add(academic.index);
  }

  // المحمول: عمود ١٠–١٣ رقم
  const mobile = want('mobile') ? bestColumn(cols, used, (c) => digitsBetween(c, 10, 13)) : null;
  if (mobile && digitsBetween(mobile, 10, 13) >= Math.max(1, Math.ceil(mobile.filled * 0.3))) {
    map.mobile = mobile.index;
    used.add(mobile.index);
  }

  // الاسم: أطول نص عربي
  const name = want('name')
    ? bestColumn(cols, used, (c) => (c.arabic ? c.arabic * 2 + Math.round(c.avgArabic) : 0))
    : null;
  if (name) { map.name = name.index; used.add(name.index); }

  // الفرقة/المجموعة: أول عمود نصه قصير وفيه كلمة مستوى/فرقة/مجموعة
  const group = want('group')
    ? bestColumn(cols, used, (c) => c.levelish * 3 + (c.arabic && c.avgArabic <= 30 ? 1 : 0))
    : null;
  if (group && (group.levelish > 0 || group.arabic > 0)) map.group = group.index;

  return map;
}

/* ---------- قراءة النص ---------- */
const SEPARATORS = ['\t', '|', ',', ';'];

function countOutsideQuotes(line, delimiter) {
  let n = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === delimiter) n++;
  }
  return n;
}

/** الفاصل الغالب في أول سطور الملف (تاب / | / , / ;) */
function detectDelimiter(text) {
  const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n')
    .split('\n').filter((l) => l.trim() !== '').slice(0, 12);
  let best = ',';
  let bestScore = 0;
  SEPARATORS.forEach((d) => {
    const counts = lines.map((l) => countOutsideQuotes(l, d)).filter((n) => n > 0);
    if (!counts.length) return;
    const freq = {};
    counts.forEach((n) => { freq[n] = (freq[n] || 0) + 1; });
    let mode = 0;
    let modeCount = 0;
    Object.keys(freq).forEach((k) => {
      const n = Number(k);
      if (freq[k] > modeCount || (freq[k] === modeCount && n > mode)) { mode = n; modeCount = freq[k]; }
    });
    // الاتساق (عدد السطور اللي بنفس عدد الأعمدة) × عدد الأعمدة
    const score = modeCount * mode;
    if (score > bestScore) { bestScore = score; best = d; }
  });
  return best;
}

function parseDelimited(text, delimiter) {
  const clean = String(text == null ? '' : text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && !cell.trim()) { quoted = true; cell = ''; continue; }
    if (ch === delimiter) { row.push(cell); cell = ''; continue; }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map(cleanCell));
}

/** CSV/نص ملصوق — الفاصل بيتحدد لوحده */
function parseCsv(text) {
  return parseDelimited(text, detectDelimiter(text));
}

/** جدول من ملف (xlsx/xls) أو من نص */
function readTable(buffer, filename) {
  const name = String(filename || '').toLowerCase();
  if (/\.(xlsx|xls|xlsm)$/.test(name)) {
    const XLSX = require('xlsx');
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    if (!sheet) return [];
    return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' })
      .map((r) => r.map((c) => cleanCell(c)));
  }
  return parseCsv(buffer.toString('utf8'));
}

/* ---------- تحويل الجدول لصفوف طلاب ---------- */
function cellAt(row, index) {
  if (index === undefined || index === null) return '';
  return cleanCell((Array.isArray(row) ? row[index] : ''));
}

function validAcademic(value) {
  const d = digitsOnly(cleanCell(value));
  return d.length >= 4 && d.length <= 14;
}

/**
 * يحوّل الجدول إلى صفوف مفهومة.
 * - rows: الصفوف اللي هتستورد
 * - errors: الصفوف اللي مينفعش تتستورد خالص (مالهاش رقم جامعي)
 * - duplicates: رقم جامعي مكرر داخل نفس الملف
 * - review: صفوف اتستوردت بس محتاجة مراجعة (اسم قصير/فاضي، رقم قومي ناقص)
 */
function extractRoster(table) {
  const out = {
    rows: [], errors: [], duplicates: [], review: [],
    nonStandard: 0, emptyId: 0, usedHeader: false, headerRow: null, skippedLines: 0, columns: null
  };
  if (!Array.isArray(table) || !table.length) {
    out.errors.push({ row: 0, message: 'الملف فاضي.' });
    return out;
  }

  const header = scanHeader(table);
  let map;
  let start;
  if (header) {
    out.usedHeader = true;
    out.headerRow = header.index + 1;
    map = {
      name: header.cols.name, academic: header.cols.academic, national: header.cols.national,
      mobile: header.cols.mobile, group: header.cols.group, level: header.cols.level,
      email: header.cols.email
    };
    start = header.index + 1;
    // الفرقة/المستوى: لو مفيش عمود «المجموعة» بنستخدم عمود «المستوى»
    if (map.group === undefined || map.group === null) map.group = map.level;
    // عمود ناقص في العناوين؟ بنكمل من شكل البيانات — للأدوار الناقصة بس
    const taken = new Set(Object.values(map).filter((v) => v !== undefined && v !== null));
    const missing = ['name', 'academic', 'national', 'mobile'].filter((key) => map[key] === undefined || map[key] === null);
    if (missing.length) {
      const guess = detectPositional(table, start, taken, missing);
      missing.forEach((key) => {
        if (guess[key] !== null && guess[key] !== undefined && !taken.has(guess[key])) {
          map[key] = guess[key];
          taken.add(guess[key]);
        }
      });
    }
  } else {
    map = detectPositional(table, 0, new Set());
    start = 0;
    if (map.academic === null || map.academic === undefined) {
      out.errors.push({ row: 0, message: 'مش لاقي عمود الرقم الجامعي في الكشف — ضيف سطر عناوين فيه «كود الطالب» أو «الرقم الجامعي».' });
      return out;
    }
    // تجاهل سطور العنوان اللي فوق الجدول لما اللصق مالوش عناوين
    while (start < table.length && !validAcademic(cellAt(table[start], map.academic))) {
      if ((table[start] || []).some((c) => cleanCell(c) !== '')) out.skippedLines++;
      start++;
    }
    if (start >= table.length) {
      out.errors.push({ row: 0, message: 'مفيش صف فيه رقم جامعي — اتأكد إن اللصق فيه عمود كود الطالب.' });
      return out;
    }
  }
  out.columns = map;

  const byAcademic = new Map();

  for (let i = start; i < table.length; i++) {
    const raw = Array.isArray(table[i]) ? table[i] : [];
    const rowNo = i + 1;
    const cells = raw.map(cleanCell);
    if (!cells.some((c) => c !== '')) continue;

    // سطر عناوين مكرر (كشوف بتتطبع على أكتر من صفحة)
    if (looksLikeHeaderRow(raw)) { out.skippedLines++; continue; }

    const academic = digitsOnly(cellAt(raw, map.academic)).slice(0, 14);
    if (!/^\d{4,14}$/.test(academic)) {
      const empty = cellAt(raw, map.academic) === '';
      out.errors.push({
        row: rowNo,
        message: empty ? 'مفيش رقم جامعي (كود الطالب) في الصف.' : 'الرقم الجامعي غير صحيح — أرقام بس من ٤ لـ ١٤.',
        raw: cells.filter((c) => c !== '').join(' | ').slice(0, 200)
      });
      continue;
    }

    const group = (cellAt(raw, map.group) || cellAt(raw, map.level)).slice(0, 60) || null;
    const emailRaw = cellAt(raw, map.email).toLowerCase().slice(0, 120);
    const emailOk = emailRaw && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(emailRaw);
    const mobile = digitsOnly(cellAt(raw, map.mobile)).slice(0, 15) || null;
    const nid = normalizeNationalId(cellAt(raw, map.national));

    let name = cellAt(raw, map.name).slice(0, 80);
    if (!name) {
      name = 'طالب ' + academic;
      out.review.push({ row: rowNo, message: 'الاسم فاضي في الكشف — اتسجل مؤقتًا «' + name + '» لحد ما يتعدّل.', raw: academic });
    } else if (name.length < 5) {
      out.review.push({ row: rowNo, message: 'الاسم قصير في الكشف (' + name.length + ' حروف) — اتستورد وبيلزم مراجعة.', raw: name + ' — ' + academic });
    }

    if (!nid.ok) {
      out.emptyId++;
      out.review.push({ row: rowNo, message: 'الرقم القومي فاضي في الكشف — الحساب هيتعمل بدون دخول لحد ما تكتبه.', raw: name + ' — ' + academic });
    } else if (!nid.standard) {
      out.nonStandard++;
    }

    if (emailRaw && !emailOk) {
      out.review.push({ row: rowNo, message: 'البريد الإلكتروني غير صحيح («' + emailRaw.slice(0, 40) + '») — اتستورد بدون بريد.', raw: academic });
    }

    const row = {
      row: rowNo, name, group, academic, mobile,
      email: emailOk ? emailRaw : null,
      nationalId: nid.value, nationalIdLength: nid.length
    };

    const kept = byAcademic.get(academic);
    if (kept) {
      // نفس الرقم الجامعي مرتين: ندمج بدل ما نعمل حسابين — ونفضّل الصف اللي فيه رقم قومي
      out.duplicates.push({ row: rowNo, message: `الرقم الجامعي مكرر في الملف (السطر ${kept.row}) — تم الدمج.`, raw: name });
      if (!kept.nationalId && row.nationalId) {
        kept.nationalId = row.nationalId;
        kept.nationalIdLength = row.nationalIdLength;
      }
      if (row.mobile && !kept.mobile) kept.mobile = row.mobile;
      if (row.email && !kept.email) kept.email = row.email;
      if (row.group && !kept.group) kept.group = row.group;
      continue;
    }
    byAcademic.set(academic, row);
    out.rows.push(row);
  }
  return out;
}

module.exports = {
  cleanCell, digitsOnly, nidCanonical, normalizeNationalId,
  normalizeHeader, headerKey, headerMatch, rowColumns, scanHeader, detectPositional,
  detectDelimiter, parseDelimited, parseCsv, readTable, extractRoster
};
