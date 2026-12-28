#!/usr/bin/env node
// Checks engine/src/ai/fromBattle.cpp (the AI's decisions straight from an engine battle) against tool/sim/sim.js on random walks of real
// battles (engine/js/fixture.js: RNB_FIX_TRAINER / RNB_FIX_PARTY, or RNB_FIX_RANDOM=1 for random sets; engine/js/diff.js's perturbations).
// At every decision of the AI: (1) the views and the state object it is scored on, field by field, against the ones sim.js hands the JS AI
// (packed by aipack.js); (2) the whole distribution over its final choices against sim.js aiMoveChoice / aiSwitchChoice itself, run once per
// outcome of its draws as the line checker does (prove.js: exact odds, the lowest score per move at the hard-switch gate).
//   node engine/js/aibattle.js [--seeds 40] [--steps 40] [--seed0 1] [--js 1: compare distributions too (default)] [--jslimit 30000: the JS's outcome limit] [-v]
'use strict';
const path = require('path');
const F = require('./fixture'), C = require('./convert'), P = require('./aipack');
const ENG = path.join(__dirname, '..'), E = require(path.join(ENG, 'build', 'rnb_engine.node'));
E.load(path.join(ENG, 'data', 'dex.json')); E.aiLoad(path.join(ENG, 'data', 'aidex.json'));
const {S, R} = F, AI = require(F.ROOT + '/lib/ai');
{ const EX = require(F.ROOT + '/lib/aiexact'), ex0 = EX.explore, i = process.argv.indexOf('--jslimit'), lim = i < 0 ? 30000 : +process.argv[i + 1]; EX.explore = (r, t, l) => ex0(r, t, l, lim); }   // (a foe with a guaranteed crit: up to 2e6 outcomes, a minute each in JS)
const argOf = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : +process.argv[i + 1]; };
const VERB = process.argv.includes('-v'), JS = argOf('js', 1);
const mulberry = S.mulberry32, pickR = (a, r) => a[Math.floor(r() * a.length)];
const T = {battles: 0, moves: 0, sends: 0, viewsOk: 0, moveOk: 0, sendOk: 0, both: 0, hard: 0, bad: 0, packRefused: {}, refused: {}, skipped: {}}; let shown = 0;
const cnt = (o, k) => { o[k] = (o[k] || 0) + 1; };
const bad = (what, info) => { T.bad++; if (shown++ < 12) console.log('DIFFERENCE', what, info); };
const fixed = f => { const k = Math.random; Math.random = mulberry(12345); try { return f(); } finally { Math.random = k; } };
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const ivsOf = b => { const v = new Float64Array(72).fill(31); b.sides.forEach((s, i) => s.team.forEach((set, t) => STATS.forEach((k, j) => { v[(i * 6 + t) * 6 + j] = set.ivs && set.ivs[k] !== undefined ? set.ivs[k] : 31; }))); return v; };
// every outcome of run()'s choices (choose(weights) -> index), depth first: [[result, probability]]
let CHO = null;
function outcomes(run) {
  const out = [], stack = [[]];
  while (stack.length) { const pre = stack.pop(); let pos = 0, w = 1; const path0 = [];
    CHO = ws => { let k; if (pos < pre.length) k = pre[pos]; else { const o = []; ws.forEach((x, i) => { if (x > 0) o.push(i); }); k = o[0]; for (let i = o.length - 1; i >= 1; i--) stack.push([...path0, o[i]]); }
      pos++; path0.push(k); w *= ws[k]; return k; };
    out.push([run(), w]); if (out.length > 5000) throw new Error('too many outcomes'); }
  CHO = null; return out;
}
const keep = {scoreMoves: AI.scoreMoves, hardSwitchPossible: AI.hardSwitchPossible, perishSwitch: AI.perishSwitch, switchIn: AI.switchIn, probe: R.romAiProbe}; let CAP = null;
function hooks(on) {
  if (!on) { delete AI.scoreMovesLazy; delete AI.switchInLazy; AI.hardSwitchPossible = keep.hardSwitchPossible; AI.perishSwitch = keep.perishSwitch; R.romAiProbe = keep.probe; return; }
  AI.scoreMovesLazy = (ga, gp, st) => { if (!CAP) CAP = {ai: ga(), pl: gp(), st, bench: st.aiBench, r: null};
    if (!JS) return {probs: {[CAP.ai.moves[0].name]: 1}, detail: []};
    if (!CAP.r) CAP.r = fixed(() => keep.scoreMoves.call(AI, CAP.ai, CAP.pl, Object.assign({}, st, {trials: 2000, exact: true})));
    const ks = Object.keys(CAP.r.probs), k = ks[CHO(ks.map(x => CAP.r.probs[x]))];
    return {probs: {[k]: 1}, detail: CAP.r.detail.map(d => Object.assign({}, d, {scoreRange: [d.scoreRange[0], d.scoreRange[0]]}))}; };
  const pk = g => Object.assign({}, g, {pick() { const o = [], w = []; if (g.distNone > 0) { o.push(-1); w.push(g.distNone); } (g.dist || []).forEach((p, i) => { if (p > 0) { o.push(i); w.push(p); } }); return o.length > 1 ? o[CHO(w)] : o.length ? o[0] : -1; }});
  AI.hardSwitchPossible = (sc, a, b, p, f, o) => { const g = keep.hardSwitchPossible.call(AI, sc, a, b, p, f, Object.assign({}, o, {exact: true})); return g.possible && g.dist ? pk(g) : g; };
  AI.perishSwitch = (a, b, p, f, st) => { const g = keep.perishSwitch.call(AI, a, b, p, f, Object.assign({}, st, {exact: true})); return g.possible && g.dist ? pk(g) : g; };
}
const runMove = b => { const mem = {warnings: new Set(), notes: [], aiActs: {}}, rr = Math.random; Math.random = () => (global.__rnbPick ? 0.5 : JS ? (CHO([0.5, 0.5]) ? 0.75 : 0.25) : 0.9); try { return S.aiMoveChoice(b, mem); } finally { Math.random = rr; } };
const A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), St = new Float64Array(P.STATE_N), BN = new Float64Array(5 * P.VIEW_N), O = new Float64Array(32);
function moveDecision(b, tag) {
  T.moves++; const st0 = JSON.stringify(C.toState(b)), iv = ivsOf(b); CAP = null; hooks(true);
  let dist = null;
  try { if (JS) { let n = 0; dist = outcomes(() => { const c = runMove(b); if (!n++) R.romAiProbe = () => {}; return c; }); } else runMove(b); }   // (the probe changes the battle: once)
  catch (e) { if (!/more than \d+ outcomes|too many outcomes/.test(e.message)) throw e; cnt(T.skipped, 'too many outcomes in JS (views and state compared only)'); dist = null; }
  finally { hooks(false); }
  try { A.fill(0); B.fill(0); St.fill(0); BN.fill(0); P.packView(CAP.ai, A); P.packView(CAP.pl, B); P.packState(Object.assign({}, CAP.st, {exact: true}), St); CAP.bench.forEach((c, i) => P.packView(c, BN, i * P.VIEW_N)); }
  catch (e) { if (!(e instanceof P.Refuse)) throw e; cnt(T.packRefused, e.message); return; }
  const [df, why] = E.aiBattleMove(st0, iv, A, B, St, BN, CAP.bench.length, O);
  if (df) return bad('inputs ' + tag, df + ' (' + CAP.ai.name + ' vs ' + CAP.pl.name + ')'); T.viewsOk++;
  if (why) return cnt(T.refused, 'move: ' + why); if (!JS || !dist) return;
  const want = new Map(); let sum = 0; for (const [c, w] of dist) want.set(c, (want.get(c) || 0) + w);
  const got = new Map(); for (let k = 0; k < 4; k++) if (O[2 + k] > 0) got.set('move ' + (k + 1) + (O[1] ? ' mega' : ''), O[2 + k]);
  for (let t = 0; t < 6; t++) if (O[6 + t] > 0) got.set('switch ' + (b.p2.pokemon.findIndex(p => p.set === b.p2.team[t]) + 1), O[6 + t]);
  for (const v of got.values()) sum += v; let ok = Math.abs(sum - 1) < 1e-9; for (const k of new Set([...want.keys(), ...got.keys()])) if (Math.abs((want.get(k) || 0) - (got.get(k) || 0)) > 1e-12) ok = false;
  if (!ok) return bad('move ' + tag, CAP.ai.name + ' vs ' + CAP.pl.name + ' JS ' + JSON.stringify([...want]) + ' native ' + JSON.stringify([...got])); T.moveOk++; if ([...got.keys()].some(k => k[0] === 's')) T.hard++;
}
function sendDecision(b, foe, tag) {
  T.sends++; if (foe) T.both++; const st0 = JSON.stringify(C.toState(b)), iv = ivsOf(b); let cap = null;
  AI.switchInLazy = (names, pn, gc, gp, so) => { const c = gc(), p = gp(); cap = {c, p, so, r: fixed(() => keep.switchIn.call(AI, c, p, Object.assign({}, so, {trials: 2000, exact: true})))}; return cap.r; };
  global.__rnbPick = false; let cands; const rr = Math.random; Math.random = () => 0.5;
  try { cands = b.p2.pokemon.map((p, i) => ({p, i})).filter(x => x.p.hp > 0 && !x.p.isActive).sort((x, y) => b.p2.team.indexOf(x.p.set) - b.p2.team.indexOf(y.p.set)); S.aiSwitchChoice(b, foe || undefined); } finally { delete AI.switchInLazy; Math.random = rr; }
  const [, why] = E.aiBattleSend(st0, iv, foe ? C.ref(foe) : -1, BN, 0, B, A, A, O); if (why) return cnt(T.refused, 'send: ' + why);
  const want = new Float64Array(6); (cands.length === 1 ? [1] : cap.r.probsByIndex).forEach((p, i) => { want[b.p2.team.indexOf(cands[i].p.set)] = p; });
  for (let t = 0; t < 6; t++) if (!Object.is(want[t], O[t])) return bad('send ' + tag, cap.c.map(x => x.name).join('/') + ' vs ' + cap.p.name + ' JS ' + JSON.stringify([...want]) + ' native ' + JSON.stringify([...O.slice(0, 6)])); T.sendOk++;
}
function perturb(b, r) {   // diff.js perturb, and state the AI reads that random play reaches rarely
  for (const side of b.sides) for (const p of side.pokemon) { if (p.fainted || !p.hp) continue;
    if (r() < 0.25) p.hp = 1 + Math.floor(r() * p.maxhp);
    if (!p.status && r() < 0.08) { const st = pickR(['slp', 'par', 'psn', 'frz', 'tox', 'brn'], r); p.status = st; p.statusState = b.initEffectState({id: st, target: p}); p.statusState.source = p; if (st === 'slp') p.statusState.startTime = p.statusState.time = 1 + Math.floor(r() * 3); if (st === 'tox') p.statusState.stage = Math.floor(r() * 4); }
    if (p.isActive && r() < 0.15) { const k = pickR(['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'], r); p.boosts[k] = Math.max(-6, Math.min(6, p.boosts[k] + pickR([-2, -1, 1, 2], r))); }
    if (p.item && r() < 0.05) { p.lastItem = p.item; p.item = ''; p.itemState = b.initEffectState({id: '', target: p}); }
    if (r() < 0.08) for (const ms of p.moveSlots) if (r() < 0.5) ms.pp = Math.floor(r() * 3);
    if (p.isActive && side.n === 1 && r() < 0.06) for (const ms of p.moveSlots) ms.pp = 0; }
  b.makeRequest(b.requestState);
}
const PROG = process.argv.includes('--progress'); const seeds = argOf('seeds', 40), steps = argOf('steps', 40), s0 = argOf('seed0', 1); const t0 = Date.now();
for (let s = s0; s < s0 + seeds; s++) {
  const r = mulberry(s * 7919 + 3); let b; try { b = F.makeBattle([s, 7, 13, 101]); } catch (e) { cnt(T.skipped, 'battle: ' + e.message.slice(0, 60)); continue; } T.battles++; if (PROG) console.error('seed', s, ((Date.now() - t0) / 1000).toFixed(0) + ' s');
  for (let k = 0; k < steps && !b.ended; k++) {
    const p = C.problems(b, E); const tag = 'seed ' + s + ' step ' + k;
    const q1 = b.p1.activeRequest, q2 = b.p2.activeRequest;
    try {
      if (!p.length) {
        if (b.requestState === 'move' && q2 && q2.active) moveDecision(b, tag);
        else if (q2 && q2.forceSwitch) sendDecision(b, q1 && q1.forceSwitch ? pickR(b.p1.pokemon.filter(m => m.hp > 0 && !m.isActive), r) || null : null, tag);
      } else cnt(T.skipped, p[0]);
    } catch (e) { if (/more than \d+ outcomes|too many outcomes/.test(e.message)) cnt(T.skipped, 'too many outcomes in JS'); else bad('error ' + tag, VERB ? e.stack : e.message); }
    for (let i = 0; i < 2; i++) { const side = b.sides[i], q = side.activeRequest; if (!q || q.wait) continue;
      const sw = side.pokemon.map((m, j) => [m, j]).filter(([m]) => m.hp > 0 && !m.isActive).map(([, j]) => 'switch ' + (j + 1));
      if (q.forceSwitch) { side.battle.choose(side.id, sw.length ? pickR(sw, r) : 'default'); continue; }
      const a = q.active[0], mv = a.moves.map((m, j) => [m, j]).filter(([m]) => !m.disabled).map(([, j]) => 'move ' + (j + 1) + (a.canMegaEvo && r() < 0.5 ? ' mega' : ''));
      const c = !a.trapped && sw.length && (r() < 0.12 || !mv.length) ? pickR(sw, r) : mv.length ? pickR(mv, r) : 'default'; if (!b.choose(side.id, c)) b.choose(side.id, 'default'); if (b.ended) break; }
    if (!b.ended && r() < 0.5) perturb(b, r);
  }
}
const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => v + ' ' + k).join('; ') || '-';
console.log(`${T.battles} battles, ${((Date.now() - t0) / 1000).toFixed(0)} s: ${T.moves} move decisions (${T.viewsOk} with the same views and state, ${T.moveOk} the same distribution, ${T.hard} of them with a hard switch), ${T.sends} send-ins (${T.sendOk} the same, ${T.both} with your new mon); DIFFERENCES ${T.bad}`);
console.log('  pack refused:', top(T.packRefused)); console.log('  native refused:', top(T.refused)); console.log('  not asked:', top(T.skipped));
process.exit(T.bad ? 1 : 0);
