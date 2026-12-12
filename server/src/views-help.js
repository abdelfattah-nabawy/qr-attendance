'use strict';
/** زر «مساعدة» العائم + لوحة المحادثة + صفحة المدير لأسئلة بلا إجابة. */
const { esc } = require('./views');
const HELP = require('./help');

/**
 * اللوحة: بتتحقن في كل صفحة بعد الدخول. المقترحات بتتحط من السيرفر (مفيش أي نداء شبكة
 * غير POST /help/ask وقت السؤال نفسه)، وكل حاجة جوه التطبيق.
 */
function helpPanel(role) {
  const label = HELP.ROLES[role] || 'مستخدم';
  const chips = HELP.chips(role, 6);
  return `
<link rel="stylesheet" href="${require('./views').asset('/help.css')}">
<style>
  /* قاعدة أساسية جوّه الصفحة نفسها: اللوحة display:flex، فمن غير [hidden] دي
     كانت بتفضل ظاهرة بعد القفل حتى لو ملف الستايل ماوصلش. */
  .help-panel[hidden]{display:none !important}
  @media (max-width:520px){ .help-x{width:40px;height:40px;font-size:26px} .help-fab{padding:12px 18px;font-size:15px} }
</style>
<div class="help-wrap" data-help-role="${esc(role)}">
  <button type="button" class="help-fab" id="helpFab" aria-expanded="false" aria-controls="helpPanel">
    <span class="help-fab-ic">؟</span><span>مساعدة</span>
  </button>
  <section class="help-panel" id="helpPanel" hidden aria-label="مساعدة">
    <header class="help-head">
      <b>مساعدة</b><span class="help-role">${esc(label)}</span>
      <button type="button" class="help-x" id="helpClose" aria-label="إغلاق" title="إغلاق">✕</button>
    </header>
    <div class="help-log" id="helpLog">
      <div class="help-msg bot">أهلًا 👋 أنا مساعد «حضور». اختار سؤال من اللي تحت أو اكتب سؤالك، وأنا أقولك الخطوات وأوديك على الصفحة.</div>
    </div>
    <div class="help-chips" id="helpChips">
      ${chips.map((c) => `<button type="button" class="help-chip" data-q="${esc(c.label)}">${esc(c.label)}</button>`).join('')}
    </div>
    <form class="help-form" id="helpForm" autocomplete="off">
      <input id="helpQ" name="q" placeholder="اكتب سؤالك…" maxlength="300" aria-label="سؤالك">
      <button type="submit" class="help-send">إرسال</button>
    </form>
  </section>
</div>
<script>
(function () {
  var fab = document.getElementById('helpFab');
  var panel = document.getElementById('helpPanel');
  var close = document.getElementById('helpClose');
  var form = document.getElementById('helpForm');
  var input = document.getElementById('helpQ');
  var log = document.getElementById('helpLog');
  var chips = document.getElementById('helpChips');
  if (!fab || !panel) return;

  /* الفتح والقفل بيتغيّروا بالـ attribute والـ class مع بعض:
     الـ CSS بتاع اللوحة display:flex، فلولا قاعدة .help-panel[hidden]{display:none}
     كانت اللوحة تفضل ظاهرة بعد القفل. */
  function open() {
    panel.hidden = false;
    panel.classList.add('on');
    fab.setAttribute('aria-expanded', 'true');
    try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); }
  }
  function shut() {
    panel.hidden = true;
    panel.classList.remove('on');
    fab.setAttribute('aria-expanded', 'false');
    fab.focus();
  }
  window.__helpPanel = { open: open, shut: shut };
  fab.addEventListener('click', function (ev) { ev.preventDefault(); panel.hidden ? open() : shut(); });
  /* الإغلاق: زرار ✕ (وبنتّه لو الضغط وقع على الأيقونة جوه الزرار)، وEsc، وضغطة برّه اللوحة */
  close.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); shut(); });
  panel.addEventListener('click', function (ev) { if (ev.target === close || close.contains(ev.target)) { ev.preventDefault(); shut(); } });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !panel.hidden) shut(); });
  document.addEventListener('click', function (ev) {
    if (panel.hidden) return;
    if (panel.contains(ev.target) || fab.contains(ev.target)) return;
    shut();
  });

  function bubble(text, who) {
    var d = document.createElement('div');
    d.className = 'help-msg ' + who;
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  function ask(q) {
    if (!q) return;
    bubble(q, 'me');
    input.value = '';
    var pending = bubble('بيدوّر…', 'bot muted');
    fetch('/help/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': (document.querySelector('meta[name="csrf-token"]') || {}).content || '' },
      body: JSON.stringify({ q: q })
    }).then(function (r) { return r.json(); }).then(function (out) {
      pending.remove();
      var msg = bubble(out.text || 'مفيش إجابة.', 'bot');
      if (out.href) {
        var a = document.createElement('a');
        a.className = 'help-go';
        a.href = out.href;
        a.textContent = out.linkLabel || 'افتح الصفحة';
        msg.appendChild(document.createElement('br'));
        msg.appendChild(a);
      }
      if (out.chips && out.chips.length) {
        chips.innerHTML = '';
        out.chips.forEach(function (c) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'help-chip';
          b.textContent = c.label;
          b.addEventListener('click', function () { ask(c.label); });
          chips.appendChild(b);
        });
      }
    }).catch(function () {
      pending.remove();
      bubble('تعذّر الوصول للمساعد دلوقتي، جرّب تاني.', 'bot');
    });
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value.trim()); });
  Array.prototype.forEach.call(chips.querySelectorAll('.help-chip'), function (b) {
    b.addEventListener('click', function () { ask(b.getAttribute('data-q') || b.textContent); });
  });
})();
</script>`;
}

/** صفحة المدير: الأسئلة اللي المساعد مالقاش لها إجابة */
function helpAdminPage({ rows = [] }) {
  const body = rows.length
    ? rows.map((r) => `<tr><td><span class="badge">${esc(HELP.ROLES[r.role] || r.role)}</span></td>
        <td>${esc(r.question)}</td><td class="nowrap">${Number(r.times) || 1}</td>
        <td class="nowrap tiny muted">${esc(String(r.last_at || '').slice(0, 16).replace('T', ' '))}</td></tr>`).join('')
    : '<tr><td colspan="4" class="center muted">مفيش أسئلة من غير إجابة لحد دلوقتي 🎉</td></tr>';
  return `
<div class="card">
  <div class="card-h"><h3>أسئلة المساعدة بلا إجابة</h3><span class="pill">${rows.length} سؤال</span></div>
  <div class="card-b">
    <p class="small muted">كل سؤال المساعد مالقاش له إجابة بيتسجل هنا مع الدور وعدد المرات. أضف المدخل المناسب في
      <code>server/src/help.js</code> (قاعدة المعرفة) وهيظهر تلقائيًا للمستخدمين.</p>
    <table class="table">
      <thead><tr><th>الدور</th><th>السؤال</th><th>مرات</th><th>آخر مرة</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
  </div>
</div>`;
}

module.exports = { helpPanel, helpAdminPage };
