'use strict';
/**
 * عامل (worker thread) بيمسك اتصال Postgres واحد.
 * السبب: كود التطبيق كله متزامن (better-sqlite3)، فبننفّذ الاستعلام هنا
 * ونرجّع النتيجة للخيط الرئيسي من خلال SharedArrayBuffer + Atomics.
 */
const { parentPort, workerData } = require('worker_threads');
const { Client, types } = require('pg');

/* القاعدة بتخزّن كل التواريخ كنص (زي SQLite)، فمش عايزين pg يحوّلها لـ Date */
types.setTypeParser(20, (v) => (v == null ? null : Number(v)));    // int8 (COUNT/SUM)
types.setTypeParser(1700, (v) => (v == null ? null : Number(v)));  // numeric
types.setTypeParser(1114, (v) => v);                               // timestamp
types.setTypeParser(1184, (v) => v);                               // timestamptz
types.setTypeParser(1082, (v) => v);                               // date

const CONNECTION_ERRORS = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND',
  '08000', '08003', '08006', '08001', '08004', '57P01', '57P02', '57P03']);

let client = null;
let connecting = null;
let connectError = null;

async function connect() {
  if (client) return client;
  if (!connecting) {
    const c = new Client({ connectionString: workerData.url, application_name: 'hudoor-attendance' });
    c.on('error', (err) => {
      // اتصال وقع — المرة الجاية نحوّل من غير ما نرمي استثناء غير متوقع
      if (client === c) { client = null; connecting = null; }
      if (!CONNECTION_ERRORS.has(err.code)) console.error('[postgres] ' + err.message);
    });
    connecting = c.connect().then(() => {
      client = c;
      connectError = null;
      return c;
    }).catch((err) => {
      connectError = err;
      connecting = null;
      throw err;
    });
  }
  return connecting;
}

async function runOnce(sql, params) {
  const c = await connect();
  return c.query(sql, params);
}

async function query(sql, params) {
  try {
    return await runOnce(sql, params);
  } catch (err) {
    // إعادة محاولة واحدة لو الاتصال سقط (Neon/Supabase بيقفلوا الاتصالات الخاملة)
    if (CONNECTION_ERRORS.has(err.code)) {
      const old = client;
      client = null; connecting = null;
      if (old) { try { await old.end(); } catch (e) { /* ignore */ } }
      return runOnce(sql, params);
    }
    throw err;
  }
}

parentPort.on('message', (msg) => {
  const i32 = new Int32Array(msg.sab, 0, 4);
  const bytes = Buffer.from(msg.sab, msg.header);
  let payload;
  query(msg.sql, msg.params).then((res) => {
    payload = { rows: res.rows || [], rowCount: res.rowCount == null ? 0 : res.rowCount };
  }).catch((err) => {
    payload = { error: String((err && err.message) || err), code: (err && err.code) || null, detail: (err && err.detail) || null };
  }).then(() => {
    let buf = Buffer.from(JSON.stringify(payload), 'utf8');
    if (buf.length > bytes.length) {
      buf = Buffer.from(JSON.stringify({ error: 'نتيجة الاستعلام أكبر من حجم المخزن المؤقت (' + buf.length + ' بايت).' }), 'utf8');
    }
    buf.copy(bytes);
    Atomics.store(i32, 1, buf.length);
    Atomics.store(i32, 0, payload.error ? 2 : 1);
    Atomics.notify(i32, 0);
  });
});
