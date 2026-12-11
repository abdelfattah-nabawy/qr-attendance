'use strict';
/* الاختبارات بتلف الرحلة بحسابات تجريبية — عزل الحسابات التجريبية مغطّى في v14 */
process.env.DEMO_SCOPE_ENFORCE = '0';
/**
 * تطابق المخطط بين SQLite وPostgres.
 *
 * الهدف: نضمن إن الجدولين ماشيين مع بعض — لو حد ضاف عمود في نسخة SQLite
 * ونسي نسخة Postgres، الاختبار ده بيمسكها فورًا.
 *
 * التشغيل: DATABASE_URL=postgres://… npm run test:parity
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PG_URL = String(process.env.DATABASE_URL || '');
if (!/^postgres(ql)?:\/\//i.test(PG_URL)) {
  console.log('⏭  اختبار تطابق المخطط بيتخطى — محتاج DATABASE_URL لقاعدة Postgres فاضية.');
  process.exit(0);
}

const tmpDb = path.join(os.tmpdir(), `hudoor-parity-${Date.now()}.db`);
process.env.DATABASE_PATH = tmpDb;
process.env.ADMIN_PASSWORD = 'parity-admin-pass';

const sqlite = require('../src/db-sqlite');
const pg = require('../src/db-pg');

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 400) : '')); }
}

function sqliteTables() {
  const out = {};
  sqlite.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .forEach((t) => {
      out[t.name] = sqlite.db.prepare(`PRAGMA table_info(${t.name})`).all().map((c) => c.name);
    });
  return out;
}

function pgTables() {
  const rows = pg.db.prepare(`SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`).all();
  const out = {};
  rows.forEach((r) => {
    (out[r.table_name] = out[r.table_name] || []).push(r.column_name);
  });
  return out;
}

const a = sqliteTables();
const b = pgTables();
const tables = Object.keys(a).sort();

check('عدد الجداول واحد', tables.length === Object.keys(b).length, { sqlite: tables.length, postgres: Object.keys(b).length });
tables.forEach((t) => {
  if (!b[t]) { check(`جدول ${t} موجود في Postgres`, false); return; }
  const missing = a[t].filter((c) => !b[t].includes(c));
  const extra = b[t].filter((c) => !a[t].includes(c));
  check(`جدول ${t}: نفس الأعمدة (${a[t].length})`, missing.length === 0 && extra.length === 0, { missing, extra });
});

console.log(fail ? `\n❌  فشل ${fail} · نجح ${pass}` : `\n✅  نجح ${pass} · فشل 0`);
try { fs.unlinkSync(tmpDb); } catch (e) {}
process.exit(fail ? 1 : 0);
