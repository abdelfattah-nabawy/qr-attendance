'use strict';
/** لوحة إدارة الحسابات (للمدير): استيراد الكشف، التعديل، الحظر، إعادة التعيين، والتصدير. */
const { esc, icon, layout, statusBadge, fmtDate } = require('./views');
const { maskNationalId } = require('./students');
const config = require('./config');
const { conflictsBlock } = require('./views-affairs');

function actionForm(action, id, label, cls, confirmText) {
  return `<form method="post" action="${action}/${encodeURIComponent(id)}" style="display:inline"
    ${confirmText ? `onsubmit="return confirm('${esc(confirmText)}')"` : ''}>
    <button class="btn ${cls || 'btn-o'} btn-sm">${esc(label)}</button></form>`;
}

function summaryBlock(summary) {
  if (!summary) return '';
  const rejected = (summary.errors || []);
  const merged = (summary.duplicates || []);
  const table = rejected.length ? `
    <div class="card" style="margin-top:12px;border-color:#f6c9c9">
      <div class="card-h"><h3>صفوف لم تُضف (${rejected.length})</h3></div>
      <div class="card-b" style="padding:0;max-height:300px;overflow:auto">
        <table class="table compact">
          <thead><tr><th>سطر</th><th>السبب</th><th>المحتوى</th></tr></thead>
          <tbody>${rejected.map((e) => `<tr><td class="num">${e.row}</td><td>${esc(e.message)}</td>
            <td class="tiny muted mono" dir="ltr">${esc(String(e.raw || '').slice(0, 90))}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </div>` : '';

  const notes = [];
  if (merged.length) notes.push(`<div class="alert alert-warn">${icon('alert')}<span>${merged.length} رقم جامعي مكرر في الملف — اندمجوا على حساب واحد بدل حسابين.</span></div>`);
  if (summary.nonStandard) notes.push(`<div class="alert alert-warn">${icon('alert')}<span>${summary.nonStandard} رقم قومي غير قياسي (أقل من ١٤ رقم) — مسجّلين وداخلين بنفس القيمة اللي في الكشف.</span></div>`);
  if (summary.emptyId) notes.push(`<div class="alert alert-warn">${icon('alert')}<span>${summary.emptyId} حساب بدون رقم قومي — اتحفظوا لكن مش هيقدروا يدخلوا لحد ما تكتب الرقم من «تعديل».</span></div>`);

  return `
    <div class="alert alert-ok" style="margin-top:12px">${icon('check')}
      <div><b>نتيجة الاستيراد:</b> ${summary.added} حساب جديد · ${summary.updated} معدّل · ${summary.unchanged} بدون تغيير
      ${merged.length ? ` · ${merged.length} مكرر مدموج` : ''}
      ${rejected.length ? ` · <b style="color:#b91c1c">${rejected.length} مرفوض</b>` : ''}</div></div>
    ${notes.join('')}${table}`;
}

function rosterCard(summary, lectures) {
  const courseOptions = (lectures || []).map((l) =>
    `<option value="${l.id}">${esc(l.code)} — ${esc(l.name)}${l.roster_count ? ` (${l.roster_count} طالب)` : ''}</option>`).join('');
  return `
  <div class="card" style="margin-bottom:18px">
    <div class="card-h">
      <h3>${icon('users')}استيراد كشف الطلاب</h3>
      <span class="pill">CSV أو Excel (.xlsx)</span>
    </div>
    <div class="card-b">
      <form method="post" action="/affairs/roster/import" class="stu-form" id="roster-form">
        <div class="field"><label>المادة (كشف المادة)</label>
          <select name="lecture_id">
            <option value="">بدون مادة — حسابات فقط</option>
            ${courseOptions}
          </select>
          <span class="hint">اختار المادة عشان الكشف يتربط بطلابها. الطالب اللي له حساب بالفعل بيتضاف للمادة من غير حساب جديد.</span></div>
        <div class="field"><label>ملف الكشف</label>
          <input type="file" id="roster-file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
          <span class="hint">أعمدة معروفة: academic_number, name, level, national_id, mobile (أو الأسماء العربية). الترتيب مش مهم لو فيه صف عناوين.</span></div>
        <input type="hidden" name="filebase64" id="roster-b64">
        <input type="hidden" name="filename" id="roster-name">
        <div class="field"><label>أو الصق الصفوف</label>
          <textarea name="csv" id="roster-text" rows="4" placeholder="82600158,ابراهيم جمال صابر,الأول,30808231701259,1092297989"></textarea>
          <span class="hint">كل سطر: الرقم الجامعي, الاسم, الفرقة, الرقم القومي, الموبايل (آخر عمودين اختياريين حسب وجود العناوين).</span></div>
        <div class="row" style="gap:8px">
          <button class="btn btn-p" type="submit">${icon('plus')}إنشاء / تحديث الحسابات</button>
          <a class="btn btn-o btn-sm" href="/affairs/roster/sample.csv">${icon('down')}نموذج CSV</a>
        </div>
      </form>
      ${summaryBlock(summary)}
      <p class="tiny muted" style="margin-top:12px">الاستيراد آمن للتكرار: يحدّث الأسماء والفرق والموبايل، ولا يمسح أي حضور سابق.</p>
    </div>
  </div>`;
}

function accountsCard({ students, filter, q, counts }) {
  const chips = [
    ['all', 'الكل', counts.total],
    ['active', 'مفعّل', counts.active],
    ['pending', 'بيانات ناقصة', counts.pending],
    ['blocked', 'محظور', counts.blocked]
  ];
  if (config.selfSignup) chips.push(['unverified', 'لم يؤكد البريد', counts.unverified]);

  const rows = students.map((s) => `
    <tr class="${s.status === 'active' ? '' : 'row-off'}">
      <td><div class="cell-main">${esc(s.name)}${s.is_demo ? ' <span class="badge b-warn">تجريبي</span>' : ''}${s.profile_edited_at ? ' <span class="badge b-brand">عدّل بياناته</span>' : ''}</div><div class="cell-sub">${s.mobile ? 'موبايل ' + esc(s.mobile) : 'بدون موبايل'}</div></td>
      <td class="num nowrap">${esc(s.id)}</td>
      <td class="nowrap">${esc(s.group_name || '—')}</td>
      <td class="nowrap mono tiny">${esc(maskNationalId(s))}</td>
      <td class="nowrap">${statusBadge(s.status)}</td>
      <td class="nowrap tiny muted">${s.last_login_at ? fmtDate(s.last_login_at) : 'لم يدخل'}</td>
      <td class="nowrap">
        <a class="btn btn-o btn-sm" href="/affairs/${encodeURIComponent(s.id)}/edit">تعديل</a>
        ${s.status !== 'blocked' ? actionForm('/affairs/block', s.id, 'حظر', 'btn-d') : actionForm('/affairs/approve', s.id, 'رفع الحظر', 'btn-p')}
        ${actionForm('/affairs/reset', s.id, 'إعادة تعيين', 'btn-g', 'إعادة تعيين الحساب؟ هتخرج كل جلساته المفتوحة، وحضوره يفضل زي ما هو.')}
      </td>
    </tr>`).join('');

  return `
  <div class="card">
    <div class="card-h">
      <h3>${icon('users')}كل الحسابات</h3>
      <a class="btn btn-o btn-sm" href="/affairs/export.csv">${icon('down')}تصدير CSV</a>
    </div>
    <div class="card-b" style="border-bottom:1px solid var(--line)">
      <form method="get" action="/affairs" class="row wrap" style="gap:8px">
        <div class="tabs">${chips.map(([key, label, n]) =>
          `<a class="tablink${filter === key ? ' on' : ''}" href="/affairs?status=${key}${q ? '&q=' + encodeURIComponent(q) : ''}">${label} <b class="num">${n}</b></a>`).join('')}</div>
        <div class="search" style="max-width:240px">${icon('search')}<input name="q" value="${esc(q || '')}" placeholder="ابحث بالاسم أو الرقم"></div>
        <input type="hidden" name="status" value="${esc(filter)}">
        <button class="btn btn-o btn-sm" type="submit">بحث</button>
      </form>
    </div>
    <div class="card-b" style="padding:0">
      <table class="table" id="students-table">
        <thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>الفرقة</th><th>الرقم القومي</th><th>الحالة</th><th>آخر دخول</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="empty">لا توجد نتائج. ابدأ باستيراد الكشف.</td></tr>'}</tbody>
      </table>
    </div>
  </div>`;
}

function locksCard(locks) {
  if (!locks) return '';
  const rows = locks.map((l) => `
    <tr>
      <td><div class="cell-main">${esc(l.name || l.student_id)}</div><div class="cell-sub num">${esc(l.student_id)}</div></td>
      <td class="mono tiny" dir="ltr">${esc(String(l.device_key).slice(0, 10))}…</td>
      <td class="mono tiny" dir="ltr">${esc(l.ip || '—')}</td>
      <td class="nowrap tiny muted">${esc(String(l.expires_at).replace('T', ' ').slice(0, 16))}</td>
      <td class="nowrap">${actionForm('/affairs/locks/release', l.id, 'تحرير', 'btn-o')}</td>
    </tr>`).join('');
  return `
  <div class="card" style="margin-bottom:18px">
    <div class="card-h">
      <h3>${icon('lock')}أقفال الأجهزة</h3>
      <div class="row" style="gap:8px"><span class="pill">${locks.length} قفل فعّال</span>
        ${locks.length ? `<form method="post" action="/affairs/locks/release-all" style="display:inline">
          <button class="btn btn-o btn-sm">تحرير كل الأقفال</button></form>` : ''}</div>
    </div>
    <div class="card-b" style="padding:0">
      ${locks.length ? `<table class="table compact">
        <thead><tr><th>الطالب</th><th>الجهاز</th><th>IP</th><th>ينتهي</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table>`
      : `<div class="empty">${icon('lock')}<div>لا توجد أقفال أجهزة فعّالة الآن.</div></div>`}
    </div>
    <div class="card-b" style="border-top:1px solid var(--line)">
      <p class="tiny muted">الجهاز اللي يسجّل حضور طالب ميقدرش يسجّل لغيره خلال المدة المحددة في إعدادات الجلسة (٣٠ دقيقة افتراضيًا).
      المفتاح = كوكي جهاز موقّع + بصمة المتصفح + عنوان الـ IP، فطلاب كتير على نفس شبكة الكلية مش بيتأثروا.</p>
    </div>
  </div>`;
}

function affairsLinks({ overview, lectures }) {
  if (!overview) return '';
  const cell = (href, ic, n, label) => `
    <a class="reviewcell" href="${href}"><b class="num">${n}</b><span>${esc(label)}</span></a>`;
  return `
  <div class="card" style="margin-bottom:18px">
    <div class="card-h"><h3>${icon('chart')}متابعة الحضور</h3>
      <span class="pill">${lectures ? lectures.length : 0} مادة</span></div>
    <div class="card-b">
      <div class="reviewgrid three">
        ${cell('/affairs/attendance', 'eye', overview.sessions, 'جلسة حضور')}
        ${cell('/affairs/rosters', 'book', overview.rosters, 'كشف مادة مرفوع')}
        ${cell('/affairs/warnings', 'alert', overview.warnings, 'إنذار غياب مستحق')}
      </div>
      <p class="tiny muted" style="margin-top:10px">الحضور والإنذارات عرض فقط لشئون الطلاب — التسجيل والتعديل من صاحب المحاضرة أو المدير.</p>
    </div>
  </div>`;
}

function adminStudentsPage({ user, students, filter, q, counts, summary, notice, locks, lectures, overview, conflicts }) {
  const idNote = config.nationalIdMode === 'full'
    ? `<span class="badge b-warn">الرقم القومي محفوظ كاملًا</span>`
    : `<span class="badge b-ok">الرقم القومي: بصمة + آخر ٤ أرقام</span>`;
  return layout({
    title: 'شئون الطلاب', user, active: 'affairs', wide: true,
    body: `
    <div class="page-head">
      <div><h1>حسابات الطلاب</h1>
        <p class="muted small">${counts.total} حساب · ${counts.active} مفعّل · ${counts.pending} بيانات ناقصة · ${counts.blocked} محظور</p></div>
      <div class="row" style="gap:8px">${idNote}</div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${affairsLinks({ overview, lectures })}
    ${rosterCard(summary, lectures)}
    ${conflictsBlock(conflicts)}
    ${locksCard(locks)}
    ${accountsCard({ students, filter, q, counts })}
    <p class="tiny muted" style="margin-top:14px">
      الطالب يدخل بالرقم الجامعي + الرقم القومي مباشرة بعد الاستيراد، بدون بريد أو رمز تحقق.
      الرقم القومي محفوظ كبصمة HMAC (لا يمكن استرجاعه) + آخر ٤ أرقام للعرض فقط.
    </p>
    <script src="/roster.js" defer></script>`
  });
}

function studentEditPage({ user, student, error }) {
  return layout({
    title: 'تعديل طالب', user, active: 'affairs',
    body: `
    <div class="page-head">
      <div><h1>${esc(student.name)}</h1>
        <p class="muted small">الرقم الجامعي ${esc(student.id)} · ${esc(student.group_name || 'بدون فرقة')} · ${statusBadge(student.status)}${student.is_demo ? ' · <span class="badge b-warn">حساب تجريبي</span>' : ''}</p></div>
      <a class="btn btn-o" href="/affairs">رجوع للقائمة</a>
    </div>
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="grid">
      <section class="card">
        <div class="card-h"><h3>بيانات الطالب</h3><span class="pill">${esc(maskNationalId(student))}</span></div>
        <div class="card-b">
          ${student.profile_edited_at ? `<div class="alert alert-ok">${icon('user')}<span>الطالب عدّل بياناته بنفسه في ${esc(fmtDate(student.profile_edited_at))} — التغييرات في سجل التدقيق.</span></div>` : ''}
          <form method="post" action="/affairs/${encodeURIComponent(student.id)}/edit" class="stu-form">
            <div class="field"><label>الاسم</label><input name="name" value="${esc(student.name)}" required></div>
            <div class="field"><label>الفرقة / المستوى</label><input name="group" value="${esc(student.group_name || '')}" placeholder="الأول"></div>
            <div class="field"><label>الموبايل (اختياري)</label><input name="mobile" value="${esc(student.mobile || '')}" inputmode="numeric" placeholder="01xxxxxxxxx"></div>
            <div class="field"><label>البريد الإلكتروني (لإشعارات الغياب)</label>
              <input name="email" type="email" value="${esc(student.email || '')}" dir="ltr" placeholder="student@example.com" autocomplete="off">
              <span class="hint">لو مكتوب، الطالب بيوصله إيميل أول ما يعدّي حد الغياب + ملخص أسبوعي (بعد تفعيل SMTP).</span></div>
            <div class="field"><label>الرقم القومي (اتركه فارغًا لعدم التغيير)</label>
              <input name="national_id" inputmode="numeric" maxlength="14" placeholder="١٤ رقمًا" autocomplete="off">
              <span class="hint">لو الرقم الحالي غير صالح، اكتبه هنا كاملًا لتفعيل دخول الطالب.</span></div>
            <button class="btn btn-p" type="submit">${icon('check')}حفظ</button>
          </form>
        </div>
      </section>
      <aside class="card">
        <div class="card-h"><h3>إجراءات</h3></div>
        <div class="card-b" style="display:grid;gap:8px">
          ${student.status !== 'active' ? `<form method="post" action="/affairs/approve/${encodeURIComponent(student.id)}"><button class="btn btn-p btn-block">تفعيل الحساب</button></form>` : ''}
          ${student.status !== 'blocked' ? `<form method="post" action="/affairs/block/${encodeURIComponent(student.id)}"><button class="btn btn-d btn-block">حظر الحساب</button></form>` : ''}
          ${student.bound_device ? `<form method="post" action="/affairs/students/${encodeURIComponent(student.id)}/device">
            <input type="hidden" name="action" value="release">
            <button class="btn btn-o btn-block">فكّ ربط الجهاز</button></form>` : ''}
          <form method="post" action="/affairs/reset/${encodeURIComponent(student.id)}"
            onsubmit="return confirm('إعادة تعيين الحساب؟')"><button class="btn btn-o btn-block">إعادة تعيين (إخراج كل جلساته)</button></form>
          <p class="tiny muted">الحظر يوقف الدخول وتسجيل الحضور فورًا. إعادة التعيين تفكّ القفل وتُلغي الجلسات، ولا تحذف الحضور.</p>
        </div>
      </aside>
    </div>`
  });
}

module.exports = { adminStudentsPage, studentEditPage };
