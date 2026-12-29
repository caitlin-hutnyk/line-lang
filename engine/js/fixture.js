// Builds the Leader Brawly fixture battle exactly like the checker does (tool/sim/sim.js runOne setup), at the first decision point.
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..', '..', 'tool');
const FIX = path.join(__dirname, '..', '..', 'tool/checker/plans');
process.env.RNB_BOX = process.env.RNB_BOX || path.join(FIX, 'brawly2_order_box.txt');
const S = require(ROOT + '/sim/sim');
const R = require(ROOT + '/sim/rnbmod');
const D = require(ROOT + '/lib/data');
const {Battle} = require(ROOT + '/node_modules/@pkmn/sim');
// RNB_FIX_PARTY='A@Item,B,...' (with RNB_BOX) walks another party, e.g. tool/checker/plans/brawly_loop.line's; RNB_FIX_TRAINER='Leader Roxanne'
// another trainer (the line's trainer: header)
const PARTY = process.env.RNB_FIX_PARTY ? process.env.RNB_FIX_PARTY.split(',').map(x => x.trim()) : ['Masquerain@Oran Berry', 'Paras@Oran Berry', 'Togedemaru@Oran Berry', 'Buizel@Oran Berry', 'Grotle@Oran Berry', 'Timburr@Oran Berry'];
const TRAINER = process.env.RNB_FIX_TRAINER || 'Leader Brawly';
// RNB_FIX_FOE='A@Item,...' (test walks only): the AI side is a party from the same box instead of the trainer (effects no trainer has yet,
// e.g. an AI-side U-turn into Iron Barbs, or a player-side Defiant)
const FOE = process.env.RNB_FIX_FOE ? process.env.RNB_FIX_FOE.split(',').map(x => x.trim()) : null;
const foeSets = () => (FOE ? S.playerSets(FOE) : S.trainerSets(D.findTrainer(TRAINER)));
function sets() { return {p1: S.playerSets(PARTY), p2: foeSets()}; }
// a fresh battle at turn 1's decision point (same calls as runOne before its loop)
// RNB_FIX_RANDOM=1 (test walks only): both sides are random sets, new ones for every seed, made of every ability / item / move the engine has
// (or of RNB_FIX_POOL='a:moxie,i:lifeorb,m:surf'); RNB_FIX_FOCUS='a:..,m:..': each id is on about one mon in three. RNB_FIX_JSONLY=1: no engine check of the ids.
const RANDOM = !!process.env.RNB_FIX_RANDOM;
let POOL = null;
function pool() {
  if (POOL) return POOL; const ENG = require(path.join(__dirname, '..', 'build', 'rnb_engine.node')); ENG.load(path.join(__dirname, '..', 'data', 'dex.json'));
  const dj = require('../data/dex.json'), CORE = require('./capcore').CORE, {Dex} = require(ROOT + '/node_modules/@pkmn/sim'), dex = Dex.forFormat('gen8customgame'), ok = p => !p.length;
  const only = process.env.RNB_FIX_POOL ? process.env.RNB_FIX_POOL.split(',').map(x => x.trim()) : null, want = k => !only || only.includes(k);
  const ids = (o, g) => Object.keys(o).filter(id => dex[g].get(id).exists);
  POOL = {species: ids(dj.species, 'species').filter(id => { const s = dex.species.get(id); return !s.forme && s.num > 0 && !s.battleOnly && !['ditto', 'shedinja', 'castform', 'arceus', 'silvally', 'mimikyu', 'eiscue', 'aegislash', 'cramorant', 'morpeko', 'wishiwashi', 'zygarde', 'minior', 'darmanitan', 'cherrim', 'meloetta', 'genesect'].includes(id); }),
    a: ids(dj.abilities, 'abilities').filter(id => want('a:' + id) && !CORE.has(id) && ok(ENG.capability([id], [], []))),
    i: ids(dj.items, 'items').filter(id => want('i:' + id) && !CORE.has(id) && !dex.items.get(id).megaStone && ok(ENG.capability([], [id], []))),
    m: ids(dj.moves, 'moves').filter(id => want('m:' + id) && !CORE.has(id) && id !== 'struggle' && !dex.moves.get(id).isZ && !dex.moves.get(id).isMax && ok(ENG.capability([], [], [id])))};
  // RNB_FIX_MEGA=1: about one mon in three is a mega-capable species holding its stone (the stones whose mega the engine can run)
  POOL.mega = !process.env.RNB_FIX_MEGA ? [] : ids(dj.items, 'items').map(id => dex.items.get(id)).filter(it => it.megaStone && typeof it.megaStone === 'object' && ok(ENG.capability([], [it.id], [])))
    .flatMap(it => Object.entries(it.megaStone).filter(([b, m]) => dex.species.get(b).exists && dex.species.get(m).exists && ok(ENG.capability([dex.species.get(b).abilities[0]].map(x => dex.abilities.get(x).id), [], []))).map(([b]) => [b, it.name]));
  // RNB_FIX_AIDEX=1: only what the trainer AI's damage calc knows (engine/js/aibattle.js)
  if (process.env.RNB_FIX_AIDEX) { const J = require('../data/aidex.json'); for (const [k, g] of [['species', 'species'], ['a', 'abilities'], ['i', 'items'], ['m', 'moves']]) { const s = new Set(J[g].map(x => x.name)), dg = {a: 'abilities', i: 'items', m: 'moves', species: 'species'}[k]; POOL[k] = POOL[k].filter(id => s.has(dex[dg].get(id).name)); }
    const it = new Set(J.items.map(x => x.name)); POOL.mega = POOL.mega.filter(([, i]) => it.has(i)); }
  POOL.focus = (process.env.RNB_FIX_FOCUS || '').split(',').map(x => x.trim()).filter(Boolean); POOL.dex = dex; return POOL;
}
function randomSets(seed, n = 6) {
  const P = pool(), r = S.mulberry32(seed * 2654435761 + 99), at = a => a[Math.floor(r() * a.length)];
  return [0, 1].map(side => Array.from({length: n}, (_, i) => { const f = P.focus.filter(() => r() < 0.34), of = k => f.filter(x => x.startsWith(k + ':')).map(x => x.slice(2));
    const moves = new Set(of('m').slice(0, 4)); for (let t = 0; moves.size < 4 && t < 60; t++) { const m = at(P.m); if (m && (P.dex.moves.get(m).category !== 'Status' || r() < 0.5)) moves.add(m); }
    const mg = P.mega.length && r() < 0.34 ? at(P.mega) : null, sp = P.dex.species.get(mg ? mg[0] : of('s')[0] || at(P.species));
    return {name: (side ? 'F' : 'P') + i + sp.name.slice(0, 10), species: sp.name, ability: P.dex.abilities.get(of('a')[0] || at(P.a) || 'blaze').name, item: mg ? mg[1] : r() < 0.2 && !of('i').length ? '' : P.dex.items.get(of('i')[0] || at(P.i) || '').name, moves: [...moves].map(m => P.dex.moves.get(m).name),
      nature: at(['Hardy', 'Adamant', 'Modest', 'Jolly', 'Timid', 'Bold', 'Calm']), level: 40 + Math.floor(r() * 12), gender: sp.gender || at(['M', 'F']), evs: {hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0}, ivs: {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: Math.floor(r() * 32)}}; }));
}
// doubles (RNB_FIX_DOUBLES=1, or the trainer's own battle type): the same battle as tool/sim/sim2.js runOne sets up
const DBL = !!process.env.RNB_FIX_DOUBLES || (!FOE && !RANDOM && /double/i.test(D.battleType(TRAINER).kind));
const SN = DBL ? require(ROOT + '/checker/snap') : null;
const LINE = seed => (RANDOM ? splitLine((([p1, p2]) => ({trainer: TRAINER, _p1: p1, _p2: p2, _p2order: null, _isT1: null}))(randomSets(seed[0]))) : FOE ? {trainer: TRAINER, _p1: S.playerSets(PARTY), _p2: foeSets(), _p2order: null, _isT1: null} : SN.S2.prepare({party: PARTY, trainer: D.findTrainer(TRAINER)}));
// RNB_FIX_SPLIT=1 / RNB_FIX_TAG=1 (random sets): two trainers on the AI's side (mons 1, 3, 5 / 2, 4, 6) / an NPC partner in your second slot (its mons 2, 5, 6)
const splitLine = l => { if (process.env.RNB_FIX_SPLIT) { const t1 = new Set(l._p2.filter((x, i) => i % 2 === 0)); l._p2order = [...l._p2.filter(x => t1.has(x)), ...l._p2.filter(x => !t1.has(x))]; l._isT1 = x => t1.has(x); }
  if (process.env.RNB_FIX_TAG) { l._p1.forEach((x, i) => { if (i === 1 || i > 3) x.npcPartner = true; }); l._tag = true; l.partnerSend = process.env.RNB_FIX_TAG === 'score' ? 'score' : 'order'; } return l; };
let line = null;
const hook = b => (DBL ? SN.hook2(b, line) : b);   // a restored doubles battle's per-battle hooks
function makeDouble(seed) {
  line = LINE(seed); const battle = new Battle({formatid: 'gen8doublescustomgame', seed: S.battleSeed(seed)});
  SN.hook2(battle, {});
  battle.setPlayer('p1', {name: 'Player', team: line._p1}); battle.setPlayer('p2', {name: 'AI', team: line._p2});
  SN.S2.ownerHooks(battle, line);
  R.fixPP(battle, FOE || RANDOM ? null : line.trainer); R.locationField(battle, FOE || RANDOM ? null : line.trainer);
  SN.S2.refillHooks(battle, line); SN.S2.tagHooks(battle, line);
  if (battle.p1.activeRequest && battle.p1.activeRequest.teamPreview) { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
  return battle;
}
function makeBattle(seed = [1, 7, 13, 101], party = PARTY) {
  if (DBL) return makeDouble(seed);
  const s = RANDOM ? (([p1, p2]) => ({p1, p2}))(randomSets(seed[0])) : {p1: S.playerSets(party), p2: foeSets()};
  const battle = new Battle({formatid: 'gen8customgame', seed: S.battleSeed(seed)});
  battle.setPlayer('p1', {name: 'Player', team: s.p1});
  battle.setPlayer('p2', {name: 'AI', team: s.p2});
  R.fixPP(battle, FOE || RANDOM ? null : D.findTrainer(TRAINER));
  R.locationField(battle, FOE || RANDOM ? null : D.findTrainer(TRAINER));
  if (battle.p1.activeRequest && battle.p1.activeRequest.teamPreview) { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
  return battle;
}
module.exports = {DBL, lineOf: () => line, hook, ROOT, FIX, S, R, D, Battle, PARTY, TRAINER, sets, makeBattle};
