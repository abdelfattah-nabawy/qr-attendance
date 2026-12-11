'use strict';
/**
 * صفحات v5: تقارير الحضور (قابلة للطباعة) + الجدول الأسبوعي.
 *
 * قاعدة التقارير: كل الأرقام محسوبة على الجلسات المنتهية بس، والصفحة نفسها
 * مصممة تتطبع على A4 من المتصفح (زر «طباعة») أو تتحمّل PDF جاهز.
 */
const { esc, icon, layout, fmtDate, fmtDayShort, fmtTime, pct } = require('./views');

function statRow(cells) {
  return `<div class="stats">${cells.map(([ic, k, v, sub]) => `
    <div class="stat"><div class="k">${icon(ic)}${esc(k)}</div><div class="v num">${v}${sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`).join('')}</div>`;
}

/* =======================================================================
   قائمة التقارير — مادة مادة
   ======================================================================= */
function reportsListPage({ user, rows, notice = null, base = '/affairs/reports' }) {
  const body = rows.map((r) => `
    <tr>
      <td><div class="cell-main">${esc(r.lecture.code)} — ${esc(r.lecture.name)}</div>
        <div class="cell-sub">${esc(r.lecture.owner_name || 'من غير عضو هيئة تدريس')}</div></td>
      <td class="nowrap num">${r.closed}</td>
      <td class="nowrap num">${r.roster}</td>
      <td class="nowrap">${r.avgPct == null ? '<span class="muted">—</span>' : `<b class="num">${r.avgPct}%</b>
        <div class="bar" style="margin-top:4px"><i style="width:${r.avgPct}%"></i></div>`}</td>
      <td class="nowrap">${r.atLimit ? `<span class="badge b-bad">${r.atLimit} طالب</span>` : '<span class="badge b-mute">مفيش</span>'}</td>
      <td class="nowrap">
        <a class="btn btn-o btn-sm" href="${base}/${r.lecture.id}">${icon('chart')}التقرير</a>
        <a class="btn btn-g btn-sm" href="${base}/${r.lecture.id}/sheet.pdf">${icon('down')}PDF</a>
      </td>
    </tr>`).join('');

  return layout({
    title: 'تقارير الحضور', user, active: 'reports', wide: true,
    body: `
    <div class="page-head">
      <div><h1>تقارير الحضور</h1>
        <p class="muted small">نسبة حضور كل طالب في كل مادة، ومين وصل حد الغياب — جاهز للطباعة.</p></div>
    </div>
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>كشف فرقة (Excel)</h3><span class="pill">نسبة كل طالب في مواد فرقته</span></div>
      <div class="card-b">
        <div class="row wrap" style="gap:8px">
          ${[1, 2, 3, 4].map((lv) => `<a class="btn btn-o btn-sm" href="/affairs/level/${lv}/export.xlsx">${icon('down')}الفرقة ${['الأولى', 'التانية', 'التالتة', 'الرابعة'][lv - 1]}</a>`).join('')}
        </div>
        <p class="tiny muted" style="margin-top:8px">الفرقة بتتحدد من كشف الكلية وقت الاستيراد (الفرقة الأولى/التانية/التالتة/الرابعة).</p>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    <div class="card">
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>المادة</th><th>محاضرات محسوبة</th><th>طلاب الكشف</th><th>متوسط الحضور</th><th>وصلوا الحد</th><th></th></tr></thead>
          <tbody>${body || '<tr><td colspan="6" class="empty">مفيش مواد لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <p class="tiny muted" style="margin-top:12px">الحساب على الجلسات المنتهية فقط. المادة اللي لسه ملهاش كشف طلاب مش بيظهر لها تقرير.</p>`
  });
}

/* =======================================================================
   تقرير مادة واحد — صفحة للطباعة
   ======================================================================= */
function courseReportPage({ user, report, base = '/affairs/reports', notice = null }) {
  const { lecture, students, atLimit, sessions, summary, threshold } = report;

  const rows = students.map((s, i) => `
    <tr class="${s.status !== 'ok' ? 'row-warn' : ''}">
      <td class="num nowrap">${i + 1}</td>
      <td class="num nowrap">${esc(s.id)}</td>
      <td><div class="cell-main">${esc(s.name)}</div></td>
      <td class="nowrap">${esc(s.group_name || '—')}</td>
      <td class="num nowrap">${s.present}</td>
      <td class="num nowrap">${s.absent}</td>
      <td class="nowrap" style="min-width:120px">
        <div class="row" style="gap:6px;align-items:center">
          <b class="num" style="min-width:38px">${s.pct}%</b>
          <div class="bar grow"><i style="width:${s.pct}%"></i></div>
        </div>
      </td>
      <td class="nowrap"><span class="badge ${s.statusBadge || 'b-ok'}">${esc(s.statusLabel || 'منتظم')}</span></td>
      <td class="num nowrap">${s.absencePct}%</td>
    </tr>`).join('');

  const limitRows = atLimit.map((s) => `
    <tr>
      <td class="num nowrap">${esc(s.id)}</td>
      <td>${esc(s.name)}</td>
      <td class="nowrap">${esc(s.group_name || '—')}</td>
      <td class="num nowrap">${s.absent}</td>
      <td class="nowrap tiny">${s.absenceDates.map((d) => fmtDayShort(d)).join(' · ') || '—'}</td>
    </tr>`).join('');

  return layout({
    title: 'تقرير مادة', user, active: 'reports', wide: true, bodyClass: 'printable',
    body: `
    <div class="page-head noprint">
      <div><h1>تقرير حضور مادة</h1>
        <p class="muted small">${esc(lecture.code)} — ${esc(lecture.name)} · ${sessions.closed} محاضرة محسوبة · حد الغياب ${threshold}</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-p btn-sm" href="${base}/${lecture.id}/sheet.pdf">${icon('down')}تحميل PDF</a>
        <a class="btn btn-o btn-sm" href="${base}/${lecture.id}/export.csv">${icon('down')}CSV</a>
        <button class="btn btn-o btn-sm" type="button" onclick="window.print()">${icon('list')}طباعة</button>
        <a class="btn btn-g btn-sm" href="${base}">${icon('arrow')}كل التقارير</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok noprint">${icon('check')}<span>${esc(notice)}</span></div>` : ''}

    <div class="sheet-head">
      <div class="sheet-org">كلية التمريض · حضور</div>
      <h2>كشف حضور مادة دراسية</h2>
      <div class="sheet-meta">
        <span>المادة: ${esc(lecture.name)}</span>
        <span>الكود: ${esc(lecture.code)}</span>
        <span>عضو هيئة التدريس: ${esc(lecture.owner_name || lecture.lecturer || '—')}</span>
        <span>المحاضرات المحسوبة: ${sessions.closed}</span>
        <span>حد الغياب: ${threshold}</span>
        <span>التاريخ: ${fmtDate(new Date().toISOString())}</span>
      </div>
    </div>

    ${statRow([
      ['users', 'طلاب المادة', students.length, ''],
      ['chart', 'متوسط الحضور', summary.avgPct + '%', ''],
      ['alert', 'إنذارات/حرمان مستحق', atLimit.length, 'حسب نِسب اللائحة'],
      ['clock', 'جلسات مفتوحة', sessions.open, 'غير محسوبة']
    ])}

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('list')}حضور الطلاب</h3><span class="pill">${students.length} طالب</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>م</th><th>الرقم الجامعي</th><th>اسم الطالب</th><th>المجموعة</th><th>حضور</th><th>غياب</th><th>حضور %</th><th>الحالة</th><th>غياب %</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="9" class="empty">المادة لسه ملهاش كشف طلاب.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    ${atLimit.length ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('alert')}الطلاب اللي وصلوا حد الغياب</h3><span class="pill">${atLimit.length}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>الرقم الجامعي</th><th>الاسم</th><th>المجموعة</th><th>عدد الغياب</th><th>تواريخ الغياب</th></tr></thead>
          <tbody>${limitRows}</tbody>
        </table>
      </div>
    </div>` : '<p class="tiny muted" style="margin-top:12px">مفيش طالب وصل حد الغياب في المادة دي.</p>'}

    <div class="sign-lines">
      <div><span>توقيع عضو هيئة التدريس</span></div>
      <div><span>توقيع شئون الطلاب</span></div>
      <div><span>اعتماد العميد</span></div>
    </div>`
  });
}

/* =======================================================================
   الجدول الأسبوعي
   ======================================================================= */
function timetablePage({ user, slots, lectures, notice = null, error = null, today = null, base = '/timetable' }) {
  const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

  const rows = slots.map((s) => `
    <tr>
      <td class="nowrap"><b>${esc(s.day_name)}</b></td>
      <td class="nowrap num">${esc(s.start_time)}${s.end_time ? ' — ' + esc(s.end_time) : ''}</td>
      <td><div class="cell-main">${esc(s.lecture_code)} — ${esc(s.lecture_name)}</div>
        <div class="cell-sub">${esc(s.owner_name || 'من غير عضو هيئة تدريس')}</div></td>
      <td class="nowrap">${esc(s.kind || 'نظري')}</td>
      <td class="nowrap num">${Number(s.hours) > 0 ? Number(s.hours) : 1}</td>
      <td class="nowrap">${esc(s.hall || '—')}</td>
      <td class="nowrap">${s.active ? '<span class="badge b-ok">مفعّل</span>' : '<span class="badge b-mute">موقوف</span>'}</td>
      <td class="nowrap noprint">
        <form method="post" action="${base}/${s.id}/toggle" style="display:inline">
          <button class="btn btn-g btn-sm" type="submit">${s.active ? 'إيقاف' : 'تفعيل'}</button>
        </form>
        <form method="post" action="${base}/${s.id}/delete" style="display:inline">
          <button class="btn btn-g btn-sm" type="submit" title="حذف">${icon('trash')}</button>
        </form>
      </td>
    </tr>`).join('');

  return layout({
    title: 'الجدول الأسبوعي', user, active: 'timetable', wide: true,
    body: `
    <div class="page-head">
      <div><h1>الجدول الأسبوعي</h1>
        <p class="muted small">حدّد مواعيد المحاضرات الثابتة، والجلسة بتفتح لوحدها في ميعادها — مش محتاج تفتحها بإيدك.
          تقدر دايمًا تفتح جلسة إضافية من «جلساتي».</p></div>
      <div class="row" style="gap:8px">
        ${user && user.role === 'admin' ? `<a class="btn btn-o btn-sm" href="/admin/timetable/import">${icon('plus')}استيراد الجدول من ملف</a>` : ''}
        ${today ? `<div class="pill">النهاردة ${esc(today)}</div>` : ''}
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}

    <div class="card">
      <div class="card-h"><h3>${icon('plus')}إضافة ميعاد</h3></div>
      <div class="card-b">
        <form method="post" action="${base}" class="row wrap" style="gap:10px;align-items:flex-end">
          <div class="field" style="min-width:220px"><label>المادة</label>
            <select name="lecture_id" required>
              <option value="">اختار المادة</option>
              ${lectures.map((l) => `<option value="${l.id}">${esc(l.code)} — ${esc(l.name)}</option>`).join('')}
            </select></div>
          <div class="field"><label>اليوم</label>
            <select name="day_of_week" required>
              ${DAY_NAMES.map((d, i) => `<option value="${i}">${d}</option>`).join('')}
            </select></div>
          <div class="field"><label>من</label><input name="start_time" type="time" required value="08:30"></div>
          <div class="field"><label>إلى</label><input name="end_time" type="time" value="10:00"></div>
          <div class="field"><label>القاعة</label><input name="hall" placeholder="مدرج أ" maxlength="60"></div>
          <div class="field"><label>النوع</label>
            <select name="kind">
              <option value="نظري">نظري</option>
              <option value="عملي">عملي</option>
              <option value="إكلينيكي">إكلينيكي</option>
            </select></div>
          <div class="field" style="max-width:110px"><label>عدد الساعات</label>
            <input name="hours" type="number" min="0.5" max="12" step="0.5" value="2"></div>
          <button class="btn btn-p" type="submit">${icon('plus')}إضافة</button>
        </form>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('cal')}المواعيد</h3><span class="pill">${slots.length}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>اليوم</th><th>الوقت</th><th>المادة</th><th>النوع</th><th>الساعات</th><th>القاعة</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">مفيش مواعيد لسه — ضيف أول ميعاد من الفورم فوق.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <p class="tiny muted" style="margin-top:12px">الجلسة بتفتح تلقائيًا خلال أول ${20} دقيقة من ميعاد البداية، وبتتقفل لوحدها بعد النهاية.
      المواد اللي من غير عضو هيئة تدريس مسند مش بتفتح تلقائيًا.</p>`
  });
}

module.exports = { reportsListPage, courseReportPage, timetablePage, statRow };
