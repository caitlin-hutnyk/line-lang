#!/usr/bin/env node
// snap.js restoreFast check: for each snapshot file given, the template copy must equal a fresh restore() object by object (same classes,
// same own keys in the same order, same values, the same objects shared with the dex, the same sharing inside), serialize to the same
// string, and still equal a fresh restore after the template has been copied many times; both copy() and copyShaped().
// usage: tools/node/bin/node tool/checker/snap_test2.js <snapshot.json>...   (prove.js writes them with SNAPDUMP=<dir>)
'use strict';
const fs = require('fs'), SN = require('./snap');
const {BasicEffect} = require('../node_modules/@pkmn/sim/build/cjs/sim/dex-data');
let bad = 0, n = 0;
function cmp(a, b, path, pair, setsA) {   // a: restore(), b: copy
  if (a === b) { if (a && typeof a === 'object' && !(a instanceof BasicEffect && !Object.prototype.hasOwnProperty.call(a, 'hit')) && a.constructor && !['ModdedDex', 'RuleTable', 'TypeInfo'].includes(a.constructor.name)) return 'same object in both (should be a copy) at ' + path; return null; }
  if (typeof a !== typeof b) return `type ${typeof a} vs ${typeof b} at ${path}`;
  if (typeof a === 'function') return a.toString() === b.toString() ? null : 'function differs at ' + path;
  if (a === null || b === null || typeof a !== 'object') return Object.is(a, b) ? null : `${JSON.stringify(a)} vs ${JSON.stringify(b)} at ${path}`;
  if (pair.has(a)) return pair.get(a) === b ? null : 'sharing differs at ' + path; pair.set(a, b);
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return 'prototype differs at ' + path;
  if (setsA.has(a)) return JSON.stringify(a) === JSON.stringify(b) ? null : 'team set differs at ' + path;   // a fresh parse vs the template's parse: equal values
  const ka = Object.getOwnPropertyNames(a), kb = Object.getOwnPropertyNames(b);
  if (ka.join() !== kb.join()) return `keys differ at ${path}: ${ka.filter(k => !kb.includes(k))} / ${kb.filter(k => !ka.includes(k))} / order`;
  for (const k of ka) { const da = Object.getOwnPropertyDescriptor(a, k), db = Object.getOwnPropertyDescriptor(b, k);
    if (da.enumerable !== db.enumerable || da.writable !== db.writable || da.configurable !== db.configurable) return 'descriptor differs at ' + path + '.' + k;
    if (Array.isArray(a) && k === 'length') continue; const e = cmp(da.value, db.value, path + '.' + k, pair, setsA); if (e) return e; }
  if (a instanceof Set || a instanceof Map) { const va = [...a.entries()], vb = [...b.entries()]; if (va.length !== vb.length) return 'size differs at ' + path;
    for (let i = 0; i < va.length; i++) { const e = cmp(va[i][0], vb[i][0], path + '<k' + i + '>', pair, setsA) || cmp(va[i][1], vb[i][1], path + '<' + i + '>', pair, setsA); if (e) return e; } }
  return null; }
for (const f of process.argv.slice(2)) { const s = fs.readFileSync(f, 'utf8'); n++;
  const t = SN.template(s); if (t.why) { console.log(`${f}: not copied (${t.why})`); continue; }
  for (let rep = 0; rep < 4; rep++) { const a = SN.restore(s), b = rep % 2 ? SN.copyShaped(t) : SN.copy(t), setsA = new Set(a.sides.flatMap(x => x.pokemon.map(p => p.set)));
    const e = cmp(a, b, 'battle', new Map(), setsA) || (SN.snapshot(a) === SN.snapshot(b) ? null : 'snapshot strings differ');
    const ca = a.sides.flatMap(x => x.pokemon.map(p => JSON.stringify([p.getHealth(), p.getFullDetails()]))).join(), cb = b.sides.flatMap(x => x.pokemon.map(p => JSON.stringify([p.getHealth(), p.getFullDetails()]))).join();
    const e2 = e || (ca === cb ? null : 'getHealth/getFullDetails differ');
    // the copy's closures must read the copy, not the template
    const e3 = e2 || (() => { const p = b.p1.pokemon[0], h = p.hp; p.hp = Math.max(1, h - 1); const r = p.getHealth().secret.startsWith(p.hp + '/') ? null : 'getHealth reads another Pokemon'; p.hp = h; return r; })();
    if (e3) { bad++; console.log(`${f}: ${rep % 2 ? 'copyShaped' : 'copy'}: ${e3}`); break; }
    for (let k = 0; k < 50; k++) SN.restoreFast(s); } }
console.log(bad ? `${bad} of ${n} FAILED` : `all ${n} snapshots: copy == restore`); process.exit(bad ? 1 : 0);
