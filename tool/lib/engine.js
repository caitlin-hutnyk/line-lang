// Thin wrapper over the dekzeh calc engine: damage rolls, KO info, speed, field construction.
'use strict';
const D = require('./data');
const {calc, gen, toID} = D;
const util = require(require('path').join(D.ROOT, 'calc/dist/calc/mechanics/util'));

const WEATHER_ABILITIES = {Drizzle: 'Rain', Drought: 'Sun', 'Sand Stream': 'Sand', 'Snow Warning': 'Hail',
  'Primordial Sea': 'Heavy Rain', 'Desolate Land': 'Harsh Sunshine', 'Delta Stream': 'Strong Winds'};
const TERRAIN_ABILITIES = {'Electric Surge': 'Electric', 'Grassy Surge': 'Grassy', 'Psychic Surge': 'Psychic', 'Misty Surge': 'Misty'};

// f: {gameType:'Singles'|'Doubles', weather, terrain, gravity, magicRoom, wonderRoom,
//     player:{reflect, lightScreen, auroraVeil, tailwind, sr, spikes, helpingHand, protect, friendGuard, switching, battery, powerSpot, steelySpirit},
//     ai:{...same},
//     fairyAura / darkAura / auraBreak: true (that ability on a third battler, e.g. a doubles partner), player|ai.flowerGift (partner Cherrim), player|ai.unnerve (partner Unnerve/As One),
//     neutralizingGas: true  (a Neutralizing Gas mon on the field other than the attacker/target, e.g. a doubles partner; CALC_CHANGES C3),
//     analyticLast: true|false (doubles: the attacker moves LAST of all battlers this turn = ROM Analytic rule; when omitted the calc's
//                   singles rule is used: slower than the target, or the target switches; CALC_CHANGES C5)}
// Returns a Field whose attackerSide/defenderSide are oriented for (attackerSideName -> other).
function makeField(f = {}, attackerSideName = 'player') {
  const side = s => new calc.Side({
    spikes: s.spikes || 0, isSR: !!s.sr, isReflect: !!s.reflect, isLightScreen: !!s.lightScreen,
    isAuroraVeil: !!s.auroraVeil, isTailwind: !!s.tailwind, isHelpingHand: !!s.helpingHand,
    isProtected: !!s.protect, isFriendGuard: !!s.friendGuard, isSeeded: !!s.seeded,
    isSwitching: s.switching ? 'out' : undefined, isBattery: !!s.battery, isPowerSpot: !!s.powerSpot,
    isSteelySpirit: !!s.steelySpirit,   // R&B (CALC_CHANGES C6): partner has Steely Spirit (stacks with the user's own)
    isFlowerGift: !!s.flowerGift,       // partner Cherrim's Flower Gift (in sun)
    isUnnerve: !!s.unnerve,             // R&B (CALC_CHANGES C12): a partner with Unnerve/As One on this side blocks the foes' resist berries
  });
  const p = side(f.player || {}), a = side(f.ai || {});
  return new calc.Field({
    gameType: f.gameType || 'Singles', weather: f.weather || undefined, terrain: f.terrain || undefined,
    isGravity: !!f.gravity, isMagicRoom: !!f.magicRoom, isWonderRoom: !!f.wonderRoom,
    // a third battler's aura ability on the field (doubles partner); the attacker's/target's own are read from their abilities
    isFairyAura: !!f.fairyAura, isDarkAura: !!f.darkAura, isAuraBreak: !!f.auraBreak,
    attackerSide: attackerSideName === 'player' ? p : a, defenderSide: attackerSideName === 'player' ? a : p,
  });
}

function sideOf(p) { return p.meta && p.meta.side === 'ai' ? 'ai' : 'player'; }

// Weather/terrain set by abilities are PERMANENT in R&B. Given the mons that have entered (in order), return
// the resulting weather/terrain (last setter wins).
function autoWeather(f, enteredInOrder) {
  const out = Object.assign({}, f);
  for (const p of enteredInOrder) {
    if (WEATHER_ABILITIES[p.ability]) out.weather = WEATHER_ABILITIES[p.ability];
    if (TERRAIN_ABILITIES[p.ability]) out.terrain = TERRAIN_ABILITIES[p.ability];
  }
  return out;
}

// Moves whose per-hit BP rises (the calc uses the last hit's BP for every hit: Triple Kick 3x30 instead of 10+20+30).
const ESCALATING = {triplekick: [10, 20, 30], tripleaxel: [20, 40, 60]};

// Core damage. opts: {crit:true, hits:n, timesUsed, bp, isSpreadDoubles, field(raw obj)}
function damage(att, def, moveName, f = {}, opts = {}) {
  // overrides.rnbFinalX2 = k (ai.js R3-56: Dig/Dive/Fly-vulnerable hits and Minimize): x2^k as a FINAL modifier (ROM CalcFinalDmg), not
  // a base-power x2. The staged fix/calc implemented it inside the calc's final chain; that calc copy is not on this PC, so it is applied
  // here to the finished rolls (exact unless another final modifier, e.g. Life Orb or a screen, rounds differently in the combined chain).
  if (opts.overrides && opts.overrides.rnbFinalX2) {
    const k = opts.overrides.rnbFinalX2, ov = Object.assign({}, opts.overrides); delete ov.rnbFinalX2;
    const d = damage(att, def, moveName, f, Object.assign({}, opts, {overrides: Object.keys(ov).length ? ov : undefined}));
    const mul = x => x * Math.pow(2, k), rolls = d.rolls.map(mul), hp = d.defCurHP;
    const effRolls = d.effRolls ? d.effRolls.map(mul) : null;
    return Object.assign({}, d, {rolls, effRolls, min: rolls[0], max: rolls[rolls.length - 1], minPct: 100 * rolls[0] / d.defMaxHP, maxPct: 100 * rolls[rolls.length - 1] / d.defMaxHP,
      killsCur: (effRolls || rolls).filter(x => x >= hp).length / rolls.length, ko: null, desc: d.desc + ` [final x${Math.pow(2, k)}]`});
  }
  // Stance Change (BUG fixer 2026-11-15): Aegislash turns Blade before its damaging move hits, so the damage it DEALS uses Blade stats.
  // The AI's view (opts.aiView, ai.js viewDamage) keeps the current form: exp 1.3 AI_CalcDamage reads gBattleMons with no Stance Change
  // case (autonomous/rom_oracle/ref/exp130 src/battle_ai_util.c:727), so a Shield-form Aegislash scores its attacks with Shield stats.
  // opts.noStance = the Shield number on purpose (printed as the AI view). Defending: the form passed in (Shield until it has attacked).
  if (!opts.aiView && !opts.noStance && att.name === 'Aegislash-Shield' && att.hasAbility('Stance Change')) {
    const mi0 = D.moveInfo(typeof moveName === 'string' ? moveName : moveName.name);
    if (mi0 && mi0.category !== 'Status') { const m0 = att.meta; att = require('./mons').withState(att, {species: 'Aegislash-Blade'}); att.meta = m0; }
  }
  const moveOpts = {ability: att.ability, item: att.item, species: att.name, isCrit: !!opts.crit};
  if (opts.hits) moveOpts.hits = opts.hits;
  if (opts.timesUsed) moveOpts.timesUsed = opts.timesUsed;
  if (opts.overrides) moveOpts.overrides = opts.overrides;
  // AI damage view (ai.js viewDamage passes opts.aiView): flags read by the marked R&B blocks in calc/dist gen789.js
  if (opts.aiView) moveOpts.overrides = Object.assign({}, moveOpts.overrides, {rnbAIView: true}, opts.aiFails ? {rnbAIFails: true} : {},
    opts.afterExplosion ? {rnbHalveDef: true} : {}, opts.effType ? {rnbEffType: opts.effType} : {});
  const id = typeof moveName === 'string' ? toID(moveName) : null;
  // Neutralizing Gas: handled inside calc/dist gen789.js (CALC_CHANGES C3, 2026-10-18). The old strip here (ability '' on a clone) did
  // nothing: calc.calculate() re-clones and the Pokemon constructor puts species abilities[0] back. f.neutralizingGas = NG from a 3rd battler.
  if (f.neutralizingGas) moveOpts.overrides = Object.assign({}, moveOpts.overrides, {rnbNeutralizingGas: true});
  // Analytic in doubles (CALC_CHANGES C5): ROM boosts only when the attacker is the last of ALL battlers to move
  if (f.analyticLast !== undefined && f.analyticLast !== null) moveOpts.overrides = Object.assign({}, moveOpts.overrides, {rnbAnalyticLast: !!f.analyticLast});
  // Acrobatics of a mega-stone holder: the tool strips the stone for damage (website rule), but in game it is a held item -> no x2
  if (id === 'acrobatics' && !att.item && att.meta && att.meta.realItem && /ite( [XY])?$/.test(att.meta.realItem) && att.meta.realItem !== 'Eviolite') {
    const m0 = att.meta; att = att.clone(); att.item = 'Leftovers'; att.meta = m0;
  }
  // R&B BP the calc data lacks: ROM move table (D.romBP; was Move_Changes.tsv until 2026-10-10 -- Misty Explosion calc 100 vs 200,
  // the live site has the same bug; the ROM table also covers undocumented ones, e.g. Wave Crash 75)
  if (id && !(opts.overrides && opts.overrides.basePower !== undefined)) {
    const rbp = D.romBP(id, baseBP(moveName));
    if (rbp) moveOpts.overrides = Object.assign({}, moveOpts.overrides, {basePower: rbp});
  }
  // BUG-809: the target switched in THIS turn (def.meta.switchedInThisTurn; calc modifier {swin}): Payback is NOT doubled, Bolt Beak /
  // Fishious Rend ARE (ROM isFirstTurn==2, 1.3 battle_util.c:8471/8478; live 49 Luna: Grapploct Payback on the Pidgeot switch-in did 26 = base;
  // the sim agrees). Same rule as ai.js's switchedInThisTurn block. The calc doubles by final speeds itself, so pre-halve when it would.
  if (id && ['payback', 'boltbeak', 'fishiousrend'].includes(id) && def.meta && def.meta.switchedInThisTurn && !(opts.overrides && opts.overrides.basePower !== undefined)) {
    const bpS = (moveOpts.overrides && moveOpts.overrides.basePower) || new calc.Move(gen, moveName).bp;
    const want = id === 'payback' ? bpS : 2 * bpS, attFaster = speed(att, f) > speed(def, f);
    const calcDoubles = id === 'payback' ? !attFaster : attFaster;
    moveOpts.overrides = Object.assign({}, moveOpts.overrides, {basePower: calcDoubles ? want / 2 : want});
  }
  // R3-54 (director 2026-10-20, x2d X32.effz.4691): ROM AI_CalcDamage reaches Present (ROM table power 1) and CalcMoveBasePower gives it
  // gBattleStruct->presentBasePower = the STALE last Present roll (0 at battle start; 40/80/120, 0 after a heal), then 'if (basePower == 0)
  // basePower = 1' (exp130 battle_util.c:8552). The calc's Present = 0 BP = no damage. f.presentBasePower: the battle's last roll (sim).
  if (id === 'present' && opts.aiView && !(opts.overrides && opts.overrides.basePower !== undefined))
    moveOpts.overrides = Object.assign({}, moveOpts.overrides, {basePower: (f && f.presentBasePower) || 1});
  // W10 (W8c R5a, 3 dmg_real KD): the ROM move table's target decides spread in doubles, not the dex (D.romSpreadTarget: Avalanche /
  // Ominous Wind both foes, Photon Geyser foes + ally -> x0.75; Core Enforcer single). The sim already does this (rnbmod.js C27) and the AI
  // view passes its own target override (ai.js spreadField); real damage (calc / dmgtable / postfight) used the dex target.
  // f.noSpread (doubles, ONE target left: no x0.75, screens stay at the doubles 2/3; ai.js spreadField, ./rnb calc --one-target): 'normal'.
  if (id && f && f.gameType === 'Doubles' && !(opts.overrides && opts.overrides.target !== undefined)) {
    const dm = gen.moves.get(id);
    if (dm) {
      const rt = D.romSpreadTarget(dm, D.ROM_MOVES[id]);
      const want = f.noSpread ? 'normal' : rt !== null ? (rt || 'normal') : null;
      if (want !== null) moveOpts.overrides = Object.assign({}, moveOpts.overrides, {target: want});
    }
    // Expanding Force in Psychic Terrain: the calc itself turns it into a both-foes move (gen789.js 'move.target = allAdjacentFoes', with the
    // x1.5 BP), which would undo the one-target 'normal'. One target left: renamed copy (skips that branch) carrying the x1.5 as base power
    // (exp130 CalcMoveBasePower: basePower * 1.5 for a terrain-affected user; 80 -> 120). W10 ROM probe w10_spread_*: lone target = full damage.
    if (f.noSpread && id === 'expandingforce' && f.terrain === 'Psychic') {
      const bp0 = (moveOpts.overrides && moveOpts.overrides.basePower) || new calc.Move(gen, moveName).bp;
      const up = util.isGrounded(att, makeField(f, sideOf(att)));
      moveOpts.overrides = Object.assign({}, moveOpts.overrides, {name: 'Expanding Force (one target)', basePower: up ? Math.floor(bp0 * 3 / 2) : bp0});
    }
  }
  // Triple Kick / Triple Axel: sum of the three hits at their own BP (same roll index per hit, like the calc's multi-hit display)
  if (id && ESCALATING[id] && !opts._hit) {
    const bps = ESCALATING[id].slice(0, opts.hits || 3);
    // one single-hit calc per hit; renamed so the calc's own Triple Kick/Axel BP switch doesn't override the per-hit BP
    const parts = bps.map(bp => damage(att, def, moveName, f, Object.assign({}, opts, {hits: undefined, _hit: true,
      overrides: Object.assign({}, opts.overrides, {name: moveName + ' (one hit)', multihit: 0, basePower: bp})})));
    const first = parts[0];
    const rolls = first.rolls.map((_, i) => parts.reduce((s, p) => s + p.rolls[i], 0)).sort((a, b) => a - b);
    const defHP = def.curHP();
    return Object.assign({}, first, {rolls, min: rolls[0], max: rolls[15], minPct: 100 * rolls[0] / def.maxHP(), maxPct: 100 * rolls[15] / def.maxHP(),
      killsCur: rolls.filter(x => x >= defHP).length / 16, ko: null, hits: bps.length, desc: `${first.desc} [escalating hits ${bps.join('+')} BP, summed]`});
  }
  // Magnitude (calc has no BP: 0 damage). ROM rolls Magnitude 4-10 = BP 10/30/50/70/90/110/150 with 5/10/20/30/20/10/5% (1.3
  // battle script). Rolls = 16 quantiles of the BP x roll mixture, with the true min (BP 10) and max (BP 150) at the ends.
  if (id === 'magnitude' && !opts._mag && !(opts.overrides && opts.overrides.basePower !== undefined)) {
    const MAG = [[10, 5], [30, 10], [50, 20], [70, 30], [90, 20], [110, 10], [150, 5]];
    const per = MAG.map(([bp, w]) => [damage(att, def, moveName, f, Object.assign({}, opts, {_mag: true, overrides: Object.assign({}, opts.overrides, {basePower: bp})})), w]);
    const all = [];
    for (const [d, w] of per) for (const r of d.rolls) all.push([r, w / 16]);
    all.sort((a, b) => a[0] - b[0]);
    const q = [];
    for (let i = 0; i < 16; i++) { const t = (i + 0.5) / 16 * 100; let c = 0; for (const [r, w] of all) { c += w; if (c >= t) { q.push(r); break; } } }
    q[0] = all[0][0]; q[15] = all[all.length - 1][0];
    const base = per[3][0], defHP = def.curHP();
    return Object.assign({}, base, {rolls: q, min: q[0], max: q[15], minPct: 100 * q[0] / def.maxHP(), maxPct: 100 * q[15] / def.maxHP(),
      killsCur: all.filter(([r]) => r >= defHP).reduce((a, [, w]) => a + w, 0) / 100, ko: null,
      desc: `${base.desc} [Magnitude 4-10 mixture: BP 10 ${per[0][0].min}-${per[0][0].max} ... BP 70 ${per[3][0].min}-${per[3][0].max} ... BP 150 ${per[6][0].min}-${per[6][0].max}]`});
  }
  const move = typeof moveName === 'string' ? new calc.Move(gen, moveName, moveOpts) : moveName;
  // Power Herb Meteor Beam hits in the same turn WITH the charge turn's +1 SpA (Showdown and pokeemerald-expansion; fixed 2026-10-05:
  // the calc showed MB at +0 = exactly 1.5x Power Gem). The AI's own damage view is left as the calc's (+0) by passing opts.noMBBoost.
  if (toID(move.name) === 'meteorbeam' && att.hasItem && att.hasItem('Power Herb') && !opts.noMBBoost && (att.boosts.spa || 0) < 6) {
    const m0 = att.meta; att = att.clone(); att.boosts.spa = (att.boosts.spa || 0) + 1; att.meta = m0;   // keep meta: the field side comes from it (was lost before 2026-10-10)
    opts = Object.assign({}, opts, {_mbTag: ' [Power Herb Meteor Beam: hits at +1 SpA]'});
  }
  const field = makeField(f, sideOf(att));
  const r = calc.calculate(gen, att, def, move, field);
  const rolls = normRolls(r.damage, move);
  const defHP = def.curHP();
  if (move.named && move.named('Psywave') && opts.aiView) rolls.splice(0, rolls.length, ...Array(16).fill(att.level));   // AI view: Psywave = level (ROM AI_CalcDamage), immunity ignored
  else if (move.named && move.named('Psywave') && !def.hasType('Dark')) { // engine lacks Psywave: floor(level*(50..150)/100)
    const lv = att.level; const vals = [];
    for (let i = 0; i < 16; i++) vals.push(Math.max(1, Math.floor(lv * (50 + Math.round(i * 100 / 15)) / 100)));
    rolls.splice(0, rolls.length, ...vals);
  }
  // fixed-damage moves the calc shows as 0 (Super Fang, Endeavor) -- one value for every roll; type immunity respected
  // Multiscale / Shadow Shield halve only the FIRST hit of a multi-hit move (the defender is no longer at full HP after it); the calc
  // halves every hit (eval-matt2 2026-11-12: Gem Darts on full Lv83 Dragonite 130-156 in calc vs ~182-213 in the sim). Hits 2..n are
  // computed at maxHP-1, with the first-hit-only gem and resist berry already gone. Real damage only (aiView unverified, as the gem fix).
  if (!opts._noMS && !opts.aiView && r.move.hits > 1 && !Array.isArray(r.damage[0]) && typeof r.damage !== 'number'
      && ['multiscale', 'shadowshield'].includes(toID(def.ability || '')) && def.curHP() === def.maxHP()) {
    const d2 = def.clone(); d2.meta = def.meta; d2.originalCurHP = def.maxHP() - 1;
    if (d2.item && RESIST_BERRIES.has(toID(d2.item))) d2.item = undefined;
    let a2 = att;
    if (att.item && toID(att.item) === toID(`${r.move.type} Gem`)) { a2 = att.clone(); a2.item = undefined; a2.meta = att.meta; a2.rnbRawItem = att.item; }
    const rest = damage(a2, d2, moveName, f, Object.assign({}, opts, {_noMS: true, _noGem: true, _noBerry: true}));
    if (rest.rolls[15] !== rolls[15]) {
      const h = r.move.hits;
      const sum = rolls.map((x, i) => x / h + (rest.rolls[i] / h) * (h - 1)).sort((a, b) => a - b);
      rolls.splice(0, 16, ...sum);
      opts = Object.assign({}, opts, {_noGem: true, _noBerry: true, _mbTag: (opts._mbTag || '') + ` [${def.ability} halves hit 1 only]`});
    }
  }
  // BUG-47: a resist berry is eaten by the FIRST hit of a multi-hit move; the calc halves every hit. Rebuild the total as
  // first hit with the berry + the other hits without it (same roll index), only when the berry actually changed the damage.
  // Real damage only (W10, 3 dmg_real KD): the ROM AI view (AI_CalcDamage = one hit x strike count) halves EVERY strike (Dual Wingbeat into
  // Coba Araquanid 96 = 2 x 48, Surging Strikes into Passho Aerodactyl 525 = 3 x 175), i.e. the calc's own total.
  if (!opts._noBerry && !opts.aiView && r.move.hits > 1 && !Array.isArray(r.damage[0]) && typeof r.damage !== 'number' && def.item && RESIST_BERRIES.has(toID(def.item))) {
    const m0 = def.meta; const d2 = def.clone(); d2.item = undefined; d2.meta = m0;
    const nb = damage(att, d2, moveName, f, Object.assign({}, opts, {_noBerry: true}));
    if (nb.rolls[15] !== rolls[15]) {
      const h = r.move.hits;
      const sum = rolls.map((x, i) => x / h + (nb.rolls[i] / h) * (h - 1)).sort((a, b) => a - b);
      rolls.splice(0, 16, ...sum);
      opts = Object.assign({}, opts, {_mbTag: (opts._mbTag || '') + ` [${def.item} halves hit 1 only]`});
    }
  }
  // A type gem is consumed by the FIRST hit of a multi-hit move (Dragon Darts, Scale Shot...); the calc boosts every hit (smallant_matt eval
  // 2026-11-12: Dragon Gem Darts 104-126 in calc vs 88-100 in the sim). Real damage only: the AI's own view (aiView) is left as the calc
  // computes it, since the ROM AI's simulated damage for multi-hit moves is not verified here.
  if (!opts._noGem && !opts.aiView && r.move.hits > 1 && !Array.isArray(r.damage[0]) && typeof r.damage !== 'number' && att.item
      && toID(att.item) === toID(`${r.move.type} Gem`)) {
    const a2 = att.clone(); a2.item = undefined; a2.meta = att.meta; a2.rnbRawItem = att.item;   // rnbRawItem: not "itemless" for Acrobatics
    const ng = damage(a2, def, moveName, f, Object.assign({}, opts, {_noGem: true}));
    if (ng.rolls[15] !== rolls[15]) {
      const h = r.move.hits;
      const sum = rolls.map((x, i) => x / h + (ng.rolls[i] / h) * (h - 1)).sort((a, b) => a - b);
      rolls.splice(0, 16, ...sum);
      opts = Object.assign({}, opts, {_mbTag: (opts._mbTag || '') + ` [${att.item} boosts hit 1 only]`});
    }
  }
  // BUG-126 (s28, Daisy/Rhett planners): a Sitrus / Oran Berry fires BETWEEN the hits of a multi-hit move (sim: Exeggutor-A 131 -> 59,
  // Sitrus -> 91, hit 2 -> 13, lived); the calc's total says OHKO. Walk the hits (equal per-hit share of the roll) and keep, per roll, the HP
  // the target actually loses (effRolls); kill counts use effRolls. Unnerve on the attacker / Klutz on the target block the berry.
  let effRolls = null, effTag = '', berryHeal = 0;
  { const bi = toID(def.item || ''), heal = bi === 'sitrusberry' ? Math.floor(def.maxHP() / 4) : bi === 'oranberry' ? 10 : 0;
    if (heal && !opts.aiView && toID(def.ability || '') !== 'klutz' && !['unnerve', 'asone'].includes(toID(att.ability || ''))) berryHeal = heal;   // BUG-937: koText walks the berry across hits
    if (heal && r.move.hits > 1 && !opts.aiView && toID(def.ability || '') !== 'klutz' && !['unnerve', 'asone'].includes(toID(att.ability || ''))
        && !Array.isArray(r.damage[0]) && typeof r.damage !== 'number') {
      const h = r.move.hits, start = defHP;
      const eff = rolls.map(t => { let hp = start, used = start <= def.maxHP() / 2; const per = t / h;
        for (let k = 0; k < h && hp > 0; k++) { hp -= Math.round(per); if (hp > 0 && !used && hp <= def.maxHP() / 2) { hp = Math.min(def.maxHP(), hp + heal); used = true; } }
        return hp <= 0 ? t : start - hp; });
      if (eff.some((v, i) => v !== rolls[i])) { effRolls = eff; effTag = ` [${def.item} heals between hits: ${eff.filter(v => v >= start).length}/16 kill]`; }
    } }
  if (effTag) opts = Object.assign({}, opts, {_mbTag: (opts._mbTag || '') + effTag});
  const fixed = FIXED_DAMAGE[toID(move.name)], mbTag = opts._mbTag || ''; let descV, koV;
  if (fixed) {
    const immune = !opts.aiView && def.types.some(t => gen.types.get(toID(move.type)).effectiveness[t] === 0);   // AI view ignores immunity
    const v = immune ? 0 : fixed(att, def);
    rolls.splice(0, rolls.length, ...Array(16).fill(v));
  }
  return {
    result: r, move: r.move, rolls, min: rolls[0], max: rolls[rolls.length - 1],
    minPct: 100 * rolls[0] / def.maxHP(), maxPct: 100 * rolls[rolls.length - 1] / def.maxHP(),
    defCurHP: defHP, defMaxHP: def.maxHP(), berryHeal,
    killsCur: (effRolls || rolls).filter(x => x >= defHP).length / rolls.length, effRolls,
    // the description and the KO text when read (the AI never does), same place in the object, same values
    get desc() { if (descV === undefined) descV = safe(() => r.desc(), '') + mbTag; return descV; }, set desc(v) { descV = v; },
    get ko() { if (koV === undefined) koV = fixed ? null : safe(() => r.kochance(), null); return koV; }, set ko(v) { koV = v; },
    hits: r.move.hits, fixedKind: fixed ? toID(move.name) : null,
  };
}
const RESIST_BERRIES = new Set(['occaberry', 'passhoberry', 'wacanberry', 'rindoberry', 'yacheberry', 'chopleberry', 'kebiaberry', 'shucaberry',
  'cobaberry', 'payapaberry', 'tangaberry', 'chartiberry', 'kasibberry', 'habanberry', 'colburberry', 'babiriberry', 'chilanberry', 'roseliberry']);
const halfHP = (att, def) => Math.max(1, Math.floor(def.curHP() / 2));
const FIXED_DAMAGE = {superfang: halfHP, naturesmadness: halfHP, ruination: halfHP,
  endeavor: (att, def) => Math.max(0, def.curHP() - att.curHP())};

function safe(f, d) { try { return f(); } catch (e) { return d; } }
// the calc's base power of a move (romBP's input): a calc Move per name once (its constructor is a large share of an AI damage view)
const BASEBP = new Map(); function baseBP(moveName) { if (typeof moveName !== 'string') return new calc.Move(gen, moveName).bp; let v = BASEBP.get(moveName); if (v === undefined) BASEBP.set(moveName, v = new calc.Move(gen, moveName).bp); return v; }

// Flatten calc damage into a sorted array of 16 total-damage rolls (multi-hit: sum of per-hit rolls with the
// same roll index, i.e. what the calc displays; Parental Bond style arrays handled).
function normRolls(dmg, move) {
  let arr;
  if (typeof dmg === 'number') arr = Array(16).fill(dmg);
  else if (Array.isArray(dmg[0])) arr = dmg[0].map((x, i) => dmg.reduce((s, h) => s + h[i], 0));
  else arr = dmg.slice();
  if (arr.length === 1) arr = Array(16).fill(arr[0]);
  // calc returns per-hit damage for multihit moves; UI multiplies by hits
  if (move && move.hits > 1 && !Array.isArray(dmg[0]) && typeof dmg !== 'number') arr = arr.map(x => x * move.hits);
  return arr.sort((a, b) => a - b);
}

// Speed = ROM GetBattlerTotalSpeedStat 0x0803d1e8 (expansion 1.3 order, integer truncation after EVERY step; R&B paralysis 1/4).
// The calc's getFinalSpeed chains the modifiers and rounds once (off by 1-2 with 2+ modifiers: Power Weight + Tailwind 229 -> 228 in game).
// Order: weather ability x2 (Swift Swim/Chlorophyll not with Utility Umbrella; not under Cloud Nine/Air Lock) -> Quick Feet x1.5 /
// Surge Surfer x2 / Slow Start /2 -> stage ratio -> item (Macho Brace/Power items/Iron Ball /2, Scarf x1.5, Quick Powder Ditto x2)
// -> Tailwind x2 -> Unburden x2 -> paralysis /4 (not Quick Feet). No badge boost (ShouldGetStatBadgeBoost returns 0).
const STAGE_RATIO = [[10, 40], [10, 35], [10, 30], [10, 25], [10, 20], [10, 15], [10, 10], [15, 10], [20, 10], [25, 10], [30, 10], [35, 10], [40, 10]];
const POWER_ITEMS = ['Macho Brace', 'Power Anklet', 'Power Band', 'Power Belt', 'Power Bracer', 'Power Lens', 'Power Weight'];
function speed(p, f = {}) {
  const field = makeField(f, sideOf(p));
  const side = field.attackerSide;
  const w = field.weather || '';
  const weatherOn = !p.hasAbility('Cloud Nine', 'Air Lock') && !f.weatherSuppressed;   // f.weatherSuppressed: a Cloud Nine/Air Lock mon on the field
  const umbrella = p.hasItem('Utility Umbrella');
  let s = p.rawStats.spe;
  if (weatherOn && w) {
    if ((p.hasAbility('Swift Swim') && !umbrella && w.includes('Rain')) || (p.hasAbility('Chlorophyll') && !umbrella && w.includes('Sun')) ||
      (p.hasAbility('Sand Rush') && w === 'Sand') || (p.hasAbility('Slush Rush') && w === 'Hail')) s *= 2;
  }
  if (p.hasAbility('Quick Feet') && p.status) s = Math.floor(s * 150 / 100);
  else if (p.hasAbility('Surge Surfer') && field.terrain === 'Electric') s *= 2;
  else if (p.hasAbility('Slow Start') && p.abilityOn) s = Math.floor(s / 2);
  const st = Math.max(-6, Math.min(6, p.boosts.spe || 0)) + 6;
  s = Math.floor(s * STAGE_RATIO[st][0] / STAGE_RATIO[st][1]);
  if (p.hasItem(...POWER_ITEMS) || p.hasItem('Iron Ball')) s = Math.floor(s / 2);
  else if (p.hasItem('Choice Scarf')) s = Math.floor(s * 150 / 100);
  else if (p.hasItem('Quick Powder') && p.named('Ditto')) s *= 2;
  if (side.isTailwind) s *= 2;
  if (p.hasAbility('Unburden') && p.abilityOn) s *= 2;
  if (p.hasStatus('par') && !p.hasAbility('Quick Feet')) s = Math.floor(s / 4);
  return Math.max(0, s);
}
// the calc's version (one rounding), kept for reference/diffing
function calcSpeed(p, f = {}) {
  const field = makeField(f, sideOf(p));
  return util.getFinalSpeed(gen, p, field, field.attackerSide);
}

// n-hit KO check using max or min rolls against current HP (no recovery/berries considered)
function nHKO(d, n, which = 'max') {
  const v = which === 'max' ? d.max : d.min;
  return v * n >= d.defCurHP;
}

// BUG-827: terrain seed on entry / terrain start (ROM TerrainSeedLoop = the sim's native seeds): the seed matching the terrain is eaten at once, +1 Def
// (Electric / Grassy) or +1 SpD (Misty / Psychic); the holder is itemless afterwards (Acrobatics x2, Unburden x2 Spe). null when nothing fires.
const TERRAIN_SEEDS = {'Electric Seed': ['Electric', 'def'], 'Grassy Seed': ['Grassy', 'def'], 'Misty Seed': ['Misty', 'spd'], 'Psychic Seed': ['Psychic', 'spd']};
function terrainSeed(item, terrain) { const s = TERRAIN_SEEDS[item]; return s && terrain && s[0] === terrain ? {stat: s[1], item} : null; }
module.exports = {terrainSeed, makeField, damage, speed, calcSpeed, normRolls, autoWeather, nHKO, sideOf, WEATHER_ABILITIES, TERRAIN_ABILITIES, util};
