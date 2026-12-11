'use strict';
/**
 * صفحات شئون الطلاب الجديدة (v4):
 *   - مشاهدة الحضور: قائمة الجلسات + حضور جلسة + الغائبين + التصدير (قراءة فقط)
 *   - كشوف المواد: رفع كشف لكل مادة وربطه بطلابها
 *   - إنذارات الغياب: مين وصل الحد في كل مادة، مع إصدار الإنذار
 *
 * قاعدة الصفحات دي: مفيش أي زرار بيعدّل حضور — لا تسجيل، لا حذف، لا إغلاق، لا QR.
 */
const { esc, icon, layout, fmtTime, fmtDate, fmtDayShort, pct } = require('./views');

const READONLY_NOTE = 'شئون الطلاب: عرض فقط — التسجيل والتعديل لصاحب المحاضرة أو المدير.';

function statRow(cells) {
  return `<div class="stats">${cells.map(([ic, k, v, sub]) => `
    <div class="stat"><div class="k">${icon(ic)}${esc(k)}</div><div class="v num">${v}${sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`).join('')}</div>`;
}

function emptyBox(ic, text) {
  return `<div class="empty">${icon(ic)}<div>${esc(text)}</div></div>`;
}

/* =======================================================================
   قائمة الجلسات
   ======================================================================= */
function affairsSessionsPage({ user, sessions, lectures, filters, notice }) {
  const rows = sessions.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.title)}</div>
        <div class="cell-sub">${esc(s.lecture_code || '—')} · ${esc(s.hall || 'بدون قاعة')} · ${esc(s.owner_name || s.lecturer_name || '')}</div></td>
      <td class="nowrap">${fmtDayShort(s.opened_at)}<div class="cell-sub">${fmtTime(s.opened_at)}</div></td>
      <td class="nowrap"><b class="num">${s.present}</b> <span class="muted">من ${s.total}</span>
        <div class="cell-sub">${s.absent} غائب · ${pct(s.present, s.total)}%</div></td>
      <td class="nowrap"><span class="badge ${s.status === 'open' ? 'b-live' : 'b-mute'}">${s.status === 'open' ? 'مفتوحة' : 'منتهية'}</span>
        ${s.roster ? '' : '<div class="cell-sub">بدون كشف مادة</div>'}</td>
      <td class="nowrap">
        <a class="btn btn-o btn-sm" href="/affairs/attendance/${encodeURIComponent(s.id)}">${icon('eye')}الحضور</a>
        <a class="btn btn-g btn-sm" href="/affairs/attendance/${encodeURIComponent(s.id)}/export.csv">${icon('down')}</a>
      </td>
    </tr>`).join('');

  const open = sessions.filter((s) => s.status === 'open').length;
  return layout({
    title: 'الحضور', user, active: 'attendance', wide: true,
    body: `
    <div class="page-head">
      <div><h1>الحضور</h1>
        <p class="muted small">${sessions.length} جلسة · ${open} مفتوحة · ${sessions.length - open} منتهية — ${READONLY_NOTE}</p></div>
      <a class="btn btn-o btn-sm" href="/affairs/attendance/export.csv">${icon('down')}تصدير قائمة الجلسات</a>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    <div class="card">
      <div class="card-h">
        <form method="get" action="/affairs/attendance" class="row wrap" style="gap:8px">
          <select name="lecture">
            <option value="">كل المواد</option>
            ${lectures.map((l) => `<option value="${l.id}"${String(filters.lecture) === String(l.id) ? ' selected' : ''}>${esc(l.code)} — ${esc(l.name)}</option>`).join('')}
          </select>
          <select name="status">
            <option value="">كل الحالات</option>
            <option value="open"${filters.status === 'open' ? ' selected' : ''}>مفتوحة</option>
            <option value="closed"${filters.status === 'closed' ? ' selected' : ''}>منتهية</option>
          </select>
          <input name="q" value="${esc(filters.q || '')}" placeholder="ابحث في العنوان أو القاعة…"
            style="height:38px;border:1px solid var(--line2);border-radius:10px;padding:0 12px;width:220px">
          <button class="btn btn-o btn-sm" type="submit">تصفية</button>
        </form>
      </div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>المحاضرة</th><th>التاريخ</th><th>الحضور</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="empty">لا توجد جلسات مطابقة.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <p class="tiny muted" style="margin-top:12px">الغياب هنا = طالب في كشف المادة ومفيش له تسجيل في الجلسة.
      لو المادة لسه ملهاش كشف مرفوع، «الإجمالي» بيتحسب على كل الطلاب المفعّلين — ارفع كشف المادة من «كشوف المواد».</p>`
  });
}

/* =======================================================================
   حضور جلسة واحدة + الغائبين
   ======================================================================= */
function affairsSessionPage({ user, detail, notice }) {
  const { session, lecture, present, absent, outside, totals, roster } = detail;

  const presentRows = present.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num">${esc(s.id)}</div></td>
      <td class="nowrap">${esc(s.group_name || '—')}</td>
      <td class="nowrap">${s.record ? fmtTime(s.record.checked_at) : '—'}</td>
      <td class="nowrap tiny">${s.record ? (s.record.method === 'qr' ? 'QR' : 'يدوي') : ''}</td>
    </tr>`).join('');

  const absentRows = absent.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num">${esc(s.id)}</div></td>
      <td class="nowrap">${esc(s.group_name || '—')}</td>
      <td class="nowrap"><span class="badge b-bad">غائب</span></td>
    </tr>`).join('');

  const outsideRows = outside.map((r) => `
    <tr>
      <td><div class="cell-main">${esc(r.name)}</div><div class="cell-sub num">${esc(r.student_id)}</div></td>
      <td class="nowrap">${esc(r.group_name || '—')}</td>
      <td class="nowrap">${fmtTime(r.checked_at)}</td>
    </tr>`).join('');

  return layout({
    title: 'حضور الجلسة', user, active: 'attendance', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${esc(session.title)}</h1>
        <p class="muted small">${esc(lecture ? lecture.code + ' — ' + lecture.name : 'بدون مادة')} · ${esc(session.hall || 'بدون قاعة')}
          · ${fmtDayShort(session.opened_at)} ${fmtTime(session.opened_at)} · <span class="badge ${session.status === 'open' ? 'b-live' : 'b-mute'}">${session.status === 'open' ? 'مفتوحة' : 'منتهية'}</span></p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o btn-sm" href="/affairs/attendance/${encodeURIComponent(session.id)}/export.csv">${icon('down')}تصدير الجلسة</a>
        <a class="btn btn-o btn-sm" href="/affairs/attendance">${icon('arrow')}كل الجلسات</a>
      </div>
    </div>
    <div class="alert alert-warn">${icon('lock')}<span>${esc(READONLY_NOTE)}</span></div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${statRow([
      ['users', 'طلاب الكشف', totals.total, roster.enrolled ? '' : 'كل الطلاب'],
      ['check', 'حاضر', totals.present, totals.pct + '%'],
      ['alert', 'غائب', totals.absent, ''],
      ['list', 'خارج الكشف', totals.outside, 'اتسجلوا قبل رفع الكشف']
    ])}
    <div class="grid" style="margin-top:18px">
      <section class="card">
        <div class="card-h"><h3>${icon('check')}الحاضرون</h3><span class="pill">${totals.present}</span></div>
        <div class="card-b" style="padding:0;max-height:520px;overflow:auto">
          <table class="table compact">
            <thead><tr><th>الطالب</th><th>المجموعة</th><th>الوقت</th><th>الطريقة</th></tr></thead>
            <tbody>${presentRows || '<tr><td colspan="4" class="empty">محدش سجّل حضور لسه.</td></tr>'}</tbody>
          </table>
        </div>
      </section>
      <aside class="card">
        <div class="card-h"><h3>${icon('alert')}الغائبون</h3><span class="pill">${totals.absent}</span></div>
        <div class="card-b" style="padding:0;max-height:520px;overflow:auto">
          <table class="table compact">
            <thead><tr><th>الطالب</th><th>المجموعة</th><th>الحالة</th></tr></thead>
            <tbody>${absentRows || '<tr><td colspan="3" class="empty">مفيش غائبين.</td></tr>'}</tbody>
          </table>
        </div>
      </aside>
    </div>
    ${outsideRows ? `
    <div class="card" style="margin-top:18px">
      <div class="card-h"><h3>${icon('alert')}حضور خارج كشف المادة (${totals.outside})</h3>
        <span class="pill">مراجعة</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>الطالب</th><th>المجموعة</th><th>الوقت</th></tr></thead>
          <tbody>${outsideRows}</tbody>
        </table>
      </div>
      <div class="card-b" style="border-top:1px solid var(--line)">
        <p class="tiny muted">الطلاب دول سجّلوا حضورهم وهم مش في كشف المادة — غالبًا الكشف اترفع بعد الجلسة أو فيه نقص. الحضور نفسه مش بيتغيّر من هنا.</p>
      </div>
    </div>` : ''}
    <p class="tiny muted" style="margin-top:14px">${roster.enrolled ? 'القائمة دي كشف المادة المرفوع.' : 'المادة لسه ملهاش كشف، فالقائمة كل الطلاب المفعّلين.'}</p>`
  });
}

/* =======================================================================
   كشوف المواد
   ======================================================================= */
function affairsRostersPage({ user, lectures, conflicts, notice }) {
  const rows = lectures.map((l) => `
    <tr>
      <td class="num nowrap">${esc(l.code)}</td>
      <td><div class="cell-main">${esc(l.name)}</div><div class="cell-sub">${esc(l.owner_name || 'بدون عضو هيئة تدريس')}</div></td>
      <td class="nowrap">${l.roster_count ? `<b class="num">${l.roster_count}</b> طالب` : '<span class="badge b-warn">مفيش كشف</span>'}</td>
      <td class="nowrap tiny muted">${l.closed_count} جلسة منتهية / ${l.sessions_count}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/roster/${l.id}">${icon('users')}الكشف</a></td>
    </tr>`).join('');

  return layout({
    title: 'كشوف المواد', user, active: 'rosters', wide: true,
    body: `
    <div class="page-head">
      <div><h1>كشوف المواد</h1>
        <p class="muted small">كشف الطلاب بيترفع لكل مادة على حدة — والاستيراد هو اللي بيعمل الحسابات.
          عضو هيئة التدريس مش بيقدر يرفع كشوف.</p></div>
      <a class="btn btn-o btn-sm" href="/affairs">${icon('users')}حسابات الطلاب</a>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    <div class="card">
      <div class="card-h"><h3>${icon('book')}المواد</h3><span class="pill">${lectures.length}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>الكود</th><th>المادة</th><th>كشف المادة</th><th>الجلسات</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="empty">مفيش مواد بعد — المدير هو اللي بيضيف المواد.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    ${conflictsBlock(conflicts)}`
  });
}

function conflictsBlock(conflicts) {
  if (!conflicts || !conflicts.length) return '';
  const rows = conflicts.map((c) => `
    <tr>
      <td><div class="cell-main">${esc(c.student_name || c.student_id)}</div><div class="cell-sub num">${esc(c.student_id)}</div></td>
      <td class="nowrap tiny">${esc(c.lecture_code || '—')}</td>
      <td class="tiny">${esc(c.kind === 'name' ? 'الاسم مختلف' : 'رقم جامعي مختلف')}</td>
      <td class="tiny"><div>المسجّل: <b>${esc(c.kept_value || '')}</b></div><div class="muted">في الكشف: ${esc(c.roster_value || '')}</div></td>
      <td class="nowrap tiny muted">${esc(fmtDayShort(c.created_at))}</td>
      <td class="nowrap">
        <form method="post" action="/affairs/conflicts/${c.id}/resolve" style="display:inline">
          <button class="btn btn-o btn-sm">تمت المراجعة</button></form>
      </td>
    </tr>`).join('');
  return `
  <div class="card" style="margin-top:18px;border-color:#f6d9a8">
    <div class="card-h"><h3>${icon('alert')}فروق محتاجة مراجعة (${conflicts.length})</h3>
      <span class="pill">من استيراد الكشوف</span></div>
    <div class="card-b" style="padding:0;max-height:420px;overflow:auto">
      <table class="table compact">
        <thead><tr><th>الطالب</th><th>المادة</th><th>نوع الفرق</th><th>الفرق</th><th>التاريخ</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="card-b" style="border-top:1px solid var(--line)">
      <p class="tiny muted">الاسم المسجّل مش بيتغيّر من الكشف — لو الاسم في الكشف هو الصح، عدّله من صفحة الطالب.
        ولو الرقم الجامعي في الكشف هو الصح، راجع الحسابين قبل أي تعديل.</p>
    </div>
  </div>`;
}

/* =======================================================================
   كشف مادة واحدة + رفع الكشف
   ======================================================================= */
function rosterSummary(summary) {
  if (!summary) return '';
  const parts = [];
  if (summary.added) parts.push(`${summary.added} حساب جديد`);
  if (summary.existingStudent) parts.push(`${summary.existingStudent} طالب موجود — اتضافت له المادة`);
  if (summary.mergedByNid) parts.push(`${summary.mergedByNid} طالب اتطابق بالرقم القومي`);
  if (summary.updated) parts.push(`${summary.updated} معدّل`);
  if (summary.unchanged) parts.push(`${summary.unchanged} بدون تغيير`);
  if (summary.nameConflicts) parts.push(`${summary.nameConflicts} اسم مختلف محفوظ زي ما هو`);
  const rejected = summary.errors || [];
  const merged = summary.duplicates || [];
  if (merged.length) parts.push(`${merged.length} مكرر في الملف`);
  if (rejected.length) parts.push(`${rejected.length} مرفوض`);

  return `
  <div class="alert alert-ok" style="margin-top:12px">${icon('check')}
    <div><b>نتيجة الاستيراد:</b> ${parts.join(' · ') || 'مفيش تغيير'}
      ${summary.enrollmentsAdded ? ` · <b>${summary.enrollmentsAdded} ربط جديد بالمادة</b>` : ''}</div></div>
  ${summary.existingStudent ? `<div class="alert alert-warn">${icon('users')}<span>${summary.existingStudent} طالب كان لهم حساب بالفعل — اتربطوا بالمادة من غير ما يتعمل لهم حساب تاني.</span></div>` : ''}
  ${summary.nameConflicts ? `<div class="alert alert-warn">${icon('alert')}<span>${summary.nameConflicts} طالب الاسم في الكشف مختلف عن المسجّل — الاسم المسجّل اتحفظ زي ما هو، والفرق ظاهر في «فروق محتاجة مراجعة».</span></div>` : ''}
  ${rejected.length ? `
    <div class="card" style="margin-top:12px;border-color:#f6c9c9">
      <div class="card-h"><h3>صفوف لم تُضف (${rejected.length})</h3></div>
      <div class="card-b" style="padding:0;max-height:280px;overflow:auto">
        <table class="table compact">
          <thead><tr><th>سطر</th><th>السبب</th><th>المحتوى</th></tr></thead>
          <tbody>${rejected.map((e) => `<tr><td class="num">${e.row}</td><td>${esc(e.message)}</td>
            <td class="tiny muted mono" dir="ltr">${esc(String(e.raw || '').slice(0, 90))}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </div>` : ''}`;
}

function affairsRosterPage({ user, lecture, roster, summary, notice }) {
  const rows = roster.map((r) => `
    <tr class="${r.status === 'active' ? '' : 'row-off'}">
      <td><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc(r.roster_name && r.roster_name !== r.name ? 'في الكشف: ' + r.roster_name : '')}</div></td>
      <td class="num nowrap">${esc(r.id)}</td>
      <td class="nowrap">${esc(r.group_label || '—')}</td>
      <td class="nowrap">${r.status === 'active' ? '<span class="badge b-ok">مفعّل</span>' : '<span class="badge b-warn">' + esc(r.status) + '</span>'}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/affairs/${encodeURIComponent(r.id)}/edit">تعديل</a></td>
    </tr>`).join('');

  return layout({
    title: 'كشف المادة', user, active: 'rosters', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${esc(lecture.code)} — ${esc(lecture.name)}</h1>
        <p class="muted small">${roster.length} طالب في الكشف · الاستيراد بيعمل الحسابات ويربطها بالمادة</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o btn-sm" href="/affairs/roster/${lecture.id}/export.csv">${icon('down')}تصدير الكشف</a>
        <a class="btn btn-o btn-sm" href="/affairs/rosters">${icon('arrow')}كل الكشوف</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    <div class="card" style="margin-bottom:18px">
      <div class="card-h"><h3>${icon('users')}رفع كشف المادة</h3><span class="pill">CSV أو Excel</span></div>
      <div class="card-b">
        <form method="post" action="/affairs/roster/${lecture.id}/import" class="stu-form" id="roster-form">
          <input type="hidden" name="lecture_id" value="${lecture.id}">
          <div class="field"><label>ملف الكشف</label>
            <input type="file" id="roster-file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
            <span class="hint">نفس أعمدة كشف الكلية: academic_number, name, level, national_id, mobile (أو الأسماء العربية).</span></div>
          <input type="hidden" name="filebase64" id="roster-b64">
          <input type="hidden" name="filename" id="roster-name">
          <div class="field"><label>أو الصق الصفوف</label>
            <textarea name="csv" id="roster-text" rows="4" placeholder="20231001,مريم أحمد عبد الله,الفرقة الثانية — أ,30501010112345"></textarea></div>
          <div class="row" style="gap:8px">
            <button class="btn btn-p" type="submit">${icon('plus')}ارفع واربط بالمادة</button>
            <a class="btn btn-o btn-sm" href="/affairs/roster/sample.csv">${icon('down')}نموذج CSV</a>
          </div>
        </form>
        ${rosterSummary(summary)}
        <p class="tiny muted" style="margin-top:12px">الطالب اللي له حساب بالفعل (نفس الرقم الجامعي أو نفس الرقم القومي) بيتضاف للمادة من غير حساب جديد.
          الاسم المسجّل ما بيتغيّرش من الكشف.</p>
      </div>
    </div>
    <div class="card">
      <div class="card-h"><h3>${icon('users')}طلاب المادة</h3><span class="pill">${roster.length}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>الطالب</th><th>الرقم الجامعي</th><th>المجموعة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="empty">الكشف فاضي — ارفع ملف الكشف الأول.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <script src="/roster.js" defer></script>`
  });
}

/* =======================================================================
   إنذارات الغياب
   ======================================================================= */
function affairsWarningsPage({ user, report, lectureFilter, notice, error, autoWarnings = [] }) {
  const groups = report.groups.filter((g) => !lectureFilter || String(g.lecture.id) === String(lectureFilter));

  const block = (g) => {
    if (g.skipped) {
      return `
      <div class="card" style="margin-bottom:16px">
        <div class="card-h"><h3>${esc(g.lecture.code)} — ${esc(g.lecture.name)}</h3>
          <span class="badge b-warn">مفيش كشف</span></div>
        <div class="card-b">${emptyBox('users', 'المادة دي ملهاش كشف مرفوع، فمفيش قائمة طلاب تتحسب عليها الإنذارات — ارفع الكشف من «كشوف المواد».')}</div>
      </div>`;
    }
    const rows = g.students.map((s) => `
      <tr>
        <td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num">${esc(s.student_id)}</div></td>
        <td class="nowrap">${esc(s.group_name || '—')}</td>
        <td class="nowrap"><b class="num">${s.absences}</b> <span class="muted">غياب</span></td>
        <td class="tiny">${s.dates.slice(0, 6).map((d) => fmtDayShort(d)).join(' · ')}${s.dates.length > 6 ? ' …' : ''}</td>
        <td class="nowrap">${s.issued_at
          ? `<span class="badge b-ok">اتصدر ${esc(fmtDayShort(s.issued_at))}</span>`
          : '<span class="badge b-warn">لم يُصدر</span>'}</td>
        <td class="nowrap">
          ${s.issued_at
            ? `<form method="post" action="/affairs/warnings/${g.lecture.id}/${encodeURIComponent(s.student_id)}/unissue" style="display:inline">
                <button class="btn btn-o btn-sm">تراجع</button></form>`
            : `<form method="post" action="/affairs/warnings/${g.lecture.id}/${encodeURIComponent(s.student_id)}/issue" style="display:inline">
                <button class="btn btn-p btn-sm">${icon('check')}تسجيل إصدار الإنذار</button></form>`}
        </td>
      </tr>`).join('');

    return `
    <div class="card" style="margin-bottom:16px">
      <div class="card-h">
        <h3>${esc(g.lecture.code)} — ${esc(g.lecture.name)}</h3>
        <div class="row" style="gap:8px">
          <span class="pill">${g.students.length} طالب وصلوا الحد</span>
          <span class="pill">${g.closedSessions} جلسة منتهية</span>
        </div>
      </div>
      <div class="card-b" style="padding:0">
        ${g.students.length ? `<table class="table compact">
          <thead><tr><th>الطالب</th><th>المجموعة</th><th>الغياب</th><th>تواريخ الغياب</th><th>الإنذار</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table>`
        : emptyBox('check', `محدش وصل ${report.threshold} غياب في المادة دي لسه.`)}
      </div>
    </div>`;
  };

  const lectures = report.groups.map((g) => g.lecture);

  /* الإنذارات الآلية بالنِسب (١٠٪ / ٢٥٪) — بتتعمل لوحدها أول ما النسبة تعدّي الحد */
  const autoRows = (autoWarnings || []).map((w) => `
    <tr>
      <td><div class="cell-main">${esc(w.student_name || '—')}</div><div class="cell-sub num">${esc(w.student_id)}</div></td>
      <td class="tiny">${esc(w.lecture_code || '')} — ${esc(w.lecture_name || '')}</td>
      <td class="nowrap"><span class="badge ${w.level === 'deprive' ? 'b-bad' : 'b-warn'}">${w.level === 'deprive' ? 'حرمان' : 'إنذار'}</span></td>
      <td class="nowrap num"><b>${w.pct}%</b></td>
      <td class="nowrap tiny">${esc(String(w.created_at || '').slice(0, 10))}</td>
      <td class="nowrap">${w.letter_id ? `<a class="btn btn-o btn-sm" href="/affairs/letters/${w.letter_id}.pdf" target="_blank">${icon('eye')}الخطاب</a>` : '—'}</td>
    </tr>`).join('');

  const autoBlock = `
    <div class="card" style="margin-bottom:18px">
      <div class="card-h"><h3>${icon('alert')}إنذارات تلقائية بالنِسب</h3>
        <span class="pill">${(autoWarnings || []).length} سجل</span></div>
      <div class="card-b" style="overflow-x:auto">
        ${autoRows ? `<table class="table compact">
          <thead><tr><th>الطالب</th><th>المادة</th><th>النوع</th><th>النسبة</th><th>التاريخ</th><th>الخطاب</th></tr></thead>
          <tbody>${autoRows}</tbody></table>`
    : '<p class="muted small">مفيش إنذارات تلقائية لسه — بتتعمل لوحدها أول ما النسبة تعدّي ١٠٪ أو ٢٥٪.</p>'}
      </div>
    </div>`;

  return layout({
    title: 'إنذارات الغياب', user, active: 'warnings', wide: true,
    body: `
    <div class="page-head">
      <div><h1>إنذارات الغياب</h1>
        <p class="muted small">الطلاب اللي وصلوا <b>${report.threshold}</b> غياب أو أكتر في مادة.
          ${report.total} إنذار مستحق · ${report.issued} اتصدر · ${report.pending} لسه</p></div>
      <a class="btn btn-o btn-sm" href="/affairs/warnings/export.csv${lectureFilter ? '?lecture=' + encodeURIComponent(lectureFilter) : ''}">${icon('down')}تصدير الإنذارات</a>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    ${autoBlock}
    <div class="card" style="margin-bottom:18px">
      <div class="card-h"><h3>${icon('alert')}حد الإنذار</h3><span class="pill">الافتراضي ٣</span></div>
      <div class="card-b">
        <form method="post" action="/affairs/warnings/threshold" class="row wrap" style="gap:8px;align-items:flex-end">
          <div class="field" style="max-width:160px"><label>عدد الغياب</label>
            <input name="threshold" type="number" min="1" max="30" value="${report.threshold}" required></div>
          <div class="field" style="max-width:240px"><label>المادة</label>
            <select name="lecture">
              <option value="">كل المواد</option>
              ${lectures.map((l) => `<option value="${l.id}"${String(lectureFilter) === String(l.id) ? ' selected' : ''}>${esc(l.code)}</option>`).join('')}
            </select></div>
          <button class="btn btn-p" type="submit">${icon('check')}حفظ الحد</button>
        </form>
        <p class="tiny muted" style="margin-top:8px">القائمة بتتحسب لحظيًا: أي غياب جديد بيظهر على طول، وأي حضور اتسجل بيرجّع الطالب تحت الحد.
          الغياب بيتحسب من الجلسات <b>المنتهية</b> بس — الجلسة المفتوحة بتتحسب بعد ما المحاضر يقفلها.</p>
      </div>
    </div>
    ${groups.length ? groups.map(block).join('') : `<div class="card"><div class="card-b">${emptyBox('book', 'مفيش مواد لسه.')}</div></div>`}
    <p class="tiny muted" style="margin-top:14px">«تسجيل إصدار الإنذار» بيحفظ إن الإنذار اتبلّغ للطالب في التاريخ ده — القائمة نفسها مش بتتشال، عشان تفضل شايف مين اتخطى الحد.</p>`
  });
}

module.exports = {
  affairsSessionsPage, affairsSessionPage, affairsRostersPage, affairsRosterPage, affairsWarningsPage,
  conflictsBlock, rosterSummary, READONLY_NOTE
};
