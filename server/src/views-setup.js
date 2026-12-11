'use strict';
/** صفحة رابط الإعداد: ضبط كلمة مرور الحساب مرة واحدة من غير تسجيل دخول. */
const { esc, icon } = require('./views');
const { authShell } = require('./views-student');

const MESSAGES = {
  invalid: 'الرابط ده مش صحيح. اطلب رابط جديد من إدارة البرنامج.',
  used: 'الرابط ده اتستخدم قبل كده. اطلب رابط جديد من إدارة البرنامج.',
  expired: 'الرابط ده انتهت صلاحيته (٢٤ ساعة). اطلب رابط جديد من إدارة البرنامج.',
  account: 'الحساب المرتبط بالرابط مش متاح حاليًا — راجع إدارة البرنامج.'
};

function setupPage({ token, state, account = null, error = null, notice = null }) {
  const bad = MESSAGES[state];
  if (state === 'done') {
    return authShell({
      title: 'تم ضبط كلمة المرور',
      body: `
      <h1 style="font-size:20px;margin-bottom:6px">تم ضبط كلمة المرور</h1>
      <div class="alert alert-ok">${icon('check')}<div>${esc(notice || 'تقدر تدخل بكلمة المرور الجديدة دلوقتي.')}</div></div>
      <div class="auth-alt"><a href="/login">دخول الموظفين</a> · <a href="/student/login">دخول الطلاب</a></div>`
    });
  }
  return authShell({
    title: 'إعداد كلمة المرور',
    body: bad ? `
      <h1 style="font-size:20px;margin-bottom:6px">الرابط مش شغّال</h1>
      <div class="alert alert-err">${icon('alert')}<div>${esc(bad)}</div></div>`
      : `
      <h1 style="font-size:20px;margin-bottom:4px">حطّ كلمة المرور</h1>
      <p class="small muted" style="margin-bottom:16px">
        ${esc(account ? (account.name || '') + ' · ' + (account.username || account.id || '') : '')}
        — الرابط بيشتغل مرة واحدة بس ولمدة ٢٤ ساعة.</p>
      ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
      ${error ? `<div class="alert alert-err">${icon('alert')}<div>${esc(error)}</div></div>` : ''}
      <form method="post" action="/setup/${esc(token)}" class="stu-form">
        <div class="field"><label>كلمة المرور الجديدة</label>
          <input name="password" type="password" required minlength="8" autocomplete="new-password" dir="ltr" autofocus>
          <span class="hint">٨ حروف على الأقل.</span></div>
        <div class="field"><label>تأكيد كلمة المرور</label>
          <input name="confirm" type="password" required minlength="8" autocomplete="new-password" dir="ltr"></div>
        <button class="btn btn-p btn-lg btn-block" type="submit">حفظ كلمة المرور</button>
      </form>`
  });
}

/** صفحة المدير: توليد رابط إعداد لأي حساب */
function setupAdminPage({ user, created = null, rows = [], notice = null, error = null }) {
  const { layout } = require('./views');
  const list = rows.length ? rows.map((r) => `
    <tr>
      <td class="nowrap mono tiny" dir="ltr">${esc(r.label || '—')}</td>
      <td class="nowrap tiny">${esc(String(r.created_at || '').slice(0, 16).replace('T', ' '))}</td>
      <td class="nowrap tiny">${esc(String(r.expires_at || '').slice(0, 16).replace('T', ' '))}</td>
      <td class="nowrap">${r.used_at ? '<span class="badge b-mute">اتستخدم</span>' : '<span class="badge b-ok">مفتوح</span>'}</td>
      <td class="nowrap tiny">${esc(r.created_by || '—')}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="muted">مفيش روابط اتولدت لسه.</td></tr>';

  return layout({
    title: 'روابط الإعداد', user, active: 'setup', wide: true,
    body: `
    <div class="page-head">
      <div><h1>روابط إعداد كلمة المرور</h1>
        <p class="muted small">الرابط بيشتغل مرة واحدة، من غير تسجيل دخول، ولمدة ٢٤ ساعة. مناسب لما صاحب الحساب ما يقدرش يدخل.</p></div>
    </div>
    ${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}
    ${created ? `<div class="card"><div class="card-h"><h3>الرابط الجديد — يظهر مرة واحدة</h3></div>
      <div class="card-b">
        <p class="small">للحساب: <b>${esc(created.label)}</b> · ينتهي ${esc(String(created.expiresAt).slice(0, 16).replace('T', ' '))}</p>
        <p class="mono" dir="ltr" style="word-break:break-all;font-size:15px">${esc(created.url)}</p>
        <p class="tiny muted">انسخه وابعته لصاحب الحساب — مش هيتعرض تاني.</p>
      </div></div>` : ''}
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>توليد رابط</h3></div>
      <div class="card-b">
        <form method="post" action="/admin/setup-links" class="form-grid">
          <div class="field"><label>اسم المستخدم (موظف)</label>
            <input name="username" dir="ltr" placeholder="hudoor_admin"></div>
          <div class="field"><label>أو الرقم الجامعي (طالب)</label>
            <input name="student" dir="ltr" placeholder="20235001"></div>
          <div class="field"><label>صلاحية بالساعات</label>
            <input name="hours" type="number" min="1" max="168" value="24"></div>
          <div class="field"><label>&nbsp;</label>
            <button class="btn btn-p">${icon('key')}ولّد رابط</button></div>
        </form>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>آخر الروابط</h3></div>
      <div class="card-b" style="overflow-x:auto">
        <table class="table">
          <thead><tr><th>الحساب</th><th>اتولد</th><th>ينتهي</th><th>الحالة</th><th>مين ولّده</th></tr></thead>
          <tbody>${list}</tbody>
        </table>
      </div>
    </div>`
  });
}

module.exports = { setupPage, setupAdminPage };
