// Move pipeline: runMove / useMove(Inner) / trySpreadMoveHit / hit steps / hitStepMoveHitLoop / spreadMoveHit / getDamage / modifyDamage
// (battle-actions.js) with the rnbmod.js hooks inlined (ROM accuracy, absorb pre-roll, status precheck, secondaries, modifyDamage, LMF).
#include <algorithm>
#include <cstdio>
#include "core.h"
#include "hooks.h"

namespace rnb {

ActiveMove makeActiveMove(MoveId id) {
  const MoveData& d = DEX.moves[id]; ActiveMove m;
  m.id = id; m.type = d.type; m.category = d.category; m.basePower = d.basePower; m.accuracy = d.accuracy; m.priority = d.priority;
  m.critRatio = d.critRatio; m.target = d.target; m.flags = d.flags; m.ignoreImmunity = d.ignoreImmunity; m.ignoreAbility = d.ignoreAbility;
  m.ignoreEvasion = d.ignoreEvasion; m.selfdestruct = d.selfdestruct; m.mindBlownRecoil = d.mindBlownRecoil;
  return m;
}
void setActiveMove(Battle& b, const ActiveMove* m, int pokemon, int target) {
  if (m) { if (m != &b.activeMove) b.activeMove = *m; b.hasActiveMove = true; } else b.hasActiveMove = false;
  b.activePokemon = (int8_t)pokemon; b.activeTarget = (int8_t)(target >= 0 ? target : pokemon);
}
void clearActiveMove(Battle& b, bool failed) { (void)failed; if (b.hasActiveMove) { b.hasActiveMove = false; b.activePokemon = -1; b.activeTarget = -1; } }
static bool selfLike(Tgt t) { return t == TG_SELF || t == TG_ALL || t == TG_ALLYSIDE || t == TG_ALLYTEAM || t == TG_ADJALLYORSELF; }
int getRandomTarget(Battle& b, int pokemon, Tgt t) {
  if (b.dbl() && (t == TG_ALLADJFOES || t == TG_ALLADJ || t == TG_FOESIDE || t == TG_ALL)) { int f[2]; if (b.foes(pokemon, f)) return f[0]; }   // prove.js: the 'target' Showdown draws here is used by nothing: no die
  if (selfLike(t)) return pokemon;
  if (t == TG_ADJALLY) { const int p = b.partner(pokemon); return p >= 0 && b.M(p).hp > 0 && b.random(1) == 0 ? p : -1; }   // battle.sample(adjacentAllies())
  if (!b.dbl()) return b.activeRef(1 - pokemon / 6);
  int f[2]; const int n = b.foes(pokemon, f);   // side.randomFoe() || foe.active[0]
  return n ? f[b.random(n)] : b.activeRef(1 - pokemon / 6);
}
bool validTargetLoc(const Battle& b, int loc, int src, Tgt t) {
  if (loc == 0) return true;
  const int sourceLoc = getLocOf(b, src, src); if (std::abs(loc) > b.nAct) return false;
  bool isSelf = sourceLoc == loc, isFoe = loc > 0; int across = -(b.nAct + 1 - loc);
  bool adj = loc > 0 ? std::abs(across - sourceLoc) <= 1 : std::abs(loc - sourceLoc) == 1;
  switch (t) { case TG_RANDOMNORMAL: case TG_SCRIPTED: case TG_NORMAL: return adj; case TG_ADJALLY: return adj && !isFoe; case TG_ADJALLYORSELF: return (adj && !isFoe) || isSelf;
    case TG_ADJFOE: return adj && isFoe; case TG_ANY: return !isSelf; default: return false; }
}
int getTarget(Battle& b, int pokemon, MoveId move, int targetLoc, int originalTarget) {
  const MoveData& d = DEX.moves[move];
  if ((d.tracksTarget || hasAbility(b, pokemon, A_STALWART) || hasAbility(b, pokemon, A_PROPELLERTAIL)) && originalTarget >= 0 && b.M(originalTarget).isActive) return originalTarget;   // Snipe Shot, Stalwart, Propeller Tail
  if (move == M_DRAGONDARTS) { const int t = targetLoc == 0 ? -1 : getAtLoc(b, pokemon, targetLoc); return t >= 0 && !b.M(t).fainted ? t : getRandomTarget(b, pokemon, d.target); }   // move.smartTarget
  const int selfLoc = getLocOf(b, pokemon, pokemon);
  if ((d.target == TG_ADJALLY || d.target == TG_ANY || d.target == TG_NORMAL) && targetLoc == selfLoc && !(b.dbl() && (hasVol(b, pokemon, C_TWOTURNMOVE) || hasVol(b, pokemon, (Vid)(VMOVE | M_ICEBALL)) || hasVol(b, pokemon, (Vid)(VMOVE | M_ROLLOUT))))) return (d.flags & F_FUTUREMOVE) ? pokemon : -1;
  if (d.target != TG_RANDOMNORMAL && validTargetLoc(b, targetLoc, pokemon, d.target)) {
    int t = targetLoc == 0 ? -1 : getAtLoc(b, pokemon, targetLoc);
    if (t >= 0 && b.M(t).fainted && t / 6 == pokemon / 6) return d.target == TG_ADJALLYORSELF ? pokemon : t;
    if (t >= 0 && !b.M(t).fainted) return t;
  }
  return getRandomTarget(b, pokemon, d.target);
}
bool sheerForceEligible(const ActiveMove& m) { return m.hasSheerForce; }

// ---------------------------------------------------------------- damage
// prove.js deferHit: a multi-hit move's damage rolls as one die. Hits 1..k-1 deal their lowest roll (15), the last hit the rest: one weighted
// die over the distinct totals of the k rolls (count / 16^k; an O_DIEW record before it carries the odds). Only where nothing reacts between
// the hits (deferOK, prove.js's bits in the flag tables: checker_run.js init), so final HP and KO are those of k separate rolls.
// prove.js deferSec: the move's secondary effects are none, or just a flinch chance (a King's Rock flinch)
static bool hasSec(const ActiveMove& m) { return m.krFlinch || m.flingSec || (DEX.moves[m.id].hasSecondaries && !m.secondariesDeleted); }
static int soloFlinch(const ActiveMove& m) {   // its chance, 0 = there are other effects
  const MoveData& d = DEX.moves[m.id]; const bool own = d.hasSecondaries && !m.secondariesDeleted;
  if (m.krFlinch) return own && !d.secondaries.empty() ? 0 : m.krFlinch * m.chanceMul >> m.krMul;
  if (!own || d.secondaries.size() != 1) return 0; const SecData& s = d.secondaries[0];
  return s.volatileStatus == C_FLINCH && !s.status && !s.hasBoosts && !s.hasSelf && s.chance > 0 ? s.chance * m.chanceMul : 0; }
static bool deferSec(const ActiveMove& m) { if (!hasSec(m)) return true; const int c = soloFlinch(m); return c > 0 && c < 100; }
static bool deferOK(Battle& b, int pk, int tg, ActiveMove& move) {
  const FrdTables& t = b.hooks->frd; const MoveData& d = DEX.moves[move.id];
  if (tg < 0 || tg == pk || !deferSec(move)) return false;
  // the target's HP berry does not count while the attacker's Unnerve keeps it from being eaten (prove.js HALF / QUART)
  const int bi = b.M(tg).item; const bool nob = (bi == I_SITRUSBERRY || bi == I_ORANBERRY || bi == I_IAPAPABERRY || bi == I_FIGYBERRY || bi == I_WIKIBERRY || bi == I_MAGOBERRY || bi == I_AGUAVBERRY) &&
    pk / 6 != tg / 6 && hasAbility(b, pk, A_UNNERVE) && b.M(pk).abilityState.unnerved;
  auto fl = [&](const Mon& p, bool noItem = false) { uint8_t f = t.ability[p.ability] | (noItem ? 0 : t.item[p.item]); if (p.status) f |= t.cond[p.status];
    for (int k = 0; k < p.nvol; k++) { Vid v = p.vol[k].id; f |= (v & VMOVE) ? t.moveCond[v & ~VMOVE] : t.cond[v]; } return f; };
  if (fl(b.M(tg), nob) & FF_DFT) return false; if (fl(b.M(pk)) & FF_DFS) return false;
  for (int s = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++) { const Mon& p = b.side[s].team[i]; if (p.isActive && p.hp && (fl(p) & FF_DFA)) return false; }
  const Mon& m = b.M(tg); for (int k = 0; k < m.nmoves; k++) if (t.move[m.moves[k].id] & FF_DFC) return false;
  return true;
}
// prove.js critDie: the crits of a deferred multi-hit as a count ("the first n hits crit"): hit h crits with P(N >= h | N >= h - 1), no die after
// the first hit without one. -> 1 / 0, or -1: an ordinary crit die. tail[j] / den^k = P(at least j of k crit); the die's a < 0 marks a crit.
// prove.js curesMid: a status the holder's berry has not cured yet is cured between the hits (a held-back Flare Blitz burn): their damage differs
static bool curesMid(const Mon& p) { return p.status && (p.item == I_LUMBERRY || p.item == I_CHERIBERRY || p.item == I_CHESTOBERRY || p.item == I_PECHABERRY || p.item == I_RAWSTBERRY || p.item == I_ASPEARBERRY); }
static int critDie(Battle& b, int pk, int tg, ActiveMove& move, int den) {
  Battle::Dfr& st = b.dfr; const RunHooks* h = b.hooks;
  if (!h || !h->frd.defer || h->forcing >= 0 || move.hit < 1 || !multihitOf(move)) return -1;
  if (move.hit == 1) { const AbilityId ab = tg >= 0 ? b.M(tg).ability : A_NONE; st.critTg = (int8_t)tg; st.critOn = st.k > 1 && st.k <= 5 && !move.lastHit && ab != A_MULTISCALE && ab != A_SHADOWSHIELD && ab != A_TERASHELL &&
      !hasVol(b, pk, C_GEM) /* a gem boosts the first hit only (rnbmod C13) */ && !curesMid(b.M(pk)) && !(tg >= 0 && curesMid(b.M(tg))) && (h->frd.move[move.id] & FF_DFM) && deferOK(b, pk, tg, move); st.critMore = st.critOn;
    if (st.critOn) { int32_t C[6] = {1}; for (int j = 1; j <= st.k; j++) C[j] = C[j - 1] * (st.k - j + 1) / j; int32_t s = 0; for (int j = st.k; j >= 0; j--) { int32_t t = C[j]; for (int i = 0; i < st.k - j; i++) t *= den - 1; s += t; st.tail[j] = s; } } }
  if (!st.critOn || st.critTg != tg) return -1;
  if (!st.critMore) return 0;
  st.critMore = b.draw(DK_CHANCE, 2, -st.tail[(int)move.hit], st.tail[move.hit - 1]) == 0; return st.critMore ? 1 : 0;
}
static int deferHit(Battle& b, int base, int pk, int tg, ActiveMove& move, bool suppress) {
  Battle::Dfr& st = b.dfr; RunHooks* h = b.hooks;
  if (move.hit == 1) { st.on = !move.lastHit && deferOK(b, pk, tg, move); st.sec = st.on && hasSec(move); st.tg = (int8_t)tg; st.n = 0; }
  if (!st.on || st.tg != tg) return INT32_MIN;
  if (st.n != move.hit - 1 || st.n >= 5) { b.errors++; b.unsupported = "multi-hit deferral out of step"; st.on = false; return INT32_MIN; }
  const int f0 = h->forcing;
  for (int v = 0; v < 16; v++) { h->forcing = v; st.tab[st.n][v] = (int16_t)modifyDamage(b, base, pk, tg, move, true, v); }
  h->forcing = f0; st.n++;
  int k = -1, p0 = h->pos, nv = 0; std::vector<int> vals;
  if (move.lastHit) {   // the convolution of the hits' extra damage (roll value minus the lowest), as prove.js: distinct totals, highest first
    std::vector<double> cnt(1, 1.0);
    for (int j = 0; j < st.n; j++) { int mx = 0; for (int v = 0; v < 16; v++) mx = std::max(mx, st.tab[j][v] - st.tab[j][15]);
      std::vector<double> nx(cnt.size() + mx, 0.0); for (size_t x = 0; x < cnt.size(); x++) if (cnt[x] != 0) for (int v = 0; v < 16; v++) nx[x + st.tab[j][v] - st.tab[j][15]] += cnt[x]; cnt.swap(nx); }
    for (int x = (int)cnt.size() - 1; x >= 0; x--) if (cnt[x] != 0) vals.push_back(x);
    nv = (int)vals.size(); if (nv > 4096) { b.errors++; b.unsupported = "multi-hit total: more than 4096 values"; st.on = false; return INT32_MIN; }
    const int at = h->len; h->put(O_DIEW); h->put(nv); h->put(st.n); for (int i = 0; i < nv; i++) h->put((int32_t)cnt[vals[i]]); for (int i = 0; i < nv; i++) h->put(vals[i]);
    k = b.draw(DK_ROLL, nv, -3, at + 1);
  }
  int res = modifyDamage(b, base, pk, tg, move, suppress, 15);
  if (k < 0) return res;
  st.on = false;
  const int t = h->lastT; auto dmg = [&](int i) { return res + vals[i]; };
  if (h->evOn && t < 0) { const int lo = t <= -300 ? (-t - 300) >> 12 : (-t - 2) >> 4, hi = t <= -300 ? (-t - 300) & 4095 : (-t - 2) & 15;
    h->put(O_ROLL); h->put(hkIdx(h, tg)); h->put(hkIdx(h, pk)); int8_t pt = h->frd.abilityPinchType[b.M(pk).ability]; h->put(pt >= 0 && pt == move.type ? 1 : 0);
    h->put(p0); h->put(dmg(hi)); h->put(dmg(k)); h->put(dmg(hi)); h->put(dmg(lo));
    h->put(h->model ? hi - lo + 1 : -1); if (h->model) for (int i = lo; i <= hi; i++) h->put(dmg(i)); }
  return dmg(k);
}
// rnbmod romSpreadCount (C29 / C30): the ROM's GetMoveTargetCount with its partner bug (P(b) = battler 1, but P(2) = 0 unless one of p1's mons
// fainted this turn or to this very move)
static int romSpreadCount(const Battle& b, int atk, int def, const ActiveMove& move) {
  if (move.target != TG_ALLADJFOES && move.target != TG_ALLADJ) return 1;
  auto alive = [&](int bid) { const int r = b.monAtBid(bid); if (r < 0 || b.M(r).fainted || b.M(r).hp <= 0 || (b.rnbDying >> bid & 1)) return 0; return r == atk && move.selfdestruct == 1 ? 0 : 1; };
  const bool p1Faint = b.side[0].retal2 || (b.rnbDying & 5);
  auto P = [&](int bid) { return bid != 2 || p1Faint ? 1 : 0; };
  return alive(b.bid(def)) + alive(P(b.bid(def))) + (move.target == TG_ALLADJ ? alive(P(b.bid(atk))) : 0);
}
int modifyDamage(Battle& b, int baseDamage, int pokemon, int target, ActiveMove& move, bool suppress, int forceRoll, int* randBase) {   // rnbmod replacement
  (void)suppress;
  int type = move.type;
  baseDamage += 2;
  if (b.dbl() && romSpreadCount(b, pokemon, target, move) >= 2) baseDamage = b.modifyF(baseDamage, 0.75);
  if (move.pbond && move.hit > 1) baseDamage = b.modifyF(baseDamage, 0.25);   // Parental Bond
  { Relay r = runEvent(b, E_WeatherModifyDamage, pokemon, target, effMove(move.id), Relay::num(baseDamage), false, true); if (r.k == Relay::NUM) baseDamage = (int)r.n; }
  bool isCrit = move.crit[target];
  if (isCrit) baseDamage = (int)Battle::trunc(baseDamage * 1.5);
  // randomizer
  if (randBase) *randBase = baseDamage;
  { int roll; if (forceRoll >= 0) roll = forceRoll; else { b.rolling = true; roll = b.random(16); b.rolling = false; }
    baseDamage = (int)Battle::trunc(Battle::trunc((double)baseDamage * (100 - roll)) / 100.0); }
  if (type != 0) {
    double stab = 1; if (move.forceSTAB || hasType(b, pokemon, type)) stab = 1.5;
    Relay r = runEvent(b, E_ModifySTAB, pokemon, target, effMove(move.id), Relay::num(stab)); if (r.k == Relay::NUM) stab = r.n;
    baseDamage = b.modifyF(baseDamage, stab);
  }
  int typeMod = runEffectiveness(b, target, move);
  typeMod = std::max(-6, std::min(6, typeMod));
  move.typeMod[target] = (int8_t)typeMod;
  if (typeMod > 0) for (int i = 0; i < typeMod; i++) baseDamage *= 2;
  if (typeMod < 0) baseDamage = b.modify(baseDamage, 4096 >> -typeMod, 4096);
  if (isCrit && !suppress) hkLog(b, LG_CRIT, target);   // rnbmod modifyDamage: B.add('-crit', target)
  if (b.M(pokemon).status == C_BRN && move.category == PHYSICAL && !hasAbility(b, pokemon, A_GUTS) && move.id != M_FACADE) baseDamage = b.modifyF(baseDamage, 0.5);
  { Relay r = runEvent(b, E_ModifyDamage, pokemon, target, effMove(move.id), Relay::num(baseDamage)); if (r.k == Relay::NUM) baseDamage = (int)r.n; else if (!r.truthy()) baseDamage = 0; }
  if (!baseDamage) return 1;
  return (int)(((uint32_t)baseDamage) % 65536);
}
static int basePowerCallback(Battle& b, int source, int target, const ActiveMove& move) {
  switch (move.id) {
    case M_WAKEUPSLAP: return (b.M(target).status == C_SLP || hasAbility(b, target, A_COMATOSE)) ? move.basePower * 2 : move.basePower;
    case M_LOWKICK: case M_GRASSKNOT: { int w = getWeight(b, target); return w >= 2000 ? 120 : w >= 1000 ? 100 : w >= 500 ? 80 : w >= 250 ? 60 : w >= 100 ? 40 : 20; }
    case M_HEAVYSLAM: case M_HEATCRASH: { const int tw = getWeight(b, target), pw = getWeight(b, source);
      return pw >= tw * 5 ? 120 : pw >= tw * 4 ? 100 : pw >= tw * 3 ? 80 : pw >= tw * 2 ? 60 : 40; }
    case M_ASSURANCE: return target >= 0 && b.M(target).rnbMoveHitTurn == b.turn ? move.basePower * 2 : move.basePower;   // rnbmod S110: hit by a move this turn
    case M_BOLTBEAK: case M_FISHIOUSREND: return target >= 0 && (b.M(target).newlySwitched || willMove(b, target) >= 0) ? move.basePower * 2 : move.basePower;
    case M_FLAIL: case M_REVERSAL: { const Mon& p = b.M(source); const int r = std::max((int)std::floor(p.hp * 48.0 / p.maxhp), 1);
      return r < 2 ? 200 : r < 5 ? 150 : r < 10 ? 100 : r < 17 ? 80 : r < 33 ? 40 : 20; }
    case M_TRIPLEKICK: if (move.multiOver == 0 && !move.noMultiAcc) return move.basePower; return 10 * move.hit;
    case M_TRIPLEAXEL: if (move.multiOver == 0 && !move.noMultiAcc) return move.basePower; return 20 * move.hit;
    case M_ACROBATICS: return b.M(source).item ? move.basePower : move.basePower * 2;   // x2 without a held item (the raw item: Klutz / Embargo do not count)
    case M_HEX: return target >= 0 && (b.M(target).status || hasAbility(b, target, A_COMATOSE)) ? move.basePower * 2 : move.basePower;
    case M_STOREDPOWER: case M_POWERTRIP: { int pb = 0; for (int i = 0; i < 7; i++) if (b.M(source).boosts[i] > 0) pb += b.M(source).boosts[i]; return move.basePower + 20 * pb; }   // positiveBoosts()
    case M_STOMPINGTANTRUM: return b.M(source).rnbLMF ? move.basePower * 2 : move.basePower;   // rnbmod R5 S198: the ROM's lastMoveFailed (__rnbLMF)
    case M_ERUPTION: case M_WATERSPOUT: {   // move.basePower * hp / maxhp (rnbmod's spread HP cut is doubles only); getDamage's clampIntRange(bp, 1) floors it
      double bp = (double)move.basePower * b.M(source).hp / b.M(source).maxhp; return bp > 0 ? std::max(1, (int)std::floor(bp)) : 0; }
    case M_RETURN: case M_FRUSTRATION: return 102;
    case M_ECHOEDVOICE: { const EffState* st = getPseudo(b, M_ECHOEDVOICE); return st ? move.basePower * (int)st->multiplier : move.basePower; }
    case M_PUNISHMENT: { int k = 0; for (int i = 0; i < 7; i++) k += std::max<int>(0, b.M(target).boosts[i]); return std::min(200, 60 + 20 * k); }
    case M_FURYCUTTER: { const Vid v = (Vid)(VMOVE | M_FURYCUTTER); if (!hasVol(b, source, v) || move.hit == 1) addVolatile(b, source, v); const EffState* st = getVol(b, source, v); return std::max(1, std::min(160, move.basePower * (st ? (int)st->multiplier : 1))); }
    case M_BEATUP: { if (move.iAlly >= move.nAllies) { b.errors++; b.unsupported = "Beat Up: more hits than mons"; return 1; } const Mon& a = b.M(move.allies[move.iAlly++]); return 5 + DEX.species[a.setForm ? a.setForm : a.baseSpecies].baseAtk / 10; }
    case M_ROUND: return move.sourceEffect.k == EK_MOVE && move.sourceEffect.id == M_ROUND ? move.basePower * 2 : move.basePower;
    case M_GRASSPLEDGE: case M_WATERPLEDGE: case M_FIREPLEDGE: { const EffRef o = move.sourceEffect; return o.k == EK_MOVE && o.id != move.id && (o.id == M_GRASSPLEDGE || o.id == M_WATERPLEDGE || o.id == M_FIREPLEDGE) ? 150 : move.basePower; }
    case M_RISINGVOLTAGE: return isTerrain(b, M_ELECTRICTERRAIN) && isGrounded(b, target) > 0 ? move.basePower * 2 : move.basePower;
    case M_GYROBALL: { const int ps = getStatSpe(b, source); const double p = ps ? std::floor(25.0 * getStatSpe(b, target) / ps) + 1 : 1; return p > 150 ? 150 : (int)p; }
    case M_ELECTROBALL: { const int ts = getStatSpe(b, target); const int q = ts ? getStatSpe(b, source) / ts : 0; static const int BP[5] = {40, 60, 80, 120, 150}; return BP[std::min(q, 4)]; }
    case M_REVENGE: case M_AVALANCHE: {   // rnbmod S115: x2 when the last physical or the last special attacker of this turn is the target (mon or slot)
      const Mon& p = b.M(source); const int slot = b.bid(target); bool hit = false;
      for (auto& a : p.atkBy) if (a.src >= 0 && (a.src == target || a.slot == slot)) hit = true;
      return hit ? move.basePower * 2 : move.basePower; }
    case M_WRINGOUT: case M_CRUSHGRIP: return std::max(1, 120 * b.M(target).hp / b.M(target).maxhp);   // rnbmod S241
    case M_SMELLINGSALTS: return b.M(target).status == C_PAR ? move.basePower * 2 : move.basePower;
    case M_WATERSHURIKEN: return move.basePower;   // (+5 for Ash-Greninja with Battle Bond: neither exists here)
    case M_PURSUIT: return (b.M(target).beingCalledBack || b.M(target).switchFlag) ? move.basePower * 2 : move.basePower;
    case M_PAYBACK: {   // x2 unless the target came in this turn or still has its move queued (queue.willMove: a 'move' action, not fainted)
      bool willMove = false; if (!b.M(target).fainted) for (int i = 0; i < b.nq; i++) if (b.queue[i].choice == CH_MOVE && b.queue[i].pokemon == target) willMove = true;
      return (b.M(target).newlySwitched || willMove) ? move.basePower : move.basePower * 2; }
    case M_ROLLOUT: {   // moves.js rollout: 30 x 2^contactHitCount once rolling; each hit (not asleep) counts and keeps the lock 2 more turns (to 5 hits)
      int bp = move.basePower; EffState* rd = getVol(b, source, (Vid)(VMOVE | M_ROLLOUT));
      if (rd && rd->hitCount) bp *= 1 << rd->contactHitCount;
      if (rd && b.M(source).status != C_SLP) { rd->hitCount++; rd->contactHitCount++; if (rd->hitCount < 5) rd->duration = 2; }
      if (hasVol(b, source, (Vid)(VMOVE | M_DEFENSECURL))) bp *= 2;
      return bp; }
    default: (void)source; return move.basePower;
  }
}
bool hasBasePowerCallback(MoveId id) { return id == M_ECHOEDVOICE || id == M_BEATUP || id == M_PUNISHMENT || id == M_FURYCUTTER || id == M_ROUND || id == M_GRASSPLEDGE || id == M_WATERPLEDGE || id == M_FIREPLEDGE || id == M_WAKEUPSLAP || id == M_LOWKICK || id == M_PURSUIT || id == M_ROLLOUT || id == M_GRASSKNOT || id == M_STOREDPOWER || id == M_STOMPINGTANTRUM ||
  id == M_ERUPTION || id == M_WATERSPOUT || id == M_PAYBACK || id == M_ACROBATICS || id == M_HEX || id == M_HEAVYSLAM || id == M_HEATCRASH || id == M_TRIPLEKICK || id == M_TRIPLEAXEL || id == M_ASSURANCE || id == M_BOLTBEAK || id == M_FISHIOUSREND || id == M_FLAIL || id == M_REVERSAL ||
  id == M_RETURN || id == M_FRUSTRATION || id == M_GYROBALL || id == M_ELECTROBALL || id == M_REVENGE || id == M_AVALANCHE || id == M_WRINGOUT || id == M_CRUSHGRIP || id == M_SMELLINGSALTS || id == M_WATERSHURIKEN || id == M_POWERTRIP || id == M_RISINGVOLTAGE; }
// rnbmod's Metal Burst pick: the last physical, else the last special hit of this turn whose battler slot now holds a live foe (index in atkBy, -1)
static int metalBurstPick(const Battle& b, int r) { const Mon& p = b.M(r);
  for (int k = 0; k < 2; k++) if (p.atkBy[k].src >= 0) { const int o = b.monAtBid(p.atkBy[k].slot); if (o >= 0 && o / 6 != r / 6 && b.M(o).hp > 0 && !b.M(o).fainted) return k; }
  return -1; }
bool hasDamageCallback(MoveId id) { return id == M_SUPERFANG || id == M_COUNTER || id == M_MIRRORCOAT || id == M_ENDEAVOR || id == M_NATURESMADNESS || id == M_FINALGAMBIT || id == M_PSYWAVE || id == M_METALBURST; }   // the ported damageCallbacks (the capability check refuses the others)
static int getDamage0(Battle& b, int source, int target, ActiveMove& move, bool suppress, bool* undefinedOut) {
  *undefinedOut = false;
  if (move.rnbStop && move.hit > 1) return -1;   // rnbmod D028
  if (!runImmunityType(b, target, move.type, !suppress, move.ignoreImmunity, DEX.moves[move.id].ignoreImmunityTypes | (move.scrappy ? 1u << T_FIGHTING | 1u << T_NORMAL : 0))) return -1;   // false
  if (DEX.moves[move.id].ohko) return b.M(target).maxhp;
  if (move.id == M_FINALGAMBIT) { const int d = b.M(source).hp; pokemonFaint(b, source, -1, EffRef()); return d; }
  if (move.id == M_PSYWAVE) return std::max(1, b.random(50, 151) * b.M(source).level / 100);
  if (move.id == M_METALBURST) { const int k = metalBurstPick(b, source); return k < 0 ? 0 : std::max(1, (int)std::floor(b.M(source).atkBy[k].dmg * 150 / 100.0)); }
  if (move.id == M_SUPERFANG || move.id == M_NATURESMADNESS) return std::max(1, (int)std::floor(b.M(target).hp / 2.0));
  if (move.id == M_ENDEAVOR) return b.M(target).hp - b.M(source).hp;   // damageCallback: target.getUndynamaxedHP() - pokemon.hp
  if (move.id == M_COUNTER || move.id == M_MIRRORCOAT) { const EffState* st = getVol(b, source, (Vid)(VMOVE | move.id)); return !st ? 0 : st->totalDamage ? st->totalDamage : 1; }   // damageCallback   // damageCallback: clampIntRange(target.getUndynamaxedHP() / 2, 1)
  if (move.fixedDamage >= 0) return move.fixedDamage;
  { const MoveData& fd = DEX.moves[move.id]; if (fd.damageLevel) return b.M(source).level; if (fd.damageValue > 0) return fd.damageValue; }   // move.damage (after damageCallback, as Showdown)
  int basePower = move.basePower;
  if (hasBasePowerCallback(move.id)) basePower = basePowerCallback(b, source, target, move);
  if (!basePower) { *undefinedOut = true; return 0; }
  basePower = std::max(1, basePower);
  int critRatio = (int)numEvent(b, E_ModifyCritRatio, source, target, effMove(move.id), move.critRatio);
  critRatio = std::max(0, std::min(4, critRatio));
  static const int critMult[5] = {0, 24, 8, 2, 1};
  bool crit = DEX.moves[move.id].willCrit == 1;
  // the checker: a crit against Shell / Battle / Magma Armor (the raw ability) is no crit, so there is no die for it (prove.js NOCRIT)
  const AbilityId rawAb = b.M(target).ability; const bool noCrit = b.hooks && b.hooks->forcing < 0 && (rawAb == A_SHELLARMOR || rawAb == A_BATTLEARMOR || rawAb == A_MAGMAARMOR);
  if (DEX.moves[move.id].willCrit < 0 && !noCrit) { if (critRatio) { const int den = critMult[critRatio] == 24 ? 16 : critMult[critRatio], cd = den > 1 ? critDie(b, source, target, move, den) : -1; crit = cd >= 0 ? cd == 1 : b.randomChance(1, critMult[critRatio]); } }
  if (crit) { Relay c = runEvent(b, E_CriticalHit, target, -1, effMove(move.id), Relay::undef()); crit = c.truthy();
    if (crit && (rawAb == A_SHELLARMOR || rawAb == A_BATTLEARMOR || rawAb == A_MAGMAARMOR) && ignoringAbility(b, target)) crit = false; }   // S301: Gastro Acid (Neutralizing Gas) does not lift the block
  move.crit[target] = crit;
  { Relay r = runEvent(b, E_BasePower, source, target, effMove(move.id), Relay::num(basePower), true); basePower = r.k == Relay::NUM ? (int)r.n : (r.truthy() ? basePower : 0); }
  if (!basePower) return 0;
  basePower = std::max(1, basePower);
  int level = b.M(source).level;
  bool phys = move.category == PHYSICAL;
  const MoveData& dm = DEX.moves[move.id];
  int attacker = dm.offenseFromTarget ? target : source;   // overrideOffensivePokemon 'target': the target's stat and boosts (statUser = the source)
  int atkStat = dm.atkStatOverride >= 0 ? dm.atkStatOverride : (phys ? ATK : SPA), defStat = dm.defStatOverride >= 0 ? dm.defStatOverride : (phys ? DEF : SPD);   // (Body Press: the attacker's Def and Def stages; the Modify event stays ModifyAtk, below)
  if (dm.atkStatOverride >= 0 && b.npseudo && (atkStat == DEF || atkStat == SPD) && hasPseudo(b, M_WONDERROOM)) atkStat = atkStat == DEF ? SPD : DEF;   // Wonder Room's onModifyMove
  int atkB = b.M(attacker).boosts[atkStat], defB = b.M(target).boosts[defStat];
  if (crit) { if (atkB < 0) atkB = 0; if (defB > 0) defB = 0; }
  if (DEX.moves[move.id].ignoreDefensive) defB = 0;
  int attack = calculateStat(b, attacker, atkStat, atkB, source);
  int defense;
  if (move.id == M_EXPLOSION || move.id == M_SELFDESTRUCT || move.id == M_MISTYEXPLOSION) {   // rnbmod C15: the ROM halves the RAW Def / SpD
    Mon& t = b.M(target); const int d0 = t.stats[DEF], s0 = t.stats[SPD];                 // (storedStats >> 1 during getDamage), before the stages
    t.stats[DEF] = d0 >> 1; t.stats[SPD] = s0 >> 1; defense = calculateStat(b, target, defStat, defB, target); t.stats[DEF] = d0; t.stats[SPD] = s0;
  } else defense = calculateStat(b, target, defStat, defB, target);
  int aStat = move.category == PHYSICAL ? ATK : SPA;   // getCategory(move): dex.moves.get(activeMove) is the active move itself (Shell Side Arm's category)
  attack = (int)numEvent(b, aStat == ATK ? E_ModifyAtk : E_ModifySpA, source, target, effMove(move.id), attack);
  defense = (int)numEvent(b, defStat == DEF ? E_ModifyDef : E_ModifySpD, target, source, effMove(move.id), defense);
  uint32_t base = Battle::trunc(Battle::trunc(Battle::trunc(Battle::trunc(2.0 * level / 5 + 2) * (double)basePower * attack) / defense) / 50.0);
  if (b.hooks && b.hooks->frd.defer && move.hit >= 1 && (b.hooks->frd.move[move.id] & FF_DFM)) { int r = deferHit(b, (int)base, source, target, move, suppress); if (r != INT32_MIN) return r; }
  return b.hooks ? hkModifyDamage(b, (int)base, source, target, move, suppress) : modifyDamage(b, (int)base, source, target, move, suppress, -1);
}

void relicSongTarget(Battle& b, int r, ActiveMove& m);   // eff_moves.cpp
int getDamage(Battle& b, int source, int target, ActiveMove& move, bool suppress, bool* undefinedOut) {
  const int d = getDamage0(b, source, target, move, suppress, undefinedOut);
  if (move.id == M_RELICSONG && d >= 0 && !*undefinedOut) relicSongTarget(b, source, move);
  if (move.id == M_PHOTONGEYSER && d >= 0 && !*undefinedOut) {   // rnbmod S204: the category check comes after the calculation
    const Mon& m = b.M(source); auto st = [&](int k) { const int s = m.boosts[k]; return (int)std::floor((double)m.stats[k] * (s >= 0 ? 2 + s : 2) / (s >= 0 ? 2 : 2 - s)); };
    b.rnbSwapCat = st(SPA) >= st(ATK); move.category = b.rnbSwapCat ? PHYSICAL : SPECIAL; }
  return d; }

// ---------------------------------------------------------------- hit steps
static int combineRank(const Relay& r) { switch (r.k) { case Relay::UNDEF: return 0; case Relay::STR: return 1; case Relay::NUL: case Relay::OBJ: return 2; case Relay::FALSE_: case Relay::TRUE_: return 3; case Relay::NUM: return 4; } return 0; }
static Relay combineResults(const Relay& l, const Relay& r) {
  if (combineRank(l) > combineRank(r)) return l;
  if (l.truthy() && !r.truthy() && !(r.k == Relay::NUM && r.n == 0)) return l;
  if (l.k == Relay::NUM && r.k == Relay::NUM) return Relay::num(l.n + r.n);
  return r;
}
static int romAccuracy(Battle& b, int pokemon, int target, const ActiveMove& move) {   // rnbmod ROM accuracy
  static const int ACCT[13][2] = {{33, 100}, {36, 100}, {43, 100}, {50, 100}, {60, 100}, {75, 100}, {1, 1}, {133, 100}, {166, 100}, {2, 1}, {233, 100}, {133, 50}, {3, 1}};
  Mon& u = b.M(pokemon); Mon& t = b.M(target);
  AbilityId ab = ignoringAbility(b, pokemon) ? u.ability : u.ability, dab = t.ability;   // getAbility(): raw id
  int acc = u.boosts[ACC], eva = t.boosts[EVA];
  if (ab == A_UNAWARE || ab == A_KEENEYE || move.ignoreEvasion) eva = 0;
  if (dab == A_UNAWARE) acc = 0;
  if (t.nvol && (hasVol(b, target, (Vid)(VMOVE | M_FORESIGHT)) || hasVol(b, target, (Vid)(VMOVE | M_MIRACLEEYE)))) eva = 0;
  int buff = acc - eva; buff = std::max(-6, std::min(6, buff));
  int mAcc = move.accuracy;
  if (dab == A_WONDERSKIN && move.category == STATUS && mAcc > 50) mAcc = 50;
  int c = (int)std::floor((double)ACCT[buff + 6][0] * mAcc / ACCT[buff + 6][1]);
  if (ab == A_COMPOUNDEYES) c = c * 130 / 100; else if (ab == A_VICTORYSTAR) c = c * 110 / 100;
  if (b.dbl()) for (int p = 0; p < 2; p++) { const int al = b.activeRef(pokemon / 6, p); if (al >= 0 && al != pokemon && b.M(al).hp > 0 && hasAbility(b, al, A_VICTORYSTAR)) c = c * 110 / 100; }   // (a benched Future Sight user: both)
  if (dab == A_SANDVEIL && b.weather == C_SANDSTORM) c = c * 80 / 100; else if (dab == A_SNOWCLOAK && b.weather == C_HAIL) c = c * 80 / 100;
  if (dab == A_TANGLEDFEET && hasVol(b, target, C_CONFUSION)) c = c * 50 / 100;
  if (ab == A_HUSTLE && move.category == PHYSICAL) c = c * 80 / 100;
  if (hasItem(b, target, I_BRIGHTPOWDER) || hasItem(b, target, I_LAXINCENSE)) c = c * 90 / 100;
  if (hasItem(b, pokemon, I_WIDELENS)) c = c * 110 / 100;
  else if (hasItem(b, pokemon, I_ZOOMLENS) && willMove(b, target) < 0) c = c * 120 / 100;
  if (b.npseudo && hasPseudo(b, M_GRAVITY)) c = c * 5 / 3;
  return c;
}
static bool accuracyOne(Battle& b, int pokemon, int target, ActiveMove& move) {
  // rnbmod ROM accuracy (numeric accuracy) -> Showdown's step with the accuracy fixed; accuracy true -> Showdown's step
  b.activeTarget = (int8_t)target;
  bool isTrue = move.accuracy == 0 || DEX.moves[move.id].ohko;
  int accuracy;
  if (DEX.moves[move.id].ohko) {   // battle-actions.js: 30 (Sheer Cold from a non-Ice type: 20) + the level difference; a higher-level target, or an Ice type under Sheer Cold, is immune
    accuracy = 30; bool semi = false; for (MoveId v : {M_FLY, M_BOUNCE, M_DIG, M_DIVE, M_PHANTOMFORCE, M_SHADOWFORCE, M_SKYDROP}) semi |= hasVol(b, target, (Vid)(VMOVE | v));
    const bool ice = move.id == M_SHEERCOLD;
    if (!semi) { if (ice && !hasType(b, pokemon, T_ICE)) accuracy = 20;
      if (b.M(pokemon).level >= b.M(target).level && !(ice && hasType(b, target, T_ICE))) accuracy += b.M(pokemon).level - b.M(target).level;
      else { b.logImmune++; lxImmune(b, target); return false; } }
    const Relay r = runEvent(b, E_Accuracy, target, pokemon, effMove(move.id), Relay::num(accuracy)); if (r.k == Relay::TRUE_) return true;
    accuracy = r.k == Relay::NUM ? (int)r.n : 100;
  } else
  if (!isTrue) {
    accuracy = romAccuracy(b, pokemon, target, move);
    // Accuracy event (no ModifyAccuracy handlers run in the ROM path); always hits: gen 8 Toxic from a Poison type, a self status move
    if (move.id == M_TOXIC && hasType(b, pokemon, T_POISON)) return true;
    if (move.target == TG_SELF && move.category == STATUS) return true;
    Relay r = runEvent(b, E_Accuracy, target, pokemon, effMove(move.id), Relay::num(accuracy));
    if (r.k == Relay::TRUE_) return true;
    accuracy = r.k == Relay::NUM ? (int)r.n : accuracy;
  } else {
    Relay r = runEvent(b, E_ModifyAccuracy, target, pokemon, effMove(move.id), Relay::t());
    if (!(move.target == TG_SELF && move.category == STATUS) && !(move.id == M_TOXIC && hasType(b, pokemon, T_POISON))) { r = runEvent(b, E_Accuracy, target, pokemon, effMove(move.id), r); }
    else r = Relay::t();
    if (r.k == Relay::TRUE_) return true;
    accuracy = r.k == Relay::NUM ? (int)r.n : 100;
  }
  if (!b.randomChance(accuracy, 100)) { if (move.smartTarget) move.smartTarget = false; else { b.logMiss++; b.trace1("-miss " + monName(b, pokemon)); if (!move.spreadHit) lxAttr(b, LA_MISS); lxMiss(b, pokemon, target); }
    if (!DEX.moves[move.id].ohko && hasItem(b, pokemon, I_BLUNDERPOLICY) && useItem(b, pokemon)) { Boosts bo; bo.add(SPE, 2); battleBoost(b, bo, pokemon, -1, EffRef(), false, false, true, false, false); }
    return false; }
  return true;
}
static bool isAbsorber(Battle& b, int t, int type) {
  AbilityId a = b.M(t).ability;
  int at = 0; switch (a) { case A_VOLTABSORB: case A_MOTORDRIVE: case A_LIGHTNINGROD: at = T_ELECTRIC; break; case A_WATERABSORB: case A_DRYSKIN: case A_STORMDRAIN: at = T_WATER; break;
    case A_SAPSIPPER: at = T_GRASS; break; case A_FLASHFIRE: at = T_FIRE; break; default: break; }
  return at && at == type;
}
// one hit step over the targets: in/out arrays (Relay per target); returns false if the step returns undefined (no filtering)
static bool stepAccuracy(Battle& b, int pokemon, ActiveMove& move, int* tg, int n, Relay* res) {
  // rnbmod S302 status precheck -> __rnbAccDone pass-through -> ROM accuracy
  bool statusMove = move.category == STATUS && (DEX.moves[move.id].status == C_SLP || DEX.moves[move.id].status == C_PSN || DEX.moves[move.id].status == C_TOX ||
    DEX.moves[move.id].status == C_BRN || DEX.moves[move.id].status == C_PAR);
  int nrest = 0;
  for (int i = 0; i < n; i++) {
    int t = tg[i];
    bool pre = statusMove && t != pokemon && (b.M(t).status || (hasVol(b, t, V_SUBSTITUTE) && !(move.flags & F_BYPASSSUB) && !move.infiltrates));
    if (pre) { res[i] = Relay::f(); continue; }
    nrest++;
    if (b.activeMove.rnbAccDone & (1u << b.bid(t))) { res[i] = Relay::t(); continue; }
    res[i] = Relay::b(accuracyOne(b, pokemon, t, move));
  }
  if (statusMove && nrest == 0) { b.trace1("-fail " + monName(b, pokemon)); lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); }
  return true;
}
static bool stepTryHit(Battle& b, int pokemon, ActiveMove& move, int* tg, int n, Relay* res) {
  // rnbmod chain (outermost first): absorb accuracy pre-roll (S122), then powder immunity before TryHit, then Showdown's runEvent('TryHit')
  if (move.id == M_THUNDERWAVE && n == 1 && tg[0] != pokemon) {   // S134: no absorbing on a target the move does not affect, nor a Speed / SpA boost for an Electric type
    const int t = tg[0]; const AbilityId a = b.M(t).ability; const bool el = hasType(b, t, T_ELECTRIC), gr = hasType(b, t, T_GROUND);
    if ((el && (a == A_LIGHTNINGROD || a == A_MOTORDRIVE)) || (gr && (isAbsorber(b, t, T_ELECTRIC) || isAbsorber(b, t, T_WATER) || isAbsorber(b, t, T_GRASS) || isAbsorber(b, t, T_FIRE)))) {
      b.logImmune++; lxImmune(b, t); res[0] = Relay::f(); return true; } }
  bool accTrue = move.accuracy == 0 || DEX.moves[move.id].ohko || hasAbility(b, pokemon, A_MOLDBREAKER) || hasAbility(b, pokemon, A_TERAVOLT) || hasAbility(b, pokemon, A_TURBOBLAZE);
  bool miss[4] = {};
  if (!accTrue) for (int i = 0; i < n; i++) { int t = tg[i];
    if (t != pokemon && isAbsorber(b, t, move.type) && !hasVol(b, t, V_SUBSTITUTE)) {
      Relay r1; int one = t; stepAccuracy(b, pokemon, move, &one, 1, &r1);
      b.activeMove.rnbAccDone |= (uint8_t)(1u << b.bid(t));
      miss[i] = !r1.truthy();
    } }
  int rest[4]; int nr = 0;
  for (int i = 0; i < n; i++) {
    if (miss[i]) continue;
    int t = tg[i];
    if ((move.flags & F_POWDER) && !move.hasBounced && t != pokemon && statusTypeImmune(b, t, "powder")) { b.logImmune++; lxImmune(b, t); continue; }
    rest[nr++] = i;
  }
  int sub[4], idx[4], ns = 0; for (int k = 0; k < nr; k++) { int i = rest[k]; sub[ns] = tg[i]; idx[ns++] = i; }
  Relay rr[4];
  if (ns) {
    runEventArr(b, E_TryHit, sub, ns, pokemon, effMove(move.id), rr, false);
    bool anyTrue = false, anyFalse = false; for (int k = 0; k < ns; k++) { anyTrue |= rr[k].k == Relay::TRUE_; anyFalse |= rr[k].k == Relay::FALSE_; }
    if (!anyTrue && anyFalse) { b.trace1("-fail " + monName(b, pokemon)); lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); }
    for (int k = 0; k < ns; k++) if (!rr[k].truthy() && rr[k].k != Relay::STR) rr[k] = Relay::f();   // NOT_FAIL stays
  }
  for (int i = 0; i < n; i++) res[i] = Relay::f();
  for (int k = 0; k < ns; k++) res[idx[k]] = rr[k];
  // rnbmod r6absrec (ABS_REC): a recoil move a Flash Fire target absorbs still costs the user recoil of the last gHpDealt (Lightning Rod / Sap
  // Sipper: MoveStatDrain, none), and the recoil-with-status script rolls its status on the absorber
  if (DEX.moves[move.id].recoilN && n == 1 && !res[0].truthy() && b.M(pokemon).hp > 0) {
    const int t = tg[0], sv = b.rnbHpDealt; const MoveData& d = DEX.moves[move.id];
    if (t >= 0 && t != pokemon && b.M(t).ability == A_FLASHFIRE && move.type == T_FIRE && sv > 0 && !hasAbility(b, pokemon, A_MOLDBREAKER) && !hasAbility(b, pokemon, A_TERAVOLT) && !hasAbility(b, pokemon, A_TURBOBLAZE)) {
      const int dmg = std::max(1, (int)std::floor(sv / std::round((double)d.recoilD / d.recoilN)));
      if (!hasAbility(b, pokemon, A_ROCKHEAD)) battleDamage(b, dmg, pokemon, pokemon, {EK_PSEUDO, PS_RECOIL}, false, true, true, true);
      const SecData* sec = nullptr; if (d.hasSecondaries && !move.secondariesDeleted) for (auto& x : d.secondaries) if (x.status) { sec = &x; break; }
      if (b.M(t).hp && sec && b.random(100) < sec->chance * move.chanceMul) trySetStatus(b, t, sec->status, pokemon, effMove(move.id)); } }
  if (move.id == M_STEELROLLER) for (int i = 0; i < n; i++) { const int t = tg[i]; if (t < 0 || res[i].truthy()) continue;   // rnbmod: a Protect does not save the terrain from Steel Roller
    for (MoveId v : {M_PROTECT, M_KINGSSHIELD, M_SPIKYSHIELD, M_BANEFULBUNKER, M_OBSTRUCT, M_DETECT}) if (hasVol(b, t, (Vid)(VMOVE | v))) { clearTerrain(b); break; } }
  // rnbmod: Spirit Shackle / Anchor Shot into a Protect still trap the target
  if (move.id == M_SPIRITSHACKLE || move.id == M_ANCHORSHOT) for (int i = 0; i < n; i++) { const int t = tg[i]; if (t < 0 || res[i].truthy()) continue;
    for (MoveId v : {M_PROTECT, M_KINGSSHIELD, M_SPIKYSHIELD, M_BANEFULBUNKER, M_OBSTRUCT, M_DETECT}) if (hasVol(b, t, (Vid)(VMOVE | v))) { addVolatileLinked(b, t, C_TRAPPED, pokemon, effMove(move.id), C_TRAPPER); break; } }
  return true;
}
void breakScreens(Battle& b, int s);
static bool stepTypeImmunity(Battle& b, int pokemon, ActiveMove& move, int* tg, int n, Relay* res) {
  if (move.ignoreImmunity < 0) move.ignoreImmunity = move.category == STATUS ? 1 : 0;
  for (int i = 0; i < n; i++) res[i] = Relay::b(runImmunityType(b, tg[i], move.type, true, move.ignoreImmunity, DEX.moves[move.id].ignoreImmunityTypes | (move.scrappy ? 1u << T_FIGHTING | 1u << T_NORMAL : 0)));
  // rnbmod ROM-DIFF C10: Brick Break / Psychic Fangs into a type-immune target still shatter its side's screens (not through a Protect volatile)
  if (move.id == M_BRICKBREAK || move.id == M_PSYCHICFANGS) for (int i = 0; i < n; i++) {
    const int t = tg[i]; if (res[i].k != Relay::FALSE_ || t < 0) continue;
    bool prot = false; for (MoveId v : {M_PROTECT, M_KINGSSHIELD, M_SPIKYSHIELD, M_BANEFULBUNKER, M_OBSTRUCT}) if (hasVol(b, t, (Vid)(VMOVE | v))) prot = true;
    if (!prot) breakScreens(b, t / 6); }
  // rnbmod S175: Spirit Shackle / Anchor Shot trap a type-immune target too
  if (move.id == M_SPIRITSHACKLE || move.id == M_ANCHORSHOT) for (int i = 0; i < n; i++) { const int t = tg[i];
    if (!res[i].truthy() && t >= 0 && b.M(t).hp && t != pokemon) addVolatileLinked(b, t, C_TRAPPED, pokemon, effMove(move.id), C_TRAPPER); }
  return true;
}
static bool stepTryImmunity(Battle& b, int pokemon, ActiveMove& move, int* tg, int n, Relay* res) {
  bool own = hasHandler(effMove(move.id), E_TryImmunity, PRE_ON);
  for (int i = 0; i < n; i++) {
    int t = tg[i];
    if ((move.flags & F_POWDER) && !move.hasBounced && t != pokemon && statusTypeImmune(b, t, "powder")) { b.logImmune++; lxImmune(b, t); res[i] = Relay::f(); continue; }
    if (own && !singleEvent(b, E_TryImmunity, effMove(move.id), nullptr, t, pokemon, effMove(move.id), Relay::undef()).truthy()) { b.logImmune++; lxImmune(b, t); res[i] = Relay::f(); continue; }   // Worry Seed
    if (move.pranksterBoosted && move.id != M_NATUREPOWER && hasAbility(b, pokemon, A_PRANKSTER) && t / 6 != pokemon / 6 && statusTypeImmune(b, t, "prankster")) { b.logImmune++; lxImmune(b, t); res[i] = Relay::f(); continue; }   // gen 7+: Dark types
    res[i] = Relay::t();
  }
  return true;
}
static bool stepInvulnerability(Battle& b, int pokemon, ActiveMove& move, int* tg, int n, Relay* res) {
  // rnbmod's hitStepInvulnerabilityEvent (S263; Poltergeist): Psych Up and Mirror Move have no accuracycheck in the ROM, so they reach a
  // semi-invulnerable target; Poltergeist too (no semi-invulnerable condition is ported yet, so nothing changes today)
  if (move.id == M_PSYCHUP || move.id == M_MIRRORMOVE || move.id == M_POLTERGEIST || move.id == M_HELPINGHAND) { for (int i = 0; i < n; i++) res[i] = Relay::t(); return true; }
  // gen 8: a Poison type's Toxic hits a semi-invulnerable target (hitStepInvulnerabilityEvent skips the event; the user's types now, as in
  // accuracyOne). (Commander's 'commanding' miss is doubles.)
  const bool toxicHits = move.id == M_TOXIC && hasType(b, pokemon, T_POISON);
  for (int i = 0; i < n; i++) { Relay r = toxicHits ? Relay::t() : runEvent(b, E_Invulnerability, tg[i], pokemon, effMove(move.id), Relay::undef()); res[i] = r;
    if (r.k == Relay::FALSE_) { b.logMiss++; if (!move.spreadHit) lxAttr(b, LA_MISS); lxMiss(b, pokemon, tg[i]); } }
  return true;
}
static void secondaries(Battle& b, int* targets, int n, int source, ActiveMove& move, bool isSelf);
static void selfDrops(Battle& b, int* targets, int n, int source, ActiveMove& move, int dataKind, int secIdx, bool isSecondary);

// moveData selector: 0 = the move itself, 1 = secondary #secIdx, 2 = move.self, 3 = secondary #secIdx's self
struct MD { int kind = 0; int sec = -1; };
static Relay runMoveEffects(Battle& b, Relay* damage, int* targets, int n, int source, ActiveMove& move, MD md, bool isSecondary, bool isSelf);
// spreadMoveHit: targets entries: mon ref, -1 = false, -2 = null (substitute)
static void spreadMoveHit0(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, MD md, bool isSecondary, bool isSelf, Relay* out);
// rnbmod Knock Off (ROM-DIFF fresh rnd_10071...): the item goes after the hit's DamagingHit effects, even if the attacker fainted from them
void rnbKnock(Battle& b, int target, int source) {
  Mon& t = b.M(target);
  if (!t.item) return;   // (itemState.knockedOff: gen 3-4 only)
  ItemId it = takeItem(b, target, source);
  if (it) { b.trace1("-enditem " + monName(b, target) + " " + DEX.items[it].name + " [from] move: Knock Off"); lxEndItem(b, target, it, LE_KNOCKOFF, source); t.rnbKnockedOff = true; }   // S140
}
// the rnbmod spreadMoveHit wrapper (installActionHooks): after the call, the Knock Off targets the spreadDamage hook recorded lose their item
// rnbmod S220 (Mirror Move): __rnbLTM / __rnbLTMFrom, the last mirror-flagged move that hit a mon
static void spreadMoveHitM(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, MD md, bool isSecondary, bool isSelf, Relay* out) {
  int orig[4]; for (int i = 0; i < n; i++) orig[i] = targets[i];
  const MoveId mid = move.id; const uint64_t fl = move.flags; const EffRef src = move.sourceEffect; const bool rec = md.kind == 0 && !isSecondary && !isSelf && (fl & F_MIRROR) && !move.futureHit && !move.isBideRelease &&
    !(src.k == EK_MOVE && (src.id == M_ASSIST || src.id == M_COPYCAT || src.id == M_MEFIRST || src.id == M_METRONOME || src.id == M_MIRRORMOVE || src.id == M_NATUREPOWER || src.id == M_SLEEPTALK));
  spreadMoveHit0(b, targets, n, pokemon, move, md, isSecondary, isSelf, out);
  if (rec) for (int i = 0; i < n; i++) { const int t = orig[i]; const auto k = out[i].k; if (t < 0 || t == pokemon || b.M(t).fainted || b.M(t).hp <= 0 || !(k == Relay::TRUE_ || k == Relay::NUM || k == Relay::OBJ)) continue;
    b.M(t).ltm = mid; b.M(t).ltmFrom[b.bid(pokemon)] = mid; }
}
static void spreadMoveHit(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, MD md, bool isSecondary, bool isSelf, Relay* out) {
  if (move.rnbWS >= 0 && !move.rnbWSIn) { const int h = b.monAtBid(move.rnbWS);   // S132: the hits after a Wandering Spirit swap (S185): the holder hits itself
    if (h >= 0 && b.M(h).hp && h != pokemon) {
      if (n != 1) { b.errors++; b.unsupported = "Wandering Spirit: a multi-hit move with several targets"; }
      if (!move.rnbWSShown) { move.rnbWSShown = true; hkLogX(b, LX_MOVE, hkRef(b, h), move.id, hkRef(b, h), 0, 1); }   // (battle.add, not addMove)
      const int8_t ap = b.activePokemon; move.rnbWSIn = true; b.activePokemon = (int8_t)h; targets[0] = h; spreadMoveHit(b, targets, 1, h, move, md, isSecondary, isSelf, out); move.rnbWSIn = false; b.activePokemon = ap; return; } }
  spreadMoveHitM(b, targets, n, pokemon, move, md, isSecondary, isSelf, out);
  if (move.iceFace && DEX.moves[move.id].selfSwitch) { Mon& u = b.M(pokemon); if (u.switchFlag == 2 && u.switchFlagMove == move.id) { u.switchFlag = 0; u.switchFlagMove = M_NONE; } }
  if (move.nKnockPend) {   // (the pending list fills in the main hit's spreadDamage, so a nested secondary / self call would take it first)
    int8_t list[4]; int nl = move.nKnockPend; for (int i = 0; i < nl; i++) list[i] = move.knockPend[i]; move.nKnockPend = 0;
    // (Kee / Maranga first: not in the supported set)
    for (int i = 0; i < nl; i++) rnbKnock(b, list[i], pokemon);
  }
}
// rnbmod getDamage's S199 list: what keeps a target standing through a hit of its HP or more
static bool survivesHit(Battle& b, int t, int source, const ActiveMove& move) {
  const Mon& m = b.M(t);
  if (m.hp == m.maxhp && ((hasAbility(b, t, A_STURDY) && !(DEX.moves[move.id].ignoreAbility || hasAbility(b, source, A_MOLDBREAKER) || hasAbility(b, source, A_TERAVOLT) || hasAbility(b, source, A_TURBOBLAZE))) || hasItem(b, t, I_FOCUSSASH))) return true;
  if ((m.species == S_MIMIKYU && hasAbility(b, t, A_DISGUISE)) || (m.species == S_EISCUE && move.category == PHYSICAL && hasAbility(b, t, A_ICEFACE))) return true;
  return hasVol(b, t, (Vid)(VMOVE | M_ENDURE)) || (hasVol(b, t, V_SUBSTITUTE) && !(move.flags & F_BYPASSSUB) && !move.infiltrates);
}
// actions.forceSwitch (Roar, Dragon Tail ...): the targets are dragged out after the move (flow.cpp runAction). rnbmod S252: in doubles nothing
// happens while the target's side has only 2 mons left alive
bool canDrag(const Battle& b, int s) { if (!canSwitch(b, s)) return false; if (!b.dbl()) return true;
  int n = 0; for (int i = 0; i < b.side[s].n; i++) n += b.side[s].team[i].hp > 0 && !b.side[s].team[i].fainted; return n > 2; }
static void forceSwitch(Battle& b, Relay* damage, int* targets, int n, int source, ActiveMove& move) {
  for (int i = 0; i < n; i++) { const int t = targets[i]; if (t < 0 || b.M(t).hp <= 0 || b.M(source).hp <= 0 || !canDrag(b, t / 6)) continue;
    const Relay r = runEvent(b, E_DragOut, t, source, effMove(move.id), Relay::undef());
    if (r.truthy()) b.M(t).forceSwitchFlag = true;
    else if (r.k == Relay::FALSE_ && move.category == STATUS) { lxFail(b, source, LF2_PLAIN); lxAttr(b, LA_STILL); damage[i] = Relay::f(); } }
}
static void spreadMoveHit0(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, MD md, bool isSecondary, bool isSelf, Relay* out) {
  const MoveData& d = DEX.moves[move.id];
  if (move.rnbFirstTgt >= 0 && d.selfBoostsData.n > 0) { bool in = false; for (int i = 0; i < n; i++) in |= targets[i] == move.rnbFirstTgt; if (!in) move.selfDropped = true; }   // S161: a spread move's self stat change needs its first ROM target
  if (move.rnbFirstTgt >= 0) for (int i = 0; i < n; i++) move.rnbFirstHit1 |= targets[i] == move.rnbFirstTgt;
  // rnbmod main wrapper: gBattlerTarget = the last target (not for self effects)
  if (!isSelf) { int best = -1; for (int i = 0; i < n; i++) if (targets[i] >= 0) best = std::max(best, b.bid(targets[i])); if (best >= 0) b.rnbTgt = best; }
  int target = targets[0];
  Relay damage[4]; for (int i = 0; i < n; i++) damage[i] = Relay::t();
  Relay hitResult = Relay::t();
  const bool sideMove = move.target == TG_ALL || move.target == TG_FOESIDE || move.target == TG_ALLYSIDE || move.target == TG_ALLYTEAM;
  if (target >= 0 && md.kind == 0) {   // singleEvent('TryHit' / 'TryHitField' / 'TryHitSide', moveData): only the move itself has callbacks
    hitResult = singleEvent(b, !sideMove ? E_TryHit : move.target == TG_ALL ? E_TryHitField : E_TryHitSide, effMove(move.id), nullptr, target, pokemon, effMove(move.id), Relay::undef());
  }
  if (!hitResult.truthy()) { if (hitResult.k == Relay::FALSE_) { b.trace1("-fail " + monName(b, pokemon)); lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); } out[0] = Relay::f(); for (int i = 1; i < n; i++) out[i] = Relay::t(); return; }
  if (!isSecondary && !isSelf && !sideMove) {
    for (int i = 0; i < n; i++) if (targets[i] >= 0) damage[i] = runEvent(b, E_TryPrimaryHit, targets[i], pokemon, effMove(move.id), Relay::undef());
  }
  bool mdSelf = (md.kind == 0 && ((d.hasSelf && !move.selfDeleted) || move.curseSelf || move.selfSideCond)) || (md.kind == 1 && d.secondaries[md.sec].hasSelf);
  for (int i = 0; i < n; i++) {
    if (damage[i].k == Relay::NUM && damage[i].n == 0) { damage[i] = Relay::t(); targets[i] = -2; }   // HIT_SUBSTITUTE
    if (targets[i] >= 0 && isSecondary && !mdSelf) damage[i] = Relay::t();
    if (!damage[i].truthy()) targets[i] = -1;
  }
  // getSpreadDamage. Doubles (rnbmod): ascending battler ids; each damage calc sees the targets this move has already KO'd (rnbDying)
  int ord[4]; for (int i = 0; i < n; i++) ord[i] = i;
  const bool spread = b.dbl() && n > 1 && !isSecondary && !isSelf; const uint8_t dying0 = b.rnbDying;
  if (spread) std::stable_sort(ord, ord + n, [&](int x, int y) { return (targets[x] >= 0 ? b.bid(targets[x]) : 9) < (targets[y] >= 0 ? b.bid(targets[y]) : 9); });
  if (b.dbl() && !isSecondary && !isSelf) b.rnbDying = 0;
  bool stopSpread = false;
  for (int oi = 0; oi < n; oi++) { const int i = ord[oi];
    int t = targets[i]; if (t < 0) continue;
    if (stopSpread) { damage[i] = Relay::f(); continue; }   // S113: a Destiny Bond target took the attacker first
    b.activeTarget = (int8_t)t;
    damage[i] = Relay::undef();
    if (md.kind != 0) continue;   // secondary / self data: no basePower -> undefined
    bool undef = false; int dmg = getDamage(b, pokemon, t, move, false, &undef);
    if (dmg < 0) { damage[i] = Relay::f(); continue; }   // false
    if (undef) continue;
    damage[i] = Relay::num(dmg);
    if (spread && dmg >= b.M(t).hp && !survivesHit(b, t, pokemon, move)) {
      b.rnbDying |= (uint8_t)(1u << b.bid(t));
      if (hasVol(b, t, V_DESTINYBOND) && t / 6 != pokemon / 6 && move.hit <= 1) stopSpread = true;
      spreadKO(b, t, pokemon, move.id); }
  }
  b.rnbDying = dying0;
  for (int i = 0; i < n; i++) if (damage[i].k == Relay::FALSE_) targets[i] = -1;
  // battle.spreadDamage (with the rnbmod wrappers; doubles: target by target in battler order, each with its own item step: S131 / S215)
  for (int oi = 0; oi < n; oi++) { const int i = spread && !multihitOf(move) ? ord[oi] : oi;
    int t = targets[i];
    Relay o;
    if (t < 0) { bool live = damage[i].truthy() || (damage[i].k == Relay::NUM && damage[i].n == 0); damage[i] = live ? Relay::num(0) : damage[i]; continue; }   // !target -> 0
    spreadDamage1(b, damage[i], t, pokemon, effMove(move.id), false, &o);
    damage[i] = o;
    // rnbmod spreadDamage hook: a Knock Off hit that dealt a number (0 too) to another mon removes its item after the hit (spreadMoveHit wrapper)
    if (move.id == M_KNOCKOFF && o.k == Relay::NUM && t != pokemon && !(move.iceFaceT >> b.bid(t) & 1) && move.nKnockPend < 4) move.knockPend[move.nKnockPend++] = (int8_t)t;
    if (spread && !multihitOf(move) && o.k == Relay::NUM && o.n > 0 && b.M(t).ability == A_COTTONDOWN && !(move.cdDone >> b.bid(t) & 1)) cottonDownNow(b, t, pokemon);   // S133
    if (spread && !multihitOf(move) && oi < n - 1 && b.M(t).hp && o.k == Relay::NUM && o.n > 0) {
      Mon& tm = b.M(t);
      if (tm.item && DEX.items[tm.item].isBerry && itemHasCb(tm.item, "onUpdate")) singleEvent(b, E_Update, {EK_ITEM, tm.item}, &tm.itemState, t, -1, EffRef(), Relay::undef());
      switch (tm.item) { case I_WEAKNESSPOLICY: case I_ABSORBBULB: case I_CELLBATTERY: case I_SNOWBALL: case I_LUMINOUSMOSS:
        singleEvent(b, E_DamagingHit, {EK_ITEM, tm.item}, &tm.itemState, t, pokemon, effMove(move.id), o); break; default: break; } }
  }
  // rnbmod's outer spreadDamage hook (S105): __rnbHpAfterHit once the whole call is done (a doubles spread: after the per-target berry steps)
  for (int i = 0; i < n; i++) { const int t = targets[i]; if (t >= 0 && t != pokemon && damage[i].k == Relay::NUM) { b.M(t).rnbHpAfterHit = (int16_t)b.M(t).hp; recordHit(move, b.bid(t), (int)damage[i].n); } }
  { // rnbmod drain wrapper: a drain move that removed 0 HP still heals 1
    if (d.drainN && md.kind == 0 && pokemon >= 0 && b.M(pokemon).hp) for (int i = 0; i < n; i++) if (damage[i].k == Relay::NUM && damage[i].n == 0 && targets[i] >= 0 && targets[i] != pokemon && !(move.iceFaceT >> b.bid(targets[i]) & 1)) {
      double amt = 1; if ((move.disg >> b.bid(targets[i]) & 1) && b.rnbHpDealt > 0) { const int dd = b.rnbHpDealt; b.rnbLastDealt = dd; b.rnbHasLastDealt = true; amt = std::max(1.0, std::floor((double)dd * d.drainN / d.drainD)); }   // S149: a Disguise hit drains from the stale gHpDealt
      battleHeal(b, amt, pokemon, targets[i], {EK_PSEUDO, PS_DRAIN}, true, true, true, true); }
    bool anyOther = false; for (int i = 0; i < n; i++) anyOther |= targets[i] >= 0 && targets[i] != pokemon;
    if (md.kind == 0) for (int i = 0; i < n; i++) if (targets[i] >= 0 && targets[i] != pokemon && damage[i].k == Relay::NUM) move.savedDmg += damage[i].n > 0 ? (int)damage[i].n : (move.disg >> b.bid(targets[i]) & 1) ? b.rnbHpDealt : 0;   // S183
    if (anyOther) { b.rnbHpDealt = 0; b.rnbHitReset = true; }
  }
  for (int i = 0; i < n; i++) if (damage[i].k == Relay::FALSE_) targets[i] = -1;
  Relay da[4]; for (int i = 0; i < n; i++) da[i] = damage[i];
  runMoveEffects(b, da, targets, n, pokemon, move, md, isSecondary, isSelf);
  for (int i = 0; i < n; i++) { damage[i] = da[i]; if (!damage[i].truthy() && !(damage[i].k == Relay::NUM && damage[i].n == 0)) targets[i] = -1; }
  int8_t activeTarget = b.activeTarget;
  if (mdSelf && !move.selfDropped && !move.iceFace) selfDrops(b, targets, n, pokemon, move, md.kind, md.sec, isSecondary);
  if (md.kind == 0 && hasSec(move) && !move.iceFace) secondaries(b, targets, n, pokemon, move, isSelf);
  if (md.kind == 0 && d.forceSwitch) forceSwitch(b, damage, targets, n, pokemon, move);
  b.activeTarget = activeTarget;
  for (int i = 0; i < n; i++) if (!damage[i].truthy() && !(damage[i].k == Relay::NUM && damage[i].n == 0)) targets[i] = -1;
  int dt[4], nd = 0; Relay dd[4];
  for (int i = 0; i < n; i++) if (damage[i].k == Relay::NUM && targets[i] >= 0) { dt[nd] = targets[i]; dd[nd++] = damage[i]; }
  if (nd && !isSecondary && !isSelf) {
    runEventArr(b, E_DamagingHit, dt, nd, pokemon, effMove(move.id), dd, true);
    if (md.kind == 0 && b.M(pokemon).hp && hasHandler(effMove(move.id), E_AfterHit, PRE_ON))   // moveData.onAfterHit (Rapid Spin)
      for (int i = 0; i < nd; i++) singleEvent(b, E_AfterHit, effMove(move.id), nullptr, dt[i], pokemon, effMove(move.id), Relay::undef());
  }
  for (int i = 0; i < n; i++) out[i] = damage[i];
}
static void moveHit(Battle& b, int target, int pokemon, ActiveMove& move, MD md, bool isSecondary, bool isSelf) {
  int t[1] = {target}; Relay o[1]; spreadMoveHit(b, t, 1, pokemon, move, md, isSecondary, isSelf, o);
}
// move.self.onHit (Burn Up: the user's Fire type goes, unless the hit KO'd its target or a Substitute took it: rnbmod)
static Relay selfOnHit(Battle& b, int pokemon, ActiveMove& move) {
  if (move.id == M_BATONPASS) b.M(pokemon).skipBeforeSwitchOutEventFlag = true;
  if (move.id == M_BURNUP) { if (move.rnbTargetsKO || move.rnbSubHit) return Relay::undef();
    uint8_t ty[3]; const int n = getTypes(b, pokemon, ty); for (int i = 0; i < n; i++) if (ty[i] == T_FIRE) ty[i] = 0;
    setType(b, pokemon, ty, n); }
  return Relay::undef(); }
static Relay runMoveEffects(Battle& b, Relay* damage, int* targets, int n, int source, ActiveMove& move, MD md, bool isSecondary, bool isSelf) {
  const bool sideMove = move.target == TG_ALL || move.target == TG_FOESIDE || move.target == TG_ALLYSIDE;   // (an allyTeam move has onHit)
  const MoveData& d = DEX.moves[move.id];
  const Boosts* boosts = nullptr; CondId status = C_NONE; Vid vol = 0; bool onHit = false;
  static Boosts CURSE_SELF; if (!CURSE_SELF.n) { CURSE_SELF.add(SPE, -1); CURSE_SELF.add(ATK, 1); CURSE_SELF.add(DEF, 1); }   // Curse's move.self.boosts (key order)
  Boosts growth; if (md.kind == 0 && move.boostMul != 1) { growth = d.boosts; for (int i = 0; i < growth.n; i++) growth.val[i] = (int8_t)(growth.val[i] * move.boostMul); }
  if (md.kind == 0) { if (d.hasBoosts) boosts = move.boostMul != 1 ? &growth : &d.boosts; status = d.status; vol = move.curseSelf || move.volDeleted ? 0 : d.volatileStatus; onHit = !move.curseSelf; }
  else if (md.kind == 1) { const SecData& s = d.secondaries[md.sec]; if (s.hasBoosts) boosts = &s.boosts; status = s.status; vol = s.volatileStatus; }
  else if (md.kind == 6) { if (move.flingSec == C_FLINCH) vol = C_FLINCH; else status = move.flingSec; }   // Fling's added secondary
  else if (md.kind == 4) vol = C_FLINCH;   // King's Rock's added secondary
  else if (md.kind == 2) { if (move.curseSelf) boosts = &CURSE_SELF; else { boosts = &d.selfBoostsData; vol = d.selfVolatile; } }
  else if (md.kind == 3) { boosts = &d.secondaries[md.sec].selfBoosts; }
  else if (md.kind == 5) boosts = &d.selfBoost;
  Relay didAnything = damage[0]; for (int i = 1; i < n; i++) didAnything = combineResults(didAnything, damage[i]);
  for (int i = 0; i < n; i++) {
    int target = targets[i];
    if (target == -1) continue;
    Relay hitResult, didSomething;   // undefined
    if (target >= 0) {
      Mon& t = b.M(target);
      if (boosts && !t.fainted) { hitResult = battleBoost(b, *boosts, target, source, effMove(move.id), isSecondary, isSelf, true, true, true); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.hasHeal && !t.fainted) {   // moveData.heal: fails at full HP; battle.heal(round(baseMaxhp * heal), target, source, move) (rnbmod floors it)
        if (t.hp >= t.maxhp) { b.logFailHeal++; b.trace1("-fail " + monName(b, target) + " heal"); lxFail(b, target, LF2_HEAL); lxAttr(b, LA_STILL); damage[i] = combineResults(damage[i], Relay::f()); didAnything = combineResults(didAnything, Relay::nul()); continue; }
        Relay hr = battleHeal(b, std::round((double)t.baseMaxhp * d.healN / d.healD), target, source, effMove(move.id), true, true, true, false);
        if (!hr.truthy() && !(hr.k == Relay::NUM && hr.n == 0)) { if (hr.k != Relay::NUL) { lxFail(b, source, LF2_PLAIN); lxAttr(b, LA_STILL); } damage[i] = combineResults(damage[i], Relay::f()); didAnything = combineResults(didAnything, Relay::nul()); continue; }
        didSomething = Relay::t();
      }
      if (status) {
        hitResult = trySetStatus(b, target, status, source, effMove(move.id));
        if (!hitResult.truthy() && d.status) { damage[i] = combineResults(damage[i], Relay::f()); didAnything = combineResults(didAnything, Relay::nul()); continue; }
        didSomething = combineResults(didSomething, hitResult);
      }
      if (vol) { hitResult = addVolatile(b, target, vol, source, effMove(move.id), true, true); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 1 && (move.id == M_SPIRITSHACKLE || move.id == M_ANCHORSHOT) && b.M(source).isActive) addVolatileLinked(b, target, C_TRAPPED, source, effMove(move.id), C_TRAPPER);   // secondary.onHit
      if (md.kind == 1 && move.id == M_THROATCHOP) { addVolatile(b, target, (Vid)(VMOVE | M_THROATCHOP), source, effMove(move.id), true, true); if (EffState* ts = getVol(b, target, (Vid)(VMOVE | M_THROATCHOP))) ts->sourceEffect = EffRef(); }   // secondary.onHit: target.addVolatile('throatchop'): the effect is the secondary object (no id)
      if (md.kind == 1 && move.id == M_BURNINGJEALOUSY && b.turn > 0 && t.rnbRaisedTurn == b.turn) trySetStatus(b, target, C_BRN, source, effMove(move.id));   // rnbmod S90
      if (md.kind == 1 && move.id == M_TRIATTACK) {   // its secondary's onHit: this.sample(['brn', 'par', 'frz']) -> target.trySetStatus(status, source)
        static const CondId TRI[3] = {C_BRN, C_PAR, C_FRZ}; trySetStatus(b, target, TRI[b.random(3)], source, effMove(move.id)); }
      if (md.kind == 2 && move.selfSideCond) { hitResult = addSideCondition(b, target / 6, (Vid)(VMOVE | move.selfSideCond), source, effMove(move.id)); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && move.sideCondOver) { hitResult = addSideCondition(b, target / 6, (Vid)(VMOVE | move.sideCondOver), source, effMove(move.id)); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.sideCondition) {   // rnbmod S144: with no foe left standing a hazard goes to the user's own side
        int s = target / 6; const bool hz = move.id == M_STEALTHROCK || move.id == M_SPIKES || move.id == M_TOXICSPIKES || move.id == M_STICKYWEB;
        if (hz && b.rnbHazardOwn) s = source / 6;
        hitResult = addSideCondition(b, s, d.sideCondition, source, effMove(move.id)); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.slotCondition) { hitResult = Relay::b(addSlotCondition(b, b.bid(target), d.slotCondition, source, effMove(move.id))); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.pseudoWeather) { hitResult = addPseudoWeather(b, (MoveId)d.pseudoWeather, source, effMove(move.id)); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.weather) { hitResult = setWeatherR(b, d.weather, source, effMove(move.id)); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 0 && d.terrain) { hitResult = Relay::b(setTerrain(b, (Vid)(VMOVE | d.terrain), source, effMove(move.id))); didSomething = combineResults(didSomething, hitResult); }
      if (md.kind == 2 && d.hasSelf && !move.curseSelf) { hitResult = selfOnHit(b, target, move); didSomething = combineResults(didSomething, hitResult); }   // move.self.onHit
      if (md.kind == 0 && d.forceSwitch) didSomething = combineResults(didSomething, Relay::b(canSwitch(b, target / 6) != 0));
      if (md.kind == 0 && sideMove && hasHandler(effMove(move.id), move.target == TG_ALL ? E_HitField : E_HitSide, PRE_ON)) {
        hitResult = singleEvent(b, move.target == TG_ALL ? E_HitField : E_HitSide, effMove(move.id), nullptr, target, source, effMove(move.id), Relay::undef()); didSomething = combineResults(didSomething, hitResult); }
      if (onHit && md.kind == 0 && !sideMove) {
        auto* hs = handlersOf(effMove(move.id)); bool has = false; if (hs) for (auto& h : *hs) has |= h.ev == E_Hit && h.pre == PRE_ON;
        if (has) { hitResult = singleEvent(b, E_Hit, effMove(move.id), nullptr, target, source, effMove(move.id), Relay::undef()); didSomething = combineResults(didSomething, hitResult); }
      }
      if (!isSelf && !isSecondary && md.kind == 0 && !sideMove) runEvent(b, E_Hit, target, source, effMove(move.id), Relay::undef());
    }
    if (md.kind == 0 && d.selfdestruct == 2 && damage[i].k != Relay::FALSE_) pokemonFaint(b, source, source, effMove(move.id));   // selfdestruct 'ifHit'
    if (md.kind == 0 && d.selfSwitch && !move.selfSwitchOff) {   // moveData.selfSwitch (Commander: doubles)
      if (canSwitch(b, source / 6)) didSomething = Relay::t(); else didSomething = combineResults(didSomething, Relay::f());
    }
    if (didSomething.isUndef()) didSomething = Relay::t();
    damage[i] = combineResults(damage[i], didSomething.k == Relay::NUL ? Relay::f() : didSomething);
    didAnything = combineResults(didAnything, didSomething);
  }
  bool mdSelf = (md.kind == 0 && ((d.hasSelf && !move.selfDeleted) || move.curseSelf || move.selfSideCond)) || (md.kind == 1 && d.secondaries[md.sec].hasSelf);   // moveData.self
  if (!didAnything.truthy() && !(didAnything.k == Relay::NUM && didAnything.n == 0) && !mdSelf && !(md.kind == 0 && d.selfdestruct)) {
    if (!isSelf && !isSecondary && didAnything.k == Relay::FALSE_) { b.trace1("-fail " + monName(b, source)); lxFail(b, source, LF2_PLAIN); lxAttr(b, LA_STILL); }
  } else if (d.selfSwitch && !move.selfSwitchOff && b.M(source).hp) { Mon& u = b.M(source); u.switchFlag = 2; u.switchFlagMove = move.id; }   // move.selfSwitch: source.switchFlag = move.id
  return didAnything;
}
static void selfDrops(Battle& b, int* targets, int n, int source, ActiveMove& move, int dataKind, int secIdx, bool isSecondary) {
  const MoveData& d = DEX.moves[move.id];
  move.rnbTargetsKO = n > 0; for (int i = 0; i < n; i++) move.rnbTargetsKO &= targets[i] >= 0 && targets[i] != source && b.M(targets[i]).hp <= 0;   // rnbmod: Burn Up keeps Fire on a KO
  for (int i = 0; i < n; i++) {
    if (targets[i] == -1) continue;
    if (move.selfDropped) continue;
    bool hasBoosts = dataKind == 0 ? (move.curseSelf || d.selfBoostsData.n > 0) : d.secondaries[secIdx].selfBoosts.n > 0;
    if (!isSecondary && hasBoosts) {
      int roll = b.random(100);
      int chance = dataKind == 0 && !move.curseSelf ? d.selfChance : -1;
      if (chance < 0 || roll < chance) moveHit(b, source, source, move, {dataKind == 0 ? 2 : 3, secIdx}, isSecondary, true);
      if (!multihitOf(move)) move.selfDropped = true;
    } else moveHit(b, source, source, move, {dataKind == 0 ? 2 : 3, secIdx}, isSecondary, true);
  }
}
static void secondaries(Battle& b, int* targets, int n, int source, ActiveMove& move, bool isSelf) {   // rnbmod replacement
  const MoveData& d = DEX.moves[move.id];
  for (int i = 0; i < n; i++) {
    int target = targets[i];
    if (target == -1) continue;
    if (target >= 0 && (move.id == M_FLAREBLITZ || move.id == M_VOLTTACKLE) && (move.disg >> b.bid(target) & 1)) continue;   // S106
    // R2 S135: Flare Blitz thaws a frozen target before its burn roll (EFFECT_RECOIL_33_STATUS sets the status in MOVEEND_RECOIL, after MOVEEND_DEFROST)
    if (target >= 0 && move.id == M_FLAREBLITZ && b.M(target).status == C_FRZ && b.M(target).hp) cureStatus(b, target);
    // runEvent('ModifySecondaries'): Shield Dust / Covert Cloak (n: 1 = only the secondaries with a self part are kept). rnbmod S69: those
    // Shield Dust removes are still rolled
    bool selfOnly = false; if (target >= 0) selfOnly = (int)runEvent(b, E_ModifySecondaries, target, source, effMove(move.id), Relay::obj(0)).n == 1;
    const bool dust = selfOnly && hasAbility(b, target, A_SHIELDDUST);
    if (b.dfr.sec) {   // a deferred multi-hit's flinch: one die on the last hit, "any of the hits flinched" (prove.js random)
      if (move.lastHit && (!selfOnly || dust) && b.draw(DK_SEC, 2, soloFlinch(move), move.hit) == 0 && !selfOnly) moveHit(b, target, source, move, move.krFlinch ? MD{4, -1} : MD{1, 0}, true, isSelf);
      continue; }
    if (!move.secondariesDeleted) for (size_t k = 0; k < d.secondaries.size(); k++) {
      const SecData& s = d.secondaries[k]; const bool live = !selfOnly || s.hasSelf;
      if (!live && !dust) continue;
      int roll = b.random(100);
      bool overflow = s.hasBoosts || s.hasSelf;
      int ch = s.chance < 0 ? -1 : s.chance * move.chanceMul; if (overflow && ch >= 0) ch = ch % 256;
      if (live && (s.chance < 0 || roll < ch)) moveHit(b, target, source, move, {1, (int)k}, true, isSelf);   // (-2, a Substitute: moveHit on a null target, only the secondary's self part lands)
    }
    if (move.krFlinch && (!selfOnly || dust)) { b.krRoll = true; if (b.random(100) == 0 && !selfOnly) moveHit(b, target, source, move, {4, -1}, true, isSelf); }   // King's Rock's own roll
    if (move.flingSec && (!selfOnly || dust)) { b.random(100); if (!selfOnly) moveHit(b, target, source, move, {6, -1}, true, isSelf); }   // Fling's
  }
}
static void afterMoveSecondaryEvent(Battle& b, int* targets, int n, int pokemon, ActiveMove& move) {
  magicianEarly(b, targets, n, pokemon);   // S209
  if (!(move.hasSheerForce && hasAbility(b, pokemon, A_SHEERFORCE))) {
    // singleEvent('AfterMoveSecondary', move): none in the supported set
    Relay rel[4]; runEventArr(b, E_AfterMoveSecondary, targets, n, pokemon, effMove(move.id), rel, false);
  }
}
void mindBlown(Battle& b, int pokemon, MoveId id) {   // move.mindBlownRecoil: half of max HP (Steel Beam: after a miss or a block too, its onAfterMove)
  Mon& u = b.M(pokemon); const int h0 = u.hp;
  battleDamage(b, std::floor(u.maxhp / 2.0 + 0.5), pokemon, pokemon, effCond((Vid)(VMOVE | id)), true, true, true, true);
  if (u.hp <= u.maxhp / 2.0 && h0 > u.maxhp / 2.0) runEvent(b, E_EmergencyExit, pokemon, pokemon, EffRef(), Relay::undef()); }
static void hitStepMoveHitLoop0(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, Relay* outDamage) {
  const MoveData& d = DEX.moves[move.id];
  Relay damage[4]; for (int i = 0; i < n; i++) damage[i] = Relay::num(0);
  move.totalDamage = 0; b.M(pokemon).lastDamage = 0;
  int targetHits = mhOf(move) ? mhOf(move) : 1; b.dfr.sec = b.dfr.critOn = false;
  const bool skillLink = hasAbility(b, pokemon, A_SKILLLINK) || (b.M(pokemon).ability == A_SKILLLINK && mhOf(move) == 2 && mhMax(move) == 5);   // (2-5 hits: rnbmod reads the ability itself, Neutralizing Gas or not)
  // (before the hits: Wandering Spirit swaps it away mid-move)
  if (mhOf(move) && move.id != M_SCALESHOT && move.sourceEffect.k == EK_MOVE && (move.sourceEffect.id == M_COPYCAT || move.sourceEffect.id == M_METRONOME || move.sourceEffect.id == M_MIRRORMOVE || move.sourceEffect.id == M_ASSIST)) {
    move.multiOver = 0; if (hasAbility(b, pokemon, A_SKILLLINK)) move.noMultiAcc = true;   // (its onModifyMove deleted move.multiaccuracy)
    if (!move.noMultiAcc && (move.id == M_TRIPLEKICK || move.id == M_TRIPLEAXEL)) move.basePower *= 4; }   // rnbmod S261: a called multi-hit move hits once
  if (move.multiOver >= 0) ;   // set below
  else if (mhOf(move) && mhMax(move) != mhOf(move) && skillLink) targetHits = mhMax(move);   // Skill Link's onModifyMove
  else if (mhOf(move) && mhMax(move) != mhOf(move)) {   // battle-actions.js: [2, 5] in gen 5+ = battle.sample of 7x2, 7x3, 3x4, 3x5 (prng.random(20)); else random(lo, hi + 1)
    if (mhOf(move) == 2 && mhMax(move) == 5) { static const int8_t H[4] = {2, 3, 4, 5}; targetHits = H[b.draw(DK_DIE, 4, -2, 0)];   // the 20 items as 4 weighted dice, 7/7/3/3 of 20 (prove.js PRNG.prototype.sample; checker_run.js dieSpec a = -2)
      if (targetHits < 4 && hasItem(b, pokemon, I_LOADEDDICE)) targetHits = 5 - b.random(2); }
    else targetHits = b.random(mhOf(move), mhMax(move) + 1);
  }
  if (move.multiOver >= 0) targetHits = std::max<int>(1, move.multiOver);
  if (targetHits == 10 && hasItem(b, pokemon, I_LOADEDDICE)) targetHits -= b.random(7);
  b.dfr.k = (int8_t)(mhOf(move) == mhMax(move) || skillLink ? targetHits : mhOf(move) == 2 && mhMax(move) == 5 && !hasItem(b, pokemon, I_LOADEDDICE) ? targetHits : 0);   // prove.js critDie: 0 = unknown there
  bool nullDamage = true; Relay moveDamage[4]; int tc[4];
  int hit;
  for (hit = 1; hit <= targetHits; hit++) {
    bool anyFalse = false; for (int i = 0; i < n; i++) anyFalse |= damage[i].k == Relay::FALSE_;
    if (anyFalse) break;
    if (hit > 1 && b.M(pokemon).status == C_SLP && !d.sleepUsable && !(move.sourceEffect.k == EK_MOVE && DEX.moves[move.sourceEffect.id].sleepUsable)) break;
    bool allDead = true; for (int i = 0; i < n; i++) allDead &= !(targets[i] >= 0 && b.M(targets[i]).hp);
    if (allDead) break;
    move.hit = (int8_t)hit; move.lastHit = hit == targetHits;
    if (move.id == M_DRAGONDARTS && targets[0] >= 0) { if (hit > 1) hkLogX(b, LX_ANIM, hkRef(b, pokemon), move.id, hkRef(b, targets[0])); else lxAttr(b, LA_RETARGET, hkRef(b, targets[0])); }   // (move.smartTarget is a boolean)
    for (int i = 0; i < n; i++) tc[i] = targets[i];   // targetsCopy = targets.slice(0): before Triple Kick's per-hit accuracy (a miss keeps it for timesAttacked)
    if (d.multiaccuracy && !move.noMultiAcc && hit > 1 && targets[0] >= 0 && !skillLink) {   // (Skill Link deletes move.multiaccuracy)
   // Triple Kick / Axel: each later hit checks Showdown's accuracy again (rnbmod's ROM accuracy is the first hit's)
      const int t = targets[0]; static const double BT[7] = {1, 4.0 / 3, 5.0 / 3, 2, 7.0 / 3, 8.0 / 3, 3};
      Relay acc = Relay::t();
      if (move.accuracy) { double a = move.accuracy;
        if (!move.ignoreAccuracy) { const int bo = std::max(-6, std::min(6, modBoost(b, pokemon, ACC, b.M(pokemon).boosts[ACC]))); if (bo > 0) a *= BT[bo]; else a /= BT[-bo]; }
        if (!move.ignoreEvasion) { const int bo = std::max(-6, std::min(6, modBoost(b, t, EVA, b.M(t).boosts[EVA]))); if (bo > 0) a /= BT[bo]; else if (bo < 0) a *= BT[-bo]; }
        acc = Relay::num(a); }
      acc = runEvent(b, E_ModifyAccuracy, t, pokemon, effMove(move.id), acc);
      acc = runEvent(b, E_Accuracy, t, pokemon, effMove(move.id), acc);
      if (acc.k != Relay::TRUE_) { const double a = acc.k == Relay::NUM ? acc.n : 0;   // a fractional accuracy: the die's weight in 1/100000 (checker_run.js labels it as /100)
        const bool hitOk = a == std::floor(a) ? b.randomChance((int)a, 100) : b.randomChance((int)std::llround(a * 1000), 100000);
        if (!hitOk) break; } }
    spreadMoveHit(b, tc, n, pokemon, move, {0, -1}, false, false, moveDamage);
    bool some = false; for (int i = 0; i < n; i++) some |= moveDamage[i].k != Relay::FALSE_;
    if (!some) break;
    nullDamage = false;
    for (int i = 0; i < n; i++) { const Relay& md = moveDamage[i]; damage[i] = (md.k == Relay::TRUE_ || !md.truthy()) ? Relay::num(0) : md; move.totalDamage += (int)damage[i].n; }
    if (move.mindBlownRecoil) { mindBlown(b, pokemon, move.id); move.mindBlownRecoil = false; }
    eachEvent(b, E_Update);
    if (!b.M(pokemon).hp && n == 1) { hit++; break; }
  }
  if (hit == 1) { for (int i = 0; i < n; i++) outDamage[i] = Relay::f(); return; }
  if (nullDamage) for (int i = 0; i < n; i++) damage[i] = Relay::f();
  faintMessages(b, false, false, !b.M(pokemon).hp);
  if ((DEX.moves[move.id].recoilN || move.id == M_CHLOROBLAST) && move.totalDamage) {   // recoil (rnbmod calcRecoilDamage: the ROM's rounding + the berry hold)
    Mon& u = b.M(pokemon); int hpBefore = u.hp;
    battleDamage(b, calcRecoilDamage(b, move.totalDamage, move, pokemon), pokemon, pokemon, {EK_PSEUDO, PS_RECOIL}, false, true, true, true);
    if (u.hp <= u.maxhp / 2.0 && hpBefore > u.maxhp / 2.0) runEvent(b, E_EmergencyExit, pokemon, pokemon, EffRef(), Relay::undef());
  }
  if (move.id == M_STRUGGLE) {   // struggleRecoil: directDamage (no Damage event), effect {id: 'strugglerecoil'}
    Mon& u = b.M(pokemon); const int hpBefore = u.hp;
    if (u.hp) { monDamage(b, pokemon, std::max(1, (int)std::floor(u.baseMaxhp / 4.0 + 0.5)), pokemon, EffRef()); lxHP(b, LX_DAMAGE, pokemon, EffRef(), -1, LF_STRUGGLE); }
    if (u.hp <= u.maxhp / 2.0 && hpBefore > u.maxhp / 2.0) runEvent(b, E_EmergencyExit, pokemon, pokemon, EffRef(), Relay::undef());
  }
  for (int i = 0; i < n; i++) { int t = tc[i]; if (t < 0 || t == pokemon) continue;   // target.gotAttacked + timesAttacked
    if (moveDamage[i].k == Relay::NUM && moveDamage[i].n > 0 && d.category != STATUS) { Mon::AtkBy& a = b.M(t).atkBy[d.category == PHYSICAL ? 0 : 1]; a.src = (int8_t)pokemon; a.slot = (int8_t)(b.bid(pokemon) <= 5 ? b.bid(pokemon) : -1); a.dmg = (int32_t)moveDamage[i].n; }
    if (moveDamage[i].k == Relay::NUM) b.M(t).timesAttacked += hit - 1; }
  bool any = false; for (int i = 0; i < n; i++) any |= damage[i].truthy() || (damage[i].k == Relay::NUM && damage[i].n == 0);
  if (!any) { for (int i = 0; i < n; i++) outDamage[i] = damage[i]; return; }
  eachEvent(b, E_Update);
  int at[4], na = 0; for (int i = 0; i < n; i++) if (tc[i] >= 0) at[na++] = tc[i];
  afterMoveSecondaryEvent(b, at, na, pokemon, move);
  for (int i = 0; i < n; i++) outDamage[i] = damage[i];
}
static void hitStepMoveHitLoop1(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, Relay* outDamage) {
  hitStepMoveHitLoop0(b, targets, n, pokemon, move, outDamage);
  if (DEX.moves[move.id].recoilN && !move.totalDamage && move.disg && move.savedDmg > 0 && b.M(pokemon).hp)   // S154: recoil of a hit into Disguise: the stale gHpDealt
    battleDamage(b, calcRecoilDamage(b, move.savedDmg, move, pokemon), pokemon, pokemon, {EK_PSEUDO, PS_RECOIL}, false, true, true, true);
}
// rnbmod (R7 S273 group): a spread move whose sure secondary drop sets off a target's Eject Pack never reaches the later targets
static void hitStepMoveHitLoop(Battle& b, int* targets, int n, int pokemon, ActiveMove& move, Relay* outDamage) {
  if (move.spreadHit && n > 1 && b.dbl() && !move.secondariesDeleted) for (const SecData& x : DEX.moves[move.id].secondaries) {
    bool neg = false; for (int i = 0; i < x.boosts.n; i++) neg |= x.boosts.val[i] < 0; if (!neg || (x.chance >= 0 && x.chance < 100)) continue;
    int ord[4]; for (int i = 0; i < n; i++) ord[i] = targets[i]; std::stable_sort(ord, ord + n, [&](int p, int q) { return b.bid(p) < b.bid(q); });
    for (int k = 0; k < n - 1; k++) { const int t = ord[k]; bool low = false; for (int i = 0; i < x.boosts.n; i++) low |= x.boosts.val[i] < 0 && b.M(t).boosts[x.boosts.stat[i]] > -6;
      if (!low || !hasItem(b, t, I_EJECTPACK) || t / 6 == pokemon / 6 || hasVol(b, t, V_SUBSTITUTE) || !canSwitch(b, t / 6) || hasItem(b, t, I_COVERTCLOAK)) continue;
      bool ab = false; for (AbilityId a : {A_SHIELDDUST, A_CLEARBODY, A_WHITESMOKE, A_FULLMETALBODY, A_MIRRORARMOR, A_CONTRARY}) ab |= hasAbility(b, t, a); if (ab) continue;
      uint8_t ty[3]; const int nt = getTypes(b, t, ty); bool im = false; for (int i = 0; i < nt; i++) im |= typeImmune(move.type, ty[i]); if (im) continue;
      Relay out[4]; hitStepMoveHitLoop1(b, ord, k + 1, pokemon, move, out);
      for (int i = 0; i < n; i++) { outDamage[i] = Relay::f(); for (int j = 0; j <= k; j++) if (ord[j] == targets[i]) outDamage[i] = out[j]; } return; }
    break; }
  hitStepMoveHitLoop1(b, targets, n, pokemon, move, outDamage);
}
// rnbmod calcRecoilDamage (ROM-DIFF C07): max(1, floor(dealt * n / d)), Showdown's [33, 100] = 1/3; Chloro Blast keeps Showdown's round(maxhp / 2).
// R3 S160: the recoil script skips this move's item step for everyone: every active mon's berries wait (Rock Head: no skip). (S260's Soul-Heart
// saved damage: Soul-Heart is refused.)
int calcRecoilDamage(Battle& b, int dealt, const ActiveMove& move, int pokemon) {
  if (move.id == M_CHLOROBLAST || !DEX.moves[move.id].recoilN) return (int)std::round(b.M(pokemon).maxhp / 2.0);
  const MoveData& d = DEX.moves[move.id]; int n = d.recoilN, den = d.recoilD; if (n == 33 && den == 100) { n = 1; den = 3; }
  if (!hasAbility(b, pokemon, A_ROCKHEAD)) holdBerries(b);
  dealt += move.soulSaved;   // S260
  return std::max(1, (int)std::floor((double)dealt * n / den));
}
// hitStepBreakProtect: a breaksProtect move (Feint, Hyperspace Hole) removes the target's protection volatiles; if one went: '-activate' and
// (gen >= 6) the stall counter goes too. (Crafty Shield / Mat Block / Quick Guard / Wide Guard are side conditions: refused.)
static void stepBreakProtect(Battle& b, ActiveMove& move, int* tg, int n) {
  if (!DEX.moves[move.id].breaksProtect) return;
  static const MoveId PV[] = {M_BANEFULBUNKER, M_BURNINGBULWARK, M_KINGSSHIELD, M_OBSTRUCT, M_PROTECT, M_SILKTRAP, M_SPIKYSHIELD};
  for (int i = 0; i < n; i++) { int t = tg[i]; bool broke = false;
    for (MoveId v : PV) if (removeVolatile(b, t, (Vid)(VMOVE | v))) broke = true;
    for (MoveId v : {M_CRAFTYSHIELD, M_MATBLOCK, M_QUICKGUARD, M_WIDEGUARD}) if (removeSideCondition(b, t / 6, (Vid)(VMOVE | v))) broke = true;
    if (broke) { b.trace1("-activate " + monName(b, t) + " move: " + DEX.moves[move.id].name + (move.id == M_FEINT ? "" : " [broken]")); deleteVol(b, t, C_STALL); } }
}
static bool trySpreadMoveHit0(Battle& b, int* targetsIn, int nIn, int pokemon, ActiveMove& move);
// rnbmod2 DD1: Dragon Darts with both foes standing: a dart each, or both at the one that can be hit
static bool trySpreadMoveHit(Battle& b, int* tg, int n, int pokemon, ActiveMove& move) {
  if (move.id != M_DRAGONDARTS || n != 2) return trySpreadMoveHit0(b, tg, n, pokemon, move);
  int X = tg[0], Y = tg[1], T = X; const int8_t kMulti = move.multiOver; const int kAcc = move.accuracy;
  auto fullyImmune = [&](int t) { for (MoveId v : {M_PROTECT, M_KINGSSHIELD, M_SPIKYSHIELD, M_BANEFULBUNKER, M_OBSTRUCT}) if (hasVol(b, t, (Vid)(VMOVE | v))) return true;
    if (getSideCond(b, t / 6, (Vid)(VMOVE | M_MATBLOCK)) && move.category != STATUS) return true;
    return runEvent(b, E_Invulnerability, t, pokemon, effMove(move.id), Relay::undef()).k == Relay::FALSE_; };
  bool switched = false, forceHit = false;
  if (fullyImmune(X)) { T = Y; switched = true; }
  else if (kAcc != 0 && !fullyImmune(Y)) { move.smartTarget = true; Relay r; stepAccuracy(b, pokemon, move, &X, 1, &r); move.smartTarget = false;   // a silent roll
    if (r.truthy()) { forceHit = true; b.randomChance(1, 1); } else { T = Y; switched = true; } }
  if (switched) return trySpreadMoveHit0(b, &T, 1, pokemon, move);
  move.multiOver = 1; if (forceHit) move.accuracy = 0;
  bool r = trySpreadMoveHit0(b, &X, 1, pokemon, move);
  if (r && b.M(pokemon).hp && b.M(pokemon).isActive) {
    const int tot1 = move.totalDamage; int T2 = b.M(Y).hp && b.M(Y).isActive && !fullyImmune(Y) ? Y : X;
    if (b.M(T2).hp) { move.accuracy = 0; trySpreadMoveHit0(b, &T2, 1, pokemon, move); move.totalDamage = tot1 + move.totalDamage; } }
  move.multiOver = kMulti; move.accuracy = kAcc; return r;
}
static bool trySpreadMoveHit0(Battle& b, int* targetsIn, int nIn, int pokemon, ActiveMove& move) {
  int targets[4]; int n = nIn; for (int i = 0; i < n; i++) targets[i] = targetsIn[i];
  if (n > 1) move.spreadHit = true;
  if (b.dbl() && n > 1 && (DEX.moves[move.id].selfBoostsData.n > 0 || DEX.moves[move.id].hasSelfBoost)) for (int i = 0; i < n; i++) if (targets[i] != pokemon && (move.rnbFirstTgt < 0 || b.bid(targets[i]) < b.bid(move.rnbFirstTgt))) move.rnbFirstTgt = (int8_t)targets[i];
  if (b.M(pokemon).rnbChargeNoTgt) { const MoveId id = b.M(pokemon).rnbChargeNoTgt; b.M(pokemon).rnbChargeNoTgt = M_NONE; if (move.id == id) { lxAttr(b, LA_STILL); return false; } }   // rnbmod S271
  Relay h1 = move.futureHit ? Relay::t() : singleEvent(b, E_Try, effMove(move.id), nullptr, pokemon, targets[0], effMove(move.id), Relay::undef());
  Relay hitResult = h1;
  if (h1.truthy()) { Relay h2 = singleEvent(b, E_PrepareHit, effMove(move.id), nullptr, targets[0], pokemon, effMove(move.id), Relay::undef()); hitResult = h2;
    if (h2.truthy()) hitResult = runEvent(b, E_PrepareHit, pokemon, targets[0], effMove(move.id), Relay::undef()); }
  if (!hitResult.truthy()) { if (hitResult.k == Relay::FALSE_) { b.trace1("-fail " + monName(b, pokemon)); lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); } return hitResult.k == Relay::STR; }   // NOT_FAIL
  bool atLeastOneFailure = false;
  for (int step = 0; step < 8; step++) {
    Relay res[4]; bool ret = true;
    switch (step) {
      case 0: stepInvulnerability(b, pokemon, move, targets, n, res); break;
      case 1: stepTryHit(b, pokemon, move, targets, n, res); break;
      case 2: stepTypeImmunity(b, pokemon, move, targets, n, res); break;
      case 3: stepTryImmunity(b, pokemon, move, targets, n, res); break;
      case 4: stepAccuracy(b, pokemon, move, targets, n, res); break;
      case 5: stepBreakProtect(b, move, targets, n); ret = false; break;   // (returns undefined: the targets stay)
      case 6: ret = false; break;   // stealBoosts
      case 7: { int k = -1;   // rnbmod S297: Thousand Arrows grounding an earlier target ends the move there
        if (b.dbl() && move.id == M_THOUSANDARROWS && move.spreadHit && n > 1) { int o[4]; for (int i = 0; i < n; i++) o[i] = targets[i]; std::sort(o, o + n, [&](int x, int y) { return b.bid(x) < b.bid(y); });
          for (int i = 0; i + 1 < n && k < 0; i++) if (!hasVol(b, o[i], (Vid)(VMOVE | M_SMACKDOWN)) && isGrounded(b, o[i]) <= 0) k = i;
          if (k >= 0) { Relay rr[4]; hitStepMoveHitLoop(b, o, k + 1, pokemon, move, rr); for (int i = 0; i < n; i++) { res[i] = Relay::f(); for (int j = 0; j <= k; j++) if (o[j] == targets[i]) res[i] = rr[j]; } } }
        if (k < 0) hitStepMoveHitLoop(b, targets, n, pokemon, move, res); break; }
    }
    if (!ret) continue;
    int k = 0; for (int i = 0; i < n; i++) { if (res[i].truthy() || (res[i].k == Relay::NUM && res[i].n == 0)) targets[k++] = targets[i]; if (res[i].k == Relay::FALSE_) atLeastOneFailure = true; }
    n = k;
    if (!n) break;
  }
  bool moveResult = n > 0;
  move.nHitTg = (int8_t)n; for (int i = 0; i < n; i++) move.hitTg[i] = (int8_t)targets[i];   // move.hitTargets
  if (!moveResult && !atLeastOneFailure) b.M(pokemon).moveThisTurnResult = TR_NULL;
  if (move.spreadHit && hkFull(b)) { auto sl = [&](int i) -> int32_t { return i < n ? hkIdx(b.hooks, targets[i]) | (b.M(targets[i]).position == 1 ? LX_SLOTB : 0) : 0; };   // getSlot(): also of a mon that just fainted
    lxAttr(b, LA_SPREAD, n, sl(0), sl(1), sl(2)); }
  return moveResult;
}

// tryMoveHit: a field or side move (weather, hazards, screens, Tailwind). No ported move has its own Try* / Hit callbacks but Aurora Veil's onTry
static bool tryMoveHitSide(Battle& b, int target, int pokemon, ActiveMove& move) {
  setActiveMove(b, &move, pokemon, target);
  auto fail = [&]() { lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); };
  if (move.id == M_AURORAVEIL && b.weather != C_HAIL) { fail(); return false; }
  Relay h = singleEvent(b, E_Try, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::undef());
  if (h.truthy()) h = singleEvent(b, E_PrepareHit, effMove(move.id), nullptr, target, pokemon, effMove(move.id), Relay::undef());
  if (h.truthy()) h = runEvent(b, E_PrepareHit, pokemon, target, effMove(move.id), Relay::undef());
  if (h.truthy()) h = runEvent(b, move.target == TG_ALL ? E_TryHitField : E_TryHitSide, target, pokemon, effMove(move.id), Relay::undef());
  if (!h.truthy()) { if (h.k == Relay::FALSE_) fail(); return false; }
  int t[1] = {target}; Relay o[1]; spreadMoveHit(b, t, 1, pokemon, move, MD(), false, false, o);
  return o[0].truthy() || (o[0].k == Relay::NUM && o[0].n == 0) || o[0].isUndef();
}
// ---------------------------------------------------------------- useMove / runMove
// pokemon.getMoveTargets
// battle.retargetLastMove: the |move| line names the last target when the chosen one is not among them (full log, doubles)
static void lxRetarget(Battle& b, int target, const int* t, int n) { if (!b.dbl() || !n) return; for (int i = 0; i < n; i++) if (t[i] == target) return; lxAttr(b, LA_RETARGET, hkRef(b, t[n - 1])); }
static int moveTargets(Battle& b, int pokemon, ActiveMove& move, int target, int* out) {
  switch (move.target) {
    case TG_ALL: case TG_FOESIDE: case TG_ALLYSIDE: case TG_ALLYTEAM: {   // alliesAndSelf() (alive), foes(true)
      int n = 0; if (move.target != TG_FOESIDE) n = b.alliesAndSelf(pokemon / 6, out);
      if (move.target == TG_ALL || move.target == TG_FOESIDE) n += b.foes(pokemon, out + n, true);
      lxRetarget(b, target, out, n); return n; }
    case TG_ALLADJ: case TG_ALLADJFOES: { int n = 0; const int p = move.target == TG_ALLADJ ? b.partner(pokemon) : -1; if (p >= 0 && b.M(p).hp > 0) out[n++] = p; n += b.foes(pokemon, out + n); lxRetarget(b, target, out, n); return n; }
    case TG_ALLIES: return b.alliesAndSelf(pokemon / 6, out);
    default: {
      const int selected = target;
      if (target < 0 || (b.M(target).fainted && target / 6 != pokemon / 6)) { int pt = getRandomTarget(b, pokemon, move.target); if (pt < 0) return 0; target = pt; }
      if (b.dbl() && !DEX.moves[move.id].tracksTarget && !move.tracksTarget && !(move.id == M_PURSUIT && (b.M(target).beingCalledBack || b.M(target).switchFlag)) && !((move.flags & F_CHARGE) && !hasVol(b, pokemon, C_TWOTURNMOVE) && !((move.id == M_SOLARBEAM || move.id == M_SOLARBLADE) && sunnyW(effWeather(b, pokemon))) && !(hasItem(b, pokemon, I_POWERHERB) && move.id != M_SKYDROP))) {   // not the charge turn of a two-turn move
        Relay r = runEvent(b, E_RedirectTarget, pokemon, pokemon, effMove(move.id), Relay::obj(target), false, true); if (r.k == Relay::OBJ) target = (int)r.n; }
      if (move.id == M_DRAGONDARTS && b.dbl() && !move.smartOff) {   // getSmartTargets
        const int t2 = b.partner(target); if (t2 >= 0 && t2 != pokemon && b.M(t2).hp > 0) { if (b.M(target).hp > 0) { if (selected != target) lxAttr(b, LA_RETARGET, hkRef(b, target)); out[0] = target; out[1] = t2; return 2; } target = t2; } }
      out[0] = target;
      if (b.M(target).fainted && !(move.flags & F_FUTUREMOVE)) return 0;
      if (b.dbl() && selected != target) lxAttr(b, LA_RETARGET, hkRef(b, target));
      return 1; }
  }
}
bool useMove(Battle& b, MoveId moveId, int pokemon, int target, EffRef sourceEffect) {
  Mon& u = b.M(pokemon);
  iceFaceStart(b, pokemon, target);   // S244
  u.moveThisTurnResult = TR_UNDEF;
  int8_t old = u.moveThisTurnResult;
  // ---- useMoveInner
  if (sourceEffect.none() && !b.effect.none()) sourceEffect = b.effect;
  ActiveMove& move = b.activeMove;   // runMove already made the ActiveMove the battle's active move
  // useMoveInner: only an undefined target (-1) is retargeted; runMove passes getTarget's null as -2, which stays null ([notarget] below)
  if (move.id == M_METALBURST) { const int k = metalBurstPick(b, pokemon); if (k >= 0) target = b.monAtBid(u.atkBy[k].slot); }   // runEvent('ModifyTarget'): its own onModifyTarget
  if (target == -2) target = -1; else if (target < 0) target = getRandomTarget(b, pokemon, move.target);
  if (move.target == TG_SELF || move.target == TG_ALLIES) target = pokemon;
  if (!sourceEffect.none()) { move.sourceEffect = sourceEffect; move.hasSourceEffect = true; }
  bool moveResult = false;
  setActiveMove(b, &move, pokemon, target);
  if (move.id == M_HIDDENPOWER) move.type = u.hpType ? u.hpType : (uint8_t)T_DARK;   // singleEvent('ModifyType', move): Hidden Power
  if (move.id == M_THUNDERWAVE && hasType(b, pokemon, T_ELECTRIC)) move.accuracy = 0;   // an Electric-type's never misses
  if (b.weather) switch (move.id) {   // (effectiveWeather: Utility Umbrella)   // the weather readers' onModifyType / onModifyMove
    case M_WEATHERBALL: if (const CondId w = effWeather(b, pokemon)) { move.type = rainy(w) ? T_WATER : sunnyW(w) ? T_FIRE : w == C_SANDSTORM ? T_ROCK : T_ICE; move.basePower *= 2; } break;
    case M_THUNDER: case M_HURRICANE: if (target >= 0) { const CondId w = effWeather(b, target); if (rainy(w)) move.accuracy = 0; else if (sunnyW(w)) move.accuracy = 50; } break;
    case M_BLIZZARD: if (b.weather == C_HAIL) move.accuracy = 0; break;
    default: break; }
  if (move.id == M_PURSUIT && target >= 0 && (b.M(target).beingCalledBack || b.M(target).switchFlag)) move.accuracy = 0;   // singleEvent('ModifyMove'): Pursuit
  if (move.id == M_CURSE) {   // onModifyMove: a non-Ghost user's Curse targets itself (nonGhostTarget); a Ghost's at an ally: a random foe
    const Tgt base = move.target;
    if (!hasType(b, pokemon, T_GHOST)) move.target = TG_SELF; else if (target >= 0 && target / 6 == pokemon / 6) move.target = TG_RANDOMNORMAL;
    if (move.target != base) target = getRandomTarget(b, pokemon, move.target); }
  if (move.id == M_SHELLSIDEARM) {   // rnbmod S204 onModifyMove: physical when its physical damage estimate is higher (boosted stored stats; no contact flag)
    if (target < 0) move.category = b.rnbSwapCat ? PHYSICAL : SPECIAL;
    else { auto st = [&](int r, int k) { const int s = b.M(r).boosts[k]; const int nn = s >= 0 ? 2 + s : 2, dd = s >= 0 ? 2 : 2 - s; return (int)std::floor((double)b.M(r).stats[k] * nn / dd); };
      const int lv = 2 * u.level / 5 + 2, bp = move.basePower;
      const double ph = std::floor(std::floor((double)lv * bp * st(pokemon, ATK) / st(target, DEF)) / 50), sp = std::floor(std::floor((double)lv * bp * st(pokemon, SPA) / st(target, SPD)) / 50);
      b.rnbSwapCat = ph > sp; move.category = ph > sp ? PHYSICAL : SPECIAL; } }
  if (hasHandler(effMove(move.id), E_ModifyType, PRE_ON)) singleEvent(b, E_ModifyType, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::obj(move.id));
  if (move.id != M_ROLLOUT && hasHandler(effMove(move.id), E_ModifyMove, PRE_ON)) singleEvent(b, E_ModifyMove, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::obj(move.id));
  if (move.id == M_ROLLOUT) singleEvent(b, E_ModifyMove, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::obj(move.id));   // (its handler adds the volatile: event source = the target)
  if (move.id == M_EXPANDINGFORCE && move.target != DEX.moves[move.id].target) target = getRandomTarget(b, pokemon, move.target);   // baseTarget !== move.target after the move's own onModifyMove
  runEvent(b, E_ModifyType, pokemon, target, effMove(move.id), Relay::obj(move.id));
  runEvent(b, E_ModifyMove, pokemon, target, effMove(move.id), Relay::obj(move.id));
  bool ok;
  if (u.fainted) { ok = false; goto done; }
  if (!b.rnbMLFound && move.id == b.rnbMLWant && pokemon == b.rnbMLUser) { b.rnbMLFound = true; b.rnbMLTgt = (int8_t)target; }
  b.logMoveLine = true; b.rnbLastUsedNext = move.id; hkLog(b, LG_MOVE, pokemon, move.id); lxMove(b, pokemon, move.id, target, sourceEffect);   // |move| line (full log: |move|who|Move|target[|[from] effect])
  if (b.trace) b.trace1("move " + monName(b, pokemon) + " " + DEX.moves[move.id].name + (target >= 0 ? " -> " + monName(b, target) : ""));
  if (target < 0) { b.trace1("-fail [notarget]"); lxAttr(b, LA_NOTARGET); lxFail(b, pokemon, LF2_PLAIN); ok = false; goto done; }
  {
    int tg[4]; int n = moveTargets(b, pokemon, move, target, tg);
    if (n) target = tg[n - 1];
    if ((sourceEffect.none() || sourceEffect.k == EK_MOVE || (sourceEffect.k == EK_COND && sourceEffect.id == (VMOVE | M_PURSUIT))) && (move.target != TG_FOESIDE || (move.flags & F_MUSTPRESSURE))) {   // DeductPP event (Pressure); a called move costs its caller PP
      int pt[4], np = n; if (move.flags & F_MUSTPRESSURE) np = b.foes(pokemon, pt); else for (int i = 0; i < n; i++) pt[i] = tg[i];
      int extra = 0; for (int i = 0; i < np; i++) if (pt[i] >= 0 && b.M(pt[i]).ability == A_PRESSURE) { const Relay r = runEvent(b, E_DeductPP, pt[i], pokemon, effMove(move.id), Relay::undef()); if (r.k == Relay::NUM) extra += (int)r.n; }
      const MoveId pm = sourceEffect.k == EK_MOVE ? (MoveId)sourceEffect.id : move.id;
      if (extra > 0) for (int i = 0; i < u.nmoves; i++) if (u.moves[i].id == pm) { u.moves[i].used = true; u.moves[i].pp = (int8_t)std::max(0, u.moves[i].pp - extra); break; } }
    Relay tr;
    // rnbmod's onTryMove for Explosion and Self-Destruct and Misty Explosion (inline): with no target the move fails before the user
    // faints (attrLastMove('[notarget]'), -fail, null), where Showdown gen 5+ faints it first. (Its Ice Face wrapper: Ice Face is refused.)
    if ((move.id == M_EXPLOSION || move.id == M_SELFDESTRUCT || move.id == M_MISTYEXPLOSION) && !n) { b.trace1("-fail [notarget]"); lxAttr(b, LA_NOTARGET); lxFail(b, pokemon, LF2_PLAIN); tr = Relay::nul(); }
    else if ((move.id == M_EXPLOSION || move.id == M_SELFDESTRUCT) && iceFaceExplode(b, pokemon)) tr = Relay::f();
    else tr = singleEvent(b, E_TryMove, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::undef());
    if (tr.truthy()) tr = runEvent(b, E_TryMove, pokemon, target, effMove(move.id), Relay::undef());
    if (!tr.truthy()) { ok = false; move.mindBlownRecoil = false; b.M(pokemon).moveThisTurnResult = tr.k == Relay::NUL ? TR_NULL : TR_FALSE; goto done_tr; }
    if (move.ignoreImmunity < 0) move.ignoreImmunity = move.category == STATUS ? 1 : 0;
    if (move.selfdestruct == 1) pokemonFaint(b, pokemon, pokemon, effMove(move.id));   // selfdestruct 'always' (gen 5+: before the target check)
    if (move.target == TG_ALL || move.target == TG_FOESIDE || move.target == TG_ALLYSIDE || move.target == TG_ALLYTEAM) moveResult = tryMoveHitSide(b, n ? tg[0] : -1, pokemon, move);
    else {
    if (!n) { b.trace1("-fail [notarget]"); lxAttr(b, LA_NOTARGET); lxFail(b, pokemon, LF2_PLAIN); ok = false; goto done; }
    moveResult = trySpreadMoveHit(b, tg, n, pokemon, move); }
    const MoveId own = move.id;   // (move IS b.activeMove: the next line replaces it)
    if (b.rnbNested && !moveResult) b.activeMove = b.rnbNestedAM;   // a move called from this one (Me First): battle.activeMove is the called move from here on
    if (DEX.moves[move.id].hasSelfBoost && moveResult && !(move.rnbFirstTgt >= 0 && !move.rnbFirstHit1)) moveHit(b, pokemon, pokemon, move, {5, -1}, false, true);   // move.selfBoost (rnbmod S161: a spread move's needs its first ROM target)
    if (!u.hp) pokemonFaint(b, pokemon, pokemon, effMove(own));
    if (!moveResult) { singleEvent(b, E_MoveFail, effMove(own), nullptr, target, pokemon, effMove(own), Relay::undef()); ok = false; goto done; }
    if (!(move.hasSheerForce && hasAbility(b, pokemon, A_SHEERFORCE))) {
      singleEvent(b, E_AfterMoveSecondarySelf, effMove(move.id), nullptr, pokemon, target, effMove(move.id), Relay::undef());
      runEvent(b, E_AfterMoveSecondarySelf, pokemon, target, effMove(move.id), Relay::undef());
    } else if (hasItem(b, pokemon, I_SHELLBELL) && u.hp) singleEvent(b, E_AfterMoveSecondarySelf, {EK_ITEM, (uint16_t)I_SHELLBELL}, &u.itemState, pokemon, target, effMove(move.id), Relay::undef());   // rnbmod S201: Sheer Force does not stop Shell Bell
    ok = true;
  }
done:
  if (old == u.moveThisTurnResult) u.moveThisTurnResult = ok ? TR_TRUE : TR_FALSE;
  return ok;
done_tr:
  // useMoveInner returned tryMoveResult (false or null)
  if (old == TR_UNDEF) {}
  return false;
}
static void runMove0(Battle& b, MoveId moveId, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove);
// actions.useMove(move, pokemon, {target}) from inside a running move (Me First): a new ActiveMove with the running move's priority and
// pranksterBoosted; the caller's flow goes on with its own move object, while battle.activeMove stays the called move (runMove0 reads it back)
bool useMoveNested(Battle& b, MoveId moveId, int pokemon, int target, EffRef sourceEffect, bool bounced) {
  if ((moveId == M_SURGINGSTRIKES || moveId == M_DOUBLEIRONBASH) && b.hasActiveMove && (b.activeMove.id == M_MIRRORMOVE || b.activeMove.id == M_METRONOME || b.activeMove.id == M_COPYCAT || b.activeMove.id == M_ASSIST)) { b.errors++; b.unsupported = "a move that calls Surging Strikes: the ROM freezes"; return false; }   // rnbmod S261b
  ActiveMove outer = b.activeMove; const bool had = b.hasActiveMove;
  ActiveMove inner = makeActiveMove(moveId);
  if (had) { inner.priority = outer.priority; inner.pranksterBoosted = outer.pranksterBoosted && !bounced; } inner.hasBounced = bounced;
  setActiveMove(b, &inner, pokemon, target);
  if (sourceEffect.none() && !b.effect.none()) sourceEffect = b.effect;
  const bool r = useMove(b, moveId, pokemon, target, sourceEffect);
  b.rnbNestedAM = b.activeMove; b.rnbNested = true;
  b.activeMove = outer; b.hasActiveMove = had;
  return r;
}
// rnbmod S271: a two-turn move whose charge turn ran while the foe was already fainted does nothing on its release turn
static void runMove1(Battle& b, MoveId moveId, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove, int ptgt);
// rnbmod S296: a powder move stopped by the target's powder immunity (Grass; Overcoat / Safety Goggles: refused) does not lock a Choice holder
// into it (the target is asked for first, in both formats: a random one is a die)
void runMove(Battle& b, MoveId moveId, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove) {
  const bool had = hasVol(b, pokemon, C_CHOICELOCK);
  const int ptgt = (DEX.moves[moveId].flags & F_POWDER) ? getTarget(b, pokemon, moveId, targetLoc, -1) : -1;
  const uint16_t dn = b.dancing; if (sourceEffect.k == EK_ABILITY && sourceEffect.id == A_DANCER) b.dancing |= (uint16_t)(1u << pokemon);
  runMove1(b, moveId, pokemon, targetLoc, sourceEffect, originalTarget, externalMove, ptgt);
  b.dancing = dn;
  if (ptgt >= 0 && !had && ptgt != pokemon && hasVol(b, pokemon, C_CHOICELOCK) && (hasType(b, ptgt, T_GRASS) || hasAbility(b, ptgt, A_OVERCOAT) || b.M(ptgt).item == I_SAFETYGOGGLES)) deleteVol(b, pokemon, C_CHOICELOCK);
}
static void runMove1(Battle& b, MoveId moveId, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove, int ptgt) {
  (void)ptgt; const Vid v = (Vid)(VMOVE | moveId);
  if (b.dbl()) {   // (S271 and S144 are singles rules)
    const MoveData& d = DEX.moves[moveId]; const EffState* enc = getVol(b, pokemon, (Vid)(VMOVE | M_ENCORE));   // S276: an Encored move goes at a random foe
    if (enc && enc->move == moveId && (d.target == TG_NORMAL || d.target == TG_ANY || d.target == TG_ADJFOE) && !hasVol(b, pokemon, v) && !hasVol(b, pokemon, C_LOCKEDMOVE) && !hasVol(b, pokemon, C_TWOTURNMOVE)) {
      const int t = getRandomTarget(b, pokemon, d.target); if (t >= 0) targetLoc = getLocOf(b, pokemon, t); }
    runMove0(b, moveId, pokemon, targetLoc, sourceEffect, originalTarget, externalMove); return; }
  const int foe = b.activeRef(1 - pokemon / 6);
  const bool dead = (DEX.moves[moveId].flags & F_CHARGE) && !hasVol(b, pokemon, v) && (foe < 0 || b.M(foe).fainted || !b.M(foe).hp);
  const bool own = b.rnbHazardOwn; b.rnbHazardOwn = pokemon >= 6 && (foe < 0 || b.M(foe).fainted || !b.M(foe).hp);
  runMove0(b, moveId, pokemon, targetLoc, sourceEffect, originalTarget, externalMove);
  b.rnbHazardOwn = own;
  if (dead && hasVol(b, pokemon, v)) b.M(pokemon).rnbChargeNoTgt = moveId;
}
static void runMove0(Battle& b, MoveId moveId, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove) {
  if (b.hooks) hkRunMove(b, pokemon, moveId);
  Mon& u = b.M(pokemon);
  // rnbmod runMove wrapper prologue + log segment for __rnbLMF
  u.rnbOozeHit = false; b.rnbHitReset = false; b.rnbSwapCat = false; b.rnbLastUsedNext = M_NONE;
  int32_t c0 = b.logCant, i0 = b.logImmune, m0 = b.logMiss, p0 = b.logProtect, f0 = b.logFailHeal; const int mBid = b.bid(pokemon) & 3; const uint8_t mb0 = b.logMissBy[mBid];
  const bool mlFound0 = b.rnbMLFound; const int8_t mlTgt0 = b.rnbMLTgt, mlUser0 = b.rnbMLUser; const MoveId mlWant0 = b.rnbMLWant;   // (S205: this move's first |move| line)
  b.rnbMLFound = false; b.rnbMLTgt = -1; b.rnbMLWant = moveId; b.rnbMLUser = (int8_t)pokemon;
  u.activeMoveActions++;
  int target = getTarget(b, pokemon, moveId, targetLoc, originalTarget);
  int prio0 = -999;
  if (moveId != M_STRUGGLE && !externalMove) {   // runEvent('OverrideAction'): Encore's onOverrideAction (the move keeps the chosen move's priority)
    Relay ch = runEvent(b, E_OverrideAction, pokemon, target, effMove(moveId), Relay::obj(moveId));
    if (ch.k == Relay::OBJ && (MoveId)(int)ch.n != moveId) { prio0 = b.rnbHasPrioNext ? b.rnbPrioNext : DEX.moves[moveId].priority; moveId = (MoveId)(int)ch.n; target = getRandomTarget(b, pokemon, DEX.moves[moveId].target); }
  }
  ActiveMove move = makeActiveMove(moveId);
  move.pranksterBoosted = b.rnbPrankNext; b.rnbPrankNext = false;   // (the action's move object: kept through an OverrideAction)
  if (prio0 != -999) move.priority = prio0; else if (b.rnbHasPrioNext) move.priority = b.rnbPrioNext;
  b.rnbHasPrioNext = false;
  move.isExternal = externalMove;
  setActiveMove(b, &move, pokemon, target);
  ActiveMove& am = b.activeMove;
  Relay willTryMove = runEvent(b, E_BeforeMove, pokemon, target, effMove(moveId), Relay::undef());
  bool early = false;
  if (!willTryMove.truthy()) {
    runEvent(b, E_MoveAborted, pokemon, target, effMove(moveId), Relay::undef());
    clearActiveMove(b, true);
    u.moveThisTurnResult = willTryMove.k == Relay::NUL ? TR_NULL : TR_FALSE;
    early = true;
  } else if (moveId == M_BIDE && hasVol(b, pokemon, (Vid)(VMOVE | M_BIDE))) {   // beforeMoveCallback
    clearActiveMove(b, true); u.moveThisTurnResult = TR_FALSE; early = true;
  } else if (moveId == M_FOCUSPUNCH && hasVol(b, pokemon, (Vid)(VMOVE | M_FOCUSPUNCH)) && getVol(b, pokemon, (Vid)(VMOVE | M_FOCUSPUNCH))->lostFocus) {   // beforeMoveCallback
    b.logCant++; lxCant(b, pokemon, LC_FOCUSPUNCH, M_FOCUSPUNCH); clearActiveMove(b, true); u.moveThisTurnResult = TR_FALSE; early = true;
  } else {
    u.lastDamage = 0;
    if (!externalMove) {
      MoveId locked = getLockedMove(b, pokemon);
      if (!locked) {
        int k = -1; for (int i = 0; i < u.nmoves; i++) if (u.moves[i].id == moveId) { k = i; break; }
        bool deducted = false;
        if (k >= 0) { u.moves[k].used = true; if (u.moves[k].pp) { u.moves[k].pp -= 1; deducted = true; } }
        if (!deducted && moveId != M_STRUGGLE) { b.logCant++; lxCant(b, pokemon, LC_NOPP, moveId); clearActiveMove(b, true); u.moveThisTurnResult = TR_FALSE; early = true; }
      } else sourceEffect = effCond(C_LOCKEDMOVE);
      if (!early) { u.lastMove = moveId; u.lastMoveTargetLoc = (int8_t)targetLoc; u.moveThisTurn = moveId;   // pokemon.moveUsed(move, targetLoc)
        // sim.js moveUsed hook (e2e E-04, the ROM's protectUses): a Protect-family move starts a use (the count restarts unless the last move
        // used was one too); addVolatile counts it when its volatile lands (mons.cpp)
        bool isP = protectUseMove(moveId); if (isP) { if (!u.rnbLastProt) u.rnbProtUses = 0; u.rnbProtTry = true; } u.rnbLastProt = isP; }
    }
    if (!early) {
      const bool noLock = externalMove && !hasVol(b, pokemon, C_LOCKEDMOVE);   // Dancer's Petal Dance does not lock
      const bool nest0 = b.rnbNested; b.rnbNested = false;
      bool did = useMove(b, moveId, pokemon, target < 0 ? -2 : target, sourceEffect);   // (-2: getTarget's null, e.g. a normal move at the user's own slot)
      MoveId after = moveId;   // runMove: move = this.battle.activeMove (a called move, when the move called one)
      if (b.rnbNested) { b.activeMove = b.rnbNestedAM; b.hasActiveMove = true; after = b.activeMove.id; }
      b.rnbNested = nest0;
      b.lastSuccessfulMoveThisTurn = did && b.hasActiveMove ? am.id : M_NONE;
      singleEvent(b, E_AfterMove, effMove(after), nullptr, pokemon, target, effMove(after), Relay::undef());   // the move's own onAfterMove (Rollout)
      runEvent(b, E_AfterMove, pokemon, target, effMove(after), Relay::undef());
      if (did && b.hasActiveMove && (b.activeMove.flags & F_DANCE) && !b.activeMove.isExternal) {   // Dancer: slowest first (raw Speed), then the newest ability
        int act[4], dn[4], nd = 0; const int na = b.allActive(act); for (int i = 0; i < na; i++) if (act[i] != pokemon && hasAbility(b, act[i], A_DANCER) && !semiInvulnerable(b, act[i])) dn[nd++] = act[i];
        std::stable_sort(dn, dn + nd, [&](int x, int y) { const int d = b.M(x).stats[SPE] - b.M(y).stats[SPE]; return d ? d < 0 : b.M(x).abilityState.effectOrder > b.M(y).abilityState.effectOrder; });
        const int t1 = b.activeTarget; const MoveId dm = b.activeMove.id;
        for (int i = 0; i < nd; i++) { if (faintMessages(b)) break; if (b.M(dn[i]).fainted) continue;
          const int dt = t1 >= 0 && t1 / 6 != dn[i] / 6 && pokemon / 6 == dn[i] / 6 ? t1 : pokemon;
          runMove(b, dm, dn[i], getLocOf(b, dn[i], dt), {EK_ABILITY, (uint16_t)A_DANCER}, -1, true); } }
      if (noLock) deleteVol(b, pokemon, C_LOCKEDMOVE);
      faintMessages(b);
      checkWin(b, -1);
    }
  }
  // rnbmod R5 S205: scripts with a second ppreduce (Triple Kick / Axel, Eerie Spell: when the move did not miss and no Protect-like stopped it;
  // Spit Up / Defog / Parting Shot: when it missed) take 1 more PP (+1 if the logged target has Pressure); not for a called move
  if (b.rnbMLFound && sourceEffect.k != EK_MOVE && !externalMove) {
    const int rule = (moveId == M_TRIPLEKICK || moveId == M_TRIPLEAXEL || moveId == M_EERIESPELL) ? 1 : (moveId == M_SPITUP || moveId == M_DEFOG || moveId == M_PARTINGSHOT) ? 2 : 0;
    const bool missed = b.logMissBy[mBid] != mb0 || b.logProtect != p0, spitProt = moveId == M_SPITUP && b.logProtect != p0;
    if (rule && (rule == 1 ? !missed : (missed && !spitProt))) for (int i = 0; i < u.nmoves; i++) if (u.moves[i].id == moveId) {
      if (u.moves[i].pp > 0) { const int t = b.rnbMLTgt; const int pr = t >= 0 && t != pokemon && b.M(t).hp && hasAbility(b, t, A_PRESSURE) ? 1 : 0; u.moves[i].pp = (int8_t)std::max(0, u.moves[i].pp - 1 - pr); }
      break; }
  }
  b.rnbMLFound = mlFound0; b.rnbMLTgt = mlTgt0; b.rnbMLWant = mlWant0; b.rnbMLUser = mlUser0;
  if (moveId != M_EXPLOSION && moveId != M_SELFDESTRUCT && moveId != M_MISTYEXPLOSION && moveId != M_MINDBLOWN) eePending(b, moveId);   // S119
  // rnbmod runMove wrapper epilogue: __rnbLMF from this move's log segment (no '|cant|' line: keep the old value)
  if (b.logCant == c0) {
    bool immune = b.logImmune != i0, miss = b.logMiss != m0, prot = b.logProtect != p0, failHeal = b.logFailHeal != f0;
    u.rnbLMF = (u.moveThisTurnResult == TR_FALSE || immune) && !(miss || prot || failHeal);
  }
  if (!b.rnbHitReset) b.rnbHpDealt = 0;
  if (b.rnbLastUsedNext) b.rnbLastUsedMove = b.rnbLastUsedNext;   // rnbmod S257
  if (u.rnbOozeHit) { u.rnbOozeHit = false;   // S166
    if (u.hp && hasItem(b, pokemon, I_EJECTBUTTON) && canSwitch(b, pokemon / 6)) { int act[4]; const int n = b.allActive(act); bool any = false; for (int i = 0; i < n; i++) any |= b.M(act[i]).switchFlag != 0;
      if (!any) { u.switchFlag = true; if (!useItem(b, pokemon)) u.switchFlag = false; } } }
  if (b.nSymb) symbiosisPending(b);   // S163
}
void futureMoveHit(Battle& b, int source, int target, MoveId id, bool infiltrates, bool normal) {   // new Move(moveData): no callbacks, ignoreImmunity false
  ActiveMove m = makeActiveMove(id); m.futureHit = true; m.ignoreImmunity = 0; m.infiltrates = infiltrates; if (normal) m.type = T_NORMAL;
  setActiveMove(b, &m, source, target);
  int tg[4] = {target}; trySpreadMoveHit(b, tg, 1, source, b.activeMove);
}
// Bide's release: actions.tryMoveHit(target, pokemon, moveData {damage: totalDamage * 2, flags contact+protect, type Normal})
Relay tryMoveHitBide(Battle& b, int target, int pokemon, int fixedDamage) {
  ActiveMove saved = b.activeMove; bool hadAM = b.hasActiveMove; int8_t sp = b.activePokemon, st = b.activeTarget;
  ActiveMove m = makeActiveMove(M_BIDE); m.fixedDamage = fixedDamage; m.isBideRelease = true; m.accuracy = 0; m.category = PHYSICAL; m.priority = 1; m.ignoreImmunity = 0;   // (the moveData has no ignoreImmunity: a Ghost type is immune)
  m.flags = F_CONTACT | F_PROTECT; m.type = T_NORMAL; m.target = TG_NORMAL;
  setActiveMove(b, &m, pokemon, target);
  // Try / PrepareHit (moveData has no callbacks) + runEvent('PrepareHit') + runEvent('TryHitSide')
  Relay hr = runEvent(b, E_PrepareHit, pokemon, target, effMove(M_BIDE), Relay::undef());
  if (hr.truthy()) hr = runEvent(b, E_TryHitSide, target, pokemon, effMove(M_BIDE), Relay::undef());
  if (hr.k == Relay::FALSE_) { lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); }   // tryMoveHit: -fail + [still]
  Relay out[1] = {Relay::f()};
  if (hr.truthy()) {
    b.rnbTgt = b.bid(target);   // rnbmod spreadMoveHit wrapper: gBattlerTarget = the last target
    // moveHit -> spreadMoveHit on a copy of the moveData: no TryHit callback, TryPrimaryHit, getDamage = moveData.damage
    ActiveMove& am = b.activeMove;
    Relay dmg = Relay::t();
    dmg = runEvent(b, E_TryPrimaryHit, target, pokemon, effMove(M_BIDE), Relay::undef());
    if (dmg.truthy()) {
      b.activeTarget = (int8_t)target;
      bool undef = false; int d = getDamage(b, pokemon, target, am, false, &undef);
      Relay o;
      if (d < 0) { o = Relay::f(); lxFail(b, pokemon, LF2_PLAIN); lxAttr(b, LA_STILL); } else { spreadDamage1(b, Relay::num(d), target, pokemon, effMove(M_BIDE), false, &o); b.rnbHpDealt = 0; b.rnbHitReset = true; }
      out[0] = o;
      if (o.k == Relay::NUM) { int dt[1] = {target}; Relay dd[1] = {o}; runEventArr(b, E_DamagingHit, dt, 1, pokemon, effMove(M_BIDE), dd, true); }
    }
  }
  if (hadAM) { b.activeMove = saved; b.hasActiveMove = true; } else b.hasActiveMove = false;
  b.activePokemon = sp; b.activeTarget = st;
  return out[0];
}
}  // namespace rnb
