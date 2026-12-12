'use strict';
/**
 * توليد والتحقق من الكود المتجدد (Rotating token) وتذاكر التسجيل.
 *
 * الفكرة: كل ٣٠ ثانية يتغيّر "رقم النافذة" window = floor(now / WINDOW_MS).
 * الكود = sessionId + window + HMAC(سر الجلسة, sessionId:window)
 * أي لقطة شاشة أو رابط يُرسل لصديق يبقى صالحًا لنافذة واحدة بس (٣٠ ثانية)، ومع السماحية نافذتين.
 */
const crypto = require('crypto');

const WINDOW_MS = 30 * 1000;   // مدة صلاحية كل كود (الكود بيتغيّر كل ٣٠ ثانية)
const GRACE = 1;               // نسمح بالنافذة السابقة لتفاوت الشبكة/الساعة
const TICKET_MS = 150 * 1000;  // مدة إتمام التسجيل بعد فتح رابط الكود

function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(String(data)).digest('hex');
}

function currentWindow(now = Date.now()) {
  return Math.floor(now / WINDOW_MS);
}

function randomId(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function newSecret() {
  return crypto.randomBytes(32).toString('hex');
}

function signToken(session, win) {
  const mac = hmac(session.token_secret, `qr:${session.id}:${win}`).slice(0, 8);
  return `${session.id}.${win.toString(36)}.${mac}`;
}

function parseToken(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3) return null;
  const win = parseInt(parts[1], 36);
  if (!Number.isFinite(win) || win <= 0) return null;
  return { sessionId: parts[0], win, mac: parts[2] };
}

/**
 * يتحقق من الكود. getSession(id) ترجع صف الجلسة أو null.
 * يرجع { ok, reason, session, win }.
 */
function verifyToken(token, getSession, now = Date.now()) {
  const parsed = parseToken(token);
  if (!parsed) return { ok: false, reason: 'malformed' };
  const session = getSession(parsed.sessionId);
  if (!session) return { ok: false, reason: 'nosession' };
  if (session.status !== 'open') return { ok: false, reason: 'closed', session };
  const win = currentWindow(now);
  if (parsed.win > win) return { ok: false, reason: 'future', session };
  if (parsed.win < win - GRACE) return { ok: false, reason: 'expired', session };
  const expected = hmac(session.token_secret, `qr:${session.id}:${parsed.win}`).slice(0, 8);
  const a = Buffer.from(expected), b = Buffer.from(parsed.mac);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, reason: 'bad', session };
  return { ok: true, session, win: parsed.win };
}

/** الكود اليدوي المكوّن من ٦ أرقام — بديل لمن لا تعمل كاميرته */
function numericCode(session, win) {
  const hex = hmac(session.token_secret, `code:${session.id}:${win}`).slice(0, 10);
  return String(parseInt(hex, 16) % 1000000).padStart(6, '0');
}

/** تذكرة موقّعة تُصرف بعد مسح الكود، حتى لا ينتهي الوقت أثناء كتابة الرقم */
function issueTicket(secret, payload, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: now + TICKET_MS })).toString('base64url');
  return `${body}.${hmac(secret, 'ticket:' + body).slice(0, 16)}`;
}

function readTicket(secret, ticket, now = Date.now()) {
  const [body, mac] = String(ticket || '').split('.');
  if (!body || !mac) return null;
  const expected = hmac(secret, 'ticket:' + body).slice(0, 16);
  if (expected.length !== mac.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(mac))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!data || data.exp < now) return null;
    return data;
  } catch { return null; }
}

module.exports = {
  WINDOW_MS, GRACE, TICKET_MS, hmac, currentWindow, randomId, newSecret,
  signToken, parseToken, verifyToken, numericCode, issueTicket, readTicket
};
