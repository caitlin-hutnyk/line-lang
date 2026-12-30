// Monte Carlo battle runner: Showdown engine (R&B-patched) + our R&B AI model for the trainer + a line "policy" for the player.
'use strict';
const {Battle} = require('@pkmn/sim');
const R = require('./rnbmod');
const D = require('../lib/data');
const M = require('../lib/mons');
const AI = require('../lib/ai');
const {calc, gen, toID} = D;
// Showdown's move request can name a move 'Return 102' / 'Hidden Power Fire 60': match on the id with the trailing power stripped
const sameMove = (m, name) => { const a = toID(m.move), b = toID(name); return a === b || m.id === b || a.replace(/\d+$/, '') === b; };

R.apply();
const EV0 = {hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0};
const IV31 = {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31};

// ---------- team construction ----------
// trainer data uses calc-style IV keys (at/df/sa/sd/sp); Showdown needs atk/def/spa/spd/spe
const IVKEY = {hp: 'hp', at: 'atk', atk: 'atk', df: 'def', def: 'def', sa: 'spa', spa: 'spa', sd: 'spd', spd: 'spd', sp: 'spe', spe: 'spe'};
function ivsToPS(iv) { const o = {}; for (const [k, v] of Object.entries(iv || {})) if (IVKEY[k]) o[IVKEY[k]] = v; return o; }
function trainerSets(tname) {
  const party = D.TRAINERS[tname] || D.TRAINERS[Object.keys(D.TRAINERS).find(k => k.toLowerCase() === String(tname).toLowerCase())];   // Line is case-insensitive (2026-11-28)
  if (!party) throw new Error(`unknown trainer ${tname}`);
  return party.map(e => {
    let species = (e.species === 'Greninja-Ash' && e.set.ability === 'Battle Bond' ? 'Greninja-Bond'
      : e.species === 'Aegislash-Blade' && e.set.ability === 'Stance Change' ? 'Aegislash' : e.species), ability = e.set.ability;   // enters Shield (2026-10-12)
    // 2026-10-11 (user, Matt Gyarados): an AI mega ENTERS as its base form holding the stone and megas on its first turn (Showdown 'move N mega').
    // Creating it as the Mega species made Sticky Web hit Mega Gyarados (grounded) although base Gyarados is Flying: the real Gyarados is never webbed.
    if (/-Mega/.test(e.species) && M.isMegaStone(e.set.item)) {
      const bf = M.baseFormOf({name: e.species, meta: {trainer: tname, index: e.index}});
      if (bf) { species = bf.species; ability = bf.abilities[0]; }
    }
    // ROM SPECIES_MINIOR is the METEOR form (docs/rom_re/static_damage.md; Swimmer Dean): Showdown 'Minior' is the Core (2026-10-18)
    if (species === 'Minior') species = 'Minior-Meteor';
    return {species, level: e.set.level, ability, item: e.set.item || '', nature: e.set.nature || 'Hardy',
      ivs: Object.assign({}, IV31, ivsToPS(e.set.ivs)), evs: EV0, moves: e.set.moves.slice(), gender: 'F'};
  });
}
// player: list of "Handle@Item" strings (box handles / species), in party order
// BUG-283: box (F)/(M) tag wins; genderless species -> 'N'; untagged gendered species keep the old 'M' default
const genderFor = (species, g) => { const sp = gen.species.get(toID(species)); return sp && sp.gender === 'N' ? 'N' : (g || (sp && (sp.gender === 'F' || sp.gender === 'M') ? sp.gender : 'M')); };
const STATS6 = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
function playerSets(specs, realBox) {
  const box = M.loadBox();
  return specs.map(spec => {
    // realBox: a set object for a mon that IS in the box is replaced by the real box set (item kept)
    // (spec.hypo = true keeps a hypothetical set as written: Rare Candy evos, Heart Scale IVs, ...)
    if (realBox && typeof spec === 'object' && !spec.hypo) {
      const b = Object.values(box).find(x => toID(x.species) === toID(spec.species));
      if (b) spec = (spec.handle || b.handle) + (spec.item ? '@' + spec.item : '');
    }
    // hypothetical mon (not in the box): pass a full set object {species, level, ability, nature, moves, item, handle}
    if (typeof spec === 'object') return Object.assign({item: '', nature: 'Hardy', evs: EV0}, spec,
      {gender: genderFor(spec.species, spec.gender), ivs: Object.assign({}, IV31, spec.ivs || {}), handle: spec.handle || spec.species});
    // "Mon@Item{lvl=33,ability=X,moves=A/B/C/D,nature=N}" (mods may also sit before the @). They used to be folded into the item name:
    // "Hitmonlee@Muscle Band{lvl=33}" ran at the box level with no item (BUG-D32, Chelle round 3). Unknown mods are an error, not ignored.
    // species= is a Rare Candy evolution of a box mon (BUG-D41: "Krokorok{species=Krookodile,lvl=36}"); a space splits only before a new key=, so
    // multi-word move names survive (moves=Ice Punch/Thunder Punch)
    const mods = {}; spec = spec.replace(/\{([^}]*)\}/g, (_, body) => { for (const kv of body.split(/[,;]\s*|\s+(?=[\w.]+=)/).map(x => x.trim()).filter(Boolean)) {
      const i = kv.indexOf('='), k = kv.slice(0, i), v = i < 0 ? undefined : kv.slice(i + 1);
      if (!/^(lvl|ability|moves|nature|species|learn|ivs|iv\.(hp|atk|def|spa|spd|spe))$/.test(k) || v === undefined) throw new Error(`party mod "${kv}" not supported (lvl= ability= moves=A/B nature= species= learn=New>Old ivs=31/31/31/31/31/31 iv.spe=31)`);
      if (k === 'learn') (mods.learn = mods.learn || []).push(v);
      // IVs (user, 2026-12-18): ivs= all six in HP/Atk/Def/SpA/SpD/Spe order (or one number for all six), iv.<stat>= one stat (a Heart Scale); 0-31
      else if (k === 'ivs' || k.startsWith('iv.')) { const vs = v.split('/').map(x => x.trim()), bad = vs.find(x => !/^\d+$/.test(x) || +x > 31);
        if (bad !== undefined || (k === 'ivs' && vs.length !== 1 && vs.length !== 6) || (k !== 'ivs' && vs.length !== 1)) throw new Error(`party mod "${kv}": an IV is a whole number from 0 to 31${k === 'ivs' ? ', six of them split by / (HP/Atk/Def/SpA/SpD/Spe) or one for all six' : ''}`);
        mods.ivs = mods.ivs || {}; if (k === 'ivs') STATS6.forEach((st, j) => { mods.ivs[st] = +vs[vs.length === 1 ? 0 : j]; }); else mods.ivs[k.slice(3)] = +vs[0]; }
      else mods[k] = v; } return ''; });
    const [h, item] = spec.split('@').map(x => (x || '').trim());
    const s = Object.values(box).find(b => toID(b.handle) === toID(h) || toID(b.species) === toID(h));
    if (!s) throw new Error(`${h} not in box`);
    // learn=New>Old (the edit: header's "learns New over Old"): New takes Old's slot; learn=New with fewer than 4 moves adds it at the end
    const moves = mods.moves ? mods.moves.split('/').map(x => x.trim()) : s.moves.slice();
    for (const l of mods.learn || []) { const [nw, old] = l.split('>').map(x => x.trim()), mv = gen.moves.get(toID(nw));
      if (!mv) throw new Error(`${s.handle}: ${nw} is not a move`);
      if (old) { const i = moves.findIndex(x => toID(x) === toID(old)); if (i < 0) throw new Error(`${s.handle} does not know ${old} (its moves: ${moves.join(', ')})`); moves[i] = mv.name; }
      else if (moves.length < 4) moves.push(mv.name); else throw new Error(`${s.handle} already knows 4 moves: say which one ${mv.name} replaces (${s.handle} learns ${mv.name} over <move>)`); }
    if (mods.lvl && !(+mods.lvl >= 1 && +mods.lvl <= 100)) throw new Error(`${s.handle}: level ${mods.lvl} is not a level from 1 to 100`);
    return {species: mods.species || s.species, level: mods.lvl ? +mods.lvl : s.level, ability: mods.ability || s.ability, item: item || '', nature: mods.nature || s.nature || 'Hardy',
      ivs: Object.assign({}, IV31, s.ivs || {}, mods.ivs || {}), evs: EV0, moves, gender: genderFor(mods.species || s.species, s.gender), handle: s.handle};
  });
}

// ---------- sim state -> calc Pokemon (what the AI model consumes) ----------
const calcName = p => (p.species.name === 'Greninja-Bond' ? 'Greninja' : p.species.name === 'Aegislash' ? 'Aegislash-Shield' : p.species.name);   // calc names Shield form 'Aegislash-Shield' (2026-10-12)   // calc has no Greninja-Bond
const NOJSON = () => undefined;   // the native AI's view sources (the battle itself) are left out of any JSON of the AI's arguments (shadow logs)
// An ability whose effect is running now: the ROM's AI reads the same battler flags as the battle (GetBattlerTotalSpeedStat: Unburden x2, Slow
// Start /2; CalcAttackStat: Flash Fire x1.5, Slow Start /2), so the view needs the calc's toggle. Until 2026-12-16 it was never set: Ranger
// Jackson's AI saw Hawlucha at 166 Spe after its Aspear Berry (really 332) and the sim sent Ambipom; the game sent Kingler.
// Same tests as rnbmod.js getStat. engine/js/aifast.js keys its templates on it.
function abilityLive(p) {
  const id = p.getAbility().id, v = p.volatiles || {}, as = p.abilityState || {};
  if (id === 'unburden') return !p.item && !!(v.unburden || as.unburden);
  if (id === 'flashfire') return !!v.flashfire;
  if (id === 'slowstart') return !!(v.slowstart || as.counter);
  return false;
}
function toCalc(p, side) {
  const species = calcName(p);   // = the calc Pokemon's .name
  const item = p.item ? p.getItem().name : '';
  const ability = p.getAbility().name;
  // Hidden Power: Showdown stores the slot as 'Hidden Power' (type in p.hpType); the calc needs the typed name or it treats it as Normal
  const moves = p.moveSlots.map(s => new calc.Move(gen, s.id === 'hiddenpower' ? 'Hidden Power ' + p.hpType : s.move, {ability, item, species}));
  const b = p.boosts;
  const q = new calc.Pokemon(gen, species, {
    level: p.level, ability, abilityOn: abilityLive(p), item, nature: p.set.nature, ivs: p.set.ivs, evs: EV0, gender: p.gender,
    boosts: {atk: b.atk, def: b.def, spa: b.spa, spd: b.spd, spe: b.spe},
    status: p.status || '', toxicCounter: p.statusState && p.statusState.stage || 0, moves,
    // e2e E-03: the battler's CURRENT types (Protean/Libero, Soak, Burn Up, Reflect Type, Forest's Curse...): gBattleMons types in the ROM
    ...(curTypesOverride(p)),
  });
  applyCurTypes(q, p);
  q.originalCurHP = p.hp;
  q.meta = {side, realBoosts: true, focusEnergy: !!(p.volatiles && p.volatiles.focusenergy), gender: p.gender || 'N'};   // gender: e2e E-01 (ai.js genderOf reads meta.gender)
  return q;
}
function curTypesOverride(p) {
  const ty = p.getTypes(true), sp = p.species.types;
  return ty.length && ty.join('/') !== sp.join('/') ? {overrides: {types: ty.slice()}} : {};
}
// The calc deep-merges `overrides.types` into the species' type array (Soaked Roselia came out Water/Poison, so the AI never saw a Soaked
// mon as Toxic-able and kept re-using Soak: n22 2026-10-24). Set the current types exactly, also on clones (same as lib/mons.js setTypes).
function applyCurTypes(q, p) {
  const o = curTypesOverride(p); if (!o.overrides) return q;
  const ty = o.overrides.types;
  const set = x => { x.species = Object.assign({}, x.species, {types: ty.slice()}); x.types = ty.slice(); const oc = x.clone; x.clone = function () { return set(oc.call(this)); }; return x; };
  return set(q);
}
// e2e E-04: ROM gDisableStructs.protectUses (Cmd_setprotectlike): +1 per successful Protect-family use, reset to 0 when one fails or when
// the previous resulting move was not a protection move; NOT reset by using other moves (ROM-read: 1 for 3 turns after one Protect);
// cleared on switch. Showdown's stall volatile (counter 3/9/27, 2-turn duration) is a different thing: lib/ai.js reads aiProtectCount = protectUses.
{ const {Pokemon} = require('@pkmn/sim');
  // BUG-398: remember which stats a mon's stages touched since it entered (reset by clearVolatile = switch-in / out)
  if (!Pokemon.prototype.__rnbTouchHook) { Pokemon.prototype.__rnbTouchHook = true;
    for (const fn of ['boostBy', 'setBoost']) { const f0 = Pokemon.prototype[fn]; if (typeof f0 === 'function') Pokemon.prototype[fn] = function (b) { const r = f0.apply(this, arguments); this.__rnbTouched = this.__rnbTouched || new Set(); if (b && typeof b === 'object') for (const k of Object.keys(b)) this.__rnbTouched.add(k); return r; }; }
    const cv = Pokemon.prototype.clearVolatile; if (typeof cv === 'function') Pokemon.prototype.clearVolatile = function () { this.__rnbTouched = new Set(); return cv.apply(this, arguments); }; }
  const PROT = new Set(['protect', 'detect', 'endure', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'silktrap', 'wideguard', 'quickguard', 'craftyshield', 'matblock']);
  const VOL = new Set(['protect', 'endure', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'silktrap']);
  if (!Pokemon.prototype.__rnbPU) { Pokemon.prototype.__rnbPU = true;
    const mu = Pokemon.prototype.moveUsed;
    Pokemon.prototype.moveUsed = function (move, ...a) { const id = move && (move.id || move); const isP = PROT.has(id);
      if (isP) { if (!this.__rnbLastProt) this.__rnbProtUses = 0; this.__rnbProtTry = true; }
      this.__rnbLastProt = isP; return mu.call(this, move, ...a); };
    const av = Pokemon.prototype.addVolatile;
    Pokemon.prototype.addVolatile = function (status, ...a) { const r = av.call(this, status, ...a); const id = status && (status.id || status);
      if (r && VOL.has(id) && this.__rnbProtTry) { this.__rnbProtUses = (this.__rnbProtUses || 0) + 1; this.__rnbProtTry = false; } return r; };
    const cv = Pokemon.prototype.clearVolatile;
    Pokemon.prototype.clearVolatile = function (...a) { this.__rnbProtUses = 0; this.__rnbProtTry = false; this.__rnbLastProt = false; return cv.apply(this, a); }; } }
function romProtectUses(p) { if (p.__rnbProtTry) { p.__rnbProtUses = 0; p.__rnbProtTry = false; } return p.__rnbProtUses || 0; }
function fieldOf(battle) {
  const sideF = s => {
    const c = s.sideConditions;
    return {sr: !!c.stealthrock, spikes: c.spikes ? c.spikes.layers : 0, toxicSpikes: c.toxicspikes ? c.toxicspikes.layers : 0, stickyWeb: !!c.stickyweb, reflect: !!c.reflect, lightScreen: !!c.lightscreen,
      auroraVeil: !!c.auroraveil, tailwind: !!c.tailwind};
  };
  const w = battle.field.weather, t = battle.field.terrain;
  const W = {raindance: 'Rain', sunnyday: 'Sun', sandstorm: 'Sand', hail: 'Hail', primordialsea: 'Heavy Rain', desolateland: 'Harsh Sunshine'};
  const T = {electricterrain: 'Electric', grassyterrain: 'Grassy', psychicterrain: 'Psychic', mistyterrain: 'Misty'};
  // Trick Room for the AI model (was missing: the AI re-clicked TR every turn and toggled it off; r121 Vanessa 2026-10-07)
  return {gameType: 'Singles', weather: W[w], terrain: T[t], trickRoom: !!(battle.field.pseudoWeather && battle.field.pseudoWeather.trickroom), player: sideF(battle.p1), ai: sideF(battle.p2)};
}

// e2e E-01 (AI-in-the-loop differential, 2026-10-19): ROM state the AI reads that the Showdown->ai.js conversion dropped.
// Player side (CheckMoveLimitations(you) in CanTargetFaintAi / threat helpers): choice lock, Encore, Disable, PP per slot, ate a berry
// (Belch), recharging / Truant loafing (incapacitated); AI side: Stockpile count, consumed item (Recycle), pending Wish, choice lock.
function romAiPlayerState(foe) {
  if (!foe) return {};
  const nm = id => { const sl = id && foe.moveSlots.find(s => s.id === id); return sl ? sl.move : undefined; };
  const v = foe.volatiles || {};
  return {
    playerLockedMove: v.choicelock && foe.item && /^choice/.test(foe.item) ? nm(v.choicelock.move) : undefined,
    playerEncoredMove: v.encore ? nm(v.encore.move) : undefined,
    playerDisabledMove: v.disable ? nm(v.disable.move) : undefined,
    playerMovePP: foe.moveSlots.map(s => s.pp),
    playerAteBerry: !!foe.ateBerry,
    playerRecharging: !!v.mustrecharge,
    playerTruantLoafing: !!v.truant && foe.hasAbility('truant'),
  };
}
function romAiSelfState(me) {
  const v = me.volatiles || {};
  const w = me.side && me.side.slotConditions && me.side.slotConditions[me.position] && me.side.slotConditions[me.position].wish;
  return {aiStockpile: v.stockpile ? v.stockpile.layers || 0 : 0, aiUsedItem: me.lastItem ? me.battle.dex.items.get(me.lastItem).name : undefined,
    aiWish: !!w, aiChoiceLocked: v.choicelock && me.item && /^choice/.test(me.item) ? (me.moveSlots.find(s => s.id === v.choicelock.move) || {}).move : undefined};
}

// e2e E-02: switch-in picker context lib/ai.js switchIn() reads (opts.playerVolatiles, opts.slotVolatiles, opts.moldBreaker):
// a mid-turn send-in for a LIVE AI mon (pivot / Emergency Exit / Eject Button / Eject Pack) is calced in the leaving mon's slot
// (gStatuses3 stays: slotVolatiles) with gBattlerAttacker = the candidate's slot for its own U-turn/Volt Switch/Flip Turn
// ('candidate') or your battler when your hit triggered it ('player'); a post-KO send-in (fainted slot) has neither.
function pickerContext(old, foe) {
  const o = {playerVolatiles: foe ? Object.keys(foe.volatiles) : []};
  if (!old || old.fainted || old.hp <= 0) return o;
  o.slotVolatiles = Object.keys(old.volatiles);
  const lm = old.moveThisTurn && old.lastMove ? old.battle.dex.moves.get(old.lastMove.id) : null;
  o.moldBreaker = lm && lm.selfSwitch ? 'candidate' : 'player';
  return o;
}

// ---------- AI decisions ----------
function pick(probs) {
  global.__rnbPick = true; let r; try { r = Math.random(); } finally { global.__rnbPick = false; } let last = null;   // the line checker's dice tell this draw from the AI's coins by the flag
  for (const [k, v] of Object.entries(probs)) { last = k; r -= v; if (r <= 0) return k; }
  return last;
}
// the AI can only Struggle (every move out of PP, disabled or locked out)
const struggling = req => req.moves.length === 1 && req.moves[0].id === 'struggle';
function aiMoveChoice(battle, mem) {
  const me = battle.p2.active[0], foe = battle.p1.active[0];
  const req = battle.p2.activeRequest.active[0];
  R.romAiProbe(battle, me);   // ROM AI scoring side effect (toxic counter bump, rnbmod C08); before the AI reads the counter
  const st = {
    f: fieldOf(battle), trials: 1,
    aiFirstTurn: me.activeTurns <= 1,   // Showdown's nextTurn() has already counted the entry turn at the first decision
    aiLastMove: me.lastMove ? me.lastMove.name : undefined,
    playerLastMove: foe.lastMove ? foe.lastMove.name : undefined,
    playerRevealed: foe.moveSlots.filter(sl => sl.used).map(sl => sl.move),   // ROM battleHistory usedMoves (ShouldRecover / AI_WhoStrikesFirst)
    aiAteBerry: !!me.ateBerry, aiUsedMoves: me.moveSlots.filter(sl => sl.used).map(sl => sl.move),   // Last Resort (ROM CanUseLastResort)
    aiAlive: battle.p2.pokemon.filter(p => p.hp > 0).length,
    playerAlive: battle.p1.pokemon.filter(p => p.hp > 0).length,
    aiVolatiles: Object.keys(me.volatiles), playerVolatiles: Object.keys(foe.volatiles),
    aiPerishCount: me.volatiles.perishsong ? me.volatiles.perishsong.duration - 1 : undefined,   // BUG-469: AI.perishSwitch needs the ROM count (0 = Showdown duration 1); it was never set, so the perish switch never fired
    aiLastMoveFailed: !!me.__rnbLMF,   // BUG-755
    aiProtectCount: romProtectUses(me),   // e2e E-04 (was Showdown stall.counter: 3 after one Protect)
  };
  Object.assign(st, romAiPlayerState(foe), romAiSelfState(me));   // e2e E-01
  // The AI's calc views are pure functions of battle state that nothing below changes, so they are built when first used (same objects,
  // same order of first use as building them here). The line checker's AI cache (AI.scoreMovesLazy, prove.js) usually needs none (2026-11-27).
  let aiC0 = null; const aiCalc = () => { if (aiC0) return aiC0;
  let aiC = toCalc(me, 'ai'); aiC.meta.retaliateBoost = retaliateTimer1(battle, battle.p2);
  // 2026-10-11 (T&L play-test seed 168): the ROM scores only USABLE moves (PP > 0, not disabled). Scoring a 0-PP move and then
  // falling back to the first available slot sent Hoopa's Hyperspace Hole into an immune Krookodile instead of Substitute.
  { const usable = aiC.moves.filter(m => req.moves.some(r => sameMove(r, m.name) && !r.disabled));
    if (usable.length && usable.length < aiC.moves.length) aiC.moves = usable; }
  const mf = R.movedFirstLast(battle); if (mf) aiC.meta.movedFirst = mf;   // Analytic/Payback bug
  // Megas: on its first turn out the AI chooses the move as the BASE form (mechanics.md; Shelly's Blastoise: Smash locked in base view). 2026-10-05
  if (st.aiFirstTurn) { const bf = M.baseFormOf(aiC); if (bf) { const meta = aiC.meta; aiC = M.withState(aiC, {species: bf.species, ability: bf.abilities[0]}); aiC.meta = Object.assign({}, meta, aiC.meta || {}); mem.warnings.add(`AI ${me.species.name} first-turn move chosen as base ${bf.species} (${bf.abilities[0]})`); } }
  return aiC0 = aiC; };
  // ROM U-turn rule needs the AI's hard-switch candidates (alive, benched), in FIXED trainer party order
  const benchMons = battle.p2.pokemon.filter(p => p.hp > 0 && !p.isActive).sort((a, b) => battle.p2.team.indexOf(a.set) - battle.p2.team.indexOf(b.set));
  let bench0 = null; const benchCalc = () => bench0 || (bench0 = benchMons.map(p => toCalc(p, 'ai')));
  Object.defineProperty(st, 'aiBench', {enumerable: true, configurable: true, get: benchCalc, set(v) { bench0 = v; }});
  if (process.env.RNB_SIM_AFTER_EXPLOSION === '1' && lastMoveWasBoom(battle)) st.f.afterExplosion = true;   // BUG-441: the ROM zeroes gCurrentMove after EVERY action (docs/rom_re/fixes_log.md SETTLED), so no AI decision point is 'after an Explosion': never set afterExplosion from the log. RNB_SIM_AFTER_EXPLOSION=1 = the old behaviour
  let foeA = null; const foeCalcA = () => foeA || (foeA = toCalc(foe, 'player'));   // a fresh view per use, as before (scoreMoves may normalise it)
  // the line checker's native AI can pack the views straight from these mons (engine/js/aifast.js mirrors toCalc, aiCalc and foeCalcA)
  const res = AI.scoreMovesLazy ? AI.scoreMovesLazy(aiCalc, foeCalcA, st, {me, foe, battle, req, toJSON: NOJSON}) : AI.scoreMoves(aiCalc(), foeCalcA(), st);
  let name = pick(res.probs);
  // RNB_FORCE="miss:Mon:turn,crit:Mon:turn" (BUG-219) forces a miss / crit for either side: see rnbmod.js forcedEvents (the older RNB_FORCE_MISS / RNB_FORCE_AI_MISS never fire on moves with a numeric accuracy: hitStepAccuracy drops ModifyAccuracy handlers).
  // Forced-branch play-tests (2026-10-12, space_g1 v3): RNB_AI_MOVE="1:Earthquake,4:Leech Seed" forces the AI's move on that battle turn,
  // ONLY if our model gives it a non-zero probability (a forced pick the model calls impossible is ignored with a warning). Unset = unchanged.
  // BUG-179 (s35): "Species#n:Move" forces the n-th move choice that species makes (turn numbers shift when a branch skips a turn).
  global.__rnbBattle = battle;   // BUG-622: forcesummary.js asks whether the battle is over / which turn it is at
  { const sp = toID(me.species.baseSpecies || me.species.name); mem.aiActs = mem.aiActs || {}; const nAct = mem.aiActs[sp] = (mem.aiActs[sp] || 0) + 1;   // BUG-D68: count by base species, so a mega's pre-mega first action (species still "Pidgeot") is #1
    const spOf = t => { const n = toID(t); return n === toID(me.species.name) || n === sp || n.replace(/mega[xy]?$/, "") === sp; };
    // BUG-565: board-keyed form "Species@Target[#k]:Move" = Species's FIRST (k-th) pick while OUR active mon is Target (base species, case-insensitive); survives line shifts
    const bf = bfState(battle), ents = (process.env.RNB_AI_MOVE || '').split(',').map(x => x.split(':'));
    const foeNow = battle.p1.active[0], tgtOf = m => m && toID(m.species.baseSpecies || m.species.name);
    let bfHit; ents.forEach(ent => { const t = ent[0], at = t.indexOf('@'); if (at < 0) return; const [tg, kk] = t.slice(at + 1).split('#'), e = bf.get(t.trim());
      if (e && spOf(t.slice(0, at)) && (toID(tg) === tgtOf(foeNow) || toID(tg) === toID(foeNow.species.name)) && ++e.cnt === (+kk || 1)) { e.reached = true; bfHit = bfHit || ent; } });
    const f = bfHit || ents.find(([t]) => t.includes('@') ? false : t.includes('#') ? spOf(t.split('#')[0]) && +t.split('#')[1] === nAct : +t === battle.turn);
    if (f) { (global.__rnbAiHandled = global.__rnbAiHandled || new Set()).add('RNB_AI_MOVE:' + f.join(':').trim());   // BUG-601: the pick was made (forced line or IGNORED banner)
      // BUG-787: the 2000-trial distribution draws from Math.random = the battle's AI stream; run on its own fixed stream so a force key never shifts the AI's later dice (RNB_FORCE_STREAM_LEGACY=1 = old)
      const dist = (() => { if (process.env.RNB_FORCE_STREAM_LEGACY === '1') return AI.scoreMoves(aiCalc(), toCalc(foe, 'player'), Object.assign({}, st, {trials: 2000})).probs; const keep = Math.random; Math.random = mulberry32(0x5eed1e5 ^ battle.turn); try { return AI.scoreMoves(aiCalc(), toCalc(foe, 'player'), Object.assign({}, st, {trials: 2000})).probs; } finally { Math.random = keep; } })();   // full distribution (trials:1 is one sampled roll)
      // BUG-447: exact name, else a UNIQUE prefix of a model move ("Hidden Power" -> "Hidden Power Ice"); several prefix matches = no match
      const wantId = toID(f[1] || ''), exact = Object.keys(dist).find(k => toID(k) === wantId), pre = Object.keys(dist).filter(k => wantId && toID(k).startsWith(wantId));
      const want = exact || (pre.length === 1 ? pre[0] : undefined);
      const modelList = Object.entries(dist).map(([k, v]) => k + ' ' + (100 * v).toFixed(1) + '%').join(', ');
      // BUG-643: a forced pick is a test tool. The AI picks BEFORE our switch resolves, against the mon on the field at selection time, so a model-0 move (Attract vs an already infatuated mon we are about to switch out) is right as scored but is exactly the off-model branch the forcer wants. Legal (PP, not disabled) = apply it with a WARN; RNB_AI_MOVE_STRICT=1 = the old ignore.
      const offModel = want && !(dist[want] > 0) && !process.env.RNB_AI_MOVE_STRICT && req.moves.some(m => sameMove(m, want) && !m.disabled && !(m.pp === 0));
      if (offModel) { name = want; const tgt = f[0].includes('@') ? 'board ' + f[0] : 'turn ' + battle.turn;
        const w = `forced ${want} although the model scores it 0 vs ${foeNow.species.name} (our active at selection time; the AI picks before our switch resolves, so if we switch this turn the move hits the switched-in mon instead): an off-model branch (RNB_AI_MOVE ${tgt}; RNB_AI_MOVE_STRICT=1 ignores it instead)`; mem.warnings.add('WARN ' + w);
        // BUG-671: the forced line and the WARN print once per seed (the steppers replay from turn 1 on every call), on the call whose replay first reaches the firing turn
        { const G = require('./stepguard'), seen = G.get('forceFired') || [], key = 'RNB_AI_MOVE:' + f.join(':').trim();
          if (!seen.includes(key)) { console.log(`[forced AI move turn ${battle.turn}: ${want} (model 0.0%, off-model, legal) (RNB_AI_MOVE ${tgt}; picked at turn start, it may not execute; shown once per seed: it belongs to battle turn ${battle.turn}) [board: ${me.species.name} vs our ${foeNow.species.name} at selection time]]`);
            console.log(`[WARN ${w} (shown once per seed)]`); G.set('forceFired', seen.concat(key)); } } }
      else if (want && dist[want] > 0) { name = want; battle.add('-message', `[forced AI move turn ${battle.turn}: ${want} (model ${(100 * dist[want]).toFixed(1)}%) (RNB_AI_MOVE; picked at turn start, it may not execute; this line sits in the log of the battle turn it applies to (BUG-790)) [board: ${me.species.name} vs our ${foeNow.species.name}${f[0].includes('@') ? '' : '; BUG-573: turn / Species#n keys drift when the line shifts: check this is the board you meant, or use the board-keyed "Species@Target[#k]:Move"'}]]`); }   // BUG-193
      else { const w = `RNB_AI_MOVE ${f[0].includes('@') ? 'board ' + f[0] + ' (' + me.species.name + ' vs our ' + foeNow.species.name + ', turn ' + battle.turn + ')' : 'turn ' + battle.turn}: ${f[1]} ${want ? 'has model probability 0' : (pre.length > 1 ? 'matches several model moves (' + pre.join(' / ') + ')' : 'matches no model move')} -- ignored; model moves: ${modelList}`; mem.warnings.add(w);
        // BUG-548: the steppers replay from turn 1 on every call, so this banner repeated on every later call: show it once per seed (stepguard record)
        { const G = require('./stepguard'), seen = G.get('forceIgnored') || []; if (!seen.includes(w)) { console.log(`[FORCE IGNORED: ${w} (shown once per seed: it belongs to turn ${battle.turn})]`); G.set('forceIgnored', seen.concat(w)); } } } } }   // BUG-255: step1 replays from turn 1 each call   // printed on the turn (token audit 2026-11-12: Haiku forced seeds must see it)
  // ROM switch decisions (2026-10-18, w1b switch-AI differential): the AI also hard-switches. Perish Song at count 0 (ROM timer 0 =
  // Showdown duration 1 at the decision): 50% switch (ShouldSwitchIfGameStatePrompt); else every move <= 95 + gates (hardSwitchPossible):
  // 50% switch. Target = FUN_0807b810 (hardSwitchTarget). RNB_NO_AI_HARDSWITCH=1 = old behaviour (never switches).
  if (!process.env.RNB_NO_AI_HARDSWITCH && !req.trapped && !req.maybeTrapped && benchMons.length) {   // benchMons.length = st.aiBench.length
    let foeC0 = null; const foeCalc = () => foeC0 || (foeC0 = toCalc(foe, 'player'));
    const sw = (t, why) => { if (t === undefined || t < 0 || !benchMons[t]) return null; mem.notes.push(`T${battle.turn} AI hard switch (${why}): ${me.species.name} -> ${benchMons[t].species.name}`);
      return `switch ${battle.p2.pokemon.indexOf(benchMons[t]) + 1}`; };
    const ps = me.volatiles.perishsong;
    if (ps && ps.duration === 1) {
      const t = AI.perishSwitch ? AI.perishSwitch(aiCalc(), st.aiBench, foeCalc(), st.f, st) : {possible: true, target: AI.hardSwitchTarget(st.aiBench, foeCalc(), st.f).idx};
      if (t && t.possible !== false && Math.random() < 0.5) { const c = sw(t.pick ? t.pick() : t.target, 'Perish Song count 0'); if (c) return c; }   // pick(): the checker's exact target odds
    }
    if (AI.hardSwitchPossible) {
      const scores = {}; (res.detail || []).forEach((d, i) => { scores[d.move + '#' + i] = d.scoreRange ? d.scoreRange[1] : 0; });
      // No usable move (Struggle): the ROM starts a limited move's score at 0 (SetupAIData 0x081541f0: no PP, Choice lock, Encore, Disable, Taunt...)
      // and never raises it, so all 4 are <= 95 and the 50% switch is open (a choice-locked mon out of PP; 2026-12-15, Danielle's Emboar).
      if (struggling(req)) for (const k of Object.keys(scores)) scores[k] = -100;
      const o = {aiVolatiles: st.aiVolatiles, playerVolatiles: st.playerVolatiles}, h = AI.hardSwitchPossibleLazy ? AI.hardSwitchPossibleLazy(scores, aiCalc, benchCalc, foeCalc, st.f, o) : AI.hardSwitchPossible(scores, aiCalc(), st.aiBench, foeCalc(), st.f, o);
      if (h.possible && Math.random() < 0.5) { const c = sw(h.pick ? h.pick() : h.target, 'all moves <= 95'); if (c) return c; }
    }
  }
  let idx = req.moves.findIndex(m => sameMove(m, name) && !m.disabled);
  if (idx < 0) { idx = req.moves.findIndex(m => !m.disabled); mem.warnings.add(`AI wanted ${name} (unavailable); used ${req.moves[idx].move}`); }
  return `move ${idx + 1}` + (req.canMegaEvo ? ' mega' : '');   // the AI always megas on its first turn out (mechanics.md)
}
// The singles AI's exact odds for one move request (sim2.aiMoveOdds is the doubles one): fresh() -> {battle, mem}, a copy of the battle.
// Runs aiMoveChoice with the exact scoring (state.exact) and the two hard-switch checks' exact target odds, their 50% coins held at "stays".
// Returns [{slot: 0, mon, picks: Map(move or 'switches to X' -> probability)}], or null when the AI has no move to choose (waiting, a send-in).
function aiMoveOdds(fresh) {
  const {battle, mem} = fresh(), r2 = battle.p2.activeRequest; if (!r2 || r2.wait || r2.forceSwitch) return null;
  const me = battle.p2.active[0], req = r2.active[0], keep = {scoreMoves: AI.scoreMoves, scoreMovesLazy: AI.scoreMovesLazy, hardSwitchPossible: AI.hardSwitchPossible, hardSwitchPossibleLazy: AI.hardSwitchPossibleLazy, perishSwitch: AI.perishSwitch}, rr = Math.random;
  const bench = battle.p2.pokemon.filter(p => p.hp > 0 && !p.isActive).sort((a, b) => battle.p2.team.indexOf(a.set) - battle.p2.team.indexOf(b.set));   // aiMoveChoice's order
  const picks = new Map(), add = (k, w) => { if (w > 0) picks.set(k, (picks.get(k) || 0) + w); }; let probs = null, stay = 1, args = null;
  const out = (g, share) => { if (!g.possible || !g.dist) return; const w = stay * 0.5 * share; g.dist.forEach((p, i) => add('switches to ' + (bench[i] ? bench[i].species.name : '?'), w * p)); stay -= w * (1 - (g.distNone || 0)); };
  AI.scoreMovesLazy = undefined; AI.hardSwitchPossibleLazy = undefined;
  AI.scoreMoves = function (a, p, st) { args = [a, p, st]; const r = keep.scoreMoves.call(AI, a, p, Object.assign({}, st, {exact: true})); probs = probs || r.probs; return r; };
  if (keep.perishSwitch) AI.perishSwitch = function (a, b, p, f, st) { const g = keep.perishSwitch.call(AI, a, b, p, f, Object.assign({}, st, {exact: true})); out(g, 1); return g; };
  if (keep.hardSwitchPossible) AI.hardSwitchPossible = function (sc, a, b, p, f, o) { const o2 = Object.assign({}, o, {exact: true}), g = keep.hardSwitchPossible.call(AI, sc, a, b, p, f, o2); if (g.possible) { out(g, 1); return g; }
    // sc = the top score of each move over the AI's dice: when only some rolls leave every move bad, the share of rolls that do
    const bad = r => r.detail.every(d => d.scoreRange[0] <= -5); if (!args || !bad({detail: keep.scoreMoves.call(AI, args[0], args[1], Object.assign({}, args[2], {exact: true})).detail})) return g;
    const low = keep.hardSwitchPossible.call(AI, Object.fromEntries(Object.keys(sc).map(k => [k, -100])), a, b, p, f, o2); if (!low.possible) return g;
    let n = 0; Math.random = mulberry32(0x5eed1e5); for (let i = 0; i < 200; i++) if (bad(keep.scoreMoves.call(AI, args[0], args[1], args[2]))) n++; Math.random = () => 0.999999; out(low, n / 200); return g; };
  Math.random = () => 0.999999;
  try { aiMoveChoice(battle, mem); } finally { Object.assign(AI, keep); if (!keep.scoreMovesLazy) delete AI.scoreMovesLazy; if (!keep.hardSwitchPossibleLazy) delete AI.hardSwitchPossibleLazy; Math.random = rr; }
  if (!probs) return null;
  // what it ends up doing: a scored move it cannot use becomes the first one it can (recharging, a locked move), and a loafing Truant mon does nothing
  const loafs = !!me.volatiles['truant'] && me.hasAbility('truant'), first = req.moves.find(m => !m.disabled);
  for (const [k, v] of Object.entries(probs)) add(loafs ? 'loafs (Truant)' : req.moves.some(m => sameMove(m, k) && !m.disabled) ? k : first ? first.move : k, v * stay);
  return [{slot: 0, mon: me.species.name, picks}];
}
// ROM switch-AI state (2026-10-18, w1b): retaliate timer = 2 when a mon of the side faints, -1 at each end of turn; the AI's Retaliate
// boost needs timer == 1. So a refill AFTER the turn (post-KO) sees a faint from THIS turn; a mid-turn send-in (U-turn / EE / Eject)
// sees one from LAST turn only (a faint this turn resets it to 2).
// BUG-565: per-battle registry of board-keyed forces (RNB_AI_MOVE "Species@Target[#k]:Move", RNB_AI_SEND "@Target[#k]=Species"); installs a win hook so an entry whose board never happened prints FORCE NOT REACHED
function bfState(battle) {
  if (battle.__bf) return battle.__bf;
  const m = battle.__bf = new Map();
  const reg = (env, isSend) => (process.env[env] || '').split(',').forEach(x => { const t = isSend ? (x.startsWith('@') ? x.split('=')[0] : null) : (x.split(':')[0].includes('@') ? x.split(':')[0] : null); if (t && !m.has(t.trim())) m.set(t.trim(), {cnt: 0, reached: false, env, raw: x.trim()}); });
  reg('RNB_AI_MOVE', false); reg('RNB_AI_SEND', true);
  const win = battle.win; battle.win = function () { for (const [k, e] of m) if (!e.reached) { e.reached = true; battle.add('-message', '[forced: FORCE NOT REACHED: ' + e.raw + ' (' + e.env + '): that board came up ' + e.cnt + ' time(s) in the battle' + (/#/.test(k) ? ', wanted #' + k.split('#')[1].split(/[=:]/)[0] : '') + ']'); } return win.apply(this, arguments); };
  return m;
}
function retaliateTimer1(battle, side) {
  if (side.__rnbRetalTimer !== undefined) return side.__rnbRetalTimer === 1;   // rnbmod's ROM retaliate timer (2 at a faint, -1 per end of turn): x2 at 1 = the 1st turn after the faint only, AI view and real hit alike (ROM W8 ret probes; BUG-414)
  const endOfTurn = !battle.midTurn || !battle.queue.peek();
  return endOfTurn ? !!side.faintedThisTurn : (!side.faintedThisTurn && !!side.faintedLastTurn);
}
// gCurrentMove is still the last move executed: Explosion-family -> the AI's damage view halves Def (w1b S5)
function lastMoveWasBoom(battle) {
  for (let i = battle.log.length - 1; i >= 0; i--) { const m = /^\|move\|[^|]*\|([^|]*)/.exec(battle.log[i]); if (m) return ['explosion', 'selfdestruct', 'mistyexplosion'].includes(toID(m[1])); }
  return false;
}
function aiSwitchChoice(battle, foeOverride) {
  // Double faint (Explosion etc.): the player sends first and the AI picks against that new mon (user, 2026-10-08). Callers pass it.
  const foe = foeOverride || battle.p1.active[0];
  // Showdown swaps side.pokemon positions on every switch; the game's tie-break is the FIXED trainer party order (side.team)
  const cands = battle.p2.pokemon.map((p, i) => ({p, i})).filter(x => x.p.hp > 0 && !x.p.isActive)
    .sort((a, b) => battle.p2.team.indexOf(a.p.set) - battle.p2.team.indexOf(b.p.set));
  // calc views built when first used (pure; nothing below changes what they read): the line checker's cached switch-in AI needs only names
  let calcs0 = null; const getCalcs = () => calcs0 || (calcs0 = cands.map(x => { const c = toCalc(x.p, 'ai'); c.meta.slot = x.i; c.meta.retaliateBoost = retaliateTimer1(battle, battle.p2); return c; }));
  let foeC0 = null; const getFoe = () => { if (foeC0) return foeC0; let foeC = toCalc(foe, 'player');
  if (foeOverride && battle.p1.sideConditions && battle.p1.sideConditions.stealthrock) {   // the AI sees our new mon after its rock damage (assumption)
    const eff = battle.dex.getEffectiveness('Rock', foe), dmg = Math.floor(foe.maxhp * Math.pow(2, eff) / 8);
    foeC = M.withState(foeC, {curHP: Math.max(1, foe.hp - dmg)}); foeC.meta = toCalc(foe, 'player').meta;
  } return foeC0 = foeC; };
  // Forced-branch play-tests (2026-10-09): RNB_AI_SEND="a,b,..." -- entry n overrides the n-th AI switch-in (species name); empty entry = model choice.
  battle.__aiSendN = (battle.__aiSendN || 0) + 1;
  const sendEnts = (process.env.RNB_AI_SEND || '').split(','), bfm = bfState(battle), tgNow = foe && toID(foe.species.baseSpecies || foe.species.name);
  let forcedSend = sendEnts.filter(x => !x.startsWith('@'))[battle.__aiSendN - 1], sendRaw = forcedSend;   // BUG-565: "@Target[#k]=Species" entries are board-keyed (our active mon = Target), not positional
  sendEnts.forEach(x => { if (!x.startsWith('@')) return; const key = x.split('=')[0].trim(), [tg, kk] = key.slice(1).split('#'), e = bfm.get(key);
    if (e && (toID(tg) === tgNow || toID(tg) === toID(foe.species.name)) && ++e.cnt === (+kk || 1)) { e.reached = true; forcedSend = x.slice(x.indexOf('=') + 1); sendRaw = x; } });
  if (forcedSend && forcedSend.trim()) {
    const fold = n => String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');   // BUG-360: Sirfetch'd == Sirfetch’d
    const fk = cands.findIndex(x => fold(x.p.species.name) === fold(forcedSend));
    if (fk >= 0) { (global.__rnbAiHandled = global.__rnbAiHandled || new Set()).add('RNB_AI_SEND:' + String(sendRaw).trim()); battle.add('-message', `[forced AI switch-in #${battle.__aiSendN}: ${cands[fk].p.species.name} (RNB_AI_SEND, set by the step script as a play-test branch override: NOT the model's pick; run with RNB_AI_SEND= to see what ./rnb switch's model sends here) (BUG-549)]`); return `switch ${cands[fk].i + 1}`; }
    console.log(`[RNB_AI_SEND #${battle.__aiSendN}: "${forcedSend.trim()}" matches no AI candidate (${cands.map(x => x.p.species.name).join(', ') || 'none'}); model choice used]`);
  }
  // S4: AI_DATA still holds the leaving/fainted mon's ability (stale Skill Link -> 5-hit view); S5: afterExplosion (gCurrentMove)
  const old = battle.p2.active[0], f = Object.assign(fieldOf(battle), process.env.RNB_SIM_AFTER_EXPLOSION === '1' && lastMoveWasBoom(battle) ? {afterExplosion: true} : {});   // BUG-441 (see the move-choice site)
  const so = Object.assign({f, trials: 1, movedFirst: R.movedFirstLast(battle), faintedAbility: old ? old.getAbility().name : undefined}, pickerContext(old, foe));   // + e2e E-02
  // (engine/js/aifast.js mirrors getCalcs and getFoe; the foe's view after stealth rock is not a plain toCalc view)
  const res = AI.switchInLazy ? AI.switchInLazy(cands.map(x => calcName(x.p)), calcName(foe), getCalcs, getFoe, so,
    {cands, foe: foeOverride && battle.p1.sideConditions && battle.p1.sideConditions.stealthrock ? null : foe, battle, toJSON: NOJSON}) : AI.switchIn(getCalcs(), getFoe(), so);
  const k = +pick(Object.fromEntries(res.probsByIndex.map((v, j) => [j, v])));   // by index: same-species candidates (Phil's Luvdiscs) share a name
  return `switch ${cands[k].i + 1}`;
}

// ---------- player context handed to the policy ----------
function monView(p) {
  for (const b of Object.keys(p.boosts || {})) if (p.boosts[b]) (p.__rnbTouched = p.__rnbTouched || new Set()).add(b);   // BUG-398 fallback (--start boosts)
  return {species: p.species.name, name: p.set.handle || p.species.name, hp: p.hp, maxhp: p.maxhp, pct: 100 * p.hp / p.maxhp,
    status: p.status || '', slpLeft: p.status === 'slp' && p.statusState ? p.statusState.time : 0, boosts: Object.assign({}, p.boosts), touched: [...(p.__rnbTouched || [])], item: p.item ? p.getItem().name : '', fainted: p.hp <= 0,
    volatiles: Object.keys(p.volatiles), vdur: Object.fromEntries(["perishsong","taunt","encore","disable"].filter(v => p.volatiles[v] && p.volatiles[v].duration != null).map(v => [v, p.volatiles[v].duration])), ability: p.ability, types: p.getTypes(), moves: p.moveSlots.map(m => m.move), pp: p.moveSlots.map(m => `${m.move} ${m.pp}/${m.maxpp}`), active: p.isActive, lastMove: p.lastMove ? p.lastMove.name : null, activeTurns: p.activeTurns};   // pp: added 2026-10-10 (T&L PP-stall play-tests)
}
// makeCtx's only effect on the battle: monView records non-zero boosts in __rnbTouched. ctxTouch does just that, for callers that build the
// context only if their policy asks for it (prove.js: a .line plan never reads it; makeCtx was ~3% of a checker run).
function ctxTouch(battle) {
  for (const p of [battle.p1.active[0], battle.p2.active[0], ...battle.p1.pokemon, ...battle.p2.pokemon]) for (const b of Object.keys(p.boosts || {})) if (p.boosts[b]) (p.__rnbTouched = p.__rnbTouched || new Set()).add(b);
}
function makeCtx(battle, mem) {
  const req = battle.p1.activeRequest;
  return {
    turn: battle.turn, forceSwitch: !!req.forceSwitch, me: monView(battle.p1.active[0]), foe: monView(battle.p2.active[0]),
    team: battle.p1.pokemon.map(monView), foeTeam: battle.p2.pokemon.map(monView), mem,
    trickRoomLeft: battle.field.pseudoWeather && battle.field.pseudoWeather.trickroom ? battle.field.pseudoWeather.trickroom.duration : 0,
    weather: battle.field.weather || '', weatherTurnsLeft: battle.field.weather ? (battle.field.weatherState.duration || 0) : 0, terrain: battle.field.terrain || '',
    aiSide: Object.keys(battle.p2.sideConditions || {}),   // AI side conditions (Seafloor permanent Aurora Veil etc.; board line, 2026-10-12)
    hazards: Object.entries(battle.p1.sideConditions || {}).map(([k, v]) => k + (v.layers > 1 ? ' x' + v.layers : '')),   // our side (stepper board line)
    magmaStorm: !!battle.rnbMagmaStorm, trapped: !!(req.active && req.active[0] && req.active[0].trapped),
    has: n => battle.p1.pokemon.some(p => (toID(p.set.handle) === toID(n) || toID(p.species.name) === toID(n)) && p.hp > 0),
    hpOf: n => { const p = battle.p1.pokemon.find(p => toID(p.set.handle) === toID(n) || toID(p.species.name) === toID(n)); return p ? p.hp : 0; },
  };
}
// policy returns {move: 'Name'} | {switch: 'Handle'} | 'raw choice'
function toChoice(battle, c) {
  if (typeof c === 'string') return c;
  const side = battle.p1;
  if (c.switch) {
    const i = side.pokemon.findIndex(p => (toID(p.set.handle) === toID(c.switch) || toID(p.species.name) === toID(c.switch)));
    if (i < 0 || side.pokemon[i].hp <= 0 || side.pokemon[i].isActive) throw new Error(`policy: can't switch to ${c.switch}`);
    const ra = side.activeRequest && !side.activeRequest.forceSwitch && side.activeRequest.active && side.activeRequest.active[0];
    if (ra && ra.trapped) throw new Error(`policy: can't switch to ${c.switch}: ${side.active[0].set.handle || side.active[0].species.name} is ${require('./lockwhy')(side.active[0])} (only a Ghost type, a Shed Shell holder, a pivot move U-turn/Volt Switch/Flip Turn/Parting Shot/Teleport/Baton Pass, Emergency Exit or a faint gets out) -- pick a move`);
    return `switch ${i + 1}`;
  }
  const req = side.activeRequest.active[0];
  const i = req.moves.findIndex(m => sameMove(m, c.move));
  if (i < 0) throw new Error(`policy: ${side.active[0].species.name} has no move ${c.move} (its moves: ${req.moves.map(m => m.move).join(' / ')})`);   // BUG-D52
  if (req.moves[i].disabled && c.strict) {
    const act = side.active[0], cl = act && act.volatiles && act.volatiles.choicelock;
    if (cl && act.item && /^choice/.test(act.item)) throw new Error(`policy: ${c.move} is disabled right now: ${act.set.handle || act.species.name} is Choice-locked into ${(act.moveSlots.find(m => m.id === cl.move) || {}).move || cl.move} by its ${act.getItem().name} -- switch out or use that move`);
    throw new Error(`policy: ${c.move} is disabled right now (Cursed Body/Disable/Encore/Taunt/0 PP) -- pick the plan's fallback`);
  }
  if (req.moves[i].disabled) return `move ${req.moves.findIndex(m => !m.disabled) + 1}`;
  return `move ${i + 1}`;
}

// ---------- one battle ----------
function runOne(line, seed) {
  const battle = new Battle({formatid: 'gen8customgame', seed: battleSeed(seed)});
  // Math.random drives the AI's own randomness; keep it reproducible per seed
  const aiRng = mulberry32(aiSeed(seed, line.trainer));
  const oldRandom = Math.random; Math.random = aiRng;
  const mem = {warnings: new Set(), notes: []};
  try {
    battle.setPlayer('p1', {name: 'Player', team: line._p1});
    battle.setPlayer('p2', {name: 'AI', team: line._p2});
    require('./rnbmod').fixPP(battle, line.trainer);
    require('./rnbmod').locationField(battle, line.trainer);
    if (battle.p1.activeRequest && battle.p1.activeRequest.teamPreview) { battle.choose('p1', 'default'); battle.choose('p2', 'default'); }
    // line.startState: {p1: {Handle: hp}, p2: {Species: hp}} -- resume a fight mid-way (HP only; status/boosts not carried)
    if (line.startFoe) for (const l of require('./startfoe').apply(battle, line.startFoe.entries, line.startFoe.active)) console.log('start: ' + l);   // --start-foe / --foe-active (startfoe.js)
    if (line.startSides) for (const l of require('./sidestart').apply(battle, line.startSides)) console.log(l);   // BUG-411
    // (--start #PP / !last / !volatile suffixes are applied after the HP loop below: BUG-496/500)
    let _fainted1 = false;
    if (line.startState) for (const side of ['p1', 'p2']) for (const [n, h] of Object.entries(line.startState[side] || {})) {
      const lc = v => String(v).toLowerCase(), pk = battle[side].pokemon.find(x => lc(x.set.handle || x.species.name) === lc(n) || lc(x.species.name) === lc(n));   // names in any case (Line is case-insensitive)
      if (pk) { const [hh, stt0, bst] = String(h).split(':'), stt = stt0 && stt0.toLowerCase(); if (side === 'p1' && +hh === 0) { console.log(require('./startparse').faintOurs(battle, pk, n)); _fainted1 = true; continue; } pk.sethp(+hh); if (stt) { const sn = /^slp([1-3])$/.exec(stt), st0 = sn ? 'slp' : stt; pk.setStatus(st0, null, null, true); if (sn && pk.status === 'slp' && pk.statusState) pk.statusState.time = pk.statusState.startTime = pk.statusState.__fixedCounter = +sn[1]; if (pk.status !== st0) console.log(`WARNING start: ${n} status ${stt} not applied`); }   // pre-status from the Center NPC ignores type immunity (toxic Beedrill, SmallAnt Archie; 2026-11-15)   // 'hp' or 'hp:psn' or 'hp::spe=1,atk=1'
        if (bst) { for (const kv of bst.split(',')) { const [k, v] = kv.split('='); pk.boosts[k] = +v; } pk.activeTurns = 1; } }
      else console.log(`WARNING start: no ${n} on side ${side} (${battle[side].pokemon.map(x => x.set.handle || x.species.name).join(', ')})`);
    }
    // line.startPP: {Handle: [pp1, pp2, ...]} -- carried PP for back-to-back chains (b3b 2026-10-12)
    if (line.startPP) for (const [n, pps] of Object.entries(line.startPP)) {
      const pk = battle.p1.pokemon.find(x => (x.set.handle || x.species.name) === n || x.species.name === n);
      if (pk) pps.forEach((v, i) => { if (pk.moveSlots[i] && v != null) pk.moveSlots[i].pp = Math.min(v, pk.moveSlots[i].maxpp); });
    }
    if (_fainted1) require('./startparse').refreshRequest(battle);
    if (line.startOurs) for (const l of require('./startparse').applyOurs(battle, line.startOurs)) console.log(l);   // BUG-496/500
    // BUG-689: the opening `|switch|` lines were logged at team preview / start with full HP: show the HP the start args gave the leads
    for (const side of ['p1', 'p2']) { const act = battle[side].active[0]; if (!act) continue;
      const t = battle.log.findIndex(l => l.startsWith('|turn|'));   // |split| logs the line twice (secret + public): patch both
      for (let i = 0; i < battle.log.length && (t < 0 || i < t); i++) { if (!battle.log[i].startsWith('|switch|' + side + 'a: ')) continue;
        const m = /^(\|switch\|[^|]*\|[^|]*\|)(\d+)\/(\d+)(.*)$/.exec(battle.log[i]);
        if (m && +m[3] === act.maxhp) battle.log[i] = m[1] + act.hp + '/' + act.maxhp + (act.status ? ' ' + act.status : m[4]); } }
    if (line.startState && line.startState.p2FaintedLastTurn) battle.p2.faintedLastTurn = battle.p2.active[0];   // resume right after an AI faint (Retaliate x2)
    let guard = 0;
    while (!battle.ended && guard++ < 400) {
      const choices = [];
      const r1 = battle.p1.activeRequest, r2 = battle.p2.activeRequest;
      // both sides forced to switch (double faint): the player chooses first, the AI then picks against the player's new mon
      const p1c = (r1 && !r1.wait) ? toChoice(battle, line.policy(makeCtx(battle, mem))) : null;
      let p1New = null;
      if (p1c && r1.forceSwitch && r2 && r2.forceSwitch) { const m = /^switch (\d+)/.exec(p1c); if (m) p1New = battle.p1.pokemon[+m[1] - 1]; }
      if (r2 && !r2.wait) choices.push(['p2', r2.forceSwitch ? aiSwitchChoice(battle, p1New) : aiMoveChoice(battle, mem)]);
      if (p1c) choices.push(['p1', p1c]);
      if (!choices.length) break;
      for (const [s, c] of choices) if (!battle.choose(s, c)) throw new Error(`invalid choice ${s} "${c}" turn ${battle.turn}` + ((battle[s] && battle[s].choice && battle[s].choice.error) ? ` -- ${battle[s].choice.error}` : ""));
    }
  } catch (e) { e.battleLog = battle.log; throw e; } finally { Math.random = oldRandom; }
  const fainted = battle.p1.pokemon.filter(p => p.hp <= 0).map(p => p.set.handle || p.species.name);
  const p1State = battle.p1.pokemon.map(p => ({handle: p.set.handle || p.species.name, hp: p.hp, status: p.status, item: p.item ? p.getItem().name : '', pp: p.baseMoveSlots ? p.baseMoveSlots.map(m => m.pp) : p.moveSlots.map(m => m.pp)}));
  return {win: battle.winner === 'Player', fainted, turns: battle.turn, log: battle.log, warnings: [...mem.warnings], notes: mem.notes, p1State};
}

// Back-to-back fights (line.then = {trainer, policy?}): HP, status and held items carry over; fainted mons stay fainted.
// Fight 2's lead is the first non-fainted mon in party order. PP IS carried over since 2026-10-12 (b3b); line.then may nest (.then.then) for 3+ fights.
function runChain(line, seed) {
  const r1 = runOne(line, seed);
  if (!r1.win || !line.then) return r1;
  // restore the real party order (Showdown reorders battle.p1.pokemon on in-battle switches)
  const order = line.party.map(sp => typeof sp === 'object' ? (sp.handle || sp.species) : sp.replace(/{[^}]*}/g, '').split('@')[0].trim());
  const st1 = order.map(h => r1.p1State.find(p => p.handle === h || toID(p.handle) === toID(h))).filter(Boolean);
  const alive = st1.filter(p => p.hp > 0);
  const orig = h => line.party.find(sp => typeof sp === 'object' && (sp.handle || sp.species) === h);
  const specs = alive.map(p => orig(p.handle) ? Object.assign({}, orig(p.handle), {item: p.item}) : p.handle + (p.item ? '@' + p.item : ''));
  const l2 = {trainer: line.then.trainer, policy: line.then.policy || line.policy, expendable: line.expendable,
    _p1: playerSets(specs, line.realBox || process.env.RNB_REALBOX), _p2: line._p2b,
    // BUG-217: tox carries as tox (was converted to psn); the counter restarts fresh on the next switch-in
    startState: {p1: Object.fromEntries(alive.map(p => [p.handle, p.hp + (p.status && p.status !== 'fnt' ? ':' + p.status : '')]))},
    startPP: Object.fromEntries(alive.map(p => [p.handle, p.pp])),   // PP carried over (b3b 2026-10-12)
    party: alive.map(p => orig(p.handle) || p.handle), realBox: line.realBox,
    then: line.then.then, _p2b: line.then.then ? line.then.then._p2 : undefined};   // 3+ fight chains (b3b 2026-10-12)
  const seed2 = [seed[0], seed[1] + 1000, seed[2], seed[3]];
  let r2;
  try { r2 = l2.then ? runChain(l2, seed2) : runOne(l2, seed2); }
  catch (e) { e.battleLog = [...r1.log, '|turn|=== BACK-TO-BACK: ' + line.then.trainer + ' === (the switch-in lines below show full HP; the carried-over HP is on the board)', ...(e.battleLog || [])]; throw e; }   // keep the earlier fights' log for the stepper's tail (b3b 2026-10-12)
  return {win: r2.win, fainted: [...r1.fainted, ...r2.fainted], turns: r1.turns + r2.turns, log: [...r1.log, '|turn|=== BACK-TO-BACK: ' + line.then.trainer + ' === (the switch-in lines below show full HP; the carried-over HP is on the board)', ...r2.log],
    warnings: [...r1.warnings, ...r2.warnings], notes: [...r1.notes, ...r2.notes], p1State: r2.p1State};
}

// The AI's own randomness, per battle (BUG-D12, 2026-11-10): seed*7919+7 alone gave every fight the same AI dice for a given seed, and
// mulberry32's first draws are correlated for small seeds, so seeds 1-9 under-sampled the 20% "+8 strongest move" pick in every fight.
// Now the trainer is mixed in and the result goes through a murmur3 finalizer. RNB_SEED_LEGACY=1 replays seeds played before the fix.
function aiSeed(seed, trainer) {
  if (process.env.RNB_SEED_LEGACY === '1') return seed[0] * 7919 + seed[1];
  let h = 2166136261; for (const ch of String(trainer || '')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);   // FNV-1a of the trainer key
  let x = (Math.imul(seed[0], 7919) + seed[1]) ^ h;
  x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return x >>> 0;
}
// The battle's own PRNG seed (BUG-98, s26 Jasmine planner): steppers pass [seed, 7, 13, 101], so consecutive play-test seeds differed only
// in the Gen5 LCG's TOP 16-bit word and a given draw position was structured across seeds (forced Zen Headbutt crit 24/200 = 12% vs the
// 1/16 table; Play Rough on the same seeds 7%). All four words now go through a murmur3 mix. RNB_SEED_LEGACY=1 replays old seeds.
function battleSeed(seed) {
  if (process.env.RNB_SEED_LEGACY === '1' || process.env.RNB_BATTLE_SEED_LEGACY === '1' || !Array.isArray(seed)) return seed;
  const fmix = x => { x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return x >>> 0; };
  let h = 0x9e3779b9; for (const w of seed) h = fmix(Math.imul(h ^ (w >>> 0), 0x01000193) + 0x7f4a7c15);
  const h2 = fmix(h ^ 0x68e31da4);
  return [h >>> 16, h & 0xffff, h2 >>> 16, (h2 & 0xffff) | 1];
}
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// compact human-readable battle trace
function trace(log) {
  log = require('./logtags')(log);   // BUG-853/854
  const keep = /^\|(move|switch|drag|-mega|detailschange|-formechange|-damage|-heal|faint|-crit|-miss|cant|-status|-curestatus|-boost|-unboost|-enditem|-item|-ability|-fail|-activate|-start|-end|-supereffective|-resisted|-immune|-fieldstart|-fieldend|-sideend|turn|win)\|/;   // -item/-ability/-fail added 2026-10-10 (Magician/Role Play play-tests)
  // BUG-231: forced miss/crit tags (-message "[forced ...") print too
  return log.filter((l, i) => (keep.test(l) || /^\|-message\|\[forced/.test(l)) && l !== log[i - 1]).map(l => l.replace(/^\|-enditem\|([^|]*)\|([^|]*)\|\[from\] move: Incinerate$/, '|-enditem|$1|$2 BURNED by Incinerate (no heal)').replace(/^(\|-enditem\|[^|]*\|[^|]*)\|\[eat\]$/, '$1 EATEN (its heal or effect follows)').replace(/\|\[from\]/g, ' from ').replace(/^\|/, '').replace(/\|/g, ' ')).map(require('./statnames').annotate).join('\n');
}

// Core = A/S-tier mons or user-designated (docs/progress.md). A line can override with line.core.
const DEFAULT_CORE = ['Grotle', 'Beedrill', 'Salandit', 'Tirtouga', 'Meditite'];
// deaths by phase: "<active AI mon> > <your mon that fainted>" (back-to-backs: fight 2 foes are prefixed with 2:)
function deathPhases(log) {
  const out = {}; let foe = '?', fight = '';
  for (const l of log) {
    if (l.startsWith('|turn|=== BACK-TO-BACK')) fight = '2:';
    const m = /^\|(switch|drag|replace)\|p2a: [^|]*\|([^,|]+)/.exec(l);
    if (m) foe = fight + m[2];
    const f = /^\|faint\|p1a: (.+)$/.exec(l);
    if (f) { const k = foe + ' > ' + f[1]; out[k] = (out[k] || 0) + 1; }
  }
  return out;
}

function run(line, n = 2000, opts = {}) {
  line._p1 = playerSets(line.party, line.realBox || process.env.RNB_REALBOX);
  line._p2 = trainerSets(line.trainer);
  if (line.then) line._p2b = trainerSets(line.then.trainer);
  const unsup = R.unsupportedIn([...line._p1, ...line._p2]);
  const stats = {n, wins: 0, anyDeath: 0, coreDeath: 0, trueCore: 0, deaths: {}, phase: {}, turns: 0, warnings: new Map(), fails: []};
  const CORE = line.core || DEFAULT_CORE;
  const start = opts.start || 0;
  for (let i = start; i < start + n; i++) {
    const seed = [i + 1, 7, 13, 101 + (opts.seedOffset || 0)];
    let r;
    try { r = runChain(line, seed); } catch (e) { r = {error: e.message, win: false, fainted: ['<error>'], log: e.battleLog || [], warnings: []}; }
    if (r.win) stats.wins++;
    if (r.fainted.some(f => !(line.expendable || []).includes(f))) stats.coreDeath++;
    if (r.fainted.length) { stats.anyDeath++; r.fainted.forEach(f => stats.deaths[f] = (stats.deaths[f] || 0) + 1); }
    if (r.fainted.some(f => CORE.includes(f))) stats.trueCore++;
    for (const [k, v] of Object.entries(deathPhases(r.log || []))) stats.phase[k] = (stats.phase[k] || 0) + v;
    stats.turns += r.turns || 0;
    r.warnings.forEach(w => stats.warnings.set(w, (stats.warnings.get(w) || 0) + 1));
    if ((r.fainted.length || !r.win) && stats.fails.length < (opts.keepFails || 20)) stats.fails.push({seed, error: r.error, fainted: r.fainted, trace: trace(r.log)});
  }
  return {stats, unsupported: unsup};
}

// Build a policy from an answer table: {FoeSpecies: [{mon, move, minHp}, ...] (preference order)}.
// Each turn: if the current mon is a listed answer for the foe (and above minHp) it attacks; otherwise switch to the first healthy answer.
function planPolicy(plan) {
  return c => {
    const opts = plan[c.foe.species] || plan['*'];
    if (!opts) throw new Error('no plan for ' + c.foe.species);
    const ok = o => c.has(o.mon) && c.hpOf(o.mon) > (o.minHp || 0);
    if (c.forceSwitch) { const o = opts.find(ok); return {switch: o ? o.mon : c.team.find(p => !p.fainted && !p.active && p.name !== c.me.name).name}; }
    const mine = opts.find(o => o.mon === c.me.name);
    if (mine && c.me.hp > (mine.minHp || 0)) return {move: mine.move};
    const o = opts.find(x => x.mon !== c.me.name && ok(x));
    if (o) return {switch: o.mon};
    return {move: mine ? mine.move : (c.me.lastMove || c.me.moves[0])};
  };
}

module.exports = {aiMoveOdds, abilityLive, ctxTouch, aiSeed, battleSeed, retaliateTimer1, lastMoveWasBoom, run, runOne, deathPhases, DEFAULT_CORE, runChain, trainerSets, playerSets, trace, planPolicy,
  aiMoveChoice, struggling, aiSwitchChoice, makeCtx, toChoice, mulberry32, romAiPlayerState, romAiSelfState, pickerContext, curTypesOverride, applyCurTypes, romProtectUses,
  toCalc, calcName, sameMove, fieldOf};   // (engine/js/aifast.js, ainative.js)   // internals used by steer.js
