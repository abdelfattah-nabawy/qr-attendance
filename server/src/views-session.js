'use strict';
/** صفحات الجلسة: شاشة المحاضر، شاشة العرض، وصفحة الطالب. */
const { esc, icon, layout, fmtTime, fmtDate, weekday, pct, initials } = require('./views');

function sessionPage({ user, session, lecture, totals }) {
  const s = session.settings;
  const settingsRows = `
    <div class="switch"><div class="tx"><b>حضور واحد لكل حساب</b><span>مفروض دائمًا في قاعدة البيانات: حساب واحد = تسجيل واحد في الجلسة</span></div>
      <button class="sw on" role="switch" aria-checked="true" disabled title="دائم التشغيل"></button></div>
    <div class="switch"><div class="tx"><b>بصمة الجهاز</b><span>يُسجّل الجهاز ويُرفع علم على الأجهزة المتكررة بين طلاب مختلفين</span></div>
      <button class="sw ${s.device ? 'on' : ''}" data-toggle="device" role="switch" aria-checked="${s.device}"></button></div>
    <div class="switch"><div class="tx"><b>قفل الجهاز بعد أول تسجيل</b><span>الجهاز اللي يسجّل حضور طالب ما يسجّلش لغيره خلال المدة (بمفتاح: جهاز + بصمة متصفح + IP)</span></div>
      <button class="sw ${s.deviceLock ? 'on' : ''}" data-toggle="deviceLock" role="switch" aria-checked="${s.deviceLock}"></button></div>
    <div class="gps-extra ${s.deviceLock ? '' : 'hide'}" data-lock-extra>
      <div class="field" style="max-width:160px"><label>مدة القفل (دقيقة)</label>
        <input type="number" min="5" max="240" step="5" value="${s.deviceLockMinutes || 30}" data-lock-minutes></div>
      <div class="tiny muted" style="align-self:end;padding-bottom:10px">القفل مرتبط بالجهاز + الـ IP معًا، فطلاب كتير على نفس شبكة الكلية مش بيتأثروا.</div>
    </div>
    <div class="switch"><div class="tx"><b>التحقق من الموقع (GPS)</b><span>يُطلب موقع الطالب ويُقارن بإحداثيات القاعة</span></div>
      <button class="sw ${s.gps ? 'on' : ''}" data-toggle="gps" role="switch" aria-checked="${s.gps}"></button></div>
    <div class="gps-extra ${s.gps ? '' : 'hide'}">
      <div class="field" style="max-width:140px"><label>نطاق السماح (متر)</label>
        <input type="number" min="20" step="10" value="${s.radius}" data-radius></div>
      <div class="field" style="max-width:170px"><label>الوضع</label>
        <select data-strict><option value="0"${!s.strictGps ? ' selected' : ''}>تسجيل + تنبيه</option>
        <option value="1"${s.strictGps ? ' selected' : ''}>رفض خارج النطاق</option></select></div>
      <div class="tiny muted" style="align-self:end;padding-bottom:10px">إحداثيات القاعة: ${session.geo_lat ? session.geo_lat.toFixed(4) + ', ' + session.geo_lng.toFixed(4) : 'غير محددة'}</div>
    </div>`;

  return layout({
    title: session.title, user, wide: true, bodyClass: 'session-body',
    body: `
    <div class="page-head" style="margin-bottom:14px">
      <div>
        <div class="row" style="gap:8px"><a class="btn btn-g btn-sm" href="/sessions">${icon('cal')}كل الجلسات</a>
        <span class="badge ${session.status === 'open' ? 'b-live' : 'b-mute'}">${session.status === 'open' ? 'جلسة مفتوحة' : 'جلسة منتهية'}</span></div>
        <h1 style="margin-top:6px">${esc(session.title)}</h1>
        <p class="muted small">${esc(lecture ? lecture.code + ' · ' + lecture.name : '')} · ${esc(session.hall || '')} · ${weekday(session.opened_at)} ${fmtDate(session.opened_at)} · بدأت ${fmtTime(session.opened_at)}</p>
      </div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o" href="/session/${session.id}/screen" target="_blank">${icon('screen')}شاشة العرض</a>
        <a class="btn btn-o" href="/session/${session.id}/kiosk">${icon('check')}تسجيل من جهاز المحاضر</a>
        <a class="btn btn-o" href="/session/${session.id}/export.csv">${icon('down')}CSV</a>
        ${session.status === 'open' ? `<button class="btn btn-d" data-act="close">${icon('stop')}إنهاء الجلسة</button>` : ''}
      </div>
    </div>
    <div class="grid">
      <section style="display:grid;gap:18px">
        <div class="hero" id="hero" data-session="${session.id}" data-status="${session.status}">
          <div class="hero-in">
            <div class="hero-body">
              <div class="qr-wrap"><div class="qr-frame" id="qr-frame">
                <div class="qr-corner tl"></div><div class="qr-corner tr"></div><div class="qr-corner bl"></div><div class="qr-corner br"></div>
                <div id="qr-svg"></div><div class="qr-expiry"><i id="qr-bar"></i></div>
              </div></div>
              <div class="code-panel">
                <div class="row spread">
                  <div><div class="code-label">الكود اليدوي</div><div class="code-digits" id="code-digits"></div></div>
                  <div class="ring"><svg viewBox="0 0 62 62"><circle class="bgc" cx="31" cy="31" r="26" fill="none" stroke-width="5"/>
                    <circle class="fgc" id="ring-fg" cx="31" cy="31" r="26" fill="none" stroke-width="5" stroke-dasharray="163.4" stroke-dashoffset="0"/></svg>
                    <span id="ring-tx">10</span></div>
                </div>
                <div class="row" style="gap:8px"><span class="badge b-ok" id="qr-state"><i class="d"></i>الكود صالح الآن</span>
                  <span class="tiny" style="color:#7f96ad">يتجدد كل ٣٠ ثانية</span></div>
                <ul class="tips">
                  <li>${icon('shield')}<span>الكود موقّع على السيرفر ومرتبط بالجلسة؛ لقطة الشاشة تنتهي صلاحيتها خلال ثوانٍ.</span></li>
                  <li>${icon('phone')}<span>الطالب يمسح الكود بكاميرا الهاتف ويسجّل حضوره من المتصفح دون تطبيق.</span></li>
                  <li>${icon('users')}<span>تسجيل يدوي متاح من تبويب الغائبين.</span></li>
                </ul>
              </div>
            </div>
          </div>
        </div>
        <div class="stats" id="stats">${statsHtml(totals)}</div>
        <div class="card"><div class="card-h"><h3>إعدادات مكافحة الغش</h3><span class="pill">${icon('shield')}تُطبّق فورًا على الجلسة</span></div>
          <div class="card-b" id="settings-body" data-session="${session.id}" style="padding-top:4px">${settingsRows}</div></div>
      </section>
      <aside>
        <div class="card" style="position:sticky;top:76px">
          <div class="card-h"><div class="row" style="gap:8px"><h3>الحضور المباشر</h3>
            <span class="badge b-live"><i class="d"></i>مباشر</span></div>
            <div class="tabs"><button class="on" data-tab="present">الحاضرون</button><button data-tab="absent">الغائبون</button></div></div>
          <div style="padding:10px 12px 4px"><div class="row" style="gap:8px">
            <div class="search">${icon('search')}<input id="q" placeholder="ابحث بالاسم أو الرقم…"></div>
            <span class="pill nowrap" id="cnt">—</span></div></div>
          <div class="list" id="list" data-session="${session.id}"><div class="empty">جارٍ التحميل…</div></div>
          <div class="card-h" style="border-top:1px solid var(--line);border-bottom:0;padding-top:11px;padding-bottom:11px">
            <div class="legend"><span><i style="background:var(--brand2)"></i>QR</span><span><i style="background:#f59e0b"></i>يدوي</span>
              <span><i style="background:#dc2626"></i>ملاحظة</span></div>
            <a class="btn btn-o btn-sm" href="/session/${session.id}/export.csv">${icon('down')}CSV</a></div>
        </div>
      </aside>
    </div>`
  });
}

function statsHtml(t) {
  const p = pct(t.present, t.total);
  return `
  <div class="stat"><div class="k">${icon('users')}إجمالي المسجلين</div><div class="v num">${t.total}</div>
    <div class="bar"><i style="width:100%;background:#e2e8f0"></i></div></div>
  <div class="stat ok"><div class="k">${icon('check')}الحاضرون</div><div class="v num">${t.present}<small>طالب</small></div>
    <div class="bar"><i style="width:${p}%"></i></div></div>
  <div class="stat acc"><div class="k">${icon('chart')}نسبة الحضور</div><div class="v num">${p}<small>%</small></div>
    <div class="bar"><i style="width:${p}%"></i></div></div>
  <div class="stat warn"><div class="k">${icon('qr')}تسجيل بالـ QR</div><div class="v num">${t.qr}<small>من ${t.present}</small></div>
    <div class="bar"><i style="width:${pct(t.qr, t.present || 1)}%"></i></div></div>`;
}

function screenPage({ session, lecture }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>شاشة العرض · ${esc(session.title)}</title>
<link rel="stylesheet" href="${require('./views').asset('/app.css')}"></head>
<body class="screen-body">
<div class="screen-wrap" id="screen" data-session="${session.id}" data-status="${session.status}">
  <header class="screen-head">
    <div>
      <div class="tiny" style="color:#7fd3c8;font-weight:800;letter-spacing:.1em">${esc(lecture ? lecture.code : '')} · تسجيل الحضور</div>
      <h1>${esc(session.title)}</h1>
      <div class="screen-meta">${esc(session.hall || '')} · ${fmtTime(session.opened_at)}</div>
    </div>
    <div class="screen-count"><b id="present-count">0</b><span>حاضر</span></div>
  </header>
  <div class="screen-main">
    <div class="qr-wrap screen-qr"><div class="qr-frame">
      <div class="qr-corner tl"></div><div class="qr-corner tr"></div><div class="qr-corner bl"></div><div class="qr-corner br"></div>
      <div id="qr-svg"></div><div class="qr-expiry"><i id="qr-bar"></i></div></div></div>
    <div class="screen-side">
      <div class="code-label">الكود اليدوي</div>
      <div class="code-digits big" id="code-digits"></div>
      <div class="ring big"><svg viewBox="0 0 62 62"><circle class="bgc" cx="31" cy="31" r="26" fill="none" stroke-width="5"/>
        <circle class="fgc" id="ring-fg" cx="31" cy="31" r="26" fill="none" stroke-width="5" stroke-dasharray="163.4" stroke-dashoffset="0"/></svg>
        <span id="ring-tx">10</span></div>
      <p class="screen-hint">امسح الكود بكاميرا الهاتف<br><span>أو أدخل الكود على صفحة الحضور</span></p>
      <p class="screen-url" id="screen-url"></p>
    </div>
  </div>
  <footer class="screen-foot"><span>الكود يتجدد تلقائيًا كل ٣٠ ثانية</span><span>حضور · نظام حضور المحاضرات</span></footer>
</div>
<script src="/qrcode.js"></script>
<script src="/screen.js"></script>
</body></html>`;
}

function checkinPage({ token, student }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0b1b2b">
<title>تسجيل الحضور · حضور</title><link rel="stylesheet" href="${require('./views').asset('/app.css')}"></head>
<body class="checkin-body" data-token="${esc(token)}" data-student="${student ? esc(student.name) : ''}" data-sid="${student ? esc(student.id) : ''}">
<div class="stu-wrap">
  <div class="stu-top"><div class="brand"><span class="brand-mark" style="width:34px;height:34px;border-radius:10px">${icon('qr')}</span>
    <span style="font-size:15px">حضور<small>كلية التمريض</small></span></div></div>
  <div class="stu-main"><div style="width:min(460px,100%)" id="stu-root">
    <div class="stu-card"><div class="card-b" style="padding:34px 22px;text-align:center">
      <div class="spinner"></div><p class="muted" style="margin-top:12px">جارٍ التحقق من الكود…</p></div></div>
  </div></div>
  <div class="stu-foot">حضور · نظام حضور المحاضرات بالـ QR</div>
</div>
<script src="/checkin.js"></script>
</body></html>`;
}

/* =======================================================================
   كشوف الحضور من جهاز المحاضر (kiosk): قايمة الطلاب وتسجيل بضغطة
   ======================================================================= */
function kioskPage({ user, session, lecture, roster, present, notice = null, error = null }) {
  const marked = new Set(present);
  const rows = roster.map((st, i) => `
    <tr class="${marked.has(st.id) ? 'row-on' : ''}">
      <td class="num">${i + 1}</td>
      <td><label class="chk" style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="students" value="${esc(st.id)}"${marked.has(st.id) ? ' checked' : ''}>
        <span class="cell-main">${esc(st.name)}</span>
      </label>
      <div class="cell-sub num">${esc(st.id)}</div></td>
      <td class="tiny">${esc(st.group_name || '—')}</td>
      <td class="nowrap">${marked.has(st.id) ? '<span class="badge b-ok">مسجّل</span>' : '<span class="badge b-mute">غائب</span>'}</td>
    </tr>`).join('');

  return layout({
    title: 'تسجيل من جهاز المحاضر', user, active: 'sessions', wide: true,
    body: `
    <div class="page-head">
      <div><h1>تسجيل الحضور من جهاز المحاضر</h1>
        <p class="muted small">${esc(lecture ? lecture.code + ' — ' + lecture.name : session.title)} ·
          ${esc(session.hall || '')} · ${esc(fmtDate(session.opened_at))} ${esc(fmtTime(session.opened_at))}</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o" href="/session/${session.id}">رجوع للجلسة</a>
      </div>
    </div>
    ${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}${error ? `<div class="alert bad">${esc(error)}</div>` : ''}
    <div class="card">
      <div class="card-h"><h3>${marked.size} من ${roster.length} حاضر</h3>
        <form method="post" action="/session/${session.id}/kiosk" style="display:inline">
          <input type="hidden" name="action" value="all">
          <button class="btn btn-p btn-sm">الكل حاضر</button>
        </form>
      </div>
      <form method="post" action="/session/${session.id}/kiosk">
        <div class="card-b" style="overflow-x:auto;max-height:70vh">
          <table class="table">
            <thead><tr><th>م</th><th>الطالب</th><th>المجموعة</th><th>الحالة</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="4" class="muted">كشف المادة فاضي — ضيف طلاب الأول.</td></tr>'}</tbody>
          </table>
        </div>
        <div class="card-b row" style="gap:10px">
          <button class="btn btn-p">${icon('check')}احفظ المسجّلين</button>
          <span class="tiny muted">المسجّل من هنا بيتسجل باسمك كتسجيل من جهاز المحاضر.</span>
        </div>
      </form>
    </div>`
  });
}

module.exports = { sessionPage, screenPage, checkinPage, statsHtml, kioskPage };
