'use strict';
/**
 * التوقيت المحلي للكلية (config.tz، افتراضيًا أفريقيا/القاهرة) — مش توقيت السيرفر.
 *
 * كل حاجة بتتعلّق بـ«النهاردة» أو «الساعة كام» في التطبيق (الجدول، النسخ الاحتياطي،
 * الملخص الأسبوعي) بتقرأ من هنا، عشان تتوافق مع ساعة الكلية مهما كان مكان الاستضافة.
 */
const config = require('./config');

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: config.tz, hour12: false, weekday: 'short',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
});

/** { weekday: 0..6 (الأحد=0), minutes, hour, minute, date: 'YYYY-MM-DD' } بتوقيت الكلية */
function localNow(date = new Date()) {
  const parts = {};
  fmt.formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
  const hour = Number(parts.hour) % 24;
  return {
    weekday: WEEKDAY_INDEX[parts.weekday] != null ? WEEKDAY_INDEX[parts.weekday] : 0,
    minutes: hour * 60 + Number(parts.minute),
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute: Number(parts.minute)
  };
}

/** تاريخ محلي 'YYYY-MM-DD' من كائن تاريخ */
const localDate = (date = new Date()) => localNow(date).date;

/**
 * بداية الأسبوع (السبت، زي أسبوع الكلية) لتاريخ محلي.
 * بيرجّع { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } (السبت → الجمعة).
 */
function weekStart(dateStr, weekday) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const back = (weekday + 1) % 7; // الأحد(0) → 1، السبت(6) → 0
  const start = new Date(Date.UTC(y, m - 1, d) - back * 864e5);
  const end = new Date(start.getTime() + 6 * 864e5);
  const iso = (dt) => dt.toISOString().slice(0, 10);
  return { start: iso(start), end: iso(end) };
}

/** الأسبوع اللي التاريخ المحلي ده واقع فيه */
function weekOf(date = new Date()) {
  const local = localNow(date);
  return { ...weekStart(local.date, local.weekday), key: weekStart(local.date, local.weekday).start, weekday: local.weekday, date: local.date };
}

module.exports = { localNow, localDate, weekStart, weekOf, DAY_NAMES, WEEKDAY_INDEX };
