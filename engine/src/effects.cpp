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
static Relay slpStart(Battle& b, HCtx& c) { statusLine(b, c, C_SLP); int v = b.random(2, 5); c.st->startTime = (int16_t)v; c.st->time = (int16_t)v; c.st->hasTime = c.st->hasStartTime = true; removeVolatile(b, c.target, (Vid)(VMOVE | M_NIGHTMARE)); return U(); }
static Relay slpBeforeMove(Battle& b, HCtx& c) {
  Mon& p = T(b, c);
  if (b.hasActiveMove && b.activeMove.id == M_FLING && !p.item) return U();   // rnbmod: item-less Fling skips the check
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
  if (b.hasActiveMove && (b.activeMove.flags & F_SOUND) && hasItem(b, c.target, I_THROATSPRAY)) useItem(b, c.target);   // rnbmod: a frozen mon's sound move still sets off its Throat Spray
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
// their lines for --tree's replays (the ones tree.js readLog reads; the [silent] ones stay noop): -start / -end of the volatile itself
template <int V> static Relay logStart(Battle& b, HCtx& c) { hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)V)), 0, hkRef(b, c.source)); return U(); }
template <int V> static Relay logEnd(Battle& b, HCtx& c) { hkLogX(b, LX_END, hkRef(b, c.target), hkEff(effCond((Vid)V)), 0); return U(); }
static Relay trapEnd(Battle& b, HCtx& c) { hkLogX(b, LX_END, hkRef(b, c.target), hkEff(c.st ? c.st->sourceEffect : EffRef()), 1); return U(); }

// ---------------------------------------------------------------- volatiles
static Relay confusionStart(Battle& b, HCtx& c) {
  if (c.srcEff.k == EK_COND && c.srcEff.id == C_LOCKEDMOVE) hkLogX(b, LX_START, hkRef(b, c.target), 0, -1, 1);   // -start|X|confusion|[fatigue]
  else if (c.srcEff.k == EK_ABILITY) hkLogX(b, LX_START, hkRef(b, c.target), hkEff(c.srcEff), hkRef(b, c.source), 0);
  else hkLogX(b, LX_START, hkRef(b, c.target), 0, -1, 0);
  int mn = (c.srcEff.k == EK_MOVE && c.srcEff.id == M_AXEKICK) ? 3 : 2; c.st->time = (int16_t)b.random(mn, 6); c.st->hasTime = true; return U(); }
static uint8_t GEMTYPE[I_COUNT];   // a gem's type (Bug Gem: T_BUG), 0 = not a gem
static bool gemFor(Battle& b, int r, uint8_t type) { const ItemId it = b.M(r).item; return it && GEMTYPE[it] && GEMTYPE[it] == type; }
static Relay confusionBeforeMove(Battle& b, HCtx& c) {
  int r = c.target; EffState* cf = getVol(b, r, C_CONFUSION); if (!cf) return U();
  if (b.hasActiveMove && b.activeMove.id == M_FLING && !b.M(r).item) return U();   // rnbmod S265: item-less Fling skips the check
  cf->time--;
  if (!cf->time) { removeVolatile(b, r, C_CONFUSION); return U(); }
  b.trace1("-activate " + monName(b, r) + " confusion"); hkLogX(b, LX_ACTIVATE, hkRef(b, r), LV_CONFUSION);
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
  if (b.hasActiveMove && b.activeMove.category != STATUS && gemFor(b, r, b.activeMove.type)) useItem(b, r);   // rnbmod S164: the self-hit uses up a gem of the chosen move's type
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
// the hell room's permanent Magma Storm (rnbmod.js hellroommagmastorm): a side condition on our side, 1/8 at each turn end and trapped
static Relay hellRoomResidual(Battle& b, HCtx& c) { Mon& p = T(b, c); if (p.isActive && !p.fainted && p.hp > 0) battleDamage(b, p.baseMaxhp / 8.0, c.target, -1, effCond(C_HELLROOMMAGMASTORM), false, true, false, true); return U(); }
static Relay hellRoomTrap(Battle& b, HCtx& c) { if (runStatusImmunity(b, c.target, "trapped", false)) T(b, c).trapped = 1; return U(); }
// Bide (moves.js bide.condition)
static Relay bideStart(Battle& b, HCtx& c) { c.st->totalDamage = 0; hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)(VMOVE | M_BIDE))), 0, -1); return U(); }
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
    hkLogX(b, LX_END, hkRef(b, r), hkEff(effCond((Vid)(VMOVE | M_BIDE))), 0);   // -end|X|move: Bide (onBeforeMove, before it hits or fails)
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
  if (p.switchFlag == 1 && p.rnbEEOut) return U();   // S172
  // rnbmod: the intercepting Pursuit runs outside the ROM's normal move path (no gem, no Life Orb recoil): battle.__rnbPursuitIntercept
  const bool prev = b.rnbPursuitIntercept; b.rnbPursuitIntercept = true;
  removeVolatile(b, pokemon, V_DESTINYBOND);
  if (b.dbl() && c.st->nSources) {   // S284: only the first valid user (the right foe first) that aims at the mon leaving; another Pursuit acts at its normal turn
    int first = -1; for (int pos = b.nAct - 1; pos >= 0 && first < 0; pos--) for (int i = 0; i < c.st->nSources; i++) { const int q = c.st->sources[i]; if (q < 0 || b.M(q).position != pos || !b.M(q).hp || b.M(q).status == C_SLP || b.M(q).status == C_FRZ) continue;
      const int a = willMove(b, q); if (a >= 0 && getAtLoc(b, q, b.queue[a].targetLoc) == pokemon) first = q; }
    c.st->nSources = first >= 0 ? 1 : 0; c.st->sources[0] = (int8_t)first; }
  EffState st = *c.st;
  for (int i = 0; i < st.nSources; i++) {
    int source = st.sources[i];
    if (source < 0 || !isAdjacent(b, source, pokemon) || !cancelMove(b, source) || !b.M(source).hp) continue;
    if (b.M(source).megaSpecies) for (int k = 0; k < b.nq; k++) if (b.queue[k].pokemon == source && b.queue[k].choice == CH_MEGAEVO) {   // its queued mega goes first
      runMegaEvo(b, source); memmove(&b.queue[k], &b.queue[k + 1], (b.nq - k - 1) * sizeof(Action)); b.nq--; break; }
    runMove(b, M_PURSUIT, source, getLocOf(b, source, pokemon), EffRef(), -1, false);
  }
  b.rnbPursuitIntercept = prev;
  return U();
}

// ---------------------------------------------------------------- abilities
static Relay downloadStart(Battle& b, HCtx& c) {   // the foes' boosted Def / SpD; rnbmod S174: no foe -> pending
  const int pokemon = c.target; int fs[2]; const int nf = b.foes(pokemon, fs);
  if (!nf) { b.M(pokemon).rnbDLPending = true; return U(); }
  auto bst = [&](int r, int k) { static const double BT[7] = {1, 1.5, 2, 2.5, 3, 3.5, 4}; const int bo = std::max(-6, std::min(6, modBoost(b, r, hasPseudo(b, M_WONDERROOM) ? (k == DEF ? SPD : DEF) : k, b.M(r).boosts[hasPseudo(b, M_WONDERROOM) ? (k == DEF ? SPD : DEF) : k]))); const double st = b.M(r).stats[k];   // (Wonder Room: the other stat's stages)
    return (int)(bo >= 0 ? std::floor(st * BT[bo]) : std::floor(st / BT[-bo])); };   // getStat(stat, false, true): boosted, unmodified (ModifyBoost: none supported)
  int td = 0, tsd = 0; for (int i = 0; i < nf; i++) { td += bst(fs[i], DEF); tsd += bst(fs[i], SPD); }
  Boosts bo; if (td && td >= tsd) bo.add(SPA, 1); else if (tsd) bo.add(ATK, 1); else return U();
  battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false);
  return U(); }
static Relay intimidateStart0(Battle& b, HCtx& c);
static Relay intimidateStart(Battle& b, HCtx& c) {   // S273b: Eject Pack on turn 0
  const int p = c.target; Side& sd = b.side[p / 6]; if (b.turn == 0 && b.M(p).rnbEPOut) return U();
  if (sd.rnbEPMon >= 0 && sd.rnbEPMon != p % 6 && !sd.team[sd.rnbEPMon].isActive && sd.rnbEPPos == b.M(p).position) { sd.rnbEPMon = -1; return U(); }
  const Relay r = intimidateStart0(b, c);
  if (b.turn == 0) { int fs[2]; const int n = b.foes(p, fs); for (int i = 0; i < n; i++) if (hasItem(b, fs[i], I_EJECTPACK) && b.M(fs[i]).boosts[ATK] < 0 && canSwitch(b, fs[i] / 6)) b.M(fs[i]).rnbEPOut = true; }
  return r; }
static Relay intimidateStart0(Battle& b, HCtx& c) {
  const int pokemon = c.target; int fs[2]; const int nf = b.foes(pokemon, fs);
  if (!nf || intimDefer(b, pokemon)) { b.M(pokemon).rnbIntimPending = true; return U(); }   // S72, S218
  bool rattled = false; Boosts carry;   // the first target's reaction carries over to the second one (S111, Contrary, S214)
  for (int i = 0; i < nf; i++) { const int f = fs[i];
    if (hasVol(b, f, V_SUBSTITUTE)) { b.logImmune++; lxImmune(b, f); continue; }
    Boosts bo; bo.add(ATK, -1); const AbilityId a = ignoringAbility(b, f) ? (AbilityId)0 : b.M(f).ability;
    const bool prevented = a == A_CLEARBODY || a == A_HYPERCUTTER || a == A_WHITESMOKE || a == A_INNERFOCUS || a == A_SCRAPPY || a == A_OWNTEMPO || a == A_OBLIVIOUS;
    if ((carry.n || rattled) && prevented) { battleBoost(b, bo, f, pokemon, EffRef(), true, false, true, true, false); continue; }
    if (rattled) { Boosts sp; sp.add(SPE, a == A_RATTLED ? 2 : 1); battleBoost(b, sp, f, f, {EK_ABILITY, (uint16_t)A_RATTLED}, false, false, true, true, true); continue; }
    if (carry.n) { battleBoost(b, carry, f, f, EffRef(), false, false, true, true, false);
      if (f >= 6 && (a == A_DEFIANT || a == A_COMPETITIVE)) { Boosts up; up.add(a == A_DEFIANT ? ATK : SPA, 2); battleBoost(b, up, f, f, {EK_ABILITY, (uint16_t)a}, false, false, true, true, true); }   // S165
      continue; }
    const int atk0 = b.M(f).boosts[ATK], spa0 = b.M(f).boosts[SPA]; const bool orb = hasItem(b, f, I_ADRENALINEORB);
    battleBoost(b, bo, f, pokemon, EffRef(), true, false, true, true, false);
    if (b.M(f).boosts[ATK] < 0) whiteHerbCheck(b, f);   // rnbmod S85: the herb right after each drop
    if ((a == A_RATTLED && b.M(f).boosts[ATK] < atk0) || (orb && !hasItem(b, f, I_ADRENALINEORB))) rattled = true;   // (w4 dbl_28, fresh dbl_10190)
    if (a == A_CONTRARY && b.M(f).boosts[ATK] > atk0) carry.add(ATK, 1);
    else if (f >= 6 && a == A_DEFIANT && b.M(f).boosts[ATK] == atk0 + 1) carry.add(ATK, 2);
    else if (f >= 6 && a == A_COMPETITIVE && b.M(f).boosts[SPA] == spa0 + 2) carry.add(SPA, 2); }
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
// Leppa Berry (items.js leppaberry): eaten once a move has 0 PP; +10 PP (Ripen: refused, capcore CORE) to the first 0-PP move, else the first one below its max
static Relay leppaUpdate(Battle& b, HCtx& c) { const Mon& p = T(b, c); if (!p.hp) return U(); for (int i = 0; i < p.nmoves; i++) if (p.moves[i].pp == 0) { eatItem(b, c.target); break; } return U(); }
static Relay leppaEat(Battle& b, HCtx& c) { Mon& p = T(b, c); MoveSlot* ms = nullptr;
  for (int i = 0; i < p.nmoves && !ms; i++) if (p.moves[i].pp == 0) ms = &p.moves[i];
  for (int i = 0; i < p.nmoves && !ms; i++) if (p.moves[i].pp < p.moves[i].maxpp) ms = &p.moves[i];
  if (!ms) return U(); ms->pp = (int8_t)std::min(ms->pp + 10, (int)ms->maxpp);
  b.trace1("-activate " + monName(b, c.target) + " item: Leppa Berry " + DEX.moves[ms->id].name + " [consumed]"); return U(); }
// a mega stone (items.js): onTakeItem(item, holder) { return !item.megaStone?.[holder.baseSpecies.baseSpecies]; }
static Relay megaStoneTakeItem(Battle& b, HCtx& c) {
  if (c.relay.k != Relay::OBJ) return U(); const NamedData& it = DEX.items[(int)c.relay.n]; const std::string& base = DEX.species[T(b, c).baseSpecies].baseSpecies;
  for (const std::string& s : it.megaFrom) if (s == base) return Relay::f(); return Relay::t(); }
static Relay cheriUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_PAR) eatItem(b, c.target); return U(); }   // items.js cheriberry
static Relay cheriEat(Battle& b, HCtx& c) { if (T(b, c).status == C_PAR) cureStatus(b, c.target); return U(); }
// Roost (moves.js roost.condition + rnbmod S152): onStart keeps the types (effectState.rnbTypes), onType (inline in getTypes) drops Flying,
// onEnd writes the kept types back if something changed them this turn
static Relay roostStart(Battle& b, HCtx& c) { const Mon& p = T(b, c); c.st->rnbNTypes = p.ntypes; c.st->rnbTypes[0] = p.types[0]; c.st->rnbTypes[1] = p.types[1]; c.st->hasRnbTypes = true; return U(); }
static Relay roostEnd(Battle& b, HCtx& c) { Mon& p = T(b, c); const EffState* s = c.st;
  if (s && s->hasRnbTypes && (p.ntypes != s->rnbNTypes || p.types[0] != s->rnbTypes[0] || (p.ntypes > 1 && p.types[1] != s->rnbTypes[1]))) { p.ntypes = s->rnbNTypes; p.types[0] = s->rnbTypes[0]; p.types[1] = s->rnbTypes[1]; }
  return U(); }
// Oblivious (abilities.js): Attract / Taunt removal ,
// immune to Attract, Captivate and Taunt, Intimidate's Attack drop blocked
static Relay obliviousUpdate(Battle& b, HCtx& c) {
  if (hasVol(b, c.target, (Vid)(VMOVE | M_ATTRACT))) { removeVolatile(b, c.target, (Vid)(VMOVE | M_ATTRACT)); hkLogX(b, LX_END, hkRef(b, c.target), hkEff(effCond((Vid)(VMOVE | M_ATTRACT))), 0); }
  if (hasVol(b, c.target, (Vid)(VMOVE | M_TAUNT))) removeVolatile(b, c.target, (Vid)(VMOVE | M_TAUNT));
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
// Own Tempo (abilities.js): no confusion (one it already has when it gets the ability is cured with rnbmod's Speed Boost bookkeeping, and a status
// move that confuses says so: neither is ported, so that run goes to JS), Intimidate's Attack drop blocked
static Relay ownTempoUpdate(Battle& b, HCtx& c) { if (hasVol(b, c.target, C_CONFUSION)) removeVolatile(b, c.target, C_CONFUSION); return U(); }
static Relay ownTempoTryAddVolatile(Battle& b, HCtx& c) { (void)b; if ((Vid)(int)c.relay.n == C_CONFUSION) return Relay::nul(); return U(); }
static Relay ownTempoHit(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && DEX.moves[b.activeMove.id].volatileStatus == C_CONFUSION) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_OWNTEMPO}); } return U(); }
static Relay ownTempoTryBoost(Battle& b, HCtx& c) {
  Boosts* bo = (Boosts*)c.relay.p;
  if (c.srcEff.k == EK_ABILITY && c.srcEff.id == A_INTIMIDATE && bo && bo->get(ATK)) { bo->del(ATK); lxFail(b, c.target, LF2_UNBOOST_ATK, A_OWNTEMPO); }
  return U(); }
// Truant (rnbmod 2026-12-22, the ROM's truantCounter): the loafing volatile flips at every end of turn but the one the holder came in on; it only
// stops the move, it is not used up by it
static Relay truantBeforeMove(Battle& b, HCtx& c) { if (!hasVol(b, c.target, C_TRUANT)) return U();
  b.logCant++; b.trace1("cant " + monName(b, c.target) + " Truant"); lxCant(b, c.target, LC_TRUANT); return Relay::f(); }
static Relay truantResidual(Battle& b, HCtx& c) { if (!T(b, c).activeTurns) return U(); if (!removeVolatile(b, c.target, C_TRUANT)) addVolatile(b, c.target, C_TRUANT); return U(); }
// Illusion: only the name others see. The checker names the real mon (prove.js drops onBeforeSwitchIn), so nothing is ever disguised here
static Relay illusionNone(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }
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
  if (effStatus(c.srcEff)) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)ab}); }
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
static Relay toughClawsBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_CONTACT)) b.chainModify(5324, 4096); return U(); }
// Analytic (rnbmod S128): last in the ROM's turn order (flow.cpp runAction); without a full order, Showdown's "nobody else still moves"
static Relay analyticBasePower(Battle& b, HCtx& c) {
  if (b.hasActiveMove && (b.activeMove.id == M_FUTURESIGHT || b.activeMove.id == M_DOOMDESIRE)) return U();
  const int n = 2 * b.nAct; const bool ord = b.rnbOrderTurn == b.turn;
  if (ord && b.nOrder >= n) { if (b.rnbOrder[b.nOrder - 1] == b.bid(c.target)) b.chainModify(5324, 4096); return U(); }
  int act[4]; const int na = b.allActive(act); for (int i = 0; i < na; i++) if (act[i] != c.target && willMove(b, act[i]) >= 0) return U();
  b.chainModify(5324, 4096); return U(); }
static Relay brightPowderModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k == Relay::NUM) b.chainModify(3686, 4096); return U(); }   // (the ROM accuracy step applies it itself: romAccuracy)
static Relay quickDrawFractionalPriority(Battle& b, HCtx& c) {   // a damaging move: 30% to go first in its bracket
  if (c.srcEff.k == EK_MOVE && DEX.moves[c.srcEff.id].category != STATUS && b.randomChance(3, 10)) { b.trace1("-activate " + monName(b, c.target) + " ability: Quick Draw"); return Relay::num(0.1); }
  return U(); }
static Relay quickClawFractionalPriority(Battle& b, HCtx& c) {
  if (c.relay.k == Relay::NUM && c.relay.n <= 0 && b.randomChance(1, 5)) { b.trace1("-activate " + monName(b, c.target) + " item: Quick Claw"); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_QUICKCLAW); return Relay::num(0.1); } return U(); }   // (Mycelium Might: refused)
// Custap Berry (rnbmod R2 S67, replacing items.js): at the turn start (not mid-turn) a holder at <= 1/4 HP (Gluttony 1/2), with no opposing
// Unnerve, gets +0.1 whenever it is compared with another battler (an AI mon on the field: always, as the ROM AI's scoring compares) and EATS
// the berry iff it chose a move other than Focus Punch / Struggle and is not asleep or loafing (Truant). The mid-turn re-sort (flow.cpp
// getActionSpeedA) and the end-of-turn order (events.cpp, S234) re-check it without eating.
bool custapUnnerved(Battle& b, int r, bool needHp) { int fs[2]; const int n = b.foes(r, fs, true);
  for (int i = 0; i < n; i++) { const Mon& f = b.M(fs[i]); if (f.fainted || (needHp && !f.hp)) continue; if (f.ability == A_UNNERVE || f.ability == A_ASONEGLASTRIER || f.ability == A_ASONESPECTRIER) return true; } return false; }
static Relay custapFractionalPriority(Battle& b, HCtx& c) {
  const int r = c.target; Mon& p = b.M(r);
  if (b.midTurn || !p.hp) return U();
  if (custapUnnerved(b, r, true)) return U();
  if (!(p.hp <= p.maxhp / 4 || (hasAbility(b, r, A_GLUTTONY) && p.hp <= p.maxhp / 2))) return U();
  bool compared = false; for (int i = 0; i < b.nAct; i++) { const int q = b.activeRef(1, i); if (q >= 0 && !b.M(q).fainted && b.M(q).hp) compared = true; }
  if (!compared) { b.errors++; b.unsupported = "Custap Berry with no AI mon on the field (the choice comparison)"; return U(); }
  const MoveId mid = c.srcEff.k == EK_MOVE ? (MoveId)c.srcEff.id : M_NONE;
  if (mid && mid != M_FOCUSPUNCH && mid != M_STRUGGLE && p.status != C_SLP && !hasVol(b, r, C_TRUANT)) { if (eatItem(b, r, true)) b.trace1("-activate " + monName(b, r) + " item: Custap Berry [consumed]"); }
  return Relay::num(0.1); }
// ---- batch 12 (abilities.js / items.js / moves.js, no R&B change): Super Luck, Telepathy, Toxic Boost, Iron Fist, Tinted Lens, Pixilate,
// Regenerator, Queenly Majesty, Light Ball, Toxic / Flame Orb, Belly Drum, Endeavor (moves.cpp damageCallback), Flail / Reversal (basePowerCallback)
static Relay superLuckCrit(Battle& b, HCtx& c) { (void)b; return c.relay.k == Relay::NUM ? Relay::num(c.relay.n + 1) : U(); }
static Relay telepathyTryHit(Battle& b, HCtx& c) {
  if (c.source >= 0 && c.target != c.source && c.target / 6 == c.source / 6 && b.hasActiveMove && b.activeMove.category != STATUS) { b.trace1("-activate " + monName(b, c.target) + " ability: Telepathy"); return Relay::nul(); }
  return U(); }
static Relay toxicBoostBasePower(Battle& b, HCtx& c) { const CondId s = (CondId)T(b, c).status; if ((s == C_PSN || s == C_TOX) && b.hasActiveMove && b.activeMove.category == PHYSICAL) b.chainModifyF(1.5); return U(); }
static Relay ironFistBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_PUNCH)) b.chainModify(4915, 4096); return U(); }
static Relay tintedLensModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && c.source >= 0 && b.activeMove.typeMod[c.source] < 0) b.chainModifyF(2); return U(); }
static Relay pixilateModifyType(Battle& b, HCtx& c) { (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove;
  switch (m.id) { case M_JUDGMENT: case M_MULTIATTACK: case M_NATURALGIFT: case M_REVELATIONDANCE: case M_TECHNOBLAST: case M_TERRAINPULSE: case M_WEATHERBALL: return U(); default: break; }
  if (m.type == T_NORMAL) { m.type = T_FAIRY; m.typeChangerBoosted = {EK_ABILITY, (uint16_t)A_PIXILATE}; } return U(); }
static Relay pixilateBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.typeChangerBoosted.k == EK_ABILITY && b.activeMove.typeChangerBoosted.id == A_PIXILATE) b.chainModify(4915, 4096); return U(); }
static Relay regeneratorSwitchOut(Battle& b, HCtx& c) { Mon& p = T(b, c); const int d = (int)(p.baseMaxhp / 3.0); if (d > 0 && p.hp < p.maxhp) p.hp = (int16_t)std::min((int)p.maxhp, p.hp + d); return U(); }   // pokemon.heal: no event, no log
static Relay queenlyFoeTryMove(Battle& b, HCtx& c) {   // onFoeTryMove(target = the user, source = its target)
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (m.target == TG_FOESIDE || (m.target == TG_ALL && m.id != M_PERISHSONG && m.id != M_FLOWERSHIELD && m.id != M_ROTOTILLER)) return U();
  const int h = c.holder; if (((c.source >= 0 && c.source / 6 == h / 6) || m.target == TG_ALL) && m.priority > 0.1) {
    lxAttr(b, LA_STILL); b.logCant++; b.trace1("cant " + monName(b, h) + " ability: Queenly Majesty"); hkLogX(b, LX_CANT, hkRef(b, h), LC_QUEENLY, m.id, hkRef(b, c.target)); return Relay::f(); }   // (the cant line: rnbmod keeps the old __rnbLMF)
  return U(); }
static Relay lightBallModify(Battle& b, HCtx& c) { if (DEX.species[T(b, c).baseSpecies].baseSpecies == "Pikachu") b.chainModifyF(2); return U(); }
static Relay toxicOrbResidual(Battle& b, HCtx& c) { trySetStatus(b, c.target, C_TOX, c.target, {EK_ITEM, I_TOXICORB}); return U(); }
static Relay flameOrbResidual(Battle& b, HCtx& c) { trySetStatus(b, c.target, C_BRN, c.target, {EK_ITEM, I_FLAMEORB}); return U(); }
static Relay bellyDrumHit(Battle& b, HCtx& c) { const int t = c.target; const Mon& p = b.M(t);
  if (p.hp <= p.maxhp / 2.0 || p.boosts[ATK] >= 6 || p.maxhp == 1) return Relay::f();
  directDamage(b, p.maxhp / 2.0, t, c.source >= 0 ? c.source : t, effMove(M_BELLYDRUM));
  Boosts bo; bo.add(ATK, 12); battleBoost(b, bo, t, -1, EffRef(), false, false, true, false, false); return U(); }
static Relay endeavorTryImmunity(Battle& b, HCtx& c) { return Relay::b(c.source >= 0 && b.M(c.source).hp < b.M(c.target).hp); }
// ---- batch 13: Choice Band / Scarf / Specs + the choicelock condition (Scarf's Speed: mons.cpp getActionSpeed, the ROM order; rnbmod S296:
// moves.cpp runMove), Storm Drain (as Lightning Rod), Air Balloon (rnbmod S150: no pop on a Substitute hit; isGrounded reads it), High / Jump Kick
static bool isChoiceItem(ItemId it) { return it == I_CHOICEBAND || it == I_CHOICESCARF || it == I_CHOICESPECS; }
static Relay choiceStart(Battle& b, HCtx& c) { removeVolatile(b, c.target, C_CHOICELOCK); return U(); }
static Relay choiceModifyMove(Battle& b, HCtx& c) { addVolatile(b, c.target, C_CHOICELOCK); return U(); }
static Relay choiceBandAtk(Battle& b, HCtx& c) { (void)c; b.chainModifyF(1.5); return U(); }
static Relay choiceLockStart(Battle& b, HCtx& c) { if (!b.hasActiveMove || !b.activeMove.id || b.activeMove.hasBounced) return Relay::f(); c.st->move = b.activeMove.id; return U(); }   // (hasBounced / Snatch: not ported)
static Relay choiceLockBeforeMove(Battle& b, HCtx& c) { const int p = c.target; if (b.dancing >> p & 1) return U();   // S291
  const Mon& m = b.M(p);
  if (!isChoiceItem(m.item)) { removeVolatile(b, p, C_CHOICELOCK); return U(); }
  if (!ignoringItem(b, p) && b.hasActiveMove && b.activeMove.id != c.st->move && b.activeMove.id != M_STRUGGLE) {
    b.logMoveLine = true; b.rnbLastUsedNext = b.activeMove.id; if (!b.rnbMLFound && b.activeMove.id == b.rnbMLWant && c.target == b.rnbMLUser) { b.rnbMLFound = true; b.rnbMLTgt = -1; } hkLog(b, LG_MOVE, p, b.activeMove.id); lxMove(b, p, b.activeMove.id, -1, EffRef()); lxAttr(b, LA_STILL);
    b.trace1("-fail " + monName(b, p)); lxFail(b, p, LF2_PLAIN); return Relay::f(); }
  return U(); }
static Relay choiceLockDisableMove(Battle& b, HCtx& c) { const int p = c.target; Mon& m = b.M(p); bool has = false; for (int k = 0; k < m.nmoves; k++) has |= m.moves[k].id == c.st->move;
  if (!isChoiceItem(m.item) || !has) { removeVolatile(b, p, C_CHOICELOCK); return U(); }
  if (ignoringItem(b, p)) return U();
  for (int k = 0; k < m.nmoves; k++) if (m.moves[k].id != c.st->move) m.moves[k].disabled = true;
  return U(); }
static Relay stormDrainTryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.type != T_WATER) return U();
  Boosts bo; bo.add(SPA, 1); if (!battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false).truthy()) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_STORMDRAIN}); }
  return Relay::nul(); }
static Relay airBalloonDamagingHit(Battle& b, HCtx& c) { const int t = c.target; Mon& m = b.M(t);
  b.trace1("-enditem " + monName(b, t) + " Air Balloon"); hkLog(b, LG_ENDITEM, t, I_AIRBALLOON);
  m.item = I_NONE; m.itemState = EffState(); runEvent(b, E_AfterUseItem, t, -1, EffRef(), Relay::obj(I_AIRBALLOON)); return U(); }
static Relay crashMoveFail(Battle& b, HCtx& c) { const int s = c.source; if (s < 0) return U();
  battleDamage(b, b.M(s).baseMaxhp / 2.0, s, s, {EK_COND, (uint16_t)(VMOVE | (b.hasActiveMove ? b.activeMove.id : M_HIGHJUMPKICK))}); return U(); }
// ---- batch 14: Throat Chop (its secondary's onHit: moves.cpp runMoveEffects; ROM_EOT 38), Punk Rock (rnbmod: x2 Def / SpD against sound
// in place of the damage halving), Overcoat, Strength Sap (rnbmod: Hyper Cutter fails it, other blocks still heal)
static Relay throatChopDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < p.nmoves; k++) if (DEX.moves[p.moves[k].id].flags & F_SOUND) p.moves[k].disabled = true; return U(); }
static Relay throatChopCant(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || !(b.activeMove.flags & F_SOUND)) return U();
  b.logCant++; b.trace1("cant " + monName(b, c.target) + " Throat Chop"); lxCant(b, c.target, LC_THROATCHOP); return Relay::f(); }
static Relay punkRockBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_SOUND)) b.chainModify(5324, 4096); return U(); }   // (rnbmod: 5325 -> 5324 in BasePower chains)
static Relay punkRockDef(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.flags & F_SOUND)) b.chainModifyF(2); return U(); }
static Relay overcoatImmunity(Battle& b, HCtx& c) { (void)b; return c.typeArg && (!strcmp(c.typeArg, "sandstorm") || !strcmp(c.typeArg, "hail") || !strcmp(c.typeArg, "powder")) ? Relay::f() : U(); }
static Relay overcoatTryHit(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || !(b.activeMove.flags & F_POWDER) || c.target == c.source || statusTypeImmune(b, c.target, "powder")) return U();
  b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_OVERCOAT}); return Relay::nul(); }
static Relay strengthSapHit(Battle& b, HCtx& c) { const int t = c.target, s = c.source; Mon& p = b.M(t);
  if (p.boosts[ATK] == -6) return Relay::f();
  static const double BT[7] = {1, 1.5, 2, 2.5, 3, 3.5, 4};
  const int bo0 = std::max(-6, std::min(6, (int)p.boosts[ATK])); int atk = p.stats[ATK];
  atk = bo0 >= 0 ? (int)std::floor(atk * BT[bo0]) : (int)std::floor(atk / BT[-bo0]);   // getStat('atk', false, true)
  const int before = p.boosts[ATK];
  Boosts bo; bo.add(ATK, -1); const bool success = battleBoost(b, bo, t, s, EffRef(), false, true, true, true, false).truthy();
  if (!success && p.boosts[ATK] == before && hasAbility(b, t, A_HYPERCUTTER) && !(s >= 0 && (hasAbility(b, s, A_MOLDBREAKER) || hasAbility(b, s, A_TERAVOLT) || hasAbility(b, s, A_TURBOBLAZE)))) return Relay::f();
  const Relay h = battleHeal(b, atk, s, t, EffRef(), true, true, false);
  return Relay::b(h.truthy() || success); }
static Relay kingsRockModifyMove(Battle& b, HCtx& c) {   // a 10% flinch beside the move's own effects, unless it already can flinch
  (void)c; if (!b.hasActiveMove) return U(); ActiveMove& m = b.activeMove; const MoveData& d = DEX.moves[m.id]; if (m.category == STATUS) return U();
  if (d.hasSecondaries && !m.secondariesDeleted) for (auto& s : d.secondaries) if (s.volatileStatus == C_FLINCH) return U();
  m.krFlinch = 10; return U(); }
static Relay contraryChangeBoost(Battle& b, HCtx& c) { (void)b; Boosts* bo = (Boosts*)c.relay.p; if (bo) for (int i = 0; i < bo->n; i++) bo->val[i] = (int8_t)-bo->val[i]; return U(); }
// Adaptability: STAB 2 (2.25 on a STAB of 2: none here) when the user has the move's type (forceSTAB: none)
static Relay adaptabilityModifySTAB(Battle& b, HCtx& c) { if (!b.hasActiveMove || !hasType(b, c.target, b.activeMove.type)) return U(); return Relay::num(c.relay.k == Relay::NUM && c.relay.n == 2 ? 2.25 : 2); }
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
    if (!h.truthy()) { b.logImmune++; lxImmune(b, target, {EK_ABILITY, (uint16_t)b.M(target).ability}); }   // (Water Absorb / Dry Skin)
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
// Hyper Cutter (abilities.js): another mon's Attack drop is removed ('-fail|X|unboost|Attack|...' unless the effect has secondaries). Its
// breakable flag needs Mold Breaker (refused); rnbmod S224 (Strength Sap) needs Strength Sap (refused); Intimidate's prevented list: intimidateStart
static Relay hyperCutterTryBoost(Battle& b, HCtx& c) {
  if (c.source >= 0 && c.target == c.source) return U();
  Boosts* bo = (Boosts*)c.relay.p;
  if (bo && bo->get(ATK) < 0) { bo->del(ATK); if (!effSecondaries(b, c.srcEff)) lxFail(b, c.target, LF2_UNBOOST_ATK, A_HYPERCUTTER); }
  return U(); }
// White Herb (items.js): onStart (also onAnySwitchIn / onAnyAfterMega / onAnyAfterMove / onResidual) -> useItem once a stage is negative; onUse
// sets those stages to 0 (effectState.boosts: b.whBoosts). rnbmod: after the holder's own Shell Smash only Def is restored (docs/bug_list.md:137)
static Relay whiteHerbStart(Battle& b, HCtx& c) {
  const int h = c.holder >= 0 ? c.holder : c.target; if (h < 0) return U(); const Mon& p = b.M(h);
  Boosts w; for (int k = 0; k < 7; k++) if (p.boosts[k] < 0) w.add(k, 0);
  if (w.n) { const Boosts sv = b.whBoosts; b.whBoosts = w; useItem(b, h); b.whBoosts = sv; }
  return U(); }
static Relay whiteHerbAnyAfterMove(Battle& b, HCtx& c) {
  const int h = c.holder;
  if (b.hasActiveMove && c.srcEff.k == EK_MOVE && c.srcEff.id == M_SHELLSMASH && c.target == h) {
    if (b.M(h).boosts[DEF] < 0) { const Boosts sv = b.whBoosts; Boosts w; w.add(DEF, 0); b.whBoosts = w; useItem(b, h); b.whBoosts = sv; }
    return U(); }
  return whiteHerbStart(b, c); }
static Relay whiteHerbUse(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int i = 0; i < b.whBoosts.n; i++) p.boosts[b.whBoosts.stat[i]] = 0; b.trace1("-clearnegativeboost " + monName(b, c.target) + " [silent]"); return U(); }
void whiteHerbCheck(Battle& b, int r) {   // rnbmod's singleEvent('Start', herb) after a drop (Intimidate S85, the multi-stat split S84, spread S240)
  Mon& m = b.M(r); if (m.item != I_WHITEHERB || ignoringItem(b, r)) return; bool neg = false; for (int k = 0; k < 7; k++) neg |= m.boosts[k] < 0;
  if (neg) singleEvent(b, E_Start, {EK_ITEM, I_WHITEHERB}, &m.itemState, r, -1, EffRef(), Relay::undef()); }
static Relay keenEyeModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) b.activeMove.ignoreEvasion = true; return U(); }
// Sturdy: an OHKO move fails on it ('-immune|X|[from] ability: Sturdy'); a move's hit from full HP leaves it at 1 ('-ability' line, unread)
static Relay sturdyTryHit(Battle& b, HCtx& c) {
  if (b.hasActiveMove && DEX.moves[b.activeMove.id].ohko) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_STURDY}); return Relay::nul(); }
  return U(); }
static bool effIsMoveLike(EffRef e);
static Relay sturdyDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c);
  if (t.hp == t.maxhp && c.relay.k == Relay::NUM && c.relay.n >= t.hp && effIsMoveLike(c.srcEff)) { hkLogX(b, LX_ABILITY, hkRef(b, c.target), A_STURDY); return Relay::num(t.hp - 1); }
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
  if (b.hasActiveMove && (b.activeMove.disg >> b.bid(c.target) & 1)) return U();   // S289
  int target = c.target, source = c.source;
  if (source >= 0 && (b.M(source).hp <= 0 || b.M(source).fainted)) return U();   // rnbmod R6 S254
  if (!b.hasActiveMove) return U();
  if (source >= 0 && source != target && b.M(target).hp && b.activeMove.category != STATUS && !(b.activeMove.flags & F_FUTUREMOVE)) {
    if (!canSwitch(b, target / 6) || b.M(target).forceSwitchFlag || b.M(target).beingCalledBack) return U();
    { int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) if (b.M(act[i]).switchFlag == 1) return U(); }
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
  if (b.hasActiveMove && (b.activeMove.rnbWS >= 0 || b.activeMove.rnbWSNoLO)) return U();   // S132, S193
  int user = c.target, target = c.source;   // runEvent('AfterMoveSecondarySelf', pokemon, target, move): onAfterMoveSecondarySelf(source, target, move)
  if (b.rnbPursuitIntercept || !b.hasActiveMove) return U();
  const ActiveMove& m = b.activeMove;
  switch (m.id) { case M_SUPERFANG: case M_NATURESMADNESS: case M_RUINATION: case M_GUILLOTINE: case M_HORNDRILL: case M_FISSURE: case M_SHEERCOLD: return U(); default: break; }
  if (!m.totalDamage && m.iceFace) return U();   // S184
  if (!m.totalDamage && !m.rnbHitsAny && !m.disg) return U();   // (a Substitute took it: __rnbHits has the damage, totalDamage does not)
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
static Relay bugBiteHit(Battle& b, HCtx& c) {   // Pluck too
  const EffRef eff = effMove(b.hasActiveMove && b.activeMove.id == M_PLUCK ? M_PLUCK : M_BUGBITE);
  int target = c.target, source = c.source; ItemId it = b.M(target).item;
  if (b.M(source).hp && it && DEX.items[it].isBerry) {
    ItemId taken = takeItem(b, target, source);
    if (taken) {
      lxEndItem(b, target, it, LE_STEALEAT, source);
      Relay e = singleEvent(b, E_Eat, {EK_ITEM, it}, &b.M(target).itemState, source, source, eff, U());
      if (e.truthy()) runEvent(b, E_EatItem, source, source, eff, Relay::obj(it));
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
  if (hasVol(b, target, C_MUSTRECHARGE)) return b.M(target).lastMove && DEX.moves[b.M(target).lastMove].category != STATUS ? U() : Relay::f();   // R7 S264: a recharging mon still holds its last move
  const Action& a = b.queue[qi];
  if (DEX.moves[a.move].category == STATUS && a.move != M_MEFIRST) return Relay::f();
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
// volatiles go with them: Focus Energy, Laser Focus; Dragon Cheer and G-Max Chi Strike are refused (if one is there, back to JS)
static Relay psychUpHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source; if (source < 0) return U();
  for (int r : {source, target}) for (MoveId m : {M_DRAGONCHEER}) if (hasVol(b, r, (Vid)(VMOVE | m))) { b.errors++; b.unsupported = "Psych Up with a crit-stage volatile"; return U(); }
  Mon& t = b.M(target); Mon& u = b.M(source); for (int k = 0; k < 7; k++) u.boosts[k] = t.boosts[k];
  const Vid fe = (Vid)(VMOVE | M_FOCUSENERGY), lf = (Vid)(VMOVE | M_LASERFOCUS); removeVolatile(b, source, fe); removeVolatile(b, source, lf);
  if (hasVol(b, target, fe)) addVolatile(b, source, fe); if (hasVol(b, target, lf)) addVolatile(b, source, lf);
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
void breakScreens(Battle& b, int s);
static Relay brickBreakTryHit(Battle& b, HCtx& c) { breakScreens(b, c.target / 6); return U(); }
static Relay grassKnotTryHit(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }    // Dynamax only
// Knock Off (rnbmod: onAfterHit deleted; the item goes in the spreadMoveHit wrapper, moves.cpp rnbKnock): 1.5x if the target's item can be taken
static Relay knockOffBasePower(Battle& b, HCtx& c) {
  int target = c.source; Mon& t = b.M(target); ItemId it = t.item;
  Relay tk = singleEvent(b, E_TakeItem, {EK_ITEM, it}, &t.itemState, target, target, effMove(M_KNOCKOFF), Relay::obj(it));
  if (!tk.truthy()) return U();
  if (it) b.chainModifyF(1.5);
  return U(); }
void rnbKnock(Battle& b, int target, int source);   // moves.cpp
static Relay knockOffAfterSubDamage(Battle& b, HCtx& c) { rnbKnock(b, c.target, c.source); return U(); }   // through a Substitute
// Thousand Arrows: a Flying target that is immune to Ground takes neutral damage from its Flying type
static Relay thousandArrowsEffectiveness(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || b.activeMove.type != T_GROUND || c.target < 0) return U();
  if (!runImmunityType(b, c.target, T_GROUND, false)) { if (hasType(b, c.target, T_FLYING)) return Relay::num(0); }
  return U(); }
// Smack Down's volatile (Thousand Arrows adds it): grounds a Flying / Levitate mon; Fly / Bounce / Magnet Rise / Telekinesis are not in the supported set
static Relay smackDownStart(Battle& b, HCtx& c) {
  int p = c.target; bool applies = false;
  if (hasType(b, p, T_FLYING) || hasAbility(b, p, A_LEVITATE) || hasAbility(b, p, A_EELEVATE)) applies = true;
  if (hasItem(b, p, I_IRONBALL) || hasVol(b, p, (Vid)(VMOVE | M_INGRAIN)) || hasPseudo(b, M_GRAVITY)) applies = false;
  if (removeVolatile(b, p, (Vid)(VMOVE | M_FLY)) || removeVolatile(b, p, (Vid)(VMOVE | M_BOUNCE))) { applies = true; cancelMove(b, p); removeVolatile(b, p, C_TWOTURNMOVE); }
  if (hasVol(b, p, (Vid)(VMOVE | M_MAGNETRISE))) { applies = true; deleteVol(b, p, (Vid)(VMOVE | M_MAGNETRISE)); }
  if (hasVol(b, p, (Vid)(VMOVE | M_TELEKINESIS))) { applies = true; deleteVol(b, p, (Vid)(VMOVE | M_TELEKINESIS)); }
  if (!applies) return Relay::f();
  b.trace1("-start " + monName(b, p) + " Smack Down"); hkLogX(b, LX_START2, hkRef(b, p), hkEff(effCond((Vid)(VMOVE | M_SMACKDOWN))), 0, -1);
  return U(); }
static Relay smackDownRestart(Battle& b, HCtx& c) {
  int p = c.target;
  if (removeVolatile(b, p, (Vid)(VMOVE | M_FLY)) || removeVolatile(b, p, (Vid)(VMOVE | M_BOUNCE))) { cancelMove(b, p); removeVolatile(b, p, C_TWOTURNMOVE);
    hkLogX(b, LX_START2, hkRef(b, p), hkEff(effCond((Vid)(VMOVE | M_SMACKDOWN))), 0, -1); }
  return U(); }
// Morning Sun, Synthesis, Moonlight: heal(...) -> rnbmod's heal wrapper sets the amount (1/2, sun 2/3, other weather 1/4); at full HP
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
  if (old < 0) return old == -2 ? Relay::nul() : Relay::f();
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
  b.logProtect++; b.trace1("-activate " + monName(b, c.target) + " move: Protect"); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_PROTECT);
  if (c.source >= 0) { EffState* lm = getVol(b, c.source, C_LOCKEDMOVE); if (lm && lm->duration == 2) deleteVol(b, c.source, C_LOCKEDMOVE); }
  return Relay::notFail(); }
// Spiky Shield's volatile: Protect's onTryHit, and a contact move takes 1/8 of the attacker's max HP (this.damage(source.baseMaxhp / 8, source, target): the condition is the effect)
static Relay spikyShieldTryHit(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || !(b.activeMove.flags & F_PROTECT)) return U();
  b.logProtect++; b.trace1("-activate " + monName(b, c.target) + " move: Protect"); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_PROTECT);
  if (c.source >= 0) { EffState* lm = getVol(b, c.source, C_LOCKEDMOVE); if (lm && lm->duration == 2) deleteVol(b, c.source, C_LOCKEDMOVE); }
  if (c.source >= 0 && checkMoveMakesContact(b, b.activeMove.flags, c.source, c.target)) battleDamage(b, b.M(c.source).baseMaxhp / 8.0, c.source, c.target, EffRef(), false, true, true, false);
  return Relay::notFail(); }
// the endure volatile's onDamage (priority -10): a move's (or confusion's) damage that would KO leaves 1 HP ('-activate|X|move: Endure')
static Relay endureDamage(Battle& b, HCtx& c) {
  Mon& t = T(b, c);
  if (effIsMoveLike(c.srcEff) && c.relay.k == Relay::NUM && c.relay.n >= t.hp) { b.trace1("-activate " + monName(b, c.target) + " move: Endure"); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_ENDURE); return Relay::num(t.hp - 1); }
  return U(); }


// ---- batch 3 (2026-12-17): Aftermath, Heavy / Light Metal, Float Stone, Water Bubble (R&B), Cheek Pouch, Venoshock, Freeze-Dry, Psychic Fangs,
// Iron Ball (R&B effectiveness), Shed Shell
static Relay aftermathDamagingHit(Battle& b, HCtx& c) {
  int target = c.target, source = c.source;
  if (!T(b, c).hp && checkMoveMakesContact(b, b.hasActiveMove ? b.activeMove.flags : 0, source, target)) battleDamage(b, b.M(source).baseMaxhp / 4.0, source, target, EffRef(), false, true, true, false);
  return U(); }
static Relay heavyMetalWeight(Battle& b, HCtx& c) { (void)b; return Relay::num(c.relay.n * 2); }
static Relay halfWeight(Battle& b, HCtx& c) { (void)b; return Relay::num(std::trunc(c.relay.n / 2)); }   // Light Metal / Float Stone: this.trunc(w / 2)
static Relay waterBubbleBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_WATER) b.chainModifyF(2); return U(); }   // rnbmod: BP x2 (priority 21)
static Relay waterBubbleSourceBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_FIRE) b.chainModifyF(0.5); return U(); }   // rnbmod: Fire BP x0.5 (priority 18)
static Relay waterBubbleSetStatus(Battle& b, HCtx& c) { return blockStatus(b, c, C_BRN, A_WATERBUBBLE); }
static Relay cheekPouchEatItem(Battle& b, HCtx& c) { battleHeal(b, T(b, c).baseMaxhp / 3.0, -1, -1, EffRef(), false, false, false); return U(); }
static Relay venoshockBasePower(Battle& b, HCtx& c) { if (c.source >= 0) { const CondId s = b.M(c.source).status; if (s == C_PSN || s == C_TOX) b.chainModifyF(2); } return U(); }
static Relay freezeDryEffectiveness(Battle& b, HCtx& c) { (void)b; if (c.typeArg && !strcmp(c.typeArg, "Water")) return Relay::num(1); return U(); }
static Relay ironBallEffectiveness(Battle& b, HCtx& c) {   // rnbmod (ROM-DIFF I013): only the Flying type's Ground immunity goes (0), the other type counts
  if (c.target < 0 || hasVol(b, c.target, (Vid)(VMOVE | M_INGRAIN)) || hasVol(b, c.target, (Vid)(VMOVE | M_SMACKDOWN)) || hasPseudo(b, M_GRAVITY)) return U();
  if (b.hasActiveMove && b.activeMove.type == T_GROUND && c.typeArg && !strcmp(c.typeArg, "Flying")) return Relay::num(0);
  return U(); }
static Relay shedShellTrap(Battle& b, HCtx& c) { T(b, c).trapped = 0; return U(); }
static Relay shedShellMaybeTrap(Battle& b, HCtx& c) { T(b, c).maybeTrapped = 0; return U(); }

// ---- batch 5: Berserk (R&B), Focus Band, Dry Skin (R&B end-of-turn), Hydration
static Relay berserkAMS(Battle& b, HCtx& c) {   // rnbmod S105: HP at the move's start >= floor(maxhp / 2) and right after the hit below it (no healing-berry delay)
  const int target = c.target, source = c.source; Mon& t = b.M(target);
  if (source < 0 || source == target || !t.hp || !b.hasActiveMove || !b.activeMove.totalDamage) return U();
  const int cut = t.maxhp / 2; if (t.rnbHpBefore < 0 || t.rnbHpAfterHit < 0) return U();
  if (t.rnbHpBefore >= cut && t.rnbHpAfterHit < cut && !(b.activeMove.hasSheerForce && hasAbility(b, source, A_SHEERFORCE))) { Boosts bo; bo.add(SPA, 1); battleBoost(b, bo, target, target, EffRef(), false, false, true, true, false); }
  return U(); }
static Relay focusBandDamage(Battle& b, HCtx& c) {   // 10% (rolled on every damage) to hold on at 1 HP against a move
  if (b.hooks && !(c.relay.k == Relay::NUM && c.relay.n >= T(b, c).hp && effIsMoveLike(c.srcEff))) return U();   // the checker: only for a hit that would kill (rnbmod __rnbLateBand)
  if (b.hooks) hkStop(b, SW_DICE);   // the die depends on the HP and the roll: no bounds for this path (prove.js randomChance)
  if (b.randomChance(1, 10) && c.relay.k == Relay::NUM && c.relay.n >= T(b, c).hp && effIsMoveLike(c.srcEff)) {   // (confusion: effectType Move)
    b.trace1("-activate " + monName(b, c.target) + " item: Focus Band"); hkLogX(b, LX_ACTIVATE, hkRef(b, c.target), LV_FOCUSBAND); return Relay::num(T(b, c).hp - 1); }
  return U(); }
static Relay drySkinSourceBasePower(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_FIRE) b.chainModifyF(1.25); return U(); }
static Relay drySkinResidual(Battle& b, HCtx& c) {   // rnbmod S190: onWeather as an end-of-turn ability (Cloud Nine: not in the supported set)
  if (!T(b, c).hp) return U();
  const CondId w = effWeather(b, c.target);
  if (rainy(w)) battleHeal(b, T(b, c).baseMaxhp / 8.0, c.target, c.target, EffRef(), true, true, false, false);
  else if (sunnyW(w)) battleDamage(b, T(b, c).baseMaxhp / 8.0, c.target, c.target, EffRef(), false, true, true, false);
  return U(); }
static Relay hydrationResidual(Battle& b, HCtx& c) { if (T(b, c).status && rainy(effWeather(b, c.target))) { b.trace1("-activate " + monName(b, c.target) + " ability: Hydration"); cureStatus(b, c.target); } return U(); }

// Curse: a non-Ghost user boosts itself (moves.cpp: ActiveMove.curseSelf); a Ghost user curses the target for half its own max HP
static Relay curseTryHit(Battle& b, HCtx& c) {
  if (!hasType(b, c.source, T_GHOST)) { b.activeMove.curseSelf = true; return U(); }
  if (!b.activeMove.curseSelf && hasVol(b, c.target, (Vid)(VMOVE | M_CURSE))) return Relay::f();
  return U(); }
static Relay curseHit(Battle& b, HCtx& c) { directDamage(b, b.M(c.source).maxhp / 2.0, c.source, c.source, effMove(M_CURSE)); return U(); }
static Relay curseResidual(Battle& b, HCtx& c) { battleDamage(b, T(b, c).baseMaxhp / 4.0, -1, -1, EffRef(), false, false, false, false); return U(); }

static Relay pranksterModifyPriority(Battle& b, HCtx& c) {   // a status move: +1 priority, and the move is pranksterBoosted (flow.cpp getActionSpeedA)
  if (c.srcEff.k == EK_MOVE && DEX.moves[c.srcEff.id].category == STATUS && c.relay.k == Relay::NUM) { b.rnbPrankSet = true; return Relay::num(c.relay.n + 1); }
  return U(); }

// Me First: the target's queued move (not a status move / failmefirst / while it must recharge), used at 1.5x BP; R&B S298: in doubles the
// called move goes at a random foe (Cmd_trymefirst's GetMoveTarget), not Me First's target
static Relay meFirstTryHit(Battle& b, HCtx& c) {
  const int qi = willMove(b, c.target); if (qi < 0) return Relay::f();
  const MoveId m = b.queue[qi].move; const MoveData& d = DEX.moves[m];
  if (hasVol(b, c.target, C_MUSTRECHARGE)) return Relay::f();
  if (d.category == STATUS || (d.flags & F_FAILMEFIRST)) return Relay::f();
  addVolatile(b, c.source, (Vid)(VMOVE | M_MEFIRST));   // pokemon.addVolatile('mefirst')
  int t = c.target;
  if (b.dbl() && (d.target == TG_NORMAL || d.target == TG_ANY || d.target == TG_ADJFOE)) { const int r = getRandomTarget(b, c.source, d.target); if (r >= 0) t = r; }
  useMoveNested(b, m, c.source, t, EffRef());
  return Relay::nul(); }
static Relay meFirstBasePower(Battle& b, HCtx& c) { (void)c; b.chainModifyF(1.5); return U(); }

// callbacks implemented inline (moves.cpp / flow.cpp / mons.cpp), by (effect key, callback)
static const char* INLINE[] = {"m:wakeupslap|basePowerCallback", "m:lowkick|basePowerCallback", "m:pursuit|basePowerCallback", "m:pursuit|beforeTurnCallback",
  "m:bide|beforeMoveCallback", "c:partiallytrapped|durationCallback", "m:hiddenpower|onModifyType", "m:pursuit|onModifyMove", "mc:roost|onType", "m:rollout|basePowerCallback",
  "m:grassknot|basePowerCallback", "m:storedpower|basePowerCallback", "m:stompingtantrum|basePowerCallback", "m:eruption|basePowerCallback",
  "m:waterspout|basePowerCallback", "m:superfang|damageCallback", "m:endeavor|damageCallback", "m:flail|basePowerCallback", "m:reversal|basePowerCallback", "m:counter|damageCallback", "m:counter|beforeTurnCallback", "m:mirrorcoat|damageCallback", "m:mirrorcoat|beforeTurnCallback", "m:payback|basePowerCallback",
  "m:explosion|onTryMove", "m:mistyexplosion|onTryMove", "m:selfdestruct|onTryMove", "m:acrobatics|basePowerCallback", "m:hex|basePowerCallback",
  "c:raindance|durationCallback", "c:sunnyday|durationCallback", "c:sandstorm|durationCallback", "c:hail|durationCallback",
  "m:heavyslam|basePowerCallback", "m:curse|onModifyMove", "m:assurance|basePowerCallback", "m:boltbeak|basePowerCallback", "m:fishiousrend|basePowerCallback", "m:triplekick|basePowerCallback", "m:tripleaxel|basePowerCallback", "m:shellsidearm|onModifyMove", "m:heatcrash|basePowerCallback",
  "mc:reflect|durationCallback", "mc:lightscreen|durationCallback", "mc:auroraveil|durationCallback", "mc:tailwind|durationCallback"};
static std::vector<std::string>& inlineMore() { static std::vector<std::string> v; return v; }
void regInline(EffKind k, uint16_t id, const char* cbName) { inlineMore().push_back(effKey({k, id}) + "|" + cbName); }
bool inlineCallbackImplemented(EffRef e, const std::string& cb) { std::string k = effKey(e) + "|" + cb; for (auto* s : INLINE) if (k == s) return true; for (auto& s : inlineMore()) if (k == s) return true; return inlineAbil2(e, cb); }

// ---------------------------------------------------------------- weather and side conditions
// The four plain weathers (rain, sun, sand, hail: from the location, a move or an ability) run here. Their readers: speed abilities (mons.cpp
// getStatSpe), Thunder / Hurricane / Blizzard / Weather Ball (moves.cpp useMove), Synthesis & co (mons.cpp battleHeal), the sand / hail tick
// (below), Rain Dish. Any other reader (Solar Beam, Growth, Forecast, Dry Skin, Utility Umbrella, Sand Veil...) is refused by the capability rule.
static Relay fieldResidualWeather(Battle& b, HCtx& c) { (void)c; hkLogX(b, LX_WEATHER, b.weather, LW_UPKEEP); eachEvent(b, E_Weather); return U(); }
static Relay weatherTick(Battle& b, HCtx& c) { battleDamage(b, T(b, c).baseMaxhp / 16.0, -1, -1, EffRef(), false, false, false, false);
  if (b.rnbDeferFaint && !T(b, c).hp) { const Side& sd = b.side[c.target / 6]; bool out = true; for (int i = 0; i < sd.n; i++) out &= !sd.team[i].hp; if (out) faintMessages(b); }   // RNB_WEATHER_WIPE: a team wiped by the weather faints at once
  return U(); }
static bool weatherOf(Battle& b, HCtx& c) { return effWeather(b, c.target) == b.weather; }   // (rnbmod: the attacker's Utility Umbrella)
static Relay rainModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && weatherOf(b, c)) { if (b.activeMove.type == T_WATER) b.chainModifyF(1.5); else if (b.activeMove.type == T_FIRE) b.chainModifyF(0.5); } return U(); }
static Relay sunModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && weatherOf(b, c)) { if (b.activeMove.type == T_FIRE) b.chainModifyF(1.5); else if (b.activeMove.type == T_WATER) b.chainModifyF(0.5); } return U(); }
static Relay sandModifySpD(Battle& b, HCtx& c) { if (hasType(b, c.target, T_ROCK)) return Relay::num(b.modifyF((int)c.relay.n, 1.5)); return U(); }
static Relay sunImmunity(Battle& b, HCtx& c) { return c.typeArg && !strcmp(c.typeArg, "frz") && sunnyW(effWeather(b, c.target)) ? Relay::f() : U(); }
static Relay strongTryMove(Battle& b, HCtx& c) {   // Primordial Sea, Desolate Land: Fire / Water moves fizzle
  if (!b.hasActiveMove || b.activeMove.category == STATUS || b.activeMove.type != (b.weather == C_PRIMORDIALSEA ? T_FIRE : T_WATER)) return U();
  lxFail(b, c.target, LF2_PLAIN); lxAttr(b, LA_STILL); return Relay::nul(); }
static Relay sandImmune(Battle& b, HCtx& c) { (void)b; return c.typeArg && !strcmp(c.typeArg, "sandstorm") ? Relay::f() : U(); }
static Relay sandHailImmune(Battle& b, HCtx& c) { (void)b; return c.typeArg && (!strcmp(c.typeArg, "sandstorm") || !strcmp(c.typeArg, "hail")) ? Relay::f() : U(); }
static Relay rainDishResidual(Battle& b, HCtx& c) { if (rainy(effWeather(b, c.target)) && T(b, c).hp) battleHeal(b, T(b, c).baseMaxhp / 16.0, c.target, c.target, EffRef(), true, true, false, false); return U(); }
static Relay setsWeather(Battle& b, HCtx& c) {
  const AbilityId a = T(b, c).ability; const CondId w = a == A_DRIZZLE ? C_RAINDANCE : a == A_DROUGHT ? C_SUNNYDAY : a == A_SANDSTREAM ? C_SANDSTORM : C_HAIL;
  if ((a == A_DRIZZLE && T(b, c).species == S_KYOGRE && T(b, c).item == I_BLUEORB) || (a == A_DROUGHT && T(b, c).species == S_GROUDON && T(b, c).item == I_REDORB)) return U();
  setWeather(b, w, c.target, {EK_ABILITY, a}); return U(); }
static void hazardDamage(Battle& b, int r, double d) {   // (S221: the mon an Eject Button brought in: the last battler, the foe's active mon, is hit)
  int t = r; if (b.M(r).rnbEjectIn) { t = b.activeRef(1, b.nAct - 1); if (t < 0 || b.M(t).fainted || b.M(t).hp <= 0) return; }
  battleDamage(b, d, t, -1, EffRef(), false, true, false, false); }
static Relay stickyWebSwitchIn(Battle& b, HCtx& c) {
  const int p = c.holder; if (isGrounded(b, p) <= 0 || hasItem(b, p, I_HEAVYDUTYBOOTS)) return U();
  Boosts bo; bo.n = 1; bo.stat[0] = SPE; bo.val[0] = -1; battleBoost(b, bo, p, c.st->source, effMove(M_STICKYWEB), false, false, true, c.st->source >= 0, true); return U(); }
static Relay stealthRockSwitchIn(Battle& b, HCtx& c) {
  const int p = c.holder; if (hasItem(b, p, I_HEAVYDUTYBOOTS)) return U();
  const int tm = std::max(-6, std::min(6, runEffectiveness(b, p, makeActiveMove(M_STEALTHROCK)))); hazardDamage(b, p, b.M(p).maxhp * std::pow(2.0, tm) / 8); return U(); }
static Relay spikesSwitchIn(Battle& b, HCtx& c) {
  const int p = c.holder; if (isGrounded(b, p) <= 0 || hasItem(b, p, I_HEAVYDUTYBOOTS)) return U();
  static const int A[4] = {0, 3, 4, 6}; hazardDamage(b, p, A[std::min<int>(3, c.st->layers)] * b.M(p).maxhp / 24.0); return U(); }
static Relay toxicSpikesSwitchIn(Battle& b, HCtx& c) {
  const int p = c.holder; if (isGrounded(b, p) <= 0) return U();
  if (hasType(b, p, T_POISON)) { if (removeSideCondition(b, p / 6, (Vid)(VMOVE | M_TOXICSPIKES))) hkLogX(b, LX_SIDEEND, p / 6, M_TOXICSPIKES, 0, hkRef(b, p)); return U(); }
  if (hasType(b, p, T_STEEL) || hasItem(b, p, I_HEAVYDUTYBOOTS)) return U();
  trySetStatus(b, p, c.st->layers >= 2 ? C_TOX : C_PSN, b.activeRef(1 - p / 6), EffRef()); return U(); }
static Relay screenModifyDamage(Battle& b, HCtx& c) {   // Reflect / Light Screen / Aurora Veil onAnyModifyDamage(damage, source, target, move)
  const int src = c.target, tgt = c.source; if (!b.hasActiveMove || tgt < 0 || tgt == src || c.side != tgt / 6) return U();
  const bool phys = b.activeMove.category == PHYSICAL; const MoveId mv = (MoveId)(b.effect.id & ~VMOVE);   // getCategory(move): the active move's (Shell Side Arm)
  if (mv == M_REFLECT ? !phys : mv == M_LIGHTSCREEN ? b.activeMove.category != SPECIAL : hasSideCond(b, c.side, (Vid)(VMOVE | (phys ? M_REFLECT : M_LIGHTSCREEN)))) return U();
  if (!b.activeMove.crit[tgt] && !b.activeMove.infiltrates) { if (b.dbl()) b.chainModify(2703, 4096); else b.chainModifyF(0.5); }   // (doubles: the ROM's 0xa8f)
  return U(); }
void breakScreens(Battle& b, int s) { for (MoveId m : {M_REFLECT, M_LIGHTSCREEN, M_AURORAVEIL}) removeSideCondition(b, s, (Vid)(VMOVE | m)); }
static Relay itemTypeBasePower(Battle& b, HCtx& c) {   // the type items: x4915/4096
  (void)c; if (!b.hasActiveMove) return U(); int t = 0;
  switch (b.effect.id) { case I_HARDSTONE: t = T_ROCK; break; case I_SILKSCARF: t = T_NORMAL; break; case I_BLACKBELT: t = T_FIGHTING; break; case I_MAGNET: t = T_ELECTRIC; break;
    case I_SILVERPOWDER: t = T_BUG; break; case I_POISONBARB: t = T_POISON; break; case I_SHARPBEAK: t = T_FLYING; break; case I_SPELLTAG: t = T_GHOST; break; case I_TWISTEDSPOON: t = T_PSYCHIC; break;
    case I_BLACKGLASSES: t = T_DARK; break; case I_DRAGONFANG: t = T_DRAGON; break; case I_METALCOAT: t = T_STEEL; break; default: break; }
  if (t && b.activeMove.type == t) b.chainModify(4915, 4096); return U(); }
static Relay resistBerryModifyDamage(Battle& b, HCtx& c) {   // the resist berries, as Rindo's
  const int h = c.source; const ItemId it = b.M(h).item; int t = 0;
  switch (b.effect.id) { case I_SHUCABERRY: t = T_GROUND; break; case I_CHOPLEBERRY: t = T_FIGHTING; break; case I_OCCABERRY: t = T_FIRE; break; case I_PASSHOBERRY: t = T_WATER; break; case I_WACANBERRY: t = T_ELECTRIC; break;
    case I_YACHEBERRY: t = T_ICE; break; case I_KEBIABERRY: t = T_POISON; break; case I_COBABERRY: t = T_FLYING; break; case I_PAYAPABERRY: t = T_PSYCHIC; break; case I_TANGABERRY: t = T_BUG; break;
    case I_CHARTIBERRY: t = T_ROCK; break; case I_KASIBBERRY: t = T_GHOST; break; case I_HABANBERRY: t = T_DRAGON; break; case I_COLBURBERRY: t = T_DARK; break; case I_BABIRIBERRY: t = T_STEEL; break; case I_ROSELIBERRY: t = T_FAIRY; break; default: break; }
  if (t && b.hasActiveMove && b.activeMove.type == t && b.activeMove.typeMod[h] > 0 && eatItem(b, h)) { lxEndItem(b, h, it, LE_WEAKEN, -1); b.chainModifyF(0.5); }
  return U(); }
static Relay doubleAtk(Battle& b, HCtx& c) { (void)c; b.chainModifyF(2); return U(); }
static Relay facadeBasePower(Battle& b, HCtx& c) { const CondId s = b.M(c.target).status; if (s && s != C_SLP) b.chainModifyF(2); return U(); }
static Relay sereneGraceModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) b.activeMove.chanceMul *= 2; return U(); }
static Relay pechaUpdate(Battle& b, HCtx& c) { const CondId s = T(b, c).status; if (s == C_PSN || s == C_TOX) eatItem(b, c.target); return U(); }
static Relay pechaEat(Battle& b, HCtx& c) { const CondId s = T(b, c).status; if (s == C_PSN || s == C_TOX) cureStatus(b, c.target); return U(); }
static Relay aspearUpdate(Battle& b, HCtx& c) { if (T(b, c).status == C_FRZ) eatItem(b, c.target); return U(); }
static Relay aspearEat(Battle& b, HCtx& c) { if (T(b, c).status == C_FRZ) cureStatus(b, c.target); return U(); }
static Relay lightningRodTryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.type != T_ELECTRIC) return U();
  Boosts bo; bo.add(SPA, 1); if (!battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false).truthy()) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_LIGHTNINGROD}); }
  return Relay::nul(); }
static Relay anyRedirect(Battle& b, HCtx& c, uint8_t type) {   // onAnyRedirectTarget (Lightning Rod, Storm Drain)
  if (!b.hasActiveMove || b.activeMove.type != type || (b.activeMove.flags & F_PLEDGECOMBO) || c.holder < 0 || c.source < 0 || c.holder / 6 == c.source / 6) return U();   // (ROM: never an ally's move)
  const Tgt t = b.activeMove.target == TG_RANDOMNORMAL || b.activeMove.target == TG_ADJFOE ? TG_NORMAL : b.activeMove.target;
  if (!validTargetLoc(b, getLocOf(b, c.source, c.holder), c.source, t)) return U();
  b.activeMove.smartOff = true; return Relay::obj(c.holder); }
static Relay lightningRodRedirect(Battle& b, HCtx& c) { return anyRedirect(b, c, T_ELECTRIC); }
// Counter / Mirror Coat (moves.js): beforeTurnCallback adds the volatile (flow.cpp); onStart: slot null, damage 0; onDamagingHit from a foe's
// physical / special move: slot = its slot, damage = 2x; onRedirectTarget (priority -1): the user's own move goes to that slot; onTry: fails
// without the volatile or a slot; damageCallback (moves.cpp getDamage): damage || 1. rnbmod S101: in doubles a Protect on the battler the
// move was aimed at (the player's: the foe's left slot; the AI's: no scripted target in the checker) stops it ('-activate|X|move: Protect', null)
static bool isCounterMove(MoveId m) { return m == M_COUNTER || m == M_MIRRORCOAT; }
static Relay counterCondStart(Battle& b, HCtx& c) { (void)b; c.st->ctrSlot = -1; c.st->totalDamage = 0; return U(); }
static Relay counterCondRedirect(Battle& b, HCtx& c) {
  const MoveId own = (MoveId)(c.st->id & ~VMOVE);
  if (!b.hasActiveMove || c.srcEff.k != EK_MOVE || c.srcEff.id != own) return U();
  if (c.target != c.holder || c.st->ctrSlot < 0) return U();
  const int s = c.st->ctrSlot & 1, p = c.st->ctrSlot >> 1; const int r = b.activeRef(s, p); return r >= 0 ? Relay::obj(r) : U(); }
static Relay counterCondDamagingHit(Battle& b, HCtx& c) {
  const MoveId own = (MoveId)(c.st->id & ~VMOVE); const Cat want = own == M_COUNTER ? PHYSICAL : SPECIAL;
  if (c.source < 0 || c.source / 6 == c.target / 6) return U();
  const Cat cat = b.hasActiveMove && c.srcEff.k == EK_MOVE && b.activeMove.id == c.srcEff.id ? b.activeMove.category : DEX.moves[c.srcEff.id].category;
  if (cat != want) return U();
  c.st->ctrSlot = (int8_t)b.bid(c.source); c.st->totalDamage = 2 * (int)c.relay.n; return U(); }
static Relay counterTry(Battle& b, HCtx& c) {
  const int src = c.target; const MoveId own = b.hasActiveMove ? b.activeMove.id : M_NONE;
  if (b.dbl() && src / 6 == 0) { const int aim = b.activeRef(1, 0);
    if (aim >= 0 && !b.M(aim).fainted && b.M(aim).hp) for (MoveId v : {M_PROTECT, M_DETECT, M_KINGSSHIELD, M_SPIKYSHIELD, M_BANEFULBUNKER, M_OBSTRUCT})
      if (hasVol(b, aim, (Vid)(VMOVE | v))) { b.logProtect++; b.trace1("-activate " + monName(b, aim) + " move: Protect"); hkLogX(b, LX_ACTIVATE, hkRef(b, aim), LV_PROTECT); return Relay::nul(); } }
  const EffState* st = getVol(b, src, (Vid)(VMOVE | own));
  if (!st || st->ctrSlot < 0) return Relay::f();
  return U(); }
// trapped (conditions.js): onTrapPokemon -> pokemon.tryTrap() (runStatusImmunity('trapped'), trapped = true); onStart: the '-activate' line.
// trapper: no callbacks. Spirit Shackle / Anchor Shot's secondary onHit (moves.cpp runMoveEffects), rnbmod S175 / the Protect rule (moves.cpp)
static Relay trappedTrap(Battle& b, HCtx& c) { if (runStatusImmunity(b, c.target, "trapped", false)) T(b, c).trapped = 1; return U(); }
static Relay followMeTry(Battle& b, HCtx& c) { (void)c; return b.dbl() ? Relay::t() : Relay::f(); }
static Relay followMeRedirect(Battle& b, HCtx& c) {   // onFoeRedirectTarget
  if (!b.hasActiveMove || c.holder < 0 || c.source < 0 || !validTargetLoc(b, getLocOf(b, c.source, c.holder), c.source, b.activeMove.target)) return U();
  b.activeMove.smartOff = true; return Relay::obj(c.holder); }
static Relay ragePowderRedirect(Battle& b, HCtx& c) { return c.source >= 0 && runStatusImmunity(b, c.source, "powder", false) ? followMeRedirect(b, c) : U(); }
// Flash Fire: the volatile is the ability's own condition (c:flashfire); a status Fire move (Will-O-Wisp) is blocked without the boost (rnbmod S123).
// (rnbmod S225's recoil of an absorbed recoil move needs a Fire one: Flare Blitz, refused.)
static Relay flashFireTryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.type != T_FIRE) return U();
  const bool st = b.activeMove.category == STATUS; if (!st) b.activeMove.accuracy = 0;
  if (st || !addVolatile(b, c.target, C_FLASHFIRE).truthy()) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_FLASHFIRE}); }
  return Relay::nul(); }
static Relay flashFireModify(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == T_FIRE && hasAbility(b, c.target, A_FLASHFIRE)) b.chainModifyF(1.5); return U(); }
static Relay flashFireEnd(Battle& b, HCtx& c) { removeVolatile(b, c.target, C_FLASHFIRE); return U(); }
static Relay motorDriveTryHit(Battle& b, HCtx& c) {
  if (c.target == c.source || !b.hasActiveMove || b.activeMove.type != T_ELECTRIC) return U();
  Boosts bo; bo.add(SPE, 1); if (!battleBoost(b, bo, -1, -1, EffRef(), false, false, false, false, false).truthy()) { b.logImmune++; lxImmune(b, c.target, {EK_ABILITY, (uint16_t)A_MOTORDRIVE}); }
  return Relay::nul(); }
static Relay mercilessCritRatio(Battle& b, HCtx& c) { if (c.source >= 0 && (b.M(c.source).status == C_PSN || b.M(c.source).status == C_TOX)) return Relay::num(5); return U(); }
static void rapidSpin(Battle& b, int user) {
  if (b.M(user).hp && removeVolatile(b, user, (Vid)(VMOVE | M_LEECHSEED))) hkLogX(b, LX_END, hkRef(b, user), hkEff(effCond((Vid)(VMOVE | M_LEECHSEED))), 0);
  for (MoveId m : {M_SPIKES, M_TOXICSPIKES, M_STEALTHROCK, M_STICKYWEB}) if (b.M(user).hp && removeSideCondition(b, user / 6, (Vid)(VMOVE | m)))
    hkLogX(b, LX_SIDEEND, user / 6, m, b.hasActiveMove ? b.activeMove.id : M_RAPIDSPIN, hkRef(b, user));
  if (b.M(user).hp && hasVol(b, user, C_PARTIALLYTRAPPED)) removeVolatile(b, user, C_PARTIALLYTRAPPED); }
static Relay rapidSpinAfterHit(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.hasSheerForce) return U(); rapidSpin(b, c.source); return U(); }
// ---------------------------------------------------------------- crit ratio, Sniper, Ice Scales, Rock Head, Unnerve, gems
static Relay iceScalesSourceModifySpA(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.category == SPECIAL) b.chainModifyF(0.5); return U(); }
static Relay sniperModifyDamage(Battle& b, HCtx& c) { if (b.hasActiveMove && c.source >= 0 && b.activeMove.crit[c.source]) b.chainModifyF(1.5); return U(); }   // c.source = the defender
static Relay scopeLensCritRatio(Battle& b, HCtx& c) { (void)b; return Relay::num(c.relay.n + 1); }
static Relay focusEnergyStart(Battle& b, HCtx& c) { if (hasVol(b, c.target, (Vid)(VMOVE | M_DRAGONCHEER))) return Relay::f();
  if (!(c.srcEff.k == EK_MOVE && (c.srcEff.id == M_PSYCHUP || c.srcEff.id == M_TRANSFORM)) && c.srcEff.k != EK_ABILITY) hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)(VMOVE | M_FOCUSENERGY))), 0, -1);   // ('[silent]' from Psych Up / Transform / Costar / Imposter)
  return U(); }   // (the rest: the '-start' line)
static Relay focusEnergyCritRatio(Battle& b, HCtx& c) { (void)b; return Relay::num(c.relay.n + 2); }
static Relay compoundEyesSourceModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k == Relay::NUM) b.chainModify(5325, 4096); return U(); }
static Relay wideLensSourceModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k == Relay::NUM) b.chainModify(4505, 4096); return U(); }   // (the ROM accuracy step applies the lens itself: romAccuracy)
static Relay rockHeadDamage(Battle& b, HCtx& c) {
  if (c.srcEff.k == EK_PSEUDO && c.srcEff.id == PS_RECOIL) { if (!b.hasActiveMove) { b.errors++; b.unsupported = "Rock Head: no active move"; return U(); } if (b.activeMove.id != M_STRUGGLE) return Relay::nul(); }
  return U(); }
static Relay unnerveStart(Battle& b, HCtx& c) { EffState& s = T(b, c).abilityState; if (!s.unnerved) s.unnerved = true; return U(); }   // + the '-ability' line
// Mold Breaker / Teravolt / Turboblaze (abilities.js): onStart: the '-ability' line; onModifyMove: move.ignoreAbility (events.cpp: a breakable
// ability's handlers are skipped while suppressingAbility). rnbmod's own Mold Breaker clauses: the spread Sturdy (moves.cpp), the absorb
// accuracy pre-roll and the absorbed-recoil rule (moves.cpp stepTryHit); Shield Dust, Ice Face and Strength Sap are refused
static Relay moldBreakerModifyMove(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) b.activeMove.ignoreAbility = true; return U(); }
static Relay unnerveEnd(Battle& b, HCtx& c) { (void)b; if (c.st) c.st->unnerved = false; T(b, c).abilityState.unnerved = false; return U(); }
static Relay unnerveFoeTryEatItem(Battle& b, HCtx& c) { return (c.holder >= 0 && b.M(c.holder).abilityState.unnerved) ? Relay::f() : Relay::t(); }   // !effectState.unnerved
static Relay gemSourceTryPrimaryHit(Battle& b, HCtx& c) {   // items.js <type>gem (rnbmod: not for an intercepting Pursuit; the early Ice Face bust: Ice Face is refused)
  if (b.rnbPursuitIntercept || !b.hasActiveMove || c.source < 0) return U();
  if (c.target == c.source || b.activeMove.category == STATUS || (b.activeMove.flags & F_PLEDGECOMBO)) return U();
  if (gemFor(b, c.source, b.activeMove.type) && useItem(b, c.source)) addVolatile(b, c.source, C_GEM);
  return U(); }
static Relay gemBasePower(Battle& b, HCtx& c) {   // rnbmod's gem condition: one move (one use a turn here), its first target, its first hit
  if (!c.st || !b.hasActiveMove) return U();
  if (c.st->gemTarget >= 0 && c.st->gemTarget != c.source) return U();
  if (c.st->gemTarget >= 0 && b.activeMove.hit > 1) return U();
  c.st->gemTarget = (int8_t)c.source; if (EffState* s = getVol(b, c.target, C_GEM)) s->gemTarget = (int8_t)c.source;
  b.chainModify(6144, 4096); return U(); }
// Unburden: the volatile is the ability's own condition (c:unburden); getStatSpe doubles the Speed while it is there
static Relay unburdenAfterUseItem(Battle& b, HCtx& c) { if (c.target == c.holder) addVolatile(b, c.target, C_UNBURDEN); return U(); }
static Relay unburdenTakeItem(Battle& b, HCtx& c) { addVolatile(b, c.target, C_UNBURDEN); return U(); }
static Relay unburdenEnd(Battle& b, HCtx& c) { removeVolatile(b, c.target, C_UNBURDEN); return U(); }
// Disable (moves.js; rnbmod: 4 turns at most)
static Relay disableTryHit(Battle& b, HCtx& c) { const MoveId lm = T(b, c).lastMove; return (!lm || lm == M_STRUGGLE) ? Relay::f() : U(); }
static Relay disableStart(Battle& b, HCtx& c) {
  const Mon& p = T(b, c);
  if (willMove(b, c.target) >= 0 || (c.target == b.activePokemon && b.hasActiveMove && !b.activeMove.isExternal)) c.st->duration--;
  if (!p.lastMove) return Relay::f();
  for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id == p.lastMove && !p.moves[k].pp) return Relay::f();
  c.st->move = p.lastMove;
  if (c.st->duration > 4) c.st->duration = 4;
  hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)(VMOVE | M_DISABLE))), p.lastMove, -1);
  return U(); }
static Relay disableBeforeMove(Battle& b, HCtx& c) {
  if (!b.hasActiveMove || !c.st || b.activeMove.id != c.st->move) return U();
  b.logCant++; b.trace1("cant " + monName(b, c.target) + " Disable"); lxCant(b, c.target, LC_DISABLE, b.activeMove.id); return Relay::f(); }
static Relay disableDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < p.nmoves; k++) if (c.st && p.moves[k].id == c.st->move) p.moves[k].disabled = true; return U(); }
// Encore (moves.js encore.condition; rnbmod: the timer is 3 even when the target already moved this turn, no +1; ROM_EOT 23)
static Relay encoreStart(Battle& b, HCtx& c) {
  const Mon& p = T(b, c); const MoveId mv = p.lastMove; if (!mv) return Relay::f();
  const MoveSlot* ms = nullptr; for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id == mv) ms = &p.moves[k];
  if ((DEX.moves[mv].flags & F_FAILENCORE) || !ms || ms->pp <= 0) return Relay::f();
  c.st->move = mv; hkLogX(b, LX_START2, hkRef(b, c.target), hkEff(effCond((Vid)(VMOVE | M_ENCORE))), 0, -1); return U(); }   // (Showdown's duration++ when the target already moved, undone by rnbmod)
static Relay encoreOverrideAction(Battle& b, HCtx& c) { (void)b; if (c.st && c.st->move && c.relay.k == Relay::OBJ && (MoveId)(int)c.relay.n != c.st->move) return Relay::obj(c.st->move); return U(); }
static Relay encoreResidual(Battle& b, HCtx& c) { const Mon& p = T(b, c); const MoveSlot* ms = nullptr; for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id == c.st->move) ms = &p.moves[k];
  if (!ms || ms->pp <= 0) removeVolatile(b, c.target, (Vid)(VMOVE | M_ENCORE)); return U(); }
static Relay encoreDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); if (!c.st || !c.st->move) return U(); bool has = false; for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id == c.st->move) has = true;
  if (!has) return U(); for (int k = 0; k < p.nmoves; k++) if (p.moves[k].id != c.st->move) p.moves[k].disabled = true; return U(); }
// Substitute (moves.js; rnbmod: the drain of a Substitute hit, the recoil-with-status moves' roll when the hit broke it, gHpDealt)
static Relay substituteTryHit(Battle& b, HCtx& c) {
  const Mon& p = T(b, c);
  if (hasVol(b, c.target, V_SUBSTITUTE)) { lxFail(b, c.target, LF2_SUB); return Relay::notFail(); }
  if (p.hp <= p.maxhp / 4.0 || p.maxhp == 1) { lxFail(b, c.target, LF2_SUBWEAK); return Relay::notFail(); }
  return U(); }
static Relay substituteHit(Battle& b, HCtx& c) { directDamage(b, T(b, c).maxhp / 4.0, c.target, c.source, effMove(M_SUBSTITUTE)); return U(); }
static Relay substituteStart(Battle& b, HCtx& c) {
  hkLogX(b, LX_START, hkRef(b, c.target), 0, -1, 2);
  c.st->subHp = (int16_t)(T(b, c).maxhp / 4);
  deleteVol(b, c.target, C_PARTIALLYTRAPPED);   // (after the state is written: deleting moves the list)
  return U(); }
static Relay substituteTryPrimaryHit(Battle& b, HCtx& c) {
  const int target = c.target, source = c.source;
  if (target == source || !b.hasActiveMove || source < 0) return U();
  ActiveMove& move = b.activeMove; const MoveData& d = DEX.moves[move.id];
  if ((move.flags & F_BYPASSSUB) || move.infiltrates) return U();
  bool undef = false; int dmg = getDamage(b, source, target, move, false, &undef);
  if (dmg < 0 || undef) { lxFail(b, source, LF2_PLAIN); lxAttr(b, LA_STILL); return Relay::nul(); }
  EffState* sub = getVol(b, target, V_SUBSTITUTE); if (!sub) return U();
  if (dmg > sub->subHp) dmg = sub->subHp;
  sub->subHp = (int16_t)(sub->subHp - dmg); b.M(source).lastDamage = dmg;
  const bool broke = sub->subHp <= 0;
  if (broke) removeVolatile(b, target, V_SUBSTITUTE); else b.trace1("-activate " + monName(b, target) + " move: Substitute [damage]");
  if (d.recoilN || move.id == M_CHLOROBLAST) battleDamage(b, calcRecoilDamage(b, dmg, move, source), source, target, {EK_PSEUDO, PS_RECOIL}, false, true, true, true);
  if (d.drainN) { b.rnbLastDealt = dmg; b.rnbHasLastDealt = true; battleHeal(b, std::ceil((double)dmg * d.drainN / d.drainD), source, target, {EK_PSEUDO, PS_DRAIN}, true, true, true, true); }
  singleEvent(b, E_AfterSubDamage, effMove(move.id), nullptr, target, source, effMove(move.id), Relay::num(dmg));
  runEvent(b, E_AfterSubDamage, target, source, effMove(move.id), Relay::num(dmg));
  if (broke && d.recoilN && b.M(target).hp > 0) for (const SecData& s : d.secondaries) if (s.status) { if (b.random(100) < s.chance) trySetStatus(b, target, s.status, source, effMove(move.id)); break; }   // S226
  if (dmg > 0) move.rnbHitsAny = true;   // __rnbHits
  recordHit(move, b.bid(target), dmg);
  b.rnbHpDealt = 0; b.rnbHitReset = true;   // S187
  return Relay::num(0); }   // HIT_SUBSTITUTE
// two-turn moves (Bounce, Fly, Dig; conditions.js twoturnmove)
static Relay chargeTryMove(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) return U();
  if (removeVolatile(b, c.target, (Vid)(VMOVE | b.activeMove.id))) return U();
  const MoveId id = b.activeMove.id;   // '-prepare'
  if ((id == M_SOLARBEAM || id == M_SOLARBLADE) && sunnyW(effWeather(b, c.target))) { lxAttr(b, LA_STILL); hkLogX(b, LX_ANIM, hkRef(b, c.target), id, hkRef(b, c.source)); return U(); }
  if (id == M_METEORBEAM || id == M_SKULLBASH) { Boosts up; up.add(id == M_METEORBEAM ? SPA : DEF, 1); battleBoost(b, up, c.target, c.target, effMove(id), false, false, true, true, true); }
  if (!runEvent(b, E_ChargeMove, c.target, c.source, effMove(id), U()).truthy()) return U();   // Power Herb
  addVolatile(b, c.target, C_TWOTURNMOVE, c.source);
  return Relay::nul(); }
static Relay twoTurnStart(Battle& b, HCtx& c) {
  const int r = c.target; const MoveId mv = c.srcEff.k == EK_MOVE ? (MoveId)c.srcEff.id : M_NONE;
  if (!mv) { b.errors++; b.unsupported = "a two-turn move without its move"; return U(); }
  c.st->move = mv;
  addVolatile(b, r, (Vid)(VMOVE | mv));
  int loc = b.M(r).lastMoveTargetLoc;
  if (b.hasActiveMove && b.activeMove.hasSourceEffect && DEX.moves[mv].target != TG_SELF) {   // called by another move: the target it has now (a fainted one: a random foe)
    int d = c.source; if (d >= 0 && b.M(d).fainted) { int f[2]; const int nf = b.foes(r, f, true); if (nf) d = f[b.random(nf)]; }
    if (d >= 0) loc = getLocOf(b, r, d); }
  if (EffState* s = getVol(b, r, (Vid)(VMOVE | mv))) { s->targetLoc = (int8_t)loc; s->hasTargetLoc = true; }
  lxAttr(b, LA_STILL);
  runEvent(b, E_PrepareHit, r, c.source, effMove(mv), U());
  return U(); }
static Relay powerHerbChargeMove(Battle& b, HCtx& c) { if (useItem(b, c.target)) { lxAttr(b, LA_STILL); hkLogX(b, LX_ANIM, hkRef(b, c.target), b.activeMove.id, hkRef(b, c.source)); return Relay::f(); } return U(); }
static Relay solarBasePower(Battle& b, HCtx& c) { const CondId w = effWeather(b, c.target); if (rainy(w) || w == C_SANDSTORM || w == C_HAIL) b.chainModifyF(0.5); return U(); }
static Relay underwaterInvulnerability(Battle& b, HCtx& c) { (void)c; return b.hasActiveMove && (b.activeMove.id == M_SURF || b.activeMove.id == M_WHIRLPOOL) ? U() : Relay::f(); }
static Relay underwaterSource2x(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.id == M_SURF || b.activeMove.id == M_WHIRLPOOL)) b.chainModifyF(2); return U(); }
static Relay twoTurnEnd(Battle& b, HCtx& c) { if (c.st && c.st->move) removeVolatile(b, c.target, (Vid)(VMOVE | c.st->move)); return U(); }
static Relay twoTurnLockMove(Battle& b, HCtx& c) { const EffState* s = getVol(b, c.target, C_TWOTURNMOVE); return s && s->move ? Relay::obj(s->move) : U(); }
static Relay twoTurnMoveAborted(Battle& b, HCtx& c) { removeVolatile(b, c.target, C_TWOTURNMOVE); return U(); }
static Relay airborneInvulnerability(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove) switch (b.activeMove.id) { case M_GUST: case M_TWISTER: case M_SKYUPPERCUT: case M_THUNDER: case M_HURRICANE: case M_SMACKDOWN: case M_THOUSANDARROWS: return U(); default: break; } return Relay::f(); }
static Relay airborneSource2x(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.id == M_GUST || b.activeMove.id == M_TWISTER)) b.chainModifyF(2); return U(); }
static Relay undergroundInvulnerability(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.id == M_EARTHQUAKE || b.activeMove.id == M_MAGNITUDE)) return U(); return Relay::f(); }
static Relay undergroundSource2x(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && (b.activeMove.id == M_EARTHQUAKE || b.activeMove.id == M_MAGNITUDE)) b.chainModifyF(2); return U(); }
static Relay helpingHandTryHit(Battle& b, HCtx& c) { return !b.M(c.target).newlySwitched && willMove(b, c.target) < 0 ? Relay::f() : U(); }
static Relay helpingHandStart(Battle& b, HCtx& c) { (void)b; c.st->multiplier = 1.5; return U(); }
static Relay helpingHandRestart(Battle& b, HCtx& c) { (void)b; c.st->multiplier *= 1.5; return U(); }
static Relay helpingHandBasePower(Battle& b, HCtx& c) { b.chainModifyF(c.st->multiplier); return U(); }
void registerHandlers() {
  static bool done = false; if (done) return; done = true;
  registerMoveHandlers();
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
  V(C_CONFUSION, E_Start, confusionStart); V(C_CONFUSION, E_End, logEnd<C_CONFUSION>); V(C_CONFUSION, E_BeforeMove, confusionBeforeMove);
  V(C_FLINCH, E_BeforeMove, flinchBeforeMove);
  V(C_PARTIALLYTRAPPED, E_Start, trapStart); V(C_PARTIALLYTRAPPED, E_Residual, trapResidual); V(C_PARTIALLYTRAPPED, E_End, trapEnd); V(C_PARTIALLYTRAPPED, E_TrapPokemon, trapTrapPokemon);
  V(C_HELLROOMMAGMASTORM, E_Residual, hellRoomResidual); V(C_HELLROOMMAGMASTORM, E_TrapPokemon, hellRoomTrap);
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
  M(M_SPIKYSHIELD, E_PrepareHit, stallingPrepareHit); M(M_SPIKYSHIELD, E_Hit, stallingHit);
  V((Vid)(VMOVE | M_SPIKYSHIELD), E_Start, noop); V((Vid)(VMOVE | M_SPIKYSHIELD), E_TryHit, spikyShieldTryHit); regUnreached(EK_COND, (Vid)(VMOVE | M_SPIKYSHIELD), "onHit");   // (onHit: Z / Max moves only)
  V((Vid)(VMOVE | M_ENDURE), E_Start, noop); V((Vid)(VMOVE | M_ENDURE), E_Damage, endureDamage);
  regUnreached(EK_COND, (Vid)(VMOVE | M_DEFENDORDER), "onStart"); regUnreached(EK_COND, (Vid)(VMOVE | M_DEFENDORDER), "onTryHit");
  // Helping Hand targets an adjacent ally (singles has none: the move ends with '-fail [notarget]' in useMove)
  M(M_HELPINGHAND, E_TryHit, helpingHandTryHit); V((Vid)(VMOVE | M_HELPINGHAND), E_Start, helpingHandStart); V((Vid)(VMOVE | M_HELPINGHAND), E_Restart, helpingHandRestart); V((Vid)(VMOVE | M_HELPINGHAND), E_BasePower, helpingHandBasePower);
  // abilities
  A(A_INTIMIDATE, E_Start, intimidateStart); A(A_DOWNLOAD, E_Start, downloadStart);
  A(A_EFFECTSPORE, E_DamagingHit, effectSporeDamagingHit);
  A(A_IRONBARBS, E_DamagingHit, ironBarbsDamagingHit);
  A(A_FLAMEBODY, E_DamagingHit, flameBodyDamagingHit); A(A_POISONPOINT, E_DamagingHit, poisonPointDamagingHit); A(A_STATIC, E_DamagingHit, staticDamagingHit);
  A(A_OBLIVIOUS, E_Update, obliviousUpdate); A(A_OBLIVIOUS, E_Immunity, obliviousImmunity); A(A_OBLIVIOUS, E_TryHit, obliviousTryHit); A(A_OBLIVIOUS, E_TryBoost, obliviousTryBoost);
  A(A_WATERVEIL, E_Update, waterVeilUpdate); A(A_WATERVEIL, E_SetStatus, waterVeilSetStatus);
  regConst(EK_ABILITY, A_SHELLARMOR, E_CriticalHit, PRE_ON, Relay::f());
  A(A_SHEERFORCE, E_ModifyMove, sheerForceModifyMove); A(A_SHEERFORCE, E_BasePower, sheerForceBasePower);
  A(A_INNERFOCUS, E_TryAddVolatile, innerFocusTryAddVolatile); A(A_INNERFOCUS, E_TryBoost, innerFocusTryBoost);
  A(A_OWNTEMPO, E_Update, ownTempoUpdate); A(A_OWNTEMPO, E_TryAddVolatile, ownTempoTryAddVolatile); A(A_OWNTEMPO, E_Hit, ownTempoHit); A(A_OWNTEMPO, E_TryBoost, ownTempoTryBoost);
  A(A_TRUANT, E_BeforeMove, truantBeforeMove); A(A_TRUANT, E_Residual, truantResidual);
  A(A_ILLUSION, E_BeforeSwitchIn, illusionNone); A(A_ILLUSION, E_DamagingHit, illusionNone); A(A_ILLUSION, E_End, illusionNone); A(A_ILLUSION, E_Faint, illusionNone);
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
  for (CondId w : {C_RAINDANCE, C_SUNNYDAY, C_SANDSTORM, C_HAIL, C_PRIMORDIALSEA, C_DESOLATELAND}) { V(w, E_FieldResidual, fieldResidualWeather); regUnreached(EK_COND, w, "onFieldStart"); regUnreached(EK_COND, w, "onFieldEnd"); }
  V(C_RAINDANCE, E_WeatherModifyDamage, rainModifyDamage); V(C_SUNNYDAY, E_WeatherModifyDamage, sunModifyDamage); V(C_SUNNYDAY, E_Immunity, sunImmunity);
  V(C_PRIMORDIALSEA, E_WeatherModifyDamage, rainModifyDamage); V(C_DESOLATELAND, E_WeatherModifyDamage, sunModifyDamage); V(C_DESOLATELAND, E_Immunity, sunImmunity); V(C_PRIMORDIALSEA, E_TryMove, strongTryMove); V(C_DESOLATELAND, E_TryMove, strongTryMove);
  V(C_SANDSTORM, E_ModifySpD, sandModifySpD); V(C_SANDSTORM, E_Weather, weatherTick); V(C_HAIL, E_Weather, weatherTick);
  for (AbilityId a : {A_DRIZZLE, A_DROUGHT, A_SANDSTREAM, A_SNOWWARNING}) A(a, E_Start, setsWeather);
  for (AbilityId a : {A_SWIFTSWIM, A_CHLOROPHYLL, A_SANDRUSH, A_SLUSHRUSH}) regUnreached(EK_ABILITY, a, "onModifySpe");   // (rnbmod's getStat: mons.cpp getStatSpe)
  for (ItemId it : {I_HARDSTONE, I_SILKSCARF, I_BLACKBELT, I_MAGNET, I_SILVERPOWDER, I_POISONBARB, I_SHARPBEAK, I_SPELLTAG, I_TWISTEDSPOON, I_BLACKGLASSES, I_DRAGONFANG, I_METALCOAT}) if (!hasHandler({EK_ITEM, (uint16_t)it}, E_BasePower, PRE_ON)) I(it, E_BasePower, itemTypeBasePower);
  for (ItemId it : {I_SHUCABERRY, I_CHOPLEBERRY, I_OCCABERRY, I_PASSHOBERRY, I_WACANBERRY, I_YACHEBERRY, I_KEBIABERRY, I_COBABERRY, I_PAYAPABERRY, I_TANGABERRY, I_CHARTIBERRY, I_KASIBBERRY, I_HABANBERRY, I_COLBURBERRY, I_BABIRIBERRY, I_ROSELIBERRY})
    if (!hasHandler({EK_ITEM, (uint16_t)it}, E_ModifyDamage, PRE_SOURCE)) { reg(EK_ITEM, it, E_ModifyDamage, PRE_SOURCE, resistBerryModifyDamage); I(it, E_Eat, noop); }
  A(A_HUGEPOWER, E_ModifyAtk, doubleAtk); A(A_PUREPOWER, E_ModifyAtk, doubleAtk); M(M_FACADE, E_BasePower, facadeBasePower); A(A_SERENEGRACE, E_ModifyMove, sereneGraceModifyMove);
  I(I_PECHABERRY, E_Update, pechaUpdate); I(I_PECHABERRY, E_Eat, pechaEat); I(I_ASPEARBERRY, E_Update, aspearUpdate); I(I_ASPEARBERRY, E_Eat, aspearEat);
  A(A_LIGHTNINGROD, E_TryHit, lightningRodTryHit); reg(EK_ABILITY, A_LIGHTNINGROD, E_RedirectTarget, PRE_ANY, lightningRodRedirect);
  for (MoveId m : {M_FOLLOWME, M_RAGEPOWDER}) { M(m, E_Try, followMeTry); V((Vid)(VMOVE | m), E_Start, noop); reg(EK_COND, (uint16_t)(VMOVE | m), E_RedirectTarget, PRE_FOE, m == M_FOLLOWME ? followMeRedirect : ragePowderRedirect); }
  A(A_FLASHFIRE, E_TryHit, flashFireTryHit); A(A_FLASHFIRE, E_End, flashFireEnd); V(C_FLASHFIRE, E_Start, logStart<C_FLASHFIRE>); V(C_FLASHFIRE, E_End, noop); V(C_FLASHFIRE, E_ModifyAtk, flashFireModify); V(C_FLASHFIRE, E_ModifySpA, flashFireModify);
  A(A_MOTORDRIVE, E_TryHit, motorDriveTryHit); regConst(EK_ABILITY, A_BATTLEARMOR, E_CriticalHit, PRE_ON, Relay::f());
  regUnreached(EK_ABILITY, A_SKILLLINK, "onModifyMove"); regUnreached(EK_MOVE, M_THUNDERWAVE, "onModifyMove");   // moves.cpp hitStepMoveHitLoop, useMove
  A(A_MERCILESS, E_ModifyCritRatio, mercilessCritRatio); M(M_RAPIDSPIN, E_AfterHit, rapidSpinAfterHit); M(M_RAPIDSPIN, E_AfterSubDamage, rapidSpinAfterHit);
  reg(EK_ABILITY, A_COMPOUNDEYES, E_ModifyAccuracy, PRE_SOURCE, compoundEyesSourceModifyAccuracy);   // (the ROM first-hit accuracy: moves.cpp romAccuracy; this: Triple Kick / Axel's later hits)
  A(A_SANDRUSH, E_Immunity, sandImmune); A(A_RAINDISH, E_Residual, rainDishResidual);
  regUnreached(EK_MOVE, M_THUNDER, "onModifyMove"); regUnreached(EK_MOVE, M_HURRICANE, "onModifyMove"); regUnreached(EK_MOVE, M_BLIZZARD, "onModifyMove");   // inline: moves.cpp useMove
  regUnreached(EK_MOVE, M_WEATHERBALL, "onModifyType"); regUnreached(EK_MOVE, M_WEATHERBALL, "onModifyMove");
  for (MoveId m : {M_STEALTHROCK, M_SPIKES, M_TOXICSPIKES, M_STICKYWEB, M_REFLECT, M_LIGHTSCREEN, M_AURORAVEIL, M_TAILWIND}) for (const char* k : {"onSideStart", "onSideRestart", "onSideEnd"}) regUnreached(EK_COND, (Vid)(VMOVE | m), k);   // mons.cpp addSideCondition
  V((Vid)(VMOVE | M_STEALTHROCK), E_SwitchIn, stealthRockSwitchIn); V((Vid)(VMOVE | M_SPIKES), E_SwitchIn, spikesSwitchIn);
  V((Vid)(VMOVE | M_TOXICSPIKES), E_SwitchIn, toxicSpikesSwitchIn); V((Vid)(VMOVE | M_STICKYWEB), E_SwitchIn, stickyWebSwitchIn);
  for (MoveId m : {M_REFLECT, M_LIGHTSCREEN, M_AURORAVEIL}) reg(EK_COND, (Vid)(VMOVE | m), E_ModifyDamage, PRE_ANY, screenModifyDamage);
  regUnreached(EK_COND, (Vid)(VMOVE | M_TAILWIND), "onModifySpe"); regUnreached(EK_MOVE, M_AURORAVEIL, "onTry");   // moves.cpp tryMoveHitSide
  regConst(EK_ABILITY, A_SUCTIONCUPS, E_DragOut, PRE_ON, Relay::nul());     // DragOut runs only for forced switches (Roar, Dragon Tail, Red Card...): refused by the capability rule
  A(A_GLUTTONY, E_Start, gluttonyFlag); A(A_GLUTTONY, E_Damage, gluttonyFlag);
  A(A_INSOMNIA, E_Update, insomniaUpdate); A(A_INSOMNIA, E_SetStatus, insomniaSetStatus); A(A_INSOMNIA, E_TryAddVolatile, insomniaTryAddVolatile);
  reg(EK_ABILITY, A_NOGUARD, E_Invulnerability, PRE_ANY, noGuardAnyInvulnerability); reg(EK_ABILITY, A_NOGUARD, E_Accuracy, PRE_ANY, noGuardAnyAccuracy);
  A(A_GUTS, E_ModifyAtk, gutsModifyAtk); A(A_SIMPLE, E_ChangeBoost, simpleChangeBoost);
  A(A_ADAPTABILITY, E_ModifySTAB, adaptabilityModifySTAB); A(A_TOUGHCLAWS, E_BasePower, toughClawsBasePower); A(A_ANALYTIC, E_BasePower, analyticBasePower); A(A_CONTRARY, E_ChangeBoost, contraryChangeBoost);
  I(I_BRIGHTPOWDER, E_ModifyAccuracy, brightPowderModifyAccuracy); I(I_LAXINCENSE, E_ModifyAccuracy, brightPowderModifyAccuracy); I(I_QUICKCLAW, E_FractionalPriority, quickClawFractionalPriority); I(I_CUSTAPBERRY, E_FractionalPriority, custapFractionalPriority); I(I_CUSTAPBERRY, E_Eat, noop); A(A_QUICKDRAW, E_FractionalPriority, quickDrawFractionalPriority);
  I(I_KINGSROCK, E_ModifyMove, kingsRockModifyMove); I(I_RAZORFANG, E_ModifyMove, kingsRockModifyMove);
  A(A_VITALSPIRIT, E_Update, insomniaUpdate); A(A_VITALSPIRIT, E_SetStatus, vitalSpiritSetStatus); A(A_VITALSPIRIT, E_TryAddVolatile, vitalSpiritTryAddVolatile);
  A(A_HYPERCUTTER, E_TryBoost, hyperCutterTryBoost);
  for (ItemId it : {I_CHOICEBAND, I_CHOICESCARF, I_CHOICESPECS}) { I(it, E_Start, choiceStart); I(it, E_ModifyMove, choiceModifyMove); }
  I(I_CHOICEBAND, E_ModifyAtk, choiceBandAtk); I(I_CHOICESPECS, E_ModifySpA, choiceBandAtk); regUnreached(EK_ITEM, I_CHOICESCARF, "onModifySpe");   // (Scarf: mons.cpp getActionSpeed)
  V(C_CHOICELOCK, E_Start, choiceLockStart); V(C_CHOICELOCK, E_BeforeMove, choiceLockBeforeMove); V(C_CHOICELOCK, E_DisableMove, choiceLockDisableMove);
  A(A_STORMDRAIN, E_TryHit, stormDrainTryHit); reg(EK_ABILITY, A_STORMDRAIN, E_RedirectTarget, PRE_ANY, [](Battle& b, HCtx& c) { return anyRedirect(b, c, T_WATER); });
  I(I_AIRBALLOON, E_Start, noop); I(I_AIRBALLOON, E_DamagingHit, airBalloonDamagingHit);
  { const Vid tc = (Vid)(VMOVE | M_THROATCHOP); V(tc, E_Start, noop); V(tc, E_End, noop); V(tc, E_DisableMove, throatChopDisableMove); V(tc, E_BeforeMove, throatChopCant); V(tc, E_ModifyMove, throatChopCant); }
  A(A_PUNKROCK, E_BasePower, punkRockBasePower); A(A_PUNKROCK, E_ModifyDef, punkRockDef); A(A_PUNKROCK, E_ModifySpD, punkRockDef);
  A(A_OVERCOAT, E_Immunity, overcoatImmunity); A(A_OVERCOAT, E_TryHit, overcoatTryHit); M(M_STRENGTHSAP, E_Hit, strengthSapHit);
  M(M_HIGHJUMPKICK, E_MoveFail, crashMoveFail); M(M_JUMPKICK, E_MoveFail, crashMoveFail);
  A(A_SUPERLUCK, E_ModifyCritRatio, superLuckCrit); A(A_TELEPATHY, E_TryHit, telepathyTryHit); A(A_TOXICBOOST, E_BasePower, toxicBoostBasePower); A(A_IRONFIST, E_BasePower, ironFistBasePower);
  A(A_TINTEDLENS, E_ModifyDamage, tintedLensModifyDamage); A(A_PIXILATE, E_ModifyType, pixilateModifyType); A(A_PIXILATE, E_BasePower, pixilateBasePower); A(A_REGENERATOR, E_SwitchOut, regeneratorSwitchOut);
  reg(EK_ABILITY, A_QUEENLYMAJESTY, E_TryMove, PRE_FOE, queenlyFoeTryMove);
  I(I_LIGHTBALL, E_ModifyAtk, lightBallModify); I(I_LIGHTBALL, E_ModifySpA, lightBallModify); I(I_TOXICORB, E_Residual, toxicOrbResidual); I(I_FLAMEORB, E_Residual, flameOrbResidual);
  M(M_BELLYDRUM, E_Hit, bellyDrumHit); M(M_ENDEAVOR, E_TryImmunity, endeavorTryImmunity);
  V(C_TRAPPED, E_TrapPokemon, trappedTrap); V(C_TRAPPED, E_Start, noop);
  for (AbilityId a : {A_MOLDBREAKER, A_TERAVOLT, A_TURBOBLAZE}) { A(a, E_Start, noop); A(a, E_ModifyMove, moldBreakerModifyMove); }
  for (MoveId m : {M_COUNTER, M_MIRRORCOAT}) { M(m, E_Try, counterTry); V((Vid)(VMOVE | m), E_Start, counterCondStart); V((Vid)(VMOVE | m), E_RedirectTarget, counterCondRedirect); V((Vid)(VMOVE | m), E_DamagingHit, counterCondDamagingHit); }
  I(I_WHITEHERB, E_Start, whiteHerbStart); I(I_WHITEHERB, E_Residual, whiteHerbStart); I(I_WHITEHERB, E_Use, whiteHerbUse);
  for (Ev e : {E_SwitchIn, E_AfterMega}) reg(EK_ITEM, I_WHITEHERB, e, PRE_ANY, whiteHerbStart); reg(EK_ITEM, I_WHITEHERB, E_AfterMove, PRE_ANY, whiteHerbAnyAfterMove);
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
  for (int i = 1; i < I_COUNT; i++) if (!DEX.items[i].megaFrom.empty()) I((ItemId)i, E_TakeItem, megaStoneTakeItem);
  I(I_LEPPABERRY, E_Update, leppaUpdate); I(I_LEPPABERRY, E_Eat, leppaEat);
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
  reg(EK_ABILITY, A_ICESCALES, E_ModifySpA, PRE_SOURCE, iceScalesSourceModifySpA); A(A_SNIPER, E_ModifyDamage, sniperModifyDamage); A(A_ROCKHEAD, E_Damage, rockHeadDamage);
  for (AbilityId a : {A_UNNERVE, A_ASONEGLASTRIER, A_ASONESPECTRIER}) { A(a, E_Start, unnerveStart); A(a, E_End, unnerveEnd); reg(EK_ABILITY, a, E_TryEatItem, PRE_FOE, unnerveFoeTryEatItem); }
  I(I_SCOPELENS, E_ModifyCritRatio, scopeLensCritRatio); reg(EK_ITEM, I_WIDELENS, E_ModifyAccuracy, PRE_SOURCE, wideLensSourceModifyAccuracy);
  V((Vid)(VMOVE | M_FOCUSENERGY), E_Start, focusEnergyStart); V((Vid)(VMOVE | M_FOCUSENERGY), E_ModifyCritRatio, focusEnergyCritRatio);
  for (int i = 1; i < I_COUNT; i++) if (DEX.items[i].isGem) { const std::string& id = DEX.itemIds[i - 1]; GEMTYPE[i] = (uint8_t)DEX.typeIndex(id.substr(0, id.size() - 3)); reg(EK_ITEM, (uint16_t)i, E_TryPrimaryHit, PRE_SOURCE, gemSourceTryPrimaryHit); }
  V(C_GEM, E_BasePower, gemBasePower);
  A(A_UNBURDEN, E_AfterUseItem, unburdenAfterUseItem); A(A_UNBURDEN, E_TakeItem, unburdenTakeItem); A(A_UNBURDEN, E_End, unburdenEnd);
  regUnreached(EK_COND, C_UNBURDEN, "onModifySpe");   // (rnbmod's getStat('spe') reads the volatile itself)
  M(M_SUBSTITUTE, E_TryHit, substituteTryHit); M(M_SUBSTITUTE, E_Hit, substituteHit); V(V_SUBSTITUTE, E_Start, substituteStart); V(V_SUBSTITUTE, E_End, logEnd<V_SUBSTITUTE>);
  V(V_SUBSTITUTE, E_TryPrimaryHit, substituteTryPrimaryHit);
  for (MoveId m : {M_SOLARBEAM, M_SOLARBLADE, M_METEORBEAM, M_SKULLBASH, M_PHANTOMFORCE, M_DIVE}) M(m, E_TryMove, chargeTryMove);
  for (MoveId m : {M_BOUNCE, M_FLY, M_DIG}) { M(m, E_TryMove, chargeTryMove); V((Vid)(VMOVE | m), E_Invulnerability, m == M_DIG ? undergroundInvulnerability : airborneInvulnerability); }
  reg(EK_COND, (uint16_t)(VMOVE | M_BOUNCE), E_BasePower, PRE_SOURCE, airborneSource2x); reg(EK_COND, (uint16_t)(VMOVE | M_FLY), E_ModifyDamage, PRE_SOURCE, airborneSource2x);
  reg(EK_COND, (uint16_t)(VMOVE | M_DIG), E_ModifyDamage, PRE_SOURCE, undergroundSource2x); V((Vid)(VMOVE | M_DIG), E_Immunity, sandHailImmune);
  M(M_SOLARBEAM, E_BasePower, solarBasePower); M(M_SOLARBLADE, E_BasePower, solarBasePower); I(I_POWERHERB, E_ChargeMove, powerHerbChargeMove);
  { const Vid dive = (Vid)(VMOVE | M_DIVE); V(dive, E_Immunity, sandHailImmune); V(dive, E_Invulnerability, underwaterInvulnerability); reg(EK_COND, dive, E_ModifyDamage, PRE_SOURCE, underwaterSource2x); }
  regConst(EK_COND, (uint16_t)(VMOVE | M_PHANTOMFORCE), E_Invulnerability, PRE_ON, Relay::f());
  V(C_TWOTURNMOVE, E_Start, twoTurnStart); V(C_TWOTURNMOVE, E_End, twoTurnEnd); V(C_TWOTURNMOVE, E_LockMove, twoTurnLockMove); V(C_TWOTURNMOVE, E_MoveAborted, twoTurnMoveAborted);
  const Vid dis = (Vid)(VMOVE | M_DISABLE);
  { const Vid enc = (Vid)(VMOVE | M_ENCORE); V(enc, E_Start, encoreStart); V(enc, E_OverrideAction, encoreOverrideAction); V(enc, E_Residual, encoreResidual); V(enc, E_End, logEnd<VMOVE | M_ENCORE>); V(enc, E_DisableMove, encoreDisableMove); }
  M(M_DISABLE, E_TryHit, disableTryHit); V(dis, E_Start, disableStart); V(dis, E_End, logEnd<VMOVE | M_DISABLE>); V(dis, E_BeforeMove, disableBeforeMove); V(dis, E_DisableMove, disableDisableMove);
  // moves
  M(M_BUGBITE, E_Hit, bugBiteHit); M(M_PLUCK, E_Hit, bugBiteHit); M(M_FAKEOUT, E_Try, fakeOutTry); M(M_WAKEUPSLAP, E_Hit, wakeUpSlapHit); M(M_LOWKICK, E_TryHit, lowKickTryHit);
  M(M_BRICKBREAK, E_TryHit, brickBreakTryHit); M(M_SUCKERPUNCH, E_Try, suckerPunchTry); M(M_RETALIATE, E_BasePower, retaliateBasePower);
  M(M_INCINERATE, E_Hit, incinerateHit); M(M_REST, E_Try, restTry); M(M_REST, E_Hit, restHit);
  M(M_BRINE, E_BasePower, brineBasePower); M(M_ROLLOUT, E_ModifyMove, rolloutModifyMove); M(M_ROLLOUT, E_AfterMove, rolloutAfterMove);
  M(M_KNOCKOFF, E_BasePower, knockOffBasePower); M(M_KNOCKOFF, E_AfterSubDamage, knockOffAfterSubDamage);
  M(M_GRASSKNOT, E_TryHit, grassKnotTryHit);
  M(M_THOUSANDARROWS, E_Effectiveness, thousandArrowsEffectiveness);
  M(M_CURSE, E_TryHit, curseTryHit); M(M_CURSE, E_Hit, curseHit); V((Vid)(VMOVE | M_CURSE), E_Start, logStart<VMOVE | M_CURSE>); V((Vid)(VMOVE | M_CURSE), E_Residual, curseResidual);
  A(A_PRANKSTER, E_ModifyPriority, pranksterModifyPriority);
  M(M_MEFIRST, E_TryHit, meFirstTryHit); V((Vid)(VMOVE | M_MEFIRST), E_BasePower, meFirstBasePower);
  A(A_BERSERK, E_Damage, noop); A(A_BERSERK, E_AfterMoveSecondary, berserkAMS); I(I_FOCUSBAND, E_Damage, focusBandDamage);
  A(A_DRYSKIN, E_TryHit, waterAbsorbTryHit); reg(EK_ABILITY, A_DRYSKIN, E_BasePower, PRE_SOURCE, drySkinSourceBasePower); A(A_DRYSKIN, E_Residual, drySkinResidual); A(A_HYDRATION, E_Residual, hydrationResidual);
  A(A_AFTERMATH, E_DamagingHit, aftermathDamagingHit); A(A_HEAVYMETAL, E_ModifyWeight, heavyMetalWeight); A(A_LIGHTMETAL, E_ModifyWeight, halfWeight); I(I_FLOATSTONE, E_ModifyWeight, halfWeight);
  A(A_WATERBUBBLE, E_BasePower, waterBubbleBasePower); reg(EK_ABILITY, A_WATERBUBBLE, E_BasePower, PRE_SOURCE, waterBubbleSourceBasePower);
  A(A_WATERBUBBLE, E_Update, waterVeilUpdate); A(A_WATERBUBBLE, E_SetStatus, waterBubbleSetStatus); A(A_CHEEKPOUCH, E_EatItem, cheekPouchEatItem);
  M(M_VENOSHOCK, E_BasePower, venoshockBasePower); M(M_FREEZEDRY, E_Effectiveness, freezeDryEffectiveness); M(M_PSYCHICFANGS, E_TryHit, brickBreakTryHit);
  M(M_SHELLSIDEARM, E_PrepareHit, noop); M(M_SHELLSIDEARM, E_Hit, noop); M(M_SHELLSIDEARM, E_AfterSubDamage, noop);   // (animation / hint only)
  M(M_HEAVYSLAM, E_TryHit, noop); M(M_HEATCRASH, E_TryHit, noop);   // (onTryHit: Dynamax only)
  I(I_IRONBALL, E_Effectiveness, ironBallEffectiveness); regUnreached(EK_ITEM, I_IRONBALL, "onModifySpe");   // (speed: rnbmod's getStat, mons.cpp getStatSpe)
  reg(EK_ITEM, I_SHEDSHELL, E_TrapPokemon, PRE_ON, shedShellTrap); reg(EK_ITEM, I_SHEDSHELL, E_MaybeTrapPokemon, PRE_ON, shedShellMaybeTrap);
  for (MoveId m : {M_MORNINGSUN, M_SYNTHESIS, M_MOONLIGHT}) M(m, E_Hit, morningSunHit); M(M_CLEARSMOG, E_Hit, clearSmogHit); M(M_PSYCHUP, E_Hit, psychUpHit);
  M(M_WORRYSEED, E_TryImmunity, worrySeedTryImmunity); M(M_WORRYSEED, E_TryHit, worrySeedTryHit); M(M_WORRYSEED, E_Hit, worrySeedHit);
  registerAbilities2(); registerItems2();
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
bool moveSupported(MoveId m) { if (m == M_RECHARGE) return true; return m < MOVEOK.size() && MOVEOK[m]; }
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
  // a mega stone: the ability of the mega it makes (runMegaEvo gives it; mons.cpp)
  std::vector<int> abs = abilities;
  for (int i : items) if (i) for (const std::string& to : DEX.items[i].megaTo) { std::string sid; for (char ch : to) if (isalnum((unsigned char)ch)) sid += (char)tolower((unsigned char)ch);
    auto it = std::lower_bound(DEX.speciesIds.begin(), DEX.speciesIds.end(), sid); if (it == DEX.speciesIds.end() || *it != sid) { out.push_back("mega " + to + " (no such species)"); continue; }
    std::string aid; for (char ch : DEX.species[(int)(it - DEX.speciesIds.begin()) + 1].ability0) if (isalnum((unsigned char)ch)) aid += (char)tolower((unsigned char)ch);
    auto ia = std::lower_bound(DEX.abilityIds.begin(), DEX.abilityIds.end(), aid); if (ia != DEX.abilityIds.end() && *ia == aid) abs.push_back((int)(ia - DEX.abilityIds.begin()) + 1); }
  for (int a : abs) if (a) checkEffect({EK_ABILITY, (uint16_t)a}, DEX.abilities[a].cbNames, out);
  for (int i : items) if (i) checkEffect({EK_ITEM, (uint16_t)i}, DEX.items[i].cbNames, out);
  for (int a : abs) { const MoveId need = a == A_CUTECHARM ? M_ATTRACT : a == A_PERISHBODY ? M_PERISHSONG : M_NONE; if (need) checkEffect(effCond((Vid)(VMOVE | need)), DEX.moves[need].condCbNames, out); }   // (the volatile the ability gives)
  // an ability's / item's own condition (a volatile under the ability's or item's id, exported into the conditions table)
  auto ownCond = [&](const std::string& id, const std::vector<std::string>& cbs, const std::string& key) { if (cbs.empty()) return;
    auto it = std::lower_bound(DEX.condIds.begin(), DEX.condIds.end(), id); const int ci = (it != DEX.condIds.end() && *it == id) ? (int)(it - DEX.condIds.begin()) + 1 : 0;
    for (auto& cb : cbs) if (!ci || !isImplemented(effCond((Vid)ci), cb)) out.push_back(key + " condition." + cb); };
  for (int a : abs) if (a) ownCond(DEX.abilityIds[a - 1], DEX.abilities[a].condCbNames, effKey({EK_ABILITY, (uint16_t)a}));
  for (int i : items) if (i) ownCond(DEX.itemIds[i - 1], DEX.items[i].condCbNames, effKey({EK_ITEM, (uint16_t)i}));
  std::vector<int> conds = {C_SLP, C_PAR, C_FRZ, C_PSN, C_TOX, C_BRN, C_CONFUSION, C_FLINCH};
  for (int m : moves) {
    if (!m) continue; const MoveData& d = DEX.moves[m];
    checkEffect(effMove(m), d.cbNames, out);
    if (!d.condCbNames.empty()) checkEffect(effCond((Vid)(VMOVE | m)), d.condCbNames, out);
    // a volatile that is another move's condition (Thousand Arrows -> Smack Down's): that condition's callbacks must be implemented
    auto vol = [&](Vid v) { if (!v) return; if (v & VMOVE) { if ((v & ~VMOVE) != m) checkEffect(effCond(v), DEX.moves[v & ~VMOVE].condCbNames, out); } else conds.push_back(v); };
    vol(d.volatileStatus); vol(d.selfVolatile); if (d.pseudoWeather) vol((Vid)(VMOVE | d.pseudoWeather)); if (d.status) conds.push_back(d.status);
    for (auto& sc : d.subCbNames) if (!((m == M_TRIATTACK || m == M_SPIRITSHACKLE || m == M_ANCHORSHOT || m == M_THROATCHOP || m == M_BURNINGJEALOUSY) && sc == "secondary.onHit") && !((m == M_BURNUP || m == M_BATONPASS) && sc == "self.onHit")) out.push_back(effKey(effMove(m)) + " " + sc);   // (Tri Attack: moves.cpp runMoveEffects)   // a secondary's / self's own callback (Tri Attack's onHit...): none is ported
    if (d.flags & F_CANTUSETWICE) out.push_back(effKey(effMove(m)) + " cantusetwice flag");   // Gigaton Hammer / Blood Moon: runMove's hint + endTurn's disable
    for (auto& s : d.secondaries) { vol(s.volatileStatus); if (s.status) conds.push_back(s.status); }
    // a multi-hit range is ported (hitStepMoveHitLoop's hit-count die); Skill Link and Loaded Dice stay refused (capcore.js CORE)
    // recoil (moves.cpp hitStepMoveHitLoop: the ROM's max(1, floor(dealt * n / d)) + the R&B berry hold); what touches it and is not ported is
    // refused on its own (Rock Head, Shell Bell, Life Orb, Disguise, Soul-Heart, Flash Fire, Substitute, Emergency Exit / Wimp Out). Flare Blitz
    // (rnbmod S135: thaws a frozen target before its burn roll) is ported in moves.cpp secondaries
    if (d.weather) conds.push_back(d.weather);
    if ((d.target == TG_ALL || d.target == TG_FOESIDE || d.target == TG_ALLYSIDE || d.target == TG_ALLYTEAM) && m != M_HEALBELL && m != M_AROMATHERAPY && m != M_PERISHSONG && m != M_HAZE && !d.sideCondition && !d.weather && !d.terrain && !d.pseudoWeather) out.push_back(effKey(effMove(m)) + " field/side target");
    if ((d.selfSwitchCopy && m != M_BATONPASS)) out.push_back(effKey(effMove(m)) + " switch/recharge/ohko/future");   // (a charge move's onTryMove and condition say whether it is ported)   // (a plain selfSwitch, U-turn, is ported)
    if (d.unmodelledData) out.push_back(effKey(effMove(m)) + " unmodelled move data");   // Body Press, Psyshock, Foul Play, Chip Away, Clanging Scales, Wish...
    if (m == M_WORRYSEED) checkEffect({EK_ABILITY, (uint16_t)A_INSOMNIA}, DEX.abilities[A_INSOMNIA].cbNames, out);   // the ability it gives
    if (d.flags & F_FUTUREMOVE) conds.push_back(C_FUTUREMOVE);
    if (d.selfdestruct == 2 && m != M_FINALGAMBIT && m != M_HEALINGWISH) out.push_back(effKey(effMove(m)) + " selfdestruct ifHit data");   // (Final Gambit, Healing Wish, Lunar Dance: refused anyway)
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
