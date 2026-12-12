/* حضور — سكربت الواجهة المشترك + شاشة الجلسة المباشرة */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const clock = (iso) => new Date(iso).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  /* توكن CSRF من الميتا اللي السيرفر بيحقنه — أي طلب بيغيّر حاجة لازم يبعته */
  const csrf = () => { const m = document.querySelector('meta[name="csrf-token"]'); return m ? m.content : ''; };

  let toastT;
  function toast(msg, kind) {
    const el = $('#toast'); if (!el) return;
    $('#toast-tx').textContent = msg;
    el.className = 'toast show' + (kind === 'err' ? ' err' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => { el.className = 'toast' + (kind === 'err' ? ' err' : ''); }, 3200);
  }
  window.hudoorToast = toast;

  /* ---------- جدول الطلاب: بحث + استيراد ملف ---------- */
  const search = $('#tbl-search');
  if (search) {
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      $$('#students-table tbody tr').forEach((tr) => {
        tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });
  }
  const csvFile = $('#csvfile');
  if (csvFile) {
    csvFile.addEventListener('change', () => {
      const f = csvFile.files && csvFile.files[0];
      if (!f) return;
      const fr = new FileReader();
      fr.onload = () => { const ta = $('#csvtext'); if (ta) { ta.value = String(fr.result); toast('تم تحميل الملف، اضغط استيراد'); } };
      fr.readAsText(f, 'utf-8');
    });
  }
  const params = new URLSearchParams(location.search);
  if (params.get('imported') != null) toast('تم استيراد ' + (params.get('imported') || 0) + ' طالب');

  /* ---------- شاشة الجلسة المباشرة ---------- */
  const hero = $('[data-session][data-status]');
  if (hero && $('#qr-frame')) initSession(hero.getAttribute('data-session'));

  function initSession(sid) {
    const state = { token: null, code: '', expiresAt: 0, status: 'open', tab: 'present', q: '', seen: new Set(), first: true };
    let qrTimer = null, liveTimer = null;

    async function fetchQR() {
      clearTimeout(qrTimer);
      try {
        const r = await fetch('/api/session/' + sid + '/qr', { cache: 'no-store' });
        if (r.status === 401) return;
        const d = await r.json();
        if (d.status === 'closed') { setClosed(); return; }
        state.token = d.token; state.code = d.code; state.expiresAt = Date.now() + d.expires_in;
        drawQR(d.url);
        paintCode();
        const el = $('#screen-url'); if (el) el.textContent = d.url;
        qrTimer = setTimeout(fetchQR, Math.max(800, d.expires_in + 120));
      } catch (e) { qrTimer = setTimeout(fetchQR, 2000); }
    }

    function drawQR(text) {
      const holder = $('#qr-svg'); if (!holder || typeof qrcode !== 'function') return;
      const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
      holder.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true })
        .replace('<svg ', '<svg shape-rendering="crispEdges" ');
    }

    function paintCode() {
      const el = $('#code-digits'); if (!el) return;
      el.innerHTML = String(state.code).split('').map((c) => '<b class="fade">' + c + '</b>').join('');
    }

    function setClosed() {
      state.status = 'closed';
      const f = $('#qr-frame');
      if (f) { $('#qr-svg').innerHTML = ''; if (!f.querySelector('.qr-veil')) { const v = document.createElement('div'); v.className = 'qr-veil'; v.innerHTML = '<div><b>انتهت الجلسة</b><span>الكود لم يعد صالحًا</span></div>'; f.appendChild(v); } }
      const st = $('#qr-state'); if (st) { st.className = 'badge b-mute'; st.textContent = 'الجلسة منتهية'; }
      const cd = $('#code-digits'); if (cd) cd.innerHTML = '<b>—</b><b>—</b><b>—</b><b>—</b><b>—</b><b>—</b>';
      $$('[data-act="close"]').forEach((b) => b.remove());
    }

    function tick() {
      if (!state.expiresAt || state.status !== 'open') return;
      const left = Math.max(0, state.expiresAt - Date.now());
      const p = Math.min(1, left / 10000);
      const bar = $('#qr-bar'); if (bar) bar.style.transform = 'scaleX(' + p.toFixed(3) + ')';
      const ring = $('#ring-fg'); if (ring) ring.setAttribute('stroke-dashoffset', String((163.4 * (1 - p)).toFixed(1)));
      const tx = $('#ring-tx'); if (tx) tx.textContent = String(Math.ceil(left / 1000));
    }
    setInterval(tick, 200);

    /* ---- live attendance ---- */
    async function live() {
      try {
        const r = await fetch('/api/session/' + sid + '/live', { cache: 'no-store' });
        if (r.status === 401) return;
        const d = await r.json();
        renderStats(d.totals);
        renderList(d.records, d.absent);
        const pc = $('#present-count'); if (pc) pc.textContent = d.totals.present;
        if (d.status === 'closed') setClosed();
      } catch (e) { /* الشبكة انقطعت مؤقتًا */ }
      clearTimeout(liveTimer);
      liveTimer = setTimeout(live, 2500);
    }

    function renderStats(t) {
      const el = $('#stats'); if (!el) return;
      const p = t.pct;
      el.innerHTML =
        '<div class="stat"><div class="k">إجمالي المسجلين</div><div class="v num">' + t.total + '</div><div class="bar"><i style="width:100%;background:#e2e8f0"></i></div></div>' +
        '<div class="stat ok"><div class="k">الحاضرون</div><div class="v num">' + t.present + '<small>طالب</small></div><div class="bar"><i style="width:' + p + '%"></i></div></div>' +
        '<div class="stat acc"><div class="k">نسبة الحضور</div><div class="v num">' + p + '<small>%</small></div><div class="bar"><i style="width:' + p + '%"></i></div></div>' +
        '<div class="stat warn"><div class="k">تسجيل بالـ QR</div><div class="v num">' + t.qr + '<small>من ' + t.present + '</small></div><div class="bar"><i style="width:' + (t.present ? Math.round(t.qr / t.present * 100) : 0) + '%"></i></div></div>';
    }

    function renderList(records, absent) {
      const list = $('#list'); if (!list) return;
      const q = state.q.trim().toLowerCase();
      let html = '';
      if (state.tab === 'present') {
        let rows = records;
        if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q) || String(r.student_id).includes(q));
        html = rows.map((r, i) => {
          const isNew = !state.first && !state.seen.has(r.student_id);
          return '<div class="item' + (isNew ? ' new' : '') + '">' +
            '<span class="av g' + (i % 3) + '">' + esc(String(r.name).trim().slice(0, 1)) + '</span>' +
            '<div class="grow"><div class="nm">' + esc(r.name) + '</div><div class="sub">' + esc(r.student_id) + ' · مجموعة ' + esc(r.group_name || '—') +
            (r.flag === 'device' ? ' · <span class="flag">جهاز مكرر</span>' : '') +
            (r.flag === 'far' ? ' · <span class="flag">خارج النطاق' + (r.distance != null ? ' ' + r.distance + 'م' : '') + '</span>' : '') +
            '</div></div>' +
            '<div class="row" style="gap:6px">' + (r.method === 'manual' ? '<span class="badge b-warn">يدوي</span>' : '<span class="badge b-ok">QR</span>') +
            '<span class="t">' + clock(r.checked_at) + '</span>' +
            '<button class="iconbtn" title="إلغاء التسجيل" data-undo="' + esc(r.student_id) + '">✕</button></div></div>';
        }).join('');
        if (!html) html = '<div class="empty">لم يسجّل أحد الحضور بعد</div>';
      } else {
        let rows = absent;
        if (q) rows = rows.filter((s) => s.name.toLowerCase().includes(q) || String(s.id).includes(q));
        html = rows.map((s, i) => '<div class="item"><span class="av g' + (i % 3) + '">' + esc(String(s.name).trim().slice(0, 1)) + '</span>' +
          '<div class="grow"><div class="nm">' + esc(s.name) + '</div><div class="sub">' + esc(s.id) + ' · مجموعة ' + esc(s.group_name || '—') + '</div></div>' +
          '<button class="btn btn-o btn-sm" data-mark="' + esc(s.id) + '">تسجيل يدوي</button></div>').join('');
        if (!html) html = '<div class="empty">كل الطلاب حضروا</div>';
      }
      list.innerHTML = html;
      records.forEach((r) => state.seen.add(r.student_id));
      state.first = false;
      const cnt = $('#cnt');
      if (cnt) cnt.textContent = state.tab === 'present' ? ('حضر ' + records.length + ' من ' + (records.length + absent.length)) : (absent.length + ' غائب');
    }

    /* ---- actions ---- */
    document.addEventListener('click', async (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) {
        state.tab = tab.getAttribute('data-tab');
        $$('[data-tab]').forEach((b) => b.classList.toggle('on', b === tab));
        live(); return;
      }
      const mark = e.target.closest('[data-mark]');
      if (mark) {
        const r = await fetch('/api/session/' + sid + '/mark', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf() },
          body: JSON.stringify({ studentId: mark.getAttribute('data-mark') })
        });
        const d = await r.json();
        toast(d.ok ? 'تم تسجيل الحضور يدويًا' : (d.error || 'تعذّر التسجيل'), d.ok ? null : 'err');
        live(); return;
      }
      const undo = e.target.closest('[data-undo]');
      if (undo) {
        const reason = prompt('سبب إلغاء التسجيل؟ (مطلوب — بيتسجل في سجل التغييرات)');
        if (reason === null) return;
        if (!reason.trim()) { toast('لازم تكتب سبب الإلغاء', 'err'); return; }
        const res = await fetch('/api/session/' + sid + '/mark/' + encodeURIComponent(undo.getAttribute('data-undo')), {
          method: 'DELETE', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify({ reason: reason.trim() })
        });
        let d = {};
        try { d = await res.json(); } catch (err) { /* رد مش JSON */ }
        const ok = res.ok && d.ok;
        toast(ok ? 'تم إلغاء التسجيل' : (d.error || 'تعذّر إلغاء التسجيل'), ok ? null : 'err');
        live(); return;
      }
      const tog = e.target.closest('[data-toggle]');
      if (tog) {
        const key = tog.getAttribute('data-toggle');
        const on = !tog.classList.contains('on');
        tog.classList.toggle('on', on);
        const body = { [key]: on };
        const extra = $('.gps-extra');
        if (key === 'gps' && extra) extra.classList.toggle('hide', !on);
        const lockExtra = $('[data-lock-extra]');
        if (key === 'deviceLock' && lockExtra) lockExtra.classList.toggle('hide', !on);
        await saveSettings(body);
        toast(on ? 'تم تشغيل الخيار' : 'تم إيقاف الخيار'); return;
      }
      const act = e.target.closest('[data-act]');
      if (act && act.getAttribute('data-act') === 'close') {
        if (!confirm('إنهاء الجلسة؟ لن يستطيع الطلاب تسجيل الحضور بعد ذلك.')) return;
        await fetch('/api/session/' + sid + '/close', { method: 'POST', headers: { 'x-csrf-token': csrf() } });
        toast('تم إنهاء الجلسة'); setClosed(); live(); return;
      }
    });

    document.addEventListener('input', (e) => { if (e.target.id === 'q') { state.q = e.target.value; live(); } });
    document.addEventListener('change', (e) => {
      if (e.target.hasAttribute('data-radius')) saveSettings({ radius: Number(e.target.value) });
      if (e.target.hasAttribute('data-strict')) saveSettings({ strictGps: e.target.value === '1' });
      if (e.target.hasAttribute('data-lock-minutes')) saveSettings({ deviceLockMinutes: Number(e.target.value) });
    });

    async function saveSettings(body) {
      await fetch('/api/session/' + sid + '/settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrf() }, body: JSON.stringify(body)
      });
    }

    fetchQR(); live();
  }
})();
