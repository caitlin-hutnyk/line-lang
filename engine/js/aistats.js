// Sums the native AI's per-thread counters (engine/js/ainative.js, RNB_ENGINE_STATS=1): node engine/js/aistats.js [dir]
'use strict';
const fs = require('fs'), path = require('path');
const d = process.argv[2] || path.join(__dirname, '..', 'build', 'stats'), S = {asked: 0, native: 0, refused: 0, verified: 0, packNs: 0, nativeNs: 0, reasons: {}, threads: 0};
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const s = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); S.threads++;
  for (const k of ['asked', 'native', 'refused', 'verified', 'packNs', 'nativeNs']) S[k] += s[k] || 0; for (const [k, v] of Object.entries(s.reasons || {})) S.reasons[k] = (S.reasons[k] || 0) + v; }
console.log(`native AI: asked ${S.asked}, native ${S.native} (${(100 * S.native / Math.max(1, S.asked)).toFixed(1)}%), refused ${S.refused}, verified ${S.verified}, ${S.threads} threads; pack ${(S.packNs / 1e6).toFixed(0)} ms (${(S.packNs / 1e3 / Math.max(1, S.asked)).toFixed(1)} us each), native ${(S.nativeNs / 1e6).toFixed(0)} ms (${(S.nativeNs / 1e3 / Math.max(1, S.asked)).toFixed(1)} us each)`);
for (const [k, v] of Object.entries(S.reasons).sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(String(v).padStart(8), k);
// the switch-in AI (STAT.sw)
const W = {asked: 0, native: 0, refused: 0, verified: 0, packNs: 0, nativeNs: 0, reasons: {}};
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const s = (JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')).sw) || {};
  for (const k of ['asked', 'native', 'refused', 'verified', 'packNs', 'nativeNs']) W[k] += s[k] || 0; for (const [k, v] of Object.entries(s.reasons || {})) W.reasons[k] = (W.reasons[k] || 0) + v; }
console.log(`native switch-in AI: asked ${W.asked}, native ${W.native} (${(100 * W.native / Math.max(1, W.asked)).toFixed(1)}%), refused ${W.refused}, verified ${W.verified}; pack ${(W.packNs / 1e3 / Math.max(1, W.asked)).toFixed(1)} us each, native ${(W.nativeNs / 1e3 / Math.max(1, W.asked)).toFixed(1)} us each`);
for (const [k, v] of Object.entries(W.reasons).sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(String(v).padStart(8), k);
// the doubles scoring (STAT.dbl)
const Q = {asked: 0, native: 0, refused: 0, verified: 0, packNs: 0, nativeNs: 0, boxHit: 0, jsN: 0, reasons: {}};
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const s = (JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')).dbl) || {}; for (const k of Object.keys(Q)) if (k !== 'reasons') Q[k] += s[k] || 0; for (const [k, v] of Object.entries(s.reasons || {})) Q.reasons[k] = (Q.reasons[k] || 0) + v; }
if (Q.asked) console.log(`native doubles AI: asked ${Q.asked}, native ${Q.native} (${(100 * Q.native / Q.asked).toFixed(1)}%), refused ${Q.refused}, verified ${Q.verified}, box reuse ${Q.boxHit}, JS computes ${Q.jsN}; pack ${(Q.packNs / 1e3 / Q.asked).toFixed(1)} us each, native ${(Q.nativeNs / 1e3 / Q.asked).toFixed(1)} us each`);
for (const [k, v] of Object.entries(Q.reasons).sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(String(v).padStart(8), k);
// the fast pack (engine/js/aifast.js: views packed from the battle's mons)
const FP = {fast: 0, real: 0, tplNew: 0, tplNone: 0, tplBad: 0, checked: 0}; const offs = new Set();
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); if (j.fastOff) offs.add(j.fastOff); for (const k of Object.keys(FP)) FP[k] += (j.fast && j.fast[k]) || 0; }
console.log(`fast pack: ${FP.fast} views packed from the mons, ${FP.real} built (templates: ${FP.tplNew} made, ${FP.tplNone} not possible, ${FP.tplBad} failed their check; ${FP.checked} checked against the real view)${offs.size ? '; OFF: ' + [...offs].join('; ') : ''}`);
// the HP boxes (ainative.js): the native store's reuses, the turn-start reuse
const BX = {boxHit: 0, boxVerified: 0, turnAsked: 0, turnHit: 0, turnPut: 0, turnVerified: 0, sBoxHit: 0, sBoxVerified: 0};
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
  for (const k of ['boxHit', 'boxVerified', 'turnAsked', 'turnHit', 'turnPut', 'turnVerified']) BX[k] += j[k] || 0; BX.sBoxHit += (j.sw && j.sw.boxHit) || 0; BX.sBoxVerified += (j.sw && j.sw.boxVerified) || 0; }
console.log(`HP boxes: turn-start reuse ${BX.turnHit} of ${BX.turnAsked} asked (${BX.turnPut} kept, ${BX.turnVerified} verified); native store reuse: scoring ${BX.boxHit} (${BX.boxVerified} verified), switch-ins ${BX.sBoxHit} (${BX.sBoxVerified} verified)`);
// the JS AI's computes where the native AI said no (ainative.js js(): STAT.jsN / jsNs)
const JF = {m: 0, mNs: 0, s: 0, sNs: 0, nat: 0, natNs: 0, snat: 0, snatNs: 0};
for (const f of fs.readdirSync(d).filter(x => /^ai_.*\.json$/.test(x))) { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
  JF.m += j.jsN || 0; JF.mNs += j.jsNs || 0; JF.s += (j.sw && j.sw.jsN) || 0; JF.sNs += (j.sw && j.sw.jsNs) || 0; JF.natNs += (j.packNs || 0) + (j.nativeNs || 0); JF.snatNs += ((j.sw && j.sw.packNs) || 0) + ((j.sw && j.sw.nativeNs) || 0); }
console.log(`JS fallback: move scoring ${JF.m} computes = ${(JF.mNs / 1e9).toFixed(2)} CPU-s (${(JF.mNs / 1e3 / Math.max(1, JF.m)).toFixed(0)} us each), switch-ins ${JF.s} = ${(JF.sNs / 1e9).toFixed(2)} CPU-s; native path (pack + native) ${(JF.natNs / 1e9).toFixed(2)} + ${(JF.snatNs / 1e9).toFixed(2)} CPU-s`);
