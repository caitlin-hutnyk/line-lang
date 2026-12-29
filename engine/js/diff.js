#!/usr/bin/env node
// Differential test: the C++ engine vs the JS simulator (@pkmn/sim + R&B layer) on the Leader Brawly fixture.
// Random walks: random legal choices for both sides, random state perturbations (HP, status, boosts, confusion, consumed items) and random dice
// (every binary die 50/50, every roll / die uniform) drawn with the checker's PRNG semantics (tool/checker/prove.js). After every committed choice the
// engine replays the same state, choices and dice; it must ask for the same dice (kind, n, weight) in the same order and end in the same state.
// usage: tools/node/bin/node engine/js/diff.js [--seeds 200] [--steps 60] [--seed0 1] [--mutate 1] [-v] [--stop] [--log]   |   --case <file.json> (replay one failure)
//   --js-first N: the first N steps of each walk run on JS only (not compared), so a walk can start from a state the engine never makes itself
//          (a mon mid-Fly / Dig: the snapshot check refuses that state, or the engine refuses the locked move)
//   --restore: before every compared step the JS battle is a snapshot restore of itself (tool/checker/snap.js), as each of the checker's runs
//          starts: rnbmod's per-battle hooks are installed again at the step's first action, not before (the engine gets that as rnb.hooks)
//   --low-pp: every mon starts with 0-2 PP a move (walks reach Struggle)
//   --where: print where in the JS each die is rolled (with --seed0 S --seeds 1)
//   --log: the engine also writes the full log (hooked like a --tree replay) and every line tool/checker/tree.js readLog reads must match the
//          JS log (logx.js readView: the fields it reads; a difference in the rest of those lines' text is counted, not failed)
'use strict';
const fs = require('fs'), path = require('path');
const F = require('./fixture');
const C = require('./convert');
const LOGX = require('./logx');
const ENG = require(path.join(__dirname, '..', 'build', 'rnb_engine.node'));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const flag = k => process.argv.includes(k);
ENG.load(path.join(__dirname, '..', 'data', 'dex.json'));
const LOWPP = flag('--low-pp');
const LOG = flag('--log'), LAY = LOG ? ENG.ckLayout() : null, DEXJ = LOG ? require(path.join(__dirname, '..', 'data', 'dex.json')) : null;
const IDS = LOG ? Object.fromEntries(['moves', 'items', 'abilities', 'conditions'].map(k => [k, Object.keys(DEXJ[k]).sort()])) : null; let NAMESX = null, LOGTEXT = 0, LOGLINES = 0;
const {Battle} = F;
const SN = flag('--restore') ? require(F.ROOT + '/checker/snap') : null;
const {PRNG} = require(F.ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/prng');
// what prove.js changes in the simulator: Illusion disguises nobody and (hooked as in a check: --log) a Focus Band is rolled only for a hit that kills
if (LOG) global.__rnbLateBand = true;
for (const m of ['gen8', 'gen8customgame']) { const X = require(F.ROOT + '/node_modules/@pkmn/sim').Dex; const d = m === 'gen8' ? X.mod(m) : X.forFormat(m), a = d.data.Abilities.illusion; d.data.Abilities.illusion = Object.assign({}, a, {onBeforeSwitchIn: undefined}); try { delete d.abilities.get('illusion').onBeforeSwitchIn; } catch (e) {} }

// ---------------- dice hook (prove.js semantics), active only while REC is set
const WHERE = flag('--where');   // --where: the JS call stack of every die
let REC = null, RNG = null, BAT = null, ROLLING = false;
const mulberry = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const pr0 = PRNG.prototype.random, rc0 = PRNG.prototype.randomChance;
const rz = Battle.prototype.randomizer; Battle.prototype.randomizer = function (b) { ROLLING = true; try { return rz.call(this, b); } finally { ROLLING = false; } };
function choose(n, w0, kind) {
  let v;
  if (kind === 'roll' || kind === 'die' || n > 2) v = Math.floor(RNG() * n); else v = RNG() < 0.5 ? 0 : 1;
  if (WHERE) console.log(`die ${REC.length} ${kind} ${n}: ` + new Error().stack.split('\n').slice(3, 14).map(l => (/at (?:Battle\.|BattleActions\.|Pokemon\.|Side\.|Object\.)?([\w.$<> ]+).*[/]([\w-]+\.js:\d+)/.exec(l) || ['', l.trim(), '']).slice(1).join('@')).join(' < '));
  REC.push([kind, n, w0 === null ? null : Math.round(w0 * 1e6) / 1e6, v]);
  return v;
}
PRNG.prototype.random = function (from, to) {
  if (!REC) return pr0.call(this, from, to);
  if (from === undefined) throw new Error('real-valued random()');
  from = Math.floor(from); if (to) to = Math.floor(to);
  if (ROLLING && from === 16 && !to) { ROLLING = false; return choose(16, null, 'roll'); }
  const m = BAT && BAT.activeMove;
  if (!to && from === 100 && BAT && BAT.effect && BAT.effect.id === 'effectspore') return [0, 11, 21, 50][choose(4, 0.11, 'sec')];
  if (!to && from === 100 && !(m && ((m.secondaries || []).length || m.self))) throw new Error('unmodelled die: random(100) in ' + ((BAT && BAT.effect && BAT.effect.id) || '?') + ' / ' + (m && m.id));
  const ownRoll = s => (s.__rnbKR ? 'kingsrock' : s.__rnbStench ? 'stench' : null), rk = (BAT && BAT.__rnbRollKind) || null;   // King's Rock / Stench: their own roll (prove.js)
  if (!to && from === 100) { const ch = new Set(); if (m) { for (const s of m.secondaries || []) if (s.chance !== undefined && ownRoll(s) === rk) ch.add(s.chance); if (!rk && m.self && m.self.chance !== undefined) ch.add(m.self.chance); }
    const cs = [...ch].filter(c => c > 0 && c < 100); if (!cs.length) return 0; if (cs.length > 1) throw new Error('several secondary chances');
    return choose(2, cs[0] / 100, 'sec') ? 99 : 0; }
  const n = to ? to - from : from; return (to ? from : 0) + choose(n, null, 'die');
};
{ const g0 = Battle.prototype.getRandomTarget, NT = new Set(['allAdjacentFoes', 'allAdjacent', 'foeSide', 'all']);   // prove.js: no die for a spread move's unused 'target'
  Battle.prototype.getRandomTarget = function (pokemon, move) { const m = this.dex.moves.get(move); if (this.gameType === 'doubles' && NT.has(m.target)) { const f = pokemon.adjacentFoes(); if (f.length) return f[0]; } return g0.call(this, pokemon, move); }; }
// a sample with repeated items: one die per distinct item (prove.js PRNG.prototype.sample; moves.cpp hit count, a = -2)
const sm0 = PRNG.prototype.sample; PRNG.prototype.sample = function (items) { if (!REC || !items.length || items.some(x => x === null || typeof x === 'object')) return sm0.call(this, items); const vals = [...new Set(items)]; if (vals.length === items.length) return sm0.call(this, items); return vals[choose(vals.length, null, 'die')]; };
// (with --log the engine is hooked as in a check: no crit die against Shell Armor and the like, prove.js NOCRIT)
let ARMOR = false; if (LOG) { const A = require(F.ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/battle-actions').BattleActions.prototype, g0 = A.getDamage;
  A.getDamage = function (pk, tg, mv, ...a) { if (REC && mv && mv.willCrit === undefined && tg && ['shellarmor', 'battlearmor', 'magmaarmor'].includes(tg.ability)) { ARMOR = true; try { return g0.call(this, pk, tg, mv, ...a); } finally { ARMOR = false; } } return g0.call(this, pk, tg, mv, ...a); }; }
PRNG.prototype.randomChance = function (num, den) {
  if (!REC) return rc0.call(this, num, den);
  if (ARMOR && num === 1) { ARMOR = false; return false; }
  if (num <= 0) return false; if (num >= den) return true;
  return choose(2, num / den, 'chance') === 0;
};

// ---------------- random choices and perturbations
// RNB_FIX_USED='id,id,...' (a plan's moves, engine/js/checker_run.js usedMoves): the player picks only among them, as a plan's side does
const USED = process.env.RNB_FIX_USED ? new Set(process.env.RNB_FIX_USED.split(',').map(x => x.trim()).filter(Boolean)) : null;
function legalChoices(b, s) {
  const side = b.sides[s], req = side.activeRequest;
  if (!req || req.wait) return [];
  const sw = []; for (let i = 1; i < side.pokemon.length; i++) if (!side.pokemon[i].fainted) sw.push('switch ' + (i + 1));
  if (req.forceSwitch) return sw;
  const a = req.active[0]; const mv = [];
  a.moves.forEach((m, i) => { if (!m.disabled && m.id !== 'struggle' && !(USED && s === 0 && !USED.has(m.id))) { mv.push('move ' + (i + 1)); if (a.canMegaEvo) mv.push('move ' + (i + 1) + ' mega'); } });
  if (a.moves.length === 1 && a.moves[0].id === 'struggle') mv.push('move 1');
  if (USED && s === 0 && !mv.length && (a.trapped || !sw.length)) return ['NOPLAN'];
  return {moves: mv, switches: a.trapped || side.active[0].trapped ? [] : sw};
}
// doubles: one random choice string per side, each slot on its own (a random legal target; switches never to the same mon twice), or a stop word
function choice2(b, s, r) {
  const side = b.sides[s], req = side.activeRequest; if (!req || req.wait) return null;
  const n = side.active.length, own = s === 1 && b.__rnbSlotOwnerIsT1, taken = new Set(), out = [];
  const bench = pos => side.pokemon.map((p, i) => i).filter(i => i >= n && !side.pokemon[i].fainted && !taken.has(i) && (!own || own(side.pokemon[i]) === (pos === 0)));
  const go = pos => { const i = pick(bench(pos), r); taken.add(i); return 'switch ' + (i + 1); };
  if (req.forceSwitch) { const need = req.forceSwitch.map((f, i) => (f ? i : -1)).filter(i => i >= 0); let left = own ? 9 : side.pokemon.filter((p, i) => i >= n && !p.fainted).length;
    if (!own && left < need.length && r() < 0.5) need.reverse();
    const at = {}; for (const pos of need) if (left > 0 && bench(pos).length) { at[pos] = go(pos); left--; }
    return req.forceSwitch.map((f, i) => (f && at[i]) || 'pass').join(', '); }
  for (let pos = 0; pos < n; pos++) {
    const p = side.active[pos], a = req.active[pos]; if (!p || p.fainted) { out.push('pass'); continue; }
    const mv = []; a.moves.forEach((m, i) => { if (!m.disabled && !(USED && s === 0 && !USED.has(m.id))) mv.push([i, m]); });
    const can = !a.trapped && !p.trapped && bench(pos).length;
    if (can && (!mv.length || r() < 0.15)) { out.push(go(pos)); continue; }
    if (!mv.length) return 'NOPLAN';
    const [i, m] = pick(mv, r); let loc = '';
    if (a.moves.length > 1 || m.target) switch (m.target) { case 'normal': case 'any': loc = r() < 0.12 ? -(2 - pos) : pick([1, 2], r); break; case 'adjacentFoe': loc = pick([1, 2], r); break;
      case 'adjacentAlly': loc = -(2 - pos); break; case 'adjacentAllyOrSelf': loc = pick([-1, -2], r); break; default: }
    const mega = a.canMegaEvo && !out.some(x => / mega$/.test(x)) && r() < 0.5;
    out.push('move ' + (i + 1) + (loc === '' ? '' : ' ' + loc) + (mega ? ' mega' : '')); }
  return out.join(', ');
}
function choicesFor(b, r) { const out = []; for (let s = 0; s < 2; s++) { const c = choice2(b, s, r); if (c === null) continue; if (/^(STRUGGLE|NOPLAN)$/.test(c)) return c; out.push([s, c]); } return out; }
function pick(arr, r) { return arr[Math.floor(r() * arr.length)]; }
function perturb(b, r) {
  for (const side of b.sides) for (const p of side.pokemon) {
    if (p.fainted || !p.hp) continue;
    if (r() < 0.25) p.hp = 1 + Math.floor(r() * p.maxhp);
    if (!p.status && r() < 0.08) { const st = pick(['slp', 'par', 'psn', 'frz', 'slp'], r); p.status = st; p.statusState = b.initEffectState({id: st, target: p}); p.statusState.source = p;
      if (st === 'slp') { p.statusState.startTime = p.statusState.time = 1 + Math.floor(r() * 3); } }
    if (p.isActive && r() < 0.15) { const k = pick(['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'], r); p.boosts[k] = Math.max(-6, Math.min(6, p.boosts[k] + pick([-2, -1, 1, 2], r))); }
    if (p.isActive && !p.volatiles.confusion && r() < 0.05 && !p.hasAbility('owntempo')) { p.volatiles.confusion = b.initEffectState({id: 'confusion', name: 'confusion', target: p}); p.volatiles.confusion.source = p; p.volatiles.confusion.time = 2 + Math.floor(r() * 4); }
    if (p.item && r() < 0.05) { p.lastItem = p.item; p.item = ''; p.itemState = b.initEffectState({id: '', target: p}); }
    if (r() < 0.05) for (const ms of p.moveSlots) if (r() < 0.3) ms.pp = Math.max(1, Math.floor(r() * ms.maxpp));
  }
  // RNB_FIX_TERRAIN=1: now and then another terrain with turns left (what a terrain move sets; live.js starts a board the same way)
  if (process.env.RNB_FIX_TERRAIN && r() < 0.2) { const t = pick(['electricterrain', 'grassyterrain', 'mistyterrain', 'psychicterrain'], r); b.field.terrain = t; b.field.terrainState = b.initEffectState({id: t, duration: 1 + Math.floor(r() * 5)}); }
  b.makeRequest(b.requestState);
}

// ---------------- one step: JS then engine
function stepJS(b, choices, seed) {
  REC = []; RNG = mulberry(seed); BAT = b; const L0 = b.log.length;
  let err = null;
  try { for (const [s, c] of choices) if (!b.choose(b.sides[s].id, c)) { err = 'JS refused ' + c; break; } }
  catch (e) { err = 'JS threw ' + e.message; }
  const dice = REC; REC = null;
  return {dice, err, log: b.log.slice(L0)};
}
// the engine's log for the step (its LOG / LOGX records rendered with the JS battle's mons) vs the JS log, as tree.js readLog reads them
function compareLog(res, js, b, probs) {
  if (res.logOverflow) { probs.push('engine log overflow'); return; }
  if (!NAMESX) NAMESX = {move: IDS.moves.map(id => b.dex.moves.get(id).name), item: IDS.items.map(id => b.dex.items.getByID(id).name), ability: IDS.abilities.map(id => b.dex.abilities.getByID(id).name)};
  const mons = []; for (const sd of [b.p1, b.p2]) for (const set of sd.team) mons.push(sd.pokemon.find(p => p.set === set));
  const recs = LOGX.parseStream(res.log, LAY, {}), lines = LOGX.renderLines(recs, {mons, dex: b.dex, ids: IDS, names: NAMESX, VMOVE: LAY.VMOVE});
  const a = LOGX.readView(lines), z = LOGX.readView(js.log); LOGLINES += z.length;
  for (let i = 0; i < Math.max(a.length, z.length); i++) if (a[i] !== z[i]) { probs.push(`log line ${i}: engine ${a[i]} | js ${z[i]}`); break; }
  if (a.length === z.length && LOGX.readLines(lines).join('\n') !== LOGX.readLines(js.log).join('\n')) { LOGTEXT++; if (flag('-v')) console.log('log text differs:\n  engine ' + LOGX.readLines(lines).join('\n         ') + '\n  js     ' + LOGX.readLines(js.log).join('\n         ')); }
  res.engineLog = lines;
}
function compareStep(before, choices, js, b, info) {
  const res = JSON.parse(ENG.run(JSON.stringify(before), JSON.stringify(choices), JSON.stringify(js.dice.map(d => d[3])), true, LOG));
  const probs = [];
  if (res.unsupported) probs.push('engine unsupported: ' + res.unsupported);
  if (res.errors && !res.unsupported) probs.push('engine errors ' + res.errors);
  const n = Math.max(res.dice.length, js.dice.length);
  for (let i = 0; i < n; i++) { const a = js.dice[i], e = res.dice[i];
    if (!a || !e || a[0] !== e[0] || a[1] !== e[1] || (a[2] !== null && e[2] !== null && Math.abs(a[2] - e[2]) > 1e-4) || (a[2] === null) !== (e[2] === null)) {
      probs.push(`dice #${i}: js ${JSON.stringify(a)} vs engine ${JSON.stringify(e)}`); break; } }
  const jsState = C.toCompare(b);
  const d = C.diff(jsState, res.state);
  for (const x of d) probs.push('state ' + x);
  if (LOG && !res.unsupported) compareLog(res, js, b, probs);
  return {probs, res, jsState};
}
// coverage of the mechanics the walks reached (from the JS log + dice)
const COV = new Map(); const cov = k => COV.set(k, (COV.get(k) || 0) + 1);
// --cov also counts every dex callback of the fixture's effects that runs inside a compared JS step: calls, and how many acted (returned a value,
// changed the event modifier or the move's type, or logged a line). Wrapped once on the shared dex objects (ActiveMoves are cloned from them).
const CBC = new Map();
function watchCallbacks() {
  const b = F.makeBattle([1, 7, 13, 101]), dex = b.dex, eff = new Map();
  const CB = /^on[A-Z]|^(basePowerCallback|beforeTurnCallback|beforeMoveCallback|damageCallback|durationCallback)$/;
  const add = (k, o) => { if (o && o.exists !== false && o.id && !eff.has(k + ':' + o.id)) eff.set(k + ':' + o.id, o); };
  for (const id of ['slp', 'par', 'frz', 'psn', 'tox', 'brn', 'confusion', 'flinch', 'partiallytrapped']) add('c', dex.conditions.get(id));
  for (const side of b.sides) for (const p of side.pokemon) {
    add('a', dex.abilities.get(p.set.ability)); if (p.set.item) add('i', dex.items.get(p.set.item));
    for (const mid of p.set.moves) { const m = dex.moves.get(mid); add('m', m); if (m.condition) add('mc', dex.conditions.get(m.id));
      for (const v of [m.volatileStatus, ...(m.secondaries || []).map(x => x.volatileStatus)].filter(Boolean)) add(dex.data.Conditions[v] ? 'c' : 'mc', dex.conditions.get(v));
      if (m.id === 'worryseed') add('a', dex.abilities.get('insomnia')); } }
  for (const x of (process.env.RNB_FIX_FOCUS || '').split(',').map(x => x.trim()).filter(Boolean)) { const k = x[0], id = x.slice(2), g = {a: 'abilities', i: 'items', m: 'moves', c: 'conditions'}[k];   // the focus ids and their conditions
    if (g) { add(k, dex[g].get(id)); if (k !== 'c' && dex[g].get(id).condition) add(k === 'm' ? 'mc' : k + 'c', dex.conditions.get(id)); } }
  if (process.env.RNB_FIX_TERRAIN) for (const id of ['electricterrain', 'grassyterrain', 'mistyterrain', 'psychicterrain']) add('mc', dex.conditions.get(id));
  for (const [key, o] of eff) for (const k of Object.keys(o)) {
    const f = o[k]; if (typeof f !== 'function' || !CB.test(k)) continue;
    o[k] = function (...a) {
      if (!REC) return f.apply(this, a);
      const ev = this.event, m0 = ev ? ev.modifier : undefined, L0 = this.log ? this.log.length : 0, mv = a.find(x => x && typeof x === 'object' && x.effectType === 'Move'), t0 = mv ? mv.type : undefined;
      const r = f.apply(this, a);
      const acted = r !== undefined || (ev && ev.modifier !== m0) || (this.log && this.log.length !== L0) || (mv && mv.type !== t0);
      const c = CBC.get(key + ' ' + k) || [0, 0]; c[0]++; if (acted) c[1]++; CBC.set(key + ' ' + k, c);
      return r; };
  }
}
if (process.argv.includes('--cov')) watchCallbacks();
function coverage(js, choices, b) {
  { const n = {}; for (let i = 0; i < js.log.length; i++) { const l = js.log[i]; if (l.startsWith('|split|')) { i++; continue; }   // (a split's first line is the exact-HP twin)
      const m = /^\|-damage\|(p\da)[^|]*\|.*\[from\] item: Black Sludge/.exec(l); if (m) n[m[1]] = (n[m[1]] || 0) + 1; }
    for (const k of Object.keys(n)) if (n[k] > 1) cov('sludge loop: ' + n[k] + ' ticks in one turn'); }
  for (const l of js.log) {
    let m;
    if (/^\|-mega\|/.test(l)) cov("mega evolution"); if (/^\|detailschange\|.*\[silent\]/.test(l)) cov("mega reverts on faint");
    if ((m = /^\|move\|p\da: [^|]*\|([^|]*)/.exec(l))) { cov('move ' + m[1]); if (/\[notarget\]/.test(l)) cov('move ' + m[1] + ' without a target'); }
    else if (/^\|-crit\|/.test(l)) cov('crit');
    else if (/^\|-miss\|/.test(l)) cov('miss');
    else if ((m = /^\|cant\|[^|]*\|([^|]*)/.exec(l))) cov('cant ' + m[1]);
    else if ((m = /^\|-activate\|[^|]*\|(?:move: |ability: )?([^|]*)/.exec(l))) cov('activate ' + m[1]);
    else if ((m = /^\|-curestatus\|[^|]*\|([^|]*)/.exec(l))) cov('cure ' + m[1]);
    else if ((m = /^\|-status\|[^|]*\|([^|]*)/.exec(l))) cov('status ' + m[1] + (/\[from\] ability/.test(l) ? ' (ability)' : ''));
    else if ((m = /^\|-enditem\|[^|]*\|([^|]*)(.*)$/.exec(l))) cov('enditem ' + m[1] + (/\[eat\]/.test(m[2]) ? ' eaten' : /stealeat/.test(m[2]) ? ' bug-bitten' : /Incinerate/.test(m[2]) ? ' incinerated' :
      /Knock Off/.test(m[2]) ? ' knocked off' : /\[weaken\]/.test(m[2]) ? ' (weaken)' : ''));
    else if ((m = /^\|-start\|[^|]*\|([^|]*)/.exec(l))) cov('start ' + m[1]);
    else if ((m = /^\|-end\|[^|]*\|([^|]*)/.exec(l))) cov('end ' + m[1]);
    else if (/^\|-immune\|/.test(l)) cov('immune' + (/\[from\] ability: ([^|]*)/.exec(l) || ['', ''])[1].replace(/^/, ' '));
    else if (/^\|-fail\|.*unboost/.test(l)) cov('intimidate blocked');
    else if (/^\|-fail\|[^|]*\|heal/.test(l)) cov('fail heal (full HP)');
    else if ((m = /^\|-ability\|[^|]*\|([^|]*)\|boost/.exec(l)) && m[1] !== 'Intimidate') cov('ability boost ' + m[1]);
    else if ((m = /^\|-ability\|[^|]*\|([^|]*)\|[^|]*\|\[from\] move: ([^|]*)/.exec(l))) cov('ability ' + m[1] + ' from ' + m[2]);
    else if ((m = /^\|-ability\|[^|]*\|(Aura Break)/.exec(l))) cov('ability start ' + m[1]);
    else if ((m = /^\|-boost\|.*\[from\] item: ([^|]*)/.exec(l))) cov('boost from ' + m[1]);
    else if (/^\|switch\|.*\[from\] /.test(l)) cov('switch-in from ' + /\[from\] ([^|]*)/.exec(l)[1]);
    else if (/^\|-ability\|.*Intimidate/.test(l)) cov('intimidate');
    else if (/^\|-damage\|.*\[from\] (confusion|psn|ability: Iron Barbs|ability: Rough Skin|item: Black Sludge|Sand Tomb)/.test(l)) cov('damage from ' + /\[from\] ([^|]*)/.exec(l)[1]);
    else if (/^\|-heal\|.*\[from\] (drain|ability: Water Absorb|ability: Poison Heal|item: Black Sludge)/.test(l)) cov('heal from ' + /\[from\] ([^|]*)/.exec(l)[1]);
    else if (/^\|-boost\|.*\|spe\|/.test(l) && /Speed Boost/.test(js.log.join())) cov('speed boost');
    else if (/^\|faint\|/.test(l)) cov('faint');
    else if (/^\|switch\|/.test(l)) cov('switch-in');
  }
  for (const d of js.dice) { if (d[0] === 'die' && d[1] === 2 && !js.log.some(l => /Sand Tomb|sandtomb/.test(l))) cov('die n=2 (speed tie shuffle / sleep / wrap...)'); if (d[0] === 'sec' && d[1] === 4) cov('effect spore die ' + d[3]); }
  for (const [s, c] of choices) if (b.sides[s].activeRequest === null && /switch/.test(c)) cov('choice ' + c.split(' ')[0]);
  // rnbmod S120: a pivot user that fainted after its own hit is replaced at once: a switch request for a fainted slot while the turn's residual
  // is still queued (other faints are replaced after the residual)
  if (b.midTurn && b.requestState === 'switch' && b.queue.list.some(a => a.choice === 'residual')) for (const sd of b.sides) { const p = sd.active[0];
    if (p && p.fainted && sd.activeRequest && sd.activeRequest.forceSwitch) cov('fainted mon replaced before the end of the turn (pivot user, rnbmod S120)'); }
  if (choices.length === 1) cov('single-side request (forced switch)');
}
// --schema: the primitive fields Showdown keeps on each status / volatile / side condition (what prove.js skey prints)
const SCHEMA = process.argv.includes('--schema') ? new Map() : null;
function schemaOf(b) { const prim = o => Object.keys(o).filter(k => ['number', 'string', 'boolean'].includes(typeof o[k])).sort().join(',');
  const add = (k, o) => { const v = prim(o); if (!SCHEMA.has(k)) SCHEMA.set(k, new Map()); SCHEMA.get(k).set(v, (SCHEMA.get(k).get(v) || 0) + 1); };
  for (const side of b.sides) { for (const k of Object.keys(side.sideConditions)) add('side:' + k, side.sideConditions[k]);
    for (const p of side.pokemon) { if (p.hp > 0) add('status:' + (p.status || "''"), p.statusState); for (const k of Object.keys(p.volatiles)) add('vol:' + k, p.volatiles[k]); } }
  add('field:weatherState', b.field.weatherState); }
function runSeed(seed, steps, opt) {
  const r = mulberry(seed * 7919 + 13);
  let b = F.makeBattle([seed, 7, 13, 101]);
  if (LOWPP && b.requestState === 'move') { for (const sd of b.sides) for (const p of sd.pokemon) for (const m of p.baseMoveSlots) m.pp = Math.floor(r() * 3); b.makeRequest('move'); }   // --low-pp: 0-2 PP a move, so Struggle comes soon
  let compared = 0, unsupported = 0;
  for (let step = 0; step < steps && !b.ended; step++) {
    if (F.DBL && step < opt.jsFirst) { const choices = choicesFor(b, r); if (typeof choices === 'string' || !choices.length) break; const js = stepJS(b, choices, seed * 100003 + step); if (js.err) return {seed, compared, stop: js.err}; continue; }
    if (step < opt.jsFirst) { const choices = [];   // JS only: no comparison
      for (let s = 0; s < 2; s++) { const lc = legalChoices(b, s); if (Array.isArray(lc)) { if (lc.length && !/^(STRUGGLE|NOPLAN)$/.test(lc[0])) choices.push([s, pick(lc, r)]); }
        else { const c = lc.moves.length ? pick(lc.moves, r) : pick(lc.switches, r); if (c) choices.push([s, c]); } }
      if (!choices.length) break; const js = stepJS(b, choices, seed * 100003 + step); if (js.err) return {seed, compared, stop: js.err}; continue; }
    if (opt.mutate && b.requestState === 'move' && r() < 0.5) perturb(b, r);
    if (SN) b = F.hook(SN.restore(SN.snapshot(b)));
    const pb = C.problems(b, ENG); if (pb.length) return {seed, compared, stop: 'unsupported state ' + pb.join(', ')};
    const choices = F.DBL ? choicesFor(b, r) : [];
    if (typeof choices === 'string') return {seed, compared, stop: choices === 'STRUGGLE' ? 'struggle' : 'no planned move'};
    if (!F.DBL) for (let s = 0; s < 2; s++) {
      const lc = legalChoices(b, s);
      if (Array.isArray(lc)) { if (lc[0] === 'STRUGGLE') return {seed, compared, stop: 'struggle'}; if (lc[0] === 'NOPLAN') return {seed, compared, stop: 'no planned move'}; if (lc.length) choices.push([s, pick(lc, r)]); }
      else { const sw = lc.switches.length && r() < 0.2; const c = sw ? pick(lc.switches, r) : (lc.moves.length ? pick(lc.moves, r) : pick(lc.switches, r)); if (c) choices.push([s, c]); }
    }
    if (!choices.length) break;
    const before = C.toState(b);
    const js = stepJS(b, choices, seed * 100003 + step);
    if (js.err) return {seed, compared, stop: js.err};
    const cmp = compareStep(before, choices, js, b, {seed, step});
    compared++; coverage(js, choices, b); if (SCHEMA) schemaOf(b);
    if (cmp.probs.length) {
      const caseFile = path.join(opt.outDir, `case_s${seed}_t${step}.json`);
      fs.writeFileSync(caseFile, JSON.stringify({seed, step, before, choices, dice: js.dice, jsLog: js.log, jsAfter: cmp.jsState, engine: cmp.res}, null, 1));
      const unsup = cmp.probs.every(p => p.startsWith('engine unsupported'));
      return {seed, compared, fail: cmp.probs, caseFile, unsupported: unsup};
    }
  }
  return {seed, compared};
}
function replay(file) {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (c.engine && c.engine.engineLog) { console.log('--- JS log (readLog lines)'); console.log(LOGX.readLines(c.jsLog).join('\n')); console.log('--- engine full log (readLog lines)'); console.log(LOGX.readLines(c.engine.engineLog).join('\n')); }
  const res = JSON.parse(ENG.run(JSON.stringify(c.before), JSON.stringify(c.choices), JSON.stringify(c.dice.map(d => d[3])), true));
  console.log('choices', JSON.stringify(c.choices));
  console.log('--- JS log'); console.log(c.jsLog.filter(l => /^\|(move|switch|drag|-damage|-heal|faint|cant|-miss|-crit|-status|-curestatus|-boost|-unboost|-enditem|-start|-end|-fail|-immune|-activate|turn)\|/.test(l)).join('\n'));
  console.log('--- engine trace'); console.log(res.trace);
  console.log('--- dice js', JSON.stringify(c.dice)); console.log('--- dice en', JSON.stringify(res.dice));
  console.log('--- state diff'); for (const x of C.diff(c.jsAfter, res.state)) console.log('  ' + x);
  if (res.unsupported) console.log('unsupported:', res.unsupported);
}
if (arg('case')) { replay(arg('case')); process.exit(0); }
const seeds = +arg('seeds', 200), steps = +arg('steps', 60), seed0 = +arg('seed0', 1);
const outDir = path.join(__dirname, '..', 'build', 'diff_cases'); fs.mkdirSync(outDir, {recursive: true});
const opt = {mutate: arg('mutate', '1') !== '0', outDir, jsFirst: +arg('js-first', 0)};
let total = 0, fails = 0, unsup = 0, stops = {}; const t0 = Date.now(); const failList = [];
for (let s = seed0; s < seed0 + seeds; s++) {
  const r = runSeed(s, steps, opt);
  total += r.compared;
  if (r.fail) { if (r.unsupported) unsup++; else { fails++; failList.push(r); } if (flag('-v') || (!r.unsupported && fails <= 5)) console.log(`seed ${s}: ${r.unsupported ? 'UNSUPPORTED' : 'MISMATCH'} after ${r.compared} steps\n  ${r.fail.slice(0, 8).join('\n  ')}\n  case: ${r.caseFile}`); if (flag('--stop') && !r.unsupported) break; }
  else if (r.stop) stops[r.stop.replace(/\d+/g, 'N')] = (stops[r.stop.replace(/\d+/g, 'N')] || 0) + 1;
}
if (SCHEMA) for (const [k, m] of [...SCHEMA].sort()) console.log(k.padEnd(28), [...m].map(([v, n]) => `{${v}} x${n}`).join('  '));
if (flag('--cov')) { console.log('coverage (events seen in compared steps):'); console.log([...COV.entries()].sort((a, c) => a[0] < c[0] ? -1 : 1).map(([k, v]) => `  ${k}: ${v}`).join('\n'));
  console.log('callbacks run (JS side): calls / acted'); console.log([...CBC.entries()].sort((a, c) => a[0] < c[0] ? -1 : 1).map(([k, v]) => `  ${k}: ${v[0]} / ${v[1]}`).join('\n')); }
if (LOG) console.log(`log: ${LOGLINES} readLog lines compared; steps whose readLog lines differ in text only: ${LOGTEXT}`);
console.log(`\n${seeds} walks, ${total} steps compared in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${fails} walks with a mismatch, ${unsup} stopped on an engine-unsupported mechanic` +
  (Object.keys(stops).length ? `, other stops: ${JSON.stringify(stops)}` : ''));
process.exit(fails ? 1 : 0);
