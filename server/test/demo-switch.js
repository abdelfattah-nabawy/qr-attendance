'use strict';
/**
 * مفتاح الحسابات التجريبية: في الإنتاج مفيش زرع تلقائي، والزرع اليدوي من لوحة المدير
 * بيرجّع الحسابات (حتى لو كانت موقوفة)، والمسح بيرجّع الحالة النضيفة.
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');

const PORT = Number(process.env.TEST_PORT_DEMOSW || 4718);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-demoswitch-${Date.now()}.db`);
process.env.DATABASE_PATH = DB;
process.env.APP_SECRET = 'demoswitch-secret-demoswitch-secret-0123456789';
const ADMIN_PASS = 'admin-demoswitch-123';
process.env.ADMIN_PASSWORD = ADMIN_PASS;
process.env.NODE_ENV = 'production';   // من غير SEED_DEMO_ACCOUNTS

let pass = 0, fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name); console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 160) : '')); }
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
const form = (o) => ({ headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o).toString() });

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
    const demoUsers = () => db.prepare('SELECT COUNT(*) c FROM users WHERE is_demo = 1').get().c;
    const demoActive = () => db.prepare('SELECT COUNT(*) c FROM users WHERE is_demo = 1 AND active = 1').get().c;
    const demoStudents = () => db.prepare('SELECT COUNT(*) c FROM students WHERE is_demo = 1').get().c;

    check('production boots with no demo accounts seeded', demoUsers() === 0, demoUsers());

    const c = client();
    const login = await c('/login', form({ username: 'admin', password: ADMIN_PASS, door: 'admin' }));
    check('admin signs in', login.status === 302, login.status);

    const seed = await c('/admin/demo/seed', form({}));
    check('admin can seed demo accounts on demand', seed.status === 302, seed.status);
    check('six demo staff created', demoUsers() === 6, demoUsers());
    check('three demo students created', demoStudents() === 3, demoStudents());

    // إيقاف يدوي (زي ما اتعمل على الإنتاج) ثم زرع تاني → لازم يرجعوا شغالين
    db.prepare('UPDATE users SET active = 0 WHERE is_demo = 1').run();
    db.prepare("UPDATE students SET active = 0, status = 'blocked' WHERE is_demo = 1").run();
    check('demo accounts can be deactivated', demoActive() === 0, demoActive());

    const reseed = await c('/admin/demo/seed', form({}));
    check('seeding again reactivates them', reseed.status === 302 && demoActive() === 6, demoActive());

    const purge = await c('/admin/demo/purge', form({}));
    check('purge removes demo accounts', purge.status === 302 && demoUsers() === 0 && demoStudents() === 0, { u: demoUsers(), s: demoStudents() });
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
