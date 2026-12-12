'use strict';
/* مساعد المساعدة: مطابقة لكل دور، سقوط آمن، تسجيل الأسئلة اللي مالهاش إجابة، ورسم اللوحة. */
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.DATABASE_PATH = path.join(os.tmpdir(), 'hudoor-help-' + Date.now() + '.db');
process.env.APP_SECRET = process.env.APP_SECRET || 'test-secret-test-secret-0123456789';
delete process.env.DATABASE_URL;

const HELP = require('../src/help');
const VHelp = require('../src/views-help');
const { db } = require('../src/db');

let pass = 0;
const ok = (cond, label) => { if (!cond) { console.error('❌ ' + label); process.exitCode = 1; return; } pass += 1; console.log('  ✓ ' + label); };

/* سؤال ممثل لكل دور → المدخل واللينك الصح */
const CASES = [
  ['student', 'ازاي امسح الكود واسجل حضوري', 'student-checkin', '/code'],
  ['student', 'نسيت كلمة المرور اعمل ايه', 'student-change-password', '/me/password'],
  ['student', 'عايز اقدم عذر غياب', 'student-excuse', '/me/excuses'],
  ['faculty', 'ازاي افتح جلسة حضور للمحاضرة', 'faculty-open-session', '/faculty'],
  ['faculty', 'شاشة عرض الكود مش ظاهرة', 'faculty-show-code', '/faculty'],
  ['dept_coordinator', 'اضيف دكتور جديد للقسم', 'coord-add-doctor', '/dept'],
  ['affairs', 'استيراد كشف الكلية بالاكسل', 'affairs-roster-import', '/affairs/import'],
  ['affairs_manager', 'مراجعة الاعذار وقبولها', 'affairs-excuses', '/affairs/excuses'],
  ['dean', 'نظرة عامة على حضور الكلية', 'dean-overview', '/oversight'],
  ['vice_dean', 'تقرير مادة وكشف المحرومين', 'dean-reports', '/oversight/reports'],
  ['admin', 'حدود الانذار والحرمان', 'admin-thresholds', '/admin/settings'],
  ['admin', 'نسخة احتياطية من البيانات', 'admin-backup', '/admin/backup']
];

CASES.forEach(([role, q, id, href]) => {
  const out = HELP.answer(role, q);
  ok(out.ok && out.id === id, `${HELP.ROLES[role]}: «${q}» → ${id}`);
  ok(out.href === href, `${HELP.ROLES[role]}: اللينك ${href}`);
});

/* تطبيع عربي: همزات وتاء مربوطة وتشكيل */
ok(HELP.normalize('إِزّاي أُسجّل الحضور؟') === HELP.normalize('ازاي اسجل الحضور'), 'التطبيع بيتجاهل التشكيل والهمزات');
ok(HELP.answer('student', 'ازاى اسجل حضورى').ok, 'سؤال مكتوب بلهجة مختلفة بيوصل لنفس المدخل');

/* سؤال مش مفهوم → سقوط آمن */
const nonsense = HELP.answer('student', 'فيل طاير على القمر');
ok(nonsense.ok === false, 'سؤال مش مفهوم مابيرجّعش مدخل');
ok(/شئون الطلاب/.test(nonsense.text), 'السقوط الآمن بيقول للمستخدم كلّم شئون الطلاب');
ok(nonsense.chips.length > 0, 'بيورجّع مقترحات بديلة');

/* الدور بيفلتر: سؤال شئون الطلاب مايجاوبش لطالب */
const crossRole = HELP.answer('student', 'استيراد كشف الكلية بالاكسل');
ok(!crossRole.ok || crossRole.id !== 'affairs-roster-import', 'قاعدة المعرفة مقسّمة بالدور');

/* تسجيل الأسئلة اللي مالهاش إجابة */
HELP.record(db, 'student', 'سؤال غريب مش موجود', null);
HELP.record(db, 'student', 'سؤال غريب مش موجود', null);
HELP.record(db, 'faculty', 'سؤال تاني مش موجود', null);
const rows = HELP.unanswered(db);
ok(rows.length === 2, 'الأسئلة اللي مالهاش إجابة بتتسجل مجمّعة');
const repeated = rows.find((r) => r.question === 'سؤال غريب مش موجود');
ok(repeated && Number(repeated.times) === 2, 'بيعدّ تكرار السؤال');

/* اللوحة بتترسم لكل دور */
Object.keys(HELP.ROLES).forEach((role) => {
  const html = VHelp.helpPanel(role);
  ok(html.includes('id="helpFab"') && html.includes(HELP.ROLES[role]), `لوحة المساعدة بتترسم لدور ${role}`);
  ok(html.includes('/help/ask'), `اللوحة عندها مسار السؤال لدور ${role}`);
});

/* فتح وقفل اللوحة لكل دور: الزرار موجود، والربط بيتم بعد الرسم، والـ CSS بيخفيها فعليًا */
const helpCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'help.css'), 'utf8');
/* القاعدة لازم تكون موجودة في اللوحة نفسها (inline) أو في ملف الستايل — الأهم إنها تتنزّل مع الصفحة */
const hiddenRule = /\.help-panel\[hidden\]\s*\{[^}]*display\s*:\s*none/;
ok(hiddenRule.test(helpCss) || hiddenRule.test(VHelp.helpPanel('admin')), 'CSS بيخفي اللوحة لما تكون مخفية (مش بس display:flex)');
Object.keys(HELP.ROLES).forEach((role) => {
  const html = VHelp.helpPanel(role);
  const closeAt = html.indexOf('id="helpClose"');
  const scriptAt = html.indexOf('<script>');
  ok(closeAt > 0, `${HELP.ROLES[role]}: زرار الإغلاق ✕ موجود`);
  ok(scriptAt > closeAt, `${HELP.ROLES[role]}: السكربت بعد العناصر (الربط بيشتغل)`);
  ok(html.includes("close.addEventListener('click'"), `${HELP.ROLES[role]}: معالج الضغط مربوط على ✕`);
  ok(html.includes('panel.hidden = true'), `${HELP.ROLES[role]}: القفل بيخفي اللوحة`);
  ok(html.includes("ev.key === 'Escape'"), `${HELP.ROLES[role]}: Esc بيقفل اللوحة`);
  ok(html.includes('panel.contains(ev.target)'), `${HELP.ROLES[role]}: ضغطة برّه اللوحة بتقفلها`);
});

/* صفحة المدير */
const admin = VHelp.helpAdminPage({ rows });
ok(admin.includes('سؤال غريب مش موجود'), 'صفحة المدير بتعرض الأسئلة بلا إجابة');

console.log(`\n✅  نجح ${pass} · فشل ${process.exitCode ? 1 : 0}`);
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch (e) { /* */ }
