'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبار استيراد كشف بوابة الجامعة (ابن الهيثم).
 *
 * بيعيد بناء شكل التصدير الحقيقي بالحرف:
 *   سطور عنوان (اسم التقرير، البرنامج، الفصل، «المقبول تسجيلهم»، «المجموعة 1 - محاضرة ...»)
 *   سطر عناوين عربي (م | كود الطالب | اسم الطالب | المستوى | برنامج الطالب | حالة القيد للفصل |
 *                     أخر حالة قيد | الرقم القومى | رقم المحمول | ملاحظات)
 *   ~١٠٦٠ صف كل خانة متلفلفة بمسافات غير قابلة للكسر (NBSP)
 *
 * وبيتأكد إن الاستيراد بيقبلهم كلهم، وإن اللصق اللي مالوش عناوين خالص بيتفهم برضه.
 *
 * التشغيل: node test/roster-import.js   (مش محتاج npm install ولا قاعدة بيانات)
 */
const assert = require('assert');
const R = require('../src/roster-parse');

let pass = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { failures.push(name + ' — ' + e.message); console.log('  ✗ ' + name + '  → ' + e.message); }
}

const NBSP = '\u00a0';
const TOTAL = 1060;

const PORTAL_JUNK = [
  'كشف المادة — تمريض باطني (NUR 201)',
  'برنامج التمريض — كلية التمريض — جامعة المنوفية',
  'الفصل الدراسي الأول ٢٠٢٦ / ٢٠٢٧',
  'المقبول تسجيلهم',
  'المجموعة 1 - محاضرة (أ)'
];
const PORTAL_HEADER = [
  'م', 'كود الطالب', 'اسم الطالب', 'المستوى', 'برنامج الطالب',
  'حالة القيد للفصل', 'أخر حالة قيد', 'الرقم القومى', 'رقم المحمول', 'ملاحظات'
];

const FIRST = ['ابراهيم', 'احمد', 'محمد', 'محمود', 'مصطفى', 'سارة', 'مريم', 'هدى', 'نور', 'كريم', 'ياسمين', 'عمر'];
const MID = ['جمال', 'سمير', 'عبد الواحد', 'على', 'محمد', 'محمود', 'سامي', 'فتحي', 'كمال', 'عادل', 'طارق'];
const FAMILY = [
  'صابر عبد الله سلامه', 'عبد الرحمن عبد الستار خليفه', 'محمد عبد الخالق الشرقاوى', 'ابراهيم نصار',
  'صابر الدسوقى جوده', 'صالح على الحادى', 'محمد شحاته قنديل', 'لبيب محمد صبرى شقير', 'ابراهيم السيد منطاش'
];
const nameFor = (i) => FIRST[i % FIRST.length] + ' ' + MID[(i * 3) % MID.length] + ' ' + FAMILY[(i * 7) % FAMILY.length];
const academicFor = (i) => String(82600158 + i);
const nidFor = (i) => String(30000000000000 + i * 7919);
const mobileFor = (i) => (i % 3 === 0 ? '' : String(1000000000 + i * 17));

/** صفوف البوابة: ١٠ أعمدة، الرقم الجامعي ٨ أرقام، القومي ١٤ رقم، المحمول ساعات فاضي */
function portalRows(total = TOTAL) {
  const rows = [];
  for (let i = 0; i < total; i++) {
    rows.push([String(i + 1), academicFor(i), nameFor(i), 'الأول', 'التمريض', 'مقيد', 'مستجد', nidFor(i), mobileFor(i), '']);
  }
  return rows;
}

const pad = (v) => NBSP + ' ' + v + ' ' + NBSP;

function buildPaste(rows, opts) {
  const o = Object.assign({ sep: '\t', header: true, junk: true }, opts || {});
  const lines = [];
  if (o.junk) lines.push.apply(lines, PORTAL_JUNK);
  if (o.header) lines.push(PORTAL_HEADER.map(pad).join(o.sep));
  rows.forEach((r) => lines.push(r.map(pad).join(o.sep)));
  return lines.join('\n');
}

const read = (text, filename = 'paste.csv') => R.readTable(Buffer.from(text, 'utf8'), filename);
const extract = (text, filename) => R.extractRoster(read(text, filename));

console.log('\n• كشف بوابة الجامعة: ' + TOTAL + ' صف');

/* ------------------------------------------------------------------ */
console.log('\n1) اللصق الحقيقي من البوابة (تاب + خانات NBSP + سطور عنوان)');
check('كل الصفوف اتقبلت ومفيش ولا صف مرفوض', () => {
  const ex = extract(buildPaste(portalRows()));
  assert.strictEqual(ex.errors.length, 0, 'مرفوض: ' + JSON.stringify(ex.errors.slice(0, 3)));
  assert.strictEqual(ex.rows.length, TOTAL, 'المقبول: ' + ex.rows.length);
});
check('سطر العناوين اتلاقى بعد سطور العنوان', () => {
  const ex = extract(buildPaste(portalRows()));
  assert.strictEqual(ex.usedHeader, true);
  assert.strictEqual(ex.headerRow, PORTAL_JUNK.length + 1);
});
check('الخانات اتقصّت من NBSP والأعمدة اتقرأت صح', () => {
  const ex = extract(buildPaste(portalRows()));
  const first = ex.rows[0];
  assert.strictEqual(first.academic, '82600158');
  assert.strictEqual(first.name, nameFor(0));
  assert.ok(!/\u00a0/.test(first.name), 'لسه فيه NBSP في الاسم');
  assert.strictEqual(first.group, 'الأول');
  assert.strictEqual(first.nationalId, nidFor(0));
  assert.strictEqual(first.nationalIdLength, 14);
  assert.strictEqual(first.mobile, null, 'المحمول الفاضي لازم يبقى null');
  assert.strictEqual(ex.rows[2].mobile, mobileFor(2));
});
check('كل صف عنده رقم جامعي ٨ أرقام واسم كامل', () => {
  const ex = extract(buildPaste(portalRows()));
  ex.rows.forEach((r) => {
    assert.ok(/^\d{8}$/.test(r.academic), 'رقم جامعي غريب: ' + r.academic);
    assert.ok(r.name.length > 10, 'اسم قصير: ' + r.name);
    assert.strictEqual(r.group, 'الأول');
  });
});

/* ------------------------------------------------------------------ */
console.log('\n2) نفس اللصق بفواصل تانية (فاصلة و |)');
['\t', ',', '|', ';'].forEach((sep) => {
  check('الفاصل ' + (sep === '\t' ? 'تاب' : '«' + sep + '»') + ': ' + TOTAL + ' صف مقبول', () => {
    const ex = extract(buildPaste(portalRows(), { sep }));
    assert.strictEqual(ex.errors.length, 0, JSON.stringify(ex.errors.slice(0, 2)));
    assert.strictEqual(ex.rows.length, TOTAL);
    assert.strictEqual(ex.rows[5].name, nameFor(5));
    assert.strictEqual(ex.rows[5].academic, academicFor(5));
  });
});

/* ------------------------------------------------------------------ */
console.log('\n3) لصق من غير سطر عناوين خالص (استنتاج من شكل البيانات)');
check('من غير عناوين ولا سطور عنوان: ' + TOTAL + ' صف مقبول', () => {
  const ex = extract(buildPaste(portalRows(), { header: false, junk: false }));
  assert.strictEqual(ex.usedHeader, false);
  assert.strictEqual(ex.errors.length, 0, JSON.stringify(ex.errors.slice(0, 3)));
  assert.strictEqual(ex.rows.length, TOTAL);
  const first = ex.rows[0];
  assert.strictEqual(first.academic, '82600158');
  assert.strictEqual(first.name, nameFor(0));
  assert.strictEqual(first.nationalId, nidFor(0));
  assert.strictEqual(first.group, 'الأول');
  assert.strictEqual(first.mobile, null);
});
check('من غير عناوين بس فيه سطور عنوان فوق: بتتخطى ومش بتتحسب مرفوضة', () => {
  const ex = extract(buildPaste(portalRows(), { header: false }));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.errors.length, 0, JSON.stringify(ex.errors.slice(0, 3)));
  assert.strictEqual(ex.skippedLines, PORTAL_JUNK.length);
});

/* ------------------------------------------------------------------ */
console.log('\n4) عناوين إنجليزية بترتيب مختلف');
check('academic_number/name/national_id/mobile/level بأي ترتيب', () => {
  const rows = portalRows().map((r) => [r[2], r[8], r[1], r[7], r[3]]); // name, mobile, academic, national, level
  const lines = [['name', 'mobile', 'academic_number', 'national_id', 'level'].join(',')]
    .concat(rows.map((r) => r.join(',')));
  const ex = extract(lines.join('\n'));
  assert.strictEqual(ex.usedHeader, true);
  assert.strictEqual(ex.errors.length, 0, JSON.stringify(ex.errors.slice(0, 3)));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.rows[0].academic, '82600158');
  assert.strictEqual(ex.rows[0].name, nameFor(0));
  assert.strictEqual(ex.rows[0].nationalId, nidFor(0));
});

/* ------------------------------------------------------------------ */
console.log('\n5) أرقام قومية مش ١٤ رقم');
check('٧ و ٩ أرقام: بتستورد وبتتعلم nonStandard', () => {
  const rows = portalRows();
  rows[3][7] = '1234567';
  rows[7][7] = '123456789';
  rows[9][7] = '987654321';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.errors.length, 0);
  assert.strictEqual(ex.nonStandard, 3, 'nonStandard = ' + ex.nonStandard);
  assert.strictEqual(ex.rows[3].nationalId, '1234567');
});

/* ------------------------------------------------------------------ */
console.log('\n6) أسماء قصيرة/فاضية: تتستورد وتتعلم للمراجعة مش تترفض');
check('اسم قصير «على» بيتستورد ومعاه ملاحظة مراجعة', () => {
  const rows = portalRows();
  rows[2][2] = 'على';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.errors.length, 0);
  assert.strictEqual(ex.rows[2].name, 'على');
  const flag = ex.review.find((r) => r.row === ex.rows[2].row);
  assert.ok(flag && /قصير/.test(flag.message), 'مفيش ملاحظة مراجعة للاسم القصير: ' + JSON.stringify(ex.review.slice(0, 3)));
});
check('اسم فاضي بيتستورد باسم مؤقت وبيتعلم للمراجعة', () => {
  const rows = portalRows();
  rows[4][2] = '';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.errors.length, 0);
  assert.strictEqual(ex.rows[4].name, 'طالب ' + academicFor(4));
  assert.ok(ex.review.some((r) => r.row === ex.rows[4].row && /الاسم فاضي/.test(r.message)));
});

/* ------------------------------------------------------------------ */
console.log('\n7) الصفوف اللي فعلًا مش قابلة للاستيراد');
check('صف من غير رقم جامعي: هو الوحيد المرفوض والسبب مكتوب', () => {
  const rows = portalRows();
  rows[10][1] = '';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length, TOTAL - 1);
  assert.strictEqual(ex.errors.length, 1, JSON.stringify(ex.errors));
  assert.ok(/رقم جامعي/.test(ex.errors[0].message), ex.errors[0].message);
  assert.strictEqual(ex.errors[0].row, PORTAL_JUNK.length + 2 + 10);
  assert.ok(ex.errors[0].raw && ex.errors[0].raw.length > 0, 'الصف المرفوض لازم يبان محتواه');
});
check('رقم جامعي فيه حروف مش أرقام: مرفوض برضه بسببه', () => {
  const rows = portalRows();
  rows[11][1] = 'ABC123';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.errors.length, 1, JSON.stringify(ex.errors));
  assert.ok(/غير صحيح/.test(ex.errors[0].message), ex.errors[0].message);
});

/* ------------------------------------------------------------------ */
console.log('\n8) سطر عناوين مكرر جوه الكشف + رقم جامعي مكرر');
check('سطر عناوين بيتكرر في النص: بيتخطى ومش بيتحسب طالب', () => {
  const rows = portalRows();
  const lines = buildPaste(rows).split('\n');
  lines.splice(300, 0, PORTAL_HEADER.map(pad).join('\t'));
  const ex = extract(lines.join('\n'));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.errors.length, 0);
  assert.strictEqual(ex.skippedLines, 1);
});
check('رقم جامعي مكرر في الملف: بيتدمج مش بيتكرر', () => {
  const rows = portalRows();
  rows.push(rows[20].slice());
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length, TOTAL);
  assert.strictEqual(ex.duplicates.length, 1);
});

/* ------------------------------------------------------------------ */
console.log('\n9) سطور العنوان مش بتتلخبط مع العناوين');
check('«المجموعة 1 - محاضرة» مش سطر عناوين', () => {
  assert.strictEqual(R.headerKey('المجموعة 1 - محاضرة (أ)'), null);
  assert.strictEqual(R.headerKey('المقبول تسجيلهم'), null);
  assert.strictEqual(R.headerKey('م'), null);
  assert.strictEqual(R.headerKey('كود الطالب'), 'academic');
  assert.strictEqual(R.headerKey('الرقم القومى'), 'national');
  assert.strictEqual(R.headerKey('رقم المحمول'), 'mobile');
});

/* ------------------------------------------------------------------ */
console.log('\n10) الحساب النهائي');
check('مقبول + مرفوض = عدد صفوف الكشف', () => {
  const rows = portalRows();
  rows[0][1] = '';
  rows[1][1] = 'x';
  const ex = extract(buildPaste(rows));
  assert.strictEqual(ex.rows.length + ex.errors.length, TOTAL);
});

console.log('\n' + (failures.length ? '✗ فشل ' + failures.length + ' اختبار من ' + (pass + failures.length)
  : '✓ نجح ' + pass + ' اختبار') + '\n');
if (failures.length) {
  failures.forEach((f) => console.log('   - ' + f));
  process.exit(1);
}
