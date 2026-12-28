// Ability handlers, part 2 (and the four terrains): one C++ function per Showdown callback, as patched by rnbmod.js. effects.cpp has the first part
// and the capability check; registerAbilities2 is called at the end of its registerHandlers.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Mon& T(Battle& b, HCtx& c) { return b.M(c.target); }
static Relay U() { return Relay::undef(); }

// ---------------------------------------------------------------- terrains
// The terrain is field.terrain / terrainState (mons.cpp setTerrain / clearTerrain; events.cpp findTerrainHandlers). Its other readers: Surge Surfer
// (mons.cpp getStatSpe), Grass Pelt, the seeds (eff_items.cpp).
static bool groundedHere(Battle& b, int r) { return isGrounded(b, r) > 0 && !semiInvulnerable(b, r); }
static Relay electricSetStatus(Battle& b, HCtx& c) { return (int)c.relay.n == C_SLP && groundedHere(b, c.target) ? Relay::f() : U(); }   // (-activate: log only)
static Relay electricTryAddVolatile(Battle& b, HCtx& c) { if (!groundedHere(b, c.target)) return U(); return (Vid)c.relay.n == (Vid)(VMOVE | M_YAWN) ? Relay::nul() : U(); }
static Relay mistySetStatus(Battle& b, HCtx& c) { return groundedHere(b, c.target) ? Relay::f() : U(); }
static Relay mistyTryAddVolatile(Battle& b, HCtx& c) { if (!groundedHere(b, c.target)) return U(); return (Vid)c.relay.n == (Vid)C_CONFUSION ? Relay::nul() : U(); }
template <int TY> static Relay terrainBasePower(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == TY && groundedHere(b, c.target)) b.chainModifyF(1.5); return U(); }   // R&B: 1.5x
static Relay grassyBasePower(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (m.type == T_GRASS && groundedHere(b, c.target)) { b.chainModifyF(1.5); return U(); }
  if ((m.id == M_EARTHQUAKE || m.id == M_BULLDOZE || m.id == M_MAGNITUDE) && groundedHere(b, c.source)) { b.chainModifyF(0.5); return U(); }
  if (m.type == T_GRASS && isGrounded(b, c.target) > 0) b.chainModify(5325, 4096);   // Showdown's own clause: a grounded semi-invulnerable user
  return U(); }
static Relay mistyBasePower(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == T_DRAGON && groundedHere(b, c.source)) b.chainModifyF(0.5); return U(); }
static Relay grassyResidual(Battle& b, HCtx& c) { if (groundedHere(b, c.target)) battleHeal(b, T(b, c).baseMaxhp / 16.0, c.target, c.target, EffRef(), true, true, false, false); return U(); }
static Relay psychicTryHit(Battle& b, HCtx& c) {
  if (b.hasActiveMove && (b.activeMove.priority <= 0.1 || b.activeMove.target == TG_SELF)) return U();
  if (semiInvulnerable(b, c.target) || c.target / 6 == c.source / 6) return U();
  if (isGrounded(b, c.target) <= 0) return U();
  return Relay::nul(); }
static Relay surgeStart(Battle& b, HCtx& c) {
  const AbilityId a = (AbilityId)b.effect.id; const MoveId t = a == A_ELECTRICSURGE ? M_ELECTRICTERRAIN : a == A_GRASSYSURGE ? M_GRASSYTERRAIN : a == A_MISTYSURGE ? M_MISTYTERRAIN : M_PSYCHICTERRAIN;
  setTerrain(b, (Vid)(VMOVE | t), c.target, {EK_ABILITY, a}); return U(); }
static Relay grassPeltModifyDef(Battle& b, HCtx& c) { (void)c; if (isTerrain(b, M_GRASSYTERRAIN)) b.chainModifyF(1.5); return U(); }

// ---------------------------------------------------------------- stat-drop guards
static bool effSecondaries(Battle& b, EffRef e) {   // effect.secondaries (a move's, unless Sheer Force deleted them on the active move)
  if (e.k != EK_MOVE) return false;
  if (b.hasActiveMove && b.activeMove.id == e.id && b.activeMove.secondariesDeleted) return false;
  return DEX.moves[e.id].hasSecondaries; }
static Relay clearBodyTryBoost(Battle& b, HCtx& c) {   // Clear Body, White Smoke, Full Metal Body
  if (c.source >= 0 && c.target == c.source) return U();
  Boosts* bo = (Boosts*)c.relay.p; if (!bo) return U(); bool msg = false;
  for (int k = 0; k < 7; k++) if (bo->get(k) < 0) { bo->del(k); msg = true; }
  if (msg && !effSecondaries(b, c.srcEff) && !(c.srcEff.k == EK_COND && c.srcEff.id == (Vid)(VMOVE | M_OCTOLOCK)) && !(c.srcEff.k == EK_MOVE && c.srcEff.id == M_OCTOLOCK)) lxFail(b, c.target, LF2_UNBOOST, b.effect.id);
  return U(); }
// Scrappy: Normal / Fighting moves hit Ghosts; Intimidate's drop is removed (intimidateStart: that effect is Intimidate itself)
static Relay scrappyModifyMove(Battle& b, HCtx& c) { (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove;
  if (m.ignoreImmunity <= 0) m.ignoreImmunity = 2;
  if (m.ignoreImmunity != 1) m.scrappy = true;
  return U(); }
static Relay scrappyTryBoost(Battle& b, HCtx& c) { Boosts* bo = (Boosts*)c.relay.p;
  if (bo && c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE && bo->get(ATK)) { bo->del(ATK); lxFail(b, c.target, LF2_UNBOOST_ATK, A_SCRAPPY); }
  return U(); }
static Relay competitiveAfterEachBoost(Battle& b, HCtx& c) {   // rnbmod C17: a player's never triggers
  if (c.target < 0 || c.target / 6 == 0 || c.source < 0 || c.source / 6 == c.target / 6) return U();
  const Boosts* bo = (const Boosts*)c.relay.p; bool lowered = false;
  if (bo) for (int i = 0; i < bo->n; i++) lowered |= bo->val[i] < 0;
  if (lowered) { Boosts up; up.add(SPA, 2); battleBoost(b, up, c.target, c.target, EffRef(), false, true, true, true, false); }
  return U(); }
// ---------------------------------------------------------------- reactions to a hit
static bool contact(Battle& b, int att, int def) { return checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, att, def); }
static Relay cursedBodyDamagingHit(Battle& b, HCtx& c) {
  if (c.source < 0 || hasVol(b, c.source, (Vid)(VMOVE | M_DISABLE)) || !b.hasActiveMove) return U();
  if ((DEX.moves[b.activeMove.id].flags & F_FUTUREMOVE) || b.activeMove.id == M_STRUGGLE) return U();
  if (b.randomChance(3, 10)) addVolatile(b, c.source, (Vid)(VMOVE | M_DISABLE), c.holder, EffRef(), true, false);
  return U(); }
static Relay poisonTouchSourceDamagingHit(Battle& b, HCtx& c) {
  if (hasAbility(b, c.target, A_SHIELDDUST) || hasItem(b, c.target, I_COVERTCLOAK)) return U();
  if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, c.target, c.source) && b.randomChance(3, 10)) trySetStatus(b, c.target, C_PSN, c.source, EffRef());
  return U(); }
static Relay weakArmorDamagingHit(Battle& b, HCtx& c) {
  if (b.hasActiveMove && b.activeMove.category == PHYSICAL) { Boosts bo; bo.add(DEF, -1); bo.add(SPE, 2); battleBoost(b, bo, c.target, c.target, EffRef(), false, false, true, true, false); }
  return U(); }
static Relay voltAbsorbTryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.type != T_ELECTRIC) return U();
  if (!battleHeal(b, T(b, c).baseMaxhp / 4.0, -1, -1, EffRef(), false, false, false).truthy()) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_VOLTABSORB}); }
  return Relay::nul(); }
static Relay shieldDustModifySecondaries(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && DEX.moves[b.activeMove.id].romSheerForce == 0) return U(); return Relay::obj(1); }   // rnbmod: a ROM move without the Sheer Force flag gets through
// ---------------------------------------------------------------- status, damage
static Relay magicGuardDamage(Battle& b, HCtx& c) { (void)b;
  const EffRef e = c.srcEff;
  if (e.k == EK_MOVE || (e.k == EK_PSEUDO && e.id == PS_CONFUSED)) return U();
  if (e.k == EK_COND && e.id == (Vid)(VMOVE | M_POWDER)) return U();                                                          // A017
  if (e.k == EK_ABILITY && (e.id == A_INNARDSOUT || e.id == A_ROUGHSKIN || e.id == A_IRONBARBS)) return U();                 // A017, S230
  return Relay::f(); }
static Relay naturalCureSwitchOut(Battle& b, HCtx& c) { Mon& p = T(b, c); if (!p.status) return U(); lxCure(b, c.target, p.status, {EK_ABILITY, (uint16_t)A_NATURALCURE}, true); clearStatus(b, c.target); return U(); }   // (CheckShow: messages only)
static Relay synchronizeAfterSetStatus(Battle& b, HCtx& c) {
  if (c.source < 0 || c.source == c.target) return U();
  if (c.srcEff.id == (Vid)(VMOVE | M_TOXICSPIKES) && c.srcEff.k == EK_COND) return U();
  if (c.srcEff.k == EK_MOVE && c.srcEff.id == M_TOXICSPIKES) return U();
  const CondId st = (CondId)(int)c.relay.n; if (st == C_SLP || st == C_FRZ) return U();
  trySetStatus(b, c.source, st, c.target, {EK_PSEUDO, (uint16_t)(PS_SYNC + st)}); return U(); }
// ---------------------------------------------------------------- trapping (tryTrap(true): trapped = 'hidden')
static void tryTrapHidden(Battle& b, int r) { if (!runStatusImmunity(b, r, "trapped", false)) return; if (!b.M(r).trapped) b.M(r).trapped = 2; }
static bool trapsFoe(Battle& b, AbilityId a, int r, bool maybe) { (void)maybe;   // (knownType is always true here)
  return a == A_SHADOWTAG ? !hasAbility(b, r, A_SHADOWTAG) : a == A_ARENATRAP ? isGrounded(b, r) > 0 : hasType(b, r, T_STEEL); }
static Relay abilTrap(Battle& b, HCtx& c) { if (c.holder >= 0 && isAdjacent(b, c.target, c.holder) && trapsFoe(b, (AbilityId)b.effect.id, c.target, false)) tryTrapHidden(b, c.target); return U(); }
static Relay abilMaybeTrap(Battle& b, HCtx& c) { const int src = c.source >= 0 ? c.source : c.holder; if (src >= 0 && isAdjacent(b, c.target, src) && trapsFoe(b, (AbilityId)b.effect.id, c.target, true)) T(b, c).maybeTrapped = 1; return U(); }

bool inlineAbil2(EffRef e, const std::string& cb) {
  const std::string k = effKey(e) + "|" + cb;
  static const char* const L[] = {
    "mc:electricterrain|durationCallback", "mc:grassyterrain|durationCallback", "mc:mistyterrain|durationCallback", "mc:psychicterrain|durationCallback",   // mons.cpp setTerrain
    "mc:electricterrain|onFieldStart", "mc:grassyterrain|onFieldStart", "mc:mistyterrain|onFieldStart", "mc:psychicterrain|onFieldStart",               // (its log lines)
    "mc:electricterrain|onFieldEnd", "mc:grassyterrain|onFieldEnd", "mc:mistyterrain|onFieldEnd", "mc:psychicterrain|onFieldEnd",
    "a:naturalcure|onCheckShow",   // showCure: which -curestatus lines are printed in doubles
    "a:surgesurfer|onModifySpe",   // rnbmod's getStat('spe'): mons.cpp getStatSpe
  };
  for (const char* s : L) if (k == s) return true;
  return false;
}
void registerAbilities2() {
  auto A = [](AbilityId a, Ev e, HFn f) { reg(EK_ABILITY, a, e, PRE_ON, f); };
  auto F = [](MoveId m, Ev e, HFn f) { reg(EK_COND, (uint16_t)(VMOVE | m), e, PRE_ON, f); };
  F(M_ELECTRICTERRAIN, E_SetStatus, electricSetStatus); F(M_ELECTRICTERRAIN, E_TryAddVolatile, electricTryAddVolatile); F(M_ELECTRICTERRAIN, E_BasePower, terrainBasePower<T_ELECTRIC>);
  F(M_GRASSYTERRAIN, E_BasePower, grassyBasePower); F(M_GRASSYTERRAIN, E_Residual, grassyResidual);
  F(M_MISTYTERRAIN, E_SetStatus, mistySetStatus); F(M_MISTYTERRAIN, E_TryAddVolatile, mistyTryAddVolatile); F(M_MISTYTERRAIN, E_BasePower, mistyBasePower);
  F(M_PSYCHICTERRAIN, E_TryHit, psychicTryHit); F(M_PSYCHICTERRAIN, E_BasePower, terrainBasePower<T_PSYCHIC>);
  for (AbilityId a : {A_ELECTRICSURGE, A_GRASSYSURGE, A_MISTYSURGE, A_PSYCHICSURGE}) A(a, E_Start, surgeStart);
  A(A_GRASSPELT, E_ModifyDef, grassPeltModifyDef);
  auto X = [](AbilityId a, Ev e, Pre p, HFn f) { reg(EK_ABILITY, a, e, p, f); };
  for (AbilityId a : {A_CLEARBODY, A_WHITESMOKE, A_FULLMETALBODY}) A(a, E_TryBoost, clearBodyTryBoost);
  A(A_SCRAPPY, E_ModifyMove, scrappyModifyMove); A(A_SCRAPPY, E_TryBoost, scrappyTryBoost);
  A(A_COMPETITIVE, E_AfterEachBoost, competitiveAfterEachBoost);
  A(A_CURSEDBODY, E_DamagingHit, cursedBodyDamagingHit); X(A_POISONTOUCH, E_DamagingHit, PRE_SOURCE, poisonTouchSourceDamagingHit); A(A_WEAKARMOR, E_DamagingHit, weakArmorDamagingHit);
  A(A_VOLTABSORB, E_TryHit, voltAbsorbTryHit); A(A_SHIELDDUST, E_ModifySecondaries, shieldDustModifySecondaries);
  A(A_MAGICGUARD, E_Damage, magicGuardDamage); A(A_NATURALCURE, E_SwitchOut, naturalCureSwitchOut); A(A_SYNCHRONIZE, E_AfterSetStatus, synchronizeAfterSetStatus);
  for (AbilityId a : {A_SHADOWTAG, A_ARENATRAP, A_MAGNETPULL}) { X(a, E_TrapPokemon, PRE_FOE, abilTrap); X(a, E_MaybeTrapPokemon, PRE_FOE, abilMaybeTrap); }
}
}  // namespace rnb
