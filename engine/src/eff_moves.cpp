// Moves (batch 2026-12-28): the handlers of moves.js callbacks as patched by rnbmod.js, a function per callback, and field.pseudoWeather's
// conditions. What the hit / turn code does by move id stays in moves.cpp / flow.cpp / mons.cpp; regInline names those callbacks here.
#include <algorithm>
#include <cmath>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Mon& T(Battle& b, HCtx& c) { return b.M(c.target); }
static Relay U() { return Relay::undef(); }
static Relay noopM(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }
static constexpr Vid MV(MoveId m) { return (Vid)(VMOVE | m); }

// ---------------------------------------------------------------- field.pseudoWeather
static Relay gravityModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k != Relay::NUM) return U(); b.chainModify(6840, 4096); return U(); }
static Relay gravityDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < p.nmoves; k++) if (DEX.moves[p.moves[k].id].flags & F_GRAVITY) p.moves[k].disabled = true; return U(); }
static Relay gravityBeforeMove(Battle& b, HCtx& c) { if (!b.hasActiveMove || !(b.activeMove.flags & F_GRAVITY)) return U(); b.logCant++; lxCant(b, c.target, LC_GRAVITY, b.activeMove.id); return Relay::f(); }

static Relay ionDelugeModifyType(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_NORMAL) b.activeMove.type = T_ELECTRIC; return U(); }
static Relay gravAppleBasePower(Battle& b, HCtx& c) { (void)c; if (hasPseudo(b, M_GRAVITY)) b.chainModifyF(1.5); return U(); }

// ---------------------------------------------------------------- base power, conditions of use, simple hits
static bool moveIs(Battle& b, MoveId m) { return b.hasActiveMove && b.activeMove.id == m; }
static Relay plainFail(Battle& b, int r) { lxAttr(b, LA_STILL); lxFail(b, r, LF2_PLAIN); return Relay::nul(); }
static Relay firstImpressionTry(Battle& b, HCtx& c) { return b.M(c.target).activeMoveActions > 1 ? Relay::f() : U(); }
static Relay lashOutBasePower(Battle& b, HCtx& c) { const Mon& p = b.M(c.target); if (b.turn > 0 && p.rnbLoweredTurn == b.turn) b.chainModifyF(2); return U(); }   // rnbmod: a stat fell THIS turn
template <int OTHER> static Relay fusionBasePower(Battle& b, HCtx& c) { (void)c; if (b.rnbLastUsedMove == OTHER) b.chainModifyF(2); return U(); }   // rnbmod S257: gLastUsedMove
static Relay photonGeyserModifyMove(Battle& b, HCtx& c) { (void)c; b.activeMove.category = b.rnbSwapCat ? PHYSICAL : SPECIAL; return U(); }
static Relay metalBurstTry(Battle& b, HCtx& c) { const Mon& p = b.M(c.target);
  for (auto& a : p.atkBy) if (a.src >= 0) { const int o = b.monAtBid(a.slot); if (o >= 0 && o / 6 != c.target / 6 && b.M(o).hp > 0 && !b.M(o).fainted) return U(); }
  return Relay::f(); }
static Relay dreamEaterTryImmunity(Battle& b, HCtx& c) { return Relay::b(b.M(c.target).status == C_SLP || hasAbility(b, c.target, A_COMATOSE)); }
static Relay burnUpTryMove(Battle& b, HCtx& c) {   // rnbmod M003 / S171 / S205: 2 PP a use (1 + 1 + Pressure); fails without a Fire type (1 PP) or with no PP left for the second
  Mon& p = b.M(c.target);
  if (!hasType(b, c.target, T_FIRE)) { lxFail(b, c.target, LF2_PLAIN); lxAttr(b, LA_STILL); return Relay::nul(); }
  for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id == M_BURNUP && !b.activeMove.isExternal) {
    if (p.moves[i].pp <= 0) { lxFail(b, c.target, LF2_PLAIN); return Relay::nul(); }
    const int t = c.source; const int pr = t >= 0 && t != c.target && b.M(t).hp && hasAbility(b, t, A_PRESSURE) ? 1 : 0;
    p.moves[i].pp = (int8_t)std::max(0, p.moves[i].pp - 1 - pr); break; }
  return U(); }
static Relay burnUpAfterSub(Battle& b, HCtx& c) { (void)c; b.activeMove.rnbSubHit = true; return U(); }
static Relay belchDisableMove(Battle& b, HCtx& c) { Mon& p = b.M(c.target); if (!p.ateBerry) for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id == M_BELCH) p.moves[i].disabled = true; return U(); }
static Relay belchTry(Battle& b, HCtx& c) { return Relay::b(b.M(c.target).ateBerry); }
static Relay fellStingerSelf(Battle& b, HCtx& c) {   // rnbmod S292: a hit redirected to the other foe gives nothing (doubles)
  if (b.dbl() && b.curActChoice == CH_MOVE && b.curActPk == c.target && b.curActLoc && getAtLoc(b, c.target, b.curActLoc) != c.source) return U();
  if (c.source < 0 || b.M(c.source).fainted || b.M(c.source).hp <= 0) { Boosts bo; bo.add(ATK, 3); battleBoost(b, bo, c.target, c.target, effMove(M_FELLSTINGER), false, false, true, true, true); }
  return U(); }
static Relay lastResortTry(Battle& b, HCtx& c) { const Mon& p = b.M(c.target); if (p.nmoves < 2) return Relay::f(); bool has = false;
  for (int i = 0; i < p.nmoves; i++) { if (p.moves[i].id == M_LASTRESORT) { has = true; continue; } if (!p.moves[i].used) return Relay::f(); }
  return Relay::b(has); }
static Relay growthModifyMove(Battle& b, HCtx& c) { (void)c; if (b.weather == C_SUNNYDAY) b.activeMove.boostMul = 2; return U(); }
static Relay howlHit(Battle& b, HCtx& c) {   // rnbmod: the user first, then a live ally
  Boosts bo; bo.add(ATK, 1); const Relay r = battleBoost(b, bo, c.target, c.target, effMove(M_HOWL), false, false, true, true, true);
  int al[2]; const int n = b.alliesAndSelf(c.target / 6, al); for (int i = 0; i < n; i++) if (al[i] != c.target && !b.M(al[i]).fainted && b.M(al[i]).hp) battleBoost(b, bo, al[i], c.target, effMove(M_HOWL), false, false, true, true, true);
  return r; }
static Relay multiAttackType(Battle& b, HCtx& c) { if (ignoringItem(b, c.target)) return U(); int t = T_NORMAL;   // runEvent('Memory', ..., 'Normal'): the held memory's type
  const ItemId it = b.M(c.target).item; if (it && itemHasCb(it, "onMemory")) { std::string n = DEX.itemIds[it - 1]; n = n.substr(0, n.size() - 6); n[0] = (char)toupper(n[0]); t = DEX.typeIndex(n); }
  b.activeMove.type = (uint8_t)t; return U(); }
static Relay revelationDanceType(Battle& b, HCtx& c) { uint8_t ty[3]; const int n = getTypes(b, c.target, ty); b.activeMove.type = !ty[0] && n > 1 ? ty[1] : ty[0]; return U(); }
static Relay auraWheelTry(Battle& b, HCtx& c) { if (DEX.species[b.M(c.target).species].baseSpecies == "Morpeko") return U(); return plainFail(b, c.target); }
static Relay auraWheelType(Battle& b, HCtx& c) { b.activeMove.type = DEX.species[b.M(c.target).species].name == "Morpeko-Hangry" ? T_DARK : T_ELECTRIC; return U(); }
static Relay hyperspaceFuryTry(Battle& b, HCtx& c) { if (DEX.species[b.M(c.target).species].name == "Hoopa-Unbound") return U(); return plainFail(b, c.target); }
static Relay trapHit(Battle& b, HCtx& c) { const Relay r = addVolatileLinked(b, c.target, C_TRAPPED, c.source, effMove(b.activeMove.id), C_TRAPPER); return r; }   // Mean Look, Block
static Relay thousandWavesHit(Battle& b, HCtx& c) { if (b.M(c.source).isActive) addVolatileLinked(b, c.target, C_TRAPPED, c.source, effMove(M_THOUSANDWAVES), C_TRAPPER); return U(); }
static Relay jawLockHit(Battle& b, HCtx& c) { addVolatileLinked(b, c.source, C_TRAPPED, c.target, effMove(M_JAWLOCK), C_TRAPPER); addVolatileLinked(b, c.target, C_TRAPPED, c.source, effMove(M_JAWLOCK), C_TRAPPER); return U(); }
static Relay healOrFail(Battle& b, HCtx& c, double amount) {   // heal(...) without a target or effect; at full HP: '-fail heal' and NOT_FAIL
  const Relay h = battleHeal(b, amount, -1, -1, EffRef(), false, false, false); if (h.truthy()) return Relay::t();
  b.logFailHeal++; lxFail(b, c.target, LF2_HEAL); return Relay::notFail(); }
static Relay shoreUpHit(Battle& b, HCtx& c) { return healOrFail(b, c, b.modifyF(b.M(c.target).maxhp, b.weather == C_SANDSTORM ? 0.667 : 0.5)); }   // (battleHeal: the ROM's rounding)
static Relay healPulseHit(Battle& b, HCtx& c) { const int m = b.M(c.target).baseMaxhp; return healOrFail(b, c, hasAbility(b, c.source, A_MEGALAUNCHER) ? b.modifyF(m, 0.75) : std::ceil(m * 0.5)); }
static Relay steelBeamAfterMove(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.mindBlownRecoil) mindBlown(b, c.target, M_STEELBEAM); return U(); }   // missed or blocked
static void setHP(Battle& b, int r, int d) { Mon& p = b.M(r); if (!p.hp) return; p.hp = (int16_t)std::min((int)p.maxhp, std::max(1, d)); }   // Pokemon.sethp
static Relay painSplitHit(Battle& b, HCtx& c) { const int t = b.M(c.target).hp, avg = std::max(1, (t + b.M(c.source).hp) / 2); setHP(b, c.target, t - (t - avg)); setHP(b, c.source, avg); return U(); }
static Relay pollenPuffTryHit(Battle& b, HCtx& c) { if (c.source / 6 == c.target / 6) { b.activeMove.basePower = 0; b.activeMove.infiltrates = true; } return U(); }
static Relay pollenPuffTryMove(Battle& b, HCtx& c) { if (c.source >= 0 && c.source / 6 == c.target / 6 && hasVol(b, c.target, MV(M_HEALBLOCK))) { b.logCant++; return Relay::f(); } return U(); }
static Relay pollenPuffHit(Battle& b, HCtx& c) { if (c.source / 6 != c.target / 6) return U(); return battleHeal(b, std::floor(b.M(c.target).baseMaxhp * 0.5), -1, -1, EffRef(), false, false, false).truthy() ? U() : Relay::notFail(); }
static Relay refreshHit(Battle& b, HCtx& c) { const CondId s = b.M(c.target).status; if (!s || s == C_SLP || s == C_FRZ) return Relay::f(); cureStatus(b, c.target); return U(); }
static Relay smellingSaltsHit(Battle& b, HCtx& c) { if (b.M(c.target).status == C_PAR) cureStatus(b, c.target); return U(); }
static Relay soakHit(Battle& b, HCtx& c) { uint8_t ty[3]; const int n = getTypes(b, c.target, ty); const uint8_t w = T_WATER;
  if ((n == 1 && ty[0] == T_WATER) || !setType(b, c.target, &w, 1)) { lxFail(b, c.target, LF2_PLAIN); return Relay::nul(); } return U(); }
static Relay acupressureHit(Battle& b, HCtx& c) { int st[7], n = 0; for (int k = 0; k < 7; k++) if (b.M(c.target).boosts[k] < 6) st[n++] = k; if (!n) return Relay::f();
  Boosts bo; bo.add(st[b.random(n)], 2); battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false); return U(); }

void registerMoveHandlers() {
  auto V = [](Vid id, Ev e, HFn f) { reg(EK_COND, id, e, PRE_ON, f); };
  auto M = [](MoveId id, Ev e, HFn f) { reg(EK_MOVE, id, e, PRE_ON, f); }; (void)M;
  auto inl = [](EffKind k, uint16_t id, std::initializer_list<const char*> cbs) { for (auto* cb : cbs) regInline(k, id, cb); };
  // field conditions: mons.cpp addPseudoWeather / removePseudoWeather
  for (MoveId m : {M_TRICKROOM, M_GRAVITY, M_MAGICROOM, M_WONDERROOM}) inl(EK_COND, MV(m), {"durationCallback", "onFieldStart", "onFieldRestart", "onFieldEnd"});
  V(MV(M_WONDERROOM), E_ModifyMove, noopM);   // moves.cpp getDamage (Body Press); a handler all the same: it ties with Gravity's
  // base power, conditions of use, simple hits (basePowerCallback / damageCallback / onModifyTarget: moves.cpp)
  for (MoveId m : {M_RETURN, M_FRUSTRATION, M_GYROBALL, M_ELECTROBALL, M_REVENGE, M_AVALANCHE, M_WRINGOUT, M_CRUSHGRIP, M_SMELLINGSALTS, M_WATERSHURIKEN, M_POWERTRIP}) inl(EK_MOVE, m, {"basePowerCallback"});
  for (MoveId m : {M_NATURESMADNESS, M_FINALGAMBIT, M_PSYWAVE, M_METALBURST}) inl(EK_MOVE, m, {"damageCallback"});
  inl(EK_MOVE, M_METALBURST, {"onModifyTarget"}); M(M_METALBURST, E_Try, metalBurstTry); M(M_FIRSTIMPRESSION, E_Try, firstImpressionTry); M(M_LASHOUT, E_BasePower, lashOutBasePower);
  M(M_FUSIONFLARE, E_BasePower, fusionBasePower<M_FUSIONBOLT>); M(M_FUSIONBOLT, E_BasePower, fusionBasePower<M_FUSIONFLARE>); M(M_PHOTONGEYSER, E_ModifyMove, photonGeyserModifyMove);
  M(M_DREAMEATER, E_TryImmunity, dreamEaterTryImmunity); M(M_BURNUP, E_TryMove, burnUpTryMove); M(M_BURNUP, E_AfterSubDamage, burnUpAfterSub);
  M(M_BELCH, E_DisableMove, belchDisableMove); M(M_BELCH, E_Try, belchTry); M(M_FELLSTINGER, E_AfterMoveSecondarySelf, fellStingerSelf); M(M_LASTRESORT, E_Try, lastResortTry);
  M(M_GROWTH, E_ModifyMove, growthModifyMove); M(M_HOWL, E_Hit, howlHit); M(M_MULTIATTACK, E_ModifyType, multiAttackType); M(M_REVELATIONDANCE, E_ModifyType, revelationDanceType);
  M(M_AURAWHEEL, E_Try, auraWheelTry); M(M_AURAWHEEL, E_ModifyType, auraWheelType); M(M_HYPERSPACEFURY, E_Try, hyperspaceFuryTry);
  M(M_THOUSANDWAVES, E_Hit, thousandWavesHit); M(M_JAWLOCK, E_Hit, jawLockHit); M(M_MEANLOOK, E_Hit, trapHit); M(M_BLOCK, E_Hit, trapHit);
  M(M_SHOREUP, E_Hit, shoreUpHit); M(M_HEALPULSE, E_Hit, healPulseHit); M(M_STEELBEAM, E_AfterMove, steelBeamAfterMove); M(M_PAINSPLIT, E_Hit, painSplitHit);
  M(M_POLLENPUFF, E_TryHit, pollenPuffTryHit); M(M_POLLENPUFF, E_TryMove, pollenPuffTryMove); M(M_POLLENPUFF, E_Hit, pollenPuffHit); M(M_REFRESH, E_Hit, refreshHit);
  M(M_SMELLINGSALTS, E_Hit, smellingSaltsHit); M(M_SOAK, E_Hit, soakHit); M(M_ACUPRESSURE, E_Hit, acupressureHit);
  for (ItemId i = (ItemId)1; i < I_COUNT; i = (ItemId)(i + 1)) if (DEX.items[i].exists && itemHasCb(i, "onMemory")) inl(EK_ITEM, i, {"onMemory"});
  inl(EK_COND, MV(M_IONDELUGE), {"onFieldStart"}); V(MV(M_IONDELUGE), E_ModifyType, ionDelugeModifyType); M(M_GRAVAPPLE, E_BasePower, gravAppleBasePower);
  V(MV(M_GRAVITY), E_ModifyAccuracy, gravityModifyAccuracy); V(MV(M_GRAVITY), E_DisableMove, gravityDisableMove); V(MV(M_GRAVITY), E_BeforeMove, gravityBeforeMove); V(MV(M_GRAVITY), E_ModifyMove, gravityBeforeMove);
}
}  // namespace rnb
