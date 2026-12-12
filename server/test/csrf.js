'use strict';
/**
 * اختبار CSRF: كل طلب بيغيّر حاجة من متصفح لازم يحمل توكن الجلسة،
 * والتوكن بيتحقن تلقائيًا في الفورمات. الطلبات من غير متصفح (سكربتات/اختبارات) مسموحة.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_CSRF || 4716);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-csrf-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
process.env.APP_SECRET = 'csrf-secret-csrf-secret-csrf-secret-0123456789';
const ADMIN_PASS = 'admin-csrf-test-123';
process.env.ADMIN_PASSWORD = ADMIN_PASS;

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(BASE + p, { method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'), headers, body: opts.body, redirect: 'manual' });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      if (i > 0) { const v = kv.slice(i + 1); if (v) jar.set(kv.slice(0, i), v); else jar.delete(kv.slice(0, i)); }
    }
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
  };
}
const form = (o, extra = {}) => ({ headers: Object.assign({ 'content-type': 'application/x-www-form-urlencoded' }, extra), body: new URLSearchParams(o).toString() });

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: ['ignore', 'pipe', 'pipe']
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/\[error\]/.test(s)) process.stderr.write(s); });
  try {
    let up = false;
    for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.status < 500) { up = true; break; } } catch (e) {} await sleep(250); }
    check('server up', up);
    if (!up) throw new Error('no server');

    const c = client();
    const login = await c('/login', form({ username: 'admin', password: ADMIN_PASS, door: 'admin' }));
    check('staff can sign in', login.status === 302, login.status);

    const page = await c('/admin');
    check('admin page renders', page.status === 200, page.status);
    check('csrf meta tag injected', /<meta name="csrf-token" content="[^"]+">/.test(page.text));
    check('csrf hidden input injected into forms', /<form[^>]*><input type="hidden" name="_csrf" value="[^"]+">/.test(page.text));
    const token = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    check('token value captured', !!token);

    // متصفح: Origin موجود ومفيش توكن → مرفوض
    const noTok = await c('/admin/settings/thresholds', form({ first: '10', second: '25' }, { origin: BASE }));
    check('browser POST without token is refused', noTok.status === 403, noTok.status);
    check('refusal page explains what to do', /اعمل تحديث للصفحة/.test(noTok.text));

    // متصفح: Origin + توكن غلط → مرفوض
    const badTok = await c('/admin/settings/thresholds', form({ first: '10', second: '25', _csrf: 'x'.repeat(43) }, { origin: BASE }));
    check('browser POST with a wrong token is refused', badTok.status === 403, badTok.status);

    // متصفح: Origin + توكن صح → بيعدي
    const good = await c('/admin/settings/thresholds', form({ first: '10', second: '25', _csrf: token }, { origin: BASE }));
    check('browser POST with the real token is accepted', good.status !== 403, good.status);

    // طلب من غير متصفح (مفيش Origin/Sec-Fetch-Site) → مسموح للتوافق
    const tool = await c('/admin/settings/thresholds', form({ first: '10', second: '25' }));
    check('non-browser POST still works without a token', tool.status !== 403, tool.status);

    // تسجيل دخول الطالب مش محتاج توكن
    const s2 = client();
    const sl = await s2('/student/login', form({ academic_number: '99900001', national_id: '99900001' }, { origin: BASE }));
    check('student first sign-in is not blocked by CSRF', sl.status === 302, sl.status);
  } catch (e) {
    fail++; failures.push('exception'); console.log('  ✗ exception', e && e.message);
  } finally {
    srv.kill('SIGTERM');
    await sleep(300);
    try { require('fs').unlinkSync(DB); } catch (e) {}
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log('failures:', failures.join(' | ')); process.exit(1); }
})();
