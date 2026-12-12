#!/usr/bin/env node
// Turns per second: the JS simulator path the checker runs per sim turn (tool/checker/snap.js restore + choose, R&B hooks re-installed per battle)
// vs the C++ engine (struct-copy restore + choose), on IDENTICAL work: the same states, choices and dice, collected from random walks of the Brawly fixture.
// usage: tools/node/bin/node engine/js/bench.js [--steps 2000] [--reps 3] [--engine-iters 200]
'use strict';
const path = require('path');
const F = require('./fixture');
const C = require('./convert');
const ENG = require(path.join(__dirname, '..', 'build', 'rnb_engine.node'));
ENG.load(path.join(__dirname, '..', 'data', 'dex.json'));
const SN = require(F.ROOT + '/checker/snap');
const {PRNG} = require(F.ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/prng');
const {Battle} = F;
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const NSTEPS = +arg('steps', 2000), REPS = +arg('reps', 3), EITERS = +arg('engine-iters', 200);
// replay PRNG: recorded dice in order (the checker's tape); recording mode draws random values (prove.js semantics) for the workload
let MODE = null, TAPE = null, POS = 0, RNG = null, REC = null, BAT = null, ROLLING = false;
const mulberry = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pr0 = PRNG.prototype.random, rc0 = PRNG.prototype.randomChance;
const rz = Battle.prototype.randomizer; Battle.prototype.randomizer = function (b) { ROLLING = true; try { return rz.call(this, b); } finally { ROLLING = false; } };
function take(n, w0, kind) { if (MODE === 'play') return TAPE[POS++] || 0; const v = (kind === 'roll' || kind === 'die' || n > 2) ? Math.floor(RNG() * n) : (RNG() < 0.5 ? 0 : 1); REC.push(v); return v; }
PRNG.prototype.random = function (from, to) {
  if (!MODE) return pr0.call(this, from, to);
  from = Math.floor(from); if (to) to = Math.floor(to);
  if (ROLLING && from === 16 && !to) { ROLLING = false; return take(16, null, 'roll'); }
  const m = BAT && BAT.activeMove;
  if (!to && from === 100 && BAT && BAT.effect && BAT.effect.id === 'effectspore') return [0, 11, 21, 50][take(4, 0.11, 'sec')];
  if (!to && from === 100) { const ch = new Set(); if (m) { for (const s of m.secondaries || []) if (s.chance !== undefined) ch.add(s.chance); if (m.self && m.self.chance !== undefined) ch.add(m.self.chance); }
    const cs = [...ch].filter(c => c > 0 && c < 100); if (!cs.length) return 0; return take(2, cs[0] / 100, 'sec') ? 99 : 0; }
  const n = to ? to - from : from; return (to ? from : 0) + take(n, null, 'die');
};
// a sample with repeated items: one die per distinct item (prove.js PRNG.prototype.sample; moves.cpp hit count, a = -2)
const sm0 = PRNG.prototype.sample; PRNG.prototype.sample = function (items) { if (!MODE || !items.length || items.some(x => x === null || typeof x === 'object')) return sm0.call(this, items); const vals = [...new Set(items)]; if (vals.length === items.length) return sm0.call(this, items); return vals[take(vals.length, null, 'die')]; };
PRNG.prototype.randomChance = function (num, den) { if (!MODE) return rc0.call(this, num, den); if (num <= 0) return false; if (num >= den) return true; return take(2, num / den, 'chance') === 0; };
// ---- workload
function legal(b, s, r) {
  const side = b.sides[s], req = side.activeRequest; if (!req || req.wait) return null;
  const sw = []; for (let i = 1; i < side.pokemon.length; i++) if (!side.pokemon[i].fainted) sw.push('switch ' + (i + 1));
  if (req.forceSwitch) return sw[Math.floor(r() * sw.length)];
  const mv = []; req.active[0].moves.forEach((m, i) => { if (!m.disabled && m.id !== 'struggle') mv.push('move ' + (i + 1)); });
  if (!mv.length) return null;
  if (sw.length && !req.active[0].trapped && r() < 0.15) return sw[Math.floor(r() * sw.length)];
  return mv[Math.floor(r() * mv.length)];
}
const work = []; let seed = 1;
const tc0 = Date.now();
while (work.length < NSTEPS) {
  const r = mulberry(seed * 31 + 7); const b = F.makeBattle([seed++, 7, 13, 101]);
  for (let step = 0; step < 80 && !b.ended && work.length < NSTEPS; step++) {
    const choices = []; for (let s = 0; s < 2; s++) { const c = legal(b, s, r); if (c) choices.push([s, c]); }
    if (!choices.length) break;
    const snap = SN.snapshot(b), st = JSON.stringify(C.toState(b));
    MODE = 'rec'; REC = []; RNG = mulberry(seed * 1000 + step); BAT = b; let ok = true;
    try { for (const [s, c] of choices) if (!b.choose(b.sides[s].id, c)) { ok = false; break; } } catch (e) { ok = false; }
    MODE = null; if (!ok) break;
    work.push({snap: JSON.parse(snap), st, choices, tape: REC.slice(), full: choices.length === 2});
  }
}
if (process.argv.includes('--dump')) require('fs').writeFileSync(path.join(__dirname, '..', 'build', 'workload.json'), JSON.stringify(work.map(w => ({st: JSON.parse(w.st), choices: w.choices, tape: w.tape}))));
console.log(`workload: ${work.length} steps (${work.filter(w => w.full).length} full turns, ${work.filter(w => !w.full).length} single-side switch requests), from ${seed - 1} walks, collected in ${((Date.now() - tc0) / 1000).toFixed(1)} s`);
// ---- JS: the checker's per-run restore (snap.js) + choose
function jsPass() {
  const t0 = process.hrtime.bigint(); let used = 0;
  for (const w of work) {
    const b = SN.restore(Object.assign({}, w.snap, {log: w.snap.log.slice()}));
    MODE = 'play'; TAPE = w.tape; POS = 0; BAT = b;
    try { for (const [s, c] of w.choices) b.choose(b.sides[s].id, c); } catch (e) {}
    MODE = null; used += POS;
  }
  return Number(process.hrtime.bigint() - t0) / 1e6;
}
// JS without the restore (battle object reused is impossible: a turn mutates it) -> restore cost measured alone
function jsRestoreOnly() { const t0 = process.hrtime.bigint(); for (const w of work) SN.restore(Object.assign({}, w.snap, {log: w.snap.log.slice()})); return Number(process.hrtime.bigint() - t0) / 1e6; }
const js = []; for (let k = 0; k < REPS; k++) js.push(jsPass());
const jsr = []; for (let k = 0; k < REPS; k++) jsr.push(jsRestoreOnly());
// ---- engine: native loop per step (restore = struct copy)
let enNs = 0, enOk = 0, stateBytes = 0;
for (const w of work) { const r = JSON.parse(ENG.bench(w.st, JSON.stringify(w.choices), JSON.stringify(w.tape), EITERS)); enNs += r.perRunNs; enOk += r.ok === r.iterations ? 1 : 0; stateBytes = r.stateBytes; }
// ---- engine through N-API with registered snapshots (the integration shape: a call carries choices + an Int16Array tape)
const ids = work.map(w => ENG.reg(w.st)), tapes = work.map(w => Int16Array.from(w.tape)), flat = work.map(w => w.choices.flat());
const api = []; for (let k = 0; k < REPS; k++) { const t0 = process.hrtime.bigint(); for (let i = 0; i < work.length; i++) ENG.runReg(ids[i], flat[i], tapes[i]); api.push(Number(process.hrtime.bigint() - t0) / 1e6); }
const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
const jsMs = med(js), jsrMs = med(jsr), apiMs = med(api), enMs = enNs / 1e6;
const per = ms => (ms * 1000 / work.length).toFixed(1) + ' us';
console.log(`JS sim   (snap.js restore + choose, R&B hooks re-installed): ${jsMs.toFixed(0)} ms = ${per(jsMs)} per step (restore alone ${per(jsrMs)})`);
console.log(`engine   (native loop, struct-copy restore + choose):         ${enMs.toFixed(1)} ms = ${per(enMs)} per step   [${enOk}/${work.length} steps clean, state ${stateBytes} B]`);
console.log(`engine   (N-API call per step, registered snapshot):          ${apiMs.toFixed(1)} ms = ${per(apiMs)} per step`);
console.log(`speedup: ${(jsMs / enMs).toFixed(0)}x native, ${(jsMs / apiMs).toFixed(0)}x through N-API; steps/s: JS ${(work.length / jsMs * 1000).toFixed(0)}, engine ${(work.length / enMs * 1000).toFixed(0)} native, ${(work.length / apiMs * 1000).toFixed(0)} via N-API`);
