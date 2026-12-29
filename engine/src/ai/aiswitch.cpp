// The pickers of tool/lib/ai.js with opts.exact: switchIn (RNB_SwitchInScore, the forced send-in and U-turn), hardSwitchTarget (FUN_0807b810)
// and the gates of hardSwitchPossible / perishSwitch. A candidate is scored in the AI battler's slot: it inherits that slot's status3.
#include "aictx.h"
#include <algorithm>
#include <cmath>
#include <limits>

namespace ai {
static AMon withMeta(const AMon& p) { AMon q = withState(p, WS{}); q.meta = p.meta; return q; }
static AMon withMF(const AMon& p, int movedFirst) { if (!movedFirst) return p; AMon q = withMeta(p); q.meta.movedFirst = movedFirst; return q; }
static bool terrainSeed(int it) { return it > 0 && (it == IT("Electric Seed") || it == IT("Grassy Seed") || it == IT("Misty Seed") || it == IT("Psychic Seed")); }
static AMon seedOff(const AMon& p) { WS ch; ch.hasItem = true; ch.item = IT("Leftovers"); AMon q = withState(p, ch); q.meta = p.meta; return q; }
static AMon slotInherit(AMon c, Vols sv, const AField& f) {
  if (!sv) return c;
  if (vhas(sv, VB_gastroacid) && c.c.ability) c = withAbility(c, inertAbility());
  return markItemOff(withCritVolatiles(c, sv), sv, f);
}
static void ngPair(AMon& c, AMon& pl) {
  const bool a = hasAb(c, {AB("Neutralizing Gas")}), b = hasAb(pl, {AB("Neutralizing Gas")});
  if (a && !b) pl = withAbility(pl, inertAbility()); else if (b && !a) c = withAbility(c, inertAbility());
}
// a guaranteed crit's roll: one draw per (direction, move) of the candidate's score, asked for when the score first needs it (enumRollDist)
struct Rolls { struct K { bool taken; int mv, r; }; std::vector<K> k; int of(bool taken, int mv) { for (const K& x : k) if (x.taken == taken && x.mv == mv) return x.r; const int r = rIndex(16); k.push_back({taken, mv, r}); return r; } };
struct MV1 { int mv; DView d; double val(Rolls& R, bool taken) const { return !d.ok ? 0 : d.crit ? d.rolls[15 - R.of(taken, mv)] : d.max; } };
static bool pickDistribution(const std::vector<RDist>& dists, double floor_, double* out) {   // an empty distribution: not a candidate
  for (size_t i = 0; i < dists.size(); i++) { double tot = 0;
    for (size_t q = 0; q < dists[i].size(); q++) { const double v = dists[i].v[q]; if (!(v > floor_)) continue; double pr = dists[i].w[q];
      for (size_t j = 0; j < dists.size(); j++) { if (j == i || !dists[j].size()) continue; pr *= pOf(dists[j], [&](double x) { return j < i ? x < v : x <= v; }); } tot += pr; }
    out[i] = tot; }
  return true;
}
static bool boomOrGambit(int mv) { return IDSET("BOOM", mv) || mv == MV("Final Gambit"); }
bool switchInExact(Bail& b, std::vector<AMon> cands, AMon player, const SwOpts& o, SwOut& out) {
  if (cands.size() > 6) { b.set("candidates"); return false; }
  for (AMon& c : cands) fixMoveCats(c); fixMoveCats(player); const AField& f = o.f; const Vols pv = o.playerVol, sv = o.slotVol & V_SLOT3;
  const int pSpe0 = aiSpeed(b, player, f); player = withForecast(withCritVolatiles(player, pv), f, {}); const int semi = semiOf(pv); const int pSpe = pSpe0;   // (speedOf: before the two view changes, which do not touch it)
  std::vector<RDist> dists(cands.size());
  for (size_t i = 0; i < cands.size(); i++) {
    const AMon& c0 = cands[i]; if (hpLE(c0.c, 0)) continue; AMon c = c0; bool view = false;
    if (dex().sp[c0.c.name].preMega) { const SpeciesD& d = dex().sp[c0.c.name]; WS ch; ch.species = d.preMega; ch.ability = o.megaBaseAbility ? o.megaBaseAbility : d.preMegaAb; if (d.preMega < 0 || ch.ability <= 0) { b.set("the base form of a mega"); return false; }
      c = withState(c0, ch); c.meta = c0.meta; view = true; }
    c = withMF(c, o.movedFirst); if (terrainSeed(c.c.item)) c = seedOff(c); c = slotInherit(c, sv, f);
    AMon pl = player; ngPair(c, pl); AField fC = f;
    if (o.battler >= 0 && f.doubles) { c = withMeta(c); c.meta.battler = o.battler; pl = withMeta(pl); pl.meta.battler = o.playerBattler; fC.spreadAlive = true; fC.alive[o.battler] = true; }
    if (o.moldBreaker == 3 || (o.moldBreaker == 2 && moldBreaker(c0) && !vhas(o.slotVol, VB_gastroacid)) || (o.moldBreaker == 1 && moldBreaker(player) && !vhas(pv, VB_gastroacid))) fC.mbBypass = true;
    const int cSpe = aiSpeed(b, c, f); const bool faster = f.trickRoom ? cSpe <= pSpe : cSpe >= pSpe;
    std::vector<MV1> dealt, taken; bool anyAi = false;
    for (int k = 0; k < c.nmoves; k++) { const AMove& m = c.moves[k]; if (m.cat == CAT_STATUS || boomOrGambit(m.calc)) continue;
      VExtra x; x.staleAbility = o.faintedAbility; x.attVols = sv; x.semi = semi; x.postKO = true; dealt.push_back({m.calc, viewDamage(b, c, pl, m.name, fC, MODE_SWITCH, x)}); if (b.why) return false; if (dealt.back().d.ok) anyAi = true; }
    const AMon att = withMF(pl, o.movedFirst); AField fG = fC;
    if (o.partner && hpGT(o.partner->c, 0)) { if (hasAb(*o.partner, {AB("Friend Guard")}) && !fC.mbBypass) fG.ai.friendGuard = true; if (hasAb(*o.partner, {AB("Flower Gift")})) fG.ai.flowerGift = true; }
    for (int k = 0; k < player.nmoves; k++) { const AMove& m = player.moves[k]; if (m.cat == CAT_STATUS || boomOrGambit(m.calc)) continue;
      VExtra x; x.defVols = sv; x.airborne = semi >= 0; x.attVols = pv; taken.push_back({m.calc, viewDamage(b, att, c, m.name, fG, MODE_SWITCH_PLAYER, x)}); if (b.why) return false; }
    const bool guard = hasAb(view ? c : c0, {AB("Sturdy")}) || hasIt(c0, {IT("Focus Sash")});
    explore(b, [&]() {   // scoreSI (its tests are read when the ROM's order reaches them: the same results as computing them all first)
        Rolls R; double aiMax = 0, plMax = 0; for (const MV1& x : dealt) if (x.d.ok) aiMax = std::max(aiMax, x.val(R, false)); for (const MV1& x : taken) if (x.d.ok) plMax = std::max(plMax, x.val(R, true));
        auto pct = [](const AMon& p, double v) { return hpMono(p.c, [v](int h) { return std::floor(100 * v / h); }); };
        int s = faster ? 7 : 6;
        if (c.c.name == SP("Ditto")) s += 2;
        else if (!faster && hpLE(c.c, plMax) && !(guard && hpEQ(c0.c, c0.maxHP()))) s -= 3;
        else if (c.c.name == SP("Wynaut") || c.c.name == SP("Wobbuffet")) s += 2;
        else if (anyAi && hpLE(player.c, aiMax)) s += 4;
        else if (pct(player, aiMax) > pct(c, plMax)) s += 2;
        return s; }, [&](int s, double w) { dists[i].add(s, w); });
    if (b.why) return false;
  }
  out.n = (int)cands.size(); return pickDistribution(dists, -std::numeric_limits<double>::infinity(), out.byIndex);
}
bool hardSwitchTargetExact(Bail& b, std::vector<AMon> bench, const AMon* player0, const AField& f, const HsOpts& o, HsOut& out) {
  if (!player0) { b.set("hard switch with no foe across (ai.js gives no exact odds)"); return false; }
  if (bench.size() > 6) { b.set("bench"); return false; }
  AMon player = *player0; for (AMon& c : bench) fixMoveCats(c); fixMoveCats(player); const Vols pv = o.playerVol, sv = o.slotVol & V_SLOT3;
  player = withForecast(withCritVolatiles(player, pv), f, {}); const int semi = semiOf(pv); const AMon pl = withMF(player, o.movedFirst);
  const bool fg = o.partner && hpGT(o.partner->c, 0) && (hasAb(*o.partner, {AB("Friend Guard")}) || hasAb(*o.partner, {AB("Flower Gift")}));   // (either one: the JS puts Friend Guard into the candidate's field)
  const int pSpe = aiSpeed(b, player, f); bool faster = false; std::vector<RDist> dists(bench.size());
  for (size_t i = 0; i < bench.size(); i++) {
    if (hpLE(bench[i].c, 0)) continue;
    AMon c = bench[i]; if (terrainSeed(c.c.item)) c = seedOff(c); c = slotInherit(withMF(c, o.movedFirst), sv, f); AMon p0 = pl; ngPair(c, p0);
    AField fG = f; if (fg) fG.ai.friendGuard = true;
    const bool own = pSpe <= aiSpeed(b, c, f); if (own) faster = true; const bool fast = faster; std::vector<MV1> taken, dealt;
    for (int k = 0; k < player.nmoves; k++) if (player.moves[k].cat != CAT_STATUS) { VExtra x; x.airborne = semi >= 0; x.defVols = sv; x.attVols = pv; taken.push_back({player.moves[k].calc, viewDamage(b, p0, c, player.moves[k].name, fG, MODE_SWITCH_PLAYER, x)}); if (b.why) return false; }
    for (int k = 0; k < c.nmoves; k++) if (c.moves[k].cat != CAT_STATUS) { VExtra x; x.semi = semi; x.attVols = sv; dealt.push_back({c.moves[k].calc, viewDamage(b, c, p0, c.moves[k].name, f, MODE_SWITCH, x)}); if (b.why) return false; }
    explore(b, [&]() {   // scoreH
        Rolls R; int s = own ? 51 : 50; double maxTaken = 0, maxDealt = 0;
        for (const MV1& x : taken) { const double t = x.val(R, true); maxTaken = std::max(maxTaken, t); if (hpLE(c.c, t) || (!fast && hpMono(c.c, [t](int h) { return t >= (h >> 1); }))) { s -= 20; break; } }
        for (const MV1& x : dealt) { const double t = x.val(R, false); maxDealt = std::max(maxDealt, t); if (hpLE(player.c, t)) { s += 4; break; } }
        if (hpMono(c.c, [maxTaken](int h) { return std::floor(maxTaken * 100 / h); }) < hpMono(player.c, [maxDealt](int h) { return std::floor(maxDealt * 100 / h); })) s += 2;
        return s; }, [&](int s, double w) { dists[i].add(s, w); });
    if (b.why) return false;
  }
  pickDistribution(dists, 49, out.dist); double none = 1; for (const RDist& d : dists) if (d.size()) none = none * pOf(d, [](double v) { return !(v > 49); });
  out.distNone = none; return true;
}
// ai.js abilityTrapsAI(ai, player, f, foes): foes = your battlers on the field (singles: the one)
bool abilityTrapsAI(const AMon& ai, std::initializer_list<const AMon*> foes, const AField& f) {
  if (hasTy(ai, TY("Ghost")) || hasAb(ai, {AB("Neutralizing Gas")})) return false;
  for (const AMon* p : foes) { if (!p || !hpGT(p->c, 0)) continue;
    if ((hasAb(*p, {AB("Shadow Tag")}) && !hasAb(ai, {AB("Shadow Tag")})) || (hasAb(*p, {AB("Arena Trap")}) && calcGrounded(ai, f)) || (hasAb(*p, {AB("Magnet Pull")}) && hasTy(ai, TY("Steel")))) return true; }
  return false;
}
bool hardSwitchGates(const AMon& ai, const AMon& player, const AField& f, Vols aiVol, Vols playerVol) {
  int bst = 0; for (int s = 0; s < 6; s++) bst += ai.c.bs[s]; if (bst && bst <= 309) return false;
  if (aiVol & V_TRAP) return false; if (abilityTrapsAI(ai, {&player}, f)) return false; if (playerVol & V_SEMI) return false;
  return !hpLT(ai.c, ai.maxHP() / 2);
}
}  // namespace ai
