// R&B mechanics layered on top of Showdown's gen8 engine (@pkmn/sim).
// Anything R&B changes that is NOT implemented here is listed in UNSUPPORTED and makes a run warn loudly.
'use strict';
const {Dex, Battle, Pokemon, Side} = require('@pkmn/sim');
const D = require('../lib/data');

let applied = false;
// per-action first nonzero damage per target (ROM gSpecialStatuses[target].dmg; reset per action = per active move object)
function rnbBid(p) { return (p.side.n === 0 ? 0 : 1) + 2 * p.position; }
function rnbRecHit(move, t, d) { const m = move.__rnbHits = move.__rnbHits || {}; const k = rnbBid(t); if (!m[k]) m[k] = d; }
// R2 S73 (fresh3 rnd_30416: Noivern@Life Orb Super Fang took no recoil; 1.3 BattleScript_EffectSuperFang / EffectOHKO have no
// `adjustdamage`, which is where gSpecialStatuses[atk].damagedMons is set -> no Life Orb recoil, no Shell Bell)
const RNB_NO_ADJUSTDMG = new Set(['superfang', 'naturesmadness', 'ruination', 'guardianofalola', 'guillotine', 'horndrill', 'fissure', 'sheercold']);
const RNB_MOXIE = ['moxie', 'chillingneigh', 'grimneigh', 'asoneglastrier', 'asonespectrier', 'beastboost'];
function toIDl(x) { return String(x && x.name || x || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
function rnbIntimDefer(pokemon) {   // R6 S218
  if (process.env.RNB_INTIM_DEFER_OFF || !pokemon.battle || pokemon.battle.gameType !== 'doubles') return false;
  const fs = pokemon.side.foe, own = fs === pokemon.battle.p2 && pokemon.battle.__rnbSlotOwnerIsT1;   // BUG-850: two-trainer double: a slot refills only from its own trainer's bench
  return fs.active.some((p, i) => p && (p.fainted || p.hp <= 0) && fs.pokemon.some(q => !q.isActive && q.hp > 0 && !q.fainted && (!own || own(q) === (i === 0))));
}
function apply() {
  if (applied) return;
  applied = true;
  const dex = Dex.mod('gen8');
  const data = dex.data;
  // ---- base stats: use the R&B calc's (2026-10-07, R121 Walter: Showdown had vanilla Azumarill/Diggersby/Kleavor) ----
  for (const sp of D.gen.species) {
    const id = D.toID(sp.name), s = data.Species[id];
    if (!s) continue;
    const a = sp.baseStats, b = s.baseStats;
    if (['hp', 'atk', 'def', 'spa', 'spd', 'spe'].some(k => a[k] !== b[k])) data.Species[id] = Object.assign({}, s, {baseStats: Object.assign({}, a)});
    // ROM-DIFF C14 (2026-10-18, w4 D023_weight_*): battle weight from the ROM (data.js copies rom_species.tsv weight_hg onto the calc species;
    // Kecleon 0.8 kg, Melmetal 80 kg...). Showdown's getWeight reads species.weighthg.
    if (D.ROM_SPECIES[id] && sp.weightkg !== undefined && Math.round(sp.weightkg * 10) !== data.Species[id].weighthg && !process.env.RNB_WEIGHT_SHOWDOWN)
      data.Species[id] = Object.assign({}, data.Species[id], {weightkg: sp.weightkg, weighthg: Math.round(sp.weightkg * 10)});
  }
  // ---- move stat changes (docs/sheets/Move_Changes.tsv) ----
  for (const [id, ch] of Object.entries(D.MOVE_CHANGES.stats)) {
    const m = data.Moves[id];
    if (!m) continue;
    const n = Object.assign({}, m);
    if (ch.bp) n.basePower = +ch.bp;
    if (ch.bp && (id === 'frustration' || id === 'return')) n.basePowerCallback = function () { return 102; };   // R&B: fixed 102 BP (Showdown used happiness -> ~1 BP; fixed 2026-10-08, Mt Pyre gauntlet)
    if (ch.pp) n.pp = +ch.pp;
    if (ch.acc) n.accuracy = parseInt(ch.acc); // R&B "100%" still rolls vs evasion/accuracy drops (Bright Powder, Night Daze); only Showdown `true` skips that
    if (ch.type) n.type = ch.type;
    if (ch.chance) {
      const c = parseInt(ch.chance);
      if (n.secondary) n.secondary = Object.assign({}, n.secondary, {chance: c});
      if (n.secondaries) n.secondaries = n.secondaries.map(s => Object.assign({}, s, {chance: c}));
    }
    data.Moves[id] = n;
  }
  // ---- ROM move table (2026-10-10): accuracy / PP / priority / effect chance the sheet doesn't list (Blast Burn, Rock Tomb, Mud Shot
  // 100% acc, Razor Shell 30%, Psychic Fangs / Mat Block 15 PP, Defend Order = +4 priority Protect). Values from D.moveInfo (ROM). ----
  for (const id of Object.keys(D.ROM_MOVES)) {
    const m = data.Moves[id], info = D.moveInfo(id);
    if (!m || !info) continue;
    const n = Object.assign({}, m); let ch = false;
    const acc = info.accuracy === true ? (m.accuracy === true ? true : 100) : info.accuracy;
    if (acc !== m.accuracy) { n.accuracy = acc; ch = true; }
    if (info.pp !== m.pp) { n.pp = info.pp; ch = true; }
    if (info.priority !== (m.priority || 0)) { n.priority = info.priority; ch = true; }
    const c = info.secondary ? info.secondary.chance : null;
    if (c && n.secondary && n.secondary.chance !== c) { n.secondary = Object.assign({}, n.secondary, {chance: c}); ch = true; }
    if (ch) data.Moves[id] = n;
  }
  // ROM-DIFF C27 (2026-10-18, w4 dbl_21 Rhyperior Avalanche hit both of our mons; static rom_moves.tsv target): take the ROM target where
  // its spread-ness differs from Showdown (D.romSpreadTarget): Avalanche / Ominous Wind both foes, Photon Geyser foes + ally, Heal Block /
  // Core Enforcer single target ('normal').
  for (const id of Object.keys(D.ROM_MOVES)) {
    const m = data.Moves[id]; if (!m) continue;
    const t = D.romSpreadTarget(m, D.ROM_MOVES[id]);
    if (t !== null) data.Moves[id] = Object.assign({}, m, {target: t || 'normal'});
  }
  // ROM-DIFF C17 (2026-10-18, w4 X_defiant_* / X_competitive_growl, 4 more in random suites): Defiant / Competitive on the PLAYER's side
  // never trigger (ROM bug; Crunch/Intimidate/Growl/Icy Wind drops: only the drop). AI-side ones work. RNB_DEFIANT_PLAYER=1 = Showdown.
  for (const id of ['defiant', 'competitive']) {
    const a = data.Abilities[id]; if (!a || process.env.RNB_DEFIANT_PLAYER) continue;
    const f0 = a.onAfterEachBoost;
    data.Abilities[id] = Object.assign({}, a, {onAfterEachBoost(boost, target, source, effect) {
      if (target && target.side && target.side.id === 'p1') return;
      return f0.call(this, boost, target, source, effect);
    }});
  }
  // ROM-DIFF C12 (2026-10-18, w4 A006_sheerforce_noflag_moves, rnd_8): Sheer Force eligibility = the ROM's FLAG_SHEER_FORCE_BOOST (rom_moves.tsv
  // flags 'sheerforce'; Rapid Spin / Zing Zap / Aura Wheel / Fiery Wrath are not boosted, data.js already does this for the calc) and the
  // boost is UQ4.12 0x14cc = 5324/4096 (CalcMoveBasePowerAfterModifiers; Showdown 5325). RNB_SHEERFORCE_SHOWDOWN=1 = old.
  if (data.Abilities.sheerforce && !process.env.RNB_SHEERFORCE_SHOWDOWN) {
    const a = data.Abilities.sheerforce;
    data.Abilities.sheerforce = Object.assign({}, a, {
      onModifyMove(move, pokemon) {
        const rm = D.ROM_MOVES[move.id];
        if (rm && !rm.flags.has('sheerforce')) return;
        return a.onModifyMove.call(this, move, pokemon);
      },
      onBasePower(basePower, pokemon, target, move) {
        if (move.hasSheerForce || move.hasSheerForceBoost) return this.chainModify([5324, 4096]);
      }});
  }
  // ROM-DIFF (2026-10-18, rs2 rnd_967 Revenge into Fluffy Bewear 58 vs 57): Fluffy / Ice Scales / Punk Rock(def) are applied at the BP / stat
  // stage in the ROM (1.3 CalcMoveBasePowerAfterModifiers: Fluffy contact 0.5, Fire 2.0; CalcAttackStat: Ice Scales halves a special
  // attacker's stat; CalcDefenseStat: Punk Rock 2x vs sound), Showdown in the final damage chain. RNB_DEFABIL_SHOWDOWN=1 = old.
  if (!process.env.RNB_DEFABIL_SHOWDOWN) {
    if (data.Abilities.fluffy) { const a = Object.assign({}, data.Abilities.fluffy); delete a.onSourceModifyDamage;
      a.onSourceBasePowerPriority = 18;
      a.onSourceBasePower = function (bp, attacker, defender, move) { let m = 1; if (this.checkMoveMakesContact(move, attacker, defender)) m *= 0.5; if (move.type === 'Fire') m *= 2; if (m !== 1) return this.chainModify(m); };   // Protective Pads -> no contact (coverage I016)
      data.Abilities.fluffy = a; }
    // Heatproof / Water Bubble: ROM BP stage (target Fire 0.5; Water Bubble user's Water 2.0) vs Showdown attack-stat modifiers
    if (data.Abilities.heatproof) { const a = Object.assign({}, data.Abilities.heatproof); delete a.onSourceModifyAtk; delete a.onSourceModifySpA;
      a.onSourceBasePowerPriority = 18;
      a.onSourceBasePower = function (bp, attacker, defender, move) { if (move.type === 'Fire') return this.chainModify(0.5); };
      data.Abilities.heatproof = a; }
    if (data.Abilities.waterbubble) { const a = Object.assign({}, data.Abilities.waterbubble);
      for (const k of ['onModifyAtk', 'onModifySpA', 'onSourceModifyAtk', 'onSourceModifySpA', 'onModifyAtkPriority', 'onModifySpAPriority', 'onSourceModifyAtkPriority', 'onSourceModifySpAPriority']) delete a[k];
      a.onBasePowerPriority = 21; a.onBasePower = function (bp, attacker, defender, move) { if (move.type === 'Water') return this.chainModify(2); };
      a.onSourceBasePowerPriority = 18; a.onSourceBasePower = function (bp, attacker, defender, move) { if (move.type === 'Fire') return this.chainModify(0.5); };
      data.Abilities.waterbubble = a; }
    if (data.Abilities.icescales) { const a = Object.assign({}, data.Abilities.icescales); delete a.onSourceModifyDamage;
      a.onSourceModifySpAPriority = 5;
      a.onSourceModifySpA = function (spa, attacker, defender, move) { if (move.category === 'Special') return this.chainModify(0.5); };
      data.Abilities.icescales = a; }
    if (data.Abilities.punkrock) { const a = Object.assign({}, data.Abilities.punkrock); delete a.onSourceModifyDamage;
      a.onModifyDef = a.onModifySpD = function (def, target, source, move) { if (move && move.flags['sound']) return this.chainModify(2); };
      data.Abilities.punkrock = a; }
  }
  // ROM-DIFF (2026-10-18, rs2 rnd_447 Silvally-Electric without a memory: ROM keeps the form's Electric typing, EQ 2x, Multi-Attack Normal
  // no STAB): Silvally / Arceus forms are separate ROM species; RKS System / Multitype never retype from the held item. Showdown's species
  // conditions recompute the type from the memory/plate (none -> Normal). RNB_RKS_SHOWDOWN=1 = old.
  if (!process.env.RNB_RKS_SHOWDOWN) for (const id of ['silvally', 'arceus']) if (data.Conditions[id]) data.Conditions[id] = Object.assign({}, data.Conditions[id], {onType(types) { return types; }});
  // ROM-DIFF C24 (2026-10-18, w4 X_castform_hail, rnd_190): Forecast never changes gBattleMons species in the ROM (Castform stays SPECIES_CASTFORM);
  // only its type changes (1.3 CastformDataTypeChange: Fire / Water / Ice / Normal). Formes share base stats, so this is the type-only form.
  if (!process.env.RNB_FORECAST_SHOWDOWN && data.Abilities.forecast) data.Abilities.forecast = Object.assign({}, data.Abilities.forecast, {onWeatherChange(pokemon) {
    if (pokemon.baseSpecies.baseSpecies !== 'Castform' || pokemon.transformed || !pokemon.isActive) return;
    const w = pokemon.effectiveWeather();
    const type = ['sunnyday', 'desolateland'].includes(w) ? 'Fire' : ['raindance', 'primordialsea'].includes(w) ? 'Water' : ['hail', 'snowscape'].includes(w) ? 'Ice' : 'Normal';
    if (pokemon.getTypes().join() !== type) { pokemon.setType(type); this.add('-start', pokemon, 'typechange', type, '[from] ability: Forecast'); }
  }});
  // ROM-DIFF C21 (2026-10-18, w4 X_jaboca_ko): Jaboca / Rowap Berry do not fire when the hit KOs the holder (ROM; docs/bug_list.md).
  for (const id of ['jabocaberry', 'rowapberry']) {
    const it = data.Items[id]; if (!it || process.env.RNB_JABOCA_SHOWDOWN) continue;
    const f0 = it.onDamagingHit;
    // R2 S74 (fresh3 rnd_30469: Ludicolo's Jaboca fired against Unnerve Corviknight; 1.3 ITEMEFFECT_TARGET Jaboca/Rowap have no Unnerve
    // check, unlike HasEnoughHpToEatBerry / UnnerveOn berries): eaten with force; damage max(1, maxHP/8).
    const cat = id === 'jabocaberry' ? 'Physical' : 'Special';
    data.Items[id] = Object.assign({}, it, {onDamagingHit(damage, target, source, move) { if (!target.hp) return;
      if (process.env.RNB_JABOCA_UNNERVE_SHOWDOWN) return f0.call(this, damage, target, source, move);
      // (rs rnd_1885: Explosion user at 0 HP still makes Jaboca get eaten; no damage then)
      if (move.category === cat && source.isActive && !source.hasAbility('magicguard') && target.eatItem(true)) {
        if (source.hp) this.damage(Math.max(1, Math.floor(source.baseMaxhp / (target.hasAbility('ripen') ? 4 : 8))), source, target);
        // R2 S97 GAME FREEZE (fix/scen/r2frz2/r2frz3.json, fresh2 dbl_20249): the berry "hurts" a PLAYER attacker already at 0 HP from its
        // own Explosion / Self-Destruct / Misty Explosion -> the ROM soft-locks (singles and doubles; an AI exploder is fine: rnd_1885)
        else if (source.side === this.p1 && !process.env.RNB_FREEZE_OFF && !this.__rnbFreeze) {
          this.__rnbFreeze = 'T' + this.turn + ' ' + it.name + ' hurt the player\'s self-KO\'d ' + source.name + ' (' + move.name + ') -> R&B soft-lock'; this.hint('ROM FREEZE: ' + this.__rnbFreeze, true); }
      }
    }});
  }
  // R2 S79 (fix/scen/r2wrap.json: forced wrapTurns 4 -> 3 damage ticks, 5 -> 4, Grip Claw -> 6; fresh3 rnd_30890): 1.3 SetMoveEffect
  // MOVE_EFFECT_WRAP wrapTurns = (Random()&1)+4 (Grip Claw 7), EOT `if (--wrapTurns) damage else free` -> Showdown duration = wrapTurns
  // (Showdown random(5,7) / 8 gives one tick more). RNB_WRAP_SHOWDOWN=1 = old.
  if (data.Conditions.partiallytrapped && !process.env.RNB_WRAP_SHOWDOWN) data.Conditions.partiallytrapped = Object.assign({}, data.Conditions.partiallytrapped, {
    durationCallback(target, source) { if (source && source.hasItem('gripclaw')) return 7; return this.random(4, 6); }});
  // R2 S86 (fresh3 dbl_30125: Howl raised the ally's Atk although the ally was behind a Substitute; rom_moves.tsv: EFFECT_HOWL_RNB, target
  // 0x10 = user): R&B's Howl targets the user and then raises the partner too, not a spread 'allies' move -> no Substitute check on the ally.
  if (data.Moves.howl && !process.env.RNB_HOWL_SHOWDOWN) data.Moves.howl = Object.assign({}, data.Moves.howl, {target: 'self', boosts: undefined,
    onHit(pokemon, source, move) {
      const r = this.boost({atk: 1}, pokemon, pokemon, move);
      for (const ally of pokemon.alliesAndSelf()) if (ally !== pokemon && !ally.fainted && ally.hp) this.boost({atk: 1}, ally, pokemon, move);
      return r;
    }});
  if (data.Moves.relicsong && !process.env.RNB_RELIC_SHOWDOWN) { const rs = data.Moves.relicsong, f = rs.onAfterMoveSecondarySelf;
    data.Moves.relicsong = Object.assign({}, rs, {onAfterMoveSecondarySelf(pokemon, target, move) { if (move && move.__rnbRelicN) return; return f.call(this, pokemon, target, move); }}); }
  // R2 S90 (rs rnd_1350: Download's battle-start boost did not make Burning Jealousy burn on turn 1; = Lash Out S61): a stat raised THIS turn.
  if (data.Moves.burningjealousy && !process.env.RNB_LASHOUT_SHOWDOWN) { const bj = data.Moves.burningjealousy;
    data.Moves.burningjealousy = Object.assign({}, bj, {secondary: Object.assign({}, bj.secondary, {onHit(target, source, move) {
      if (target && target.__rnbRaisedTurn === this.turn && this.turn > 0) target.trySetStatus('brn', source, move); }})}); }
  // R2 S93 (fix/scen/r2db.json, rs rnd_1793): Destiny Bond does not take the attacker when the KO comes on hit 2+ of a multi-hit move
  // (KO on hit 1 / single-hit: works). The ROM re-runs the move script per hit (MOVEEND_MULTIHIT_MOVE: MoveValuesCleanUp clears
  // HITMARKER_DESTINYBOND) and the later hits never set it again. RNB_DB_MULTIHIT_SHOWDOWN=1 = old.
  if (data.Moves.destinybond && data.Moves.destinybond.condition && !process.env.RNB_DB_MULTIHIT_SHOWDOWN) {
    const db = data.Moves.destinybond, c = Object.assign({}, db.condition), of0 = c.onFaint;
    c.onFaint = function (target, source, effect) { if (effect && effect.effectType === 'Move' && (effect.hit || 1) > 1) return;
      // R2 S118 (fix/scen/r2polt.json polt_db): Poltergeist's script skips accuracycheck -> JumpIfMoveFailed -> TrySetDestinyBondToHappen
      if (effect && effect.id === 'poltergeist' && !process.env.RNB_POLTERGEIST_ACC) return;
      return of0.call(this, target, source, effect); };
    data.Moves.destinybond = Object.assign({}, db, {condition: c});
  }
  // R5 (fresh13 rnd_140851): tag Stench's flinch secondary: its ROM roll is the ability site (ABILITY_STENCH Random()%10, harness class
  // ab_stench / key abproc), not seteffectwithchance (key sec). Harness classification only; behaviour unchanged.
  if (data.Abilities.stench && data.Abilities.stench.onModifyMove) { const st = data.Abilities.stench, f = st.onModifyMove;
    data.Abilities.stench = Object.assign({}, st, {onModifyMove(move, ...a) { const n0 = move.secondaries ? move.secondaries.length : 0; const r = f.call(this, move, ...a);
      if (move.secondaries && move.secondaries.length > n0) move.secondaries[move.secondaries.length - 1] = Object.assign({}, move.secondaries[move.secondaries.length - 1], {__rnbStench: true}); return r; }}); }
  // tag the flinch secondary King's Rock / Razor Fang add (harness RNG classification; behaviour unchanged)
  for (const id of ['kingsrock', 'razorfang']) { const it = data.Items[id]; if (!it || !it.onModifyMove) continue; const f = it.onModifyMove;
    data.Items[id] = Object.assign({}, it, {onModifyMove(move, ...a) { const n0 = move.secondaries ? move.secondaries.length : 0; const r = f.call(this, move, ...a);
      if (move.secondaries && move.secondaries.length > n0) move.secondaries[move.secondaries.length - 1] = Object.assign({}, move.secondaries[move.secondaries.length - 1], {__rnbKR: true}); return r; }}); }
  if (data.Abilities.neutralizinggas && data.Abilities.neutralizinggas.onEnd && !process.env.RNB_NGAS_OBS_OFF) { const ng = data.Abilities.neutralizinggas, f = ng.onEnd;
    data.Abilities.neutralizinggas = Object.assign({}, ng, {onEnd(source, ...a) { const r = f.call(this, source, ...a);
      if (source && source.__rnbNGasLeaving) { source.__rnbNGasLeaving = false; source.ability = ''; this.hint('', true); } return r; }}); }
  // R2 S98 (rd dbl_3: Rhydon's Stealth Rock aimed at Buizel was NOT reflected by its partner Hatterene's Magic Bounce): the ROM's
  // attackcanceler bounce check reads gBattlerTarget's ability only; Showdown reflects a side move for any Magic Bounce on that side.
  if (data.Abilities.magicbounce && data.Abilities.magicbounce.onAllyTryHitSide && !process.env.RNB_MBOUNCE_SIDE_SHOWDOWN) { const mb = data.Abilities.magicbounce, f = mb.onAllyTryHitSide;
    data.Abilities.magicbounce = Object.assign({}, mb, {onAllyTryHitSide(target, source, move) {
      const act = this.__rnbAction, ab = act && act.pokemon ? sbSlot(act.pokemon) : null, st = this.__rnbSideTgt && ab !== null ? this.__rnbSideTgt[ab] : undefined;
      let chosen = st !== undefined ? (this.sides[st & 1] && this.sides[st & 1].active[st >> 1]) : null;   // harness/stepper-provided gBattlerTarget; unknown -> Showdown rule
      // S146 (fresh6 dbl_60280): the PLAYER's side move has no target menu: exp130 GetMoveTarget -> the foe's left battler (right if absent)
      if (!chosen && !process.env.RNB_MBOUNCE_PDEFAULT_OFF && act && act.pokemon && act.pokemon.side.n === 0) { const f = act.pokemon.side.foe.active;
        chosen = f[0] && f[0].hp && !f[0].fainted ? f[0] : (f[1] && f[1].hp ? f[1] : null); }
      if (this.gameType === 'doubles' && chosen && chosen.side === this.effectState.target.side && chosen !== this.effectState.target) return;
      return f.call(this, target, source, move); }}); }
  // R3 S147 (fresh7 rnd_70143, fresh8 rnd_80214/dbl_80094: Toxic/Sing/GrassWhistle into a PROTECTING Magic Bounce Hatterene was reflected):
  // exp130 Cmd_attackcanceler checks bounceMove (Magic Coat) and ABILITY_MAGIC_BOUNCE BEFORE IsBattlerProtected; Showdown runs Protect (3) before
  // Magic Bounce (1) / Magic Coat (2). Raise both above every protect-like onTryHit.
  if (!process.env.RNB_MBOUNCE_PROTECT_SHOWDOWN) {
    if (data.Abilities.magicbounce) data.Abilities.magicbounce = Object.assign({}, data.Abilities.magicbounce, {onTryHitPriority: 5});
    if (data.Moves.magiccoat && data.Moves.magiccoat.condition) data.Moves.magiccoat = Object.assign({}, data.Moves.magiccoat, {condition: Object.assign({}, data.Moves.magiccoat.condition, {onTryHitPriority: 5})});
  }
  // R3 S150 (fresh7 rnd_70947: Psychic into Garchomp's Substitute did NOT pop its Air Balloon): exp130 ItemBattleEffects ITEMEFFECT_TARGET
  // HOLD_EFFECT_AIR_BALLOON needs TARGET_TURN_DAMAGED (physicalDmg/specialDmg, written only by the non-Substitute branch of Cmd_datahpupdate).
  if (!process.env.RNB_BALLOON_SUB_SHOWDOWN && data.Items.airballoon && data.Items.airballoon.onAfterSubDamage) {
    const ab = Object.assign({}, data.Items.airballoon); delete ab.onAfterSubDamage; data.Items.airballoon = ab; }
  // R3 S152 (fresh7 dbl_70143: Vikavolt used Roost, then was Soaked the same turn; ROM's Bug Buzz kept Bug STAB next turn): exp130 Cmd_setroost
  // (only after a successful tryhealhalfhealth) saves type1/type2 into roostTypes and ENDTURN_ROOST writes them back -> a type change made later in
  // the Roost turn (Soak, Conversion, Reflect Type, Color Change...) is undone at end of turn (type3 untouched).
  if (!process.env.RNB_ROOST_TYPES_SHOWDOWN && data.Moves.roost && data.Moves.roost.condition) { const rc = Object.assign({}, data.Moves.roost.condition), st0 = rc.onStart;
    rc.onStart = function (target, ...a) { const r = st0 ? st0.call(this, target, ...a) : undefined; if (r !== false) this.effectState.rnbTypes = target.types.slice(); return r; };
    const en0 = rc.onEnd; rc.onEnd = function (pokemon, ...a) { if (en0) en0.call(this, pokemon, ...a); const t = this.effectState.rnbTypes;   // (duration 1: ends in the residual phase, order 25)
     
      if (t && pokemon.types.join('/') !== t.join('/')) pokemon.types = t.slice(); };
    data.Moves.roost = Object.assign({}, data.Moves.roost, {condition: rc}); }
  // R3 S153 (fresh7 dbl_70165: Whimsicott's Nature Power aimed at Charizard (b3) -> its Tri Attack hit Coalossal (b1)): exp130 Cmd_callterrainattack
  // gBattlerTarget = GetMoveTarget(called move, NO_TARGET_OVERRIDE) -> MOVE_TARGET_SELECTED -> SetRandomTarget (doubles: Random()&1 foe position,
  // dead -> partner; harness class random_target, rtarget). Showdown keeps the chosen target.
  if (!process.env.RNB_NP_TARGET_SHOWDOWN && data.Moves.naturepower && data.Moves.naturepower.onTryHit) { const np = data.Moves.naturepower, f = np.onTryHit;
    data.Moves.naturepower = Object.assign({}, np, {onTryHit(target, pokemon, ...a) {
      if (this.gameType === 'doubles') { const rt = pokemon.side.randomFoe(); if (rt) target = rt; }
      return f.call(this, target, pokemon, ...a); }}); }
  // R3 S155 (fresh8 rnd_80481: Tapu Fini's Nature's Madness into Rough Skin Carvanha -> 31 Rough Skin damage): move flags from the ROM table
  // (docs/rom_re/tables/rom_moves.tsv = gBattleMoves 0x083b0c5c): Nature's Madness MAKES CONTACT; Spider Web / Reflect Type / Electrify are not
  // Protect-affected; Quash is Magic-Coat-affected, Trick-or-Treat / Forest's Curse are not; Reflect Type is Snatch-affected; Clangorous Soul is
  // not a dance; Soft-Boiled/Grudge/Snatch mirrorable, Heart Swap/Captivate/Electrify not. (slicing: no Sharpness in R&B, left alone.)
  if (!process.env.RNB_ROMFLAGS_SHOWDOWN && D.ROM_MOVES) { const FM = {contact: 'contact', protect: 'protect', magiccoat: 'reflectable', snatch: 'snatch', mirror: 'mirror', dance: 'dance'};
    for (const id of Object.keys(D.ROM_MOVES)) { const r = D.ROM_MOVES[id], m = data.Moves[id]; if (!m || !r.flags) continue; let fl = null;
      for (const [rf, sf] of Object.entries(FM)) { const a = r.flags.has(rf), b = !!(m.flags && m.flags[sf]); if (a === b) continue; fl = fl || Object.assign({}, m.flags); if (a) fl[sf] = 1; else delete fl[sf]; }
      if (fl) data.Moves[id] = Object.assign({}, m, {flags: fl}); } }
  // R3 S157 (fresh8 dbl_80035; probes fix/scen/r3sdust*.json): R&B Shield Dust does not stop the secondary effect of a move WITHOUT
  // FLAG_SHEER_FORCE_BOOST in the ROM table (only Zing Zap and Fiery Wrath: both flinched a Shield Dust Dustox/Frosmoth with the roll forced;
  // Iron Head / Bite / Air Slash / 22 other flinch moves and Crunch / Psychic / Thunderbolt / Nuzzle drops & statuses were blocked).
  if (!process.env.RNB_SHIELDDUST_SHOWDOWN && data.Abilities.shielddust && D.ROM_MOVES) { const sd = data.Abilities.shielddust, f = sd.onModifySecondaries;
    data.Abilities.shielddust = Object.assign({}, sd, {onModifySecondaries(secondaries, target, source, move) {
      const rm = move && D.ROM_MOVES[move.id]; if (rm && rm.flags && !rm.flags.has('sheerforce')) return secondaries;
      return f.call(this, secondaries, target, source, move); }}); }
  // R3 S163 (fresh8 dbl_80292, open item X012): Gen-7 Symbiosis for a consumed GEM (attacker) or damage-reducing berry (target) passes the item at
  // MOVEEND_SYMBIOSIS, i.e. after the damage and after MOVEEND_LIFEORB_SHELLBELL (exp130 B_SYMBIOSIS_GEMS: TrySymbiosis skips gemBoost/berryReduced;
  // ROM: Gothitelle's Psychic Gem -> Florges' Life Orb arrived after the hit, no Life Orb boost or recoil). Showdown passes it at once.
  if (!process.env.RNB_SYMB_GEM_SHOWDOWN && data.Abilities.symbiosis) { const sy = data.Abilities.symbiosis, f = sy.onAllyAfterUseItem;
    data.Abilities.symbiosis = Object.assign({}, sy, {onAllyAfterUseItem(item, pokemon, ...a) {
      if (this.activeMove && item && (item.isGem || (item.isBerry && item.onSourceModifyDamage))) { (this.__rnbSymbPend = this.__rnbSymbPend || []).push([this.effectState.target, pokemon]); return; }
      const had = pokemon.item; const r = f.call(this, item, pokemon, ...a);
      // R5 S202 (fresh13 dbl_140050: Dual Wingbeat hit 1 broke Beautifly's Focus Sash, Oranguru's Symbiosis passed its Starf -> hit 2 was dealt BY
      // Beautifly to itself): CODE PATH battle_script_commands.c TrySymbiosis l.7462 (called from Cmd_removeitem) sets gBattlerAttacker = the
      // receiver before BattleScript_SymbiosisActivates; the multi-hit loop then continues with that attacker (same mechanism as S132)
      const m = this.activeMove;
      if (!process.env.RNB_SYMB_ATK_SHOWDOWN && m && !had && pokemon.item && m.multihit && !m.lastHit && this.activePokemon && this.activePokemon !== pokemon && pokemon.hp) {
        m.__rnbWS = rnbBid(pokemon); m.__rnbWSNoLO = true; }
      return r; }}); }
  // R3 S164 (catalogue D014, cov_a_dmg2 D014_gem_confusion_selfhit): exp130 SetTypeBeforeUsingMove sets gemBoost for the CHOSEN move before the
  // confusion check; the confusion self-hit script's adjustdamage then runs BattleScript_GemActivates -> the gem is consumed by the self-hit
  // (damage unchanged in the ROM trace: 235 -> 204 both sides) and the next Body Slam is unboosted.
  if (!process.env.RNB_GEM_CONF_SHOWDOWN && data.Conditions.confusion && data.Conditions.confusion.onBeforeMove) { const cf = Object.assign({}, data.Conditions.confusion), ob = cf.onBeforeMove;
    cf.onBeforeMove = function (pokemon, target, move, ...a) { const r = ob.call(this, pokemon, target, move, ...a);
      if (r === false && move && move.category !== 'Status' && pokemon.item) { const it = pokemon.getItem();
        if (it && it.isGem && it.name.replace(/ Gem$/, '') === move.type) pokemon.useItem(); }
      return r; };
    data.Conditions.confusion = cf; }
  // R7 S265 (all30 rnd_300447, fix/scen/r7fling.json): an item-less Fling fails BEFORE the confusion check in the ROM: the counter does not
  // tick and there is no self-hit (both sides, conf 2/3, forced self-hit). RNB_FLING_CONF_SHOWDOWN=1 = old.
  if (!process.env.RNB_FLING_CONF_SHOWDOWN && data.Conditions.confusion && data.Conditions.confusion.onBeforeMove) { const cf = Object.assign({}, data.Conditions.confusion), ob = cf.onBeforeMove;
    cf.onBeforeMove = function (pokemon, target, move, ...a) { if (move && move.id === 'fling' && !pokemon.item) return;
      // R7 S300 (dev31 rnd_310221): an Instructed re-use skips the confusion check (counter not decremented)
      if (!process.env.RNB_INSTRUCT_CONF_SHOWDOWN && this.__rnbAction && this.__rnbAction.__rnbInstructed && this.__rnbAction.pokemon === pokemon) return;
      return ob.call(this, pokemon, target, move, ...a); };
    data.Conditions.confusion = cf; }
  if (data.Moves.instruct && data.Moves.instruct.onHit) { const ins = data.Moves.instruct, oh = ins.onHit;
    data.Moves.instruct = Object.assign({}, ins, {onHit(target, source, ...a) { const r = oh.call(this, target, source, ...a);
      const q = this.queue.list.find(x => x && x.choice === 'move' && x.pokemon === target); if (q && r !== false) q.__rnbInstructed = true; return r; }}); }
  // R7 S287 (fresh19 rnd_190616, sweep swm_420077/401067, fix/scen/r7tspray.json): a FROZEN Throat Spray holder whose chosen move is a sound
  // move still triggers Throat Spray (+1 SpA, item used) at its cancelled move's move end; sleep / flinch / full paralysis / confusion: no.
  // RNB_TSPRAY_FRZ_SHOWDOWN=1 = old.
  // Protect streak: ROM sProtectSuccessRates 0x083af410 = {0xffff, 0x7fff, 0x3fff, 0x1fff} (Cmd_setprotectlike 0x08066528): the 2nd in a row works
  // 1 in 2, the 3rd 1 in 4, the 4th 1 in 8 (the halfword after the table, 0x00ff, makes the 5th 1 in 256); Showdown has 1/3, 1/9, 1/27.
  // The engine has the same numbers (engine/src/effects.cpp stallStart / stallRestart). RNB_STALL_SHOWDOWN=1 = old.
  if (!process.env.RNB_STALL_SHOWDOWN && data.Conditions.stall) data.Conditions.stall = Object.assign({}, data.Conditions.stall, {counterMax: 256,
    onStart() { this.effectState.counter = 2; },
    onRestart() { const c = this.effectState.counter; this.effectState.counter = c < 8 ? c * 2 : 256; this.effectState.duration = 2; }});
  if (data.Conditions.frz && data.Conditions.frz.onBeforeMove) { const fz = Object.assign({}, data.Conditions.frz), obf = fz.onBeforeMove;
    fz.onBeforeMove = function (pokemon, target, move, ...a) {
      // BUG-778: a freeze FORCED by RNB_FORCE frz:... holds through the frozen mon's next action (no 20% thaw roll; a defrost move still thaws), so the IF FROZEN branch is reached
      if (pokemon.__rnbHoldFrz && pokemon.status === 'frz' && !(move && move.flags && move.flags.defrost)) { pokemon.__rnbHoldFrz = false; this.add('cant', pokemon, 'frz'); this.add('-message', '[forced frz: ' + pokemon.name + ' stays frozen this action, no thaw roll (RNB_FORCE)]'); return false; }
      const r = obf.call(this, pokemon, target, move, ...a);
      if (process.env.RNB_TSPRAY_FRZ_SHOWDOWN) return r;
      if (r === false && move && move.flags && move.flags['sound'] && pokemon.status === 'frz' && pokemon.hasItem('throatspray')) pokemon.useItem();
      return r; };
    data.Conditions.frz = fz; }
  // (R7 S265b, fix/scen/r7flslp.json: also before the sleep check: a sleeping item-less Fling user 'uses' Fling every turn and never wakes)
  if (!process.env.RNB_FLING_CONF_SHOWDOWN && data.Conditions.slp && data.Conditions.slp.onBeforeMove) { const sl = Object.assign({}, data.Conditions.slp), ob2 = sl.onBeforeMove;
    sl.onBeforeMove = function (pokemon, target, move, ...a) { if (move && move.id === 'fling' && !pokemon.item) return; return ob2.call(this, pokemon, target, move, ...a); };
    data.Conditions.slp = sl; }
  // R3 S167 (catalogue A046, cov_b_battlebond): VARIOUS_TRY_ACTIVATE_BATTLE_BOND needs CalculateEnemyPartyCount() > 1 = the AI TRAINER's party size
  // (gEnemyParty, both sides' Greninja) instead of "the foe has mons left": the AI's lone Greninja-Bond never transforms.
  if (!process.env.RNB_BATTLEBOND_SHOWDOWN && data.Abilities.battlebond && data.Abilities.battlebond.onSourceAfterFaint) { const bb = data.Abilities.battlebond, f = bb.onSourceAfterFaint;
    data.Abilities.battlebond = Object.assign({}, bb, {onSourceAfterFaint(length, target, source, effect) {
      const ai = this.sides[1]; if (!ai || ai.pokemon.length <= 1) return; return f.call(this, length, target, source, effect); }}); }
  // R3 S173 (fix/scen/r3misc.json r3m_ssap_ooze_eject): BattleScript_EffectStrengthSap heals through BattleScript_StrengthSapHp with no Liquid Ooze
  // check (exp130 battle_scripts_1.s l.1332): Strength Sap into Liquid Ooze heals the user (Showdown damages it)
  if (!process.env.RNB_SSAP_OOZE_SHOWDOWN && data.Abilities.liquidooze && data.Abilities.liquidooze.onSourceTryHeal) { const lo = data.Abilities.liquidooze, f = lo.onSourceTryHeal;
    data.Abilities.liquidooze = Object.assign({}, lo, {onSourceTryHeal(damage, target, source, effect) { if (effect && effect.id === 'strengthsap') return; return f.call(this, damage, target, source, effect); }}); }
  // R3 S174 (dev11 rnd_110047: U-turn KO'd the last foe, Porygon2 came in onto an empty field; ROM Download +1 Atk only AFTER Venusaur's entry,
  // computed on Venusaur): like S72 Intimidate, a Download holder entering with no foe alive is pending until the next switch-in pass
  if (!process.env.RNB_INTIM_PENDING_OFF && data.Abilities.download && data.Abilities.download.onStart) { const dl = data.Abilities.download, f = dl.onStart;
    data.Abilities.download = Object.assign({}, dl, {onStart(pokemon, ...a) { if (!pokemon.foes().length) { pokemon.__rnbDLPending = true; return; } return f.call(this, pokemon, ...a); }}); }
  // R3 S179 (dev11 dbl_110065: Neutralizing Gas Weezing KO'd by Earthquake -> no Intimidate from Salamence in the ROM): the ROM re-runs the other
  // battlers' switch-in abilities only through BattleScript_NeutralizingGasExits (tryendneutralizinggas after Skill Swap/Gastro Acid/etc. and
  // Cmd_switchoutabilities on switch-out); a FAINTING holder just stops suppressing (exp130 battle_script_commands.c l.13562, l.9698)
  if (!process.env.RNB_NGAS_FAINT_SHOWDOWN && data.Abilities.neutralizinggas && data.Abilities.neutralizinggas.onEnd) { const ng = data.Abilities.neutralizinggas, f = ng.onEnd;
    data.Abilities.neutralizinggas = Object.assign({}, ng, {onEnd(source, ...a) {
      if (source && (source.fainted || !source.hp) && !source.transformed) {
        if (this.getAllActive().some(p => p !== source && p.hasAbility('Neutralizing Gas'))) return;
        this.add('-end', source, 'ability: Neutralizing Gas'); source.abilityState.ending = true; return; }
      return f.call(this, source, ...a); }}); }
  // ROM-DIFF (2026-12-22, Tammy & Cale's Slaking with two Neutralizing Gas partners, played on the ROM): the loafing counter flips at every END OF
  // TURN on which Truant is active (exp130 battle_util.c ABILITYEFFECT_ENDTURN: truantCounter ^= 1), not when the holder moves; the canceller only
  // reads it. So it also flips on turns the holder was asleep, and on a turn whose gas mon fainted before the end (the next gas mon comes in after
  // the flip): KO the first gas mon on T1, the second BEFORE Slaking moves on T2, and it loafs on T2. Gas hides the counter without resetting it.
  // Not on the turn the holder came in (hard switch, pivot: ROM, it acts first, then loafs), like Moody below. RNB_TRUANT_SHOWDOWN=1 = old.
  if (!process.env.RNB_TRUANT_SHOWDOWN && data.Abilities.truant) { const t = Object.assign({}, data.Abilities.truant); delete t.onStart;
    t.onBeforeMove = function (pokemon) { if (pokemon.volatiles['truant']) { this.add('cant', pokemon, 'ability: Truant'); return false; } };
    t.onResidualOrder = 28; t.onResidualSubOrder = 2;
    t.onResidual = function (pokemon) { if (!pokemon.activeTurns) return; if (!pokemon.removeVolatile('truant')) pokemon.addVolatile('truant'); };
    data.Abilities.truant = t;
    // the canceller checks Truant before the recharge turn (ROM: Giga Impact, loafs, acts, loafs): a loafing holder skips the recharge message, and
    // the recharge turn no longer clears the counter
    const mr = data.Conditions.mustrecharge, f = mr.onBeforeMove;
    data.Conditions.mustrecharge = Object.assign({}, mr, {onBeforeMove(pokemon, ...a) { const v = pokemon.volatiles['truant']; if (v && pokemon.hasAbility('truant')) return;
      const r = f.call(this, pokemon, ...a); if (v) pokemon.volatiles['truant'] = v; return r; }}); }
  // R4 S189 (fresh10 dbl_100030: Meteor Mash into Disguise Mimikyu -> no Jaboca in the ROM; it fired on the next real hit): the target's
  // "when hit" items (Jaboca/Rowap, Rocky Helmet, Air Balloon, Weakness Policy, Absorb Bulb, Cell Battery, Snowball, Luminous Moss, Kee/Maranga...)
  // need TARGET_TURN_DAMAGED, which the Disguise branch of Cmd_datahpupdate never sets
  if (!process.env.RNB_DISG_ITEMS_SHOWDOWN) for (const [id, it] of Object.entries(data.Items)) { if (!it || !it.onDamagingHit) continue; const f = it.onDamagingHit;
    data.Items[id] = Object.assign({}, it, {onDamagingHit(damage, target, source, move, ...a) {
      if (move && move.__rnbDisg && target && move.__rnbDisg.includes(rnbBid(target))) return; return f.call(this, damage, target, source, move, ...a); }}); }
  // R4 S190 (fresh10 dbl_100081: sun + Grassy Terrain: full-HP Heliolisk was healed 0 by Grassy and THEN lost 1/8 to Dry Skin; Showdown did Dry
  // Skin in the weather residual, then healed): Dry Skin / Rain Dish / Solar Power are ABILITYEFFECT_ENDTURN (battler phase, ENDTURN_ABILITIES),
  // after the whole field phase (weather ticks, Grassy heal) (exp130 battle_util.c l.4901-5015 vs DoFieldEndTurnEffects)
  if (!process.env.RNB_WEATHERAB_SHOWDOWN) for (const id of ['dryskin', 'raindish', 'solarpower']) { const ab = data.Abilities[id]; if (!ab || !ab.onWeather) continue; const f = ab.onWeather;
    const n = Object.assign({}, ab); delete n.onWeather;
    n.onResidualOrder = 5; n.onResidualSubOrder = 1;
    n.onResidual = function (pokemon) { const w = this.field.weather; if (!w || !pokemon.hp) return; f.call(this, pokemon, pokemon, this.dex.conditions.get(w)); };
    data.Abilities[id] = n; }
  // R5 S209b (AUDIT_R5, r5moveend lo/shellbell: Life Orb recoil and Shell Bell resolve before Pickpocket steals the item): CODE PATH Cmd_moveend
  // MOVEEND_LIFEORB_SHELLBELL (28) before MOVEEND_PICKPOCKET (30); Showdown's Pickpocket (AfterMoveSecondary) ran before Life Orb
  // (AfterMoveSecondarySelf). Pickpocket is deferred to the end of the move (runMove wrapper)
  if (data.Abilities.pickpocket && !process.env.RNB_MOVEEND_ORDER_OFF) { const pk = data.Abilities.pickpocket, f = pk.onAfterMoveSecondary;
    data.Abilities.pickpocket = Object.assign({}, pk, {onAfterMoveSecondary(target, source, move) {
      if (this.__rnbPickNow) return f.call(this, target, source, move);
      (this.__rnbPickPend = this.__rnbPickPend || []).push([target, source, move]); }}); }
  // R5 S207 helper: GetBattlerAbility's Mold Breaker clause (the moving battler's MB/Teravolt/Turboblaze or a target-ability-ignoring move)
  const rnbSDIgnored = (mover, move) => !process.env.RNB_SD_MB_OFF && ((mover && !mover.ignoringAbility() && ['moldbreaker', 'teravolt', 'turboblaze'].includes(mover.ability)) ||
    (move && ['sunsteelstrike', 'moongeistbeam', 'photongeyser'].includes(move.id)));
  // R4 S191 (dev15 rnd_150386, fix/scen/r4gulp.json: Gulping Cramorant spat at Shield Dust Dustox -> damage but NO Def drop; Gorging para still
  // lands): BattleScript_GulpMissileGulping's statbuffchange (not CERTAIN) is blocked by Shield Dust in R&B (seteffectprimary para is primary)
  if (!process.env.RNB_GULP_SDUST_SHOWDOWN && data.Abilities.gulpmissile && data.Abilities.gulpmissile.onDamagingHit) { const gm = data.Abilities.gulpmissile, f = gm.onDamagingHit;
    data.Abilities.gulpmissile = Object.assign({}, gm, {onDamagingHit(damage, target, source, move, ...a) {
      // R5 S207: CODE PATH ChangeStatBuffs (exp130 l.10823) blocks a drop for Shield Dust when the stripped statbuffchange flags == 0 (R&B
      // Gulping 0x0833a4d8 flags 0x20 = NOT_PROTECT_AFFECTED only; Cotton Down 0x0833aba7 the same); GetBattlerAbility (battle_util.c) reads
      // Shield Dust as none while the mover has Mold Breaker/Teravolt/Turboblaze or uses a FLAG_TARGET_ABILITY_IGNORED move
      if (!source || !source.hasAbility('shielddust') || rnbSDIgnored(source, move)) return f.call(this, damage, target, source, move, ...a);
      const b0 = this.boost; this.boost = function (boost, t, ...r) { if (t === source && boost && boost.def < 0) return false; return b0.call(this, boost, t, ...r); };
      try { return f.call(this, damage, target, source, move, ...a); } finally { this.boost = b0; } }}); }
  // R4 S194: user-HP-scaled spread moves read the HP after earlier targets' Jaboca/Rowap (pokemon.__rnbHpCut, set in the per-target spread loop)
  for (const id of ['waterspout', 'eruption', 'dragonenergy']) { const m = data.Moves[id]; if (!m || !m.basePowerCallback || process.env.RNB_SPREAD_JABOCA_SHOWDOWN) continue; const f = m.basePowerCallback;
    data.Moves[id] = Object.assign({}, m, {basePowerCallback(pokemon, target, move, ...a) { const c = pokemon.__rnbHpCut || 0; if (!c) return f.call(this, pokemon, target, move, ...a);
      return move.basePower * Math.max(1, pokemon.hp - c) / pokemon.maxhp; }}); }
  // R5 S196 (fresh12 rnd_130345: Liquidation into Aerodactyl's Substitute ate its Passho Berry; ROM code path: battle_util.c CalcFinalDmg
  // HOLD_EFFECT_RESIST_BERRY l.9388 (type + SE/Normal + !UnnerveOn, no Substitute check) -> berryReduced -> Cmd_adjustdamage l.2166
  // BattleScript_BerryReduceDmg): resist berries also weaken (and are eaten by) a hit on the holder's Substitute
  if (!process.env.RNB_RESIST_SUB_SHOWDOWN) for (const [id, it] of Object.entries(data.Items)) { if (!it || !it.isBerry || !it.onSourceModifyDamage) continue; const f = it.onSourceModifyDamage;
    data.Items[id] = Object.assign({}, it, {onSourceModifyDamage(damage, source, target, move, ...a) {
      const sub = target && target.volatiles && target.volatiles['substitute']; if (!sub) return f.call(this, damage, source, target, move, ...a);
      const inf = move.infiltrates; move.infiltrates = true; try { return f.call(this, damage, source, target, move, ...a); } finally { move.infiltrates = inf; } }}); }
  // R5 S197 (fresh12 rnd_130371: Simipour at +6 SpA kept its Petaya at 107/276): CODE PATH battle_util.c StatRaiseBerry l.6429
  // (CompareStat(holder, stat) < +6 required), RandomStatRaiseBerry l.6457 (some stat < +6), Lansat l.6839/6937 (!Focus Energy): otherwise the
  // berry is not eaten at all
  if (!process.env.RNB_PINCH_CAP_SHOWDOWN) for (const [id, st] of [['liechiberry', 'atk'], ['ganlonberry', 'def'], ['salacberry', 'spe'], ['petayaberry', 'spa'], ['apicotberry', 'spd'], ['starfberry', '*'], ['lansatberry', 'fe']]) {
    const it = data.Items[id]; if (!it) continue; const f = it.onTryEatItem;
    data.Items[id] = Object.assign({}, it, {onTryEatItem(item, pokemon, ...a) {
      if (st === 'fe') { if (pokemon.volatiles['focusenergy']) return false; }
      else if (st === '*') { if (['atk', 'def', 'spa', 'spd', 'spe'].every(k => pokemon.boosts[k] >= 6)) return false; }
      else if (pokemon.boosts[st] >= 6) return false;
      return f ? f.call(this, item, pokemon, ...a) : undefined; }}); }
  // R5 S204 (fresh13 dbl_140236, fix/scen/r5pgeyser2.json): CODE PATH battle_script_commands.c BattleScript_EffectPhotonGeyser runs
  // `photongeysercheck` AFTER damagecalc/adjustdamage: VARIOUS_PHOTON_GEYSER_CHECK l.9801 sets the GLOBAL gBattleStruct->swapDamageCategory =
  // (user SpA*stage >= Atk*stage), and GetBattleMoveSplit l.10011 returns PHYSICAL for EVERY move while it is set (reset only at battle start
  // l.3052 or by another Photon Geyser / Shell Side Arm check l.9804). So a Photon Geyser hit uses the state left by the previous check
  // (its later spread targets: its own result). R&B clears it per move (fix/scen/r5swap.json: an Earth Power the turn after a Photon Geyser is
  // still special, unlike exp130 where only BattleStartClearSetData clears it). battle.__rnbSwapCat; RNB_SWAPCAT_SHOWDOWN=1 = old.
  if (!process.env.RNB_SWAPCAT_SHOWDOWN) {
    if (data.Moves.photongeyser) data.Moves.photongeyser = Object.assign({}, data.Moves.photongeyser, {onModifyMove(move) { move.category = this.__rnbSwapCat ? 'Physical' : 'Special'; }});
    if (data.Moves.shellsidearm) data.Moves.shellsidearm = Object.assign({}, data.Moves.shellsidearm, {onModifyMove(move, pokemon, target) {
      if (!target) { move.category = this.__rnbSwapCat ? 'Physical' : 'Special'; return; }
      const R = s => s >= 0 ? [2 + s, 2] : [2, 2 - s];
      const st = (p, k) => { const [n, d] = R(p.boosts[k] || 0); return Math.floor(p.storedStats[k] * n / d); };
      const lv = Math.floor(2 * pokemon.level / 5 + 2), bp = move.basePower;
      const phys = Math.floor(Math.floor(lv * bp * st(pokemon, 'atk') / st(target, 'def')) / 50), spec = Math.floor(Math.floor(lv * bp * st(pokemon, 'spa') / st(target, 'spd')) / 50);
      this.__rnbSwapCat = phys > spec; move.category = this.__rnbSwapCat ? 'Physical' : 'Special'; }}); }
  for (const id of RNB_MOXIE) { const a = data.Abilities[id]; if (!a || !a.onSourceAfterFaint || process.env.RNB_MOXIE_SPREAD_SHOWDOWN) continue; const f = a.onSourceAfterFaint;
    data.Abilities[id] = Object.assign({}, a, {onSourceAfterFaint(length, target, source, effect) { if (target && target.__rnbMoxieDone) { target.__rnbMoxieDone = false; return; }
      // R2 S102 (fix/scen/r2mox.json mox_retarget2, rd dbl_212): 1.3 HasAttackerFaintedTarget needs gBattleStruct->moveTarget == gBattlerTarget:
      // a single-target move redirected to another foe (chosen target already fainted) gives no Moxie / Beast Boost / Chilling Neigh
      const act = this.__rnbAction;
      if (this.gameType === 'doubles' && act && act.choice === 'move' && act.pokemon === source && act.targetLoc && effect && ['normal', 'any', 'adjacentFoe'].includes(effect.target) &&
          source.getAtLoc && source.getAtLoc(act.targetLoc) !== target) return;
      // R3 S159 (fresh8 dbl_80057: the player's Glacial Lance KO'd Milotic (b3) after Archeops (b1) fainted earlier that turn -> no Chilling
      // Neigh): the same moveTarget == gBattlerTarget rule holds for the PLAYER's spread move, whose moveTarget is the menu default = foe left
      // (b1; b3 when b1 was already down at selection)
      if (!process.env.RNB_MOXIE_PSPREAD_SHOWDOWN && this.gameType === 'doubles' && act && act.choice === 'move' && act.pokemon === source && (source.side.n === 0 || !process.env.RNB_MOXIE_AISPREAD_SHOWDOWN) && effect &&
          ['allAdjacentFoes', 'allAdjacent'].includes(effect.target)) { const fl = source.side.foe.active[0], fr = source.side.foe.active[1];
        // R6 S247 (e2e e4_glacia_v1 T6: the AI's Glacial Lance KO'd Beedrill (b2) after Urshifu (b0) fell earlier that turn -> no Chilling Neigh):
        // the AI side too; its moveTarget is the AI's chosen target (action targetLoc when known), else the foe-left default like the player
        // MOVEEND_NEXT_TARGET sets moveTarget = the next target ("Fix for moxie spread moves"), so only the FIRST target can mismatch: that
        // happens when the default foe-left target was already down before this move (the first ROM target is then the right foe)
        let dflt = fl && (!fl.fainted || fl.__rnbFaintTurn === this.turn) ? fl : fr;
        if (source.side.n === 1 && act.targetLoc && source.getAtLoc) { const q = source.getAtLoc(act.targetLoc); if (q && q.side !== source.side) dflt = q; }
        if (dflt && dflt !== target && dflt.fainted && dflt.__rnbFaintAct !== this.__rnbActSeq) return;
        // R6 S233 (dev20 dbl_200414, fix/scen/r6moxally.json): the ROM loop's FIRST target is the lowest battler id among the targets, which
        // for an Earthquake from b2 is the user's ALLY b0: moveTarget (= b1) != b0 -> an ally KO there gives no Beast Boost / Moxie
        if (!process.env.RNB_MOXIE_ALLY_SHOWDOWN && effect.target === 'allAdjacent') {
          const al = source.side.active.find(p => p && p !== source); const alive0 = p => p && (!p.fainted || p.__rnbFaintAct === this.__rnbActSeq);
          const cand = [fl, fr, al].filter(alive0).sort((x, y) => rnbBid(x) - rnbBid(y));
          if (cand.length && cand[0] === target && target !== dflt) return; } }
      return f.call(this, length, target, source, effect); }}); }
  // R7 S292 (heldA dbl_500173): Fell Stinger uses the same HasAttackerFaintedTarget (moveTarget == gBattlerTarget): redirected to the other foe
  // after its chosen target fainted earlier that turn, the KO gives no +3 Atk. RNB_FELLSTINGER_SHOWDOWN=1 = old.
  if (data.Moves.fellstinger && data.Moves.fellstinger.onAfterMoveSecondarySelf && !process.env.RNB_FELLSTINGER_SHOWDOWN) { const fs = data.Moves.fellstinger, fa = fs.onAfterMoveSecondarySelf;
    data.Moves.fellstinger = Object.assign({}, fs, {onAfterMoveSecondarySelf(pokemon, target, move, ...a) { const act = this.__rnbAction;
      if (this.gameType === 'doubles' && act && act.choice === 'move' && act.pokemon === pokemon && act.targetLoc && pokemon.getAtLoc && pokemon.getAtLoc(act.targetLoc) !== target) return;
      return fa.call(this, pokemon, target, move, ...a); }}); }
  if (!Pokemon.prototype.__rnbFT) { Pokemon.prototype.__rnbFT = true; const fnt0 = Pokemon.prototype.faint;
    Pokemon.prototype.faint = function (...a) { if (this.battle) { this.__rnbFaintTurn = this.battle.turn; this.__rnbFaintAct = this.battle.__rnbActSeq; } return fnt0.apply(this, a); }; }
  // R6 S211 (fresh16 rnd_160006, fix/scen/r6melo.json): Meloetta-Pirouette keeps its forme when it switches out (exp130 UndoFormChange
  // isSwitchingOut: MELOETTA_PIROUETTE "should change on switch" = FALSE; ROM species 1107 again at re-entry); Showdown reverts the
  // non-permanent Relic Song forme in clearVolatile. A faint still reverts. RNB_MELO_SHOWDOWN=1 = old.
  if (!Pokemon.prototype.__rnbMelo && !process.env.RNB_MELO_SHOWDOWN) { Pokemon.prototype.__rnbMelo = true; const cv0 = Pokemon.prototype.clearVolatile;
    Pokemon.prototype.clearVolatile = function (...a) { const keep = this.species && this.species.id === 'meloettapirouette' && this.hp > 0 && !this.fainted && !this.transformed ? this.species : null;
      const r = cv0.apply(this, a); if (keep && this.species.id !== keep.id) this.setSpecies(keep); return r; }; }
  // R2 S101 (fix/scen/r2mbu.json, rd dbl_211): in doubles Counter / Mirror Coat / Metal Burst are stopped by Protect on the battler they were
  // AIMED at (attackcanceler runs on the initial gBattlerTarget: the player's default = the AI's left slot) even though the counter
  // calculator then retargets the actual attacker. AI users: the scripted target (battle.__rnbSideTgt) when given. RNB_COUNTER_PROT_SHOWDOWN=1.
  for (const id of ['counter', 'mirrorcoat', 'metalburst']) { const m = data.Moves[id]; if (!m || process.env.RNB_COUNTER_PROT_SHOWDOWN) continue; const t0 = m.onTry;
    data.Moves[id] = Object.assign({}, m, {onTry(source, target, move) {
      if (this.gameType === 'doubles') {
        const sb = (source.side.n === 0 ? 0 : 1) + 2 * source.position, st = this.__rnbSideTgt && this.__rnbSideTgt[sb];
        const foe = source.side.foe, aim = st !== undefined && st !== null ? this.sides[st & 1].active[st >> 1] : (source.side.n === 0 ? foe.active[0] : null);
        const PROT = ['protect', 'detect', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'maxguard'];
        if (aim && !aim.fainted && aim.hp && PROT.some(v => aim.volatiles[v])) { this.add('-activate', aim, 'move: Protect'); return null; }
      }
      return t0 ? t0.call(this, source, target, move) : undefined;
    }}); }
  // R2 S103 (rd dbl_303: Steelworker Iron Head 133 vs 134; static_damage.md CalcMoveBasePowerAfterModifiers): Steelworker / Transistor /
  // Dragon's Maw / Gorilla Tactics are 1.5x BASE POWER modifiers in R&B (Showdown: Atk/SpA modifiers; gen9 Transistor 1.3). RNB_BPABIL_SHOWDOWN=1.
  for (const [id, ok] of [['steelworker', m => m.type === 'Steel'], ['transistor', m => m.type === 'Electric'], ['dragonsmaw', m => m.type === 'Dragon'], ['gorillatactics', m => m.category === 'Physical']]) {
    const a = data.Abilities[id]; if (!a || process.env.RNB_BPABIL_SHOWDOWN) continue;
    const n = Object.assign({}, a); delete n.onModifyAtk; delete n.onModifySpA; delete n.onModifyAtkPriority; delete n.onModifySpAPriority;
    n.onBasePowerPriority = 21; n.onBasePower = function (bp, attacker, defender, move) { if (ok(move)) return this.chainModify(1.5); };
    data.Abilities[id] = n;
  }
  if (data.Abilities.soulheart && data.Abilities.soulheart.onAnyFaint && !process.env.RNB_MOXIE_SPREAD_SHOWDOWN) { const sh = data.Abilities.soulheart, f = sh.onAnyFaint;
    data.Abilities.soulheart = Object.assign({}, sh, {onAnyFaint(target, ...a) { if (target && target.__rnbSoulDone && target.__rnbSoulDone.includes(this.effectState.target)) return;
      // R3 S162 (fresh8 dbl_80162: Hydreigon fainted to its own Life Orb -> Magearna +1 SpA AND the player's Hydreigon (Aqua Tail's target) +1;
      // Kommo-o KO'd -> Magearna +1 and Kommo-o +1): exp130 VARIOUS_TRY_ACTIVATE_SOULHEART does statStages[SPATK]++ on the holder, then
      // BattleScript_ScriptingAbilityStatRaise's `statbuffchange` (no AFFECTS_USER) raises gBattlerTarget's SpA by 1 as well
      const h = this.effectState.target, spa0 = h && h.boosts ? h.boosts.spa : 0;
      const r = f.call(this, target, ...a);
      // R7 S260 (dev20 dbl_201201, fix/scen/r7rec.json): BattleScript_ScriptingAbilityStatRaise does `copybyte sSAVED_DMG, gBattlerAttacker`
      // (low byte of gBattleScripting.savedDmg = the attacker's battler id) and never restores it; Soul-Heart runs in the KO'd target's faint
      // script BEFORE MOVEEND_SUM_DAMAGE, so a recoil move's basis becomes damage + attacker battler id (Flare Blitz on 166 HP from b3 -> 56)
      if (!process.env.RNB_SOULREC_SHOWDOWN && h && h.boosts && h.boosts.spa > spa0 && this.activeMove && this.activePokemon && this.activeMove.recoil)
        this.activeMove.__rnbSoulSaved = rnbBid(this.activePokemon);
      // (inside a spread move's per-target loop gBattlerTarget = the KO'd target itself -> invisible: rd dbl_446)
      if (!process.env.RNB_SOULHEART_TGT_SHOWDOWN && h && spa0 < 6 && this.__rnbTgt !== undefined && this.__rnbTgt !== null && !(this.__rnbSpreadDying && this.__rnbSpreadDying.size)) {
        const q = this.sides[this.__rnbTgt & 1] && this.sides[this.__rnbTgt & 1].active[this.__rnbTgt >> 1];
        if (q && q.hp && !q.fainted && !(this.__rnbSpreadDying && this.__rnbSpreadDying.has(q)) && q !== target && q !== h) this.boost({spa: 1}, q, h, this.dex.abilities.get('soulheart'), false, true); }
      return r; }}); }
  // R2 (rnd_20767 / dbl_295 / dbl_470 / rnd_1872 / dbl_10110 / dbl_20196: a mega with Trace shows ability Trace for the rest of the mega script
  // before the TRACE2 pass copies): observable state only -> a hint line before the copy so the harness polls 'trace' first.
  if (data.Abilities.trace && data.Abilities.trace.onUpdate) { const tr = data.Abilities.trace, f = tr.onUpdate;
    data.Abilities.trace = Object.assign({}, tr, {onUpdate(pokemon) {
      if (this.effectState.seek && pokemon.species.isMega && !this.effectState.__rnbObs) { this.effectState.__rnbObs = true; this.hint('Trace (mega) activates', true); }
      return f.call(this, pokemon); }}); }
  // R2 S110 (rd dbl_542: Assurance not doubled by the target's own Life Orb recoil; 1.3 EFFECT_ASSURANCE: physicalDmg || specialDmg ||
  // confusionSelfDmg of this turn). RNB_ASSURANCE_SHOWDOWN=1 = old.
  if (data.Moves.assurance && !process.env.RNB_ASSURANCE_SHOWDOWN) data.Moves.assurance = Object.assign({}, data.Moves.assurance, {basePowerCallback(pokemon, target, move) {
    return target && target.__rnbMoveHitTurn === this.turn ? move.basePower * 2 : move.basePower; }});
  // R2 S112 (rd dbl_487: Cotton Down lowered Dodrio and Lunala but not the Shield Dust Wurmple that KO'd the holder; ROM ChangeStatBuffs
  // Shield Dust branch). RNB_COTTON_SHOWDOWN=1 = old.
  if (data.Abilities.cottondown && !process.env.RNB_COTTON_SHOWDOWN) { const cd = data.Abilities.cottondown;
    data.Abilities.cottondown = Object.assign({}, cd, {onDamagingHit(damage, target, source, move) {
      if (move && move.__rnbCDDone && move.__rnbCDDone.includes(rnbBid(target)) && !this.__rnbCDNow) return;   // S133: fired per target already
      let activated = false;
      for (const pokemon of this.getAllActive()) {
        if (pokemon === target || pokemon.fainted) continue;
        if (!activated) { this.add('-ability', target, 'Cotton Down'); activated = true; }
        if (pokemon.hasAbility('shielddust') && !(!process.env.RNB_SD_MB_OFF && rnbSDIgnored(source, move))) continue;   // S207
        this.boost({spe: -1}, pokemon, target, null, true);
      }
    }}); }
  // ROM-DIFF C22 (2026-10-18, w4 X_octolock_faint, rnd_756): Octolock keeps lowering Def/SpD every end of turn after the Octolock user fainted
  // or left (ROM bug). Trapping still needs the user in (Showdown onTrapPokemon kept; not ROM-checked). RNB_OCTOLOCK_SHOWDOWN=1 = old.
  if (!process.env.RNB_OCTOLOCK_SHOWDOWN && data.Moves.octolock && data.Moves.octolock.condition) {
    const om = data.Moves.octolock, cond = Object.assign({}, om.condition);
    cond.onResidual = function (pokemon) { this.boost({def: -1, spd: -1}, pokemon, this.effectState.source, this.dex.getActiveMove('octolock')); };
    // R6 S259 (sweep swm_430777 / swa_431678): Octolock works on Ghost types in R&B (Golurk got -1 Def/-1 SpD at that turn's end); Showdown's
    // onTryImmunity('trapped') made it fail. The trap itself still respects Ghost escape. RNB_OCTOLOCK_GHOST_SHOWDOWN=1 = old.
    data.Moves.octolock = Object.assign({}, om, {condition: cond}, process.env.RNB_OCTOLOCK_GHOST_SHOWDOWN ? {} : {onTryImmunity: undefined});
  }
  // ROM-DIFF (2026-10-18, w4 rnd_712: Berserk Moltres-Galar at 71/321 ate its Iapapa Berry right after the hit): no gen8 'Berserk delays healing
  // berries until after its boost' rule in the ROM (Showdown onTryEatItem). RNB_BERSERK_SHOWDOWN=1 = old.
  if (data.Abilities.berserk && !process.env.RNB_BERSERK_SHOWDOWN) { const a = Object.assign({}, data.Abilities.berserk); delete a.onTryEatItem;
    // R2 S105 (rd dbl_388: Final Gambit left Moltres-Galar at 52/237, Berserk +1 SpA THEN the Iapapa healed it): 1.3 HadMoreThanHalfHpNowHasLess
    // at MOVEEND_ABILITIES (before the target's item effects): hpBefore (move start) >= maxHP/2 floor && hp right after the hit < it.
    a.onAfterMoveSecondary = function (target, source, move) {
      if (!source || source === target || !target.hp || !move.totalDamage) return;
      const cut = Math.floor(target.maxhp / 2), before = target.__rnbHpBefore, after = target.__rnbHpAfterHit;
      if (before === undefined || after === undefined) return;
      if (before >= cut && after < cut && !(move.hasSheerForce && source.hasAbility('sheerforce'))) this.boost({spa: 1}, target, target);
    };
    data.Abilities.berserk = a; }
  // ROM-DIFF C26 (2026-10-18, w4 rnd_925 Latias Soul Dew; static_damage.md: Soul Dew holdEffect 0x22, gen<=6 branch with R&B param 50): Latias /
  // Latios (species 380/381 only, NOT the Megas) get 1.5x BP on SPECIAL moves and 1.5x SpD. Showdown gen8: 1.2x Dragon/Psychic only.
  // BUG-206 (94-john: Krookodile@Sticky Barb KO'd Lycanroc with High Horsepower and took the barb back from the fainted holder, then died
  // to the barb tick): the ROM moves Sticky Barb in MOVEEND_ITEM_EFFECTS_TARGET only while the holder survives the hit; Showdown's Hit
  // event also fires on a target at 0 HP. RNB_BARB_SHOWDOWN=1 = old.
  if (data.Items.stickybarb && data.Items.stickybarb.onHit && !process.env.RNB_BARB_SHOWDOWN) { const oh = data.Items.stickybarb.onHit;
    data.Items.stickybarb = Object.assign({}, data.Items.stickybarb, {onHit(target, source, move) { if (!target.hp) return; return oh.call(this, target, source, move); }}); }
  if (data.Items.souldew && !process.env.RNB_SOULDEW_SHOWDOWN) {
    const isLati = p => ['latias', 'latios'].includes(p.species.id);
    data.Items.souldew = Object.assign({}, data.Items.souldew, {
      onBasePower(bp, user, target, move) { if (move && isLati(user) && move.category === 'Special') return this.chainModify(1.5); },
      onModifySpDPriority: 2, onModifySpD(spd, pokemon) { if (isLati(pokemon)) return this.chainModify(1.5); }});
  }
  // ROM-DIFF (2026-10-18, w4 random rnd_1170 + 4 more: Dark Void from a non-Darkrai puts the target to sleep in the ROM): no Darkrai-only check.
  if (data.Moves.darkvoid && !process.env.RNB_DARKVOID_SHOWDOWN) { const m = Object.assign({}, data.Moves.darkvoid); delete m.onTry; data.Moves.darkvoid = m; }
  // R&B Gale Wings (always +1 priority for Flying moves, no full-HP check) -- was only in sim2.js rnbRules (doubles); now singles too
  // (fix/scen/galecorr.json gale_lowhp identical). Corrosion: the sim2 'damaging moves never poison' rule is WRONG in the ROM (corrosion_sludgebomb:
  // Salazzle's Sludge Bomb poisons Snorlax); vanilla Showdown Corrosion kept.
  if (data.Abilities.galewings) data.Abilities.galewings = Object.assign({}, data.Abilities.galewings, {onModifyPriority(priority, pokemon, target, move) { if (move && move.type === 'Flying') return priority + 1; }});
  // ROM-DIFF (2026-10-18): Burn Up removes the user's Fire type (fix/scen/burnup.json: Charizard then takes neutral Fire Blast and can be
  // burned; Arcanine's 2nd Burn Up fails) EXCEPT when the hit KOs its target (w4 rnd_530: Charizard KO'd Hawlucha with Burn Up and still
  // resisted Fire Blast). RNB_BURNUP_SHOWDOWN=1 = old.
  if (data.Moves.burnup && data.Moves.burnup.self && !process.env.RNB_BURNUP_SHOWDOWN) {
    const m = Object.assign({}, data.Moves.burnup), oh = m.self.onHit;
    m.self = Object.assign({}, m.self, {onHit(pokemon, source, move) { if (move && (move.__rnbTargetsKO || move.__rnbSubHit)) return; return oh.call(this, pokemon, source, move); }});
    m.onAfterSubDamage = function (damage, target, source, move) { move.__rnbSubHit = true; };   // a Substitute hit keeps Fire too (rs rnd_1147)
    data.Moves.burnup = m;
  }
  // ROM-DIFF C20 (2026-10-18, w4 rnd_711, fix/scen/kee.json: Dual Wingbeat / Bullet Seed / Dragon Darts / Water Shuriken): Kee / Maranga Berry
  // fire right after the hit that triggers them, i.e. BETWEEN hits of a multi-hit move (hit 2 already sees +1 Def/SpD); Showdown eats them
  // after the whole move.
  // ROM BUG (1.3 DamagedStatBoostBerryEffect never sets gBattleScripting.battler; BattleScript_BerryStatRaiseRet `removeitem BS_SCRIPTING`):
  // the item removed is that of the stale gBattleScripting.battler (tracked as battle.__rnbSB, see romScriptBattlerMon). When that is not
  // the holder, the holder gets the boost, KEEPS its berry (fires again on later hits) and that other mon loses its item (fix/scen/kee3.json,
  // watch.json ROM trace of 0x020239e7, dbl_82/dbl_194/dbl_2, fresh rnd_10017).
  for (const [key, cat, stat] of [['keeberry', 'Physical', 'def'], ['marangaberry', 'Special', 'spd']]) {
    const it = data.Items[key];
    if (!it || process.env.RNB_KEE_SHOWDOWN) continue;
    const fire = function (target, source) {
      // R3 S170 (catalogue I010, cov_a_extra I010_kee_at_plus6_def): exp130 DamagedStatBoostBerryEffect needs CompareStat(stat < +6): not eaten at +6
      if (!process.env.RNB_KEE_CAP_SHOWDOWN && target.boosts && target.boosts[stat] >= 6) return;
      let sbMon = romScriptBattlerMon(this);
      if (this.__rnbSBFaintBid !== undefined && rnbBid(target) < this.__rnbSBFaintBid && !process.env.RNB_SB_R2_OFF) {   // dbl_30106 (S104 ordering)
        const b = this.__rnbSBPrev; sbMon = b === undefined || b === null ? null : (this.sides[b & 1] && this.sides[b & 1].active[b >> 1]) || null;
        if (b === rnbBid(target)) sbMon = target; }
      const sbInvalid = !process.env.RNB_SB_R2_OFF && this.__rnbSB !== undefined && this.__rnbSB !== null && this.__rnbSB >= this.sides.length * this.sides[0].active.length;
      if (sbInvalid && !process.env.RNB_KEE_NOBUG) { this.boost({[stat]: 1}, target, target, this.dex.items.get(key));
        // R2 S96 GAME FREEZE (fix/scen/r2frz.json frz_kee_rain, rs rnd_1725): `removeitem BS_SCRIPTING` on a battler id >= gBattlersCount
        // (left by BattleScript_WeatherFormChanges after a weather move / mid-battle weather ability) never completes -> the ROM soft-locks.
        if (!this.__rnbFreeze) { this.__rnbFreeze = 'T' + this.turn + ' ' + it.name + ' fired while gBattleScripting.battler = ' + this.__rnbSB + ' (out of range: weather set earlier) -> R&B soft-lock';
          this.hint('ROM FREEZE: ' + this.__rnbFreeze, true); }
        return; }
      if (sbMon && sbMon !== target && !process.env.RNB_KEE_NOBUG) {
        this.boost({[stat]: 1}, target, target, this.dex.items.get(key));
        if (sbMon.item) { const lost = sbMon.getItem(); sbMon.item = ''; sbMon.itemState = {id: '', target: sbMon}; this.add('-enditem', sbMon, lost, '[from] item: ' + it.name, '[of] ' + target); }
        return;
      }
      target.eatItem(true);   // DamagedStatBoostBerryEffect has no Unnerve check (fresh rnd_20893: Maranga eaten vs Unnerve Pyroar)
    };
    data.Items[key] = Object.assign({}, it, {
      __rnbFire: fire,
      onDamagingHit(damage, target, source, move) {
        if (move && move.category === cat && move.multihit && !move.lastHit && target.hp) fire.call(this, target, source);
      },
      onAfterMoveSecondary(target, source, move) {
        if (move && move.__rnbKeeDone && move.__rnbKeeDone.includes(rnbBid(target))) return;
        if (move && move.category === cat && !(move.id === 'present' && move.heal) && target.hp) fire.call(this, target, source);
      }});
  }
  // ROM-DIFF (2026-10-18, w4 dbl_28, fix/scen/rattled.json): in doubles, once Intimidate's FIRST target triggers Rattled (+1 Spe), every later
  // target gets that +1 Speed instead of the -1 Attack (ROM bug, both sides; a Rattled mon as the second target is normal). Same after an
  // Adrenaline Orb on the first target. RNB_RATTLED_SHOWDOWN=1.
  if (data.Abilities.intimidate && !process.env.RNB_RATTLED_SHOWDOWN) data.Abilities.intimidate = Object.assign({}, data.Abilities.intimidate, {onStart(pokemon) {
    let activated = false, rattled = false, carry = null;
    // R2 S72: no opposing mon alive -> RESOURCE_FLAG_INTIMIDATED stays set; the ABILITYEFFECT_INTIMIDATE2 pass of the next switch-in fires it
    // (1.3 Cmd_switchineffects; fresh3 rnd_30972: Flip Turn KO -> Krookodile enters an empty field, intimidates the AI's replacement)
    if (!process.env.RNB_INTIM_PENDING_OFF && !pokemon.adjacentFoes().length) { pokemon.__rnbIntimPending = true; return; }
    // R6 S218 (fresh17 dbl_170295, fix/scen/r6uintim.json): doubles: while a foe slot holds a fainted mon that its side will replace (an
    // unfainted benched mon left), the switch-in Intimidate waits (flag stays set) and fires after that replacement entered, hitting both foes;
    // with no bench left it fires at once. RNB_INTIM_DEFER_OFF=1 = old.
    if (!process.env.RNB_INTIM_PENDING_OFF && rnbIntimDefer(pokemon)) { pokemon.__rnbIntimPending = true; return; }
    for (const target of pokemon.adjacentFoes()) {
      if (!activated) { this.add('-ability', pokemon, 'Intimidate', 'boost'); activated = true; }
      if (target.volatiles['substitute']) { this.add('-immune', target); continue; }
      // R6 S214 (fresh16 dbl_160108, fix/scen/r6intim.json): BattleScript_IntimidateActivates jumps to IntimidatePrevented for Clear Body /
      // Hyper Cutter / White Smoke / Inner Focus / Scrappy / Own Tempo / Oblivious BEFORE statbuffchange, so a Contrary/Defiant/Rattled carry
      // from the first target never reaches such a second target (White Smoke Heatmor stayed 0). RNB_INTIM_PREV_SHOWDOWN=1 = old.
      if ((rattled || carry) && !process.env.RNB_INTIM_PREV_SHOWDOWN && ['clearbody', 'hypercutter', 'whitesmoke', 'innerfocus', 'scrappy', 'owntempo', 'oblivious'].includes(target.getAbility().id)) {
        this.boost({atk: -1}, target, pokemon, null, true); continue; }
      if (rattled) { this.boost({spe: target.hasAbility('rattled') ? 2 : 1}, target, target, this.dex.abilities.get('rattled')); continue; }   // its own Rattled adds +1 (rat_d_both: +2)
      if (carry) { this.boost(carry, target, target);
        // R3 S165 (catalogue X006, cov_a_dbl: Competitive Milotic first -> Bisharp got the carried +2 SpA AND then its Defiant +2 Atk): the carried
        // change still runs the target's Defiant/Competitive reaction (AI side; player ones never fire, S14)
        if (!process.env.RNB_RATTLED_SHOWDOWN && !process.env.RNB_CARRY_REACT_OFF && target.side === this.p2) {
          if (target.hasAbility('defiant')) this.boost({atk: 2}, target, target, target.getAbility());
          else if (target.hasAbility('competitive')) this.boost({spa: 2}, target, target, target.getAbility()); }
        continue; }
      const before = target.boosts.atk, spaB = target.boosts.spa, orb = target.hasItem('adrenalineorb');
      this.boost({atk: -1}, target, pokemon, null, true);
      // R2 S85 (fresh3 dbl_30285: two Intimidates; the herb restored after the FIRST, the second drop stayed): White Herb right after each drop
      if (!process.env.RNB_WHITEHERB_SPLIT_OFF && target.hasItem('whiteherb') && target.boosts.atk < 0) this.singleEvent('Start', target.getItem(), target.itemState, target);
      // Contrary reverses the drop to +1 Atk and the next target gets that +1 Atk too (fix/scen/iceface.json contrary_intim_first)
      if (target.hasAbility('contrary') && target.boosts.atk > before) carry = {atk: 1};
      // R2 S111 (rd dbl_478: Defiant Braviary first -> Drampa got +2 Atk instead of -1): a Defiant / Competitive reaction leaves its +2 in the
      // stat changer for the next target (AI side only: player Defiant/Competitive never fire, S14)
      else if (!process.env.RNB_RATTLED_SHOWDOWN && target.side === this.p2 && target.hasAbility('defiant') && target.boosts.atk === before + 1) carry = {atk: 2};
      else if (!process.env.RNB_RATTLED_SHOWDOWN && target.side === this.p2 && target.hasAbility('competitive') && target.boosts.spa === spaB + 2) carry = {spa: 2};
      // the same carry-over after an Adrenaline Orb reaction (fresh dbl_10190: Starmie's orb fired, Decidueye got +1 Spe instead of -1 Atk)
      if ((target.hasAbility('rattled') && target.boosts.atk < before) || (orb && !target.hasItem('adrenalineorb'))) rattled = true;
    }
  }});
  // ROM-DIFF (2026-10-18, w4 dbl_286: Hydreigon@Metronome's 2nd Dragon Pulse got 1.2x although the 1st was blocked by a Fairy): ROM sameMoveTurns
  // increments in ppreduce whenever the move equals last turn's executed move (a failed / immune use still counts; a turn where it could not
  // move resets). Showdown also needs moveLastTurnResult. RNB_METRONOME_SHOWDOWN=1 = old.
  // ROM-DIFF (2026-11-25, Line vs ROM on Tiana, 1108 Metronome calls): the ROM's Metronome calls the old (Showdown "Past") moves too: Dragon Rage, Sonic Boom,
  // Razor Wind, Judgment-era ones ... 20% of its calls; and no gen-9 moves. Pool = metronome_pool.json (flagged moves the ROM has + Precipice Blades, seen).
  if (data.Moves.metronome && !process.env.RNB_METRO_POOL_SHOWDOWN) { const POOL = require('./metronome_pool.json');
    data.Moves.metronome = Object.assign({}, data.Moves.metronome, {onHit(pokemon) { this.actions.useMove(this.sample(POOL), pokemon); }}); }
  if (data.Items.metronome && data.Items.metronome.condition && !process.env.RNB_METRONOME_SHOWDOWN) {
    const it = data.Items.metronome, cond = Object.assign({}, it.condition);
    cond.onTryMove = function (pokemon, target, move) {
      if (!pokemon.hasItem('metronome')) { pokemon.removeVolatile('metronome'); return; }
      if (move.callsMove) return;
      const es = this.effectState;
      if (es.lastMove === move.id && (es.lastTurn === this.turn - 1 || pokemon.volatiles['twoturnmove'])) es.numConsecutive++;
      else es.numConsecutive = pokemon.volatiles['twoturnmove'] && es.lastMove !== move.id ? 1 : 0;
      es.lastMove = move.id; es.lastTurn = this.turn;
    };
    data.Items.metronome = Object.assign({}, it, {condition: cond});
  }
  // ROM-DIFF (2026-10-18, w4 dbl_71: Krookodile@Shell Bell Earthquake KO'd its ally and a 1-HP Toxicroak, healed 1): Shell Bell heals
  // gSpecialStatuses[atk].dmg / 8 (min 1) = the damage of the LAST target hit (ROM order: highest battler), not the move total.
  // R2 S66 (fresh3 rnd_30092: Thunder Punch busting Disguise healed 1; 1.3 Cmd_datahpupdate): gSpecialStatuses[target].dmg = the FIRST
  // nonzero HP/sub damage of this action (multi-hit: hit 1 only); damagedMons is set before Disguise zeroes the hit -> heal max(1, dmg/8).
  if (data.Items.shellbell && !process.env.RNB_SHELLBELL_SHOWDOWN) data.Items.shellbell = Object.assign({}, data.Items.shellbell, {
    onAfterMoveSecondarySelf(pokemon, target, move) {
      if (pokemon.forceSwitchFlag) return;
      if (move && RNB_NO_ADJUSTDMG.has(move.id) && !process.env.RNB_NOADJ_SHOWDOWN) return;
      const m = move.__rnbHits;
      if (!m) { const d = move.totalDamage; if (d) this.heal(Math.max(1, Math.floor(d / 8)), pokemon); return; }
      const t = Math.max(...Object.keys(m).map(Number)), d = m[t];   // last target in ROM order = highest battler id
      if (d > 0 || (move.__rnbDisg && move.__rnbDisg.includes(t))) this.heal(Math.max(1, Math.floor(d / 8)), pokemon);
    }});
  if (data.Moves.substitute && data.Moves.substitute.condition && !process.env.RNB_SHELLBELL_SHOWDOWN) {
    const sc = Object.assign({}, data.Moves.substitute.condition), tph = sc.onTryPrimaryHit;
    sc.onTryPrimaryHit = function (target, source, move) {
      const v = target.volatiles.substitute, before = v ? v.hp : undefined;
      // R2 S87 (fresh3 dbl_30295: Drain Punch into a Substitute drained floor(subDamage/2) = 24; the sim used a stale earlier hit): the drain
      // of a Substitute hit = gHpDealt = damage dealt to the sub -> expose it as __rnbLastDealt before Showdown's in-sub drain heal
      const self = this, h0 = this.heal, own = Object.prototype.hasOwnProperty.call(this, 'heal');
      if (v && move && move.drain) this.heal = function (dmg, ...a) { self.__rnbLastDealt = before - (target.volatiles.substitute ? target.volatiles.substitute.hp : 0); return h0.call(self, dmg, ...a); };
      let r;
      try { r = tph.call(this, target, source, move); } finally { if (v && move && move.drain) { if (own) this.heal = h0; else delete this.heal; } }
      if (r === this.HIT_SUBSTITUTE && before !== undefined) rnbRecHit(move, target, before - (target.volatiles.substitute ? target.volatiles.substitute.hp : 0));
      // R6 S226 (dev20 rnd_202180, fix/scen/r6subrec.json): Flare Blitz / Volt Tackle roll their status in MOVEEND_RECOIL
      // (BattleScript_MoveEffectRecoilWithStatus), after the hit: when that hit BROKE the target's Substitute the burn/paralysis lands
      if (r === this.HIT_SUBSTITUTE && !target.volatiles.substitute && move.recoil && target.hp > 0 && !process.env.RNB_SUBREC_SHOWDOWN) {
        const sec = (move.secondaries || []).find(x => x.status); const self = this;
        const secondaries = function () { return self.random(100) < sec.chance; };   // harness class 'secondary'
        if (sec && secondaries()) target.trySetStatus(sec.status, source, move); }
      if (r === this.HIT_SUBSTITUTE && before !== undefined) { const sd = before - (target.volatiles.substitute ? target.volatiles.substitute.hp : 0);   // R3 S149
        if (process.env.RNB_HPDEALT_SUM_OFF) this.__rnbHpDealt = sd; else { move.__rnbSavedDmg = (move.__rnbSavedDmg || 0) + sd; this.__rnbHpDealt = 0; this.__rnbHitReset = true; } }   // R4 S187
      return r;
    };
    data.Moves.substitute = Object.assign({}, data.Moves.substitute, {condition: sc});
  }
  // R6 (director note, for the AI view): the battle's LAST Present roll (gBattleStruct->presentBasePower: 40/80/120, 0 = heal outcome, 0 at
  // battle start) is kept as battle.__rnbPresentBP. The ROM rolls in Cmd_presentdamagecalculation (after the accuracy check), Showdown in
  // onModifyMove: the roll is held as pending and committed when the move hits (onHit, damage or heal), so a miss keeps the previous value.
  if (data.Moves.present) { const pm = data.Moves.present, mm0 = pm.onModifyMove, oh0 = pm.onHit;
    data.Moves.present = Object.assign({}, pm, {
      onModifyMove(move, pokemon, target) { const r = mm0.call(this, move, pokemon, target); move.__rnbPresentPend = move.heal ? 0 : move.basePower;
        // R7 S272 (all30 rnd_301637, fix/scen/r7present.json): the heal outcome ignores the Ghost-type immunity (Gengar / Chandelure healed)
        if (move.heal && !process.env.RNB_PRESENT_GHOST_SHOWDOWN) move.ignoreImmunity = true;
        return r; },
      onHit(target, source, move) { if (move.__rnbPresentPend !== undefined) this.__rnbPresentBP = move.__rnbPresentPend; return oh0 ? oh0.call(this, target, source, move) : undefined; }}); }
  // R7 S283 (sweep swm_400157/420009/430157): Camouflage = sTerrainToType[gBattleTerrain] (no terrain field) and fails if the user ALREADY HAS
  // that type (IS_BATTLER_OF_TYPE). The ROM harness battles use BATTLE_TERRAIN_PLAIN -> Ground (B_CAMOUFLAGE_TYPES gen5+; Sawsbuck: Icy Wind 2x,
  // Signal Beam 1x; Nature Power -> Tri Attack fits PLAIN too). RNB_BATTLE_ENV=<plain|grass|building|cave|sand|water|...> picks the
  // environment (default plain = the harness map; real R&B trainer battles vary). RNB_CAMO_SHOWDOWN=1 = old (Normal).
  if (data.Moves.camouflage && !process.env.RNB_CAMO_SHOWDOWN) data.Moves.camouflage = Object.assign({}, data.Moves.camouflage, {onHit(target) {
    const ENV = {grass: 'Grass', longgrass: 'Grass', sand: 'Ground', underwater: 'Water', water: 'Water', pond: 'Water', cave: 'Rock', building: 'Normal',
      mountain: 'Ground', plain: 'Ground', snow: 'Ice', ice: 'Ice', volcano: 'Fire', soaring: 'Flying', skypillar: 'Flying', burialground: 'Ghost', puddle: 'Ground', marsh: 'Ground', swamp: 'Ground'};
    let t = ENV[String(process.env.RNB_BATTLE_ENV || 'plain').toLowerCase().replace(/[^a-z]/g, '')] || 'Ground';
    if (this.field.isTerrain('electricterrain')) t = 'Electric'; else if (this.field.isTerrain('grassyterrain')) t = 'Grass';
    else if (this.field.isTerrain('mistyterrain')) t = 'Fairy'; else if (this.field.isTerrain('psychicterrain')) t = 'Psychic';
    if (target.hasType(t) || !target.setType(t)) return false;
    this.add('-start', target, 'typechange', t); }});
  // R7 S285 (sweep swm_401305/420097/441120 Water Sport, swm_440642/430742 Mud Sport): exp130 CalcMoveBasePowerAfterModifiers B_SPORT_DMG_REDUCTION
  // gen5+: UQ_4_12(0.23) = 942/4096 (Showdown 1352/4096 = 0.33). RNB_SPORT_SHOWDOWN=1 = old.
  for (const id of ['watersport', 'mudsport']) { const m = data.Moves[id]; if (!m || !m.condition || !m.condition.onBasePower || process.env.RNB_SPORT_SHOWDOWN) continue;
    const c = Object.assign({}, m.condition), ob = c.onBasePower;
    c.onBasePower = function (bp, attacker, defender, move) { const cm = this.chainModify;
      this.chainModify = function (num, den) { if (Array.isArray(num) && num[0] === 1352 && num[1] === 4096) num = [942, 4096]; return cm.call(this, num, den); };
      try { return ob.call(this, bp, attacker, defender, move); } finally { this.chainModify = cm; } };
    data.Moves[id] = Object.assign({}, m, {condition: c}); }
  // R7 S280 (all30 dbl_300686): R&B Heal Block is single-target (gBattleMoves .target = MOVE_TARGET_SELECTED, rom_moves.tsv 0x0; exp130
  // BattleScript_EffectHealBlock); Showdown gen 9 = allAdjacentFoes. RNB_HEALBLOCK_SPREAD_SHOWDOWN=1 = old.
  if (data.Moves.healblock && !process.env.RNB_HEALBLOCK_SPREAD_SHOWDOWN) data.Moves.healblock = Object.assign({}, data.Moves.healblock, {target: 'normal'});
  // R6 S219 (all-moves smoke dbl_300000, fix/scen/r6ally.json): R&B (exp 1.3.0) Ally Switch only prints its message: BattleScript_EffectAllySwitch =
  // attackcanceler/accuracycheck/attackstring/ppreduce/jumpifnoally -> ButItFailed / animation / message, no position swap. RNB_ALLYSWITCH_SHOWDOWN=1 = old.
  if (data.Moves.allyswitch && !process.env.RNB_ALLYSWITCH_SHOWDOWN) data.Moves.allyswitch = Object.assign({}, data.Moves.allyswitch, {onPrepareHit: undefined,
    onHit(pokemon) { const al = pokemon.side.active.find(p => p && p !== pokemon && !p.fainted && p.hp > 0);
      if (!al) { this.add('-fail', pokemon, 'move: Ally Switch'); this.attrLastMove('[still]'); return this.NOT_FAIL; } }});
  // R6 S220: Mirror Move reads the user's lastTakenMove (recorded in installActionHooks)
  if (data.Moves.mirrormove && !process.env.RNB_MIRROR_SHOWDOWN) data.Moves.mirrormove = Object.assign({}, data.Moves.mirrormove, {onTryHit(target, pokemon) {
    let m = pokemon.__rnbLTM;
    if (!m) { const L = Object.keys(pokemon.__rnbLTMFrom || {}).sort().map(k => pokemon.__rnbLTMFrom[k]).filter(Boolean); if (!L.length) return false; m = L.length === 1 ? L[0] : this.sample(L); }
    this.actions.useMove(m, pokemon); return null; }});   // target: GetMoveTarget(NO_TARGET_OVERRIDE) = SetRandomTarget (rtarget) for a selected-target move
  // R6 (director note): battle.__rnbMagnitudeBP = the last Magnitude BP (10..150; gBattleStruct->magnitudeBasePower). The ROM rolls in
  // Cmd_magnitudedamagecalculation right after attackcanceler/ppreduce (before the accuracy check), like Showdown's onModifyMove.
  if (data.Moves.magnitude) { const mg = data.Moves.magnitude, mm1 = mg.onModifyMove;
    data.Moves.magnitude = Object.assign({}, mg, {onModifyMove(move, pokemon, target) { const r = mm1.call(this, move, pokemon, target); this.__rnbMagnitudeBP = move.basePower; return r; }}); }
  // R6 S221 (all-moves smoke rnd_300035, fix/scen/r6eject.json): BattleScript_EjectButtonActivates (also Eject Pack) ends with
  // `switchineffects BS_SCRIPTING`; SetDmgHazardsBattlescript then takes BattleScript_DmgHazardsOnFaintedBattler: the Spikes / Stealth Rock
  // damage computed for the ENTERING mon is dealt to gBattlerFainted, which HandleFaintedMonActions' case-1 loop leaves at gBattlersCount-1
  // (the AI's last slot: b1 singles, b3 doubles). Toxic Spikes / Sticky Web still act on the entering mon. RNB_EJECT_HAZARD_SHOWDOWN=1 = old.
  for (const id of ['spikes', 'stealthrock']) { const m = data.Moves[id]; if (!m || !m.condition || !m.condition.onSwitchIn || process.env.RNB_EJECT_HAZARD_SHOWDOWN) continue;
    const c = Object.assign({}, m.condition), osi = c.onSwitchIn;
    c.onSwitchIn = function (pokemon) {
      if (!pokemon.__rnbEjectIn) return osi.call(this, pokemon);
      const n = this.sides.length * this.sides[0].active.length, vb = n - 1, victim = this.sides[vb & 1].active[vb >> 1];
      const d0 = this.damage; this.damage = function (amt, tgt, src, eff) { if (!victim || victim.fainted || victim.hp <= 0) return 0; return d0.call(this, amt, victim, src, eff); };
      try { return osi.call(this, pokemon); } finally { this.damage = d0; } };
    data.Moves[id] = Object.assign({}, m, {condition: c}); }
  // R6 S222 (all-moves smoke dbl_300003, fix/scen/r6fling.json): a flung BERRY has no effect on the target in R&B (Salac/Liechi no boost,
  // Sitrus/Oran no heal, Lum/Cheri no cure; the berry is still gone); Showdown makes the target eat it. Flame Orb / Toxic Orb / Light Ball /
  // Poison Barb / King's Rock / White Herb effects match. RNB_FLING_BERRY_SHOWDOWN=1 = old.
  if (data.Moves.fling && !process.env.RNB_FLING_BERRY_SHOWDOWN) { const fl = data.Moves.fling, ph0 = fl.onPrepareHit;
    data.Moves.fling = Object.assign({}, fl, {onPrepareHit(target, source, move) { const it = source.getItem(); const r = ph0.call(this, target, source, move);
      if (it && it.isBerry && r !== false) delete move.onHit; return r; }}); }
  // R6 S224 (dev20 rnd_200840, fix/scen/r6ssap.json): Strength Sap into HYPER CUTTER heals nothing (ChangeStatBuffs' stat-specific ability
  // branch ends the move before BattleScript_StrengthSapHp); Clear Body / Mist / Mirror Armor still heal (ROM 341). Showdown heals anyway.
  // RNB_SSAP_SHOWDOWN=1 = old.
  if (data.Moves.strengthsap && !process.env.RNB_SSAP_SHOWDOWN) data.Moves.strengthsap = Object.assign({}, data.Moves.strengthsap, {onHit(target, source) {
    if (target.boosts.atk === -6) return false;
    const atk = target.getStat('atk', false, true);
    const before = target.boosts.atk;
    const success = this.boost({atk: -1}, target, source, null, false, true);
    if (!success && target.boosts.atk === before && target.hasAbility('hypercutter') && !source.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) return false;
    return !!(this.heal(atk, source, target) || success); }});
  // R6 S229 (dev20 rnd_205232, fix/scen/r6protbypass.json): these scripts use `accuracycheck ..., NO_ACC_CALC_CHECK_LOCK_ON`, which tests
  // JumpIfMoveAffectedByProtect(0) (move 0 has no protect flag -> never protected) and ignores the MISSED flag attackcanceler set for a
  // Protect: commands that do not check gMoveResultFlags then still act (Yawn lands through Protect; Heart Swap / Topsy-Turvy swap/invert
  // stages); HP changes (Pain Split, Heal Pulse: datahpupdate skips on NO_EFFECT), Skill Swap and the OHKO moves stay blocked (ROM-checked:
  // Horn Drill, Pain Split, Skill Swap, Foresight-equivalent). No accuracy roll either. RNB_NOACC_PROTECT_SHOWDOWN=1 = old.
  if (!process.env.RNB_NOACC_PROTECT_SHOWDOWN) for (const id of ['yawn', 'heartswap', 'powerswap', 'guardswap', 'speedswap', 'powersplit', 'guardsplit', 'topsyturvy', 'powder', 'telekinesis', 'mimic', 'foresight', 'odorsleuth']) {
    const m = data.Moves[id]; if (!m) continue;
    data.Moves[id] = Object.assign({}, m, {accuracy: true, flags: Object.assign({}, m.flags, {protect: 0})}); }
  // R6 S235 (dev20 dbl_200553, fix/scen/r6pspot.json): the ROM computes a spread move's damage target by target, so once the attacker's ally
  // (Power Spot / Battery / Steely Spirit holder) is KO'd by the same move (an earlier target), the later targets' damage no longer gets its
  // boost (Surf: Metagross 46 not 58). battle.__rnbSpreadDying = KOs of this move so far. RNB_ALLYBOOST_SPREAD_SHOWDOWN=1 = old.
  for (const id of ['powerspot', 'battery', 'steelyspirit']) { const a = data.Abilities[id]; if (!a || process.env.RNB_ALLYBOOST_SPREAD_SHOWDOWN) continue;
    const o = {}; for (const k of ['onAllyBasePower', 'onAllyModifyAtk', 'onAllyModifySpA']) if (a[k]) { const f = a[k];
      o[k] = function (...args) { const h = this.effectState && this.effectState.target; if (h && this.__rnbSpreadDying && this.__rnbSpreadDying.has(h)) return; return f.apply(this, args); }; }
    data.Abilities[id] = Object.assign({}, a, o); }
  // R6 S239 (dev20 dbl_200998, fix/scen/r6mburst.json): Cmd_metalburstdamagecalculator takes the PHYSICAL record first (last physical hit this
  // turn: gProtectStructs.physicalDmg/physicalBattlerId; used when that attacker is a live foe), else the special one; 150/100 floored.
  // Showdown uses the last hit of either kind. RNB_MBURST_SHOWDOWN=1 = old.
  if (data.Moves.metalburst && !process.env.RNB_MBURST_SHOWDOWN) { const mb = data.Moves.metalburst, tr0 = mb.onTry;
    const pick = (battle, p) => { const L = (p.attackedBy || []).filter(a => a.thisTurn && a.damage > 0);
      for (const cat of ['Physical', 'Special']) { const e = L.filter(a => battle.dex.moves.get(a.move).category === cat).pop();
        const occ = e && battle.getAtSlot(e.slot);   // the BATTLER (slot) of the record: a Volt Switch user's replacement counts (rnd_40321)
        if (e && occ && occ.side !== p.side && occ.hp > 0 && !occ.fainted) return e; }
      return null; };
    data.Moves.metalburst = Object.assign({}, mb, {
      damageCallback(pokemon) { const e = pick(this, pokemon); return e ? Math.max(1, Math.floor(e.damage * 150 / 100)) : 0; },
      onTry(source, ...a) { if (!pick(this, source)) return false; return tr0 ? tr0.call(this, source, ...a) : undefined; },
      onModifyTarget(targetRelayVar, source) { const e = pick(this, source); if (e) targetRelayVar.target = this.getAtSlot(e.slot); }}); }
  // R6 S241 (dev20 dbl_201108, fix/scen/r6wring.json): EFFECT_WRING_OUT base power = 120 * hp / maxHP (integer division; battle_util.c l.8395);
  // Showdown's 4096-scaled formula gave 41 instead of 42 at 70/200. RNB_WRING_SHOWDOWN=1 = old.
  for (const id of ['wringout', 'crushgrip']) { const m = data.Moves[id]; if (!m || process.env.RNB_WRING_SHOWDOWN) continue;
    data.Moves[id] = Object.assign({}, m, {basePowerCallback(pokemon, target) { return Math.max(1, Math.floor(120 * target.hp / target.maxhp)); }}); }
  // R6 S242 (dev20 dbl_201637, fix/scen/r6laserfocus.json): Laser Focus used again while active (Cmd_setuserstatus3: already set -> fails)
  // does not refresh the timer: T1 + T2 Laser Focus -> expired at T2's end, no T3 crit. Showdown's onRestart refreshes. RNB_LF_SHOWDOWN=1 = old.
  if (data.Moves.laserfocus && data.Moves.laserfocus.condition && !process.env.RNB_LF_SHOWDOWN) {
    const lf = data.Moves.laserfocus; data.Moves.laserfocus = Object.assign({}, lf, {condition: Object.assign({}, lf.condition, {onRestart() { return false; }})}); }
  // R6 S245 (dev20 dbl_201877, fix/scen/r6mirrorarmor.json): a damaging move's stat-drop secondary (Razor Shell / Icy Wind / Crunch) into
  // Mirror Armor is simply blocked: no drop and no reflection (status moves like Screech still bounce). RNB_MARMOR_SHOWDOWN=1 = old.
  if (data.Abilities.mirrorarmor && !process.env.RNB_MARMOR_SHOWDOWN) { const ma = data.Abilities.mirrorarmor, tb = ma.onTryBoost;
    data.Abilities.mirrorarmor = Object.assign({}, ma, {onTryBoost(boost, target, source, effect) {
      if (source && target !== source && boost && effect && effect.effectType === 'Move' && effect.category !== 'Status') {
        for (const b in boost) if (boost[b] < 0) delete boost[b]; return; }
      return tb.call(this, boost, target, source, effect); }}); }
  // R6 S250 (all30 rnd_300202/300841/300963, fix/scen/r6teleport.json): an AI (opponent) Teleport does not switch: it takes the
  // run-away branch and ENDS the battle (ROM gBattleOutcome 10 = B_OUTCOME_MON_TELEPORTED, no further turns); the player's Teleport switches
  // out as in Showdown. (Trapped AI: getifcantrunfrombattle -> fails.) RNB_TELEPORT_SHOWDOWN=1 = old.
  if (data.Moves.teleport && !process.env.RNB_TELEPORT_SHOWDOWN) { const tp = data.Moves.teleport, ot = tp.onTry;
    data.Moves.teleport = Object.assign({}, tp, {onTry(source, ...a) {
      if (source && source.side && source.side.n === 1) {
        if (this.gameType === 'doubles') return false;   // doubles (all30 dbl_300695): nothing happens, the battle goes on
        if (!source.side.pokemon.some(q => q !== source && !q.isActive && q.hp > 0)) return false;   // no bench (all30 rnd_300497): fails
        if (source.volatiles['trapped'] || source.volatiles['partiallytrapped'] || source.side.foe.active.some(f => f && !f.fainted && (f.hasAbility('shadowtag') || (f.hasAbility('arenatrap') && source.isGrounded())))) return false;
        this.add('-message', source.name + ' teleported away (R&B: battle over)'); this.__rnbTeleportEnd = true; this.win(this.p1); return null; }
      return ot ? ot.call(this, source, ...a) : undefined; }}); }
  // R6 S251 (all30 rnd_301840; exp130 Cmd_tryswapitems): Trick / Switcheroo fail when either battler lost an item to Knock Off this battle
  // (gWishFutureKnock.knockedOffMons, same flag as S140). RNB_TRICK_KNOCK_SHOWDOWN=1 = old.
  for (const id of ['trick', 'switcheroo']) { const m = data.Moves[id]; if (!m || process.env.RNB_TRICK_KNOCK_SHOWDOWN) continue; const th = m.onTryImmunity, tr = m.onTryHit;
    data.Moves[id] = Object.assign({}, m, {onTryHit(target, source, move) { if (source.__rnbKnockedOff || target.__rnbKnockedOff) return false; return tr ? tr.call(this, target, source, move) : undefined; }}); }
  // R6 S254 (all30 dbl_300393; exp130 MOVEEND_EJECT_BUTTON needs IsBattlerAlive(gBattlerAttacker)): an Eject Button does not activate when the
  // attacker has fainted by then (Explosion user, recoil / Rocky Helmet KO; a Life Orb KO comes after). RNB_EJECTBTN_SHOWDOWN=1 = old.
  if (data.Items.ejectbutton && !process.env.RNB_EJECTBTN_SHOWDOWN) { const eb = data.Items.ejectbutton, f = eb.onAfterMoveSecondary;
    if (f) data.Items.ejectbutton = Object.assign({}, eb, {onAfterMoveSecondary(target, source, move) { if (source && (source.hp <= 0 || source.fainted)) return;
      // R7 S289 (heldA rnd_500742): a hit absorbed by Disguise deals no damage -> TARGET_TURN_DAMAGED false -> no Eject Button
      if (!process.env.RNB_EJECTBTN_DISG_SHOWDOWN && move && move.__rnbDisg && move.__rnbDisg.includes(rnbBid(target))) return;
      return f.call(this, target, source, move); }}); }
  // R6 S256 (sweep swm_420030 / swa_420142, fix/scen/r6leftsteal.json): Leftovers stolen by Pickpocket heal the thief TWICE at that turn's end
  // (ROM 85 -> 105 -> 125; Thief-stolen Leftovers heal once). Mechanism not traced (CODE PATH unknown; empirical). RNB_PP_LEFTO_SHOWDOWN=1 = old.
  if (data.Items.leftovers && data.Items.leftovers.onResidual && !process.env.RNB_PP_LEFTO_SHOWDOWN) { const lo = data.Items.leftovers, f = lo.onResidual;
    data.Items.leftovers = Object.assign({}, lo, {onResidual(pokemon, ...a) { const r = f.call(this, pokemon, ...a);
      if (pokemon.__rnbPPTurn === this.turn && pokemon.hp > 0) { pokemon.__rnbPPTurn = -1; f.call(this, pokemon, ...a); } return r; }}); }
  // R6 S257 (sweep swm_420033; exp130 battle_util.c l.8485): Fusion Bolt / Fusion Flare double iff gLastUsedMove (the last move ANY battler
  // used far enough to print its attack string, kept across turns; MOVEEND_UPDATE_LAST_MOVES) is the other fusion move: no same-turn check.
  // battle.__rnbLastUsedMove is set from the move log line (installActionHooks). RNB_FUSION_SHOWDOWN=1 = old.
  for (const [id, other] of [['fusionbolt', 'fusionflare'], ['fusionflare', 'fusionbolt']]) { const m = data.Moves[id]; if (!m || process.env.RNB_FUSION_SHOWDOWN) continue;
    data.Moves[id] = Object.assign({}, m, {onBasePower(basePower) { if (this.__rnbLastUsedMove === other) return this.chainModify(2); }}); }
  // R6 S212 (fresh16 dbl_160022, fix/scen/r6seed.json): the end-of-turn Leech Seed drain absorbed by Disguise (0 HP lost) still heals the
  // seeder 1 HP: BattleScript_LeechSeedTurnDrain copies gHpDealt (0) and DMG_BIG_ROOT = GetDrainedBigRootHp turns 0 into 1 (not with Liquid
  // Ooze, which skips DMG_BIG_ROOT). Showdown heals only a nonzero drain. R6 S213: DMG_BIG_ROOT = GetDrainedBigRootHp(gBattlerAttacker) and
  // gBattlerAttacker is the SEEDED battler at ENDTURN_LEECH_SEED: its Big Root boosts the heal, the seeder's does not. RNB_SEED_DISG_SHOWDOWN=1 = old.
  if (data.Moves.leechseed && data.Moves.leechseed.condition && !process.env.RNB_SEED_DISG_SHOWDOWN) {
    const ls = data.Moves.leechseed, c = Object.assign({}, ls.condition);
    c.onResidual = function (pokemon) {
      const target = this.getAtSlot(pokemon.volatiles['leechseed'].sourceSlot);
      if (!target || target.fainted || target.hp <= 0) return;
      // W8b (held-out heldB rnd_510161): a seeded mon already KO'd this end of turn (Black Sludge before ENDTURN_LEECH_SEED) drains nothing and
      // the seeder gets no S212 1-HP heal (ROM 119 stays 119; this wrapper's damage() returned 0 -> healed 1). RNB_SEED_FAINTED_HEAL=1 = old.
      if ((pokemon.fainted || pokemon.hp <= 0) && !process.env.RNB_SEED_FAINTED_HEAL) return;
      const damage = this.damage(pokemon.baseMaxhp / 8, pokemon, target);
      if (typeof damage !== 'number') return;
      // DMG_BIG_ROOT reads gBattlerAttacker = the SEEDED battler's Big Root (r6seed_br_seeded 174 vs r6seed_br_seeder_plain 157)
      const ooze = pokemon.hasAbility('liquidooze');
      let h = damage; if (!ooze) { if (pokemon.hasItem('bigroot')) h = Math.floor(h * 1300 / 1000); if (h === 0) h = 1; }
      if (h) this.heal(h, target, pokemon);
    };
    data.Moves.leechseed = Object.assign({}, ls, {condition: c});
  }
  // ROM-DIFF (2026-10-18, fresh dbl_10041: Zangoose's Retaliate NOT doubled because Staraptor fainted earlier that same turn): Retaliate doubles
  // iff gSideTimers[side].retaliateTimer == 1 (= 2 at a faint, -1 at each end of turn: a faint LAST turn and none yet THIS turn).
  if (data.Moves.retaliate && !process.env.RNB_RETALIATE_SHOWDOWN) data.Moves.retaliate = Object.assign({}, data.Moves.retaliate, {onBasePower(basePower, pokemon) {
    if (pokemon.side.__rnbRetalTimer === 1) return this.chainModify(2);   // W8 ROM probes win/probes/w8/ret*.json: doubled on the 1st turn after the faint only (61/31/31)
  }});
  // ROM-DIFF (2026-10-18, fresh dbl_10162: Jellicent's Hydro Pump at Cramorant was NOT pulled to its own ally's Storm Drain): ROM redirection
  // (1.3 HandleAction_UseMove) only considers battlers on the other side; Showdown also redirects an ally's move. RNB_REDIRECT_SHOWDOWN=1 = old.
  for (const id of ['stormdrain', 'lightningrod']) {
    const a = data.Abilities[id]; if (!a || !a.onAnyRedirectTarget || process.env.RNB_REDIRECT_SHOWDOWN) continue;
    const f0 = a.onAnyRedirectTarget;
    data.Abilities[id] = Object.assign({}, a, {onAnyRedirectTarget(target, source, source2, move) {
      if (source && this.effectState.target && source.side === this.effectState.target.side) return;
      return f0.call(this, target, source, source2, move);
    }});
  }
  // ROM-DIFF (2026-10-18, w4 dbl_224, fix/scen/iceface.json): a hit absorbed by Ice Face has no further effect for the attacker (Close Combat:
  // no self drops). Disguise keeps the drops (identical). RNB_ICEFACE_SHOWDOWN=1 = old.
  if (data.Abilities.iceface && !process.env.RNB_ICEFACE_SHOWDOWN) {
    const a = data.Abilities.iceface, d0 = a.onDamage;
    data.Abilities.iceface = Object.assign({}, a, {onDamage(damage, target, source, effect) {
      const r = d0.call(this, damage, target, source, effect);
      if (r === 0 && effect && effect.effectType === 'Move') { effect.__rnbIceFace = true; (effect.__rnbIceFaceT = effect.__rnbIceFaceT || []).push(rnbBid(target)); }
      return r;
    }});
  }
  // ROM-DIFF (2026-10-18, fresh rnd_10071 / rnd_10432 / rnd_10299): Knock Off removes the item even when the hit lands on a Substitute, and
  // even when the attacker faints from the target's Iron Barbs / Rocky Helmet during the hit. Showdown needs a real hit + a live attacker.
  // Done in the spreadDamage hook (knockoff.__rnbKnock) + onAfterSubDamage. RNB_KNOCKOFF_SHOWDOWN=1 = old.
  if (data.Moves.knockoff && !process.env.RNB_KNOCKOFF_SHOWDOWN) {
    const m = Object.assign({}, data.Moves.knockoff); delete m.onAfterHit;
    m.__rnbKnock = true;
    m.onAfterSubDamage = function (damage, target, source) { rnbKnock(this, target, source); };
    data.Moves.knockoff = m;
  }
  // ROM-DIFF (2026-10-18, coverage D018/I039: Kingdra Surf in rain): the weather damage modifier checks the ATTACKER's Utility Umbrella
  // (CalcFinalDmg IsBattlerWeatherAffected(battlerAtk)); Showdown checks the defender's. RNB_UMBRELLA_SHOWDOWN=1 = old.
  if (!process.env.RNB_UMBRELLA_SHOWDOWN) for (const [id, boost, cut] of [['raindance', 'Water', 'Fire'], ['primordialsea', 'Water', 'Fire'], ['sunnyday', 'Fire', 'Water'], ['desolateland', 'Fire', 'Water']]) {
    const c = data.Conditions[id]; if (!c || !c.onWeatherModifyDamage) continue;
    data.Conditions[id] = Object.assign({}, c, {onWeatherModifyDamage(damage, attacker, defender, move) {
      if (attacker.effectiveWeather() !== id) return;
      if (move.type === boost) return this.chainModify(1.5);
      if (move.type === cut) return this.chainModify(0.5);
    }});
  }
  // ROM-DIFF (2026-10-18, coverage I013: Earthquake into Iron Ball Skarmory 2x (Steel), Yanmega 0.5x (Bug)): a grounded Flying type only
  // loses the Flying immunity (MulByTypeEffectiveness 'Ground vs grounded Flying 0 -> 1'); Showdown's Iron Ball makes the whole hit neutral.
  if (data.Items.ironball && !process.env.RNB_IRONBALL_SHOWDOWN) data.Items.ironball = Object.assign({}, data.Items.ironball, {onEffectiveness(typeMod, target, type, move) {
    if (!target || target.volatiles['ingrain'] || target.volatiles['smackdown'] || this.field.getPseudoWeather('gravity')) return;
    if (move.type === 'Ground' && type === 'Flying') return 0;
  }});
  // ---- coverage batch (2026-10-18, fix/coverage_a.tsv / coverage_b.tsv rows) ----
  // I015 Fling power from the ROM item table (rom_items.tsv flingPower; Big Nugget 30, Showdown 130)
  if (!process.env.RNB_FLING_SHOWDOWN) try {
    const rows = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'docs', 'rom_re', 'tables', 'rom_items.tsv'), 'utf8').trim().split('\n').map(l => l.split('\t'));
    const H = rows.shift(), iN = H.indexOf('name'), iF = H.indexOf('flingPower');
    const ids = Object.keys(data.Items);
    for (const r of rows) {
      const k = D.toID(r[iN]), fp = +r[iF]; if (!k || !fp) continue;
      const c = ids.filter(id => id.startsWith(k)); if (c.length !== 1) continue;
      const it = data.Items[c[0]]; if (it.fling && it.fling.basePower !== fp) data.Items[c[0]] = Object.assign({}, it, {fling: Object.assign({}, it.fling, {basePower: fp})});
    }
  } catch (e) {}
  // A020 Incinerate burns the berry/gem even through Sticky Hold
  if (data.Moves.incinerate && !process.env.RNB_INCINERATE_SHOWDOWN) data.Moves.incinerate = Object.assign({}, data.Moves.incinerate, {onHit(pokemon, source) {
    const item = pokemon.getItem();
    if ((item.isBerry || item.isGem) && pokemon.item) { pokemon.item = ''; pokemon.itemState = {id: '', target: pokemon}; this.add('-enditem', pokemon, item.name, '[from] move: Incinerate'); }
  }});
  // A017 Magic Guard does not stop Powder's explosion or Innards Out
  if (data.Abilities.magicguard && !process.env.RNB_MAGICGUARD_SHOWDOWN) { const mg = data.Abilities.magicguard, d0 = mg.onDamage;
    data.Abilities.magicguard = Object.assign({}, mg, {onDamage(damage, target, source, effect) { if (effect && (effect.id === 'powder' || effect.id === 'innardsout')) return;
      // R6 S230 (dev20 rnd_205816, fix/scen/r6mgbarbs.json): Rough Skin / Iron Barbs have no Magic Guard check (exp130 battle_util.c l.5465)
      if (effect && ['roughskin', 'ironbarbs'].includes(effect.id) && !process.env.RNB_MG_BARBS_SHOWDOWN) return; return d0.call(this, damage, target, source, effect); }}); }
  // M003 Burn Up / Triple Axel cost 2 PP per use; with 1 PP left the use spends it and fails
  for (const id of (process.env.RNB_PP2_GENERIC_OFF ? ['burnup', 'tripleaxel'] : ['burnup'])) { const m = data.Moves[id]; if (!m || process.env.RNB_PP2_SHOWDOWN) continue;
    const t0 = m.onTryMove;
    data.Moves[id] = Object.assign({}, m, {onTryMove(pokemon, target, move) {
      const ms = pokemon.getMoveData(move.id);
      // R3 S171 (cov_b_pp_burnup T5): a Burn Up that fails the Fire-type check spends only 1 PP (the 2nd PP goes with the working path)
      if (id === 'burnup' && !process.env.RNB_PP2_BURNUP_ALL && !pokemon.hasType('Fire')) return t0 ? t0.call(this, pokemon, target, move) : undefined;
      // S205: Burn Up's 2nd attackcanceler (EffectHit 0x08336f8e): pp 0 -> BattleScript_NoPPForMove; else the 2nd ppreduce takes 1 + Pressure
      if (ms && !move.isExternal) { if (ms.pp <= 0) { this.add('-fail', pokemon); return null; }
        const pr = !process.env.RNB_PP2_GENERIC_OFF && target && target !== pokemon && target.hp && target.hasAbility('pressure') ? 1 : 0; ms.pp = Math.max(0, ms.pp - 1 - pr); }
      return t0 ? t0.call(this, pokemon, target, move) : undefined;
    }}); }
  // X011 / M012 Wide Guard does not block terrain-boosted Expanding Force (its table target is single)
  if (data.Moves.wideguard && data.Moves.wideguard.condition && !process.env.RNB_WIDEGUARD_SHOWDOWN) { const wg = data.Moves.wideguard, c = Object.assign({}, wg.condition), th = c.onTryHit;
    c.onTryHit = function (target, source, move) { if (move && move.id === 'expandingforce') return; return th.call(this, target, source, move); };
    data.Moves.wideguard = Object.assign({}, wg, {condition: c}); }
  // A053 Disguise also absorbs Iron Barbs / Rough Skin contact damage (breaks, no HP loss)
  if (data.Abilities.disguise && !process.env.RNB_DISGUISE_BARBS_SHOWDOWN) { const dg = data.Abilities.disguise, d0 = dg.onDamage;
    const de0 = dg.onEffectiveness;
    data.Abilities.disguise = Object.assign({}, dg, {onEffectiveness(typeMod, target, type, move) {   // S82: a pierced disguise keeps the real type effectiveness
      if (this.__rnbIgnDisg && !process.env.RNB_DISG_LEAK_OFF) return; return de0 ? de0.call(this, typeMod, target, type, move) : undefined; },
      onDamage(damage, target, source, effect) {
      // R2 S78 (fix/scen/r2disg.json): in R&B ANY passive damage through Cmd_datahpupdate is absorbed (burn, toxic, Leech Seed, sandstorm,
      // Stealth Rock, Iron Barbs / Rough Skin, Jaboca / Rowap, confusion...) except the scripts that set HITMARKER_IGNORE_DISGUISE (1.3:
      // recoil BattleScript_DoRecoil, BattleScript_ItemHurtRet = Life Orb / Black Sludge / Sticky Barb, crash damage, Clangorous Soul, drain).
      const DISG_PIERCE = ['recoil', 'lifeorb', 'blacksludge', 'stickybarb', 'highjumpkick', 'jumpkick', 'clangoroussoul', 'drain', 'mindblown', 'steelbeam'];
      if (effect && effect.effectType !== 'Move' && (process.env.RNB_DISGUISE_PASSIVE_SHOWDOWN ? ['ironbarbs', 'roughskin', 'jabocaberry', 'rowapberry'].includes(effect.id) : !DISG_PIERCE.includes(effect.id)) &&
          ['mimikyu', 'mimikyutotem'].includes(target.species.id) && !target.transformed && !this.effectState.busted && !this.__rnbIgnDisg) {
        this.add('-activate', target, 'ability: Disguise'); this.effectState.busted = true; return 0; }
      // R2 S82 (fix/scen/r2leak2.json): HITMARKER_IGNORE_DISGUISE (set by ItemHealHP_Ret = Leftovers/Black Sludge heal, ItemHurtRet, recoil,
      // drain, crash) is only cleared by HandleAction_ActionFinished -> after an end-of-turn Leftovers/Black Sludge/Sticky Barb tick the next
      // turn's FIRST action pierces Disguise (Sludge Bomb 251->172 with the disguise up). battle.__rnbIgnDisg; RNB_DISG_LEAK_OFF=1 = off.
      if (this.__rnbIgnDisg && effect && effect.effectType === 'Move' && !process.env.RNB_DISG_LEAK_OFF) return damage;
      const r = d0.call(this, damage, target, source, effect);
      if (r === 0 && effect && effect.effectType === 'Move') (effect.__rnbDisg = effect.__rnbDisg || []).push(rnbBid(target));   // Shell Bell: damagedMons set
      return r;
    }}); }
  // coverage A017/M019: Powder's explosion = floor(maxHP/4) (Showdown Math.round)
  if (data.Moves.powder && data.Moves.powder.condition && !process.env.RNB_POWDER_DMG_SHOWDOWN) { const pm = data.Moves.powder, c = Object.assign({}, pm.condition), tm = c.onTryMove;
    c.onTryMove = function (pokemon, target, move) {
      if (move.type === 'Fire') { this.add('-activate', pokemon, 'move: Powder'); const pd = this.damage(Math.floor(pokemon.maxhp / 4)); this.attrLastMove('[still]');
        if (!process.env.RNB_POWDER_ROM_OFF) {
          // R3 S169 (catalogue M005/M019; fix/scen/r3cat_powder.json, cov_b_flareblitz_protect, cov_b_powder_heatwave_b0/b2): BattleScript_MoveUsedPowder
          // ends with `goto BattleScript_MoveEnd`: (a) a spread move then continues with its NEXT target (only the first ROM target is skipped);
          // (b) MOVEEND_RECOIL still runs with savedDmg = the powder damage (gHpDealt): Flare Blitz recoils max(1, dmg/3) and rolls its 10% burn
          // on the (unhit) target via BattleScript_MoveEffectRecoilWithStatus.
          const tg = (this.gameType === 'doubles' && ['allAdjacentFoes', 'allAdjacent'].includes(move.target)) ? pokemon.adjacentFoes().concat(move.target === 'allAdjacent' ? pokemon.adjacentAllies() : []) : [];
          if (tg.length > 1 && pokemon.hp) { move.__rnbPowderSkip = tg.reduce((m, t) => rnbBid(t) < rnbBid(m) ? t : m, tg[0]); return; }
          if (move.recoil && pokemon.hp && typeof pd === 'number' && pd > 0) {
            const t = target && target !== pokemon ? target : null;
            if (!pokemon.hasAbility('rockhead')) this.damage(Math.max(1, Math.floor(pd * (move.recoil[0] === 33 ? 1 : move.recoil[0]) / (move.recoil[0] === 33 ? 3 : move.recoil[1]))), pokemon, pokemon, 'recoil');
            const sec = (move.secondaries || []).find(x => x.status); const self = this;
            const secondaries = function () { return self.random(100) < sec.chance; };   // named frame: harness class 'secondary'
            if (t && t.hp && sec && secondaries()) t.trySetStatus(sec.status, t, move); }   // (source = t: ROM no Synchronize back here)
        }
        return false; }
      return tm ? tm.call(this, pokemon, target, move) : undefined;
    };
    data.Moves.powder = Object.assign({}, pm, {condition: c}); }
  if (!process.env.RNB_PURSUIT_SHOWDOWN) {
    for (const [id, it] of Object.entries(data.Items)) {
      if (it.isGem && it.onSourceTryPrimaryHit) { const f0 = it.onSourceTryPrimaryHit;
        data.Items[id] = Object.assign({}, it, {onSourceTryPrimaryHit(target, source, move) { if (this.__rnbPursuitIntercept) return;
          if (!process.env.RNB_IFGEM_SHOWDOWN && move && move.__rnbIFEarly !== undefined && target && move.__rnbIFEarly === rnbBid(target)) return;   // R7 S293 (heldA dbl_500179): hit blocked by the early Ice Face bust (S244) -> no gem
          return f0.call(this, target, source, move); }}); }
    }
    const lo = data.Items.lifeorb;
    if (lo && lo.onAfterMoveSecondarySelf) { const f1 = lo.onAfterMoveSecondarySelf;
      data.Items.lifeorb = Object.assign({}, lo, {onAfterMoveSecondarySelf(source, target, move) { if (this.__rnbPursuitIntercept) return; if (move && (move.__rnbWS !== undefined || move.__rnbWSNoLO)) return;   // S132, S193
        if (move && RNB_NO_ADJUSTDMG.has(move.id) && !process.env.RNB_NOADJ_SHOWDOWN) return;   // R2 S73: no damagedMons -> no Life Orb
        // R4 S184 (fresh9 rnd_90969: Earthquake into Ice Face -> no Life Orb recoil): an Ice Face-absorbed hit sets no damagedMons bit (exp130 l.2162)
        if (!process.env.RNB_ICEFACE_LO_SHOWDOWN && move && move.__rnbIceFace && move.__rnbIceFaceT && !(move.__rnbHitBidsLO || []).some(b => !move.__rnbIceFaceT.includes(b)) && !move.totalDamage) return;
        // R6 S237 (dev20 dbl_200760, fix/scen/r6lo0.json): damagedMons needs gBattleMoveDamage >= 1 (Cmd_adjustdamage END): a hit that deals 0
        // (Endure / False Swipe on a 1-HP target) gives no Life Orb recoil (Disguise still counts, S184)
        if (!process.env.RNB_LO_ZERO_SHOWDOWN && move && !move.totalDamage && !Object.values(move.__rnbHits || {}).some(v => v > 0) && !(move.__rnbDisg || []).length) return;
        return f1.call(this, source, target, move); }}); }
  }
  // fresh rnd_20704: Gulp Missile does not fire when the hit KOs Cramorant (ROM); Showdown spits anyway. RNB_GULP_SHOWDOWN=1 = old.
  if (data.Abilities.gulpmissile && data.Abilities.gulpmissile.onDamagingHit && !process.env.RNB_GULP_SHOWDOWN) { const g = data.Abilities.gulpmissile, h = g.onDamagingHit;
    data.Abilities.gulpmissile = Object.assign({}, g, {onDamagingHit(damage, target, source, move) { if (!target.hp) return; return h.call(this, damage, target, source, move); }}); }
  // fresh rnd_20302: Stomping Tantrum is not doubled after a turn the user could not move (asleep / flinch / para) -- ROM lastMoveFailed is
  // set only by a move that was used and failed. __rnbCantTurn is set from the '|cant|' log line (installActionHooks). RNB_TANTRUM_SHOWDOWN=1.
  if (data.Moves.stompingtantrum && !process.env.RNB_TANTRUM_SHOWDOWN) data.Moves.stompingtantrum = Object.assign({}, data.Moves.stompingtantrum, {basePowerCallback(pokemon, target, move) {
    if (!process.env.RNB_TANTRUM_LMF_OFF) return pokemon.__rnbLMF ? move.basePower * 2 : move.basePower;   // R5 S198
    return pokemon.moveLastTurnResult === false && pokemon.__rnbCantTurn !== this.turn - 1 ? move.basePower * 2 : move.basePower;
  }});
  // fresh dbl_20168: Lash Out doubles only if a stat of the user fell during THIS turn (static_damage.md); Showdown's statsLoweredThisTurn
  // still counts the battle-start Intimidate on turn 1. __rnbLoweredTurn is set by the Battle.prototype.boost hook. RNB_LASHOUT_SHOWDOWN=1.
  if (data.Moves.lashout && !process.env.RNB_LASHOUT_SHOWDOWN) data.Moves.lashout = Object.assign({}, data.Moves.lashout, {onBasePower(bp, source) {
    if (source.__rnbLoweredTurn === this.turn && this.turn > 0) return this.chainModify(2);
  }});
  // R2 S67 (fresh3 rnd_30260 Kyogre ate Custap at 42/307 although it outsped Golem; 1.3 GetWhoStrikesFirst + CheckQuickClaw_CustapBerryActivation):
  // usedCustapBerry is set whenever SetActionsAndBattlersTurnOrder compares the holder with another battler (pairs where neither action is a
  // switch/item; an empty doubles slot counts) and HasEnoughHpToEatBerry(4) (hp <= max/4, Gluttony max/2, Unnerve blocks); it then always
  // wins priority ties. It is EATEN at turn start iff the holder chose a move other than Focus Punch, is not asleep, not loafing (Truant)
  // and has a usable move (asleep holder: priority without eating = rnd_20181). No 'priority <= 0' gate. RNB_CUSTAP_SHOWDOWN=1 = old.
  if (data.Items.custapberry && !process.env.RNB_CUSTAP_SHOWDOWN) { const c = data.Items.custapberry;
    data.Items.custapberry = Object.assign({}, c, {onFractionalPriority(priority, pokemon, target, move) {
      if (this.midTurn || !pokemon.hp) return;
      if (pokemon.side.foes().some(f => f && !f.fainted && f.hp && f.hasAbility(['unnerve', 'asoneglastrier', 'asonespectrier']))) return;
      if (!(pokemon.hp <= Math.floor(pokemon.maxhp / 4) || (pokemon.hasAbility('gluttony') && pokemon.hp <= Math.floor(pokemon.maxhp / 2)))) return;
      // the ROM AI's scoring at every selection calls GetWhoStrikesFirst(aiBattler, foe, TRUE) for each AI battler, which flags BOTH battlers'
      // Custap (fresh3 rnd_30153 / rnd_30966: eaten on a turn the player switched) -> compared whenever an AI mon is on the field
      let compared = this.sides[1].active.some(q => q && !q.fainted && q.hp);
      if (!compared) for (const sd of this.sides) for (let i = 0; i < sd.active.length; i++) {
        const q = sd.active[i]; if (q === pokemon) continue;
        const a = q && sd.choice && sd.choice.actions.find(x => x.pokemon === q);
        if (!a || !['switch', 'instaswitch', 'revivalblessing'].includes(a.choice)) compared = true;
      }
      if (!compared) return;
      const mid = move && move.id;
      if (mid && mid !== 'focuspunch' && mid !== 'struggle' && pokemon.status !== 'slp' && !pokemon.volatiles.truant) {
        if (pokemon.eatItem(true)) this.add('-activate', pokemon, 'item: Custap Berry', '[consumed]');
      }
      return 0.1;
    }}); }
  // Minior is built as Minior-Meteor (ROM SPECIES_MINIOR = Meteor, sim.js trainerSets / simrun); Shields Down must then drop to the Core
  // form 'Minior' (Showdown uses set.species, which would be Meteor again: rs rnd_449 / rnd_1749)
  if (data.Abilities.shieldsdown) { const sd = data.Abilities.shieldsdown;
    const f = function (pokemon) {
      if (pokemon.baseSpecies.baseSpecies !== 'Minior' || pokemon.transformed || !pokemon.hp) return;
      if (pokemon.hp > pokemon.maxhp / 2) { if (pokemon.species.forme !== 'Meteor') pokemon.formeChange('Minior-Meteor'); }
      else if (pokemon.species.forme === 'Meteor') pokemon.formeChange(/Meteor/.test(pokemon.set.species) ? 'Minior' : pokemon.set.species);
    };
    data.Abilities.shieldsdown = Object.assign({}, sd, {onStart: f, onResidual: f}); }
  // fresh3 rnd_30985: Libero / Protean change the type at move start even when the move then fails (Coaching with no ally): ROM
  // SetTypeBeforeUsingMove; Showdown's onPrepareHit is never reached. RNB_LIBERO_SHOWDOWN=1 = old.
  for (const id of ['libero', 'protean']) { const a = data.Abilities[id]; if (!a || process.env.RNB_LIBERO_SHOWDOWN) continue;
    data.Abilities[id] = Object.assign({}, a, {onPrepareHit: undefined, onBeforeMovePriority: -1, onBeforeMove(pokemon, target, move) {
      // R7 S266 (all30 rnd_300556, fix/scen/r7protfut.json): Future Sight / Doom Desire DO change the type at use (exp130 attackcanceler has no
      // future-move exclusion); RNB_PROTEAN_FUT_SHOWDOWN=1 = old
      if (move.hasBounced || (move.flags['futuremove'] && process.env.RNB_PROTEAN_FUT_SHOWDOWN) || move.sourceEffect === 'snatch' || move.callsMove || move.id === 'struggle') return;
      const type = move.type;
      if (type && type !== '???' && pokemon.getTypes().join() !== type) {
        if (!pokemon.setType(type)) return;
        this.add('-start', pokemon, 'typechange', type, '[from] ability: ' + a.name);
      }
    }}); }
  // Magma Armor blocks crits in R&B (ROM CalcCritChanceStage 0x080563d4: Battle Armor / Shell Armor / Magma Armor)
  if (data.Abilities.magmaarmor) data.Abilities.magmaarmor = Object.assign({}, data.Abilities.magmaarmor, {onCriticalHit: false});
  if (data.Items.bigroot && !process.env.RNB_DRAIN_SHOWDOWN) data.Items.bigroot = Object.assign({}, data.Items.bigroot, {onTryHeal(damage, target, source, effect) {
    if (effect.id === 'leechseed' && !process.env.RNB_SEED_DISG_SHOWDOWN) return;   // R6 S213: the seeded battler's Big Root counts (leechseed onResidual), not the healed seeder's
    if (['drain', 'leechseed', 'ingrain', 'aquaring', 'strengthsap'].includes(effect.id)) return Math.max(1, Math.floor(damage * 1300 / 1000));   // ROM GetDrainedBigRootHp
  }});
  // ROM-DIFF C01 (2026-10-18, w4 D032_*): Mold Breaker / Teravolt / Turboblaze do NOT bypass the crit block (CalcCritChanceStage reads the
  // raw ability): forced crits from Mega Gyarados / Reshiram into Shell Armor Torterra and Excadrill into Magma Armor stayed non-crits.
  // Showdown marks these abilities breakable. (Side effect: Magma Armor's freeze immunity is also unbreakable here; not ROM-checked.)
  for (const id of ['shellarmor', 'battlearmor', 'magmaarmor']) {
    const a = data.Abilities[id]; if (!a) continue;
    data.Abilities[id] = Object.assign({}, a, {flags: Object.assign({}, a.flags, {breakable: 0})});
  }
  // R&B: Primal Kyogre's Heavy Rain stays after Kyogre faints/leaves (Champion Wallace; Josh Joestar + pChal VODs: Swift Swim
  // Barraskewda/Ludicolo/Swampert still doubled and 'even in heavy rain' after Kyogre died). Showdown clears it in onEnd. Added 2026-10-17 (e4_wallace).
  if (data.Abilities.primordialsea) data.Abilities.primordialsea = Object.assign({}, data.Abilities.primordialsea, {onEnd() {}});
  if (D.ROM_MOVES.defendorder && D.ROM_MOVES.defendorder.effect === 'PROTECT') {
    data.Moves.defendorder = Object.assign({}, data.Moves.protect, {num: data.Moves.defendorder.num, name: 'Defend Order', type: 'Bug', priority: 4, pp: 10});
  }
  // ---- move effect changes ----
  // R&B: Explosion / Self-Destruct / Misty Explosion halve the target's Defense. Modelled as double base power
  // (same damage formula up to rounding). Added 2026-09-28 after line F found the sim booms were half strength.
  // ROM-DIFF C15 (2026-10-18, w4 R_selfdestruct_def_boost: Self-Destruct into +1 Def Snorlax ROM 85, 2x-BP model 87): the ROM halves the RAW
  // defending stat BEFORE the stage multiplier (CalcDefenseStat 0x08051744 `defStat >>= 1`); done in installActionHooks getDamage now.
  // RNB_BOOM_2XBP=1 = the old 2x BP model.
  for (const id of ['explosion', 'selfdestruct', 'mistyexplosion']) { if (!data.Moves[id]) continue; const n = Object.assign({}, data.Moves[id]); if (process.env.RNB_BOOM_2XBP) n.basePower = n.basePower * 2; n.rnbHalved = true;
    // ROM-DIFF (2026-10-18, w4 rnd_712: Cloyster Explosion after its only target fainted -> fails, Cloyster stays at 1 HP): with no target the
    // move fails before the user faints (Showdown gen5+ faints the user first). RNB_BOOM_NOTARGET_SHOWDOWN=1 = old.
    if (!process.env.RNB_BOOM_NOTARGET_SHOWDOWN) n.onTryMove = function (source, target, move) {
      if (!source.getMoveTargets(move, target).targets.length) { this.attrLastMove('[notarget]'); this.add('-fail', source); return null; }
    };
    data.Moves[id] = n; }
  for (const id of ['covet', 'thief']) { const n = Object.assign({}, data.Moves[id]); delete n.onAfterHit; data.Moves[id] = n; }
  // Psywave: @pkmn/sim gen9 returns fractional damage (random(50,151)*level/100); ROM = floor(level*(50..150)/100), min 1 (2026-10-23, Allen)
  if (data.Moves.psywave) data.Moves.psywave = Object.assign({}, data.Moves.psywave, {damageCallback(pokemon) { return Math.max(1, Math.floor(this.random(50, 151) * pokemon.level / 100)); }});
  // R&B Moody (Mechanic Changes.txt "Moody can raise acc/eva"; 2026-10-12, r126_dean): gen7 rule = +2 to a random stat among
  // atk/def/spa/spd/spe/accuracy/evasion below +6, then -1 to a different random one above -6. Showdown gen8 skips acc/eva.
  if (data.Abilities.moody) data.Abilities.moody = Object.assign({}, data.Abilities.moody, {onResidual(pokemon) {
    const boost = {}; let stats = [];
    for (const s in pokemon.boosts) if (pokemon.boosts[s] < 6) stats.push(s);
    const plus = stats.length ? this.sample(stats) : undefined;
    if (plus) boost[plus] = 2;
    stats = [];
    for (const s in pokemon.boosts) if (pokemon.boosts[s] > -6 && s !== plus) stats.push(s);
    const minus = stats.length ? this.sample(stats) : undefined;
    if (minus) boost[minus] = -1;
    this.boost(boost, pokemon, pokemon);
  }});
  // R&B bug (docs/bug_list.md:137; 2026-10-12, r126_dean): White Herb after the holder's own Shell Smash restores Def only, NOT SpD.
  // Showdown clears every negative stage. Only the herb's after-move trigger following the holder's Shell Smash is changed.
  if (data.Items.whiteherb) {
    const wh = data.Items.whiteherb;
    data.Items.whiteherb = Object.assign({}, wh, {onAnyAfterMove(user, target, move) {
      const holder = this.effectState.target;
      if (move && move.id === 'shellsmash' && user === holder) {
        if (holder.boosts.def < 0) { this.effectState.boosts = {def: 0}; holder.useItem(); delete this.effectState.boosts; }
        return;
      }
      return wh.onAnyAfterMove.call(this, user, target, move);
    }});
  }
  // Magician (2026-10-10, Tate & Liza heist): the ROM steals only when the hit damaged the target itself; a hit absorbed by a Substitute
  // steals nothing (pChal/SmallAnt in-game). Showdown steals through the sub, so gate it on real damage dealt.
  if (data.Abilities.magician && data.Abilities.magician.onAfterMoveSecondarySelf) {
    const orig = data.Abilities.magician.onAfterMoveSecondarySelf;
    data.Abilities.magician = Object.assign({}, data.Abilities.magician, {onAfterMoveSecondarySelf(source, target, move) {
      if (!move || !move.totalDamage) return;
      if (move.__rnbMagDone === "early") return;   // S209: already ran at the ROM's MOVEEND_MAGICIAN step
      return orig.call(this, source, target, move);
    }});
  }
  // R&B ROM fix 2026-10-10 (aqua g1): Revenge / Avalanche (EFFECT_REVENGE) double when gProtectStructs[atk].physicalBattlerId/specialBattlerId
  // == the target's BATTLER SLOT (1.3 CalcMoveBasePower; ROM identical, docs/rom_re/static_damage.md). Showdown checked the attacking MON,
  // so a mon that came in via the opponent's U-turn/Flip Turn/Volt Switch (or a post-pivot switch) was hit by an undoubled Revenge. Now: slot.
  for (const id of ['revenge', 'avalanche']) {
    if (!data.Moves[id]) continue;
    data.Moves[id] = Object.assign({}, data.Moves[id], {basePowerCallback(pokemon, target, move) {
      const slot = target.getSlot();
      // R2 S115 (fresh2 dbl_20233, ROM Avalanche undoubled after a later Rock Slide): gProtectStructs keeps ONE physical and ONE special
      // attacker id (the LAST one, battle_script_commands.c datahpupdate); BP doubles only if that last physical/special attacker is the target.
      let hit;
      if (process.env.RNB_REVENGE_ANY) hit = pokemon.attackedBy.some(p => p.thisTurn && p.damage > 0 && (p.source === target || p.slot === slot));
      else {
        let ph = null, sp = null;
        for (const p of pokemon.attackedBy) {
          if (!p.thisTurn || !(p.damage > 0) || p.move === 'painsplit') continue;
          const mv = this.dex.moves.get(p.move);
          if (mv.category === 'Physical') ph = p; else if (mv.category === 'Special') sp = p;
        }
        hit = [ph, sp].some(p => p && (p.source === target || p.slot === slot));
      }
      return hit ? move.basePower * 2 : move.basePower;
    }});
  }
  // R2 S117 ROM bug (fresh4 rnd_40285; exp130 BattleScript_EffectPoltergeist = attackcanceler/attackstring/ppreduce/checkpoltergeist/
  // goto HitFromCritCalc, no accuracycheck): Poltergeist never misses although its table accuracy is 90. RNB_POLTERGEIST_ACC=1 = old.
  if (data.Moves.poltergeist && !process.env.RNB_POLTERGEIST_ACC) data.Moves.poltergeist = Object.assign({}, data.Moves.poltergeist, {accuracy: true});
  // R2 S145 (fresh6 rnd_60983: Drifblim's Explosion into Ice Face Eiscue: Eiscue -> Noice, no damage, Drifblim survives): R&B blocks the
  // physical move at the start, before setatkhptozero. Singles / every target an Ice Face Eiscue only. RNB_ICEFACE_EXPLODE_SHOWDOWN=1 = old.
  for (const id of ['explosion', 'selfdestruct']) { const m0 = data.Moves[id]; if (!m0 || process.env.RNB_ICEFACE_EXPLODE_SHOWDOWN) continue; const tm0 = m0.onTryMove;
    data.Moves[id] = Object.assign({}, m0, {onTryMove(pokemon, target, move) {
      const foes = pokemon.side.foe.active.filter(p => p && p.hp && !p.fainted);
      // R6 S217 (fresh17 dbl_170291, fix/scen/r6xiceface.json + r6xiceface1.json): the start check looks only at the FIRST target of the
      // Explosion loop (lowest battler id among all live targets, partner included, whatever target was chosen): an Ice Face Eiscue there busts;
      // the move is blocked only when it is the ONLY target (singles, 1v1); otherwise the move goes on, that Eiscue is hit as Noice, and Ice Face
      // blocks nothing inside the loop (a later Eiscue target is hit in Ice form and stays Ice). RNB_XIF_DOUBLES_SHOWDOWN=1 = the R2 model.
      if (this.gameType === 'doubles' && !process.env.RNB_XIF_DOUBLES_SHOWDOWN) {
        const tg = foes.concat(pokemon.side.active.filter(p => p && p !== pokemon && p.hp && !p.fainted)).sort((a, b) => rnbBid(a) - rnbBid(b));
        const f = tg[0];
        if (f && f.species.id === 'eiscue' && f.hasAbility('iceface') && !f.transformed && !pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) {
          this.add('-activate', f, 'ability: Ice Face'); f.formeChange('Eiscue-Noice', this.dex.abilities.get('iceface'), true);
          if (tg.length === 1) { this.attrLastMove('[still]'); return false; } }
        move.__rnbIFOff = true;
        return tm0 ? tm0.call(this, pokemon, target, move) : undefined;
      }
      if (foes.length && foes.every(p => p.species.id === 'eiscue' && p.hasAbility('iceface') && !pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze']))) {
        this.add('-activate', foes[0], 'ability: Ice Face'); for (const f of foes) f.formeChange('Eiscue-Noice', this.dex.abilities.get('iceface'), true);
        this.attrLastMove('[still]'); return false; }
      return tm0 ? tm0.call(this, pokemon, target, move) : undefined; }}); }
  // R2 S143 (fresh6 rnd_60718: Memento into Bright Powder hit despite a forced miss; exp130 BattleScript_EffectMemento has no accuracycheck)
  if (data.Moves.memento && !process.env.RNB_MEMENTO_ACC) data.Moves.memento = Object.assign({}, data.Moves.memento, {accuracy: true});
  // R4 S195 (dev15 dbl_150145: Memento into a Protecting Swellow -> Jumpluff fainted anyway): BattleScript_MementoTargetProtect /
  // _PrintNoEffect (Substitute) still run setatkhptozero + tryfaintmon (exp130 battle_scripts_1.s l.5439-5485): the user faints even when blocked
  if (data.Moves.memento && !process.env.RNB_MEMENTO_PROTECT_SHOWDOWN) data.Moves.memento = Object.assign({}, data.Moves.memento, {selfdestruct: 'always'});
  // R7 S267 (all30 rnd_300556, fix/scen/r7fut.json, r7fut2.json): R&B snapshots the user's battle state when Future Sight / Doom Desire is used
  // and swaps it in for the hit (ROM poll: the user's stat stages jump to the use-time values for the hit and back afterwards): the hit uses the
  // USE-time stat stages (later Calm Minds / Haze ignored) and the use-time types (Protean STAB kept). RNB_FUT_SNAP_SHOWDOWN=1 = old.
  if (!process.env.RNB_FUT_SNAP_SHOWDOWN && data.Conditions.futuremove && data.Conditions.futuremove.onEnd) {
    for (const id of ['futuresight', 'doomdesire']) { const m = data.Moves[id]; if (!m || !m.onTry) continue; const ot = m.onTry;
      data.Moves[id] = Object.assign({}, m, {onTry(source, target, ...a) { const r = ot.call(this, source, target, ...a);
        const sc = target && target.side.slotConditions[target.position] && target.side.slotConditions[target.position]['futuremove'];
        if (r !== false && sc && sc.source === source && !sc.__rnbSnap) sc.__rnbSnap = {boosts: Object.assign({}, source.boosts), types: source.types.slice(), added: source.addedType, status: source.status, hp: source.hp, item: source.item};
        return r; }}); }
    const fm = data.Conditions.futuremove, oe = fm.onEnd;
    data.Conditions.futuremove = Object.assign({}, fm, {onEnd(target, ...a) { const d = this.effectState, src = d && d.source, sn = d && d.__rnbSnap;
      if (!src || !sn) return oe.call(this, target, ...a);
      const cur = {boosts: Object.assign({}, src.boosts), types: src.types, added: src.addedType, status: src.status, hp: src.hp, item: src.item};
      // (status1 swapped too: rnd_301120; HP too: cv T010 178 -> 89 -> 178, only visible: the hit does not read the user's HP)
      const live = src.hp > 0 && src.isActive;
      Object.assign(src.boosts, sn.boosts); src.types = sn.types.slice(); src.addedType = sn.added; if (live) { src.status = sn.status; if (!process.env.RNB_FUT_SNAP_NOHP && sn.hp) src.hp = sn.hp; if (!process.env.RNB_FUT_SNAP_NOITEM && sn.item !== undefined && !(src.usedItemThisTurn && toIDl(src.lastItem) === sn.item)) src.item = sn.item; }   /* (a berry eaten this turn is removed only after the hit in the ROM: dev31 rnd_310045) */   // (item too: heldA dbl_500266)
      try { return oe.call(this, target, ...a); } finally { Object.assign(src.boosts, cur.boosts); src.types = cur.types; src.addedType = cur.added; if (live) { src.status = cur.status; src.hp = cur.hp; src.item = cur.item; } } }}); }
  // R7 S270 (all30 rnd_301295): exp130 BattleTurnPassed runs HandleFaintedMonActions BEFORE HandleWishPerishSongOnTurnEnd -> a Future Sight /
  // Doom Desire whose target slot fainted earlier in the turn hits the REPLACEMENT after it is sent in. Defer the hit (endTurn hook below).
  if (!process.env.RNB_FUT_REPL_SHOWDOWN && data.Conditions.futuremove && data.Conditions.futuremove.onEnd) { const fm = data.Conditions.futuremove, oe = fm.onEnd; globalThis.__rnbFutEnd = oe;   // a restored checker snapshot loses the fn in __rnbFSPending
    data.Conditions.futuremove = Object.assign({}, fm, {onEnd(target, ...a) {
      if (target && target.fainted && target.side.pokemon.some(p => p.hp > 0 && !p.fainted && !p.isActive) && !this.__rnbFSRun) {
        (this.__rnbFSPending = this.__rnbFSPending || []).push({side: target.side, pos: target.position, state: this.effectState, fn: oe}); return; }
      return oe.call(this, target, ...a); }}); }
  // R7 S273 (all30 rnd_301697, fix/scen/r7ep.json ai_alone): ItemBattleEffects' Eject Pack path (battle_util, non-move stat drops such as the
  // battle-start Intimidate) has no jumpifcantswitch: an AI holder with nothing to switch to still uses it and "switches" to itself (stages
  // reset to 0). Only the battle-start case is ROM-checked (turn 0). RNB_EJECTPACK_SELF_SHOWDOWN=1 = old.
  if (data.Items.ejectpack && !process.env.RNB_EJECTPACK_SELF_SHOWDOWN) { const ep = data.Items.ejectpack, ou = ep.onUseItem, os = ep.onUse;
    data.Items.ejectpack = Object.assign({}, ep, {
      onUseItem(item, pokemon, ...a) { if (pokemon.side === this.p2 && !this.canSwitch(pokemon.side) && this.activeMove?.id !== 'partingshot' && !pokemon.__rnbEPOwnDrop) {   /* own move's self-drop: moveend path with jumpifcantswitch -> nothing (all30 rnd_300125 Close Combat, rnd_300791 V-create) */ pokemon.__rnbEPSelf = true; return true; } return ou.call(this, item, pokemon, ...a); },
      // (all30 rnd_301706: also mid-battle; the holder's pending action that turn is lost, like a switched-in mon)
      onAfterBoost(boost, pokemon, source, effect, ...a) { if (ep.onAfterBoost) { const was = this.effectState.eject; const r = ep.onAfterBoost.call(this, boost, pokemon, source, effect, ...a);
          if (!was && this.effectState.eject) pokemon.__rnbEPOwnDrop = !!(source === pokemon && this.activeMove && this.activePokemon === pokemon); return r; } },
      onUse(pokemon, ...a) { if (pokemon.__rnbEPSelf) { pokemon.__rnbEPSelf = false; pokemon.clearBoosts();
          this.queue.list = this.queue.list.filter(q => !(q && q.pokemon === pokemon && ['move', 'beforeTurnMove', 'priorityChargeMove'].includes(q.choice))); return; }
        return os.call(this, pokemon, ...a); }}); }
  // R7 S273b (fix/scen/r7ep.json ai_benchint, r7ep2.json Gyarados): a battle-start Intimidate drop triggers Eject Pack AT ONCE in the ROM
  // (ItemBattleEffects inside the INTIMIDATE1 pass): the holder leaves before its own pending Intimidate fires, and the mon it switches to does
  // not Intimidate on that turn-0 entry. (Not modelled: an Air Balloon entrant then causes an extra -1 Atk on the foe, r7ep2.)
  if (data.Abilities.intimidate && data.Items.ejectpack && !process.env.RNB_EJECTPACK_SELF_SHOWDOWN) { const it = data.Abilities.intimidate, os0 = it.onStart;
    data.Abilities.intimidate = Object.assign({}, it, {onStart(pokemon, ...a) {
      const H = pokemon.side.__rnbEPEntry;
      if (this.turn === 0 && pokemon.__rnbEPOut) return;
      if (H && H.mon !== pokemon && !H.mon.isActive && H.pos === pokemon.position) { pokemon.side.__rnbEPEntry = null; return; }
      const r = os0.call(this, pokemon, ...a);
      if (this.turn === 0) for (const f of pokemon.foes()) if (f.hasItem('ejectpack') && f.boosts.atk < 0 && this.canSwitch(f.side)) f.__rnbEPOut = true;
      return r; }});
    const ep2 = data.Items.ejectpack, ou2 = ep2.onUse;
    data.Items.ejectpack = Object.assign({}, ep2, {onUse(pokemon, ...a) { const r = ou2.call(this, pokemon, ...a);
      if (this.turn === 0 && pokemon.switchFlag) pokemon.side.__rnbEPEntry = {mon: pokemon, pos: pokemon.position}; return r; }}); }
  // R7 S274 (all30 rnd_301778, fix/scen/r7thrash.json): the Outrage/Thrash/Petal Dance fatigue confusion lands at END OF TURN in the ROM
  // (ENDTURN_THRASH, after the foe's move); a thrasher that faints or leaves before then is never confused. RNB_THRASH_EOT_SHOWDOWN=1 = old.
  if (data.Conditions.lockedmove && data.Conditions.lockedmove.onEnd && !process.env.RNB_THRASH_EOT_SHOWDOWN) { const lm = data.Conditions.lockedmove, oe = lm.onEnd;
    data.Conditions.lockedmove = Object.assign({}, lm, {onEnd(target, ...a) {
      if (this.effectState.trueDuration > 1) return;
      // (heldA rnd_500835: a thrasher frozen / prevented that turn: CancelMultiTurnMoves ends the lock with NO confusion)
      if (target && toIDl(target.moveThisTurn) !== toIDl(this.effectState.move)) return;
      if (this.__rnbInResidual) return oe.call(this, target, ...a);
      target.__rnbFatigue = this.turn; }}); }
  // R7 S291 (heldA rnd_500095): a Dancer copy is not blocked by the dancer's Choice lock (Choice Band Oricorio, locked into Air Slash, danced
  // Dragon Dance: +1 Atk / +1 Spe). RNB_DANCER_CHOICE_SHOWDOWN=1 = old.
  if (data.Conditions.choicelock && data.Conditions.choicelock.onBeforeMove && !process.env.RNB_DANCER_CHOICE_SHOWDOWN) { const cl = data.Conditions.choicelock, obc = cl.onBeforeMove;
    data.Conditions.choicelock = Object.assign({}, cl, {onBeforeMove(pokemon, target, move, ...a) { if (pokemon && pokemon.__rnbDancing) return; return obc.call(this, pokemon, target, move, ...a); }}); }
  // R7 HARNESS-visible (dev31 rnd_310762): Showdown's Bide release logs no |move| line; the ROM runs it as a move (move event). Add the line.
  // W8b: DROPPED by default (held-out heldB rnd_510507 / rnd_510954 / dbl_510293: the ROM records NO move event for a Bide release that hits;
  // 3 held-out losses vs 0 gains). RNB_BIDE_MOVELINE_ON=1 = the R7 line (RNB_BIDE_MOVELINE_OFF kept as a no-op name).
  if (data.Moves.bide && data.Moves.bide.condition && data.Moves.bide.condition.onBeforeMove && process.env.RNB_BIDE_MOVELINE_ON && !process.env.RNB_BIDE_MOVELINE_OFF) { const bm = data.Moves.bide, bc = Object.assign({}, bm.condition), bo = bc.onBeforeMove;
    bc.onBeforeMove = function (pokemon, target, move, ...a) { if (this.effectState.duration === 1) this.add('move', pokemon, 'Bide', pokemon, '[still]'); return bo.call(this, pokemon, target, move, ...a); };
    data.Moves.bide = Object.assign({}, bm, {condition: bc}); }
  // R7 S264 (all30 rnd_300408, fix/scen/r7suck.json): Sucker Punch reads gChosenMoveByBattler[target]; a recharging target chose nothing this turn,
  // so it still holds the recharge move (Hyper Beam / Giga Impact / Hydro Cannon) -> Sucker Punch SUCCEEDS (Showdown fails on mustrecharge)
  if (data.Moves.suckerpunch && data.Moves.suckerpunch.onTry && !process.env.RNB_SUCKER_RECHARGE_SHOWDOWN) { const st0 = data.Moves.suckerpunch.onTry;
    data.Moves.suckerpunch = Object.assign({}, data.Moves.suckerpunch, {onTry(source, target, ...a) {
      if (target && target.volatiles['mustrecharge'] && this.queue.willMove(target)) { const lm = target.lastMove; if (lm && lm.category !== 'Status') return; return false; }
      return st0.call(this, source, target, ...a); }}); }
  // R7 S263 (fix/scen/r7semi.json): Cmd_trymemento fails against a semi-invulnerable target (Fly/Dig/Dive...): no faint, nothing happens
  if (data.Moves.memento && !process.env.RNB_SEMI_SHOWDOWN) { const tm = data.Moves.memento.onTryMove;
    data.Moves.memento = Object.assign({}, data.Moves.memento, {onTryMove(pokemon, target, move) {
      if (move.selfdestruct === 'always' && target && !pokemon.hasAbility('noguard') && !target.hasAbility('noguard') &&
          ['fly', 'bounce', 'dig', 'dive', 'phantomforce', 'shadowforce', 'skydrop'].some(v => target.volatiles[v])) move.selfdestruct = false;
      return tm ? tm.call(this, pokemon, target, move) : true; }}); }
  // R&B: Destiny Bond can be used repeatedly (Mechanic Changes). Gen6 behaviour: re-using it never fails (2026-10-08, pyre_valerie agent).
  { const n = Object.assign({}, data.Moves.destinybond); n.onPrepareHit = function (pokemon) { pokemon.removeVolatile('destinybond'); }; data.Moves.destinybond = n; }
  {
    const n = Object.assign({}, data.Moves.thunderwave);
    n.onModifyMove = function (move, source) { if (source.hasType('Electric')) move.accuracy = true; };
    data.Moves.thunderwave = n;
  }
  // ---- conditions ----
  {
    const par = Object.assign({}, data.Conditions.par);
    par.onModifySpe = function (spe, pokemon) {
      if (!pokemon.hasAbility('quickfeet')) return this.chainModify(0.25);
    };
    data.Conditions.par = par;
  }
  // ---- gems: 1.5x in R&B (user-confirmed vs the R&B calc, 2026-10-06; Showdown gen8 uses 1.3x) ----
  {
    const gem = Object.assign({}, data.Conditions.gem);
    gem.onBasePower = function (basePower, user, target, move) {
      // R&B bug (docs/mechanics.md 'Gems boost only the first hit / first target'): a spread move's gem boost applies to the first target only (2026-10-17)
      if (this.effectState.gemTarget && this.effectState.gemTarget !== target) return;
      // R7 S277 (all30 dbl_300099, fix/scen/r7instr.json): gemBoost lasts for ONE move; Showdown's 'gem' volatile lasts the turn, so an Instructed
      // (or Dancer) re-use of the move that same turn was boosted again. RNB_GEM_ONEMOVE_SHOWDOWN=1 = old.
      if (!process.env.RNB_GEM_ONEMOVE_SHOWDOWN) { if (this.effectState.__rnbMv && this.effectState.__rnbMv !== move) return; this.effectState.__rnbMv = move; }
      // R3 S151 (fresh7 dbl_70073, fix/scen/r3spread.json): the boost needs the gem still held at the damage calc and BattleScript_GemActivates
      // removes it after the FIRST target in ROM order (ascending battler id); Showdown calcs a Substitute target first (in its TryPrimaryHit)
      if (!this.effectState.gemTarget && !process.env.RNB_GEM_ORDER_SHOWDOWN && move.__rnbGemFirst && move.__rnbGemFirst !== target && move.__rnbGemFirst.hp) return;
      // ROM-DIFF C13 (2026-10-18, w4 rnd_491 Scale Shot / rnd_941 Dual Chop): the gem boosts the FIRST HIT of a multi-hit move only
      if (this.effectState.gemTarget && move.hit > 1 && !process.env.RNB_GEM_ALLHITS) return;
      this.effectState.gemTarget = target;
      this.debug('Gem Boost'); return this.chainModify([6144, 4096]); };
    data.Conditions.gem = gem;
  }
  // ---- confusion berries (Mechanic Changes.txt): heal 1/2 at 1/4 HP (Showdown gen8: 1/3); confuse on the -stat nature ----
  for (const [id, stat] of [['figyberry', 'atk'], ['wikiberry', 'spa'], ['magoberry', 'spe'], ['aguavberry', 'spd'], ['iapapaberry', 'def']]) {
    const n = Object.assign({}, data.Items[id]);
    n.onTryEatItem = function (item, pokemon) { if (!this.runEvent('TryHeal', pokemon, null, this.effect, pokemon.baseMaxhp / 2)) return false;
      // R3 S180 (dev11 dbl_110203: Wyrdeer's Megahorn hit Rough Skin Garchomp, Wyrdeer ate Iapapa at its own move end -> ROM: Wyrdeer healed,
      // GARCHOMP confused and Garchomp's Yache removed, Wyrdeer KEPT the Iapapa): BattleScript_BerryConfuseHealRet (berry eaten during a move)
      // does seteffectprimary MOVE_EFFECT_CONFUSION (-> gBattlerTarget) and `removeitem BS_TARGET`; only when the holder is the target is it itself
      const am = this.activeMove, ap = this.activePokemon;
      if (!process.env.RNB_CONFBERRY_TGT_SHOWDOWN && pokemon.getNature().minus === stat && am && ap === pokemon && this.__rnbTgt !== undefined && this.__rnbTgt !== null) {
        const q = this.sides[this.__rnbTgt & 1] && this.sides[this.__rnbTgt & 1].active[this.__rnbTgt >> 1];
        if (q && q !== pokemon) {
          this.add('-activate', pokemon, 'item: ' + item.name); this.heal(pokemon.baseMaxhp / 2, pokemon, pokemon, item);
          if (q.hp && !q.fainted) { if (!(q.volatiles['substitute'] && !process.env.RNB_CONFBERRY_SUB_SHOWDOWN)) q.addVolatile('confusion'); if (q.item) { const lost = q.getItem(); q.item = ''; q.itemState = {id: '', target: q}; this.add('-enditem', q, lost, '[from] item: ' + item.name); } }
          return false; } }
    };
    n.onEat = function (pokemon) { this.heal(pokemon.baseMaxhp / 2);
      if (pokemon.getNature().minus !== stat) return;
      // R6 S231 (dev20 rnd_206684, fix/scen/r6confsub.json): eaten during the holder's own move (BattleScript_BerryConfuseHealRet:
      // seteffectprimary MOVE_EFFECT_CONFUSION on gBattlerTarget = the holder for a self move): the holder's Substitute blocks the confusion
      // (Garchomp's Substitute took it below 1/4, Wiki healed, no confusion). RNB_CONFBERRY_SUB_SHOWDOWN=1 = old.
      if (!process.env.RNB_CONFBERRY_SUB_SHOWDOWN && this.activeMove && this.activePokemon === pokemon && pokemon.volatiles['substitute']) return;
      pokemon.addVolatile('confusion');
      // R2 S114 ROM bug (fresh1 dbl_10176: Wyrdeer ate Iapapa between the targets of a spread Earthquake -> Wyrdeer AND the next target
      // Dusknoir 'became confused'): the berry's MOVE_EFFECT_CONFUSION stays in gBattleScripting.moveEffect for the next target's
      // seteffectwithchance. RNB_CONFBERRY_SHOWDOWN=1 = off.
      const m = this.activeMove, h = m && m.__rnbHits;
      if (!process.env.RNB_CONFBERRY_SHOWDOWN && m && m.spreadHit && (h || m.__rnbSpreadHitBids)) {
        // S114b (fresh4 dbl_40087: holder b0, EQ targets b2 AND b3 both confused): every LATER target of the spread move
        const me = rnbBid(pokemon);
        for (const nxt of [...new Set([...Object.keys(h || {}).map(Number), ...(m.__rnbSpreadHitBids || [])])].filter(k => k > me).sort((a, c) => a - c)) {
          const q = this.sides[nxt & 1] ? this.sides[nxt & 1].active[nxt >> 1] : null;
          // S114c (fresh5 dbl_50184): applied at that target's own seteffect step AFTER its hit (SetMoveEffect skips a KO'd target):
          // when eaten mid-spread (S131b) the later targets are not hit yet -> pending, applied in the per-target loop
          if (m.__rnbSpreadLoop && !(m.__rnbSpreadDone || []).includes(nxt)) { (m.__rnbConfLeak = m.__rnbConfLeak || []).push(nxt); continue; }
          if (q && q.hp && !q.fainted) q.addVolatile('confusion');
        }
      } };
    data.Items[id] = n;
  }
  // ---- weather / terrain (Mechanic Changes.txt l.28-31; added 2026-10-04 after the R118 Dalton play-test found 1.3x terrain) ----
  // Weather and terrain set by an ability are permanent; Electric/Grassy/Psychic Terrain boost matching moves by 50% (Showdown gen8: 1.3x).
  const permIfAbility = orig => function (source, target, effect) { if (effect && effect.effectType === "Ability") return 0; return orig ? orig.call(this, source, target, effect) : 5; };   // field.js calls durationCallback(source, source, sourceEffect)
  for (const id of ['raindance', 'sunnyday', 'sandstorm', 'hail']) {
    const c = data.Conditions[id]; if (!c) continue;
    data.Conditions[id] = Object.assign({}, c, {durationCallback: permIfAbility(c.durationCallback)});
  }
  for (const [id, type] of [['electricterrain', 'Electric'], ['grassyterrain', 'Grass'], ['psychicterrain', 'Psychic'], ['mistyterrain', null]]) {
    const m = data.Moves[id]; if (!m || !m.condition) continue;
    const cond = Object.assign({}, m.condition, {durationCallback: permIfAbility(m.condition.durationCallback)});
    if (type) {
      const orig = m.condition.onBasePower;
      cond.onBasePower = function (bp, attacker, defender, move) {
        if (move.type === type && attacker.isGrounded() && !attacker.isSemiInvulnerable()) return this.chainModify(1.5);
        if (id === 'grassyterrain') return orig.call(this, bp, attacker, defender, move);   // EQ/Bulldoze/Magnitude halving
      };
    }
    data.Moves[id] = Object.assign({}, m, {condition: cond});
  }
  // Defog does not remove terrain in R&B (Mechanic Changes.txt l.31): run the original with clearTerrain stubbed out
  {
    const d = data.Moves.defog, orig = d.onHit;
    data.Moves.defog = Object.assign({}, d, {onHit(target, source, move) {
      const f = this.field, ct = f.clearTerrain; f.clearTerrain = () => false;
      try { return orig.call(this, target, source, move); } finally { f.clearTerrain = ct; }
    }});
  }
  // R3 S168 (catalogue M016; fix/scen/r3cat_m016.json): Defog into a Substitute target takes BattleScript_DefogIfCanClearHazards: the
  // ClearDefogHazards(check) scan (side 0 then side 1; screens only on sides other than the user's, then hazards) leaves gBattlerAttacker = the
  // side index of the first clearable thing; nothing -> fails. Otherwise the target's evasion drops THROUGH the Substitute and the clear pass
  // runs relative to that battler: screens removed on the other side, hazards on both (exp130 ClearDefogHazards l.8031, VARIOUS_DEFOG l.9209).
  if (!process.env.RNB_DEFOG_SUB_SHOWDOWN) { const d = data.Moves.defog, o2 = d.onHit;
    const SCR = ['reflect', 'lightscreen', 'mist', 'auroraveil', 'safeguard'], HAZ = ['spikes', 'stealthrock', 'toxicspikes', 'stickyweb'];
    data.Moves.defog = Object.assign({}, d, {onHit(target, source, move) {
      if (target === source) return o2.call(this, target, source, move);
      const sub = !!target.volatiles['substitute'] && !move.infiltrates;
      let f = source.side.n;
      if (sub || target.boosts.evasion <= -6) { f = -1;   // BattleScript_DefogIfCanClearHazards: the check pass picks gBattlerAttacker
        for (let i = 0; i < 2 && f < 0; i++) { const sd = this.sides[i];
          if (i !== source.side.n && SCR.some(c => sd.sideConditions[c])) f = i; else if (HAZ.some(c => sd.sideConditions[c])) f = i; }
        if (f < 0) return false; }
      this.boost({evasion: -1}, target, source, move);
      for (let j = 0; j < 2; j++) { const sd = this.sides[j];   // ClearDefogHazards(TRUE): side 0 then side 1, screens before hazards
        if (j !== f) for (const c of SCR) if (sd.removeSideCondition(c)) this.add('-sideend', sd, this.dex.conditions.get(c).name, '[from] move: Defog', '[of] ' + source);
        for (const c of HAZ) if (sd.removeSideCondition(c)) this.add('-sideend', sd, this.dex.conditions.get(c).name, '[from] move: Defog', '[of] ' + source); }
      return true; }}); }
  // R&B Disguise (docs/mechanics.md): 0 damage when broken, NO 1/8 max-HP chip (gen7 behaviour). Showdown gen8 adds the chip in onUpdate;
  // keep its onDamage/onCriticalHit/onEffectiveness (block + busted flag) and replace onUpdate with the chip-free forme change (2026-10-17, r123_cameron).
  if (data.Abilities.disguise) {
    const a = data.Abilities.disguise;
    data.Abilities.disguise = Object.assign({}, a, {onUpdate(pokemon) {
      if (['mimikyu', 'mimikyutotem'].includes(pokemon.species.id) && this.effectState.busted) {
        const speciesid = pokemon.species.id === 'mimikyutotem' ? 'Mimikyu-Busted-Totem' : 'Mimikyu-Busted';
        pokemon.formeChange(speciesid, this.effect, true);
      }
    }});
  }
  // Emergency Exit still triggers when a berry (Sitrus etc.) heals the holder back above 1/2 (user, 2026-10-06: R&B in-game behaviour;
  // Showdown checks HP after the berry, so Goli@Sitrus never exited). Check right after the hit, before the Update event eats the berry.
  // Approximation: fires per hit for multi-hit moves (Showdown/R&B: after the last hit).
  {
    const a = data.Abilities.emergencyexit;
    // R&B (docs/bug_list.md l.56, user 2026-10-08 "trust the bug list"): residual damage (burn, weather, Stealth Rock on entry) never
    // triggers it, so the generic EmergencyExit event (end-of-turn residual + runSwitch hazards) is a no-op; only the hit check below fires.
    data.Abilities.emergencyexit = Object.assign({}, a, {onEmergencyExit() {}, onDamagingHit(damage, target, source, move) {
      if (!target.hp || source === target || typeof damage !== 'number') return;
      // Sheer Force-boosted hits skip Emergency Exit (in-game 2026-10-16 Michelle Darmanitan Zen Headbutt; Gen 7+ rule). Showdown's own
      // EmergencyExit/Wimp Out/Eject Button/Red Card/Life Orb paths already skip on move.hasSheerForce; this hit-check override must too.
      if (move && move.hasSheerForce && source && source.hasAbility && source.hasAbility('sheerforce')) return;
      const half = Math.floor(target.maxhp / 2);   // R&B: strictly below floor(maxHP/2) (docs/mechanics.md)
      // ROM-DIFF C02 (2026-10-18, w4 A004_ee_surging_55_Sit / _dragondarts_58): for a multi-hit move the ROM checks EE once, on the LAST hit
      // (target MOVE_END ability check, gMultiHitCounter <= 1), against the HP at the START of the move (gBattleStruct->hpBefore), before
      // that hit's berry; berries eaten between earlier hits count (Surging Strikes 158 -> 136 -> Sitrus 208 -> 197: no EE). Single hits
      // unchanged (berry after the check). RNB_EE_PERHIT=1 = old per-hit check.
      let before = target.hp + damage;
      if (move && move.multihit && !process.env.RNB_EE_PERHIT) {
        if (target.__eeMove !== move) { target.__eeMove = move; target.__eeStart = target.hp + damage; }
        if (!move.lastHit) return;
        before = target.__eeStart; target.__eeMove = null;
      }
      // R2 S119 (fresh4 rnd_40302; exp130 BattleScript_EffectExplosion runs moveendto MOVEEND_NEXT_TARGET + CLEAR_BITS only): an Explosion-
      // family hit sets RESOURCE_FLAG_EMERGENCY_EXIT but never reaches MOVEEND_EMERGENCY_EXIT; it fires at the NEXT move's move end.
      if (target.hp < half && (process.env.RNB_EE_GE ? before >= half : before > half) && move && ['explosion', 'selfdestruct', 'mistyexplosion', 'mindblown'].includes(move.id) && !process.env.RNB_EE_EXPLOSION_SHOWDOWN) {
        target.__rnbEEPend = true; return;
      }
      // R3 S158 (fresh8 dbl_80037: Golisopod 289 max, 144 -> 64: no EE): exp130 l.5311 hpBefore > maxHP/2 (strict); was >=
      if (target.hp < half && (process.env.RNB_EE_GE ? before >= half : before > half)) {   // __eeTarget: lets sim2's two-trainer canSwitch answer for the EE holder's own trainer (2026-10-16 vr_julie_dianne)
        this.__eeTarget = target; target.__rnbEEOutTurn = this.turn; try { a.onEmergencyExit.call(this, target); } finally { this.__eeTarget = null; }
      }
    }});
  }
  // The Line checker (global.__rnbLateBand, prove.js) rolls the Focus Band only for a hit that would kill: Showdown draws the 10% on every damage and
  // then ignores it, the same odds, but a branch that changes nothing. Seeded sims keep Showdown's order of rolls. Engine: effects.cpp focusBandDamage.
  if (data.Items.focusband) { const fb0 = data.Items.focusband; data.Items.focusband = Object.assign({}, fb0, {onDamage(damage, target, source, effect) {
    if (global.__rnbLateBand && !(damage >= target.hp && effect && effect.effectType === 'Move')) return;
    return fb0.onDamage.call(this, damage, target, source, effect); }}); }
  // Forced-branch play-tests (2026-10-09, g1): env RNB_FORCE_FOCUSBAND=N makes the AI side's Focus Band hold on its first N lethal move hits
  // of the battle (then normal 10%). Unset = unchanged behaviour. RNB_FORCE_FOCUSBAND_SPECIES=A,B limits it to those species (2026-10-12, space_g1).
  if (process.env.RNB_FORCE_FOCUSBAND) {
    const fb = data.Items.focusband, nForce = +process.env.RNB_FORCE_FOCUSBAND || 0;
    data.Items.focusband = Object.assign({}, fb, {onDamage(damage, target, source, effect) {
      if (target.side && target.side.id === 'p2' && (!process.env.RNB_FORCE_FOCUSBAND_SPECIES || process.env.RNB_FORCE_FOCUSBAND_SPECIES.split(',').includes(target.species.baseSpecies)) && damage >= target.hp && effect && effect.effectType === 'Move' && (this.__fbForced || 0) < nForce) {
        this.__fbForced = (this.__fbForced || 0) + 1;
        this.add('-activate', target, 'item: Focus Band'); this.add('-message', '[forced Focus Band #' + this.__fbForced + ' (RNB_FORCE_FOCUSBAND)]');
        return target.hp - 1;
      }
      return fb.onDamage.call(this, damage, target, source, effect);
    }});
  }
  // R&B/expansion 1.3.0 Encore timer (2026-10-10, mossdeep gym2 agent): Cmd_trysetencore sets encoreTimer = 3 and ENDTURN_ENCORE
  // decrements it at EVERY end of turn, including the turn Encore was used. So an Encore that lands AFTER the target already moved this
  // turn locks only 2 more turns (one that lands before it moves: 3 incl. that turn). Showdown adds +1 duration when the target already
  // moved (3 future turns). Remove that +1. RNB_ENCORE_SHOWDOWN=1 restores the old behaviour.
  // ROM-VERIFIED 2026-10-11 (docs/rom_re/encore_duration.md): trysetencore 0x080697d4 sets timer=3 (0x080698ac); ENDTURN_ENCORE 0x080441c4
  // decrements (0x0804421e) and clears at 0; emulated 3->2->1->cleared. Sim check: before = turns N,N+1,N+2; after = N+1,N+2.
  if (!process.env.RNB_ENCORE_SHOWDOWN && data.Moves.encore && data.Moves.encore.condition) {
    const e = data.Moves.encore, cond = Object.assign({}, e.condition), os = cond.onStart;
    cond.onStart = function (target) {
      const willMove = !!this.queue.willMove(target);
      const r = os.apply(this, arguments);
      if (r !== false && !willMove && this.effectState.duration > 3) this.effectState.duration--;
      return r;
    };
    data.Moves.encore = Object.assign({}, e, {condition: cond});
  }
  // ROM-DIFF C03 (2026-10-18, w4 M021_pursuit_vs_uturn): Pursuit does NOT intercept a U-turn / Volt Switch / Flip Turn (any self-switch
  // move) in the ROM: the pivoting mon leaves untouched and Pursuit then hits the incoming mon at normal power (Golisopod 289->229).
  // Only a hard switch is intercepted. this.__rnbSwitchSrc = the switchIn's sourceEffect (set by the runAction/switchIn wrapper below).
  // RNB_PURSUIT_SHOWDOWN=1 restores Showdown's behaviour.
  if (!process.env.RNB_PURSUIT_SHOWDOWN && data.Moves.pursuit && data.Moves.pursuit.condition) {
    const pm = data.Moves.pursuit, cond = Object.assign({}, pm.condition), obso = cond.onBeforeSwitchOut;
    cond.onBeforeSwitchOut = function (pokemon) {
      const src = this.__rnbSwitchSrc;   // the pivot's switch (switchIn sourceEffect) or the post-move switch check (switchFlag = move id)
      if (src && src.effectType === 'Move' && src.selfSwitch) return;
      if (typeof pokemon.switchFlag === 'string' && this.dex.moves.get(pokemon.switchFlag).selfSwitch) return;
      // R3 S172 (catalogue T013, cov_a_dbl T013_pursuit_vs_ee): an Emergency Exit / Wimp Out switch is not a switch ACTION -> no Pursuit intercept;
      // the slower Pursuit then hits the replacement (Blissey 651 -> 602)
      if (!process.env.RNB_PURSUIT_EE_SHOWDOWN && pokemon.switchFlag === true && pokemon.__rnbEEOutTurn === this.turn) return;
      // the intercepting Pursuit runs outside the normal move path in the ROM: no gem activation, no Life Orb recoil (fresh rnd_20154:
      // Spiritomb@Dark Gem kept its gem, 79 dmg not 118; coverage D015 / D035)
      const prev = this.__rnbPursuitIntercept; this.__rnbPursuitIntercept = true;
      // R7 S284 (sweep swt_450001/451000/451001, swm_440393/440549/441129/440099/440545): doubles: BattleScript_PursuitSwitchDmgLoop checks the
      // switcher's foe on the RIGHT first (jumpifnopursuitswitchdmg, gMultiHitCounter 2), then the LEFT; only the FIRST valid Pursuit user
      // intercepts; another Pursuit user acts at its normal turn. RNB_PURSUIT_DBL_SHOWDOWN=1 = old.
      const srcs0 = this.effectState && this.effectState.sources;
      // (jumpifnopursuitswitchdmg also needs moveTarget[pursuer] == the switcher: Showdown lets ANY foe Pursuit user intercept: swt_450001)
      if (!process.env.RNB_PURSUIT_DBL_SHOWDOWN && this.gameType === 'doubles' && Array.isArray(srcs0) && srcs0.length) {
        const aims = q => { const act = this.queue.willMove(q); if (!act) return false; try { return q.getAtLoc(act.targetLoc) === pokemon; } catch (e) { return false; } };
        const ord = srcs0.slice().sort((x, y) => y.position - x.position);
        const first = ord.find(q => q && q.hp && q.isAdjacent(pokemon) && aims(q) && !['slp', 'frz'].includes(q.status));
        this.effectState.sources = first ? [first] : []; }
      try { return obso.apply(this, arguments); } finally { this.__rnbPursuitIntercept = prev; }
    };
    data.Moves.pursuit = Object.assign({}, pm, {condition: cond});
  }
  // ROM-DIFF C11 (2026-10-18, w4 M051_disable_slow): the ROM Disable timer is a fixed 4 end-of-turn ticks from the turn it lands (faster user:
  // that turn + 3; slower user: 3 more turns, T2-T4). Showdown gives a slower user's Disable 4 future turns (duration 5 when the target
  // already moved). Force duration 4. Faster user / Cursed Body unchanged (already 4). RNB_DISABLE_SHOWDOWN=1 = old.
  if (!process.env.RNB_DISABLE_SHOWDOWN && data.Moves.disable && data.Moves.disable.condition) {
    const dm = data.Moves.disable, cond = Object.assign({}, dm.condition), os = cond.onStart;
    cond.onStart = function (pokemon) {
      const r = os.apply(this, arguments);
      if (r !== false && this.effectState.duration > 4) this.effectState.duration = 4;
      return r;
    };
    data.Moves.disable = Object.assign({}, dm, {condition: cond});
  }
  // ROM-DIFF C09 (2026-10-18, w4 C09_black_sludge_loop: Slowbro 198 -> 157 -> 116 -> 75 -> 34 -> 0 in ONE end of turn, also Kingdra and
  // after Soak): a non-Poison Black Sludge holder takes 1/8 again and again (ROM bug), up to 8 ticks per end of turn or until it faints. Poison holders heal 1/16 as usual.
  // Magic Guard holders take nothing (no loop modelled). RNB_SLUDGE_SHOWDOWN=1 = one tick.
  if (!process.env.RNB_SLUDGE_SHOWDOWN && data.Items.blacksludge) data.Items.blacksludge = Object.assign({}, data.Items.blacksludge, {onResidual(pokemon) {
    if (pokemon.hasType('Poison')) { this.heal(pokemon.baseMaxhp / 16); return; }
    // R2 S136 (fresh6 rnd_60069: 4 ticks, burn tick, 1 tick): up to 4 ticks at ENDTURN_ITEMS1 and up to 4 more at ENDTURN_ITEMS2 (the
    // 'rnbsludge2' volatile below, ROM_EOT 33); S29's 8 ticks = 4 + 4. RNB_SLUDGE8=1 = old single 8-tick loop.
    // R4 S188 (fresh10 rnd_100935: Toxic'd Pidgeotto 3 ticks, toxic tick, 5 ticks): the first batch ends at the holder's next end-of-turn
    // effect state (ITEMS1=3, LEECH_SEED=4, POISON=5, BAD_POISON=6, BURN=7): seeded 1, poison 2, toxic 3, else 4; the rest of the 8 follow
    // R5 S206 (general form of S136/S188): CODE PATH R&B DoBattlerEndTurnEffects jump table 0x08043538: case 3 (ITEMS1) calls ItemBattleEffects
    // 0x0804c968(ITEMEFFECT_NORMAL, b, moveTurn 0, arg4 0) and cases 5/7/9/11/13/15/17 (after the Leech Seed/poison/toxic/burn/Nightmare/Curse/
    // wrap ticks) call it again with arg4 1; arg4 only gates Leftovers (0x0804d7b4, also the Poison-type Sludge heal), so a non-Poison Black
    // Sludge (no arg4 test) hits 1/8 at each of the 8 states, the holder's own ticks in between. Ticks 2-8 = 'rnbic5'..'rnbic17' volatiles.
    if (!process.env.RNB_SLUDGE8 && !process.env.RNB_ITEMCHK_OFF) { this.damage(pokemon.baseMaxhp / 8); return; }
    let n = process.env.RNB_SLUDGE8 ? 8 : 4;
    if (!process.env.RNB_SLUDGE8 && !process.env.RNB_SLUDGE_SPLIT_OFF) n = pokemon.volatiles['leechseed'] ? 1 : pokemon.status === 'psn' ? 2 : pokemon.status === 'tox' ? 3 : 4;
    pokemon.__rnbSludge2 = 8 - n;
    for (let i = 0; i < n && pokemon.hp > 0; i++) { const d = this.damage(pokemon.baseMaxhp / 8); if (!d) break; }
  }});
  // the hell room's permanent Magma Storm (magmaStorm below puts it on our side)
  data.Conditions.hellroommagmastorm = {name: 'Hell Room Magma Storm', fullname: 'hell-room Magma Storm', effectType: 'Condition', noCopy: true,   // (its id is the name's: hellroommagmastorm)
    onResidualOrder: 13, onResidual(pokemon) { if (pokemon.isActive && !pokemon.fainted && pokemon.hp > 0) this.damage(pokemon.baseMaxhp / 8, pokemon, null, this.effect); },
    onTrapPokemon(pokemon) { pokemon.tryTrap(); }};
  if (!process.env.RNB_SLUDGE_SHOWDOWN && !process.env.RNB_SLUDGE8) data.Conditions.rnbsludge2 = {name: 'rnbsludge2', id: 'rnbsludge2', effectType: 'Condition',
    onResidualOrder: 28, onResidual(pokemon) {
      if (pokemon.getItem().id !== 'blacksludge' || pokemon.hasType('Poison') || pokemon.ignoringItem()) return;
      const n2 = typeof pokemon.__rnbSludge2 === 'number' ? pokemon.__rnbSludge2 : 4;   // S188
      for (let i = 0; i < n2 && pokemon.hp > 0; i++) { const d = this.damage(pokemon.baseMaxhp / 8, pokemon, pokemon, this.dex.items.get('blacksludge')); if (!d) break; } }};
  if (!process.env.RNB_SLUDGE_SHOWDOWN && !process.env.RNB_SLUDGE8 && !process.env.RNB_ITEMCHK_OFF) for (const st of [5, 7, 9, 11, 13, 15, 17]) data.Conditions['rnbic' + st] = {
    name: 'rnbic' + st, id: 'rnbic' + st, effectType: 'Condition', noCopy: true, onResidualOrder: 28, onResidual(pokemon) {   // S206
      if (!pokemon.hp || pokemon.getItem().id !== 'blacksludge' || pokemon.hasType('Poison') || pokemon.ignoringItem()) return;
      this.damage(pokemon.baseMaxhp / 8, pokemon, pokemon, this.dex.items.get('blacksludge')); }};
  // ROM-DIFF (2026-10-18, w4 rnd_719 Glalie hard-switched in on T5: no Moody at the end of T5): Moody (like Speed Boost) is skipped on the
  // turn the holder switched in (gDisableStructs.isFirstTurn == 2); Showdown's Moody has no such check. An end-of-turn replacement boosts
  // at the end of the next turn and a lead at the end of turn 1 (fix/scen/firstturn.json, identical). RNB_FIRSTTURN_SHOWDOWN=1 = old.
  for (const id of ['moody', 'speedboost']) {
    const a = data.Abilities[id]; if (!a || process.env.RNB_FIRSTTURN_SHOWDOWN) continue;
    const r0 = a.onResidual;
    data.Abilities[id] = Object.assign({}, a, {onResidual(pokemon, ...rest) { if (!pokemon.activeTurns) return; return r0.call(this, pokemon, ...rest); }});
  }
  // A051 Wimp Out = Emergency Exit's ROM rule (shared 1.3 case: strictly below floor(maxHP/2), checked on the hit; Wimpod 191 at 95 stays)
  if (data.Abilities.wimpout && data.Abilities.emergencyexit && !process.env.RNB_WIMPOUT_SHOWDOWN)
    data.Abilities.wimpout = Object.assign({}, data.Abilities.wimpout, {onEmergencyExit() {}, onDamagingHit: data.Abilities.emergencyexit.onDamagingHit});
  // T010 Future Sight / Doom Desire damage never triggers Emergency Exit / Wimp Out
  for (const id of ['emergencyexit', 'wimpout']) { const a = data.Abilities[id]; if (!a || !a.onDamagingHit) continue; const h = a.onDamagingHit;
    data.Abilities[id] = Object.assign({}, a, {onDamagingHit(damage, target, source, move) { if (move && ['futuresight', 'doomdesire'].includes(move.id)) return; return h.call(this, damage, target, source, move); }}); }
  // R2 S121 (fresh4 dbl_40012; exp130 DoBattlerEndTurnEffects is battler-major: ABILITIES, ITEMS1, ..., ITEMS2 per battler): Bad Dreams
  // damage to a battler whose end-of-turn block already ran (earlier in ENDTURN_ORDER) leaves its berry unchecked until the next move's
  // end (raise -> that move's gBattlerTarget, S116). RNB_BADDREAMS_BERRY_SHOWDOWN=1 = old.
  if (data.Abilities.baddreams && !process.env.RNB_BADDREAMS_BERRY_SHOWDOWN) { const bd = data.Abilities.baddreams, r0 = bd.onResidual;
    data.Abilities.baddreams = Object.assign({}, bd, {onResidual(pokemon) {
      const rank = this.__rnbEOTRank, me = rank && rank[rnbBid(pokemon)];
      r0.call(this, pokemon);
      if (rank && me !== undefined) for (const t of pokemon.foes()) { const rt = rank[rnbBid(t)]; if (t.hp && rt !== undefined && rt < me && (t.status === 'slp' || t.hasAbility('comatose'))) t.__rnbHoldEOT = true; }
    }}); }
  if (data.Abilities.flashfire && !process.env.RNB_FF_STATUS_SHOWDOWN) { const ff = data.Abilities.flashfire, th0 = ff.onTryHit;
    data.Abilities.flashfire = Object.assign({}, ff, {onTryHit(target, source, move) {
      if (target !== source && move.type === 'Fire' && move.category === 'Status') { this.add('-immune', target, '[from] ability: Flash Fire'); return null; }
      return th0.call(this, target, source, move); }}); }
  // R2 S128 (fresh4 dbl_40272; exp130 ABILITY_ANALYTIC: GetBattlerTurnOrderNum(atk) == gBattlersCount - 1): Analytic needs the attacker to be
  // LAST in the turn order of all battlers; a battler later in the order that fainted earlier this turn still counts. RNB_ANALYTIC_SHOWDOWN=1.
  if (data.Abilities.analytic && !process.env.RNB_ANALYTIC_SHOWDOWN) { const an = data.Abilities.analytic;
    data.Abilities.analytic = Object.assign({}, an, {onBasePower(basePower, pokemon, target, move) {
      if (['futuresight', 'doomdesire'].includes(move.id)) return;
      const ord = this.__rnbTurnOrder;
      if (!ord || this.__rnbOrderTurn !== this.turn) return an.onBasePower.call(this, basePower, pokemon, target, move);
      const n = this.sides.length * this.sides[0].active.length;
      if (ord.length >= n && ord[ord.length - 1] === rnbBid(pokemon)) return this.chainModify([5325, 4096]);
      if (ord.length < n && an.onBasePower) return an.onBasePower.call(this, basePower, pokemon, target, move);
    }}); }
  // R2 S130 (rs rnd_1412: Tauros Role Play copied Calyrex-Ice's As One): ROM Cmd_trycopyability uses its own ban lists (exp130
  // sRolePlayBannedAbilities / ...AttackerAbilities); As One, Neutralizing Gas etc. are copyable. RNB_ROLEPLAY_SHOWDOWN=1 = old.
  if (data.Moves.roleplay && !process.env.RNB_ROLEPLAY_SHOWDOWN) {
    const BAN_T = ['trace', 'wonderguard', 'forecast', 'flowergift', 'multitype', 'illusion', 'zenmode', 'imposter', 'stancechange', 'powerofalchemy', 'receiver', 'schooling', 'comatose', 'shieldsdown', 'disguise', 'rkssystem', 'battlebond', 'powerconstruct', 'iceface', 'hungerswitch', 'gulpmissile'];
    const BAN_A = ['multitype', 'zenmode', 'stancechange', 'schooling', 'comatose', 'shieldsdown', 'disguise', 'rkssystem', 'battlebond', 'powerconstruct', 'iceface', 'gulpmissile'];
    data.Moves.roleplay = Object.assign({}, data.Moves.roleplay, {
      onTryHit(target, source) { if (target.ability === source.ability || !target.ability || BAN_T.includes(target.ability) || BAN_A.includes(source.ability)) return false; },
      onHit(target, source) { let r = source.setAbility(target.ability, target);
        if (!r) { r = source.setAbility(target.ability, target, null, true); if (r) { this.add('-ability', source, source.getAbility().name, '[from] move: Role Play', '[of] ' + target); } }
        if (!r) return r; }}); }
  // R2 S132 ROM bug (rd dbl_496: Salamence's Dual Wingbeat hit 1 swapped abilities with Wandering Spirit Runerigus; hit 2 was then dealt BY
  // Runerigus TO itself (ROM trace: move event attacker 0, 19 dmg) and Salamence took no Life Orb): the swap script leaves gBattlerAttacker =
  // the Wandering Spirit holder, so the remaining hits and the move end run with it as the attacker. RNB_WS_SHOWDOWN=1 = old.
  if (data.Abilities.wanderingspirit && !process.env.RNB_WS_SHOWDOWN) { const ws = data.Abilities.wanderingspirit;
    data.Abilities.wanderingspirit = Object.assign({}, ws, {onDamagingHit(damage, target, source, move) {
      // S141 (fresh6 rnd_60653): a KO'd holder still swaps, but only after the faint script's Moxie (tryfaintmon runs before MOVEEND_ABILITIES)
      if (!target.hp && !process.env.RNB_WS_KO_SHOWDOWN) { if (this.checkMoveMakesContact(move, source, target)) this.__rnbWSPend = {t: target, s: source, ta: target.ability}; return; }
      const ab0 = target.ability; ws.onDamagingHit.call(this, damage, target, source, move);
      // R4 S185 (fresh10 rnd_100765: Corviknight's Dual Wingbeat swapped Unnerve onto Runerigus and hit 2 still hit Runerigus normally): the
      // leak needs the holder's NEW ability to set gBattlerAttacker in its switch-in activation (switchinabilities BS_TARGET: Intimidate,
      // Download, Intrepid Sword, Dauntless Shield, Imposter; exp130 battle_util.c ON_SWITCHIN cases); Unnerve etc. leave the attacker alone
      const SETATK = ['intimidate', 'download', 'intrepidsword', 'dauntlessshield', 'imposter'];
      if (target.ability !== ab0 && move && move.multihit && !move.lastHit && target.hp && (process.env.RNB_WS_LEAK_ALL || SETATK.includes(target.ability))) move.__rnbWS = rnbBid(target);
      if (!process.env.RNB_WS_LO_SHOWDOWN && target.ability !== ab0 && move && SETATK.includes(target.ability)) move.__rnbWSNoLO = true;   // S193
    }}); }
  // R2 S138 (fresh6 rnd_60278: Sheer Force Toucannon's Heat Wave still turned Kecleon Fire; exp130 ABILITY_COLOR_CHANGE (MOVEEND_ABILITIES)
  // has no Sheer Force check, Showdown skips AfterMoveSecondary for Sheer Force moves). RNB_COLORCHANGE_SHOWDOWN=1 = old.
  if (data.Abilities.colorchange && !process.env.RNB_COLORCHANGE_SHOWDOWN) { const cc = data.Abilities.colorchange;
    data.Abilities.colorchange = Object.assign({}, cc, {onDamagingHit(damage, target, source, move) {
      if (move && move.hasSheerForce && source && source.hasAbility('sheerforce')) return cc.onAfterMoveSecondary.call(this, target, source, move);
      // R6 S216 (fresh17 rnd_170976, fix/scen/r6cc.json: Surging Strikes 89 -> 53 -> 17 into Kecleon): MOVEEND_ABILITIES runs after EVERY hit of a
      // multi-hit move, so Color Change retypes the holder before the next hit. RNB_CC_MULTI_SHOWDOWN=1 = old.
      if (move && move.multihit && !move.lastHit && !process.env.RNB_CC_MULTI_SHOWDOWN) return cc.onAfterMoveSecondary.call(this, target, source, move); }}); }
  // R2 S139 (fresh6 rnd_60332: Spikes damage before Stealth Rock although SR was set first; exp130 switch-in hazard order Spikes, Stealth
  // Rock, Toxic Spikes, Sticky Web): Showdown orders equal SwitchIn handlers by creation. RNB_HAZARD_ORDER_SHOWDOWN=1 = old.
  if (!process.env.RNB_HAZARD_ORDER_SHOWDOWN) for (const [id, pr] of [['spikes', 0.4], ['stealthrock', 0.3], ['toxicspikes', 0.2], ['stickyweb', 0.1]]) {
    const m = data.Moves[id]; if (!m || !m.condition || !m.condition.onSwitchIn) continue;
    data.Moves[id] = Object.assign({}, m, {condition: Object.assign({}, m.condition, {onSwitchInPriority: pr})}); }
  // BUG-639: Run & Bun Attract / Cute Charm infatuate regardless of gender (docs/mechanics.md:298, user-verified; ./rnb models player M / AI F so they
  // always work). Showdown's attract onTryImmunity (move) and onStart (volatile) refuse same-gender / genderless pairs ("-immune"). The move check is dropped; run the original onStart with M/F genders swapped in
  // for the duration of the call (other rules: Oblivious / Aroma Veil / already infatuated / Substitute / Mental Herb stay Showdown's). RNB_ATTRACT_GENDER=1 = old.
  if (data.Moves.attract && data.Moves.attract.condition && !process.env.RNB_ATTRACT_GENDER) { const at = data.Moves.attract, os = at.condition.onStart;
    data.Moves.attract = Object.assign({}, at, {onTryImmunity() { return true; }, condition: Object.assign({}, at.condition, {onStart(pokemon, source, effect) {
      const gp = pokemon.gender, gs = source.gender; pokemon.gender = 'M'; source.gender = 'F';
      try { return os.call(this, pokemon, source, effect); } finally { pokemon.gender = gp; source.gender = gs; } }})}); }
  // R6 S217: Ice Face does not act inside a doubles Explosion / Self-Destruct loop (move.__rnbIFOff, set in their onTryMove)
  if (data.Abilities.iceface && !process.env.RNB_XIF_DOUBLES_SHOWDOWN) { const a = data.Abilities.iceface;
    // R6 S244: a target busted at the START of this physical move (move.__rnbIFEarly = its battler id) still has this hit blocked: run the
    // Showdown handlers as if it were still in Ice form
    const early = (t, m) => m && m.__rnbIFEarly !== undefined && t && t.side && m.__rnbIFEarly === rnbBid(t) && t.species.id === 'eiscuenoice' && m.category === 'Physical';
    data.Abilities.iceface = Object.assign({}, a, {
      onDamage(damage, target, source, effect) { if (effect && effect.__rnbIFOff) return;
        if (early(target, effect) && effect.effectType === 'Move' && !effect.__rnbIFUsed) { effect.__rnbIFUsed = true; effect.__rnbIceFace = true; (effect.__rnbIceFaceT = effect.__rnbIceFaceT || []).push(rnbBid(target)); return 0; }
        return a.onDamage.call(this, damage, target, source, effect); },
      onCriticalHit(target, type, move) { if (move && move.__rnbIFOff) return; if (early(target, move) && !move.__rnbIFUsed) return false; return a.onCriticalHit.call(this, target, type, move); },
      onEffectiveness(typeMod, target, type, move) { if (move && move.__rnbIFOff) return;
        if (early(target, move) && !move.__rnbIFUsed && !(target.volatiles['substitute'] && !move.flags['bypasssub']) && target.runImmunity(move)) return 0;
        return a.onEffectiveness.call(this, typeMod, target, type, move); }}); }
  // clear caches so the patched data is used
  if (dex.abilities && dex.abilities.abilityCache) dex.abilities.abilityCache.clear();
  if (dex.items.itemCache) dex.items.itemCache.clear();
  dex.moves.moveCache.clear(); dex.moves.allCache = null; dex.conditions.conditionCache.clear();

  // ---- crit chance: R&B uses the gen6 table (1/16, 1/8, 1/2, 1); gen8 stage 0 is 1/24 and only that call uses den 24 ----
  const rc = Battle.prototype.randomChance;
  Battle.prototype.randomChance = function (num, den) { return rc.call(this, num, den === 24 ? 16 : den); };
  // ROM retaliate timer = 2 from a faint until the next end of turn (romSpreadCount's P(2))
  // R2 S120 (fresh4 rnd_40321; exp130 BattleScript_EffectHitEscape: moveendfrom MOVEEND_TARGET_VISIBLE (Life Orb, Rocky Helmet...) then
  // jumpifcantswitch BS_ATTACKER + openpartyscreen with no HP check): a U-turn/Volt Switch/Flip Turn user that faints after its hit is
  // replaced at once, mid-turn (the next mover's Metal Burst hits the replacement). RNB_PIVOT_FAINT_SHOWDOWN=1 = old.
  if (!process.env.RNB_PIVOT_FAINT_SHOWDOWN) { const fm0 = Battle.prototype.faintMessages;
    Battle.prototype.faintMessages = function (...a) {
      const r = fm0.apply(this, a);
      if (this.__rnbWSPend) { const {t, s, ta} = this.__rnbWSPend; this.__rnbWSPend = null; if (s && s.hp && t) { const a1 = s.ability, a2 = ta || t.ability;   // ta: the holder's ability at the hit (a faint resets it to the base ability)
        this.singleEvent('End', s.getAbility(), s.abilityState, s);
        s.ability = a2; s.abilityState = this.initEffectState({id: a2, target: s}); t.ability = a1;
        this.add('-activate', s, 'Skill Swap', '', '', '[of] ' + t);
        // R4 S193 (dev15 rnd_150480: Gyarados KO'd Runerigus with Waterfall, the swap gave Runerigus Intimidate -> NO Life Orb recoil on Gyarados):
        // the holder's switch-in activation leaves gBattlerAttacker = holder (S185 list), so the move end's Life Orb checks the fainted holder
        if (!process.env.RNB_WS_LO_SHOWDOWN && this.activeMove && ['intimidate', 'download', 'intrepidsword', 'dauntlessshield', 'imposter'].includes(a1)) this.activeMove.__rnbWSNoLO = true;
        // rs rnd_1308: the swapped-in abilities still activate, even the KO'd holder's (its new Intimidate lowered the attacker)
        t.abilityState = this.initEffectState({id: a1, target: t});
        const ab = t.getAbility(); if (ab && ab.onStart) { const f0 = t.fainted, a0 = t.isActive; t.fainted = false; t.isActive = true;
          try { this.singleEvent('Start', ab, t.abilityState, t); } finally { t.fainted = f0; t.isActive = a0; } }
        this.singleEvent('Start', s.getAbility(), s.abilityState, s); } }   // S141
      for (const sd of this.sides) for (const p of sd.active) if (p && p.__rnbPivotFaint) { p.__rnbPivotFaint = false; if (p.fainted && !this.ended && this.canSwitch(sd)) p.switchFlag = true; }
      return r;
    }; }
  const pf = Pokemon.prototype.faint;
  Pokemon.prototype.faint = function (...a) {
    { const B = this.battle, m = B && B.activeMove; if (m && m.selfSwitch === true && B.activePokemon === this && this.switchFlag && !this.fainted) this.__rnbPivotFaint = true; }
    // an exploding user faints in the ROM only after its own damage loop (fresh dbl_10039: Genesect's Explosion still counted P(2) = 0)
    const b = this.battle;
    if (this.side) { if (b && b.activeMove && b.activeMove.selfdestruct === 'always' && b.activePokemon === this) this.side.__rnbRetalPending = true; else { this.side.__rnbRetal2 = true; this.side.__rnbRetalTimer = 2; } }
    // R7 S294 (fresh18 dbl_180254): a weather-damage faint happens in the FIELD end-of-turn phase before ENDTURN_RETALIATE, which already
    // decrements the new timer (2 -> 1): next turn the GetMoveTargetCount partner bug no longer counts (spread 1 target = full damage)
    if (this.side && b && !b.activeMove && b.__rnbResidualTurn === b.turn && b.effect && b.effect.effectType === 'Weather' && !process.env.RNB_RETAL_WEATHER_SHOWDOWN) { this.side.__rnbRetal2 = false; this.side.__rnbRetalTimer = 1; }
    return pf.apply(this, a);
  };
  // ROM-DIFF (2026-10-18, fix/scen/galecorr.json): Corrosion bypasses the Poison/Steel immunity only for STATUS moves (Toxic on Metagross
  // works, Sludge Bomb poisons Snorlax), not for damaging-move secondaries (Poison Fang / Smog never poison Muk). Showdown bypasses for both.
  const ss0 = Pokemon.prototype.setStatus;
  Pokemon.prototype.setStatus = function (status, source, sourceEffect, ignoreImmunities) {
    const st = typeof status === 'string' ? status : status && status.id;
    const src = source || (this.battle.event && this.battle.event.source), eff = sourceEffect || this.battle.effect;
    if (!process.env.RNB_CORROSION_SHOWDOWN && ['psn', 'tox'].includes(st) && src && src !== this && src.hasAbility && src.hasAbility('corrosion') &&
        eff && eff.effectType === 'Move' && eff.category !== 'Status' && (this.hasType('Poison') || this.hasType('Steel'))) return false;
    return ss0.call(this, status, source, sourceEffect, ignoreImmunities);
  };
  // gBattleScripting.battler on move effects (SetMoveEffect): attacker, or the move's target when the effect hits the user
  const sbMove = (battle, target, sourceEffect) => {
    const m = battle.activeMove, u = battle.activePokemon;
    if (!m || !u || !target || !(sourceEffect === undefined || sourceEffect === null || (sourceEffect.effectType === 'Move'))) return;
    // self effect: the move's target (gBattlerTarget = the last target hit; Showdown's activeTarget can be the user, fresh3 rnd_30635)
    let t = u;
    if (target === u) { const h = m.__rnbHits; const k = h && Object.keys(h).length ? Math.max(...Object.keys(h).map(Number)) : null;
      t = k !== null ? (battle.sides[k & 1] && battle.sides[k & 1].active[k >> 1]) : battle.activeTarget;
      // S126: the target was KO'd -> tryfaintmon after this effect leaves battler = gBattlersCount-1
      if (!process.env.RNB_SB_R2_OFF && t && t.side && t.hp <= 0 && t !== u) { battle.__rnbSB = battle.sides.length * battle.sides[0].active.length - 1; return; } }
    if (t && t.side) battle.__rnbSB = sbSlot(t);
  };
  const av0 = Pokemon.prototype.addVolatile;
  Pokemon.prototype.addVolatile = function (status, source, sourceEffect, ...a) {
    const r = av0.call(this, status, source, sourceEffect, ...a);
    const id = typeof status === 'string' ? status : status && status.id;
    // R2 S88: only effects the ROM applies through SetMoveEffect (1.3: Leech Seed / Attract / Curse / Taunt / Encore / Torment / Yawn / Heal
    // Block / Embargo / Nightmare / Octolock have their own commands and leave gBattleScripting.battler alone)
    const L = process.env.RNB_SB_R2_OFF ? ['flinch', 'confusion', 'partiallytrapped', 'leechseed', 'attract', 'curse', 'nightmare', 'taunt', 'encore', 'torment', 'embargo', 'healblock', 'yawn', 'octolock', 'trapped', 'saltcure']
      : ['flinch', 'confusion', 'partiallytrapped', 'trapped', 'saltcure'];
    if (r && L.includes(id)) sbMove(this.battle, this, sourceEffect);
    return r;
  };
  const sst = Pokemon.prototype.setStatus;
  Pokemon.prototype.setStatus = function (status, source, sourceEffect, ...a) {
    const r = sst.call(this, status, source, sourceEffect, ...a);
    // R7 S290 (heldA rnd_500765): SetMoveEffect's sleep / freeze cases call CancelMultiTurnMoves: a charging (Ice Burn, Fly...) or thrashing /
    // rolling mon that gets frozen or put to sleep is released from the lock (the player may choose again, e.g. switch). RNB_CANCEL_MULTI_SHOWDOWN=1 = old.
    if (r && !process.env.RNB_CANCEL_MULTI_SHOWDOWN && ['frz', 'slp'].includes(this.status) && (sourceEffect || this.battle.effect) && (sourceEffect || this.battle.effect).effectType === 'Move' && this !== this.battle.activePokemon) {
      const tt = this.volatiles['twoturnmove']; if (tt) { const mid = tt.move; delete this.volatiles['twoturnmove']; if (mid) delete this.volatiles[mid]; }
      for (const v of ['lockedmove', 'rollout', 'iceball', 'uproar', 'bide']) delete this.volatiles[v]; }
    // (R2 S88: a self-inflicted status (Rest: Cmd_trysetrest) does not go through SetMoveEffect: fresh3 dbl_30222)
    if (r && this.status && (process.env.RNB_SB_R2_OFF || this !== this.battle.activePokemon)) sbMove(this.battle, this, sourceEffect || this.battle.effect);
    return r;
  };
  // R2 S69 more gBattleScripting.battler setters (1.3 battle_util.c): ITEMEFFECT_NORMAL/MOVE_END/ON_SWITCH_IN activations = holder (Leftovers,
  // Black Sludge, berries, herbs: line 7378/7414/7095), Shell Bell / Throat Spray = attacker (7477/7510), ABILITYEFFECT_ENDTURN Speed Boost /
  // Shed Skin / Ball Fetch = holder, Healer = partner, ABILITYEFFECT_IMMUNITY cures / WEATHER_FORM / (ATK_)SYNCHRONIZE = holder
  // (fresh2 rnd_20893: Speed Boost at end of turn -> the Maranga holder's next hit removes its own berry). RNB_SB_R2_OFF=1 = without.
  if (!process.env.RNB_SB_R2_OFF) {
    const SB_ITEMS = new Set(['leftovers', 'blacksludge', 'shellbell', 'throatspray']);
    const SB_ABIL = new Set(['speedboost', 'shedskin', 'ballfetch', 'limber', 'insomnia', 'vitalspirit', 'immunity', 'waterveil', 'waterbubble', 'magmaarmor',
      'owntempo', 'oblivious', 'pastelveil', 'forecast', 'flowergift', 'synchronize']);
    const sbFrom = (battle, holder, eff) => {
      if (!eff || !holder || !holder.side) return;
      if (eff.effectType === 'Item' && SB_ITEMS.has(eff.id)) battle.__rnbSB = sbSlot(holder);
      else if (eff.effectType === 'Ability' && SB_ABIL.has(eff.id)) battle.__rnbSB = sbSlot(holder);
      else if (eff.effectType === 'Ability' && eff.id === 'healer') { const pa = holder.side.active.find(q => q && q !== holder); if (pa) battle.__rnbSB = sbSlot(pa); }
    };
    const hl1 = Battle.prototype.heal;
    Battle.prototype.heal = function (damage, target, source, effect, ...a) {
      if (this.ended && !process.env.RNB_WEATHER_WIPE_SHOWDOWN) return false;   // S124
      const r = hl1.call(this, damage, target, source, effect, ...a);
      const eff = effect || this.effect, h = this.effectState && this.effectState.target && this.effectState.target.side ? this.effectState.target : target;
      if (r) sbFrom(this, h, eff);
      // S142 (fresh6 rnd_60711: full-HP Mimikyu's Drain Punch -> Iron Barbs then pierced Disguise): the drain script's orword
      // HITMARKER_IGNORE_DISGUISE runs even when the heal is 0 (attacker at full HP)
      if ((r || (!process.env.RNB_DRAIN_FULL_SHOWDOWN && eff && (eff.id || eff) === 'drain' && target && target.hp)) && eff && ['leftovers', 'blacksludge', 'drain', 'shellbell'].includes(eff.id || eff)) { this.__rnbIgnDisg = true; if (this.__rnbDeferFaint) this.__rnbIgnDisgEOT = this.turn; }   // S82
      return r;
    };
    const dm1 = Battle.prototype.damage;
    Battle.prototype.damage = function (damage, target, source, effect, ...a) {
      if (this.ended && !process.env.RNB_WEATHER_WIPE_SHOWDOWN) return false;   // S124
      const r = dm1.call(this, damage, target, source, effect, ...a);
      const eff = effect || this.effect;
      if (r && eff && eff.id === 'blacksludge') sbFrom(this, target, eff);
      const eid = typeof eff === 'string' ? eff : eff && eff.id;
      // R2 S124 (fresh4 dbl_40056; exp130 BattleScript_DamagingWeatherLoop: weatherdamage (Ice Body heal included) per battler in turn
      // order, then tryfaintmon + checkteamslost): a team wiped by sandstorm/hail ends the battle before the later battlers' Ice Body heal
      if (!process.env.RNB_WEATHER_WIPE_SHOWDOWN && this.__rnbDeferFaint && ['hail', 'sandstorm'].includes(eid)) { const tg = target || (this.event && this.event.target); if (tg && tg.side && !tg.hp && tg.side.pokemon.every(p => !p.hp)) this.faintMessages(); }
      if (r && ['lifeorb', 'blacksludge', 'stickybarb', 'recoil', 'highjumpkick', 'jumpkick', 'clangoroussoul', 'mindblown', 'steelbeam'].includes(eid)) { this.__rnbIgnDisg = true; if (this.__rnbDeferFaint) this.__rnbIgnDisgEOT = this.turn; }   // S82
      if (r && ['lifeorb', 'recoil'].includes(eid) && target) target.__rnbSelfHurtAct = this.__rnbActSeq;   // S95
      // R4 S192 (dev15 rnd_150386, fix/scen/r4eot.json: poison/burn/toxic tick drops the holder below 1/2 -> Sitrus eaten BEFORE the wrap tick;
      // Showdown checks after the whole residual): a battler's HP berry is checked right after each of its own end-of-turn damage ticks
      { const tg = target || (this.event && this.event.target);
      if (!process.env.RNB_EOT_BERRY_SHOWDOWN && r && this.__rnbDeferFaint && tg && tg.side && tg.hp > 0 && !tg.__rnbHoldEOT && ['psn', 'tox', 'brn', 'partiallytrapped', 'hellroommagmastorm', 'leechseed', 'curse', 'nightmare', 'saltcure'].includes(eid)) {
        const it = tg.getItem(); if (it && it.isBerry && it.onUpdate) this.singleEvent('Update', it, tg.itemState, tg); } }
      return r;
    };
    const cs1 = Pokemon.prototype.cureStatus;
    Pokemon.prototype.cureStatus = function (...a) { const had = this.status; const r = cs1.apply(this, a); if (had && !this.status) sbFrom(this.battle, this, this.battle.effect); return r; };
    const rv1 = Pokemon.prototype.removeVolatile;
    Pokemon.prototype.removeVolatile = function (st, ...a) { const r = rv1.call(this, st, ...a); const e = this.battle.effect; if (r && e && e.effectType === 'Ability' && ['owntempo', 'oblivious'].includes(e.id)) sbFrom(this.battle, this, e); return r; };
    const fc1 = Pokemon.prototype.formeChange;
    Pokemon.prototype.formeChange = function (sp, source, ...a) { const r = fc1.call(this, sp, source, ...a); if (r && source && source.effectType === 'Ability') sbFrom(this.battle, this, source); return r; };
  }
  // R2 S104 (rd dbl_318: after Aura Sphere KO'd Cloyster the ROM's battler was 3; ROM hook 0x80636c6 writes 0..3): every faint goes through
  // BattleScript_FaintAttacker/FaintTarget -> tryactivatesoulheart loops gBattleScripting.battler over all battlers -> gBattlersCount-1
  // (or a Soul-Heart holder that activates). RNB_SB_R2_OFF=1 = off.
  if (!process.env.RNB_SB_R2_OFF) { const pf1 = Pokemon.prototype.faint;
    Pokemon.prototype.faint = function (...a) { const B = this.battle;
      // a spread move: the ROM handles the targets one by one, so a Kee/Maranga of a LOWER battler id still sees the value from before this faint
      if (B && B.activeMove && B.activeMove.spreadHit && B.__rnbSBFaintBid === undefined) { B.__rnbSBPrev = B.__rnbSB; B.__rnbSBFaintBid = rnbBid(this); }
      // R2 S129 (fresh1 rnd_10047): R&B runs the attacker's recoil / Life Orb AFTER the target-item move-end steps (Kee/Maranga), so a
      // recoil KO's battler reset comes after them: defer it to the end of the move (acts.runMove hook)
      const ef = a[1], eid = ef && (ef.id || ef);
      if (!process.env.RNB_SB_RECOIL_NOW && B && B.activeMove && B.activePokemon === this && ['recoil', 'lifeorb'].includes(eid)) { B.__rnbSBFaintPend = true; return pf1.apply(this, a); }
      // R6 S227 (dev20 rnd_202426, fix/scen/r6xkee.json): an Explosion / Self-Destruct / Misty Explosion user's faint is handled by the script's
      // final tryfaintmon BS_ATTACKER, after the per-target Kee/Maranga step (Showdown faints it before the hit): defer the battler reset too
      if (!process.env.RNB_SB_XFAINT_NOW && B && B.activeMove && B.activePokemon === this && B.activeMove.selfdestruct) { B.__rnbSBFaintPend = true; return pf1.apply(this, a); }
      const r = pf1.apply(this, a); if (B && B.sides) B.__rnbSB = B.sides.length * B.sides[0].active.length - 1; return r; }; }
  // R6 S232 (dev20 rnd_207826, fix/scen/r6disgheal.json): an HP heal written through Cmd_datahpupdate WITHOUT HITMARKER_IGNORE_DISGUISE hits the
  // Disguise branch: a Disguise Mimikyu that eats an HP berry (Sitrus / Oran / confusion berries: BattleScript_ItemHealHP_*) or receives a
  // Leech Seed drain busts instead of healing (berry still used). Recover / Leftovers / drain moves / Shell Bell heal normally (ROM-checked).
  // RNB_DISG_HEAL_SHOWDOWN=1 = old.
  if (!Battle.prototype.__rnbDH && !process.env.RNB_DISG_HEAL_SHOWDOWN) { Battle.prototype.__rnbDH = true; const bh0 = Battle.prototype.heal;
    Battle.prototype.heal = function (damage, target, source, effect) {
      const t = target || (this.event && this.event.target); const ef = effect || this.effect;
      if (t && ef && t.species && ['mimikyu', 'mimikyutotem'].includes(t.species.id) && t.hasAbility('disguise') && !t.transformed && !(t.abilityState && t.abilityState.busted) &&
          ((ef.effectType === 'Item' && ef.isBerry) || ef.id === 'leechseed')) {
        this.add('-activate', t, 'ability: Disguise'); t.abilityState.busted = true;
        this.singleEvent('Update', t.getAbility(), t.abilityState, t); return 0; }
      return bh0.call(this, damage, target, source, effect); }; }
  const bst = Battle.prototype.boost;
  Battle.prototype.boost = function (boost, target, source, effect, ...a) {
    // R2 S84 (fresh2 rnd_20830: Memento on a White Herb holder -> herb restores Atk at once, the later -2 SpA stays; = docs/bug_list Shell
    // Smash): each stat of a multi-stat change is its own statbuffchange in the ROM scripts and the herb fires after the first drop. Split the
    // change: stats in order, White Herb checked right after the first one that leaves a negative stage. RNB_WHITEHERB_SPLIT_OFF=1 = off.
    { const tg = target || (this.effectState && this.effectState.target);
      const keys = boost ? Object.keys(boost).filter(k => boost[k]) : [];
      const ef = effect || this.effect;   // status-move scripts only (Memento/Tickle/Shell Smash...); a damaging move's MOVE_EFFECT changes all stats at once (CC/Superpower: herb restores both)
      if (!process.env.RNB_WHITEHERB_SPLIT_OFF && ef && ef.effectType === 'Move' && ef.category === 'Status' && tg && tg.hasItem && tg.hasItem('whiteherb') && keys.length > 1 && keys.some(k => boost[k] < 0) && !this.__rnbWHSplit) {
        this.__rnbWHSplit = true; let r0;
        try {
          for (const k of keys) {
            const r = Battle.prototype.boost.call(this, {[k]: boost[k]}, target, source, effect, ...a); if (r0 === undefined || r) r0 = r;
            if (tg.hasItem('whiteherb') && Object.values(tg.boosts).some(v => v < 0)) this.singleEvent('Start', tg.getItem(), tg.itemState, tg);
          }
        } finally { this.__rnbWHSplit = false; }
        return r0;
      } }
    { const tg0 = target || (this.effectState && this.effectState.target);
      if (tg0 && boost && Object.entries(boost).some(([k, v]) => v < 0 && tg0.boosts[k] > -6)) tg0.__rnbLoweredTurn = this.turn;
      if (tg0 && boost && Object.entries(boost).some(([k, v]) => v > 0 && tg0.boosts[k] < 6)) tg0.__rnbRaisedTurn = this.turn; }
    const e0 = effect || this.effect, am = this.activeMove, tg = target || (this.effectState && this.effectState.target);
    if (!process.env.RNB_MULTIHIT_CAP_SHOWDOWN && e0 && e0.effectType === 'Ability' && am && am.multihit && !am.multiaccuracy /* R7 S286 (fresh18 rnd_180440): Triple Kick/Axel's own loop keeps going (Stamina at +6) */ && tg && tg !== this.activePokemon && boost &&
        Object.entries(boost).some(([k, v]) => (v > 0 && tg.boosts[k] >= 6) || (v < 0 && tg.boosts[k] <= -6))) am.__rnbStop = true;
    const r = bst.call(this, boost, target, source, effect, ...a);
    const e = effect || this.effect, m = this.activeMove;
    if (r && e && e.effectType === 'Ability' && e.id === 'speedboost' && !process.env.RNB_SB_R2_OFF) { const h = target || (this.effectState && this.effectState.target); if (h && h.side) this.__rnbSB = sbSlot(h); }
    if (r && m && e && e.effectType === 'Move' && m.category !== 'Status') sbMove(this, target || this.effectState && this.effectState.target, e);   // damaging-move secondary/self stat effects
    // R6 S240 (dev20 dbl_201045, fix/scen/r6whspread.json): in a spread move the target's White Herb fires in its own per-target move end,
    // before the NEXT target is hit (and that target's secondary re-points gBattleScripting.battler to the attacker): fire it at once
    { const t1 = target || (this.effectState && this.effectState.target);
      if (!process.env.RNB_WH_SPREAD_SHOWDOWN && r && m && m.spreadHit && e && e.effectType === 'Move' && m.category !== 'Status' && t1 && t1 !== this.activePokemon &&
          t1.hasItem && t1.hasItem('whiteherb') && Object.values(t1.boosts).some(v => v < 0)) this.singleEvent('Start', t1.getItem(), t1.itemState, t1); }

    return r;
  };
  const ei1 = Pokemon.prototype.eatItem;
  // R6 S243 (dev20 dbl_201715, fix/scen/r6stolenberry.json): a berry taken by Magician / Thief / Covet / Pickpocket (MOVEEND_MAGICIAN and
  // later steps, after the item checks) is not checked until the holder's next item check: its next hit taken or the end of turn. Showdown's
  // setItem triggers Update at once (1-HP Hoopa ate the stolen Iapapa). RNB_STOLEN_EAT_SHOWDOWN=1 = old.
  if (!Pokemon.prototype.__rnbSI && !process.env.RNB_STOLEN_EAT_SHOWDOWN) { Pokemon.prototype.__rnbSI = true; const si0 = Pokemon.prototype.setItem;
    Pokemon.prototype.setItem = function (item, ...a) { const e = this.battle && this.battle.effect; const r = si0.call(this, item, ...a);
      if (r && e && ['magician', 'thief', 'covet', 'pickpocket'].includes(e.id)) this.__rnbStoleBlock = true;
      if (r && e && e.id === 'pickpocket' && this.battle) this.__rnbPPTurn = this.battle.turn;   // R6 S256
      // R7 S275 (all30 dbl_300084, fix/scen/r7trickd.json + r7trickb.json): the Trick / Switcheroo USER's new berry is not checked by the
      // move's own move end; the next action's MOVEEND_ITEM_EFFECTS_ALL eats it (S116 hold: a pinch boost goes to that move's target)
      if (r && e && ['trick', 'switcheroo'].includes(e.id) && this.battle && this.battle.activePokemon === this && !process.env.RNB_TRICK_HOLD_SHOWDOWN) this.__rnbHoldBerry = true;
      return r; };
    const dmg0 = Battle.prototype.spreadDamage;
    Battle.prototype.spreadDamage = function (damage, targetArray, ...a) { const r = dmg0.call(this, damage, targetArray, ...a);
      for (const t of targetArray || []) if (t && t.__rnbStoleBlock) { t.__rnbStoleBlock = false; if (t.hp > 0) { const it = t.getItem(); if (it && it.isBerry && it.onUpdate) this.singleEvent('Update', it, t.itemState, t); } }
      return r; }; }
  Pokemon.prototype.eatItem = function (...a) { if (this.__rnbSwIn && this.getItem().isBerry && !process.env.RNB_SWIN_BERRY_SHOWDOWN) return false;   // R6 S223
    if (this.__rnbStoleBlock && this.battle && !this.battle.__rnbResidual && this.battle.__rnbResidualTurn !== this.battle.turn) return false;   // R6 S243
    if (this.__rnbStoleBlock) this.__rnbStoleBlock = false;
    // R6 S228 (dev20 rnd_203321, fix/scen/r6custapsb.json): BattleScript_CustapBerryActivation works on BS_ATTACKER (removeitem BS_ATTACKER):
    // eating a Custap Berry does not move gBattleScripting.battler. RNB_CUSTAP_SB_ON=1 = old.
    const id0 = this.item;
    const r = ei1.apply(this, a); if (r && !(id0 === 'custapberry' && !process.env.RNB_CUSTAP_SB_ON)) { this.battle.__rnbSB = sbSlot(this); if (this.battle.turn === 0) this.battle.__rnbSBItem0 = true; } return r; };
  // gems and other consumed items set it to the holder too (fresh rnd_10149: Arcanine's Fire Gem fired, then Lycanroc's Maranga 'removed'
  // the gem-less Arcanine's item and Lycanroc kept its berry)
  const ui1 = Pokemon.prototype.useItem;
  // R2 S70: only items whose ROM activation sets it (1.3: herbs 7174/7378, Weakness Policy / Adrenaline Orb / item stat raise scripts, Eject
  // Button / Red Card / Eject Pack moveend, Throat Spray, Room Service + terrain seeds loops). Gems / Focus Sash / Power Herb / Air Balloon do NOT
  // (dbl_20148: Water Gem used, the battler stayed 3). RNB_SB_R2_OFF=1 = every useItem (round-1 S53).
  const SB_USE = new Set(['whiteherb', 'mentalherb', 'weaknesspolicy', 'adrenalineorb', 'ejectbutton', 'redcard', 'ejectpack', 'throatspray', 'roomservice',
    'electricseed', 'grassyseed', 'mistyseed', 'psychicseed', 'absorbbulb', 'cellbattery', 'luminousmoss', 'snowball', 'blunderpolicy']);
  Pokemon.prototype.useItem = function (...a) { const id = this.item; const r = ui1.apply(this, a);
    if (r && (id === 'ejectbutton' || id === 'ejectpack') && (this.battle.activeMove || process.env.RNB_EJECT_HAZ_ANY)) this.side.__rnbEjectPend = true;   // R6 S221 (R7: only ejects during a move; cv W007 Sticky Web entry eject -> normal hazards)
    if (r && (process.env.RNB_SB_R2_OFF || SB_USE.has(id))) { this.battle.__rnbSB = sbSlot(this); if (this.battle.turn === 0) this.battle.__rnbSBItem0 = true; } return r; };
  // ROM-DIFF (2026-10-18, coverage D056/T003: Jolteon@Iron Ball under Tailwind 295 -> 147*2 = 294; Scarf + paralysis 295 -> 442/4 = 110):
  // ROM GetBattlerTotalSpeedStat floors after EVERY step in its own order: weather abilities x2, Quick Feet 1.5 / Surge Surfer x2 / Slow Start
  // /2, then the stat stage (n/10 table), then item (Macho Brace / power items / Iron Ball /2, Choice Scarf 1.5, Quick Powder Ditto x2),
  // Tailwind x2, Unburden x2, paralysis /4 (R&B). Showdown chains the modifiers. RNB_SPEED_SHOWDOWN=1 = old.
  const gs0 = Pokemon.prototype.getStat;
  const STAGE = [[10, 40], [10, 35], [10, 30], [10, 25], [10, 20], [10, 15], [10, 10], [15, 10], [20, 10], [25, 10], [30, 10], [35, 10], [40, 10]];
  Pokemon.prototype.getStat = function (statName, unboosted, unmodified) {
    if (process.env.RNB_SPEED_SHOWDOWN || statName !== 'spe' || unboosted || unmodified) return gs0.call(this, statName, unboosted, unmodified);
    const B = this.battle, ab = this.getAbility().id, f = B.field, umb = this.hasItem('utilityumbrella');
    let sp = this.storedStats.spe;
    if (!f.suppressingWeather()) {
      if (ab === 'swiftswim' && !umb && f.isWeather(['raindance', 'primordialsea'])) sp *= 2;
      else if (ab === 'chlorophyll' && !umb && f.isWeather(['sunnyday', 'desolateland'])) sp *= 2;
      else if (ab === 'sandrush' && f.isWeather('sandstorm')) sp *= 2;
      else if (ab === 'slushrush' && f.isWeather('hail')) sp *= 2;
    }
    if (ab === 'quickfeet' && this.status) sp = Math.floor(sp * 150 / 100);
    else if (ab === 'surgesurfer' && f.isTerrain('electricterrain')) sp *= 2;
    else if (ab === 'slowstart' && (this.volatiles['slowstart'] || (this.abilityState && this.abilityState.counter && !process.env.RNB_SLOWSTART_OLD))) sp = Math.floor(sp / 2);   // R6 S258: this Showdown keeps Slow Start in abilityState.counter (sweep swa_420152/153/154)
    const boosts = B.runEvent('ModifyBoost', this, null, null, {...this.boosts});
    const st = STAGE[Math.max(-6, Math.min(6, boosts.spe)) + 6];
    sp = Math.floor(sp * st[0] / st[1]);
    const it = this.getItem();
    if (this.ignoringItem()) {} else if (['machobrace', 'poweranklet', 'powerband', 'powerbelt', 'powerbracer', 'powerlens', 'powerweight', 'ironball'].includes(it.id)) sp = Math.floor(sp / 2);
    else if (it.id === 'choicescarf') sp = Math.floor(sp * 150 / 100);
    else if (it.id === 'quickpowder' && this.species.name === 'Ditto' && !this.transformed) sp *= 2;
    if (this.side.sideConditions['tailwind']) sp *= 2;
    if (!this.item && (this.volatiles['unburden'] || (ab === 'unburden' && this.abilityState && this.abilityState.unburden))) sp *= 2;   // ROM StealTargetItem / Trick / Bestow: gaining an item clears the flag (Vito's Hawlucha given a Sticky Barb)
    if (this.status === 'par' && ab !== 'quickfeet') sp = Math.floor(sp / 4);
    return sp;
  };
  // held berry after own recoil (see calcRecoilDamage hook)
  const eat0 = Pokemon.prototype.eatItem;
  Pokemon.prototype.eatItem = function (force, ...a) {
    // only the move-end (Update) berries wait: resist berries are eaten inside the damage calc (rs rnd_2029 Occa vs Flare Blitz)
    if (this.__rnbHoldEOT && !force) { const it = this.getItem(); if (!it.onSourceModifyDamage && !it.onDamagingHit && !it.onAfterMoveSecondary) return false; }   // S121
    // R3 S181 (dev11 dbl_110274: Crobat's Brave Bird left Gluttony Victreebel at 107/301 -> ROM Salac eaten at once, +1 Spe on Victreebel): the
    // TARGET's HP-threshold berries are checked at MOVEEND_ITEM_EFFECTS_TARGET (state 12), before MOVEEND_RECOIL (23); only the attacker (its
    // own recoil) and status-cure berries (status applied at RECOIL, e.g. Flare Blitz burn vs Lum) wait
    const HPB = ['sitrusberry', 'oranberry', 'berryjuice', 'figyberry', 'wikiberry', 'magoberry', 'aguavberry', 'iapapaberry', 'liechiberry', 'ganlonberry', 'salacberry', 'petayaberry', 'apicotberry', 'starfberry', 'lansatberry', 'micleberry', 'custapberry', 'enigmaberry'];
    if (this.__rnbHoldBerry && !force && !process.env.RNB_HOLD_TARGET_ALL && this.battle.activePokemon && this.battle.activePokemon !== this && this.__rnbMoveHitTurn === this.battle.turn &&
        HPB.includes(this.getItem().id)) return eat0.call(this, force, ...a);
    if (this.__rnbHoldBerry && !force) { const it = this.getItem(); if (!it.onSourceModifyDamage && !it.onDamagingHit && !it.onAfterMoveSecondary &&
      !(process.env.RNB_PINCH_TGT_OFF || !process.env.RNB_PINCH_NOHOLD ? false : ['liechiberry', 'ganlonberry', 'salacberry', 'petayaberry', 'apicotberry', 'starfberry', 'lansatberry', 'micleberry'].includes(it.id))) return false; }   // S95: stat pinch berries are not held (rnd_10072)
    return eat0.call(this, force, ...a);
  };
  // last HP actually removed by Pokemon.damage (the drain fix below needs the dealt amount Showdown passes to its inline drain heal)
  const pd = Pokemon.prototype.damage;
  Pokemon.prototype.damage = function (d, source, effect) { const r = pd.call(this, d, source, effect); this.battle.__rnbLastDealt = r;
    // R7 S295 (fresh18 dbl_180107): an attacker hurt by Rocky Helmet / Iron Barbs / Rough Skin during its own recoil move checks its HP berry
    // right then (before MOVEEND_RECOIL): the S160 recoil hold does not cover it. RNB_HELMET_BERRY_SHOWDOWN=1 = old.
    if (r > 0 && effect && ['rockyhelmet', 'ironbarbs', 'roughskin'].includes(effect.id) && this.__rnbHoldBerry && this.hp > 0 && this.battle.activePokemon === this && !process.env.RNB_HELMET_BERRY_SHOWDOWN) {
      this.__rnbHoldBerry = false; const it = this.getItem(); if (it && it.isBerry && it.onUpdate) this.battle.singleEvent('Update', it, this.itemState, this); }
    if (r > 0) this.battle.__rnbHpDealt = r;   // R3 S149: gHpDealt (only the hp-goes-down datahpupdate branch writes it)
    if (r > 0 && this.battle.effect && this.battle.effect.id === 'liquidooze' && this.battle.activePokemon === this) this.__rnbOozeHit = true;   // R3 S166
    // S110: gProtectStructs[def].physicalDmg/specialDmg (a damaging move's hit; not recoil/Life Orb/passive) or confusionSelfDmg
    if (r && effect && ((effect.effectType === 'Move' && effect.category !== 'Status' && source !== this) || effect.id === 'confusion')) this.__rnbMoveHitTurn = this.battle.turn;
    return r; };
  // ROM CalcMoveBasePowerAfterModifiers uses 0x14cc = 5324 for every 1.3x BP boost (Sheer Force, Sand Force, Analytic, Tough Claws, Punk
  // Rock, Battery, Power Spot) and 0x1547 = 5447 for the auras (static_damage.md); Showdown 5325 / 5448. Only BasePower-event chains change.
  const cm = Battle.prototype.chainModify;
  if (!process.env.RNB_BPMOD_SHOWDOWN) Battle.prototype.chainModify = function (num, den) {
    if (Array.isArray(num) && num[1] === 4096 && (num[0] === 5325 || num[0] === 5448) && this.event && this.event.id === 'BasePower') num = [num[0] - 1, 4096];
    // doubles Reflect / Light Screen / Aurora Veil: ROM UQ4.12 0xa8f = 2703 (CalcFinalDmg), Showdown 2732
    else if (Array.isArray(num) && num[0] === 2732 && num[1] === 4096 && this.event && this.event.id === 'ModifyDamage') num = [2703, 4096];
    return cm.call(this, num, den);
  };
  // ---- per-instance action hooks (installed on the first runAction of each battle) ----
  const ra = Battle.prototype.runAction;
  Battle.prototype.runAction = function (action) {
    if (!this.__rnbHooks) { this.__rnbHooks = true; installActionHooks(this); }
    const prev = this.__rnbAction; this.__rnbAction = action;
    if (action && action.choice === 'instaswitch' && action.pokemon && action.pokemon.side === this.p1) this.__rnbP1InstaTurn = this.turn;   // R4 S182
    const held = this.getAllActive().some(p => p.__rnbHoldBerry);
    // R2 S116: remember whose berry check was deferred into THIS action (pinch stat raise -> this action's gBattlerTarget)
    this.__rnbDeferEat = held ? this.getAllActive().filter(p => p.__rnbHoldBerry).map(rnbBid) : null; this.__rnbDeferAct = action;   // battler ids (serializable)
    // R2 S128: ROM gBattlerByTurnOrder snapshot for Analytic (all battlers incl. ones fainted this turn and absent/fainted slots)
    // R6 S238 (dev20 dbl_200863, fix/scen/r6analytic.json): gen8 re-sorts the remaining turn order after a speed change (Tailwind moved
    // Pincurchin ahead of Porygon2), and GetBattlerTurnOrderNum reads that updated order: rebuild the snapshot at EVERY action from the
    // battlers that already acted + the current queue. RNB_ANALYTIC_SNAP1=1 = old (first action only).
    if (action && this.turn > 0 && this.__rnbActTurn !== this.turn) { this.__rnbActTurn = this.turn; this.__rnbActed = []; }
    // (battler SLOTS: a switch's action.pokemon is the mon leaving; the slot keeps its place in the order)
    if (action && this.turn > 0 && ['move', 'switch', 'shift'].includes(action.choice) && action.pokemon && action.pokemon.side && this.__rnbActed && !this.__rnbActed.includes(rnbBid(action.pokemon))) this.__rnbActed.push(rnbBid(action.pokemon));
    if (action && this.turn > 0 && (this.__rnbOrderTurn !== this.turn || !process.env.RNB_ANALYTIC_SNAP1) && ['move', 'switch', 'shift'].includes(action.choice)) {
      this.__rnbOrderTurn = this.turn;
      const L = [action, ...this.queue.list].filter(a => a && a.pokemon && a.pokemon.side && ['move', 'switch', 'shift'].includes(a.choice));
      const ord = process.env.RNB_ANALYTIC_SNAP1 ? [] : this.__rnbActed.slice(); for (const a of L) if (!ord.includes(rnbBid(a.pokemon))) ord.push(rnbBid(a.pokemon));
      for (const sd of this.sides) for (const q of sd.active) if (q && !ord.includes(rnbBid(q))) {   // absent battler: stale speed, priority 0
        const sp = q.getStat('spe'); let i = ord.length; while (i > 0) { const pa = L.find(a => rnbBid(a.pokemon) === ord[i - 1]); if (pa && (pa.priority || 0) <= 0 && (pa.speed || 0) < sp) i--; else break; }
        ord.splice(i, 0, rnbBid(q)); }
      this.__rnbTurnOrder = ord;   // battler ids (serializable)
    }
    // R2 S121: Bad Dreams holds are released only by a move action (its move end) or the next end of turn
    if (action && (action.choice === 'move' || action.choice === 'residual')) {
      const eot = this.getAllActive().filter(p => p.__rnbHoldEOT);
      if (eot.length) { eot.forEach(p => { p.__rnbHoldEOT = false; }); this.__rnbDeferEat = [...(this.__rnbDeferEat || []), ...eot.map(rnbBid)]; }
      // gBattlerTarget = the CHOSEN target from the start of the move (a sleep-cancelled move never reaches spreadMoveHit)
      if (action.choice === 'move' && action.pokemon && action.move) {
        try { const t = this.getTarget(action.pokemon, action.move, action.targetLoc); if (t && t.side) this.__rnbTgt = (t.side.n === 0 ? 0 : 1) + 2 * t.position; } catch (e) {}
      }
    }
    for (const p of this.getAllActive()) p.__rnbHoldBerry = false;
    // end of turn: the held berries are checked before the residual damage (rs rnd_1307: Rawst/Lum cures before the burn tick)
    if ((held || this.__rnbDeferEat) && action && action.choice === 'residual') this.eachEvent('Update');
    // a recoil move's whole move-end item step is skipped in the ROM (see calcRecoilDamage hook): hold berries from the start of its use
    if (action && action.choice === 'move' && action.move && !process.env.RNB_RECOIL_BERRY_SHOWDOWN) {
      const mv = this.dex.moves.get(action.move.id || action.move);
      // R3 S160 (fresh8 dbl_80108: Rock Head Torterra's Wood Hammer -> Gardevoir's Salac eaten at once, +1 to Gardevoir): BattleScript_MoveEffectRecoil
      // jumps to RecoilEnd for Rock Head (no datahpupdate/tryfaintmon) -> no item-step skip
      if (mv.recoil && mv.id !== 'chloroblast' && (process.env.RNB_ROCKHEAD_HOLD_SHOWDOWN || !action.pokemon.hasAbility('rockhead'))) for (const p of this.getAllActive()) p.__rnbHoldBerry = true;
    }
    for (const sd of this.sides) if (sd.__rnbRetalPending) { sd.__rnbRetalPending = false; sd.__rnbRetal2 = true; sd.__rnbRetalTimer = 2; }
    // R2 S68 (fresh3 rnd_30318; ROM store-site hooks: 0x8046c0c = AbilityBattleEffects ABILITYEFFECT_ON_SWITCHIN `gBattleScripting.battler =
    // battler`): nothing sets it at a turn start. Battle start = weather/terrain (battler 0), then every battler's ON_SWITCHIN in speed order
    // (gBattlerByTurnOrder, GetWhoStrikesFirst ignoring moves) -> the SLOWEST battler, unless a battle-start item activation came after.
    if (!process.env.RNB_SB_TURNSTART && action && this.turn === 1 && !this.__rnbSB0) {
      this.__rnbSB0 = true;
      if (!this.__rnbSBItem0) {
        // R2 (80 ROM samples, scratch sb_start.py): order = speed desc (tie: lower battler first); an ability that ANNOUNCES on entry
        // (Unnerve, Pressure, Intimidate, weather/terrain setters...) makes TryDoEventsBeforeFirstTurn return and re-enter: the weather/terrain
        // calls run again with battler 0, then the loop continues -> final = the last battler, or 0 when the last battler's ability announced.
        const act = this.getAllActive().filter(p => p && p.hp > 0);
        // R4 S186 (fresh10 rnd_100787; fix/scen/r4sbstart*.json: a lead whose FIRST move slot has negative priority (Avalanche, Mirror Coat, Counter,
        // Vital Throw, Trick Room, Dragon Tail, Whirlwind, Focus Punch, Revenge) sorts last even when faster -> battle-start SB = that battler):
        // the battle-start turn order uses the priority of each battler's move slot 0 (no move chosen yet), then speed
        const pr0 = p => { if (process.env.RNB_SB_START_PRIO_OFF) return 0; const m = p.moveSlots && p.moveSlots[0] && this.dex.moves.get(p.moveSlots[0].id); return m && m.exists ? m.priority : 0; };
        act.sort((a, b) => (pr0(b) - pr0(a)) || (b.getStat('spe') - a.getStat('spe')) || (sbSlot(a) - sbSlot(b)));
        if (act.length) {
          const last = act[act.length - 1], tag = last.side.id + (last.position === 0 ? 'a' : 'b') + ': ', ab = last.ability;
          // 1.3 ABILITYEFFECT_ON_SWITCHIN cases with effect++ (unconditional ones listed; conditional ones read from the battle-start log)
          const ALWAYS = ['pastelveil', 'imposter', 'forewarn', 'download', 'slowstart', 'intrepidsword', 'dauntlessshield', 'moldbreaker', 'teravolt',
            'turboblaze', 'unnerve', 'asoneglastrier', 'asonespectrier', 'pressure', 'darkaura', 'fairyaura', 'aurabreak', 'comatose', 'airlock', 'cloudnine',
            'drizzle', 'drought', 'sandstream', 'snowwarning', 'primordialsea', 'desolateland', 'deltastream', 'intimidate', 'trace'];
          const log0 = this.log.slice(0, this.__rnbTurn1LogIdx || this.log.length);
          const announced = ALWAYS.includes(ab) || log0.some(l => l.startsWith('|-ability|' + tag) ||
            ((l.startsWith('|-fieldstart|') || l.startsWith('|-weather|') || l.startsWith('|-item|') || l.startsWith('|-formechange|') || l.startsWith('|detailschange|')) && l.includes('[of] ' + tag)) ||
            (l.startsWith('|-formechange|' + tag) || l.startsWith('|-activate|' + tag)));
          this.__rnbSB = announced ? 0 : sbSlot(last);   // (Intimidate / Trace also count, when last: dbl_10030 vs dbl_10005/15/17/34)
        }
      }
    }
    // R2 S71 (dbl_20236; ROM hook 0x803bc20 IsRunningFromBattleImpossible, called for every battler in order 1,0,3,2 at each action selection):
    // a battler kept in by an opposing Shadow Tag / Arena Trap / Magnet Pull sets gBattleScripting.battler = that trapper (first in index order),
    // unless it is a Ghost, holds a Smoke Ball or has Run Away (checked first). Shed Shell is not checked there.
    if (!process.env.RNB_SB_R2_OFF && action && this.turn > 0 && this.__rnbSBSel !== this.turn) {
      this.__rnbSBSel = this.turn;
      const mon = b => { const sd = this.sides[b & 1]; return sd && sd.active[b >> 1]; };
      for (const b of [1, 0, 3, 2]) {
        const p = mon(b); if (!p || p.fainted || !p.hp) continue;
        if (p.hasType('Ghost') || p.hasItem('smokeball') || p.hasAbility('runaway')) continue;
        const opp = [0, 2].map(x => x + (1 - (b & 1))).map(mon).filter(q => q && !q.fainted && q.hp);
        let t = opp.find(q => q.hasAbility('shadowtag') && !p.hasAbility('shadowtag'));
        if (!t) t = opp.find(q => q.hasAbility('arenatrap') && p.isGrounded());
        if (!t) t = opp.find(q => q.hasAbility('magnetpull') && p.hasType('Steel'));
        if (t) this.__rnbSB = sbSlot(t);
      }
    }
    if (process.env.RNB_SB_TURNSTART && action && this.turn > 0 && this.__rnbSBTurn !== this.turn && ['move', 'switch', 'beforeTurnMove', 'megaEvo', 'shift'].includes(action.choice)) {
      this.__rnbSBTurn = this.turn;   // round-1 model (turn start: last actor in turn order), opt-in
      const acts = [action, ...this.queue.list].filter(a => a.pokemon && ['move', 'switch'].includes(a.choice));
      if (acts.length) this.__rnbSB = sbSlot(acts[acts.length - 1].pokemon);
    }
    if (action && action.choice === 'move' && action.pokemon) { action.pokemon.__rnbEotTurn = this.turn; action.pokemon.__rnbEotPrio = action.priority || 0; }
    if (action && action.choice === 'move' && action.pokemon) action.pokemon.__rnbEotFrac = action.fractionalPriority || 0;   // R6 S234 (separate line: e2e E-12 anchors the line above)
    this.__rnbActSeq = (this.__rnbActSeq || 0) + 1; this.__rnbSBFaintBid = undefined;
    if (action && action.choice === 'move') for (const p of this.getAllActive()) { p.__rnbHpBefore = p.hp; p.__rnbHpAfterHit = undefined; }   // S105 hpBefore
    try { return ra.call(this, action); } finally { this.__rnbAction = prev;
      if (action && action.choice === 'runSwitch' && !process.env.RNB_INHERIT_OFF) for (const q of this.getAllActive()) {   // S83
        const inh = q.__rnbInherit; if (!inh) continue; q.__rnbInherit = null;
        // R7 S299 (dev31 rnd_310839, fix/scen/r7inh.json): a weather / terrain switch-in ability that changes the field ends the switch-in script
        // the same way (Drizzle / Psychic / Electric Surge: the newcomer uses the slot's move; Intimidate / Download do not). RNB_INHERIT_WT_OFF=1 = old.
        const wtAct = !process.env.RNB_INHERIT_WT_OFF && inh.wt0 !== undefined && inh.wt0 !== this.field.weather + '|' + this.field.terrain &&
          ['drizzle', 'drought', 'sandstream', 'snowwarning', 'electricsurge', 'psychicsurge', 'grassysurge', 'mistysurge', 'primordialsea', 'desolateland', 'deltastream'].includes(q.ability);
        if ((!wtAct && (!inh.item0 || inh.item0 === 'airballoon' || q.item === inh.item0)) || !q.hp || inh.idx < 0) continue;
        const ms = q.moveSlots[inh.idx]; if (!ms) continue;
        const act = inh.act; act.pokemon = q; act.move = this.dex.getActiveMove(ms.id); act.moveid = ms.id;
        this.getActionSpeed(act); this.queue.list.push(act); this.queue.sort();
      }
      // S82 HandleAction_ActionFinished; end-of-turn faint replacements are not actions (HandleFaintedMonActions): they keep an EOT-set flag
      // (fresh1 dbl_10189: Leftovers at EOT, Mimikyu replaces a fainted mon, the next turn's first move pierces its Disguise)
      if (action && ['move', 'switch', 'instaswitch', 'shift'].includes(action.choice) && !(action.choice !== 'move' && this.__rnbIgnDisgEOT === this.turn)) this.__rnbIgnDisg = false; }
  };
}

// R&B DoBattlerEndTurnEffects case index per Showdown residual effect (0x08043538 jump table; see C19 note in installActionHooks)
const ROM_EOT = {ingrain: 0, aquaring: 1, leftovers: 3, blacksludge: 3, rnbsludge2: 33, rnbic5: 5, rnbic7: 7, rnbic9: 9, rnbic11: 11, rnbic13: 13, rnbic15: 15, rnbic17: 17, stickybarb: 34, leechseed: 4, psn: 6, tox: 8, brn: 10, nightmare: 12,
  curse: 14, partiallytrapped: 16, hellroommagmastorm: 16, octolock: 18, uproar: 19, lockedmove: 20, disable: 22, encore: 23, magnetrise: 24,
  telekinesis: 25, healblock: 26, embargo: 27, lockon: 28, charge: 29, laserfocus: 30, taunt: 31, yawn: 32, toxicorb: 34, flameorb: 34,
  roost: 35, electrify: 36, powder: 37, throatchop: 38, slowstart: 39};   // R5 audit: 36-38 per R&B table 0x08043538 (exp130 ENDTURN_ELECTRIFY..THROAT_CHOP)
// ROM-DIFF C29/C30 (2026-10-18; w4 dbl_11/54/157/202/237/243/263/268 Explosion full damage, dbl_104 0.75 on a lone target; rnbmod2 S1-S3 bugs):
// R&B GetMoveTargetCount 0x0804f378 (used by CalcFinalDmg for the 0.75 spread modifier; cmp_doubles 1d, w1b S2): BOTH = alive(def) +
// alive(P(def)), FOES_AND_ALLY adds alive(P(atk)), with the buggy partner P(b) = battler 1 for every b except P(2) = 0. Battlers: p1a 0,
// p2a 1, p1b 2, p2b 3. Explosion-family users are at 0 HP when the damage is calculated (setatkhptozero first). Damage is computed per
// target in turn, so a target KO'd earlier in the same move counts as dead.
function romSpreadCount(B, atk, def, move) {
  if (!['allAdjacentFoes', 'allAdjacent'].includes(move.target)) return 1;
  const mon = b => { const side = B.sides[b & 1]; return side && side.active[b >> 1]; };
  const bid = p => (p.side.n === 0 ? 0 : 1) + 2 * p.position;
  const dying = B.__rnbSpreadDying;   // targets this same move already KO'd (Showdown computes all targets' damage before applying it)
  const alive = b => { const p = mon(b); if (!p || p.fainted || p.hp <= 0 || (dying && dying.has(p))) return 0; if (p === atk && move.selfdestruct === 'always') return 0; return 1; };
  // partner: ROM 0x0804f4ca returns battler 1 for every b != 2; for b == 2: gSideTimers[GetBattlerSide(2)].retaliateTimer == 2 ? 1 : 0
  // (dbl_10: AI b1 Hyper Voice KOs your b0, your b2 still takes 0.75).
  // gSideTimers[player side] +0x15 = retaliateTimer: 2 from a player-side faint until the next end of turn (ENDTURN_RETALIATE decrements);
  // a target KO'd earlier by this same move counts (its faint was processed before the next target's damage).
  const p1Faint = B.sides[0].__rnbRetal2 || (dying && [...dying].some(p => p.side === B.sides[0]));
  const P = b => (b !== 2 || p1Faint ? 1 : 0);
  return alive(bid(def)) + alive(P(bid(def))) + (move.target === 'allAdjacent' ? alive(P(bid(atk))) : 0);
}
// gBattleScripting.battler model (ROM trace fix/scen/watch.json, 0x020239e7): turn start = the battler acting LAST this turn; a switch-in =
// that slot; a move's secondary/status/volatile effect (SetMoveEffect) = the attacker, or the move's target for a self-effect (1.3
// "theoretically the attacker" swap); item activations = the holder. Only Kee/Maranga read it (romScriptBattlerMon).
function sbSlot(p) { return p && p.side ? (p.side.n === 0 ? 0 : 1) + 2 * p.position : null; }
function romScriptBattlerMon(battle) {
  const b = battle.__rnbSB; if (b === undefined || b === null) return null;
  const side = battle.sides[b & 1]; return side && side.active[b >> 1] || null;
}
function rnbKnock(battle, target, source) {
  if (!target.item || target.itemState.knockedOff) return;
  const item = target.takeItem(source);
  if (item) { battle.add('-enditem', target, item.name, '[from] move: Knock Off', '[of] ' + source); target.__rnbKnockedOff = true; }   // S140
}
function installActionHooks(battle) {
  const acts = battle.actions;
  // R2 S144 (fresh6 rnd_60731: Skarmory's Stealth Rock after the player's active mon fainted landed on Skarmory's own side): with every foe
  // slot absent, the ROM's gBattlerTarget falls back to a battler of the user's side, and the hazard script sets the TARGET's side.
  // RNB_HAZARD_ABSENT_SHOWDOWN=1 = old.
  if (!process.env.RNB_HAZARD_ABSENT_SHOWDOWN) { const rmh = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, ...a) {
      const id = typeof moveOrMoveName === 'string' ? D.toID(moveOrMoveName) : moveOrMoveName && moveOrMoveName.id;
      const own = battle.gameType === 'singles' && pokemon && pokemon.side.n === 1 && ['stealthrock', 'spikes', 'toxicspikes', 'stickyweb'].includes(id) && pokemon && pokemon.side.foe.active.every(p => !p || p.fainted || !p.hp);   // singles only (rd dbl_304: doubles kept the foe side)
      const prev = battle.__rnbHazardOwn; battle.__rnbHazardOwn = own ? pokemon.side : null;
      try { return rmh.call(this, moveOrMoveName, pokemon, ...a); } finally { battle.__rnbHazardOwn = prev; } };
    if (!Side.prototype.__rnbASC) { Side.prototype.__rnbASC = true; const asc = Side.prototype.addSideCondition;
      Side.prototype.addSideCondition = function (status, source, sourceEffect) { const o = this.battle.__rnbHazardOwn;
        const id = typeof status === 'string' ? D.toID(status) : status && status.id;
        if (o && o !== this && ['stealthrock', 'spikes', 'toxicspikes', 'stickyweb'].includes(id)) return asc.call(o, status, source, sourceEffect);
        return asc.call(this, status, source, sourceEffect); }; } }
  // R2 S140 (fresh6 rnd_60345: Hoopa, knocked off on T2, KO'd Azumarill with Magician on T3 and stole nothing; exp130 CanStealItem:
  // gWishFutureKnock.knockedOffMons[stealer side] has the stealer -> FALSE): a mon that lost its item to Knock Off can't steal
  // (Magician / Thief / Covet / Pickpocket) for the rest of the battle. RNB_KNOCKSTEAL_SHOWDOWN=1 = old.
  if (!process.env.RNB_KNOCKSTEAL_SHOWDOWN && !Pokemon.prototype.__rnbTI) { const ti0 = Pokemon.prototype.takeItem; Pokemon.prototype.__rnbTI = true;
    Pokemon.prototype.takeItem = function (source, ...a) { const e = this.battle && this.battle.effect;
      if (source && source !== this && source.__rnbKnockedOff && e && ['magician', 'thief', 'covet', 'pickpocket'].includes(e.id)) return false;
      return ti0.call(this, source, ...a); }; }
  // R2 S131 (rd dbl_87: Sludge Wave hit Jumpluff b0, its Maranga removed Sudowoodo (b3)'s Lum BEFORE b3 was hit): the ROM applies a spread
  // move target by target (ascending battler id) with MOVEEND_ITEM_EFFECTS_TARGET (Kee/Maranga) in between; Showdown applies all HP, then
  // the items. Apply spread damage per target and fire Kee/Maranga right after their holder's hit. RNB_KEE_SPREAD_SHOWDOWN=1 = old.
  if (!process.env.RNB_KEE_SPREAD_SHOWDOWN && !process.env.RNB_KEE_SHOWDOWN) { const sd0 = battle.spreadDamage;
    battle.spreadDamage = function (damage, targetArray, source, effect, ...a) {
      const mv = effect && typeof effect === 'object' && effect.effectType === 'Move' ? effect : null;
      if (!mv || this.gameType !== 'doubles' || !targetArray || targetArray.length < 2 || mv.multihit) return sd0.call(this, damage, targetArray, source, effect, ...a);
      const ord = targetArray.map((t, i) => i).sort((x, y) => (targetArray[x] && targetArray[x].side ? rnbBid(targetArray[x]) : 9) - (targetArray[y] && targetArray[y].side ? rnbBid(targetArray[y]) : 9));
      const out = [];
      mv.__rnbSpreadHitBids = ord.filter(i => targetArray[i] && targetArray[i].side && (typeof damage[i] === 'number' || damage[i] === true)).map(i => rnbBid(targetArray[i]));   // S114 (berry eaten mid-spread)
      mv.__rnbSpreadLoop = true; mv.__rnbSpreadDone = [];
      try {
      for (const i of ord) {
        const t = targetArray[i]; out[i] = sd0.call(this, [damage[i]], [t], source, effect, ...a)[0];
        if (t && t.side) mv.__rnbSpreadDone.push(rnbBid(t));
        if (t && t.side && mv.__rnbConfLeak && mv.__rnbConfLeak.includes(rnbBid(t)) && t.hp && typeof out[i] === 'number' && out[i] > 0) t.addVolatile('confusion');   // S114c
        // R2 S133 (rd dbl_595: Hyper Voice KO'd the Cotton Down holder (first target) -> Qwilfish, hit next, still got -1 Spe before its KO):
        // the holder's MOVEEND ability step runs before the next target is hit
        if (!process.env.RNB_COTTON_SHOWDOWN && t && t.side && typeof out[i] === 'number' && out[i] > 0 && t.ability === 'cottondown' && !(mv.__rnbCDDone && mv.__rnbCDDone.includes(rnbBid(t)))) {
          (mv.__rnbCDDone = mv.__rnbCDDone || []).push(rnbBid(t)); const ab = t.getAbility();
          const e0 = this.effect, s0 = this.effectState; this.effect = ab; this.effectState = t.abilityState; this.__rnbCDNow = true;
          try { ab.onDamagingHit.call(this, out[i], t, source, mv); } finally { this.effect = e0; this.effectState = s0; this.__rnbCDNow = false; }
        }
        // S131b (rd dbl_346): the target's own HP / pinch berries are checked in the same per-target item step (before the next target)
        if (t && t.side && t.hp && typeof out[i] === 'number' && out[i] > 0 && i !== ord[ord.length - 1]) { const it2 = t.getItem();
          if (it2 && it2.onUpdate && it2.isBerry) this.singleEvent('Update', it2, t.itemState, t); }
        // R6 S215 (fresh16 dbl_160155: Corviknight's Weakness Policy fired before Pangoro was hit by the same Heat Wave, so Pangoro's Maranga
        // removed BS_SCRIPTING = Corviknight's (gone) item, not Togekiss's): ITEMEFFECT_TARGET stat items (Weakness Policy, Absorb Bulb, Cell
        // Battery, Snowball, Luminous Moss) run in the holder's per-target move-end step, before the next target. RNB_WP_SPREAD_SHOWDOWN=1 = old.
        { const it3 = t && t.side && t.hp && i !== ord[ord.length - 1] && typeof out[i] === 'number' && out[i] > 0 && t.getItem && t.getItem();
          if (it3 && !process.env.RNB_WP_SPREAD_SHOWDOWN && ['weaknesspolicy', 'absorbbulb', 'cellbattery', 'snowball', 'luminousmoss'].includes(it3.id) && it3.onDamagingHit)
            this.singleEvent('DamagingHit', it3, t.itemState, t, source, mv, out[i]); }
        const it = t && t.side && t.getItem && t.getItem();
        if (it && ['keeberry', 'marangaberry'].includes(it.id) && t.hp && typeof out[i] === 'number' && out[i] > 0 && mv.category === (it.id === 'keeberry' ? 'Physical' : 'Special') &&
            !(mv.__rnbKeeDone && mv.__rnbKeeDone.includes(rnbBid(t)))) {
          // R3 S178 (dev11 dbl_110029: Discharge paralysed Wobbuffet (SetMoveEffect: gBattleScripting.battler = attacker) BEFORE its Maranga fired ->
          // Maranga's removeitem BS_SCRIPTING took the ATTACKER Raichu's Lum): per target the ROM runs the secondary effect before
          // MOVEEND_ITEM_EFFECTS_TARGET; run this target's secondaries now (Showdown would roll them after every target's damage)
          if (!process.env.RNB_SEC_EARLY_OFF && mv.secondaries && mv.secondaries.some(x => !x.self)) {
            (mv.__rnbSecEarly = mv.__rnbSecEarly || []).push(rnbBid(t)); mv.__rnbSecEarlyNow = true;
            try { this.actions.secondaries([t], source, mv, mv, false); } finally { mv.__rnbSecEarlyNow = false; } }
          (mv.__rnbKeeDone = mv.__rnbKeeDone || []).push(rnbBid(t));
          const e0 = this.effect, s0 = this.effectState; this.effect = it; this.effectState = t.itemState;
          try { if (it.__rnbFire) it.__rnbFire.call(this, t, source); } finally { this.effect = e0; this.effectState = s0; }
        }
      }
      } finally { mv.__rnbSpreadLoop = false; }
      return out;
    }; }
  if (process.env.RNB_SBDBG) { let v = battle.__rnbSB; Object.defineProperty(battle, '__rnbSB', {get() { return v; }, set(x) { if (x !== v) console.error('SB', battle.turn, v, '->', x, new Error().stack.split('\n').slice(2, 4).map(l => l.trim()).join(' | ')); v = x; }, configurable: true}); }
  // R2 S125 (fresh4 dbl_40078, ROM SB store hook: 0x8046c0c at the T1 Mega Evolution): BattleScript_MegaEvolution ends with
  // switchinabilities BS_ATTACKER -> AbilityBattleEffects(ON_SWITCHIN) sets gBattleScripting.battler = the mega (before its ability acts)
  if (!process.env.RNB_SB_MEGA_OFF && acts.runMegaEvo) { const rme = acts.runMegaEvo;
    acts.runMegaEvo = function (pokemon, ...a) { const sb0 = battle.__rnbSB; battle.__rnbSB = sbSlot(pokemon);
      const r = rme.call(this, pokemon, ...a); if (!r) battle.__rnbSB = sb0; return r; }; }
  // R2 S119: a pending (Explosion-skipped) Emergency Exit fires at the end of the next move that reaches MOVEEND_EMERGENCY_EXIT
  { const rm0 = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, ...a) {
      const r = rm0.call(this, moveOrMoveName, pokemon, ...a);
      if (battle.__rnbSBFaintPend) { battle.__rnbSBFaintPend = false; battle.__rnbSB = battle.sides.length * battle.sides[0].active.length - 1; }   // S129
      const id = typeof moveOrMoveName === 'string' ? moveOrMoveName : moveOrMoveName && moveOrMoveName.id;
      if (!['explosion', 'selfdestruct', 'mistyexplosion', 'mindblown'].includes(id)) {
        for (const q of battle.getAllActive()) if (q.__rnbEEPend) { q.__rnbEEPend = false;
          if (q.hp && !q.fainted && q.isActive && q.hasAbility(['emergencyexit', 'wimpout']) && battle.canSwitch(q.side) && !q.switchFlag) {
            battle.add('-activate', q, 'ability: ' + q.getAbility().name); q.switchFlag = true; } }
      }
      return r;
    }; }
  // R2 S81 (fresh3 rnd_30906: Sandslash fainted to Leech Seed, then Machamp's Leftovers still healed 37 -> 51 before the battle ended): the
  // ROM runs the whole end-of-turn loop (DoBattlerEndTurnEffects for every battler) and only then handles faints / the battle end; Showdown
  // processes faints (and ends the battle) after every residual handler. RNB_EOT_FAINT_SHOWDOWN=1 = old.
  if (!process.env.RNB_EOT_FAINT_SHOWDOWN) { const fe0 = battle.fieldEvent, fm0 = battle.faintMessages;
    // ... except the scripts that run `checkteamslost` (1.3 BattleScript_DoStatusTurnDmg: poison / toxic / burn, wrap, Nightmare, Curse, and the
    // sandstorm/hail loop): a team wiped by those ends the battle at once (rs rnd_295: Graveler's burn KO, no Leftovers for Lapras afterwards).
    const CTL = ['psn', 'tox', 'brn', 'partiallytrapped', 'hellroommagmastorm', 'nightmare', 'curse', 'sandstorm', 'hail'];
    battle.faintMessages = function (...a) {
      if (this.__rnbDeferFaint) {
        const q = this.faintQueue || [];
        const lost = q.some(f => f && f.target && CTL.includes(f.effect && (f.effect.id || f.effect)) && f.target.side.pokemon.every(p => !p.hp));
        if (!lost) return false;
      }
      return fm0.apply(this, a);
    };
    battle.fieldEvent = function (eventid, ...a) {
      if (eventid !== 'Residual') return fe0.call(this, eventid, ...a);
      this.__rnbDeferFaint = true;
      try { fe0.call(this, eventid, ...a); } finally { this.__rnbDeferFaint = false; }
      return this.faintMessages();
    }; }
  if (!process.env.RNB_INTIM_PENDING_OFF) { const rs0 = acts.runSwitch;
    acts.runSwitch = function (pokemon, ...a) {
      const r = rs0.call(this, pokemon, ...a);
      if (pokemon) pokemon.__rnbLMF = false;   // S198 SwitchInClearSetData
      // R3 S176 (dev11 rnd_110312, fix/scen/r3hzfaint.json): singles: when the player's switch-in faints to entry hazards, the ROM sends the
      // replacement at once and the rest of that turn's actions are skipped (the AI's Tackle / Knock Off / Swords Dance never happen; end-of-turn
      // effects still run; doubles: actions continue, identical)
      if (!process.env.RNB_HZFAINT_SKIP_SHOWDOWN && battle.gameType === 'singles' && pokemon && pokemon.side === battle.p1 && (!pokemon.hp || pokemon.fainted) && battle.turn > 0)
        battle.queue.list = battle.queue.list.filter(q => !(q.choice === 'move' && q.pokemon && q.pokemon.side !== pokemon.side));
      for (const q of battle.getAllActive().sort((x, y) => sbSlot(x) - sbSlot(y))) {
        if (q.__rnbDLPending && !(q === pokemon && !r)) { if (!q.hasAbility('download') || q.fainted) q.__rnbDLPending = false;   // S174
          else if (q.foes().length) { q.__rnbDLPending = false; battle.singleEvent('Start', q.getAbility(), q.abilityState, q); } }
        if (!q.__rnbIntimPending || q === pokemon && !r) continue;
        if (!q.hasAbility('intimidate') || q.fainted) { q.__rnbIntimPending = false; continue; }
        if (!q.adjacentFoes().length || rnbIntimDefer(q)) continue;
        q.__rnbIntimPending = false;
        battle.singleEvent('Start', q.getAbility(), q.abilityState, q);
        for (const h of battle.getAllActive()) if (h.hasItem('whiteherb')) battle.singleEvent('Start', h.getItem(), h.itemState, h);   // White Herb reacts at once
      }
      return r;
    }; }
  // R2 S70 (dbl_20148 ROM copyarray hook 0x805b120 from script 0x8336d97 = 1.3 BattleScript_RoomServiceLoop): battle-script loops over all
  // battlers leave gBattleScripting.battler at the end value: Trick/Magic/Wonder Room + terrain (TerrainSeedLoop/Mimicry) -> gBattlersCount-1;
  // weather set by a move or ability (BattleScript_WeatherFormChanges: addbyte until == gBattlersCount) -> gBattlersCount (no battler: a
  // Kee/Maranga then boosts the holder and removes nothing). RNB_SB_R2_OFF=1 = without.
  if (!process.env.RNB_SB_R2_OFF) {
    const nB = () => battle.sides.length * battle.sides[0].active.length;
    const f = battle.field;
    const sw = f.setWeather.bind(f); f.setWeather = function (...a) { const r = sw(...a); if (r) battle.__rnbSB = nB(); return r; };
    const st = f.setTerrain.bind(f); f.setTerrain = function (...a) { const r = st(...a); if (r) battle.__rnbSB = nB() - 1; return r; };
    const ap = f.addPseudoWeather.bind(f); f.addPseudoWeather = function (status, ...a) { const r = ap(status, ...a); const id = typeof status === 'string' ? status : status && status.id;
      if (r && ['trickroom', 'magicroom', 'wonderroom'].includes(id)) battle.__rnbSB = nB() - 1; return r; };
  }
  // ROM-DIFF C16 (2026-10-18, w4 S004_enter_asleep; rng_sites 0x80363e7 CB2_InitBattle R&B prologue): at battle start every PLAYER party mon
  // that is asleep gets a fresh sleep counter Random()%3+2 (2-4 turns, = Showdown statusState.time). RNB_SLEEP_REROLL_OFF=1 = old.
  if (!process.env.RNB_SLEEP_REROLL_OFF && battle.turn === 0) for (const p of battle.p1.pokemon) {
    if (p.status !== 'slp' || !p.statusState || p.statusState.__fixedCounter) continue;   // BUG-889: --start slpN is the live counter
    const e0 = battle.effect, s0 = battle.effectState;
    battle.effect = battle.dex.conditions.get('slp'); battle.effectState = {id: 'slp', target: p};
    try { p.statusState.time = p.statusState.startTime = battle.random(2, 5); } finally { battle.effect = e0; battle.effectState = s0; }
  }
  // (S288: remember a fainted occupant's Mirror Move record for its slot)
  { const siL = acts.switchIn;
    acts.switchIn = function (pokemon, pos, ...a) { const old = pokemon && pokemon.side && pokemon.side.active[pos];
      if (old && old !== pokemon && old.fainted) (pokemon.side.__rnbSlotLTM = pokemon.side.__rnbSlotLTM || {})[pos] = {ltm: old.__rnbLTM || null, from: Object.assign({}, old.__rnbLTMFrom || {})};
      else if (pokemon && pokemon.side && pokemon.side.__rnbSlotLTM) pokemon.side.__rnbSlotLTM[pos] = null;
      return siL.call(this, pokemon, pos, ...a); }; }
  // R7 S282 (all30 dbl_300406, fix/scen/r7aegis.json): a DRAG (Red Card / Roar / Dragon Tail: BattleScript_RoarSuccessSwitch has no
  // switchoutabilities / FORM_CHANGE_BATTLE_SWITCH) does not revert Aegislash-Blade: it stays Blade in the party and re-enters as Blade; a
  // normal switch-out still reverts. RNB_AEGIS_DRAG_SHOWDOWN=1 = old.
  if (!process.env.RNB_AEGIS_DRAG_SHOWDOWN) { const siA = acts.switchIn;
    acts.switchIn = function (pokemon, pos, sourceEffect, isDrag, ...a) {
      const old = pokemon && pokemon.side && pokemon.side.active[pos];
      const blade = old && !old.fainted && old.species && old.species.id === 'aegislashblade';
      if (old && !isDrag && old.__rnbBladeBase) { old.baseSpecies = battle.dex.species.get('Aegislash'); old.__rnbBladeBase = false; }
      const r = siA.call(this, pokemon, pos, sourceEffect, isDrag, ...a);
      if (r && old && isDrag && blade && old !== pokemon) { old.baseSpecies = battle.dex.species.get('Aegislash-Blade'); old.setSpecies(old.baseSpecies); old.__rnbBladeBase = true; }
      return r; }; }
  const si = acts.switchIn;
  acts.switchIn = function (pokemon, pos, sourceEffect, isDrag) {
    const prev = battle.__rnbSwitchSrc; battle.__rnbSwitchSrc = sourceEffect || null;
    // R2 S83 (fix/scen/r2inh3.json; fresh2 rnd_20401): a mid-turn replacement (Emergency Exit, Eject Button, ...) normally loses the replaced
    // mon's pending action (Cmd_switchineffects sets B_ACTION_CANCEL_PARTNER at its end), but a switch-in ITEM activation (berries, White
    // Herb, Room Service, seeds: BattleScriptExecute ...End2; not Air Balloon) ends the script before that -> the newcomer later uses the
    // replaced mon's chosen move SLOT (moves[chosenMovePosition]). RNB_INHERIT_OFF=1 = off.
    const old0 = pokemon && pokemon.side && pokemon.side.active[pos];
    // R2 (rs rnd_542): the ROM clears the leaving Neutralizing Gas user's battle ability (observable only; restored from baseAbility on re-entry)
    if (old0 && old0 !== pokemon && old0.ability === 'neutralizinggas' && !process.env.RNB_NGAS_OBS_OFF) old0.__rnbNGasLeaving = true;
    if (!process.env.RNB_INHERIT_OFF && battle.midTurn && old0 && old0 !== pokemon) {
      const pend = battle.queue.list.find(a => a.choice === 'move' && a.pokemon === old0);
      if (pend) pokemon.__rnbInherit = {act: pend, idx: old0.moveSlots.findIndex(m => m.id === (pend.move && pend.move.id)), item0: pokemon.item, wt0: battle.field.weather + '|' + battle.field.terrain};
    }
    if (pokemon && pokemon.side) battle.__rnbSB = (pokemon.side.n === 0 ? 0 : 1) + 2 * pos;   // switch-in -> gBattleScripting.battler
    // R2 S76 (fix/scen/r2form.json form_eis_p1: Eiscue-Noice switched out and back in is Eiscue again and Ice Face blocks the next physical
    // hit; Mimikyu stays Busted = identical): the ROM restores Eiscue's Ice form on switch. RNB_EISCUE_SHOWDOWN=1 = old.
    if (!process.env.RNB_EISCUE_SHOWDOWN && pokemon && pokemon.species && pokemon.species.id === 'eiscuenoice') {
      pokemon.formeChange('Eiscue', null, true); pokemon.baseSpecies = pokemon.species; if (pokemon.abilityState) pokemon.abilityState.busted = false;
    }
    let r;
    if (pokemon && !process.env.RNB_SWIN_BERRY_SHOWDOWN) pokemon.__rnbSwIn = true;   // R6 S223: berries wait for the end of the switch-in effects
    try { r = si.call(this, pokemon, pos, sourceEffect, isDrag); } finally { battle.__rnbSwitchSrc = prev; }
    // ROM-DIFF C04 (2026-10-18, w4 M021_pursuit_vs_switch): when Pursuit KOs a hard-switching mon, the ROM still sends in the chosen
    // switch-in during the turn (it takes that turn's sand: Golisopod 289->271). Showdown gen5+ cancels the switch and asks for a
    // post-turn replacement; this is Showdown's gen 2-4 branch (re-queue the switch at priority -101). RNB_PURSUIT_SHOWDOWN=1 = old.
    const a = battle.__rnbAction;
    if (r === 'pursuitfaint' && !process.env.RNB_PURSUIT_SHOWDOWN && a && a.choice === 'switch' && a.target === pokemon && !a.__rnbRequeued) {
      a.__rnbRequeued = true; a.priority = -101; battle.queue.unshift(a);
    }
    return r;
  };
  // R6 S223 (dev20 rnd_200147, fix/scen/r6swberry.json): Cmd_switchineffects runs the entry hazards, then AbilityBattleEffects(ON_SWITCHIN),
  // then ItemBattleEffects(ON_SWITCH_IN): a mon entering below half HP with a Sitrus takes Stealth Rock first (77 -> 39) and eats after (116);
  // Showdown ate on the switch (77 -> 154) then took the rocks. The entering mon's berries are held (Pokemon.eatItem) until its runSwitch
  // is done, then checked once. RNB_SWIN_BERRY_SHOWDOWN=1 = old.
  if (!process.env.RNB_SWIN_BERRY_SHOWDOWN) { const rsB = acts.runSwitch;
    acts.runSwitch = function (pokemon, ...a) {
      // Showdown's runSwitch also runs every queued simultaneous 'runSwitch' (battle start, double replacements)
      const grp = [pokemon]; for (const q of battle.queue.list) { if (q.choice !== 'runSwitch') break; grp.push(q.pokemon); }
      let r; try { r = rsB.call(this, pokemon, ...a); } finally { for (const p of grp) if (p) p.__rnbSwIn = false; }
      for (const p of grp.filter(Boolean).sort((x, y) => rnbBid(x) - rnbBid(y))) if (p.hp > 0 && !p.fainted && p.isActive) { const it = p.getItem();
        if (it && it.isBerry && it.onUpdate) battle.singleEvent('Update', it, p.itemState, p); }
      return r; }; }
  // ROM-DIFF C06 (2026-10-18, w4 C06_drain_rounding): drain heal = floor(hpDealt*pct/100), min 1 (Cmd_setdrainedhp; Leech Life dealing 145
  // healed 72, Showdown Math.round 73). Big Root (GetDrainedBigRootHp) = floor(x*1300/1000) (patched in apply). RNB_DRAIN_SHOWDOWN=1 = old.
  const heal0 = battle.heal;
  if (!process.env.RNB_DRAIN_SHOWDOWN) battle.heal = function (damage, target, source, effect) {
    if (effect === 'drain' && this.activeMove && this.activeMove.drain && typeof this.__rnbLastDealt === 'number' && this.__rnbLastDealt > 0) {
      const d = this.activeMove.drain;
      damage = Math.max(1, Math.floor(this.__rnbLastDealt * d[0] / d[1]));
    }
    // ROM-DIFF (2026-10-18, rs1 rnd_238/361/437/502/574/664/713/797/802/886/888/967/999: Roost / Recover / Soft-Boiled / Slack Off healed
    // 1 HP more in the sim): ROM Cmd_tryhealhalfhealth = maxHP/2 floored (min 1); Cmd_recoverbasedonsunlight: Synthesis / Moonlight / Morning
    // Sun 1/2, sun 20*maxHP/30, other weather 1/4; Shore Up sand 20*maxHP/30, all floored. Showdown Math.round / modify(). RNB_HEAL_SHOWDOWN=1.
    const eff = effect || this.effect;
    const tgH = target || (this.event && this.event.target);   // (R2: Heal Pulse calls heal() without a target)
    if (!process.env.RNB_HEAL_SHOWDOWN && eff && eff.effectType === 'Move' && tgH && tgH.baseMaxhp) {
      const mx = tgH.baseMaxhp, target = tgH;
      if (eff.heal && (effect === eff || effect === this.activeMove)) damage = Math.max(1, Math.floor(mx * eff.heal[0] / eff.heal[1]));
      else if (['synthesis', 'moonlight', 'morningsun'].includes(eff.id)) {
        const w = target.effectiveWeather();
        damage = Math.max(1, !w ? Math.floor(mx / 2) : ['sunnyday', 'desolateland'].includes(w) ? Math.floor(20 * mx / 30) : Math.floor(mx / 4));
      } else if (eff.id === 'shoreup') damage = Math.max(1, this.field.isWeather('sandstorm') ? Math.floor(20 * mx / 30) : Math.floor(mx / 2));
      else if (['floralhealing', 'healpulse', 'purify'].includes(eff.id) && Math.abs(damage - mx / 2) <= 1) damage = Math.max(1, Math.floor(mx / 2));   // (R2: also Showdown modify() rounding, rs rnd_1483)
    }
    return heal0.call(this, damage, target, source, effect);
  };
  // ROM drain min 1 even when the hit removed 0 HP (rs rnd_1038: Giga Drain into an Endure'd 1-HP Cursola healed 1): Showdown skips the drain.
  const sd0 = battle.spreadDamage;
  if (!process.env.RNB_DRAIN_SHOWDOWN) battle.spreadDamage = function (damage, targetArray, source, effect, instafaint) {
    const r = sd0.call(this, damage, targetArray, source, effect, instafaint);
    const eff = typeof effect === 'string' ? null : effect;
    // (R2 S75: not through Ice Face: fresh3 rnd_30471 Eiscue kept its Scope Lens; the absorbed hit skips the move's effects like S51)
    if (eff && eff.__rnbKnock && Array.isArray(r) && targetArray) r.forEach((d, i) => { if (typeof d === 'number' && targetArray[i] && targetArray[i] !== source && !(eff.__rnbIceFaceT && eff.__rnbIceFaceT.includes(rnbBid(targetArray[i])))) (eff.__rnbKnockPending = eff.__rnbKnockPending || []).push(targetArray[i]); });
    // last target's damage in ROM order (Shell Bell): highest battler id among the hit targets
    if (eff && eff.effectType === 'Move' && Array.isArray(r) && targetArray) r.forEach((d, i) => { const t = targetArray[i]; if (typeof d === 'number' && t && t !== source) { rnbRecHit(eff, t, d); t.__rnbHpAfterHit = t.hp; } });
    if (eff && eff.effectType === 'Move' && eff.drain && source && source.hp && Array.isArray(r) && targetArray) r.forEach((d, i) => {
      // R3 S149 (fresh7 rnd_70546: Giga Drain into Disguise healed 8 = Mimikyu's own Life Orb recoil 16 / 2): the Disguise branch of
      // Cmd_datahpupdate never writes gHpDealt, so Cmd_setdrainedhp drains from the STALE gHpDealt of the last HP-lowering datahpupdate
      if (d === 0 && targetArray[i] && targetArray[i] !== source && !(eff.__rnbIceFaceT && eff.__rnbIceFaceT.includes(rnbBid(targetArray[i])))) {
        const disg = !process.env.RNB_DISG_DRAIN_SHOWDOWN && eff.__rnbDisg && eff.__rnbDisg.includes(rnbBid(targetArray[i])) && this.__rnbHpDealt > 0;
        if (disg) { const dd = this.__rnbHpDealt; this.__rnbLastDealt = dd; this.heal(Math.max(1, Math.floor(dd * eff.drain[0] / eff.drain[1])), source, targetArray[i], 'drain'); }
        else this.heal(1, source, targetArray[i], 'drain'); }   // not through Ice Face (rs rnd_1392)
    });
    // R4 S183 (fresh9 rnd_90823: Shadow Claw hit Armaldo for 60, then Armaldo's Leech Life into Disguise drained 1, not 30; vs rnd_70546 where
    // the stale value was Mimikyu's Life Orb recoil): R&B MOVEEND_SUM_DAMAGE adds gHpDealt to savedDmg and clears it right after each hit, so
    // only later writes in that move (Life Orb, recoil, Rough Skin/Rocky Helmet, ...) leak into the next move
    if (!process.env.RNB_HPDEALT_SUM_OFF && eff && eff.effectType === 'Move' && Array.isArray(r) && targetArray && targetArray.some(t => t && t !== source)) {
      for (const [i, d] of r.entries()) { const t = targetArray[i]; if (!t || t === source) continue;
        const disg = eff.__rnbDisg && eff.__rnbDisg.includes(rnbBid(t));
        if (typeof d === 'number') eff.__rnbSavedDmg = (eff.__rnbSavedDmg || 0) + (d > 0 ? d : (disg ? (this.__rnbHpDealt || 0) : 0)); }
      this.__rnbHpDealt = 0; this.__rnbHitReset = true; }
    return r;
  };
  // ROM-DIFF C07 (2026-10-18, w4 I011_*): recoil = max(1, floor(savedDmg/4|3|2)) (MOVEEND_RECOIL; Double-Edge 277 -> 92, Showdown
  // Math.round(277*33/100) = 91; 1/2 and 1/4 recoil rounded too). Showdown [33,100] = the ROM's 1/3. RNB_RECOIL_SHOWDOWN=1 = old.
  const crd = acts.calcRecoilDamage;
  if (!process.env.RNB_RECOIL_SHOWDOWN) acts.calcRecoilDamage = function (dealt, move, pokemon) {
    if (move.id === 'chloroblast' || !move.recoil) return crd.call(this, dealt, move, pokemon);
    const [n, d] = move.recoil[0] === 33 && move.recoil[1] === 100 ? [1, 3] : move.recoil;
    // ROM (w4 I011 Double-Edge: Sitrus eaten only after the foe's next action; rnd_736: no Wiki Berry after the recoil when the KO ended the
    // battle): the attacker's HP berry is not checked after its own move recoil; next check = the next action / end of turn.
    // ... and the TARGET's berries too (fresh3 rnd_30368: Flare Blitz burned Lum-holding Conkeldurr; Lum cured it only after Conkeldurr's
    // own Ice Punch, which was still burn-halved): the recoil script skips this move's item-effect step for everyone
    if (!process.env.RNB_RECOIL_BERRY_SHOWDOWN && (process.env.RNB_ROCKHEAD_HOLD_SHOWDOWN || !(pokemon && pokemon.hasAbility('rockhead')))) for (const p of this.battle.getAllActive()) p.__rnbHoldBerry = true;   // S160
    if (move.__rnbSoulSaved !== undefined) dealt += move.__rnbSoulSaved;   // S260 (savedDmg was 0 when the low byte was overwritten)
    return Math.max(1, Math.floor(dealt * n / d));
  };
  // ROM-DIFF C18 (2026-10-18, w4 X_starf_entry / X_salac_entry, fix/scen/pinch.json): a pinch stat berry that fires at BATTLE START (holder
  // < 1/4 on the opening send-out) raises the stats of battler 0 (= gBattlerAttacker then: your lead), not the holder; your own lead's berry
  // therefore still boosts itself. Mid-battle entries (after a KO, via U-turn, your switch-in) boost the holder (identical).
  // RNB_PINCH_SHOWDOWN=1 = old.
  const PINCH = ['liechiberry', 'ganlonberry', 'salacberry', 'petayaberry', 'apicotberry', 'starfberry'];
  const boost0 = battle.boost;
  if (!process.env.RNB_PINCH_SHOWDOWN) battle.boost = function (boost, target, source, effect, ...rest) {
    const e = effect || this.effect;
    const hold = target || (this.effectState && this.effectState.target);
    if (this.turn === 0 && e && e.effectType === 'Item' && PINCH.includes(e.id) && this.p1.active[0] && !this.p1.active[0].fainted) {
      target = this.p1.active[0];
    } else if (!process.env.RNB_PINCH_NOHOLD && this.turn > 0 && e && e.effectType === 'Item' && PINCH.includes(e.id) && hold && this.__rnbDeferEat &&
               this.__rnbDeferEat.includes(rnbBid(hold)) && this.__rnbAction === this.__rnbDeferAct) {
      // R2 S116 (fix/scen/r2pinch2.json, fresh2 dbl_20286): a berry check skipped by the holder's own recoil move (S-C07 hold) runs at the
      // NEXT move's MOVEEND_ITEM_EFFECTS_ALL; BattleScript_BerryStatRaiseRet's statbuffchange hits that move's gBattlerTarget (Splash: the
      // user; a fainted target still gets the stage). At the end of turn (End2 script) it goes to battler 0 (fresh1 dbl_10180).
      const a = this.__rnbAction;
      if (a && a.choice === 'move' && this.__rnbTgt !== undefined) {
        const b = this.__rnbTgt, q = this.sides[b & 1] && this.sides[b & 1].active[b >> 1];
        if (q) target = q;
      } else if (this.p1.active[0] && !this.p1.active[0].fainted) target = this.p1.active[0];
    } else if (!process.env.RNB_PINCH_TGT_OFF && this.turn > 0 && e && e.effectType === 'Item' && PINCH.includes(e.id) && this.__rnbTgt !== undefined &&
               (target || (this.effectState && this.effectState.target)) && (target || this.effectState.target).__rnbSelfHurtAct === this.__rnbActSeq) {   // only evidenced case: eaten after its own move's recoil / Life Orb
      // R2 S95 (fresh1 rnd_10072: Decidueye's Starf after its own Brave Bird recoil raised the TARGET Clawitzer's Atk; 1.3
      // BattleScript_BerryStatRaiseRet/End2 `statbuffchange STAT_CHANGE_ALLOW_PTR` without AFFECTS_USER -> gBattlerTarget): the mon in
      // the slot of the last move's target (holder when it was the one hit)
      // (fresh1 dbl_10180: Flareon (b2) ate Petaya after its Flare Blitz recoil -> Serperior (b0) got the +1 SpA, not the move's target b1:
      //  the raise goes to BATTLER 0 in both cases seen, as at battle start (S15))
      const q = this.p1.active[0];
      if (q && !q.fainted && q.hp) target = q;
    } else if (!process.env.RNB_PINCH_EOT_OFF && this.turn > 0 && e && e.effectType === 'Item' && PINCH.includes(e.id) && hold && this.__rnbDeferFaint && !this.activeMove) {
      // R5 S200 (fresh12 dbl_130271: Oranguru ate Starf after its end-of-turn poison tick -> Delcatty (battler 0) got the +2): an end-of-turn
      // pinch berry runs BattleScript_BerryStatRaiseEnd2, whose statbuffchange (AFFECTS_USER) hits gBattlerAttacker, which R&B leaves at battler 0
      // during the battler end-turn phase (same battler-0 result as S95/C18); CODE PATH StatRaiseBerry(end2=TRUE) l.6429 -> battle_scripts_1.s
      // BattleScript_BerryStatRaiseEnd2 (jumpifability BS_ATTACKER ... statbuffchange MOVE_EFFECT_AFFECTS_USER)
      const q = this.p1.active[0]; if (q && q !== hold) { if (!q.hp || q.fainted) return false; target = q; }
    } else if (!process.env.RNB_PINCH_DBLFAINT_OFF && this.turn > 0 && e && e.effectType === 'Item' && (PINCH.includes(e.id) || (e.id === 'roomservice' && !process.env.RNB_ROOMSVC_SHOWDOWN)) && hold && hold.side === this.p2 &&
               !this.activeMove && this.__rnbP1InstaTurn === this.turn && this.p1.active[0] && this.p1.active[0].hp && hold.activeTurns === 0) {
      // R4 S182 (fresh9 rnd_90254, fix/scen/r4pinchentry.json r4pe_double_faint: Self-Destruct double faint -> Grumpig's Salac on entry raised the
      // player's replacement (battler 0); single AI replacements boost the holder): an AI entry pinch berry in a faint phase where the player
      // also sent a replacement raises battler 0 (End2 statbuffchange on gBattlerAttacker, left at the player's replacement)
      // R6 S248 (e2e e4_glacia_v1 T7): Room Service runs the same BattleScript_BerryStatRaiseEnd2 (TryRoomService) -> its -1 Spe hits battler 0
      target = this.p1.active[0];
    } else if (!process.env.RNB_PINCH_ATK_OFF && this.turn > 0 && e && e.effectType === 'Item' && PINCH.includes(e.id) && hold && this.activeMove &&
               this.activePokemon === hold && this.__rnbTgt !== undefined && this.__rnbTgt !== null) {
      // R3 S177 (dev11 rnd_110757: Kommo-o's Body Press KO'd Unnerve Haxorus -> Kommo-o ate Petaya at its own move end; ROM +1 SpA on the fainted
      // Haxorus = gBattlerTarget, nothing on Kommo-o): the ATTACKER's pinch berry eaten in its own move's item step raises gBattlerTarget
      const q = this.sides[this.__rnbTgt & 1] && this.sides[this.__rnbTgt & 1].active[this.__rnbTgt >> 1];
      if (q && q !== hold) { if (!q.hp || q.fainted) return false; target = q; }
    }
    // R3 S156 (fresh8 rnd_80925: Flapple (Ripen) ate Liechi at battle start -> Arcanine (battler 0) got +2 Atk): the berry's stage amount is
    // doubled by the HOLDER's Ripen (exp130 battle_util.c StatRaiseBerry l.6400: GetBattlerAbility(battlerId = holder) == ABILITY_RIPEN), whoever receives it
    if (!process.env.RNB_RIPEN_REDIRECT_SHOWDOWN && hold && target && target !== hold && e && e.isBerry && PINCH.includes(e.id)) {
      const hr = hold.hasAbility('ripen'), tr = target.hasAbility('ripen');
      if (hr !== tr) { const b2 = {}; for (const k in boost) b2[k] = hr ? boost[k] * 2 : boost[k]; boost = b2;
        if (tr) { const ab = target.getAbility(), f = ab.onChangeBoost; ab.onChangeBoost = undefined; try { return boost0.call(this, boost, target, source, effect, ...rest); } finally { ab.onChangeBoost = f; } } }
    }
    return boost0.call(this, boost, target, source, effect, ...rest);
  };
  // spread KO bookkeeping for romSpreadCount (ROM: each target's damage is calculated and applied in turn)
  const gsd = acts.getSpreadDamage;
  acts.getSpreadDamage = function (damage, targets, source, move, moveData, isSecondary, isSelf) {
    if (battle.gameType !== 'doubles' || isSecondary || isSelf) return gsd.call(this, damage, targets, source, move, moveData, isSecondary, isSelf);
    const prev = battle.__rnbSpreadDying; battle.__rnbSpreadDying = new Set();
    try {
      if (targets.length < 2) return gsd.call(this, damage, targets, source, move, moveData, isSecondary, isSelf);
      // ROM order: targets in ascending battler id (dbl_223: your b0, AI ally b1, your b2), each damage calc sees the earlier KOs
      const bid = p => (p.side.n === 0 ? 0 : 1) + 2 * p.position;
      const ord = targets.map((t, i) => i).filter(i => targets[i]).sort((a, b) => bid(targets[a]) - bid(targets[b]));
      let stop = false;
      for (const i of ord) { if (stop) { damage[i] = false; continue; }
        const r = gsd.call(this, [damage[i]], [targets[i]], source, move, moveData, isSecondary, isSelf); damage[i] = r[0];
        // R4 S194 (dev15 dbl_150072: Water Spout hit Rowap Primarina first -> Rowap cut Wailord to 246 BEFORE Emolga's damage calc, so Emolga took the
        // weaker Water Spout): the first target's MOVEEND_ITEM_EFFECTS_TARGET (Jaboca/Rowap) runs before the next target's damage calc; for
        // user-HP-scaled spread moves the later targets see the reduced HP (the recoil itself is applied by the item as usual)
        if (!process.env.RNB_SPREAD_JABOCA_SHOWDOWN && ['waterspout', 'eruption', 'dragonenergy'].includes(move.id) && typeof damage[i] === 'number' && damage[i] > 0 && targets[i] && source.hp) {
          const it = targets[i].getItem(), cat = it && it.id === 'jabocaberry' ? 'Physical' : it && it.id === 'rowapberry' ? 'Special' : null;
          if (cat && move.category === cat && !(move.__rnbDisg && move.__rnbDisg.includes(rnbBid(targets[i])))) {
            const cut = Math.max(1, Math.floor(source.baseMaxhp / (targets[i].hasAbility('ripen') ? 4 : 8)));
            source.__rnbHpCut = (source.__rnbHpCut || 0) + cut; } }
        // R2 S113 (rd dbl_501: Blizzard KO'd a Destiny Bond Overqwil first -> Froslass fainted and Jellicent was never hit): Destiny Bond takes
        // the attacker before the next target's turn in the ROM's per-target loop
        if (!process.env.RNB_DB_SPREAD_SHOWDOWN && battle.__rnbSpreadDying.has(targets[i]) && targets[i].volatiles.destinybond && targets[i].side !== source.side && (move.hit || 1) <= 1) stop = true;
        // R2 S99 (fix/scen/r2spr.json spr_glaciallance_5, rd dbl_186): Moxie-type abilities (MOVEEND_ABILITIES_ATTACKER runs per target,
        // before MOVEEND_NEXT_TARGET) boost right after a KO, so the next target's damage already uses the boost. RNB_MOXIE_SPREAD_SHOWDOWN=1.
        if (!process.env.RNB_MOXIE_SPREAD_SHOWDOWN && battle.__rnbSpreadDying.has(targets[i]) && !targets[i].__rnbMoxieDone && RNB_MOXIE.includes(source.ability)) {
          const ab = source.getAbility(), e0 = battle.effect, s0 = battle.effectState;
          battle.effect = ab; battle.effectState = source.abilityState;
          try { ab.onSourceAfterFaint.call(battle, 1, targets[i], source, move); } finally { battle.effect = e0; battle.effectState = s0; }
          targets[i].__rnbMoxieDone = true;
        }
        // R2 S107 (rd dbl_446: Raticate KO'd by Magearna's Dazzling Gleam -> Soul-Heart +1 BEFORE Florges's damage; ROM hook: the faint script
        // (retaliate timer = 2) already ran at the 2nd target's GetMoveTargetCount): the KO'd target's faint script, Soul-Heart included, runs
        // between targets. RNB_MOXIE_SPREAD_SHOWDOWN=1 = off.
        if (!process.env.RNB_MOXIE_SPREAD_SHOWDOWN && battle.__rnbSpreadDying.has(targets[i]) && !targets[i].__rnbSoulDone) {
          targets[i].__rnbSoulDone = [];
          for (const h of battle.getAllActive()) if (h !== targets[i] && h.hp > 0 && !battle.__rnbSpreadDying.has(h) && h.ability === 'soulheart') {
            const ab = h.getAbility(), e0 = battle.effect, s0 = battle.effectState; battle.effect = ab; battle.effectState = h.abilityState;
            try { ab.onAnyFaint.call(battle, targets[i], source, move); } finally { battle.effect = e0; battle.effectState = s0; }
            targets[i].__rnbSoulDone.push(h);
          }
        } }
      return damage;
    } finally { battle.__rnbSpreadDying = prev; if (source) source.__rnbHpCut = 0; }
  };
  // C15: Explosion-family real hits: halve the defender's raw Def/SpD (storedStats) for this damage calc only
  const gd0 = acts.getDamage;
  const gd = function (source, target, move, suppressMessages) {
    if (move && move.__rnbStop && move.hit > 1) return false;   // multi-hit ended by a capped stat message (D028)
    const d = gd0.call(this, source, target, move, suppressMessages);
    if (!process.env.RNB_SWAPCAT_SHOWDOWN && move && move.id === 'photongeyser' && source && typeof d === 'number') {   // S204: photongeysercheck after the calc
      const R = s => s >= 0 ? [2 + s, 2] : [2, 2 - s]; const st = k => { const [n, dd] = R(source.boosts[k] || 0); return Math.floor(source.storedStats[k] * n / dd); };
      battle.__rnbSwapCat = st('spa') >= st('atk'); move.category = battle.__rnbSwapCat ? 'Physical' : 'Special'; }
    const dy = battle.__rnbSpreadDying;
    // R5 S199 (fresh12 dbl_130224: Mold Breaker Excadrill's EQ KO'd full-HP Sturdy Steelix, so Garchomp (3rd target) took the full-damage
    // count-1 hit; CODE PATH GetMoveTargetCount 0x0804f378 reads IsBattlerAlive at each target's calc): Sturdy only saves when not ignored
    const sturdyOn = target && target.hasAbility('sturdy') && (process.env.RNB_SPREAD_STURDY_OLD || !(move && (move.ignoreAbility || (source && source.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])))));
    const survives = target && ((target.hp === target.maxhp && (sturdyOn || target.hasItem('focussash'))) || target.volatiles['endure'] ||
      (target.volatiles['substitute'] && !(move && (move.flags['bypasssub'] || move.infiltrates))) || (target.species && target.species.id === 'mimikyu' && target.hasAbility('disguise')) ||
      (target.species && target.species.id === 'eiscue' && target.hasAbility('iceface') && move && move.category === 'Physical'));   // S199: general survival checks
    if (dy && target && typeof d === 'number' && d >= target.hp && !survives) dy.add(target);
    // R2 S89 (fresh3 dbl_30227): Relic Song's form change is a per-target MOVE_EFFECT in the ROM: a spread Relic Song toggles Meloetta after
    // each target, so the 2nd target's damage uses the other form (Pirouette SpA), and two hits toggle it back. RNB_RELIC_SHOWDOWN=1 = old.
    if (!process.env.RNB_RELIC_SHOWDOWN && move && move.id === 'relicsong' && move.spreadHit && typeof d === 'number' && source.baseSpecies.baseSpecies === 'Meloetta' && !source.transformed && !source.hasAbility('sheerforce')) {
      move.__rnbRelicN = (move.__rnbRelicN || 0) + 1;
      source.formeChange('Meloetta' + (source.species.id === 'meloettapirouette' ? '' : '-Pirouette'), move, false, '0', '[msg]');
    }
    return d;
  };
  acts.getDamage = function (source, target, move, suppressMessages) {
    const m = typeof move === 'string' ? this.dex.getActiveMove(move) : move;
    if (process.env.RNB_BOOM_2XBP || !m || !m.rnbHalved || !target || !target.storedStats) return gd.call(this, source, target, move, suppressMessages);
    const keep = Object.assign({}, target.storedStats);
    target.storedStats.def = target.storedStats.def >> 1; target.storedStats.spd = target.storedStats.spd >> 1;
    try { return gd.call(this, source, target, move, suppressMessages); } finally { target.storedStats.def = keep.def; target.storedStats.spd = keep.spd; }
  };
  // ROM-DIFF C10 (2026-10-18, w4 M004_brickbreak_ghost): EFFECT_BRICK_BREAK removes the screens after accuracycheck and BEFORE typecalc, so
  // Brick Break / Psychic Fangs into a type-immune target (Ghost / Dark) still shatter Reflect / Light Screen / Aurora Veil. Showdown runs
  // the move's TryHit only after the type-immunity step. Protect-type volatiles still stop it. RNB_BRICKBREAK_SHOWDOWN=1 = old.
  const hti = acts.hitStepTypeImmunity;
  acts.hitStepTypeImmunity = function (targets, pokemon, move) {
    const r = hti.call(this, targets, pokemon, move);
    if (!process.env.RNB_BRICKBREAK_SHOWDOWN && ['brickbreak', 'psychicfangs'].includes(move.id)) targets.forEach((t, i) => {
      if (r[i] !== false || !t || ['protect', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'maxguard'].some(v => t.volatiles[v])) return;
      for (const sc of ['reflect', 'lightscreen', 'auroraveil']) t.side.removeSideCondition(sc);
    });
    return r;
  };
  // ROM-DIFF C19 (2026-10-18, w4 C19 Leech Seed before Leftovers, rnd_295 burn-KO before the foe's Leftovers, fix/scen/eot.json): the ROM end of
  // turn is FIELD effects first (weather damage, Wish, screens, terrain), then BATTLER-MAJOR: every effect of the first battler, then the
  // next (DoBattlerEndTurnEffects 0x080434ac, case order ROM_EOT below), battlers sorted at ENDTURN_ORDER by GetWhoStrikesFirst WITH this
  // turn's move priority and current speed (Trick Room aware); Perish Song / Future Sight after. Showdown runs residuals effect-major
  // (all Leftovers, then all burns...). Re-sort the Residual handler list. RNB_EOT_SHOWDOWN=1 = old.
  const fe = battle.fieldEvent, ss = battle.speedSort;
  if (!process.env.RNB_EOT_SHOWDOWN) {
    battle.fieldEvent = function (eventid, targets) {
      const ICK = eventid === 'Residual' && !process.env.RNB_SLUDGE_SHOWDOWN && !process.env.RNB_SLUDGE8 && !process.env.RNB_ITEMCHK_OFF ? [5, 7, 9, 11, 13, 15, 17].map(n => 'rnbic' + n) : null, ickOn = [];
      if (ICK) for (const q of this.getAllActive()) if (q.hp && q.getItem().id === 'blacksludge' && !q.hasType('Poison')) { ickOn.push(q); for (const id of ICK) q.addVolatile(id); }   // S206
      if (eventid === 'Residual' && !ICK && !process.env.RNB_SLUDGE_SHOWDOWN && !process.env.RNB_SLUDGE8) for (const q of this.getAllActive()) if (q.hp && q.getItem().id === 'blacksludge' && !q.hasType('Poison') && !q.volatiles['rnbsludge2']) q.addVolatile('rnbsludge2');   // S136
      if (eventid === 'Residual') { for (const sd of this.sides) { if (sd.__rnbRetalPending) { sd.__rnbRetalPending = false; sd.__rnbRetalTimer = 2; } sd.__rnbRetal2 = false; if (sd.__rnbRetalTimer) sd.__rnbRetalTimer--; } this.__rnbResidualTurn = this.turn; }   // ENDTURN_RETALIATE (field phase) 2 -> 1
      const prev = this.__rnbResidual; this.__rnbResidual = eventid === 'Residual';
      try { return fe.call(this, eventid, targets); } finally { this.__rnbResidual = prev; for (const q of ickOn) for (const id of ICK) delete q.volatiles[id]; }
    };
    battle.speedSort = function (list, comparator) {
      if (!this.__rnbResidual || comparator) return ss.call(this, list, comparator);
      this.__rnbResidual = false;   // only the handler list of this Residual event
      ss.call(this, list);
      // R6 S234 (dev20 dbl_200423, fix/scen/r6eotcustap.json): ENDTURN_ORDER's GetWhoStrikesFirst re-checks Custap: a holder at <= 1/4 HP NOW
      // (HasEnoughHpToEatBerry; Gluttony 1/2) goes first in its priority bracket (Donphan at Sturdy 1 HP took the hail tick first)
      // (a Custap eaten at the turn start is gone and its flag was cleared at the activation message -> no longer first; Quick Claw re-rolls
      // nothing: same gRandomTurnNumber -> still first)
      const cus = p => p.hasItem('custapberry') && p.hp > 0 && p.hp <= Math.floor(p.maxhp / (p.hasAbility('gluttony') ? 2 : 4)) &&
        !p.side.foe.active.some(f => f && !f.fainted && f.hasAbility(['unnerve', 'asoneglastrier', 'asonespectrier']));
      const eprio = p => { if (p.__rnbEotTurn !== this.turn) return 0; if (process.env.RNB_EOT_CUSTAP_SHOWDOWN) return p.__rnbEotPrio;
        const fr = p.__rnbEotFrac || 0, base = p.__rnbEotPrio - fr; return base + ((fr > 0 && p.hasItem('quickclaw')) || cus(p) ? 0.1 : fr < 0 ? fr : 0); };
      const act = this.getAllActive().map(p => ({p, priority: p.__rnbEotTurn === this.turn ? eprio(p) : (!process.env.RNB_EOT_CUSTAP_SHOWDOWN && cus(p) ? 0.1 : 0), speed: p.getActionSpeed()}));
      ss.call(this, act);
      const rank = new Map(act.map((a, i) => [a.p, i])); this.__rnbEOTRank = {}; for (const [q, i] of rank) this.__rnbEOTRank[rnbBid(q)] = i;   // plain object: battle state is serialized
      const key = (h, i) => {
        const e = h.effect || {}, holder = h.effectHolder;
        if (e.id === 'futuremove' || e.id === 'perishsong') return [2, 0, 0, i];
        // R5 S208 (AUDIT_R5, fix/scen/r5field.json: Wish healed a 20-HP Blissey before the sandstorm/hail tick): CODE PATH R&B DoFieldEndTurnEffects
        // jump table 0x08042754 = exp130 order: screens/Mist/Safeguard/Tailwind (1-7), WISH (8), rain/sand/sun/hail (9-12), Gravity..terrains (13-24)
        if (!(holder instanceof Pokemon) || e.effectType === 'Weather' || e.effectType === 'Terrain' || e.id === 'wish' || (h.state && h.state.isSlotCondition)) {
          if (process.env.RNB_FIELD_ORDER_OFF) return [0, 0, 0, i];
          const fo = e.id === 'wish' ? 1 : e.effectType === 'Weather' ? 2 : (holder && holder.constructor && holder.constructor.name === 'Side') ? 0 : 3;
          return [0, fo, 0, i]; }
        const c = ROM_EOT[e.id] !== undefined ? ROM_EOT[e.id] : e.effectType === 'Ability' ? 2 : e.effectType === 'Item' ? 3 : 30;
        return [1, rank.has(holder) ? rank.get(holder) : 9, c, i];
      };
      const k = list.map((h, i) => [key(h, i), h]);
      k.sort((a, b) => { for (let j = 0; j < 4; j++) if (a[0][j] !== b[0][j]) return a[0][j] - b[0][j]; return 0; });
      k.forEach(([, h], i) => { list[i] = h; });
    };
  }
  // ROM-DIFF C23 (2026-10-18, w4 X_magicbounce_powder, rnd_451): a powder move reflected by Magic Bounce puts a Grass-type user to sleep
  // (the bounced move skips the Grass powder immunity in the ROM). RNB_BOUNCE_SHOWDOWN=1 = old.
  const htim = acts.hitStepTryImmunity;
  acts.hitStepTryImmunity = function (targets, pokemon, move) {
    // R2 S137 (fresh6 rnd_60269; exp130 BlocksPrankster skips MOVE_TARGET_DEPENDS = Nature Power): a Prankster Nature Power is not stopped by a
    // Dark target; the CALLED move (inherits the Prankster boost) is (ROM trace: move events naturepower, triattack; no damage)
    if (!process.env.RNB_NP_PRANKSTER_SHOWDOWN && move && move.id === 'naturepower' && move.pranksterBoosted) {
      move.pranksterBoosted = false; try { return this.hitStepTryImmunity(targets, pokemon, move); } finally { move.pranksterBoosted = true; } }
    if (process.env.RNB_BOUNCE_SHOWDOWN || !move.hasBounced || !move.flags['powder']) return htim.call(this, targets, pokemon, move);
    const f = move.flags; move.flags = Object.assign({}, f, {powder: 0});
    try { return htim.call(this, targets, pokemon, move); } finally { move.flags = f; }
  };
  // ROM-DIFF (2026-10-18, rs rnd_657 Sleep Powder into Sap Sipper Gogoat: ROM no Atk boost): the Grass-type powder immunity is checked before
  // absorbing abilities (Showdown runs TryHit = Sap Sipper first). Powder-immune targets drop out before the TryHit step.
  const hth = acts.hitStepTryHitEvent;
  acts.hitStepTryHitEvent = function (targets, pokemon, move) {
    if (process.env.RNB_POWDER_SHOWDOWN || !move.flags['powder'] || move.hasBounced) return hth.call(this, targets, pokemon, move);
    const imm = targets.map(t => t !== pokemon && !this.dex.getImmunity('powder', t));
    if (!imm.some(Boolean)) return hth.call(this, targets, pokemon, move);
    imm.forEach((x, i) => { if (x) this.battle.add('-immune', targets[i]); });
    const rest = targets.filter((t, i) => !imm[i]);
    const r = rest.length ? hth.call(this, rest, pokemon, move) : [];
    let k = 0; return targets.map((t, i) => (imm[i] ? false : r[k++]));
  };
  // ROM-DIFF (2026-10-18, fresh dbl_10043: Skarmory dropped to 1 HP by Focus Blast, then its Custap Berry moved it ahead of the faster Lucario
  // in the same turn): the ROM's gen8 mid-turn re-sort (TryChangeTurnOrder -> GetWhoStrikesFirst) re-checks Custap; Showdown computes the
  // fractional priority once when the action is queued. RNB_CUSTAP_SHOWDOWN=1 = old.
  const gas = battle.getActionSpeed;
  if (!process.env.RNB_CUSTAP_SHOWDOWN) battle.getActionSpeed = function (action) {
    // ... but the berry is NOT consumed by that mid-turn check (fix/scen/custap.json cus_ai_midturn_d: eaten only at the next turn start)
    const p = action && action.pokemon;
    if (this.midTurn && action.choice === 'move' && p && !action.fractionalPriority && p.hasItem('custapberry') && (this.dex.moves.get(action.move.id).priority || 0) <= 0 &&
        !p.side.foes().some(f => f && !f.fainted && f.hp && f.hasAbility(['unnerve', 'asoneglastrier', 'asonespectrier'])) &&   // R2: HasEnoughHpToEatBerry Unnerve check (rd dbl_186)
        (p.hp <= p.maxhp / 4 || (p.hp <= p.maxhp / 2 && p.hasAbility('gluttony')))) action.fractionalPriority = 0.1;
    return gas.call(this, action);
  };
  const sdr = acts.selfDrops;
  acts.selfDrops = function (targets, source, move, moveData, isSecondary) {
    if (move && move.__rnbIceFace) return;
    if (move) move.__rnbTargetsKO = targets.length > 0 && targets.every(t => t && t !== source && t.hp <= 0);   // Burn Up keeps Fire on a KO
    // R2 S69: a certain user effect (Close Combat drops, ...) is a SetMoveEffect AFFECTS_USER -> battler = target, even if no stat changes
    if (!process.env.RNB_SB_R2_OFF && !isSecondary && moveData && moveData.self && (moveData.self.boosts || ['mustrecharge', 'lockedmove'].includes(moveData.self.volatileStatus)) && move && move.category !== 'Status' && !move.selfDropped) {
      const tg = targets.filter(t => t && t !== source); if (tg.length) this.battle.__rnbSB = sbSlot(tg[tg.length - 1]); }
    // Burn Up: setmoveeffect MOVE_EFFECT_BURN_UP | CERTAIN (not AFFECTS_USER) -> battler = attacker (fresh rnd_10149)
    if (!process.env.RNB_SB_R2_OFF && !isSecondary && move && move.id === 'burnup' && targets.some(t => t && t !== source)) this.battle.__rnbSB = sbSlot(source);
    // R2 S126 (fresh4 dbl_40098: Close Combat KO -> SB 3 at Maranga): seteffectwithchance (the self effect) runs BEFORE tryfaintmon, whose
    // faint script leaves battler = gBattlersCount-1 (S104); Showdown queues the faint first. A KO of the (last) target wins.
    if (!process.env.RNB_SB_R2_OFF && !isSecondary && moveData && moveData.self && move && move.category !== 'Status' && !move.selfDropped) {
      const tg = targets.filter(t => t && t !== source); const last = tg[tg.length - 1];
      if (last && last.hp <= 0 && this.battle.sides) this.battle.__rnbSB = this.battle.sides.length * this.battle.sides[0].active.length - 1; }
    return sdr.call(this, targets, source, move, moveData, isSecondary);
  };
  // ROM-DIFF (2026-10-18, coverage slice c side note; 1.3 GetTotalAccuracy 0x? = Cmd_accuracycheck): accuracy = stage ratio FIRST (table
  // {33,36,43,50,60,75}/100 .. 1 .. 133/100,166/100,2,233/100,133/50,3: +1 = 133/100, so 75% at +1 is 99, not Showdown's 4/3 -> 100), then
  // integer modifiers in ROM order: Compound Eyes 130, Victory Star 110 (+ally), Sand Veil / Snow Cloak 80 in their weather, Tangled Feet 50
  // confused, Hustle 80 physical, Bright Powder / Lax Incense (100-param), Wide Lens 110 / Zoom Lens 120 (moving after the target), Gravity 5/3.
  // Showdown applies the abilities/items first and the stage with 3/(3+n). OHKO / always-hit moves untouched. RNB_ACC_SHOWDOWN=1 = old.
  const ACC = [[33, 100], [36, 100], [43, 100], [50, 100], [60, 100], [75, 100], [1, 1], [133, 100], [166, 100], [2, 1], [233, 100], [133, 50], [3, 1]];
  const hsa = acts.hitStepAccuracy;
  if (!process.env.RNB_ACC_SHOWDOWN) acts.hitStepAccuracy = function (targets, pokemon, move) {
    if (move.ohko || move.accuracy === true || typeof move.accuracy !== 'number') return hsa.call(this, targets, pokemon, move);
    const B = this.battle, out = [];
    for (const target of targets) {
      const ab = pokemon.getAbility().id, dab = target.getAbility().id;
      let acc = pokemon.boosts.accuracy, eva = target.boosts.evasion;
      if (['unaware', 'keeneye'].includes(ab) || move.ignoreEvasion) eva = 0;
      if (dab === 'unaware') acc = 0;
      let buff = (target.volatiles['foresight'] || target.volatiles['miracleeye']) ? acc : acc - eva;
      buff = Math.max(-6, Math.min(6, buff));
      let mAcc = move.accuracy;
      if (dab === 'wonderskin' && move.category === 'Status' && mAcc > 50) mAcc = 50;
      const [n, d] = ACC[buff + 6];
      let c = Math.floor(n * mAcc / d);
      if (ab === 'compoundeyes') c = Math.floor(c * 130 / 100); else if (ab === 'victorystar') c = Math.floor(c * 110 / 100);
      for (const al of pokemon.alliesAndSelf()) if (al !== pokemon && al.hp && al.hasAbility('victorystar')) c = Math.floor(c * 110 / 100);
      if (dab === 'sandveil' && B.field.isWeather('sandstorm')) c = Math.floor(c * 80 / 100);
      else if (dab === 'snowcloak' && B.field.isWeather('hail')) c = Math.floor(c * 80 / 100);
      else if (dab === 'tangledfeet' && target.volatiles['confusion']) c = Math.floor(c * 50 / 100);
      if (ab === 'hustle' && move.category === 'Physical') c = Math.floor(c * 80 / 100);
      if (target.hasItem('brightpowder') || target.hasItem('laxincense')) c = Math.floor(c * 90 / 100);
      if (pokemon.hasItem('widelens')) c = Math.floor(c * 110 / 100);
      else if (pokemon.hasItem('zoomlens') && !B.queue.willMove(target)) c = Math.floor(c * 120 / 100);
      if (B.field.pseudoWeather['gravity']) c = Math.floor(c * 5 / 3);
      // BUG-219: RNB_FORCE miss:Mon:Turn (the stub below drops ModifyAccuracy handlers, so the forced miss is applied here)
      if (B.__rnbForceMiss && B.__rnbForceMiss(pokemon, move)) { c = 0; B.add('-message', '[forced miss: ' + pokemon.name + ' turn ' + B.turn + ' (RNB_FORCE)]'); }
      if (B.__rnbForceHit && B.__rnbForceHit(pokemon, move)) { c = 100; B.add('-message', '[forced hit: ' + pokemon.name + ' turn ' + B.turn + ' (RNB_FORCE)]'); }
      // run Showdown's step for this target with the accuracy fixed: no ModifyAccuracy handlers, no stage step ('Accuracy' event still runs)
      const keep = {acc: move.accuracy, ia: move.ignoreAccuracy, ie: move.ignoreEvasion}, re = B.runEvent;
      move.accuracy = c; move.ignoreAccuracy = true; move.ignoreEvasion = true;
      B.runEvent = function (id, ...a) { if (id === 'ModifyAccuracy') return a[3]; return re.call(this, id, ...a); };
      try { out.push(hsa.call(this, [target], pokemon, move)[0]); }
      finally { B.runEvent = re; move.accuracy = keep.acc; move.ignoreAccuracy = keep.ia; move.ignoreEvasion = keep.ie; }
    }
    return out;
  };
  // R2 S122 (fix/scen/r2ff.json ff_fireblast_miss / wa_hydropump_miss): the ROM rolls accuracy BEFORE the absorbing abilities
  // (Cmd_accuracycheck -> JumpIfMoveFailed -> ABILITYEFFECT_ABSORBING): a missed Fire Blast gives no Flash Fire boost, a missed Hydro Pump
  // no Water Absorb heal. Showdown absorbs in TryHit (before accuracy). Pre-roll those targets' accuracy. RNB_ABSORB_ACC_SHOWDOWN=1 = old.
  const ABS_T = {voltabsorb: 'Electric', motordrive: 'Electric', lightningrod: 'Electric', waterabsorb: 'Water', dryskin: 'Water', stormdrain: 'Water', sapsipper: 'Grass', flashfire: 'Fire'};
  const hth2 = acts.hitStepTryHitEvent, hsa2 = acts.hitStepAccuracy;
  if (!process.env.RNB_ABSORB_ACC_SHOWDOWN) {
    acts.hitStepTryHitEvent = function (targets, pokemon, move) {
      // R2 S134 (fresh5 dbl_50226; exp130 BattleScript_EffectParalyze: tryparalyzetype -> NotAffected comes before accuracycheck, where the
      // absorbing abilities act): Thunder Wave on an Electric-type Lightning Rod / Volt Absorb / Motor Drive holder just fails, no absorb
      // (fix/scen/r2twave.json: Volt Absorb still heals an Electric-type holder; only the stat-boost absorbers Lightning Rod / Motor Drive fail;
      //  a non-Electric Lightning Rod Seaking is boosted)
      //  a Ground-type Lightning Rod Rhydon gets nothing either: typecalc + jumpifmovehadnoeffect come before accuracycheck)
      const TW_BAD = t => t !== pokemon && ((t.hasType('Electric') && ['lightningrod', 'motordrive'].includes(t.getAbility().id)) ||
        (!this.dex.getImmunity('Electric', t) && ABS_T[t.getAbility().id]));
      // R6 S210 (fresh16 rnd_160318, fix/scen/r6absorb.json): BattleScript_EffectExplosion runs damagecalc (typecalc -> DOESNT_AFFECT_FOE)
      // BEFORE accuracycheck, whose JumpIfMoveFailed skips ABILITYEFFECT_ABSORBING: a (Galvanize) Electric Explosion/Self-Destruct into a
      // Ground-type Lightning Rod holder is just immune, no SpA boost (Raichu is still boosted; Thunderbolt still boosts Rhyperior)
      if (['explosion', 'selfdestruct', 'mistyexplosion'].includes(move.id) && !process.env.RNB_EXPLO_ABSORB_SHOWDOWN) {
        const XB = t => t !== pokemon && ABS_T[t.getAbility().id] === move.type && !this.dex.getImmunity(move.type, t);
        if (targets.some(XB)) {
          const bad = targets.map(XB);
          bad.forEach((b, i) => { if (b) this.battle.add('-immune', targets[i]); });
          const rest = targets.filter((t, i) => !bad[i]); const r = rest.length ? acts.hitStepTryHitEvent.call(this, rest, pokemon, move) : [];
          let k = 0; return targets.map((t, i) => (bad[i] ? false : r[k++]));
        }
      }
      if (move.id === 'thunderwave' && !process.env.RNB_ABSORB_ACC_SHOWDOWN && targets.some(TW_BAD)) {
        const bad = targets.map(TW_BAD);
        bad.forEach((b, i) => { if (b) this.battle.add('-immune', targets[i]); });
        const rest = targets.filter((t, i) => !bad[i]); const r = rest.length ? acts.hitStepTryHitEvent.call(this, rest, pokemon, move) : [];
        let k = 0; return targets.map((t, i) => (bad[i] ? false : r[k++]));
      }
      if (move.accuracy === true || typeof move.accuracy !== 'number' || move.ohko || pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze']))
        return hth2.call(this, targets, pokemon, move);
      const pre = targets.map(t => t !== pokemon && ABS_T[t.getAbility().id] === move.type && !t.volatiles['substitute'] || false);
      if (!pre.some(Boolean)) return hth2.call(this, targets, pokemon, move);
      move.__rnbAccDone = move.__rnbAccDone || [];   // battler ids (the active move is serialized)
      const miss = targets.map((t, i) => { if (!pre[i]) return false; const r = this.hitStepAccuracy([t], pokemon, move)[0]; move.__rnbAccDone.push(rnbBid(t)); return !r; });
      const rest = targets.filter((t, i) => !miss[i]);
      const r = rest.length ? hth2.call(this, rest, pokemon, move) : [];
      let k = 0; return targets.map((t, i) => (miss[i] ? false : r[k++]));
    };
    acts.hitStepAccuracy = function (targets, pokemon, move) {
      const done = move.__rnbAccDone, has = t => done.includes(rnbBid(t)); if (!done || !targets.some(has)) return hsa2.call(this, targets, pokemon, move);
      const rest = targets.filter(t => !has(t)); const r = rest.length ? hsa2.call(this, rest, pokemon, move) : [];
      let k = 0; return targets.map(t => (has(t) ? true : r[k++]));
    };
  }
  // R2 S123 (r2ff ff_wow_*): Will-O-Wisp (a status Fire move) into Flash Fire is blocked but gives NO boost. RNB_FF_STATUS_SHOWDOWN=1 = old.
  // coverage M037: an Ice Face block also cancels flinch / secondaries and U-turn's switch; M007: Poltergeist hits a target mid-Fly/Dig;
  // M015: Skill Link is read raw (Gastro Acid doesn't cancel it); D028/A018: a multi-hit move ends when a hit-triggered ability's stat
  // change hits the cap ("won't go higher" message); M011: Anchor Shot / Spirit Shackle trap even through Protect; M018: Steel Roller into
  // Protect still clears the terrain.
  const sec0 = acts.secondaries;
  acts.secondaries = function (targets, source, move, ...a) { if (move && move.__rnbIceFace) return; return sec0.call(this, targets, source, move, ...a); };
  // R2 S69: SetMoveEffect sets gBattleScripting.battler (attacker; the target for a user effect) BEFORE any immunity / Shield Dust check, so a
  // rolled secondary that then fails still moves it (fresh2 rnd_20893: Fire Blast's burn roll on a Fire type -> Maranga removed Pyroar's
  // Focus Sash). Same roll order as Showdown's secondaries(); Shield-Dust-filtered secondaries are rolled too (ROM rolls them).
  // R2 S127 (fresh4 dbl_40209: Feint -> ROM store 0x8057b96 SB = attacker -> Kee removed Pinsir's stone): ROM moves whose script runs
  // setmoveeffect + seteffectwithchance with secondaryEffectChance 100 (rom_moves.tsv) call SetMoveEffect on every hit -> battler = attacker
  // (a KO'd target: tryfaintmon after -> gBattlersCount-1, S126). Showdown models them as onHit / flags, not secondaries.
  const SB_CERT = ['feint', 'bugbite', 'pluck', 'smackdown', 'clearsmog', 'incinerate', 'thousandwaves', 'spectralthief', 'hyperspacefury'];   // not Knock Off: its MOVEEND removal re-sets battler (fresh3 rnd_30318)
  if (!process.env.RNB_SB_R2_OFF) acts.secondaries = function secondaries(targets, source, move, moveData, isSelf) {
    if (move && move.__rnbIceFace) return;
    if (!moveData.secondaries) return;
    for (const target of targets) {
      if (target === false) continue;
      if (move && move.__rnbSecEarly && target && target.side && move.__rnbSecEarly.includes(rnbBid(target)) && !move.__rnbSecEarlyNow) continue;   // R3 S178
      // R2 S106 (rd dbl_408: Flare Blitz into Disguise, no burn): a hit absorbed by Disguise applies no secondary effect to the target
      // (fix/scen/r2dsec.json: Fire Punch / Scald / Nuzzle / Rock Tomb / Icy Wind effects DO go through Disguise; only the
      //  EFFECT_RECOIL_33_STATUS moves (Flare Blitz, Volt Tackle) skip their status on a Disguise-absorbed hit)
      if (!process.env.RNB_DISG_SEC_SHOWDOWN && target && ['flareblitz', 'volttackle'].includes(move.id) && move.__rnbDisg && move.__rnbDisg.includes(rnbBid(target))) continue;
      // R2 S135 (fresh5 dbl_50294: Flare Blitz on a frozen Crobat -> thawed, then burned): EFFECT_RECOIL_33_STATUS applies its status in
      // MOVEEND_RECOIL, after MOVEEND_DEFROST; Showdown rolls the burn while the target is still frozen (thaw on DamagingHit, later)
      if (!process.env.RNB_FB_THAW_SHOWDOWN && target && move.id === 'flareblitz' && target.status === 'frz' && target.hp) target.cureStatus();
      const all = moveData.secondaries.slice();
      const kept = this.battle.runEvent('ModifySecondaries', target, source, moveData, moveData.secondaries.slice());
      for (const secondary of all) {
        const live = kept.includes(secondary);
        if (!live && !(target.hasAbility && target.hasAbility('shielddust'))) continue;
        this.battle.__rnbRollKind = secondary.__rnbKR ? 'kingsrock' : secondary.__rnbStench ? 'stench' : null;   // harness: King's Rock / Razor Fang / Stench rolls are their own ROM sites
        let secondaryRoll; try { secondaryRoll = this.battle.random(100); } finally { this.battle.__rnbRollKind = null; }
        const secondaryOverflow = (secondary.boosts || secondary.self) && this.battle.gen <= 8;
        if (typeof secondary.chance === 'undefined' || secondaryRoll < (secondaryOverflow ? secondary.chance % 256 : secondary.chance)) {
          const t = secondary.self ? target : source; if (t && t.side) this.battle.__rnbSB = sbSlot(t);
          if (live) this.moveHit(target, source, move, secondary, true, isSelf);
        }
      }
    }
  };
  // R3 S161 (fresh8 dbl_80162, fix/scen/r3clang.json): a spread move's self stat effect (Clanging Scales -1 Def) is applied once, at the FIRST ROM
  // target (ascending battler id), and is lost when that target is not affected (Fairy-immune Magearna/Clefable first -> no drop at all;
  // immune second target -> drop as usual). Record the full target list before Showdown's immunity/accuracy filters.
  const tsmh0 = acts.trySpreadMoveHit;
  acts.trySpreadMoveHit = function (targets, pokemon, move, ...a) {
    if (move && move.__rnbPowderSkip) { const sk = move.__rnbPowderSkip; move.__rnbPowderSkip = null; targets = targets.filter(t => t !== sk); if (!targets.length) return false; }   // S169
    const on = !process.env.RNB_SPREAD_SELF_SHOWDOWN && this.battle.gameType === 'doubles' && move && (move.selfBoost || (move.self && move.self.boosts)) && targets && targets.length > 1;
    if (on) { move.__rnbFirstTgt = targets.filter(t => t && t.side && t !== pokemon).reduce((m, t) => !m || rnbBid(t) < rnbBid(m) ? t : m, null); move.__rnbHitTargets = []; }
    const r = tsmh0.call(this, targets, pokemon, move, ...a);
    if (on && move.__rnbFirstTgt && !move.__rnbHitTargets.includes(move.__rnbFirstTgt)) move.selfBoost = null;
    return r;
  };
  { const rmS = acts.runMove;   // S163: deferred Symbiosis pass at the end of the move
    acts.runMove = function (...a) { const u = a[1]; if (u) u.__rnbOozeHit = false; battle.__rnbHitReset = false; battle.__rnbSwapCat = false;   // S204: swapDamageCategory is per move in R&B (fix/scen/r5swap.json)
    const L0 = battle.log.length; const r = rmS.apply(this, a);
      // R5 S198 (fresh12 rnd_130404: Vibrava's Roost at full HP did NOT double its next Stomping Tantrum): CODE PATH battle_script_commands.c
      // MOVEEND_UPDATE_LAST_MOVES l.5505: lastMoveFailed = gMoveResultFlags & (FAILED | DOESNT_AFFECT_FOE) of the last move that reached move end;
      // misses/Protect (MISSED) and BattleScript_AlreadyAtFullHp leave it clear; a turn without moving (sleep/para/flinch) keeps the old value;
      // SwitchInClearSetData l.3141 clears it
      if (u && !process.env.RNB_TANTRUM_LMF_OFF) { const seg = battle.log.slice(L0), me = u.getSlot ? u.getSlot() : '';
        // failed = Showdown's move result false (fail / immune / terrain or ability block...) except MOVE_RESULT_MISSED cases (miss, protect-likes)
        // and AlreadyAtFullHp (dev15 dbl_150014: Quick Attack stopped by Psychic Terrain DOES double the next Tantrum)
        const PROT = /move: (Protect|Detect|King's Shield|Spiky Shield|Baneful Bunker|Obstruct|Max Guard|Quick Guard|Wide Guard|Crafty Shield|Mat Block)/;
        if (!seg.some(l => l.startsWith('|cant|'))) u.__rnbLMF = (u.moveThisTurnResult === false || seg.some(l => l.startsWith('|-immune|'))) &&
          !seg.some(l => l.startsWith('|-miss|') || (l.startsWith('|-activate|') && PROT.test(l)) || (l.startsWith('|-fail|') && /\|heal/.test(l))); }
      // R5 S205 (general form of S171/M003): CODE PATH R&B gBattleScriptsForMoveEffects 0x083345c4; Cmd_ppreduce (exp130 l.1830ff) takes 1 + Pressure
      // count per call. Scripts that call ppreduce twice: Triple Kick/Axel 0x0833841c (ppreduce, goto HitFromAtkString 0x08336f96 = 2nd ppreduce;
      // a first-hit miss leaves via PrintMoveMissed after the 1st), Eerie Spell 0x08338381 (ppreduce, accuracycheck->ButItFailed, ppreduce),
      // Spit Up 0x08338f20 / Defog 0x083361af / Parting Shot 0x08335b66 / Sky Drop 0x08334f27 (ppreduce before accuracycheck; a miss jumps to
      // PrintMoveMissed 0x0833702f = attackstring + ppreduce). Burn Up's 2nd one is in onTryMove (its 2nd attackcanceler can fail on 0 PP).
      if (u && !process.env.RNB_PP2_GENERIC_OFF && !(a[3] && (a[3].externalMove || (a[3].sourceEffect && a[3].sourceEffect.effectType === 'Move')))) { const seg = battle.log.slice(L0), me = u.getSlot ? u.getSlot() : '';
        const mv = battle.dex.moves.get(typeof a[0] === 'string' ? a[0] : a[0] && a[0].id); const ml = mv && seg.find(l => l.startsWith('|move|' + me) && l.split('|')[3] === mv.name);
        const rule = mv && {triplekick: 'hit', tripleaxel: 'hit', eeriespell: 'hit', spitup: 'miss', defog: 'miss', partingshot: 'miss'}[mv.id];   // Sky Drop's turn-1 miss path also has it (not modelled: two-turn lock)
        if (rule && ml) {
          const PROT2 = /move: (Protect|Detect|King's Shield|Spiky Shield|Baneful Bunker|Obstruct|Max Guard|Quick Guard|Wide Guard|Crafty Shield|Mat Block)/;
          const missed = seg.some(l => l.startsWith('|-miss|' + me) || (l.startsWith('|-activate|') && PROT2.test(l)));
          const spitProt = mv.id === 'spitup' && seg.some(l => l.startsWith('|-activate|') && PROT2.test(l));   // SpitUpFailProtect: one ppreduce
          if ((rule === 'hit' ? !missed : (missed && !spitProt))) { const ms = u.getMoveData(mv.id);
            if (ms && ms.pp > 0) { const tid = ml.split('|')[4]; let t = null; try { t = tid ? battle.getPokemon(tid.replace(/^(p\d)([a-d]):/, '$1:')) : null; } catch (e) {}
              const pr = t && t !== u && t.hp && t.hasAbility('pressure') ? 1 : 0; ms.pp = Math.max(0, ms.pp - 1 - pr); } } } }
      // R4 S187 (fresh10 rnd_100812: Mimikyu's T1 Life Orb recoil 16 still drained 8 into Disguise on T2 because Horn Leech was T2's FIRST move;
      // r3dr_prev: a Splash before the Giga Drain cleared it): every move's MOVEEND_SUM_DAMAGE clears gHpDealt, status moves and failed moves too
      if (battle.__rnbPickPend) { const pend = battle.__rnbPickPend; battle.__rnbPickPend = null; battle.__rnbPickNow = true;   // S209b
        try { for (const [t, src, mv] of pend) { if (!t.hp || !t.isActive) continue; const ab = t.getAbility(); if (ab.id !== 'pickpocket' || !ab.onAfterMoveSecondary) continue;
          battle.singleEvent('AfterMoveSecondary', ab, t.abilityState, t, src, mv); } } finally { battle.__rnbPickNow = false; } }
      if (!process.env.RNB_HPDEALT_SUM_OFF && !battle.__rnbHitReset) battle.__rnbHpDealt = 0; const L = battle.__rnbSymbPend; battle.__rnbSymbPend = null;
      // R3 S166 (catalogue A019, cov_b_liquidooze_ejectbutton): Liquid Ooze's datahpupdate on the attacker is not passive -> gSpecialStatuses[atk]
      // .specialDmg != 0 -> MOVEEND_EJECT_BUTTON (any battler incl. the attacker, exp130 l.5731) ejects an Eject Button attacker
      if (!process.env.RNB_OOZE_EJECT_SHOWDOWN && u && u.__rnbOozeHit && u.hp && u.hasItem('ejectbutton') && battle.canSwitch(u.side) &&
          !battle.getAllActive().some(p => p.switchFlag)) { u.switchFlag = true; if (!u.useItem()) u.switchFlag = false; }
      if (u) u.__rnbOozeHit = false;
      if (L) for (const [src, pk] of L) { if (!src.hp || !pk.hp || pk.item || !src.item || !src.hasAbility('symbiosis') || pk.switchFlag) continue;
        const it = src.takeItem(); if (!it) continue; if (!pk.setItem(it)) { src.item = it.id; continue; } battle.add('-activate', src, 'ability: Symbiosis', it, '[of] ' + pk); }
      return r; }; }
  // R3 S149b (fix/scen/r3disgrec.json): gHpDealt is 0 again at the start of every turn (a drain/recoil move into Disguise on a later turn drains
  // 1 / no recoil; same turn: the stale value); rd dbl_408 (Flare Blitz into Disguise the turn after a mass Explosion: no recoil)
  { const nt0 = battle.endTurn; battle.endTurn = function (...a) { if (process.env.RNB_HPDEALT_TURN_ON) this.__rnbHpDealt = 0; return nt0.apply(this, a); }; }   // R4 S187: superseded (the reset is per move, not per turn)
  // R5 S203 (fresh13 dbl_140174: end-of-turn replacements Heliolisk (b2) and Shuckle (b1): the ROM sends b1 first, so b2's switch-in leaves
  // gBattleScripting.battler = b2): CODE PATH battle_util.c HandleFaintedMonActions case 4 loops faintedActionsBattlerId 0..3 -> replacements
  // in battler order, not speed (the harness simrun.js mirrors this in its queue sort)
  if (!process.env.RNB_INSTA_ORDER_SHOWDOWN) { const qs0 = battle.queue.sort; battle.queue.sort = function (...a) { const r = qs0.apply(this, a);
    const L = this.list; if (L.length > 1 && L.every(x => x && x.choice === 'instaswitch')) L.sort((x, y) => rnbBid(x.pokemon) - rnbBid(y.pokemon)); return r; }; }
  // R6 S234b: the field-phase weather damage loop (BattleScript_DamagingWeatherLoop) walks gBattlerByTurnOrder as set by ENDTURN_ORDER (the
  // same rank as the battler phase, battle.__rnbEOTRank) and stops as soon as a side has no Pokemon left (checkteamslost -> gBattleOutcome)
  if (!process.env.RNB_EOT_CUSTAP_SHOWDOWN) { const ee0 = battle.eachEvent;
    battle.eachEvent = function (eventid, effect, relayVar) {
      if (eventid !== 'Weather' || !this.__rnbEOTRank || this.__rnbResidualTurn !== this.turn) return ee0.call(this, eventid, effect, relayVar);
      const actives = this.getAllActive(); if (!effect && this.effect) effect = this.effect;
      const rk = p => { const r = this.__rnbEOTRank[rnbBid(p)]; return r === undefined ? 9 : r; };
      actives.sort((a, b) => rk(a) - rk(b));
      for (const pokemon of actives) {
        if (this.sides.some(sd => sd.pokemon.every(q => q.hp <= 0 || q.fainted))) break;
        this.runEvent(eventid, pokemon, null, effect, relayVar); }
      if (this.gen >= 7) this.eachEvent('Update'); }; }
  // R6 S236 (dev20 dbl_200571, fix/scen/r6eotrep.json): mid-battle replacements are processed ONE AT A TIME (HandleFaintedMonActions: switch
  // in, Cmd_switchineffects, then the next battler), not grouped like Showdown's runSwitch (SwitchIn by speed): split the group after turn 0
  // (battle start keeps the speed-ordered group = TryDoEventsBeforeFirstTurn). RNB_RUNSWITCH_GROUP_SHOWDOWN=1 = old.
  if (!process.env.RNB_RUNSWITCH_GROUP_SHOWDOWN) { const rsG = acts.runSwitch;
    acts.runSwitch = function (pokemon, ...a) {
      if (battle.turn === 0) return rsG.call(this, pokemon, ...a);
      const held = []; while (battle.queue.list.length && battle.queue.list[0].choice === 'runSwitch') held.push(battle.queue.list.shift());
      if (!held.length) return rsG.call(this, pokemon, ...a);
      // battler order (faintedActionsBattlerId 0..3): run the lowest battler id now, the others as their own later actions
      const all = [{choice: 'runSwitch', pokemon}, ...held].filter(x => x.pokemon).sort((x, y) => rnbBid(x.pokemon) - rnbBid(y.pokemon));
      const first = all.shift();
      try { return rsG.call(this, first.pokemon, ...a); } finally { battle.queue.list.unshift(...all); } }; }
  // R6 S244 (dev20 dbl_201855, fix/scen/r6icefacestart.json): R&B breaks an Ice Face at the START of every single-target physical move aimed at
  // the Eiscue, before Protect / accuracy / the move's own fail checks (Sucker Punch into Belly Drum, forced-miss Dynamic Punch, Close Combat
  // into Protect, a late Fake Out all bust it); the hit, if any, is still blocked. Explosion / Self-Destruct keep S145/S217.
  // RNB_ICEFACE_EARLY_SHOWDOWN=1 = old.
  if (!process.env.RNB_ICEFACE_EARLY_SHOWDOWN) { const um0 = acts.useMove;
    acts.useMove = function (moveOrMoveName, pokemon, options, ...a) {
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const t = options && options.target;
      if (mv && mv.category === 'Physical' && !['explosion', 'selfdestruct'].includes(mv.id) && ['normal', 'any', 'adjacentFoe', 'randomNormal'].includes(mv.target) && t && t.side &&
          t !== pokemon && t.hp > 0 && t.species.id === 'eiscue' && t.hasAbility('iceface') && !t.transformed && !t.volatiles['substitute'] &&
          !pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) {
        battle.add('-activate', t, 'ability: Ice Face'); t.abilityState.busted = true; t.formeChange('Eiscue-Noice', battle.dex.abilities.get('iceface'), true);
        battle.__rnbIFEarlyNext = rnbBid(t); }
      try { return um0.call(this, moveOrMoveName, pokemon, options, ...a); } finally { battle.__rnbIFEarlyNext = undefined; } };
    const sam0 = battle.setActiveMove.bind(battle);
    battle.setActiveMove = function (move, ...a) { if (move && battle.__rnbIFEarlyNext !== undefined) move.__rnbIFEarly = battle.__rnbIFEarlyNext; return sam0(move, ...a); }; }
  // R7 S298 (heldA dbl_500078): Cmd_trymefirst: the copied move's target is GetMoveTarget(move, NO_TARGET_OVERRIDE) = a random foe in doubles,
  // not Me First's own target. RNB_MEFIRST_TGT_SHOWDOWN=1 = old.
  { const umM = acts.useMove;
    acts.useMove = function (moveOrMoveName, pokemon, options, ...a) {
      const src = (options && options.sourceEffect) || battle.effect;
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      if (!process.env.RNB_MEFIRST_TGT_SHOWDOWN && battle.gameType === 'doubles' && src && src.id === 'mefirst' && mv && ['normal', 'any', 'adjacentFoe'].includes(mv.target) && pokemon) {
        const t = battle.getRandomTarget(pokemon, mv); if (t) options = Object.assign({}, options || {}, {target: t}); }
      return umM.call(this, moveOrMoveName, pokemon, options, ...a); }; }
  // R7 S261b (fix/scen/r7call2.json): Surging Strikes / Double Iron Bash called by Metronome / Copycat / Mirror Move soft-lock the ROM
  // (turn timeout right after the caller's move); the called move never starts. RNB_FREEZE_OFF=1 = off.
  { const um1 = acts.useMove;
    acts.useMove = function (moveOrMoveName, pokemon, options, ...a) {
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const src = (options && options.sourceEffect) || battle.effect;
      if (!process.env.RNB_FREEZE_OFF && mv && ['surgingstrikes', 'doubleironbash'].includes(mv.id) && src && ['copycat', 'metronome', 'mirrormove', 'assist'].includes(src.id) && !battle.__rnbFreeze) {
        battle.__rnbFreeze = 'T' + battle.turn + ' ' + src.name + ' called ' + mv.name + ' -> R&B soft-lock'; battle.hint('ROM FREEZE: ' + battle.__rnbFreeze, true); return false; }
      return um1.call(this, moveOrMoveName, pokemon, options, ...a); }; }
  // R7 S270: run deferred Future Sight hits on the replacement once the end-of-turn switch-ins are done (before the next turn starts)
  if (!process.env.RNB_FUT_REPL_SHOWDOWN) { const nt0 = battle.endTurn.bind(battle);
    battle.endTurn = function (...a) {
      const P = battle.__rnbFSPending; battle.__rnbFSPending = [];
      if (P && P.length) { for (const x of P) { const np = x.side.active[x.pos]; if (!np || np.fainted || !np.hp) continue;
          const pe = battle.effect, ps = battle.effectState; battle.effect = battle.dex.conditions.get('futuremove'); battle.effectState = x.state; battle.__rnbFSRun = true;
          try { (x.fn || globalThis.__rnbFutEnd).call(battle, np); } finally { battle.effect = pe; battle.effectState = ps; battle.__rnbFSRun = false; } }
        battle.faintMessages(); if (battle.ended) return;
        if (battle.sides.some(sd => sd.active.some(p => p && p.fainted) && battle.canSwitch(sd))) { for (const sd of battle.sides) for (const p of sd.active) if (p && p.fainted && battle.canSwitch(sd)) p.switchFlag = true; battle.makeRequest('switch'); return; } }
      return nt0(...a); }; }
  // R7 S271 (all30 rnd_301568, fix/scen/r7fly.json, r7fly2.json): singles: a two-turn move (Fly / Dig / Bounce / Solar Beam) whose CHARGE turn ran
  // while the foe was already fainted (it Memento'd / Final Gambit'd / Curse-KO'd itself first) does nothing on the release turn against the
  // replacement (move logged, no hit); a foe that faints after the charge (Sticky Barb at EOT) is hit normally. RNB_CHARGE_NOTGT_SHOWDOWN=1 = old.
  if (!process.env.RNB_CHARGE_NOTGT_SHOWDOWN) { const rmC = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, ...a) {
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const charging = mv && mv.flags && mv.flags['charge'] && pokemon && !pokemon.volatiles[mv.id] && battle.gameType === 'singles';
      const foe = pokemon && pokemon.side.foe.active[0], dead = charging && (!foe || foe.fainted || !foe.hp);
      const r = rmC.call(this, moveOrMoveName, pokemon, ...a);
      if (dead && pokemon.volatiles[mv.id]) pokemon.__rnbChargeNoTgt = mv.id;
      return r; };
    const tsC = acts.trySpreadMoveHit;
    acts.trySpreadMoveHit = function (targets, pokemon, move, ...a) {
      if (pokemon && pokemon.__rnbChargeNoTgt) { const id = pokemon.__rnbChargeNoTgt; pokemon.__rnbChargeNoTgt = undefined;
        if (move && move.id === id) { battle.attrLastMove('[still]'); return false; } }
      return tsC.call(this, targets, pokemon, move, ...a); }; }
  // R7 S274: deliver the deferred fatigue confusion in the residual phase
  if (!process.env.RNB_THRASH_EOT_SHOWDOWN) { const raT = battle.runAction.bind(battle);
    battle.runAction = function (action, ...a) {
      if (action && action.choice === 'residual') { battle.__rnbInResidual = true;
        try { const r = raT(action, ...a);
          for (const p of battle.getAllActive()) if (p.__rnbFatigue === battle.turn) { p.__rnbFatigue = undefined; if (p.hp && !p.fainted) { p.addVolatile('confusion'); const it = p.getItem(); if (it && it.onUpdate) battle.singleEvent('Update', it, p.itemState, p); } }   // (Lum/Persim cure at ENDTURN_ITEMS2: heldA rnd_500642)
          return r; } finally { battle.__rnbInResidual = false; } }
      return raT(action, ...a); }; }
  // R7 S276 (all30 dbl_300088): exp130 HandleAction_UseMove: an Encored battler's move gets moveTarget = GetMoveTarget(move, NO_TARGET_OVERRIDE)
  // (a random foe, SetRandomTarget) every turn, whatever target was selected; the release turn of a two-turn move keeps the charge-turn target.
  // RNB_ENCORE_TGT_SHOWDOWN=1 = old.
  if (!process.env.RNB_ENCORE_TGT_SHOWDOWN) { const rmE = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, targetLoc, ...a) {
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const enc = pokemon && pokemon.volatiles['encore'];
      if (enc && mv && battle.gameType === 'doubles' && toIDl(enc.move) === mv.id && ['normal', 'any', 'adjacentFoe'].includes(mv.target) &&
          !pokemon.volatiles[mv.id] && !pokemon.volatiles['lockedmove'] && !pokemon.volatiles['twoturnmove']) {
        const t = battle.getRandomTarget(pokemon, mv); if (t) targetLoc = pokemon.getLocOf(t); }
      return rmE.call(this, moveOrMoveName, pokemon, targetLoc, ...a); }; }
  // R7 S278 (all30 dbl_300109, fix/scen/r7epspread.json): a spread move whose 100% stat-drop secondary triggers the Eject Pack of an EARLIER target
  // (ROM order = ascending battler id) ends there: the holder switches out in its per-target move end and the later targets are never hit.
  // Only chance-100 secondaries (Icy Wind, Snarl, Electroweb, Bulldoze, Struggle Bug...) are modelled. RNB_EJECTPACK_SPREAD_SHOWDOWN=1 = old.
  if (!process.env.RNB_EJECTPACK_SPREAD_SHOWDOWN) { const hmE = acts.hitStepMoveHitLoop;
    acts.hitStepMoveHitLoop = function (targets, pokemon, move, ...a) {
      // R7 S297 (heldA dbl_500189, sweep swa_401378/420103, fix/scen/r7ta.json): Thousand Arrows grounding an EARLIER (ungrounded: Flying /
      // Levitate / Air Balloon / Magnet Rise) target ends the move there: the later targets are never hit. RNB_TA_SPREAD_SHOWDOWN=1 = old.
      if (move && move.id === 'thousandarrows' && move.spreadHit && targets && targets.length > 1 && battle.gameType === 'doubles' && !process.env.RNB_TA_SPREAD_SHOWDOWN) {
        const ord = targets.slice().sort((x, y) => rnbBid(x) - rnbBid(y));
        const k = ord.findIndex(t => t !== ord[ord.length - 1] && !t.volatiles['smackdown'] && !t.isGrounded());
        if (k >= 0) { const sub = ord.slice(0, k + 1); const r = hmE.call(this, sub, pokemon, move, ...a);
          return targets.map(t => { const i = sub.indexOf(t); return i >= 0 ? (r ? r[i] : undefined) : false; }); } }
      if (move && move.spreadHit && targets && targets.length > 1 && move.secondaries && battle.gameType === 'doubles') {
        const sec = move.secondaries.find(x => x && x.boosts && (x.chance === undefined || x.chance >= 100) && Object.values(x.boosts).some(v => v < 0));
        const ord = targets.slice().sort((x, y) => rnbBid(x) - rnbBid(y));
        if (sec) { const k = ord.findIndex(t => t !== ord[ord.length - 1] && t.hasItem('ejectpack') && t.side !== pokemon.side && !t.volatiles['substitute'] &&
            !t.hasAbility(['shielddust', 'clearbody', 'whitesmoke', 'fullmetalbody', 'mirrorarmor', 'contrary']) && !t.hasItem('covertcloak') &&
            Object.entries(sec.boosts).some(([st, v]) => v < 0 && t.boosts[st] > -6) && battle.canSwitch(t.side) && battle.dex.getImmunity(move.type, t) && t.runEffectiveness(move) > -9);
          if (k >= 0) { const sub = ord.slice(0, k + 1); const r = hmE.call(this, sub, pokemon, move, ...a);
            return targets.map(t => { const i = sub.indexOf(t); return i >= 0 ? (r ? r[i] : undefined) : false; }); } } }
      return hmE.call(this, targets, pokemon, move, ...a); }; }
  // R7 S279 (all30 dbl_300617/300150/300282, fix/scen/r7rw.json): doubles Razor Wind with two live foes: each release hits ONE foe (the first
  // release the lower battler id, then alternating) and the user stays charged (STATUS2_MULTIPLETURNS kept), so every later turn is another
  // one-target release; with one foe left it is a normal release. RNB_RAZORWIND_SHOWDOWN=1 = old.
  if (!process.env.RNB_RAZORWIND_SHOWDOWN) { const hmR = acts.hitStepMoveHitLoop;
    acts.hitStepMoveHitLoop = function (targets, pokemon, move, ...a) {
      if (move && move.id === 'razorwind' && battle.gameType === 'doubles' && pokemon && targets && targets.length > 1 && !['metronome', 'copycat', 'mirrormove', 'assist', 'sleeptalk'].includes(move.sourceEffect)) {
        const ord = targets.slice().sort((x, y) => rnbBid(x) - rnbBid(y)); const i = (pokemon.__rnbRWNext || 0) % ord.length;
        pokemon.__rnbRWNext = i + 1; pokemon.__rnbRWCyc = true;
        const r = hmR.call(this, [ord[i]], pokemon, move, ...a);
        return targets.map(t => t === ord[i] ? (r ? r[0] : undefined) : false); }
      if (move && move.id === 'razorwind' && pokemon) { pokemon.__rnbRWCyc = false; pokemon.__rnbRWNext = 0; }
      return hmR.call(this, targets, pokemon, move, ...a); };
    const rmW = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, ...a) { const r = rmW.call(this, moveOrMoveName, pokemon, ...a);
      if (pokemon && pokemon.__rnbRWCyc && pokemon.hp && !pokemon.fainted) { pokemon.__rnbRWCyc = false; const loc = pokemon.lastMoveTargetLoc;
        if (pokemon.volatiles['twoturnmove']) { pokemon.volatiles['twoturnmove'].duration = 2; pokemon.addVolatile('razorwind'); if (pokemon.volatiles['razorwind']) pokemon.volatiles['razorwind'].targetLoc = loc; }
        else pokemon.addVolatile('twoturnmove', pokemon.side.foe.active.find(f => f && !f.fainted) || pokemon, battle.dex.moves.get('razorwind')); }
      return r; }; }
  { const rmD = acts.runMove; acts.runMove = function (m, pokemon, tl, opts, ...a) { const d = opts && opts.sourceEffect && opts.sourceEffect.id === 'dancer' && pokemon;
      if (d) pokemon.__rnbDancing = true; try { return rmD.call(this, m, pokemon, tl, opts, ...a); } finally { if (d) pokemon.__rnbDancing = false; } }; }   // S291
  // R7 S296 (heldA dbl_500157): a powder move stopped by the target's powder immunity (Grass / Overcoat / Safety Goggles) is cancelled before
  // MOVEEND_CHOICE_MOVE ever locks: a Choice holder is NOT locked into it. RNB_POWDER_CHOICE_SHOWDOWN=1 = old.
  if (!process.env.RNB_POWDER_CHOICE_SHOWDOWN) { const rmP = acts.runMove;
    acts.runMove = function (moveOrMoveName, pokemon, targetLoc, ...a) {
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const had = pokemon && !!pokemon.volatiles['choicelock'];
      let tgt = null; try { tgt = mv && mv.flags && mv.flags['powder'] && pokemon ? battle.getTarget(pokemon, mv, targetLoc) : null; } catch (e) {}
      const r = rmP.call(this, moveOrMoveName, pokemon, targetLoc, ...a);
      if (tgt && !had && pokemon.volatiles['choicelock'] && tgt !== pokemon && (tgt.hasType('Grass') || tgt.hasAbility('overcoat') || tgt.hasItem('safetygoggles'))) delete pokemon.volatiles['choicelock'];
      return r; }; }
  // R7 S301 (dev31 rnd_310398): CalcCritChanceStage reads the RAW ability, so Neutralizing Gas (or Gastro Acid) does not lift a Shell Armor /
  // Battle Armor / Magma Armor crit block. RNB_ARMOR_NGAS_SHOWDOWN=1 = old.
  if (!process.env.RNB_ARMOR_NGAS_SHOWDOWN) { const reC = battle.runEvent.bind(battle);
    battle.runEvent = function (eventid, target, ...a) { const r = reC(eventid, target, ...a);
      if (eventid === 'CriticalHit' && r && target && target.ability && ['shellarmor', 'battlearmor', 'magmaarmor'].includes(target.ability) && target.ignoringAbility && target.ignoringAbility()) return false;
      return r; }; }
  // R7 S302 (dev31 rnd_310824): R&B status-move scripts (EffectSleep/Toxic/Poison/Paralyze/WillOWisp) test "target already statused" and
  // Substitute BEFORE accuracycheck: such a target fails without an accuracy roll (no miss, no Blunder Policy). RNB_STATUS_PRECHECK_SHOWDOWN=1 = old.
  if (!process.env.RNB_STATUS_PRECHECK_SHOWDOWN) { const hsA = acts.hitStepAccuracy;
    acts.hitStepAccuracy = function (targets, pokemon, move, ...a) {
      if (!move || move.category !== 'Status' || !['slp', 'psn', 'tox', 'brn', 'par'].includes(move.status) || !targets) return hsA.call(this, targets, pokemon, move, ...a);
      const pre = targets.map(t => t && t !== pokemon && (t.status || (t.volatiles['substitute'] && !move.flags['bypasssub'] && !move.infiltrates)));
      if (!pre.some(Boolean)) return hsA.call(this, targets, pokemon, move, ...a);
      const rest = targets.filter((t, i) => !pre[i]); const r = rest.length ? hsA.call(this, rest, pokemon, move, ...a) : [];
      if (!rest.length) { this.battle.add('-fail', pokemon); this.battle.attrLastMove('[still]'); }
      let j = 0; return targets.map((t, i) => pre[i] ? false : r[j++]); }; }
  // R7 S269 (all30 rnd_301286, fix/scen/r7rage.json): STATUS2_RAGE is cleared at the start of the turn for a battler whose chosen move is not
  // Rage (a faster foe's hit that turn gives no Attack boost); Showdown clears it only when the user moves. RNB_RAGE_SHOWDOWN=1 = old.
  if (!process.env.RNB_RAGE_SHOWDOWN) { const raR = battle.runAction.bind(battle);
    battle.runAction = function (action, ...a) {
      if (action && action.choice === 'beforeTurn') for (const p of battle.getAllActive()) if (p.volatiles['rage']) {
        const q = battle.queue.list.find(x => x && x.pokemon === p && x.choice === 'move');
        if (!q || !q.move || q.move.id !== 'rage') delete p.volatiles['rage']; }
      return raR(action, ...a); }; }
  // R6 S249 (all30 Beak Blast cluster, fix/scen/r6beak.json): R&B bug: in a turn where a battler sets up Beak Blast
  // (CheckFocusPunch_ClearVarsBeforeTurnStarts -> BattleScript_BeakBlastSetUp; R&B's various VARIOUS_SET_BEAK_BLAST id), the FIRST action of the
  // turn order is lost (singles: the foe never moves; doubles: the fastest battler). Focus Punch is unaffected. RNB_BEAKBLAST_SHOWDOWN=1 = old.
  if (!process.env.RNB_BEAKBLAST_SHOWDOWN) { const raB = battle.runAction.bind(battle);
    battle.runAction = function (action, ...a) {
      if (action && action.choice === 'priorityChargeMove' && action.move && action.move.id === 'beakblast' && action.pokemon && battle.__rnbBBTurn !== battle.turn) {
        const p = action.pokemon; battle.__rnbBBTurn = battle.turn;
        const r = raB(action, ...a);
        if (p.status !== 'slp' && !(p.volatiles['truant'])) {
          const i = battle.queue.list.findIndex(q => q && ['move', 'switch', 'shift'].includes(q.choice));
          if (i >= 0) battle.queue.list.splice(i, 1); }
        return r; }
      return raB(action, ...a); }; }
  // R6 S252 (all30 dbl_300161/300183/300393/300600/300691..., exp130 Cmd_forcerandomswitch doubles: validMons (alive party mons, actives
  // included) <= minNeeded 2 -> fails): in doubles Roar / Whirlwind / Dragon Tail / Circle Throw and Red Card do nothing while the target side
  // has only 2 Pokemon left alive (Red Card is not used either). RNB_DRAG2_SHOWDOWN=1 = old.
  if (!process.env.RNB_DRAG2_SHOWDOWN) { const cs0 = battle.canSwitch.bind(battle);
    battle.canSwitch = function (side) { const r = cs0(side);
      if (r && battle.gameType === 'doubles' && battle.__rnbDragCtx && side.pokemon.filter(p => p.hp > 0 && !p.fainted).length <= 2) return 0;
      return r; };
    const fs0 = acts.forceSwitch; acts.forceSwitch = function (...a) { battle.__rnbDragCtx = true; try { return fs0.apply(this, a); } finally { battle.__rnbDragCtx = false; } };
    const rc = battle.dex.items.get('redcard');
    if (rc && rc.onAfterMoveSecondary && !rc.__rnbDrag2) { const f = rc.onAfterMoveSecondary; rc.__rnbDrag2 = true;
      rc.onAfterMoveSecondary = function (...a) { const B = this; B.__rnbDragCtx = true; try { return f.apply(this, a); } finally { B.__rnbDragCtx = false; } }; } }
  // R7 S262 (all30 rnd_300102, fix/scen/r7rc.json): MOVEEND_RED_CARD (26) drags the attacker out BEFORE MOVEEND_LIFEORB_SHELLBELL (28), which
  // then runs for gBattlerAttacker = the slot's NEW occupant with its own item: Life Orb hurts it maxHP/10 (Sheer Force does not stop it,
  // Magic Guard does), Shell Bell heals it dmg/8. Showdown drags after the move and skips both. RNB_RC_LO_SHOWDOWN=1 = old.
  { const rc2 = battle.dex.items.get('redcard');
    if (!process.env.RNB_RC_LO_SHOWDOWN && rc2 && rc2.onAfterMoveSecondary && !rc2.__rnbRCLO) { const f2 = rc2.onAfterMoveSecondary; rc2.__rnbRCLO = true;
      rc2.onAfterMoveSecondary = function (target, source, move, ...a) { const had = source && source.forceSwitchFlag;
        if (!process.env.RNB_EJECTBTN_DISG_SHOWDOWN && move && move.__rnbDisg && target && move.__rnbDisg.includes(rnbBid(target))) return;   // S289 (r7ejd: Disguise hit -> no Red Card)
        // R7 S268 (all30 rnd_300708, fix/scen/r7rc3.json): the Red Card is removed only AFTER the drag (BattleScript_RoarSuccessSwitch_Ret:
        // restoretarget; removeitem BS_TARGET); when the dragged-in mon eats an HP berry on entry the removal hits that mon instead and the
        // holder KEEPS its Red Card. Defer the removal to the dragIn wrapper below.
        let pend = false; const own = Object.prototype.hasOwnProperty.call(target, 'useItem'), uI = target.useItem;
        if (!process.env.RNB_RC_DEFER_SHOWDOWN) target.useItem = function (...x) { if (this.item === 'redcard' && !pend) { pend = true; return true; } return uI.apply(this, x); };
        let r; try { r = f2.call(this, target, source, move, ...a); } finally { if (own) target.useItem = uI; else delete target.useItem; }
        if (source && !had && source.forceSwitchFlag && move) source.__rnbRCDrag = {dmg: (move.__rnbHits && move.__rnbHits[rnbBid(target)]) || move.totalDamage || 0, holder: pend ? target : null};
        else if (pend) target.useItem(source);
        return r; }; }
    const di0 = acts.dragIn;
    acts.dragIn = function (side, pos, ...a) { const old = side.active[pos]; const info = old && old.__rnbRCDrag; if (old) old.__rnbRCDrag = undefined;
      const items0 = new Map(side.pokemon.map(p => [p, p.item]));
      const r = di0.call(this, side, pos, ...a); const np = side.active[pos];
      if (info && info.holder) { const h = info.holder, it0 = np && items0.get(np);
        const ate = r && np && np !== old && ((it0 && !np.item && battle.dex.items.get(it0).isBerry) || !np.hp || np.fainted);   // (rnd_302002: entrant KO'd by hazards)
        if (!ate && h.item === 'redcard') h.useItem(old && old !== np ? old : undefined); }
      if (r && info && np && np !== old && np.hp > 0 && !process.env.RNB_RC_LO_SHOWDOWN) {
        const it = np.getItem();
        if (it.id === 'lifeorb' && !np.hasAbility('magicguard')) battle.damage(Math.floor(np.baseMaxhp / 10), np, np, it);
        else if (it.id === 'shellbell' && info.dmg > 0 && np.hp < np.maxhp) battle.heal(Math.max(1, Math.floor(info.dmg / 8)), np, np, it); }
      return r; }; }
  // R6 S255 (sweep swm_420042/43/54/55, 430658/59, 440446/570/571): after Healing Wish / Lunar Dance the ROM sends the replacement IN AT ONCE
  // (mid-turn; a slower foe then hits the newcomer), Showdown leaves the slot empty until the end of the turn. RNB_HW_IMMEDIATE_SHOWDOWN=1 = old.
  if (!process.env.RNB_HW_IMMEDIATE_SHOWDOWN) { const fm0 = battle.faintMessages.bind(battle);
    battle.faintMessages = function (...a) { const r = fm0(...a);
      if (battle.midTurn) for (const sd of battle.sides) for (const p of sd.active) if (p && p.fainted && p.__rnbHW) { p.__rnbHW = false; if (battle.canSwitch(sd)) p.switchFlag = true; }
      return r; };
    const pfH = Pokemon.prototype.faint;
    if (!Pokemon.prototype.__rnbHWF) { Pokemon.prototype.__rnbHWF = true;
      Pokemon.prototype.faint = function (...a) { const B = this.battle; if (B && B.activeMove && ['healingwish', 'lunardance'].includes(B.activeMove.id) && B.activePokemon === this) this.__rnbHW = true; return pfH.apply(this, a); }; } }
  // R6 S257: gLastUsedMove model (set when the move's attack-string line is logged, i.e. the move got that far; committed for the whole battle)
  if (!process.env.RNB_FUSION_SHOWDOWN) { const am1 = battle.addMove.bind(battle);
    battle.addMove = function (...parts) { const r = am1(...parts); if (parts[0] === 'move' && parts[2]) { const id = toIDl(parts[2]); if (id) battle.__rnbLastUsedMoveNext = id; } return r; };
    const rmL = acts.runMove; acts.runMove = function (...a) { battle.__rnbLastUsedMoveNext = undefined; const r = rmL.apply(this, a);
      if (battle.__rnbLastUsedMoveNext) battle.__rnbLastUsedMove = battle.__rnbLastUsedMoveNext; return r; }; }
  // R6 S220 (all-moves smoke dbl_300009, fix/scen/r6mirror.json): ROM Mirror Move = gBattleStruct->lastTakenMove[user] (MOVEEND_MIRROR_MOVE:
  // the last mirror-flagged move that hit the user without NO_EFFECT, attacker != user, user not fainted; SwitchInClearSetData clears the
  // entering battler's record AND every opposing battler's lastTakenMove, and every lastTakenMoveFrom[*][entering]); fallback = a random entry of
  // lastTakenMoveFrom[user][*]; else it fails. Showdown copies the TARGET's last move. RNB_MIRROR_SHOWDOWN=1 = old.
  if (!process.env.RNB_MIRROR_SHOWDOWN) { const smhM = acts.spreadMoveHit;
    acts.spreadMoveHit = function (targets, pokemon, moveOrMoveName, hitEffect, isSecondary, isSelf) {
      const orig = (targets || []).slice(); const r = smhM.call(this, targets, pokemon, moveOrMoveName, hitEffect, isSecondary, isSelf);
      const mv = typeof moveOrMoveName === 'string' ? battle.dex.moves.get(moveOrMoveName) : moveOrMoveName;
      const src = mv && mv.sourceEffect && battle.dex.moves.get(mv.sourceEffect);
      if (r && !isSecondary && !isSelf && mv && mv.flags && mv.flags['mirror'] && !(src && src.exists && src.callsMove)) {
        const dmg = r[0] || [];
        orig.forEach((t, i) => { const d = dmg[i];
          if (!t || !t.side || t === pokemon || t.fainted || t.hp <= 0 || d === false || d === undefined || d === null || d === '') return;
          t.__rnbLTM = mv.id; (t.__rnbLTMFrom = t.__rnbLTMFrom || {})[rnbBid(pokemon)] = mv.id; }); }
      return r; };
    const rsM = acts.runSwitch; acts.runSwitch = function (pokemon, ...a) {
      if (pokemon && pokemon.side && pokemon.side.__rnbEjectPend && !process.env.RNB_EJECT_HAZARD_SHOWDOWN) {   // S221
        pokemon.side.__rnbEjectPend = false; pokemon.__rnbEjectIn = true;
        try { return rsMir.call(this, pokemon, ...a); } finally { pokemon.__rnbEjectIn = false; } }
      return rsMir.call(this, pokemon, ...a); };
    { const et = battle.endTurn; battle.endTurn = function (...a) { for (const sd of battle.sides) sd.__rnbEjectPend = false; return et.apply(this, a); }; }
    const rsMir = function (pokemon, ...a) {
      const grp = [pokemon]; for (const q of battle.queue.list) { if (q.choice !== 'runSwitch') break; grp.push(q.pokemon); }
      // R7 S288 (heldA rnd_500540): a FAINT replacement inherits the slot's lastTakenMove / lastTakenMoveFrom (Lapras' Mirror Move copied the
      // Dig that hit the fainted Stakataka); a hard switch-in still starts empty (S220). RNB_MIRROR_INHERIT_OFF=1 = old.
      // W8b: DROPPED by default (held-out heldB rnd_510530: Tauros, the faint replacement of Mienshao (KO'd by Hydro Pump), used Mirror Move ->
      // ROM: fails (no inherited record); with S288 the sim copied Hurricane. 1 held-out loss, 0 gains). RNB_MIRROR_INHERIT_ON=1 = the R7 S288 inheritance.
      for (const pk of grp) if (pk && pk.side) { const inh = process.env.RNB_MIRROR_INHERIT_ON && !process.env.RNB_MIRROR_INHERIT_OFF && pk.side.__rnbSlotLTM && pk.side.__rnbSlotLTM[pk.position];
        if (inh) { pk.__rnbLTM = inh.ltm; pk.__rnbLTMFrom = Object.assign({}, inh.from); pk.side.__rnbSlotLTM[pk.position] = null; } else { pk.__rnbLTM = null; pk.__rnbLTMFrom = {}; } const b = rnbBid(pk);
        for (const q of battle.getAllActive()) { if (q === pk) continue; if (q.side !== pk.side) q.__rnbLTM = null; if (q.__rnbLTMFrom) delete q.__rnbLTMFrom[b]; } }
      return rsM.call(this, pokemon, ...a); }; }
  const smh0 = acts.spreadMoveHit;
  acts.spreadMoveHit = function (targets, pokemon, moveOrMoveName, ...a) {
    { const mv = typeof moveOrMoveName === 'string' ? null : moveOrMoveName;   // S132: hits after a Wandering Spirit swap: holder hits itself
      if (mv && mv.__rnbWS !== undefined && !mv.__rnbWSIn) { const b = mv.__rnbWS, h = battle.sides[b & 1] && battle.sides[b & 1].active[b >> 1];
        if (h && h.hp && h !== pokemon) { if (!mv.__rnbWSShown) { mv.__rnbWSShown = true; battle.add('move', h, mv.name, h, '[still]'); }
          // R3 S132b (rd dbl_496): gBattlerAttacker = the holder for these hits (its damage roll is the holder's; harness roll side = activePokemon)
          const ap = battle.activePokemon; mv.__rnbWSIn = true; if (!process.env.RNB_WS_AP_OFF) battle.activePokemon = h;
          try { return smh0.call(this, [h], h, mv, ...a); } finally { mv.__rnbWSIn = false; battle.activePokemon = ap; } } } }
    // R6 S246 (e2e e4_glacia_v1/v6: Close Combat KO -> Soul-Heart's S162 extra +1 SpA went to the ATTACKER Calyrex): a move's self effect
    // (spreadMoveHit isSelf: Close Combat / Superpower drops, self boosts) does not change gBattlerTarget. RNB_TGT_SELF_ON=1 = old.
    { const tg = (targets || []).filter(t => t && t.side); if (tg.length && !(a[2] && !process.env.RNB_TGT_SELF_ON)) battle.__rnbTgt = Math.max(...tg.map(t => sbSlot(t))); }   // S95 gBattlerTarget = last target
    { const mv = typeof moveOrMoveName === 'string' ? null : moveOrMoveName; const tg = (targets || []).filter(t => t && t.side && t !== pokemon);   // R3 S151
      if (mv && tg.length > 1) mv.__rnbGemFirst = tg.reduce((m, t) => rnbBid(t) < rnbBid(m) ? t : m, tg[0]); }
    // S127: set before the hit (the KO faint hook then moves it to gBattlersCount-1, as tryfaintmon does after seteffectwithchance);
    // Kee/Maranga (DamagingHit) fire inside this call
    { const mv = typeof moveOrMoveName === 'string' ? null : moveOrMoveName;
      if (!process.env.RNB_SB_R2_OFF && !process.env.RNB_SB_CERT_OFF && mv && SB_CERT.includes(mv.id) && (targets || []).some(t => t && t.side && t !== pokemon && battle.dex.getImmunity(mv, t))) battle.__rnbSB = sbSlot(pokemon); }
    { const mv = typeof moveOrMoveName === 'string' ? null : moveOrMoveName;   // S161
      if (mv && mv.__rnbHitTargets) mv.__rnbHitTargets.push(...(targets || []).filter(t => t && t.side));
      if (mv && mv.__rnbFirstTgt && mv.self && mv.self.boosts && !(targets || []).includes(mv.__rnbFirstTgt)) mv.selfDropped = true; }
    const r = smh0.call(this, targets, pokemon, moveOrMoveName, ...a);
    const mv = typeof moveOrMoveName === 'string' ? null : moveOrMoveName;
    if (mv && mv.__rnbIceFace && mv.selfSwitch && pokemon.switchFlag === mv.id) pokemon.switchFlag = false;
    // Knock Off removal after the hit's DamagingHit effects (Rocky Helmet still fires first: rs rnd_1817) and even if the attacker fainted
    if (mv && mv.__rnbKnockPending) { const L = mv.__rnbKnockPending; mv.__rnbKnockPending = null;
      // R2 S94 (rs rnd_1973): MOVEEND_ITEM_EFFECTS_TARGET (Kee/Maranga) runs before MOVEEND_MOVE_EFFECTS2 (Knock Off): fire them first
      for (const t of L) { const it = t.getItem && t.getItem(); if (!process.env.RNB_KEE_SHOWDOWN && it && ['keeberry', 'marangaberry'].includes(it.id) && it.onAfterMoveSecondary && t.hp) {
        it.onAfterMoveSecondary.call(battle, t, pokemon, mv); (mv.__rnbKeeDone = mv.__rnbKeeDone || []).push(rnbBid(t)); } }
      for (const t of L) rnbKnock(battle, t, pokemon); }
    return r;
  };
  // R3 S148 (fresh7 rnd_70243: Sheer Force Feraligatr's Liquidation -> Musharna's Kee Berry fired, +1 Def): the ROM's MOVEEND_ITEM_EFFECTS_TARGET
  // (Kee/Maranga) is not gated by Sheer Force; Showdown skips the whole AfterMoveSecondary event for a Sheer Force move.
  const amse0 = acts.afterMoveSecondaryEvent;
  acts.afterMoveSecondaryEvent = function (targets, pokemon, move) {
    // R5 S209 (AUDIT_R5, fix/scen/r5moveend.json: Magician Hoopa stole the Eject Button / Red Card before they fired): CODE PATH R&B Cmd_moveend
    // 0x0805bc10 switch (37 cases, = exp130 MOVEEND_*): MOVEEND_MAGICIAN (24) runs before EJECT_BUTTON (25) / RED_CARD (26); Showdown runs
    // the targets' AfterMoveSecondary (Eject Button, Red Card) before the attacker's AfterMoveSecondarySelf (Magician)
    if (!process.env.RNB_MOVEEND_ORDER_OFF && pokemon && pokemon.hp && !pokemon.item && pokemon.hasAbility('magician') && !move.__rnbMagDone) {
      const ab = pokemon.getAbility(), ht = move.hitTargets; move.__rnbMagDone = true; if (!ht) move.hitTargets = targets.filter(t => t);   // hitTargets is set after the hit loop
      try { this.battle.singleEvent('AfterMoveSecondarySelf', ab, pokemon.abilityState, pokemon, targets[0], move); } finally { if (!ht) move.hitTargets = ht; }
      move.__rnbMagDone = 'early'; }
    const r = amse0.call(this, targets, pokemon, move);
    if (!process.env.RNB_KEE_SF_SHOWDOWN && !process.env.RNB_KEE_SHOWDOWN && move.hasSheerForce && pokemon.hasAbility('sheerforce')) {
      for (const t of targets) { const it = t && t.getItem && t.getItem();
        if (it && ['keeberry', 'marangaberry'].includes(it.id) && it.onAfterMoveSecondary) this.battle.singleEvent('AfterMoveSecondary', it, t.itemState, t, pokemon, move); } }
    // R5 S201 (fresh13 rnd_140582: Sheer Force Copperajah's Rock Slide still healed via Shell Bell): CODE PATH battle_util.c
    // ITEMEFFECT_LIFEORB_SHELLBELL HOLD_EFFECT_SHELL_BELL l.7465 has no TestSheerForceFlag gate (Life Orb's l.7489 does); Showdown skips the
    // whole AfterMoveSecondarySelf event under Sheer Force
    if (!process.env.RNB_SHELLBELL_SF_SHOWDOWN && move.hasSheerForce && pokemon.hasAbility('sheerforce') && pokemon.hasItem('shellbell') && pokemon.hp) {
      const it = pokemon.getItem(); this.battle.singleEvent('AfterMoveSecondarySelf', it, pokemon.itemState, pokemon, targets[0], move); }
    return r;
  };
  const hsi0 = acts.hitStepInvulnerabilityEvent;
  acts.hitStepInvulnerabilityEvent = function (targets, pokemon, move) { if (move.id === 'poltergeist' && !process.env.RNB_POLTER_SHOWDOWN) return targets.map(() => true);
    // R7 S263 (all30 rnd_300121, fix/scen/r7semi.json): BattleScript_EffectPsychUp has no accuracycheck -> Psych Up copies a Flying / Digging /
    // Diving target's stages; Cmd_trymemento fails (ButItFailed, the user does NOT faint) against a semi-invulnerable target. RNB_SEMI_SHOWDOWN=1 = old.
    if (!process.env.RNB_SEMI_SHOWDOWN && (move.id === 'psychup' || move.id === 'mirrormove')) return targets.map(() => true);   // (Mirror Move: no accuracycheck either, heldA rnd_500540)
    const r = hsi0.call(this, targets, pokemon, move);
    return r; };
  // (S263 Memento half: data.Moves.memento onTryMove)
  const hml0 = acts.hitStepMoveHitLoop;
  acts.hitStepMoveHitLoop = function (targets, pokemon, move) {
    if (Array.isArray(move.multihit) && move.multihit[0] === 2 && move.multihit[1] === 5 && pokemon.ability === 'skilllink') move.multihit = 5;
    // R7 S261 (all30 rnd_300035, fix/scen/r7copy.json, r7call.json, r7call2.json): a multi-hit move called by Copycat / Metronome / Mirror Move
    // hits exactly ONCE in the ROM (2-5 hit and fixed-count moves, any forced hit count); Sleep Talk's called move multi-hits normally.
    // Triple Kick / Triple Axel called this way: one hit at 4x base power (r7call2: 74 dmg vs 20 for the 10-BP first hit). Scale Shot (own
    // effect EFFECT_SCALE_SHOT) multi-hits normally.
    if (!process.env.RNB_CALLED_MULTIHIT_SHOWDOWN && move.multihit && move.id !== 'scaleshot' && ['copycat', 'metronome', 'mirrormove', 'assist'].includes(move.sourceEffect)) {
      move.multihit = undefined; if (move.multiaccuracy) { move.multiaccuracy = false; if (['triplekick', 'tripleaxel'].includes(move.id)) { move.basePower *= 4; move.basePowerCallback = undefined; } } }
    const r = hml0.call(this, targets, pokemon, move);
    // R3 S154 (fresh8 rnd_80444: Wood Hammer into Disguise -> Rillaboom took 8 recoil = Mimikyu's Life Orb 25 / 3): MOVEEND_SUM_DAMAGE adds the
    // STALE gHpDealt (Disguise branch of Cmd_datahpupdate doesn't write it) to savedDmg; MOVEEND_RECOIL = max(1, savedDmg/3|4|2) when savedDmg != 0
    { const sv = process.env.RNB_HPDEALT_SUM_OFF ? this.battle.__rnbHpDealt : move.__rnbSavedDmg;   // S183: savedDmg (stale value summed at SUM_DAMAGE)
    if (!process.env.RNB_DISG_RECOIL_SHOWDOWN && move.recoil && !move.totalDamage && move.__rnbDisg && move.__rnbDisg.length && sv > 0 && pokemon.hp)
      this.battle.damage(this.calcRecoilDamage(sv, move, pokemon), pokemon, pokemon, 'recoil'); }
    return r;
  };
  // R3 S175 (dev11 rnd_110165: Spirit Shackle into a Normal-type Stoutland (immune) -> its next-turn switch was REFUSED in the ROM): like M011
  // (Protect), the trap lands even when the target is type-immune
  const hti0 = acts.hitStepTypeImmunity;
  if (hti0) acts.hitStepTypeImmunity = function (targets, pokemon, move) {
    const r = hti0.call(this, targets, pokemon, move);
    if (!process.env.RNB_TRAP_IMMUNE_SHOWDOWN && ['anchorshot', 'spiritshackle'].includes(move.id)) targets.forEach((t, i) => { if (!r[i] && t && t.hp && t !== pokemon) t.addVolatile('trapped', pokemon, move, 'trapper'); });
    return r;
  };
  // R6 S225 (dev20 rnd_201178, fix/scen/r6absrec.json): Flash Fire's absorb script (BattleScript_FlashFireBoost, boost or no boost) goes to
  // MoveEnd WITHOUT setting DOESNT_AFFECT_FOE, so MOVEEND_SUM_DAMAGE adds the stale gHpDealt to savedDmg and MOVEEND_RECOIL hits the attacker
  // for max(1, savedDmg/3) (Flare Blitz into a boosted Flash Fire after a 40-HP Wrap tick: 13 recoil). ROM-checked: Lightning Rod / Sap Sipper /
  // Volt Absorb absorbs give no recoil.
  // RNB_ABSORB_RECOIL_SHOWDOWN=1 = old.
  const ABS_REC = {flashfire: 'Fire'};   // r6absrec: Lightning Rod / Sap Sipper (MoveStatDrain) -> no recoil in the ROM
  { const thR = acts.hitStepTryHitEvent;
    acts.hitStepTryHitEvent = function (targets, pokemon, move) {
      const r = thR.call(this, targets, pokemon, move);
      // R6 S253 (all30 dbl_300183, fix/scen/r6xabsorb.json): an Explosion / Self-Destruct / Misty Explosion target that ABSORBS the move
      // (Volt/Water Absorb, Lightning Rod, Motor Drive, Storm Drain, Sap Sipper, Flash Fire, Dry Skin) runs a script that jumps to MoveEnd,
      // leaving BattleScript_ExplosionLoop: the targets after it (higher battler id) are not hit. RNB_XABSORB_SHOWDOWN=1 = old.
      if (!process.env.RNB_XABSORB_SHOWDOWN && ['explosion', 'selfdestruct', 'mistyexplosion'].includes(move.id) && targets.length > 1 && !pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) {
        const ab = targets.map((t, i) => t && t !== pokemon && !r[i] && ABS_T[t.getAbility().id] === move.type && this.dex.getImmunity(move.type, t) ? rnbBid(t) : 99);
        const cut = Math.min(...ab);
        if (cut < 99) targets.forEach((t, i) => { if (t && rnbBid(t) > cut) r[i] = false; }); }
      if (!process.env.RNB_ABSORB_RECOIL_SHOWDOWN && move.recoil && targets.length === 1 && !r[0] && pokemon.hp > 0) {
        const t = targets[0], sv = this.battle.__rnbHpDealt || 0;
        if (t && t !== pokemon && ABS_REC[t.getAbility().id] === move.type && sv > 0 && !pokemon.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) {
          const den = move.recoil[1] / move.recoil[0]; const dmg = Math.max(1, Math.floor(sv / Math.round(den)));
          if (!pokemon.hasAbility('rockhead')) this.battle.damage(dmg, pokemon, pokemon, 'recoil');
          const sec = (move.secondaries || []).find(x => x.status); const self = this.battle;
          const secondaries = function () { return self.random(100) < sec.chance; };   // BattleScript_MoveEffectRecoilWithStatus (harness class 'secondary')
          if (t.hp && sec && secondaries()) t.trySetStatus(sec.status, pokemon, move); } }
      return r; }; }
  const thv = acts.hitStepTryHitEvent;
  acts.hitStepTryHitEvent = function (targets, pokemon, move) {
    const r = thv.call(this, targets, pokemon, move);
    if (['anchorshot', 'spiritshackle', 'steelroller'].includes(move.id)) targets.forEach((t, i) => {
      if (r[i] || !t || !['protect', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'detect'].some(v => t.volatiles[v])) return;
      if (move.id === 'steelroller') this.battle.field.clearTerrain(); else t.addVolatile('trapped', pokemon, move, 'trapper');
    });
    return r;
  };
  const add00 = battle.add;
  battle.add = function (...parts) { if (parts[0] === 'cant' && parts[1] && parts[1].side) parts[1].__rnbCantTurn = this.turn;
    // BUG-873: a switch of a mon under Illusion logs the disguise's name; say who it really is
    if ((parts[0] === 'switch' || parts[0] === 'drag') && parts[1] && parts[1].illusion && parts[1].species && !parts.some(x => String(x).startsWith('[Illusion'))) parts.push('[Illusion: really ' + parts[1].species.name + '; the name above is only the disguise]');
    return add00.apply(this, parts); };
  // ROM-DIFF C05 (2026-10-18, w4 D007_resist_*): R&B CalcFinalDmg 0x08051b5c applies the combined type effectiveness ONCE with ApplyModifier
  // (UQ4.12, (mod*dmg+0x7FF)>>12 = Showdown modify()); Showdown halves (floor) once per resist step, so a 0.25x hit with dmg%4==3 was 1 HP
  // low (Flamethrower -> Kingdra 12 vs 11). Same pipeline otherwise (docs/rom_re/static_damage.md 'Damage pipeline'). Copy of
  // battle-actions.js modifyDamage (gen8: no Tera/Z) with only the type step changed. RNB_TYPEMOD_SHOWDOWN=1 = old.
  if (!process.env.RNB_TYPEMOD_SHOWDOWN) acts.modifyDamage = function (baseDamage, pokemon, target, move, suppressMessages = false) {
    const B = this.battle, tr = B.trunc;
    if (!move.type) move.type = '???';
    const type = move.type;
    baseDamage += 2;
    if (B.gameType === 'doubles' && !process.env.RNB_SPREAD_OLD) { if (romSpreadCount(B, pokemon, target, move) >= 2) baseDamage = B.modify(baseDamage, 0.75); }
    else if (move.spreadHit) baseDamage = B.modify(baseDamage, B.gameType === 'freeforall' ? 0.5 : 0.75);
    // Parental Bond 2nd hit 0.25 (CalcFinalDmg; was skipped in doubles by the spread branch: fresh dbl_20290)
    if (move.multihitType === 'parentalbond' && move.hit > 1) baseDamage = B.modify(baseDamage, 0.25);
    baseDamage = B.priorityEvent('WeatherModifyDamage', pokemon, target, move, baseDamage);
    const isCrit = target.getMoveHitData(move).crit;
    if (isCrit) baseDamage = tr(baseDamage * (move.critModifier || 1.5));
    baseDamage = B.randomizer(baseDamage);
    if (type !== '???') {
      let stab = 1;
      if (move.forceSTAB || pokemon.hasType(type) || pokemon.getTypes(false, true).includes(type)) stab = 1.5;
      stab = B.runEvent('ModifySTAB', pokemon, target, move, stab);
      baseDamage = B.modify(baseDamage, stab);
    }
    let typeMod = target.runEffectiveness(move);
    typeMod = B.clampIntRange(typeMod, -6, 6);
    target.getMoveHitData(move).typeMod = typeMod;
    if (typeMod > 0) {
      if (!suppressMessages) B.add('-supereffective', target);
      for (let i = 0; i < typeMod; i++) baseDamage *= 2;
    }
    if (typeMod < 0) {
      if (!suppressMessages) B.add('-resisted', target);
      baseDamage = B.modify(baseDamage, [4096 >> -typeMod, 4096]);   // ROM: one ApplyModifier with the UQ4.12 product (0x800 / 0x400 / ...)
    }
    if (isCrit && !suppressMessages) B.add('-crit', target);
    if (pokemon.status === 'brn' && move.category === 'Physical' && !pokemon.hasAbility('guts') && move.id !== 'facade') baseDamage = B.modify(baseDamage, 0.5);
    baseDamage = B.runEvent('ModifyDamage', pokemon, target, move, baseDamage);
    if (!baseDamage) return 1;
    return tr(baseDamage, 16);
  };
}

// ROM-DIFF C08 (2026-10-18, w4 tox_*_immune + fix/scen/tox2-5): the R&B AI's GetPoisonDamage 0x08161090 (via GetBattlerSecondaryDamage
// 0x0816128c) ADVANCES THE REAL TOXIC COUNTER (status1 += 0x100, capped at 15) every time AI scoring evaluates it (expansion 1.3 bug).
// So a badly poisoned AI mon whose moveset reaches those branches takes 1/16, 3/16, 5/16... (docs/bug_list.md 'Toxic 1/16-3/16-5/16').
// Call once per AI decision (turn start, after the end-of-turn ticks), per AI active mon. Modelled call sites (ROM, per foe target,
// usable moves only = CheckMoveLimitations):
//  CheckBadMove ENDURE 0x08158b84: atk.hp != 1 -> GetBSD(atk)
//  CheckBadMove PROTECT 0x08158bb4 (Protect/Detect/Defend Order/King's/Spiky/Baneful/Obstruct): not Wide/Quick Guard/Crafty Shield,
//    !IsBattlerIncapacitated(def) 0x08161740 (asleep, frozen without a defrost move, recharging, Truant loafing) -> GetBSD(atk)
//  CheckViability ATTRACT 0x0815cadc (singles): BattlerWillFaintFromSecondaryDamage(def) -> GetBSD(def) (YOUR counter)
// GetBSD returns before the poison step for Magic Guard; GetPoisonDamage for Poison Heal. NOT modelled (need the AI's kill checks):
// ShouldPivot (U-turn family), ShouldTrap, ShouldUseWishAromatherapy sites. RNB_TOXPROBE_OFF=1 disables.
function romAiProbe(battle, ai) {
  if (process.env.RNB_TOXPROBE_OFF || !ai || !ai.isActive || ai.fainted || ai.hp <= 0) return;
  const doubles = battle.gameType === 'doubles';
  const foes = ai.side.foe.active.filter(p => p && !p.fainted && p.hp > 0);
  const usable = ai.moveSlots.filter(ms => ms.pp > 0 && !ms.disabled);
  const incap = d => d.status === 'slp' || (d.status === 'frz' && !d.moveSlots.some(ms => battle.dex.moves.get(ms.id).flags.defrost)) ||
    !!d.volatiles.mustrecharge || (d.hasAbility('truant') && !!d.volatiles.truant);
  const bump = (p, n) => {
    if (!n || p.status !== 'tox' || !p.statusState || p.hasAbility('magicguard') || p.hasAbility('poisonheal')) return;
    p.statusState.stage = Math.min(15, (p.statusState.stage || 0) + n);
  };
  let nAi = 0;
  for (const def of foes) for (const ms of usable) {
    const rm = D.ROM_MOVES[ms.id], eff = rm && rm.effect;
    if (eff === 'ENDURE') { if (ai.hp !== 1) nAi++; }
    else if (eff === 'PROTECT') { if (!['wideguard', 'quickguard', 'craftyshield'].includes(ms.id) && !incap(def)) nAi++; }
    else if (eff === 'ATTRACT' && !doubles) bump(def, 1);
  }
  bump(ai, nAi);
}

// Things R&B changes that this layer does NOT implement yet. A run involving these warns.
const UNSUPPORTED = {
  moves: {},   // Dark Void any user implemented 2026-10-18; Defend Order = +4 Protect: implemented from the ROM table (2026-10-10)
  abilities: {   // Gale Wings / Corrosion moved into apply() 2026-10-18; Disguise no-chip implemented 2026-10-17; Moody acc/eva implemented 2026-10-12; Magma Armor crit block implemented 2026-10-10
  },
  items: {},   // Soul Dew implemented 2026-10-18 (ROM 1.5x special BP / SpD)
};

function unsupportedIn(sets) {
  const out = [];
  for (const s of sets) {
    const ab = D.toID(s.ability || ''), it = D.toID(s.item || '');
    if (UNSUPPORTED.abilities[ab] !== undefined) out.push(`${s.species}: ability ${s.ability} (${UNSUPPORTED.abilities[ab]})`);
    if (UNSUPPORTED.items[it] !== undefined) out.push(`${s.species}: item ${s.item} (${UNSUPPORTED.items[it]})`);
    for (const m of s.moves) { const id = D.toID(m); if (UNSUPPORTED.moves[id] !== undefined) out.push(`${s.species}: move ${m} (${UNSUPPORTED.moves[id] || 'R&B change'})`); }
  }
  return out;
}

// R&B PP: no PP Ups anywhere, except that the FIRST move in the trainer doc is PP-maxed (x1.6) for AI mons.
// Showdown gives every move full PP Ups by default (maxpp = pp*8/5); this resets both sides after setPlayer.
// (Found at Chelle 2026-09-28: Delcatty's Fake Out has 5 PP in R&B, so an Encore lock on it ends at 0 PP; the sim had 8.)
function fixPP(battle, tname) {
  const doc = tname ? D.docEntryFor(tname) : null;
  for (const side of [battle.p1, battle.p2]) side.pokemon.forEach((pk, i) => {
    let first = null;
    if (side === battle.p2 && doc) { const dm = doc.mons.find(m => D.toID(m.species) === D.toID(pk.species.name)) || doc.mons[i]; if (dm) first = D.toID(dm.moves[0]); }
    for (const ms of pk.moveSlots.concat(pk.baseMoveSlots || [])) {
      const base = battle.dex.moves.get(ms.id).pp;
      const max = (first && ms.id === first) ? Math.floor(base * 8 / 5) : base;
      ms.pp = Math.min(ms.pp, max); ms.maxpp = max;
    }
  });
}

// Location field (Trainer Battles.txt header, e.g. "Route 119 (West), permanent Rain and Electric Terrain"): set at battle start,
// permanent (duration 0). Only when nothing is set yet, so a lead's weather/terrain ability still wins. Added 2026-10-05: the sim ignored R119's rain.
// Mt. Pyre peak (Mechanic Changes.txt line 51): permanent Tailwind on the AI side for the summit trainers (Grunts #3, #4, #5&6, Archie).
// Added 2026-10-08 (pyre_grunt56 agent): the doc location is just "Mt. Pyre", so key on the trainer name. duration 0 = never expires.
const SUMMIT_TAILWIND = /Aqua Grunt Mt Pyre #[345]|GruntMtPyre6|Archie Mt Pyre/i;
function summitTailwind(battle, tname) {
  if (!tname || !SUMMIT_TAILWIND.test(tname) || battle.p2.sideConditions.tailwind) return;
  const src = battle.p2.active[0] || battle.p2.pokemon[0];   // actives may not be placed yet at setup
  battle.p2.sideConditions.tailwind = battle.initEffectState({id: 'tailwind', target: battle.p2, source: src, sourceSlot: src.getSlot ? src.getSlot() : 'p2a', duration: 0});
  battle.add('-sidestart', battle.p2, 'move: Tailwind', '[from] location');
}
// Magma Hideout hell room (Mechanic Changes.txt line 52; SmallAnt observations, docs/briefs/magma_split_brief.md): permanent Magma Storm on
// the PLAYER's side. Every turn end our active mon(s) lose floor(maxHP/8) (Residual order 13 = Showdown's partial-trap slot: after poison 9
// and burn 10, after Leftovers 5; a Sitrus/berry fires on the Update after each hit), and they are trapped unless Ghost (tryTrap immunity),
// Shed Shell (its TrapPokemon handler runs later at priority -10), a pivot move (selfSwitch ignores trapping), Emergency Exit, or fainting.
// AI side unaffected. On automatically for D.HELL_ROOM trainers; env RNB_MAGMASTORM=1 forces it on, =0 off (steppers: --magmastorm / --no-magmastorm).
// RNB_MAGMASTORM_TOXBUG=1 (UNVERIFIED, SmallAnt #15): an AI mon that is badly poisoned gets its toxic counter advanced one extra stage per turn.
function magmaStormOn(tname) {
  const e = process.env.RNB_MAGMASTORM;
  if (e === '1') return true;
  if (e === '0') return false;
  return !!(tname && D.HELL_ROOM.test(tname));
}
function magmaStorm(battle, tname) {
  if (!magmaStormOn(tname) || battle.rnbMagmaStorm) return;
  battle.rnbMagmaStorm = true;
  battle.p1.sideConditions.hellroommagmastorm = battle.initEffectState({id: 'hellroommagmastorm', target: battle.p1, duration: 0});   // plain state, like the summit Tailwind: it travels with the checker's snapshots
  if (process.env.RNB_MAGMASTORM_TOXBUG === '1') battle.onEvent('Residual', battle.format, {order: 13, subOrder: 1}, function (pokemon) {
    if (pokemon && pokemon.side === this.p2 && pokemon.isActive && pokemon.status === 'tox' && pokemon.statusState && pokemon.statusState.stage < 15) pokemon.statusState.stage++;
  });
  battle.add('-sidestart', battle.p1, 'Magma Storm (hell room: 1/8 per turn, trapped)', '[from] location');
  // battle already started (turn-1 request built before this handler existed): re-run the trap check for our leads and rebuild the request
  if (battle.requestState === 'move') { for (const p of battle.p1.active) if (p && !p.fainted) { p.trapped = p.maybeTrapped = false; battle.runEvent('TrapPokemon', p); } battle.makeRequest('move'); }
}
// Forced-branch play-tests (2026-10-12, space_g1 v3): RNB_FORCE_MISS="2,5" makes OUR (p1) move miss on those battle turns
// (accuracy forced to 0 for that turn; never-miss moves (accuracy true) are unaffected). Unset = unchanged behaviour.
function forcedMiss(battle) {
  for (const v of ['RNB_FORCE_MISS', 'RNB_FORCE_AI_MISS']) if (process.env[v]) throw new Error(v + ' never fires (hitStepAccuracy drops ModifyAccuracy, BUG-220): use RNB_FORCE="miss:<Mon>:<turn>"');
  const turns = (process.env.RNB_FORCE_MISS || '').split(',').map(x => +x.trim()).filter(Boolean);
  if (!turns.length || battle.rnbForcedMiss) return;
  battle.rnbForcedMiss = true;
  battle.onEvent('ModifyAccuracy', battle.format, -100, function (accuracy, target, source, move) {
    if (source && source.side === this.p1 && typeof accuracy === 'number' && turns.includes(this.turn)) {
      this.add('-message', '[forced miss on turn ' + this.turn + ' (RNB_FORCE_MISS)]'); return 0; }
    return accuracy;
  });
}
// Forced-branch play-tests (2026-10-13, sea_g2 attempt 5): RNB_FORCE_AI_MISS="4" makes the AI's (p2) move miss on those battle turns
// (never-miss moves unaffected); RNB_FORCE_AI_CRIT="9,12" makes the AI's damaging move crit on those turns. Unset = unchanged.
// 2026-10-13 (r131_herman): RNB_FORCE_CRIT="7" makes OUR (p1) damaging move crit on those turns. Unset = unchanged.
function forcedAI(battle) {
  const tl = v => (process.env[v] || '').split(',').map(x => +x.trim()).filter(Boolean);
  const miss = tl('RNB_FORCE_AI_MISS'), crit = tl('RNB_FORCE_AI_CRIT'), ourCrit = tl('RNB_FORCE_CRIT');
  if ((!miss.length && !crit.length && !ourCrit.length) || battle.rnbForcedAI) return;
  battle.rnbForcedAI = true;
  if (miss.length) battle.onEvent('ModifyAccuracy', battle.format, -101, function (accuracy, target, source, move) {
    if (source && source.side === this.p2 && typeof accuracy === 'number' && miss.includes(this.turn)) {
      this.add('-message', '[forced AI miss on turn ' + this.turn + ' (RNB_FORCE_AI_MISS)]'); return 0; }
    return accuracy;
  });
  if (crit.length || ourCrit.length) battle.onEvent('ModifyCritRatio', battle.format, -101, function (critRatio, source, target, move) {
    if (source && source.side === this.p1 && ourCrit.includes(this.turn)) { if (!this.__wcRecompute) this.add('-message', '[forced crit on turn ' + this.turn + ' (RNB_FORCE_CRIT)]'); return 4; }
    if (source && source.side === this.p2 && crit.includes(this.turn)) { if (!this.__wcRecompute) this.add('-message', '[forced AI crit on turn ' + this.turn + ' (RNB_FORCE_AI_CRIT)]'); return 4; }
    return critRatio;
  });
}
// BUG-219 (2026-11-13): RNB_FORCE="miss:Medicham:3,crit:Flygon:5" -- side-agnostic: forces that mon's move to MISS (never-miss moves unaffected)
// or CRIT (damaging move) on that battle turn. Mon = species name or base species (id compare). Each forced event logs a [forced ... (RNB_FORCE)] line.
function forcedEvents(battle) {
  // BUG-320: optional 4th field = move name: miss|crit:Species:turn[:Move] fires only when that mon uses that move on that turn; an entry
  // whose turn passes (or the battle ends) without firing prints "FORCE NOT REACHED". Old 3-field form unchanged (any move that turn).
  const ev = (process.env.RNB_FORCE || "").split(",").map(x => x.trim()).filter(Boolean).map(x => { const q = x.split(":"); q.orig = x; return q; }).map(p => { const orig = p.orig; { const um = p.length === 2 && (p[1] || '').match(/^([^@#]+)@([^#]+)#([0-9]+)$/); if (um) p = [p[0], um[1], 'M' + um[3], um[2]]; }   // planner-cost audit 2026-11-15: Species@Move#n = the n-th USE of that move
      if (/^[^#]+#[0-9]+$/.test(p[1] || '') && (p.length === 2 || (p.length === 3 && p[2].trim()))) { p = [p[0], p[1].split('#')[0], 'N' + p[1].split('#')[1], p[2]].filter(x => x !== undefined); }   // BUG-431: Mon#n = the n-th move that mon makes
      if ((p.length !== 3 && p.length !== 4) || !/^(miss|hit|crit|flinch|par|fullpar|brn|frz|psn|tox|slp|confusion|drop|boost)$/i.test(p[0]) || !/^(N|M)?[0-9]+$/.test(p[2]) || (p.length === 4 && !p[3].trim())) throw new Error('bad RNB_FORCE entry "' + orig + '": use miss|hit|crit|flinch|par|fullpar|brn|frz|psn|tox|slp|confusion|drop|boost:Species:turn[:Move] or :Species#n[:Move] (n-th move that mon makes) or :Species@Move#n (n-th use of that move), e.g. crit:Krookodile@High Horsepower#1, miss:Medicham:3, miss:Weezing:12:Will-O-Wisp, flinch:Lucario:5:Iron Head or crit:Krookodile#6 (BUG-307/BUG-320/BUG-389/BUG-431)'); return p; }).map(([k, m, t, mv]) => { const isN = /^[NM]/.test(t), byMove = /^M/.test(t); return {k: k.toLowerCase(), m: D.toID(m), t: isN ? Infinity : +t, n: isN ? +t.slice(1) : 0, byMove, cnt: 0, mv: mv ? D.toID(mv) : null, raw: byMove ? k + ':' + m + '@' + mv + '#' + t.slice(1) : isN ? [k, m + '#' + t.slice(1), mv].filter(x => x !== undefined).join(':') : [k, m, t, mv].filter(x => x !== undefined).join(':'), fired: false, noted: false}; });
  if (!ev.length || battle.rnbForcedEv) return;
  battle.rnbForcedEv = true; global.__rnbForceReg = {ev, battle};   // BUG-601: forcesummary.js prints a NOT APPLIED line for entries that never fired
  const hit = (k, p, turn, move) => { if (!p) return false; const e = ev.find(e => e.k === k && e.t === turn && (e.m === D.toID(p.name) || e.m === D.toID(p.species.name) || e.m === D.toID(p.species.baseSpecies || p.species.name)) && (!e.mv || (move && D.toID(move.name || move.id) === e.mv))); if (e) e.fired = true; return !!e; };
  battle.__rnbForceMiss = (p, move) => hit("miss", p, battle.turn, move);
  battle.__rnbForceHit = (p, move) => hit("hit", p, battle.turn, move);   // BUG-752: hit:Mon:turn[:Move] / Mon@Move#n forces the accuracy roll to land (inverse of miss)
  const whatHappened = e => {   // read the turn's log: which moves that mon used and how each ended
    const log = battle.log || [], tl = log.map((l, i) => [l, i]).filter(([l]) => /^[|]turn[|]/.test(l));
    const from = (tl.find(([l]) => l === '|turn|' + e.t) || [null, -1])[1];
    if (from < 0 && e.t !== 1) return null;
    const next = tl.find(([l, i]) => i > from && l !== '|turn|' + e.t), seg = log.slice(Math.max(from, 0), next ? next[1] : log.length);
    const mine = []; seg.forEach((l, i) => { const m = l.match(/^[|]move[|]p[12][ab]: ([^|]+)[|]([^|]+)[|]/); if (m && D.toID(m[1]) === e.m) mine.push({move: m[2], i}); });
    mine.forEach((x, k) => { const body = seg.slice(x.i + 1, k + 1 < mine.length ? mine[k + 1].i : seg.length).join('\n');
      x.out = /[|]-miss[|]/.test(body) || /[|]move[|][^\n]*\[miss\]/.test(seg[x.i]) ? 'MISSED' : /[|]-activate[|][^\n]*(Protect|Detect|Endure|King|Spiky|Baneful|Obstruct|Silk|Burning)|[|]-block[|]|move: Protect/i.test(body) ? 'was BLOCKED (Protect or a blocking ability)' : /[|]-immune[|]/.test(body) ? 'had NO EFFECT (immunity)' : /[|]-fail[|]/.test(body) ? 'FAILED' : /[|]-damage[|]/.test(body) ? 'hit' : 'did no damage'; });
    return mine;
  };
  const why = e => {
    const mine = whatHappened(e);
    if (!mine) return null;
    if (!mine.length) return 'no move by that mon on turn ' + e.t + ' (it did not move: asleep / flinched / paralysed / fainted / switched out)';
    const pick = e.mv ? mine.find(x => D.toID(x.move) === e.mv) : mine[0];
    if (!pick) return 'that mon used ' + mine.map(x => x.move).join(' + ') + ' on turn ' + e.t + ', not ' + (e.raw.split(':').slice(e.n ? 2 : 3).join(':') || e.mv);
    if (e.k === 'fullpar') return pick.move + ' ' + pick.out + ' on turn ' + e.t + ', but ' + e.raw.split(':')[1].split('#')[0] + ' was not paralysed when it moved (fullpar needs the mon already paralysed: par: it on an earlier turn or earlier this turn; BUG-961)';
    return pick.move + ' ' + pick.out + ' on turn ' + e.t + (e.k === 'crit' ? (pick.out === 'hit' ? ' (a status move or a hit that cannot crit)' : ': a forced crit needs a hit that lands') : ': the forced ' + e.k + ' needs the move to land');
  };
  const notReached = upTo => {  for (const e of ev) if (!e.fired && !e.noted && e.t <= upTo) { e.noted = true; { const w = why(e); if (w && !e.nm && !e.nsec) { battle.add('-message', '[forced: FORCE NOT REACHED: ' + e.raw + ' (RNB_FORCE): ' + w + ']'); continue; } } if (e.np) { battle.add('-message', '[forced: FORCE NOT APPLICABLE: ' + e.raw + ' (RNB_FORCE): ' + e.np + ' was not paralysed when it tried to move (turn ' + e.t + ')]'); continue; } if (e.nsec && !e.hint && e.nsecSide === 'p1') { battle.add('-message', '[forced: FORCE NOT REACHED: ' + e.raw + ' (RNB_FORCE): no foe hit with a ' + e.k + ' secondary landed on ' + e.raw.split(':')[1] + ' on turn ' + e.t + (e.vseen ? ' (the foe move that targeted it, ' + e.vseen + ', has no such secondary)' : '') + '; its own ' + e.nsec + ' has no ' + e.k + ' secondary (a status force names the VICTIM, or the attacker with :Move)' + (e.kindHint ? '; ' + e.kindHint : '') + ']'); continue; } if (e.nsec) { battle.add('-message', '[forced: FORCE NOT APPLICABLE: ' + e.raw + ' (RNB_FORCE): ' + e.nsec + ' has no ' + e.k + ' secondary effect' + (e.hint || e.kindHint ? ' (' + (e.hint || e.kindHint) + ')' : '') + ' (turn ' + e.t + ')]'); continue; } if (e.nm) { battle.add('-message', '[forced: FORCE NOT APPLICABLE: ' + e.raw + ' (RNB_FORCE): ' + e.nm + ' never misses (turn ' + e.t + ')]'); continue; } battle.add('-message', '[forced: FORCE NOT REACHED: ' + e.raw + ' (RNB_FORCE): ' + (e.mv ? e.mv + ' was not used by that mon' : 'no move by that mon') + ' on turn ' + e.t + ']'); } };
  const nt = battle.endTurn; battle.endTurn = function () { notReached(this.turn); return nt.apply(this, arguments); };
  const win = battle.win; battle.win = function () { notReached(this.turn); for (const e of ev) if (e.n && !e.pinned && !e.noted) { e.noted = true; battle.add('-message', '[forced: FORCE NOT REACHED: ' + e.raw + ' (RNB_FORCE): ' + (e.byMove ? 'that mon used that move only ' + e.cnt + (e.k === 'miss' || e.k === 'hit' ? ' time(s)' : ' connecting time(s) (k counts uses that hit the target; misses / blocked / immune uses do not count)') + ' in the battle' + ((() => { try { const mi = D.dex.moves.get(e.mv); return mi && mi.flags && mi.flags.charge ? ' (BUG-698: ' + mi.name + ' is a two-turn move: the charge turn is NOT a use, only the release turn counts, so charge+release = #1; for the release turn use #1 again or the battle turn number)' : ''; } catch (x) { return ''; } })()) : 'that mon made only ' + e.cnt + ' move(s) in the battle') + ', not ' + e.n + ']'); } return win.apply(this, arguments); };
  // BUG-431: crit|miss|...:Mon#n -- count the moves that mon actually starts (after sleep / flinch / paralysis cancel them); the n-th one pins the entry to that turn
  // BUG-570: Species@Move#k for crit / secondary kinds counts only CONNECTING uses: a use that MISSES / fails / is blocked / is immune is rolled back
  // (cnt-- and unpinned) by the battle.add hook below, so the k-th use that lands is the one forced. miss: counts every attempt (unchanged).
  let tent = [];
  const add0 = battle.add;
  battle.add = function (...a) {
    if (a[0] === '-status' && a[2] === 'frz' && this.__rnbFrzArmed && a[1] && typeof a[1] === 'object') { a[1].__rnbHoldFrz = true; this.__rnbFrzArmed = false; }   // BUG-778
    if (tent.length) {
      const k = a[0], blocked = k === '-activate' && /Protect|Detect|Spiky|Baneful|Obstruct|Silk|Burning|King/i.test(String(a[2] || ''));
      if (k === '-miss' || k === '-fail' || k === '-immune' || k === '-block' || blocked) {
        const why = k === '-miss' ? 'MISSED' : k === '-immune' ? 'had NO EFFECT' : blocked || k === '-block' ? 'was BLOCKED' : 'FAILED';
        const rb = tent; tent = [];
        for (const e of rb) { e.cnt--; e.pinned = false; e.t = Infinity; if (e.fired) { e.fired = false; add0.call(this, '-message', '[forced: ' + e.raw + ' retracted: ' + e.mv + ' ' + why + ' on turn ' + this.turn + ', so that use does not count (BUG-570: k counts connecting uses)]'); } }
      }
    }
    return add0.apply(this, a);
  };
  // BUG-855: the counting body is a function so a move CALLED by another (Sleep Talk / Metronome / Copycat / Assist / Mirror Move / Nature Power...) counts as a use of the called move
  const countUse = function (pokemon, move, called) {
    tent = [];
    // BUG-638: the CHARGE turn of a two-turn move (Bounce / Fly / Dig / Dive / Solar Beam...) is not a use: only the turn the attack executes counts
    // (Power Herb and Solar Beam in sun skip the charge, so that turn is the use). Else #1 was spent on the charge turn and #2 on the attack turn.
    if (move && move.flags && move.flags.charge && !pokemon.volatiles['twoturnmove'] && !pokemon.hasItem('powerherb') && !(/^solar(beam|blade)$/.test(D.toID(move.name || move.id)) && ['sunnyday', 'desolateland'].includes(pokemon.effectiveWeather && pokemon.effectiveWeather()))) return;
    for (const e of ev) if (e.n && !e.pinned && !(called && !e.byMove) && (e.m === D.toID(pokemon.name) || e.m === D.toID(pokemon.species.name) || e.m === D.toID(pokemon.species.baseSpecies || pokemon.species.name)) && (!e.byMove || (move && D.toID(move.name || move.id) === e.mv)) && ++e.cnt === e.n) { e.t = this.turn; e.pinned = true; if (e.byMove && e.k !== 'miss' && e.k !== 'hit' && e.k !== 'fullpar') tent.push(e);
      // BUG-569: RNB_AI_MOVE names turn N for this move but the force counted a use on an earlier turn: it counts uses, not turns
      if (e.byMove && !e.warned && pokemon.side === this.p2) for (const x of (process.env.RNB_AI_MOVE || '').split(',')) { const q = x.split(':'); if (/^[0-9]+$/.test(q[0].trim()) && +q[0] > this.turn && D.toID(q[1] || '') === e.mv) { e.warned = true; this.add('-message', '[forced: WARNING force ' + e.raw + ' (#' + e.n + ') fired on turn ' + this.turn + ', before RNB_AI_MOVE turn ' + q[0].trim() + ': it counts uses, not turns]'); } } }
  };
  battle.onEvent("BeforeMove", battle.format, -101, function (pokemon, target, move) { battle.__rnbBM = {pokemon, id: D.toID((move && (move.name || move.id)) || ""), turn: this.turn}; countUse.call(this, pokemon, move, false); });
  // BUG-855: a move another move CALLS (useMove nested inside the top-level runMove of the same mon) is the executed move: count it too (byMove entries only; Mon#n still counts the outer move)
  { const acts = battle.actions, rm = acts.runMove, um = acts.useMove; let depth = 0;
    acts.runMove = function (...a) { depth++; try { return rm.apply(this, a); } finally { depth--; } };
    acts.useMove = function (moveOrName, pokemon, ...a) { const bm = battle.__rnbBM;
      if (depth > 0 && bm && pokemon === bm.pokemon && bm.turn === battle.turn) { const id = D.toID((moveOrName && (moveOrName.name || moveOrName.id)) || moveOrName || ""); if (id && id !== bm.id) { const mv = battle.dex.moves.get(id); if (mv && mv.exists) { bm.id = id; countUse.call(battle, pokemon, mv, true); } } }
      return um.call(this, moveOrName, pokemon, ...a); }; }
  // BUG-371: a forced miss on a never-miss move (accuracy true) never reaches the accuracy step: say that instead of "no move by that mon"
  battle.onEvent("BeforeMove", battle.format, -102, function (pokemon, target, move) {
    if (move && move.accuracy === true) for (const e of ev) if (e.k === 'miss' && !e.fired && e.t === this.turn && (e.m === D.toID(pokemon.name) || e.m === D.toID(pokemon.species.name) || e.m === D.toID(pokemon.species.baseSpecies || pokemon.species.name)) && (!e.mv || D.toID(move.name || move.id) === e.mv)) e.nm = move.name;
  });
  // BUG-389: flinch|par|brn|frz|psn|tox|slp|confusion|drop:Species:turn[:Move] forces that move's own secondary effect (flinch / status / confusion / any stat drop on the target)
  const SEC_OK = {boost: s => !!(s.self && s.self.boosts && Object.values(s.self.boosts).some(v => v > 0)), flinch: s => s.volatileStatus === 'flinch', confusion: s => s.volatileStatus === 'confusion', drop: s => s.boosts && Object.values(s.boosts).some(v => v < 0)};
  for (const k of ['par', 'brn', 'frz', 'psn', 'tox', 'slp']) SEC_OK[k] = s => s.status === k;
  battle.onEvent("BeforeMove", battle.format, -103, function (pokemon, target, move) {
    if (!move) return;
    for (const e of ev) {
      if (!SEC_OK[e.k] || e.fired || e.t !== this.turn || (e.mv && D.toID(move.name || move.id) !== e.mv)) continue;
      const isMon = p => !!p && (e.m === D.toID(p.name) || e.m === D.toID(p.species.name) || e.m === D.toID(p.species.baseSpecies || p.species.name));
      // BUG-904: a status / flinch / confusion / drop force names the mon the effect lands ON when a FOE's hit does it (Jynx Ice Beam onto Infernape = frz:Infernape:turn);
      // the older form names the user of the move (frz:Jynx:turn:Ice Beam). The attacker form wins when that mon's own move qualifies.
      const victims = e.k === 'boost' ? [] : (move.target === 'allAdjacentFoes' || move.target === 'allAdjacent') && pokemon.adjacentFoes ? pokemon.adjacentFoes() : (target && target !== pokemon ? [target] : []);
      const viaVictimMon = !isMon(pokemon) ? victims.find(v => isMon(v) && v.side !== pokemon.side) : null, viaVictim = !!viaVictimMon;
      if (!isMon(pokemon) && !viaVictim) continue;
      const all = [move.secondary, ...(move.secondaries || [])].filter(Boolean);
      if (viaVictim && !all.some(SEC_OK[e.k])) { e.vseen = move.name; continue; }
      if (!all.some(SEC_OK[e.k])) { e.nsec = move.name; e.nsecSide = pokemon.side && pokemon.side.id; if (e.k === 'drop' && all.some(SEC_OK.boost)) e.hint = 'its secondary is a self-boost: use boost:' + e.raw.split(':').slice(1).join(':') + ' (BUG-748)'; else if (e.k === 'boost' && all.some(SEC_OK.drop)) e.hint = 'its secondary is a target drop: use drop:' + e.raw.split(':').slice(1).join(':'); else { const k2 = Object.keys(SEC_OK).find(x => x !== e.k && all.some(SEC_OK[x])); if (k2) e.kindHint = 'its secondary is ' + k2 + ' (drop: is stat drops, par: / brn: / frz: / psn: / tox: / slp: are the status secondaries): use ' + k2 + ':' + e.raw.split(':').slice(1).join(':') + ' (BUG-961)'; } continue; }
      const force = x => (x && SEC_OK[e.k](x) ? Object.assign({}, x, {chance: 100}) : x);
      if (move.secondary) move.secondary = force(move.secondary);
      if (move.secondaries) move.secondaries = move.secondaries.map(force);
      e.fired = true; if (e.k === 'frz') this.__rnbFrzArmed = true; this.add('-message', '[forced ' + e.k + ': ' + (viaVictim ? 'onto ' + viaVictimMon.name + ' by ' : '') + pokemon.name + ' turn ' + this.turn + ' ' + move.name + ' (RNB_FORCE)]');
    }
  });
  // BUG-515: fullpar:Species:turn forces that (already paralysed) mon to be fully paralysed on that turn (runs before the status's own 25% roll, priority 1)
  battle.onEvent("BeforeMove", battle.format, 2, function (pokemon, target, move) {
    // BUG-829: the n-th-move form (fullpar:Mon#n / Mon@Move#n) is counted HERE, ahead of the status's own check (the generic counter runs at -101, after it): else a mon paralysed earlier the same turn (switch-in + Thunderbolt) moved on its #n move because the force had no turn yet
    if (move && !(move.flags && move.flags.charge && !pokemon.volatiles['twoturnmove'] && !pokemon.hasItem('powerherb'))) for (const e of ev) if (e.k === 'fullpar' && e.n && !e.pinned && (e.m === D.toID(pokemon.name) || e.m === D.toID(pokemon.species.name) || e.m === D.toID(pokemon.species.baseSpecies || pokemon.species.name)) && (!e.byMove || D.toID(move.name || move.id) === e.mv) && ++e.cnt === e.n) { e.t = this.turn; e.pinned = true; }
    for (const e of ev) {
      if (e.k !== 'fullpar' || e.fired || e.t !== this.turn || !(e.m === D.toID(pokemon.name) || e.m === D.toID(pokemon.species.name) || e.m === D.toID(pokemon.species.baseSpecies || pokemon.species.name))) continue;
      if (pokemon.status !== 'par') { e.np = pokemon.name; continue; }
      e.fired = true; this.add('cant', pokemon, 'par'); this.add('-message', '[forced fullpar: ' + pokemon.name + ' turn ' + this.turn + ' (RNB_FORCE)]');
      return false;
    }
  });
  battle.onEvent("ModifyCritRatio", battle.format, -102, function (critRatio, source, target, move) {
    if (hit("crit", source, this.turn, move)) { if (!this.__wcRecompute) this.add("-message", "[forced crit: " + source.name + " turn " + this.turn + " (RNB_FORCE)]"); return 4; }
    return critRatio;
  });
}
function locationField(battle, tname) {
  forcedEvents(battle);
  forcedMiss(battle);
  forcedAI(battle);
  magmaStorm(battle, tname);
  summitTailwind(battle, tname);
  const doc = tname ? D.docEntryFor(tname) : null;
  const loc = (doc && doc.location) || '';
  const m = loc.match(/permanent ([^,]*)$/i); if (!m) return;
  const W = {rain: 'raindance', sun: 'sunnyday', sand: 'sandstorm', hail: 'hail'};
  const T = {electric: 'electricterrain', grassy: 'grassyterrain', psychic: 'psychicterrain', misty: 'mistyterrain'};
  for (const part of m[1].split(/\s+and\s+/i)) {
    // Seafloor Cavern (Trainer Battles.txt: "permanent Aurora Veil"; removed for Archie): AI side starts with a veil that never expires
    // (duration 0); Brick Break / Psychic Fangs / Defog remove it as usual. Env RNB_VEIL=0 forces it off. Added 2026-10-12 (director).
    if (/^Aurora Veil/i.test(part) && !/archie/i.test(tname) && process.env.RNB_VEIL !== '0' && !battle.p2.sideConditions.auroraveil) {
      const src = battle.p2.active[0] || battle.p2.pokemon[0];
      battle.p2.sideConditions.auroraveil = battle.initEffectState({id: 'auroraveil', target: battle.p2, source: src, sourceSlot: src.getSlot ? src.getSlot() : 'p2a', duration: 0});
      battle.add('-sidestart', battle.p2, 'move: Aurora Veil', '[from] location');
    }
    const w = part.match(/^(Rain|Sun|Sand|Hail)/i), t = part.match(/^(Electric|Grassy|Psychic|Misty) Terrain/i);
    if (w && !battle.field.weather) { const id = W[w[1].toLowerCase()]; battle.field.weather = id; battle.field.weatherState = {id, duration: 0}; battle.add('-weather', battle.dex.conditions.get(id).name, '[from] location'); }
    if (t && !battle.field.terrain) { const id = T[t[1].toLowerCase()]; battle.field.terrain = id; battle.field.terrainState = {id, duration: 0}; battle.add('-fieldstart', 'move: ' + battle.dex.moves.get(id).name, '[from] location'); }
  }
}

// Who moved first on the PREVIOUS turn (R&B AI bug: Analytic / Payback / Bolt Beak / Fishious Rend boosts are judged by this,
// for both the in-battle AI and the post-KO switch AI). Added 2026-10-05 after Inst Grunt #1: Starmie (Analytic) came in 2nd
// because Sceptile had moved first on T1; the sim used this turn's speeds and sent Scolipede. Returns 'you' | 'ai' | undefined.
function movedFirstLast(battle) {
  const log = battle.log;
  let t = log.length - 1;
  while (t >= 0 && !log[t].startsWith('|turn|')) t--;
  const firstMove = (a, b) => { for (let i = a; i < b; i++) { const m = log[i].match(/^\|move\|p([12])/); if (m) return m[1] === '1' ? 'you' : 'ai'; } };
  if (t < 0) return firstMove(0, log.length);
  const cur = firstMove(t + 1, log.length);          // forced switch mid-turn: this turn's moves are after the last |turn|
  if (cur) return cur;
  let t0 = t - 1;
  while (t0 >= 0 && !log[t0].startsWith('|turn|')) t0--;
  if (t0 < 0) return 'none';   // turn 1: no previous turn -> the AI sees no Analytic/Payback/Bolt Beak/Fishious Rend boost (2026-10-08, pChal Mt Pyre)
  // BUG-572 (ROM, SetActionsAndBattlersTurnOrder): switch / item actions sort ahead of movers in gBattlerByTurnOrder, so a player |switch| in the previous turn = 'you' moved first
  for (let i = t0 + 1; i < t; i++) { const m = log[i].match(/^\|(move|switch)\|p([12])/); if (m) return m[2] === '1' ? 'you' : 'ai'; }
}

module.exports = {romAiProbe, apply, unsupportedIn, UNSUPPORTED, fixPP, locationField, movedFirstLast, magmaStormOn};
