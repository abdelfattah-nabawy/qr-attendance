'use strict';
/**
 * صفحة إدارة الدكاترة (شئون الطلاب): قايمة وبحث + إضافة/تعديل + إسناد مواد + إيقاف/تفعيل.
 * نفس شكل باقي الصفحات بنفس الكلاسات.
 */
const { esc, icon, layout } = require('./views');
const { TITLES } = require('./doctors');

function noticeBar(notice, error) {
  return `${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}`;
}

const titleOf = (r) => (r.title ? `${r.title}` : '—');

/** قايمة الدكاترة مع المواد والرتبة وحالة الحساب. */
function doctorsPage({ user, rows, filters = {}, notice = null, error = null, canEdit = false }) {
  const body = rows.length ? rows.map((r) => `
    <tr class="${Number(r.active) ? '' : 'row-off'}">
      <td><div class="cell-main">${esc(r.name)}</div>
        <div class="cell-sub mono" dir="ltr">${esc(r.username)}</div></td>
      <td class="nowrap">${esc(titleOf(r))}</td>
      <td class="nowrap tiny">${esc(r.department || '—')}</td>
      <td class="tiny">${r.courses.length ? r.courses.map((c) =>
    `<span class="badge b-mute mono" dir="ltr">${esc(c.code)}</span> <span class="tiny">${esc(c.name)}${Number(c.is_primary) ? ' ★' : ''}</span>`).join('<br>') : '<span class="muted">مفيش مواد</span>'}</td>
      <td class="tiny" dir="ltr">${esc(r.email || '')}${r.phone ? `<div class="cell-sub" dir="ltr">${esc(r.phone)}</div>` : ''}
        ${r.national_id_tail ? `<div class="cell-sub">•••• ${esc(r.national_id_tail)}</div>` : ''}</td>
      <td class="nowrap"><span class="badge ${Number(r.active) ? 'b-ok' : 'b-bad'}">${Number(r.active) ? 'مفعّل' : 'موقوف'}</span>
        ${Number(r.must_change_password) ? '<div class="cell-sub tiny">مستني تغيير كلمة المرور</div>' : ''}</td>
      ${canEdit ? `<td class="nowrap">
        <a class="btn btn-o btn-sm" href="/admin/doctors/${r.id}">${icon('edit')}تعديل</a>
        <form method="post" action="/admin/doctors/${r.id}/active" style="display:inline">
          <input type="hidden" name="active" value="${Number(r.active) ? '0' : '1'}">
          <button class="btn btn-sm ${Number(r.active) ? 'btn-o' : 'btn-p'}">${Number(r.active) ? 'إيقاف' : 'تفعيل'}</button>
        </form>
      </td>` : ''}
    </tr>`).join('') : `<tr><td colspan="7" class="muted">مفيش دكاترة مطابقين للبحث.</td></tr>`;

  return layout({
    title: 'الدكاترة', user, active: 'doctors', wide: true,
    body: `
    <div class="page-head">
      <div><h1>أعضاء هيئة التدريس</h1>
        <p class="muted small">بيانات الدكتور ومواده وحالة حسابه. الإيقاف بيقفل الحساب بس — الجلسات والحضور بتفضل زي ما هي.</p></div>
      ${canEdit ? `<a class="btn btn-p" href="/admin/doctors/new">${icon('plus')}دكتور جديد</a>` : ''}
    </div>
    ${noticeBar(notice, error)}
    <div class="card">
      <div class="card-h"><h3>بحث</h3></div>
      <div class="card-b">
        <form method="get" action="/admin/doctors" class="form-grid">
          <div class="field"><label>بالاسم أو المستخدم أو القسم أو كود المادة</label>
            <input name="q" value="${esc(filters.q || '')}" placeholder="مثال: منى / mona / MIC 101"></div>
          <div class="field"><label>الحالة</label>
            <select name="state">
              <option value=""${filters.state === '' ? ' selected' : ''}>الكل</option>
              <option value="active"${filters.state === 'active' ? ' selected' : ''}>المفعّلة بس</option>
            </select></div>
          <div class="field"><label>&nbsp;</label><button class="btn btn-p" type="submit">${icon('search')}اعرض</button></div>
        </form>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${rows.length} دكتور</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الاسم</th><th>الرتبة</th><th>القسم</th><th>المواد</th><th>التواصل</th><th>الحساب</th>${canEdit ? '<th></th>' : ''}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    </div>`
  });
}

/** فورم إضافة/تعديل دكتور. */
function doctorFormPage({ user, doctor = null, lectures = [], notice = null, error = null, password = null }) {
  const d = doctor || {};
  const mine = new Set((d.courses || []).map((c) => Number(c.id)));
  const isNew = !doctor;
  const passBox = password ? `
    <div class="alert ok" style="margin-bottom:16px">
      كلمة المرور المؤقتة لـ <b>${esc(d.username || '')}</b>:
      <span class="mono" dir="ltr" style="font-size:18px">${esc(password)}</span>
      <div class="tiny">بتظهر مرة واحدة بس — انسخها وسلّمها له، وهو هيغيّرها عند أول دخول.</div>
    </div>` : '';

  const courseBox = lectures.length ? lectures.map((l) => `
    <label class="chk" style="display:block;margin:4px 0">
      <input type="checkbox" name="courses" value="${l.id}"${mine.has(Number(l.id)) ? ' checked' : ''}>
      <span class="mono" dir="ltr">${esc(l.code)}</span> ${esc(l.name)}
      <span class="tiny muted">— الفرقة ${esc(String(l.level || '—'))}</span>
    </label>`).join('') : '<p class="muted small">مفيش مواد مضافة في النظام لسه.</p>';

  return layout({
    title: isNew ? 'دكتور جديد' : 'تعديل دكتور', user, active: 'doctors', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${isNew ? 'إضافة دكتور' : 'تعديل بيانات دكتور'}</h1>
        <p class="muted small">البيانات الأكاديمية بتظهر في كشوف المواد وفي كشف الحرمان.</p></div>
      <a class="btn btn-o" href="/admin/doctors">رجوع للقايمة</a>
    </div>
    ${passBox}${noticeBar(notice, error)}
    <div class="card">
      <div class="card-b">
        <form method="post" action="${isNew ? '/admin/doctors' : `/admin/doctors/${d.id}`}">
          <div class="form-grid">
            <div class="field"><label>الاسم</label>
              <input name="name" value="${esc(d.name || '')}" required placeholder="د. منى شاكر"></div>
            <div class="field"><label>الرتبة العلمية</label>
              <select name="title">
                <option value="">— اختار —</option>
                ${TITLES.map((t) => `<option value="${esc(t)}"${d.title === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}
              </select></div>
            <div class="field"><label>القسم</label>
              <input name="department" value="${esc(d.department || '')}" placeholder="قسم الميكروبيولوجي"></div>
            <div class="field"><label>الرقم القومي</label>
              <input name="nationalId" dir="ltr" inputmode="numeric" value="" placeholder="${d.national_id_tail ? `محفوظ •••• ${esc(d.national_id_tail)}` : '١٤ رقم'}"></div>
            <div class="field"><label>اسم المستخدم ${isNew ? '' : '<span class="tiny muted">(مش بيتغير)</span>'}</label>
              <input name="username" dir="ltr" value="${esc(d.username || '')}" ${isNew ? 'required' : 'readonly'} placeholder="mona.shaker"></div>
            <div class="field"><label>البريد الإلكتروني</label>
              <input name="email" type="email" dir="ltr" value="${esc(d.email || '')}" placeholder="mona@example.edu"></div>
            <div class="field"><label>الموبايل (اختياري)</label>
              <input name="phone" dir="ltr" value="${esc(d.phone || '')}" placeholder="01xxxxxxxxx"></div>
          </div>
          <div class="field" style="margin-top:16px"><label>المواد اللي بيدرّسها</label>
            <div class="card" style="padding:12px;max-height:280px;overflow:auto">${courseBox}</div>
          </div>
          <div class="row" style="gap:10px;margin-top:16px">
            <button class="btn btn-p">${icon('check')}${isNew ? 'إنشاء الحساب' : 'حفظ التعديلات'}</button>
            ${isNew ? '<span class="tiny muted">كلمة مرور مؤقتة هتتولّد وتظهر مرة واحدة.</span>' : ''}
          </div>
        </form>
      </div>
    </div>`
  });
}

module.exports = { doctorsPage, doctorFormPage };
