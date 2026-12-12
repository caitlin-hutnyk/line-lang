// Effect handlers: one C++ function per Showdown callback (data/conditions.js, abilities.js, items.js, moves.js as patched by rnbmod.js).
// The capability check (capabilityProblems) refuses a fight that reaches any dex callback not listed here.
#include <algorithm>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Mon& T(Battle& b, HCtx& c) { return b.M(c.target); }
static int evTarget(Battle& b) { return b.eventDepth > 0 ? b.frames[b.eventDepth - 1].target : -1; }
static int evSource(Battle& b) { return b.eventDepth > 0 ? b.frames[b.eventDepth - 1].source : -1; }
static Relay U() { return Relay::undef(); }

// ---------------------------------------------------------------- statuses
// conditions.js status onStart: '-status' with [from] ability: X|[of] source, (sleep) [from] move: X, (toxic / burn) [from] item: Toxic / Flame Orb
static void statusLine(Battle& b, HCtx& c, CondId st) {
  EffRef e = c.srcEff;
  if ((st == C_TOX && e.k == EK_ITEM && e.id == I_TOXICORB) || (st == C_BRN && e.k == EK_ITEM && e.id == I_FLAMEORB)) lxStatus(b, c.target, st, e, -1);
  else if (e.k == EK_ABILITY) lxStatus(b, c.target, st, e, c.source);
  else if (st == C_SLP && e.k == EK_MOVE) lxStatus(b, c.target, st, e, -1);
  else lxStatus(b, c.target, st, EffRef(), -1);
}
static Relay slpStart(Battle& b, HCtx& c) { statusLine(b, c, C_SLP); int v = b.random(2, 5); c.st->startTime = (int16_t)v; c.st->time = (int16_t)v; c.st->hasTime = c.st->hasStartTime = true; return U(); }
static Relay slpBeforeMove(Battle& b, HCtx& c) {
  Mon& p = T(b, c);
  // rnbmod: item-less Fling skips the check (not in the supported set)
  if (hasAbility(b, c.target, A_EARLYBIRD)) p.statusState.time--;
  p.statusState.time--;
  if (p.statusState.time <= 0) { cureStatus(b, c.target); return U(); }
  b.logCant++; b.trace1("cant " + monName(b, c.target) + " slp"); lxCant(b, c.target, LC_SLP);
  if (b.hasActiveMove && DEX.moves[b.activeMove.id].sleepUsable) return U();
  return Relay::f();
}
static Relay parBeforeMove(Battle& b, HCtx& c) { if (b.randomChance(1, 4)) { b.logCant++; b.trace1("cant " + monName(b, c.target) + " par"); lxCant(b, c.target, LC_PAR); return Relay::f(); } return U(); }
static Relay frzBeforeMove(Battle& b, HCtx& c) {
  if (b.hasActiveMove && (b.activeMove.flags & F_DEFROST) && !(b.activeMove.id == M_BURNUP && !hasType(b, c.target, T_FIRE))) return U();
  if (b.randomChance(1, 5)) { cureStatus(b, c.target); return U(); }
  b.logCant++; b.trace1("cant " + monName(b, c.target) + " frz"); lxCant(b, c.target, LC_FRZ);
  return Relay::f();
}
static Relay frzModifyMove(Battle& b, HCtx& c) { if (b.hasActiveMove && (b.activeMove.flags & F_DEFROST)) { lxCure(b, c.target, C_FRZ, effMove(b.activeMove.id), false); clearStatus(b, c.target); } return U(); }   // -curestatus|X|frz|[from] move: X
static Relay frzAfterMoveSecondary(Battle& b, HCtx& c) { if (b.hasActiveMove && DEX.moves[b.activeMove.id].thawsTarget) cureStatus(b, c.target); return U(); }
static Relay frzDamagingHit(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == T_FIRE && b.activeMove.category != STATUS && b.activeMove.id != M_POLARFLARE) cureStatus(b, c.target); return U(); }
static Relay psnResidual(Battle& b, HCtx& c) { battleDamage(b, T(b, c).baseMaxhp / 8.0, -1, -1, EffRef(), false, false, false, false); (void)c; return U(); }
static Relay brnResidual(Battle& b, HCtx& c) { battleDamage(b, T(b, c).baseMaxhp / 16.0, -1, -1, EffRef(), false, false, false, false); return U(); }
static Relay toxStart(Battle& b, HCtx& c) { c.st->stage = 0; c.st->hasStage = true; if (c.ev == E_Start) statusLine(b, c, C_TOX); return U(); }   // (also its onSwitchIn: no line)
static Relay parStart(Battle& b, HCtx& c) { statusLine(b, c, C_PAR); return U(); }
static Relay frzStart(Battle& b, HCtx& c) { statusLine(b, c, C_FRZ); return U(); }   // (Shaymin-Sky's forme change: not in the supported set)
static Relay psnStart(Battle& b, HCtx& c) { statusLine(b, c, C_PSN); return U(); }
static Relay brnStart(Battle& b, HCtx& c) { statusLine(b, c, C_BRN); return U(); }
static Relay toxResidual(Battle& b, HCtx& c) {
  if (c.st->stage < 15) c.st->stage++;
  battleDamage(b, std::max(1.0, std::floor(T(b, c).baseMaxhp / 16.0)) * c.st->stage, -1, -1, EffRef(), false, false, false, false);
  return U();
}
static Relay noop(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }   // log-only callbacks (onStart messages, onEnd messages)

// ---------------------------------------------------------------- volatiles
static Relay confusionStart(Battle& b, HCtx& c) {
  if (c.srcEff.k == EK_COND && c.srcEff.id == C_LOCKEDMOVE) hkLogX(b, LX_START, hkRef(b, c.target), 0, -1, 1);   // -start|X|confusion|[fatigue]
  else if (c.srcEff.k == EK_ABILITY) hkLogX(b, LX_START, hkRef(b, c.target), hkEff(c.srcEff), hkRef(b, c.source), 0);
  else hkLogX(b, LX_START, hkRef(b, c.target), 0, -1, 0);
  int mn = (c.srcEff.k == EK_MOVE && c.srcEff.id == M_AXEKICK) ? 3 : 2; c.st->time = (int16_t)b.random(mn, 6); c.st->hasTime = true; return U(); }
static Relay confusionBeforeMove(Battle& b, HCtx& c) {
  int r = c.target; EffState* cf = getVol(b, r, C_CONFUSION); if (!cf) return U();
  cf->time--;
  if (!cf->time) { removeVolatile(b, r, C_CONFUSION); return U(); }
  b.trace1("-activate " + monName(b, r) + " confusion");
  if (!b.randomChance(33, 100)) return U();
  b.activeTarget = (int8_t)r;
  // getConfusionDamage(pokemon, 40)
  Mon& p = b.M(r);
  int attack = calculateStat(b, r, ATK, p.boosts[ATK], -1), defense = calculateStat(b, r, DEF, p.boosts[DEF], -1);
  uint32_t base = Battle::trunc(Battle::trunc(Battle::trunc(Battle::trunc(2.0 * p.level / 5 + 2) * 40.0 * attack) / defense) / 50.0) + 2;
  int dmg = (int)(base % 65536);
  b.rolling = true; int roll = b.random(16); b.rolling = false;
  dmg = (int)Battle::trunc(Battle::trunc((double)dmg * (100 - roll)) / 100.0);
  dmg = std::max(1, dmg);
  battleDamage(b, dmg, r, r, {EK_PSEUDO, PS_CONFUSED});
  return Relay::f();
}
static Relay flinchBeforeMove(Battle& b, HCtx& c) { b.logCant++; hkLog(b, LG_CANT_FLINCH, c.target); b.trace1("cant " + monName(b, c.target) + " flinch"); runEvent(b, E_Flinch, c.target, -1, EffRef(), U()); return Relay::f(); }
static Relay trapStart(Battle& b, HCtx& c) { int src = c.st->source; c.st->boundDivisor = (int16_t)((src >= 0 && hasItem(b, src, I_BINDINGBAND)) ? 6 : 8); return U(); }
static Relay trapResidual(Battle& b, HCtx& c) {
  int src = c.st->source;
  if (src >= 0 && (!b.M(src).isActive || b.M(src).hp <= 0 || !b.M(src).activeTurns)) { deleteVol(b, c.target, C_PARTIALLYTRAPPED); return U(); }
  battleDamage(b, T(b, c).baseMaxhp / (double)c.st->boundDivisor, -1, -1, EffRef(), false, false, false, false);
  return U();
}
static Relay trapTrapPokemon(Battle& b, HCtx& c) {
  int src = c.st->source;
  if (src >= 0 && b.M(src).isActive) { if (runStatusImmunity(b, c.target, "trapped", false)) { Mon& p = T(b, c); if (!(p.trapped && false)) p.trapped = 1; } }
  return U();
}
// Bide (moves.js bide.condition)
static Relay bideStart(Battle& b, HCtx& c) { (void)b; c.st->totalDamage = 0; return U(); }
static bool effIsMoveLike(EffRef e) { return e.k == EK_MOVE || (e.k == EK_PSEUDO && e.id == PS_CONFUSED); }
static Relay bideDamage(Battle& b, HCtx& c) {
  (void)b;
  if (!effIsMoveLike(c.srcEff) || c.source < 0) return U();
  c.st->totalDamage += (int32_t)c.relay.n; c.st->lastDamageSource = (int8_t)c.source;
  return U();
}
static Relay bideBeforeMove(Battle& b, HCtx& c) {
  int r = c.target;
  if (c.st->duration == 1) {
    // (rnbmod adds a |move| line here only with RNB_BIDE_MOVELINE_ON: the checker path refuses that env)
    int target = c.st->lastDamageSource;
    if (target < 0 || !c.st->totalDamage) { b.trace1("-fail " + monName(b, r)); lxAttr(b, LA_STILL); lxFail(b, r, LF2_PLAIN); return Relay::f(); }
    if (!b.M(target).isActive) { int pt = getRandomTarget(b, r, TG_NORMAL); if (pt < 0) { b.logMiss++; lxMiss(b, r, -1); return Relay::f(); } target = pt; }
    int dmg = c.st->totalDamage * 2;
    tryMoveHitBide(b, target, r, dmg);
    removeVolatile(b, r, (Vid)(VMOVE | M_BIDE));
    return Relay::f();
  }
  return U();
}
static Relay bideMoveAborted(Battle& b, HCtx& c) { removeVolatile(b, c.target, (Vid)(VMOVE | M_BIDE)); return U(); }
// Pursuit (moves.js pursuit.condition + rnbmod C03/R3 S172 wrapper)
static Relay pursuitBeforeSwitchOut(Battle& b, HCtx& c) {
  int pokemon = c.target;
  if (b.rnbSwitchSrcMove) return U();
  Mon& p = b.M(pokemon);
  if (p.switchFlag == 2 && DEX.moves[p.switchFlagMove].selfSwitch) return U();
  // rnbmod: the intercepting Pursuit runs outside the ROM's normal move path (no gem, no Life Orb recoil): battle.__rnbPursuitIntercept
  const bool prev = b.rnbPursuitIntercept; b.rnbPursuitIntercept = true;
  removeVolatile(b, pokemon, V_DESTINYBOND);
  EffState st = *c.st;
  for (int i = 0; i < st.nSources; i++) {
    int source = st.sources[i];
    if (source < 0 || !isAdjacent(b, source, pokemon) || !cancelMove(b, source) || !b.M(source).hp) continue;
    runMove(b, M_PURSUIT, source, getLocOf(b, source, pokemon), EffRef(), -1, false);
  }
  b.rnbPursuitIntercept = prev;
  return U();
}

// ---------------------------------------------------------------- abilities
static Relay intimidateStart(Battle& b, HCtx& c) {
  int pokemon = c.target;
  int f = b.foeActive(pokemon);
  bool adjacent = f >= 0 && b.M(f).hp > 0 && !b.M(f).fainted;
  if (!adjacent) { b.M(pokemon).rnbIntimPending = true; return U(); }
  if (hasVol(b, f, V_SUBSTITUTE)) { b.logImmune++; lxImmune(b, f); return U(); }
  Boosts bo; bo.add(ATK, -1);
  battleBoost(b, bo, f, pokemon, EffRef(), true, false, true, true, false);
  return U();
}
static Relay effectSporeDamagingHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target) && runStatusImmunity(b, source, "powder", false)) {
    int r = b.random(100);
    if (r < 11) trySetStatus(b, source, C_SLP, target, EffRef());
    else if (r < 21) trySetStatus(b, source, C_PAR, target, EffRef());
    else if (r < 30) trySetStatus(b, source, C_PSN, target, EffRef());
  }
  return U();
}
static Relay ironBarbsDamagingHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target)) battleDamage(b, b.M(source).baseMaxhp / 8.0, source, target, EffRef(), false, true, true, false);
  return U();
}
static Relay flameBodyDamagingHit(Battle& b, HCtx& c) {   // abilities.js flamebody: contact -> 3/10 burn on the attacker
  int target = c.target, source = c.source;
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target)) { if (b.randomChance(3, 10)) trySetStatus(b, source, C_BRN, target, EffRef()); }
  return U();
}
static Relay poisonPointDamagingHit(Battle& b, HCtx& c) {   // abilities.js poisonpoint: contact -> 3/10 poison on the attacker
  int target = c.target, source = c.source;
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target)) { if (b.randomChance(3, 10)) trySetStatus(b, source, C_PSN, target, EffRef()); }
  return U();
}
static Relay staticDamagingHit(Battle& b, HCtx& c) {   // abilities.js static: contact -> 3/10 paralysis on the attacker
  int target = c.target, source = c.source;
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target)) { if (b.randomChance(3, 10)) trySetStatus(b, source, C_PAR, target, EffRef()); }
  return U();
}
static Relay cheriUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_PAR) eatItem(b, c.target); return U(); }   // items.js cheriberry
static Relay cheriEat(Battle& b, HCtx& c) { if (T(b, c).status == C_PAR) cureStatus(b, c.target); return U(); }
// Roost (moves.js roost.condition + rnbmod S152): onStart keeps the types (effectState.rnbTypes), onType (inline in getTypes) drops Flying,
// onEnd writes the kept types back if something changed them this turn
static Relay roostStart(Battle& b, HCtx& c) { const Mon& p = T(b, c); c.st->rnbNTypes = p.ntypes; c.st->rnbTypes[0] = p.types[0]; c.st->rnbTypes[1] = p.types[1]; c.st->hasRnbTypes = true; return U(); }
static Relay roostEnd(Battle& b, HCtx& c) { Mon& p = T(b, c); const EffState* s = c.st;
  if (s && s->hasRnbTypes && (p.ntypes != s->rnbNTypes || p.types[0] != s->rnbTypes[0] || (p.ntypes > 1 && p.types[1] != s->rnbTypes[1]))) { p.ntypes = s->rnbNTypes; p.types[0] = s->rnbTypes[0]; p.types[1] = s->rnbTypes[1]; }
  return U(); }
// Oblivious (abilities.js): Attract / Taunt removal (rnbmod also runs its Speed Boost bookkeeping then: not ported, so that run goes to JS),
// immune to Attract, Captivate and Taunt, Intimidate's Attack drop blocked
static Relay obliviousUpdate(Battle& b, HCtx& c) {
  if (hasVol(b, c.target, (Vid)(VMOVE | M_ATTRACT)) || hasVol(b, c.target, (Vid)(VMOVE | M_TAUNT))) { b.errors++; b.unsupported = "Oblivious curing Attract / Taunt"; }
  return U(); }
static Relay obliviousImmunity(Battle& b, HCtx& c) { (void)b; if (c.typeArg && !strcmp(c.typeArg, "attract")) return Relay::f(); return U(); }
static Relay obliviousTryHit(Battle& b, HCtx& c) {
  MoveId m = b.hasActiveMove ? b.activeMove.id : M_NONE;
  if (m == M_ATTRACT || m == M_CAPTIVATE || m == M_TAUNT) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_OBLIVIOUS}); return Relay::nul(); }
  return U(); }
static Relay obliviousTryBoost(Battle& b, HCtx& c) {   // effect.name === 'Intimidate' && boost.atk -> delete boost.atk, '-fail|X|unboost|Attack|[from] ability: Oblivious|[of] X'
  Boosts* bo = (Boosts*)c.relay.p;
  if (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE && bo && bo->get(ATK)) { bo->del(ATK); lxFail(b, c.target, LF2_UNBOOST_ATK, A_OBLIVIOUS); }
  return U(); }
static Relay brineBasePower(Battle& b, HCtx& c) { const Mon& t = b.M(c.source); if (t.hp * 2 <= t.maxhp) b.chainModify(2); return U(); }   // moves.js brine
// Rollout (moves.js): onModifyMove starts rolling (not asleep, a target); the condition locks the move, counts hits, ends on Struggle
static Relay rolloutModifyMove(Battle& b, HCtx& c) {
  int p = c.target; if (hasVol(b, p, (Vid)(VMOVE | M_ROLLOUT)) || b.M(p).status == C_SLP || c.source < 0) return U();
  addVolatile(b, p, (Vid)(VMOVE | M_ROLLOUT));
  return U(); }
static Relay rolloutAfterMove(Battle& b, HCtx& c) {
  const EffState* rd = getVol(b, c.target, (Vid)(VMOVE | M_ROLLOUT));
  if (rd && rd->hitCount == 5 && rd->contactHitCount < 5) { b.errors++; b.unsupported = "rolloutstorage"; }
  return U(); }
static Relay rolloutStart(Battle& b, HCtx& c) { (void)b; c.st->hitCount = 0; c.st->contactHitCount = 0; c.st->hasHitCount = true; return U(); }
static Relay rolloutResidual(Battle& b, HCtx& c) { if (T(b, c).lastMove == M_STRUGGLE) deleteVol(b, c.target, (Vid)(VMOVE | M_ROLLOUT)); return U(); }
static Relay statusCureUpdate(Battle& b, HCtx& c, CondId st) { if (T(b, c).status == st) cureStatus(b, c.target); return U(); }
static Relay waterVeilUpdate(Battle& b, HCtx& c) { return statusCureUpdate(b, c, C_BRN); }
static Relay limberUpdate(Battle& b, HCtx& c) { return statusCureUpdate(b, c, C_PAR); }
static Relay blockStatus(Battle& b, HCtx& c, CondId st, AbilityId ab) {
  if ((CondId)(int)c.relay.n != st) return U();
  if (c.srcEff.k == EK_MOVE && DEX.moves[c.srcEff.id].status) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)ab}); }
  return Relay::f();
}
static Relay waterVeilSetStatus(Battle& b, HCtx& c) { return blockStatus(b, c, C_BRN, A_WATERVEIL); }
static Relay insomniaSetStatus(Battle& b, HCtx& c) { return blockStatus(b, c, C_SLP, A_INSOMNIA); }
static Relay vitalSpiritSetStatus(Battle& b, HCtx& c) { return blockStatus(b, c, C_SLP, A_VITALSPIRIT); }
static Relay limberSetStatus(Battle& b, HCtx& c) { return blockStatus(b, c, C_PAR, A_LIMBER); }
static Relay sheerForceModifyMove(Battle& b, HCtx& c) {
  (void)c; if (!b.hasActiveMove) return U();
  ActiveMove& m = b.activeMove; const MoveData& d = DEX.moves[m.id];
  if (d.romSheerForce == 0) return U();   // rnbmod C12: the ROM flag decides
  if (d.hasSecondaries && !m.secondariesDeleted) { m.secondariesDeleted = true; m.selfDeleted = true; m.hasSheerForce = true; }
  return U();
}
static Relay sheerForceBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.hasSheerForce) b.chainModify(5324, 4096); return U(); }
static Relay innerFocusTryAddVolatile(Battle& b, HCtx& c) { (void)b; if ((Vid)(int)c.relay.n == C_FLINCH) return Relay::nul(); return U(); }
static Relay innerFocusTryBoost(Battle& b, HCtx& c) {
  Boosts* bo = (Boosts*)c.relay.p;
  if (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE && bo && bo->get(ATK)) { bo->del(ATK); lxFail(b, c.target, LF2_UNBOOST_ATK, A_INNERFOCUS); }
  return U();
}
static Relay speedBoostResidual(Battle& b, HCtx& c) {
  if (!T(b, c).activeTurns) return U();
  Boosts bo; bo.add(SPE, 1);
  battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false);
  return U();
}
// Strong Jaw: a bite move (move.flags.bite) x1.5 base power
static Relay strongJawBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_BITE)) b.chainModifyF(1.5); return U(); }
static Relay technicianBasePower(Battle& b, HCtx& c) {
  double mod = b.frames[b.eventDepth - 1].modifier;
  int after = b.modifyF((int)c.relay.n, mod);
  if (after <= 60) b.chainModifyF(1.5);
  return U();
}
static Relay waterAbsorbTryHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (target != source && b.hasActiveMove && b.activeMove.type == T_WATER) {
    Relay h = battleHeal(b, b.M(target).baseMaxhp / 4.0, -1, -1, EffRef(), false, false, false);
    if (!h.truthy()) { b.logImmune++; lxImmune(b, target, {EK_ABILITY, (uint16_t)A_WATERABSORB}); }
    return Relay::nul();
  }
  return U();
}
static Relay shedSkinResidual(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.hp && p.status && b.randomChance(33, 100)) cureStatus(b, c.target); return U(); }
// Defiant (abilities.js + rnbmod C17: a PLAYER-side Defiant never triggers): a stat lowered by a foe -> +2 Atk (effect null = Defiant, isSelf)
static Relay defiantAfterEachBoost(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (target >= 0 && target / 6 == 0) return U();
  if (source < 0 || source / 6 == target / 6) return U();   // !source || target.isAlly(source)
  const Boosts* bo = (const Boosts*)c.relay.p; bool lowered = false;
  if (bo) for (int i = 0; i < bo->n; i++) if (bo->val[i] < 0) lowered = true;
  if (lowered) { Boosts up; up.add(ATK, 2); battleBoost(b, up, target, target, EffRef(), false, true, true, true, false); }
  return U(); }
// Aura Break: onStart only logs; onAnyTryPrimaryHit marks the move (the auras read move.hasAuraBreak)
static Relay auraBreakAnyTryPrimaryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.category == STATUS) return U();
  b.activeMove.hasAuraBreak = true; return U(); }
// Refrigerate: a Normal move becomes Ice (move.typeChangerBoosted = the ability) and gets 4915/4096 in BasePower
static Relay refrigerateModifyType(Battle& b, HCtx& c) {
  (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove;
  static const MoveId NO[] = {M_JUDGMENT, M_MULTIATTACK, M_NATURALGIFT, M_REVELATIONDANCE, M_TECHNOBLAST, M_TERRAINPULSE, M_WEATHERBALL};
  bool listed = false; for (MoveId x : NO) listed |= m.id == x;
  if (m.type == T_NORMAL && !listed) { m.type = T_ICE; m.typeChangerBoosted = b.effect; }   // (Max / Z moves, Tera Blast: not in the supported set)
  return U(); }
static Relay refrigerateBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.typeChangerBoosted == b.effect) b.chainModify(4915, 4096); return U(); }
// Solid Rock: a super-effective hit on the holder x0.75 (onSourceModifyDamage: the holder is the event's source)
static Relay solidRockSourceModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.typeMod[c.source] > 0) b.chainModifyF(0.75); return U(); }
// Poison Heal: poison / toxic damage heals 1/8 instead
static Relay poisonHealDamage(Battle& b, HCtx& c) {
  if (c.srcEff.k == EK_STATUS && (c.srcEff.id == C_PSN || c.srcEff.id == C_TOX)) { battleHeal(b, T(b, c).baseMaxhp / 8.0, -1, -1, EffRef(), false, false, false); return Relay::f(); }
  return U(); }
// Gluttony: abilityState.gluttony = true on start and on any damage (Showdown's flag the pinch berries read)
static Relay gluttonyFlag(Battle& b, HCtx& c) { T(b, c).abilityState.gluttony = true; return U(); }
// Insomnia (Worry Seed gives it): cures sleep, blocks sleep and Yawn
static Relay insomniaUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_SLP) cureStatus(b, c.target); return U(); }
// Vital Spirit = Insomnia with its own name: cures sleep, blocks sleep and Yawn
static Relay vitalSpiritSetStatus(Battle& b, HCtx& c);
static Relay vitalSpiritTryAddVolatile(Battle& b, HCtx& c) { if ((Vid)(int)c.relay.n == (Vid)(VMOVE | M_YAWN)) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_VITALSPIRIT}); return Relay::nul(); } return U(); }
// Keen Eye: another mon's accuracy drop is removed ('-fail|X|unboost|accuracy|[from] ability: Keen Eye|[of] X' unless the effect has secondaries);
// the holder's moves ignore evasion (move.ignoreEvasion: rnbmod's ROM accuracy reads it, and Keen Eye itself)
static bool effSecondaries(Battle& b, EffRef e) {   // effect.secondaries (a move: its secondaries unless Sheer Force deleted them on the active move)
  if (e.k != EK_MOVE) return false;
  if (b.hasActiveMove && b.activeMove.id == e.id) return DEX.moves[e.id].hasSecondaries && !b.activeMove.secondariesDeleted;
  return DEX.moves[e.id].hasSecondaries; }
static Relay keenEyeTryBoost(Battle& b, HCtx& c) {
  if (c.source >= 0 && c.target == c.source) return U();
  Boosts* bo = (Boosts*)c.relay.p;
  if (bo && bo->get(ACC) < 0) { bo->del(ACC); if (!effSecondaries(b, c.srcEff)) lxFail(b, c.target, LF2_UNBOOST_ACC, A_KEENEYE); }
  return U(); }
static Relay keenEyeModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) b.activeMove.ignoreEvasion = true; return U(); }
// Sturdy: an OHKO move fails on it ('-immune|X|[from] ability: Sturdy'); a move's hit from full HP leaves it at 1 ('-ability' line, unread)
static Relay sturdyTryHit(Battle& b, HCtx& c) {
  if (b.hasActiveMove && DEX.moves[b.activeMove.id].ohko) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_STURDY}); return Relay::nul(); }
  return U(); }
static bool effIsMoveLike(EffRef e);
static Relay sturdyDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c);
  if (t.hp == t.maxhp && c.relay.k == Relay::NUM && c.relay.n >= t.hp && effIsMoveLike(c.srcEff)) return Relay::num(t.hp - 1);
  return U(); }
// Blaze: a Fire move x1.5 Atk / SpA at HP <= 1/3; Thick Fat: Fire / Ice moves against the holder x0.5 Atk / SpA (onSourceModifyAtk / SpA)
static Relay blazeModify(Battle& b, HCtx& c) { Mon& a = T(b, c); if (b.hasActiveMove && b.activeMove.type == T_FIRE && a.hp <= a.maxhp / 3.0) b.chainModifyF(1.5); return U(); }
// Torrent / Swarm / Overgrow: Blaze's rule for Water / Bug / Grass moves (abilities.js; rnbmod leaves them alone)
static Relay pinchModify(Battle& b, HCtx& c, int type) { Mon& a = T(b, c); if (b.hasActiveMove && b.activeMove.type == type && a.hp <= a.maxhp / 3.0) b.chainModifyF(1.5); return U(); }
static Relay torrentModify(Battle& b, HCtx& c) { return pinchModify(b, c, T_WATER); }
static Relay swarmModify(Battle& b, HCtx& c) { return pinchModify(b, c, T_BUG); }
static Relay overgrowModify(Battle& b, HCtx& c) { return pinchModify(b, c, T_GRASS); }
// Reckless: a recoil or crash-damage move x4915/4096 base power; Mega Launcher: a pulse move x1.5
static Relay recklessBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) { const MoveData& d = DEX.moves[b.activeMove.id]; if (d.recoilN || d.hasCrashDamage) b.chainModify(4915, 4096); } return U(); }
static Relay megaLauncherBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_PULSE)) b.chainModifyF(1.5); return U(); }
// Fur Coat: Def x2; Marvel Scale: Def x1.5 with a status (pokemon.status: 'fnt' counts, as Showdown's string does). Both breakable: Mold
// Breaker and ignoreAbility moves are refused, so nothing suppresses them here
static Relay furCoatModifyDef(Battle& b, HCtx& c) { (void)c; b.chainModifyF(2); return U(); }
static Relay marvelScaleModifyDef(Battle& b, HCtx& c) { Mon& d = T(b, c); if (d.status != C_NONE || d.statusFnt) b.chainModifyF(1.5); return U(); }
static Relay thickFatSourceModify(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.type == T_ICE || b.activeMove.type == T_FIRE)) b.chainModifyF(0.5); return U(); }
// No Guard: a move by or at the holder skips semi-invulnerability (onAnyInvulnerability -> 0) and always hits (onAnyAccuracy -> true, else
// the accuracy back); rnbmod's own No Guard check is Memento's semi-invulnerable rule (Memento is refused)
static Relay noGuardAnyInvulnerability(Battle& b, HCtx& c) { if (b.hasActiveMove && (c.source == c.holder || c.target == c.holder)) return Relay::num(0); return U(); }
static Relay noGuardAnyAccuracy(Battle& b, HCtx& c) { if (b.hasActiveMove && (c.source == c.holder || c.target == c.holder)) return Relay::t(); return c.relay; }
// Guts: x1.5 Atk with any status (its burn exception is in modifyDamage); Simple: every boost doubled (not Z-Power)
static Relay gutsModifyAtk(Battle& b, HCtx& c) { if (T(b, c).status) b.chainModifyF(1.5); return U(); }
static Relay simpleChangeBoost(Battle& b, HCtx& c) { (void)b; Boosts* bo = (Boosts*)c.relay.p; if (bo) for (int i = 0; i < bo->n; i++) bo->val[i] = (int8_t)(bo->val[i] * 2); return U(); }
static Relay insomniaTryAddVolatile(Battle& b, HCtx& c) { if ((Vid)(int)c.relay.n == (Vid)(VMOVE | M_YAWN)) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_INSOMNIA}); return Relay::nul(); } return U(); }

// ---------------------------------------------------------------- items
static Relay oranUpdate(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.hp <= p.maxhp / 2.0) eatItem(b, c.target); return U(); }
static Relay oranTryEat(Battle& b, HCtx& c) { Relay r = runEvent(b, E_TryHeal, c.target, -1, b.effect, Relay::num(10)); if (!r.truthy()) return Relay::f(); return U(); }
static Relay oranEat(Battle& b, HCtx& c) { (void)c; battleHeal(b, 10, -1, -1, EffRef(), false, false, false); return U(); }
static Relay iapapaUpdate(Battle& b, HCtx& c) { Mon& p = T(b, c);
  if (p.hp <= p.maxhp / 4.0 || (p.hp <= p.maxhp / 2.0 && hasAbility(b, c.target, A_GLUTTONY) && p.abilityState.gluttony)) eatItem(b, c.target); return U(); }
static Relay iapapaTryEat(Battle& b, HCtx& c) { Relay r = runEvent(b, E_TryHeal, c.target, -1, b.effect, Relay::num(T(b, c).baseMaxhp / 2.0)); if (!r.truthy()) return Relay::f(); return U(); }
static Relay iapapaEat(Battle& b, HCtx& c) { battleHeal(b, T(b, c).baseMaxhp / 2.0, -1, -1, EffRef(), false, false, false); return U(); }
static Relay lumAfterSetStatus(Battle& b, HCtx& c) { eatItem(b, c.target); return U(); }
static Relay lumUpdate(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.status || hasVol(b, c.target, C_CONFUSION)) eatItem(b, c.target); return U(); }
static Relay lumEat(Battle& b, HCtx& c) { cureStatus(b, c.target); removeVolatile(b, c.target, C_CONFUSION); return U(); }
static Relay ejectButtonAMS(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (source >= 0 && (b.M(source).hp <= 0 || b.M(source).fainted)) return U();   // rnbmod R6 S254
  if (!b.hasActiveMove) return U();
  if (source >= 0 && source != target && b.M(target).hp && b.activeMove.category != STATUS && !(b.activeMove.flags & F_FUTUREMOVE)) {
    if (!canSwitch(b, target / 6) || b.M(target).forceSwitchFlag || b.M(target).beingCalledBack) return U();
    for (int s = 0; s < 2; s++) { int r = b.activeRef(s); if (r >= 0 && !b.M(r).fainted && b.M(r).switchFlag == 1) return U(); }
    b.M(target).switchFlag = 1;
    if (useItem(b, target)) { b.M(source).switchFlag = 0; b.M(source).switchFlagMove = M_NONE; } else b.M(target).switchFlag = 0;
  }
  return U();
}
// Focus Sash: a move that would KO the holder from full HP leaves it at 1 (the confusion self-hit is a 'Move' effect too)
static bool effIsMoveLike(EffRef e);
static Relay focusSashDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c);
  if (t.hp == t.maxhp && c.relay.k == Relay::NUM && c.relay.n >= t.hp && effIsMoveLike(c.srcEff)) { if (useItem(b, c.target)) return Relay::num(t.hp - 1); }
  return U(); }
// type-boost items (Charcoal, Mystic Water, Miracle Seed): a move of the type x4915/4096 base power
static Relay charcoalBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_FIRE) b.chainModify(4915, 4096); return U(); }
// Muscle Band / Wise Glasses: a physical / special move x4505/4096 base power; Poison Barb: a Poison move x4915/4096
static Relay muscleBandBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.category == PHYSICAL) b.chainModify(4505, 4096); return U(); }
static Relay wiseGlassesBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.category == SPECIAL) b.chainModify(4505, 4096); return U(); }
static Relay poisonBarbBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_POISON) b.chainModify(4915, 4096); return U(); }
static Relay mysticWaterBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_WATER) b.chainModify(4915, 4096); return U(); }
static Relay miracleSeedBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_GRASS) b.chainModify(4915, 4096); return U(); }
// Sitrus Berry: Oran's rules with a quarter of base max HP
static Relay sitrusTryEat(Battle& b, HCtx& c) { Relay r = runEvent(b, E_TryHeal, c.target, -1, b.effect, Relay::num(T(b, c).baseMaxhp / 4.0)); if (!r.truthy()) return Relay::f(); return U(); }
static Relay sitrusEat(Battle& b, HCtx& c) { battleHeal(b, T(b, c).baseMaxhp / 4.0, -1, -1, EffRef(), false, false, false); return U(); }
// Life Orb (items.js + rnbmod's wrapper): x5324/4096 damage (the ModifyDamage chain); after the move (AfterMoveSecondarySelf: Sheer Force skips
// the event, useMove) 1/10 of the user's base max HP when the move was not a status move, hit someone else and the user is not being forced
// out, and rnbmod finds a damagedMons bit: not an intercepting Pursuit, not a move without the ROM's adjustdamage (S73: Super Fang; Nature's
// Madness, Ruination and the OHKO moves are refused), and some damage dealt (S237: a 0-damage hit, Endure or False Swipe at 1 HP, gives none;
// the Substitute and Disguise hits that would count are refused). (Its S132 / S193 / S184 cases need Symbiosis, Wandering Spirit, Ice Face.)
static Relay lifeOrbModifyDamage(Battle& b, HCtx& c) { (void)c; b.chainModify(5324, 4096); return U(); }
static Relay lifeOrbAfterMoveSecondarySelf(Battle& b, HCtx& c) {
  int user = c.target, target = c.source;   // runEvent('AfterMoveSecondarySelf', pokemon, target, move): onAfterMoveSecondarySelf(source, target, move)
  if (b.rnbPursuitIntercept || !b.hasActiveMove) return U();
  const ActiveMove& m = b.activeMove;
  switch (m.id) { case M_SUPERFANG: case M_NATURESMADNESS: case M_RUINATION: case M_GUILLOTINE: case M_HORNDRILL: case M_FISSURE: case M_SHEERCOLD: return U(); default: break; }
  if (!m.totalDamage) return U();
  if (user < 0 || user == target || m.category == STATUS || b.M(user).forceSwitchFlag) return U();
  battleDamage(b, b.M(user).baseMaxhp / 10.0, user, user, {EK_ITEM, (uint16_t)I_LIFEORB});
  return U(); }
// Leftovers: 1/16 of base max HP at the end of turn (rnbmod's Pickpocket repeat, S256: Pickpocket is refused)
static Relay leftoversResidual(Battle& b, HCtx& c) { battleHeal(b, T(b, c).baseMaxhp / 16.0, -1, -1, EffRef(), false, false, false); return U(); }
// Black Sludge (rnbmod C09 / S206: the R&B ROM's DoBattlerEndTurnEffects calls the item check at case 3 (ITEMS1) and again at cases 5, 7, ...,
// 17; only Leftovers and the Poison-type heal look at the call's arg4): a Poison type heals 1/16 once; anything else takes 1/8 at case 3 here and
// again in each of the 'rnbic' volatiles (cases 5-17, interleaved with the holder's own poison / toxic / burn / wrap ticks) that fieldEvent
// gives it for the Residual event: up to 8 ticks a turn
static Relay blackSludgeResidual(Battle& b, HCtx& c) {
  if (hasType(b, c.target, T_POISON)) battleHeal(b, T(b, c).baseMaxhp / 16.0, -1, -1, EffRef(), false, false, false);
  else battleDamage(b, T(b, c).baseMaxhp / 8.0, -1, -1, EffRef(), false, false, false, false);
  return U(); }
static Relay rnbicResidual(Battle& b, HCtx& c) {   // the rnbicN condition's onResidual (ROM case N)
  Mon& p = T(b, c); int r = c.target;
  if (!p.hp || p.item != I_BLACKSLUDGE || hasType(b, r, T_POISON) || ignoringItem(b, r)) return U();
  battleDamage(b, p.baseMaxhp / 8.0, r, r, {EK_ITEM, (uint16_t)I_BLACKSLUDGE});
  return U(); }
// Persim Berry: confusion; Rawst Berry: burn
static Relay persimUpdate(Battle& b, HCtx& c) { if (hasVol(b, c.target, C_CONFUSION)) eatItem(b, c.target); return U(); }
static Relay persimEat(Battle& b, HCtx& c) { removeVolatile(b, c.target, C_CONFUSION); return U(); }
static Relay rawstUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_BRN) eatItem(b, c.target); return U(); }
static Relay rawstEat(Battle& b, HCtx& c) { if (T(b, c).status == C_BRN) cureStatus(b, c.target); return U(); }
// Assault Vest: x1.5 SpD; the holder's status moves are disabled (not Me First)
static Relay assaultVestModifySpD(Battle& b, HCtx& c) { (void)c; b.chainModifyF(1.5); return U(); }
static Relay assaultVestDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int i = 0; i < p.nmoves; i++) if (DEX.moves[p.moves[i].id].category == STATUS && p.moves[i].id != M_MEFIRST) p.moves[i].disabled = true; return U(); }
static Relay blackGlassesBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_DARK) b.chainModify(4915, 4096); return U(); }
static Relay neverMeltIceBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_ICE) b.chainModify(4915, 4096); return U(); }
static Relay softSandBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_GROUND) b.chainModify(4915, 4096); return U(); }
// Rindo Berry (resist berry; rnbmod R5 S196: a hit on the holder's Substitute counts too, so hitSub never blocks): a super-effective Grass hit
// eats it inside the damage calc and halves the damage
static Relay rindoSourceModifyDamage(Battle& b, HCtx& c) {
  int holder = c.source;
  if (b.hasActiveMove && b.activeMove.type == T_GRASS && b.activeMove.typeMod[holder] > 0) { if (eatItem(b, holder)) { lxEndItem(b, holder, I_RINDOBERRY, LE_WEAKEN, -1); b.chainModifyF(0.5); } }
  return U(); }
// Weakness Policy (+ rnbmod R4 S189: not on a Disguise-absorbed hit; no Disguise in the supported set): a super-effective hit -> useItem (+2 Atk / SpA)
static Relay weaknessPolicyDamagingHit(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (m.fixedDamage < 0 && !DEX.moves[m.id].hasFixedDamage && !hasDamageCallback(m.id) && m.typeMod[c.target] > 0) useItem(b, c.target);   // !move.damage && !move.damageCallback
  return U(); }
static Relay chestoUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_SLP) eatItem(b, c.target); return U(); }
static Relay chestoEat(Battle& b, HCtx& c) { if (T(b, c).status == C_SLP) cureStatus(b, c.target); return U(); }
static Relay expertBeltModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.typeMod[c.source] > 0) b.chainModify(4915, 4096); return U(); }
static Relay evioliteModify(Battle& b, HCtx& c) { if (DEX.species[T(b, c).baseSpecies].nfe) b.chainModifyF(1.5); return U(); }

// ---------------------------------------------------------------- move callbacks
static Relay bugBiteHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source; ItemId it = b.M(target).item;
  if (b.M(source).hp && it && DEX.items[it].isBerry) {
    ItemId taken = takeItem(b, target, source);
    if (taken) {
      lxEndItem(b, target, it, LE_STEALEAT, source);
      Relay e = singleEvent(b, E_Eat, {EK_ITEM, it}, &b.M(target).itemState, source, source, effMove(M_BUGBITE), U());
      if (e.truthy()) runEvent(b, E_EatItem, source, source, effMove(M_BUGBITE), Relay::obj(it));
      bool hasEat = false; if (auto* hs = handlersOf({EK_ITEM, it})) for (auto& h : *hs) hasEat |= h.ev == E_Eat;
      if (hasEat) b.M(source).ateBerry = true;
    }
  }
  return U();
}
static Relay fakeOutTry(Battle& b, HCtx& c) { if (T(b, c).activeMoveActions > 1) return Relay::f(); return U(); }
static Relay wakeUpSlapHit(Battle& b, HCtx& c) { if (T(b, c).status == C_SLP) cureStatus(b, c.target); return U(); }
static Relay suckerPunchTry(Battle& b, HCtx& c) {
  int target = c.source;   // onTry(source, target): singleEvent('Try', move, null, pokemon, targets[0]) -> source arg = targets[0]
  int qi = willMove(b, target);
  if (qi < 0) return Relay::f();
  const Action& a = b.queue[qi];
  if (DEX.moves[a.move].category == STATUS && a.move != M_MEFIRST) return Relay::f();
  if (hasVol(b, target, C_MUSTRECHARGE)) return Relay::f();
  return U();
}
static Relay retaliateBasePower(Battle& b, HCtx& c) { if (b.side[c.target / 6].retalTimer == 1) b.chainModify(2); return U(); }
static Relay incinerateHit(Battle& b, HCtx& c) {
  Mon& p = T(b, c); ItemId it = p.item;
  if (it && (DEX.items[it].isBerry || DEX.items[it].isGem)) { p.item = I_NONE; p.itemState = EffState(); p.itemState.effectOrder = 0; lxEndItem(b, c.target, it, LE_INCINERATE, -1); }
  return U();
}
static Relay clearSmogHit(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < 7; k++) p.boosts[k] = 0; return U(); }   // moves.js clearsmog: target.clearBoosts() (+ '-clearboost', a line readLog does not read)
// Psych Up (moves.js psychup.onHit): the user takes the target's 7 stages ('-copyboost', a line readLog does not read). The crit-stage
// volatiles it also moves (Focus Energy, Laser Focus, Dragon Cheer, G-Max Chi Strike) cannot be on a mon here (their moves and the volatiles
// are refused); if one is, the run goes back to JS
static Relay psychUpHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source; if (source < 0) return U();
  for (int r : {source, target}) for (MoveId m : {M_DRAGONCHEER, M_FOCUSENERGY, M_LASERFOCUS}) if (hasVol(b, r, (Vid)(VMOVE | m))) { b.errors++; b.unsupported = "Psych Up with a crit-stage volatile"; return U(); }
  Mon& t = b.M(target); Mon& u = b.M(source); for (int k = 0; k < 7; k++) u.boosts[k] = t.boosts[k];
  return U(); }
static Relay restTry(Battle& b, HCtx& c) {
  Mon& p = T(b, c);
  if (p.status == C_SLP || hasAbility(b, c.target, A_COMATOSE)) return Relay::f();
  if (p.hp == p.maxhp) { b.logFailHeal++; lxFail(b, c.target, LF2_HEAL); return Relay::nul(); }
  if (hasAbility(b, c.target, A_INSOMNIA)) { lxFail(b, c.target, LF2_ABILITY, A_INSOMNIA); return Relay::nul(); }
  if (hasAbility(b, c.target, A_VITALSPIRIT)) { lxFail(b, c.target, LF2_ABILITY, A_VITALSPIRIT); return Relay::nul(); }
  return U();
}
static Relay restHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  Relay r = setStatus(b, target, C_SLP, source, effMove(M_REST), false, true, true);
  if (!r.truthy()) return r;
  Mon& p = b.M(target); p.statusState.time = 3; p.statusState.startTime = 3;
  battleHeal(b, p.maxhp, -1, -1, EffRef(), false, false, false);
  return U();
}
static Relay brickBreakTryHit(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }   // screens: no side conditions in the supported set
static Relay grassKnotTryHit(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }    // Dynamax only
// Knock Off (rnbmod: onAfterHit deleted; the item goes in the spreadMoveHit wrapper, moves.cpp rnbKnock): 1.5x if the target's item can be taken
static Relay knockOffBasePower(Battle& b, HCtx& c) {
  int target = c.source; Mon& t = b.M(target); ItemId it = t.item;
  Relay tk = singleEvent(b, E_TakeItem, {EK_ITEM, it}, &t.itemState, target, target, effMove(M_KNOCKOFF), Relay::obj(it));
  if (!tk.truthy()) return U();
  if (it) b.chainModifyF(1.5);
  return U(); }
static Relay knockOffAfterSubDamage(Battle& b, HCtx& c) {   // only through Substitute's TryPrimaryHit (Substitute is not in the supported set)
  int target = c.target, source = c.source; Mon& t = b.M(target);
  if (!t.item) return U(); ItemId it = takeItem(b, target, source); if (it) t.rnbKnockedOff = true; return U(); }
// Thousand Arrows: a Flying target that is immune to Ground takes neutral damage from its Flying type
static Relay thousandArrowsEffectiveness(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || b.activeMove.type != T_GROUND || c.target < 0) return U();
  if (!runImmunityType(b, c.target, T_GROUND, false)) { if (hasType(b, c.target, T_FLYING)) return Relay::num(0); }
  return U(); }
// Smack Down's volatile (Thousand Arrows adds it): grounds a Flying / Levitate mon; Fly / Bounce / Magnet Rise / Telekinesis are not in the supported set
static Relay smackDownStart(Battle& b, HCtx& c) {
  int p = c.target; bool applies = false;
  if (hasType(b, p, T_FLYING) || hasAbility(b, p, A_LEVITATE) || hasAbility(b, p, A_EELEVATE)) applies = true;
  if (hasItem(b, p, I_IRONBALL) || hasVol(b, p, (Vid)(VMOVE | M_INGRAIN))) applies = false;   // (Gravity: a field condition, none)
  if (removeVolatile(b, p, (Vid)(VMOVE | M_FLY)) || removeVolatile(b, p, (Vid)(VMOVE | M_BOUNCE))) { applies = true; cancelMove(b, p); removeVolatile(b, p, C_TWOTURNMOVE); }
  if (hasVol(b, p, (Vid)(VMOVE | M_MAGNETRISE))) { applies = true; deleteVol(b, p, (Vid)(VMOVE | M_MAGNETRISE)); }
  if (hasVol(b, p, (Vid)(VMOVE | M_TELEKINESIS))) { applies = true; deleteVol(b, p, (Vid)(VMOVE | M_TELEKINESIS)); }
  if (!applies) return Relay::f();
  b.trace1("-start " + monName(b, p) + " Smack Down");
  return U(); }
static Relay smackDownRestart(Battle& b, HCtx& c) {
  int p = c.target;
  if (removeVolatile(b, p, (Vid)(VMOVE | M_FLY)) || removeVolatile(b, p, (Vid)(VMOVE | M_BOUNCE))) { cancelMove(b, p); removeVolatile(b, p, C_TWOTURNMOVE); }
  return U(); }
// Morning Sun: heal(modify(maxhp, 0.5)) -> rnbmod's heal wrapper makes it floor(baseMaxhp / 2) (no weather in the supported set); at full HP
// '-fail heal' and NOT_FAIL
static Relay morningSunHit(Battle& b, HCtx& c) {
  int p = c.target;
  Relay h = battleHeal(b, b.modifyF(b.M(p).maxhp, 0.5), -1, -1, EffRef(), false, false, false);
  if (!h.truthy()) { b.logFailHeal++; b.trace1("-fail " + monName(b, p) + " heal"); lxFail(b, p, LF2_HEAL); return Relay::notFail(); }
  return Relay::t(); }
// Worry Seed: Truant / Insomnia fail before accuracy; a can't-suppress ability fails; the target's ability becomes Insomnia (and it wakes up)
static Relay worrySeedTryImmunity(Battle& b, HCtx& c) { AbilityId a = b.M(c.target).ability; if (a == A_TRUANT || a == A_INSOMNIA) return Relay::f(); return U(); }
static Relay worrySeedTryHit(Battle& b, HCtx& c) { if (DEX.abilities[b.M(c.target).ability].flags & AF_CANTSUPPRESS) return Relay::f(); return U(); }
static Relay worrySeedHit(Battle& b, HCtx& c) {
  int target = c.target; int old = setAbility(b, target, A_INSOMNIA);
  if (old < 0) return Relay::f();
  if (old == 0) return Relay::notFail();   // return oldAbility ('' : a falsy string)
  if (b.M(target).status == C_SLP) cureStatus(b, target);
  return U(); }
static Relay lowKickTryHit(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }      // Dynamax only
// ---- Protect / Detect / Endure / Defend Order (R&B: a +4 Protect, rnbmod) and the stall counter (conditions.js stall, moves.js protect)
// queue.willAct(): a move / switch / instaswitch action still queued (shift: triples)
static bool queueWillAct(const Battle& b) { for (int i = 0; i < b.nq; i++) { Choice k = b.queue[i].choice; if (k == CH_MOVE || k == CH_SWITCH || k == CH_INSTASWITCH) return true; } return false; }
// onPrepareHit(pokemon): !!this.queue.willAct() && this.runEvent('StallMove', pokemon)
static Relay stallingPrepareHit(Battle& b, HCtx& c) { if (!queueWillAct(b)) return Relay::f(); return runEvent(b, E_StallMove, c.target, -1, EffRef(), Relay::undef()); }
static Relay stallingHit(Battle& b, HCtx& c) { addVolatile(b, c.target, C_STALL); return U(); }   // onHit(pokemon): pokemon.addVolatile('stall')
static Relay stallStart(Battle& b, HCtx& c) { (void)b; c.st->counter = 2; c.st->hasCounter = true; return U(); }   // the ROM's 1/2, 1/4, 1/8, 1/256 (rnbmod.js stall)
// onStallMove: success 1 / counter (counter || 1: the checker's 'chance' die, "Protect 1/2"); a failure deletes the volatile (no End)
static Relay stallStallMove(Battle& b, HCtx& c) {
  int counter = c.st->hasCounter && c.st->counter ? c.st->counter : 1;
  bool ok = b.randomChance(1, counter);
  if (!ok) deleteVol(b, c.target, C_STALL);   // (c.st is gone from here)
  return Relay::b(ok); }
static Relay stallRestart(Battle& b, HCtx& c) { (void)b; if (c.st->hasCounter) c.st->counter = c.st->counter < 8 ? c.st->counter * 2 : 256; c.st->duration = 2; return U(); }
// the protect volatile's onTryHit (priority 3): checkMoveBypassesProtect (blocked: the move has the protect flag; no HitProtect handler is
// ported, so that event says yes); '-activate|target|move: Protect' (rnbmod's last-move-failed rule reads it as a miss); an Outrage lock in its
// first turn is reset (the lock itself is refused: c:lockedmove); NOT_FAIL
static Relay protectTryHit(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || !(b.activeMove.flags & F_PROTECT)) return U();
  b.logProtect++; b.trace1("-activate " + monName(b, c.target) + " move: Protect");
  if (c.source >= 0) { EffState* lm = getVol(b, c.source, C_LOCKEDMOVE); if (lm && lm->duration == 2) deleteVol(b, c.source, C_LOCKEDMOVE); }
  return Relay::notFail(); }
// the endure volatile's onDamage (priority -10): a move's (or confusion's) damage that would KO leaves 1 HP ('-activate|X|move: Endure')
static Relay endureDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c);
  if (effIsMoveLike(c.srcEff) && c.relay.k == Relay::NUM && c.relay.n >= t.hp) { b.trace1("-activate " + monName(b, c.target) + " move: Endure"); return Relay::num(t.hp - 1); }
  return U(); }

// callbacks implemented inline (moves.cpp / flow.cpp / mons.cpp), by (effect key, callback)
static const char* INLINE[] = {"m:wakeupslap|basePowerCallback", "m:lowkick|basePowerCallback", "m:pursuit|basePowerCallback", "m:pursuit|beforeTurnCallback",
  "m:bide|beforeMoveCallback", "c:partiallytrapped|durationCallback", "m:hiddenpower|onModifyType", "m:pursuit|onModifyMove", "mc:roost|onType", "m:rollout|basePowerCallback",
  "m:grassknot|basePowerCallback", "m:storedpower|basePowerCallback", "m:stompingtantrum|basePowerCallback", "m:eruption|basePowerCallback",
  "m:waterspout|basePowerCallback", "m:superfang|damageCallback", "m:payback|basePowerCallback",
  "m:explosion|onTryMove", "m:selfdestruct|onTryMove", "m:acrobatics|basePowerCallback"};
bool inlineCallbackImplemented(EffRef e, const std::string& cb) { std::string k = effKey(e) + "|" + cb; for (auto* s : INLINE) if (k == s) return true; return false; }

// WEATHER READERS: what the engine runs as its no-weather case. No weather ever starts on the engine (every weather move, ability and item
// is refused by the capability rule, and a snapshot with weather is refused: convert.js problems), so every handler below, which acts only
// under weather, is accepted as a no-op. PORTING WEATHER MEANS IMPLEMENTING EVERY ENTRY (engine/NOTES.md "Weather readers" has the same list):
//   WEATHER_READERS (registered as unreached): Thunder and Hurricane onModifyMove (rain: never miss; sun: 50% accuracy), Blizzard
//   onModifyMove (hail or snow: never misses), Weather Ball onModifyType and onModifyMove (the weather's type, 100 BP), Swift Swim
//   onModifySpe (x2 in rain: rnbmod's getStat('spe') replaces the ModifySpe event and mons.cpp getStatSpe skips its weather speed abilities);
//   no-weather branches written inline: Morning Sun's onHit (morningSunHit) and the heal wrapper's 1/2 for Synthesis / Moonlight / Morning Sun
//   (mons.cpp battleHeal: Cmd_recoverbasedonsunlight), the WeatherModifyDamage event (moves.cpp: no weather condition has handlers); and the
//   weather rocks (Damp / Heat / Smooth / Icy Rock: held but inert, no handlers of their own: the weather moves' durationCallback reads them).
//   Every other weather reader is refused (Chlorophyll, Sand Rush, Solar Power, Dry Skin, Synthesis, Solar Beam, Utility Umbrella, ...).
static const struct { EffKind k; uint16_t id; const char* cb; } WEATHER_READERS[] = {
  {EK_MOVE, M_THUNDER, "onModifyMove"}, {EK_MOVE, M_HURRICANE, "onModifyMove"}, {EK_MOVE, M_BLIZZARD, "onModifyMove"},
  {EK_MOVE, M_WEATHERBALL, "onModifyType"}, {EK_MOVE, M_WEATHERBALL, "onModifyMove"}, {EK_ABILITY, A_SWIFTSWIM, "onModifySpe"}};
void registerHandlers() {
  static bool done = false; if (done) return; done = true;
  auto S = [](CondId id, Ev e, HFn f) { reg(EK_STATUS, id, e, PRE_ON, f); };
  auto V = [](Vid id, Ev e, HFn f) { reg(EK_COND, id, e, PRE_ON, f); };
  auto A = [](AbilityId id, Ev e, HFn f) { reg(EK_ABILITY, id, e, PRE_ON, f); };
  auto I = [](ItemId id, Ev e, HFn f) { reg(EK_ITEM, id, e, PRE_ON, f); };
  auto M = [](MoveId id, Ev e, HFn f) { reg(EK_MOVE, id, e, PRE_ON, f); };
  // statuses
  S(C_SLP, E_Start, slpStart); S(C_SLP, E_BeforeMove, slpBeforeMove);
  S(C_PAR, E_Start, parStart); S(C_PAR, E_BeforeMove, parBeforeMove); regUnreached(EK_STATUS, C_PAR, "onModifySpe");   // rnbmod's getStat('spe') applies par itself
  S(C_FRZ, E_Start, frzStart); S(C_FRZ, E_BeforeMove, frzBeforeMove); S(C_FRZ, E_ModifyMove, frzModifyMove); S(C_FRZ, E_AfterMoveSecondary, frzAfterMoveSecondary); S(C_FRZ, E_DamagingHit, frzDamagingHit);
  S(C_PSN, E_Start, psnStart); S(C_PSN, E_Residual, psnResidual);
  S(C_TOX, E_Start, toxStart); S(C_TOX, E_SwitchIn, toxStart); S(C_TOX, E_Residual, toxResidual);
  S(C_BRN, E_Start, brnStart); S(C_BRN, E_Residual, brnResidual);
  // volatiles
  V(C_CONFUSION, E_Start, confusionStart); V(C_CONFUSION, E_End, noop); V(C_CONFUSION, E_BeforeMove, confusionBeforeMove);
  V(C_FLINCH, E_BeforeMove, flinchBeforeMove);
  V(C_PARTIALLYTRAPPED, E_Start, trapStart); V(C_PARTIALLYTRAPPED, E_Residual, trapResidual); V(C_PARTIALLYTRAPPED, E_End, noop); V(C_PARTIALLYTRAPPED, E_TrapPokemon, trapTrapPokemon);
  Vid bide = (Vid)(VMOVE | M_BIDE);
  regConst(EK_COND, bide, E_LockMove, PRE_ON, Relay::obj(M_BIDE)); V(bide, E_Start, bideStart); V(bide, E_Damage, bideDamage); V(bide, E_BeforeMove, bideBeforeMove);
  V(bide, E_MoveAborted, bideMoveAborted); V(bide, E_End, noop);
  V((Vid)(VMOVE | M_PURSUIT), E_BeforeSwitchOut, pursuitBeforeSwitchOut);
  V((Vid)(VMOVE | M_ROOST), E_Start, roostStart); V((Vid)(VMOVE | M_ROOST), E_End, roostEnd);
  Vid rollout = (Vid)(VMOVE | M_ROLLOUT);
  regConst(EK_COND, rollout, E_LockMove, PRE_ON, Relay::obj(M_ROLLOUT)); V(rollout, E_Start, rolloutStart); V(rollout, E_Residual, rolloutResidual);
  V((Vid)(VMOVE | M_SMACKDOWN), E_Start, smackDownStart); V((Vid)(VMOVE | M_SMACKDOWN), E_Restart, smackDownRestart);
  // Protect / Detect / Endure / Defend Order: the stall counter; the protect volatile (Detect and Defend Order add it too: their volatileStatus is
  // 'protect', so Defend Order's copied condition is never added); the endure volatile
  for (MoveId m : {M_PROTECT, M_DETECT, M_ENDURE, M_DEFENDORDER}) { M(m, E_PrepareHit, stallingPrepareHit); M(m, E_Hit, stallingHit); }
  V(C_STALL, E_Start, stallStart); V(C_STALL, E_StallMove, stallStallMove); V(C_STALL, E_Restart, stallRestart);
  V((Vid)(VMOVE | M_PROTECT), E_Start, noop); V((Vid)(VMOVE | M_PROTECT), E_TryHit, protectTryHit);   // (onStart: the '-singleturn' line)
  V((Vid)(VMOVE | M_ENDURE), E_Start, noop); V((Vid)(VMOVE | M_ENDURE), E_Damage, endureDamage);
  regUnreached(EK_COND, (Vid)(VMOVE | M_DEFENDORDER), "onStart"); regUnreached(EK_COND, (Vid)(VMOVE | M_DEFENDORDER), "onTryHit");
  // Helping Hand targets an adjacent ally: singles has none, so the move ends with '-fail [notarget]' in useMove before any hit step (moves.cpp):
  // neither its onTryHit nor its volatile can be reached
  regUnreached(EK_MOVE, M_HELPINGHAND, "onTryHit");
  for (const char* cb : {"onStart", "onRestart", "onBasePower"}) regUnreached(EK_COND, (Vid)(VMOVE | M_HELPINGHAND), cb);
  // abilities
  A(A_INTIMIDATE, E_Start, intimidateStart);
  A(A_EFFECTSPORE, E_DamagingHit, effectSporeDamagingHit);
  A(A_IRONBARBS, E_DamagingHit, ironBarbsDamagingHit);
  A(A_FLAMEBODY, E_DamagingHit, flameBodyDamagingHit); A(A_POISONPOINT, E_DamagingHit, poisonPointDamagingHit); A(A_STATIC, E_DamagingHit, staticDamagingHit);
  A(A_OBLIVIOUS, E_Update, obliviousUpdate); A(A_OBLIVIOUS, E_Immunity, obliviousImmunity); A(A_OBLIVIOUS, E_TryHit, obliviousTryHit); A(A_OBLIVIOUS, E_TryBoost, obliviousTryBoost);
  A(A_WATERVEIL, E_Update, waterVeilUpdate); A(A_WATERVEIL, E_SetStatus, waterVeilSetStatus);
  regConst(EK_ABILITY, A_SHELLARMOR, E_CriticalHit, PRE_ON, Relay::f());
  A(A_SHEERFORCE, E_ModifyMove, sheerForceModifyMove); A(A_SHEERFORCE, E_BasePower, sheerForceBasePower);
  A(A_INNERFOCUS, E_TryAddVolatile, innerFocusTryAddVolatile); A(A_INNERFOCUS, E_TryBoost, innerFocusTryBoost);
  A(A_LIMBER, E_Update, limberUpdate); A(A_LIMBER, E_SetStatus, limberSetStatus);
  A(A_SPEEDBOOST, E_Residual, speedBoostResidual);
  A(A_TECHNICIAN, E_BasePower, technicianBasePower); A(A_STRONGJAW, E_BasePower, strongJawBasePower);
  A(A_WATERABSORB, E_TryHit, waterAbsorbTryHit);
  A(A_SHEDSKIN, E_Residual, shedSkinResidual);
  A(A_DEFIANT, E_AfterEachBoost, defiantAfterEachBoost);
  A(A_AURABREAK, E_Start, noop); reg(EK_ABILITY, A_AURABREAK, E_TryPrimaryHit, PRE_ANY, auraBreakAnyTryPrimaryHit);
  A(A_REFRIGERATE, E_ModifyType, refrigerateModifyType); A(A_REFRIGERATE, E_BasePower, refrigerateBasePower);
  reg(EK_ABILITY, A_SOLIDROCK, E_ModifyDamage, PRE_SOURCE, solidRockSourceModifyDamage);
  A(A_POISONHEAL, E_Damage, poisonHealDamage);
  for (const auto& w : WEATHER_READERS) regUnreached(w.k, w.id, w.cb);   // (the weather readers: see the list above registerHandlers)
  regUnreached(EK_ABILITY, A_SUCTIONCUPS, "onDragOut");     // DragOut runs only for forced switches (Roar, Dragon Tail, Red Card...): refused by the capability rule
  A(A_GLUTTONY, E_Start, gluttonyFlag); A(A_GLUTTONY, E_Damage, gluttonyFlag);
  A(A_INSOMNIA, E_Update, insomniaUpdate); A(A_INSOMNIA, E_SetStatus, insomniaSetStatus); A(A_INSOMNIA, E_TryAddVolatile, insomniaTryAddVolatile);
  reg(EK_ABILITY, A_NOGUARD, E_Invulnerability, PRE_ANY, noGuardAnyInvulnerability); reg(EK_ABILITY, A_NOGUARD, E_Accuracy, PRE_ANY, noGuardAnyAccuracy);
  A(A_GUTS, E_ModifyAtk, gutsModifyAtk); A(A_SIMPLE, E_ChangeBoost, simpleChangeBoost);
  A(A_VITALSPIRIT, E_Update, insomniaUpdate); A(A_VITALSPIRIT, E_SetStatus, vitalSpiritSetStatus); A(A_VITALSPIRIT, E_TryAddVolatile, vitalSpiritTryAddVolatile);
  A(A_KEENEYE, E_TryBoost, keenEyeTryBoost); A(A_KEENEYE, E_ModifyMove, keenEyeModifyMove);
  A(A_STURDY, E_TryHit, sturdyTryHit); A(A_STURDY, E_Damage, sturdyDamage);
  A(A_BLAZE, E_ModifyAtk, blazeModify); A(A_BLAZE, E_ModifySpA, blazeModify);
  A(A_TORRENT, E_ModifyAtk, torrentModify); A(A_TORRENT, E_ModifySpA, torrentModify); A(A_SWARM, E_ModifyAtk, swarmModify); A(A_SWARM, E_ModifySpA, swarmModify);
  A(A_OVERGROW, E_ModifyAtk, overgrowModify); A(A_OVERGROW, E_ModifySpA, overgrowModify);
  A(A_RECKLESS, E_BasePower, recklessBasePower); A(A_MEGALAUNCHER, E_BasePower, megaLauncherBasePower);
  A(A_FURCOAT, E_ModifyDef, furCoatModifyDef); A(A_MARVELSCALE, E_ModifyDef, marvelScaleModifyDef);
  A(A_ROUGHSKIN, E_DamagingHit, ironBarbsDamagingHit);   // abilities.js roughskin = ironbarbs (contact: 1/8 of the attacker's base max HP)
  regUnreached(EK_ABILITY, A_QUICKFEET, "onModifySpe");   // rnbmod's getStat('spe') replaces the ModifySpe event and applies Quick Feet itself (getStatSpe)
  reg(EK_ABILITY, A_THICKFAT, E_ModifyAtk, PRE_SOURCE, thickFatSourceModify); reg(EK_ABILITY, A_THICKFAT, E_ModifySpA, PRE_SOURCE, thickFatSourceModify);
  // items
  I(I_ORANBERRY, E_Update, oranUpdate); I(I_ORANBERRY, E_TryEatItem, oranTryEat); I(I_ORANBERRY, E_Eat, oranEat);
  I(I_LEFTOVERS, E_Residual, leftoversResidual);
  I(I_LIFEORB, E_ModifyDamage, lifeOrbModifyDamage); I(I_LIFEORB, E_AfterMoveSecondarySelf, lifeOrbAfterMoveSecondarySelf);
  I(I_BLACKSLUDGE, E_Residual, blackSludgeResidual);
  for (CondId k : {C_RNBIC5, C_RNBIC7, C_RNBIC9, C_RNBIC11, C_RNBIC13, C_RNBIC15, C_RNBIC17}) V((Vid)k, E_Residual, rnbicResidual);
  I(I_PERSIMBERRY, E_Update, persimUpdate); I(I_PERSIMBERRY, E_Eat, persimEat); I(I_RAWSTBERRY, E_Update, rawstUpdate); I(I_RAWSTBERRY, E_Eat, rawstEat);
  I(I_ASSAULTVEST, E_ModifySpD, assaultVestModifySpD); I(I_ASSAULTVEST, E_DisableMove, assaultVestDisableMove);
  I(I_BLACKGLASSES, E_BasePower, blackGlassesBasePower); I(I_NEVERMELTICE, E_BasePower, neverMeltIceBasePower);
  I(I_SITRUSBERRY, E_Update, oranUpdate); I(I_SITRUSBERRY, E_TryEatItem, sitrusTryEat); I(I_SITRUSBERRY, E_Eat, sitrusEat);   // (onUpdate: the same 1/2 check)
  I(I_CHARCOAL, E_BasePower, charcoalBasePower); I(I_MYSTICWATER, E_BasePower, mysticWaterBasePower); I(I_MIRACLESEED, E_BasePower, miracleSeedBasePower);
  I(I_IAPAPABERRY, E_Update, iapapaUpdate); I(I_IAPAPABERRY, E_TryEatItem, iapapaTryEat); I(I_IAPAPABERRY, E_Eat, iapapaEat);
  I(I_LUMBERRY, E_AfterSetStatus, lumAfterSetStatus); I(I_LUMBERRY, E_Update, lumUpdate); I(I_LUMBERRY, E_Eat, lumEat);
  I(I_CHERIBERRY, E_Update, cheriUpdate); I(I_CHERIBERRY, E_Eat, cheriEat);
  I(I_EJECTBUTTON, E_AfterMoveSecondary, ejectButtonAMS);
  I(I_EXPERTBELT, E_ModifyDamage, expertBeltModifyDamage);
  I(I_EVIOLITE, E_ModifyDef, evioliteModify); I(I_EVIOLITE, E_ModifySpD, evioliteModify);
  I(I_FOCUSSASH, E_Damage, focusSashDamage);
  I(I_SOFTSAND, E_BasePower, softSandBasePower);
  I(I_MUSCLEBAND, E_BasePower, muscleBandBasePower); I(I_WISEGLASSES, E_BasePower, wiseGlassesBasePower); I(I_POISONBARB, E_BasePower, poisonBarbBasePower);
  reg(EK_ITEM, I_RINDOBERRY, E_ModifyDamage, PRE_SOURCE, rindoSourceModifyDamage); I(I_RINDOBERRY, E_Eat, noop);
  I(I_WEAKNESSPOLICY, E_DamagingHit, weaknessPolicyDamagingHit);
  I(I_CHESTOBERRY, E_Update, chestoUpdate); I(I_CHESTOBERRY, E_Eat, chestoEat);
  // moves
  M(M_BUGBITE, E_Hit, bugBiteHit); M(M_FAKEOUT, E_Try, fakeOutTry); M(M_WAKEUPSLAP, E_Hit, wakeUpSlapHit); M(M_LOWKICK, E_TryHit, lowKickTryHit);
  M(M_BRICKBREAK, E_TryHit, brickBreakTryHit); M(M_SUCKERPUNCH, E_Try, suckerPunchTry); M(M_RETALIATE, E_BasePower, retaliateBasePower);
  M(M_INCINERATE, E_Hit, incinerateHit); M(M_REST, E_Try, restTry); M(M_REST, E_Hit, restHit);
  M(M_BRINE, E_BasePower, brineBasePower); M(M_ROLLOUT, E_ModifyMove, rolloutModifyMove); M(M_ROLLOUT, E_AfterMove, rolloutAfterMove);
  M(M_KNOCKOFF, E_BasePower, knockOffBasePower); M(M_KNOCKOFF, E_AfterSubDamage, knockOffAfterSubDamage);
  M(M_GRASSKNOT, E_TryHit, grassKnotTryHit);
  M(M_THOUSANDARROWS, E_Effectiveness, thousandArrowsEffectiveness);
  M(M_MORNINGSUN, E_Hit, morningSunHit); M(M_CLEARSMOG, E_Hit, clearSmogHit); M(M_PSYCHUP, E_Hit, psychUpHit);
  M(M_WORRYSEED, E_TryImmunity, worrySeedTryImmunity); M(M_WORRYSEED, E_TryHit, worrySeedTryHit); M(M_WORRYSEED, E_Hit, worrySeedHit);
}

// ---------------------------------------------------------------- capability check
// Every callback the dex defines for an effect this fight can reach must be implemented (or explicitly unreachable); otherwise -> JS fallback.
static void checkEffect(EffRef e, const std::vector<std::string>& cbs, std::vector<std::string>& out) {
  for (auto& cb : cbs) if (!isImplemented(e, cb)) out.push_back(effKey(e) + " " + cb);
}
std::vector<std::string> capabilityProblems(const std::vector<int>& species, const std::vector<int>& abilities, const std::vector<int>& items, const std::vector<int>& moves);
// moves the engine has (capabilityProblems of the move alone is empty), by id: computed once at load (loadDex, under its lock). The used-moves
// rule lets a fight in although our side carries moves the engine lacks, as long as the plan never names them; Battle::choose refuses such a
// move whenever a run would still choose it (a goal option, a replay, anything), so that run falls back to JS.
static std::vector<uint8_t> MOVEOK;
void computeMoveSupport() { MOVEOK.assign(M_COUNT, 0); for (int m = 1; m < M_COUNT; m++) if (DEX.moves[m].exists) MOVEOK[m] = capabilityProblems({}, {}, {}, {m}).empty() ? 1 : 0; }
bool moveSupported(MoveId m) { return m < MOVEOK.size() && MOVEOK[m]; }
// a state's volatiles (a snapshot handed to the engine): each one's condition callbacks must be implemented (a mon mid-Fly / Dig, locked into a
// charge, a recharge or Outrage, a volatile from a move nobody in the parties has). The id resolves as Showdown's dex.conditions.getByID does: a
// condition, else a move's condition, an ability's, an item's (the Metronome item's volatile: the move has no condition). No ability / item
// condition is ported; a move without one gives a volatile with no callbacks (Showdown: a condition that does not exist), as in the engine.
std::vector<std::string> volatileProblems(const std::vector<std::string>& ids) {
  std::vector<std::string> out;
  auto at = [](const std::vector<std::string>& v, const std::string& id) { auto it = std::lower_bound(v.begin(), v.end(), id); return (it != v.end() && *it == id) ? (int)(it - v.begin()) + 1 : 0; };
  for (const std::string& id : ids) {
    if (int c = at(DEX.condIds, id)) { checkEffect({EK_COND, (uint16_t)c}, DEX.conds[c].cbNames, out); continue; }
    const int m = at(DEX.moveIds, id);
    if (m && DEX.moves[m].hasCondition) { checkEffect(effCond((Vid)(VMOVE | m)), DEX.moves[m].condCbNames, out); continue; }
    if (int a = at(DEX.abilityIds, id); a && DEX.abilities[a].hasCondition) { out.push_back("volatile " + id + " (the ability's condition: not ported)"); continue; }
    if (int i = at(DEX.itemIds, id); i && DEX.items[i].hasCondition) { out.push_back("volatile " + id + " (the item's condition: not ported)"); continue; }
    if (!m) out.push_back("volatile " + id + " (no such condition in the engine)");
  }
  return out;
}
std::vector<std::string> capabilityProblems(const std::vector<int>& species, const std::vector<int>& abilities, const std::vector<int>& items, const std::vector<int>& moves) {
  std::vector<std::string> out;
  (void)species;
  for (int a : abilities) if (a) checkEffect({EK_ABILITY, (uint16_t)a}, DEX.abilities[a].cbNames, out);
  for (int i : items) if (i) checkEffect({EK_ITEM, (uint16_t)i}, DEX.items[i].cbNames, out);
  // an ability's / item's own condition (a volatile under the ability's or item's id): the engine has no such volatile, so refused
  for (int a : abilities) if (a) for (auto& cb : DEX.abilities[a].condCbNames) out.push_back(effKey({EK_ABILITY, (uint16_t)a}) + " condition." + cb);
  for (int i : items) if (i) for (auto& cb : DEX.items[i].condCbNames) out.push_back(effKey({EK_ITEM, (uint16_t)i}) + " condition." + cb);
  std::vector<int> conds = {C_SLP, C_PAR, C_FRZ, C_PSN, C_TOX, C_BRN, C_CONFUSION, C_FLINCH};
  for (int m : moves) {
    if (!m) continue; const MoveData& d = DEX.moves[m];
    checkEffect(effMove(m), d.cbNames, out);
    if (!d.condCbNames.empty()) checkEffect(effCond((Vid)(VMOVE | m)), d.condCbNames, out);
    // a volatile that is another move's condition (Thousand Arrows -> Smack Down's): that condition's callbacks must be implemented
    auto vol = [&](Vid v) { if (!v) return; if (v & VMOVE) { if ((v & ~VMOVE) != m) checkEffect(effCond(v), DEX.moves[v & ~VMOVE].condCbNames, out); } else conds.push_back(v); };
    vol(d.volatileStatus); vol(d.selfVolatile); if (d.status) conds.push_back(d.status);
    for (auto& sc : d.subCbNames) out.push_back(effKey(effMove(m)) + " " + sc);   // a secondary's / self's own callback (Tri Attack's onHit...): none is ported
    if (d.flags & F_CANTUSETWICE) out.push_back(effKey(effMove(m)) + " cantusetwice flag");   // Gigaton Hammer / Blood Moon: runMove's hint + endTurn's disable
    for (auto& s : d.secondaries) { vol(s.volatileStatus); if (s.status) conds.push_back(s.status); }
    // a multi-hit range is ported (hitStepMoveHitLoop's hit-count die); Skill Link and Loaded Dice stay refused (capcore.js CORE)
    // recoil (moves.cpp hitStepMoveHitLoop: the ROM's max(1, floor(dealt * n / d)) + the R&B berry hold); what touches it and is not ported is
    // refused on its own (Rock Head, Shell Bell, Life Orb, Disguise, Soul-Heart, Flash Fire, Substitute, Emergency Exit / Wimp Out). Flare Blitz
    // stays refused: rnbmod S135 thaws a frozen target before its burn roll (secondaries), not ported
    if (m == M_FLAREBLITZ) out.push_back(effKey(effMove(m)) + " recoil + rnbmod's thaw before the burn roll");
    if (d.target == TG_ALL || d.target == TG_FOESIDE || d.target == TG_ALLYSIDE || d.target == TG_ALLYTEAM) out.push_back(effKey(effMove(m)) + " field/side target");
    if (d.forceSwitch || d.selfSwitchCopy || d.ohko || (d.flags & (F_CHARGE | F_RECHARGE | F_FUTUREMOVE))) out.push_back(effKey(effMove(m)) + " switch/charge/ohko/future");   // (a plain selfSwitch, U-turn, is ported)
    if (d.unmodelledData) out.push_back(effKey(effMove(m)) + " unmodelled move data");   // Body Press, Psyshock, Foul Play, Chip Away, Clanging Scales, Wish...
    if (m == M_WORRYSEED) checkEffect({EK_ABILITY, (uint16_t)A_INSOMNIA}, DEX.abilities[A_INSOMNIA].cbNames, out);   // the ability it gives
    if (d.willCrit >= 0 || d.ignoreAbility) out.push_back(effKey(effMove(m)) + " willCrit/ignoreAbility data");
    if (d.selfdestruct == 2) out.push_back(effKey(effMove(m)) + " selfdestruct ifHit data");   // (Final Gambit, Healing Wish, Lunar Dance: refused anyway)
    if (d.hasHeal && d.target != TG_SELF) out.push_back(effKey(effMove(m)) + " heal data on another target");
    { // several secondaries: the checker's PRNG patch has one 2-outcome die per random(100) only while they share one chance in (0, 100)
      int cs[8], nc = 0; auto add = [&](int ch) { if (ch <= 0 || ch >= 100) return; for (int i = 0; i < nc; i++) if (cs[i] == ch) return; if (nc < 8) cs[nc++] = ch; };
      for (auto& s : d.secondaries) add(s.chance); if (d.hasSelf) add(d.selfChance);
      if (nc > 1) out.push_back(effKey(effMove(m)) + " several secondary chances"); }
  }
  std::sort(conds.begin(), conds.end()); conds.erase(std::unique(conds.begin(), conds.end()), conds.end());
  for (int c : conds) checkEffect({c <= C_COUNT && (c == C_SLP || c == C_PAR || c == C_FRZ || c == C_PSN || c == C_TOX || c == C_BRN) ? EK_STATUS : EK_COND, (uint16_t)c}, DEX.conds[c].cbNames, out);
  return out;
}
}  // namespace rnb
