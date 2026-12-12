'use strict';
/**
 * اختبار نطاق الحساب التجريبي: الحساب التجريبي ما بيعدّلش بيانات طلبة حقيقيين،
 * والعمليات الجماعية (استيراد الكشف، تحرير كل الأقفال) مقفولة عليه.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.TEST_PORT_DS || 4714);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-demo-scope-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
const SECRET = 'demoscope-secret-demoscope-secret-0123456789';
process.env.APP_SECRET = SECRET;
process.env.ADMIN_PASSWORD = 'admin-demoscope-123';

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (pw) => {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(String(pw), salt, 64).toString('hex');
};
function client() {
  const jar = new Map();
  return async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = [...jar.entries()].map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(BASE + p, { method: opts.method || 'GET', headers, body: opts.body, redirect: 'manual' });
    for (const c of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      if (i > 0) jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return { status: res.status, location: res.headers.get('location'), text: await res.text() };
  };
}
const form = (o) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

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

    const db = require('better-sqlite3')(DB);
    const PW = 'DemoScopePass123';
    db.prepare(`INSERT INTO users (id, username, password, name, role, active, must_change_password, is_demo, created_by)
      VALUES (101, 'demo_aff', ?, 'affairs demo', 'affairs', 1, 0, 1, 'test')`).run(hash(PW));
    db.prepare(`INSERT INTO users (id, username, password, name, role, active, must_change_password, is_demo, created_by)
      VALUES (102, 'real_aff', ?, 'affairs real', 'affairs', 1, 0, 0, 'test')`).run(hash(PW));
    const mkStudent = (id, name, demo) => db.prepare(`INSERT INTO students (id, name, group_name, active, status, source, is_demo, failed_logins)
      VALUES (?,?,?,1,'active','roster',?,0)`).run(id, name, 'الأول', demo);
    mkStudent('82600901', 'طالب حقيقي', 0);
    mkStudent('99900009', 'طالب تجريبي', 1);

    const demo = client();
    const login = await demo('/login', form({ username: 'demo_aff', password: PW, door: 'affairs' }));
    check('demo staff can sign in', login.status === 302, login.status);

    const blocked = await demo('/affairs/block/82600901', form({}));
    check('demo account cannot block a real student', blocked.status === 403, blocked.status);
    const row = db.prepare('SELECT status FROM students WHERE id = ?').get('82600901');
    check('real student untouched', row.status === 'active', row.status);

    const edited = await demo('/affairs/82600901/edit', form({ name: 'اسم متغير', group: 'الأول', mobile: '01000000000', national_id: '30804051601056' }));
    check('demo account cannot edit a real student', edited.status === 403, edited.status);
    const row2 = db.prepare('SELECT name, national_id_hash FROM students WHERE id = ?').get('82600901');
    check('real student record unchanged', row2.name === 'طالب حقيقي' && row2.national_id_hash === null, row2.name);

    const reset = await demo('/affairs/reset/82600901', form({}));
    check('demo account cannot reset a real account', reset.status === 403, reset.status);

    const bulk = await demo('/affairs/locks/release-all', form({}));
    check('demo account cannot run bulk lock release', bulk.status === 403, bulk.status);

    const imp = await demo('/affairs/roster/import', form({ csv: 'academic_number,name\n1,x' }));
    check('demo account cannot import a real roster', imp.status === 403, imp.status);

    const demoStudent = await demo('/affairs/block/99900009', form({}));
    check('demo account can still manage demo students', demoStudent.status === 302, demoStudent.status);
    const row3 = db.prepare('SELECT status FROM students WHERE id = ?').get('99900009');
    check('demo student status changed', row3.status === 'blocked', row3.status);

    const real = client();
    const login2 = await real('/login', form({ username: 'real_aff', password: PW, door: 'affairs' }));
    check('real affairs user signs in', login2.status === 302, login2.status);
    const realBlock = await real('/affairs/block/82600901', form({}));
    check('real affairs user can still block a student', realBlock.status === 302, realBlock.status);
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
