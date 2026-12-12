'use strict';
/**
 * تصدير PDF عربي رسمي — كشف حضور جلسة، وكشف حضور مادة.
 *
 * كل حاجة محلية: pdf-lib + fontkit + خط Amiri مضمّن في المشروع.
 * مفيش أي خدمة خارجية، ومفيش متصفح.
 *
 * العربي: fontkit بيرتّب الحروف (تشكيل) ويعكس الاتجاه (bidi) جوه `layout`،
 * فبنمرّر النص منطقيًا زي ما هو (مش معكوس) وبنسنده لليمين.
 * (التحقق: مقارنة الصفحة المطبوعة بـ HarfBuzz/FriBidi — الحروف موصولة والكلام من اليمين.)
 *
 * الخط: Amiri (SIL Open Font License 1.1) — ملف الرخصة في assets/fonts/OFL.txt.
 */
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('fontkit');
const config = require('./config');
const EMBEDDED = require('./letter-assets');

const A4 = [595.28, 841.89];
const MARGIN = 42;
const CONTENT_W = A4[0] - MARGIN * 2;

const INK = rgb(0.07, 0.09, 0.13);
const MUTED = rgb(0.42, 0.46, 0.52);
const LINE = rgb(0.82, 0.85, 0.88);
const HEAD_BG = rgb(0.94, 0.96, 0.97);
const ACCENT = rgb(0.05, 0.42, 0.38);
const WARN = rgb(0.72, 0.24, 0.13);

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
/* شعارات الخطابات الرسمية: جامعة المنوفية على اليمين، كلية التمريض على الشمال.
   الملفات دي بتتغيّر من غير كود — لو ملف مش موجود، الهيدر بيترسم من غيره. */
const LOGO_DIR = path.join(__dirname, '..', 'public', 'letters');
/* بندوّر على PNG أو JPG — الشعارات الحقيقية وصلت JPG على أبيض */
const LOGO_FILES = {
  university: ['university.jpg', 'university.png'],
  college: ['college.jpg', 'college.png']
};
/** أبعاد صورة JPEG من الهيدر مباشرة (pdf-lib ما بيديش width/height لصور JPG) */
function jpegSize(bytes) {
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) { i += 1; continue; }
    const marker = bytes[i + 1];
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + len;
  }
  return null;
}

const logoCache = new Map();
function logoBytes(which) {
  if (logoCache.has(which)) return logoCache.get(which);
  const names = LOGO_FILES[which] || [];
  let bytes = null;
  for (const name of names) {
    try {
      const full = path.join(LOGO_DIR, name);
      if (fs.existsSync(full)) { bytes = fs.readFileSync(full); break; }
    } catch (e) { /* جرّب اللي بعده */ }
  }
  /* ملف مش موجود → النسخة المضمّنة (نفس الشعار) بدل ما الهيدر يطلع من غير شعار */
  if (!bytes && EMBEDDED[which]) bytes = Buffer.from(EMBEDDED[which], 'base64');
  logoCache.set(which, bytes);
  return bytes;
}
let fontBytes = null;
function fontFiles() {
  if (!fontBytes) {
    fontBytes = {
      regular: fs.readFileSync(path.join(FONT_DIR, 'Amiri-Regular.ttf')),
      bold: fs.readFileSync(path.join(FONT_DIR, 'Amiri-Bold.ttf'))
    };
    /* خط العناوين: Cairo Bold (sans عربي تقيل) — لو الملف مش موجود بنرجع لـ Amiri Bold */
    try {
      const heading = path.join(FONT_DIR, 'Cairo-Bold.ttf');
      if (fs.existsSync(heading)) fontBytes.heading = fs.readFileSync(heading);
      else if (EMBEDDED.headingFont) fontBytes.heading = Buffer.from(EMBEDDED.headingFont, 'base64');
    } catch (e) { /* اختياري */ }
  }
  return fontBytes;
}

/* ---------- تنسيق التواريخ ----------
   التاريخ والوقت بيتكتبوا أرقام لوحدهم (11/12/2026 و 23:40) عشان ما يختلطوش بالعربي
   في سطر واحد، وده اللي بيضمن إن الأرقام تطلع بترتيبها الصح على الورق. */
const dateFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: config.tz, day: '2-digit', month: '2-digit', year: 'numeric'
});
const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: config.tz, hour: '2-digit', minute: '2-digit', hour12: false
});
const fmtDate = (iso) => (iso ? dateFmt.format(new Date(iso)) : '—');
const fmtTime = (iso) => (iso ? timeFmt.format(new Date(iso)) : '—');
const shortFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, day: '2-digit', month: '2-digit' });
const fmtShort = (iso) => (iso ? shortFmt.format(new Date(iso)) : '—');
const fmtStamp = () => `${fmtDate(new Date().toISOString())} ${fmtTime(new Date().toISOString())}`;

/* ---------- أدوات الرسم ---------- */
function fit(font, text, size, maxWidth) {
  const s = String(text == null ? '' : text);
  if (font.widthOfTextAtSize(s, size) <= maxWidth) return s;
  let cut = s;
  while (cut.length > 1 && font.widthOfTextAtSize(cut + '…', size) > maxWidth) {
    const sp = cut.lastIndexOf(' ');
    cut = sp > 0 ? cut.slice(0, sp) : cut.slice(0, -1);
  }
  return cut + '…';
}

/**
 * رسم سطر عربي من اليمين للشمال، كلمة كلمة.
 *
 * ليه مش سطر واحد؟ لأن محرّك التشكيل بيرتّب الجملة كلها بصريًا، وبيعكس
 * الأرقام اللي جوه جملة عربية (مثال: «11 ديسمبر 2026» بتطلع «6202»).
 * لما نرسم كل كلمة لوحدها بالترتيب من اليمين، الأرقام بتفضل بترتيبها
 * والكلام العربي بيتشكّل عادي.
 */
function drawText(page, font, text, opts) {
  const { x = 0, y = 0, size = 11, color = INK, width = 0, align = 'right' } = opts;
  const space = font.widthOfTextAtSize(' ', size);
  let words = String(text == null ? '' : text).split(/\s+/).filter(Boolean);
  const measure = (list) => list.reduce((n, w) => n + font.widthOfTextAtSize(w, size), 0) + space * Math.max(0, list.length - 1);

  if (!words.length) return 0;
  if (width) {
    while (words.length > 1 && measure(words) > width) words = words.slice(0, -1);
    if (measure(words) > width) {
      const cut = fit(font, words[0], size, width);
      words = [cut];
    }
  }
  const total = measure(words);
  let cursor = align === 'right' ? x + width : align === 'center' ? x + (width + total) / 2 : x + total;
  words.forEach((word) => {
    const w = font.widthOfTextAtSize(word, size);
    page.drawText(word, { x: cursor - w, y, size, font, color });
    cursor -= w + space;
  });
  return total;
}

class Sheet {
  constructor(doc, fonts, meta) {
    this.doc = doc;
    this.fonts = fonts;
    this.meta = meta;
    this.page = null;
    this.y = 0;
    this.pageNo = 0;
    this.addPage();
  }

  addPage(continuation) {
    this.page = this.doc.addPage(A4);
    this.pageNo++;
    this.y = A4[1] - MARGIN;
    this.header(continuation);
  }

  /** شعار داخل مربع ٥٤×٥٤ — بيرجع false لو الملف مش موجود (ساعتها بنرسم من غيره) */
  drawLogo(which, x, top) {
    const img = this.fonts.logos && this.fonts.logos[which];
    if (!img) return false;
    try {
      const size = (img.width && img.height) ? { width: img.width, height: img.height } : jpegSize(logoBytes(which) || []);
      if (!size || !size.width || !size.height) return false;
      const max = 54;
      const scale = Math.min(max / size.width, max / size.height);
      const w = size.width * scale;
      const h = size.height * scale;
      this.page.drawImage(img, { x: x + (max - w) / 2, y: top - max + (max - h) / 2, width: w, height: h });
      return true;
    } catch (e) {
      return false;
    }
  }

  header(continuation) {
    const { bold, regular } = this.fonts;
    const heading = this.fonts.heading || bold;
    const p = this.page;
    if (this.pageNo === 1) {
      const top = this.y;
      const box = 54;
      const hasRight = this.drawLogo('university', A4[0] - MARGIN - box, top);
      const hasLeft = this.drawLogo('college', MARGIN, top);
      const inset = (hasRight || hasLeft) ? box + 12 : 0;
      const cx = MARGIN + inset;
      const cw = CONTENT_W - inset * 2;
      /* في الخطابات الرسمية: الجامعة فوق، الكلية تحتها، وبعدهم الوحدة (شئون الطلاب) */
      const org = this.meta.org || 'كلية التمريض';
      const college = this.meta.college || null;
      const unit = this.meta.unit || null;
      let cy = top - 16;
      drawText(p, heading, org, { x: cx, y: cy, width: cw, size: 13, align: 'center' });
      if (college) { cy -= 17; drawText(p, heading, college, { x: cx, y: cy, width: cw, size: 11.5, align: 'center' }); }
      if (unit) { cy -= 15; drawText(p, regular, unit, { x: cx, y: cy, width: cw, size: 10, align: 'center', color: MUTED }); }
      cy -= 15;
      drawText(p, regular, this.meta.subtitle || 'نظام حضور المحاضرات', { x: cx, y: cy, width: cw, size: 8.5, color: MUTED, align: 'center' });
      this.y = Math.min(top - box, cy) - 12;
      p.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: A4[0] - MARGIN, y: this.y }, thickness: 1.2, color: ACCENT });
      p.drawLine({ start: { x: MARGIN, y: this.y - 2.4 }, end: { x: A4[0] - MARGIN, y: this.y - 2.4 }, thickness: 0.5, color: LINE });
      this.y -= 24;
    } else {
      drawText(p, regular, `${this.meta.org || 'كلية التمريض'} — ${this.meta.title || ''} (تابع)`, {
        x: MARGIN, y: this.y - 12, width: CONTENT_W, size: 9, color: MUTED
      });
      this.y -= 22;
      p.drawLine({ start: { x: MARGIN, y: this.y }, end: { x: A4[0] - MARGIN, y: this.y }, thickness: 0.8, color: LINE });
      this.y -= 18;
    }
  }

  title(text, sub) {
    drawText(this.page, this.fonts.heading || this.fonts.bold, text, { x: MARGIN, y: this.y - 22, width: CONTENT_W, size: 18, align: 'center' });
    this.y -= 28;
    if (sub) {
      drawText(this.page, this.fonts.regular, sub, { x: MARGIN, y: this.y - 14, width: CONTENT_W, size: 10, align: 'center', color: MUTED });
      this.y -= 20;
    }
    this.y -= 6;
  }

  /** صفوف «عنوان: قيمة» في عمودين أو تلاتة */
  fields(items, cols = 2) {
    const gap = 14;
    const colW = (CONTENT_W - gap * (cols - 1)) / cols;
    const rowH = 19;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      row.forEach(([label, value], j) => {
        const x = A4[0] - MARGIN - colW - j * (colW + gap);
        drawText(this.page, this.fonts.regular, label + ':', { x, y: this.y - rowH, width: colW, size: 9, color: MUTED });
        drawText(this.page, this.fonts.bold, value == null || value === '' ? '—' : value, { x, y: this.y - rowH - 10, width: colW, size: 11 });
      });
      this.y -= rowH + 10;
    }
    this.y -= 26;
  }

  /** جدول بيانات مرسوم بإطار: خانة العنوان مظللة وخانة القيمة بيضاء (بيانات الطالب في الخطاب) */
  dataTable(items, cols = 2) {
    const gap = 8;
    const colW = (CONTENT_W - gap * (cols - 1)) / cols;
    const rowH = 30;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      if (this.y - rowH < MARGIN + 40) this.addPage(true);
      row.forEach(([label, value], j) => {
        const x = A4[0] - MARGIN - colW - j * (colW + gap);
        this.page.drawRectangle({ x, y: this.y - rowH, width: colW, height: rowH, borderColor: LINE, borderWidth: 0.7 });
        this.page.drawRectangle({
          x: x + colW - 78, y: this.y - rowH, width: 78, height: rowH, color: HEAD_BG, borderColor: LINE, borderWidth: 0.7
        });
        drawText(this.page, this.fonts.regular, label, { x: x + colW - 82, y: this.y - rowH + 11, width: 74, size: 8.5, color: MUTED });
        drawText(this.page, this.fonts.bold, value == null || value === '' ? '—' : String(value), {
          x: x + 6, y: this.y - rowH + 10, width: colW - 92, size: 10.5
        });
      });
      this.y -= rowH + gap;
    }
    this.y -= 14;
  }

  stats(cells) {
    const gap = 10;
    const w = (CONTENT_W - gap * (cells.length - 1)) / cells.length;
    const h = 44;
    cells.forEach(([label, value], i) => {
      const x = A4[0] - MARGIN - w - i * (w + gap);
      this.page.drawRectangle({ x, y: this.y - h, width: w, height: h, color: HEAD_BG, borderColor: LINE, borderWidth: 0.7 });
      drawText(this.page, this.fonts.regular, label, { x: x + 8, y: this.y - 16, width: w - 16, size: 8.5, color: MUTED, align: 'center' });
      drawText(this.page, this.fonts.bold, String(value), { x: x + 8, y: this.y - 34, width: w - 16, size: 15, align: 'center' });
    });
    this.y -= h + 14;
  }

  /**
   * جدول من اليمين للشمال.
   * columns: [{ label, width, align }]
   */
  table(columns, rows, { rowH = 20, emptyText = 'لا يوجد بيانات.' } = {}) {
    const total = columns.reduce((n, c) => n + c.width, 0);
    const scale = total > CONTENT_W ? CONTENT_W / total : 1;
    const widths = columns.map((c) => c.width * scale);
    const xs = [];
    let right = A4[0] - MARGIN;
    widths.forEach((w) => { xs.push(right - w); right -= w; });

    const drawHead = () => {
      this.page.drawRectangle({
        x: MARGIN, y: this.y - 22, width: CONTENT_W, height: 22, color: HEAD_BG, borderColor: LINE, borderWidth: 0.7
      });
      columns.forEach((c, i) => drawText(this.page, this.fonts.bold, c.label, {
        x: xs[i] + 5, y: this.y - 15, width: widths[i] - 10, size: 9, align: c.align || 'right'
      }));
      this.y -= 22;
    };

    const ensure = (need) => {
      if (this.y - need > MARGIN + 46) return;
      this.addPage(true);
      drawHead();
    };

    drawHead();
    if (!rows.length) {
      drawText(this.page, this.fonts.regular, emptyText, { x: MARGIN, y: this.y - 16, width: CONTENT_W, size: 10, color: MUTED, align: 'center' });
      this.y -= 24;
      return;
    }
    rows.forEach((row, idx) => {
      ensure(rowH);
      if (idx % 2 === 1) {
        this.page.drawRectangle({ x: MARGIN, y: this.y - rowH, width: CONTENT_W, height: rowH, color: rgb(0.985, 0.99, 0.995) });
      }
      row.forEach((cell, i) => {
        const col = columns[i];
        const color = cell && cell.warn ? WARN : INK;
        const text = cell && cell.text !== undefined ? cell.text : cell;
        drawText(this.page, this.fonts.regular, text, {
          x: xs[i] + 5, y: this.y - rowH + 6, width: widths[i] - 10, size: 9.5, align: col.align || 'right', color
        });
      });
      this.page.drawLine({
        start: { x: MARGIN, y: this.y - rowH }, end: { x: A4[0] - MARGIN, y: this.y - rowH }, thickness: 0.5, color: LINE
      });
      this.y -= rowH;
    });
    this.y -= 10;
  }

  signatures(labels) {
    const need = 70;
    if (this.y - need < MARGIN + 40) this.addPage(true);
    this.y -= 26;
    const gap = 18;
    const w = (CONTENT_W - gap * (labels.length - 1)) / labels.length;
    labels.forEach((label, i) => {
      const x = A4[0] - MARGIN - w - i * (w + gap);
      this.page.drawLine({ start: { x: x + 6, y: this.y }, end: { x: x + w - 6, y: this.y }, thickness: 0.8, color: LINE });
      drawText(this.page, this.fonts.regular, label, { x, y: this.y - 14, width: w, size: 9.5, align: 'center', color: MUTED });
    });
    this.y -= 34;
  }

  footer() {
    const pages = this.doc.getPages();
    const no = this.meta.letterNo;
    const date = this.meta.date;
    pages.forEach((p, i) => {
      if (no || date) {
        const line = [no ? `رقم الخطاب: ${no}` : null, date ? `التاريخ: ${date}` : null].filter(Boolean).join('  ·  ');
        p.drawLine({ start: { x: MARGIN, y: MARGIN + 4 }, end: { x: A4[0] - MARGIN, y: MARGIN + 4 }, thickness: 0.5, color: LINE });
        drawText(p, this.fonts.regular, line, { x: MARGIN, y: MARGIN - 8, width: CONTENT_W, size: 8.5, color: MUTED, align: 'center' });
      }
      drawText(p, this.fonts.regular, `صفحة ${i + 1} من ${pages.length}`, {
        x: MARGIN, y: MARGIN - 26, width: CONTENT_W / 2, size: 8, color: MUTED, align: 'left'
      });
      drawText(p, this.fonts.regular, `حضور — طُبع في ${fmtStamp()}`, {
        x: MARGIN + CONTENT_W / 2, y: MARGIN - 26, width: CONTENT_W / 2, size: 8, color: MUTED, align: 'right'
      });
    });
  }
}

async function makeDoc(title) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const files = fontFiles();
  const fonts = {
    regular: await doc.embedFont(files.regular, { subset: true }),
    bold: await doc.embedFont(files.bold, { subset: true })
  };
  fonts.heading = files.heading ? await doc.embedFont(files.heading, { subset: true }) : fonts.bold;
  /* الشعارات بتتضمّن مرة واحدة لكل مستند — embedPng/embedJpg بترجّع Promise،
     فبنستناها هنا بدل ما نستناها جوه الرسم. */
  const logos = {};
  for (const which of Object.keys(LOGO_FILES)) {
    const bytes = logoBytes(which);
    if (!bytes) { logos[which] = null; continue; }
    try {
      const isJpg = bytes[0] === 0xff && bytes[1] === 0xd8;
      logos[which] = isJpg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
    } catch (e) { logos[which] = null; }
  }
  fonts.logos = logos;
  doc.setTitle(title);
  doc.setCreator('حضور — نظام حضور المحاضرات');
  doc.setProducer('حضور');
  return { doc, fonts };
}

/* =======================================================================
   كشف حضور جلسة
   ======================================================================= */
async function sessionSheet({ session, lecture, owner, present, absent, outside, totals, roster }) {
  const { doc, fonts } = await makeDoc('كشف حضور محاضرة');
  const sheet = new Sheet(doc, fonts, {
    org: 'كلية التمريض', subtitle: 'حضور — نظام تسجيل حضور المحاضرات', title: 'كشف حضور محاضرة'
  });
  sheet.title('كشف حضور محاضرة',
    lecture ? `${lecture.code} — ${lecture.name}` : session.title);

  sheet.fields([
    ['المادة', lecture ? lecture.name : '—'],
    ['الكود', lecture ? lecture.code : '—'],
    ['عضو هيئة التدريس', owner || session.lecturer_name || '—'],
    ['القاعة', session.hall || '—'],
    ['التاريخ', fmtDate(session.opened_at)],
    ['الوقت', fmtTime(session.opened_at)],
    ['العنوان', session.title || '—'],
    ['حالة الجلسة', session.status === 'open' ? 'مفتوحة' : 'منتهية']
  ], 2);

  sheet.stats([
    ['طلاب الكشف', totals.total],
    ['حاضر', totals.present],
    ['غائب', totals.absent],
    ['نسبة الحضور', totals.pct + '%']
  ]);

  const rows = [];
  let i = 1;
  present.forEach((s) => {
    rows.push([
      { text: String(i++), align: 'center' },
      { text: s.id },
      s.name,
      s.group_name || '—',
      { text: 'حاضر', align: 'center' },
      ''
    ]);
  });
  absent.forEach((s) => {
    rows.push([
      { text: String(i++), align: 'center' },
      { text: s.id },
      s.name,
      s.group_name || '—',
      { text: 'غائب', align: 'center', warn: true },
      ''
    ]);
  });

  sheet.table([
    { label: 'م', width: 28, align: 'center' },
    { label: 'الرقم الجامعي', width: 92, align: 'center' },
    { label: 'اسم الطالب', width: 208 },
    { label: 'المجموعة', width: 68, align: 'center' },
    { label: 'الحالة', width: 56, align: 'center' },
    { label: 'التوقيع', width: 82 }
  ], rows, { emptyText: 'مفيش طلاب في كشف المادة.' });

  if (outside && outside.length) {
    sheet.y -= 4;
    drawText(sheet.page, fonts.bold, `حضور خارج كشف المادة (${outside.length})`, {
      x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 10, color: WARN
    });
    sheet.y -= 20;
    sheet.table([
      { label: 'الرقم الجامعي', width: 100, align: 'center' },
      { label: 'الاسم', width: 260 },
      { label: 'وقت التسجيل', width: 90, align: 'center' }
    ], outside.map((r) => [{ text: r.student_id }, r.name, { text: fmtTime(r.checked_at), align: 'center' }]));
  }

  if (roster && !roster.enrolled) {
    drawText(sheet.page, fonts.regular, 'المادة لسه ملهاش كشف مرفوع، فالقائمة دي كل الطلاب المفعّلين.', {
      x: MARGIN, y: sheet.y - 10, width: CONTENT_W, size: 8.5, color: MUTED
    });
    sheet.y -= 18;
  }

  sheet.signatures(['توقيع عضو هيئة التدريس', 'توقيع شئون الطلاب']);
  sheet.footer();
  return Buffer.from(await doc.save());
}

/* =======================================================================
   كشف حضور مادة (تقرير)
   ======================================================================= */
async function courseSheet({ lecture, report, owner }) {
  const { doc, fonts } = await makeDoc('كشف حضور مادة');
  const sheet = new Sheet(doc, fonts, {
    org: 'كلية التمريض', subtitle: 'حضور — نظام تسجيل حضور المحاضرات', title: 'كشف حضور مادة'
  });
  sheet.title('كشف حضور مادة دراسية', `${lecture.code} — ${lecture.name}`);

  sheet.fields([
    ['المادة', lecture.name],
    ['الكود', lecture.code],
    ['عضو هيئة التدريس', owner || lecture.lecturer || '—'],
    ['عدد المحاضرات المحسوبة', String(report.sessions.closed)],
    ['حد الغياب المسموح', String(report.threshold)],
    ['جلسات مفتوحة (غير محسوبة)', String(report.sessions.open)],
    ['عدد الطلاب', String(report.students.length)],
    ['تاريخ التقرير', fmtDate(new Date().toISOString())]
  ], 2);

  sheet.stats([
    ['متوسط الحضور', report.summary.avgPct + '%'],
    ['حاضرون بانتظام', report.students.filter((s) => !s.atLimit).length],
    ['وصلوا حد الغياب', report.atLimit.length],
    ['أعلى غياب', report.summary.maxAbsent]
  ]);

  const rows = report.students.map((s, i) => [
    { text: String(i + 1), align: 'center' },
    { text: s.id },
    s.name,
    s.group_name || '—',
    { text: String(s.present), align: 'center' },
    { text: String(s.absent), align: 'center', warn: s.atLimit },
    { text: s.pct + '%', align: 'center' },
    { text: s.atLimit ? 'إنذار' : 'منتظم', align: 'center', warn: s.atLimit }
  ]);

  sheet.table([
    { label: 'م', width: 28, align: 'center' },
    { label: 'الرقم الجامعي', width: 90, align: 'center' },
    { label: 'اسم الطالب', width: 180 },
    { label: 'المجموعة', width: 62, align: 'center' },
    { label: 'حضور', width: 46, align: 'center' },
    { label: 'غياب', width: 46, align: 'center' },
    { label: 'النسبة', width: 52, align: 'center' },
    { label: 'الحالة', width: 58, align: 'center' }
  ], rows, { emptyText: 'المادة لسه ملهاش كشف طلاب.' });

  if (report.atLimit.length) {
    sheet.y -= 6;
    drawText(sheet.page, fonts.bold, `الطلاب اللي وصلوا حد الغياب (${report.atLimit.length})`, {
      x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 11, color: WARN
    });
    sheet.y -= 22;
    sheet.table([
      { label: 'الرقم الجامعي', width: 92, align: 'center' },
      { label: 'الاسم', width: 190 },
      { label: 'المجموعة', width: 62, align: 'center' },
      { label: 'عدد الغياب', width: 62, align: 'center' },
      { label: 'تواريخ الغياب', width: 160, align: 'center' }
    ], report.atLimit.map((s) => [
      { text: s.id }, s.name, s.group_name || '—',
      { text: String(s.absent), align: 'center', warn: true },
      { text: s.absenceDates.map(fmtShort).join(' · ') || '—', align: 'center' }
    ]));
  }

  sheet.signatures(['توقيع عضو هيئة التدريس', 'توقيع شئون الطلاب', 'اعتماد العميد']);
  sheet.footer();
  return Buffer.from(await doc.save());
}

/* =======================================================================
   كشف المحرومين لمادة — جاهز للتوقيع
   ======================================================================= */
const STATUS_LABEL = { ok: 'منتظم', warn1: 'إنذار أول', warn2: 'إنذار تاني', deprived: 'محروم', withdrawn: 'منسحب (W)' };
const STATUS_REASON = {
  warn1: 'تجاوز حد الإنذار الأول',
  warn2: 'تجاوز حد الإنذار التاني',
  deprived: 'تجاوز حد الحرمان',
  withdrawn: 'تجاوز حد الحرمان بعذر مقبول (منسحب)'
};

async function deprivedSheet({ lecture, report, owner, kind = null }) {
  const { doc, fonts } = await makeDoc('كشف المحرومين');
  const sheet = new Sheet(doc, fonts, {
    org: 'جامعة المنوفية', college: 'كلية التمريض', unit: 'شئون الطلاب',
    subtitle: 'حضور — نظام تسجيل حضور المحاضرات', title: 'كشف المحرومين',
    date: fmtDate(new Date().toISOString())
  });
  sheet.title('كشف المحرومين والإنذارات', `${lecture.code} — ${lecture.name}`);

  const list = report.students
    .filter((s) => s.status && s.status !== 'ok')
    .sort((a, b) => (b.rawAbsencePct || b.absencePct) - (a.rawAbsencePct || a.absencePct));

  sheet.fields([
    ['المادة', lecture.name],
    ['الكود', lecture.code],
    ['الفرقة', lecture.level ? String(lecture.level) : '—'],
    ['عضو هيئة التدريس', owner || lecture.lecturer || '—'],
    ['نوع المحاضرة', kind || 'كل الأنواع'],
    ['عتبات اللائحة', `${report.thresholds.warn1}% / ${report.thresholds.warn2}% / ${report.thresholds.deprive}%`],
    ['عدد الحالات', String(list.length)],
    ['تاريخ الكشف', fmtDate(new Date().toISOString())]
  ], 2);

  const rows = list.map((s, i) => [
    { text: String(i + 1), align: 'center' },
    { text: s.id },
    s.name,
    { text: String(s.hours ? s.hours.counted : s.counted), align: 'center' },
    { text: String(s.absenceDates.length ? s.hours && s.hours.absentHours != null ? s.hours.absentHours : s.absent : 0), align: 'center', warn: true },
    { text: s.absenceDates.map(fmtShort).join(' · ') || '—' },
    { text: (s.hours && s.hours.absencePct != null ? s.hours.absencePct : s.absencePct) + '%', align: 'center', warn: true },
    { text: STATUS_REASON[s.status] || STATUS_LABEL[s.status] || s.status, warn: s.status === 'deprived' || s.status === 'withdrawn' }
  ]);

  sheet.table([
    { label: 'م', width: 24, align: 'center' },
    { label: 'رقم الجلوس', width: 78, align: 'center' },
    { label: 'اسم الطالب', width: 130 },
    { label: 'الساعات المحسوبة', width: 58, align: 'center' },
    { label: 'ساعات الغياب', width: 52, align: 'center' },
    { label: 'تواريخ الغياب', width: 120 },
    { label: 'النسبة', width: 44, align: 'center' },
    { label: 'السبب', width: 78 }
  ], rows, { emptyText: 'مفيش حالات حرمان أو إنذار في المادة دي.' });

  sheet.y -= 4;
  drawText(sheet.page, fonts.regular,
    'الغياب المعذور بعذر مقبول مش محسوب في النسبة. لو الغياب الأصلي عدّى حد الحرمان والطالب معاه عذر مقبول بتتحول الحالة لمنسحب (W).', {
      x: MARGIN, y: sheet.y - 10, width: CONTENT_W, size: 8.5, color: MUTED
    });
  sheet.y -= 20;

  sheet.signatures(['عضو هيئة التدريس', 'رئيس القسم', 'شئون الطلاب', 'اعتماد العميد']);
  sheet.footer();
  return Buffer.from(await doc.save());
}

/* =======================================================================
   خطاب إنذار للطالب وولي الأمر — مرقّم ومؤرّخ، من غير نسب أو أسماء مواد
   ======================================================================= */
async function warningLetter({ student, letterNo, kind = 'warn', note = null, guardian = null, details = null }) {
  const { doc, fonts } = await makeDoc('خطاب إنذار');
  const today = fmtDate(new Date().toISOString());
  const sheet = new Sheet(doc, fonts, {
    org: 'جامعة المنوفية', college: 'كلية التمريض', unit: 'شئون الطلاب',
    subtitle: 'إدارة شئون الطلاب — نظام حضور المحاضرات', title: 'خطاب إنذار',
    letterNo: String(letterNo), date: today
  });

  const title = kind === 'deprive' ? 'خطاب حرمان من دخول الامتحان' : 'خطاب إنذار بالغياب';
  sheet.title(title);

  const headFields = [
    ['اسم الطالب', student.name],
    ['رقم الجلوس', student.id],
    ['الفرقة', student.group_name || (student.level ? String(student.level) : '—')],
    ['ولي الأمر', guardian || '—']
  ];
  if (details) {
    headFields.push(['المقرر', details.course || '—']);
    headFields.push(['الغياب', details.absences == null ? '—' : `${details.absences} من ${details.counted}`]);
    headFields.push(['نسبة الغياب', details.pct == null ? '—' : `${details.pct}%`]);
  }
  sheet.dataTable(headFields, 2);

  const body = kind === 'deprive'
    ? [
      `تحية طيبة، وبعد،`,
      `بالإشارة إلى لائحة الدراسة والامتحانات، تبيّن أن الطالب/الطالبة المذكور/المذكورة أعلاه تجاوز الحد المسموح به للغياب في أحد المقررات الدراسية،`,
      `وعليه تقرر حرمانه/حرمانها من دخول امتحان المقرر، مع حفظ حقه في التظلم أمام شئون الطلاب خلال المدة المقررة.`,
      `نرجو من ولي الأمر متابعة الأمر مع الكلية في أقرب وقت.`
    ]
    : [
      `تحية طيبة، وبعد،`,
      `بالإشارة إلى لائحة الدراسة والامتحانات، تبيّن أن الطالب/الطالبة المذكور/المذكورة أعلاه اقترب/اقتربت من الحد المسموح به للغياب في أحد المقررات الدراسية.`,
      `نرجو من ولي الأمر متابعة انتظام الطالب/الطالبة في المحاضرات حفاظًا على موقفه الدراسي.`,
      `هذا إنذار رسمي، ويُعد إخطارًا مسبقًا قبل اتخاذ إجراء الحرمان.`
    ];

  sheet.y -= 6;
  body.forEach((line) => {
    if (sheet.y - 30 < MARGIN + 60) sheet.addPage(true);
    drawText(sheet.page, fonts.regular, line, { x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 11 });
    sheet.y -= 22;
  });

  if (note) {
    sheet.y -= 6;
    drawText(sheet.page, fonts.bold, 'ملاحظة:', { x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 10, color: MUTED });
    sheet.y -= 18;
    drawText(sheet.page, fonts.regular, note, { x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 10.5 });
    sheet.y -= 24;
  }

  sheet.y -= 10;
  drawText(sheet.page, fonts.regular, 'وتفضلوا بقبول فائق الاحترام.', { x: MARGIN, y: sheet.y - 12, width: CONTENT_W, size: 11 });
  sheet.y -= 24;
  sheet.signatures(['شئون الطلاب', 'عميد الكلية']);
  sheet.footer();
  return Buffer.from(await doc.save());
}

module.exports = { sessionSheet, courseSheet, deprivedSheet, warningLetter, fmtDate, fmtTime, fmtShort };
