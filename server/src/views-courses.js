'use strict';
/** صفحات إدارة المواد (v6.1): قائمة المواد، تعديل المادة، وإسناد أكتر من دكتور. */
const { esc, icon, layout, fmtDate, statusBadge } = require('./views');

function coursesPage({ user, rows, notice = null, error = null }) {
  const body = rows.map((l) => `
    <tr>
      <td class="nowrap num mono">${esc(l.code)}</td>
      <td><div class="cell-main">${esc(l.name)}${l.is_demo ? ' <span class="badge b-warn">تجريبي</span>' : ''}</div>
        <div class="cell-sub">${esc(l.level || 'بدون مستوى')}</div></td>
      <td>${l.owner_name ? `<b>${esc(l.owner_name)}</b> <span class="badge b-ok">أساسي</span>` : '<span class="muted">بدون دكتور أساسي</span>'}
        ${l.teachers_count > 1 ? `<div class="cell-sub">+${l.teachers_count - 1} دكتور مشارك</div>` : ''}</td>
      <td class="num nowrap">${l.roster_count || 0}</td>
      <td class="num nowrap">${l.sessions_count || 0}</td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/courses/${l.id}">${icon('book')}تعديل وإسناد</a></td>
    </tr>`).join('');

  return layout({
    title: 'إدارة المواد', user, active: 'courses', wide: true,
    body: `
    <div class="page-head">
      <div><h1>إدارة المواد</h1>
        <p class="muted small">عدّل اسم المادة أو كودها أو مستواها، واسند لها أكتر من دكتور — واحد منهم أساسي اسمه اللي بيطلع على كشوف PDF.</p></div>
      <div class="row" style="gap:8px">
        ${user.role === 'admin' ? `<a class="btn btn-p btn-sm" href="/lectures">${icon('plus')}إضافة مادة</a>` : ''}
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card">
      <div class="card-h"><h3>${icon('book')}المواد</h3><span class="pill">${rows.length} مادة</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>الكود</th><th>المادة</th><th>الدكاترة</th><th>طلاب الكشف</th><th>الجلسات</th><th></th></tr></thead>
          <tbody>${body || '<tr><td colspan="6" class="empty">مفيش مواد لسه.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="card-b"><p class="tiny muted" style="margin:0">إنشاء مادة جديدة من صفحة
        <a href="/lectures">المواد</a> (للمدير). إسناد دكتور لمادة مش بيمسح أي جلسة قديمة.</p></div>
    </div>`
  });
}

function courseEditPage({ user, lecture, teachers, faculty, notice = null, error = null }) {
  const teacherRows = teachers.map((t) => `
    <tr>
      <td><div class="cell-main">${esc(t.name)}</div><div class="cell-sub mono" dir="ltr">${esc(t.username)}</div></td>
      <td class="nowrap">${t.is_primary ? '<span class="badge b-ok">أساسي</span>' : '<span class="badge b-mute">مشارك</span>'}
        ${t.active ? '' : ' <span class="badge b-bad">حساب موقوف</span>'}</td>
      <td class="nowrap tiny muted">${t.added_at ? fmtDate(t.added_at) : '—'}</td>
      <td class="nowrap">
        ${t.is_primary ? '' : `<form method="post" action="/courses/${lecture.id}/teachers/${t.user_id}/primary" style="display:inline">
          <button class="btn btn-g btn-sm" type="submit">${icon('check')}خليه أساسي</button></form>`}
        <form method="post" action="/courses/${lecture.id}/teachers/${t.user_id}/remove" style="display:inline"
          onsubmit="return confirm('فصل ${esc(t.name)} عن المادة؟ الجلسات القديمة بتفضل زي ما هي.')">
          <button class="btn btn-g btn-sm" type="submit" title="فصل">${icon('x')}</button></form>
      </td>
    </tr>`).join('');

  const available = faculty.filter((f) => !teachers.some((t) => Number(t.user_id) === Number(f.id)));

  return layout({
    title: 'تعديل مادة', user, active: 'courses', wide: true,
    body: `
    <div class="page-head">
      <div><h1>${esc(lecture.code)} — ${esc(lecture.name)}</h1>
        <p class="muted small">${esc(lecture.level || 'بدون مستوى')} · ${teachers.length} دكتور مسند · ${lecture.roster_count || 0} طالب في الكشف</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-g btn-sm" href="/courses">${icon('arrow')}كل المواد</a>
        <a class="btn btn-o btn-sm" href="/reports/${lecture.id}">${icon('chart')}تقرير المادة</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}

    <div class="grid">
      <section class="card">
        <div class="card-h"><h3>${icon('book')}بيانات المادة</h3></div>
        <div class="card-b">
          <form method="post" action="/courses/${lecture.id}" class="stu-form">
            <div class="field"><label>كود المادة</label><input name="code" value="${esc(lecture.code)}" maxlength="20" required dir="ltr"></div>
            <div class="field"><label>اسم المادة</label><input name="name" value="${esc(lecture.name)}" maxlength="120" required></div>
            <div class="field"><label>المستوى / الفرقة</label>
              <select name="level">
                <option value="">بدون مستوى</option>
                ${['1', '2', '3', '4'].map((n) => `<option value="${n}"${String(lecture.level) === n ? ' selected' : ''}>الفرقة ${['الأولى', 'الثانية', 'الثالثة', 'الرابعة'][Number(n) - 1]}</option>`).join('')}
              </select></div>
            <div class="field"><label>القسم (اختياري)</label><input name="department" value="${esc(lecture.department || '')}" maxlength="80" placeholder="تمريض باطني"></div>
            <div class="field"><label>جلسات نظري (خطة السنة)</label><input name="planned_theory" type="number" min="0" max="400" value="${esc(String(lecture.planned_theory || ''))}"></div>
            <div class="field"><label>جلسات عملي (خطة السنة)</label><input name="planned_practical" type="number" min="0" max="400" value="${esc(String(lecture.planned_practical || ''))}"></div>
            <div class="field"><label>جلسات إكلينيكي (خطة السنة)</label><input name="planned_clinical" type="number" min="0" max="400" value="${esc(String(lecture.planned_clinical || ''))}"></div>
            <div class="field"><label>الساعات الإكلينيكية المطلوبة</label>
              <input name="clinical_required_hours" type="number" min="0" step="0.5" value="${esc(String(lecture.clinical_required_hours || ''))}">
              <span class="hint">مجموع ساعات التدريب اللي الطالب لازم يعملها في المادة دي.</span></div>
            <button class="btn btn-p" type="submit">${icon('check')}حفظ البيانات</button>
          </form>
          <p class="tiny muted" style="margin:10px 0 0">تغيير الكود أو الاسم مش بيأثر على الجلسات ولا على الحضور — كلهم مرتبطين برقم المادة.</p>

          <form method="post" action="/courses/${lecture.id}/thresholds" class="form-grid" style="margin-top:16px">
            <div class="field"><label>إنذار أول % (فاضية = عتبة الكلية)</label>
              <input name="warn1" type="number" min="1" max="100" value="${lecture.warn1_pct == null ? '' : lecture.warn1_pct}"></div>
            <div class="field"><label>إنذار تاني %</label>
              <input name="warn2" type="number" min="1" max="100" value="${lecture.warn2_pct == null ? '' : lecture.warn2_pct}"></div>
            <div class="field"><label>حرمان %</label>
              <input name="deprive" type="number" min="1" max="100" value="${lecture.deprive_pct == null ? '' : lecture.deprive_pct}"></div>
            <div class="field"><label>&nbsp;</label><button class="btn btn-o" type="submit">${icon('check')}حفظ عتبات المادة</button></div>
          </form>
        </div>
      </section>

      <aside class="card">
        <div class="card-h"><h3>${icon('users')}إسناد دكتور</h3><span class="pill">${available.length} متاح</span></div>
        <div class="card-b">
          <form method="post" action="/courses/${lecture.id}/teachers" class="stu-form">
            <div class="field"><label>عضو هيئة التدريس</label>
              <select name="user_id" required>
                <option value="">اختار الدكتور</option>
                ${available.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}
              </select></div>
            <label class="row" style="gap:8px;align-items:center;margin-bottom:10px">
              <input type="checkbox" name="primary" value="1" style="width:auto"${teachers.length ? '' : ' checked disabled'}>
              <span class="small">خليه الدكتور الأساسي${teachers.length ? '' : ' (أول دكتور أساسي تلقائيًا)'}</span></label>
            <button class="btn btn-p" type="submit"${available.length ? '' : ' disabled'}>${icon('plus')}إضافة</button>
          </form>
          ${available.length ? '' : '<p class="tiny muted" style="margin:10px 0 0">كل أعضاء هيئة التدريس مسندين للمادة. أنشئ حساب جديد من «حسابات الموظفين».</p>'}
        </div>
      </aside>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('users')}دكاترة المادة</h3><span class="pill">${teachers.length}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>الدكتور</th><th>الدور</th><th>اتسند في</th><th></th></tr></thead>
          <tbody>${teacherRows || '<tr><td colspan="4" class="empty">مفيش دكتور مسند — المادة دي مش هتفتح جلسات تلقائية.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="card-b"><p class="tiny muted" style="margin:0">الدكتور الأساسي: اسمه بيطلع على كشف PDF، والجلسة التلقائية بتتفتح باسمه.
        كل الدكاترة المسندين بيشوفوا المادة وجلساتها وتقاريرها. فصل دكتور **مش** بيمسح جلساته القديمة.</p></div>
    </div>`
  });
}

module.exports = { coursesPage, courseEditPage };
