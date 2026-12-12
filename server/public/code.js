/* إدخال الكود اليدوي: نفس مسار المسح لكن بالكود المكوّن من ٦ أرقام */
(function () {
  'use strict';
  const form = document.getElementById('code-form');
  if (!form) return;
  const input = document.getElementById('code');
  const msgBox = document.getElementById('code-msg');
  const btn = document.getElementById('code-sub');
  const DEVICE_KEY = 'hudoor_device';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function deviceId() {
    let d = null;
    try { d = localStorage.getItem(DEVICE_KEY); } catch (e) {}
    if (!d) { d = 'DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase(); try { localStorage.setItem(DEVICE_KEY, d); } catch (e) {} }
    return d;
  }
  function fingerprint() {
    const parts = [navigator.userAgent, navigator.language, screen.width + 'x' + screen.height,
      screen.colorDepth, new Date().getTimezoneOffset(), navigator.hardwareConcurrency || 0, navigator.platform || ''];
    try {
      const c = document.createElement('canvas'); c.width = 120; c.height = 30;
      const x = c.getContext('2d');
      x.textBaseline = 'top'; x.font = '14px Arial';
      x.fillStyle = '#f60'; x.fillRect(0, 0, 60, 20);
      x.fillStyle = '#069'; x.fillText('hudoor 123', 2, 2);
      parts.push(c.toDataURL().slice(-80));
    } catch (e) {}
    const s = parts.join('|');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + '-' + s.length.toString(36);
  }
  function msg(kind, text) {
    msgBox.innerHTML = '<div class="matchline' + (kind === 'err' ? ' bad' : '') + '"><span>' + esc(text) + '</span></div>';
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = (input.value || '').replace(/\D/g, '');
    if (code.length !== 6) { msg('err', 'الكود ٦ أرقام.'); return; }
    btn.disabled = true; btn.textContent = 'جارٍ التحقق…';
    try {
      const r = await fetch('/api/code', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': (document.querySelector('meta[name="csrf-token"]') || {}).content || '' },
        body: JSON.stringify({ code, device: deviceId(), fp: fingerprint() })
      });
      const d = await r.json();
      if (r.status === 401) { location.href = '/student/login?next=' + encodeURIComponent('/code'); return; }
      if (!r.ok || !d.ok) { msg('err', d.error || 'الكود غير صحيح.'); btn.disabled = false; btn.textContent = 'تسجيل الحضور'; return; }

      const c = await fetch('/api/checkin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket: d.ticket, device: deviceId(), fp: fingerprint() })
      });
      const res = await c.json();
      if (!c.ok || !res.ok) { msg('err', res.error || 'تعذّر تسجيل الحضور.'); btn.disabled = false; btn.textContent = 'تسجيل الحضور'; return; }
      document.getElementById('code-root').innerHTML =
        '<div class="success"><div class="bigcheck"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg></div>' +
        '<h2>تم تسجيل حضورك</h2><div class="who">' + esc(res.name) + '</div>' +
        '<div class="when">' + esc(d.session.lecture || '') + ' · ' + esc(d.session.title) + '</div>' +
        '<div class="receipt"><div><span class="muted">رقم الحضور</span><b>' + res.seq + ' من ' + res.total + '</b></div></div>' +
        '<a class="btn btn-o btn-block" style="margin-top:14px" href="/me">حسابي</a></div>';
    } catch (err) {
      msg('err', 'تعذّر الاتصال بالسيرفر، حاول مرة أخرى.');
      btn.disabled = false; btn.textContent = 'تسجيل الحضور';
    }
  });
})();
