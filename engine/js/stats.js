#!/usr/bin/env node
// Sums engine/build/stats/<pid>_<thread>.json (RNB_ENGINE_STATS=1) for one pid (default: the newest): runs on the engine, fallbacks, shadow results.
'use strict';
const fs = require('fs'), path = require('path'), d = path.join(__dirname, '..', 'build', 'stats');
const files = fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => ({f, t: fs.statSync(path.join(d, f)).mtimeMs, pid: f.split('_')[0]}));
const pid = process.argv[2] || files.sort((a, b) => b.t - a.t)[0].pid, sum = {};
for (const x of files.filter(x => x.pid === pid)) { const s = JSON.parse(fs.readFileSync(path.join(d, x.f), 'utf8'));
  for (const [k, v] of Object.entries(s)) { if (typeof v === 'number') sum[k] = (sum[k] || 0) + v; else if (k === 'reasons') { sum.reasons = sum.reasons || {}; for (const [r, n] of Object.entries(v)) sum.reasons[r] = (sum.reasons[r] || 0) + n; } } }
console.log(`pid ${pid}: ` + JSON.stringify(sum));
