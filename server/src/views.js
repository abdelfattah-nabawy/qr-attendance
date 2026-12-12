'use strict';
/** قوالب HTML (عربي RTL). كل الصفحات تُبنى هنا كسلاسل نصية بدون محرك قوالب. */
const config = require('./config');

const TZ = config.tz;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dt = (iso, opts = {}) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: TZ, ...opts }).format(new Date(iso));
const fmtTime = (iso) => dt(iso, { hour: '2-digit', minute: '2-digit' });
const fmtDate = (iso) => dt(iso, { day: 'numeric', month: 'long', year: 'numeric' });
const fmtDayShort = (iso) => dt(iso, { day: 'numeric', month: 'short' });
const weekday = (iso) => dt(iso, { weekday: 'long' });
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const initials = (name) => String(name || '').trim().slice(0, 1);

const ROLE_LABEL = { admin: 'مدير النظام', affairs: 'شئون الطلاب', faculty: 'عضو هيئة تدريس', student: 'طالب' };
const roleLabel = (role) => ROLE_LABEL[role] || role || '';

const ICONS = {
  qr: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM19 19h2v2h-2zM19 14h2M14 21h3"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13A4 4 0 0 1 16 11"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  down: '<path d="M12 3v12"/><path d="m7 12 5 5 5-5"/><path d="M5 21h14"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
  alert: '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18"/>',
  play: '<path d="M6 4l14 8-14 8z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  screen: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
  out: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15v3M12 10v8M17 6v12"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m3 6 9 7 9-7"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 8-8 3 3-2 2-2-2-3 3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  lock: '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  arrow: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>'
};
const icon = (name, cls) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"${cls ? ` class="${cls}"` : ''}>${ICONS[name] || ''}</svg>`;

/* عدد الطلبات المنتظرة يظهر كشارة في القائمة — يُضبط قبل كل عرض */
let pendingBadge = 0;
const setPendingBadge = (n) => { pendingBadge = Number(n) || 0; };

/** بصمة نسخة الأصول: بتتغيّر مع كل نشر فالمتصفح مايستخدمش CSS قديم من الكاش */
const ASSET_V = String(process.env.RENDER_GIT_COMMIT || process.env.APP_VERSION || Date.now()).slice(0, 10);
const asset = (href) => href + (href.includes('?') ? '&' : '?') + 'v=' + ASSET_V;

function navFor(user) {
  if (!user) return [];
  if (user.role === 'admin') {
    return [
      ['/admin', 'dashboard', 'لوحة التحكم'],
      ['/sessions', 'sessions', 'الجلسات'],
      ['/courses', 'courses', 'المواد'],
      ['/affairs', 'affairs', 'شئون الطلاب'],
      ['/admin/users', 'users', 'حسابات الموظفين'],
      ['/admin/doctors', 'doctors', 'الدكاترة'],
      ['/admin/staff/import', 'import', 'استيراد حسابات'],
      ['/timetable', 'timetable', 'الجدول'],
      ['/stats', 'stats', 'الإحصائيات'],
      ['/faculty', 'faculty', 'لوحة التدريس'],
      ['/clinical', 'clinical', 'التدريب الإكلينيكي'],
      ['/lectures', 'lectures', 'مواد التدريس'],
      ['/reports', 'reports', 'تقاريري'],
      ['/admin/setup-links', 'setup', 'روابط الإعداد'],
      ['/admin/system', 'system', 'النظام']
    ];
  }
  if (user.role === 'dean' || user.role === 'vice_dean') {
    return [
      ['/admin', 'dashboard', 'لوحة الكلية'],
      ['/courses', 'courses', 'المواد'],
      ['/affairs/reports', 'reports', 'تقارير الحضور'],
      ['/affairs/warnings', 'warnings', 'الإنذارات'],
      ['/affairs/deprived', 'deprived', 'الحرمان'],
      ['/affairs/letters', 'letters', 'الخطابات'],
      ['/audit', 'audit', 'سجل التغييرات'],
      ['/timetable', 'timetable', 'الجدول'],
      ['/stats', 'stats', 'الإحصائيات']
    ];
  }
  if (user.role === 'affairs' || user.role === 'affairs_manager') {
    return [
      ['/affairs', 'affairs', 'الطلاب'],
      ['/affairs/attendance', 'attendance', 'الحضور'],
      ['/affairs/rosters', 'rosters', 'كشوف المواد'],
      ['/clinical', 'clinical', 'التدريب الإكلينيكي'],
      ['/affairs/warnings', 'warnings', 'الإنذارات'],
      ['/affairs/deprived', 'deprived', 'الحرمان'],
      ['/affairs/excuses', 'excuses', 'الأعذار'],
      ['/affairs/reports', 'reports', 'التقارير'],
      ['/affairs/letters', 'letters', 'الخطابات'],
      ['/affairs/audit', 'audit', 'السجل'],
      ['/admin/doctors', 'doctors', 'الدكاترة'],
      ['/courses', 'courses', 'المواد'],
      ['/stats', 'stats', 'الإحصائيات']
    ];
  }
  if (user.role === 'vice_dean' || user.role === 'dean') {
    return [
      ['/admin', 'dashboard', 'لوحة التحكم'],
      ['/sessions', 'sessions', 'الجلسات'],
      ['/courses', 'courses', 'المواد'],
      ['/affairs', 'affairs', 'شئون الطلاب'],
      ['/admin/users', 'users', 'حسابات الموظفين'],
      ['/admin/doctors', 'doctors', 'الدكاترة'],
      ['/admin/staff/import', 'import', 'استيراد حسابات'],
      ['/timetable', 'timetable', 'الجدول'],
      ['/stats', 'stats', 'الإحصائيات'],
      ['/admin/system', 'system', 'النظام']
    ];
  }
  if (user.role === 'dept_coordinator') {
    return [
      ['/dept', 'dept', 'قسمي'],
      ['/clinical', 'clinical', 'التدريب الإكلينيكي'],
      ['/dept/doctors/new', 'deptNew', 'دكتور جديد'],
      ['/password', 'password', 'كلمة المرور']
    ];
  }
  return [['/faculty', 'dashboard', 'لوحتي'], ['/sessions', 'sessions', 'جلساتي'], ['/clinical', 'clinical', 'التدريب الإكلينيكي'], ['/lectures', 'lectures', 'موادي'],
    ['/timetable', 'timetable', 'الجدول'], ['/reports', 'reports', 'تقاريري'], ['/stats', 'stats', 'الإحصائيات']];
}

/** أقصى عدد لينكات في الصف الأول — الباقي بيروح لقائمة «المزيد» عشان الهيدر يفضل سطر واحد */
const NAV_PRIMARY_MAX = 5;

/**
 * بيقسّم لينكات التنقل: صف أول + «المزيد».
 * القسم النشط بيطلع دايمًا للصف الأول (وبيتبدّل مع آخر لينك فيه) عشان المستخدم
 * مايدوّرش على نفسه في قائمة مخفية.
 */
function splitNav(items, active) {
  let primary = items.slice(0, NAV_PRIMARY_MAX);
  let more = items.slice(NAV_PRIMARY_MAX);
  const idx = more.findIndex(([, key]) => key === active);
  if (idx >= 0) {
    const picked = more.splice(idx, 1)[0];
    const moved = primary.pop();
    primary = primary.concat([picked]);
    more = [moved].concat(more);
  }
  return { primary, more };
}

function layout({ title, user, body, active = '', bodyClass = '', wide = false }) {
  const navItems = navFor(user);
  const { primary, more } = user ? splitNav(navItems, active) : { primary: [], more: [] };
  const navLink = ([href, key, label]) =>
    `<a href="${href}" class="${active === key ? 'on' : ''}">${label}${key === 'affairs' && pendingBadge > 0 ? ` <span class="navdot">${pendingBadge}</span>` : ''}</a>`;
  /* القائمة بتشمل كل اللينكات: على الشاشات الكبيرة الأهم ظاهر في الصف وده زيادة،
     وعلى الموبايل الصف بيتخفي فالقائمة لوحدها بتكفي، وعنوانها اسم القسم الحالي. */
  const activeLabel = (navItems.find(([, key]) => key === active) || [null, null, 'المزيد'])[2];
  const nav = user ? `<nav class="topnav">${primary.map(navLink).join('')}</nav>
  <details class="navmore"><summary><span class="sm-hide">${more.length ? 'المزيد' : 'القائمة'}</span><span class="sm-show">${activeLabel}</span></summary>
    <div class="navmenu">
      <div class="navmenu-head">${activeLabel}</div>
      <div class="navmenu-desk">${more.map(navLink).join('')}</div>
      <div class="navmenu-mob">${navItems.map(navLink).join('')}</div>
    </div></details>` : '';
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1220">
<title>${esc(title)} · حضور</title>
<link rel="manifest" href="/manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<link rel="stylesheet" href="${asset('/app.css')}">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#0d7a6f"/><path d="M7 7h4v4H7zM13 7h4v4h-4zM7 13h4v4H7zM14 14h3v3h-3z" fill="#fff"/></svg>')}">
</head>
<body class="${bodyClass}">
${user ? `<header class="topbar"><div class="topbar-in">
  <a class="brand" href="${user.role === 'admin' ? '/admin' : user.role === 'affairs' ? '/affairs' : '/faculty'}"><span class="brand-mark">${icon('qr')}</span><span>حضور<small>HUDOOR · ATTENDANCE</small></span></a>
  ${nav}
  <div class="grow"></div>
  <a class="userchip" href="/password" title="تغيير كلمة المرور"><span class="av">${esc(initials(user.name))}</span><span><span class="nm">${esc(user.name)}</span>${user.name === roleLabel(user.role) ? '' : `<span class="rl">${esc(roleLabel(user.role))}</span>`}</span></a>
  <form method="post" action="/logout" class="logout-form"><button class="btn btn-o btn-sm logoutbtn" type="submit"
    aria-label="خروج / تغيير الحساب" title="خروج / تغيير الحساب">${icon('out')}<span class="lo-tx">خروج</span><span class="lo-sub">/ تغيير الحساب</span></button></form>
</div></header>` : ''}
<main class="shell${wide ? ' wide' : ''}">${body}</main>
<div class="toast" id="toast"><span id="toast-tx"></span></div>
<script>(function(){var d=document.querySelector('.navmore');if(!d)return;
  document.addEventListener('click',function(e){if(d.open&&!d.contains(e.target))d.open=false;});
  document.addEventListener('keydown',function(e){if(e.key==='Escape')d.open=false;});
  d.addEventListener('click',function(e){if(e.target.closest('a'))d.open=false;});})();</script>
${user ? require('./views-help').helpPanel(user.role) : ''}
<script src="${asset('/qrcode.js')}" defer></script>
<script src="${asset('/app.js')}" defer></script>
<script>if ('serviceWorker' in navigator) { window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); }); }</script>
</body>
</html>`;
}

/* =======================================================================
   صفحة البداية: تلات بوابات + دخول المدير (مخفي شوية) — من غير أي بيانات أو دخول تلقائي
   ======================================================================= */
const DOORS = [
  {
    role: 'affairs', href: '/login?role=affairs', icon: 'users', title: 'شئون الطلاب',
    text: 'كشوف المواد، تصحيح بيانات الطلاب، ومتابعة الحضور والإنذارات — عرض فقط.'
  },
  {
    role: 'faculty', href: '/login?role=faculty', icon: 'book', title: 'عضو هيئة التدريس',
    text: 'فتح جلسة حضور لمادتك، شاشة العرض، والتسجيل اليدوي للغائبين.'
  },
  {
    role: 'student', href: '/student/login', icon: 'phone', title: 'طالب',
    text: 'تسجيل حضورك من الموبايل بالرقم الجامعي والرقم القومي.'
  }
];

function landingPage() {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1220">
<title>حضور · نظام حضور المحاضرات بالـ QR</title>
<link rel="stylesheet" href="${asset('/app.css')}">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#0d7a6f"/><path d="M7 7h4v4H7zM13 7h4v4h-4zM7 13h4v4H7zM14 14h3v3h-3z" fill="#fff"/></svg>')}">
</head>
<body class="land-body">
<div class="land">
  <header class="land-top">
    <div class="brand"><span class="brand-mark">${icon('qr')}</span><span>حضور<small>HUDOOR · ATTENDANCE</small></span></div>
  </header>

  <main class="land-main">
    <div class="land-hero">
      <h1>حضور</h1>
      <p>نظام حضور المحاضرات بالـ QR — كلية التمريض</p>
    </div>

    <div class="doors">
      ${DOORS.map((d) => `
      <a class="door door-${d.role}" href="${d.href}">
        <span class="door-ic">${icon(d.icon)}</span>
        <span class="door-tx"><b>${esc(d.title)}</b><span>${esc(d.text)}</span></span>
        <span class="door-go">${icon('arrow')}</span>
      </a>`).join('')}
    </div>

    <div class="land-foot">
      <a class="admin-door" href="/login?role=admin">${icon('lock')}دخول مدير النظام</a>
    </div>
  </main>

  <footer class="land-bottom">حضور · كلية التمريض · جامعة المنوفية</footer>
</div>
</body>
</html>`;
}

const DOOR_META = {
  admin: { title: 'دخول مدير البرنامج', sub: 'إدارة النظام والحسابات والجلسات.', icon: 'lock' },
  affairs: { title: 'دخول شئون الطلاب', sub: 'كشوف المواد، بيانات الطلاب، ومتابعة الحضور والإنذارات.', icon: 'users' },
  faculty: { title: 'دخول عضو هيئة التدريس', sub: 'جلساتك وموادك وحضور طلابك.', icon: 'book' }
};

function loginPage({ door = null, error = null, next = '/' }) {
  const meta = DOOR_META[door] || { title: 'تسجيل الدخول', sub: 'لحسابات شئون الطلاب وأعضاء هيئة التدريس وإدارة النظام.', icon: 'key' };
  const others = [
    ['admin', 'مدير البرنامج'],
    ['affairs', 'شئون الطلاب'],
    ['faculty', 'عضو هيئة التدريس']
  ].filter(([r]) => r !== door);
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.title)} · حضور</title><link rel="stylesheet" href="${asset('/app.css')}"></head>
<body class="login-body">
<div class="login-wrap">
  <a class="login-brand" href="/"><span class="brand-mark" style="width:46px;height:46px;border-radius:14px">${icon('qr')}</span>
    <div><b style="font-size:20px">حضور</b><div class="tiny muted">نظام حضور المحاضرات بالـ QR</div></div></a>
  <div class="card login-card${door === 'admin' ? ' login-card-admin' : ''}">
    <div class="card-b">
      <div class="login-door-ic">${icon(meta.icon)}</div>
      <h1 style="font-size:20px;margin-bottom:4px">${esc(meta.title)}</h1>
      <p class="small muted" style="margin-bottom:18px">${esc(meta.sub)}</p>
      ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}
      <form method="post" action="/login" class="stu-form">
        <input type="hidden" name="next" value="${esc(next)}">
        <input type="hidden" name="door" value="${esc(door || '')}">
        <div class="field"><label>اسم المستخدم</label><input name="username" autocomplete="username" required autofocus></div>
        <div class="field"><label>كلمة المرور</label><input name="password" type="password" autocomplete="current-password" required></div>
        <button class="btn btn-p btn-lg btn-block" type="submit">دخول</button>
      </form>
      <div class="auth-alt">
        ${door ? `<a href="/">رجوع</a><span class="dot">·</span>` : ''}
        ${others.map(([r, label]) => `<a href="/login?role=${r}">${esc(label)}</a>`).join('<span class="dot">·</span>')}
        <span class="dot">·</span><a href="/student/login">طالب</a>
      </div>
    </div>
  </div>
  <p class="tiny muted center" style="margin-top:14px">حضور · كلية التمريض · جامعة المنوفية</p>
</div>
</body></html>`;
}

/* =======================================================================
   لوحة المدير
   ======================================================================= */
function dashboardPage({ user, stats, openSession, sessions, lectures, review, staff, demo }) {
  const startForm = `
  <div class="card">
    <div class="card-h"><h3>بدء جلسة حضور</h3><span class="pill">${icon('play')}جاهزة للبروجيكتور</span></div>
    <div class="card-b">
      <form method="post" action="/sessions" class="form-grid">
        <div class="field"><label>المادة</label>
          <select name="lecture_id" required>${lectures.map((l) => `<option value="${l.id}">${esc(l.code)} — ${esc(l.name)}</option>`).join('')}</select></div>
        <div class="field"><label>عنوان المحاضرة</label><input name="title" placeholder="مثال: فسيولوجيا القلب — المحاضرة ٧" required></div>
        <div class="field"><label>القاعة</label><input name="hall" value="مدرج أ — الدور الثاني"></div>
        <div class="field"><label>نوع المحاضرة</label>
          <select name="kind">
            <option value="نظري">نظري</option>
            <option value="عملي">عملي</option>
            <option value="إكلينيكي">إكلينيكي</option>
          </select></div>
        <div class="field"><label>عدد الساعات</label><input name="hours" type="number" min="0.5" max="12" step="0.5" value="1"></div>
        <div class="field"><label>نطاق GPS (متر)</label><input name="radius" type="number" min="20" step="10" value="150"></div>
        <div class="field"><label>خط عرض القاعة (اختياري)</label>
          <input name="geo_lat" inputmode="decimal" placeholder="30.5566" dir="ltr"></div>
        <div class="field"><label>خط طول القاعة (اختياري)</label>
          <input name="geo_lng" inputmode="decimal" placeholder="31.0106" dir="ltr"></div>
        <div class="field" style="grid-column:1/-1"><button class="btn btn-p btn-lg" type="submit">${icon('play')}بدء الجلسة الآن</button>
          <span class="tiny muted" style="margin-inline-start:10px">تُغلق أي جلسة مفتوحة تلقائيًا.</span></div>
      </form>
    </div>
  </div>`;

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
            <span>${icon('users')}${openSession.present} من ${stats.students} حاضرًا</span>
          </div>
        </div>
        <div class="row" style="gap:8px">
          <a class="btn btn-p" href="/session/${openSession.id}/screen" target="_blank">${icon('screen')}شاشة العرض</a>
          <a class="btn btn-o" href="/session/${openSession.id}">${icon('chart')}الحضور المباشر</a>
        </div>
      </div>
    </div>
  </div>` : `<div class="card"><div class="card-b empty">${icon('qr')}<div>لا توجد جلسة مفتوحة الآن — ابدأ جلسة جديدة من النموذج.</div></div></div>`;

  const reviewCard = `
  <div class="card">
    <div class="card-h"><h3>${icon('user')}حسابات الطلاب</h3>
      <a class="btn btn-o btn-sm" href="/affairs">فتح شئون الطلاب</a></div>
    <div class="card-b">
      <div class="reviewgrid">
        <a class="reviewcell warn" href="/affairs?status=pending"><b class="num">${review.pending}</b><span>بيانات ناقصة</span></a>
        <a class="reviewcell ok" href="/affairs?status=active"><b class="num">${review.active}</b><span>حسابات مفعّلة</span></a>
        <a class="reviewcell bad" href="/affairs?status=blocked"><b class="num">${review.blocked}</b><span>محظورة</span></a>
      </div>
    </div>
  </div>`;

  const staffCard = `
  <div class="card">
    <div class="card-h"><h3>${icon('key')}حسابات الموظفين</h3>
      <a class="btn btn-o btn-sm" href="/admin/users">إدارة الحسابات</a></div>
    <div class="card-b">
      <div class="reviewgrid">
        <a class="reviewcell" href="/admin/users"><b class="num">${staff.affairs}</b><span>شئون الطلاب</span></a>
        <a class="reviewcell" href="/admin/users"><b class="num">${staff.faculty}</b><span>هيئة التدريس</span></a>
        <a class="reviewcell" href="/admin/users"><b class="num">${staff.mustChange}</b><span>لم يغيّر كلمة المرور</span></a>
      </div>
    </div>
  </div>`;

  const demoCard = demo && demo.total ? `
  <div class="card card-demo">
    <div class="card-h"><h3>${icon('alert')}حسابات تجريبية مفتوحة</h3><span class="badge b-warn">${demo.total} حسابات</span></div>
    <div class="card-b">
      <p class="small">الحسابات دي كلمة مرورها معروفة (123456789) ومخصصة للتجربة بس. احذفها قبل ما تستخدم النظام ببيانات حقيقية.</p>
      <table class="table compact" style="margin-top:10px"><tbody>
        ${demo.rows.map((d) => `<tr>
          <td><div class="cell-main">${esc(d.name)}</div><div class="cell-sub mono" dir="ltr">${esc(d.username)}</div></td>
          <td class="nowrap tiny muted">${esc(d.label)}</td>
          <td class="nowrap"><form method="post" action="/admin/demo/${d.kind === 'user' ? 'user' : 'student'}/${encodeURIComponent(d.id)}"
            onsubmit="return confirm('حذف الحساب التجريبي؟')"><button class="btn btn-d btn-sm">${icon('trash')}حذف</button></form></td>
        </tr>`).join('')}
      </tbody></table>
      <form method="post" action="/admin/demo/delete-all" style="margin-top:12px"
        onsubmit="return confirm('حذف كل الحسابات التجريبية؟')">
        <button class="btn btn-d btn-sm">${icon('trash')}حذف كل الحسابات التجريبية</button>
      </form>
    </div>
  </div>` : '';

  const statCards = `
  <div class="stats">
    <div class="stat"><div class="k">${icon('users')}الطلاب المفعّلون</div><div class="v num">${stats.students}</div></div>
    <div class="stat ok"><div class="k">${icon('check')}حضور اليوم</div><div class="v num">${stats.todayPresent}<small>${stats.todayPct}%</small></div>
      <div class="bar"><i style="width:${stats.todayPct}%"></i></div></div>
    <div class="stat acc"><div class="k">${icon('book')}جلسات هذا الأسبوع</div><div class="v num">${stats.weekSessions}</div></div>
    <div class="stat warn"><div class="k">${icon('alert')}ملاحظات مكافحة الغش</div><div class="v num">${stats.flags}<small>هذا الأسبوع</small></div></div>
  </div>`;

  const rows = sessions.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.title)}</div>
        <div class="cell-sub">${esc(s.lecture_code || '')} · ${fmtDayShort(s.opened_at)} ${fmtTime(s.opened_at)}</div></td>
      <td class="nowrap"><b class="num">${s.present}</b> <span class="muted">من ${stats.students}</span></td>
      <td class="nowrap"><span class="badge ${s.status === 'open' ? 'b-live' : 'b-mute'}">${s.status === 'open' ? 'مفتوحة' : 'منتهية'}</span></td>
      <td class="nowrap"><a class="btn btn-o btn-sm" href="/session/${s.id}">فتح</a></td>
    </tr>`).join('');

  return layout({
    title: 'لوحة التحكم', user, active: 'dashboard',
    body: `
    <div class="page-head"><div><h1>لوحة التحكم</h1><p class="muted small">${weekday(new Date().toISOString())} ${fmtDate(new Date().toISOString())}</p></div>
      <a class="btn btn-o btn-sm" href="/admin/audit">${icon('list')}سجل التدقيق</a></div>
    ${statCards}
    <div class="grid" style="margin-top:18px">
      <section style="display:grid;gap:18px">${openCard}${startForm}</section>
      <aside style="display:grid;gap:18px">
        ${demoCard}
        ${reviewCard}
        ${staffCard}
        <div class="card">
          <div class="card-h"><h3>آخر الجلسات</h3><a class="btn btn-g btn-sm" href="/sessions">الكل</a></div>
          <div class="card-b" style="padding:6px 10px 10px">
            <table class="table compact"><tbody>${rows || '<tr><td class="empty">لا توجد جلسات بعد</td></tr>'}</tbody></table>
          </div>
        </div>
      </aside>
    </div>`
  });
}

function statusBadge(status) {
  const map = {
    active: ['b-ok', 'مفعّل'],
    pending: ['b-warn', 'بانتظار الموافقة'],
    unverified: ['b-mute', 'لم يؤكد البريد'],
    blocked: ['b-bad', 'محظور']
  };
  const [cls, label] = map[status] || ['b-mute', status || '—'];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function sessionsPage({ user, sessions, lectures, filters }) {
  const rows = sessions.map((s) => `
    <tr>
      <td><div class="cell-main">${esc(s.title)}</div><div class="cell-sub">${esc(s.lecture_code || '')} · ${esc(s.hall || '')} · ${esc(s.lecturer_name || '')}</div></td>
      <td class="nowrap">${fmtDayShort(s.opened_at)}<div class="cell-sub">${weekday(s.opened_at)}</div></td>
      <td class="nowrap">${fmtTime(s.opened_at)}${s.closed_at ? ' — ' + fmtTime(s.closed_at) : ''}</td>
      <td class="nowrap"><b class="num">${s.present}</b> <span class="muted">من ${s.total} (${pct(s.present, s.total)}%)</span></td>
      <td class="nowrap"><span class="badge ${s.status === 'open' ? 'b-live' : 'b-mute'}">${s.status === 'open' ? 'مفتوحة' : 'منتهية'}</span></td>
      <td class="nowrap">
        <a class="btn btn-o btn-sm" href="/session/${s.id}">عرض</a>
        <a class="btn btn-g btn-sm" href="/session/${s.id}/export.csv">${icon('down')}</a>
      </td>
    </tr>`).join('');

  return layout({
    title: 'الجلسات', user, active: 'sessions',
    body: `
    <div class="page-head"><div><h1>${user.role === 'faculty' ? 'جلساتي' : 'سجل الجلسات'}</h1>
      <p class="muted small">${sessions.length} جلسة${user.role === 'faculty' ? ' — بتشوف جلساتك أنت بس' : ''}</p></div></div>
    <div class="card">
      <div class="card-h">
        <form method="get" action="/sessions" class="row wrap" style="gap:8px">
          <select name="lecture" onchange="this.form.submit()">
            <option value="">كل المواد</option>
            ${lectures.map((l) => `<option value="${l.id}"${String(filters.lecture) === String(l.id) ? ' selected' : ''}>${esc(l.code)} — ${esc(l.name)}</option>`).join('')}
          </select>
          <input name="q" value="${esc(filters.q || '')}" placeholder="ابحث في العناوين…" style="height:38px;border:1px solid var(--line2);border-radius:10px;padding:0 12px;width:220px">
          <button class="btn btn-o btn-sm" type="submit">تصفية</button>
        </form>
        <a class="btn btn-g btn-sm" href="/sessions/export.csv">${icon('down')}تصدير الكل</a>
      </div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>المحاضرة</th><th>التاريخ</th><th>الوقت</th><th>الحضور</th><th>الحالة</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">لا توجد جلسات مطابقة.</td></tr>'}</tbody>
        </table>
      </div>
    </div>`
  });
}

function lecturesPage({ user, lectures, faculty }) {
  const rows = lectures.map((l) => `
    <tr><td class="num nowrap">${esc(l.code)}</td>
    <td><div class="cell-main">${esc(l.name)}${l.is_demo ? ' <span class="badge b-warn">تجريبي</span>' : ''}</div>
      <div class="cell-sub">${esc(l.level || 'بدون مستوى')}${l.teachers_count > 1 ? ' · ' + l.teachers_count + ' دكتور' : ''}</div></td>
    <td>${esc(l.owner_name || l.lecturer || '—')}</td>
    <td class="nowrap">${l.sessions_count} جلسة</td>
    <td class="nowrap">${user.role === 'admin' ? `<form method="post" action="/lectures/${l.id}/owner" class="row" style="gap:6px">
      <select name="owner_user_id" style="height:30px;border:1px solid var(--line2);border-radius:8px;padding:0 8px;font-size:12.5px">
        <option value="">— بدون —</option>
        ${faculty.map((f) => `<option value="${f.id}"${Number(l.owner_user_id) === Number(f.id) ? ' selected' : ''}>${esc(f.name)}</option>`).join('')}
      </select>
      <button class="btn btn-g btn-sm">إسناد</button></form>
      <a class="btn btn-o btn-sm" href="/courses/${l.id}">إدارة الدكاترة</a>` : ''}</td></tr>`).join('');

  const addCard = user.role === 'admin' ? `
      <aside class="card"><div class="card-h"><h3>إضافة مادة</h3></div>
        <div class="card-b"><form method="post" action="/lectures" class="stu-form">
          <div class="field"><label>كود المادة</label><input name="code" placeholder="NUR-214" required></div>
          <div class="field"><label>اسم المادة</label><input name="name" required></div>
          <div class="field"><label>المستوى / الفرقة (اختياري)</label><input name="level" placeholder="الثالثة" maxlength="40"></div>
          <div class="field"><label>عضو هيئة التدريس</label>
            <select name="owner_user_id"><option value="">— بدون —</option>
              ${faculty.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}</select></div>
          <button class="btn btn-p" type="submit">${icon('plus')}إضافة</button>
        </form></div>
      </aside>` : '';

  return layout({
    title: 'المواد', user, active: 'lectures',
    body: `
    <div class="page-head"><div><h1>${user.role === 'faculty' ? 'موادي' : 'المواد والمحاضرات'}</h1>
      <p class="muted small">${lectures.length} مادة${user.role === 'faculty' ? ' مسندة لحسابك' : ''}</p></div></div>
    <div class="grid">
      <section class="card"><div class="card-b" style="padding:0">
        <table class="table"><thead><tr><th>الكود</th><th>المادة</th><th>عضو هيئة التدريس</th><th>الجلسات</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="empty">لا توجد مواد بعد.</td></tr>'}</tbody></table>
      </div></section>
      ${addCard}
    </div>`
  });
}

function errorPage({ user, code = 404, message = 'الصفحة غير موجودة.' }) {
  return layout({
    title: 'خطأ', user,
    body: `<div class="card" style="max-width:520px;margin:60px auto"><div class="card-b empty">
      ${icon('alert')}<h2 style="margin:6px 0 4px">${code}</h2><p>${esc(message)}</p>
      <a class="btn btn-o" style="margin-top:14px" href="${user ? (user.role === 'admin' ? '/admin' : user.role === 'affairs' ? '/affairs' : '/faculty') : '/'}">رجوع</a></div></div>`
  });
}

module.exports = {
  asset,
  esc, icon, layout, landingPage, loginPage, dashboardPage, sessionsPage, lecturesPage, errorPage,
  statusBadge, setPendingBadge, ROLE_LABEL, roleLabel, navFor,
  fmtTime, fmtDate, fmtDayShort, weekday, pct, initials, TZ
};
