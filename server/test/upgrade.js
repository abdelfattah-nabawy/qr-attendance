'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * اختبار الترقية: قاعدة بيانات النسخة السابقة (v2) لازم تفتح وتشتغل من غير فقدان بيانات.
 *
 * الخطوات:
 *   1) بنعمل قاعدة بالمخطط القديم بالظبط: users فيه UNIQUE(username)، مفيش عمود role في audit،
 *      وlectures من غير owner_user_id، ومستخدمين بدور lecturer.
 *   2) بنشغّل السيرفر عليها.
 *   3) بنتأكد إن: المدير القديم لسه بيدخل، والمحاضر القديم بقى faculty وبيدخل من بوابته،
 *      و«شئون الطلاب» و«عضو هيئة التدريس» بقى لهم نفس اسم المستخدم (UNIQUE(username, role))،
 *      وسجل التدقيق بقى فيه عمود الدور.
 *
 * التشغيل: node test/upgrade.js
 */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const Database = require('better-sqlite3');
const { hashPassword } = require('../src/auth');

/* اختبار الترقية خاص بقواعد SQLite القديمة — لو شغال على Postgres بيتخطى */
if (/^postgres(ql)?:\/\//i.test(String(process.env.DATABASE_URL || ''))) {
  console.log('⏭  اختبار ترقية القواعد القديمة بيتخطى — ده خاص بـ SQLite (v2 → v4).');
  process.exit(0);
}

const PORT = Number(process.env.TEST_PORT || 4611);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = path.join(os.tmpdir(), `hudoor-upgrade-${Date.now()}.db`);
const ADMIN_PASS = 'old-admin-pass-1';

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const jar = new Map();
  const req = async function (p, opts = {}) {
    const headers = Object.assign({}, opts.headers);
    if (jar.size) headers.cookie = Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; ');
    let body = opts.body;
    if (opts.form) {
      body = new URLSearchParams(opts.form).toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    }
    const res = await fetch(BASE + p, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' });
    (res.headers.getSetCookie ? res.headers.getSetCookie() : []).forEach((c) => {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v) jar.delete(k); else jar.set(k, v);
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    return { status: res.status, text, json, location: res.headers.get('location') };
  };
  req.jar = jar;
  return req;
}

/* المخطط القديم زي ما كان في v2 بالحرف */
function buildOldDatabase() {
  const db = new Database(DB);
  db.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'lecturer',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE students (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, group_name TEXT,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    status TEXT NOT NULL DEFAULT 'active', source TEXT NOT NULL DEFAULT 'admin',
    national_id_hash TEXT, national_id_tail TEXT, national_id_full TEXT
  );
  CREATE TABLE lectures (
    id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, name TEXT NOT NULL,
    lecturer TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, lecture_id INTEGER REFERENCES lectures(id), title TEXT NOT NULL,
    hall TEXT, lecturer_name TEXT, status TEXT NOT NULL DEFAULT 'open',
    token_secret TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}',
    geo_lat REAL, geo_lng REAL, geo_label TEXT, opened_at TEXT NOT NULL, closed_at TEXT,
    created_by INTEGER REFERENCES users(id)
  );
  CREATE TABLE attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    student_id TEXT NOT NULL REFERENCES students(id),
    checked_at TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'qr', device TEXT, ip TEXT,
    lat REAL, lng REAL, distance INTEGER, flag TEXT, note TEXT,
    UNIQUE (session_id, student_id)
  );
  CREATE TABLE audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL DEFAULT (datetime('now')),
    actor TEXT, action TEXT NOT NULL, detail TEXT
  );
  CREATE TABLE device_locks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, device_key TEXT NOT NULL, ip TEXT,
    student_id TEXT NOT NULL, session_id TEXT, locked_at TEXT NOT NULL,
    expires_at TEXT NOT NULL, released_at TEXT, released_by TEXT
  );
  `);
  db.prepare('INSERT INTO users (username, password, name, role) VALUES (?,?,?,?)')
    .run('admin', hashPassword(ADMIN_PASS), 'مدير النظام', 'admin');
  db.prepare('INSERT INTO users (username, password, name, role) VALUES (?,?,?,?)')
    .run('hala', hashPassword('hala123'), 'د. هالة منصور', 'lecturer');
  db.prepare('INSERT INTO lectures (code, name, lecturer) VALUES (?,?,?)').run('NUR-214', 'تمريض باطني', 'د. هالة منصور');
  db.prepare('INSERT INTO students (id, name, group_name) VALUES (?,?,?)').run('20230011', 'طالبة قديمة', 'الأول');
  db.prepare('INSERT INTO audit (actor, action, detail) VALUES (?,?,?)').run('hala', 'login', '127.0.0.1');
  db.close();
}

async function main() {
  buildOldDatabase();
  console.log('• قاعدة النسخة القديمة جاهزة: ' + DB);

  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: Object.assign({}, process.env, {
      PORT: String(PORT),
      DATABASE_PATH: DB,
      APP_SECRET: 'upgrade-secret-upgrade-secret-upgrade-0123456',
      ADMIN_PASSWORD: ADMIN_PASS,
      SELF_SIGNUP: '0',
      NODE_ENV: 'development',
      MAIL_MODE: 'dev'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d.toString(); });
  server.stderr.on('data', (d) => { out += d.toString(); });
  const stop = () => { try { server.kill('SIGTERM'); } catch (e) {} };
  process.on('exit', stop);

  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch (e) {}
    await sleep(120);
  }
  let health = null;
  try { health = await (await fetch(BASE + '/healthz/detail')).json(); } catch (e) {}
  check('السيرفر قام على قاعدة قديمة', health && health.ok === true, health);
  check('سجل الترقية ظهر في اللوج', /ترقية/.test(out), out.slice(-300));

  const db = new Database(DB, { readonly: true });
  check('بيانات الطلاب القديمة موجودة زي ما هي',
    !!db.prepare("SELECT id FROM students WHERE id = '20230011'").get());
  check('المادة القديمة موجودة', !!db.prepare("SELECT id FROM lectures WHERE code = 'NUR-214'").get());
  check('جدول الموظفين بقى فيه عمود الدور في سجل التدقيق', db.prepare('PRAGMA table_info(audit)').all().some((c) => c.name === 'role'));
  check('المادة بقى لها مسؤول', db.prepare('PRAGMA table_info(lectures)').all().some((c) => c.name === 'owner_user_id'));
  check('دور lecturer القديم اتحوّل لـ faculty',
    db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'lecturer'").get().n === 0 &&
    db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'faculty' AND username = 'hala'").get().n === 1);
  check('نفس اسم المستخدم اتحفظ لدورين مختلفين',
    db.prepare("SELECT COUNT(*) n FROM users WHERE username = '123456789'").get().n === 2);

  /* الدخول بعد الترقية */
  const admin = client();
  let r = await admin('/login', { form: { username: 'admin', password: ADMIN_PASS, door: 'admin' } });
  check('المدير القديم لسه بيدخل', r.status === 302 && r.location === '/admin', { s: r.status, l: r.location });
  r = await admin('/admin/users');
  check('صفحة الحسابات بتفتح بعد الترقية', r.status === 200 && r.text.includes('د. هالة منصور'));

  const hala = client();
  r = await hala('/login', { form: { username: 'hala', password: 'hala123', door: 'faculty' } });
  check('المحاضر القديم بيدخل من بوابة هيئة التدريس', r.status === 302 && r.location === '/faculty', { s: r.status, l: r.location });
  r = await hala('/faculty');
  check('لوحة هيئة التدريس بتفتح', r.status === 200, r.status);

  r = await hala('/affairs');
  check('وصلاحياته لسه محدودة', r.status === 403, r.status);

  const affairsDemo = client();
  r = await affairsDemo('/login', { form: { username: '123456789', password: '123456789', door: 'affairs' } });
  check('الحساب التجريبي لشئون الطلاب شغّال بعد الترقية', r.status === 302 && r.location === '/affairs', r.location);
  const facultyDemo = client();
  r = await facultyDemo('/login', { form: { username: '123456789', password: '123456789', door: 'faculty' } });
  check('ونفس الاسم على بوابة هيئة التدريس كمان', r.status === 302 && r.location === '/faculty', r.location);

  console.log('\n' + (fail === 0 ? '✅' : '❌') + `  نجح ${pass} · فشل ${fail}`);
  if (fail) console.log('\n--- مخرجات السيرفر ---\n' + out.split('\n').slice(-30).join('\n'));
  db.close();
  stop();
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
