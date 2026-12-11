'use strict';
/**
 * تشغيل نفس الاختبارات على Postgres بدل SQLite.
 *   DATABASE_URL=postgres://user@host:port/db npm run test:all
 * قاعدة الاختبار بتتمسح وتتعاد من الأول قبل كل ملف.
 */
const PG_URL = String(process.env.DATABASE_URL || '').trim();
const pgEnabled = /^postgres(ql)?:\/\//i.test(PG_URL);

async function resetDatabase() {
  if (!pgEnabled) return false;
  const { Client } = require('pg');
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.end();
  return true;
}

/** فتح القاعدة اللي السيرفر شغال عليها، للقراءة في الاختبار (SQLite أو Postgres) */
function openDb(sqlitePath) {
  if (pgEnabled) return require('../src/db').db;
  const Database = require('better-sqlite3');
  return new Database(sqlitePath, { readonly: true });
}

module.exports = { pgEnabled, resetDatabase, openDb, PG_URL };
