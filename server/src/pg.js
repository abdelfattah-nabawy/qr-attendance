'use strict';
/**
 * طبقة Postgres متزامنة — نفس واجهة better-sqlite3 اللي التطبيق كله مكتوب بيها
 * (prepare / get / all / run / exec / transaction)، فالكود ما بيفرقش بين القاعدتين.
 *
 * إزاي؟ الاستعلام بيتنفّذ في worker thread، والخيط الرئيسي بيستناه بـ Atomics.wait.
 * النتيجة بترجع JSON في SharedArrayBuffer.
 */
const path = require('path');
const { Worker } = require('worker_threads');

const HEADER = 64;
const BUFFER_BYTES = 48 * 1024 * 1024;
const WAIT_MS = 30000;

/* الجداول اللي مفتاحها رقم تلقائي — عشان lastInsertRowid */
const AUTO_ID_TABLES = new Set([
  'users', 'lectures', 'attendance', 'attendance_voids', 'letters', 'audit', 'email_codes', 'mail_log', 'device_locks',
  'enrollments', 'roster_conflicts', 'absence_warnings', 'timetable_slots', 'notifications',
  'backups', 'weekly_reports', 'lecture_teachers', 'clinical_shifts', 'clinical_attendance'
]);

class PgSync {
  constructor(url) {
    this.url = url;
    this.sab = new SharedArrayBuffer(HEADER + BUFFER_BYTES);
    this.i32 = new Int32Array(this.sab, 0, 4);
    this.seq = 0;
    this.worker = new Worker(path.join(__dirname, 'pgworker.js'), { workerData: { url } });
    this.worker.on('error', (err) => { this.fatal = err; });
    this.worker.unref();
  }

  query(sql, params) {
    if (this.fatal) throw this.fatal;
    Atomics.store(this.i32, 0, 0);
    Atomics.store(this.i32, 1, 0);
    this.worker.postMessage({ id: ++this.seq, sql, params, sab: this.sab, header: HEADER });
    let waited = 0;
    while (Atomics.load(this.i32, 0) === 0) {
      const r = Atomics.wait(this.i32, 0, 0, WAIT_MS);
      if (r === 'timed-out') {
        waited += WAIT_MS;
        if (waited >= WAIT_MS * 2) throw new Error('انتهت مهلة قاعدة البيانات (' + sql.slice(0, 80) + ')');
      }
    }
    const len = Atomics.load(this.i32, 1);
    const text = Buffer.from(this.sab, HEADER, len).toString('utf8');
    const payload = JSON.parse(text);
    if (payload.error) {
      const err = new Error(payload.error);
      err.code = payload.code;
      err.pgDetail = payload.detail;
      throw err;
    }
    return payload;
  }

  close() { try { this.worker.terminate(); } catch (e) { /* ignore */ } }
}

/* ---------- تحويل SQL من لهجة SQLite للهجة Postgres ---------- */

/** ? → $1, $2 … (من غير ما نلمس اللي جوّه النصوص) */
function numberPlaceholders(sql) {
  let out = '';
  let n = 0;
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'") {
      out += c; i++;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { out += "''"; i += 2; continue; }
          out += "'"; i++; break;
        }
        out += sql[i]; i++;
      }
      continue;
    }
    if (c === '?') { n++; out += '$' + n; i++; continue; }
    out += c; i++;
  }
  return { sql: out, count: n };
}

function translate(rawSql) {
  let sql = rawSql;
  let insertTable = null;

  // INSERT OR IGNORE / INSERT OR REPLACE
  const orIgnore = /^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+([A-Za-z_]\w*)/i.exec(sql);
  const orReplace = /^\s*INSERT\s+OR\s+REPLACE\s+INTO\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/i.exec(sql);
  if (orIgnore) {
    sql = sql.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\s+/i, 'INSERT INTO ');
    sql += ' ON CONFLICT DO NOTHING';
    insertTable = orIgnore[1].toLowerCase();
  } else if (orReplace) {
    const table = orReplace[1];
    const cols = orReplace[2].split(',').map((c) => c.trim()).filter(Boolean);
    sql = sql.replace(/^\s*INSERT\s+OR\s+REPLACE\s+INTO\s+/i, 'INSERT INTO ');
    const sets = cols.slice(1).map((c) => `${c} = excluded.${c}`).join(', ');
    sql += ` ON CONFLICT (${cols[0]}) DO UPDATE SET ${sets}`;
    insertTable = table.toLowerCase();
  } else {
    const ins = /^\s*INSERT\s+INTO\s+([A-Za-z_]\w*)/i.exec(sql);
    if (ins) insertTable = ins[1].toLowerCase();
  }

  if (insertTable && AUTO_ID_TABLES.has(insertTable) && !/\bRETURNING\b/i.test(sql)) {
    sql += ' RETURNING id';
  }

  sql = sql.replace(/GROUP_CONCAT\s*\(([^()]*)\)/gi, "string_agg($1, ',')");
  sql = sql.replace(/datetime\('now'\)/gi, "to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')");
  sql = sql.replace(/\bLIKE\b/gi, 'ILIKE');

  const numbered = numberPlaceholders(sql);
  return { text: numbered.sql, params: numbered.count, returnsId: !!(insertTable && AUTO_ID_TABLES.has(insertTable)) };
}

function normalizeParams(params) {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p;
  });
}

/* ---------- الواجهة اللي التطبيق بيستخدمها ---------- */
function createPgDb(url, schemaStatements) {
  const client = new PgSync(url);
  const cache = new Map();

  function compile(sql) {
    let c = cache.get(sql);
    if (!c) { c = translate(sql); cache.set(sql, c); }
    return c;
  }

  function runQuery(sql, params) {
    const c = compile(sql);
    if (params.length !== c.params) {
      throw new Error(`عدد المتغيّرات مش مطابق: متوقع ${c.params} وجاي ${params.length} — ${sql.slice(0, 120)}`);
    }
    return client.query(c.text, normalizeParams(params));
  }

  const api = {
    kind: 'postgres',
    prepare(sql) {
      const c = compile(sql);
      return {
        source: sql,
        get: (...params) => {
          const res = runQuery(sql, params);
          return res.rows[0];
        },
        all: (...params) => runQuery(sql, params).rows,
        run: (...params) => {
          const res = runQuery(sql, params);
          const out = { changes: res.rowCount || 0, lastInsertRowid: undefined };
          if (c.returnsId && res.rows && res.rows[0] && res.rows[0].id != null) out.lastInsertRowid = res.rows[0].id;
          return out;
        }
      };
    },
    exec(sql) {
      // بيستخدم بس في إنشاء المخطط: كل جملة لوحدها
      sql.split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean)
        .forEach((s) => client.query(s, []));
      return api;
    },
    pragma() { return []; },
    transaction(fn) {
      let depth = 0;
      return (...args) => {
        const point = 'sp_' + (++depth) + '_' + Math.random().toString(36).slice(2, 8);
        client.query(depth === 1 ? 'BEGIN' : 'SAVEPOINT ' + point, []);
        try {
          const out = fn(...args);
          client.query(depth === 1 ? 'COMMIT' : 'RELEASE SAVEPOINT ' + point, []);
          return out;
        } catch (err) {
          try { client.query(depth === 1 ? 'ROLLBACK' : 'ROLLBACK TO SAVEPOINT ' + point, []); } catch (e) { /* ignore */ }
          throw err;
        } finally { depth--; }
      };
    },
    close: () => client.close(),
    raw: client
  };

  (schemaStatements || []).forEach((stmt) => client.query(stmt, []));
  return api;
}

module.exports = { createPgDb, translate, numberPlaceholders, AUTO_ID_TABLES };
