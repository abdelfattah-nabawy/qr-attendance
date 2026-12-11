'use strict';
/**
 * اختيار قاعدة البيانات:
 *   - DATABASE_URL موجود  → Postgres (الإنتاج: Neon / Supabase / أي Postgres)
 *   - مش موجود            → SQLite محلي (التطوير والاختبارات)
 * الواجهة واحدة في الحالتين: db.prepare(...).get/all/run، db.transaction، db.exec.
 */
const config = require('./config');

const impl = config.databaseUrl ? require('./db-pg') : require('./db-sqlite');

module.exports = impl;
