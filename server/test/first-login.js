'use strict';
/**
 * اختبارات أول دخول: الرقم الجامعي ككلمة مرور مؤقتة، تلميح آخر ٤ أرقام، وتسجيل أول دخول.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.TEST_PORT_FL || 4712);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-firstlogin-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'firstlogin-secret-firstlogin-secret-0123456789';
process.env.APP_SECRET = SECRET;
process.env.ADMIN_PASSWORD = 'admin-firstlogin-123';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const h = (v) => crypto.createHmac('sha256', SECRET).update('nid:' + v).digest('hex');

function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(BASE + p, { method: opts.method || 'GET', headers, body: opts.body, redirect: 'manual' });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : (res.headers.raw ? res.headers.raw()['set-cookie'] : []);
    for (const c of set || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    const text = await res.text();
    return { status: res.status, location: res.headers.get('location'), text };
  };
}
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { PORT: String(PORT) }), stdio: ['ignore', 'pipe', 'pipe']
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error|Error/.test(s)) process.stderr.write(s); });
  try {
    let up = false;
    for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.status < 500) { up = true; break; } } catch (e) {} await sleep(250); }
    check('server up', up);
    if (!up) throw new Error('no server');

    const db = require('better-sqlite3')(DB);
    const mk = (id, nid, name) => db.prepare(`INSERT INTO students (id, name, group_name, active, status, source, national_id_hash, national_id_hash_alt, national_id_tail, must_change_password, failed_logins)
      VALUES (?,?,?,1,'active','roster',?,NULL,?,1,0)`).run(id, name, 'الأول', h(nid), nid.slice(-4));

    const A = '82600999', A_NID = '30804051601056';
    const B = '82600998', B_NID = '30804051604242';
    mk(A, A_NID, 'طالب اختبار أول دخول');
    mk(B, B_NID, 'طالب اختبار التلميح');

    // 1) أول دخول: الرقم الجامعي في الخانة التانية
    const c1 = client();
    const r1 = await c1('/student/login', form({ academic_number: A, national_id: A }));
    check('first sign-in with academic number twice redirects to password page', r1.status === 302 && /\/me\/password/.test(r1.location || ''), r1);

    const pg = await c1('/me/password');
    check('password page says the academic number is a temporary password', /كلمة مرور مؤقتة/.test(pg.text));

    const set = await c1('/me/password', form({ current: A, next: 'StudentPass123', confirm: 'StudentPass123' }));
    check('password set from the temporary academic password', set.status === 302, set);

    // 2) بعد ما اتحطت كلمة مرور: الرقم الجامعي في الخانة التانية مرفوض
    const c2 = client();
    const r2 = await c2('/student/login', form({ academic_number: A, national_id: A }));
    check('academic number in field two refused once a password exists', r2.status === 401, r2);

    // 3) الرقم القومي لسه شغال
    const c3 = client();
    const r3 = await c3('/student/login', form({ academic_number: A, national_id: A_NID }));
    check('national ID still signs in', r3.status === 302 && /\/me/.test(r3.location || ''), r3);

    // 4) كلمة المرور شغالة
    const c4 = client();
    const r4 = await c4('/student/login', form({ academic_number: A, national_id: 'StudentPass123' }));
    check('password signs in', r4.status === 302 && /\/me/.test(r4.location || ''), r4);

    // 5) تسجيل أول دخول
    const row = db.prepare('SELECT first_login_via, first_login_at FROM students WHERE id = ?').get(A);
    check('first login channel recorded as academic', row.first_login_via === 'academic', row);
    check('first login time recorded', !!row.first_login_at, row);

    // 6) تلميح آخر ٤ أرقام لما الرقم القومي يغلط
    const c5 = client();
    const r5 = await c5('/student/login', form({ academic_number: B, national_id: '30804051601111' }));
    check('mismatch shows the last four digits on file', r5.status === 401 && r5.text.includes('ينتهي بـ ٤٢٤٢'), r5.text.slice(0, 200));
    check('mismatch message points to student affairs', r5.text.includes('راجع شئون الطلاب'));

    // 7) رقم جامعي مش موجود: مفيش تلميح
    const c6 = client();
    const r6 = await c6('/student/login', form({ academic_number: '82600000', national_id: '30804051601111' }));
    check('unknown academic number shows no hint', r6.status === 401 && !/ينتهي بـ/.test(r6.text), r6.text.slice(0, 120));
    db.close();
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
