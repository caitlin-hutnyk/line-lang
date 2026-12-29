// Item handlers, part 2: one C++ function per Showdown callback, as patched by rnbmod.js (effects.cpp has the first part).
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Relay U() { return Relay::undef(); }

// ---------------------------------------------------------------- terrain seeds (item.boosts: mons.cpp useItem)
static bool seedOn(Battle& b, ItemId i) { return isTerrain(b, i == I_ELECTRICSEED ? M_ELECTRICTERRAIN : i == I_GRASSYSEED ? M_GRASSYTERRAIN : i == I_MISTYSEED ? M_MISTYTERRAIN : M_PSYCHICTERRAIN); }
static Relay seedStart(Battle& b, HCtx& c) { if (!ignoringItem(b, c.target) && seedOn(b, (ItemId)b.effect.id)) useItem(b, c.target); return U(); }
static Relay seedTerrainChange(Battle& b, HCtx& c) { if (seedOn(b, (ItemId)b.effect.id)) useItem(b, c.target); return U(); }

static Relay rockyHelmetDamagingHit(Battle& b, HCtx& c) {
  if (c.source >= 0 && checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, c.source, c.target)) battleDamage(b, b.M(c.source).baseMaxhp / 6.0, c.source, c.target, EffRef(), false, true, true, false);
  return U(); }
// Adrenaline Orb: Intimidate's boost event (also a blocked one: atk absent), not when Attack could not change (atk 0)
static Relay adrenalineOrbAfterBoost(Battle& b, HCtx& c) {
  const Boosts* bo = (const Boosts*)c.relay.p; if (b.M(c.target).boosts[SPE] == 6) return U();
  if (bo) for (int i = 0; i < bo->n; i++) if (bo->stat[i] == ATK && !bo->val[i]) return U();
  if (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE) useItem(b, c.target); return U(); }
// ---------------------------------------------------------------- pinch stat berries (rnbmod 2392-2455: who gets the raise)
static Relay pinchUpdate(Battle& b, HCtx& c) { const Mon& p = b.M(c.target); if (p.hp <= p.maxhp / 4.0 || (p.hp <= p.maxhp / 2.0 && hasAbility(b, c.target, A_GLUTTONY) && p.abilityState.gluttony)) eatItem(b, c.target); return U(); }
static int pinchStat(int it) { switch (it) { case I_LIECHIBERRY: return ATK; case I_GANLONBERRY: return DEF; case I_SALACBERRY: return SPE; case I_PETAYABERRY: return SPA; case I_APICOTBERRY: return SPD; default: return -1; } }
static Relay pinchTryEatItem(Battle& b, HCtx& c) { const Mon& p = b.M(c.target); const int st = pinchStat(b.effect.id); if (st >= 0) return p.boosts[st] >= 6 ? Relay::f() : U(); for (int k : {ATK, DEF, SPA, SPD, SPE}) if (p.boosts[k] < 6) return U(); return Relay::f(); }
static int p1Lead(Battle& b) { const int q = b.activeRef(0, 0); return q >= 0 && !b.M(q).fainted ? q : -1; }
// where the raise goes: -1 = the event's target (the eater), another mon, or -2 = the ROM raises nobody (the handler returns false)
int pinchTarget(Battle& b, int hold, bool roomService) {
  auto tgtMon = [&]() { return b.rnbTgt < 0 ? -1 : b.activeRef(b.rnbTgt & 1, b.rnbTgt >> 1); };
  const int lead = p1Lead(b);
  if (!roomService) {
    if (b.turn == 0 && lead >= 0) return lead;   // C18
    if (b.turn > 0 && hold >= 0 && (b.rnbDeferMask >> b.bid(hold) & 1)) {   // S116
      if (b.rnbAction.choice == CH_MOVE && b.rnbTgt >= 0) { const int q = tgtMon(); return q; }
      return lead >= 0 ? lead : -1; }
    if (b.turn > 0 && b.rnbTgt >= 0 && hold >= 0 && b.M(hold).rnbSelfHurtAct == b.rnbActSeq) return lead >= 0 && b.M(lead).hp ? lead : -1;   // S95
    if (b.turn > 0 && hold >= 0 && b.rnbDeferFaint && !b.hasActiveMove) { const int q = b.activeRef(0, 0); if (q >= 0 && q != hold) return !b.M(q).hp || b.M(q).fainted ? -2 : q; return -1; } }   // S200
  if (b.turn > 0 && hold >= 6 && !b.hasActiveMove && b.rnbP1InstaTurn == b.turn && b.activeRef(0, 0) >= 0 && b.M(b.activeRef(0, 0)).hp && b.M(hold).activeTurns == 0) return b.activeRef(0, 0);   // S182, S248
  if (!roomService && b.turn > 0 && hold >= 0 && b.hasActiveMove && b.activePokemon == hold && b.rnbTgt >= 0) { const int q = tgtMon(); if (q >= 0 && q != hold) return !b.M(q).hp || b.M(q).fainted ? -2 : q; }   // S177
  return -1; }
static Relay pinchEat(Battle& b, HCtx& c) {
  int st = pinchStat(b.effect.id), n = 1;
  if (st < 0) { int l[5], k = 0; for (int s : {ATK, DEF, SPA, SPD, SPE}) if (b.M(c.target).boosts[s] < 6) l[k++] = s; if (!k) return U(); st = l[b.random(k)]; n = 2; }
  int hold = c.target; for (int r = 0; r < 12; r++) if (c.st == &b.M(r).itemState) hold = r;   // effectState.target: the holder (Bug Bite: the robbed mon)
  int t = pinchTarget(b, hold, false); if (t == -2) return U();
  const bool re = t >= 0; if (!re) t = c.target;
  if (re && t != hold) { const bool hr = hasAbility(b, hold, A_RIPEN), tr = hasAbility(b, t, A_RIPEN); if (hr != tr) { if (hr) n *= 2; b.rnbNoRipen = tr; } }   // S156
  const int32_t rt = b.M(t).rnbRaisedTurn; const bool robbed = !re && hold != t, up = b.M(hold).boosts[st] < 6;
  Boosts bo; bo.add(st, n); battleBoost(b, bo, t, -1, EffRef(), false, false, true, false, false); b.rnbNoRipen = false;
  if (robbed) { b.M(t).rnbRaisedTurn = rt; if (up) b.M(hold).rnbRaisedTurn = b.turn; }   // rnbmod's __rnbRaisedTurn mark looks at effectState.target (Pluck, Bug Bite: the robbed mon)
  return U(); }
// ---------------------------------------------------------------- held items that only name a species or a type
static int itemType(int it) { const std::string& s = DEX.itemIds[it - 1]; static const char* const T_[][2] = {
    {"bug", "insect"}, {"dark", "dread"}, {"dragon", "draco"}, {"electric", "zap"}, {"fairy", "pixie"}, {"fighting", "fist"}, {"fire", "flame"}, {"flying", "sky"}, {"ghost", "spooky"}, {"grass", "meadow"}, {"ground", "earth"},
    {"ice", "icicle"}, {"poison", "toxic"}, {"psychic", "mind"}, {"rock", "stone"}, {"steel", "iron"}, {"water", "splash"}};
  static const uint8_t TY[] = {T_BUG, T_DARK, T_DRAGON, T_ELECTRIC, T_FAIRY, T_FIGHTING, T_FIRE, T_FLYING, T_GHOST, T_GRASS, T_GROUND, T_ICE, T_POISON, T_PSYCHIC, T_ROCK, T_STEEL, T_WATER};
  for (int i = 0; i < 17; i++) if (s == std::string(T_[i][1]) + "plate" || s == std::string(T_[i][0]) + "memory") return TY[i];
  return 0; }
static Relay plateBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == itemType(b.effect.id)) b.chainModify(4915, 4096); return U(); }
static bool ofBase(Battle& b, int r, const char* n) { return r >= 0 && DEX.species[b.M(r).baseSpecies].baseSpecies == n; }
static Relay zoomLensSourceModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k == Relay::NUM && willMove(b, c.target) < 0) b.chainModify(4915, 4096); return U(); }   // (later hits of a multi-accuracy move; the ROM accuracy step applies the lens itself: romAccuracy)
static Relay mentalHerbUpdate(Battle& b, HCtx& c) {
  const Vid V[6] = {(Vid)(VMOVE | M_ATTRACT), (Vid)(VMOVE | M_TAUNT), (Vid)(VMOVE | M_ENCORE), (Vid)(VMOVE | M_TORMENT), (Vid)(VMOVE | M_DISABLE), (Vid)(VMOVE | M_HEALBLOCK)};
  for (int i = 0; i < 6; i++) if (hasVol(b, c.target, V[i])) {
    if (!useItem(b, c.target)) return U();
    for (int j = 0; j < 6; j++) { removeVolatile(b, c.target, V[j]); if (!i && !j) hkLogX(b, LX_END, hkRef(b, c.target), hkEff(effCond(V[0])), 0); }
    return U(); }
  return U(); }
static Relay throatSpraySelf(Battle& b, HCtx& c) { if (b.hasActiveMove && (b.activeMove.flags & F_SOUND)) useItem(b, c.target); return U(); }
static Relay roomServiceStart(Battle& b, HCtx& c) { if (!ignoringItem(b, c.target) && hasPseudo(b, M_TRICKROOM)) useItem(b, c.target); return U(); }
static Relay roomServiceChange(Battle& b, HCtx& c) { if (hasPseudo(b, M_TRICKROOM)) useItem(b, c.holder, c.holder); return U(); }
static Relay loadedDiceModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && DEX.moves[b.activeMove.id].multiaccuracy) b.activeMove.noMultiAcc = true; return U(); }
static Relay bigRootTryHeal(Battle& b, HCtx& c) { (void)b; const EffRef e = c.srcEff;   // (Leech Seed: its own code reads the seeded mon's)
  if ((e.k == EK_PSEUDO && e.id == PS_DRAIN) || (e.k == EK_COND && (e.id == (VMOVE | M_INGRAIN) || e.id == (VMOVE | M_AQUARING))) || (e.k == EK_MOVE && (e.id == M_INGRAIN || e.id == M_AQUARING || e.id == M_STRENGTHSAP))) return Relay::num(std::max(1.0, std::floor(c.relay.n * 1300 / 1000)));
  return U(); }
static Relay shellBellSelf(Battle& b, HCtx& c) {   // the last target in the ROM's order: the highest battler id's first damage
  const int r = c.target; if (b.M(r).forceSwitchFlag || !b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  switch (m.id) { case M_SUPERFANG: case M_NATURESMADNESS: case M_RUINATION: case M_GUILLOTINE: case M_HORNDRILL: case M_FISSURE: case M_SHEERCOLD: return U(); default: break; }
  int d = m.totalDamage; bool any = d != 0;
  if (m.hitKeys) { int t = 3; while (!(m.hitKeys >> t & 1)) t--; d = m.rnbFirstHit[t]; any = d > 0 || (m.disg >> t & 1); }
  if (any) battleHeal(b, std::max(1.0, std::floor(d / 8.0)), r, -1, EffRef(), true, false, false); return U(); }
static Relay metronomeStart(Battle& b, HCtx& c) { addVolatile(b, c.target, C_METRONOME, -1, EffRef(), false, false); return U(); }
static bool callsMove(MoveId id) { for (MoveId x : {M_ASSIST, M_COPYCAT, M_MEFIRST, M_METRONOME, M_MIRRORMOVE, M_NATUREPOWER, M_SLEEPTALK}) if (id == x) return true; return false; }
static Relay metronomeTryMove(Battle& b, HCtx& c) { const int r = c.target; if (!hasItem(b, r, I_METRONOME)) { removeVolatile(b, r, C_METRONOME); return U(); }
  if (!b.hasActiveMove || callsMove(b.activeMove.id)) return U(); EffState* s = getVol(b, r, C_METRONOME); if (!s) return U(); const MoveId id = b.activeMove.id; const bool two = hasVol(b, r, C_TWOTURNMOVE);
  if (s->move == id && (s->lastTurn == b.turn - 1 || two)) s->num++; else s->num = two && s->move != id ? 1 : 0;
  s->move = id; s->lastTurn = (int16_t)b.turn; return U(); }
static Relay metronomeModifyDamage(Battle& b, HCtx& c) { static const int D[6] = {4096, 4915, 5734, 6553, 7372, 8192}; const EffState* s = getVol(b, c.target, C_METRONOME); if (s) b.chainModify(D[std::min<int>(s->num, 5)], 4096); return U(); }
static Relay redCardAMS(Battle& b, HCtx& c) {   // the card goes (and Life Orb / Shell Bell run for the newcomer) in flow.cpp dragIn
  const int t = c.target, s = c.source; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove; if (m.disg >> b.bid(t) & 1) return U();   // S289
  if (s < 0 || s == t || !b.M(s).hp || !b.M(t).hp || m.category == STATUS) return U(); Mon& u = b.M(s);
  if (!u.isActive || !canDrag(b, s / 6) || u.forceSwitchFlag || b.M(t).forceSwitchFlag) return U();
  if (runEvent(b, E_DragOut, s, t, effMove(m.id), Relay::undef()).truthy()) { u.forceSwitchFlag = true; const int k = b.bid(t); u.rcDrag = true; u.rcHolder = (int8_t)t; u.rcDmg = (m.hitKeys >> k & 1) && m.rnbFirstHit[k] ? m.rnbFirstHit[k] : m.totalDamage; }
  else useItem(b, t, s);
  return U(); }
static Relay ejectPackAfterBoost(Battle& b, HCtx& c) { if (c.st->eject || (b.hasActiveMove && b.activeMove.id == M_PARTINGSHOT)) return U();
  const Boosts* bo = (const Boosts*)c.relay.p; bool neg = false; if (bo) for (int i = 0; i < bo->n; i++) neg |= bo->val[i] < 0; if (!neg) return U();
  c.st->eject = true; b.M(c.target).rnbEPOwnDrop = c.source == c.target && b.hasActiveMove && b.activePokemon == c.target; return U(); }
static Relay ejectPackUse1(Battle& b, HCtx& c) { const int r = c.holder >= 0 ? c.holder : c.target; if (b.M(r).itemState.eject) useItem(b, r); return U(); }
static Relay ejectPackUseItem(Battle& b, HCtx& c) { const int p = c.target; Mon& m = b.M(p);
  if (p >= 6 && !canSwitch(b, 1) && !(b.hasActiveMove && b.activeMove.id == M_PARTINGSHOT) && !m.rnbEPOwnDrop) { m.rnbEPSelf = true; return Relay::t(); }   // S273
  if (!canSwitch(b, p / 6)) return Relay::f(); int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) if (b.M(act[i]).switchFlag == 1) return Relay::f(); return Relay::t(); }
static Relay ejectPackOnUse(Battle& b, HCtx& c) { const int p = c.target; Mon& m = b.M(p);
  if (m.rnbEPSelf) { m.rnbEPSelf = false; for (int i = 0; i < 7; i++) m.boosts[i] = 0;
    int k = 0; for (int i = 0; i < b.nq; i++) if (!(b.queue[i].pokemon == p && (b.queue[i].choice == CH_MOVE || b.queue[i].choice == CH_BEFORETURNMOVE))) { if (k != i) b.queue[k] = b.queue[i]; k++; } b.nq = k; }
  else m.switchFlag = 1;
  if (b.turn == 0 && m.switchFlag) { b.side[p / 6].rnbEPMon = (int8_t)(p % 6); b.side[p / 6].rnbEPPos = m.position; } return U(); }
static Relay ejectPackEnd(Battle& b, HCtx& c) { (void)b; if (c.st) c.st->eject = false; return U(); }
static Relay umbrellaEnd(Battle& b, HCtx& c) {   // the weather reaches the holder again (Forecast); onStart / onUpdate only act on an ignored item (Klutz, Embargo...)
  if (rainy(b.weather) || sunnyW(b.weather)) runEvent(b, E_WeatherChange, c.target, c.target, b.effect, Relay::undef()); return U(); }
static Relay primalSwitchIn(Battle& b, HCtx& c) { const int r = c.target; const Mon& p = b.M(r); const bool blue = b.effect.id == I_BLUEORB;
  if (p.isActive && p.baseSpecies == (blue ? S_KYOGRE : S_GROUDON)) formeChange(b, r, blue ? S_KYOGREPRIMAL : S_GROUDONPRIMAL, b.effect, true); return U(); }
static Relay primalTakeItem(Battle& b, HCtx& c) { return DEX.species[b.M(c.target).baseSpecies].baseSpecies == (b.effect.id == I_BLUEORB ? "Kyogre" : "Groudon") ? Relay::f() : Relay::t(); }
static Relay formeItemTakeItem(Battle& b, HCtx& c) {   // plates (Arceus), memories (Silvally), Griseous Orb (Giratina): neither the holder nor the taker may be the species
  const std::string& s = DEX.itemIds[b.effect.id - 1]; const char* n = b.effect.id == I_GRISEOUSORB ? "Giratina" : s.size() > 6 && s.compare(s.size() - 6, 6, "memory") == 0 ? "Silvally" : "Arceus";
  return ofBase(b, c.source, n) || ofBase(b, c.target, n) ? Relay::f() : Relay::t(); }
static Relay griseousOrbBasePower(Battle& b, HCtx& c) { if (ofBase(b, c.target, "Giratina") && b.hasActiveMove && (b.activeMove.type == T_GHOST || b.activeMove.type == T_DRAGON)) b.chainModify(4915, 4096); return U(); }
static bool isLati(Battle& b, int r) { return ofBase(b, r, "Latios") || ofBase(b, r, "Latias"); }
static Relay soulDewBasePower(Battle& b, HCtx& c) { if (b.hasActiveMove && isLati(b, c.target) && b.activeMove.category == SPECIAL) b.chainModifyF(1.5); return U(); }
static Relay soulDewModifySpD(Battle& b, HCtx& c) { if (isLati(b, c.target)) b.chainModifyF(1.5); return U(); }
static Relay thickClubModifyAtk(Battle& b, HCtx& c) { if (ofBase(b, c.target, "Cubone") || ofBase(b, c.target, "Marowak")) b.chainModifyF(2); return U(); }
static Relay leekCritRatio(Battle& b, HCtx& c) { const std::string& s = DEX.species[b.M(c.target).baseSpecies].baseSpecies; return s.compare(0, 8, "Farfetch") == 0 || s.compare(0, 9, "Sirfetch") == 0 ? Relay::num(c.relay.n + 2) : U(); }
static Relay stickyBarbResidual(Battle& b, HCtx& c) { battleDamage(b, b.M(c.target).baseMaxhp / 8.0, c.target, -1, EffRef(), false, true, false, false); return U(); }
static Relay stickyBarbHit(Battle& b, HCtx& c) {   // onHit(target, source, move): a contact hit by an itemless mon takes the barb
  const int t = c.target, s = c.source; if (!b.M(t).hp || s < 0 || s == t || b.M(s).item || !b.hasActiveMove || !checkMoveMakesContact(b, b.activeMove.flags, s, t)) return U();
  const ItemId it = takeItem(b, t, -1); if (it) setItem(b, s, it); return U(); }
static Relay safetyGogglesImmunity(Battle& b, HCtx& c) { (void)b; return c.typeArg && (!strcmp(c.typeArg, "sandstorm") || !strcmp(c.typeArg, "hail") || !strcmp(c.typeArg, "powder")) ? Relay::f() : U(); }
static Relay safetyGogglesTryHit(Battle& b, HCtx& c) { return b.hasActiveMove && (b.activeMove.flags & F_POWDER) && c.target != c.source && !statusTypeImmune(b, c.target, "powder") ? Relay::nul() : U(); }
static Relay berryJuiceUpdate(Battle& b, HCtx& c) { const Mon& p = b.M(c.target); if (p.hp <= p.maxhp / 2.0 && runEvent(b, E_TryHeal, c.target, -1, b.effect, Relay::num(20)).truthy() && useItem(b, c.target)) battleHeal(b, 20, c.target, -1, EffRef(), false, false, false); return U(); }
static Relay covertCloakModifySecondaries(Battle& b, HCtx& c) { (void)b; (void)c; return Relay::obj(1); }

void registerItems2() {
  auto I = [](ItemId i, Ev e, HFn f) { reg(EK_ITEM, i, e, PRE_ON, f); };
  for (ItemId i : {I_ELECTRICSEED, I_GRASSYSEED, I_MISTYSEED, I_PSYCHICSEED}) { I(i, E_Start, seedStart); I(i, E_TerrainChange, seedTerrainChange); }
  for (ItemId i : {I_LIECHIBERRY, I_GANLONBERRY, I_SALACBERRY, I_PETAYABERRY, I_APICOTBERRY, I_STARFBERRY}) { I(i, E_Update, pinchUpdate); I(i, E_TryEatItem, pinchTryEatItem); I(i, E_Eat, pinchEat); }
  reg(EK_ITEM, I_ZOOMLENS, E_ModifyAccuracy, PRE_SOURCE, zoomLensSourceModifyAccuracy); I(I_MENTALHERB, E_Update, mentalHerbUpdate);
  I(I_ABILITYSHIELD, E_SetAbility, [](Battle&, HCtx&) -> Relay { return Relay::nul(); });   // (its -block line is read by nothing; Gastro Acid, Neutralizing Gas, Mold Breaker: mons.cpp)
  I(I_THROATSPRAY, E_AfterMoveSecondarySelf, throatSpraySelf); I(I_ROOMSERVICE, E_Start, roomServiceStart); reg(EK_ITEM, I_ROOMSERVICE, E_PseudoWeatherChange, PRE_ANY, roomServiceChange); I(I_LOADEDDICE, E_ModifyMove, loadedDiceModifyMove);
  I(I_BIGROOT, E_TryHeal, bigRootTryHeal); I(I_SHELLBELL, E_AfterMoveSecondarySelf, shellBellSelf); I(I_METRONOME, E_Start, metronomeStart);
  reg(EK_COND, C_METRONOME, E_Start, PRE_ON, [](Battle&, HCtx&) { return Relay::undef(); }); reg(EK_COND, C_METRONOME, E_TryMove, PRE_ON, metronomeTryMove); reg(EK_COND, C_METRONOME, E_ModifyDamage, PRE_ON, metronomeModifyDamage);
  I(I_REDCARD, E_AfterMoveSecondary, redCardAMS); I(I_EJECTPACK, E_AfterBoost, ejectPackAfterBoost); I(I_EJECTPACK, E_Residual, ejectPackUse1); I(I_EJECTPACK, E_UseItem, ejectPackUseItem); I(I_EJECTPACK, E_Use, ejectPackOnUse); I(I_EJECTPACK, E_End, ejectPackEnd);
  for (Ev e : {E_SwitchIn, E_AfterMega, E_AfterMove}) reg(EK_ITEM, I_EJECTPACK, e, PRE_ANY, ejectPackUse1);
  I(I_UTILITYUMBRELLA, E_End, umbrellaEnd); regUnreached(EK_ITEM, I_UTILITYUMBRELLA, "onStart"); regUnreached(EK_ITEM, I_UTILITYUMBRELLA, "onUpdate");
  for (ItemId o : {I_BLUEORB, I_REDORB}) { I(o, E_SwitchIn, primalSwitchIn); I(o, E_TakeItem, primalTakeItem); }
  for (int i = 1; i < I_COUNT; i++) if (DEX.items[i].exists && itemType(i)) { if (DEX.itemIds[i - 1].find("plate") != std::string::npos) I((ItemId)i, E_BasePower, plateBasePower); I((ItemId)i, E_TakeItem, formeItemTakeItem); }
  I(I_GRISEOUSORB, E_BasePower, griseousOrbBasePower); I(I_GRISEOUSORB, E_TakeItem, formeItemTakeItem); I(I_SOULDEW, E_BasePower, soulDewBasePower); I(I_SOULDEW, E_ModifySpD, soulDewModifySpD);
  I(I_THICKCLUB, E_ModifyAtk, thickClubModifyAtk); I(I_LEEK, E_ModifyCritRatio, leekCritRatio); I(I_STICKYBARB, E_Residual, stickyBarbResidual); I(I_STICKYBARB, E_Hit, stickyBarbHit);
  I(I_SAFETYGOGGLES, E_Immunity, safetyGogglesImmunity); I(I_SAFETYGOGGLES, E_TryHit, safetyGogglesTryHit); I(I_BERRYJUICE, E_Update, berryJuiceUpdate);
  for (ItemId i : {I_LAGGINGTAIL, I_FULLINCENSE}) regConst(EK_ITEM, i, E_FractionalPriority, PRE_ON, Relay::num(-0.1));
  I(I_ADRENALINEORB, E_AfterBoost, adrenalineOrbAfterBoost);
  I(I_ROCKYHELMET, E_DamagingHit, rockyHelmetDamagingHit); I(I_COVERTCLOAK, E_ModifySecondaries, covertCloakModifySecondaries);
}
int memoryType(int item) { return item && DEX.itemIds[item - 1].find("memory") != std::string::npos ? itemType(item) : 0; }
int plateType(int item) { return item && DEX.itemIds[item - 1].find("plate") != std::string::npos ? itemType(item) : 0; }
}  // namespace rnb
