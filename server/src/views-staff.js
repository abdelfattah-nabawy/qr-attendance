'use strict';
/** صفحات الموظفين: لوحة عضو هيئة التدريس، إدارة الحسابات، تغيير كلمة المرور، سجل التدقيق. */
const { esc, icon, layout, fmtTime, fmtDate, fmtDayShort, weekday, pct, roleLabel } = require('./views');
const config = require('./config');

/* =======================================================================
   لوحة عضو هيئة التدريس: مواده وجلساته هو بس
   ======================================================================= */
function facultyHomePage({ user, lectures, sessions, openSession, stats, notice, planDefaults = {} }) {
  const openCard = openSession ? `
  <div class="hero">
    <div class="hero-in">
      <div class="hero-top">
        <div>
          <div class="row" style="gap:8px;margin-bottom:6px"><span class="badge b-live"><i class="d"></i>جلسة مفتوحة الآن</span>
            <span class="badge b-mute">${esc(openSession.lecture_code || '')}</span></div>
          <h2>${esc(openSession.title)}</h2>
          <div class="meta">
            <span>${icon('pin')}${esc(openSession.hall || '—')}</span>
            <span>${icon('clock')}بدأت ${fmtTime(openSession.opened_at)}</span>
            <span>${icon('users')}${openSession.present} حاضرًا</span>
          </div>
        </div>
        <div class="row" style="gap:8px">
          <a class="btn btn-p" href="/session/${openSession.id}/screen" target="_blank">${icon('screen')}شاشة العرض</a>
          <a class="btn btn-o" href="/session/${openSession.id}">${icon('chart')}الحضور المباشر</a>
        </div>
      </div>
    </div>
  </div>` : `<div class="card"><div class="card-b empty">${icon('qr')}<div>مفيش جلسة مفتوحة دلوقتي — ابدأ جلسة من النموذج.</div></div></div>`;

  const startForm = lectures.length ? `
  <div class="card">
    <div class="card-h"><h3>بدء جلسة حضور</h3><span class="pill">${icon('play')}موادك فقط</span></div>
    <div class="card-b">
      <form method="post" action="/sessions" class="form-grid">
        <div class="field"><label>المادة</label>
          <select name="lecture_id" required>${lectures.map((l) => `<option value="${l.id}">${esc(l.code)} — ${esc(l.name)}</option>`).join('')}</select></div>
        <div class="field"><label>عنوان المحاضرة</label><input name="title" placeholder="مثال: فسيولوجيا القلب — المحاضرة ٧" required></div>
        <div class="field"><label>القاعة</label><input name="hall" value="مدرج أ — الدور الثاني"></div>
        <div class="field"><label>نوع المحاضرة</label>
          <select name="kind" id="sess-kind">
            <option value="نظري">نظري</option>
            <option value="عملي">عملي</option>
            <option value="إكلينيكي">إكلينيكي</option>
          </select></div>
        <div class="field"><label>عدد الساعات</label>
          <input name="hours" id="sess-hours" type="number" min="0.5" max="12" step="0.5" value="1"></div>
        <div class="field"><label>نطاق GPS (متر)</label><input name="radius" type="number" min="20" step="10" value="150"></div>
        <div class="field"><label>خط عرض القاعة (اختياري)</label>
          <input name="geo_lat" inputmode="decimal" placeholder="30.5566" dir="ltr"></div>
        <div class="field"><label>خط طول القاعة (اختياري)</label>
          <input name="geo_lng" inputmode="decimal" placeholder="31.0106" dir="ltr"></div>
        <div class="field" style="grid-column:1/-1"><button class="btn btn-p btn-lg" type="submit">${icon('play')}بدء الجلسة الآن</button>
          <span class="tiny muted" style="margin-inline-start:10px">بتُغلق جلستك المفتوحة السابقة تلقائيًا.</span></div>
      </form>
      <script>
        (function () {
          var plan = ${JSON.stringify(planDefaults || {})};
          var lec = document.querySelector('select[name="lecture_id"]');
          var kind = document.getElementById('sess-kind');
          var hrs = document.getElementById('sess-hours');
          if (!lec || !kind || !hrs) return;
          function sync() {
            var per = plan[lec.value] || {};
            var h = per[kind.value];
            if (h) hrs.value = h;
          }
          lec.addEventListener('change', sync);
          kind.addEventListener('change', sync);
          sync();
        })();
      </script>
    </div>
  </div>` : `
  <div class="card"><div class="card-b empty">${icon('book')}
    <div>مفيش مواد مسندة لحسابك لسه — مدير النظام هو اللي بيسند المواد لأعضاء هيئة التدريس.</div></div></div>`;

  const statCards = `
  <div class="stats">
    <div class="stat"><div class="k">${icon('book')}موادي</div><div class="v num">${stats.lectures}</div></div>
    <div class="stat ok"><div class="k">${icon('check')}حضور اليوم</div><div class="v num">${stats.todayPresent}<small>${stats.todayPct}%</small></div>
      <div class="bar"><i style="width:${stats.todayPct}%"></i></div></div>
    <div class="stat acc"><div class="k">${icon('cal')}جلساتي هذا الأسبوع</div><div class="v num">${stats.weekSessions}</div></div>
    <div class="stat warn"><div class="k">${icon('alert')}ملاحظات</div><div class="v num">${stats.flags}<small>هذا الأسبوع</small></div></div>
  </div>`;

  const rows = sessions.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.title)}</div>
        <div class="cell-sub">${fmtDayShort(s.opened_at)} ${fmtTime(s.opened_at)} · ${s.present} حاضر</div></td>
      <td class="nowrap"><span class="badge ${s.status === 'open' ? 'b-live' : 'b-mute'}">${s.status === 'open' ? 'مفتوحة' : 'منتهية'}</span></td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/session/${s.id}">فتح</a></td>
    </tr>`).join('');

  return layout({
    title: 'لوحتي', user, active: 'dashboard',
    body: `
    <div class="page-head"><div><h1>أهلًا ${esc(user.name)}</h1>
      <p class="muted small">${weekday(new Date().toISOString())} ${fmtDate(new Date().toISOString())} · ${esc(roleLabel(user.role))}</p></div>
      <a class="btn btn-o btn-sm" href="/sessions/export.csv">${icon('down')}تصدير حضور جلساتي</a></div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${statCards}
    <div class="grid" style="margin-top:18px">
      <section style="display:grid;gap:18px">${openCard}${startForm}</section>
      <aside style="display:grid;gap:18px">
        <div class="card">
          <div class="card-h"><h3>${icon('book')}موادي</h3><a class="btn btn-g btn-sm" href="/lectures">الكل</a></div>
          <div class="card-b" style="padding:6px 10px 10px">
            <table class="table compact"><tbody>${lectures.map((l) => `<tr>
              <td><div class="cell-main">${esc(l.name)}</div><div class="cell-sub num">${esc(l.code)}</div></td>
              <td class="nowrap tiny muted">${l.sessions_count} جلسة</td></tr>`).join('')
              || '<tr><td class="empty">لا توجد مواد مسندة.</td></tr>'}</tbody></table>
          </div>
        </div>
        <div class="card">
          <div class="card-h"><h3>آخر جلساتي</h3><a class="btn btn-g btn-sm" href="/sessions">الكل</a></div>
          <div class="card-b" style="padding:6px 10px 10px">
            <table class="table compact"><tbody>${rows || '<tr><td class="empty">لا توجد جلسات بعد</td></tr>'}</tbody></table>
          </div>
        </div>
      </aside>
    </div>`
  });
}

/* =======================================================================
   إدارة حسابات الموظفين (المدير فقط)
   ======================================================================= */
function adminUsersPage({ user, staff, counts, flash, notice, error }) {
  const roleBadge = (u) => `<span class="badge ${u.role === 'admin' ? 'b-brand' : u.role === 'affairs' ? 'b-ok' : 'b-mute'}">${esc(roleLabel(u.role))}</span>`;

  const rows = staff.map((u) => `
    <tr class="${u.active ? '' : 'row-off'}">
      <td><div class="cell-main">${esc(u.name)}${u.is_demo ? ' <span class="badge b-warn">تجريبي</span>' : ''}</div>
        <div class="cell-sub mono" dir="ltr">${esc(u.username)}</div></td>
      <td class="nowrap">${roleBadge(u)}</td>
      <td class="nowrap">${u.active ? '<span class="badge b-ok">مفعّل</span>' : '<span class="badge b-bad">موقوف</span>'}
        ${u.must_change_password ? ' <span class="badge b-warn">لم يغيّر كلمة المرور</span>' : ''}</td>
      <td class="nowrap tiny muted">${u.last_login_at ? fmtDate(u.last_login_at) : 'لم يدخل'}</td>
      <td class="nowrap">
        <form method="post" action="/admin/users/${u.id}/reset-password" style="display:inline"
          onsubmit="return confirm('كلمة مرور مؤقتة جديدة للحساب ده؟')">
          <button class="btn btn-g btn-sm">كلمة مرور جديدة</button></form>
        ${u.role === 'admin' ? '' : (u.active
          ? `<form method="post" action="/admin/users/${u.id}/deactivate" style="display:inline"><button class="btn btn-g btn-sm">إيقاف</button></form>`
          : `<form method="post" action="/admin/users/${u.id}/activate" style="display:inline"><button class="btn btn-o btn-sm">تفعيل</button></form>`)}
        ${u.role === 'admin' ? '' : `<form method="post" action="/admin/users/${u.id}/delete" style="display:inline"
          onsubmit="return confirm('حذف الحساب؟ جلساته وحضورها بتتشال كمان.')"><button class="btn btn-d btn-sm">حذف</button></form>`}
      </td>
    </tr>`).join('');

  return layout({
    title: 'حسابات الموظفين', user, active: 'users', wide: true,
    body: `
    <div class="page-head">
      <div><h1>حسابات الموظفين</h1>
        <p class="muted small">${counts.affairs} شئون طلاب · ${counts.faculty} عضو هيئة تدريس · ${counts.mustChange} لم يغيّر كلمة المرور</p></div>
      <a class="btn btn-o btn-sm" href="/admin">رجوع للوحة التحكم</a>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    ${flash ? `<div class="card" style="border-color:#a7e3c0;background:#f2fbf5">
      <div class="card-b">
        <div class="row" style="gap:10px;align-items:flex-start">${icon('key')}
          <div><b>الحساب اتعمل. البيانات دي بتظهر مرة واحدة بس:</b>
            <div class="credbox"><span>اسم المستخدم</span><code dir="ltr">${esc(flash.username)}</code>
              <span>كلمة المرور المؤقتة</span><code dir="ltr">${esc(flash.password)}</code></div>
            <p class="tiny muted" style="margin-top:8px">${esc(flash.name)} — ${esc(roleLabel(flash.role))} · هيتطلب تغيير كلمة المرور عند أول دخول.</p>
          </div></div>
      </div></div>` : ''}
    <div class="grid">
      <section class="card"><div class="card-h"><h3>${icon('key')}الحسابات</h3></div>
        <div class="card-b" style="padding:0">
          <table class="table">
            <thead><tr><th>الموظف</th><th>النوع</th><th>الحالة</th><th>آخر دخول</th><th></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="empty">لا توجد حسابات.</td></tr>'}</tbody>
          </table>
        </div>
      </section>
      <aside class="card">
        <div class="card-h"><h3>${icon('plus')}حساب جديد</h3><span class="pill">شئون طلاب أو هيئة تدريس</span></div>
        <div class="card-b">
          <form method="post" action="/admin/users" class="stu-form">
            <div class="field"><label>الاسم</label><input name="name" required placeholder="مثال: أ. سامية عبد الله"></div>
            <div class="field"><label>اسم المستخدم أو البريد</label><input name="username" required dir="ltr" placeholder="s.abdullah"></div>
            <div class="field"><label>النوع</label>
              <select name="role" required>
                <option value="affairs">شئون الطلاب</option>
                <option value="affairs_manager">مدير شؤون الطلاب</option>
                <option value="faculty">عضو هيئة تدريس</option>
                <option value="dept_coordinator">منسق القسم</option>
                <option value="vice_dean">وكيل الكلية</option>
                <option value="dean">عميد الكلية</option>
              </select></div>
            <div class="field"><label>القسم (لمنسق القسم)</label>
              <input name="department" placeholder="مثال: الميكروبيولوجي">
              <span class="hint">إلزامي للمنسق — بيشوف مواد القسم ده بس.</span></div>
            <div class="field"><label>الفرقة (اختياري للمنسق)</label>
              <input name="dept_level" placeholder="1 أو 2 … اتركها فاضية لقسم كامل"></div>
            <div class="field"><label>كلمة مرور مؤقتة (اتركها فاضية ونجهّزها)</label>
              <input name="password" dir="ltr" autocomplete="new-password" placeholder="تتولد تلقائيًا وتظهر مرة واحدة">
              <span class="hint">الحساب بيتطلب تغييرها عند أول دخول.</span></div>
            <button class="btn btn-p btn-block" type="submit">${icon('plus')}إنشاء الحساب</button>
          </form>
          <p class="tiny muted" style="margin-top:12px">المدير هو الوحيد اللي بينشئ حسابات شئون الطلاب وأعضاء هيئة التدريس.
          إسناد المواد لعضو هيئة التدريس من صفحة <a href="/lectures">المواد</a>.</p>
        </div>
      </aside>
    </div>`
  });
}

/* =======================================================================
   تغيير كلمة المرور (إجباري عند أول دخول)
   ======================================================================= */
function passwordPage({ user, error, required, notice }) {
  return layout({
    title: 'كلمة المرور', user,
    body: `
    <div class="page-head"><div><h1>كلمة المرور</h1>
      <p class="muted small">${esc(user.name)} · ${esc(roleLabel(user.role))} · <span class="mono" dir="ltr">${esc(user.username)}</span></p></div></div>
    ${required ? `<div class="alert alert-warn">${icon('lock')}<span>لازم تغيّر كلمة المرور المؤقتة قبل ما تكمّل.</span></div>` : ''}
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
    <div class="card" style="max-width:460px">
      <div class="card-b">
        <form method="post" action="/password" class="stu-form">
          <div class="field"><label>كلمة المرور الحالية</label>
            <input name="current" type="password" autocomplete="current-password" required ${required ? 'autofocus' : ''}></div>
          <div class="field"><label>كلمة المرور الجديدة</label>
            <input name="next" type="password" autocomplete="new-password" required minlength="8">
            <span class="hint">٨ حروف على الأقل، ومختلفة عن اسم المستخدم.</span></div>
          <div class="field"><label>تأكيد كلمة المرور</label>
            <input name="confirm" type="password" autocomplete="new-password" required minlength="8"></div>
          <button class="btn btn-p btn-block" type="submit">${icon('check')}حفظ كلمة المرور</button>
        </form>
      </div>
    </div>`
  });
}

/* =======================================================================
   سجل التدقيق (المدير فقط)
   ======================================================================= */
function auditPage({ user, rows }) {
  const body = rows.map((r) => `
    <tr>
      <td class="nowrap tiny muted">${esc(String(r.at).replace('T', ' ').slice(0, 16))}</td>
      <td class="nowrap mono tiny" dir="ltr">${esc(r.actor || '—')}</td>
      <td class="nowrap"><span class="badge b-mute">${esc(roleLabel(r.role) || '—')}</span></td>
      <td class="nowrap mono tiny" dir="ltr">${esc(r.action)}</td>
      <td class="tiny muted">${esc(String(r.detail || '').slice(0, 120))}</td>
    </tr>`).join('');
  return layout({
    title: 'سجل التدقيق', user, active: 'dashboard', wide: true,
    body: `
    <div class="page-head"><div><h1>سجل التدقيق</h1>
      <p class="muted small">آخر ${rows.length} عملية — كل صف فيه مين عملها ودوره.</p></div>
      <a class="btn btn-o btn-sm" href="/admin">رجوع</a></div>
    <div class="card"><div class="card-b" style="padding:0">
      <table class="table">
        <thead><tr><th>الوقت</th><th>الفاعل</th><th>الدور</th><th>العملية</th><th>التفاصيل</th></tr></thead>
        <tbody>${body || '<tr><td colspan="5" class="empty">السجل فاضي.</td></tr>'}</tbody>
      </table>
    </div></div>`
  });
}

module.exports = { facultyHomePage, adminUsersPage, passwordPage, auditPage };
