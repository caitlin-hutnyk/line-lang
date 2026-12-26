// Battle snapshots for the checker (2026-11-22): Showdown State serialize/deserialize + the R&B layer's extras.
// - Set/Map fields the R&B layer keeps (pokemon.__rnbTouched Set, battle.__bf Map) are converted around serialization.
// - rnbmod's per-battle hooks are closures over the battle: they are re-installed lazily on the restored battle by clearing
//   __rnbHooks (rnbmod.js runAction); locationField's effects are plain state (weather/terrain/veil) and travel with the snapshot.
// Use only after tool/checker/snap_test.js shows replay == restore on the fight (differential test).
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const {State} = require(ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/state');
const S = require(ROOT + '/sim/sim'), TRUST = require('./trust');

function snapshot(b) {
  const saved = [];
  const all = b.p1.pokemon.concat(b.p2.pokemon);
  if (b.rnbMem) { saved.push([b, 'rnbMem', b.rnbMem]); delete b.rnbMem; }   // a tag battle's scratch notes (sim2.js tagHooks makes them anew)
  for (const p of all) for (const k of Object.keys(p)) if (p[k] instanceof Set) { saved.push([p, k, p[k]]); p[k] = {__set: [...p[k]]}; }
  for (const k of Object.keys(b)) if (k.startsWith('__') && b[k] instanceof Map) { saved.push([b, k, b[k]]); b[k] = {__map: [...b[k]]}; }
  try { return JSON.stringify(State.serializeBattle(b)); }
  finally { for (const [o, k, v] of saved) o[k] = v; }
}
function restore(str) {   // str: snapshot string, or its parsed object (deserializeBattle does not mutate it; reuse saves the parse)
  const b = State.deserializeBattle(typeof str === 'string' ? JSON.parse(str) : str);
  for (const p of b.p1.pokemon.concat(b.p2.pokemon)) for (const k of Object.keys(p)) if (p[k] && p[k].__set) p[k] = new Set(p[k].__set);
  for (const k of Object.keys(b)) if (b[k] && b[k].__map) b[k] = new Map(b[k].__map);
  delete b.__rnbHooks;   // rnbmod re-installs its per-battle hooks on the first runAction
  return b;
}
// Fast restore (2026-11-27): the checker restores each snapshot ~1000 times. The first restore of a snapshot string becomes a template
// that never runs; later calls copy its object graph instead of building a Battle from JSON again (Battle/Side/Pokemon constructors +
// deserialize cost ~10x the copy). The copy keeps property order and the template's internal sharing, and shares only what
// deserializeBattle itself shares between restores: dex data (species, moves, abilities, items, conditions, format), the dex, the rule
// table, the team sets. Pokemon's two per-instance closures (getHealth, getFullDetails) are rebuilt around the copy. A template holding
// anything else (another class, an accessor, a symbol key, another own function) is not copied: that snapshot keeps restore().
// Checked by tool/checker/snap_test2.js (copy == restore, object by object) and by identical checker answers.
const SIM = ROOT + '/node_modules/@pkmn/sim/build/cjs/sim/';
const {BasicEffect, TypeInfo} = require(SIM + 'dex-data'), {ModdedDex, RuleTable} = require(SIM + 'dex'), {PRNG, Gen5RNG, SodiumRNG} = require(SIM + 'prng');
const {Battle} = require(SIM + 'battle'), {Side} = require(SIM + 'side'), {Pokemon} = require(SIM + 'pokemon'), {Field} = require(SIM + 'field');
const {BattleQueue} = require(SIM + 'battle-queue'), {BattleActions} = require(SIM + 'battle-actions');
const COPY = new Set([Object.prototype, null, Battle.prototype, Side.prototype, Pokemon.prototype, Field.prototype, PRNG.prototype, Gen5RNG.prototype, SodiumRNG.prototype, BattleQueue.prototype, BattleActions.prototype]);
const OWNFN = new Map([[Battle.prototype, new Set(['toID', 'trunc', 'clampIntRange', 'send'])], [Pokemon.prototype, new Set(['getFullDetails', 'getHealth'])]]), REBUILD = OWNFN.get(Pokemon.prototype);
const own = Object.prototype.hasOwnProperty, isActiveMove = x => x instanceof BasicEffect && own.call(x, 'hit');
const isShared = (x, sets) => (x instanceof BasicEffect ? !own.call(x, 'hit') : x instanceof ModdedDex || x instanceof RuleTable || x instanceof TypeInfo || sets.has(x));
// null if every object reachable from the template (stopping at shared ones) can be copied, else why not
function uncopyable(b, sets) {
  const seen = new Set(), st = [[b, false]];
  while (st.length) { const [x, inMove] = st.pop(); if (seen.has(x)) continue; seen.add(x);
    const proto = Object.getPrototypeOf(x), am = isActiveMove(x), arr = Array.isArray(x), set = proto === Set.prototype, map = proto === Map.prototype;
    if (!am && !arr && !set && !map && !COPY.has(proto)) return 'class ' + (x.constructor && x.constructor.name);
    if (Object.getOwnPropertySymbols(x).length) return 'symbol key';
    const names = Object.getOwnPropertyNames(x);
    if (arr) { if (names.some(k => k !== 'length' && !(String(+k) === k && +k < x.length))) return 'array with extra keys'; }
    else if (Object.keys(x).length !== names.length) return 'non-enumerable key';
    for (const k of names) { const d = Object.getOwnPropertyDescriptor(x, k); if (d.get || d.set) return 'accessor ' + k; if (k === '__proto__') return 'own __proto__ key';
      const v = d.value; if (typeof v === 'bigint' || typeof v === 'symbol') return typeof v + ' value'; if (typeof v === 'function' && !inMove && !am && !(OWNFN.get(proto) && OWNFN.get(proto).has(k))) return 'own function ' + k;
      if (v && typeof v === 'object' && !isShared(v, sets)) st.push([v, inMove || am]); }
    if (set || map) for (const v of x.values()) if (v && typeof v === 'object' && !isShared(v, sets)) st.push([v, inMove]);
    if (map) for (const k of x.keys()) if (k && typeof k === 'object') return 'object map key'; }
  return null; }
const FAC = new WeakMap();   // template closure -> factory that makes the same arrow function around another Pokemon (weak: a Map kept every template it ever saw alive through these closures, ~700 MB on Caitlin's brawly2.line, 2026-11-28)
const rebuild = (fn, mon) => { let f = FAC.get(fn); if (!f) { f = new Function('return ' + fn.toString()); FAC.set(fn, f); } return f.call(mon); };
function copy(t) {
  const memo = new Map(), sets = t.sets;
  const c = x => { if (x === null || typeof x !== 'object') return x; let y = memo.get(x); if (y !== undefined) return y; if (isShared(x, sets)) return x;
    if (Array.isArray(x)) { const n = x.length; y = new Array(n); memo.set(x, y); for (let i = 0; i < n; i++) if (i in x) y[i] = c(x[i]); return y; }
    const proto = Object.getPrototypeOf(x);
    if (proto === Set.prototype) { y = new Set(); memo.set(x, y); for (const v of x) y.add(c(v)); return y; }
    if (proto === Map.prototype) { y = new Map(); memo.set(x, y); for (const [k, v] of x) y.set(k, c(v)); return y; }
    y = Object.create(proto); memo.set(x, y);
    const ks = Object.keys(x);   // own keys only: the R&B layer puts enumerable keys on the prototypes
    if (proto === Pokemon.prototype) { for (const k of ks) { const v = x[k]; y[k] = typeof v === 'function' && REBUILD.has(k) ? rebuild(v, y) : c(v); } }
    else for (const k of ks) y[k] = c(x[k]);
    return y; };
  return c(t.b); }
// copyShaped: the same copy, with one generated copier per object shape (prototype + own keys), shared by every snapshot: stores with constant
// keys are ~4x cheaper than copy()'s keyed ones (a Pokemon has ~105 keys), and a shape's copier is warm from the first snapshot that has it.
const ARR = (x, c, m) => { const n = x.length, y = new Array(n); m.set(x, y); for (let i = 0; i < n; i++) if (i in x) y[i] = c(x[i]); return y; };
const SETC = (x, c, m) => { const y = new Set(); m.set(x, y); for (const v of x) y.add(c(v)); return y; };
const MAPC = (x, c, m) => { const y = new Map(); m.set(x, y); for (const [k, v] of x) y.set(k, c(v)); return y; };
const SHAPES = new Map(), PROTOS = new Map();
function shapeCopier(proto, keys) {
  let pid = PROTOS.get(proto); if (pid === undefined) PROTOS.set(proto, pid = PROTOS.size);
  const sk = pid + '\u0001' + keys.join('\u0001'); let f = SHAPES.get(sk); if (f) return f;
  const mon = proto === Pokemon.prototype, acc = k => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? '.' + k : '[' + JSON.stringify(k) + ']');
  const body = keys.map(k => (mon && REBUILD.has(k) ? `v = x${acc(k)}; y${acc(k)} = typeof v === 'function' ? R(v, y) : typeof v === 'object' && v !== null ? c(v) : v;` : `v = x${acc(k)}; y${acc(k)} = typeof v === 'object' && v !== null ? c(v) : v;`)).join('\n');
  f = new Function('P', 'R', `return function (x, c, m) { const y = Object.create(P); m.set(x, y); let v;\n${body}\nreturn y; };`)(proto, rebuild);
  SHAPES.set(sk, f); return f; }
function shapes(t) {   // template object -> its copier (objects not in the map are shared)
  const cp = new Map(), st = [t.b];
  while (st.length) { const x = st.pop(); if (cp.has(x)) continue; let kids;
    if (Array.isArray(x)) { cp.set(x, ARR); kids = x; }
    else { const proto = Object.getPrototypeOf(x);
      if (proto === Set.prototype) { cp.set(x, SETC); kids = [...x]; } else if (proto === Map.prototype) { cp.set(x, MAPC); kids = [...x.values()]; }
      else { const ks = Object.keys(x); cp.set(x, shapeCopier(proto, ks)); kids = ks.map(k => x[k]); } }
    for (const v of kids) if (v !== null && typeof v === 'object' && !isShared(v, t.sets) && !cp.has(v)) st.push(v); }
  return cp; }
function copyShaped(t) { const m = new Map(), cp = t.cp || (t.cp = shapes(t));
  const c = x => { if (x === null || typeof x !== 'object') return x; const y = m.get(x); if (y !== undefined) return y; const f = cp.get(x); return f === undefined ? x : f(x, c, m); };
  return c(t.b); }
// Memory: a template ~130 KB plus its copier map; least recently used templates are dropped past TPLMAX (a worker holds ~50 MB at most).
// The warm server's main thread may keep more (setTplMax): --tree restores every node and replays from many snapshots on each save.
const TPL = new Map(); let TPLMAX = 300;
function template(str) { let t = TPL.get(str);
  if (t) { if (t.n !== TPLN) { TPL.delete(str); TPL.set(str, t); t.n = TPLN; } return t; }   // most recent last (re-ordered at most once per 64 new templates)
  const b = restore(typeof str === 'string' ? JSON.parse(str) : str), sets = new Set();
  for (const s of b.sides) { for (const p of s.pokemon) sets.add(p.set); for (const x of s.team || []) if (x && typeof x === 'object') sets.add(x); }
  t = {b, sets, n: TPLN}; t.why = uncopyable(b, sets); TPL.set(str, t); if (TPL.size % 64 === 0) TPLN++;
  while (TPL.size > TPLMAX) TPL.delete(TPL.keys().next().value);
  return t; }
let TPLN = 0;
function restoreFast(str) { const t = template(str); return t.why ? restore(str) : copyShaped(t); }
// the runOne decision loop, for a battle that already exists (sim.js runOne body after setup)
function drive(battle, line, mem) {
  let guard = 0;
  while (!battle.ended && guard++ < 400) {
    const choices = [];
    const r1 = battle.p1.activeRequest, r2 = battle.p2.activeRequest;
    const pol = (r1 && !r1.wait) ? (line.lazyCtx ? (S.ctxTouch(battle), line.lazyCtx(() => S.makeCtx(battle, mem))) : line.policy(S.makeCtx(battle, mem))) : null;   // lazyCtx: the policy builds the context only if it reads it
    if (pol && pol.trust) { TRUST.apply(battle, pol.trust, line.trustDice || {chance: p => battle.randomChance(Math.round(p * 1e6), 1e6), die: n => battle.random(n)}); continue; }   // -> trust <name> (trust.js)
    const p1c = pol !== null ? S.toChoice(battle, pol) : null;
    let p1New = null;
    if (p1c && r1.forceSwitch && r2 && r2.forceSwitch) { const m = /^switch (\d+)/.exec(p1c); if (m) p1New = battle.p1.pokemon[+m[1] - 1]; }
    if (r2 && !r2.wait) choices.push(['p2', r2.forceSwitch ? S.aiSwitchChoice(battle, p1New) : S.aiMoveChoice(battle, mem)]);
    if (p1c) choices.push(['p1', p1c]);
    if (!choices.length) break;
    for (const [s, c] of choices) if (!battle.choose(s, c)) throw new Error(`invalid choice ${s} "${c}" turn ${battle.turn}`);
  }
  return {win: battle.winner === 'Player', ended: battle.ended};
}
// doubles: sim2's loop and per-battle hooks; mem.lastPartner / megaSeen travel on the battle object
const S2 = require(ROOT + '/sim/sim2'), R2 = require(ROOT + '/sim/rnbmod2');
function hook2(b, line) { R2.patchBattle(b, new Set()); S2.rnbRules(b); S2.ownerHooks(b, line); S2.refillHooks(b, line); S2.tagHooks(b, line); return b; }
function mem2(b) { const mem = {warnings: new Set(), notes: [], decisions: [], bugs: new Set(), lastPartner: (b.__pvLP || [null, null]).map(x => x && x.slice())}, all = b.p1.pokemon.concat(b.p2.pokemon); mem.megaSeen = new Set((b.__pvMS || []).map(([s, n]) => b[s].pokemon.find(p => p.set === b[s].team[n]))); return mem; }
function keep2(b, mem) { b.__pvLP = mem.lastPartner; b.__pvMS = [...(mem.megaSeen || [])].filter(Boolean).map(p => [p.side.id, p.side.team.indexOf(p.set)]); }
function drive2(b, line, mem) {
  let guard = 0; const ok = p => !!(p && !p.fainted && p.hp > 0);
  while (!b.ended && guard++ < 400) {
    for (let i = 0; i < 2; i++) { const p = b.p2.active[i]; if (ok(p)) mem.lastPartner[i] = p.getTypes().slice(); }
    const r1 = b.p1.activeRequest, r2 = b.p2.activeRequest, pending = [null, null]; let c1 = null, c2 = null;
    keep2(b, mem);
    if (line._tag && !S2.oursLeft(b)) return {win: false, ended: true};   // a tag battle with our own mons all down is lost, whatever the partner still has
    const pol = r1 && !r1.wait ? !S2.asksUs(b, line) ? [] : line.policy(S2.makeCtx(b, mem)) || [] : null;
    if (pol && pol.trust) { TRUST.apply(b, pol.trust, line.trustDice || {chance: p => b.randomChance(Math.round(p * 1e6), 1e6), die: n => b.random(n)}); continue; }   // -> trust <name> (trust.js)
    if (pol) c1 = S2.toChoice(b, pol, pending);
    if (r2 && !r2.wait) c2 = r2.forceSwitch ? S2.aiSwitchChoices(b, mem, line, pending) : S2.aiMoveChoices(b, mem, line);
    if (c1 === null && c2 === null) break;
    if (c2 !== null && !b.choose('p2', c2)) throw new Error(`invalid AI choice "${c2}" turn ${b.turn}`);
    if (c1 !== null && !b.choose('p1', c1)) throw new Error(`invalid player choice "${c1}" turn ${b.turn}`);
  }
  return {win: b.winner === 'Player' && (!line._tag || S2.oursLeft(b)), ended: b.ended};
}
module.exports = {S2, hook2, mem2, keep2, drive2, snapshot, restore, drive, restoreFast, template, copy, copyShaped, TPL, setTplMax: n => { TPLMAX = n; }};
