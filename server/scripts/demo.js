#!/usr/bin/env node
'use strict';
/** بيانات تجريبية من سطر الأوامر: node scripts/demo.js seed | purge | counts */
const seed = require('../src/demo-seed');
const cmd = process.argv[2] || 'counts';
if (cmd === 'seed') console.log(JSON.stringify(seed.seed(), null, 1));
else if (cmd === 'purge') console.log(JSON.stringify(seed.purge({ username: 'cli', role: 'system' }), null, 1));
else console.log(JSON.stringify(seed.counts(), null, 1));
