/* صفحة الطالب: تحقق من الكود ثم تسجيل الحضور على حسابه */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const root = document.getElementById('stu-root');
  const body = document.body;
  const token = body.getAttribute('data-token') || '';
  const studentName = body.getAttribute('data-student') || '';
  const studentId = body.getAttribute('data-sid') || '';
  const DEVICE_KEY = 'hudoor_device';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clock = (iso) => new Date(iso).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  function deviceId() {
    let d = null;
    try { d = localStorage.getItem(DEVICE_KEY); } catch (e) {}
    if (!d) {
      d = 'DEV-' + Math.random().toString(36).slice(2, 8).toUpperCase();
      try { localStorage.setItem(DEVICE_KEY, d); } catch (e) {}
    }
    return d;
  }

  /* بصمة مبسّطة للمتصفح — تُستخدم مع كوكي الجهاز في قفل الأجهزة */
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

  function icon(name) {
    const p = {
      alert: '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
      check: '<path d="M20 6 9 17l-5-5"/>',
      shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
      clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
      user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
      mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m3 6 9 7 9-7"/>'
    }[name] || '';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
  }

  function fail(title, msg, opts) {
    const o = opts || {};
    root.innerHTML = '<div class="stu-card"><div class="fail"><div class="failicon">' + icon(o.icon || 'alert') + '</div>' +
      '<h2>' + esc(title) + '</h2><p>' + esc(msg) + '</p>' +
      (o.action ? '<a class="btn btn-p btn-block" style="margin-top:16px" href="' + esc(o.action.href) + '">' + esc(o.action.label) + '</a>' : '') +
      (o.reload ? '<button class="btn btn-o btn-block" style="margin-top:10px" onclick="location.reload()">تحديث الصفحة</button>' : '') +
      '</div></div>';
    window.scrollTo(0, 0);
  }

  const LOGIN_URL = '/student/login?next=' + encodeURIComponent(location.pathname);

  function statusFail(reason, message) {
    const map = {
      unverified: { title: 'البريد الإلكتروني غير مؤكد', action: { href: '/me', label: 'فتح حسابي وتأكيد البريد' } },
      pending: { title: 'حسابك بانتظار موافقة الإدارة', action: { href: '/me', label: 'متابعة حالة الحساب' } },
      blocked: { title: 'حسابك محظور', action: { href: '/me', label: 'تفاصيل الحساب' } },
      login: { title: 'سجّل الدخول الأول', action: { href: LOGIN_URL, label: 'تسجيل الدخول' } },
      device_lock: { title: 'الجهاز مسجّل طالبًا بالفعل', action: { href: '/me', label: 'فتح حسابي' } }
    };
    const m = map[reason] || { title: 'تعذّر تسجيل الحضور' };
    fail(m.title, message || 'راجع حالة حسابك.', { action: m.action, reload: reason !== 'login' });
  }

  async function boot() {
    let data;
    try {
      const r = await fetch('/api/handshake', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, device: deviceId(), fp: fingerprint() })
      });
      data = await r.json().catch(() => ({}));
      if (r.status === 401) { location.replace(LOGIN_URL); return; }
      if (r.status === 403) { statusFail(data.reason, data.error); return; }
      if (!r.ok || !data.ok) {
        fail('تعذّر تسجيل الحضور', data.error || 'الكود غير صالح.', { reload: true });
        return;
      }
    } catch (e) {
      fail('لا يوجد اتصال', 'تأكد من اتصال الإنترنت ثم أعد المحاولة.', { reload: true });
      return;
    }

    const s = data.session;
    const who = (data.student && data.student.name) || studentName || '';
    const whoId = (data.student && data.student.id) || studentId || '';
    const gpsOn = !!(s.settings && s.settings.gps);
    const radius = (s.settings && s.settings.radius) || 150;

    root.innerHTML =
      '<div class="stu-card">' +
        '<div class="stu-head"><div class="in">' +
          '<div class="lect">' + esc(s.lecture || '') + ' · تسجيل حضور</div>' +
          '<h2>' + esc(s.title) + '</h2>' +
          '<div class="meta"><span>' + icon('pin') + esc(s.hall || '—') + '</span><span>' + icon('clock') + clock(s.opened_at) + '</span>' +
            '<span>حضر ' + s.present + ' طالبًا</span></div>' +
        '</div></div>' +
        '<div class="stu-body">' +
          '<h3>تأكيد الحضور</h3>' +
          '<p class="lead">الحضور بيتسجّل على حسابك الجامعي، مرة واحدة فقط في المحاضرة.</p>' +
          '<div class="whoami">' + icon('user') + '<div><b>' + esc(who) + '</b><span>' + esc(whoId) + '</span></div></div>' +
          '<form class="stu-form" id="f" novalidate>' +
            '<div id="msg"></div>' +
            '<div class="tick">' +
              '<div class="it">' + icon('shield') + '<span>كود الحضور موقّع ومرتبط بهذه الجلسة فقط.</span></div>' +
              '<div class="it">' + icon('clock') + '<span>لديك دقيقتان لإتمام التسجيل بعد المسح.</span></div>' +
              '<div class="it ' + (gpsOn ? '' : 'off') + '">' + icon('pin') + '<span>' + (gpsOn ? 'سيتم التحقق من موقعك داخل نطاق ' + radius + ' متر.' : 'التحقق من الموقع غير مطلوب في هذه المحاضرة.') + '</span></div>' +
            '</div>' +
            '<button class="btn btn-p btn-lg btn-block" type="submit" id="sub">تأكيد الحضور</button>' +
          '</form>' +
        '</div>' +
      '</div>';

    const sub = $('#sub');
    function msg(kind, text) {
      $('#msg').innerHTML = '<div class="matchline' + (kind === 'err' ? ' bad' : '') + '">' + icon(kind === 'err' ? 'alert' : 'check') + '<span>' + esc(text) + '</span></div>';
    }

    function geo() {
      return new Promise((resolve) => {
        if (!gpsOn || !navigator.geolocation) return resolve(null);
        let done = false;
        const to = setTimeout(() => { if (!done) { done = true; resolve(null); } }, 9000);
        navigator.geolocation.getCurrentPosition(
          (p) => { if (done) return; done = true; clearTimeout(to); resolve({ lat: p.coords.latitude, lng: p.coords.longitude }); },
          () => { if (done) return; done = true; clearTimeout(to); resolve(null); },
          { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 }
        );
      });
    }

    /* تذكرة جديدة من نفس الكود — لو الطالب فتح الصفحة واتأخر شوية قبل ما يدوس */
    async function handshake() {
      const r = await fetch('/api/handshake', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, device: deviceId(), fp: fingerprint() })
      });
      const d = await r.json().catch(() => ({}));
      return { status: r.status, ok: r.ok, data: d };
    }

    $('#f').addEventListener('submit', async (e) => {
      e.preventDefault();
      sub.disabled = true; sub.textContent = 'جارٍ التحقق…';
      const pos = await geo();
      try {
        let r = await fetch('/api/checkin', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: data.ticket, device: deviceId(), fp: fingerprint(), lat: pos ? pos.lat : null, lng: pos ? pos.lng : null })
        });
        let d = await r.json();
        /* التذكرة صلاحيتها دقيقتين. لو انتهت، بنجيب واحدة جديدة من نفس الكود ونجرّب مرة واحدة —
           عشان «ضغطة واحدة» تفضل ضغطة واحدة حتى لو الطالب اتأخر على الصفحة. */
        if (r.status === 400 && d && /مهلة|انتهت/.test(String(d.error || ''))) {
          const again = await handshake();
          if (again.ok && again.data && again.data.ticket) {
            data.ticket = again.data.ticket;
            r = await fetch('/api/checkin', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ticket: data.ticket, device: deviceId(), fp: fingerprint(), lat: pos ? pos.lat : null, lng: pos ? pos.lng : null })
            });
            d = await r.json();
          }
        }
        if (r.status === 409) { fail('حضورك مسجّل بالفعل', d.error || 'تم تسجيل حضورك في هذه المحاضرة.', { icon: 'check' }); return; }
        if (r.status === 403) { statusFail(d.reason, d.error); return; }
        if (r.status === 401) { location.replace(LOGIN_URL); return; }
        if (!r.ok || !d.ok) { msg('err', d.error || 'تعذّر تسجيل الحضور.'); sub.disabled = false; sub.textContent = 'تأكيد الحضور'; return; }
        success(d);
      } catch (err) {
        msg('err', 'تعذّر الاتصال بالسيرفر، حاول مرة أخرى.');
        sub.disabled = false; sub.textContent = 'تأكيد الحضور';
      }
    });

    function success(d) {
      const receipt = 'RC-' + Math.random().toString(36).slice(2, 8).toUpperCase();
      root.innerHTML = '<div class="stu-card"><div class="success">' +
        '<div class="bigcheck">' + icon('check') + '</div>' +
        '<h2>تم تسجيل حضورك</h2>' +
        '<div class="who">' + esc(d.name) + '</div>' +
        '<div class="when">' + esc(s.lecture || '') + ' · ' + esc(s.title) + '</div>' +
        '<div class="receipt">' +
          '<div><span class="muted">الرقم الجامعي</span><b>' + esc(d.studentId) + '</b></div>' +
          '<div><span class="muted">الوقت</span><b>' + clock(d.at) + '</b></div>' +
          '<div><span class="muted">القاعة</span><b>' + esc(s.hall || '—') + '</b></div>' +
          '<div><span class="muted">رقم الحضور</span><b>' + d.seq + ' من ' + d.total + '</b></div>' +
          '<div><span class="muted">إيصال</span><b class="mono">' + receipt + '</b></div>' +
        '</div>' +
        (d.flag === 'far' ? '<div class="matchline bad" style="margin-top:12px;justify-content:center">سُجّل حضورك مع ملاحظة «خارج النطاق»</div>' : '') +
        (d.flag === 'device' ? '<div class="matchline bad" style="margin-top:12px;justify-content:center">سُجّل حضورك مع ملاحظة على الجهاز المستخدم</div>' : '') +
        '<p class="tiny muted" style="margin-top:14px">تم إرسال الحضور إلى شاشة المحاضر مباشرة.</p>' +
        '<a class="btn btn-o btn-block" style="margin-top:14px" href="/me">حسابي وسجل الحضور</a>' +
      '</div></div>';
      window.scrollTo(0, 0);
    }
  }

  boot();
})();
