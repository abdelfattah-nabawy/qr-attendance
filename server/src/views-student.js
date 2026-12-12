'use strict';
/** صفحات الطالب: الدخول بالرقم الجامعي + الرقم القومي، وحسابي. */
const { esc, icon, fmtTime, fmtDayShort, statusBadge } = require('./views');
const config = require('./config');

function authShell({ title, body }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1220">
<title>${esc(title)} · حضور</title><link rel="stylesheet" href="${require('./views').asset('/app.css')}">
<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"></head>
<body class="login-body">
<div class="login-wrap wide-auth">
  <div class="login-brand"><span class="brand-mark" style="width:46px;height:46px;border-radius:14px">${icon('qr')}</span>
    <div><b style="font-size:20px">حضور</b><div class="tiny muted">حساب الطالب · كلية التمريض</div></div></div>
  <div class="card login-card">
    <div class="card-b">${body}</div>
  </div>
  <p class="tiny muted center" style="margin-top:14px">حضور · نظام حضور المحاضرات بالـ QR</p>
</div>
</body></html>`;
}

const errBox = (errors) => (errors && errors.length
  ? `<div class="alert alert-err">${icon('alert')}<div>${errors.map((e) => `<div>${esc(e)}</div>`).join('')}</div></div>`
  : '');

function studentLoginPage({ next = '', error = null, academic = '', notice = null }) {
  const nextQ = next ? '?next=' + encodeURIComponent(next) : '';
  return authShell({
    title: 'دخول الطالب',
    body: `
      <h1 style="font-size:20px;margin-bottom:4px">دخول الطالب</h1>
      <p class="small muted" style="margin-bottom:16px">بالرقم الجامعي والرقم القومي. حسابك جاهز من كشف الكلية — مش محتاج تسجّل.</p>
      ${error ? errBox([error]) : ''}
      ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
      <form method="post" action="/student/login" class="stu-form">
        <input type="hidden" name="next" value="${esc(next)}">
        <div class="field"><label>الرقم الجامعي</label>
          <input name="academic_number" value="${esc(academic)}" inputmode="numeric" pattern="[0-9]*" maxlength="14" required autofocus placeholder="20230011"></div>
        <div class="field"><label>الرقم القومي — أو كلمة المرور بعد ما تحطها</label>
          <input name="national_id" type="password" maxlength="20" required
            autocomplete="off" placeholder="3xxxxxxxxxxxxx" dir="ltr">
          <span class="hint">نفس الرقم المكتوب في كارت الكلية (١٤ رقم كامل، مش آخر ٤ أرقام). مش بنطلبه منك في أي مكان تاني.</span></div>
        <button class="btn btn-p btn-lg btn-block" type="submit">دخول</button>
      </form>
      <div class="auth-alt tiny muted">مش لاقي رقمك في الكشف أو الرقم القومي مرفوض؟ راجع شؤون الطلاب.</div>
      ${config.selfSignup ? `<div class="auth-alt">أول مرة؟ <a href="/signup${nextQ}">إنشاء حساب</a></div>` : ''}`
  });
}

/** صفحة كلمة مرور الطالب: أول دخول إجباري، أو تغيير اختياري */
function studentPasswordPage({ student, required = false, notice = null, error = null }) {
  return authShell({
    title: 'كلمة المرور',
    body: `
      <h1 style="font-size:20px;margin-bottom:4px">${required ? 'حطّ كلمة مرور خاصة بك' : 'تغيير كلمة المرور'}</h1>
      <p class="small muted" style="margin-bottom:16px">${required
    ? 'أول دخول ليك — الرقم الجامعي كلمة مرور مؤقتة. اختار كلمة مرور خاصة بك قبل أي حاجة تانية.'
    : 'اكتب كلمة المرور الحالية والجديدة.'} ${esc(student.name)} · <span class="num">${esc(student.id)}</span></p>
      ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
      ${error ? `<div class="alert alert-err">${icon('alert')}<div>${esc(error)}</div></div>` : ''}
      <form method="post" action="/me/password" class="stu-form">
        <div class="field"><label>كلمة المرور الحالية ${required ? '(الرقم القومي اللي دخلت بيه أو رقمك الجامعي)' : ''}</label>
          <input name="current" type="password" required autocomplete="current-password"
            value="${required ? esc(student.id) : ''}" dir="ltr"></div>
        <div class="field"><label>كلمة المرور الجديدة</label>
          <input name="next" type="password" required minlength="8" autocomplete="new-password" dir="ltr">
          <span class="hint">٨ حروف على الأقل، ومش الرقم الجامعي.</span></div>
        <div class="field"><label>تأكيد كلمة المرور</label>
          <input name="confirm" type="password" required minlength="8" autocomplete="new-password" dir="ltr"></div>
        <button class="btn btn-p btn-lg btn-block" type="submit">${required ? 'حفظ ومتابعة' : 'حفظ'}</button>
      </form>
      ${required ? '' : '<div class="auth-alt"><a href="/me">رجوع لحسابي</a></div>'}`
  });
}

function signupPage({ values = {}, errors = [], next = '', groups = [] }) {
  const v = (k) => esc(values[k] == null ? '' : values[k]);
  return authShell({
    title: 'إنشاء حساب طالب',
    body: `
      <h1 style="font-size:20px;margin-bottom:4px">إنشاء حساب طالب</h1>
      <p class="small muted" style="margin-bottom:16px">سجّل بياناتك، وبعد تأكيد بريدك وموافقة الإدارة تقدر تسجّل حضورك.</p>
      ${errBox(errors)}
      <form method="post" action="/signup" class="stu-form">
        <input type="hidden" name="next" value="${esc(next)}">
        <div class="field"><label>الاسم بالكامل</label>
          <input name="name" value="${v('name')}" required autocomplete="name" placeholder="مريم أحمد عبد الله"></div>
        <div class="auth-grid">
          <div class="field"><label>الرقم الجامعي</label>
            <input name="academic_number" value="${v('academic_number')}" inputmode="numeric" pattern="[0-9]*" maxlength="14" required></div>
          <div class="field"><label>الفرقة / المجموعة</label>
            <input name="group_name" value="${v('group_name')}" list="groups" required placeholder="الفرقة الثانية — أ">
            <datalist id="groups">${groups.map((g) => `<option value="${esc(g)}"></option>`).join('')}</datalist></div>
        </div>
        <div class="field"><label>الرقم القومي (١٤ رقمًا)</label>
          <input name="national_id" value="${v('national_id')}" inputmode="numeric" pattern="[0-9]*" maxlength="14" required autocomplete="off">
          <span class="hint">${config.nationalIdMode === 'full'
            ? 'هذه النسخة محفوظة بطلب الكلية لتخزين الرقم كاملًا.'
            : 'بنحفظ آخر ٤ أرقام فقط لأغراض التحقق، والباقي بيتشال نهائيًا.'}</span></div>
        <div class="field"><label>البريد الإلكتروني</label>
          <input name="email" type="email" value="${v('email')}" required autocomplete="email" dir="ltr"></div>
        <label class="check"><input type="checkbox" name="consent" value="1"${values.consent ? ' checked' : ''}>
          <span>أوافق على تسجيل بياناتي لاستخدامها في حضور المحاضرات فقط.</span></label>
        <button class="btn btn-p btn-lg btn-block" type="submit">إنشاء الحساب وإرسال الرمز</button>
      </form>
      <div class="auth-alt">عندك حساب؟ <a href="/student/login${next ? '?next=' + encodeURIComponent(next) : ''}">تسجيل الدخول</a></div>`
  });
}

function verifyPage({ email, next = '', error = null, info = null, retryAfter = 0 }) {
  return authShell({
    title: 'تأكيد البريد',
    body: `
      <h1 style="font-size:20px;margin-bottom:4px">تأكيد البريد الإلكتروني</h1>
      <p class="small muted" style="margin-bottom:16px">بعتنالك رمز من ٦ أرقام على <b dir="ltr">${esc(email)}</b>. الرمز صالح ١٥ دقيقة.</p>
      ${error ? errBox([error]) : ''}
      ${info ? `<div class="alert alert-ok">${icon('check')}<span>${esc(info)}</span></div>` : ''}
      <form method="post" action="/verify" class="stu-form">
        <input type="hidden" name="email" value="${esc(email)}">
        <input type="hidden" name="next" value="${esc(next)}">
        <div class="field"><label>رمز التحقق</label>
          <input name="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" required autofocus class="code-input" placeholder="000000" dir="ltr"></div>
        <button class="btn btn-p btn-lg btn-block" type="submit">تأكيد الحساب</button>
      </form>
      <form method="post" action="/verify/resend" class="auth-alt" style="margin-top:14px">
        <input type="hidden" name="email" value="${esc(email)}">
        <input type="hidden" name="next" value="${esc(next)}">
        <span class="small muted">ما وصلكش الرمز؟</span>
        <button class="btn btn-g btn-sm" type="submit"${retryAfter > 0 ? ' disabled' : ''}>${retryAfter > 0 ? `أعد المحاولة بعد ${retryAfter} ثانية` : 'إرسال رمز جديد'}</button>
      </form>`
  });
}

function studentShell({ title, student, body, unread = 0 }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1220">
<title>${esc(title)} · حضور</title><link rel="stylesheet" href="${require('./views').asset('/app.css')}">
<link rel="manifest" href="/manifest.webmanifest"><meta name="apple-mobile-web-app-capable" content="yes"></head>
<body class="checkin-body">
<div class="stu-wrap">
  <div class="stu-top"><div class="brand"><span class="brand-mark" style="width:34px;height:34px;border-radius:10px">${icon('qr')}</span>
    <span style="font-size:15px">حضور<small>كلية التمريض</small></span></div>
    <form method="post" action="/student/logout" class="logout-form" style="margin-inline-start:auto">
      <button class="btn btn-o btn-sm logoutbtn" type="submit" aria-label="خروج / تغيير الحساب" title="خروج / تغيير الحساب">${icon('out')}<span class="lo-tx">خروج</span><span class="lo-sub">/ تغيير الحساب</span></button></form>
  </div>
  <div class="stu-main"><div style="width:min(560px,100%)">${body}</div></div>
  <div class="stu-foot">
    <a href="/me">حسابي</a> · <a href="/me/notifications">الإشعارات${unread > 0 ? ` <span class="navdot">${unread}</span>` : ''}</a> · <a href="/code">إدخال كود حضور</a>
    <a href="/">الصفحة الرئيسية</a>
  </div>
</div>
${require('./views-help').helpPanel('student')}
</body></html>`;
}

function mePage({ student, stats, records, courses = [], clinical = [], notice = null, error = null, unread = 0, warnings = [] }) {
  const rows = records.map((r) => `
    <tr>
      <td><div class="cell-main">${esc(r.title)}</div><div class="cell-sub">${esc(r.lecture_code || '')} · ${esc(r.hall || '')}</div></td>
      <td class="nowrap">${fmtDayShort(r.opened_at)}<div class="cell-sub">${fmtTime(r.checked_at)}</div></td>
      <td class="nowrap">${r.method === 'manual' ? '<span class="badge b-warn">يدوي</span>' : '<span class="badge b-ok">QR</span>'}</td>
    </tr>`).join('');

  const clinicalBox = (clinical || []).length ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('cal')}ساعات التدريب الإكلينيكي</h3><span class="pill">${clinical.length} مادة</span></div>
      <div class="card-b">
        ${clinical.map((c) => `
          <div style="margin-bottom:10px">
            <div class="row" style="gap:8px;align-items:center">
              <b class="small">${esc(c.code)} — ${esc(c.name)}</b>
              <span class="grow"></span>
              <span class="tiny ${c.complete ? 'ok' : 'muted'}">${c.done} / ${c.required || '—'} ساعة</span>
            </div>
            <div class="bar" style="margin-top:4px"><i style="width:${c.pct}%"></i></div>
            <div class="tiny muted">${c.shifts} وردية معتمدة${c.required ? (c.complete ? ' · مكتمل' : ` · ناقص ${c.remaining} ساعة`) : ' · المطلوب لسه متحددش'}</div>
          </div>`).join('')}
      </div>
    </div>` : '';

  const warnBox = warnings.length ? `
    <div class="card" style="margin-top:16px;border-color:#fca5a5">
      <div class="card-h"><h3>${icon('alert')}إنذار غياب</h3><span class="pill">${warnings.length}</span></div>
      <div class="card-b">
        ${warnings.map((w) => `<p class="small" style="margin-bottom:8px"><b>${esc(w.title)}</b><br>
          <span class="muted">${esc(w.body || '')}</span></p>`).join('')}
        <a class="btn btn-o btn-sm" href="/me/notifications">${icon('list')}كل الإشعارات</a>
      </div>
    </div>` : '';

  return studentShell({
    title: 'حسابي',
    student,
    unread,
    body: `
    <div class="stu-card">
      <div class="stu-head"><div class="in">
        <div class="lect">حساب الطالب</div>
        <h2>${esc(student.name)}</h2>
        <div class="meta">
          <span>${icon('user')}${esc(student.id)}</span>
          <span>${icon('book')}${esc(student.group_name || '—')}</span>
          <span>${icon('shield')}الرقم القومي: ${esc(student.nationalMasked || '—')}</span>
        </div>
      </div></div>
      <div class="stu-body">
        <div class="row spread" style="margin-bottom:12px">
          <div>${statusBadge(student.status)}</div>
          <div class="tiny muted">${student.last_login_at ? 'آخر دخول ' + fmtDayShort(student.last_login_at) + ' ' + fmtTime(student.last_login_at) : 'أول دخول'}</div>
        </div>
        <p class="small muted" style="margin-bottom:14px">${esc(student.statusHint || '')}</p>
        <div class="stats" style="grid-template-columns:repeat(3,1fr)">
          <div class="stat ok"><div class="k">حضرت</div><div class="v num">${stats.attended}</div></div>
          <div class="stat"><div class="k">جلسات الكلية</div><div class="v num">${stats.total}</div></div>
          <div class="stat acc"><div class="k">النسبة</div><div class="v num">${stats.pct}<small>%</small></div>
            <div class="bar"><i style="width:${stats.pct}%"></i></div></div>
        </div>
        ${courses.length ? `
        <div class="card" style="margin-top:16px">
          <div class="card-h"><h3>موادي وحالتي فيها</h3>
            <a class="btn btn-o btn-sm" href="/me/excuses">${icon('up')}أعذاري</a></div>
          <div class="card-b" style="overflow-x:auto">
            <table class="table">
              <thead><tr><th>المادة</th><th>حضرت</th><th>غياب</th><th>نسبة الغياب</th><th>الحالة</th></tr></thead>
              <tbody>${courses.map((c) => `
                <tr>
                  <td><div class="cell-main">${esc(c.lecture.code)}</div><div class="cell-sub">${esc(c.lecture.name)}</div></td>
                  <td class="nowrap num">${c.present} / ${c.total}</td>
                  <td class="nowrap num">${c.hours.absent} ساعة${c.excused ? ` <span class="tiny muted">(+${c.hours.excused} معذور)</span>` : ''}</td>
                  <td class="nowrap num">${c.absencePct}%</td>
                  <td class="nowrap"><span class="badge ${c.statusBadge}">${esc(c.statusLabel)}</span>
                    ${(c.kinds || []).length ? `<div class="cell-sub">${c.kinds.map((k) => `${esc(k.kind)} ${k.absencePct}%`).join(' · ')}</div>` : ''}
                    ${(c.dates || []).length ? `<div class="cell-sub tiny muted">غياب: ${c.dates.slice(0, 3).map((d) => fmtDayShort(d)).join(' · ')}${c.dates.length > 3 ? ' …' : ''}</div>` : ''}</td>
                </tr>`).join('')}</tbody>
            </table>
          </div>
        </div>` : ''}
        ${unread ? `<a class="btn btn-o btn-block" style="margin-top:14px" href="/me/notifications">${icon('alert')}عندك ${unread} إشعار جديد</a>` : ''}
        ${student.status === 'active' ? `<a class="btn btn-p btn-block btn-lg" style="margin-top:14px" href="/code">${icon('qr')}إدخال كود الحضور</a>` : ''}
        ${student.status === 'unverified' ? `<a class="btn btn-p btn-block btn-lg" style="margin-top:14px" href="/verify?email=${encodeURIComponent(student.email || '')}">${icon('mail')}تأكيد البريد</a>` : ''}
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('user')}بياناتي</h3><span class="pill">تعديل الاسم والموبايل</span></div>
      <div class="card-b">
        ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
        ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
        <form method="post" action="/me/profile" class="stu-form">
          <div class="field"><label>الاسم</label>
            <input name="name" value="${esc(student.name)}" required>
            <span class="hint">صحّح الإملاء لو فيه خطأ في الكشف.</span></div>
          <div class="field"><label>الموبايل (اختياري)</label>
            <input name="mobile" value="${esc(student.mobile || '')}" inputmode="numeric" placeholder="01xxxxxxxxx">
            <span class="hint">اختياري تمامًا — مش مطلوب لتسجيل الحضور. تقدر تمسحه في أي وقت.</span></div>
          <div class="field"><label>الرقم الجامعي</label>
            <input value="${esc(student.id)}" disabled>
            <span class="hint">ثابت — تغييره من شؤون الطلاب فقط.</span></div>
          <div class="field"><label>الرقم القومي</label>
            <input value="${esc(student.nationalMasked || '—')}" disabled dir="ltr">
            <span class="hint">ثابت — تغييره من شؤون الطلاب فقط.</span></div>
          <button class="btn btn-o" type="submit">حفظ البيانات</button>
        </form>
      </div>
    </div>
    ${clinicalBox}
    ${warnBox}
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>سجل الحضور</h3><span class="pill">${records.length} جلسة</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>المحاضرة</th><th>التاريخ</th><th>الطريقة</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="3" class="empty">لا يوجد حضور مسجّل بعد.</td></tr>'}</tbody>
        </table>
      </div>
    </div>`
  });
}

function codePage({ student }) {
  return studentShell({
    title: 'إدخال كود الحضور',
    student,
    body: `
    <div class="stu-card">
      <div class="stu-head"><div class="in">
        <div class="lect">كود الحضور اليدوي</div>
        <h2>اكتب الكود الظاهر على شاشة المحاضرة</h2>
        <div class="meta"><span>${icon('clock')}الكود بيتغيّر كل ٣٠ ثانية</span></div>
      </div></div>
      <div class="stu-body" id="code-root">
        <form class="stu-form" id="code-form">
          <div class="field"><label>الكود (٦ أرقام)</label>
            <input name="code" id="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" required autofocus
              class="code-input" placeholder="000000" dir="ltr"></div>
          <div id="code-msg"></div>
          <button class="btn btn-p btn-lg btn-block" type="submit" id="code-sub">تسجيل الحضور</button>
        </form>
      </div>
    </div>
    <script src="/code.js"></script>`
  });
}

/* =======================================================================
   مركز الإشعارات (v5)
   ======================================================================= */
function notificationsPage({ student, rows, unread = 0, notice = null }) {
  const items = rows.map((n) => `
    <div class="notif-item ${n.read_at ? '' : 'unread'}">
      <span class="notif-dot ${n.read_at ? 'read' : ''}"></span>
      <div class="grow">
        <div class="cell-main">${esc(n.title)}</div>
        <div class="small muted" style="margin-top:2px">${esc(n.body || '')}</div>
        <div class="tiny muted" style="margin-top:6px">${fmtDayShort(n.created_at)} · ${fmtTime(n.created_at)}
          ${n.lecture_code ? ' · ' + esc(n.lecture_code) : ''}
          ${n.email_status === 'sent' ? ' · اتبعت بالإيميل' : ''}</div>
      </div>
      ${n.read_at ? '' : `<form method="post" action="/me/notifications/${n.id}/read" style="display:flex;align-items:flex-start">
        <button class="btn btn-g btn-sm" type="submit">تم</button></form>`}
    </div>`).join('');

  return studentShell({
    title: 'الإشعارات',
    student,
    unread,
    body: `
    <div class="card">
      <div class="card-h"><h3>${icon('alert')}الإشعارات</h3>
        <span class="pill">${unread} جديد</span></div>
      ${rows.length && unread ? `<div class="card-b" style="border-bottom:1px solid var(--line)">
        <form method="post" action="/me/notifications/read-all">
          <button class="btn btn-o btn-sm" type="submit">تعليم الكل كمقروء</button></form></div>` : ''}
      <div class="card-b" style="padding:0">
        ${items || '<div class="empty">مفيش إشعارات.</div>'}
      </div>
    </div>
    <p class="tiny muted" style="margin-top:12px">الإشعار بيوصل هنا أول ما غيابك في مادة يوصل الحد المسموح.
      لو حضّرت ورجعت تحت الحد، الإشعار القديم بيفضل في السجل.</p>
    <a class="btn btn-o btn-block" style="margin-top:12px" href="/me">${icon('arrow')}رجوع لحسابي</a>`
  });
}

module.exports = { signupPage, verifyPage, studentLoginPage, studentPasswordPage, mePage, codePage, studentShell, authShell, notificationsPage };
