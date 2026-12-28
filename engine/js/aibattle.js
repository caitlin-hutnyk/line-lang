#!/usr/bin/env node
// Checks engine/src/ai/fromBattle.cpp (the AI's decisions straight from an engine battle) against tool/sim/sim.js on random walks of real
// battles (engine/js/fixture.js: RNB_FIX_TRAINER / RNB_FIX_PARTY, or RNB_FIX_RANDOM=1 for random sets; engine/js/diff.js's perturbations).
// At every decision of the AI: (1) the views and the state object it is scored on, field by field, against the ones sim.js hands the JS AI
// (packed by aipack.js); (2) the whole distribution over its final choices against sim.js aiMoveChoice / aiSwitchChoice itself, run once per
// outcome of its draws as the line checker does (prove.js: exact odds, the lowest score per move at the hard-switch gate).
// Doubles fixtures (RNB_FIX_DOUBLES=1, RNB_FIX_SPLIT=1 two trainers, RNB_FIX_TAG=1|score an NPC partner): sim2.js aiMoveChoices' joint choice of both
// slots against aiSlotDecision(slot 1) x aiSlotDecision(slot 2 | slot 1's pick), aiSwitchChoices, and the partner's choices.
//   node engine/js/aibattle.js [--seeds 40] [--steps 40] [--seed0 1] [--js 1: compare distributions too (default)] [--jslimit 30000: the JS's outcome limit] [--box 1: doubles, that many other HPs inside each answer's box] [--any: doubles, also positions with effects the engine cannot play on] [-v]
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
// ---------------------------------------------------------------- doubles
const ANY = process.argv.includes('--any');
const S2 = F.DBL ? require(F.ROOT + '/sim/sim2') : null, TAGFIX = !!process.env.RNB_FIX_TAG;
const V4 = new Float64Array(4 * P.VIEW_N), S3 = new Float64Array(3 * P.STATE_N), D1 = new Float64Array(P.DBL_N), O2 = new Float64Array(128), PV = new Float64Array(2), PEND = new Float64Array(2);
const up = p => !!(p && !p.fainted && p.hp > 0);
const state2 = b => { const st = C.toState(b); if (TAGFIX) { st.sides[0].split = true; st.sides[0].mons.forEach((m, i) => { m.slotOwn = b.p1.team[i].npcPartner ? 1 : 0; }); } 
  if (ANY) b.sides.forEach((side, s) => { const q = side.activeRequest; if (q && q.active) st.sides[s].reqs = side.active.map((p, i) => { const a = q.active[i]; if (!up(p) || !a) return null; const lk = a.moves.length === 1 && a.moves[0].pp === undefined, st1 = lk && a.moves[0].id === 'struggle';   // (a lock the engine has no rule for)
    return {locked: lk && !st1, lockedMove: lk && !st1 ? MVID.get(a.moves[0].id || P.toID(a.moves[0].move)) || 0 : 0, slots: lk ? (st1 ? [] : [p.moveSlots.findIndex(m => m.id === a.moves[0].id)]) : p.moveSlots.map((m, k) => k), trapped: !!a.trapped, canMega: !!a.canMegaEvo}; }); });
  return JSON.stringify(st); };
// every HP moved inside the box the answer came with (own HP range 1..max): the answer must stay the same bit by bit
const BOX = argOf('box', 0), rb = mulberry(99), OB = new Float64Array(128); T.box = 0;
const moved = (st0, refs, lo) => { const st = JSON.parse(st0); refs.forEach((r, k) => { if (r < 0) return; const m = st.sides[r < 6 ? 0 : 1].mons[r % 6]; if (!(m.hp > 0)) return; const a = Math.max(1, lo[2 * k]), z = Math.min(m.maxhp, lo[2 * k + 1]);
  if (!(a <= m.hp && m.hp <= z)) throw new Error('the box ' + k + ' [' + a + ', ' + z + '] does not hold the HP ' + m.hp); const x = rb(); m.hp = x < 0.25 ? a : x < 0.5 ? z : a + Math.floor(rb() * (z - a + 1)); }); return JSON.stringify(st); };
// a JS decision with exact odds: every scoreMovesDoubles call's inputs (once per slot and partner move), its picks as choices
let CALLS = null; const SC2 = AI.scoreMovesDoubles, SW2 = AI.switchIn;
function hooks2(on) { if (!on) { hooks(false); AI.scoreMovesDoubles = SC2; AI.switchIn = SW2; AI.perishSwitch = keep.perishSwitch; R.romAiProbe = keep.probe; return; }
  hooks(true); delete AI.scoreMovesLazy;
  AI.scoreMovesDoubles = (ai, partner, targets, st) => { const d = st.dbl, key = d.battlers ? 'tag' : d.aiSlot + '|' + (d.aiSlot ? d.partnerMove : ''); let c = CALLS.get(key);
    if (!c) { c = {ai, partner, targets, st: Object.assign({}, st, {exact: true}), n: 0}; CALLS.set(key, c); c.r = fixed(() => SC2.call(AI, ai, partner, targets, c.st)); }
    const ks = Object.keys(c.r.probs).filter(k => c.r.probs[k] > 0); if (!ks.length) return {pick: c.r.pick, probs: c.r.probs, detail: c.r.detail};
    const k = ks[CHO(ks.map(x => c.r.probs[x]))]; return {pick: c.r.pickMap.get(k), probs: c.r.probs, detail: c.r.detail}; };
  AI.switchIn = (cs, pl, o) => { const r = fixed(() => SW2.call(AI, cs, pl, Object.assign({}, o, {trials: 2000, exact: true}))); return Object.assign({}, r, {probsByIndex: r.probsByIndex.map(x => x)}); };
}
const same2 = (a, b) => { for (const k of new Set([...a.keys(), ...b.keys()])) if (Math.abs((a.get(k) || 0) - (b.get(k) || 0)) > 1e-12) return false; return true; };
const picksOf = b => { const o = []; for (let i = 0; i < O2[0]; i++) { const q = O2.slice(4 + 6 * i, 10 + 6 * i), pos = t => b.p2.pokemon.findIndex(p => p.set === b.p2.team[t]) + 1;
  o.push({c: q[0] === 0 ? 'pass' : q[0] === 2 ? 'switch ' + pos(q[3]) : `move ${q[1] + 1}${q[2] ? ' ' + q[2] : ''}${O2[1] ? ' mega' : ''}`, p: q[4], move: q[5], team: q[0] === 2 ? q[3] : -1}); } return o; };
const pack2 = c => { try { return P.packDoubles(c.ai, c.partner, c.targets, c.st, V4, S3, D1); } catch (e) { if (!(e instanceof P.Refuse)) throw e; cnt(T.packRefused, e.message); return -1; } };
const twins = c => c.targets[0] && c.targets[1] && c.targets[0].name === c.targets[1].name;
const names2 = b => b.p2.active.map(p => p && p.species.name).join('+') + ' vs ' + b.p1.active.map(p => p && p.species.name).join('+');
const rnd2 = f => { const rr = Math.random; Math.random = () => (CHO([0.5, 0.5]) ? 0.75 : 0.25); try { return f(); } finally { Math.random = rr; } };
function boxSlots(st0, iv, b, M00, tag) {
  const act = (s, i) => (up(b.sides[s].active[i]) ? C.ref(b.sides[s].active[i]) : -1), taken = new Set();
  const one = (slot, before) => { const Mx = M00.slice(); PV[0] = slot ? one.mv : 0; PV[1] = slot ? one.tm : -1; O2.fill(0); const [, w0] = E.aiBattleSlot(st0, iv, Mx, slot, PV, 0, V4, -1, S3, D1, O2, 3); if (w0) return; const bench = b.p2.team.map((set, t) => [b.p2.pokemon.find(p => p.set === set), t]).filter(([p, t]) => up(p) && !p.isActive && t !== PV[1] && (!b.__rnbSlotOwnerIsT1 || b.__rnbSlotOwnerIsT1(p) === (slot === 0))).map(([, t]) => 6 + t).slice(0, 4);
    const base = O2.slice(0, 112), refs = [act(1, slot), act(1, 1 - slot), act(0, 0), act(0, 1), ...bench]; for (let k = 0; k < BOX; k++) { const M2 = M00.slice(); OB.fill(0); const [, w] = E.aiBattleSlot(moved(st0, refs, O2.slice(112)), iv, M2, slot, PV, 0, V4, -1, S3, D1, OB, 3); T.box++; if (w || OB.slice(0, 112).some((x, i) => !Object.is(x, base[i]))) return bad('box slot ' + (slot + 1) + ' ' + tag, w || names2(b) + (VERB ? ' ' + base.slice(0, 40).join(' ') + ' / ' + OB.slice(0, 40).join(' ') : '')); } one.mv = O2[9]; one.tm = O2[4] === 2 ? O2[7] : -1; };
  one.mv = 0; one.tm = -1; one(0); one(1);
}
function moveDecision2(b, mem, NM, line, tag) {
  T.moves++; const st0 = state2(b), iv = ivsOf(b); CALLS = new Map(); hooks2(true); let dist = null, n = 0; const seen = new Set(mem.megaSeen);
  try { dist = outcomes(() => { mem.megaSeen = new Set(seen); const c = rnd2(() => S2.aiMoveChoices(b, mem, line)); if (!n++) R.romAiProbe = () => {}; return c; }); }
  catch (e) { if (!/more than \d+ outcomes|too many outcomes/.test(e.message)) throw e; cnt(T.skipped, 'too many outcomes in JS'); b.p2.active.forEach((p, i) => { const q = b.p2.activeRequest.active[i]; if (up(p) && (p.species.isMega || (q && q.canMegaEvo))) mem.megaSeen.add(p); }); }
  finally { hooks2(false); }
  const got = new Map(); PV[0] = 0; PV[1] = -1; const c0 = CALLS.get('0|'), m0 = c0 ? pack2(c0) : -1; const M0 = NM.slice(), M00 = NM.slice();
  let [df, why] = E.aiBattleSlot(st0, iv, M0, 0, PV, 0, V4, m0, S3, D1, O2, 3); if (df) return bad('slot 1 inputs ' + tag, df + ' ' + names2(b)); if (why) return cnt(T.refused, 'move: ' + why); const mega0 = M0;
  let last = null; for (const q of picksOf(b)) { const M1 = mega0.slice(); PV[0] = q.move; PV[1] = q.team; const c1 = CALLS.get('1|' + (q.move && q.team < 0 ? MVN[q.move] : undefined)), m1 = c1 ? pack2(c1) : -1;
    [df, why] = E.aiBattleSlot(st0, iv, M1, 1, PV, 0, V4, m1, S3, D1, O2, 1); if (df) return bad('slot 2 inputs ' + tag, df + ' ' + names2(b) + ' after ' + q.c); if (why) return cnt(T.refused, 'move: ' + why); last = M1; T.pairs = (T.pairs || 0) + !!c1;
    for (const z of picksOf(b)) { const k = q.c + ', ' + z.c; got.set(k, (got.get(k) || 0) + q.p * z.p); if (z.team >= 0 || q.team >= 0) T.hard++; } }
  NM.set(last); T.viewsOk++; if (BOX) boxSlots(st0, iv, b, M00, tag); if (!dist) return; const want = new Map(); for (const [c, w] of dist) want.set(c, (want.get(c) || 0) + w);
  if ([...CALLS.values()].some(twins)) return cnt(T.skipped, 'two targets of the same name (the JS keys merge them)');
  if (!same2(want, got)) return bad('move ' + tag, names2(b) + ' JS ' + JSON.stringify([...want]) + ' native ' + JSON.stringify([...got])); T.moveOk++;
  const ms = b.p2.team.map((set, t) => (mem.megaSeen.has(b.p2.pokemon.find(p => p.set === set)) ? 2 ** (6 + t) : 0)).reduce((a, x) => a + x, 0); if (ms !== NM[8]) bad('megaSeen ' + tag, ms + ' ' + NM[8]);
}
function sendDecision2(b, mem, line, pend, tag) {
  T.sends++; if (pend[0] || pend[1]) T.both++; const st0 = state2(b), iv = ivsOf(b); hooks2(true); let dist, i;
  try { dist = outcomes(() => rnd3(() => S2.aiSwitchChoices(b, mem, line, pend))); } finally { hooks2(false); }
  const got = new Map(), pos = t => b.p2.pokemon.findIndex(p => p.set === b.p2.team[t]) + 1; pend.forEach((p, k) => { PEND[k] = p ? C.ref(p) : -1; });
  const go = (slot, used, pre, w) => { if (slot > 1) { got.set(pre.join(', '), (got.get(pre.join(', ')) || 0) + w); return null; } const o = new Float64Array(32); const [, why] = E.aiBattleSlotSend(st0, iv, slot, used, PEND, 0, o); if (why) return why;
    if (BOX && !o[0] && o[7] > 1) { const own = p => !b.__rnbSlotOwnerIsT1 || b.__rnbSlotOwnerIsT1(p) === (slot === 0), cs = b.p2.team.map((set, t) => [b.p2.pokemon.find(p => p.set === set), t]).filter(([p, t]) => up(p) && !p.isActive && !(used >> t & 1) && own(p)).map(([, t]) => 6 + t);
      const vs0 = pend[slot] || b.p1.active[slot], vs = up(vs0) ? vs0 : pend[1 - slot] || b.p1.active[1 - slot], pa = b.p2.active[1 - slot]; if (up(vs)) { const refs = [...cs, C.ref(vs), up(pa) && !b.p2.activeRequest.forceSwitch[1 - slot] ? C.ref(pa) : -1], o2 = new Float64Array(32);
        for (let k = 0; k < BOX; k++) { const [, w] = E.aiBattleSlotSend(moved(st0, refs, o.slice(8)), iv, slot, used, PEND, 0, o2); T.box++; if (w || o2.slice(0, 8).some((x, i) => !Object.is(x, o[i]))) return bad('box send ' + tag, w || names2(b)) || 'box'; } } }
    if (o[0]) return go(slot + 1, used, [...pre, 'pass'], w); for (let t = 0; t < 6; t++) if (o[1 + t] > 0) { const y = go(slot + 1, used | 1 << t, [...pre, 'switch ' + pos(t)], w * o[1 + t]); if (y) return y; } return null; };
  const why = go(0, 0, [], 1); if (why) return cnt(T.refused, 'send: ' + why); const want = new Map(); for (const [c, w] of dist) want.set(c, (want.get(c) || 0) + w);
  if (!same2(want, got)) return bad('send ' + tag, names2(b) + ' JS ' + JSON.stringify([...want]) + ' native ' + JSON.stringify([...got])); T.sendOk++; if (b.p2.activeRequest.forceSwitch.every(x => x)) T.twoEmpty = (T.twoEmpty || 0) + 1;
}
// sim2.js pick(): one Math.random() against the running sum of the weights
const rnd3 = f => { const rr = Math.random; let ws = null; const sw = AI.switchIn; AI.switchIn = (...a) => { const r = sw(...a); ws = r.probsByIndex; return r; };
  Math.random = () => { const q = ws || [1]; const k = CHO(q); let c = 0; for (let i = 0; i < k; i++) c += q[i]; return Math.min(c + q[k] / 2, 1 - 1e-12); }; try { return f(); } finally { Math.random = rr; AI.switchIn = sw; } };
// the NPC partner (our second slot), through sim2.js toChoice: its part of our choice
function partnerDecision(b, act, tag) {
  const q1 = b.p1.activeRequest, st0 = state2(b), iv = ivsOf(b), pend = [null, null]; CALLS = new Map(); hooks2(true); let dist;
  try { dist = outcomes(() => { const c = (q1.forceSwitch ? rnd3 : rnd2)(() => S2.toChoice(b, act, pend)); return c.split(', ')[1]; }); }
  catch (e) { if (/^policy/.test(e.message)) return cnt(T.skipped, 'policy'); if (!/more than \d+ outcomes|too many outcomes/.test(e.message)) throw e; return cnt(T.skipped, 'too many outcomes in JS'); } finally { hooks2(false); }
  const want = new Map(); for (const [c, w] of dist) want.set(c, (want.get(c) || 0) + w); const got = new Map();
  if (q1.forceSwitch) { if (!q1.forceSwitch[1]) return; T.pSend = (T.pSend || 0) + 1; const o = new Float64Array(32); const [, why] = E.aiBattleSlotSend(st0, iv, 1, 0, PEND, process.env.RNB_FIX_TAG === 'score' ? 2 : 1, o); if (why) return cnt(T.refused, 'partner send: ' + why);
    if (o[0]) got.set('pass', 1); else for (let t = 0; t < 6; t++) if (o[1 + t] > 0) got.set('switch ' + (b.p1.pokemon.findIndex(p => p.set === b.p1.team[t]) + 1), o[1 + t]); }
  else { T.pMove = (T.pMove || 0) + 1; const c = CALLS.get('tag'), m = c ? pack2(c) : -1; PV[0] = 0; PV[1] = -1; const [df, why] = E.aiBattleSlot(st0, iv, new Float64Array(9), 1, PV, 1, V4, m, S3, D1, O2, 1); if (df) return bad('partner inputs ' + tag, df + ' ' + names2(b)); if (why) return cnt(T.refused, 'partner: ' + why); for (const z of picksOf(b)) got.set(z.c, (got.get(z.c) || 0) + z.p); }
  if ([...CALLS.values()].some(twins)) return cnt(T.skipped, 'two targets of the same name (the JS keys merge them)');
  if (!same2(want, got)) return bad('partner ' + tag, names2(b) + ' JS ' + JSON.stringify([...want]) + ' native ' + JSON.stringify([...got])); T.pOk = (T.pOk || 0) + 1;
}
const MVID = F.DBL ? new Map(Object.keys(require('../data/dex.json').moves).sort().map((id, i) => [id, i + 1])) : null;
const MVN = F.DBL ? (() => { const dj = require('../data/dex.json'), dex = require(F.ROOT + '/node_modules/@pkmn/sim').Dex.forFormat('gen8customgame'), o = {}; Object.keys(dj.moves).sort().forEach((id, i) => { o[i + 1] = dex.moves.get(id).name; }); return o; })() : null;
function choose2(b, s, r) {   // one random legal choice per slot, as a list (null: 'pass')
  const side = b.sides[s], q = side.activeRequest, out = [], taken = new Set(), own = (p, i) => (s === 1 ? !b.__rnbSlotOwnerIsT1 || b.__rnbSlotOwnerIsT1(p) === (i === 0) : !TAGFIX || !!p.set.npcPartner === (i === 1));
  const bench = i => side.pokemon.map((p, k) => k).filter(k => up(side.pokemon[k]) && !side.pokemon[k].isActive && !taken.has(k) && own(side.pokemon[k], i)), go = i => { const k = pickR(bench(i), r); taken.add(k); return {c: 'switch ' + (k + 1), a: {switch: side.pokemon[k].set.handle || side.pokemon[k].species.name}, k}; };
  for (let i = 0; i < 2; i++) { const p = side.active[i];
    if (q.forceSwitch) { out.push(q.forceSwitch[i] && bench(i).length ? go(i) : null); continue; } if (!up(p) || !q.active[i]) { out.push(null); continue; } const a = q.active[i], mv = a.moves.map((m, j) => [m, j]).filter(([m]) => !m.disabled);
    if (!a.trapped && bench(i).length && (r() < 0.12 || !mv.length)) { out.push(go(i)); continue; } const [m, j] = pickR(mv, r); let loc = ''; const t = a.moves.length === 1 && m.pp === undefined ? '' : b.dex.moves.get(m.id || m.move).target;
    if (t === 'normal' || t === 'any') loc = r() < 0.08 && up(side.active[1 - i]) ? -(2 - i) : pickR([1, 2], r); else if (t === 'adjacentFoe') loc = pickR([1, 2], r); else if (t === 'adjacentAlly') loc = -(2 - i); else if (t === 'adjacentAllyOrSelf') loc = -(i + 1);
    out.push({c: `move ${j + 1}${loc ? ' ' + loc : ''}${a.canMegaEvo && r() < 0.5 ? ' mega' : ''}`, a: {move: m.move}}); }
  return out;
}
function walk2(s, r, b) {
  const line = F.lineOf(), mem = {warnings: new Set(), notes: [], decisions: [], bugs: new Set(), lastPartner: [null, null], megaSeen: new Set()}, NM = new Float64Array(9);
  for (let k = 0; k < steps && !b.ended; k++) {
    const p = ANY ? [] : C.problems(b, E), tag = 'seed ' + s + ' step ' + k, q1 = b.p1.activeRequest, q2 = b.p2.activeRequest, c1 = q1 && !q1.wait ? choose2(b, 0, r) : null, c2 = q2 && !q2.wait ? choose2(b, 1, r) : null;
    if (TAGFIX && !S2.oursLeft(b)) break; for (let i = 0; i < 2; i++) if (up(b.p2.active[i])) mem.lastPartner[i] = b.p2.active[i].getTypes().slice();
    try {
      if (p.length) cnt(T.skipped, p[0]);
      else { if (TAGFIX && c1 && (q1.active || q1.forceSwitch)) partnerDecision(b, c1.map(x => x && x.a), tag); mem.decisions = [];
        if (b.requestState === 'move' && q2 && q2.active) moveDecision2(b, mem, NM, line, tag);
        else if (c2 && q2.forceSwitch) { const pend = [0, 1].map(i => (c1 && q1.forceSwitch && c1[i] && c1[i].k !== undefined ? b.p1.pokemon[c1[i].k] : null)); PV[0] = 0; PV[1] = -1; sendDecision2(b, mem, line, pend, tag); } }
    } catch (e) { bad('error ' + tag, VERB ? e.stack : e.message); }
    // the native memory notes every request (send-ins too) and is only as good as the AI's move requests this walk asked about
    if (q2 && q2.forceSwitch && !p.length) { const x = new Float64Array(128); PV[0] = 0; PV[1] = -1; try { E.aiBattleSlot(state2(b), ivsOf(b), NM, 0, PV, 0, V4, -1, S3, D1, x, 2); } catch (e) { bad('memory ' + tag, e.message); } }
    if (c1 && !b.choose('p1', c1.map(x => (x ? x.c : 'pass')).join(', ')) && !b.choose('p1', 'default')) { cnt(T.skipped, 'choice'); break; } if (b.ended) break;
    if (c2 && !b.choose('p2', c2.map(x => (x ? x.c : 'pass')).join(', ')) && !b.choose('p2', 'default')) { cnt(T.skipped, 'choice'); break; }
    if (!b.ended && r() < 0.5) perturb(b, r);
  }
}
const PROG = process.argv.includes('--progress'); const seeds = argOf('seeds', 40), steps = argOf('steps', 40), s0 = argOf('seed0', 1); const t0 = Date.now();
for (let s = s0; s < s0 + seeds; s++) {
  const r = mulberry(s * 7919 + 3); let b; try { b = F.makeBattle([s, 7, 13, 101]); } catch (e) { cnt(T.skipped, 'battle: ' + e.message.slice(0, 60)); continue; } T.battles++; if (PROG) console.error('seed', s, ((Date.now() - t0) / 1000).toFixed(0) + ' s');
  if (F.DBL) { walk2(s, r, b); continue; }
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
if (F.DBL) console.log(`  doubles: ${T.pairs || 0} slot 2 inputs after a pick of slot 1, ${T.twoEmpty || 0} send-ins with both slots empty; partner: ${T.pMove || 0} moves, ${T.pSend || 0} send-ins, ${T.pOk || 0} the same; ${T.box} answers at other HPs inside the boxes the same`);
console.log('  pack refused:', top(T.packRefused)); console.log('  native refused:', top(T.refused)); console.log('  not asked:', top(T.skipped));
process.exit(T.bad ? 1 : 0);
