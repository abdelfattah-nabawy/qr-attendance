'use strict';
/**
 * واجهات التدريب الإكلينيكي: ورديات، كشف الوردية وتوقيع المشرف، ساعات الطالب، وتقارير الأقسام.
 */
const { layout, esc, icon, fmtDayShort } = require('./views');

const emptyBox = (ic, text) => `<div class="empty">${icon(ic)}<div>${esc(text)}</div></div>`;

const KINDS = ['إكلينيكي'];

function shiftsPage({ user, shifts, lectures = [], notice = null, error = null, base = '/clinical' }) {
  const rows = shifts.map((s) => `
    <tr>
      <td class="nowrap"><b>${esc(s.shift_date)}</b><div class="cell-sub">${esc(s.start_time || '')}${s.end_time ? ' — ' + esc(s.end_time) : ''}</div></td>
      <td><div class="cell-main">${esc(s.lecture_code)} — ${esc(s.lecture_name)}</div>
        <div class="cell-sub">${esc(s.group_name || 'كل الكشف')}</div></td>
      <td><div class="cell-main">${esc(s.hospital)}</div><div class="cell-sub">${esc(s.ward || '—')}</div></td>
      <td class="nowrap num">${Number(s.hours) || 0} ساعة</td>
      <td class="nowrap">${esc(s.supervisor_name || '—')}</td>
      <td class="nowrap num">${s.present || 0} / ${s.roster || 0}</td>
      <td class="nowrap">${s.status === 'signed'
        ? `<span class="badge b-ok">موقّعة ${esc(String(s.signed_at || '').slice(0, 10))}</span>`
        : '<span class="badge b-warn">مفتوحة</span>'}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="${base}/${s.id}">${icon('eye')}الوردية</a></td>
    </tr>`).join('');

  return layout({
    title: 'التدريب الإكلينيكي', user, active: 'clinical', wide: true,
    body: `
    <div class="page-head">
      <div><h1>التدريب الإكلينيكي</h1>
        <p class="muted small">ورديات في المستشفى، المشرف بيسجّل الحضور ويوقّع في آخر الوردية، والساعات بتتراكم لكل طالب.</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-p btn-sm" href="${base}/new">${icon('plus')}وردية جديدة</a>
        <a class="btn btn-o btn-sm" href="/affairs/clinical">${icon('chart')}تقرير الأقسام</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card">
      <div class="card-h"><h3>${icon('cal')}الورديات</h3><span class="pill">${shifts.length}</span></div>
      <div class="card-b" style="padding:0">
        ${shifts.length ? `<table class="table compact">
          <thead><tr><th>التاريخ</th><th>المادة</th><th>المستشفى / القسم</th><th>الساعات</th><th>المشرف</th><th>الحضور</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table>`
    : `<div class="card-b">${emptyBox('cal', 'مفيش ورديات لسه — ابدأ أول وردية من الزر فوق.')}</div>`}
      </div>
    </div>`
  });
}

function newShiftPage({ user, lectures = [], notice = null, error = null, base = '/clinical' }) {
  return layout({
    title: 'وردية إكلينيكية جديدة', user, active: 'clinical',
    body: `
    <div class="page-head">
      <div><h1>وردية إكلينيكية جديدة</h1>
        <p class="muted small">اختار المادة والمستشفى والقسم، والساعات بتتحسب من وقت البداية والنهاية.</p></div>
      <a class="btn btn-o" href="${base}">رجوع</a>
    </div>
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card">
      <div class="card-b">
        <form method="post" action="${base}" class="form-grid">
          <div class="field"><label>المادة</label>
            <select name="lecture_id" required>${lectures.map((l) => `<option value="${l.id}">${esc(l.code)} — ${esc(l.name)}</option>`).join('')}</select></div>
          <div class="field"><label>التاريخ</label><input name="shift_date" type="date" required></div>
          <div class="field"><label>من</label><input name="start_time" type="time" value="08:00"></div>
          <div class="field"><label>إلى</label><input name="end_time" type="time" value="14:00"></div>
          <div class="field"><label>المستشفى</label><input name="hospital" placeholder="مستشفى الجامعة" required></div>
          <div class="field"><label>القسم / الجناح</label><input name="ward" placeholder="باطنة — الدور الثالث"></div>
          <div class="field"><label>المشرف</label><input name="supervisor_name" placeholder="اسم مشرف الوردية"></div>
          <div class="field"><label>المجموعة (اختياري)</label><input name="group_name" placeholder="الفرقة الثالثة — أ"></div>
          <div class="field" style="grid-column:1/-1"><button class="btn btn-p" type="submit">${icon('check')}حفظ الوردية</button></div>
        </form>
      </div>
    </div>`
  });
}

function shiftPage({ user, shift, roster = [], notice = null, error = null, base = '/clinical' }) {
  const marked = new Set(roster.filter((r) => r.mark && Number(r.mark.present) === 1).map((r) => r.id));
  const rows = roster.map((r, i) => `
    <tr class="${marked.has(r.id) ? 'row-on' : ''}">
      <td class="num">${i + 1}</td>
      <td><label class="chk" style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="students" value="${esc(r.id)}"${marked.has(r.id) ? ' checked' : ''}${shift.status === 'signed' ? ' disabled' : ''}>
        <span class="cell-main">${esc(r.name)}</span></label>
        <div class="cell-sub num">${esc(r.id)}</div></td>
      <td class="tiny">${esc(r.group_name || '—')}</td>
      <td class="nowrap">${marked.has(r.id) ? '<span class="badge b-ok">حاضر</span>' : '<span class="badge b-mute">غائب</span>'}</td>
    </tr>`).join('');

  return layout({
    title: 'وردية ' + shift.shift_date, user, active: 'clinical', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${esc(shift.lecture_code)} — وردية ${esc(shift.shift_date)}</h1>
        <p class="muted small">${esc(shift.hospital)}${shift.ward ? ' · ' + esc(shift.ward) : ''} · ${esc(shift.start_time || '')}${shift.end_time ? ' — ' + esc(shift.end_time) : ''} · ${Number(shift.hours) || 0} ساعة
          · المشرف ${esc(shift.supervisor_name || '—')}</p></div>
      <a class="btn btn-o" href="${base}">رجوع</a>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card">
      <div class="card-h"><h3>${icon('users')}كشف الوردية</h3>
        <span class="pill">${marked.size} حاضر من ${roster.length}</span></div>
      <div class="card-b">
        ${shift.status === 'signed'
    ? `<div class="alert alert-ok">${icon('check')}<span>الوردية موقّعة من ${esc(shift.signed_by_name || 'المشرف')} في ${esc(String(shift.signed_at || '').slice(0, 16).replace('T', ' '))} — الساعات اتحسبت للطلاب.</span></div>`
    : `<form method="post" action="${base}/${shift.id}/attendance">
          <div style="max-height:60vh;overflow:auto">
            <table class="table compact"><thead><tr><th>#</th><th>الطالب</th><th>المجموعة</th><th>الحالة</th></tr></thead>
              <tbody>${rows || '<tr><td colspan="4" class="empty">مفيش طلاب في كشف المادة.</td></tr>'}</tbody></table>
          </div>
          <div class="row wrap" style="gap:8px;margin-top:12px;align-items:flex-end">
            <div class="field" style="max-width:260px"><label>اسم المشرف الموقّع</label>
              <input name="supervisor_name" value="${esc(shift.supervisor_name || '')}" placeholder="اسم المشرف"></div>
            <button class="btn btn-o" type="submit" name="action" value="save">${icon('check')}حفظ الحضور</button>
            <button class="btn btn-p" type="submit" name="action" value="sign" onclick="return confirm('توقيع الوردية؟ بعدها مش هينفع تتعدل والساعات بتتحسب.')">${icon('key')}توقيع وإقفال الوردية</button>
          </div>
        </form>`}
      </div>
    </div>`
  });
}

function clinicalReportPage({ user, lecture, studentRep, wardRep, lectures = [], notice = null, error = null }) {
  const students = studentRep ? studentRep.students : [];
  const wards = wardRep ? wardRep.wards : [];
  const required = studentRep ? studentRep.required : 0;
  const studentRows = students.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num">${esc(s.id)}</div></td>
      <td class="tiny">${esc(s.group_name || '—')}</td>
      <td class="nowrap num">${s.shifts}</td>
      <td class="nowrap num"><b>${s.done}</b> / ${required || '—'}</td>
      <td class="nowrap" style="min-width:120px"><div class="bar"><i style="width:${required ? Math.min(100, Math.round((s.done / required) * 100)) : 0}%"></i></div></td>
      <td class="nowrap">${required && s.done >= required ? '<span class="badge b-ok">مكتمل</span>' : `<span class="badge b-warn">ناقص ${s.remaining}</span>`}</td>
    </tr>`).join('');
  const wardRows = wards.map((w) => `
    <tr>
      <td><div class="cell-main">${esc(w.hospital)}</div><div class="cell-sub">${esc(w.ward)}</div></td>
      <td class="nowrap num">${w.shifts}</td>
      <td class="nowrap num">${w.signed}</td>
      <td class="nowrap num">${Math.round(Number(w.hours) * 10) / 10}</td>
      <td class="nowrap num">${w.attendances}</td>
    </tr>`).join('');

  return layout({
    title: 'تقرير التدريب الإكلينيكي', user, active: 'clinical', wide: true,
    body: `
    <div class="page-head">
      <div><h1>تقرير التدريب الإكلينيكي</h1>
        <p class="muted small">${lecture ? esc(lecture.code) + ' — ' + esc(lecture.name) : 'اختار مادة'}</p></div>
      <form method="get" action="/affairs/clinical" class="row" style="gap:8px;align-items:flex-end">
        <div class="field" style="max-width:240px"><label>المادة</label>
          <select name="lecture" onchange="this.form.submit()">
            ${lectures.map((l) => `<option value="${l.id}"${lecture && Number(l.id) === Number(lecture.id) ? ' selected' : ''}>${esc(l.code)} — ${esc(l.name)}</option>`).join('')}
          </select></div>
        <noscript><button class="btn btn-o btn-sm" type="submit">اعرض</button></noscript>
      </form>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>${icon('users')}ساعات كل طالب</h3><span class="pill">المطلوب ${required || '—'} ساعة</span></div>
      <div class="card-b" style="padding:0">
        ${students.length ? `<table class="table compact">
          <thead><tr><th>الطالب</th><th>المجموعة</th><th>ورديات</th><th>ساعات</th><th></th><th>الحالة</th></tr></thead>
          <tbody>${studentRows}</tbody></table>` : `<div class="card-b">${emptyBox('users', 'اختار مادة لها كشف طلاب.')}</div>`}
      </div>
    </div>
    <div class="card">
      <div class="card-h"><h3>${icon('cal')}حسب القسم / الجناح</h3><span class="pill">${wards.length}</span></div>
      <div class="card-b" style="padding:0">
        ${wards.length ? `<table class="table compact">
          <thead><tr><th>المستشفى / القسم</th><th>ورديات</th><th>موقّعة</th><th>ساعات</th><th>حضور</th></tr></thead>
          <tbody>${wardRows}</tbody></table>` : `<div class="card-b">${emptyBox('cal', 'مفيش ورديات على المادة دي.')}</div>`}
      </div>
    </div>`
  });
}

module.exports = { shiftsPage, newShiftPage, shiftPage, clinicalReportPage, KINDS };
