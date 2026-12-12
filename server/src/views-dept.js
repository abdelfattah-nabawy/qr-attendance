'use strict';
/** صفحات منسق القسم: لوحة القسم + دكاترة القسم + إضافة دكتور جوه القسم. */
const { esc, icon, layout } = require('./views');
const { TITLES } = require('./doctors');

const noticeBar = (notice, error) => `${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}`;

function deptPage({ user, data, notice = null, error = null }) {
  const rows = data.reports.map((r) => `
    <tr>
      <td><div class="cell-main mono" dir="ltr">${esc(r.code)}</div><div class="cell-sub">${esc(r.name)}</div></td>
      <td class="nowrap tiny">${esc(r.level || '—')}</td>
      <td class="tiny">${esc(r.teachers || '—')}</td>
      <td class="nowrap num">${r.students}</td>
      <td class="nowrap num">${r.sessions}</td>
      <td class="nowrap num"><b>${r.avgPct}%</b></td>
      <td class="nowrap"><span class="badge b-warn">${r.warned}</span> <span class="badge b-bad">${r.deprived}</span>
        ${r.withdrawn ? `<span class="badge b-mute">W ${r.withdrawn}</span>` : ''}</td>
      <td class="nowrap">
        <a class="btn btn-o btn-sm" href="/courses/${r.id}/deprived.pdf">${icon('down')}كشف المحرومين</a>
        <a class="btn btn-o btn-sm" href="/courses/${r.id}/export.xlsx">${icon('down')}Excel</a>
        <a class="btn btn-o btn-sm" href="/dept/courses/${r.id}/report">${icon('chart')}تقرير الطلاب</a>
        <a class="btn btn-o btn-sm" href="/dept/courses/${r.id}">${icon('key')}تعديل</a>
      </td>
    </tr>`).join('');

  const docRows = data.perDoctor.map((d) => `
    <tr class="${d.active ? '' : 'row-off'}">
      <td><div class="cell-main">${esc(d.name)}</div><div class="cell-sub mono" dir="ltr">${esc(d.id)}</div></td>
      <td class="nowrap tiny">${esc(d.title || '—')}</td>
      <td class="nowrap num">${d.courses}</td>
      <td class="nowrap num">${d.avgPct}%</td>
      <td class="nowrap"><span class="badge ${d.active ? 'b-ok' : 'b-bad'}">${d.active ? 'مفعّل' : 'موقوف'}</span></td>
    </tr>`).join('');

  return layout({
    title: 'قسمي', user, active: 'dept', wide: true,
    body: `
    <div class="page-head">
      <div><h1>قسم ${esc(user.department || '—')}</h1>
        <p class="muted small">مواد القسم وإحصائياتها ودكاترته. بتشوف قسمك بس، وبتقدر تضيف دكاترة في قسمك.</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-p" href="/dept/courses/new">${icon('plus')}مادة جديدة</a>
        <a class="btn btn-o" href="/dept/doctors/new">${icon('plus')}دكتور جديد</a>
      </div>
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-b row" style="gap:12px;flex-wrap:wrap">
        <div class="stat"><b class="num">${data.reports.length}</b><span>مادة</span></div>
        <div class="stat"><b class="num">${data.perDoctor.length}</b><span>دكتور</span></div>
        <div class="stat"><b class="num">${data.totals.students}</b><span>طالب في الكشوف</span></div>
        <div class="stat"><b class="num">${data.totals.warned}</b><span>إنذار</span></div>
        <div class="stat"><b class="num">${data.totals.deprived}</b><span>محروم</span></div>
        <div class="stat"><b class="num">${data.totals.withdrawn}</b><span>منسحب (W)</span></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>مواد القسم</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>المادة</th><th>الفرقة</th><th>الدكاترة</th><th>طلاب</th><th>محاضرات</th><th>متوسط الحضور</th><th>إنذار / حرمان</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="8" class="muted">مفيش مواد في القسم لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>دكاترة القسم</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الدكتور</th><th>الرتبة</th><th>المواد</th><th>متوسط الحضور</th><th>الحساب</th></tr></thead>
          <tbody>${docRows || '<tr><td colspan="5" class="muted">مفيش دكاترة في القسم لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </div>`
  });
}

function deptDoctorFormPage({ user, lectures = [], notice = null, error = null, password = null, doctor = null }) {
  const d = doctor || {};
  const mine = new Set((d.courses || []).map((c) => Number(c.id)));
  const courseBox = lectures.length ? lectures.map((l) => `
    <label class="chk" style="display:block;margin:4px 0">
      <input type="checkbox" name="courses" value="${l.id}"${mine.has(Number(l.id)) ? ' checked' : ''}>
      <span class="mono" dir="ltr">${esc(l.code)}</span> ${esc(l.name)}
      <span class="tiny muted">— الفرقة ${esc(String(l.level || '—'))}</span>
    </label>`).join('') : '<p class="muted small">مفيش مواد في قسمك لسه — راجع مدير البرنامج.</p>';

  const passBox = password ? `
    <div class="alert ok" style="margin-bottom:16px">
      كلمة المرور المؤقتة لـ <b>${esc(d.username || '')}</b>:
      <span class="mono" dir="ltr" style="font-size:18px">${esc(password)}</span>
      <div class="tiny">بتظهر مرة واحدة بس — سلّمها للدكتور، وهو هيغيّرها عند أول دخول.</div>
    </div>` : '';

  return layout({
    title: 'دكتور جديد', user, active: 'dept', wide: true,
    body: `
    <div class="page-head">
      <div><h1>إضافة دكتور في قسم ${esc(user.department || '—')}</h1>
        <p class="muted small">الحساب بيتعمل بكلمة مرور مؤقتة، والدكتور بيتطلب يغيّرها عند أول دخول.</p></div>
      <a class="btn btn-o" href="/dept">رجوع للقسم</a>
    </div>
    ${passBox}${noticeBar(notice, error)}
    <div class="card">
      <div class="card-b">
        <form method="post" action="/dept/doctors">
          <div class="form-grid">
            <div class="field"><label>الاسم</label>
              <input name="name" value="${esc(d.name || '')}" required placeholder="د. سامي فؤاد"></div>
            <div class="field"><label>الرتبة العلمية</label>
              <select name="title">
                <option value="">— اختار —</option>
                ${TITLES.map((t) => `<option value="${esc(t)}"${d.title === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}
              </select></div>
            <div class="field"><label>اسم المستخدم</label>
              <input name="username" dir="ltr" required placeholder="samy.fouad"></div>
            <div class="field"><label>الرقم القومي</label>
              <input name="nationalId" dir="ltr" inputmode="numeric" placeholder="١٤ رقم"></div>
            <div class="field"><label>البريد الإلكتروني</label>
              <input name="email" type="email" dir="ltr" placeholder="samy@example.edu"></div>
            <div class="field"><label>الموبايل</label>
              <input name="phone" dir="ltr" placeholder="01xxxxxxxxx"></div>
          </div>
          <div class="field" style="margin-top:16px"><label>مواد القسم</label>
            <div class="card" style="padding:12px;max-height:260px;overflow:auto">${courseBox}</div>
          </div>
          <div class="row" style="gap:10px;margin-top:16px">
            <button class="btn btn-p">${icon('check')}إنشاء الحساب</button>
          </div>
        </form>
      </div>
    </div>`
  });
}

/** فورم مادة القسم: كود، اسم، فرقة، خطة الجلسات لكل نوع، ودكاترة القسم */
function deptCourseFormPage({ user, lecture = null, doctors = [], notice = null, error = null }) {
  const l = lecture || {};
  const mine = new Set((l.teachers || []).map((t) => Number(t.id)));
  const isNew = !lecture;
  const doctorBox = doctors.length ? doctors.map((d) => `
    <label class="chk" style="display:block;margin:4px 0">
      <input type="checkbox" name="teachers" value="${d.id}"${mine.has(Number(d.id)) ? ' checked' : ''}>
      ${esc(d.name)} <span class="tiny muted">— ${esc(d.title || '')}</span>
    </label>`).join('') : '<p class="muted small">مفيش دكاترة في قسمك لسه.</p>';

  return layout({
    title: isNew ? 'مادة جديدة' : 'تعديل مادة', user, active: 'dept', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${isNew ? 'إضافة مادة في قسم ' + esc(user.department || '—') : 'تعديل ' + esc(l.code || '')}</h1>
        <p class="muted small">خطة الجلسات السنوية لكل نوع هي اللي بتتحسب عليها نسبة الغياب.</p></div>
      <a class="btn btn-o" href="/dept">رجوع للقسم</a>
    </div>
    ${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}
    <div class="card">
      <div class="card-b">
        <form method="post" action="${isNew ? '/dept/courses' : `/dept/courses/${l.id}`}">
          <div class="form-grid">
            <div class="field"><label>كود المادة</label>
              <input name="code" value="${esc(l.code || '')}" required dir="ltr" maxlength="20"></div>
            <div class="field"><label>اسم المادة</label>
              <input name="name" value="${esc(l.name || '')}" required maxlength="120"></div>
            <div class="field"><label>الفرقة</label>
              <input name="level" value="${esc(l.level || '')}" placeholder="1 / 2 / 3 / 4"></div>
          </div>
          <div class="form-grid" style="margin-top:12px">
            <div class="field"><label>جلسات نظري (خطة السنة)</label>
              <input name="planned_theory" type="number" min="0" max="400" value="${esc(String(l.planned_theory || ''))}"></div>
            <div class="field"><label>جلسات عملي</label>
              <input name="planned_practical" type="number" min="0" max="400" value="${esc(String(l.planned_practical || ''))}"></div>
            <div class="field"><label>جلسات إكلينيكي</label>
              <input name="planned_clinical" type="number" min="0" max="400" value="${esc(String(l.planned_clinical || ''))}"></div>
          </div>
          <div class="field" style="margin-top:16px"><label>دكاترة القسم على المادة</label>
            <div class="card" style="padding:12px;max-height:240px;overflow:auto">${doctorBox}</div>
          </div>
          <div class="row" style="gap:10px;margin-top:16px">
            <button class="btn btn-p">${icon('check')}${isNew ? 'إنشاء المادة' : 'حفظ'}</button>
          </div>
        </form>
      </div>
    </div>`
  });
}

module.exports = { deptPage, deptDoctorFormPage, deptCourseFormPage };
