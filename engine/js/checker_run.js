// Phase 1 of docs/design/fast_engine.md: tool/checker/prove.js run() on the C++ engine.
// prove.js keeps its own run(); for an eligible run its restore line gets a FACADE battle from open(): a read-only object with the shape
// of a Showdown Battle (sides, pokemon, requests, volatiles, field...) over the engine's state, refreshed after every engine step.
// The checker code that reads the battle (policy, AI glue in sim.js, structure key, fieldReads, events) runs unchanged on it; what
// prove.js gets from its Showdown prototype hooks (dice, EV trace, ACTED, FRD, log lines) comes from the engine's instrumentation.
//   RNB_ENGINE=1        engine for every eligible run (fallback to JS on anything the engine refuses)
//   RNB_ENGINE=shadow   run each eligible run on both, compare every output field and the AI's inputs; the JS result is used
//   RNB_ENGINE_STATS=1  print counters to stderr at exit
//   RNB_ENGINE_LOGCHECK=1  (with RNB_ENGINE=1) run each --tree replay on both and compare what tree.js reads (the log lines readLog reads,
//                          the rolls, AI picks, end state); the JS replay is used, except in a trace walk (the engine's, so the walk goes on
//                          from its tokens; the states after the step are compared too). RNB_ENGINE=shadow does it too
//   RNB_ENGINE_NOWALK=1   the --tree death traces' replays (snapshot replays) on JS, as before the walk tokens
//   RNB_ENGINE_JSDICE=1   every die through the JS callback (prove.js choose()), as before native dice
//   RNB_ENGINE_NOLEAN=1   the AI's turn-start move pick always through sim.js aiMoveChoice (no lean pick from the AI cache)
//   RNB_ENGINE_LEANCHECK=1  every lean pick also made by aiMoveChoice and compared (the full path's pick is used); mismatches: build/shadow/lean_*
//   RNB_ENGINE_ODDSCHECK=1  the turn-start odds and probe picks answered without a run (turnOdds, turnPick) also run and compared (the run's
//                          are used); mismatches: build/shadow/odds_*
//   RNB_ENGINE_NONATIVE=1   no whole runs on the engine (native(): every run opens the facade at its start)
//   RNB_ENGINE_NATIVECHECK=1  every whole native run also runs on the facade path and the results are compared (the facade's are used);
//                          mismatches: build/shadow/native_*
//   RNB_ENGINE_NOAITURN=1   a turn-start AI answer that is not cached is left to the run (no aiTurn compute before it)
'use strict';
const path = require('path'), fs = require('fs');
const ENGDIR = path.join(__dirname, '..');
require('./build').ensureFresh();   // a build the sources moved past (a pull, an edit) is rebuilt before it loads, never run stale (build.js)
if (!fs.existsSync(path.join(ENGDIR, 'data', 'dex.json'))) throw new Error('engine/data/dex.json is missing');
const E = require(path.join(ENGDIR, 'build', 'rnb_engine.node'));
const C = require('./convert');
const CAP = require('./capcore');
const LOGX = require('./logx');

let P = null, L = null, INIT = false, DEXJ = null, IDS = null, EVN = null, NAMES = null;
const OUT = new Int32Array(1 << 16), T = new Int32Array(16), TB = new Int32Array(1 << 12); let VIEW = null;
const MODE_ENV = process.env.RNB_ENGINE || '', SHADOW = MODE_ENV === 'shadow';
const STAT = {opens: 0, steps: 0, dice: 0, ev: 0, ai: 0, runs: 0, engine: 0, fallback: 0, ineligible: 0, snapshots: 0, sharedPreps: 0, preloads: 0, prepKeyed: 0, lean: 0, leanCheck: 0, leanBad: 0, turnOdds: 0, turnPick: 0, oddsCheck: 0, oddsBad: 0, native: 0, nativeCheck: 0, nativeBad: 0, aiTurn: 0, aiTurnMiss: 0, snapIneligible: 0, shadow: 0, shadowBad: 0,
  replays: 0, repEngine: 0, repCheck: 0, repBad: 0, repText: 0, walkSteps: 0, tokOpens: 0, tokJS: 0, walkCheck: 0, walkBad: 0, walkStateBad: 0, reasons: {}};
const why = (k) => { STAT.reasons[k] = (STAT.reasons[k] || 0) + 1; };
class Fallback extends Error {}
const toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const KIND = ['roll', 'sec', 'chance', 'die'];
const STOPS = [null, 'sethp', 'heal', 'move', 'dice', 'side effect'];
const CHOICES = ['', 'start', 'move', 'beforeTurnMove', 'switch', 'instaswitch', 'runSwitch', 'beforeTurn', 'residual', 'pass', 'megaEvo', 'priorityChargeMove'];
const BOOSTS = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];

// ---------------------------------------------------------------- init (first eligible run: the binding's consts are initialized by then)
function srcSet(src, name) {   // a `const NAME = new Set([...])` inside a block of prove.js (not reachable through the binding)
  const m = new RegExp('const ' + name + "\\s*=\\s*new Set\\((\\[[^\\]]*\\])\\)").exec(src); if (!m) throw new Error('engine: ' + name + ' not found in prove.js');
  return new Set(JSON.parse(m[1].replace(/'/g, '"')));
}
function init(dex) {
  E.load(path.join(ENGDIR, 'data', 'dex.json'));
  DEXJ = require(path.join(ENGDIR, 'data', 'dex.json'));
  IDS = {}; for (const k of ['moves', 'species', 'abilities', 'items', 'conditions', 'types']) IDS[k] = Object.keys(DEXJ[k]).sort();
  L = E.ckLayout(); VIEW = new Int32Array(L.VIEW_SIZE); EVN = E.ckEvents();
  const src = fs.readFileSync(P.src, 'utf8'), CH = srcSet(src, 'CH'), HPBP = srcSet(src, 'HPBP');
  const {INERT, PINCH, HALF, QUART} = P, readsHP = P.readsHP;
  const nA = IDS.abilities.length + 1, nI = IDS.items.length + 1, nC = IDS.conditions.length + 1, nM = IDS.moves.length + 1;
  const ability = new Uint8Array(nA), abilityPinch = new Int8Array(nA).fill(-1), item = new Uint8Array(nI), healCH = new Uint8Array(nI);
  const cond = new Uint8Array(nC), moveCond = new Uint8Array(nM), move = new Uint8Array(nM), stopMove = new Uint8Array(nM);
  const F = (id, o) => (readsHP(o) ? 1 : 0) | (INERT.has(id) ? 2 : 0) | (HALF.has(id) ? 4 : 0) | (QUART.has(id) ? 8 : 0);
  const DF = o => P.deferFlags(o) << 4;   // prove.js deferHit's bits (hooks.h FF_DFT / FF_DFS / FF_DFA)
  IDS.abilities.forEach((id, i) => { ability[i + 1] = F(id, dex.abilities.getByID(id)) | DF(dex.abilities.getByID(id)); const t = PINCH.get(id); if (t) abilityPinch[i + 1] = IDS.types.indexOf(toID(t)) + 1; });
  IDS.items.forEach((id, i) => { item[i + 1] = F(id, dex.items.getByID(id)) | DF(dex.items.getByID(id)); healCH[i + 1] = CH.has(id) ? 1 : 0; });
  IDS.conditions.forEach((id, i) => { cond[i + 1] = F(id, dex.conditions.getByID(id)) | DF(dex.conditions.getByID(id)); });
  cond[0] = F('fnt', dex.conditions.getByID('fnt'));   // status 'fnt' (hooks.cpp reads cond[0] for it)
  IDS.moves.forEach((id, i) => { const m = dex.moves.get(id); move[i + 1] = F(id, m) | (P.deferMove(m) ? 16 : 0) | (P.DEFER_COUNTERS.includes(m.id) ? 32 : 0); moveCond[i + 1] = F(id, dex.conditions.getByID(id)) | DF(dex.conditions.getByID(id));
    stopMove[i + 1] = (m.drain || m.recoil || m.mindBlownRecoil || m.damageCallback || HPBP.has(m.id)) ? 1 : 0; });
  // rnbmod romAiProbe's move effects (D.ROM_MOVES: 1 ENDURE, 2 a PROTECT that counts, 3 ATTRACT); none with RNB_TOXPROBE_OFF (the probe's switch)
  const D = require(path.join(P.ROOT, 'lib', 'data')), romEff = new Uint8Array(nM), RE = {ENDURE: 1, PROTECT: 2, ATTRACT: 3};
  if (!process.env.RNB_TOXPROBE_OFF) IDS.moves.forEach((id, i) => { const rm = D.ROM_MOVES && D.ROM_MOVES[id], e = rm && RE[rm.effect];
    if (e && !(e === 2 && ['wideguard', 'quickguard', 'craftyshield'].includes(id))) romEff[i + 1] = e; });
  E.ckInit({ability, abilityPinch, item, cond, moveCond, move, healCH, stopMove, romEff, defer: P.NODEFER ? 0 : 1, out: OUT, view: VIEW, t: T, tape: TB, dice});
  NAMES = {move: IDS.moves.map(id => dex.moves.get(id).name), item: IDS.items.map(id => dex.items.getByID(id).name), type: IDS.types.map(id => dex.types.get(id).name),
    ability: IDS.abilities.map(id => dex.abilities.getByID(id).name)};
  RCTX.ids = IDS; RCTX.names = NAMES; RCTX.VMOVE = L.VMOVE;
  INIT = true; if (E.ckMem) SNAPMAX = Math.max(2000, Math.floor(SNAPBYTES / E.ckMem()[1]));
}

// ---------------------------------------------------------------- dice: prove.js choose()'s answers (same labels as its PRNG patch)
// Native dice (the default): open() hands the run's tape to the engine (ckTape) and the engine resolves each die as choose() does, writing
// an O_DIE record; drain() turns them into REC entries, as choose() would have pushed them. A die choose() would throw at (a probe's Stop,
// a value out of range) stops the step with the state at that die (status 4), and stopDie() asks choose() for it, which throws the same.
// The callback (dice below, one JS call per die) serves RND runs, a SENDIN choice, a binding without the tape getters, RNB_ENGINE_JSDICE=1.
function effObj(k, id) {   // battle.effect for dieName()
  const dex = FB.dex; if (!k || !id) return {id: ''};
  if (k === 1) return dex.moves.get(IDS.moves[id - 1]);
  if (k === 2) return dex.abilities.getByID(IDS.abilities[id - 1]);
  if (k === 3) return dex.items.getByID(IDS.items[id - 1]);
  if (k === 4) return dex.conditions.getByID(IDS.conditions[id - 1]);
  if (k === 5) return dex.conditions.getByID(id & L.VMOVE ? IDS.moves[(id & ~L.VMOVE) - 1] : IDS.conditions[id - 1]);
  if (k === 7) return dex.conditions.getByID(['', 'drain', 'recoil', 'confusion'][id] || '');
  return {id: ''};
}
let DW = null, DL = null;   // dieSpec's results: choose()'s weights and label function for a die
function dieSpec(kind, n, a, b, moveId, crit, effK, effId, evId) {
  const m = moveId ? {name: NAMES.move[moveId - 1], critRatio: crit} : null; let w = null, label;
  if (kind === 0 && a === -3) { const at = 2 + b, n2 = OUT[at], k = OUT[at + 1], den = 16 ** k, vals = outArr(at + 2 + n2, at + 2 + 2 * n2); w = outArr(at + 2, at + 2 + n2).map(c => c / den); label = v => `${m.name} ${k} hits +${vals[v]}`; }   // moves.cpp deferHit: a multi-hit total (its O_DIEW record at b)
  else if (kind === 0) label = v => 'roll ' + v;
  else if (kind === 1) { if (a < 0) { w = [0.11, 0.10, 0.09, 0.70]; label = v => ['Effect Spore sleep', 'Effect Spore paralysis', 'Effect Spore poison', ''][v]; } else { const p = b > 0 ? 1 - (1 - a / 100) ** b : a / 100; w = [p, 1 - p]; label = v => (v ? '' : b > 0 ? `${m.name} flinch` : `${m.name} secondary ${a}%`); } }
  else if (kind === 2 && a < 0) { const p = -a / b; w = [p, 1 - p]; label = v => (v ? '' : m.name + ' crit'); }   // moves.cpp critDie
  else if (kind === 2) { const p = a / b; w = [p, 1 - p]; FB.effect = effObj(effK, effId); FB.event = {id: evId >= 0 ? EVN[evId] : ''}; label = v => `${b === 100000 ? P.chanceLabel(m, a / 1000, 100, v) : P.chanceLabel(m, a, b, v)}`; }   // (100000: a fractional accuracy, moves.cpp Triple Kick / Axel)
  else if (a === -2) { w = [0.35, 0.35, 0.15, 0.15]; label = v => `die ${[2, 3, 4, 5][v]} (of 2/3/4/5)`; }   // moves.cpp: a 2-5 hit move's hit count (prove.js PRNG.prototype.sample)
  else label = v => `die ${v}/${n}`;
  DW = w; DL = label;
}
function dice(kind, n, a, b, moveId, crit, effK, effId, evId) {
  dieSpec(kind, n, a, b, moveId, crit, effK, effId, evId);
  STAT.dice++; const v = P.choose(n, DW, KIND[kind], DL);
  const rec = P.REC; T[0] = rec[rec.length - 1].t;
  return v;
}
function dieRec(kind, n, a, b, moveId, crit, effK, effId, evId, t, v) {   // an O_DIE record: the REC entry choose() pushes
  dieSpec(kind, n, a, b, moveId, crit, effK, effId, evId);
  STAT.dice++; P.REC.push({at: null, mv: undefined, n, w: DW, kind: KIND[kind], t, v, label: DL ? DL(v) : ''});
}
function stopDie() {   // status 4: the die the engine stopped at, through choose() (which throws there: the Stop of a probe, or out of range)
  const pos = T[13]; if (P.POS !== pos) throw new Error('engine: stopped at die ' + pos + ' but POS is ' + P.POS);
  dieSpec(T[4], T[5], T[6], T[7], T[8], T[9], T[10], T[11], T[12]);
  STAT.dice++; P.choose(T[5], DW, KIND[T[4]], DL);
  throw new Error('engine: choose() went on at the die the engine stopped at (' + KIND[T[4]] + ' at ' + pos + ')');
}
// the run's tape for native dice (open / tokOpen): off for RND runs and anything the int32 buffer cannot carry exactly
let DICEN = false, NATIVEOK = false; const JSDICE = process.env.RNB_ENGINE_JSDICE === '1';
function tapeSetup() {
  DICEN = false; if (!NATIVEOK || JSDICE || P.RND) return;
  const t = P.TAPE, rv = P.ROLLV, pr = P.PROBE; if (t.length + 2 * rv.size > TB.length || pr !== (pr | 0)) return;
  let k = 0; for (let i = 0; i < t.length; i++) { const x = t[i]; if (x !== (x | 0)) return; TB[k++] = x; }
  for (const [q, v] of rv) { if (q !== (q | 0) || q < 0 || v !== (v | 0)) return; TB[k++] = q; TB[k++] = v; }
  E.ckTape(t.length, rv.size, pr, P.EXACT ? 1 : 0); DICEN = true;
}

// ---------------------------------------------------------------- the facade
let DBLF = false;   // the facade holds a doubles battle
const VOLSTATE = new Map();   // vid -> {id, name}
function volName(vid) { let e = VOLSTATE.get(vid); if (!e) { const id = vid & L.VMOVE ? IDS.moves[(vid & ~L.VMOVE) - 1] : IDS.conditions[vid - 1]; e = {id, name: FB.dex.conditions.getByID(id).name}; VOLSTATE.set(vid, e); } return e; }
const slotName = s => 'p' + ((s & 1) + 1) + String.fromCharCode(97 + (s >> 1));
class FMon {
  constructor(battle, side, ti) { this.battle = battle; this.side = side; this.ti = ti; this.boosts = {atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0}; this.moveSlots = []; this.__rnbTouched = new Set(); }
  getItem() { return this.battle.dex.items.getByID(this.item); }
  getAbility() { return this.battle.dex.abilities.getByID(this.ability); }
  getStatus() { return this.battle.dex.conditions.getByID(this.status); }
  getTypes() { return this.etypes.slice(); }   // Pokemon.getTypes(): the Type event's result (Roost drops Flying); .types = the stored types
  hasType(t) { const ty = this.etypes; if (typeof t === 'string') return ty.includes(t); for (const x of t) if (ty.includes(x)) return true; return false; }
  ignoringAbility() { return this.__ignA; }   // (checker.cpp M_IGN: the engine's answers)
  ignoringItem() { return this.__ignI; }
  hasAbility(a) { if (this.ignoringAbility()) return false; return Array.isArray(a) ? a.map(toID).includes(this.ability) : toID(a) === this.ability; }
  hasItem(i) { if (Array.isArray(i) ? !i.map(toID).includes(this.item) : toID(i) !== this.item) return false; return !this.ignoringItem(); }
  getSlot() { return this.side.id + (DBLF && this.position === 1 ? 'b' : 'a'); }
  toString() { return this.getSlot() + ': ' + this.name; }
  sethp(d) { if (!this.hp) return 0; if (Math.min(Math.max(1, Math.trunc(d)), this.maxhp) !== this.hp) throw new Error('engine facade: sethp (open() sets the HP)'); return 0; }
}
class FSide {
  constructor(battle, s) { this.battle = battle; this.s = s; this.id = 'p' + (s + 1); this.sideConditions = {}; this.slotConditions = [{}, {}]; this.mons = []; this.pokemon = []; this.active = [null]; this.__rnbRetalTimer = undefined; }
}
class FBattle {
  constructor() {
    this.__isFacade = true; this.gameType = 'singles'; this.gen = 8; this.p1 = new FSide(this, 0); this.p2 = new FSide(this, 1); this.p1.foe = this.p2; this.p2.foe = this.p1; this.sides = [this.p1, this.p2];
    this.field = {weather: '', terrain: '', weatherState: {id: '', effectOrder: 0}, terrainState: {id: '', effectOrder: 0}, pseudoWeather: {}};
    this.queue = {list: [], peek() { return this.list[0]; }}; this.effect = {id: ''}; this.event = {id: ''}; this.activeMove = null; this.lines = []; this.st = null; this.mfl = 0;
    const self = this; this.log = {get length() { return self.st.logLen + self.lines.length; }, slice(k) { return self.logSlice(k); }};
    this.__bf = undefined; this.win = undefined;   // sim.js bfState sets them per run; setup() clears them (no delete: see refresh)
  }
  add() {}
  __mfl() { return [undefined, 'you', 'ai', 'none'][this.mfl]; }
  choose(sid, c, defer) {   // defer: another choice follows at once (drive), so the facade is refreshed after that one only
    const s = sid === 'p1' ? 0 : 1, nat = DICEN && !P.SENDIN, flags = (P.EV ? 1 : 0) | (P.MODE === 'model' ? 2 : 0) | (FULL ? 4 : 0) | (nat ? 8 : 0); let st;
    STAT.steps++; try { st = E.ckStep(s, c, P.POS, flags); } finally { drain(); if (nat) P.POS = OUT[1]; if (!defer || st !== 0) refresh(); }
    if (st === 4) stopDie();
    if (st !== 0) { const u = st === 1 ? 'choice refused: ' + sid + ' ' + c : st === 3 ? 'output overflow' : E.ckUnsupported() || 'engine error'; why(u); throw new Fallback(u); }
    if (FBTEST && ++FBN % FBTEST === 0) { why('RNB_ENGINE_TEST_FALLBACK'); throw new Fallback('test'); }   // a forced mid-run fallback (the rerun on JS must give the same report)
    return true;
  }
  logSlice(k) {   // battle.log lines the checker reads (Line v2 step events; with FULL, every line tree.js readLog reads), rendered from the LOG / LOGX records
    const base = this.st.logLen, r = renderLines(this.lines);
    if (k < base && !this.st.snap) throw new Fallback('the log before a walk token');   // a token's state has no Showdown log of its own
    return k >= base ? r.slice(k - base) : JSON.parse(this.st.snap).log.slice(k).concat(r);
  }
}
const FB = new FBattle(); const FBTEST = +process.env.RNB_ENGINE_TEST_FALLBACK || 0; let FBN = 0;
// the facade's log records as battle.log lines (logx.js; RCTX: the snapshot's mons and dex, the engine's id tables)
const RCTX = {mons: null, dex: null, ids: null, names: null, VMOVE: 0};
const renderLines = recs => LOGX.renderLines(recs, RCTX);
// per snapshot (keyed by the snapshot string, the checker's identity for a state): the static data (sets, names, dex) from a restored JS
// battle, and the engine state id. key: the snapshot's content id when prove.js knows one (the main thread's, the same in every thread):
// the first thread that preps a snapshot publishes its engine state and static data (ckShare), the others copy them (ckShared) instead of
// parsing and restoring the snapshot again (~2 ms; 3-4 workers run each snapshot). RNB_ENGINE_NOSHAREPREP=1: every thread its own
let SNAPS = new Map(), DEX0 = null, DEXF = '', SHAREOK = true; const NOSHARE = process.env.RNB_ENGINE_NOSHAREPREP === '1';
// The registry (ckReg, ckShared) keeps one Battle per snapshot in native memory; ckClear frees it and restarts the ids at 0, so every JS holder of
// an id (SNAPS, TURN) goes with it. Capped by bytes (~64 MB of states per isolate), and emptied by the server's trims (API trim).
let SNAPMAX = 20000; const SNAPBYTES = 64e6;
function clearStates() { E.ckClear(); SNAPS = new Map(); TURN = new Map(); }
const fmtOf = b => b.format.id + '|' + b.dex.currentMod;
const cidKey = k => (typeof k === 'string' && k.length === 29 && k.charCodeAt(28) === 124 ? k : null);   // prove.js CKEY: a content id (sha1 base64, 28) + '|'
function prep(snap, key) {
  let e = SNAPS.get(snap); if (e !== undefined) return e;
  if (SNAPS.size > SNAPMAX) clearStates();
  if (key && DEX0 && SHAREOK && !NOSHARE) { const x = E.ckShared(key); e = x && sharedEntry(snap, x[0], x[1]); if (e) { STAT.sharedPreps++; SNAPS.set(snap, e); return e; } }
  const ps = JSON.parse(snap), b = P.SN.restore(Object.assign({}, ps, {log: ps.log.slice()}));
  if (!INIT) init(b.dex);
  if (!DEX0) { DEX0 = b.dex; DEXF = fmtOf(b); } else if (b.dex !== DEX0 && fmtOf(b) === DEXF) SHAREOK = false;   // one dex per format, or no sharing
  e = null; const st = stateOf(b);
  if (st.why) { STAT.snapIneligible++; why('snapshot: ' + st.why); }
  else {
    e = entryOf(snap, E.ckReg(st.json), ps.log.length, b); STAT.snapshots++;
    if (key && SHAREOK && !NOSHARE && b.dex === DEX0) { STAT.prepKeyed++; publish(key, e, b); }
  }
  SNAPS.set(snap, e); return e;
}
const entryOf = (snap, id, logLen, b) => ({id, snap, logLen, dex: b.dex, n1: b.p1.team.length, sides: [b.p1, b.p2].map(sd => ({name: sd.name, team: sd.team,
  mons: sd.team.map(set => { const p = sd.pokemon.find(q => q.set === set); return {set, name: p.name, gender: p.gender, level: p.level, hpType: p.hpType, baseSpecies: p.baseSpecies, details: p.details}; })})),
  weatherState: b.field.weatherState, terrainState: b.field.terrainState, aiSendN: b.__aiSendN, pvLP: b.__pvLP, pvMS: b.__pvMS});   // (__pvLP, __pvMS: snap.js keep2, doubles)
// prove.js repOut: a snapshot a JS run just made, with its restored battle at hand (the fast-restore template, read only): its engine state
// for every thread now, before the next step's tasks reach the workers (they would each prep it at once)
function preload(snap, key, getB) { try { preload0(snap, key, getB); } catch (e) { STAT.preloadErr = (STAT.preloadErr || 0) + 1; } }   // (never the JS run's problem)
function preload0(snap, key, getB) {
  if (!cidKey(key) || NOSHARE || !SHAREOK || MODE_ENV === 'js' || SNAPS.has(snap) || !planOK()) return;
  const b = getB(); if (!b) return;
  if (!INIT) init(b.dex);
  if (!DEX0) { DEX0 = b.dex; DEXF = fmtOf(b); } else if (b.dex !== DEX0) { if (fmtOf(b) === DEXF) SHAREOK = false; return; }
  const st = stateOf(b); if (st.why) return;   // (a thread that runs it finds out itself)
  if (SNAPS.size > SNAPMAX) clearStates();
  const e = entryOf(snap, E.ckReg(st.json), b.log.length, b), js = publish(key, e, b); STAT.snapshots++; STAT.preloads++;
  if (js) SNAPS.set(snap, sharedEntry(snap, e.id, js));   // (its own objects, not the template's)
}
// what ckShare carries for the JS side: plain data that survives JSON exactly (checked), the species as ids of this dex's own objects
const jsonExact = (x, y) => { if (x === y) return !(x === 0 && 1 / x < 0);   // -0 comes back 0
  if (typeof x !== 'object' || x === null || typeof y !== 'object' || y === null || Array.isArray(x) !== Array.isArray(y)) return false;
  if (!Array.isArray(x) && Object.getPrototypeOf(x) !== Object.prototype) return false;
  const kx = Object.keys(x), ky = Object.keys(y); if (kx.length !== ky.length) return false;
  for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i] || !jsonExact(x[kx[i]], y[ky[i]])) return false; return true; };
function publish(key, e, b) {
  for (const sd of e.sides) for (const m of sd.mons) if (!m.baseSpecies || DEX0.species.get(m.baseSpecies.id) !== m.baseSpecies) return null;
  const o = {fmt: DEXF, logLen: e.logLen, n1: e.n1, sides: e.sides.map(sd => ({name: sd.name, team: sd.team, mons: sd.mons.map(m => ({name: m.name, gender: m.gender, level: m.level, hpType: m.hpType,
    baseSpecies: m.baseSpecies.id, details: m.details}))})), weatherState: e.weatherState, terrainState: e.terrainState, aiSendN: e.aiSendN, pvLP: e.pvLP, pvMS: e.pvMS};
  let js; try { js = JSON.stringify(o); } catch (err) { return null; }   // (a reference cycle: this snapshot stays per thread)
  if (!jsonExact(o, JSON.parse(js))) return null;
  E.ckShare(key, e.id, js); return js;
}
function sharedEntry(snap, id, js) {
  const o = JSON.parse(js); if (o.fmt !== DEXF) return null;
  return {id, snap, logLen: o.logLen, dex: DEX0, n1: o.n1, sides: o.sides.map(sd => ({name: sd.name, team: sd.team, mons: sd.mons.map((m, k) => ({set: sd.team[k], name: m.name, gender: m.gender,
    level: m.level, hpType: m.hpType, baseSpecies: DEX0.species.get(m.baseSpecies), details: m.details}))})), weatherState: o.weatherState, terrainState: o.terrainState, aiSendN: o.aiSendN, pvLP: o.pvLP, pvMS: o.pvMS};
}
// What the engine lacks is refused where it matters, turn by turn (capcore.js says what it lacks):
// - a mon whose ability or item is not ported (or a foe that can mega evolve, or a move whose choice rule is not ported: Belch) cannot be in play:
//   a snapshot with it active runs on JS, and a run in which it comes in falls back to JS (battle.h Mon.unported, flow.cpp switchIn);
// - a move that is not ported is refused when it is chosen (flow.cpp choose): that run falls back to JS.
// So a fight with a few unported effects runs on the engine except for the turns that have them. monBad: cached by what it reads.
const BADM = new Map();
function monBad(p, foe) {
  const s = {species: p.species.id === p.baseSpecies.id ? p.set.species : p.species.name, ability: toID(p.ability), item: toID(p.item), nature: p.set.nature, moves: p.moveSlots.map(m => m.id)};
  const key = foe + '|' + s.species + '|' + s.ability + '|' + p.baseAbility + '|' + (p.canMegaEvo || '') + '|' + s.item + '|' + s.nature + '|' + s.moves; let r = BADM.get(key); if (r !== undefined) return r;
  const D = require(path.join(P.ROOT, 'lib', 'data')), mab = p.canMegaEvo ? [toID(p.battle.dex.species.get(p.canMegaEvo).abilities['0'])] : [], sets = [...new Set([s.ability, toID(p.baseAbility), ...mab])].map(ability => Object.assign({}, s, {ability, moves: []}));
  r = CAP.checkSets(foe ? sets : [], foe ? [] : sets, 'Singles', D, E).concat(E.capability([], [], s.moves).filter(x => /^m:.* on(Foe)?DisableMove$/.test(x)));
  BADM.set(key, r = r[0] || ''); return r;
}
// the engine's state of a snapshot's battle with its unported mons marked; or why this snapshot runs on JS (a string)
function stateOf(b) {
  const probs = C.problems(b, E); if (probs.length) return {why: probs[0]};
  // a two-trainer double: each slot refills from its own trainer's bench (sim2.js refillHooks; b may be a shared template, so only for toState)
  const l = P.line, own = P.DBL && l._isT1 && !b.__rnbSlotOwnerIsT1; if (own) b.__rnbSlotOwnerIsT1 = p => l._isT1(l._p2[b.p2.team.indexOf(p.set)]);
  let st; try { st = C.toState(b); } finally { if (own) delete b.__rnbSlotOwnerIsT1; }
  for (const sd of b.sides) for (const p of sd.pokemon) { const bad = monBad(p, sd.n === 1); if (!bad) continue;
    if (p.isActive && p.hp > 0 && !p.fainted) return {why: bad}; st.sides[sd.n].mons[p.side.team.indexOf(p.set)].unported = true; }
  return {json: JSON.stringify(st)};
}
// what a plan's fight needs that the engine lacks (the notice): the foes' effects and those of ours the plan can use
const CALLERS = new Set(['sleeptalk', 'assist', 'metronome', 'copycat', 'mirrormove', 'mefirst', 'naturepower']);
function usedMoves() { const pl = P.PLAN, u = new Set(); for (const c of pl.cases) for (const q of c.acts) if (q.kind === 'move' && q.move) u.add(toID(q.move)); return u; }
function partyProblems(p1, p2) {
  if (!INIT) { E.load(path.join(ENGDIR, 'data', 'dex.json')); }
  const sets = list => list.map(s => ({species: s.species, ability: toID(s.ability), item: toID(s.item || ''), moves: (s.moves || []).map(toID), nature: s.nature}));
  let a = sets(p1); const b = sets(p2), used = usedMoves();
  if (![...used].some(m => CALLERS.has(m))) a = a.map(s => Object.assign({}, s, {moves: s.moves.filter(m => used.has(m))}));
  return CAP.checkSets(b, a, 'Singles', require(path.join(P.ROOT, 'lib', 'data')), E);
}
function setup(e) {   // bind the facade to a snapshot's static data
  DBLF = !!P.DBL; FB.gameType = DBLF ? 'doubles' : 'singles'; FB.__pvLP = e.pvLP; FB.__pvMS = e.pvMS;
  FB.st = e; FB.dex = e.dex; FB.field.weatherState = e.weatherState; FB.field.terrainState = e.terrainState; FB.__aiSendN = e.aiSendN; FB.__bf = undefined; FB.win = undefined;
  FB.monsByIdx = [];
  for (let s = 0; s < 2; s++) { const sd = FB.sides[s], st = e.sides[s]; sd.name = st.name; sd.team = st.team;
    while (sd.mons.length < st.mons.length) sd.mons.push(new FMon(FB, sd, sd.mons.length)); sd.mons.length = st.mons.length;
    st.mons.forEach((m, i) => { const p = sd.mons[i]; p.set = m.set; p.name = m.name; p.gender = m.gender; p.level = m.level; p.hpType = m.hpType; p.baseSpecies = m.baseSpecies; p.details = m.details; FB.monsByIdx.push(p); }); }
  FB.lines = []; FB.psLike = {log: {length: e.logLen}}; RCTX.mons = FB.monsByIdx; RCTX.dex = e.dex;
}
const SPECIES = new Map(), MOVEO = new Map(), TYPES = new Map();
function speciesOf(id) { let o = SPECIES.get(id); if (!o) SPECIES.set(id, o = FB.dex.species.get(IDS.species[id - 1])); return o; }
function moveOf(id) { let o = MOVEO.get(id); if (!o) { const m = FB.dex.moves.get(IDS.moves[id - 1]); MOVEO.set(id, o = {id: m.id, name: m.name, target: m.target}); } return o; }
const idOf = (list, i) => (i > 0 ? list[i - 1] : '');
function refresh() {
  E.ckView(); const v = VIEW;
  FB.turn = v[L.H_TURN]; FB.midTurn = !!v[L.H_MIDTURN]; FB.ended = !!v[L.H_ENDED]; const w = v[L.H_WINNER];
  FB.winner = w === 0 ? FB.p1.name : w === 1 ? FB.p2.name : w === 2 ? '' : undefined;
  { const wi = v[L.H_WEATHER], w0 = wi ? IDS.conditions[wi - 1] : '', ws = {id: w0}; if (v[L.H_WFLAGS] & 1) ws.effectOrder = v[L.H_WORDER]; if (v[L.H_WSLOT] >= 0) ws.sourceSlot = slotName(v[L.H_WSLOT]);
    if (v[L.H_WDUR] >= 0) ws.duration = v[L.H_WDUR]; FB.field.weather = w0; FB.field.weatherState = ws; }
  { const np = v[L.PW_OFF], pw = {}; for (let k = 0, q = L.PW_OFF + 1; k < np; k++, q += L.PW_SZ) { const id = volName(v[q]).id, c = {id, effectOrder: v[q + 1]}; if (v[q + 2] >= 0) c.duration = v[q + 2]; if (v[q + 3] >= 0) c.sourceSlot = slotName(v[q + 3]); if (v[q + 4]) c.multiplier = v[q + 4]; pw[id] = c; }
    FB.field.pseudoWeather = pw; }
  { const ti = v[L.H_TERRAIN], t0 = ti ? IDS.moves[ti - 1] : '', ts = {id: t0, effectOrder: 0}; if (ti && v[L.H_TDUR] >= 0) ts.duration = v[L.H_TDUR]; FB.field.terrain = t0; FB.field.terrainState = ts; }
  FB.requestState = ['', 'move', 'switch'][v[L.H_REQSTATE]]; FB.mfl = v[L.H_MFL];
  const nq = v[L.H_NQ], list = FB.queue.list; list.length = 0;
  for (let i = 0; i < nq; i++) { const q = L.Q_OFF + i * L.Q_SZ, r = v[q + 2]; list.push({choice: CHOICES[v[q]], move: v[q + 1] ? moveOf(v[q + 1]) : undefined, pokemon: r >= 0 ? FB.sides[(r / 6) | 0].mons[r % 6] : undefined, targetLoc: v[q + 3]}); }
  for (let s = 0; s < 2; s++) {
    const sd = FB.sides[s], o = L.SIDE_OFF + s * L.S_SIZE, n = v[o + L.S_N];
    for (let i = 0; i < n; i++) { const p = sd.mons[i], d = p.__vb === undefined ? -1 : v[L.DIRTY_OFF + s * 6 + i]; if (d !== 0) refreshMon(p, L.MON_OFF + (s * 6 + i) * L.M_SIZE, d); }
    sd.pokemon = []; for (let i = 0; i < n; i++) sd.pokemon.push(sd.mons[v[o + L.S_ORDER + i]]);
    const act = v[o + L.S_ACTIVE]; sd.active = [act >= 0 ? sd.mons[act] : null]; if (DBLF) { const a2 = v[o + L.S_ACTIVE2]; sd.active.push(a2 >= 0 ? sd.mons[a2] : null); }
    sd.pokemonLeft = v[o + L.S_LEFT]; const ft = v[o + L.S_FAINTED_THIS], fl = v[o + L.S_FAINTED_LAST];
    sd.faintedThisTurn = ft >= 0 ? sd.mons[ft] : null; sd.faintedLastTurn = fl >= 0 ? sd.mons[fl] : null;
    const rt = v[o + L.S_RETAL]; sd.__rnbRetalTimer = rt === -128 ? undefined : rt;   // (undefined, not delete: delete turns the object into a slow dictionary)
    const sc = {}; for (let k = 0, q = o + L.S_CONDS; k < v[o + L.S_NCOND]; k++, q += L.C_SIZE) { const id = volName(v[q]).id, c = {id, effectOrder: v[q + 1]};
      if (v[q + 2] >= 0) c.duration = v[q + 2]; if (v[q + 3] >= 0) c.sourceSlot = slotName(v[q + 3]); if (v[q + 4]) c.layers = v[q + 4]; sc[id] = c; }
    sd.sideConditions = sc;
    sd.activeRequest = requestOf(sd, o);
  }
  { const x = v[L.H_XTRA], lu = x >> 2; FB.__rnbLastUsedMove = lu ? IDS.moves[lu - 1] : '';   // what the structure key also reads (prove.js xtra) and the AI (Wish pending)
    if ((x & 1) || FB.__xm) { FB.__xm = !!(x & 1); FB.monsByIdx.forEach((p, i) => { const q = L.XM_OFF + p.side.s * 6 * L.XM_SZ + p.ti * L.XM_SZ; p.__rnbLoweredTurn = v[q] ? FB.turn : -1; p.__atk = [1, 3].map(k => (v[q + k] || v[q + k + 1] ? [v[q + k] - 1, v[q + k + 1]] : null));
      p.__rnbInherit = v[q + 5] ? {idx: v[q + 5] - 2} : undefined;
      p.__x2 = {raised: !!v[q + 6], wt: v[q + 7], st: v[q + 8] ? [0, 1, 2, 3, 4].map(k => v[q + 8 + k]).join('.') : '', ltm: [0, 1, 2, 3, 4].map(k => idOf(IDS.moves, v[q + 13 + k]))}; }); }
    if ((x & 2) || FB.__xs) { FB.__xs = !!(x & 2); const pend = []; for (const sd of FB.sides) sd.slotConditions = [{}, {}];
      for (let i = 0, q = L.XS_OFF + 1; i < v[L.XS_OFF]; i++, q += L.XS_SZ) { const id = volName(v[q]).id, bid = v[q + 1], c = {id, effectOrder: v[q + 19], source: FB.sides[(v[q + 3] / 6) | 0].mons[v[q + 3] % 6]};
        if (id === 'futuremove') c.endingTurn = v[q + 4]; if (id === 'wish') { c.startingTurn = v[q + 4]; c.hp = v[q + 5] / 2; } if (v[q + 6]) c.move = IDS.moves[v[q + 6] - 1];
        if (v[q + 7]) c.__rnbSnap = {boosts: Object.fromEntries(BOOSTS.map((k, j) => [k, v[q + 8 + j]])), types: [15, 16].filter(j => v[q + j]).map(j => NAMES.type[v[q + j] - 1]), status: idOf(IDS.conditions, v[q + 17]), item: idOf(IDS.items, v[q + 18])};
        if (v[q + 2]) pend.push({side: FB.sides[bid & 1], pos: bid >> 1, state: c}); else FB.sides[bid & 1].slotConditions[bid >> 1][id] = c; }
      FB.__rnbFSPending = pend; } }
}
function requestOf(sd, o) {
  const v = VIEW, k = v[o + L.S_REQ]; if (!k) return null; if (k === 3) return {wait: true};
  if (k === 2) return {forceSwitch: DBLF ? [!!v[o + L.S_REQ_FORCE], !!v[o + L.S_REQ2_FORCE]] : [true]};
  return {active: DBLF ? [slotReq(sd.active[0], o), slotReq(sd.active[1], o + L.S_REQ2 - L.S_REQ)] : [slotReq(sd.active[0], o)]};
}
function slotReq(act, o) {   // one slot's move request (the second slot's block has the same layout: S_REQ2)
  if (!act) return null; const v = VIEW, n = v[o + L.S_REQ_N]; let moves;
  if (v[o + L.S_REQ_LOCKED]) { const k0 = v[o + L.S_REQ_SLOT]; if (k0 >= 0) { const ms = act.moveSlots[k0]; moves = [{move: ms.move, id: ms.id}]; } else { const m = moveOf(v[o + L.S_REQ_LOCKEDMOVE]); moves = [{move: m.name, id: m.id}]; } }
  else if (!n) moves = [{move: 'Struggle', id: 'struggle', target: 'randomNormal', disabled: false}];
  else { moves = []; for (let i = 0; i < n; i++) { const ms = act.moveSlots[v[o + L.S_REQ_SLOT + i]];
    moves.push({move: ms.id === 'hiddenpower' ? 'Hidden Power ' + act.hpType : ms.move, id: ms.id, pp: ms.pp, maxpp: ms.maxpp, target: ms.target, disabled: !!v[o + L.S_REQ_DIS + i]}); } }
  const a = {moves}; if (v[o + L.S_REQ_TRAPPED]) a.trapped = true; else if (v[o + L.S_REQ_MAYBETRAPPED]) a.maybeTrapped = true;
  if (v[o + L.S_REQ_CANMEGA]) a.canMegaEvo = true;
  return a;
}
// the field groups of a mon's view block (checker.cpp G_*): the view says which changed since the view before; a facade mon seen first gets all
const G_SPEC = 1, G_HP = 2, G_STATUS = 4, G_BOOSTS = 8, G_ITEMS = 16, G_FLAGS = 32, G_TYPES = 64, G_MOVES = 128, G_VOLS = 256;
function refreshMon(p, m, d) {   // d: the changed groups (-1 all); the fields of the others are what this block gives them already
  const v = VIEW; p.__vb = undefined; const alive0 = p.hp > 0;
  if (d & G_SPEC) { p.species = speciesOf(v[m + L.M_SPECIES]); p.baseSpecies = speciesOf(v[m + L.M_BASESPECIES]); } if (d & G_HP) p.hp = v[m + L.M_HP]; if (d & G_SPEC) p.maxhp = v[m + L.M_MAXHP];
  // a new version of the fields prove.js skey reads (it keeps its part of the key per version): every group but the HP, which it reads only
  // as alive or fainted
  if ((d & ~G_HP) || (p.hp > 0) !== alive0) p.__ver = (p.__ver | 0) + 1;
  if (d & G_STATUS) { const st = v[m + L.M_STATUS]; p.status = st < 0 ? 'fnt' : idOf(IDS.conditions, st);
    const ss = {id: st < 0 ? 'fnt' : p.status, effectOrder: v[m + L.M_ST_ORDER]}, sf = v[m + L.M_ST_FLAGS];
    if (sf & 2) ss.startTime = v[m + L.M_ST_START]; if (sf & 1) ss.time = v[m + L.M_ST_TIME]; if (sf & 4) ss.stage = v[m + L.M_ST_STAGE]; if (v[m + L.M_ST_DUR] >= 0) ss.duration = v[m + L.M_ST_DUR];
    p.statusState = ss; }
  if (d & G_BOOSTS) for (let k = 0; k < 7; k++) p.boosts[BOOSTS[k]] = v[m + L.M_BOOSTS + k];
  if (d & G_ITEMS) { p.item = idOf(IDS.items, v[m + L.M_ITEM]); p.ability = idOf(IDS.abilities, v[m + L.M_ABILITY]); p.lastItem = idOf(IDS.items, v[m + L.M_LASTITEM]);
    const x = v[m + L.M_XFLAGS]; p.__xb = x & 0xffff; p.__xm = x >> 16 ? IDS.moves[(x >> 16) - 1] : ''; const g = v[m + L.M_IGN]; p.__ignA = !!(g & 1); p.__ignI = !!(g & 2); }   // prove.js xmon
  if (d & G_FLAGS) { const f = v[m + L.M_FLAGS]; p.usedItemThisTurn = !!(f & 1); p.ateBerry = !!(f & 2); p.isActive = !!(f & 4); p.fainted = !!(f & 8); p.__rnbLMF = !!(f & 16);
    p.__rnbProtTry = !!(f & 64); p.__rnbLastProt = !!(f & 128); p.__rnbProtUses = f >>> 8;   // sim.js e2e E-04 (prove.js skey reads the count)
    p.activeTurns = v[m + L.M_ACTTURNS]; p.activeMoveActions = v[m + L.M_ACTMOVES];
    const lm = v[m + L.M_LASTMOVE]; p.lastMove = lm ? moveOf(lm) : null; const mt = v[m + L.M_MOVETHISTURN]; p.moveThisTurn = mt ? IDS.moves[mt - 1] : '';
    p.position = v[m + L.M_POSITION]; }
  if (d & G_TYPES) { const nt = v[m + L.M_NTYPES], tk = nt + ':' + v[m + L.M_TYPES] + ':' + v[m + L.M_TYPES + 1]; let ty = TYPES.get(tk);
    if (!ty) { ty = []; for (let k = 0; k < nt; k++) ty.push(NAMES.type[v[m + L.M_TYPES + k] - 1]); TYPES.set(tk, ty); } p.types = ty;
    const ne = v[m + L.M_ETYPES], ek = 'e' + ne + ':' + v[m + L.M_ETYPES + 1] + ':' + v[m + L.M_ETYPES + 2]; let et = TYPES.get(ek);
    if (!et) { et = []; for (let k = 0; k < ne; k++) et.push(NAMES.type[v[m + L.M_ETYPES + 1 + k] - 1]); TYPES.set(ek, et); } p.etypes = et; }
  if (d & G_MOVES) { const nm = v[m + L.M_NMOVES]; p.moveSlots.length = nm;
    for (let k = 0; k < nm; k++) { const q = m + L.M_MOVES + k * 5, mo = moveOf(v[q]); let ms = p.moveSlots[k];
      if (!ms || ms.id !== mo.id) ms = p.moveSlots[k] = {move: p.__xb & 4096 && mo.id === 'hiddenpower' ? 'Hidden Power ' + p.hpType : mo.name, id: mo.id, pp: 0, maxpp: 0, target: mo.target, disabled: false, used: false};
      ms.pp = v[q + 1]; ms.maxpp = v[q + 2]; ms.disabled = !!v[q + 3]; ms.used = !!v[q + 4]; } }
  if (d & G_VOLS) { const nv = v[m + L.M_NVOL], vol = {};
    for (let k = 0; k < nv; k++) { const q = m + L.M_VOLS + k * L.V_SIZE, vid = v[q + L.V_ID], nmx = volName(vid), o = {id: nmx.id, name: nmx.name, effectOrder: v[q + L.V_ORDER]};
      const vf = v[q + L.V_FLAGS];
      if (v[q + L.V_SLOT] >= 0) o.sourceSlot = slotName(v[q + L.V_SLOT]); if (v[q + L.V_DUR] >= 0) o.duration = v[q + L.V_DUR];
      if (vf & 1) o.time = v[q + L.V_TIME]; if (vf & 2) o.startTime = v[q + L.V_START]; if (vf & 4) o.stage = v[q + L.V_STAGE]; if (vf & 16) o.counter = v[q + L.V_COUNTER];
      if (v[q + L.V_BOUND]) o.boundDivisor = v[q + L.V_BOUND]; if (nmx.id === 'bide') o.totalDamage = v[q + L.V_TOTAL];
      { const lk = v[q + L.V_LINK]; if (lk) { const ls = volName(lk & 0xfff).id; o.linkedStatus = nmx.id === 'trapped' ? ls : {id: ls}; } }   // (prove.js skey: the string on trapped, Showdown's condition object on trapper)
      if (nmx.id === 'counter' || nmx.id === 'mirrorcoat') { o.damage = v[q + L.V_TOTAL]; o.slot = (vf >> 8) > 0 ? slotName((vf >> 8) - 1) : null; }
      if (nmx.id === 'metronome') { o.numConsecutive = v[q + L.V_HITS]; o.lastMove = v[q + L.V_MOVE] ? IDS.moves[v[q + L.V_MOVE] - 1] : ''; if (v[q + L.V_CHITS] >= 0) o.lastTurn = v[q + L.V_CHITS]; }
      if (nmx.id === 'lockedmove') o.trueDuration = v[q + L.V_CHITS];
      if (nmx.id === 'substitute') o.hp = v[q + L.V_SUBHP]; if (v[q + L.V_MOVE] && nmx.id !== 'metronome') o.move = IDS.moves[v[q + L.V_MOVE] - 1]; if (vf & 32) o.targetLoc = v[q + L.V_LOC]; if (vf & 64) o.lostFocus = true;
      if (vf & 8) { o.hitCount = v[q + L.V_HITS]; o.contactHitCount = v[q + L.V_CHITS]; }   // Rollout
      vol[nmx.id] = o; }
    p.volatiles = vol; }
  p.__vb = true;
}
// the engine's output stream -> prove.js EV / ACTED / FRD and the facade's log lines
const outArr = (a, z) => { const x = []; for (let k = a; k < z; k++) x.push(OUT[k]); return x; };   // Array.from(OUT.subarray(a, z)), without the view and its iterator
function drain() {
  const n = OUT[0], EV = P.EV, ACTED = P.ACTED; let i = 2; const end = 2 + n; const ev0 = EV ? EV.length : 0;
  while (i < end) { const tag = OUT[i++];
    if (tag === L.O_DMG) { EV.push({i: OUT[i], d: OUT[i + 1], hp: OUT[i + 2]}); i += 3; }
    else if (tag === L.O_HEAL) { EV.push({i: OUT[i], d: OUT[i + 1], hp: OUT[i + 2], heal: true}); i += 3; }
    else if (tag === L.O_STOP) { EV.push({stop: STOPS[OUT[i]]}); i += 1; }
    else if (tag === L.O_ROLL) { const nt = OUT[i + 8]; EV.push({roll: OUT[i], by: OUT[i + 1], pinch: !!OUT[i + 2], pos: OUT[i + 3], z: OUT[i + 4], res: OUT[i + 5], lo: OUT[i + 6], hi: OUT[i + 7], tab: nt >= 0 ? outArr(i + 9, i + 9 + nt) : null}); i += 9 + Math.max(0, nt); }
    else if (tag === L.O_ACT) { ACTED.add(OUT[i]); i += 2; }
    else if (tag === L.O_FRD) { const k = OUT[i], x = OUT[i + 1], F = P.FRD; F.add(k === 0 ? 'all' : k === 1 ? x : k === 2 ? 'half' + x : 'quart' + x); i += 2; }
    else if (tag === L.O_LOG) { FB.lines.push([OUT[i], OUT[i + 1], OUT[i + 2]]); i += 3; }
    else if (tag === L.O_DIEW) i += 2 + 2 * OUT[i];   // (read by dieSpec through the O_DIE after it)
    else if (tag === L.O_DIE) { dieRec(OUT[i], OUT[i + 1], OUT[i + 2], OUT[i + 3], OUT[i + 4], OUT[i + 5], OUT[i + 6], OUT[i + 7], OUT[i + 8], OUT[i + 9], OUT[i + 10]); i += 11; }
    else if (tag === L.O_LOGX) { const x = outArr(i, i + 1 + L.LX_N); x[0] += LOGX.LXB; FB.lines.push(x); i += 1 + L.LX_N; }
    else throw new Error('engine: bad output tag ' + tag);
  }
  if (EV) { STAT.ev += EV.length - ev0; if (SABOTAGE && EV.length > ev0 && EV[ev0].hp !== undefined) EV[ev0].hp++; }   // RNB_ENGINE_SABOTAGE=1: a wrong EV entry (the shadow test must fail)
}
const SABOTAGE = !!process.env.RNB_ENGINE_SABOTAGE;

// ---------------------------------------------------------------- eligibility and runs
let PLANK = null, PLANOK = false, PLANWHY = '';
// the RNB_* variables the engine runs with (any other, such as rnbmod's rule switches or the forced branches, keeps a plan on JS): the engine's
// own (RNB_ENGINE*), the checker's controls (RNB_PROVE*), the box (RNB_BOX), the fixtures (RNB_FIX_*: engine/js/fixture.js and diff.js, not on
// prove.js's load path) and v2's session variables, which only its hooks read: RNB_FIGHT_DIR, RNB_HANDOFF and RNB_HANDOFF_TOKENS (plan_launch.sh
// exports them into every planner session), RNB_FIXER (fix_launch.sh, bg.js) and RNB_RUN (the supervised main thread; bg.js); RNB_TEST_PART is
// test.js --only / --quick
const ENVOK = k => /^RNB_(ENGINE|PROVE|FIX_|(BOX|FIGHT_DIR|HANDOFF|HANDOFF_TOKENS|FIXER|RUN|TEST_PART)$)/.test(k);
function planOK() {
  if (P.PLAN === PLANK) return PLANOK; PLANK = P.PLAN; PLANWHY = '';
  const bad = Object.keys(process.env).filter(k => k.startsWith('RNB_') && !ENVOK(k));
  if (!(P.PLAN && P.PLAN.cases)) PLANWHY = 'JSON rule plans are not ported (only .line plans)';
  else if (P.line._tag && !P.POPOPEN) PLANWHY = 'a tag battle (the partner is an NPC)';   // (the fight player plays them: popTag)
  else if (bad.length) PLANWHY = bad[0] + ' is set (it changes the simulator)';
  else if (process.argv.includes('--slow-events')) PLANWHY = 'off with --slow-events';
  else if (stale()) PLANWHY = 'engine/data/dex.json is older than tool/sim/rnbmod.js or tool/lib/data.js (rebuild: cd engine && make)';
  else if ((P.line._p1 || []).length > 6 || (P.line._p2 || []).length > 6) PLANWHY = 'a party of more than 6 mons';   // (the engine's sides hold 6)
  PLANOK = !PLANWHY; if (!PLANOK) why(PLANWHY);
  return PLANOK;
}
// engine/data/dex.json must come from the current tool/sim/rnbmod.js and tool/lib/data.js (a stale export would silently differ): checked once
let STALE = null;
function stale() { if (STALE === null) { let d = null; try { d = JSON.parse(fs.readFileSync(path.join(ENGDIR, 'data', 'dex.json'), 'utf8')).sources; } catch (e) {}
  STALE = d !== require('./sources').hash(); } return STALE; }
// the one-line notice prove.js prints at the top of a check when the engine is on but cannot run this plan ('' when it can)
function notice() {
  if (!planOK()) return `(engine: ${PLANWHY}; this check runs on JS)`;
  const cp = partyProblems(P.line._p1 || [], P.line._p2 || []); if (!cp.length) return '';
  return `(engine: ${cp.length} effect${cp.length > 1 ? 's' : ''} of this fight not ported yet (${cp.slice(0, 3).join(', ')}${cp.length > 3 ? ', ...' : ''}); the turns with ${cp.length > 1 ? 'them' : 'it'} run on JS)`;
}
const HP = new Int32Array(12);
function open(snap, hp) {
  if (isTok(snap)) return tokOpen(snap, hp);
  const e = prep(snap, P.GKEY ? cidKey(P.CKEY) : null); if (!e) return null;
  HP.fill(0); for (let i = 0; i < hp.length && i < 12; i++) HP[i] = hp[i];
  STAT.opens++; E.ckOpen(e.id, HP, e.n1); tapeSetup(); setup(e); refresh();
  return FB;
}
// the used-moves rule's run check: a run whose forced action (prove.js FACT: 'move X' / 'move X mega') is a move the engine lacks runs on JS. Only
// tryAt (the tree's goal options) forces moves the plan does not name: every usable move of ours, under a plan that names one of them.
const BANM = new Map(); let LASTF = null, LASTV = true;
const NOFACT = !!process.env.RNB_ENGINE_NOFACT, STATEVERY = Math.max(1, +process.env.RNB_ENGINE_STATS_EVERY || 1000);   // (test knobs: the engine's choose guard alone; stats dumps on small plans)
function factOK() { if (NOFACT) return true; const f = P.FACT; if (f === LASTF) return LASTV; LASTF = f; LASTV = true;
  if (P.DBL && typeof f === 'string' && f.includes('"trust"')) LASTV = false;   // a trust block edits the battle itself (trust.js)
  else if (typeof f === 'string' && f.startsWith('move ')) { const id = toID(f.slice(5).replace(/ mega$/, '')); let v = BANM.get(id); if (v === undefined) BANM.set(id, v = E.capability([], [], [id]).length > 0); LASTV = !v; }
  return LASTV; }
function eligible() { STAT.runs++; if (STATS && STAT.runs % STATEVERY === 0) dumpStats(); if (!planOK()) { STAT.ineligible++; return false; } if (!factOK()) { STAT.ineligible++; why('a forced move the engine lacks (a goal option)'); return false; } return true; }
const STATS = !!process.env.RNB_ENGINE_STATS, WT = require('worker_threads');
function dumpStats() {   // one file per thread (worker threads are terminated, so an exit handler is not enough)
  const d = path.join(ENGDIR, 'build', 'stats'); fs.mkdirSync(d, {recursive: true});
  fs.writeFileSync(path.join(d, `${process.pid}_${WT.threadId}.json`), JSON.stringify(STAT));
}
// every prove.js run() call comes here (RNB_ENGINE set): child-snapshot runs and ineligible plans run on JS; RNB_ENGINE=js runs everything
// on JS through this wrapper (with RNB_ENGINE_TRACE=file: one line per run, to find the first run where two modes part)
function run(run0, snap, hp, tape, rollv, wantSnap, setEng) {
  const tr = TRACE ? {n: TRN++, s: hash(snap), hp: hp.slice(), tape: tape.slice(), rv: [...rollv], w: !!wantSnap} : null;
  let r;
  try {
    if (wantSnap || MODE_ENV === 'js' || !eligible()) r = run0(snap, hp, tape, rollv, wantSnap);
    else if (SHADOW) r = shadow(run0, snap, hp, tape, rollv, wantSnap, setEng);
    else {
      setEng(true);
      const o0 = STAT.opens; try { r = NATIVECHECK && !wantSnap ? nativeCheck(run0, snap, hp, tape, rollv) : run0(snap, hp, tape, rollv, wantSnap); if (STAT.opens > o0) STAT.engine++; }
      catch (e) { if (!(e instanceof Fallback)) throw e; STAT.fallback++; P.RUNS--; r = null; }
      finally { setEng(false); }
      if (!r) r = run0(snap, hp, tape, rollv, wantSnap);
    }
  } catch (e) { if (tr) { tr.err = String(e.message); fs.appendFileSync(TRACE, JSON.stringify(tr) + '\n'); } throw e; }
  if (tr) { tr.r = norm(r); fs.appendFileSync(TRACE, JSON.stringify(tr) + '\n'); }
  return r;
}
const TRACE = process.env.RNB_ENGINE_TRACE || ''; let TRN = 0;

// ---------------------------------------------------------------- --tree's replays (prove.js replay1)
// One run with the whole log: every line tool/checker/tree.js readLog reads comes from the engine's LOGX records (FULL). A snapshot run, an
// ineligible plan or snapshot, or a fallback runs on JS, as in run(). rep(r) makes the replay's result from the run and the battle it ended on.
// RNB_ENGINE_LOGCHECK=1 (or RNB_ENGINE=shadow): each replay the engine runs also runs on JS; the two must agree on what tree.js reads (readView:
// the lines readLog reads, cut to the fields it reads; the rolls, AI picks and end state); the JS replay is used. Mismatches: build/shadow/replay_*
let FULL = false;
const LOGCHECK = SHADOW || process.env.RNB_ENGINE_LOGCHECK === '1';
// walk = {root, sid}: for a token, the walk's root snapshot (the worker's copy of it); for a snapshot, the snapshot itself and its content id
function replay(run0, snap, hp, tape, rollv, wantSnap, setEng, rep, walk) {
  STAT.replays++;
  if (LOGCHECK) return replayCheck(run0, snap, hp, tape, rollv, wantSnap, setEng, rep, walk);
  const js = () => { if (isTok(snap)) STAT.tokJS++; return rep(run0(isTok(snap) ? P.tokSnapJS(snap, walk.root) : snap, hp, tape, rollv, wantSnap)); };
  if ((wantSnap && NOWALK) || MODE_ENV === 'js' || !eligible()) return js();
  FULL = true; WALK = wantSnap ? walkOf(snap, walk) : null; let r = null; setEng(true);
  const o0 = STAT.opens; try { r = run0(snap, hp, tape, rollv, wantSnap); if (STAT.opens > o0) { STAT.engine++; STAT.repEngine++; if (wantSnap) STAT.walkSteps++; } }
  catch (e) { if (!(e instanceof Fallback)) throw e; STAT.fallback++; P.RUNS--; r = null; }
  finally { setEng(false); FULL = false; WALK = null; }
  if (STATS && wantSnap) dumpStats();   // (the walk counters: the last steps of a check come after the every-1000-runs dumps)
  return r ? rep(r) : js();
}

// ---------------------------------------------------------------- --tree's death traces: walks of snapshot replays, on the engine
// A trace is a walk of replays, each from the snapshot the one before returned. A step the engine runs returns a TOKEN instead of a Showdown
// snapshot: '\x01W', its content id (28 chars), a JSON header {r: the walk's root snapshot id, s: the steps from the root, [hp, tape, action,
// roll values] each}, a newline and the engine state after the step (ckSave bytes as latin1, ~15 KB). The next step loads that state (ckLoad) with
// the root's static data (prep of the root snapshot, which prove.js sends with a token's replay), on any thread of the process: the state never
// goes back to Showdown. A step the engine cannot take from a token runs on JS from the same steps made again on JS from the root (P.tokSnapJS).
const TOKP = '\u0001W', NOWALK = process.env.RNB_ENGINE_NOWALK === '1';
const isTok = s => typeof s === 'string' && s.charCodeAt(0) === 1 && s.charCodeAt(1) === 87;
function tokHead(tok) { const i = tok.indexOf('\n'), h = JSON.parse(tok.slice(30, i)); h.id = tok.slice(2, 30); h.at = i + 1; return h; }
let WALK = null;   // the walk step being run: {from: its start (root snapshot or token), root (snapshot), rid (root content id)}
function walkOf(snap, walk) { if (!isTok(snap)) return {from: snap, root: snap, rid: walk.sid}; return {from: snap, root: walk.root, rid: tokHead(snap).r}; }
const sha = (...x) => require('crypto').createHash('sha1').update(x.join('\u0000')).digest('base64');   // prove.js's
// run0's snapshot of a facade after a walk step: the token of the engine state now (id: the root and the steps, so the same walk has the same id)
function tokSave(hp, tape, act, rollv) {
  const w = WALK; if (!w) throw new Error('engine: a snapshot of the facade outside a walk');
  const steps = (isTok(w.from) ? tokHead(w.from).s : []).concat([[Array.from(hp), Array.from(tape), act, [...rollv]]]), hj = JSON.stringify(P.DBL ? {r: w.rid, s: steps, lp: FB.__pvLP, ms: FB.__pvMS} : {r: w.rid, s: steps});
  return TOKP + sha(w.rid, JSON.stringify(steps)) + hj + '\n' + Buffer.from(E.ckSave()).toString('latin1');
}
const TOKE = new WeakMap();   // root prep entry -> the token entry (the same static data; no Showdown snapshot of its own)
function tokOpen(tok, hp) {
  const w = WALK; if (!w || !w.root) throw new Fallback('walk token without its root');
  const head = tokHead(tok); if (head.r !== w.rid) throw new Fallback('walk token of another root');
  const e0 = prep(w.root, cidKey(w.rid + '|')); if (!e0) throw new Fallback('walk root not eligible');
  let e = TOKE.get(e0); if (!e) TOKE.set(e0, e = Object.assign({}, e0, {snap: null, id: -1}));
  HP.fill(0); for (let i = 0; i < hp.length && i < 12; i++) HP[i] = hp[i];
  try { E.ckLoad(Buffer.from(tok.slice(head.at), 'latin1'), HP, e0.n1); } catch (err) { throw new Fallback('walk token: ' + err.message); }
  STAT.opens++; STAT.tokOpens++; tapeSetup(); setup(e); if (P.DBL) { FB.__pvLP = head.lp; FB.__pvMS = head.ms; } refresh();
  return FB;
}
const {readLines, readView} = LOGX;
const REPK = ['names', 'ev', 'rec', 'feasible', 'key', 'dead', 'hp', 'snap', 'od'];
let REPN = 0, REPTN = 0, REPSN = 0; const LOGSAMPLE = +process.env.RNB_ENGINE_LOGCHECK_SAMPLE || 0;   // ..._SAMPLE=N: also write the first N compared pairs per thread (to see the check works)
function replayCheck(run0, snap, hp, tape, rollv, wantSnap, setEng, rep, walk) {
  if ((wantSnap && NOWALK) || MODE_ENV === 'js' || !eligible()) return rep(run0(isTok(snap) ? P.tokSnapJS(snap, walk.root) : snap, hp, tape, rollv, wantSnap));
  if (wantSnap) return walkCheck(run0, snap, hp, tape, rollv, setEng, rep, walk);
  let xe = null, ee = null; FULL = true; setEng(true); const o0 = STAT.opens;
  try { const r = run0(snap, hp, tape, rollv, wantSnap); if (STAT.opens > o0) xe = rep(r); } catch (e) { ee = e; } finally { setEng(false); FULL = false; }
  if (ee instanceof Fallback) { STAT.fallback++; P.RUNS--; ee = null; xe = null; }
  if (xe || ee) STAT.repEngine++;
  let xj = null, ej = null; try { xj = rep(run0(snap, hp, tape, rollv, wantSnap)); } catch (e) { ej = e; }
  if (xe || ee) {
    STAT.repCheck++; const probs = [];
    if (!!ee !== !!ej || (ee && String(ee.message) !== String(ej.message))) probs.push(`exception: engine ${ee && ee.message} vs js ${ej && ej.message}`);
    if (xe && xj) { const a = readView(xe.log), b = readView(xj.log);
      for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { probs.push(`log line ${i}: engine ${a[i]} | js ${b[i]}`); break; }
      for (const k of REPK) if (JSON.stringify(xe[k]) !== JSON.stringify(xj[k])) probs.push(`${k}: engine ${JSON.stringify(xe[k]).slice(0, 300)} | js ${JSON.stringify(xj[k]).slice(0, 300)}`);
      if (!probs.length) { const ta = readLines(xe.log).join('\n'), tb = readLines(xj.log).join('\n');   // the same for readLog; also the same text?
        if (ta !== tb) { STAT.repText++; if (REPTN++ < 10) { fs.mkdirSync(SHADOWDIR, {recursive: true}); fs.writeFileSync(path.join(SHADOWDIR, `replaytext_${process.pid}_${WT.threadId}_${REPTN}.json`), JSON.stringify({engine: readLines(xe.log), js: readLines(xj.log)}, null, 1)); } } } }
    if (LOGSAMPLE && REPSN++ < LOGSAMPLE && xe && xj) { fs.mkdirSync(SHADOWDIR, {recursive: true}); fs.writeFileSync(path.join(SHADOWDIR, `replaysample_${process.pid}_${WT.threadId}_${REPSN}.json`), JSON.stringify({engine: xe.log, js: xj.log, view: readView(xe.log)}, null, 1)); }
    if (probs.length) { STAT.repBad++; if (REPN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); const f = path.join(SHADOWDIR, `replay_${process.pid}_${WT.threadId}_${REPN}.json`);
      fs.writeFileSync(f, JSON.stringify({snap: hash(snap), hp, tape, rollv: [...rollv], probs, engine: xe, js: xj}, (k, v) => (k === 'snap' && typeof v === 'string' && v.length > 200 ? hash(v) : v), 1)); console.error(`[engine replay mismatch ${REPN}: ${probs[0].slice(0, 300)} (${f})]`); } }
    dumpStats();
  }
  if (ej) throw ej; return xj;
}
// a trace walk step, checked: the engine's step (from the token or snapshot) vs the JS step from the Showdown snapshot of the same steps; the
// replays must agree on everything tree.js reads (a token or a snapshot after the step, or neither), and the engine state after the step must
// be the state the engine makes from the JS step's snapshot (ckDump: stateToJson). The engine's replay is returned: the walk goes on from tokens
const TOKJS = new Map();   // token id -> the JS snapshot of the same state (made by the JS side of the check)
function walkCheck(run0, snap, hp, tape, rollv, setEng, rep, walk) {
  let xe = null, ee = null, dumpE = null, opened = false; FULL = true; WALK = walkOf(snap, walk); setEng(true); const o0 = STAT.opens;
  try { const r = run0(snap, hp, tape, rollv, true); opened = STAT.opens > o0; xe = rep(r); if (opened && xe && xe.snap) dumpE = E.ckDump(); } catch (e) { ee = e; } finally { setEng(false); FULL = false; WALK = null; }
  if (ee instanceof Fallback) { STAT.fallback++; P.RUNS--; ee = null; xe = null; opened = false; }
  if (!opened && !ee && xe) return xe;   // the snapshot is not one the engine runs: that was the JS replay
  STAT.walkSteps++;
  const js0 = isTok(snap) ? (TOKJS.get(snap.slice(2, 30)) || P.tokSnapJS(snap, walk.root)) : snap;
  let xj = null, ej = null; try { xj = rep(run0(js0, hp, tape, rollv, true)); } catch (e) { ej = e; }
  if (!xe && !ee) { if (ej) throw ej; return xj; }   // a fallback: the JS replay
  STAT.walkCheck++; const probs = [];
  if (!!ee !== !!ej || (ee && String(ee.message) !== String(ej.message))) probs.push(`exception: engine ${ee && ee.message} vs js ${ej && ej.message}`);
  if (xe && xj) { const a = readView(xe.log), b = readView(xj.log);
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { probs.push(`log line ${i}: engine ${a[i]} | js ${b[i]}`); break; }
    for (const k of REPK) if (k !== 'snap' && JSON.stringify(xe[k]) !== JSON.stringify(xj[k])) probs.push(`${k}: engine ${JSON.stringify(xe[k]).slice(0, 300)} | js ${JSON.stringify(xj[k]).slice(0, 300)}`);
    if (!!xe.snap !== !!xj.snap) probs.push(`next state: engine ${xe.snap ? 'token' : 'none'} | js ${xj.snap ? 'snapshot' : 'none'}`);
    else if (xe.snap && dumpE) { TOKJS.set(xe.snap.slice(2, 30), xj.snap); if (TOKJS.size > 256) TOKJS.delete(TOKJS.keys().next().value);
      const e = prep(xj.snap); if (!e) probs.push('next state: the JS snapshot is not one the engine runs'); else { E.ckOpen(e.id, null, e.n1); const dumpJ = E.ckDump();
        if (dumpJ !== dumpE) { STAT.walkStateBad++; probs.push('state after the step: ' + C.diff(JSON.parse(dumpJ), JSON.parse(dumpE)).slice(0, 6).join('; ')); } } } }
  if (probs.length) { STAT.walkBad++; if (REPN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); const f = path.join(SHADOWDIR, `walk_${process.pid}_${WT.threadId}_${REPN}.json`);
    fs.writeFileSync(f, JSON.stringify({from: isTok(snap) ? tokHead(snap).s.length + ' steps from the root' : 'root', hp, tape, rollv: [...rollv], probs, engine: xe, js: xj}, (k, v) => (k === 'snap' && typeof v === 'string' ? (isTok(v) ? 'token' : hash(v)) : v), 1));
    console.error(`[engine walk mismatch ${REPN}: ${probs[0].slice(0, 300)} (${f})]`); } }
  dumpStats();
  if (ee) throw ee; return xe;
}
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + ':' + s.length; };

// ---------------------------------------------------------------- shadow mode: both runs, every output field and the AI's inputs compared
let AILOG = null;
const isCalc = q => q && typeof q === 'object' && typeof q.curHP === 'function' && q.species && Array.isArray(q.moves);
const calcKey = q => [q.name, q.level, q.ability, q.item, q.nature, q.ivs, q.evs, q.boosts, q.status, q.toxicCounter, q.originalCurHP, q.curHP(), q.types, q.moves.map(m => m.name), q.meta, q.gender, q.species.types];
const ser = x => JSON.stringify(x, (k, v) => (isCalc(v) ? calcKey(v) : typeof v === 'function' ? 'fn' : v));
function recordAI() {
  for (const f of ['scoreMoves', 'switchIn', 'hardSwitchPossible', 'hardSwitchTarget', 'perishSwitch', 'scoreMovesLazy', 'switchInLazy', 'hardSwitchPossibleLazy']) {
    const f0 = P.AI[f]; if (typeof f0 !== 'function') continue;
    P.AI[f] = function (...a) { if (AILOG) { STAT.ai++; } if (AILOG) AILOG.push(f + ' ' + ser(a.map(x => (typeof x === 'function' ? x() : x)))); return f0.apply(this, a); };
  }
}
const norm = r => r && JSON.parse(JSON.stringify(Object.assign({}, r, {frd: r.frd ? [...r.frd].map(String).sort() : null, snap: undefined}), (k, v) => (v instanceof Set ? [...v].sort() : v)));
let SHADOWN = 0; const SHADOWDIR = path.join(ENGDIR, 'build', 'shadow');
function shadow(run0, snap, hp, tape, rollv, wantSnap, setEng) {
  STAT.shadow++;
  let re = null, ee = null, ae = []; AILOG = ae; setEng(true);
  try { re = run0(snap, hp, tape, rollv, wantSnap); } catch (e) { ee = e; } finally { setEng(false); AILOG = null; }
  if (ee instanceof Fallback) { STAT.fallback++; P.RUNS--; return run0(snap, hp, tape, rollv, wantSnap); }
  const aj = []; AILOG = aj; let rj = null, ej = null;
  try { rj = run0(snap, hp, tape, rollv, wantSnap); } catch (e) { ej = e; } finally { AILOG = null; }
  const probs = [];
  if (!!ee !== !!ej || (ee && String(ee.message) !== String(ej.message))) probs.push(`exception: engine ${ee && ee.message} vs js ${ej && ej.message}`);
  if (!ee && !ej) { const a = norm(re), b = norm(rj); for (const d of C.diff(b, a)) probs.push('result ' + d); }
  if (ae.length !== aj.length) probs.push(`AI calls: engine ${ae.length} vs js ${aj.length}`);
  for (let i = 0; i < Math.min(ae.length, aj.length); i++) if (ae[i] !== aj[i]) { probs.push(`AI call ${i}: engine ${ae[i].slice(0, 400)}\n      js     ${aj[i].slice(0, 400)}`); break; }
  if (probs.length) { STAT.shadowBad++; if (SHADOWN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); const f = path.join(SHADOWDIR, `shadow_${process.pid}_${require('worker_threads').threadId}_${SHADOWN}.json`);
    fs.writeFileSync(f, JSON.stringify({hp, tape, rollv: [...rollv], probs, engine: norm(re), js: norm(rj), aiEngine: ae, aiJs: aj}, null, 1)); console.error(`[engine shadow mismatch ${SHADOWN}: ${probs[0].slice(0, 300)} (${f})]`); } }
  if (ej) throw ej; return rj;
}

// ---------------------------------------------------------------- the native fight player (engine/src/pop.cpp, tool/checker/pop.js)
// popOpen: the start snapshot's state id, or why the engine cannot start there; popFacade: the facade over the checker's current engine state
// (after popSit / popState / popReplay); popLines: a record list (popEvents, popReplay) as battle.log lines
function popOpen(snap) { P.POPOPEN = true; PLANK = null; const okd = planOK(); P.POPOPEN = false; PLANK = null; if (!okd) return {why: PLANWHY}; if (!INIT && !DEX0) prep(snap, null); const e = prep(snap, null); if (!e) { let y = ''; try { y = stateOf(P.SN.restoreFast(snap)).why || ''; } catch (e2) { y = e2.message; } return {why: 'the start position has an effect the engine lacks' + (y ? ' (' + y + ')' : '')}; } POPE = e; setup(e); return {id: e.id}; }
let POPE = null; const vidOf = id => { const c = IDS.conditions.indexOf(id); return c >= 0 ? c + 1 : L.VMOVE | (IDS.moves.indexOf(id) + 1); };
function popFacade() { setup(POPE); FB.rnbTag = !!P.line._tag; for (const p of FB.monsByIdx) p.__vb = undefined; refresh(); return FB; }
function popLines(rec) { const L2 = []; for (let i = 0; i < rec.length;) { if (rec[i] === L.O_LOG) { L2.push([rec[i + 1], rec[i + 2], rec[i + 3]]); i += 4; } else { const q = Array.from(rec.subarray(i + 1, i + 2 + L.LX_N)); q[0] += LOGX.LXB; L2.push(q); i += 2 + L.LX_N; } } return renderLines(L2); }

// ---------------------------------------------------------------- binding (called once by prove.js)
function bind(p) {
  P = p;
  const dp = Object.getOwnPropertyDescriptor(p, 'POS'); NATIVEOK = !!(dp && dp.set) && ['TAPE', 'ROLLV', 'PROBE', 'RND', 'SENDIN', 'EXACT'].every(k => k in p);
  const S = P.S, SN = P.SN, R = P.R;
  const d0 = SN.drive; SN.drive = function (b, line, mem) { return b && b.__isFacade ? drive(b, line, mem) : d0.apply(this, arguments); };
  const d2 = SN.drive2; SN.drive2 = function (b, line, mem) { return b && b.__isFacade ? drive2(b, line, mem) : d2.apply(this, arguments); };
  const h2 = SN.hook2; SN.hook2 = function (b) { return b && b.__isFacade ? b : h2.apply(this, arguments); };   // (the doubles rules and refills are the engine's own)
  const m0 = R.movedFirstLast; R.movedFirstLast = function (b) { return b && b.__isFacade ? b.__mfl() : m0.apply(this, arguments); };
  const r0 = R.romAiProbe; R.romAiProbe = function (b) { return b && b.__isFacade ? undefined : r0.apply(this, arguments); };
  if (SHADOW) recordAI();
  if (STATS) process.on('exit', () => { dumpStats(); if (WT.isMainThread) process.stderr.write('[engine main ' + JSON.stringify(STAT) + ']\n'); });
  return API;
}
// sim.js aiMoveChoice's first steps change the state before the AI reads it (rnbmod romAiProbe's toxic counters, romProtectUses): on the facade
// the engine makes them (ckAiProbe; the facade's own romAiProbe is skipped, its romProtectUses then finds nothing to reset), at every AI move
// decision: drive below, and the runs that make the turn-start pick without a facade (native, turnOdds) or compute it on one (turnAnswer)
function aiProbe(view) { if (E.ckAiProbe() && view) refresh(); }
// SN.drive for the facade: the same loop; a .line plan's policy never reads the context, so it is not built (lazyCtx / policy(null))
function drive(battle, line, mem) {
  let guard = 0; const S = P.S;
  while (!battle.ended && guard++ < 400) {
    const choices = [], r1 = battle.p1.activeRequest, r2 = battle.p2.activeRequest;
    const p1c = (r1 && !r1.wait) ? S.toChoice(battle, line.lazyCtx ? line.lazyCtx(() => { throw new Error('engine facade: makeCtx'); }) : line.policy(null)) : null;
    let p1New = null;
    if (p1c && r1.forceSwitch && r2 && r2.forceSwitch) { const m = /^switch (\d+)/.exec(p1c); if (m) p1New = battle.p1.pokemon[+m[1] - 1]; }
    if (r2 && !r2.wait) choices.push(['p2', r2.forceSwitch ? S.aiSwitchChoice(battle, p1New) : (aiProbe(true), leanMove(battle, mem) || S.aiMoveChoice(battle, mem))]);
    if (p1c) choices.push(['p1', p1c]);
    if (!choices.length) break;
    for (let k = 0; k < choices.length; k++) battle.choose(choices[k][0], choices[k][1], k < choices.length - 1);
  }
  return {win: battle.winner === 'Player', ended: battle.ended};
}
// SN.drive2 for the facade (doubles): the same loop; a .line plan's policy never reads the context (its act is fixed)
function drive2(b, line, mem) {
  let guard = 0; const S2 = P.SN.S2, ok = p => !!(p && !p.fainted && p.hp > 0);
  while (!b.ended && guard++ < 400) {
    for (let i = 0; i < 2; i++) { const p = b.p2.active[i]; if (ok(p)) mem.lastPartner[i] = p.getTypes(); }
    const r1 = b.p1.activeRequest, r2 = b.p2.activeRequest, pending = [null, null]; let c1 = null, c2 = null;
    P.SN.keep2(b, mem);
    const pol = r1 && !r1.wait ? line.policy(null) || [] : null;
    if (pol && pol.trust) throw new Fallback('a trust block');
    if (pol) c1 = S2.toChoice(b, pol, pending);
    if (r2 && !r2.wait) c2 = r2.forceSwitch ? S2.aiSwitchChoices(b, mem, line, pending) : (aiProbe(true), S2.aiMoveChoices(b, mem, line));
    if (c1 === null && c2 === null) break;
    if (c2 !== null) b.choose('p2', c2, c1 !== null);
    if (c1 !== null) b.choose('p1', c1);
  }
  return {win: b.winner === 'Player', ended: b.ended};
}
// ---------------------------------------------------------------- the AI's move pick from its cache (lean): what sim.js aiMoveChoice + prove.js
// AI.scoreMovesLazy make of a cached answer, without building the AI's inputs. Taken only when the answer is cached (prove.js model(), the same
// key and lookup), no Perish Song count is running and the hard-switch gate is shut on the scores alone (ai.js hardSwitchPossible's first
// test, run with stand-ins that throw if it reads more): then aiMoveChoice makes exactly this choose() call and returns this move. Anything
// else (a miss, an open gate) goes through aiMoveChoice before any die is drawn. Off in shadow mode (it compares the AI's inputs call by call).
const LEANOFF = process.env.RNB_ENGINE_NOLEAN === '1' || SHADOW, LEANCHECK = process.env.RNB_ENGINE_LEANCHECK === '1';
const UNBUILT = new Error('unbuilt'), stand = t => new Proxy(t, {get() { throw UNBUILT; }, has() { throw UNBUILT; }, ownKeys() { throw UNBUILT; }, getOwnPropertyDescriptor() { throw UNBUILT; }, getPrototypeOf() { throw UNBUILT; }});
const SA = stand({}), SB = stand([]), SP = stand({}), SF = stand({});
const toIDc = t => ('' + t).toLowerCase().replace(/[^a-z0-9]+/g, '');   // the calc's toID (sim.js's)
const sameMove = (m, name) => { const a = toIDc(m.move), b = toIDc(name); return a === b || m.id === b || a.replace(/\d+$/, '') === b; };   // sim.js sameMove
function leanOf(battle) {   // the cached answer and what the pick needs, or null (the full path)
  if (LEANOFF || !P.modelPeek || P.MODE !== 'model') return null;
  const me = battle.p2.active[0], foe = battle.p1.active[0], ar = battle.p2.activeRequest, req = ar && ar.active && ar.active[0]; if (!me || !foe || !req || me.volatiles.perishsong || P.S.struggling(req)) return null;   // (Struggle: the hard-switch gate is open whatever the cached scores say)
  const v = P.modelPeek('M'); if (!v || !v.probs) return null; const a = ansOf(v);
  if (!process.env.RNB_NO_AI_HARDSWITCH && !req.trapped && !req.maybeTrapped && battle.p2.pokemon.some(p => p.hp > 0 && !p.isActive) && !gateShut(v, a)) return null;   // aiMoveChoice's hard-switch block
  return {v, keys: a.keys, w: a.w, label: a.label, me, req};
}
// a cached answer (never changed once cached: prove.js model()) -> its sorted labels, their weights, the pick's label text (AI.scoreMovesLazy's,
// model mode) and whether the hard-switch block's first gate shuts on its scores alone (ai.js hardSwitchPossible with stand-ins that throw if it
// reads more; low(): the lowest score per move). An answer from the shared table becomes the cache's object on its first lookup.
const ANS = new WeakMap();
function ansOf(v) { let a = ANS.get(v); if (a !== undefined) return a;
  const keys = Object.keys(v.probs).sort(), lab = new Array(keys.length);
  a = {keys, w: keys.map(k => v.probs[k]), label: x => (lab[x] !== undefined ? lab[x] : (lab[x] = `AI ${keys[x]} ${(100 * v.probs[keys[x]]).toFixed(1)}%`)), gate: undefined};
  ANS.set(v, a); return a; }
function gateShut(v, a) {
  if (a.gate === undefined) { const sc = {}; (v.detail || []).forEach((d, i) => { sc[d.move + '#' + i] = d.scoreRange ? d.scoreRange[0] : 0; });
    let g = null; try { g = P.AI.hardSwitchPossible(sc, SA, SB, SP, SF, {}); } catch (e) { if (e !== UNBUILT) throw e; g = null; } a.gate = !!(g && !g.possible); }
  return a.gate; }
const leanLabel = L => L.label;   // AI.scoreMovesLazy's label (model mode)
function leanChoice(L, i) { const name = L.keys[i], ms = L.req.moves; let idx = ms.findIndex(m => sameMove(m, name) && !m.disabled); if (idx < 0) idx = ms.findIndex(m => !m.disabled);
  return `move ${idx + 1}` + (L.req.canMegaEvo ? ' mega' : ''); }
function leanMove(battle, mem) {
  const L = leanOf(battle); if (!L) return null;
  if (LEANCHECK) return leanCheck(battle, mem, L);
  const i = P.choose(L.keys.length, L.w, 'ai', leanLabel(L), {by: FB.monsByIdx.indexOf(L.me), m: L.keys});
  const c = leanChoice(L, i); global.__rnbBattle = battle; P.aicPush(c); STAT.lean++; return c;
}
let LEANN = 0;
function leanCheck(battle, mem, L) {   // the full path's pick, and the lean one compared with it
  const n0 = P.REC.length, c = P.S.aiMoveChoice(battle, mem), r = P.REC[n0], probs = [];
  if (!r || r.kind !== 'ai') probs.push('the full path drew no AI pick first'); else {
    if (r.n !== L.keys.length || JSON.stringify(r.w) !== JSON.stringify(L.w)) probs.push(`weights: full ${JSON.stringify(r.w)} | lean ${JSON.stringify(L.w)}`);
    if (r.label !== leanLabel(L)(r.v)) probs.push(`label: full ${r.label} | lean ${leanLabel(L)(r.v)}`);
    if (JSON.stringify(r.mv) !== JSON.stringify({by: FB.monsByIdx.indexOf(L.me), m: L.keys})) probs.push('mv: ' + JSON.stringify(r.mv));
    if (c !== leanChoice(L, r.v)) probs.push(`choice: full ${c} | lean ${leanChoice(L, r.v)}`); }
  STAT.leanCheck++; if (probs.length) { STAT.leanBad++; if (LEANN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); fs.writeFileSync(path.join(SHADOWDIR, `lean_${process.pid}_${WT.threadId}_${LEANN}.json`), JSON.stringify({probs, keys: L.keys, w: L.w, rec: r, choice: c}, null, 1)); console.error('[engine lean mismatch: ' + probs[0].slice(0, 300) + ']'); } }
  return c;   // (aiMoveChoice pushed its AIC entry itself)
}
// ---------------------------------------------------------------- the AI's odds at a turn start, without a run (prove.js aiOdds i = 0, flow()'s probes)
// A probe run opens the snapshot at an HP point, takes the case's fixed act, lets the AI pick and stops at the next die (aiOdds) or at the pick
// itself (a probe task). At a plain turn start (both sides choosing a move) the pick is the run's first die and its odds are the AI's cached
// answer for that HP (model()'s key: the snapshot's id, 'M', hpk()); the next die is the turn's first, found on the engine from the start
// state without a facade. Anything else (a miss, an open hard-switch gate, another kind of start, a turn without dice) runs the probe.
// RNB_ENGINE_ODDSCHECK=1: every answer made here is also run, and compared (the run's is used). Off in shadow mode.
const ODDSCHECK = process.env.RNB_ENGINE_ODDSCHECK === '1';
let TURN = new Map();   // snapshot -> act -> its turn-start facts (null: not a plain turn start); the snapshot string itself is the key (its hash is kept)
function turnInfo(snap, key, fact) {
  let by = TURN.get(snap); if (by === undefined) { if (TURN.size > 2000) TURN = new Map(); TURN.set(snap, by = new Map()); }
  let t = by.get(fact); if (t !== undefined) return t;
  t = null;
  const m = /^(move|switch) (.*?)( mega)?$/.exec(fact || ''), e = m && !m[3] ? prep(snap, key) : null;
  if (e) { HP.fill(0); E.ckOpen(e.id, HP, e.n1); setup(e); refresh();
    const r1 = FB.p1.activeRequest, r2 = FB.p2.activeRequest, q1 = r1 && r1.active && r1.active[0], q2 = r2 && r2.active && r2.active[0], me = FB.p2.active[0];
    if (!FB.ended && FB.requestState === 'move' && q1 && q2 && !r1.wait && !r1.forceSwitch && !r2.wait && !r2.forceSwitch && me && FB.p1.active[0] && !me.volatiles.perishsong && !P.S.struggling(q2)) {
      let p1c = null; try { p1c = P.S.toChoice(FB, m[1] === 'switch' ? {switch: m[2]} : {move: m[2], mega: false}); } catch (err) { p1c = null; }   // (a policy error: the run throws it)
      const ms = FB.monsByIdx; let frd0 = null; if (p1c && P.fieldReads) { P.FRD = null; frd0 = [...P.fieldReads(FB)]; }   // run0's fieldReads at the start (not HP-dependent)
      if (p1c) t = {e, frd0, meIdx: ms.indexOf(me), id: e.id, n1: e.n1, n: ms.length, act: ms.map(p => !!p.isActive), hp0: ms.map(p => p.hp), mx: ms.map(p => p.maxhp), side: ms.map(p => p.side.s), p1c, req: q2,
        a: m[1] === 'switch' ? 'switch ' + m[2] : 'move ' + m[2], trapped: !!(q2.trapped || q2.maybeTrapped), ch: new Map()}; } }
  by.set(fact, t); return t;
}
let TAWHY = '';   // (why turnAnswer said no, for the stats)
const AITURN = process.env.RNB_ENGINE_NOAITURN !== '1';
function turnAnswer(snap, sid, gkey, hp) {   // the cached answer at this HP point and what the pick needs, or null; fills HP for ckOpen
  TAWHY = 'off';
  if (LEANOFF || P.DBL || !P.peekKey || !P.FACT || P.MODE !== 'model' || P.RND || P.EXACT || MODE_ENV === 'js' || !planOK()) return null;
  const key = gkey ? cidKey(sid + '|') : null, t = turnInfo(snap, key, P.FACT); if (!t) { TAWHY = 'not a plain turn start'; return null; }
  HP.fill(0); let s = '', bench = false, ts = '', ha = 0, hq = 0;   // open()'s setHp (a live mon's HP is set, 1..maxhp), then hpk(): our benched mons alive or fainted only
  for (let i = 0; i < t.n; i++) { const x = hp[i] | 0, h0 = t.hp0[i], h = x > 0 && h0 > 0 ? Math.min(Math.max(1, x), t.mx[i]) : h0; HP[i] = x;
    s += (i ? ',' : '') + (i < t.n1 && !t.act[i] ? (h > 0 ? 'L' : 'D') : h); if (i >= t.n1 && !t.act[i] && h > 0) bench = true;
    if (i === t.meIdx) { ts += 'a'; ha = h; } else if (t.act[i]) { ts += 'p'; hq = h; } else ts += h > 0 ? 'L' : 'D'; }   // (prove.js turnKey())
  const mk = sid + '|M' + s + '|'; let v = P.peekKey(mk, gkey);
  if ((!v || !v.probs) && P.boxTurn) v = P.boxTurn(sid + '|M#' + ts, ha, hq, mk, gkey);   // the AI's answer kept for another HP point whose HP box holds these (ainative.js)
  if ((!v || !v.probs) && AITURN && P.aiTurn) {   // not cached: the AI's answer as the run's first pick would make it (the facade at this HP point)
    E.ckOpen(t.id, HP, t.n1); STAT.opens++; aiProbe(false); setup(t.e); refresh(); P.aiTurn(snap, FB); STAT.aiTurn++;
    v = P.peekKey(mk, gkey); if (!v || !v.probs) STAT.aiTurnMiss++; }
  if (!v || !v.probs) { TAWHY = 'answer not cached'; return null; }
  TAWHY = 'hard-switch gate open'; const a = ansOf(v);
  if (!process.env.RNB_NO_AI_HARDSWITCH && !t.trapped && bench && !gateShut(v, a)) return null;   // aiMoveChoice's hard-switch block (as leanOf)
  return {t, v, keys: a.keys, w: a.w, label: a.label, req: t.req};
}
function turnChoice(L, i) { const ch = L.t.ch, k = L.keys[i]; let c = ch.get(k); if (c === undefined) ch.set(k, c = leanChoice(L, i)); return c; }   // (the turn's request is fixed)
function turnOdds(snap, sid, gkey, hp, v0, probe) {   // aiOdds at i = 0: {w, n, a, hpr, aic, next} as the probe run makes it, or null
  const L = turnAnswer(snap, sid, gkey, hp); if (!L) return probe();
  let q = null;
  if (v0 < L.keys.length) {   // (else the run: 'tape index out of range', aiOdds keeps null)
    const t = L.t, aic = turnChoice(L, v0);
    TB[0] = v0; E.ckTape(1, 0, 1, 0);   // the probe's tape [v0], stopping at position 1: the first die after the pick
    E.ckOpen(t.id, HP, t.n1); aiProbe(false); const fl = 1 | 2 | 8; let st = E.ckStep(1, aic, 1, fl); if (st === 0) st = E.ckStep(0, t.p1c, 1, fl);
    let next;
    if (st === 4) next = KIND[T[4]] + T[5];
    else if (st === 0) { setup(t.e); refresh();   // a turn without dice: the run ends at our next choice or the battle's end (else it goes on: run it)
      const r1 = FB.p1.activeRequest; if (FB.ended || (r1 && !r1.wait)) next = null; }
    if (next === undefined) return probe();   // (the engine refused, or a send-in comes first)
    q = {w: L.w, n: L.keys.length, a: t.a, hpr: false, aic, next}; }
  P.RUNS = P.RUNS + 1; STAT.turnOdds++;   // (the run this answer stands for)
  if (ODDSCHECK) return oddsCheck(q, probe(), 'aiOdds');
  return q;
}
function turnPick(snap, sid, gkey, hp, probe) {   // a probe task stopping at the turn-start pick: its odds (PROBED), or null
  const L = turnAnswer(snap, sid, gkey, hp); if (!L) return probe();
  P.RUNS = P.RUNS + 1; STAT.turnPick++;
  if (ODDSCHECK) return oddsCheck(L.w.slice(), probe(), 'probe');
  return L.w.slice();
}
let ODDN = 0;
function oddsCheck(mine, js, what) {
  P.RUNS = P.RUNS - 1;   // (the run made the count)
  STAT.oddsCheck++; if (JSON.stringify(mine) !== JSON.stringify(js)) { STAT.oddsBad++; if (ODDN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); fs.writeFileSync(path.join(SHADOWDIR, `odds_${process.pid}_${WT.threadId}_${ODDN}.json`), JSON.stringify({what, mine, js}, null, 1)); console.error(`[engine odds mismatch (${what}): ${JSON.stringify(mine).slice(0, 200)} | ${JSON.stringify(js).slice(0, 200)}]`); } }
  return js;
}
// ---------------------------------------------------------------- the whole run on the engine (prove.js run0's native branch)
// At a plain turn start with the AI's answer cached (turnAnswer) the run needs no facade until its end: the engine opens the state at the HP
// point, the case's fixed act is taken as the policy's first call would (P.takeFact), the AI's pick is made as leanMove makes it, both choices
// go to the engine at once, and the facade is refreshed once, at the end, for run0's tail (runTail). The rest of the drive loop (a send-in
// before our next choice) runs as before (drive). RNB_ENGINE_NONATIVE=1: off; RNB_ENGINE_NATIVECHECK=1: every native run also runs on the
// facade path and the results are compared (that one is used). Off in shadow mode, with --merge-picks, for --tree's replays and walks.
const NATIVEOFF = process.env.RNB_ENGINE_NONATIVE === '1', NATIVECHECK = process.env.RNB_ENGINE_NATIVECHECK === '1'; let NATSKIP = false;
function native(snap, hp, wantSnap) {
  if (NATIVEOFF || NATSKIP || wantSnap || FULL || LEANOFF || !P.takeFact || P.PROBE === 0 || P.SENDIN || P.DBL || MERGE) { if (STATS) why('native: ' + offWhy(wantSnap)); return null; }
  const ck = P.CKEY, L = turnAnswer(snap, ck.slice(0, -1), P.GKEY, hp); if (!L || !L.t.frd0) { if (STATS) why('native: ' + (L ? 'no field reads' : TAWHY)); return null; }
  const t = L.t, rr = Math.random; let end = 'turn';
  E.ckOpen(t.id, HP, t.n1); STAT.opens++; STAT.native++; tapeSetup(); setup(t.e); P.FRD = new Set(t.frd0); P.BAT = FB;   // (the run's battle: labels, the AI's send-in code)
  try {
    P.takeFact(t.a);   // (Math.random = the dice, as the policy's first call sets it)
    aiProbe(false);    // (aiMoveChoice's first steps: the facade is refreshed at the end)
    const i = P.choose(L.keys.length, L.w, 'ai', L.label, {by: t.meIdx, m: L.keys});
    const c = turnChoice(L, i); global.__rnbBattle = FB; P.aicPush(c);
    FB.choose('p2', c, true); FB.choose('p1', t.p1c);
    const r1 = FB.p1.activeRequest;
    if (FB.ended) end = FB.winner === 'Player' ? 'WIN' : 'LOSS';   // (drive's loop ends: {win})
    else if (!(r1 && !r1.wait)) { const r = drive(FB, P.line, {warnings: new Set(), notes: []}); end = r.win ? 'WIN' : 'LOSS'; }   // a send-in first: the loop goes on
    // else: our next choice: the policy's second call would throw Stop
  } catch (e) { if (!(e instanceof P.Stop)) throw e; } finally { Math.random = rr; }
  return {bat: FB, end, a0: t.act.slice(), mx: t.mx.slice(), ps: FB.psLike};
}
const MERGE = process.argv.includes('--merge-picks');
function offWhy(wantSnap) { if (wantSnap) return 'a snapshot run'; if (FULL) return 'a replay or walk'; if (P.PROBE === 0) return 'a probe of the first pick'; return 'off'; }
let NATN = 0;
function nativeCheck(run0, snap, hp, tape, rollv) {   // the native run, then the facade path's; compared; the facade path's result (or exception) is used
  const n0 = STAT.native; let r1 = null, e1 = null; try { r1 = run0(snap, hp, tape, rollv, false); } catch (e) { e1 = e; }
  if (STAT.native === n0) { if (e1) throw e1; return r1; }   // (it was not a native run)
  if (e1 instanceof Fallback) throw e1;
  const j1 = r1 && JSON.stringify(norm(r1)); NATSKIP = true; let r2 = null, e2 = null; try { r2 = run0(snap, hp, tape, rollv, false); } catch (e) { e2 = e; } finally { NATSKIP = false; }
  P.RUNS--; STAT.nativeCheck++; const probs = [];
  if (!!e1 !== !!e2 || (e1 && String(e1.message) !== String(e2.message))) probs.push(`exception: native ${e1 && e1.message} | facade ${e2 && e2.message}`);
  else if (r1 && r2) { for (const d of C.diff(JSON.parse(JSON.stringify(norm(r2))), JSON.parse(j1))) probs.push('result ' + d); }
  if (probs.length) { STAT.nativeBad++; if (NATN++ < 20) { fs.mkdirSync(SHADOWDIR, {recursive: true}); fs.writeFileSync(path.join(SHADOWDIR, `native_${process.pid}_${WT.threadId}_${NATN}.json`), JSON.stringify({hp, tape, rollv: [...rollv], probs, native: r1 && JSON.parse(j1), facade: r2 && norm(r2)}, null, 1)); console.error('[engine native mismatch: ' + probs[0].slice(0, 300) + ']'); } }
  if (e2) throw e2; return r2;
}
// for the server's memory guard (prove.js usedMem / liveMem / the worker trim): native bytes of this isolate's states (+ the process-wide shared
// preps and AI answer stores when shared), and the trims: 1 the states (and their ids' holders), 2 also the shared preps and the AI stores
function memBytes(shared) { if (!E.ckMem) return 0; const m = E.ckMem(); return m[0] + (shared ? m[2] + (E.aiBoxMem ? E.aiBoxMem() : 0) : 0); }
function trim(level) { if (!INIT) return; clearStates(); if (level > 1) { if (E.ckShareClear) E.ckShareClear(); if (E.aiBoxClear) E.aiBoxClear(); } }
const API = {E, popOpen, popFacade, popLines, vidOf, ids: () => IDS, bind, eligible, open, run, replay, preload, turnOdds, turnPick, native, notice, Fallback, STAT, isFallback: e => e instanceof Fallback, readView, readLines, isTok, tokHead, tokSave, memBytes, trim};
module.exports = API;
