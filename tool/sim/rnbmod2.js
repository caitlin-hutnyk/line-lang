// R&B DOUBLES mechanics layered on top of Showdown (loaded ONLY by the doubles sim, tool/sim/sim2.js).
// Everything here is either per-battle-instance (patchBattle) or gated on gameType === 'doubles' + flags that only sim2 sets,
// so the singles sim (sim.js, which never requires this file) is untouched.
//
// Implemented (sources: docs/bug_list.md "Double Battle Bugs", docs/community/bug_explanations.txt "Spread bug"):
//  S1  Your spread move that KOs AI slot 1 (p2a, lead #0, your RIGHT side) -> AI slot 2 takes FULL (single-target) damage.
//      From your slot 1: always (also EQ/Surf-type moves that hit your ally; your ally takes normal 0.75 -- except Explosion,
//      where your slot-2 ally ALSO takes full damage). From your slot 2: only if the move doesn't hit your ally (Rock Slide, Air Cutter...).
//      Also covers "AI slot 1 already fainted earlier in the turn" (Showdown already gives full damage to a lone target).
//  S2  AI slot 1 alone (slot 2 empty): your spread moves still deal 0.75 ("If AI slot 1 is alone, player spread moves will still
//      deal Double target damage"). Showdown would give full damage.
//  S3  AI slot 2 (p2b) alone uses a spread move: FULL damage to your slot 1 always; to your slot 2 full if your slot 1 is dead or is
//      KO'd by the move, else 0.75 (bug_explanations; only tested with Rock Slide-type moves -- EQ/boom from the AI unverified).
//  I1  Intimidate on a mon that came in via U-turn / Volt Switch / Flip Turn triggers at the END of the turn (bug list).
//  DD1 Dragon Darts: ROM effect 391 targeting (one dart per foe; Fairy/Wonder Guard partner wastes dart 2; Fairy selected target = 0 darts).
//  G1  Gems boost only the first target of a spread move: implemented in rnbmod.js gem.onBasePower (2026-10-17).
'use strict';
const {Dex} = require('@pkmn/sim');

const PIVOTS = new Set(['uturn', 'voltswitch', 'flipturn']);
let appliedData = false;
function applyData() {
  if (appliedData) return;
  appliedData = true;
  const dex = Dex.mod('gen8');
  const data = dex.data;
  const orig = data.Abilities.intimidate;
  const n = Object.assign({}, orig);
  n.onStart = function (pokemon) {
    // 2026-10-18 ROM differential (w4 dbl_65: Granbull brought in by Flip Turn intimidated both foes at once, before your moves): the bug-list
    // "delayed to end of turn" claim does not hold in the ROM. I1 is now opt-in: RNB_I1_DELAY=1.
    if (this.gameType === 'doubles' && pokemon.m && pokemon.m.rnbPivotIn && process.env.RNB_I1_DELAY) {
      pokemon.m.rnbPivotIn = false;
      pokemon.addVolatile('rnbdelayedintimidate');
      this.add('-message', `[R&B bug I1] ${pokemon.name}'s Intimidate is delayed to the end of the turn (pivot switch-in)`);
      return;
    }
    return orig.onStart.call(this, pokemon);
  };
  data.Abilities.intimidate = n;
  data.Conditions.rnbdelayedintimidate = {
    name: 'rnbdelayedintimidate', noCopy: true, onResidualOrder: 1,
    onResidual(pokemon) {
      pokemon.removeVolatile('rnbdelayedintimidate');
      if (!pokemon.hasAbility('intimidate')) return;
      orig.onStart.call(this, pokemon);
    },
  };
  dex.abilities.abilityCache.clear(); dex.abilities.allCache = null; dex.conditions.conditionCache.clear();
}

// per-battle patches (the doubles sim calls this right after `new Battle`)
function patchBattle(battle, log) {
  applyData();
  const acts = battle.actions;
  const origGSD = acts.getSpreadDamage.bind(acts);
  const note = msg => { if (log) log.add(msg); };
  const recompute = (source, target, moveData, spread) => {
    const keep = moveData.spreadHit;
    moveData.spreadHit = spread;
    battle.activeTarget = target;
    const d = acts.getDamage(source, target, moveData);
    moveData.spreadHit = keep;
    return d;
  };
  const wouldFaint = (t, d) => typeof d === 'number' && d >= t.hp && !(t.hp === t.maxhp && (t.hasAbility('sturdy') || t.hasItem('focussash')));
  acts.getSpreadDamage = function (damage, targets, source, move, moveData, isSecondary, isSelf) {
    let out = origGSD(damage, targets, source, move, moveData, isSecondary, isSelf);
    // 2026-10-18: S1-S3 are now all covered by the ROM GetMoveTargetCount formula in rnbmod.js modifyDamage (romSpreadCount); RNB_SPREAD_OLD=1 = these
    if (!process.env.RNB_SPREAD_OLD) return out;
    if (battle.gameType !== 'doubles' || isSecondary || isSelf || move.category === 'Status') return out;
    if (!['allAdjacentFoes', 'allAdjacent'].includes(move.target)) return out;
    const p1 = battle.sides[0], p2 = battle.sides[1];
    const idx = t => targets.indexOf(t);
    if (source.side === p1) {
      const a1 = p2.active[0], a2 = p2.active[1];
      const i1 = a1 ? idx(a1) : -1, i2 = a2 ? idx(a2) : -1;
      // S1
      const hitsAlly = move.target === 'allAdjacent';
      const fromSlot1 = source.position === 0;
      if (move.spreadHit && i1 >= 0 && i2 >= 0 && wouldFaint(a1, out[i1]) && (fromSlot1 || !hitsAlly)) {
        const d = recompute(source, a2, moveData, false);
        if (typeof d === 'number') { note(`spread bug S1: ${source.name} ${move.name} KOs AI slot 1 -> full damage to ${a2.name} (${out[i2]} -> ${d})`); out[i2] = d; }
        if (fromSlot1 && hitsAlly && move.selfdestruct) {
          const ally = p1.active[1], ia = ally ? idx(ally) : -1;
          if (ia >= 0) { const d2 = recompute(source, ally, moveData, false); if (typeof d2 === 'number') out[ia] = d2; }
        }
      }
      // S2: AI slot 1 alone, only one foe target -> Showdown gives full damage; R&B still 0.75
      if (!move.spreadHit && i1 >= 0 && (!a2 || a2.fainted || !a2.hp) && targets.filter(Boolean).length === 1) {
        const d = recompute(source, a1, moveData, true);
        if (typeof d === 'number') { note(`spread bug S2: ${move.name} into lone AI slot 1 still 0.75 (${out[i1]} -> ${d})`); out[i1] = d; }
      }
    } else if (source.side === p2 && source.position === 1 && (!p2.active[0] || !p2.active[0].hp)) {
      // S3: AI slot 2 alone uses a spread move
      const b1 = p1.active[0], b2 = p1.active[1];
      const j1 = b1 ? idx(b1) : -1, j2 = b2 ? idx(b2) : -1;
      if (j1 >= 0 && move.spreadHit) {
        const d = recompute(source, b1, moveData, false);
        if (typeof d === 'number') {
          note(`spread bug S3: lone AI slot 2 ${move.name} -> full damage to your slot 1 ${b1.name} (${out[j1]} -> ${d})`);
          out[j1] = d;
          if (j2 >= 0 && wouldFaint(b1, d)) { const d2 = recompute(source, b2, moveData, false); if (typeof d2 === 'number') out[j2] = d2; }
        }
      }
    }
    return out;
  };
  // DD1 Dragon Darts targeting = ROM effect 391 (docs/rom_re/notes.md 2026-10-12; AtkCanceller 0x08045ee0, Cmd_accuracycheck 0x0805600a,
  //     Cmd_moveend 0x0805d0fe; TargetFullyImmune 0x08053d64 only sees Protect-type + semi-invulnerable: its type check is dead,
  //     so a Fairy / Wonder Guard partner still gets dart 2 and it fails). Showdown instead moves both darts onto the survivor
  //     whenever one target fails (immunity / accuracy). Only reached when Showdown's getSmartTargets returned [X, Y]
  //     (both foes alive, X not the user's ally); every other case is already the ROM's "both darts on one target".
  const PROTECT_VOL = ['protect', 'kingsshield', 'spikyshield', 'banefulbunker', 'obstruct', 'maxguard'];
  const origTSMH = acts.trySpreadMoveHit;
  acts.trySpreadMoveHit = function (targets, pokemon, move, notActive) {
    if (battle.gameType !== 'doubles' || move.id !== 'dragondarts' || !move.smartTarget || !targets || targets.length !== 2)
      return origTSMH.call(this, targets, pokemon, move, notActive);
    const [X, Y] = targets;
    const fullyImmune = t => PROTECT_VOL.some(v => t.volatiles[v]) ||
      (t.side.sideConditions.matblock && move.category !== 'Status') ||
      battle.runEvent('Invulnerability', t, pokemon, move) === false;
    const keep = {multihit: move.multihit, accuracy: move.accuracy};
    const restore = () => { move.multihit = keep.multihit; move.accuracy = keep.accuracy; };
    move.smartTarget = false;
    let T = X, switched = false, forceHit = false;
    if (fullyImmune(X)) { T = Y; switched = true; note(`Dragon Darts DD1: ${X.name} protected/semi-invulnerable -> both darts at ${Y.name}`); }
    else if (keep.accuracy !== true && !fullyImmune(Y)) {
      move.smartTarget = true;                       // silent roll (no -miss line); ROM rolls dart 1 vs X, re-rolls vs Y once on a miss
      const hit = this.hitStepAccuracy([X], pokemon, move)[0];
      move.smartTarget = false;
      // dummy draw = Showdown's accuracy roll vs Y: keeps the PRNG stream (and so every old seeded both-valid run) identical
      if (hit) { forceHit = true; battle.randomChance(1, 1); } else { T = Y; switched = true; note(`Dragon Darts DD1: missed ${X.name} -> retarget, both darts at ${Y.name}`); }
    }
    try {
      if (switched) return origTSMH.call(this, [T], pokemon, move, notActive);
      move.multihit = 1;
      if (forceHit) move.accuracy = true;
      const r1 = origTSMH.call(this, [X], pokemon, move, notActive);
      if (!r1 || !pokemon.hp || !pokemon.isActive) {
        if (!r1) note(`Dragon Darts DD1: dart 1 on ${X.name} had no effect -> dart 2 not thrown`);
        return r1;
      }
      const tot1 = move.totalDamage || 0;
      const T2 = (Y.hp && Y.isActive && !fullyImmune(Y)) ? Y : X;
      if (!T2.hp) return r1;
      move.accuracy = true;                          // ROM: no accuracy (or Protect) check on later darts
      const r2 = origTSMH.call(this, [T2], pokemon, move, notActive);
      move.totalDamage = tot1 + (move.totalDamage || 0);
      if (T2 === X || !r2) note(`Dragon Darts DD1: dart 1 ${X.name}, dart 2 ${T2.name}${r2 ? '' : ' (no effect)'}`);
      return r1 || r2;
    } finally { restore(); }
  };
  // I1: mark mons entering via a pivot move (mid-turn 'instaswitch', the old active is alive and used a pivot move this turn)
  const origRA = battle.runAction.bind(battle);
  battle.runAction = function (action) {
    if (battle.gameType === 'doubles' && action.choice === 'instaswitch' && action.pokemon && action.pokemon.hp > 0 &&
        PIVOTS.has(String(action.pokemon.moveThisTurn)) && action.target) action.target.m.rnbPivotIn = true;
    return origRA(action);
  };
}

module.exports = {patchBattle, applyData};
