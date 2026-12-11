'use strict';
/** أجزاء مشتركة بين قاعدة SQLite وقاعدة Postgres (زي إنشاء حساب المدير الأول). */
const crypto = require('crypto');
const config = require('./config');
const { hashPassword } = require('./auth');

function randomPassword() {
  return crypto.randomBytes(9).toString('base64url');
}

/** بينشئ حساب المدير الأول لو مفيش ولا مدير. بيرجّع بياناته لو أنشأه، أو null. */
function makeBootstrapAdmin(db) {
  return function bootstrapAdmin() {
    const admins = db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'admin'").get().n;
    if (admins > 0) return null;
    let password = config.adminPassword;
    const generated = !password;
    if (generated) password = randomPassword();
    db.prepare('INSERT INTO users (username, password, name, role, must_change_password) VALUES (?,?,?,?,0)')
      .run(config.adminUsername, hashPassword(password), 'مدير النظام', 'admin');
    db.prepare('INSERT INTO audit (actor, role, action, detail) VALUES (?,?,?,?)')
      .run('system', 'system', 'admin.bootstrap', config.adminUsername);
    return { username: config.adminUsername, password, generated };
  };
}

module.exports = { makeBootstrapAdmin, randomPassword };
