'use strict';
/**
 * صفحات v7: الأعذار (طالب + شئون)، سجل التغييرات، كشف المحرومين، واستيراد الموظفين.
 * نفس شكل باقي الصفحات (layout / studentShell) بنفس الكلاسات.
 */
const { esc, icon, layout, fmtTime, fmtDate, fmtDayShort } = require('./views');
const { studentShell } = require('./views-student');

const STATUS_AR = { pending: 'قيد المراجعة', approved: 'مقبول', rejected: 'مرفوض' };
const STATUS_BADGE = { pending: 'b-warn', approved: 'b-ok', rejected: 'b-bad' };

function noticeBar(notice, error) {
  return `${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}`;
}

/* =======================================================================
   شئون الطلاب: الأعذار
   ======================================================================= */
function affairsExcusesPage({ user, rows, counts = {}, filters = {}, notice = null, error = null }) {
  const chip = (key, label, n) => `<a class="btn btn-sm ${filters.status === key ? 'btn-p' : 'btn-o'}"
    href="/affairs/excuses?status=${key}">${esc(label)}${n == null ? '' : ` <span class="num">${n}</span>`}</a>`;

  const body = rows.length ? rows.map((r) => `
    <tr>
      <td><div class="cell-main">${esc(r.student_name)}</div>
        <div class="cell-sub num">${esc(r.student_id)}</div></td>
      <td class="nowrap tiny">${esc(r.group_name || '—')}</td>
      <td><div class="cell-main">${esc(r.lecture_code || '')} — ${esc(r.lecture_name || '')}</div>
        <div class="cell-sub">${esc(r.session_at ? fmtDayShort(r.session_at) + ' ' + fmtTime(r.session_at) : '')}</div></td>
      <td class="tiny">${esc(r.reason || '')}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/excuses/${r.id}/image" target="_blank">${icon('eye')}الصورة</a></td>
      <td class="nowrap"><span class="badge ${STATUS_BADGE[r.status] || 'b-mute'}">${esc(STATUS_AR[r.status] || r.status)}</span>
        ${r.reviewed_at ? `<div class="cell-sub">${esc(fmtDayShort(r.reviewed_at))}</div>` : ''}</td>
      <td class="nowrap">
        ${r.status === 'pending' ? `
        <form method="post" action="/affairs/excuses/${r.id}/review" style="display:inline">
          <input type="hidden" name="decision" value="approve">
          <input type="hidden" name="note" value="">
          <button class="btn btn-p btn-sm">${icon('check')}قبول</button>
        </form>
        <form method="post" action="/affairs/excuses/${r.id}/review" style="display:inline">
          <input type="hidden" name="decision" value="reject">
          <input class="input input-sm" name="note" placeholder="سبب الرفض" style="width:130px">
          <button class="btn btn-o btn-sm">رفض</button>
        </form>` : `<span class="tiny muted">${esc(r.review_note || '—')}</span>`}
      </td>
    </tr>`).join('') : `<tr><td colspan="7" class="muted">مفيش أعذار في الحالة دي.</td></tr>`;

  return layout({
    title: 'أعذار الغياب', user, active: 'excuses', wide: true,
    body: `
    <div class="page-head">
      <div><h1>أعذار الغياب</h1>
        <p class="muted small">الطالب بيقدّم العذر بصورة من حسابه، والعذر المقبول بيشيل الغياب من حساب النسبة.</p></div>
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-h">
        <h3>الطلبات</h3>
        <div class="row" style="gap:8px">
          ${chip('pending', 'قيد المراجعة', counts.pending || 0)}
          ${chip('approved', 'مقبولة', counts.approved || 0)}
          ${chip('rejected', 'مرفوضة', counts.rejected || 0)}
          ${chip('all', 'الكل', null)}
        </div>
      </div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الطالب</th><th>الفرقة</th><th>المادة والجلسة</th><th>السبب</th><th>الصورة</th><th>الحالة</th><th>القرار</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`
  });
}

/* =======================================================================
   شئون الطلاب: سجل التغييرات
   ======================================================================= */
function affairsAuditPage({ user, rows, filters = {}, actions = [], notice = null, error = null }) {
  const body = rows.length ? rows.map((r) => `
    <tr>
      <td class="nowrap tiny">${esc(fmtDayShort(r.at))}<div class="cell-sub">${esc(fmtTime(r.at))}</div></td>
      <td class="nowrap tiny">${esc(r.actor || '—')}<div class="cell-sub">${esc(r.role || '')}</div></td>
      <td class="nowrap"><span class="badge b-mute mono" dir="ltr">${esc(r.action)}</span></td>
      <td class="tiny" dir="auto">${esc(r.detail || '')}</td>
    </tr>`).join('') : `<tr><td colspan="4" class="muted">مفيش سجلات مطابقة.</td></tr>`;

  return layout({
    title: 'سجل التغييرات', user, active: 'audit', wide: true,
    body: `
    <div class="page-head">
      <div><h1>سجل التغييرات</h1>
        <p class="muted small">كل إضافة أو تعديل أو حذف بيتسجل بمين عمله ووقت إيه. السجل للإضافة بس — مفيش حذف منه.</p></div>
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-h"><h3>فلترة</h3></div>
      <div class="card-b">
        <form method="get" action="/affairs/audit" class="form-grid">
          <div class="field"><label>نوع العملية</label>
            <select name="action">
              <option value="">كل العمليات</option>
              ${actions.map((a) => `<option value="${esc(a)}"${filters.action === a ? ' selected' : ''}>${esc(a)}</option>`).join('')}
            </select></div>
          <div class="field"><label>مين عملها</label>
            <input name="actor" value="${esc(filters.actor || '')}" placeholder="اسم المستخدم"></div>
          <div class="field"><label>بحث في التفاصيل</label>
            <input name="q" value="${esc(filters.q || '')}" placeholder="كود مادة أو رقم طالب"></div>
          <div class="field"><label>من تاريخ</label><input type="date" name="from" value="${esc(filters.from || '')}"></div>
          <div class="field"><label>إلى تاريخ</label><input type="date" name="to" value="${esc(filters.to || '')}"></div>
          <div class="field"><label>&nbsp;</label><button class="btn btn-p" type="submit">${icon('search')}اعرض</button></div>
        </form>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>آخر ${rows.length} عملية</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الوقت</th><th>مين</th><th>العملية</th><th>التفاصيل</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`
  });
}

/* =======================================================================
   شئون الطلاب: الحرمان والإنذارات بالنسبة المئوية
   ======================================================================= */
function affairsDeprivedPage({ user, reports = [], filters = {}, notice = null, error = null }) {
  const blocks = reports.map((rep) => {
    if (rep.skipped) {
      return `<div class="card" style="margin-bottom:16px"><div class="card-h"><h3>${esc(rep.lecture.code)} — ${esc(rep.lecture.name)}</h3>
        <span class="badge b-warn">مفيش كشف</span></div></div>`;
    }
    const list = rep.students.filter((s) => s.status !== 'ok')
      .sort((a, b) => b.absencePct - a.absencePct || a.name.localeCompare(b.name, 'ar'));
    const rows = list.map((s) => `
      <tr>
        <td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num">${esc(s.id)}</div></td>
        <td class="nowrap tiny">${esc(s.group_name || '—')}</td>
        <td class="nowrap num"><b>${s.absent}</b> <span class="muted tiny">من ${s.counted}${s.excused ? ` (+${s.excused} معذور)` : ''}</span></td>
        <td class="nowrap num"><b>${s.absencePct}%</b></td>
        <td class="nowrap"><span class="badge ${s.statusBadge}">${esc(s.statusLabel)}</span></td>
        <td class="tiny">${s.absenceDates.slice(0, 5).map((d) => fmtDayShort(d)).join(' · ')}${s.absenceDates.length > 5 ? ' …' : ''}</td>
        <td class="nowrap noprint">
          <form method="post" action="/affairs/students/${encodeURIComponent(s.id)}/letter" style="display:inline">
            <input type="hidden" name="lecture_id" value="${rep.lecture.id}">
            <input type="hidden" name="kind" value="${s.status === 'deprived' || s.status === 'withdrawn' ? 'deprive' : 'warn'}">
            <button class="btn btn-p btn-sm">${icon('check')}إصدار خطاب</button>
          </form>
          <a class="btn btn-o btn-sm" href="/courses/${rep.lecture.id}/deprived.pdf">${icon('down')}كشف المادة PDF</a>
        </td>
      </tr>`).join('');
    return `
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>${esc(rep.lecture.code)} — ${esc(rep.lecture.name)}</h3>
        <div class="row" style="gap:8px">
          <span class="badge b-bad">محروم ${rep.summary.deprivedCount}</span>
          <span class="badge b-warn">إنذار ${rep.summary.warnedCount}</span>
        </div>
      </div>
      <div class="card-b" style="overflow-x:auto">
        ${list.length ? `<table class="table">
          <thead><tr><th>الطالب</th><th>الفرقة</th><th>الغياب</th><th>النسبة</th><th>الحالة</th><th>تواريخ الغياب</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table>` : '<p class="muted small">مفيش طالب وصل عتبة الإنذار في المادة دي.</p>'}
      </div>
    </div>`;
  }).join('');

  return layout({
    title: 'الحرمان والإنذارات', user, active: 'deprived', wide: true,
    body: `
    <div class="page-head">
      <div><h1>الحرمان والإنذارات</h1>
        <p class="muted small">النسبة محسوبة بالغياب على خطة المادة: إنذار أول من ${filters.warn1}%، إنذار تاني من ${filters.warn2}%، وحرمان من ${filters.deprive}% — الغياب المعذور مش داخل في الحساب.</p></div>
    </div>
    ${noticeBar(notice, error)}
    ${blocks || '<div class="card"><div class="card-b muted">مفيش مواد لسه.</div></div>'}`
  });
}

/* =======================================================================
   صفحة طالب واحد: كل مواده وأغيابه وأعذاره وحالته
   ======================================================================= */
function studentCardPage({ user, student, courses = [], excuses = [], letters = [], notice = null }) {
  const courseRows = courses.map((c) => `
    <tr>
      <td><div class="cell-main">${esc(c.lecture.code)} — ${esc(c.lecture.name)}</div>
        <div class="cell-sub">${esc(c.lecture.department || '')}</div></td>
      <td class="nowrap num">${c.present} / ${c.total}</td>
      <td class="nowrap num">${c.absent}${c.excused ? ` <span class="muted tiny">(+${c.excused} معذور)</span>` : ''}</td>
      <td class="nowrap num"><b>${c.absencePct}%</b></td>
      <td class="nowrap"><span class="badge ${c.statusBadge || 'b-ok'}">${esc(c.statusLabel || '')}</span></td>
      <td class="tiny">${(c.dates || []).slice(0, 5).map((d) => fmtDayShort(d)).join(' · ')}${(c.dates || []).length > 5 ? ' …' : ''}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/reports/${c.lecture.id}">${icon('chart')}تقرير المادة</a></td>
    </tr>`).join('');

  const excuseRows = excuses.map((e) => `
    <tr>
      <td class="nowrap tiny">${esc(String(e.submitted_at || '').slice(0, 10))}</td>
      <td class="tiny">${esc(e.reason || '')}</td>
      <td class="nowrap">${e.status === 'approved' ? '<span class="badge b-ok">مقبول</span>'
        : e.status === 'rejected' ? '<span class="badge b-bad">مرفوض</span>' : '<span class="badge b-warn">مستني</span>'}</td>
    </tr>`).join('');

  const letterRows = letters.map((l) => `
    <tr>
      <td class="nowrap num">${esc(String(l.seq || ''))}</td>
      <td class="nowrap">${l.kind === 'deprive' ? 'حرمان' : 'إنذار'}</td>
      <td class="nowrap tiny">${esc(String(l.created_at || '').slice(0, 10))}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/letters/${l.id}.pdf" target="_blank">${icon('eye')}PDF</a></td>
    </tr>`).join('');

  return layout({
    title: student.name, user, active: 'affairs', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${esc(student.name)}</h1>
        <p class="muted small">${esc(student.id)} · ${esc(student.group_name || 'بدون فرقة')} ·
          <span class="badge ${student.status === 'active' ? 'b-ok' : 'b-warn'}">${esc(student.status)}</span>
          ${Number(student.is_demo) === 1 ? ' <span class="badge b-warn">تجريبي</span>' : ''}</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o btn-sm" href="/affairs/students/${encodeURIComponent(student.id)}/absences.xlsx">${icon('down')}كشف الغياب Excel</a>
        <a class="btn btn-o btn-sm" href="/affairs/${encodeURIComponent(student.id)}/edit">${icon('user')}تعديل البيانات</a>
        <a class="btn btn-o btn-sm" href="/affairs">${icon('arrow')}قائمة الطلاب</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>${icon('book')}المواد والحضور</h3><span class="pill">${courses.length} مادة</span></div>
      <div class="card-b" style="padding:0">
        ${courses.length ? `<table class="table compact">
          <thead><tr><th>المادة</th><th>حضور / جلسات</th><th>غياب</th><th>نسبة الغياب</th><th>الحالة</th><th>تواريخ الغياب</th><th></th></tr></thead>
          <tbody>${courseRows}</tbody></table>` : '<div class="card-b muted">الطالب مش مسجّل في أي مادة لسه.</div>'}
      </div>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>${icon('mail')}الأعذار</h3><span class="pill">${excuses.length}</span></div>
      <div class="card-b" style="padding:0">
        ${excuseRows ? `<table class="table compact"><thead><tr><th>التاريخ</th><th>السبب</th><th>الحالة</th></tr></thead><tbody>${excuseRows}</tbody></table>`
    : '<div class="card-b muted">مفيش أعذار.</div>'}
      </div>
    </div>
    <div class="card">
      <div class="card-h"><h3>${icon('alert')}الخطابات</h3><span class="pill">${letters.length}</span></div>
      <div class="card-b" style="padding:0">
        ${letterRows ? `<table class="table compact"><thead><tr><th>الرقم</th><th>النوع</th><th>التاريخ</th><th></th></tr></thead><tbody>${letterRows}</tbody></table>`
    : '<div class="card-b muted">مفيش خطابات.</div>'}
      </div>
    </div>`
  });
}

/* =======================================================================
   الطالب: أعذاري
   ======================================================================= */
function studentExcusesPage({ student, absences = [], excuses = [], notice = null, error = null, unread = 0 }) {
  const submitted = new Map(excuses.map((e) => [e.session_id, e]));
  const rows = absences.map((a) => {
    const ex = submitted.get(a.session_id);
    const state = ex ? `<span class="badge ${STATUS_BADGE[ex.status]}">${esc(STATUS_AR[ex.status])}</span>` : '<span class="badge b-mute">مفيش عذر</span>';
    return `
    <div class="card" style="margin-bottom:12px">
      <div class="card-b">
        <div class="row spread" style="gap:10px;flex-wrap:wrap">
          <div>
            <div class="cell-main">${esc(a.lecture_name || '')} ${a.lecture_code ? `<span class="tiny muted">(${esc(a.lecture_code)})</span>` : ''}</div>
            <div class="cell-sub">${esc(fmtDayShort(a.opened_at))} · ${esc(fmtTime(a.opened_at))}</div>
          </div>
          <div>${state}</div>
        </div>
        ${ex && ex.review_note ? `<p class="tiny muted" style="margin-top:8px">ملاحظة شئون الطلاب: ${esc(ex.review_note)}</p>` : ''}
        ${ex && ex.status === 'approved' ? '' : `
        <form method="post" action="/me/excuses" enctype="application/x-www-form-urlencoded" style="margin-top:10px">
          <input type="hidden" name="session_id" value="${esc(a.session_id)}">
          <input type="hidden" name="image_base64" class="ex-b64">
          <input type="hidden" name="image_mime" class="ex-mime">
          <div class="field"><label>سبب العذر</label>
            <input name="reason" required minlength="5" maxlength="500" value="${esc(ex ? ex.reason : '')}" placeholder="مثال: عذر مرضي بمستشفى الجامعة"></div>
          <div class="field"><label>صورة الإثبات (JPG/PNG، أقصى ٣ ميجا)</label>
            <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" class="ex-file"></div>
          <button class="btn btn-p btn-sm" type="submit">${icon('up')}${ex ? 'تحديث العذر' : 'تقديم العذر'}</button>
        </form>`}
      </div>
    </div>`;
  }).join('');

  return studentShell({
    title: 'أعذاري', student, unread,
    body: `
    <div class="page-head"><div><h1>أعذاري</h1>
      <p class="muted small">اختار الغياب اللي عايز تعتذر عنه، اكتب السبب وارفع صورة الإثبات. شئون الطلاب بتراجع وتوافق.</p></div></div>
    ${noticeBar(notice, error)}
    ${rows || '<div class="card"><div class="card-b muted">مفيش غياب مسجّل عليك — الحمد لله.</div></div>'}
    <script>
    document.querySelectorAll('form').forEach(function (f) {
      var file = f.querySelector('.ex-file');
      if (!file) return;
      file.addEventListener('change', function () {
        var img = file.files && file.files[0];
        if (!img) return;
        if (img.size > 3 * 1024 * 1024) { alert('الصورة أكبر من ٣ ميجا — اختار صورة أصغر.'); file.value = ''; return; }
        var reader = new FileReader();
        reader.onload = function () {
          f.querySelector('.ex-b64').value = reader.result;
          f.querySelector('.ex-mime').value = img.type || 'image/jpeg';
        };
        reader.readAsDataURL(img);
      });
    });
    </script>`
  });
}

/* =======================================================================
   استيراد الدكاترة وشئون الطلاب
   ======================================================================= */
function staffImportPage({ user, preview = null, result = null, notice = null, error = null }) {
  const previewTable = preview && preview.rows ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>معاينة: ${preview.summary.ready} جاهز · ${preview.summary.invalid} فيه مشكلة</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>سطر</th><th>الاسم</th><th>اسم المستخدم</th><th>النوع</th><th>الحالة</th></tr></thead>
          <tbody>${preview.rows.map((r) => `
            <tr class="${r.ok ? '' : 'row-off'}">
              <td class="num">${r.line}</td>
              <td>${esc(r.name || '—')}</td>
              <td class="mono" dir="ltr">${esc(r.username || '—')}</td>
              <td>${esc(r.role === 'faculty' ? 'عضو هيئة تدريس' : r.role === 'affairs' ? 'شئون الطلاب' : '—')}</td>
              <td>${r.ok ? '<span class="badge b-ok">جاهز</span>' : `<span class="badge b-bad">${esc(r.message)}</span>`}</td>
            </tr>`).join('')}</tbody>
        </table>
      </div>
    </div>` : '';

  const resultBox = result ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>تم إنشاء ${result.created.length} حساب</h3></div>
      <div class="card-b">
        ${result.created.length ? `<table class="table"><thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>النوع</th><th>كلمة المرور المؤقتة</th></tr></thead>
          <tbody>${result.created.map((c) => `<tr><td>${esc(c.name)}</td><td class="mono" dir="ltr">${esc(c.username)}</td>
            <td>${esc(c.role === 'faculty' ? 'هيئة تدريس' : 'شئون الطلاب')}</td>
            <td class="mono" dir="ltr">${c.password ? esc(c.password) : 'اللي كتبتها في الكشف'}</td></tr>`).join('')}</tbody></table>
          <p class="tiny muted" style="margin-top:10px">كلمات المرور دي بتظهر مرة واحدة — انسخها وسلّمها لأصحابها، وهم هيغيّروها عند أول دخول.</p>`
        : '<p class="muted small">مفيش حسابات جديدة اتضافت.</p>'}
        ${result.failed && result.failed.length ? `<p class="small" style="margin-top:10px">فشل: ${result.failed.map((f) => esc(f.username + ' — ' + f.error)).join(' · ')}</p>` : ''}
      </div>
    </div>` : '';

  return layout({
    title: 'استيراد حسابات', user, active: 'users', wide: true,
    body: `
    <div class="page-head">
      <div><h1>استيراد الدكاترة وشئون الطلاب</h1>
        <p class="muted small">CSV أو Excel بأعمدة: الاسم · اسم المستخدم · النوع (faculty / affairs) · كلمة المرور (اختياري) · البريد (اختياري).
          بتشوف معاينة الأول وبعدها تنفّذ.</p></div>
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-b">
        <form method="post" action="/admin/staff/import" id="imp-form">
          <input type="hidden" name="filebase64" id="imp-b64">
          <input type="hidden" name="filename" id="imp-name">
          <div class="field"><label>ملف الكشف</label>
            <input type="file" id="imp-file" accept=".csv,.xlsx,.xls"></div>
          <div class="field"><label>أو الصق الصفوف</label>
            <textarea name="text" rows="6" placeholder="الاسم,اسم المستخدم,النوع&#10;د. منى شاكر,mona.shaker,faculty"></textarea></div>
          <div class="row" style="gap:10px">
            <button class="btn btn-o" type="submit" name="mode" value="preview">${icon('eye')}معاينة</button>
            <button class="btn btn-p" type="submit" name="mode" value="commit">${icon('check')}تنفيذ الإنشاء</button>
          </div>
        </form>
        <script>
        (function () {
          var file = document.getElementById('imp-file');
          if (!file) return;
          file.addEventListener('change', function () {
            var f = file.files && file.files[0];
            if (!f) return;
            var reader = new FileReader();
            reader.onload = function () {
              document.getElementById('imp-b64').value = reader.result;
              document.getElementById('imp-name').value = f.name;
            };
            reader.readAsDataURL(f);
          });
        })();
        </script>
      </div>
    </div>
    ${previewTable}
    ${resultBox}`
  });
}

/* =======================================================================
   شئون الطلاب: الخطابات الصادرة (إنذار / حرمان)
   ======================================================================= */
function affairsLettersPage({ user, rows = [], notice = null, error = null, letterPrefill = '' }) {
  const KIND = { warn: 'إنذار بالغياب', deprive: 'حرمان من الامتحان' };
  const body = rows.length ? rows.map((r) => `
    <tr>
      <td class="nowrap mono" dir="ltr">${esc(String(r.created_at || '').slice(0, 4))}-${esc(String(r.seq).padStart(4, '0'))}</td>
      <td class="nowrap tiny">${esc(fmtDayShort(r.created_at))}</td>
      <td><div class="cell-main">${esc(r.student_name || '—')}</div>
        <div class="cell-sub num">${esc(r.student_id)}</div></td>
      <td class="nowrap"><span class="badge ${r.kind === 'deprive' ? 'b-bad' : 'b-warn'}">${esc(KIND[r.kind] || r.kind)}</span></td>
      <td class="tiny">${esc(r.note || '—')}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/letters/${r.id}.pdf" target="_blank">${icon('eye')}الخطاب</a></td>
    </tr>`).join('') : `<tr><td colspan="6" class="muted">مفيش خطابات صادرة لسه.</td></tr>`;

  return layout({
    title: 'الخطابات', user, active: 'letters', wide: true,
    body: `
    <div class="page-head">
      <div><h1>خطابات الإنذار والحرمان</h1>
        <p class="muted small">كل خطاب بياخد رقم مسلسل وتاريخ، وبيتطبع للطالب وولي الأمر من غير نسب أو أسماء مواد.</p></div>
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-h"><h3>إصدار خطاب</h3></div>
      <div class="card-b">
        <form method="post" action="/affairs/students/__sid__/letter" id="letter-form" class="form-grid">
          <div class="field"><label>رقم الطالب</label>
            <input name="student_id" id="letter-sid" placeholder="20235001" value="${esc(letterPrefill || '')}" required></div>
          <div class="field"><label>نوع الخطاب</label>
            <select name="kind">
              <option value="warn">إنذار بالغياب</option>
              <option value="deprive">حرمان من دخول الامتحان</option>
            </select></div>
          <div class="field"><label>اسم ولي الأمر (اختياري)</label>
            <input name="guardian" placeholder="اسم ولي الأمر"></div>
          <div class="field"><label>ملاحظة قصيرة (اختياري)</label>
            <input name="note" placeholder="بدون نسب أو أسماء مواد"></div>
          <div class="field"><label>&nbsp;</label>
            <button class="btn btn-p" type="submit">${icon('check')}أصدر الخطاب</button></div>
        </form>
        <script>
        (function () {
          var form = document.getElementById('letter-form');
          var sid = document.getElementById('letter-sid');
          if (!form || !sid) return;
          form.addEventListener('submit', function (ev) {
            var v = (sid.value || '').trim();
            if (!v) { ev.preventDefault(); return; }
            form.action = '/affairs/students/' + encodeURIComponent(v) + '/letter';
          });
        })();
        </script>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>الخطابات الصادرة</h3>
        <div class="row" style="gap:8px">
          <a class="btn btn-sm ${'btn-o'}" href="/affairs/letters?kind=warn">الإنذارات</a>
          <a class="btn btn-sm btn-o" href="/affairs/letters?kind=deprive">الحرمان</a>
          <a class="btn btn-sm btn-o" href="/affairs/letters">الكل</a>
        </div>
      </div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الرقم</th><th>التاريخ</th><th>الطالب</th><th>النوع</th><th>ملاحظة</th><th></th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`
  });
}

module.exports = {
  studentCardPage,
  affairsExcusesPage, affairsAuditPage, affairsDeprivedPage, studentExcusesPage, staffImportPage,
  affairsLettersPage, STATUS_AR, STATUS_BADGE
};
