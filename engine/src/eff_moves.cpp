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
static Relay growthModifyMove(Battle& b, HCtx& c) { if (sunnyW(effWeather(b, c.target))) b.activeMove.boostMul = 2; return U(); }
static Relay howlHit(Battle& b, HCtx& c) {   // rnbmod: the user first, then a live ally
  Boosts bo; bo.add(ATK, 1); const Relay r = battleBoost(b, bo, c.target, c.target, effMove(M_HOWL), false, false, true, true, true);
  int al[2]; const int n = b.alliesAndSelf(c.target / 6, al); for (int i = 0; i < n; i++) if (al[i] != c.target && !b.M(al[i]).fainted && b.M(al[i]).hp) battleBoost(b, bo, al[i], c.target, effMove(M_HOWL), false, false, true, true, true);
  return r; }
static Relay multiAttackType(Battle& b, HCtx& c) { if (ignoringItem(b, c.target)) return U(); int t = T_NORMAL;   // runEvent('Memory', ..., 'Normal'): the held memory's type
  const ItemId it = b.M(c.target).item; if (const int mt = memoryType(it)) t = mt;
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

// ---------------------------------------------------------------- terrain moves
static bool onTerrain(Battle& b, int r, MoveId t) { return isTerrain(b, t) && isGrounded(b, r) > 0; }
static Relay terrainPulseType(Battle& b, HCtx& c) { if (b.terrain && isGrounded(b, c.target) > 0) b.activeMove.type = isTerrain(b, M_ELECTRICTERRAIN) ? T_ELECTRIC : isTerrain(b, M_GRASSYTERRAIN) ? T_GRASS : isTerrain(b, M_MISTYTERRAIN) ? T_FAIRY : T_PSYCHIC; return U(); }
static Relay terrainPulsePower(Battle& b, HCtx& c) { if (b.terrain && isGrounded(b, c.target) > 0) b.activeMove.basePower *= 2; return U(); }
static Relay expandingForceTarget(Battle& b, HCtx& c) { if (onTerrain(b, c.target, M_PSYCHICTERRAIN)) b.activeMove.target = TG_ALLADJFOES; return U(); }
template <int TER> static Relay terrainUserPower(Battle& b, HCtx& c) { if (onTerrain(b, c.target, (MoveId)TER)) b.chainModifyF(1.5); return U(); }   // onBasePower(basePower, source)
static Relay grassyGlidePriority(Battle& b, HCtx& c) { return onTerrain(b, c.target, M_GRASSYTERRAIN) ? Relay::num(c.relay.n + 1) : U(); }
static Relay steelRollerTry(Battle& b, HCtx& c) { (void)c; return Relay::b(b.terrain != 0); }
static Relay steelRollerHit(Battle& b, HCtx& c) { (void)c; clearTerrain(b); return U(); }

// ---------------------------------------------------------------- lasting effects on a mon
template <int V> static Relay startLog(Battle& b, HCtx& c) { hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)V)), 0, -1); return U(); }
template <int V> static Relay endLog(Battle& b, HCtx& c) { hkLogX(b, LX_END, hkRef(b, c.target), hkEff(effCond((Vid)V)), 0); return U(); }
static Relay destinyBondPrepare(Battle& b, HCtx& c) { removeVolatile(b, c.target, V_DESTINYBOND); return U(); }   // rnbmod: it never fails
static Relay destinyBondBeforeMove(Battle& b, HCtx& c) { if (!moveIs(b, M_DESTINYBOND)) removeVolatile(b, c.target, V_DESTINYBOND); return U(); }
static Relay destinyBondAborted(Battle& b, HCtx& c) { removeVolatile(b, c.target, V_DESTINYBOND); return U(); }
static Relay destinyBondFaint(Battle& b, HCtx& c) {   // onFaint(target, source, effect); rnbmod: not from a later hit of a multi-hit, not from Poltergeist
  if (c.source < 0 || c.srcEff.k != EK_MOVE || c.source / 6 == c.target / 6 || c.srcEff.id == M_POLTERGEIST || (DEX.moves[c.srcEff.id].flags & F_FUTUREMOVE)) return U();
  if (b.hasActiveMove && b.activeMove.id == c.srcEff.id && b.activeMove.hit > 1) return U();
  hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_DESTINYBOND); pokemonFaint(b, c.source, -1, EffRef()); return U(); }
static Relay leechSeedTryImmunity(Battle& b, HCtx& c) { return Relay::b(!hasType(b, c.target, T_GRASS)); }
static Relay leechSeedResidual(Battle& b, HCtx& c) {   // rnbmod W8b / S212 / S213
  const EffState* s = getVol(b, c.target, MV(M_LEECHSEED)); if (!s) return U();
  const int t = s->sourceSlot >= 0 ? b.monAtBid(s->sourceSlot) : -1; if (t < 0 || b.M(t).fainted || b.M(t).hp <= 0) return U();
  Mon& p = b.M(c.target); if (p.fainted || p.hp <= 0) return U();
  Relay d = battleDamage(b, p.baseMaxhp / 8.0, c.target, t, EffRef(), false, true, true, false); if (d.k != Relay::NUM) return U();
  double h = d.n; if (!hasAbility(b, c.target, A_LIQUIDOOZE)) { if (hasItem(b, c.target, I_BIGROOT)) h = std::floor(h * 1300 / 1000); if (h == 0) h = 1; }
  if (h) battleHeal(b, h, t, c.target, EffRef(), true, true, false); return U(); }
static Relay poltergeistTry(Battle& b, HCtx& c) { return Relay::b(c.source >= 0 && b.M(c.source).item != I_NONE); }   // onTry(source, target)
static Relay magnetRiseTry(Battle& b, HCtx& c) { const int t = c.source; if (hasVol(b, t, MV(M_SMACKDOWN)) || hasVol(b, t, MV(M_INGRAIN))) return Relay::f();
  if (hasPseudo(b, M_GRAVITY)) { b.logCant++; lxCant(b, c.target, LC_GRAVITY, M_MAGNETRISE); return Relay::nul(); } return U(); }
static Relay magnetRiseImmunity(Battle& b, HCtx& c) { (void)b; return c.typeArg && !strcmp(c.typeArg, "Ground") ? Relay::f() : U(); }
static Relay laserFocusEnd(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }   // (a silent line)
static Relay tauntStart(Battle& b, HCtx& c) { if (b.M(c.target).activeTurns && willMove(b, c.target) < 0) c.st->duration++; return startLog<VMOVE | M_TAUNT>(b, c); }
static Relay tauntDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < p.nmoves; k++) if (DEX.moves[p.moves[k].id].category == STATUS && p.moves[k].id != M_MEFIRST) p.moves[k].disabled = 1; return U(); }
static Relay tauntBeforeMove(Battle& b, HCtx& c) { if (!b.hasActiveMove || b.activeMove.category != STATUS || moveIs(b, M_MEFIRST)) return U(); b.logCant++; lxCant(b, c.target, LC_TAUNT, b.activeMove.id); return Relay::f(); }
static int hasMoveSlot(const Mon& m, MoveId id) { for (int k = 0; k < m.nmoves; k++) if (m.moves[k].id == id) return k; return -1; }
static Relay imprisonFoeDisable(Battle& b, HCtx& c) { const int s = c.st ? c.st->source : c.holder; Mon& p = T(b, c);
  for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id != M_STRUGGLE && p.moves[k].disabled != 1 && hasMoveSlot(b.M(s), p.moves[k].id) >= 0) p.moves[k].disabled = 2;
  p.maybeDisabled = true; return U(); }
static Relay imprisonFoeBeforeMove(Battle& b, HCtx& c) { const int s = c.st ? c.st->source : c.holder; if (!b.hasActiveMove || moveIs(b, M_STRUGGLE) || hasMoveSlot(b.M(s), b.activeMove.id) < 0) return U();
  b.logCant++; lxCant(b, c.target, LC_IMPRISON, b.activeMove.id); return Relay::f(); }
static Relay yawnTryHit(Battle& b, HCtx& c) { return b.M(c.target).status || !runStatusImmunity(b, c.target, "slp", false) ? Relay::f() : U(); }
static Relay yawnEnd(Battle& b, HCtx& c) { trySetStatus(b, c.target, C_SLP, c.st ? c.st->source : -1, effCond(MV(M_YAWN))); return U(); }
static Relay attractStart(Battle& b, HCtx& c) { if (!runEvent(b, E_Attract, c.target, c.source, EffRef(), U()).truthy()) return Relay::f(); return startLog<VMOVE | M_ATTRACT>(b, c); }   // rnbmod: no gender check
static Relay attractUpdate(Battle& b, HCtx& c) { const EffState* s = getVol(b, c.target, MV(M_ATTRACT)); if (s && s->source >= 0 && !b.M(s->source).isActive) removeVolatile(b, c.target, MV(M_ATTRACT)); return U(); }
static Relay attractBeforeMove(Battle& b, HCtx& c) { if (!b.randomChance(1, 2)) return U(); b.logCant++; lxCant(b, c.target, LC_ATTRACT, M_NONE); return Relay::f(); }
static Relay destinyKnotAttract(Battle& b, HCtx& c) { if (c.source < 0 || c.source == c.target) return U(); if (!hasVol(b, c.source, MV(M_ATTRACT))) addVolatile(b, c.source, MV(M_ATTRACT), c.target, EffRef(), true, false); return U(); }
static Relay nightmareStart(Battle& b, HCtx& c) { if (b.M(c.target).status != C_SLP && !hasAbility(b, c.target, A_COMATOSE)) return Relay::f(); return startLog<VMOVE | M_NIGHTMARE>(b, c); }
static Relay nightmareResidual(Battle& b, HCtx& c) { battleDamage(b, T(b, c).baseMaxhp / 4.0, -1, -1, EffRef(), false, false, false, false); return U(); }

static Relay NOTFAIL() { Relay r = Relay::nul(); r.k = Relay::STR; return r; }
// ---- slot conditions: Future Sight / Doom Desire (the futuremove condition), Wish, Healing Wish
SlotCond* getSlotCond(Battle& b, int bid, Vid v) { for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].bid == bid && !b.slotc[i].pend && b.slotc[i].st.id == v) return &b.slotc[i]; return nullptr; }
static void eraseSlotCond(Battle& b, uint32_t inst) { for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].st.instance == inst) { for (int j = i; j + 1 < b.nslotc; j++) b.slotc[j] = b.slotc[j + 1]; b.nslotc--; return; } }
bool addSlotCondition(Battle& b, int bid, Vid v, int source, EffRef srcEff) { (void)srcEff;
  if (getSlotCond(b, bid, v)) return false;   // none has an onRestart
  if (b.nslotc >= MAXSL) { b.errors++; b.unsupported = "too many slot conditions"; return false; }
  SlotCond& s = b.slotc[b.nslotc++]; s = SlotCond(); s.bid = (int8_t)bid; s.st.id = v; s.st.effectOrder = b.effectOrder++; s.st.instance = b.instanceCounter++; s.st.source = (int8_t)source; s.st.sourceSlot = (int8_t)b.bid(source);
  if (v == (Vid)C_FUTUREMOVE) { s.st.time = (int16_t)(b.turn - 1 + 2); s.st.hasTime = true; }   // onStart: endingTurn
  else if (v == MV(M_WISH)) { s.st.time = (int16_t)((b.turn - 1) % 256); s.st.hasTime = true; s.st.subHp = b.M(source).maxhp; }   // startingTurn, hp x2
  return true; }
bool removeSlotCondition(Battle& b, int bid, Vid v) {
  SlotCond* s = getSlotCond(b, bid, v); if (!s) return false;
  const uint32_t inst = s->st.instance; const int act = b.activeRef(bid & 1, bid >> 1);
  EffState st = s->st; singleEvent(b, E_End, effCond(v), &st, act, -1, EffRef(), U());
  for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].st.instance == inst && b.slotc[i].pend) return true;   // (deferred: the hit is still to come)
  eraseSlotCond(b, inst); return true; }
static Relay futureTry(Battle& b, HCtx& c) {   // onTry(source, target)
  const int user = c.target, tgt = c.source; if (tgt < 0) { b.errors++; b.unsupported = "Future Sight without a target"; return Relay::f(); }
  if (!addSlotCondition(b, b.bid(tgt), (Vid)C_FUTUREMOVE, user, EffRef())) return Relay::f();
  SlotCond* s = getSlotCond(b, b.bid(tgt), (Vid)C_FUTUREMOVE); Mon& m = b.M(user); s->st.move = b.activeMove.id;
  hkLogX(b, LX_START2, hkRef(b, user), hkEff(effCond(MV(b.activeMove.id))), 0, -1);
  s->snap = true; for (int i = 0; i < 7; i++) s->boosts[i] = m.boosts[i]; s->types[0] = m.types[0]; s->types[1] = m.types[1]; s->ntypes = m.ntypes; s->status = m.status; s->hp = m.hp; s->item = m.item;   // S267
  return NOTFAIL(); }
void restoreFutureUser(Battle& b) { auto& cur = b.fut; if (cur.src < 0) return; Mon& u = b.M(cur.src); for (int i = 0; i < 7; i++) u.boosts[i] = cur.boosts[i]; u.types[0] = cur.types[0]; u.types[1] = cur.types[1]; u.ntypes = cur.ntypes;
  if (cur.live) { u.status = cur.status; u.hp = cur.hp; u.item = cur.item; } cur.src = -1; }
static void futureEndCore(Battle& b, int target, const SlotCond& s) {   // the condition's onEnd
  const int src = s.st.source; Mon& u = b.M(src); Mon& t = b.M(target);
  const bool live = u.hp > 0 && u.isActive; { auto& f = b.fut; f.src = (int8_t)(s.snap ? src : -1); f.live = live; for (int i = 0; i < 7; i++) f.boosts[i] = u.boosts[i]; f.types[0] = u.types[0]; f.types[1] = u.types[1]; f.ntypes = u.ntypes; f.status = u.status; f.hp = u.hp; f.item = u.item; }   // S267: the use-time state for the hit
  if (s.snap) { for (int i = 0; i < 7; i++) u.boosts[i] = s.boosts[i]; u.types[0] = s.types[0]; u.types[1] = s.types[1]; u.ntypes = s.ntypes;
    if (live) { u.status = s.status; if (s.hp) u.hp = s.hp; if (!(u.usedItemThisTurn && u.lastItem == s.item)) u.item = s.item; } }
  if (!(t.fainted || target == src)) {
    hkLogX(b, LX_END, hkRef(b, target), hkEff(effCond(MV(s.st.move))), 0);
    removeVolatile(b, target, MV(M_PROTECT)); removeVolatile(b, target, MV(M_ENDURE));
    futureMoveHit(b, src, target, s.st.move, hasAbility(b, src, A_INFILTRATOR), hasAbility(b, src, A_NORMALIZE));
    // (the Life Orb singleEvent passes the item as `move`: rnbmod S237's check, no totalDamage, ends it: no recoil)
    b.hasActiveMove = false; checkWin(b, -1); }
  restoreFutureUser(b);
}
static SlotCond* slotOf(Battle& b, EffState* st) { for (int i = 0; st && i < b.nslotc; i++) if (b.slotc[i].st.instance == st->instance) return &b.slotc[i]; return nullptr; }
static Relay futureResidual(Battle& b, HCtx& c) { if ((b.turn - 1) % 256 < c.st->time) return U(); SlotCond* s = slotOf(b, c.st); if (s) removeSlotCondition(b, s->bid, (Vid)C_FUTUREMOVE); return U(); }
static Relay futureEnd(Battle& b, HCtx& c) {
  SlotCond* s = slotOf(b, c.st); if (!s) return U(); const int t = c.target;
  if (t >= 0 && b.M(t).fainted && !b.rnbFSRun) { const Side& sd = b.side[t / 6]; for (int i = 0; i < sd.n; i++) if (sd.team[i].hp > 0 && !sd.team[i].fainted && !sd.team[i].isActive) { SlotCond k = *s; k.pend = true; eraseSlotCond(b, k.st.instance); b.slotc[b.nslotc++] = k; return U(); } }   // S270
  if (t < 0) return U();
  const SlotCond k = *s; futureEndCore(b, t, k); return U(); }
void runPendingFuture(Battle& b) {
  SlotCond p[MAXSL]; int n = 0; for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].pend) p[n++] = b.slotc[i];
  for (int i = 0; i < n; i++) eraseSlotCond(b, p[i].st.instance);
  for (int i = 0; i < n; i++) { const int q = b.activeRef(p[i].bid & 1, p[i].bid >> 1); if (q < 0 || b.M(q).fainted || !b.M(q).hp) continue;
    const EffRef pe = b.effect; b.effect = effCond((Vid)C_FUTUREMOVE); b.rnbFSRun = true; futureEndCore(b, q, p[i]); b.rnbFSRun = false; b.effect = pe; }
}
static Relay wishResidual(Battle& b, HCtx& c) { if ((b.turn - 1) % 256 <= c.st->time) return U(); SlotCond* s = slotOf(b, c.st); if (s) removeSlotCondition(b, s->bid, MV(M_WISH)); return U(); }
static Relay wishEnd(Battle& b, HCtx& c) { if (c.target >= 0 && !b.M(c.target).fainted) battleHeal(b, c.st->subHp / 2.0, c.target, c.target, EffRef(), true, true, false); return U(); }
static Relay healingWishTryHit(Battle& b, HCtx& c) {   // onTryHit(source): the user is the target
  if (canSwitch(b, c.target / 6)) return U(); lxAttr(b, LA_STILL); lxFail(b, c.target, LF2_PLAIN); return NOTFAIL(); }
static Relay healingWishSwitchIn(Battle& b, HCtx& c) { singleEvent(b, E_Swap, effCond(MV(M_HEALINGWISH)), c.st, c.target, -1, EffRef(), U()); return U(); }
static Relay healingWishSwap(Battle& b, HCtx& c) { Mon& m = b.M(c.target);
  if (!m.fainted && (m.hp < m.maxhp || m.status)) { monHeal(b, c.target, m.maxhp); clearStatus(b, c.target); lxHP(b, LX_HEAL, c.target, effMove(M_HEALINGWISH), -1, 0); removeSlotCondition(b, b.bid(c.target), MV(M_HEALINGWISH)); }
  return U(); }
// Heal Bell / Aromatherapy: the whole team (a benched mon's ability never counts: ignoringAbility while not active)
static Relay healBellHit(Battle& b, HCtx& c) {
  const bool bell = b.activeMove.id == M_HEALBELL; const int src = c.source; Side& sd = b.side[c.target / 6]; bool success = false;
  for (int k = 0; k < sd.n; k++) { const int a = c.target / 6 * 6 + sd.pokemon[k];
    if (a != src && !suppressingAbility(b, a)) {
      if (hasAbility(b, a, bell ? A_SOUNDPROOF : A_SAPSIPPER)) { b.logImmune++; lxImmune(b, a, {EK_ABILITY, (uint16_t)(bell ? A_SOUNDPROOF : A_SAPSIPPER)}); continue; }
      if (hasAbility(b, a, A_GOODASGOLD)) { b.logImmune++; lxImmune(b, a, {EK_ABILITY, (uint16_t)A_GOODASGOLD}); continue; }
      if (!bell && hasVol(b, a, V_SUBSTITUTE) && !b.activeMove.infiltrates) continue; }
    if (cureStatus(b, a)) success = true; }
  return Relay::b(success); }
static Relay autotomizeTryHit(Battle& b, HCtx& c) { const int s = b.M(c.target).boosts[SPE]; return s == (hasAbility(b, c.target, A_CONTRARY) ? -6 : 6) ? Relay::f() : U(); }
static Relay autotomizeHit(Battle& b, HCtx& c) { Mon& m = b.M(c.target); if (m.weighthg > 1) { m.weighthg = (int16_t)std::max(1, m.weighthg - 1000); hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond(MV(M_AUTOTOMIZE))), 0, -1); } return U(); }
static Relay defogHit(Battle& b, HCtx& c) {   // rnbmod S168
  static const MoveId SCR[5] = {M_REFLECT, M_LIGHTSCREEN, M_MIST, M_AURORAVEIL, M_SAFEGUARD}, HAZ[4] = {M_SPIKES, M_STEALTHROCK, M_TOXICSPIKES, M_STICKYWEB};
  if (c.target == c.source) { b.errors++; b.unsupported = "Defog at its own user"; return U(); }
  const int own = c.source / 6; int f = own; auto any = [&](const MoveId* l, int n, int s) { for (int i = 0; i < n; i++) if (hasSideCond(b, s, MV(l[i]))) return true; return false; };
  if ((hasVol(b, c.target, V_SUBSTITUTE) && !b.activeMove.infiltrates) || b.M(c.target).boosts[EVA] <= -6) { f = -1;
    for (int i = 0; i < 2 && f < 0; i++) if ((i != own && any(SCR, 5, i)) || any(HAZ, 4, i)) f = i;
    if (f < 0) return Relay::f(); }
  Boosts bo; bo.add(EVA, -1); battleBoost(b, bo, c.target, c.source, effMove(b.activeMove.id), false, false, true, true, true);
  auto end = [&](int s, MoveId m) { if (removeSideCondition(b, s, MV(m))) hkLogX(b, LX_SIDEEND, s, m, M_DEFOG, hkRef(b, c.source)); };
  for (int j = 0; j < 2; j++) { if (j != f) for (MoveId m : SCR) end(j, m); for (MoveId m : HAZ) end(j, m); }
  return Relay::t(); }
static Relay powerSplitHit(Battle& b, HCtx& c) { Mon &t = b.M(c.target), &s = b.M(c.source); for (int k : {ATK, SPA}) t.stats[k] = s.stats[k] = (int16_t)((t.stats[k] + s.stats[k]) / 2); return U(); }
static Relay rolePlayTryHit(Battle& b, HCtx& c) {   // rnbmod S130: the ROM's own ban lists
  const AbilityId t = b.M(c.target).ability, s = b.M(c.source).ability; if (t == s || !t) return Relay::f();
  for (AbilityId a : {A_TRACE, A_WONDERGUARD, A_FORECAST, A_FLOWERGIFT, A_MULTITYPE, A_ILLUSION, A_ZENMODE, A_IMPOSTER, A_STANCECHANGE, A_POWEROFALCHEMY, A_RECEIVER, A_SCHOOLING, A_COMATOSE, A_SHIELDSDOWN, A_DISGUISE, A_RKSSYSTEM, A_BATTLEBOND, A_POWERCONSTRUCT, A_ICEFACE, A_HUNGERSWITCH, A_GULPMISSILE}) if (t == a) return Relay::f();
  for (AbilityId a : {A_MULTITYPE, A_ZENMODE, A_STANCECHANGE, A_SCHOOLING, A_COMATOSE, A_SHIELDSDOWN, A_DISGUISE, A_RKSSYSTEM, A_BATTLEBOND, A_POWERCONSTRUCT, A_ICEFACE, A_GULPMISSILE}) if (s == a) return Relay::f();
  return U(); }
static Relay rolePlayHit(Battle& b, HCtx& c) { const AbilityId a = b.M(c.target).ability; int r = setAbility(b, c.source, a, c.target); if (r <= 0) r = setAbility(b, c.source, a, c.target, {}, true); return r == -2 ? Relay::nul() : r < 0 ? Relay::f() : r == 0 ? NOTFAIL() : U(); }
static Relay entrainmentTryHit(Battle& b, HCtx& c) { const AbilityId t = b.M(c.target).ability, s = b.M(c.source).ability;
  return c.target == c.source || t == s || (DEX.abilities[t].flags & AF_CANTSUPPRESS) || t == A_TRUANT || (DEX.abilities[s].flags & AF_NOENTRAIN) ? Relay::f() : U(); }
static Relay entrainmentHit(Battle& b, HCtx& c) { const int r = setAbility(b, c.target, b.M(c.source).ability, c.source); return r == -2 ? Relay::nul() : r < 0 ? Relay::f() : r == 0 ? NOTFAIL() : U(); }
static Relay transformHit(Battle& b, HCtx& c) { return transformInto(b, c.source, c.target, EffRef()) ? U() : Relay::f(); }
static bool isMeloetta(int s) { return s == S_MELOETTA || s == S_MELOETTAPIROUETTE; }
static void relicSongForme(Battle& b, int r) { formeChange(b, r, b.M(r).species == S_MELOETTAPIROUETTE ? S_MELOETTA : S_MELOETTAPIROUETTE, effMove(M_RELICSONG), false); }
void relicSongTarget(Battle& b, int r, ActiveMove& m) {   // rnbmod S89: a spread Relic Song changes the forme after each target's damage
  if (!m.spreadHit || !isMeloetta(b.M(r).baseSpecies) || b.M(r).transformed || hasAbility(b, r, A_SHEERFORCE)) return; m.relicN++; relicSongForme(b, r); }
static Relay relicSongSelf(Battle& b, HCtx& c) { if ((b.hasActiveMove && b.activeMove.relicN) || !isMeloetta(b.M(c.target).baseSpecies) || b.M(c.target).transformed) return U(); relicSongForme(b, c.target); return U(); }
static Relay octolockResidual(Battle& b, HCtx& c) { Boosts bo; bo.add(DEF, -1); bo.add(SPD, -1); battleBoost(b, bo, c.target, c.st->source, effMove(M_OCTOLOCK), false, false, true, true, true); return U(); }
static Relay octolockTrap(Battle& b, HCtx& c) { if (c.st->source >= 0 && b.M(c.st->source).isActive && runStatusImmunity(b, c.target, "trapped", false)) b.M(c.target).trapped = 1; return U(); }
static bool sgPass(Battle& b, HCtx& c) { return c.srcEff.none() || c.source < 0 || (c.srcEff.k == EK_MOVE && b.hasActiveMove && b.activeMove.id == c.srcEff.id && b.activeMove.infiltrates && c.target / 6 != c.source / 6); }
static Relay safeguardSetStatus(Battle& b, HCtx& c) {
  if (sgPass(b, c) || (c.srcEff.k == EK_MOVE && c.srcEff.id == M_YAWN) || (c.srcEff.k == EK_COND && c.srcEff.id == MV(M_YAWN)) || c.target == c.source) return U();
  // (its '-activate' line is read by nothing)
  return Relay::nul(); }
static Relay safeguardTryAddVolatile(Battle& b, HCtx& c) {
  if (sgPass(b, c)) return U(); const Vid v = (Vid)c.relay.n;
  if ((v != C_CONFUSION && v != MV(M_YAWN)) || c.target == c.source) return U();
  return Relay::nul(); }
// Trick / Switcheroo. takeItem: no item = undefined, a blocked one = false (the engine's takeItem gives none for both). A refused swap puts
// the items back by id only (their state is gone)
static Relay trickHit(Battle& b, HCtx& c) {
  const int t = c.target, s = c.source; const EffRef eff = effMove(b.activeMove.id);
  const ItemId t0 = b.M(t).item; const ItemId yours = takeItem(b, t, s); const bool yBlocked = t0 && !yours;
  const ItemId s0 = b.M(s).item; const ItemId mine = takeItem(b, s, s); const bool mBlocked = s0 && !mine;
  auto back = [&]() { if (yours) b.M(t).item = yours; if (mine) b.M(s).item = mine; return Relay::f(); };
  if (yBlocked || mBlocked || (!yours && !mine)) return back();
  if ((mine && !singleEvent(b, E_TakeItem, {EK_ITEM, mine}, &b.M(s).itemState, t, s, eff, Relay::obj(mine)).truthy()) ||
      (yours && !singleEvent(b, E_TakeItem, {EK_ITEM, yours}, &b.M(t).itemState, s, t, eff, Relay::obj(yours)).truthy())) return back();
  const int le = b.activeMove.id == M_TRICK ? LE_TRICK : LE_SWITCHEROO;
  if (mine) setItem(b, t, mine); else lxEndItem(b, t, yours, le, -1);
  if (yours) setItem(b, s, yours); else lxEndItem(b, s, mine, le, -1);
  return U(); }
static Relay trickTryHit(Battle& b, HCtx& c) { return b.M(c.source).rnbKnockedOff || b.M(c.target).rnbKnockedOff ? Relay::f() : U(); }   // rnbmod S251
static Relay trickTryImmunity(Battle& b, HCtx& c) { return Relay::b(!hasAbility(b, c.target, A_STICKYHOLD)); }
// King's Shield / Obstruct (status moves go through) and Baneful Bunker
static void shieldBlocked(Battle& b, HCtx& c) {
  const MoveId own = (MoveId)(c.st->id & ~VMOVE); b.logProtect++; if (own != M_QUICKGUARD && own != M_MATBLOCK && own != M_WIDEGUARD) hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_PROTECT);   // (readLog reads the Protect line only)
  if (c.source >= 0) { EffState* lm = getVol(b, c.source, C_LOCKEDMOVE); if (lm && lm->duration == 2) deleteVol(b, c.source, C_LOCKEDMOVE); } }
static Relay shieldTryHit(Battle& b, HCtx& c) {
  const MoveId own = (MoveId)(c.st->id & ~VMOVE); if (!b.hasActiveMove || !(b.activeMove.flags & F_PROTECT) || (own != M_BANEFULBUNKER && b.activeMove.category == STATUS)) return U();
  shieldBlocked(b, c);
  if (c.source >= 0 && checkMoveMakesContact(b, b.activeMove.flags, c.source, c.target)) {
    if (own == M_BANEFULBUNKER) trySetStatus(b, c.source, C_PSN, c.target, EffRef());
    else { Boosts bo; if (own == M_KINGSSHIELD) bo.add(ATK, -1); else bo.add(DEF, -2); battleBoost(b, bo, c.source, c.target, effMove(own), false, false, true, true, true); } }
  return NOTFAIL(); }
// Quick Guard / Mat Block: side conditions for the rest of the turn
static bool queueWillAct(const Battle& b) { for (int i = 0; i < b.nq; i++) { Choice k = b.queue[i].choice; if (k == CH_MOVE || k == CH_SWITCH || k == CH_INSTASWITCH) return true; } return false; }
static Relay stallingPrepareHit(Battle& b, HCtx& c) { if (!queueWillAct(b)) return Relay::f(); return runEvent(b, E_StallMove, c.target, -1, EffRef(), Relay::undef()); }
static Relay stallingHit(Battle& b, HCtx& c) { addVolatile(b, c.target, C_STALL); return U(); }
static Relay quickGuardTry(Battle& b, HCtx& c) { (void)c; return Relay::b(queueWillAct(b)); }
static Relay matBlockTry(Battle& b, HCtx& c) { return b.M(c.target).activeMoveActions > 1 ? Relay::f() : Relay::b(queueWillAct(b)); }
static Relay quickGuardHitSide(Battle& b, HCtx& c) { addVolatile(b, c.source, C_STALL); return U(); }
static Relay guardTryHit(Battle& b, HCtx& c) {
  const bool mat = c.st->id == MV(M_MATBLOCK); if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (c.st->id == MV(M_WIDEGUARD) ? (m.target != TG_ALLADJ && m.target != TG_ALLADJFOES) || m.id == M_EXPANDINGFORCE : mat ? m.target == TG_SELF || m.category == STATUS : m.priority < 1) return U();
  if (!(m.flags & F_PROTECT)) return U();
  shieldBlocked(b, c); return NOTFAIL(); }
// Round and the pledges: a partner's queued one goes next
static void prioritize(Battle& b, int i) { Action a = b.queue[i]; memmove(&b.queue[1], &b.queue[0], i * sizeof(Action)); a.sourceEffect = effMove(b.activeMove.id); a.order = 3; a.hasOrder = true; b.queue[0] = a; }
static Relay roundTry(Battle& b, HCtx& c) { (void)c; for (int i = 0; i < b.nq; i++) if (b.queue[i].pokemon >= 0 && b.queue[i].move == M_ROUND) { prioritize(b, i); return U(); } return U(); }
static bool isPledge(MoveId m) { return m == M_GRASSPLEDGE || m == M_WATERPLEDGE || m == M_FIREPLEDGE; }
static Relay pledgePrepareHit(Battle& b, HCtx& c) {   // (target, source, move): c.source = the user
  const MoveId own = b.activeMove.id;
  for (int i = 0; i < b.nq; i++) { const Action& a = b.queue[i]; if (!a.move || a.pokemon < 0 || !b.M(a.pokemon).isActive || b.M(a.pokemon).fainted) continue;
    if (a.pokemon / 6 == c.source / 6 && isPledge(a.move) && a.move != own) { prioritize(b, i); return Relay::nul(); } }
  return U(); }
static Relay pledgeModifyMove(Battle& b, HCtx& c) {
  (void)c; ActiveMove& m = b.activeMove; const MoveId o = m.sourceEffect.k == EK_MOVE ? (MoveId)m.sourceEffect.id : M_NONE; if (!isPledge(o) || o == m.id) return U();
  auto two = [&](MoveId x, MoveId y) { return (m.id == x && o == y) || (m.id == y && o == x); }; m.forceSTAB = true;
  if (two(M_GRASSPLEDGE, M_WATERPLEDGE)) { m.type = T_GRASS; m.sideCondOver = M_GRASSPLEDGE; }
  else if (two(M_GRASSPLEDGE, M_FIREPLEDGE)) { m.type = T_FIRE; m.sideCondOver = M_FIREPLEDGE; }
  else { m.type = T_WATER; m.selfSideCond = M_WATERPLEDGE; }
  return U(); }
static Relay rainbowModifyMove(Battle& b, HCtx& c) {   // Water Pledge's condition: secondary chances x2
  ActiveMove& m = b.activeMove; const MoveData& d = DEX.moves[m.id]; if (!d.hasSecondaries || m.secondariesDeleted || m.id == M_SECRETPOWER) return U();
  if (hasAbility(b, c.target, A_SERENEGRACE)) { int fl = 0, n = 0; for (auto& s : d.secondaries) { n++; fl += s.volatileStatus == C_FLINCH; } if (fl == n) return U(); if (fl) { b.errors++; b.unsupported = "a rainbow, Serene Grace and a part-flinch move"; } }
  m.chanceMul *= 2; m.krMul = 1; return U(); }   // King's Rock's flinch joins after the doubling
static Relay firePledgeResidual(Battle& b, HCtx& c) { if (!hasType(b, c.target, T_FIRE)) battleDamage(b, b.M(c.target).baseMaxhp / 8.0, c.target, -1, EffRef(), false, true, true, false); return U(); }
// Fling: the secondary it adds (a status orb, King's Rock's flinch) is ActiveMove.flingSec; the herbs' own effects run in onHit; a berry does nothing (rnbmod S222)
static Relay flingPrepare(Battle& b, HCtx& c) {
  const int s = c.source; if (ignoringItem(b, s) || hasAbility(b, s, A_KLUTZ)) return Relay::f(); const ItemId it = b.M(s).item;
  if (it && !singleEvent(b, E_TakeItem, {EK_ITEM, it}, &b.M(s).itemState, s, s, effMove(M_FLING), Relay::obj(it)).truthy()) return Relay::f();
  if (!it || DEX.items[it].flingBP < 0) return Relay::f();
  ActiveMove& m = b.activeMove; m.basePower = DEX.items[it].flingBP; m.flingItem = it;
  if (!DEX.items[it].isBerry) switch (it) {
    case I_FLAMEORB: m.flingSec = C_BRN; break; case I_TOXICORB: m.flingSec = C_TOX; break; case I_POISONBARB: m.flingSec = C_PSN; break; case I_LIGHTBALL: m.flingSec = C_PAR; break;
    case I_KINGSROCK: case I_RAZORFANG: m.flingSec = C_FLINCH; break; default: break; }
  addVolatile(b, s, MV(M_FLING)); return U(); }
static Relay flingHit(Battle& b, HCtx& c) {
  const ItemId it = b.activeMove.flingItem; Mon& t = b.M(c.target);
  if (it == I_WHITEHERB) { for (int k = 0; k < 7; k++) if (t.boosts[k] < 0) t.boosts[k] = 0; }
  else if (it == I_MENTALHERB) { const Vid V[6] = {MV(M_ATTRACT), MV(M_TAUNT), MV(M_ENCORE), MV(M_TORMENT), MV(M_DISABLE), MV(M_HEALBLOCK)}; bool any = false; for (Vid v : V) any |= hasVol(b, c.target, v);
    if (any) { const bool at = hasVol(b, c.target, V[0]); for (Vid v : V) { removeVolatile(b, c.target, v); if (at && v == V[0]) hkLogX(b, LX_END, hkRef(b, c.target), hkEff(effCond(V[0])), 0); } } }
  return U(); }
static void useUpItem(Battle& b, int r, bool fling = false) { Mon& p = b.M(r); const ItemId it = p.item; setItem(b, r, I_NONE); p.lastItem = it; p.usedItemThisTurn = true; if (fling) lxEndItem(b, r, it, LE_FLING, -1); runEvent(b, E_AfterUseItem, r, -1, EffRef(), Relay::obj(it)); }
static Relay flingUpdate(Battle& b, HCtx& c) { useUpItem(b, c.target, true); removeVolatile(b, c.target, MV(M_FLING)); return U(); }
static Relay naturalGiftType(Battle& b, HCtx& c) { const ItemId it = b.M(c.target).item; if (!ignoringItem(b, c.target) && !hasAbility(b, c.target, A_KLUTZ) && it && DEX.items[it].giftBP) b.activeMove.type = DEX.items[it].giftType; return U(); }
static Relay naturalGiftPrepare(Battle& b, HCtx& c) { const int s = c.source; const ItemId it = b.M(s).item; if (ignoringItem(b, s) || hasAbility(b, s, A_KLUTZ) || !it || !DEX.items[it].giftBP) return Relay::f();
  b.activeMove.basePower = DEX.items[it].giftBP; useUpItem(b, s); return U(); }
// moves that call moves
static Relay naturePowerTryHit(Battle& b, HCtx& c) {   // rnbmod S153: doubles: a random foe
  int t = c.target; if (b.dbl()) { int fs[2]; const int n = b.foes(c.source, fs); if (n) t = fs[b.random(n)]; }
  const MoveId m = isTerrain(b, M_ELECTRICTERRAIN) ? M_THUNDERBOLT : isTerrain(b, M_GRASSYTERRAIN) ? M_ENERGYBALL : isTerrain(b, M_MISTYTERRAIN) ? M_MOONBLAST : isTerrain(b, M_PSYCHICTERRAIN) ? M_PSYCHIC : M_TRIATTACK;
  useMoveNested(b, m, c.source, t, EffRef()); return Relay::nul(); }
static Relay sleepTalkTry(Battle& b, HCtx& c) { return Relay::b(b.M(c.target).status == C_SLP || hasAbility(b, c.target, A_COMATOSE)); }
static Relay sleepTalkHit(Battle& b, HCtx& c) {
  const Mon& p = b.M(c.target); MoveId l[4]; int n = 0; for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id && !(DEX.moves[p.moves[i].id].flags & (F_NOSLEEPTALK | F_CHARGE))) l[n++] = p.moves[i].id;
  if (!n) return Relay::f(); const MoveId m = l[b.random(n)];
  if (!moveSupported(m)) { b.errors++; b.unsupported = "Sleep Talk calls a move the engine lacks"; return U(); }
  useMoveNested(b, m, c.target, -1, EffRef()); return U(); }
static Relay mirrorMoveTryHit(Battle& b, HCtx& c) {   // rnbmod S220
  const Mon& p = b.M(c.source); MoveId m = p.ltm;
  if (!m) { MoveId l[4]; int n = 0; for (MoveId x : p.ltmFrom) if (x) l[n++] = x; if (!n) return Relay::f(); m = n == 1 ? l[0] : l[b.random(n)]; }
  if (!moveSupported(m)) { b.errors++; b.unsupported = "Mirror Move copies a move the engine lacks"; return U(); }
  useMoveNested(b, m, c.source, -1, EffRef()); return Relay::nul(); }
#include "metronome_pool.inc"
static Relay metronomeHit(Battle& b, HCtx& c) { const MoveId m = METRONOME_POOL[b.random((int)(sizeof METRONOME_POOL / sizeof METRONOME_POOL[0]))];
  if (!moveSupported(m)) { b.errors++; b.unsupported = "Metronome calls a move the engine lacks"; return U(); }
  useMoveNested(b, m, c.target, -1, EffRef()); return U(); }
static Relay struggleModifyMove(Battle& b, HCtx& c) { (void)c; b.activeMove.type = 0; return U(); }   // '???'
// Focus Punch (the charge action: flow.cpp; the lost focus: moves.cpp runMove0)
static Relay focusPunchCondHit(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.category != STATUS) c.st->lostFocus = true; return U(); }
static Relay focusPunchTryAddVolatile(Battle& b, HCtx& c) { (void)b; return (Vid)c.relay.n == C_FLINCH ? Relay::nul() : U(); }
static bool hasBerry(const Battle& b, int r) { const ItemId it = b.M(r).item; return it && DEX.items[it].isBerry; }
static Relay stuffCheeksDisable(Battle& b, HCtx& c) { Mon& p = b.M(c.target); if (!hasBerry(b, c.target)) for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id == M_STUFFCHEEKS) p.moves[i].disabled = true; return U(); }
static Relay stuffCheeksTry(Battle& b, HCtx& c) { return Relay::b(hasBerry(b, c.target)); }
static Relay stuffCheeksHit(Battle& b, HCtx& c) { Boosts bo; bo.add(DEF, 2); if (!battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false).truthy()) return Relay::nul(); eatItem(b, c.target, true); return U(); }
static Relay noRetreatTry(Battle& b, HCtx& c) { if (hasVol(b, c.target, MV(M_NORETREAT))) return Relay::f(); if (hasVol(b, c.target, C_TRAPPED)) b.activeMove.volDeleted = true; return U(); }
static Relay plainTrap(Battle& b, HCtx& c) { if (runStatusImmunity(b, c.target, "trapped", false)) b.M(c.target).trapped = 1; return U(); }
static Relay ingrainResidual(Battle& b, HCtx& c) { battleHeal(b, b.M(c.target).baseMaxhp / 16.0, c.target, -1, EffRef(), true, false, false, false); return U(); }
static Relay grudgeFaint(Battle& b, HCtx& c) { const int s = c.source; if (s < 0 || b.M(s).fainted || c.srcEff.k != EK_MOVE || (DEX.moves[c.srcEff.id].flags & F_FUTUREMOVE) || !b.M(s).lastMove) return U();
  Mon& p = b.M(s); for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id == p.lastMove) p.moves[i].pp = 0; return U(); }
static Relay grudgeBeforeMove(Battle& b, HCtx& c) { removeVolatile(b, c.target, MV(M_GRUDGE)); return U(); }
static Relay beatUpModifyMove(Battle& b, HCtx& c) {
  ActiveMove& m = b.activeMove; const int u = c.target, sd = u / 6 * 6; const Side& s = b.side[u / 6]; m.nAllies = 0; m.iAlly = 0;
  for (int k = 0; k < s.n; k++) { const int a = sd + s.pokemon[k]; if (a == u || (!b.M(a).fainted && !b.M(a).status)) m.allies[m.nAllies++] = (int8_t)a; }
  m.multiOver = m.nAllies; return U(); }
static Relay afterYouHit(Battle& b, HCtx& c) { if (!b.dbl()) return Relay::f(); const int i = willMove(b, c.target); if (i < 0) return Relay::f(); prioritize(b, i); b.queue[0].sourceEffect = EffRef(); return U(); }
static Relay partingShotHit(Battle& b, HCtx& c) { Boosts bo; bo.add(ATK, -1); bo.add(SPA, -1);
  if (!battleBoost(b, bo, c.target, c.source, EffRef(), false, false, true, true, false).truthy() && !hasAbility(b, c.target, A_MIRRORARMOR)) b.activeMove.selfSwitchOff = true; return U(); }
static Relay bestowHit(Battle& b, HCtx& c) {
  if (b.M(c.target).item) return Relay::f(); const ItemId mine = takeItem(b, c.source, c.source); if (!mine) return Relay::f();
  if (!singleEvent(b, E_TakeItem, {EK_ITEM, mine}, &b.M(c.source).itemState, c.target, c.source, effMove(M_BESTOW), Relay::obj(mine)).truthy() || !setItem(b, c.target, mine)) { b.M(c.source).item = mine; return Relay::f(); }
  return U(); }
static Relay perishHitField(Battle& b, HCtx& c) {
  bool result = false; int act[4]; const int n = b.allActive(act); const EffRef eff = effMove(b.activeMove.id);
  for (int i = 0; i < n; i++) { const int p = act[i];
    if (runEvent(b, E_Invulnerability, p, c.source, eff, Relay::undef()).k == Relay::FALSE_) { b.logMiss++; lxMiss(b, c.source, p); result = true; }
    else if (runEvent(b, E_TryHit, p, c.source, eff, Relay::undef()).k == Relay::NUL) result = true;
    else if (!hasVol(b, p, MV(M_PERISHSONG))) { addVolatile(b, p, MV(M_PERISHSONG)); hkLogX(b, LX_PERISH, hkRef(b, p), 3, 1); result = true; } }
  return result ? U() : Relay::f(); }
static Relay perishResidual(Battle& b, HCtx& c) { const EffState* st = getVol(b, c.target, MV(M_PERISHSONG)); hkLogX(b, LX_PERISH, hkRef(b, c.target), st ? st->duration : 0, 0); return U(); }
static Relay perishEnd(Battle& b, HCtx& c) { hkLogX(b, LX_PERISH, hkRef(b, c.target), 0, 0); pokemonFaint(b, c.target, -1, EffRef()); return U(); }
static Relay echoedVoiceTryMove(Battle& b, HCtx& c) { addPseudoWeather(b, M_ECHOEDVOICE, c.target, EffRef()); return U(); }
// Embargo / Gastro Acid (read in ignoringItem / ignoringAbility, mons.cpp)
static Relay embargoStart(Battle& b, HCtx& c) { hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond(MV(M_EMBARGO))), 0, -1); Mon& m = b.M(c.target); if (m.item) singleEvent(b, E_End, {EK_ITEM, m.item}, &m.itemState, c.target, -1, EffRef(), Relay::undef()); return U(); }
static Relay gastroTryHit(Battle& b, HCtx& c) { if (DEX.abilities[b.M(c.target).ability].flags & AF_CANTSUPPRESS) return Relay::f(); return hasItem(b, c.target, I_ABILITYSHIELD) ? Relay::nul() : U(); }
static Relay gastroStart(Battle& b, HCtx& c) { if (hasItem(b, c.target, I_ABILITYSHIELD)) return Relay::f(); Mon& m = b.M(c.target); if (m.ability) singleEvent(b, E_End, {EK_ABILITY, m.ability}, &m.abilityState, c.target, c.target, EffRef(), Relay::undef()); return U(); }
static Relay flameBurstHit(Battle& b, HCtx& c) { if (!b.dbl()) return U(); const int a = b.partner(c.target); if (a >= 0 && !b.M(a).fainted) battleDamage(b, b.M(a).baseMaxhp / 16.0, a, c.source, effCond(MV(M_FLAMEBURST))); return U(); }
static Relay sparklingAfterMove(Battle& b, HCtx& c) {
  const ActiveMove& m = b.activeMove; const Vid v = MV(M_SPARKLINGARIA);
  if (b.M(c.target).fainted || m.nHitTg < 0 || m.hasSheerForce) { int act[4]; const int n = b.allActive(act, true); for (int i = 0; i < n; i++) deleteVol(b, act[i], v); return U(); }
  const int n = m.nHitTg; int8_t l[4]; memcpy(l, m.hitTg, 4);
  for (int i = 0; i < n; i++) { const int p = l[i]; if (p != c.target && b.M(p).isActive && (removeVolatile(b, p, v) || n > 1) && b.M(p).status == C_BRN) cureStatus(b, p); }
  return U(); }
static Relay hazeHitField(Battle& b, HCtx& c) { (void)c; hkLogX(b, LX_CLEARALL, 0); int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) for (int k = 0; k < 7; k++) b.M(act[i]).boosts[k] = 0; return U(); }
static Relay falseSwipeDamage(Battle& b, HCtx& c) { const int hp = b.M(c.target).hp; return c.relay.n >= hp ? Relay::num(hp - 1) : U(); }
static Relay tormentDisable(Battle& b, HCtx& c) { Mon& p = b.M(c.target); if (p.lastMove && p.lastMove != M_STRUGGLE) for (int i = 0; i < p.nmoves; i++) if (p.moves[i].id == p.lastMove && p.moves[i].disabled != 1) p.moves[i].disabled = 1; return U(); }
static Relay furyCutterStart(Battle& b, HCtx& c) { (void)b; c.st->multiplier = 1; return U(); }
static Relay furyCutterRestart(Battle& b, HCtx& c) { (void)b; if (c.st->multiplier < 4) c.st->multiplier *= 2; c.st->duration = 2; return U(); }
static Relay foresightTryHit(Battle& b, HCtx& c) { return hasVol(b, c.target, MV(M_MIRACLEEYE)) ? Relay::f() : U(); }
static Relay foresightNegate(Battle& b, HCtx& c) { const int t = (int)c.relay.n; return (t == T_NORMAL || t == T_FIGHTING) && hasType(b, c.target, T_GHOST) ? Relay::f() : U(); }
static Relay skillSwapHit(Battle& b, HCtx& c) { return skillSwap(b, c.source, c.target); }
static Relay spiteHit(Battle& b, HCtx& c) { Mon& t = b.M(c.target); if (!t.lastMove) return Relay::f(); for (int i = 0; i < t.nmoves; i++) if (t.moves[i].id == t.lastMove) { const int d = std::min<int>(4, t.moves[i].pp); t.moves[i].used = true; if (d <= 0) return Relay::f(); t.moves[i].pp = (decltype(t.moves[i].pp))(t.moves[i].pp - d); return U(); } return Relay::f(); }
static Relay recycleHit(Battle& b, HCtx& c) { Mon& p = b.M(c.target); if (p.item || !p.lastItem) return Relay::f(); const ItemId it = p.lastItem; p.lastItem = I_NONE; setItem(b, c.target, it, c.source, effMove(M_RECYCLE)); return U(); }
static Relay mistTryBoost(Battle& b, HCtx& c) { if (c.srcEff.k == EK_MOVE && b.hasActiveMove && b.activeMove.infiltrates && c.target / 6 != c.source / 6) return U(); if (c.source < 0 || c.target == c.source) return U();
  Boosts* bo = (Boosts*)c.relay.p; int n = 0; for (int i = 0; i < bo->n; i++) if (bo->val[i] >= 0) { bo->stat[n] = bo->stat[i]; bo->val[n++] = bo->val[i]; } bo->n = (uint8_t)n; return U(); }
static Relay splashTry(Battle& b, HCtx& c) { if (hasPseudo(b, M_GRAVITY)) { b.logCant++; lxCant(b, c.target, LC_GRAVITY, M_SPLASH); return Relay::nul(); } return U(); }
static Relay secretPowerModifyMove(Battle& b, HCtx& c) { (void)c; if (b.terrain) { b.errors++; b.unsupported = "Secret Power in a terrain"; } return U(); }
void registerMoveHandlers() {
  auto M = [](MoveId id, Ev e, HFn f) { reg(EK_MOVE, id, e, PRE_ON, f); }; (void)M;
  auto V = [](Vid id, Ev e, HFn f) { reg(EK_COND, id, e, PRE_ON, f); };
  reg(EK_MOVE, M_BATONPASS, E_Hit, PRE_ON, [](Battle& b, HCtx& c) -> Relay { if (canSwitch(b, c.target / 6)) return U(); lxAttr(b, LA_STILL); lxFail(b, c.target, LF2_PLAIN); return NOTFAIL(); });
  reg(EK_MOVE, M_MEMENTO, E_TryMove, PRE_ON, [](Battle& b, HCtx& c) -> Relay {   // S263: no faint against a semi-invulnerable target
    if (c.source >= 0 && !hasAbility(b, c.target, A_NOGUARD) && !hasAbility(b, c.source, A_NOGUARD)) for (MoveId v : {M_FLY, M_BOUNCE, M_DIG, M_DIVE, M_PHANTOMFORCE, M_SHADOWFORCE, M_SKYDROP}) if (hasVol(b, c.source, MV(v))) { b.activeMove.selfdestruct = 0; break; }
    return Relay::t(); });
  // cures, abilities, stats, side of the field
  M(M_HEALBELL, E_Hit, healBellHit); M(M_AROMATHERAPY, E_Hit, healBellHit); M(M_AUTOTOMIZE, E_TryHit, autotomizeTryHit); M(M_AUTOTOMIZE, E_Hit, autotomizeHit);
  M(M_DEFOG, E_Hit, defogHit); M(M_POWERSPLIT, E_Hit, powerSplitHit); M(M_ROLEPLAY, E_TryHit, rolePlayTryHit); M(M_ROLEPLAY, E_Hit, rolePlayHit); M(M_ENTRAINMENT, E_TryHit, entrainmentTryHit); M(M_ENTRAINMENT, E_Hit, entrainmentHit);
  M(M_TRANSFORM, E_Hit, transformHit);
  M(M_RELICSONG, E_AfterMoveSecondarySelf, relicSongSelf); V(MV(M_OCTOLOCK), E_Start, startLog<VMOVE | M_OCTOLOCK>); V(MV(M_OCTOLOCK), E_Residual, octolockResidual); V(MV(M_OCTOLOCK), E_TrapPokemon, octolockTrap);
  V(MV(M_SAFEGUARD), E_SetStatus, safeguardSetStatus); V(MV(M_SAFEGUARD), E_TryAddVolatile, safeguardTryAddVolatile); for (const char* k : {"onSideStart", "onSideEnd"}) regUnreached(EK_COND, MV(M_SAFEGUARD), k); regInline(EK_COND, MV(M_SAFEGUARD), "durationCallback");
  for (MoveId m : {M_TRICK, M_SWITCHEROO}) { M(m, E_TryImmunity, trickTryImmunity); M(m, E_TryHit, trickTryHit); M(m, E_Hit, trickHit); }
  for (MoveId m : {M_BANEFULBUNKER, M_KINGSSHIELD, M_OBSTRUCT}) { M(m, E_PrepareHit, stallingPrepareHit); M(m, E_Hit, stallingHit); V(MV(m), E_Start, noopM); V(MV(m), E_TryHit, shieldTryHit); regUnreached(EK_COND, MV(m), "onHit"); }
  M(M_QUICKGUARD, E_Try, quickGuardTry); M(M_QUICKGUARD, E_HitSide, quickGuardHitSide); M(M_MATBLOCK, E_Try, matBlockTry);
  for (MoveId m : {M_QUICKGUARD, M_MATBLOCK}) { V(MV(m), E_TryHit, guardTryHit); regUnreached(EK_COND, MV(m), "onSideStart"); }
  M(M_ROUND, E_Try, roundTry); regInline(EK_MOVE, M_ROUND, "basePowerCallback");
  for (MoveId m : {M_GRASSPLEDGE, M_WATERPLEDGE, M_FIREPLEDGE}) { M(m, E_PrepareHit, pledgePrepareHit); M(m, E_ModifyMove, pledgeModifyMove); regInline(EK_MOVE, m, "basePowerCallback"); for (const char* k : {"onSideStart", "onSideEnd"}) regUnreached(EK_COND, MV(m), k); }
  regUnreached(EK_COND, MV(M_GRASSPLEDGE), "onModifySpe");   // rnbmod's getStat('spe') runs no ModifySpe event
  V(MV(M_WATERPLEDGE), E_ModifyMove, rainbowModifyMove); V(MV(M_FIREPLEDGE), E_Residual, firePledgeResidual);
  M(M_AURAWHEEL, E_Try, auraWheelTry); M(M_AURAWHEEL, E_ModifyType, auraWheelType);
  M(M_FLING, E_PrepareHit, flingPrepare); M(M_FLING, E_Hit, flingHit); V(MV(M_FLING), E_Update, flingUpdate); M(M_NATURALGIFT, E_ModifyType, naturalGiftType); M(M_NATURALGIFT, E_PrepareHit, naturalGiftPrepare);
  M(M_NATUREPOWER, E_TryHit, naturePowerTryHit); M(M_SLEEPTALK, E_Try, sleepTalkTry); M(M_SLEEPTALK, E_Hit, sleepTalkHit); M(M_MIRRORMOVE, E_TryHit, mirrorMoveTryHit); M(M_METRONOME, E_Hit, metronomeHit); M(M_STRUGGLE, E_ModifyMove, struggleModifyMove);
  for (const char* k : {"priorityChargeCallback", "beforeMoveCallback"}) regInline(EK_MOVE, M_FOCUSPUNCH, k);
  V(MV(M_FOCUSPUNCH), E_Start, noopM); V(MV(M_FOCUSPUNCH), E_Hit, focusPunchCondHit); V(MV(M_FOCUSPUNCH), E_TryAddVolatile, focusPunchTryAddVolatile);
  M(M_STUFFCHEEKS, E_DisableMove, stuffCheeksDisable); M(M_STUFFCHEEKS, E_Try, stuffCheeksTry); M(M_STUFFCHEEKS, E_Hit, stuffCheeksHit);
  M(M_NORETREAT, E_Try, noRetreatTry); V(MV(M_NORETREAT), E_Start, startLog<VMOVE | M_NORETREAT>); V(MV(M_NORETREAT), E_TrapPokemon, plainTrap);
  V(MV(M_INGRAIN), E_Start, startLog<VMOVE | M_INGRAIN>); V(MV(M_INGRAIN), E_Residual, ingrainResidual); V(MV(M_INGRAIN), E_TrapPokemon, plainTrap); regConst(EK_COND, MV(M_INGRAIN), E_DragOut, PRE_ON, Relay::nul());
  V(MV(M_GRUDGE), E_Start, noopM); V(MV(M_GRUDGE), E_Faint, grudgeFaint); V(MV(M_GRUDGE), E_BeforeMove, grudgeBeforeMove);
  M(M_BEATUP, E_ModifyMove, beatUpModifyMove); regInline(EK_MOVE, M_BEATUP, "basePowerCallback"); M(M_AFTERYOU, E_Hit, afterYouHit); M(M_PARTINGSHOT, E_Hit, partingShotHit); M(M_BESTOW, E_Hit, bestowHit);
  M(M_PERISHSONG, E_HitField, perishHitField); V(MV(M_PERISHSONG), E_Residual, perishResidual); V(MV(M_PERISHSONG), E_End, perishEnd);
  M(M_ECHOEDVOICE, E_TryMove, echoedVoiceTryMove); regInline(EK_MOVE, M_ECHOEDVOICE, "basePowerCallback"); for (const char* k : {"onFieldStart", "onFieldRestart"}) regInline(EK_COND, MV(M_ECHOEDVOICE), k);
  M(M_HYPERSPACEFURY, E_Try, hyperspaceFuryTry);
  V(MV(M_EMBARGO), E_Start, embargoStart); V(MV(M_EMBARGO), E_End, endLog<VMOVE | M_EMBARGO>); M(M_GASTROACID, E_TryHit, gastroTryHit); V(MV(M_GASTROACID), E_Start, gastroStart); regInline(EK_COND, MV(M_GASTROACID), "onCopy");
  M(M_FLAMEBURST, E_Hit, flameBurstHit); M(M_FLAMEBURST, E_AfterSubDamage, flameBurstHit); M(M_SPARKLINGARIA, E_AfterMove, sparklingAfterMove); M(M_HAZE, E_HitField, hazeHitField);
  for (MoveId m : {M_FALSESWIPE, M_HOLDBACK}) M(m, E_Damage, falseSwipeDamage);
  M(M_SNORE, E_Try, sleepTalkTry); V(MV(M_AQUARING), E_Start, startLog<VMOVE | M_AQUARING>); V(MV(M_AQUARING), E_Residual, ingrainResidual); for (MoveId m : {M_PUNISHMENT, M_FURYCUTTER}) regInline(EK_MOVE, m, "basePowerCallback");
  V(MV(M_FURYCUTTER), E_Start, furyCutterStart); V(MV(M_FURYCUTTER), E_Restart, furyCutterRestart);
  V(MV(M_TORMENT), E_Start, startLog<VMOVE | M_TORMENT>); V(MV(M_TORMENT), E_End, endLog<VMOVE | M_TORMENT>); V(MV(M_TORMENT), E_DisableMove, tormentDisable);
  for (MoveId m : {M_FORESIGHT, M_ODORSLEUTH}) M(m, E_TryHit, foresightTryHit); V(MV(M_FORESIGHT), E_Start, startLog<VMOVE | M_FORESIGHT>); V(MV(M_FORESIGHT), E_NegateImmunity, foresightNegate); V(MV(M_FORESIGHT), E_ModifyBoost, noopM);
  M(M_WIDEGUARD, E_Try, quickGuardTry); M(M_WIDEGUARD, E_HitSide, quickGuardHitSide); V(MV(M_WIDEGUARD), E_TryHit, guardTryHit); regUnreached(EK_COND, MV(M_WIDEGUARD), "onSideStart");
  regConst(EK_COND, MV(M_LUCKYCHANT), E_CriticalHit, PRE_ON, Relay::f()); for (const char* k : {"onSideStart", "onSideEnd"}) regUnreached(EK_COND, MV(M_LUCKYCHANT), k);
  M(M_SKILLSWAP, E_Hit, skillSwapHit); M(M_SPITE, E_Hit, spiteHit); M(M_RECYCLE, E_Hit, recycleHit); M(M_SPIDERWEB, E_Hit, trapHit); M(M_SPLASH, E_Try, splashTry); M(M_SPLASH, E_TryHit, noopM); M(M_SECRETPOWER, E_ModifyMove, secretPowerModifyMove);
  V(MV(M_MIST), E_TryBoost, mistTryBoost); for (const char* k : {"onSideStart", "onSideEnd"}) regUnreached(EK_COND, MV(M_MIST), k);
  // slot conditions
  for (MoveId m : {M_FUTURESIGHT, M_DOOMDESIRE}) reg(EK_MOVE, m, E_Try, PRE_ON, futureTry);
  const Vid FM = (Vid)C_FUTUREMOVE, WI = MV(M_WISH), HW = MV(M_HEALINGWISH);
  regInline(EK_COND, FM, "onStart"); V(FM, E_Residual, futureResidual); V(FM, E_End, futureEnd);
  regInline(EK_COND, WI, "onStart"); V(WI, E_Residual, wishResidual); V(WI, E_End, wishEnd);
  reg(EK_MOVE, M_HEALINGWISH, E_TryHit, PRE_ON, healingWishTryHit); V(HW, E_SwitchIn, healingWishSwitchIn); V(HW, E_Swap, healingWishSwap);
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
  M(M_THOUSANDWAVES, E_Hit, thousandWavesHit); M(M_JAWLOCK, E_Hit, jawLockHit); M(M_MEANLOOK, E_Hit, trapHit); M(M_BLOCK, E_Hit, trapHit);
  M(M_SHOREUP, E_Hit, shoreUpHit); M(M_HEALPULSE, E_Hit, healPulseHit); M(M_STEELBEAM, E_AfterMove, steelBeamAfterMove); M(M_PAINSPLIT, E_Hit, painSplitHit);
  M(M_POLLENPUFF, E_TryHit, pollenPuffTryHit); M(M_POLLENPUFF, E_TryMove, pollenPuffTryMove); M(M_POLLENPUFF, E_Hit, pollenPuffHit); M(M_REFRESH, E_Hit, refreshHit);
  M(M_SMELLINGSALTS, E_Hit, smellingSaltsHit); M(M_SOAK, E_Hit, soakHit); M(M_ACUPRESSURE, E_Hit, acupressureHit);
  for (ItemId i = (ItemId)1; i < I_COUNT; i = (ItemId)(i + 1)) if (DEX.items[i].exists && itemHasCb(i, "onMemory")) inl(EK_ITEM, i, {"onMemory"});
  inl(EK_COND, MV(M_IONDELUGE), {"onFieldStart"}); V(MV(M_IONDELUGE), E_ModifyType, ionDelugeModifyType); M(M_GRAVAPPLE, E_BasePower, gravAppleBasePower);
  inl(EK_MOVE, M_RISINGVOLTAGE, {"basePowerCallback"}); M(M_TERRAINPULSE, E_ModifyType, terrainPulseType); M(M_TERRAINPULSE, E_ModifyMove, terrainPulsePower);
  M(M_EXPANDINGFORCE, E_ModifyMove, expandingForceTarget); M(M_EXPANDINGFORCE, E_BasePower, terrainUserPower<M_PSYCHICTERRAIN>); M(M_MISTYEXPLOSION, E_BasePower, terrainUserPower<M_MISTYTERRAIN>);
  M(M_GRASSYGLIDE, E_ModifyPriority, grassyGlidePriority); M(M_STEELROLLER, E_Try, steelRollerTry); M(M_STEELROLLER, E_Hit, steelRollerHit); M(M_STEELROLLER, E_AfterSubDamage, steelRollerHit);
  auto VF = [](Vid id, Ev e, HFn f) { reg(EK_COND, id, e, PRE_FOE, f); };
  M(M_DESTINYBOND, E_PrepareHit, destinyBondPrepare); V(V_DESTINYBOND, E_Start, noopM); V(V_DESTINYBOND, E_Faint, destinyBondFaint); V(V_DESTINYBOND, E_BeforeMove, destinyBondBeforeMove); V(V_DESTINYBOND, E_MoveAborted, destinyBondAborted);
  M(M_LEECHSEED, E_TryImmunity, leechSeedTryImmunity); V(MV(M_LEECHSEED), E_Start, startLog<VMOVE | M_LEECHSEED>); V(MV(M_LEECHSEED), E_Residual, leechSeedResidual);
  M(M_POLTERGEIST, E_Try, poltergeistTry); M(M_POLTERGEIST, E_TryHit, noopM);   // (its -activate line: readLog does not read it)
  M(M_MAGNETRISE, E_Try, magnetRiseTry); V(MV(M_MAGNETRISE), E_Start, startLog<VMOVE | M_MAGNETRISE>); V(MV(M_MAGNETRISE), E_End, endLog<VMOVE | M_MAGNETRISE>); V(MV(M_MAGNETRISE), E_Immunity, magnetRiseImmunity);
  V(MV(M_LASERFOCUS), E_Start, [](Battle& b, HCtx& c) -> Relay { const EffRef e = c.srcEff;   // [silent] when it is copied
    if ((e.k == EK_MOVE && (e.id == M_PSYCHUP || e.id == M_TRANSFORM)) || (e.k == EK_ABILITY && (e.id == A_COSTAR || e.id == A_IMPOSTER))) return U(); return startLog<VMOVE | M_LASERFOCUS>(b, c); }); regConst(EK_COND, MV(M_LASERFOCUS), E_Restart, PRE_ON, Relay::f()); regConst(EK_COND, MV(M_LASERFOCUS), E_ModifyCritRatio, PRE_ON, Relay::num(5)); V(MV(M_LASERFOCUS), E_End, laserFocusEnd);
  V(MV(M_TAUNT), E_Start, tauntStart); V(MV(M_TAUNT), E_End, endLog<VMOVE | M_TAUNT>); V(MV(M_TAUNT), E_DisableMove, tauntDisableMove); V(MV(M_TAUNT), E_BeforeMove, tauntBeforeMove);
  V(MV(M_IMPRISON), E_Start, startLog<VMOVE | M_IMPRISON>); VF(MV(M_IMPRISON), E_DisableMove, imprisonFoeDisable); VF(MV(M_IMPRISON), E_BeforeMove, imprisonFoeBeforeMove);
  M(M_YAWN, E_TryHit, yawnTryHit); V(MV(M_YAWN), E_Start, startLog<VMOVE | M_YAWN>); V(MV(M_YAWN), E_End, yawnEnd);
  regConst(EK_MOVE, M_ATTRACT, E_TryImmunity, PRE_ON, Relay::t()); V(MV(M_ATTRACT), E_Start, attractStart); V(MV(M_ATTRACT), E_Update, attractUpdate); V(MV(M_ATTRACT), E_BeforeMove, attractBeforeMove); V(MV(M_ATTRACT), E_End, noopM);
  reg(EK_ITEM, I_DESTINYKNOT, E_Attract, PRE_ON, destinyKnotAttract);
  V(MV(M_NIGHTMARE), E_Start, nightmareStart); V(MV(M_NIGHTMARE), E_Residual, nightmareResidual);
  V(MV(M_GRAVITY), E_ModifyAccuracy, gravityModifyAccuracy); V(MV(M_GRAVITY), E_DisableMove, gravityDisableMove); V(MV(M_GRAVITY), E_BeforeMove, gravityBeforeMove); V(MV(M_GRAVITY), E_ModifyMove, gravityBeforeMove);
}
}  // namespace rnb
