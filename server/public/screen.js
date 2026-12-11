/* شاشة العرض (البروجيكتور): كود متجدد بحجم كبير + عدد الحاضرين */
(function () {
  'use strict';
  const root = document.getElementById('screen');
  if (!root) return;
  const sid = root.getAttribute('data-session');
  const $ = (s) => document.querySelector(s);
  let expiresAt = 0, closed = false;

  function draw(text) {
    const holder = $('#qr-svg'); if (!holder) return;
    const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
    holder.innerHTML = qr.createSvgTag({ cellSize: 8, margin: 0, scalable: true }).replace('<svg ', '<svg shape-rendering="crispEdges" ');
  }

  async function fetchQR() {
    try {
      const r = await fetch('/api/session/' + sid + '/qr', { cache: 'no-store' });
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
      const d = await r.json();
      if (d.status === 'closed') { closed = true; setClosed(); return; }
      expiresAt = Date.now() + d.expires_in;
      draw(d.url);
      $('#code-digits').innerHTML = String(d.code).split('').map((c) => '<b class="fade">' + c + '</b>').join('');
      const u = $('#screen-url'); if (u) u.textContent = d.url;
      setTimeout(fetchQR, Math.max(800, d.expires_in + 120));
    } catch (e) { setTimeout(fetchQR, 2000); }
  }

  function setClosed() {
    const f = $('.qr-frame'); if (!f) return;
    $('#qr-svg').innerHTML = '';
    if (!f.querySelector('.qr-veil')) {
      const v = document.createElement('div'); v.className = 'qr-veil';
      v.innerHTML = '<div><b>انتهت الجلسة</b><span>شكرًا لحضوركم</span></div>';
      f.appendChild(v);
    }
    $('#code-digits').innerHTML = '<b>—</b><b>—</b><b>—</b><b>—</b><b>—</b><b>—</b>';
  }

  setInterval(() => {
    if (closed || !expiresAt) return;
    const left = Math.max(0, expiresAt - Date.now());
    const p = Math.min(1, left / 10000);
    const bar = $('#qr-bar'); if (bar) bar.style.transform = 'scaleX(' + p.toFixed(3) + ')';
    const ring = $('#ring-fg'); if (ring) ring.setAttribute('stroke-dashoffset', String((163.4 * (1 - p)).toFixed(1)));
    const tx = $('#ring-tx'); if (tx) tx.textContent = String(Math.ceil(left / 1000));
  }, 200);

  async function live() {
    try {
      const r = await fetch('/api/session/' + sid + '/live', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        const el = $('#present-count'); if (el) el.textContent = d.totals.present;
        if (d.status === 'closed' && !closed) { closed = true; setClosed(); }
      }
    } catch (e) {}
    setTimeout(live, 4000);
  }

  fetchQR(); live();
})();
