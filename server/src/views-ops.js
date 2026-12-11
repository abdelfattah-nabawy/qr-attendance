'use strict';
/**
 * صفحات v6: إحصائيات الكلية، النسخ الاحتياطي وحالة الإيميل (النظام)، واستيراد جدول الترم.
 *
 * نفس أسلوب باقي الصفحات: HTML عربي RTL بدون محرك قوالب، وكل الأرقام جاية من
 * الموديولات (stats / backup / notifications) — الصفحة بتعرض بس.
 */
const { esc, icon, layout, fmtDate, fmtDayShort, fmtTime, pct } = require('./views');
const { DAY_NAMES } = require('./clock');

const bytesText = (n) => {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' ميجا';
  if (v >= 1024) return Math.round(v / 1024) + ' كيلو';
  return v + ' بايت';
};

function statCards(cells) {
  return `<div class="stats">${cells.map(([ic, k, v, sub]) => `
    <div class="stat"><div class="k">${icon(ic)}${esc(k)}</div><div class="v num">${v}${sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`).join('')}</div>`;
}

/* =======================================================================
   إحصائيات الكلية
   ======================================================================= */
function statsPage({ user, data, notice = null }) {
  const isAdmin = user.role === 'admin';
  const isFaculty = user.role === 'faculty';
  const subtitle = isAdmin
    ? 'كل المواد، وترتيب الطلاب في الغياب، والاتجاه أسبوعًا بأسبوع.'
    : isFaculty
      ? 'نسبة الحضور في موادك أنت، والاتجاه أسبوعًا بأسبوع.'
      : 'نسبة الحضور لكل مادة والأرقام المجمّعة (بدون ترتيب أسماء الطلاب).';

  const courseRows = data.courses.map((c) => `
    <tr>
      <td><div class="cell-main">${esc(c.code)} — ${esc(c.name)}</div>
        <div class="cell-sub">${esc(c.owner_name || 'من غير عضو هيئة تدريس')}</div></td>
      <td class="num nowrap">${c.roster}</td>
      <td class="num nowrap">${c.closed}${c.open ? ` <span class="badge b-mute">+${c.open} مفتوحة</span>` : ''}</td>
      <td class="num nowrap">${c.present} / ${c.expected}</td>
      <td class="nowrap" style="min-width:140px">
        ${c.pct == null ? '<span class="muted">لسه مفيش محاضرات منتهية</span>' : `
        <div class="row" style="gap:6px;align-items:center"><b class="num" style="min-width:40px">${c.pct}%</b>
        <div class="bar grow"><i style="width:${c.pct}%"></i></div></div>`}
      </td>
      <td class="num nowrap">${c.absences}</td>
    </tr>`).join('');

  const topRows = (data.top || []).map((t, i) => `
    <tr>
      <td class="num nowrap">${i + 1}</td>
      <td><div class="cell-main">${esc(t.name)}</div><div class="cell-sub">${esc(t.group_name || '—')}</div></td>
      <td class="num nowrap">${esc(t.id)}</td>
      <td class="num nowrap"><b>${t.absences}</b></td>
      <td class="tiny muted">${t.courses.map((c) => esc(c.code) + ' (' + c.absences + ')').join(' · ') || '—'}</td>
    </tr>`).join('');

  const maxTrend = Math.max(100, ...data.trend.map((w) => w.pct || 0));
  const trendRows = data.trend.map((w) => `
    <tr class="${w.current ? 'row-warn' : ''}">
      <td class="nowrap">${esc(fmtDayShort(w.start))} — ${esc(fmtDayShort(w.end))}${w.current ? ' <span class="badge b-brand">الأسبوع الحالي</span>' : ''}</td>
      <td class="num nowrap">${w.sessions || '<span class="muted">مفيش محاضرات</span>'}</td>
      <td class="num nowrap">${w.present} / ${w.expected}</td>
      <td class="nowrap" style="min-width:160px">
        ${w.pct == null ? '<span class="muted">—</span>' : `<div class="row" style="gap:6px;align-items:center">
          <b class="num" style="min-width:40px">${w.pct}%</b>
          <div class="bar grow"><i style="width:${Math.round((w.pct / maxTrend) * 100)}%"></i></div></div>`}
      </td>
    </tr>`).join('');

  return layout({
    title: 'إحصائيات الكلية', user, active: 'stats', wide: true,
    body: `
    <div class="page-head">
      <div><h1>إحصائيات الكلية</h1><p class="muted small">${esc(subtitle)}</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-o btn-sm" href="/stats">${icon('chart')}تحديث</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}

    ${statCards([
      ['users', 'طلاب', data.totals.students, isFaculty ? 'في موادك' : 'مفعّل'],
      ['book', 'مواد', data.totals.courses, ''],
      ['clock', 'محاضرات منتهية', data.totals.closed, data.totals.open ? data.totals.open + ' مفتوحة' : ''],
      ['chart', 'نسبة الحضور', data.totals.pct == null ? '—' : data.totals.pct + '%', 'على المحاضرات المحسوبة']
    ])}

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('book')}نسبة الحضور لكل مادة</h3>
        <span class="pill">${data.courses.length} مادة · حد الغياب ${data.threshold}</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>المادة</th><th>طلاب الكشف</th><th>محاضرات</th><th>حضور / متوقع</th><th>النسبة</th><th>غياب</th></tr></thead>
          <tbody>${courseRows || '<tr><td colspan="6" class="empty">مفيش مواد لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    ${data.top ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('alert')}أول ${data.top.length} طالبًا في عدد الغياب</h3>
        <span class="pill">كل المواد</span></div>
      <div class="card-b" style="padding:0">
        <table class="table">
          <thead><tr><th>م</th><th>الطالب</th><th>الرقم الجامعي</th><th>مجموع الغياب</th><th>التوزيع على المواد</th></tr></thead>
          <tbody>${topRows || '<tr><td colspan="5" class="empty">مفيش غياب مسجّل لحد الآن.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="card-b"><p class="tiny muted" style="margin:0">الترتيب بيتحسب على الجلسات المنتهية في المواد اللي الطالب في كشفها.
        شئون الطلاب بتشوف الأرقام المجمّعة بس، من غير أسماء.</p></div>
    </div>` : ''}

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('cal')}الاتجاه أسبوعًا بأسبوع</h3><span class="pill">آخر ${data.trend.length} أسابيع · الأسبوع يبدأ السبت</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>الأسبوع</th><th>محاضرات</th><th>حضور / متوقع</th><th>النسبة</th></tr></thead>
          <tbody>${trendRows}</tbody>
        </table>
      </div>
    </div>
    <p class="tiny muted" style="margin-top:12px">الحساب على الجلسات المنتهية فقط، والطلاب المفعّلون في كشف المادة.
      الجلسة المفتوحة لسه ممكن حد يسجّل فيها، فمش داخلة في الأرقام.</p>`
  });
}

/* =======================================================================
   النظام: النسخ الاحتياطي + حالة الإيميل
   ======================================================================= */
function systemPage({ user, backup, backups, email, weekly, thresholds = null, notice = null, error = null, demo = null, outbox = null }) {
  const demoBox = `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>البيانات التجريبية</h3>
        <span class="pill">${demo ? `${demo.users} حساب · ${demo.students} طالب · ${demo.lectures} مادة` : '—'}</span></div>
      <div class="card-b">
        <div class="alert alert-warn" style="margin-bottom:10px">
          <b>تحذير:</b> البيانات التجريبية على <b>نفس قاعدة بيانات الكلية الحقيقية</b>. كل صف تجريبي معلّم
          <span class="badge b-warn">تجريبي</span>، والحسابات التجريبية مسموح لها بالبيانات التجريبية بس
          (السيرفر بيرفض أي كشف أو خطاب أو نسخة احتياطية أو تصدير على بيانات حقيقية).
        </div>
        <p class="small muted">بيانات تجريبية لكل الأدوار (دكتور، منسق قسم، شئون، مدير شئون، عميد، وكيل، طالب) مع مادة وجلسات
          وحضور وأعذار. الحذف بيشيل التجريبي بس — الكشف الحقيقي ما بيتلمسش.</p>
        <div class="row" style="gap:10px">
          <form method="post" action="/admin/demo/seed" style="display:inline">
            <button class="btn btn-p btn-sm">${icon('plus')}جهّز البيانات التجريبية</button>
          </form>
          <form method="post" action="/admin/demo/purge" style="display:inline">
            <button class="btn btn-o btn-sm">${icon('x')}احذف كل التجريبي</button>
          </form>
        </div>
      </div>
    </div>`;

  const outboxRows = ((outbox && outbox.rows) || []).map((o) => `
    <tr>
      <td><div class="cell-main">${esc(o.student_name || '—')}</div><div class="cell-sub num">${esc(o.student_id || '')}</div></td>
      <td class="nowrap">${o.kind === 'deprive' ? 'حرمان' : 'إنذار'}</td>
      <td class="tiny">${esc(o.body || '')}</td>
      <td class="nowrap tiny">${esc(String(o.created_at || '').slice(0, 16).replace('T', ' '))}</td>
      <td class="nowrap"><span class="badge b-warn">مستنية إرسال</span></td>
    </tr>`).join('');

  const outboxBox = `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>طابور الإرسال الخارجي</h3>
        <span class="pill">${outbox ? outbox.pending : 0} رسالة مستنية</span></div>
      <div class="card-b" style="padding:0">
        ${outboxRows ? `<table class="table compact">
          <thead><tr><th>الطالب</th><th>النوع</th><th>النص</th><th>التاريخ</th><th>الحالة</th></tr></thead>
          <tbody>${outboxRows}</tbody></table>`
        : `<div class="card-b"><p class="small muted" style="margin:0">مفيش رسائل مستنية. أول ما طالب يعدّي حد الإنذار بيتحفظ هنا سطر جاهز للواتساب أو SMS، لحد ما يتربط مزوّد إرسال.</p></div>`}
      </div>
    </div>`;

  const rows = backups.map((b) => `
    <tr class="${b.exists ? '' : 'row-off'}">
      <td class="nowrap"><div class="cell-main">${esc(fmtDate(b.created_at))}</div>
        <div class="cell-sub">${esc(fmtTime(b.created_at))}</div></td>
      <td class="nowrap">${esc(b.kind === 'auto' ? 'تلقائية' : b.kind === 'pre-restore' ? 'أمان قبل الاسترجاع' : 'يدوية')}</td>
      <td class="nowrap num">${bytesText(b.bytes)}</td>
      <td class="nowrap num tiny">${b.tables} جدول · ${b.rows} صف</td>
      <td class="nowrap tiny muted mono" dir="ltr">${esc(b.file_name)}${b.in_db ? `<div class="cell-sub">${icon('down')}محفوظة جوّه القاعدة</div>` : ''}</td>
      <td class="nowrap noprint">
        ${b.exists ? `<a class="btn btn-o btn-sm" href="/admin/system/backups/${b.id}/download">${icon('down')}تنزيل</a>` : '<span class="badge b-mute">الملف مش موجود</span>'}
        ${b.exists ? `<form method="post" action="/admin/system/backups/${b.id}/restore" style="display:inline"
          onsubmit="return confirm('استرجاع النسخة دي؟ البيانات الحالية هتتبدّل ببيانات ${esc(b.created_at)}، وهياخد نسخة أمان من الوضع الحالي قبلها.')">
          <button class="btn btn-g btn-sm" type="submit">${icon('clock')}استرجاع</button></form>` : ''}
        <form method="post" action="/admin/system/backups/${b.id}/delete" style="display:inline"
          onsubmit="return confirm('حذف النسخة دي؟')">
          <button class="btn btn-g btn-sm" type="submit" title="حذف">${icon('trash')}</button></form>
      </td>
    </tr>`).join('');

  const mailRows = (email.mailLog || []).map((m) => `
    <tr><td class="nowrap tiny">${esc(String(m.at || '').replace('T', ' ').slice(0, 16))}</td>
      <td class="tiny" dir="ltr">${esc(m.to_email || '')}</td>
      <td class="tiny">${esc(String(m.subject || '').slice(0, 60))}</td>
      <td class="nowrap">${m.ok ? '<span class="badge b-ok">تم</span>' : '<span class="badge b-bad">فشل</span>'}</td>
      <td class="tiny muted">${esc(m.error || '')}</td></tr>`).join('');

  return layout({
    title: 'النظام والنسخ الاحتياطي', user, active: 'system', wide: true,
    body: `
    <div class="page-head">
      <div><h1>النظام والنسخ الاحتياطي</h1>
        <p class="muted small">نسخة كاملة من البيانات كل يوم، وآخر ${backup.keep} نسخة محفوظة — بتنزل من هنا بضغطة، والاسترجاع بضغطة.</p></div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${demoBox}
    ${outboxBox}
    <div class="card" style="margin-bottom:16px">
      <div class="card-h"><h3>عتبات اللائحة (الكلية)</h3>
        <span class="tiny muted">${thresholds ? `الحالي: ${thresholds.warn1}% · ${thresholds.warn2}% · ${thresholds.deprive}%` : ''}</span></div>
      <div class="card-b">
        <form method="post" action="/admin/settings/thresholds" class="form-grid">
          <div class="field"><label>إنذار أول %</label><input name="warn1" type="number" min="1" max="100" value="${thresholds ? thresholds.warn1 : 10}"></div>
          <div class="field"><label>إنذار تاني %</label><input name="warn2" type="number" min="1" max="100" value="${thresholds ? thresholds.warn2 : 15}"></div>
          <div class="field"><label>حرمان %</label><input name="deprive" type="number" min="1" max="100" value="${thresholds ? thresholds.deprive : 25}"></div>
          <div class="field"><label>&nbsp;</label><button class="btn btn-p" type="submit">${icon('check')}حفظ العتبات</button></div>
        </form>
        <p class="tiny muted" style="margin-top:8px">النسبة محسوبة بالساعات وبحسب نوع المحاضرة. عتبات المادة (لو اتحددت) بتغلب عتبات الكلية.</p>
      </div>
    </div>
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}

    ${statCards([
      ['down', 'نسخ محفوظة', backup.count, 'من ' + backup.keep],
      ['clock', 'النسخة اليومية', backup.enabled ? backup.hour + ':00' : 'مقفولة', 'بتوقيت الكلية'],
      ['check', 'آخر نسخة', backup.last ? fmtDate(backup.last.created_at) : '—', backup.last ? fmtTime(backup.last.created_at) : 'لسه مفيش'],
      ['book', 'شكل النسخة', backup.backend === 'postgres' ? 'تفريغ JSON' : 'ملف القاعدة',
        backup.backend === 'postgres' ? 'Postgres' : 'SQLite']
    ])}

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('shield')}النسخ الاحتياطي</h3>
        <form method="post" action="/admin/system/backups/now" style="display:inline">
          <button class="btn btn-p btn-sm" type="submit">${icon('plus')}نسخ احتياطي الآن</button></form></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>التاريخ</th><th>النوع</th><th>الحجم</th><th>المحتوى</th><th>الملف</th><th class="noprint"></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">مفيش نسخ لسه — اضغط «نسخ احتياطي الآن».</td></tr>'}</tbody>
        </table>
      </div>
      <div class="card-b">
        <p class="tiny muted" style="margin:0 0 6px">النسخة اليومية بتتعمل بعد الساعة ${backup.hour}:00 بتوقيت الكلية، وبتتحفظ في
          <span class="mono" dir="ltr">${esc(backup.dir)}</span>. الاسترجاع بياخد نسخة أمان من الوضع الحالي الأول،
          بعدين بيستبدل بيانات الجداول ببيانات النسخة المختارة.</p>
        <p class="tiny muted" style="margin:0">${backup.backend === 'postgres'
          ? 'على Postgres النسخة ملف JSON فيه كل صفوف الجداول (تفريغ منطقي بنفس الكود — مش pg_dump، فشغال على الاستضافة المجانية).'
          : 'على SQLite النسخة نسخة من ملف القاعدة نفسه بعد تفضية الـ WAL، عشان تبقى كاملة.'}
          ملفات النسخ بتتحفظ على قرص التطبيق، فلو الاستضافة بتمسح القرص مع إعادة النشر، نزّل النسخ المهمة على جهازك.</p>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('mail')}إشعارات الطلاب بالإيميل</h3>
        <span class="badge ${email.enabled ? 'b-ok' : 'b-mute'}">${email.enabled ? 'مفعّل' : 'مقفول'}</span></div>
      <div class="card-b">
        ${email.enabled ? `<p class="small" style="margin:0 0 10px">الإيميل بيتبعت أول مرة الطالب يعدّي حد الغياب في مادة،
          وملخص أسبوعي كل ${DAY_NAMES[weekly.day] || 'السبت'} الساعة ${weekly.hour}:00.</p>`
          : `<p class="small" style="margin:0 0 10px">الإيميل مقفول (NOTIFY_EMAIL=0). الإشعارات جوه حساب الطالب شغالة عادي.
            لتفعيل الإيميل: اضبط SMTP في متغيّرات البيئة وحط <span class="mono" dir="ltr">NOTIFY_EMAIL=1</span> — الأمثلة في README.</p>`}
        <div class="row wrap" style="gap:10px;margin-bottom:12px">
          <span class="pill">إنذارات: ${email.counts.sent || 0} اتبعت · ${email.counts.pending || 0} مستني · ${email.counts.failed || 0} فشل · ${email.counts['no-email'] || 0} بدون بريد</span>
          <span class="pill">ملخصات أسبوعية: ${email.weekly}</span>
          <form method="post" action="/admin/system/weekly" style="display:inline"
            onsubmit="return confirm('ابعت الملخص الأسبوعي للطلاب اللي ليهم بريد الآن؟ (مش بيتبعت مرتين لنفس الأسبوع)')">
            <button class="btn btn-o btn-sm" type="submit">${icon('mail')}ابعت الملخص الأسبوعي الآن</button></form>
        </div>
        <table class="table compact">
          <thead><tr><th>الوقت</th><th>إلى</th><th>الموضوع</th><th>الحالة</th><th>الخطأ</th></tr></thead>
          <tbody>${mailRows || '<tr><td colspan="5" class="empty">مفيش رسائل اتبعتت لسه.</td></tr>'}</tbody>
        </table>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('cal')}استيراد جدول الترم</h3></div>
      <div class="card-b">
        <p class="small" style="margin:0 0 10px">ارفع ملف الجدول (CSV/Excel) وفيه: كود المادة، اسم المادة، اليوم، من، إلى، القاعة، المحاضر.
          الاستيراد بيعمل المواد ويربط المحاضرين ويولّد المواعيد مرة واحدة.</p>
        <a class="btn btn-p btn-sm" href="/admin/timetable/import">${icon('plus')}فتح صفحة الاستيراد</a>
        <a class="btn btn-o btn-sm" href="/timetable">${icon('cal')}الجدول الحالي</a>
      </div>
    </div>`
  });
}

/* =======================================================================
   استيراد جدول الترم
   ======================================================================= */
function timetableImportPage({ user, result = null, error = null, notice = null }) {
  const summary = result ? result.summary : null;
  const rows = result ? result.rows.map((r) => `
    <tr class="${r.status === 'error' ? 'row-off' : ''}">
      <td class="num nowrap">${r.row}</td>
      <td class="nowrap mono tiny">${esc(r.code || '—')}</td>
      <td class="tiny">${esc(r.name || '—')}</td>
      <td class="nowrap tiny">${esc(r.day || '—')} ${esc(r.start || '')}${r.end ? '–' + esc(r.end) : ''}</td>
      <td class="nowrap">${r.status === 'error' ? '<span class="badge b-bad">مرفوض</span>'
        : r.status === 'skip' ? '<span class="badge b-mute">متخطى</span>'
          : '<span class="badge b-ok">تم</span>'}</td>
      <td class="tiny muted">${r.messages.map((m) => esc(m)).join('<br>')}</td>
    </tr>`).join('') : '';

  const accounts = summary && summary.accounts && summary.accounts.length ? `
    <div class="card" style="margin-top:12px;border-color:#f5d08a">
      <div class="card-h"><h3>${icon('key')}حسابات المحاضرين اللي اتعملت</h3>
        <span class="pill">تظهر مرة واحدة — انسخها الآن</span></div>
      <div class="card-b" style="padding:0">
        <table class="table compact">
          <thead><tr><th>الاسم</th><th>اسم المستخدم</th><th>كلمة المرور المؤقتة</th></tr></thead>
          <tbody>${summary.accounts.map((a) => `<tr><td>${esc(a.name)}</td>
            <td class="mono" dir="ltr">${esc(a.username)}</td>
            <td class="mono" dir="ltr"><b>${esc(a.password)}</b></td></tr>`).join('')}</tbody>
        </table>
      </div>
      <div class="card-b"><p class="tiny muted" style="margin:0">الحساب بيطلب تغيير كلمة المرور عند أول دخول من بوابة «عضو هيئة تدريس».</p></div>
    </div>` : '';

  return layout({
    title: 'استيراد جدول الترم', user, active: 'system', wide: true,
    body: `
    <div class="page-head">
      <div><h1>استيراد جدول الترم</h1>
        <p class="muted small">ملف واحد فيه المواد ومواعيدها والمحاضرين: بينشئ المواد، يربط المحاضرين، ويولّد المواعيد اللي بتفتح الجلسات لوحدها.</p></div>
      <div class="row" style="gap:8px">
        <a class="btn btn-g btn-sm" href="/admin/system">${icon('arrow')}النظام</a>
        <a class="btn btn-o btn-sm" href="/timetable">${icon('cal')}الجدول</a>
      </div>
    </div>
    ${notice ? `<div class="alert alert-ok">${icon('check')}<span>${esc(notice)}</span></div>` : ''}
    ${error ? `<div class="alert alert-err">${icon('alert')}<span>${esc(error)}</span></div>` : ''}

    <div class="card">
      <div class="card-h"><h3>${icon('plus')}الملف</h3><span class="pill">CSV أو Excel</span></div>
      <div class="card-b">
        <form method="post" action="/admin/timetable/import" class="stu-form" id="timetable-form">
          <div class="field"><label>ملف الجدول</label>
            <input type="file" id="tt-file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
            <span class="hint">أعمدة معروفة: كود المادة، اسم المادة، اليوم، من، إلى، القاعة، المحاضر (أو code/course/day/start/end/hall/doctor).</span></div>
          <input type="hidden" name="filebase64" id="tt-b64">
          <input type="hidden" name="filename" id="tt-name">
          <div class="field"><label>أو الصق الصفوف</label>
            <textarea name="csv" rows="5" placeholder="NUR-201,باطنة,السبت,08:30,10:00,مدرج أ,د. منى شاكر
NUR-202,جراحة,السبت,10:00,11:30,مدرج ب,د. طارق فؤاد"></textarea>
            <span class="hint">كل سطر: كود المادة, اسم المادة, اليوم, من, إلى, القاعة, المحاضر.</span></div>
          <label class="row" style="gap:8px;align-items:center;margin-bottom:10px">
            <input type="checkbox" name="create_doctors" value="1" style="width:auto">
            <span class="small">أنشئ حساب لكل محاضر مش موجود في الحسابات (كلمة مرور مؤقتة تظهر في التقرير)</span></label>
          <div class="row" style="gap:8px">
            <button class="btn btn-p" type="submit">${icon('plus')}استيراد الجدول</button>
          </div>
        </form>
      </div>
    </div>

    ${summary ? `
    <div class="card" style="margin-top:16px">
      <div class="card-h"><h3>${icon('list')}نتيجة الاستيراد</h3>
        <span class="pill">${summary.total} صف</span></div>
      <div class="card-b">
        <div class="alert alert-ok" style="margin:0 0 10px">${icon('check')}
          <div><b>${summary.slotsCreated}</b> ميعاد اتضاف · <b>${summary.coursesCreated}</b> مادة جديدة ·
            <b>${summary.coursesExisting}</b> مادة موجودة · <b>${summary.slotsSkipped}</b> ميعاد مكرر اتخطى ·
            <b>${summary.doctorsLinked}</b> محاضر اتربط · <b>${summary.doctorsCreated}</b> حساب محاضر اتعمل
            ${summary.errors ? ` · <b style="color:#b91c1c">${summary.errors} صف مرفوض</b>` : ''}</div></div>
        ${summary.doctorsMissing ? `<div class="alert alert-warn">${icon('alert')}<span>${summary.doctorsMissing} محاضر ملهوش حساب —
          اتسجل اسمه على المادة، وتقدر تنشئ حسابه من «حسابات الموظفين» أو تعيد الاستيراد مع تعليم الخيار.</span></div>` : ''}
        <table class="table compact">
          <thead><tr><th>سطر</th><th>الكود</th><th>المادة</th><th>الميعاد</th><th>الحالة</th><th>التفاصيل</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">مفيش صفوف.</td></tr>'}</tbody>
        </table>
      </div>
    </div>` : ''}
    ${accounts}
    <script src="/timetable-import.js" defer></script>`
  });
}

module.exports = { statsPage, systemPage, timetableImportPage, statCards, bytesText };
