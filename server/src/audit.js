'use strict';
/**
 * سجل التدقيق. كل صف لازم يقول مين عمل الحاجة (actor) ودوره (role).
 * الفاعل ممكن يكون كائن الموظف من req.user، أو نص (زي رقم طالب)، أو 'system'.
 */
function normalize(actor) {
  if (actor && typeof actor === 'object') {
    const username = actor.username || actor.id;
    return { username: username == null || username === '' ? 'system' : String(username), role: actor.role || null };
  }
  return { username: actor == null || actor === '' ? 'system' : String(actor), role: null };
}

function log(db, actor, action, detail) {
  const { username, role } = normalize(actor);
  db.prepare('INSERT INTO audit (at, actor, role, action, detail) VALUES (?,?,?,?,?)')
    .run(new Date().toISOString(), username, role, String(action), detail == null ? null : String(detail));
}

module.exports = { log, normalize };
