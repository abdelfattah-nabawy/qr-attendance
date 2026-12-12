'use strict';
/* خطابات الإنذار وكشف المحرومين: الهيدر بالشعارات، بيانات الطالب، والسلوك لو الشعار مش موجود. */
const fs = require('fs');
const path = require('path');
const PDF = require('../src/pdf');

const LOGO_DIR = path.join(__dirname, '..', 'public', 'letters');
let pass = 0;
const ok = (cond, label) => {
  if (!cond) { console.error('❌ ' + label); process.exitCode = 1; return; }
  pass += 1;
  console.log('  ✓ ' + label);
};

const student = { id: '20231234', name: 'منى عبد الرحمن محمد', group_name: 'الفرقة الثانية — أ', level: 2 };
const letter = () => PDF.warningLetter({
  student, letterNo: '2026-0007', kind: 'warn', guardian: 'عبد الرحمن محمد',
  details: { course: 'تمريض باطني جراحي', absences: 6, counted: 40, pct: 15 }
});
const imageCount = (buf) => (buf.toString('latin1').match(/\/Subtype\s*\/Image/g) || []).length;

(async () => {
  /* ١) الخطاب بيطلع PDF سليم */
  const withLogos = await letter();
  ok(withLogos.slice(0, 5).toString() === '%PDF-', 'الخطاب بيتولّد كـ PDF');
  ok(withLogos.length > 50000, 'الخطاب فيه محتوى حقيقي (مش صفحة فاضية)');

  /* ٢) الهيدر فيه الشعارين */
  ok(imageCount(withLogos) >= 2, 'الهيدر فيه شعارين (جامعة + كلية)');

  /* ٣) لو الشعار مش موجود، الخطاب يطلع عادي من غيره */
  const hidden = [];
  const logoFiles = fs.existsSync(LOGO_DIR) ? fs.readdirSync(LOGO_DIR) : [];
  for (const name of logoFiles) {
    if (!/\.(png|jpg)$/i.test(name)) continue;
    const from = path.join(LOGO_DIR, name);
    const to = from + '.hidden';
    fs.renameSync(from, to);
    hidden.push([from, to]);
  }
  try {
    delete require.cache[require.resolve('../src/pdf')];
    const fresh = require('../src/pdf');
    const noLogo = await fresh.warningLetter({
      student, letterNo: '2026-0008', kind: 'deprive', guardian: null, details: null
    });
    ok(noLogo.slice(0, 5).toString() === '%PDF-', 'من غير ملفات شعار: الخطاب بيتولّد برضه');
    /* النسخة المضمّنة بتشتغل بدل الملفات الناقصة، فالخطاب مابيفقدش الهيدر */
    ok(imageCount(noLogo) >= 2, 'من غير ملفات شعار: الشعارين بيتحطوا من النسخة المضمّنة');
  } finally {
    hidden.forEach(([from, to]) => fs.renameSync(to, from));
  }

  /* ٤) كشف المحرومين بيستخدم نفس الهيدر */
  const sheet = await PDF.deprivedSheet({
    lecture: { code: 'NUR201', name: 'تمريض باطني جراحي', level: 2, lecturer: 'د. هدى سمير' },
    report: {
      thresholds: { warn1: 10, warn2: 15, deprive: 25 },
      students: [{
        id: '20231234', name: 'منى عبد الرحمن محمد', group_name: 'الفرقة الثانية — أ',
        status: 'deprived', absencePct: 31, rawAbsencePct: 31, counted: 40, absent: 12, absenceDates: []
      }]
    },
    owner: 'د. هدى سمير'
  });
  ok(sheet.slice(0, 5).toString() === '%PDF-', 'كشف المحرومين بيتولّد كـ PDF');
  ok(imageCount(sheet) >= 2, 'كشف المحرومين فيه نفس شعارات الهيدر');

  console.log(`\n✅  نجح ${pass} · فشل ${process.exitCode ? 1 : 0}`);
})().catch((e) => { console.error('❌ ', e && e.message); process.exit(1); });
