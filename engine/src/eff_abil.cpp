// Ability handlers, part 2 (and the four terrains): one C++ function per Showdown callback, as patched by rnbmod.js. effects.cpp has the first part
// and the capability check; registerAbilities2 is called at the end of its registerHandlers.
#include <deque>
#include <mutex>
#include <cstring>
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

// ---------------------------------------------------------------- batch 2: short ports
static Relay selfBoost(Battle& b, int stat, int n) { Boosts bo; bo.add(stat, n); return battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false); }   // this.boost({stat: n}) on the event's target
static bool needCond(Battle& b, MoveId m) { if (handlersOf(effCond((Vid)(VMOVE | m)))->size()) return true; b.errors++; b.unsupported = "a volatile the engine lacks"; return false; }
static bool sunny(Battle& b) { return b.weather == C_SUNNYDAY || b.weather == C_DESOLATELAND; }
static int amType(Battle& b) { return b.hasActiveMove ? b.activeMove.type : 0; }
static void immuneFrom(Battle& b, int r) { b.logImmune++; lxImmune(b, r, b.effect); }
static bool yawnOf(HCtx& c) { return (Vid)(int)c.relay.n == (Vid)(VMOVE | M_YAWN); }
static bool poisonSt(int st) { return st == C_PSN || st == C_TOX; }
// base power: 1.5x of a type (R&B: Steelworker is a base power modifier), the partner's boosts (rnbmod: not once the holder is KO'd by this move)
static Relay steelworkerBasePower(Battle& b, HCtx& c) { (void)c; if (amType(b) == T_STEEL) b.chainModifyF(1.5); return U(); }
static bool dyingNow(Battle& b, int r) { return r >= 0 && (b.rnbDying >> b.bid(r) & 1); }
static Relay allyBasePower(Battle& b, HCtx& c) {   // Steely Spirit, Power Spot, Battery (c.target: the attacker)
  if (c.holder < 0 || dyingNow(b, c.holder) || !b.hasActiveMove) return U();
  const AbilityId a = (AbilityId)b.effect.id;
  if (a == A_STEELYSPIRIT) { if (b.activeMove.type == T_STEEL) b.chainModifyF(1.5); }
  else if (c.target != c.holder && (a == A_POWERSPOT || b.activeMove.category == SPECIAL)) b.chainModify(5324, 4096);
  return U(); }
static Relay fluffySourceBasePower(Battle& b, HCtx& c) { double m = 1; if (checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, c.target, c.source)) m *= 0.5; if (amType(b) == T_FIRE) m *= 2; if (m != 1) b.chainModifyF(m); return U(); }
static Relay heatproofSourceBasePower(Battle& b, HCtx& c) { (void)c; if (amType(b) == T_FIRE) b.chainModifyF(0.5); return U(); }
static Relay heatproofDamage(Battle& b, HCtx& c) { (void)b; return c.srcEff.k == EK_STATUS && c.srcEff.id == C_BRN ? Relay::num(c.relay.n / 2) : U(); }
static Relay sandForceBasePower(Battle& b, HCtx& c) { (void)c; const int t = amType(b); if (b.weather == C_SANDSTORM && (t == T_ROCK || t == T_GROUND || t == T_STEEL)) b.chainModify(5324, 4096); return U(); }
static Relay auraBasePower(Battle& b, HCtx& c) {   // Dark Aura, Fairy Aura: onAnyBasePower
  const AbilityId a = (AbilityId)b.effect.id; if (c.source == c.target || !b.hasActiveMove || b.activeMove.category == STATUS || b.activeMove.type != (a == A_DARKAURA ? T_DARK : T_FAIRY)) return U();
  ActiveMove& m = b.activeMove; if (m.auraBooster < 0 || !hasAbility(b, m.auraBooster, a)) m.auraBooster = (int8_t)c.holder;
  if (m.auraBooster == c.holder) b.chainModify(m.hasAuraBreak ? 3072 : 5447, 4096);
  return U(); }
// stats
static Relay hustleModifyAtk(Battle& b, HCtx& c) { return Relay::num(b.modifyF((int)c.relay.n, 1.5)); }
static Relay defeatistModify(Battle& b, HCtx& c) { const Mon& p = T(b, c); if (p.hp * 2 <= p.maxhp) b.chainModifyF(0.5); return U(); }
static Relay solarPowerModifySpA(Battle& b, HCtx& c) { if (sunny(b) && !hasItem(b, c.target, I_UTILITYUMBRELLA)) b.chainModifyF(1.5); return U(); }
static Relay solarPowerResidual(Battle& b, HCtx& c) {   // rnbmod: the weather damage runs with the holder's end-of-turn abilities
  if (!b.weather || !T(b, c).hp || !sunny(b) || hasItem(b, c.target, I_UTILITYUMBRELLA)) return U();
  battleDamage(b, T(b, c).baseMaxhp / 8.0, c.target, c.target, EffRef(), false, true, true, false); return U(); }
static Relay plusMinusModifySpA(Battle& b, HCtx& c) { const int p = b.partner(c.target); if (p >= 0 && b.M(p).hp > 0 && (hasAbility(b, p, A_MINUS) || hasAbility(b, p, A_PLUS))) b.chainModifyF(1.5); return U(); }
static Relay unawareAnyModifyBoost(Battle& b, HCtx& c) {   // c.target: the mon whose stage is read
  Boosts* bo = (Boosts*)c.relay.p; const int me = c.holder; if (!bo || me == c.target) return U();
  auto z = [&](int k) { for (int i = 0; i < bo->n; i++) if (bo->stat[i] == k) bo->val[i] = 0; };
  if (me == b.activePokemon && c.target == b.activeTarget) { z(DEF); z(SPD); z(EVA); }
  if (c.target == b.activePokemon && me == b.activeTarget) { z(ATK); z(DEF); z(SPA); z(ACC); }
  return U(); }
// damage
static Relay fullHpSourceModifyDamage(Battle& b, HCtx& c) { if (c.source >= 0 && b.M(c.source).hp >= b.M(c.source).maxhp) b.chainModifyF(0.5); return U(); }   // Multiscale, Shadow Shield
static Relay filterSourceModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.typeMod[c.source] > 0) b.chainModifyF(0.75); return U(); }        // Filter, Prism Armor
static Relay friendGuardAnyModifyDamage(Battle& b, HCtx& c) { if (c.source != c.holder && c.source >= 0 && c.source / 6 == c.holder / 6) b.chainModifyF(0.75); return U(); }
// a hit's reactions
template <int S, int N> static Relay boostOnHit(Battle& b, HCtx& c) { (void)c; selfBoost(b, S, N); return U(); }
template <int S, int N, int T1, int T2, int T3> static Relay boostOnTypes(Battle& b, HCtx& c) { (void)c; const int t = amType(b); if (t == T1 || t == T2 || t == T3) selfBoost(b, S, N); return U(); }
static Relay gooeyDamagingHit(Battle& b, HCtx& c) { if (contact(b, c.source, c.target)) { Boosts bo; bo.add(SPE, -1); battleBoost(b, bo, c.source, c.target, EffRef(), true, false, true, true, false); } return U(); }
static Relay cuteCharmDamagingHit(Battle& b, HCtx& c) { if (contact(b, c.source, c.target) && b.randomChance(3, 10) && needCond(b, M_ATTRACT)) addVolatile(b, c.source, (Vid)(VMOVE | M_ATTRACT), c.holder, EffRef(), true, false); return U(); }
static Relay perishBodyDamagingHit(Battle& b, HCtx& c) {
  if (!contact(b, c.source, c.target) || hasVol(b, c.source, (Vid)(VMOVE | M_PERISHSONG)) || !needCond(b, M_PERISHSONG)) return U();
  addVolatile(b, c.source, (Vid)(VMOVE | M_PERISHSONG)); addVolatile(b, c.target, (Vid)(VMOVE | M_PERISHSONG)); return U(); }
static Relay sandSpitDamagingHit(Battle& b, HCtx& c) { setWeather(b, C_SANDSTORM, c.target, {EK_ABILITY, (uint16_t)A_SANDSPIT}); return U(); }
static Relay innardsOutDamagingHit(Battle& b, HCtx& c) {
  if (T(b, c).hp) return U(); double d = c.relay.k == Relay::NUM ? c.relay.n : 0; if (b.hasActiveMove) d += b.activeMove.totalDamage;
  if (b.hasActiveMove && b.activeMove.isBideRelease) d = 0;   // (its move object has no totalDamage: NaN, a -damage line without damage)
  battleDamage(b, d, c.source, c.target, EffRef(), false, true, true, false); return U(); }
static Relay rattledAfterBoost(Battle& b, HCtx& c) { const Boosts* bo = (const Boosts*)c.relay.p; if (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE && bo && bo->get(ATK)) selfBoost(b, SPE, 1); return U(); }
static Relay steadfastFlinch(Battle& b, HCtx& c) { (void)c; selfBoost(b, SPE, 1); return U(); }
// immunities to moves
static Relay sapSipperTryHit(Battle& b, HCtx& c) { if (c.target == c.source || amType(b) != T_GRASS) return U(); if (!selfBoost(b, ATK, 1).truthy()) immuneFrom(b, c.target); return Relay::nul(); }
static Relay sapSipperAllyTryHitSide(Battle& b, HCtx& c) {
  if (c.source == c.holder || c.target < 0 || c.source < 0 || c.target / 6 != c.source / 6 || amType(b) != T_GRASS) return U();
  Boosts bo; bo.add(ATK, 1); battleBoost(b, bo, c.holder, -1, EffRef(), false, false, true, false, false); return U(); }
static Relay soundproofTryHit(Battle& b, HCtx& c) { if (c.target == c.source || !b.hasActiveMove || !(b.activeMove.flags & F_SOUND)) return U(); immuneFrom(b, c.target); return Relay::nul(); }
static Relay soundproofAllyTryHitSide(Battle& b, HCtx& c) { if (b.hasActiveMove && (b.activeMove.flags & F_SOUND)) immuneFrom(b, c.holder); return U(); }
static Relay bulletproofTryHit(Battle& b, HCtx& c) { if (!b.hasActiveMove || !(b.activeMove.flags & F_BULLET)) return U(); immuneFrom(b, c.target); return Relay::nul(); }
static Relay wonderGuardTryHit(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || c.target == c.source || b.activeMove.category == STATUS || b.activeMove.id == M_STRUGGLE) return U();
  const ActiveMove& m = b.activeMove;
  if (runEffectiveness(b, c.target, m) <= 0 || !runImmunityType(b, c.target, m.type, false, m.ignoreImmunity, DEX.moves[m.id].ignoreImmunityTypes | (m.scrappy ? 1u << T_FIGHTING | 1u << T_NORMAL : 0))) { immuneFrom(b, c.target); return Relay::nul(); }
  return U(); }
static Relay dazzlingFoeTryMove(Battle& b, HCtx& c) {   // onFoeTryMove(target = the user, source = its target)
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove; const int h = c.holder;
  if (m.target == TG_FOESIDE || (m.target == TG_ALL && m.id != M_PERISHSONG && m.id != M_FLOWERSHIELD && m.id != M_ROTOTILLER)) return U();
  if (((c.source >= 0 && c.source / 6 == h / 6) || m.target == TG_ALL) && m.priority > 0.1) { lxAttr(b, LA_STILL); b.logCant++; hkLogX(b, LX_CANT, hkRef(b, h), LC_DAZZLING, m.id, hkRef(b, c.target)); return Relay::f(); }
  return U(); }
// Damp: Explosion and its kin fail before the user faints; no Aftermath
static Relay dampAnyTryMove(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) return U(); const MoveId m = b.activeMove.id;
  if (m != M_EXPLOSION && m != M_SELFDESTRUCT && m != M_MISTYEXPLOSION && m != M_MINDBLOWN) return U();
  lxAttr(b, LA_STILL); b.logCant++; hkLogX(b, LX_CANT, hkRef(b, c.holder), LC_DAMP, m, hkRef(b, c.target)); return Relay::f(); }
static Relay dampAnyDamage(Battle& b, HCtx& c) { (void)b; return c.srcEff.k == EK_ABILITY && c.srcEff.id == A_AFTERMATH ? Relay::f() : U(); }
// status guards
static void immuneIfStatus(Battle& b, HCtx& c) { if (effStatus(c.srcEff)) immuneFrom(b, c.target); }
static Relay immunityUpdate(Battle& b, HCtx& c) { if (poisonSt(T(b, c).status)) cureStatus(b, c.target); return U(); }                                             // Immunity, Pastel Veil
static Relay immunitySetStatus(Battle& b, HCtx& c) { if (!poisonSt((int)c.relay.n)) return U(); immuneIfStatus(b, c); return Relay::f(); }
static Relay pastelAllySetStatus(Battle& b, HCtx& c) { (void)b; return poisonSt((int)c.relay.n) ? Relay::f() : U(); }
static void pastelCure(Battle& b, int h) { int l[2]; const int n = b.alliesAndSelf(h / 6, l); for (int i = 0; i < n; i++) if (poisonSt(b.M(l[i]).status)) cureStatus(b, l[i]); }
static Relay pastelStart(Battle& b, HCtx& c) { pastelCure(b, c.target); return U(); }
static Relay pastelAnySwitchIn(Battle& b, HCtx& c) { pastelCure(b, c.holder); return U(); }
static Relay magmaArmorUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_FRZ) cureStatus(b, c.target); return U(); }
static Relay leafGuardSetStatus(Battle& b, HCtx& c) { if (!sunny(b) || hasItem(b, c.target, I_UTILITYUMBRELLA)) return U(); immuneIfStatus(b, c); return Relay::f(); }
static Relay leafGuardTryAddVolatile(Battle& b, HCtx& c) { if (!yawnOf(c) || !sunny(b) || hasItem(b, c.target, I_UTILITYUMBRELLA)) return U(); immuneFrom(b, c.target); return Relay::nul(); }
static Relay comatoseSetStatus(Battle& b, HCtx& c) { immuneIfStatus(b, c); return Relay::f(); }
static Relay sweetVeilAllySetStatus(Battle& b, HCtx& c) { (void)b; return (int)c.relay.n == C_SLP ? Relay::nul() : U(); }
static Relay sweetVeilAllyTryAddVolatile(Battle& b, HCtx& c) { (void)b; return yawnOf(c) ? Relay::nul() : U(); }
static Relay aromaVeilAllyTryAddVolatile(Battle& b, HCtx& c) { (void)b; const Vid v = (Vid)(int)c.relay.n;
  for (MoveId m : {M_ATTRACT, M_DISABLE, M_ENCORE, M_HEALBLOCK, M_TAUNT, M_TORMENT}) if (v == (Vid)(VMOVE | m)) return Relay::nul();
  return U(); }
static Relay flowerVeilAllyTryBoost(Battle& b, HCtx& c) {
  if ((c.source >= 0 && c.target == c.source) || !hasType(b, c.target, T_GRASS)) return U();
  Boosts* bo = (Boosts*)c.relay.p; if (bo) for (int k = 0; k < 7; k++) if (bo->get(k) < 0) bo->del(k);
  return U(); }
static Relay flowerVeilAllySetStatus(Battle& b, HCtx& c) {
  if (!hasType(b, c.target, T_GRASS) || c.source < 0 || c.target == c.source || c.srcEff.none()) return U();
  if ((c.srcEff.k == EK_COND && c.srcEff.id == (Vid)(VMOVE | M_YAWN)) || (c.srcEff.k == EK_MOVE && c.srcEff.id == M_YAWN)) return U();
  return Relay::nul(); }
static Relay flowerVeilAllyTryAddVolatile(Battle& b, HCtx& c) { return yawnOf(c) && hasType(b, c.target, T_GRASS) ? Relay::nul() : U(); }
template <int W> static Relay weatherImmune(Battle& b, HCtx& c) { (void)b; return c.typeArg && !strcmp(c.typeArg, W == 0 ? "sandstorm" : W == 1 ? "hail" : "frz") ? Relay::f() : U(); }
// types, priority, flags
static Relay ateModifyType(Battle& b, HCtx& c) {   // Aerilate, Galvanize, Pixilate, Normalize
  (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove; const AbilityId a = (AbilityId)b.effect.id;
  static const MoveId NO[] = {M_JUDGMENT, M_MULTIATTACK, M_NATURALGIFT, M_REVELATIONDANCE, M_TECHNOBLAST, M_TERRAINPULSE, M_WEATHERBALL};
  for (MoveId x : NO) if (m.id == x) return U();
  if (a == A_NORMALIZE) { if (m.id == M_HIDDENPOWER || m.id == M_STRUGGLE) return U(); m.type = T_NORMAL; m.typeChangerBoosted = b.effect; return U(); }
  if (m.type == T_NORMAL) { m.type = a == A_AERILATE ? T_FLYING : a == A_GALVANIZE ? T_ELECTRIC : T_FAIRY; m.typeChangerBoosted = b.effect; }
  return U(); }
static Relay ateBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.typeChangerBoosted == b.effect) b.chainModify(4915, 4096); return U(); }
static Relay liquidVoiceModifyType(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_SOUND)) b.activeMove.type = T_WATER; return U(); }
static Relay unseenFistModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_CONTACT)) b.activeMove.flags &= ~(uint64_t)F_PROTECT; return U(); }
static Relay triageModifyPriority(Battle& b, HCtx& c) { (void)b; return c.srcEff.k == EK_MOVE && (DEX.moves[c.srcEff.id].flags & F_HEAL) ? Relay::num(c.relay.n + 3) : U(); }
static Relay galeWingsModifyPriority(Battle& b, HCtx& c) { (void)b; return c.srcEff.k == EK_MOVE && DEX.moves[c.srcEff.id].type == T_FLYING ? Relay::num(c.relay.n + 1) : U(); }
// end of turn, entry
static Relay iceBodyWeather(Battle& b, HCtx& c) { if (b.weather == C_HAIL) battleHeal(b, T(b, c).baseMaxhp / 16.0, -1, -1, EffRef(), false, false, false); return U(); }
static Relay healerResidual(Battle& b, HCtx& c) { const int p = b.partner(c.target); if (p >= 0 && b.M(p).hp > 0 && b.M(p).status && b.randomChance(3, 10)) cureStatus(b, p); return U(); }
static Relay badDreamsResidual(Battle& b, HCtx& c) {
  int fs[2]; int n = T(b, c).hp ? b.foes(c.target, fs) : 0;   // (a fainted holder deals nothing, the hold below still counts)
  auto asleep = [&](int r) { return b.M(r).status == C_SLP || hasAbility(b, r, A_COMATOSE); };
  for (int i = 0; i < n; i++) if (asleep(fs[i])) battleDamage(b, b.M(fs[i]).baseMaxhp / 8.0, fs[i], c.target, EffRef(), false, true, true, false);
  const int me = b.rnbHasEOTRank ? b.rnbEOTRank[b.bid(c.target)] : 9; if (me == 9) return U();   // rnbmod S121: a foe whose end-of-turn block already ran keeps its berry
  n = b.foes(c.target, fs); for (int i = 0; i < n; i++) if (b.rnbEOTRank[b.bid(fs[i])] < me && b.M(fs[i]).hp && asleep(fs[i])) b.M(fs[i]).rnbHoldEOT = true;
  return U(); }
static Relay moodyResidual(Battle& b, HCtx& c) {   // rnbmod: accuracy / evasion too
  const Mon& p = T(b, c); if (!p.activeTurns) return U(); static const int8_t O[7] = {ATK, DEF, SPA, SPD, SPE, ACC, EVA};
  Boosts bo; int l[7], n = 0, plus = -1; for (int k : O) if (p.boosts[k] < 6) l[n++] = k;
  if (n) { plus = l[b.random(n)]; bo.add(plus, 2); }
  n = 0; for (int k : O) if (p.boosts[k] > -6 && k != plus) l[n++] = k;
  if (n) bo.add(l[b.random(n)], -1);
  battleBoost(b, bo, c.target, c.target, EffRef(), false, false, true, true, false); return U(); }
static Relay screenCleanerStart(Battle& b, HCtx& c) { for (MoveId m : {M_REFLECT, M_LIGHTSCREEN, M_AURORAVEIL}) for (int s : {c.target / 6, 1 - c.target / 6}) removeSideCondition(b, s, (Vid)(VMOVE | m)); return U(); }
// ModifyAccuracy runs only for Triple Kick / Axel's later hits (moves.cpp; the first hit and every other move: romAccuracy)
static Relay accMod(Battle& b, HCtx& c) { if (c.relay.k != Relay::NUM) return U(); const AbilityId a = (AbilityId)b.effect.id;
  switch (a) {
    case A_HUSTLE: if (b.hasActiveMove && b.activeMove.category == PHYSICAL) b.chainModify(3277, 4096); break;
    case A_SANDVEIL: if (b.weather == C_SANDSTORM) b.chainModify(3277, 4096); break;
    case A_SNOWCLOAK: if (b.weather == C_HAIL) b.chainModify(3277, 4096); break;
    case A_TANGLEDFEET: if (hasVol(b, c.target, C_CONFUSION)) b.chainModifyF(0.5); break;
    case A_VICTORYSTAR: if (c.source >= 0 && c.source / 6 == c.holder / 6) b.chainModify(4506, 4096); break;
    default: break; }
  return U(); }
// ---------------------------------------------------------------- KO reactions
bool isMoxie(int a) { return a == A_MOXIE || a == A_CHILLINGNEIGH || a == A_GRIMNEIGH || a == A_ASONEGLASTRIER || a == A_ASONESPECTRIER || a == A_BEASTBOOST; }
static bool faintedNow(Battle& b, int q) { return b.M(q).rnbFaintAct == b.rnbActSeq && b.M(q).rnbFaintAct >= 0; }
static Relay moxieSourceAfterFaint(Battle& b, HCtx& c) {   // Moxie, Chilling / Grim Neigh, As One, Beast Boost (+ rnbmod S99, S102, S159, S233, S247)
  const int t = c.target, s = c.source; if (t < 0 || s < 0) return U();
  if (b.M(t).rnbMoxieDone) { b.M(t).rnbMoxieDone = false; return U(); }
  const Action& a = b.rnbAction; const Tgt tg = c.srcEff.k == EK_MOVE ? (b.hasActiveMove && b.activeMove.id == c.srcEff.id ? b.activeMove.target : DEX.moves[c.srcEff.id].target) : TG_SELF;
  if (b.dbl() && a.choice == CH_MOVE && a.pokemon == s) {
    if (a.targetLoc && (tg == TG_NORMAL || tg == TG_ANY || tg == TG_ADJFOE) && getAtLoc(b, s, a.targetLoc) != t) return U();
    if (tg == TG_ALLADJFOES || tg == TG_ALLADJ) { const int fs = 1 - s / 6, fl = b.side[fs].active[0] < 0 ? -1 : fs * 6 + b.side[fs].active[0], fr = b.side[fs].active[1] < 0 ? -1 : fs * 6 + b.side[fs].active[1];
      int dflt = fl >= 0 && (!b.M(fl).fainted || b.M(fl).rnbFaintTurn == b.turn) ? fl : fr;
      if (s >= 6 && a.targetLoc) { const int q = getAtLoc(b, s, a.targetLoc); if (q >= 0 && q / 6 != s / 6) dflt = q; }
      if (dflt >= 0 && dflt != t && b.M(dflt).fainted && !faintedNow(b, dflt)) return U();
      if (tg == TG_ALLADJ) { const int as = s / 6; int al = -1; for (int k = 0; k < b.nAct; k++) { const int x = b.side[as].active[k]; if (x >= 0 && as * 6 + x != s && al < 0) al = as * 6 + x; }
        int first = -1; for (int q : {fl, fr, al}) if (q >= 0 && (!b.M(q).fainted || faintedNow(b, q)) && (first < 0 || b.bid(q) < b.bid(first))) first = q;
        if (first == t && t != dflt) return U(); } } }
  if (c.srcEff.k != EK_MOVE) return U();
  int st = b.effect.id == A_GRIMNEIGH || b.effect.id == A_ASONESPECTRIER ? SPA : ATK;
  if (b.effect.id == A_BEASTBOOST) { st = ATK; for (int k : {DEF, SPA, SPD, SPE}) if (b.M(s).stats[k] > b.M(s).stats[st]) st = k; }
  Boosts bo; bo.add(st, (int)c.relay.n); battleBoost(b, bo, s, -1, EffRef(), false, false, true, false, false); return U(); }
static Relay eelevateSourceAfterFaint(Battle& b, HCtx& c) { const int s = c.source; if (s < 0 || c.srcEff.k != EK_MOVE) return U(); int st = ATK; for (int k : {DEF, SPA, SPD, SPE}) if (b.M(s).stats[k] > b.M(s).stats[st]) st = k;
  Boosts bo; bo.add(st, (int)c.relay.n); battleBoost(b, bo, s, -1, EffRef(), false, false, true, false, false); return U(); }
// Emergency Exit / Wimp Out (rnbmod: only from a hit, below half of the max HP rounded down from strictly above it; a multi-hit move at its last hit)
bool eeCanSwitch(const Battle& b, int r) { return b.dbl() && b.side[r / 6].split ? b.side[r / 6].pokemonLeft && benchOf(b, r / 6, b.M(r).position) : canSwitch(b, r / 6) != 0; }   // sim2's __eeTarget: its own trainer's bench
static Relay emergencyExitHit(Battle& b, HCtx& c) {
  const int t = c.target, s = c.source; Mon& p = b.M(t); if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove;
  if (m.id == M_FUTURESIGHT || m.id == M_DOOMDESIRE) return U();
  if (!p.hp || s == t || c.relay.k != Relay::NUM) return U(); if (m.hasSheerForce && s >= 0 && hasAbility(b, s, A_SHEERFORCE)) return U();
  const int half = p.maxhp / 2; int before = p.hp + (int)c.relay.n; const uint8_t k = (uint8_t)(1u << b.bid(t));
  if (mhOf(m)) { if (!(m.eeSet & k)) { m.eeSet |= k; m.eeStart[b.bid(t)] = (int16_t)before; } if (!m.lastHit) return U(); before = m.eeStart[b.bid(t)]; m.eeSet &= (uint8_t)~k; }
  if (!(p.hp < half && before > half)) return U();
  if (m.id == M_EXPLOSION || m.id == M_SELFDESTRUCT || m.id == M_MISTYEXPLOSION || m.id == M_MINDBLOWN) { p.rnbEEPend = true; return U(); }
  p.rnbEEOut = true; if (!eeCanSwitch(b, t) || p.forceSwitchFlag || p.switchFlag) return U();
  for (int i = 0; i < 2; i++) for (int j = 0; j < b.nAct; j++) { const int q = b.activeRef(i, j); if (q >= 0) { b.M(q).switchFlag = 0; b.M(q).switchFlagMove = M_NONE; } }
  p.switchFlag = 1; return U(); }
void eePending(Battle& b, MoveId id) { (void)id; int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) { Mon& q = b.M(act[i]); if (!q.rnbEEPend) continue; q.rnbEEPend = false;
  if (q.hp && !q.fainted && q.isActive && (hasAbility(b, act[i], A_EMERGENCYEXIT) || hasAbility(b, act[i], A_WIMPOUT)) && canSwitch(b, act[i] / 6) && !q.switchFlag) q.switchFlag = 1; } }
// Neutralizing Gas: ignoringAbility (mons.cpp) does the work; strong weathers end when it comes in, the others' abilities start again when it leaves
static Relay gasSwitchIn(Battle& b, HCtx& c) { const int p = c.target; b.M(p).abilityState.ending = false; int act[4]; const int n = b.allActive(act);
  for (int i = 0; i < n; i++) { Mon& t = b.M(act[i]); if (hasItem(b, act[i], I_ABILITYSHIELD)) continue;
    if (t.ability == A_DESOLATELAND || t.ability == A_PRIMORDIALSEA || t.ability == A_DELTASTREAM) singleEvent(b, E_End, {EK_ABILITY, t.ability}, &t.abilityState, act[i], p, {EK_ABILITY, (uint16_t)A_NEUTRALIZINGGAS}, Relay::undef()); }
  return U(); }
static Relay gasEnd(Battle& b, HCtx& c) { const int s = c.target; Mon& p = b.M(s); if (p.transformed) return U(); int act[4]; int n = b.allActive(act);
  for (int i = 0; i < n; i++) if (act[i] != s && hasAbility(b, act[i], A_NEUTRALIZINGGAS)) return U();
  hkLogX(b, LX_END, hkRef(b, s), A_NEUTRALIZINGGAS, 2);
  if (p.fainted || !p.hp) { p.abilityState.ending = true; return U(); }   // (rnbmod: no restart when it fainted)
  if (p.abilityState.ending) return U(); p.abilityState.ending = true;
  speedSort(b, act, n, [&](int x, int y) { return b.M(y).speed - b.M(x).speed; });
  for (int i = 0; i < n; i++) if (act[i] != s) { Mon& q = b.M(act[i]); if ((DEX.abilities[q.ability].flags & AF_CANTSUPPRESS) || hasItem(b, act[i], I_ABILITYSHIELD)) continue;
    singleEvent(b, E_Start, {EK_ABILITY, q.ability}, &q.abilityState, act[i], -1, EffRef(), Relay::undef()); if (q.ability == A_GLUTTONY) q.abilityState.gluttony = false; }
  return U(); }
static Relay magicBounceTryHit(Battle& b, HCtx& c) { const int t = c.target, s = c.source; if (!b.hasActiveMove || t == s) return U(); const ActiveMove& m = b.activeMove;
  if (m.hasBounced || !(m.flags & F_REFLECTABLE) || semiInvulnerable(b, t)) return U(); useMoveNested(b, m.id, t, s, EffRef(), true); return Relay::nul(); }
static Relay magicBounceAllyTryHitSide(Battle& b, HCtx& c) { const int t = c.target, s = c.source, h = c.holder; if (!b.hasActiveMove || h < 0) return U();
  if (b.dbl()) { const int a = b.rnbAction.pokemon; int ch = -1;   // S146: the player's side move is aimed at the foe's left battler
    if (a >= 0 && a < 6) { const int l = b.activeRef(1, 0), r = b.activeRef(1, 1); ch = l >= 0 && b.M(l).hp && !b.M(l).fainted ? l : r >= 0 && b.M(r).hp ? r : -1; }
    if (ch >= 0 && ch / 6 == h / 6 && ch != h) return U(); }
  const ActiveMove& m = b.activeMove; if (t < 0 || t / 6 == s / 6 || m.hasBounced || !(m.flags & F_REFLECTABLE) || semiInvulnerable(b, t)) return U();
  useMoveNested(b, m.id, h, s, EffRef(), true); b.activeMove.hasBounced = true; return Relay::nul(); }
static Relay imposterSwitchIn(Battle& b, HCtx& c) { const int r = c.target, t = b.activeRef(1 - r / 6, b.nAct - 1 - b.M(r).position); if (t >= 0) transformInto(b, r, t, {EK_ABILITY, (uint16_t)A_IMPOSTER}); return U(); }
static Relay klutzStart(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.item) singleEvent(b, E_End, {EK_ITEM, p.item}, &p.itemState, c.target, -1, EffRef(), Relay::undef()); return U(); }
static Relay liquidOozeSourceTryHeal(Battle& b, HCtx& c) { const EffRef e = c.srcEff;
  if (!((e.k == EK_PSEUDO && e.id == PS_DRAIN) || (e.k == EK_COND && e.id == (VMOVE | M_LEECHSEED)) || (e.k == EK_MOVE && e.id == M_LEECHSEED))) return U();
  const Relay r = battleDamage(b, c.relay.n, -1, -1, EffRef(), false, false, false, false); if (r.k == Relay::NUM && r.n > 0 && c.target == b.activePokemon) T(b, c).rnbOozeHit = true; return Relay::num(0); }
static Relay parentalBondPrepareHit(Battle& b, HCtx& c) { (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove;
  if (m.category == STATUS || mhOf(m) || (m.flags & (F_NOPARENTALBOND | F_CHARGE | F_FUTUREMOVE)) || m.spreadHit) return U();
  if (m.id == M_SECRETPOWER) { b.errors++; b.unsupported = "Secret Power with Parental Bond"; return U(); }
  m.mh = 2; m.pbond = true; return U(); }
static Relay soulHeartAnyFaint(Battle& b, HCtx& c) {   // + rnbmod S107 (done), S162 / S260
  const int h = c.holder, t = c.target; if (h < 0) return U(); if (t >= 0 && (b.rnbSoulDone >> t & 1) && (b.rnbSoulBy >> h & 1)) return U();
  const int spa0 = b.M(h).boosts[SPA]; Boosts bo; bo.add(SPA, 1); const Relay r = battleBoost(b, bo, h, -1, EffRef(), false, false, true, false, false);
  if (b.M(h).boosts[SPA] > spa0 && b.hasActiveMove && b.activePokemon >= 0 && DEX.moves[b.activeMove.id].recoilN) b.activeMove.soulSaved = b.bid(b.activePokemon);
  if (spa0 < 6 && b.rnbTgt >= 0 && !b.rnbDying) { const int q = b.activeRef(b.rnbTgt & 1, b.rnbTgt >> 1);
    if (q >= 0 && b.M(q).hp && !b.M(q).fainted && q != t && q != h) battleBoost(b, bo, q, h, {EK_ABILITY, (uint16_t)A_SOULHEART}, false, true, true, true, true); }
  (void)r; return U(); }
// rnbmod getSpreadDamage: a target KO'd by this spread move gives Moxie / Soul-Heart before the next target's damage (S99, S107); b.rnbDying is set
void spreadKO(Battle& b, int target, int source, MoveId move) {
  const EffRef e0 = b.effect; HCtx c; c.target = target; c.source = source; c.srcEff = effMove(move);
  if (!b.M(target).rnbMoxieDone && isMoxie(b.M(source).ability)) { c.holder = source; c.relay = Relay::num(1); b.effect = {EK_ABILITY, (uint16_t)b.M(source).ability}; moxieSourceAfterFaint(b, c); b.M(target).rnbMoxieDone = true; }
  if (!(b.rnbSoulDone >> target & 1)) { b.rnbSoulDone |= (uint16_t)(1u << target); b.rnbSoulBy = 0; int act[4]; const int n = b.allActive(act);
    for (int i = 0; i < n; i++) { const int h = act[i]; if (h == target || b.M(h).hp <= 0 || dyingNow(b, h) || b.M(h).ability != A_SOULHEART) continue;
      c.holder = h; b.effect = {EK_ABILITY, (uint16_t)A_SOULHEART}; const uint16_t d = b.rnbSoulDone; b.rnbSoulDone &= (uint16_t)~(1u << target); soulHeartAnyFaint(b, c); b.rnbSoulDone = d; b.rnbSoulBy |= (uint16_t)(1u << h); } }
  b.effect = e0; }
// ---------------------------------------------------------------- Ripen
static Relay ripenTryHeal(Battle& b, HCtx& c) { if (c.srcEff.k == EK_ITEM && DEX.items[c.srcEff.id].isBerry) b.chainModifyF(2); return U(); }
static Relay ripenChangeBoost(Battle& b, HCtx& c) { Boosts* bo = (Boosts*)c.relay.p; if (bo && !b.rnbNoRipen && c.srcEff.k == EK_ITEM && DEX.items[c.srcEff.id].isBerry) for (int i = 0; i < bo->n; i++) bo->val[i] *= 2; return U(); }
static Relay ripenSourceModifyDamage(Battle& b, HCtx& c) { if (c.source >= 0 && b.M(c.source).abilityState.berryWeaken) { b.M(c.source).abilityState.berryWeaken = false; b.chainModifyF(0.5); } return U(); }
static Relay ripenEatItem(Battle& b, HCtx& c) { const int it = (int)c.relay.n; T(b, c).abilityState.berryWeaken = itemHasCb((ItemId)it, "onSourceModifyDamage") && DEX.items[it].isBerry; return U(); }
// ---------------------------------------------------------------- abilities that change hands
Relay skillSwap(Battle& b, int source, int target) {   // battle.skillSwap (its result: undefined = done)
  Mon &s = b.M(source), &t = b.M(target); if (s.fainted || t.fainted) return Relay::f();
  const AbilityId sa = s.ability, ta = t.ability; if ((DEX.abilities[sa].flags | DEX.abilities[ta].flags) & AF_FAILSKILLSWAP) return Relay::f();
  const EffRef e = effMove(M_SKILLSWAP);
  { const Relay r = runEvent(b, E_SetAbility, target, source, e, Relay::obj(sa)); if (!r.truthy()) return r; } { const Relay r = runEvent(b, E_SetAbility, source, source, e, Relay::obj(ta)); if (!r.truthy()) return r; }
  singleEvent(b, E_End, {EK_ABILITY, sa}, &s.abilityState, source, -1, EffRef(), U()); singleEvent(b, E_End, {EK_ABILITY, ta}, &t.abilityState, target, -1, EffRef(), U());
  s.ability = ta; t.ability = sa; initAbilityState(b, source); initAbilityState(b, target);
  singleEvent(b, E_Start, {EK_ABILITY, sa}, &t.abilityState, target, -1, EffRef(), U()); singleEvent(b, E_Start, {EK_ABILITY, ta}, &s.abilityState, source, -1, EffRef(), U());
  return U(); }
static bool setsAttacker(int a) { return a == A_INTIMIDATE || a == A_DOWNLOAD || a == A_INTREPIDSWORD || a == A_DAUNTLESSSHIELD || a == A_IMPOSTER; }   // S185: its entry leaves gBattlerAttacker = its holder
static Relay wanderingSpiritDamagingHit(Battle& b, HCtx& c) {
  const int t = c.target, s = c.source; if (!contact(b, s, t)) return U();
  if (!b.M(t).hp) { b.wsT = (int8_t)t; b.wsS = (int8_t)s; b.wsTA = b.M(t).ability; return U(); }   // S141: the swap waits for the faint script (wanderingSpiritKO)
  const AbilityId a0 = b.M(t).ability; skillSwap(b, s, t); const AbilityId a1 = b.M(t).ability;
  if (a1 != a0 && setsAttacker(a1) && b.hasActiveMove) { ActiveMove& m = b.activeMove; if (multihitOf(m) && !m.lastHit) m.rnbWS = (int8_t)b.bid(t); m.rnbWSNoLO = true; }   // S185, S193
  return U(); }
void wanderingSpiritKO(Battle& b) {   // after faintMessages: a KO'd Wandering Spirit still swaps (S141)
  if (b.wsT < 0) return; const int t = b.wsT, s = b.wsS; b.wsT = -1; if (s < 0 || !b.M(s).hp) return;
  Mon &sm = b.M(s), &tm = b.M(t); const AbilityId a1 = sm.ability, a2 = b.wsTA;
  singleEvent(b, E_End, {EK_ABILITY, a1}, &sm.abilityState, s, -1, EffRef(), U());
  sm.ability = a2; initAbilityState(b, s); tm.ability = a1;
  if (b.hasActiveMove && setsAttacker(a1)) b.activeMove.rnbWSNoLO = true;
  initAbilityState(b, t);
  if (hasHandler({EK_ABILITY, a1}, E_Start, PRE_ON)) { const bool f0 = tm.fainted, i0 = tm.isActive; tm.fainted = false; tm.isActive = true; singleEvent(b, E_Start, {EK_ABILITY, a1}, &tm.abilityState, t, -1, EffRef(), U()); tm.fainted = f0; tm.isActive = i0; }
  singleEvent(b, E_Start, {EK_ABILITY, a2}, &sm.abilityState, s, -1, EffRef(), U()); }
static Relay mummyDamagingHit(Battle& b, HCtx& c) {   // Mummy, Lingering Aroma
  const int s = c.source; if ((DEX.abilities[b.M(s).ability].flags & AF_CANTSUPPRESS) || b.M(s).ability == b.effect.id) return U();
  if (contact(b, s, c.target)) setAbility(b, s, (AbilityId)b.effect.id, c.target); return U(); }
static Relay receiverAllyFaint(Battle& b, HCtx& c) { const int h = c.holder; if (h < 0 || !b.M(h).hp) return U(); const AbilityId a = b.M(c.target).ability; if (!a || a == A_NOABILITY || (DEX.abilities[a].flags & AF_NORECEIVER)) return U(); setAbility(b, h, a, c.target); return U(); }
static Relay traceUpdate(Battle& b, HCtx& c) {
  if (!T(b, c).abilityState.seek) return U(); int fs[2], l[2], k = 0; const int n = b.foes(c.target, fs);
  for (int i = 0; i < n; i++) if (b.M(fs[i]).ability && b.M(fs[i]).ability != A_NOABILITY && !(DEX.abilities[b.M(fs[i]).ability].flags & AF_NOTRACE)) l[k++] = fs[i];
  if (!k) return U(); const int t = l[b.random(k)]; setAbility(b, c.target, b.M(t).ability, t); return U(); }
static Relay traceStart(Battle& b, HCtx& c) { int fs[2]; const int n = b.foes(c.target, fs); bool no = false; for (int i = 0; i < n; i++) no |= b.M(fs[i]).ability == A_NOABILITY; no |= hasItem(b, c.target, I_ABILITYSHIELD);
  T(b, c).abilityState.seek = !no; return no ? U() : traceUpdate(b, c); }
// ---------------------------------------------------------------- types
bool setType(Battle& b, int r, int type) {   // Pokemon.setType(type): Arceus and Silvally keep theirs
  Mon& m = b.M(r); const std::string& s = DEX.species[m.species].baseSpecies; if (s == "Arceus" || s == "Silvally") return false;
  m.types[0] = (uint8_t)type; m.types[1] = 0; m.ntypes = 1; return true; }
static Relay proteanBeforeMove(Battle& b, HCtx& c) {   // Protean, Libero (rnbmod: before the move; also a future move)
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove; for (MoveId x : {M_ASSIST, M_COPYCAT, M_MEFIRST, M_METRONOME, M_MIRRORMOVE, M_NATUREPOWER, M_SLEEPTALK, M_STRUGGLE}) if (m.id == x) return U();   // move.callsMove
  uint8_t ty[3]; const int n = getTypes(b, c.target, ty); if (m.type && !(n == 1 && ty[0] == m.type)) setType(b, c.target, m.type); return U(); }
static Relay colorChange(Battle& b, HCtx& c) {
  const int t = c.target; Mon& p = b.M(t); if (!p.hp || !b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (!p.isActive || m.category == STATUS || !m.type || hasType(b, t, m.type)) return U();
  if (!setType(b, t, m.type)) return Relay::f();
  if (b.dbl() && p.position == 1) { const int q = willMove(b, t); if (q >= 0 && b.queue[q].move == M_CURSE) b.queue[q].targetLoc = -1; }   // Curse Glitch
  return U(); }
static Relay colorChangeDamagingHit(Battle& b, HCtx& c) { if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  return (m.hasSheerForce && c.source >= 0 && hasAbility(b, c.source, A_SHEERFORCE)) || (multihitOf(m) && !m.lastHit) ? colorChange(b, c) : U(); }   // S216
// ---------------------------------------------------------------- Gorilla Tactics: abilityState.choiceLock (EffState.move)
static Relay gorillaClear(Battle& b, HCtx& c) { if (c.st) c.st->move = M_NONE; T(b, c).abilityState.move = M_NONE; return U(); }
static Relay gorillaBeforeMove(Battle& b, HCtx& c) { const MoveId l = T(b, c).abilityState.move; if (!b.hasActiveMove || b.activeMove.id == M_STRUGGLE || !l || l == b.activeMove.id) return U();
  b.logMoveLine = true; b.rnbLastUsedNext = b.activeMove.id; if (!b.rnbMLFound && b.activeMove.id == b.rnbMLWant && c.target == b.rnbMLUser) { b.rnbMLFound = true; b.rnbMLTgt = -1; } hkLog(b, LG_MOVE, c.target, b.activeMove.id); lxMove(b, c.target, b.activeMove.id, -1, EffRef()); lxAttr(b, LA_STILL); lxFail(b, c.target, LF2_PLAIN); return Relay::f(); }
static Relay gorillaModifyMove(Battle& b, HCtx& c) { MoveId& l = T(b, c).abilityState.move; if (!l && b.hasActiveMove && b.activeMove.id != M_STRUGGLE) l = b.activeMove.id; return U(); }
static Relay gorillaDisableMove(Battle& b, HCtx& c) { Mon& m = T(b, c); const MoveId l = m.abilityState.move; if (l) for (int k = 0; k < m.nmoves; k++) if (m.moves[k].id != l) m.moves[k].disabled = true; return U(); }
static Relay gorillaBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.category == PHYSICAL) b.chainModifyF(1.5); return U(); }
// ---------------------------------------------------------------- Cotton Down (S133: per target of a spread move, moves.cpp cottonDownNow)
static Relay cottonDown(Battle& b, int t, int source) {
  int act[4]; const int n = b.allActive(act, true);
  const bool ign = b.hasActiveMove && ((source >= 0 && !ignoringAbility(b, source) && (b.M(source).ability == A_MOLDBREAKER || b.M(source).ability == A_TERAVOLT || b.M(source).ability == A_TURBOBLAZE)) ||
    b.activeMove.id == M_SUNSTEELSTRIKE || b.activeMove.id == M_MOONGEISTBEAM || b.activeMove.id == M_PHOTONGEYSER);   // rnbSDIgnored
  for (int i = 0; i < n; i++) { const int p = act[i]; if (p == t || b.M(p).fainted || (hasAbility(b, p, A_SHIELDDUST) && !ign)) continue;
    Boosts bo; bo.add(SPE, -1); battleBoost(b, bo, p, t, EffRef(), true, false, true, true, false); }
  return U(); }
static Relay cottonDownDamagingHit(Battle& b, HCtx& c) { if (b.hasActiveMove && (b.activeMove.cdDone >> b.bid(c.target) & 1)) return U(); return cottonDown(b, c.target, c.source); }
void cottonDownNow(Battle& b, int t, int source) { b.activeMove.cdDone |= (uint8_t)(1u << b.bid(t)); const EffRef e = b.effect; b.effect = {EK_ABILITY, (uint16_t)A_COTTONDOWN}; cottonDown(b, t, source); b.effect = e; }
// ---------------------------------------------------------------- items changing hands
static Relay stickyHoldTakeItem(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) { b.errors++; b.unsupported = "Sticky Hold: no active move (Showdown throws)"; return U(); }
  if (!T(b, c).hp || T(b, c).item == I_STICKYBARB) return U();
  return (c.source >= 0 && c.source != c.target) || b.activeMove.id == M_KNOCKOFF ? Relay::f() : U(); }
static Relay harvestResidual(Battle& b, HCtx& c) { const int r = c.target; if (!(sunny(b) || b.randomChance(1, 2))) return U();
  Mon& p = b.M(r); if (p.hp && !p.item && p.lastItem && DEX.items[p.lastItem].isBerry) { setItem(b, r, p.lastItem); p.lastItem = I_NONE; } return U(); }
static Relay magicianSelf(Battle& b, HCtx& c) {   // onAfterMoveSecondarySelf (S209: usually already run at the targets' AfterMoveSecondary step, magicianEarly)
  if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove; const int s = c.target; if (!m.totalDamage || m.magDone) return U();
  Mon& u = b.M(s); if (u.switchFlag == 1 || m.nHitTg < 0 || u.item || hasVol(b, s, C_GEM) || m.id == M_FLING || m.category == STATUS) return U();
  int l[4], n = m.nHitTg; for (int i = 0; i < n; i++) l[i] = m.hitTg[i];
  speedSort(b, l, n, [&](int x, int y) { return b.M(y).speed - b.M(x).speed; });
  for (int i = 0; i < n; i++) if (l[i] != s) { const ItemId it = takeItem(b, l[i], s); if (!it) continue; if (!setItem(b, s, it)) { b.M(l[i]).item = it; continue; } return U(); }
  return U(); }
void magicianEarly(Battle& b, const int* tg, int n, int pokemon) {
  ActiveMove& m = b.activeMove; const Mon& u = b.M(pokemon); if (!u.hp || u.item || !hasAbility(b, pokemon, A_MAGICIAN) || m.magDone) return;
  int8_t h0[4], n0 = m.nHitTg; memcpy(h0, m.hitTg, 4); if (n0 < 0) { m.nHitTg = 0; for (int i = 0; i < n; i++) if (tg[i] >= 0) m.hitTg[m.nHitTg++] = (int8_t)tg[i]; }
  singleEvent(b, E_AfterMoveSecondarySelf, {EK_ABILITY, (uint16_t)A_MAGICIAN}, &b.M(pokemon).abilityState, pokemon, n ? tg[0] : -1, effMove(m.id), U());
  if (n0 < 0) { memcpy(m.hitTg, h0, 4); m.nHitTg = n0; } m.magDone = true; }
static Relay symbiosisAllyAfterUseItem(Battle& b, HCtx& c) {
  const int it0 = (int)c.relay.n, h = c.holder, p = c.target; if (h < 0) return U();
  if (b.hasActiveMove && it0 && (DEX.items[it0].isGem || (DEX.items[it0].isBerry && itemHasCb((ItemId)it0, "onSourceModifyDamage")))) { if (b.nSymb < 4) { b.symb[b.nSymb][0] = (int8_t)h; b.symb[b.nSymb++][1] = (int8_t)p; } return U(); }   // S163
  const bool had = b.M(p).item != I_NONE; if (b.M(p).switchFlag) return U();
  const ItemId it = takeItem(b, h, -1); if (!it) return U();
  if (!singleEvent(b, E_TakeItem, {EK_ITEM, it}, &b.M(h).itemState, p, h, b.effect, Relay::obj(it)).truthy() || !setItem(b, p, it)) { b.M(h).item = it; return U(); }
  if (b.hasActiveMove && !had && b.M(p).item && multihitOf(b.activeMove) && !b.activeMove.lastHit && b.activePokemon >= 0 && b.activePokemon != p && b.M(p).hp) { b.activeMove.rnbWS = (int8_t)b.bid(p); b.activeMove.rnbWSNoLO = true; }
  return U(); }
void symbiosisPending(Battle& b) {   // the end of a move: the deferred passes
  const int n = b.nSymb; int8_t l[4][2]; memcpy(l, b.symb, sizeof l); b.nSymb = 0;
  for (int i = 0; i < n; i++) { const int s = l[i][0], p = l[i][1]; if (!b.M(s).hp || !b.M(p).hp || b.M(p).item || !b.M(s).item || !hasAbility(b, s, A_SYMBIOSIS) || b.M(p).switchFlag) continue;
    const ItemId it = takeItem(b, s, -1); if (it && !setItem(b, p, it)) b.M(s).item = it; } }
// ---------------------------------------------------------------- others
static Relay pressureDeductPP(Battle& b, HCtx& c) { (void)b; return c.source >= 0 && c.target / 6 == c.source / 6 ? U() : Relay::num(1); }
static Relay stalwartModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.target != TG_SCRIPTED) b.activeMove.tracksTarget = true; return U(); }
static Relay infiltratorModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) b.activeMove.infiltrates = true; return U(); }
static Relay mirrorArmorTryBoost(Battle& b, HCtx& c) {   // rnbmod: a damaging move's drop is only blocked
  Boosts* bo = (Boosts*)c.relay.p; const int t = c.target, s = c.source; if (s < 0 || t == s || !bo || (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_MIRRORARMOR)) return U();
  const bool dmg = c.srcEff.k == EK_MOVE && (b.hasActiveMove && b.activeMove.id == c.srcEff.id ? b.activeMove.category : DEX.moves[c.srcEff.id].category) != STATUS;
  Boosts o = *bo; for (int i = 0; i < o.n; i++) if (o.val[i] < 0) { if (!dmg && b.M(t).boosts[o.stat[i]] == -6) continue; bo->del(o.stat[i]);
    if (!dmg && b.M(s).hp) { Boosts n; n.add(o.stat[i], o.val[i]); battleBoost(b, n, s, t, EffRef(), true, false, true, true, false); } }
  return U(); }
static Relay stenchModifyMove(Battle& b, HCtx& c) {   // as King's Rock
  (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove; const MoveData& d = DEX.moves[m.id]; if (m.category == STATUS || m.krFlinch) return U();
  if (d.hasSecondaries && !m.secondariesDeleted) for (auto& s : d.secondaries) if (s.volatileStatus == C_FLINCH) return U();
  m.krFlinch = 10; return U(); }
static Relay swordShieldStart(Battle& b, HCtx& c) { Boosts bo; bo.add(b.effect.id == A_INTREPIDSWORD ? ATK : DEF, 1); battleBoost(b, bo, c.target, -1, EffRef(), false, false, true, false, false); return U(); }
// ---------------------------------------------------------------- formes (Pokemon.setSpecies / formeChange; convert.js formsOf gives each forme's stats)
const FormSet* internForms(const FormSet& s) { static std::deque<FormSet> all; static std::mutex mu; std::lock_guard<std::mutex> g(mu);
  for (auto& x : all) if (x.f.size() == s.f.size() && !memcmp(x.f.data(), s.f.data(), s.f.size() * sizeof(FormData))) return &x;
  all.push_back(s); return &all.back(); }
const FormData* formOf(const Mon& m, int sp) { if (m.forms) for (auto& f : m.forms->f) if (f.species == sp) return &f; return nullptr; }
bool setSpecies(Battle& b, int r, int sp) {
  Mon& m = b.M(r); const FormData* f = formOf(m, sp); if (!f) { b.errors++; b.unsupported = "a forme the engine has no stats for"; return false; }
  const SpeciesData& d = DEX.species[sp]; m.species = (SpeciesId)sp; m.ntypes = d.ntypes; m.types[0] = d.types[0]; m.types[1] = d.types[1]; m.weighthg = (int16_t)d.weighthg;
  for (int k = 0; k < 5; k++) m.stats[k] = m.baseStats[k] = f->stats[k];
  m.speed = m.stats[SPE]; return true; }
bool formeChange(Battle& b, int r, int sp, EffRef src, bool permanent) {
  Mon& m = b.M(r); if (!setSpecies(b, r, sp)) return false; if (b.trace) b.trace1("-formechange " + monName(b, r) + " " + DEX.species[sp].name);
  if (!permanent) return true;
  m.baseSpecies = (SpeciesId)sp; const int nm = formOf(m, sp)->hp;
  if (nm != m.baseMaxhp) { m.hp = m.hp <= 0 ? 0 : (int16_t)std::max(1, nm - (m.maxhp - m.hp)); m.baseMaxhp = m.maxhp = (int16_t)nm; if (m.hp) lxHP(b, LX_HEAL, r, EffRef(), -1, LF_SILENT); }
  if (src.none() || src.k == EK_ITEM) m.formeRegression = true;
  if (src.k == EK_ABILITY && (src.id == A_DISGUISE || src.id == A_ICEFACE)) return true;
  const int ab = formOf(m, sp)->ability;
  if (!src.none() || !(DEX.abilities[m.ability].flags & AF_CANTSUPPRESS)) setAbility(b, r, (AbilityId)ab, -1, EffRef(), true);
  m.baseAbility = (AbilityId)ab; return true; }
static EffRef self(Battle& b) { return b.effect; }
static bool isMimikyu(int s) { return s == S_MIMIKYU || s == S_MIMIKYUTOTEM; }
static bool blocksMods(Battle& b, int t) {   // no Substitute in the way, and the move can touch it
  ActiveMove& m = b.activeMove; if (hasVol(b, t, V_SUBSTITUTE) && !(m.flags & F_BYPASSSUB) && !m.infiltrates) return false;
  return runImmunityType(b, t, m.type, false, m.ignoreImmunity, DEX.moves[m.id].ignoreImmunityTypes | (m.scrappy ? 1u << T_FIGHTING | 1u << T_NORMAL : 0)); }
static bool disgPierce(EffRef e) {   // HITMARKER_IGNORE_DISGUISE scripts
  if (e.k == EK_PSEUDO) return e.id == PS_RECOIL || e.id == PS_DRAIN;
  if (e.k == EK_ITEM) return e.id == I_LIFEORB || e.id == I_BLACKSLUDGE || e.id == I_STICKYBARB;
  if (e.k == EK_COND) for (MoveId x : {M_HIGHJUMPKICK, M_JUMPKICK, M_CLANGOROUSSOUL, M_MINDBLOWN, M_STEELBEAM}) if (e.id == (VMOVE | x)) return true;
  return false; }
static Relay disguiseDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c); if (!isMimikyu(t.species)) return U(); const EffRef e = c.srcEff; const bool mv = e.k == EK_MOVE || (e.k == EK_PSEUDO && e.id == PS_CONFUSED);
  if (!e.none() && !mv) { if (disgPierce(e) || t.abilityState.busted || b.rnbIgnDisg) return U(); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_DISGUISE); t.abilityState.busted = true; return Relay::num(0); }
  if (!mv) return U(); if (b.rnbIgnDisg) return Relay::num(c.relay.n);
  hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_DISGUISE); t.abilityState.busted = true;
  if (e.k == EK_MOVE && b.hasActiveMove && b.activeMove.id == e.id) b.activeMove.disg |= (uint8_t)(1u << b.bid(c.target));
  return Relay::num(0); }
static Relay disguiseCrit(Battle& b, HCtx& c) { if (!isMimikyu(T(b, c).species) || !b.hasActiveMove || !blocksMods(b, c.target)) return U(); return Relay::f(); }
static Relay disguiseEffectiveness(Battle& b, HCtx& c) { if (b.rnbIgnDisg || !b.hasActiveMove || b.activeMove.category == STATUS || !isMimikyu(T(b, c).species) || !blocksMods(b, c.target)) return U(); return Relay::num(0); }
static Relay disguiseUpdate(Battle& b, HCtx& c) { Mon& p = T(b, c); if (isMimikyu(p.species) && p.abilityState.busted) formeChange(b, c.target, p.species == S_MIMIKYUTOTEM ? S_MIMIKYUBUSTEDTOTEM : S_MIMIKYUBUSTED, self(b), true); return U(); }
bool disguiseHeal(Battle& b, int t, EffRef e) {   // S232: an HP berry's or a Leech Seed drain's heal busts it instead
  if (t < 0 || !isMimikyu(b.M(t).species) || !hasAbility(b, t, A_DISGUISE) || b.M(t).abilityState.busted) return false;
  if (!(e.k == EK_ITEM && DEX.items[e.id].isBerry) && !((e.k == EK_MOVE && e.id == M_LEECHSEED) || (e.k == EK_COND && e.id == (VMOVE | M_LEECHSEED)))) return false;
  hkLogX(b, LX_ACTIVATE, hkRef(b, t), LV_DISGUISE); b.M(t).abilityState.busted = true; singleEvent(b, E_Update, {EK_ABILITY, (uint16_t)A_DISGUISE}, &b.M(t).abilityState, t, -1, EffRef(), U()); return true; }
// Ice Face (+ rnbmod S51, S145, S217, S244)
static bool ifEarly(Battle& b, int t) { return b.hasActiveMove && b.activeMove.ifEarly >= 0 && b.activeMove.ifEarly == b.bid(t) && b.M(t).species == S_EISCUENOICE && b.activeMove.category == PHYSICAL; }
static Relay iceFaceDamage(Battle& b, HCtx& c) {
  if (c.srcEff.k != EK_MOVE || !b.hasActiveMove || b.activeMove.id != c.srcEff.id) return U(); ActiveMove& m = b.activeMove; if (m.ifOff) return U(); const int t = c.target;
  if (ifEarly(b, t) && !m.ifUsed) { m.ifUsed = true; m.iceFace = true; m.iceFaceT |= (uint8_t)(1u << b.bid(t)); return Relay::num(0); }
  if (m.category != PHYSICAL || b.M(t).species != S_EISCUE) return U();
  hkLogX(b, LX_ACTIVATE, hkRef(b, t), LV_ICEFACE); b.M(t).abilityState.busted = true; m.iceFace = true; m.iceFaceT |= (uint8_t)(1u << b.bid(t)); return Relay::num(0); }
static Relay iceFaceCrit(Battle& b, HCtx& c) { if (!b.hasActiveMove || b.activeMove.ifOff) return U(); if (ifEarly(b, c.target) && !b.activeMove.ifUsed) return Relay::f();
  if (b.activeMove.category != PHYSICAL || T(b, c).species != S_EISCUE || !blocksMods(b, c.target)) return U(); return Relay::f(); }
static Relay iceFaceEffectiveness(Battle& b, HCtx& c) { if (!b.hasActiveMove || b.activeMove.ifOff) return U(); ActiveMove& m = b.activeMove; const int t = c.target;
  if (ifEarly(b, t) && !m.ifUsed && !(hasVol(b, t, V_SUBSTITUTE) && !(m.flags & F_BYPASSSUB)) && runImmunityType(b, t, m.type, false, m.ignoreImmunity, DEX.moves[m.id].ignoreImmunityTypes)) return Relay::num(0);
  if (m.category != PHYSICAL || b.M(t).species != S_EISCUE || !blocksMods(b, t)) return U(); return Relay::num(0); }
static Relay iceFaceUpdate(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.species == S_EISCUE && p.abilityState.busted) formeChange(b, c.target, S_EISCUENOICE, self(b), true); return U(); }
static Relay iceFaceWeather(Battle& b, HCtx& c) { Mon& p = T(b, c); if ((c.ev == E_WeatherChange && !p.hp) || b.weather != C_HAIL || p.species != S_EISCUENOICE) return U();
  hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_ICEFACE); p.abilityState.busted = false; formeChange(b, c.target, S_EISCUE, self(b), true); return U(); }
static bool moldy(Battle& b, int r) { return hasAbility(b, r, A_MOLDBREAKER) || hasAbility(b, r, A_TERAVOLT) || hasAbility(b, r, A_TURBOBLAZE); }
static void iceFaceBust(Battle& b, int t, bool line) { if (line) hkLogX(b, LX_ACTIVATE, hkRef(b, t), LV_ICEFACE); formeChange(b, t, S_EISCUENOICE, {EK_ABILITY, (uint16_t)A_ICEFACE}, true); }
void iceFaceStart(Battle& b, int pokemon, int t) {   // useMove start (S244)
  if (t < 0 || !b.hasActiveMove) return; ActiveMove& m = b.activeMove; const MoveData& d = DEX.moves[m.id];
  if (m.category != PHYSICAL || m.id == M_EXPLOSION || m.id == M_SELFDESTRUCT || (d.target != TG_NORMAL && d.target != TG_ANY && d.target != TG_ADJFOE && d.target != TG_RANDOMNORMAL)) return;
  if (t == pokemon || b.M(t).hp <= 0 || b.M(t).species != S_EISCUE || !hasAbility(b, t, A_ICEFACE) || hasVol(b, t, V_SUBSTITUTE) || moldy(b, pokemon)) return;
  b.M(t).abilityState.busted = true; iceFaceBust(b, t, true); m.ifEarly = (int8_t)b.bid(t); }
bool iceFaceExplode(Battle& b, int pokemon) {   // Explosion / Self-Destruct onTryMove (S145, S217): true = blocked
  ActiveMove& m = b.activeMove; auto ice = [&](int f) { return b.M(f).species == S_EISCUE && hasAbility(b, f, A_ICEFACE) && !moldy(b, pokemon); };
  int fs[4]; int n = b.foes(pokemon, fs);
  if (b.dbl()) { const int p = b.partner(pokemon); if (p >= 0 && b.M(p).hp > 0 && !b.M(p).fainted) fs[n++] = p; int f = -1; for (int i = 0; i < n; i++) if (f < 0 || b.bid(fs[i]) < b.bid(f)) f = fs[i];
    if (f >= 0 && ice(f)) { iceFaceBust(b, f, true); if (n == 1) { lxAttr(b, LA_STILL); return true; } } m.ifOff = true; return false; }
  if (!n) return false; for (int i = 0; i < n; i++) if (!ice(fs[i])) return false;
  iceFaceBust(b, fs[0], true); lxAttr(b, LA_STILL); return true; }
// ---------------------------------------------------------------- strong weathers and the other forme abilities
static Relay strongStart(Battle& b, HCtx& c) { setWeather(b, b.effect.id == A_PRIMORDIALSEA ? C_PRIMORDIALSEA : C_DESOLATELAND, c.target, b.effect); return U(); }
static Relay strongAnySetWeather(Battle& b, HCtx& c) { const int w = b.effect.id == A_PRIMORDIALSEA ? C_PRIMORDIALSEA : C_DESOLATELAND; const int nw = c.srcEff.id;
  return b.weather == w && nw != C_PRIMORDIALSEA && nw != C_DESOLATELAND && nw != C_DELTASTREAM ? Relay::f() : U(); }
static Relay desolateLandEnd(Battle& b, HCtx& c) {   // (Primordial Sea's rain stays: rnbmod)
  if (b.weatherState.source != c.target) return U(); int act[4]; const int n = b.allActive(act);
  for (int i = 0; i < n; i++) if (act[i] != c.target && hasAbility(b, act[i], A_DESOLATELAND)) { b.weatherState.source = (int8_t)act[i]; return U(); }
  clearWeather(b); return U(); }
static const std::string& baseSp(int s) { return DEX.species[s].baseSpecies; }
static Relay forecastWeather(Battle& b, HCtx& c) {   // rnbmod: only the type changes
  Mon& p = T(b, c); if (baseSp(p.baseSpecies) != "Castform" || !p.isActive) return U(); const CondId w = effWeather(b, c.target);
  const int ty = sunnyW(w) ? T_FIRE : rainy(w) ? T_WATER : w == C_HAIL ? T_ICE : T_NORMAL; uint8_t t[3]; const int n = getTypes(b, c.target, t); if (n != 1 || t[0] != ty) setType(b, c.target, ty); return U(); }
static Relay hungerSwitchResidual(Battle& b, HCtx& c) { Mon& p = T(b, c); if (baseSp(p.species) != "Morpeko") return U(); formeChange(b, c.target, p.species == S_MORPEKO ? S_MORPEKOHANGRY : S_MORPEKO, b.effect, false); return U(); }
static Relay shieldsDown(Battle& b, HCtx& c) { Mon& p = T(b, c); if (baseSp(p.baseSpecies) != "Minior" || !p.hp) return U(); const bool met = p.species == S_MINIORMETEOR;
  if (p.hp * 2 > p.maxhp) { if (!met) formeChange(b, c.target, S_MINIORMETEOR, b.effect, false); } else if (met) formeChange(b, c.target, p.setForm == S_MINIORMETEOR ? S_MINIOR : p.setForm, b.effect, false); return U(); }
static Relay shieldsDownSetStatus(Battle& b, HCtx& c) { if (T(b, c).species != S_MINIORMETEOR || T(b, c).transformed) return U(); immuneIfStatus(b, c); return Relay::f(); }
static Relay shieldsDownTryAddVolatile(Battle& b, HCtx& c) { if (T(b, c).species != S_MINIORMETEOR || T(b, c).transformed || !yawnOf(c)) return U(); immuneFrom(b, c.target); return Relay::nul(); }
static Relay stanceChangeModifyMove(Battle& b, HCtx& c) { Mon& p = T(b, c); if (!b.hasActiveMove || baseSp(p.species) != "Aegislash" || p.transformed) return U(); const ActiveMove& m = b.activeMove;
  if (m.category == STATUS && m.id != M_KINGSSHIELD) return U(); const int f = m.id == M_KINGSSHIELD ? S_AEGISLASH : S_AEGISLASHBLADE; if (p.species != f) formeChange(b, c.target, f, b.effect, false); return U(); }
static Relay battleBondModifyMove(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.id == M_WATERSHURIKEN && T(b, c).species == S_GRENINJAASH) b.activeMove.mh = 3; return U(); }
static Relay battleBondSourceAfterFaint(Battle& b, HCtx& c) {
  const int s = c.source; if (s < 0 || b.side[1].n <= 1 || b.M(s).bondTriggered || c.srcEff.k != EK_MOVE) return U(); Mon& p = b.M(s);
  if (p.species == S_GRENINJABOND && p.hp && !p.transformed && b.side[1 - s / 6].pokemonLeft) { formeChange(b, s, S_GRENINJAASH, b.effect, true); p.formeRegression = true; p.bondTriggered = true; } return U(); }
static Relay powerConstructResidual(Battle& b, HCtx& c) { Mon& p = T(b, c); if (baseSp(p.baseSpecies) != "Zygarde" || !p.hp || p.species == S_ZYGARDECOMPLETE || p.hp * 2 > p.maxhp) return U();
  formeChange(b, c.target, S_ZYGARDECOMPLETE, b.effect, true); p.formeRegression = true; return U(); }
static bool sdIgnored(Battle& b, int source) { return b.hasActiveMove && ((source >= 0 && !ignoringAbility(b, source) && moldy(b, source)) || b.activeMove.id == M_SUNSTEELSTRIKE || b.activeMove.id == M_MOONGEISTBEAM || b.activeMove.id == M_PHOTONGEYSER); }   // rnbSDIgnored
static Relay gulpMissileDamagingHit(Battle& b, HCtx& c) {
  const int t = c.target, s = c.source; if (!b.M(t).hp || s < 0 || !b.M(s).hp || !b.M(s).isActive || semiInvulnerable(b, t)) return U(); const int sp = b.M(t).species;
  if (sp != S_CRAMORANTGULPING && sp != S_CRAMORANTGORGING) return U(); const bool dust = hasAbility(b, s, A_SHIELDDUST) && !sdIgnored(b, s);
  battleDamage(b, b.M(s).baseMaxhp / 4.0, s, t, EffRef(), false, true, true, false);
  if (sp == S_CRAMORANTGULPING) { if (!dust) { Boosts bo; bo.add(DEF, -1); battleBoost(b, bo, s, t, EffRef(), true, false, true, true, false); } } else trySetStatus(b, s, C_PAR, t, c.srcEff);
  formeChange(b, t, S_CRAMORANT, c.srcEff, false); return U(); }
static Relay gulpMissileSourceTryPrimaryHit(Battle& b, HCtx& c) { const int s = c.source; if (s < 0 || c.srcEff.k != EK_MOVE || c.srcEff.id != M_SURF || !hasAbility(b, s, A_GULPMISSILE) || b.M(s).species != S_CRAMORANT) return U();
  formeChange(b, s, b.M(s).hp * 2 <= b.M(s).maxhp ? S_CRAMORANTGORGING : S_CRAMORANTGULPING, c.srcEff, false); return U(); }
// ---------------------------------------------------------------- the locks: Thrash / Outrage / Petal Dance (lockedmove) and the recharge turn
static Relay lockedStart(Battle& b, HCtx& c) { EffState* st = getVol(b, c.target, C_LOCKEDMOVE); if (!st) return U(); const MoveId mv = c.srcEff.k == EK_MOVE ? (MoveId)c.srcEff.id : M_NONE; const int n = b.random(2, 4);
  st = getVol(b, c.target, C_LOCKEDMOVE); if (st) { st->trueDuration = (int16_t)n; st->move = mv; } return U(); }
static Relay lockedRestart(Battle& b, HCtx& c) { EffState* st = getVol(b, c.target, C_LOCKEDMOVE); if (st && st->trueDuration >= 2) st->duration = 2; return U(); }
static Relay lockedResidual(Battle& b, HCtx& c) { EffState* st = getVol(b, c.target, C_LOCKEDMOVE); if (!st) return U(); st->trueDuration--; if (T(b, c).status == C_SLP) deleteVol(b, c.target, C_LOCKEDMOVE); return U(); }
static Relay lockedAfterMove(Battle& b, HCtx& c) { const EffState* st = getVol(b, c.target, C_LOCKEDMOVE); if (st && st->duration == 1) removeVolatile(b, c.target, C_LOCKEDMOVE); return U(); }
static Relay lockedEnd(Battle& b, HCtx& c) {   // rnbmod S274: no confusion if the move did not run this turn; from the move itself, it waits for the end of the turn
  if (!c.st || c.st->trueDuration > 1 || T(b, c).moveThisTurn != c.st->move) return U();
  if (b.rnbInResidual) addVolatile(b, c.target, C_CONFUSION, -1, EffRef(), false, false); else T(b, c).rnbFatigue = true; return U(); }
static Relay lockedLockMove(Battle& b, HCtx& c) { const EffState* st = getVol(b, c.target, C_LOCKEDMOVE); return st ? Relay::obj(st->move) : U(); }
void fatigueConfusion(Battle& b) {   // rnbmod S274: after the end-of-turn action
  int act[4]; const int n = b.allActive(act, true); for (int i = 0; i < n; i++) { const int r = act[i]; Mon& p = b.M(r); if (!p.rnbFatigue) continue; p.rnbFatigue = false; if (!p.hp || p.fainted) continue;
    addVolatile(b, r, C_CONFUSION, -1, EffRef(), false, false); if (p.item) singleEvent(b, E_Update, {EK_ITEM, p.item}, &p.itemState, r, -1, EffRef(), Relay::undef()); } }
static Relay rechargeBeforeMove(Battle& b, HCtx& c) { const int r = c.target; if (hasVol(b, r, C_TRUANT) && hasAbility(b, r, A_TRUANT)) return U();   // (the recharge turn leaves Truant's counter alone: rnbmod)
  b.logCant++; b.trace1("cant " + monName(b, r) + " recharge"); lxCant(b, r, LC_RECHARGE); removeVolatile(b, r, C_MUSTRECHARGE); return Relay::nul(); }
static Relay logOnly(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }

bool inlineAbil2(EffRef e, const std::string& cb) {
  const std::string k = effKey(e) + "|" + cb;
  static const char* const L[] = {
    "mc:electricterrain|durationCallback", "mc:grassyterrain|durationCallback", "mc:mistyterrain|durationCallback", "mc:psychicterrain|durationCallback",   // mons.cpp setTerrain
    "mc:electricterrain|onFieldStart", "mc:grassyterrain|onFieldStart", "mc:mistyterrain|onFieldStart", "mc:psychicterrain|onFieldStart",               // (its log lines)
    "mc:electricterrain|onFieldEnd", "mc:grassyterrain|onFieldEnd", "mc:mistyterrain|onFieldEnd", "mc:psychicterrain|onFieldEnd",
    "a:wonderskin|onModifyAccuracy",   // moves.cpp romAccuracy (a status move: never Triple Kick's later hits)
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
  X(A_HUSTLE, E_ModifyAccuracy, PRE_SOURCE, accMod); A(A_SANDVEIL, E_ModifyAccuracy, accMod); A(A_SNOWCLOAK, E_ModifyAccuracy, accMod); A(A_TANGLEDFEET, E_ModifyAccuracy, accMod); X(A_VICTORYSTAR, E_ModifyAccuracy, PRE_ANY, accMod);
  regConst(EK_ABILITY, A_MAGMAARMOR, E_CriticalHit, PRE_ON, Relay::f());
  A(A_STEELWORKER, E_BasePower, steelworkerBasePower); for (AbilityId a : {A_STEELYSPIRIT, A_POWERSPOT, A_BATTERY}) X(a, E_BasePower, PRE_ALLY, allyBasePower);
  X(A_FLUFFY, E_BasePower, PRE_SOURCE, fluffySourceBasePower); X(A_HEATPROOF, E_BasePower, PRE_SOURCE, heatproofSourceBasePower); A(A_HEATPROOF, E_Damage, heatproofDamage);
  A(A_SANDFORCE, E_BasePower, sandForceBasePower); A(A_SANDFORCE, E_Immunity, weatherImmune<0>);
  for (AbilityId a : {A_DARKAURA, A_FAIRYAURA}) { X(a, E_BasePower, PRE_ANY, auraBasePower); A(a, E_Start, logOnly); }
  A(A_HUSTLE, E_ModifyAtk, hustleModifyAtk); A(A_DEFEATIST, E_ModifyAtk, defeatistModify); A(A_DEFEATIST, E_ModifySpA, defeatistModify);
  A(A_SOLARPOWER, E_ModifySpA, solarPowerModifySpA); A(A_SOLARPOWER, E_Residual, solarPowerResidual); A(A_PLUS, E_ModifySpA, plusMinusModifySpA); A(A_MINUS, E_ModifySpA, plusMinusModifySpA);
  X(A_UNAWARE, E_ModifyBoost, PRE_ANY, unawareAnyModifyBoost);
  X(A_MULTISCALE, E_ModifyDamage, PRE_SOURCE, fullHpSourceModifyDamage); X(A_SHADOWSHIELD, E_ModifyDamage, PRE_SOURCE, fullHpSourceModifyDamage);
  X(A_FILTER, E_ModifyDamage, PRE_SOURCE, filterSourceModifyDamage); X(A_PRISMARMOR, E_ModifyDamage, PRE_SOURCE, filterSourceModifyDamage); X(A_FRIENDGUARD, E_ModifyDamage, PRE_ANY, friendGuardAnyModifyDamage);
  A(A_STAMINA, E_DamagingHit, boostOnHit<DEF, 1>); A(A_STEAMENGINE, E_DamagingHit, boostOnTypes<SPE, 6, T_WATER, T_FIRE, T_FIRE>); A(A_JUSTIFIED, E_DamagingHit, boostOnTypes<ATK, 1, T_DARK, T_DARK, T_DARK>);
  A(A_WATERCOMPACTION, E_DamagingHit, boostOnTypes<DEF, 2, T_WATER, T_WATER, T_WATER>); A(A_RATTLED, E_DamagingHit, boostOnTypes<SPE, 1, T_DARK, T_BUG, T_GHOST>); A(A_RATTLED, E_AfterBoost, rattledAfterBoost);
  A(A_GOOEY, E_DamagingHit, gooeyDamagingHit); A(A_TANGLINGHAIR, E_DamagingHit, gooeyDamagingHit); A(A_CUTECHARM, E_DamagingHit, cuteCharmDamagingHit); A(A_PERISHBODY, E_DamagingHit, perishBodyDamagingHit);
  A(A_SANDSPIT, E_DamagingHit, sandSpitDamagingHit); A(A_INNARDSOUT, E_DamagingHit, innardsOutDamagingHit); A(A_STEADFAST, E_Flinch, steadfastFlinch);
  A(A_SAPSIPPER, E_TryHit, sapSipperTryHit); X(A_SAPSIPPER, E_TryHitSide, PRE_ALLY, sapSipperAllyTryHitSide); A(A_SOUNDPROOF, E_TryHit, soundproofTryHit); X(A_SOUNDPROOF, E_TryHitSide, PRE_ALLY, soundproofAllyTryHitSide);
  A(A_BULLETPROOF, E_TryHit, bulletproofTryHit); A(A_WONDERGUARD, E_TryHit, wonderGuardTryHit); X(A_DAZZLING, E_TryMove, PRE_FOE, dazzlingFoeTryMove);
  X(A_DAMP, E_TryMove, PRE_ANY, dampAnyTryMove); X(A_DAMP, E_Damage, PRE_ANY, dampAnyDamage);
  A(A_IMMUNITY, E_Update, immunityUpdate); A(A_IMMUNITY, E_SetStatus, immunitySetStatus);
  A(A_PASTELVEIL, E_Start, pastelStart); X(A_PASTELVEIL, E_SwitchIn, PRE_ANY, pastelAnySwitchIn); A(A_PASTELVEIL, E_Update, immunityUpdate); A(A_PASTELVEIL, E_SetStatus, immunitySetStatus); X(A_PASTELVEIL, E_SetStatus, PRE_ALLY, pastelAllySetStatus);
  A(A_MAGMAARMOR, E_Update, magmaArmorUpdate); A(A_MAGMAARMOR, E_Immunity, weatherImmune<2>); A(A_LEAFGUARD, E_SetStatus, leafGuardSetStatus); A(A_LEAFGUARD, E_TryAddVolatile, leafGuardTryAddVolatile);
  A(A_COMATOSE, E_SetStatus, comatoseSetStatus); X(A_SWEETVEIL, E_SetStatus, PRE_ALLY, sweetVeilAllySetStatus); X(A_SWEETVEIL, E_TryAddVolatile, PRE_ALLY, sweetVeilAllyTryAddVolatile); X(A_AROMAVEIL, E_TryAddVolatile, PRE_ALLY, aromaVeilAllyTryAddVolatile);
  X(A_FLOWERVEIL, E_TryBoost, PRE_ALLY, flowerVeilAllyTryBoost); X(A_FLOWERVEIL, E_SetStatus, PRE_ALLY, flowerVeilAllySetStatus); X(A_FLOWERVEIL, E_TryAddVolatile, PRE_ALLY, flowerVeilAllyTryAddVolatile);
  A(A_SANDVEIL, E_Immunity, weatherImmune<0>); A(A_SNOWCLOAK, E_Immunity, weatherImmune<1>); A(A_ICEBODY, E_Immunity, weatherImmune<1>); A(A_ICEBODY, E_Weather, iceBodyWeather);
  for (AbilityId a : {A_AERILATE, A_GALVANIZE, A_PIXILATE, A_NORMALIZE}) { A(a, E_ModifyType, ateModifyType); A(a, E_BasePower, ateBasePower); }
  A(A_LIQUIDVOICE, E_ModifyType, liquidVoiceModifyType); A(A_UNSEENFIST, E_ModifyMove, unseenFistModifyMove); A(A_TRIAGE, E_ModifyPriority, triageModifyPriority); A(A_GALEWINGS, E_ModifyPriority, galeWingsModifyPriority);
  A(A_HEALER, E_Residual, healerResidual); A(A_BADDREAMS, E_Residual, badDreamsResidual); A(A_MOODY, E_Residual, moodyResidual); A(A_SCREENCLEANER, E_Start, screenCleanerStart);
  for (AbilityId a : {A_MOXIE, A_CHILLINGNEIGH, A_GRIMNEIGH, A_ASONEGLASTRIER, A_ASONESPECTRIER, A_BEASTBOOST}) X(a, E_AfterFaint, PRE_SOURCE, moxieSourceAfterFaint);
  X(A_SOULHEART, E_Faint, PRE_ANY, soulHeartAnyFaint);
  A(A_RIPEN, E_TryHeal, ripenTryHeal); A(A_RIPEN, E_ChangeBoost, ripenChangeBoost); X(A_RIPEN, E_ModifyDamage, PRE_SOURCE, ripenSourceModifyDamage); A(A_RIPEN, E_TryEatItem, logOnly); A(A_RIPEN, E_EatItem, ripenEatItem);
  for (AbilityId a : {A_PRIMORDIALSEA, A_DESOLATELAND}) { A(a, E_Start, strongStart); X(a, E_SetWeather, PRE_ANY, strongAnySetWeather); } A(A_DESOLATELAND, E_End, desolateLandEnd); regUnreached(EK_ABILITY, A_PRIMORDIALSEA, "onEnd");
  auto V = [&](Vid v, Ev e, HFn f) { reg(EK_COND, v, e, PRE_ON, f); };
  V(C_LOCKEDMOVE, E_Start, lockedStart); V(C_LOCKEDMOVE, E_Restart, lockedRestart); V(C_LOCKEDMOVE, E_Residual, lockedResidual); V(C_LOCKEDMOVE, E_AfterMove, lockedAfterMove); V(C_LOCKEDMOVE, E_End, lockedEnd); V(C_LOCKEDMOVE, E_LockMove, lockedLockMove);
  V(C_MUSTRECHARGE, E_BeforeMove, rechargeBeforeMove); V(C_MUSTRECHARGE, E_Start, logOnly); regConst(EK_COND, C_MUSTRECHARGE, E_LockMove, PRE_ON, Relay::obj(M_RECHARGE));
  A(A_EMERGENCYEXIT, E_DamagingHit, emergencyExitHit); A(A_WIMPOUT, E_DamagingHit, emergencyExitHit);
  for (AbilityId a : {A_EMERGENCYEXIT, A_WIMPOUT}) regUnreached(EK_ABILITY, a, "onEmergencyExit");   // (rnbmod: an empty function)
  A(A_IMPOSTER, E_SwitchIn, imposterSwitchIn);
  A(A_MAGICBOUNCE, E_TryHit, magicBounceTryHit); X(A_MAGICBOUNCE, E_TryHitSide, PRE_ALLY, magicBounceAllyTryHitSide);
  A(A_NEUTRALIZINGGAS, E_SwitchIn, gasSwitchIn); A(A_NEUTRALIZINGGAS, E_End, gasEnd);
  X(A_EELEVATE, E_AfterFaint, PRE_SOURCE, eelevateSourceAfterFaint); A(A_KLUTZ, E_Start, klutzStart); X(A_LIQUIDOOZE, E_TryHeal, PRE_SOURCE, liquidOozeSourceTryHeal);
  A(A_PARENTALBOND, E_PrepareHit, parentalBondPrepareHit); X(A_PARENTALBOND, E_ModifySecondaries, PRE_SOURCE, logOnly);   // (Secret Power: refused above)
  regUnreached(EK_ABILITY, A_HEATPROOF, "onSourceModifyAtkPriority"); regUnreached(EK_ABILITY, A_HEATPROOF, "onSourceModifySpAPriority");   // rnbmod drops the handlers, the priorities stay
  A(A_FORECAST, E_Start, forecastWeather); A(A_FORECAST, E_WeatherChange, forecastWeather); A(A_HUNGERSWITCH, E_Residual, hungerSwitchResidual);
  A(A_SHIELDSDOWN, E_Start, shieldsDown); A(A_SHIELDSDOWN, E_Residual, shieldsDown); A(A_SHIELDSDOWN, E_SetStatus, shieldsDownSetStatus); A(A_SHIELDSDOWN, E_TryAddVolatile, shieldsDownTryAddVolatile);
  A(A_STANCECHANGE, E_ModifyMove, stanceChangeModifyMove); X(A_BATTLEBOND, E_AfterFaint, PRE_SOURCE, battleBondSourceAfterFaint); A(A_BATTLEBOND, E_ModifyMove, battleBondModifyMove); A(A_POWERCONSTRUCT, E_Residual, powerConstructResidual);
  A(A_GULPMISSILE, E_DamagingHit, gulpMissileDamagingHit); X(A_GULPMISSILE, E_TryPrimaryHit, PRE_SOURCE, gulpMissileSourceTryPrimaryHit);
  A(A_DISGUISE, E_Damage, disguiseDamage); A(A_DISGUISE, E_CriticalHit, disguiseCrit); A(A_DISGUISE, E_Effectiveness, disguiseEffectiveness); A(A_DISGUISE, E_Update, disguiseUpdate);
  A(A_ICEFACE, E_Damage, iceFaceDamage); A(A_ICEFACE, E_CriticalHit, iceFaceCrit); A(A_ICEFACE, E_Effectiveness, iceFaceEffectiveness); A(A_ICEFACE, E_Update, iceFaceUpdate); A(A_ICEFACE, E_Start, iceFaceWeather); A(A_ICEFACE, E_WeatherChange, iceFaceWeather);
  A(A_INTREPIDSWORD, E_Start, swordShieldStart); A(A_DAUNTLESSSHIELD, E_Start, swordShieldStart);
  A(A_WANDERINGSPIRIT, E_DamagingHit, wanderingSpiritDamagingHit); A(A_MUMMY, E_DamagingHit, mummyDamagingHit);
  X(A_RECEIVER, E_Faint, PRE_ALLY, receiverAllyFaint); X(A_POWEROFALCHEMY, E_Faint, PRE_ALLY, receiverAllyFaint); A(A_TRACE, E_Start, traceStart); A(A_TRACE, E_Update, traceUpdate);
  A(A_PROTEAN, E_BeforeMove, proteanBeforeMove); A(A_LIBERO, E_BeforeMove, proteanBeforeMove); A(A_COLORCHANGE, E_AfterMoveSecondary, colorChange); A(A_COLORCHANGE, E_DamagingHit, colorChangeDamagingHit);
  A(A_GORILLATACTICS, E_Start, gorillaClear); A(A_GORILLATACTICS, E_End, gorillaClear); A(A_GORILLATACTICS, E_BeforeMove, gorillaBeforeMove); A(A_GORILLATACTICS, E_ModifyMove, gorillaModifyMove); A(A_GORILLATACTICS, E_DisableMove, gorillaDisableMove);
  A(A_GORILLATACTICS, E_BasePower, gorillaBasePower); A(A_COTTONDOWN, E_DamagingHit, cottonDownDamagingHit); A(A_STICKYHOLD, E_TakeItem, stickyHoldTakeItem); A(A_HARVEST, E_Residual, harvestResidual);
  A(A_MAGICIAN, E_AfterMoveSecondarySelf, magicianSelf); X(A_SYMBIOSIS, E_AfterUseItem, PRE_ALLY, symbiosisAllyAfterUseItem); A(A_PRESSURE, E_DeductPP, pressureDeductPP);
  A(A_STALWART, E_ModifyMove, stalwartModifyMove); A(A_PROPELLERTAIL, E_ModifyMove, stalwartModifyMove);
  A(A_INFILTRATOR, E_ModifyMove, infiltratorModifyMove); A(A_MIRRORARMOR, E_TryBoost, mirrorArmorTryBoost); A(A_STENCH, E_ModifyMove, stenchModifyMove);
  for (AbilityId a : {A_COMATOSE, A_FRISK, A_ANTICIPATION, A_PRESSURE}) A(a, E_Start, logOnly);
}
}  // namespace rnb
