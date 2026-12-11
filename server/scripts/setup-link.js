#!/usr/bin/env node
'use strict';
/**
 * توليد رابط إعداد كلمة مرور لحساب واحد.
 *   node scripts/setup-link.js <username|--student=ACADEMIC> [--hours=24] [--base=https://host]
 * الرابط بيطلع مرة واحدة على الشاشة، والتوكن نفسه مش بيتخزن.
 */
const SETUP = require('../src/setup-links');

const args = process.argv.slice(2);
const opts = { hours: 24, base: null, student: null, username: null };
args.forEach((a) => {
  if (a.startsWith('--student=')) opts.student = a.slice(10);
  else if (a.startsWith('--hours=')) opts.hours = Number(a.slice(8));
  else if (a.startsWith('--base=')) opts.base = a.slice(7);
  else if (!a.startsWith('--')) opts.username = a;
});

const out = SETUP.create({
  username: opts.username,
  studentId: opts.student,
  hours: opts.hours,
  base: opts.base || process.env.PUBLIC_URL || ''
}, { username: 'cli', role: 'system' });

if (!out.ok) {
  console.error('خطأ: ' + out.error);
  process.exit(1);
}
console.log('الحساب: ' + out.label);
console.log('ينتهي: ' + out.expiresAt);
console.log(out.url);
