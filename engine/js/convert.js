// @pkmn/sim battle (with the R&B layer) -> the engine's state JSON.
//   toState(battle)   : full engine input (engine/src/io.cpp stateFromJson)
//   toCompare(battle) : exactly the fields engine/src/io.cpp stateToJson writes, for a deep-equal parity check
// Mon references are side*6 + team index (side.team order). Unsupported state (other side conditions and weathers, unknown volatiles) is reported by problems().
'use strict';
const toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const teamIdx = p => p.side.team.indexOf(p.set);
const ref = p => (p && p.side ? p.side.n * 6 + teamIdx(p) : -1);
const BOOSTS = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];
const STATS = ['atk', 'def', 'spa', 'spd', 'spe'];
function effKey(e, dex) {
  if (!e || !e.id) return '';
  if (e.effectType === 'Move') return e.id === 'confused' ? 'p:confused' : 'm:' + e.id;
  if (e.effectType === 'Ability') return 'a:' + e.id;
  if (e.effectType === 'Item') return 'i:' + e.id;
  if (e.effectType === 'Status') return 'c:' + e.id;
  if (e.id === 'drain') return 'p:drain';
  if (e.id === 'recoil') return 'p:recoil';
  if (dex && dex.data.Moves[e.id] && dex.data.Moves[e.id].condition && !dex.data.Conditions[e.id]) return 'mc:' + e.id;
  return 'c:' + e.id;
}
function stateIn(s, dex, full) {   // effectState -> engine state object
  const o = {};
  o.duration = typeof s.duration === 'number' ? s.duration : null;
  if (full) o.effectOrder = s.effectOrder || 0;
  o.source = ref(s.source);
  o.sourceSlot = typeof s.sourceSlot === 'string' && /^p[12][a-c]$/.test(s.sourceSlot) ? (s.sourceSlot[1] === '1' ? 0 : 1) + 2 * (s.sourceSlot.charCodeAt(2) - 97) : -1;   // battler id
  o.sourceEffect = effKey(s.sourceEffect, dex);
  if ('time' in s) o.time = s.time;
  if ('startTime' in s) o.startTime = s.startTime;
  if ('stage' in s) o.stage = s.stage;
  if ('counter' in s) o.counter = s.counter;   // the stall condition
  if (s.boundDivisor) o.boundDivisor = s.boundDivisor;
  if (Array.isArray(s.rnbTypes)) o.rnbTypes = s.rnbTypes.slice();   // rnbmod Roost: types kept at onStart
  if ('hitCount' in s) { o.hitCount = s.hitCount; o.contactHitCount = s.contactHitCount || 0; }   // Rollout
  if (s.unnerved) o.unnerved = true;   // Unnerve: abilityState.unnerved
  if (s.seek) o.seek = true; if (s.busted) o.busted = true; if (s.berryWeaken) o.berryWeaken = true; if (s.choiceLock) o.move = s.choiceLock;   // Trace, Ripen, Gorilla Tactics
  if (s.eject) o.eject = true; if (s.ending) o.ending = true;   // Eject Pack, Neutralizing Gas
  if (s.gluttony) o.gluttony = true;   // Gluttony: abilityState.gluttony
  if (s.id === 'bide') { o.totalDamage = s.totalDamage || 0; o.lastDamageSource = ref(s.lastDamageSource); }
  if (s.linkedStatus) { o.linkedStatus = toID(typeof s.linkedStatus === 'string' ? s.linkedStatus : s.linkedStatus.id); o.linkedPokemon = (s.linkedPokemon || []).map(ref); }
  if (s.id === 'counter' || s.id === 'mirrorcoat') { o.ctrSlot = typeof s.slot === 'string' && /^p[12][a-c]$/.test(s.slot) ? (s.slot[1] === '1' ? 0 : 1) + 2 * (s.slot.charCodeAt(2) - 97) : -1; o.totalDamage = s.damage || 0; }
  extras(s, o);
  if (Array.isArray(s.sources) && s.sources.length) o.sources = s.sources.map(ref);
  return o;
}
// fields of particular states: Substitute's HP, Disable's / a charge's move, where a charge was aimed, what a gem's boost went to
const WEATHERS = new Set(['raindance', 'sunnyday', 'sandstorm', 'hail', 'primordialsea', 'desolateland']), SIDECONDS = new Set(['stealthrock', 'spikes', 'toxicspikes', 'stickyweb', 'reflect', 'lightscreen', 'auroraveil', 'tailwind', 'hellroommagmastorm', 'safeguard', 'grasspledge', 'waterpledge', 'firepledge', 'quickguard', 'matblock', 'wideguard', 'luckychant', 'mist']);
const SLOTCONDS = new Set(['futuremove', 'wish', 'healingwish']);
const PSEUDO = new Set(['trickroom', 'gravity', 'magicroom', 'wonderroom', 'iondeluge', 'echoedvoice']);   // field.pseudoWeather the engine has
const TERRAINS = new Set(['electricterrain', 'grassyterrain', 'mistyterrain', 'psychicterrain']);
const tdur = f => (f.terrain && typeof f.terrainState.duration === 'number' ? f.terrainState.duration : null);
const wdur = f => (f.weather && typeof f.weatherState.duration === 'number' ? f.weatherState.duration : null);
function extras(s, o) {
  if (s.layers) o.layers = s.layers;
  if (s.id === 'substitute') o.subHp = s.hp;
  if (['disable', 'twoturnmove', 'encore', 'choicelock', 'lockedmove'].includes(s.id) && s.move) o.move = s.move;
  if (s.id === 'metronome') { if (s.lastMove) o.move = s.lastMove; o.num = s.numConsecutive || 0; o.lastTurn = typeof s.lastTurn === 'number' ? s.lastTurn : -1; }
  if (s.id === 'lockedmove') o.trueDuration = s.trueDuration;
  if (typeof s.targetLoc === 'number') o.targetLoc = s.targetLoc;
  if (s.lostFocus) o.lostFocus = true;
  if (s.multiplier) o.multiplier = s.multiplier;   // Helping Hand
  if (s.id === 'gem' && s.gemTarget) o.gemTarget = ref(s.gemTarget);
}
const tri = v => (v === undefined ? 'undef' : v === null ? null : !!v);
// Pokemon.canMegaEvo and what runMegaEvo's setSpecies gives the mon (the battle's own spreadModify / statModify of the set)
// (setForm: the set's own forme, which a mega that faints goes back to: battle.faintMessages' formeRegression + clearVolatile's setSpecies)
function formOf(p, name) { const b = p.battle, sp = b.dex.species.get(name), st = b.spreadModify(sp.baseStats, p.set);
  return {species: sp.id, hp: b.statModify(sp.baseStats, p.set, 'hp'), stats: STATS.map(k => st[k]), ability: toID(sp.abilities['0'])}; }
// the formes a mon can take in a battle beside its mega (Disguise, Ice Face, a Primal orb, Shields Down, ...): species -> what setSpecies gives it
const FORMES = {Mimikyu: ['mimikyu', 'mimikyubusted'], Eiscue: ['eiscue', 'eiscuenoice'], Kyogre: ['kyogre', 'kyogreprimal'], Groudon: ['groudon', 'groudonprimal'], Minior: ['minior', 'miniormeteor'], Aegislash: ['aegislash', 'aegislashblade'],
  Greninja: ['greninjabond', 'greninjaash'], Zygarde: ['zygardecomplete'], Cramorant: ['cramorant', 'cramorantgulping', 'cramorantgorging'], Morpeko: ['morpeko', 'morpekohangry'], Cherrim: ['cherrim', 'cherrimsunshine'],
  Wishiwashi: ['wishiwashi', 'wishiwashischool'], Meloetta: ['meloetta', 'meloettapirouette']};
function formNames0(p) { const dex = p.battle.dex, base = dex.species.get(p.set.species || p.set.name), L = FORMES[base.baseSpecies];
  return !L ? null : [...new Set([base.id, p.species.id, p.baseSpecies.id, ...(base.id === 'mimikyutotem' || base.id === 'mimikyubustedtotem' ? ['mimikyutotem', 'mimikyubustedtotem'] : L)])]; }
// Imposter / Transform: every species a mon of this battle has or can take (transformInto's setSpecies gives it that species' stats on its own set)
const canTransform = p => p.baseAbility === 'imposter' || p.baseMoveSlots.some(s => s.id === 'transform');
function formNames(p) { const L = formNames0(p); if (!canTransform(p)) return L; const out = new Set(L || [p.battle.dex.species.get(p.set.species || p.set.name).id, p.species.id, p.baseSpecies.id]);
  for (const side of p.battle.sides) for (const q of side.pokemon) if (q !== p) { for (const x of [q.species.id, q.baseSpecies.id, ...(formNames0(q) || [])]) out.add(x); if (q.canMegaEvo) out.add(toID(q.canMegaEvo)); }
  return [...out]; }
function formsOf(p) { const L = formNames(p); return L ? {forms: L.map(id => formOf(p, id))} : {}; }
function megaOf(p) {
  if (!p.canMegaEvo && !p.formeRegression && !formNames(p)) return {};
  const mega = Object.assign(formOf(p, p.canMegaEvo || p.baseSpecies.name), {can: !!p.canMegaEvo}), set = formOf(p, p.set.species || p.set.name);
  set.ability = toID(p.set.ability); return {mega, setForm: set, formeRegression: !!p.formeRegression};
}
const bidOf = s => (typeof s === 'string' && /^p[12][a-c]$/.test(s) ? (s[1] === '1' ? 0 : 1) + 2 * (s.charCodeAt(2) - 97) : -1);
// attackedBy: the last physical / special move that did damage to it this turn (Revenge, Avalanche, Metal Burst): [attacker, battler id, damage]
function atkBy(p) { const out = [null, null];
  for (const a of p.attackedBy || []) { if (!a.thisTurn || !(a.damage > 0)) continue; const c = p.battle.dex.moves.get(a.move).category; if (c !== 'Status') out[c === 'Physical' ? 0 : 1] = [ref(a.source), bidOf(a.slot), a.damage]; }
  return out; }
function monFull(p, dex) {
  const m = {
    species: p.species.id, baseSpecies: p.baseSpecies.id, level: p.level, nature: toID(p.set.nature || 'Hardy'), gender: p.gender || 'N',
    hp: p.hp, maxhp: p.maxhp, baseMaxhp: p.baseMaxhp, stats: STATS.map(k => p.storedStats[k]), bstats: STATS.map(k => p.baseStoredStats[k]), types: p.types.map(toID), hpType: toID(p.hpType || ''), weighthg: p.weighthg,
    ability: p.ability, baseAbility: p.baseAbility, item: p.item, lastItem: p.lastItem || '', usedItemThisTurn: !!p.usedItemThisTurn, ateBerry: !!p.ateBerry,
    status: p.status || '', statusState: stateIn(p.statusState || {}, dex, true), abilityState: stateIn(p.abilityState || {}, dex, true), itemState: stateIn(p.itemState || {}, dex, true),
    boosts: BOOSTS.map(k => p.boosts[k] || 0), ...megaOf(p), ...formsOf(p), ...(p.transformed ? {transformed: true, baseMoves: p.baseMoveSlots.map(s => ({id: s.id, pp: s.pp, maxpp: s.maxpp, disabled: !!s.disabled, used: !!s.used}))} : {}),
    moves: p.moveSlots.map(s => ({id: s.id, pp: s.pp, maxpp: s.maxpp, disabled: !!s.disabled, hidden: s.disabled === 'hidden' ? true : undefined, used: !!s.used})),
    volatiles: Object.keys(p.volatiles).map(id => Object.assign({id}, stateIn(p.volatiles[id], dex, true))),
    isActive: !!p.isActive, fainted: !!p.fainted, faintQueued: !!p.faintQueued, isStarted: !!p.isStarted, beingCalledBack: !!p.beingCalledBack,
    skipBeforeSwitchOutEventFlag: !!p.skipBeforeSwitchOutEventFlag, newlySwitched: !!p.newlySwitched, statsRaisedThisTurn: !!p.statsRaisedThisTurn,
    statsLoweredThisTurn: !!p.statsLoweredThisTurn, maybeDisabled: !!p.maybeDisabled, maybeLocked: !!p.maybeLocked,
    trapped: p.trapped === 'hidden' ? 2 : p.trapped ? 1 : 0, maybeTrapped: p.maybeTrapped ? 1 : 0, position: p.position,
    switchFlag: typeof p.switchFlag === 'string' ? p.switchFlag : !!p.switchFlag, forceSwitchFlag: !!p.forceSwitchFlag,
    activeTurns: p.activeTurns, activeMoveActions: p.activeMoveActions, previouslySwitchedIn: p.previouslySwitchedIn || 0,
    lastMove: p.lastMove ? p.lastMove.id : '', chargeNoTgt: p.__rnbChargeNoTgt || '', lastMoveTargetLoc: p.lastMoveTargetLoc || 0, moveThisTurn: p.moveThisTurn || '',
    moveThisTurnResult: tri(p.moveThisTurnResult), moveLastTurnResult: tri(p.moveLastTurnResult),
    speed: p.speed, lastDamage: p.lastDamage || 0, hurtThisTurn: typeof p.hurtThisTurn === 'number' ? p.hurtThisTurn : null, timesAttacked: p.timesAttacked || 0,
    rnb: {lmf: !!p.__rnbLMF, eePend: !!p.__rnbEEPend, eeOut: p.__rnbEEOutTurn === p.battle.turn, epOwn: !!p.__rnbEPOwnDrop, epOut: !!p.__rnbEPOut, fatigue: p.hp > 0 && p.__rnbFatigue === p.battle.turn, intimPending: !!p.__rnbIntimPending, dlPending: !!p.__rnbDLPending, swIn: !!p.__rnbSwIn, holdBerry: !!p.__rnbHoldBerry, holdEOT: !!p.__rnbHoldEOT, stole: !!p.__rnbStoleBlock, moxieDone: !!p.__rnbMoxieDone, faintNow: p.__rnbFaintTurn === p.battle.turn && !!p.fainted,
      eotTurn: typeof p.__rnbEotTurn === 'number' ? p.__rnbEotTurn : null, eotPrio: p.__rnbEotPrio || 0, eotFrac: p.__rnbEotFrac || 0,
      moveHitTurn: typeof p.__rnbMoveHitTurn === 'number' ? p.__rnbMoveHitTurn : null, knockedOff: !!p.__rnbKnockedOff,
      protUses: p.__rnbProtUses || 0, protTry: !!p.__rnbProtTry, lastProt: !!p.__rnbLastProt, ltm: ltmOf(p)[0], ltmFrom: ltmOf(p).slice(1), raisedTurn: typeof p.__rnbRaisedTurn === 'number' ? p.__rnbRaisedTurn : null, loweredTurn: typeof p.__rnbLoweredTurn === 'number' ? p.__rnbLoweredTurn : null, atkBy: atkBy(p),
      inherit: p.__rnbInherit ? {idx: p.__rnbInherit.idx, item0: p.__rnbInherit.item0 || '', weather: String(p.__rnbInherit.wt0 || '|').split('|')[0], terrain: String(p.__rnbInherit.wt0 || '|').split('|')[1], act: actionOut(p.__rnbInherit.act, dex)} : null},   // sim.js e2e E-04
  };
  return m;
}
// two trainers on the AI side: each slot refills from its own trainer's bench (sim2.js refillHooks' battle.__rnbSlotOwnerIsT1)
const splitOf = side => side.n === 1 && !!side.battle.__rnbSlotOwnerIsT1;
const slotOwn = p => (p.battle.__rnbSlotOwnerIsT1(p) ? 0 : 1);
function sideFull(side, dex) {
  const req = side.activeRequest;
  return {pokemonLeft: side.pokemonLeft, totalFainted: side.totalFainted,
    faintedLastTurn: side.faintedLastTurn ? teamIdx(side.faintedLastTurn) : -1, faintedThisTurn: side.faintedThisTurn ? teamIdx(side.faintedThisTurn) : -1,
    active: side.active.map(p => (p ? teamIdx(p) : -1)), order: side.pokemon.map(teamIdx),
    retalTimer: typeof side.__rnbRetalTimer === 'number' ? side.__rnbRetalTimer : null, retal2: !!side.__rnbRetal2, retalPending: !!side.__rnbRetalPending,
    conds: Object.keys(side.sideConditions).map(id => Object.assign({id}, stateIn(side.sideConditions[id], dex, true))), ejectPend: !!side.__rnbEjectPend, epMon: side.__rnbEPEntry ? teamIdx(side.__rnbEPEntry.mon) : -1, epPos: side.__rnbEPEntry ? side.__rnbEPEntry.pos : 0,
    reqForceSwitch: !!(req && req.forceSwitch), reqWait: !!(req && req.wait), reqMove: !!(req && req.active),
    split: splitOf(side), mons: side.team.map(set => { const p = side.pokemon.find(q => q.set === set), m = monFull(p, dex); if (splitOf(side)) m.slotOwn = slotOwn(p); return m; })};
}
const ltmOf = p => [p.__rnbLTM || '', ...[0, 1, 2, 3].map(i => (p.__rnbLTMFrom && p.__rnbLTMFrom[i]) || '')];   // Mirror Move's record
const actionOut = (a, dex) => ({choice: a.choice, order: a.order, priority: typeof a.priority === 'number' ? a.priority : null, fractionalPriority: a.fractionalPriority || 0,
  speed: a.speed || 0, pokemon: ref(a.pokemon), target: a.choice === 'switch' || a.choice === 'instaswitch' ? ref(a.target) : -1, move: a.move ? a.move.id : '',
  targetLoc: a.targetLoc || 0, originalTarget: ref(a.originalTarget), sourceEffect: effKey(a.sourceEffect, dex), rnbRequeued: !!a.__rnbRequeued, pranksterBoosted: !!(a.move && a.move.pranksterBoosted)});
// side.slotConditions of every slot (in effectOrder: how they were set) and rnbmod S270's deferred Future Sight hits
function slotConds(b, full) { const out = [], late = [];
  const one = (s, bid, pend) => { const o = Object.assign({id: s.id, bid, pend}, full ? stateIn(s, b.dex, true) : {source: ref(s.source)}); if (full) o.effectOrder = s.effectOrder || 0;
    o.time = typeof s.endingTurn === 'number' ? s.endingTurn : typeof s.startingTurn === 'number' ? s.startingTurn : 0; o.move = s.move || ''; o.hp2 = s.id === 'wish' ? Math.round(s.hp * 2) : 0;
    const n = s.__rnbSnap; if (n) o.snap = full ? {boosts: BOOSTS.map(k => n.boosts[k] || 0), types: n.types.map(toID), hp: n.hp, item: n.item || '', status: n.status || ''} : BOOSTS.map(k => n.boosts[k] || 0).concat([n.hp, n.item || '', n.status || '']);
    (pend ? late : out).push([s.effectOrder || 0, o]); };
  b.sides.forEach((sd, i) => sd.slotConditions.forEach((sc, p) => { for (const id in sc) one(sc[id], i + 2 * p, false); }));
  for (const x of b.__rnbFSPending || []) one(x.state, x.side.n + 2 * x.pos, true);
  return out.sort((x, y) => x[0] - y[0]).concat(late).map(x => x[1]); }
function winnerOf(b) { if (!b.ended) return -1; if (b.winner === b.p1.name) return 0; if (b.winner === b.p2.name) return 1; return 2; }
// rnbmod movedFirstLast facts from the battle log: [first |move| side since the last |turn|, first |move|/|switch| side since it, the same for
// the turn before, |turn| lines seen (max 2)]; sides 1 = p1, 2 = p2, 0 = none (engine Battle.mfl*)
function mflOf(log) { let cur = 0, curAny = 0, prevAny = 0, turns = 0;
  for (const l of log) { if (l.startsWith('|turn|')) { prevAny = curAny; cur = 0; curAny = 0; if (turns < 2) turns++; continue; }
    const m = /^\|(move|switch)\|p([12])/.exec(l); if (!m) continue; if (m[1] === 'move' && !cur) cur = +m[2]; if (!curAny) curAny = +m[2]; }
  return [cur, curAny, prevAny, turns]; }
function toState(b) {
  return {turn: b.turn, midTurn: !!b.midTurn, ended: !!b.ended, winner: winnerOf(b), requestState: b.requestState || '', effectOrder: b.effectOrder, mfl: mflOf(b.log),
    weather: b.field.weather || '', weatherState: Object.assign(stateIn(b.field.weatherState, b.dex, true), {hasOrder: 'effectOrder' in b.field.weatherState, hasSlot: 'sourceSlot' in b.field.weatherState}),
    pseudo: Object.keys(b.field.pseudoWeather).map(id => Object.assign({id, fieldTgt: !!b.field.pseudoWeather[id].target}, stateIn(b.field.pseudoWeather[id], b.dex, true))),
    terrain: b.field.terrain || '', terrainState: b.field.terrain ? stateIn(b.field.terrainState, b.dex, true) : {},
    slotc: slotConds(b, true), sides: b.sides.map(s => sideFull(s, b.dex)), queue: b.queue.list.map(a => actionOut(a, b.dex)),
    speedOrder: b.speedOrder && b.speedOrder.length ? b.speedOrder.slice() : [0, 1, 2, 3],
    rnb: {tgt: typeof b.__rnbTgt === 'number' ? b.__rnbTgt : null, p1Insta: b.__rnbP1InstaTurn === b.turn, sb0: !!b.__rnbSB0, ignDisg: !!b.__rnbIgnDisg, ignDisgEOT: b.__rnbIgnDisgEOT === b.turn, residualTurn: typeof b.__rnbResidualTurn === 'number' ? b.__rnbResidualTurn : null,
      hpDealt: b.__rnbHpDealt || 0, lastDealt: typeof b.__rnbLastDealt === 'number' ? b.__rnbLastDealt : null, hooks: !!b.__rnbHooks, lastUsed: b.__rnbLastUsedMove || '',
      actTurn: typeof b.__rnbActTurn === 'number' ? b.__rnbActTurn : null, acted: (b.__rnbActed || []).slice()}};   // who acted this turn (Analytic)
  //   // hooks: rnbmod's per-battle hooks are in
}
// mirror of io.cpp stateToJson
function stateCmp(s, dex) {
  const o = {duration: typeof s.duration === 'number' ? s.duration : null, effectOrder: s.effectOrder || 0, source: ref(s.source), sourceEffect: effKey(s.sourceEffect, dex)};
  if ('time' in s) o.time = s.time;
  if ('startTime' in s) o.startTime = s.startTime;
  if ('stage' in s) o.stage = s.stage;
  if ('counter' in s) o.counter = s.counter;
  if (s.boundDivisor) o.boundDivisor = s.boundDivisor;
  if (Array.isArray(s.rnbTypes)) o.rnbTypes = s.rnbTypes.slice();   // rnbmod Roost: types kept at onStart
  if ('hitCount' in s) { o.hitCount = s.hitCount; o.contactHitCount = s.contactHitCount || 0; }   // Rollout
  if (s.id === 'bide') { o.totalDamage = s.totalDamage || 0; o.lastDamageSource = ref(s.lastDamageSource); }
  if (s.linkedStatus) { o.linkedStatus = toID(typeof s.linkedStatus === 'string' ? s.linkedStatus : s.linkedStatus.id); o.linkedPokemon = (s.linkedPokemon || []).map(ref); }
  if (s.id === 'counter' || s.id === 'mirrorcoat') { o.ctrSlot = typeof s.slot === 'string' && /^p[12][a-c]$/.test(s.slot) ? (s.slot[1] === '1' ? 0 : 1) + 2 * (s.slot.charCodeAt(2) - 97) : -1; o.totalDamage = s.damage || 0; }
  extras(s, o);
  if (Array.isArray(s.sources) && s.sources.length) o.sources = s.sources.map(ref);
  return o;
}
function toCompare(b) {
  const dex = b.dex;
  return {turn: b.turn, midTurn: !!b.midTurn, ended: !!b.ended, winner: winnerOf(b), requestState: b.requestState || '', effectOrder: b.effectOrder, mfl: mflOf(b.log), weather: b.field.weather || '', weatherDur: wdur(b.field), terrain: b.field.terrain || '', terrainDur: tdur(b.field), slotc: slotConds(b, false), pseudo: Object.keys(b.field.pseudoWeather).map(id => Object.assign(stateCmp(b.field.pseudoWeather[id], dex), {id, fieldTgt: !!b.field.pseudoWeather[id].target})),
    sides: b.sides.map(side => { const req = side.activeRequest; return {pokemonLeft: side.pokemonLeft, totalFainted: side.totalFainted,
      faintedLastTurn: side.faintedLastTurn ? teamIdx(side.faintedLastTurn) : -1, faintedThisTurn: side.faintedThisTurn ? teamIdx(side.faintedThisTurn) : -1,
      active: side.active.map(p => (p ? teamIdx(p) : -1)), order: side.pokemon.map(teamIdx),
      retalTimer: typeof side.__rnbRetalTimer === 'number' ? side.__rnbRetalTimer : null, retal2: !!side.__rnbRetal2,
      conds: Object.keys(side.sideConditions).map(id => Object.assign(stateCmp(side.sideConditions[id], dex), {id})), ejectPend: !!side.__rnbEjectPend, epMon: side.__rnbEPEntry ? teamIdx(side.__rnbEPEntry.mon) : -1, epPos: side.__rnbEPEntry ? side.__rnbEPEntry.pos : 0,
      reqForceSwitch: !!(req && req.forceSwitch), reqWait: !!(req && req.wait),
      mons: side.team.map(set => { const p = side.pokemon.find(q => q.set === set); const m = {species: p.species.id, hp: p.hp, ability: p.ability, item: p.item, lastItem: p.lastItem || '',
        usedItemThisTurn: !!p.usedItemThisTurn, ateBerry: !!p.ateBerry, status: p.status || '',
        abilityOrder: (p.abilityState && p.abilityState.effectOrder) || 0, itemOrder: (p.itemState && p.itemState.effectOrder) || 0,
        abilityGluttony: !!(p.abilityState && p.abilityState.gluttony), abilityUnnerved: !!(p.abilityState && p.abilityState.unnerved), abilityBusted: !!(p.abilityState && p.abilityState.busted), abilitySeek: !!(p.abilityState && p.abilityState.seek), abilityWeaken: !!(p.abilityState && p.abilityState.berryWeaken), abilityLock: (p.abilityState && p.abilityState.choiceLock) || '',
        form: {canMega: p.canMegaEvo ? toID(p.canMegaEvo) : '', baseSpecies: p.baseSpecies.id, baseAbility: toID(p.baseAbility), maxhp: p.maxhp, weighthg: p.weighthg, regress: !!p.formeRegression, stats: STATS.map(k => p.storedStats[k]), types: p.types.map(toID)}};
        if (p.status && p.status !== 'fnt') m.statusState = stateCmp(p.statusState, dex);
        m.boosts = BOOSTS.map(k => p.boosts[k] || 0);
        m.moves = p.moveSlots.map(s => ({id: s.id, pp: s.pp, disabled: !!s.disabled, used: !!s.used}));
        m.volatiles = Object.keys(p.volatiles).map(id => Object.assign(stateCmp(p.volatiles[id], dex), {id}));
        Object.assign(m, {isActive: !!p.isActive, fainted: !!p.fainted, isStarted: !!p.isStarted, beingCalledBack: !!p.beingCalledBack,
          skipBeforeSwitchOutEventFlag: !!p.skipBeforeSwitchOutEventFlag, newlySwitched: !!p.newlySwitched, statsRaisedThisTurn: !!p.statsRaisedThisTurn,
          statsLoweredThisTurn: !!p.statsLoweredThisTurn, trapped: p.trapped === 'hidden' ? 2 : p.trapped ? 1 : 0, position: p.position,
          switchFlag: typeof p.switchFlag === 'string' ? p.switchFlag : !!p.switchFlag, activeTurns: p.activeTurns, activeMoveActions: p.activeMoveActions,
          lastMove: p.lastMove ? p.lastMove.id : '', chargeNoTgt: p.__rnbChargeNoTgt || '', lastMoveTargetLoc: p.lastMoveTargetLoc || 0, moveThisTurn: p.moveThisTurn || '',
          moveThisTurnResult: tri(p.moveThisTurnResult), moveLastTurnResult: tri(p.moveLastTurnResult), speed: p.speed, timesAttacked: p.timesAttacked || 0,
          rnb: {lmf: !!p.__rnbLMF, eePend: !!p.__rnbEEPend, eeOut: p.__rnbEEOutTurn === p.battle.turn, epOwn: !!p.__rnbEPOwnDrop, epOut: !!p.__rnbEPOut, transformed: !!p.transformed, eject: !!(p.itemState && p.itemState.eject), ending: !!(p.abilityState && p.abilityState.ending), fatigue: p.hp > 0 && p.__rnbFatigue === p.battle.turn, intimPending: !!p.__rnbIntimPending, dlPending: !!p.__rnbDLPending, holdEOT: !!p.__rnbHoldEOT, stole: !!p.__rnbStoleBlock, moxieDone: !!p.__rnbMoxieDone, faintNow: !!p.fainted && p.__rnbFaintTurn === p.battle.turn, eotTurn: typeof p.__rnbEotTurn === 'number' ? p.__rnbEotTurn : -1, eotPrio: p.__rnbEotPrio || 0,
            knockedOff: !!p.__rnbKnockedOff, protUses: p.__rnbProtUses || 0, protTry: !!p.__rnbProtTry, lastProt: !!p.__rnbLastProt, ltm: ltmOf(p), raised: p.__rnbRaisedTurn === b.turn && b.turn > 0, lowered: p.__rnbLoweredTurn === b.turn && b.turn > 0, atkBy: atkBy(p), inherit: p.__rnbInherit ? p.__rnbInherit.idx : null}});
        return m; })}; }),
    queue: b.queue.list.map(a => ({choice: a.choice, pokemon: ref(a.pokemon), target: a.choice === 'switch' || a.choice === 'instaswitch' ? ref(a.target) : -1,
      move: a.move ? a.move.id : '', priority: typeof a.priority === 'number' ? a.priority : null, speed: a.speed || 0, pranksterBoosted: !!(a.move && a.move.pranksterBoosted)})),
    rnb: {tgt: typeof b.__rnbTgt === 'number' ? b.__rnbTgt : null, p1Insta: b.__rnbP1InstaTurn === b.turn, sb0: !!b.__rnbSB0, ignDisg: !!b.__rnbIgnDisg, ignDisgEOT: b.__rnbIgnDisgEOT === b.turn, lastUsed: b.__rnbLastUsedMove || ''}};
}
// state the engine does not model: say so instead of comparing garbage. eng (the addon, optional): also every volatile's condition must be one
// the engine implements (a mon mid-Fly / Dig, locked into a charge or recharge, a volatile from a move nobody in the parties has)
function problems(b, eng) {
  const out = [];
  if (eng && eng.capabilityVolatiles) { const ids = new Set(); for (const s of b.sides) for (const p of s.pokemon) for (const id of Object.keys(p.volatiles)) ids.add(id);
    if (ids.size) out.push(...eng.capabilityVolatiles([...ids].sort())); }
  if (b.field.weather && !WEATHERS.has(b.field.weather)) out.push('weather ' + b.field.weather);
  if (b.field.terrain && !TERRAINS.has(b.field.terrain)) out.push('terrain ' + b.field.terrain);
  { const pw = Object.keys(b.field.pseudoWeather).filter(k => !PSEUDO.has(k)); if (pw.length) out.push('pseudoWeather ' + pw); }
  for (const s of b.sides) { const sc = Object.keys(s.sideConditions).filter(k => !SIDECONDS.has(k)); if (sc.length) out.push(s.id + ' sideConditions ' + sc);
    s.slotConditions.forEach((sc, i) => { const u = Object.keys(sc).filter(k => !SLOTCONDS.has(k)); if (u.length) out.push(s.id + ' slotConditions ' + u); }); }
  return out;
}
// deep diff: list of "path: a != b"
function diff(a, b, path = '', out = []) {
  if (out.length > 40) return out;
  if (a === b) return out;
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) { out.push(`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`); return out; }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff(a[k], b[k], path ? path + '.' + k : k, out);
    return out;
  }
  out.push(`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  return out;
}
module.exports = {mflOf, toState, toCompare, problems, diff, ref, effKey};
