// tool/lib/ai.js scoreMoves / scoreMovesDoubles with state.exact: the setup, one AI move as the AI sees it (aiMoveEntry), the threat
// (playerThreat), the ROM flag pipeline and the exact enumeration of tool/lib/aiexact.js (aictx.h). The rules are in aicbm.cpp (CheckBadMove)
// and aistatic.cpp (CheckViability). Function names and order follow the JS.
#include "aictx.h"
#include <algorithm>
#include <cmath>

namespace ai {
AMon markItemOff(const AMon& p, Vols v, const AField& f) { if (!(vhas(v, VB_embargo) || f.magicRoom)) return p; AMon q = withState(p, WS{}); q.meta = p.meta; q.meta.itemOff = true; return q; }
AMon withForecast(const AMon& p, const AField& f, std::initializer_list<const AMon*> others) {
  if (!hasAb(p, {AB("Forecast")}) || p.c.name != SP("Castform")) return p;
  const int w = f.weather, t = isSun(w) ? TY("Fire") : isRain(w) ? TY("Water") : w == W_HAIL || w == W_SNOW ? TY("Ice") : 0;
  if (!t || noWeatherAb(p)) return p; for (const AMon* o : others) if (o && noWeatherAb(*o)) return p;
  AMon q = withState(p, WS{}); q.meta = p.meta; q.c.ntypes = 1; q.c.types[0] = t; q.c.types[1] = 0; return q;   // (the instance's types only: a later withState drops them, as in the JS)
}
int semiOf(Vols v) { for (int k : {VB_dig, VB_dive, VB_fly, VB_bounce, VB_skydrop, VB_phantomforce, VB_shadowforce}) if (vhas(v, k)) return k; return -1; }
static int revealedOf(Vols v) { return vhas(v, VB_foresight) ? 1 : vhas(v, VB_miracleeye) ? 2 : 0; }
static AMon withStockpile(const AMon& p, int n) { AMon q = withState(p, WS{}); q.meta = p.meta; q.meta.stockpile = n; return q; }
// ---------------------------------------------------------------- who strikes first (setup / recovery rules), the threat
static WSF aiStrikesFirst(Bail& b, const AMon& ai, const AMon& pl, const AField& f) {
  auto custap = [](const AMon& p, const AMon& o) { return hasIt(p, {IT("Custap Berry")}) && !hasAb(p, {AB("Klutz")}) && !hasAb(o, {AB("Unnerve"), AB("As One (Glastrier)"), AB("As One (Spectrier)"), AB("As One")}) &&
    hpGT(p.c, 0) && (hpLE(p.c, p.maxHP() / 4) || (hasAb(p, {AB("Gluttony")}) && hpLE(p.c, p.maxHP() / 2))); };
  const bool ca = custap(ai, pl), cp = custap(pl, ai);
  if (ca && !cp) return {1, 0, 0}; if (cp && !ca) return {0, 1, 0};
  auto lag = [](const AMon& p) { return hasIt(p, {IT("Lagging Tail"), IT("Full Incense")}); };
  if (lag(pl) && !lag(ai)) return {1, 0, 0}; if (lag(ai) && !lag(pl)) return {0, 1, 0};
  auto stall = [](const AMon& p) { return hasAb(p, {AB("Stall")}); };
  if (stall(pl) && !stall(ai)) return {1, 0, 0}; if (stall(ai) && !stall(pl)) return {0, 1, 0};
  const int sa = aiSpeed(b, ai, f), sp = aiSpeed(b, pl, f); const bool tr = f.trickRoom;
  if (sa == sp) return tr ? WSF{0, 0.5, 0.5} : WSF{0.5, 0, 0.5};
  return (tr ? sa < sp : sa > sp) ? WSF{1, 0, 0} : WSF{0, 1, 0};
}
static ThreatSet playerThreat(Bail& b, const AMon& pl, const AMon& ai, const AField& f, const SState& st) {
  struct View { double v; bool crit; double rolls[16]; int name; }; std::vector<View> vs; const Vols pv = st.plVol, av = st.aiVol; const int NP = MV("Nature Power");
  for (int s = 0; s < pl.nmoves; s++) {
    const int mv = pl.moves[s].calc, id0 = normHP(mv);
    if (st.playerLocked && id0 != normHP(st.playerLocked)) continue;
    if (pl.moves[s].cat == CAT_STATUS && mv != NP) continue;
    if (mv == MV("Belch") && !st.playerAteBerry) continue;
    if (st.nPlayerPP >= 0 && s < st.nPlayerPP && st.playerPP[s] == 0) continue;
    if (st.playerDisabled && normHP(st.playerDisabled) == id0) continue;
    if (st.playerEncored && normHP(st.playerEncored) != id0) continue;
    if (vhas(pv, VB_torment) && st.playerLastMove && normHP(st.playerLastMove) == id0) continue;
    { const MInfo* i = mvT(mv).info; const uint64_t fl = i ? i->flags : 0; if ((f.gravity && (fl & F_GRAVITY)) || (vhas(pv, VB_throatchop) && (fl & F_SOUND))) continue; }
    if (vhas(av, VB_imprison)) { bool k = false; for (int i = 0; i < ai.nmoves; i++) if (mvT(mv).isHP ? mvT(ai.moves[i].calc).id == "hiddenpower" : ai.moves[i].calc == mv) k = true; if (k) continue; }   // (the AI's raw id against the normalised one)
    if (mvT(mv).ef == E_PLACEHOLDER) continue;
    const int name = mv == NP ? naturePowerMove(f) : mv;
    VExtra x; x.revealed = revealedOf(av); x.defVols = av; x.attVols = pv; x.airborne = (pv & V_SEMI) != 0; x.semi = semiOf(av);
    DView d = viewDamage(b, pl, ai, mvT(name).name, f, MODE_BATTLE, x); if (b.why) return {};
    if (!d.ok) continue;
    if (d.max == 0 && mvT(name).power > 0) d.max = 1;
    View w; w.v = d.max; w.crit = d.crit; std::copy(d.rolls, d.rolls + 16, w.rolls); w.name = mv; vs.push_back(w);
  }
  ThreatSet t; bool anyCrit = false;
  for (const View& x : vs) { if (x.v > t.best) t.best = x.v; if (x.crit) { anyCrit = true; if (x.rolls[0] != x.rolls[15]) t.random = true; } }
  if (!anyCrit) { t.dist.push_back({t.best, 1}); return t; }
  // threatDist: {best, bestMove} = the first strict maximum above 0; keyed on both, in insertion order
  std::vector<RDist> ds; for (const View& x : vs) { if (x.crit) ds.push_back(valDist(x.rolls, 16)); else { RDist d; d.push(x.v, 1); ds.push_back(d); } }
  std::vector<int> names; auto add = [&](double best, int nm, double w) { for (size_t i = 0; i < names.size(); i++) if (names[i] == nm && t.dist[i].first == best) { t.dist[i].second += w; return; } names.push_back(nm); t.dist.push_back({best, w}); };
  double p0 = 1; for (const RDist& d : ds) p0 *= pOf(d, [](double v) { return !(v > 0); }); if (p0 > 0) add(0, 0, p0);
  for (size_t k = 0; k < ds.size(); k++) for (size_t i = 0; i < ds[k].size(); i++) { const double v = ds[k].v[i]; if (!(v > 0)) continue; double p = ds[k].w[i];
    for (size_t j = 0; j < ds.size(); j++) if (j != k) p *= pOf(ds[j], [&](double x) { return j < k ? x < v : x <= v; }); if (p > 0) add(v, vs[k].name, p); }
  return t;
}
// ---------------------------------------------------------------- one AI move (aiMoveEntry), the stale effectiveness bytes (slotEffects)
static Entry aiMoveEntry(Ctx& c, int label) {
  Entry m; m.label = label; const int name = label == MV("Nature Power") ? naturePowerMove(*c.f) : label; m.t = &mvT(name); const AMon &ai = *c.ai, &pl = *c.player; const SState& st = *c.st;
  const MInfo* info = m.t->info; if (info) m.priority = fieldPriority(info, ai, *c.f);
  bool lmf = st.aiLastMoveFailed;
  if (name == MV("Stomping Tantrum") && !st.lmfDefined && st.aiLastMove) { Entry l; l.t = &mvT(st.aiLastMove); l.label = st.aiLastMove; if (hasAb(pl, {AB("Wonder Guard")})) { c.b->set("Stomping Tantrum into Wonder Guard without the failed-move flag"); return m; } lmf = romEffZero(l, c); }
  if (info && info->cat != CAT_STATUS) { VExtra x; x.semi = semiOf(st.plVol); x.revealed = revealedOf(st.plVol); x.defVols = st.plVol; x.attVols = st.aiVol; x.lmf = lmf; m.dmg = viewDamage(*c.b, ai, pl, m.t->name, *c.f, MODE_BATTLE, x); m.hasDmg = m.dmg.ok; }
  if (m.hasDmg) { m.hasSim = true; for (int i = 0; i < 16; i++) m.sim[i] = m.t->power == 0 ? 0 : std::max(1.0, m.dmg.rolls[i]); }
  if (info) m.eff = aiEffectiveness(aiMoveType(m, ai), pl, c.f);
  return m;
}
struct Carry { bool set = false; bool residue = true; double val = 0; };
static Carry slotEffects(std::vector<Entry>& mvs, const Ctx& c, const std::vector<uint8_t>& unus, Carry r) {
  for (size_t i = 0; i < mvs.size(); i++) { Entry& m = mvs[i];
    if (unus[i]) { m.slotEff0 = 1; continue; }
    if (m.t->power > 0) { r.residue = typeImmune(m, c); r.val = r.residue ? 0 : m.eff; m.slotEff0 = r.residue || abilityImmune(m, c); }
    else { m.slotEff0 = r.residue; m.eff = r.val; } }
  r.set = true; return r;
}
static Carry lastSlotEff(const AMon& att, const AMon& def, const AField& f, Vols vols) {
  Carry r; r.set = false;
  for (int i = 0; i < att.nmoves; i++) { const MvT& t = mvT(att.moves[i].calc); if (!(t.power > 0) || !t.info) continue;
    double e = aiEffectiveness(t.info->type, def, nullptr); if (e != 0 && t.info->type == TY("Ground") && t.calc != MV("Thousand Arrows") && !engineGrounded(def, &f, vols)) e = 0;
    r.set = true; r.residue = e == 0; r.val = e; }
  return r;
}
// ---------------------------------------------------------------- the pipeline (pipelinePrep / rollDist / pipelineClasses / pipelineTrialX / pipelineScore)
struct Pipe {
  int n = 0; bool ok[4], zero[4]; std::vector<RDist> R; double hp = 0;
  struct Cls { unsigned inS; Mask cand[4]; }; std::vector<Cls> cls; std::vector<double> w;
};
static bool noFaint(Eff e) { return e == E_EXPLOSION || e == E_FINAL_GAMBIT || e == E_ROLLOUT; }
static Pipe pipelinePrep(std::vector<Entry>& mvs, const std::vector<SScore>& st, const Ctx& c, bool escapeBlocked) {
  Pipe P; const int n = P.n = (int)mvs.size(); P.R.resize(n);
  for (int i = 0; i < n; i++) { Entry& m = mvs[i]; if (st[i].unusable && m.hasSim) std::fill(m.sim, m.sim + 16, 0.0);
    P.ok[i] = m.hasSim && !EFSET("ROM_IGNORED", m.t->eff) && m.t->power != 0;
    P.zero[i] = !P.ok[i] || (m.t->ef == E_FAKE_OUT && !c.st->aiFirstTurn) || (m.t->ef == E_LAST_RESORT && lastResortUnusable(c));
    RDist& d = P.R[i];
    if (!m.hasSim) d.push(0, 1);
    else if (m.dmg.hasHits && m.dmg.max > 1 && m.sim[15] > 0) { RDist acc; acc.push(0, 1);
      for (int h = 0; h < 3; h++) { const RDist hd = valDist(m.dmg.hitRolls[h], 16); RDist nx; for (size_t a = 0; a < acc.size(); a++) for (size_t q = 0; q < hd.size(); q++) nx.add(acc.v[a] + hd.v[q], acc.w[a] * hd.w[q]); acc = nx; }
      for (size_t a = 0; a < acc.size(); a++) d.add(std::max(1.0, acc.v[a]), acc.w[a]); }
    else d = valDist(m.sim, 16);
  }
  // your HP is compared with these roll values only (min(v, hp) keeps their order with it; the kill tests are v >= hp): with every v >= hp test the
  // same, the classes, the weights and the kill draws are the same, so it is read once its rank among them is fixed
  const CMon& pc = c.player->c; for (const RDist& r : P.R) for (double v : r.v) hpLE(pc, v);
  const double hp = P.hp = pc.hp_; if (!n) return P;
  std::vector<std::vector<double>> dv(n); std::vector<RDist> DV(n); std::vector<double> tops;
  for (int i = 0; i < n; i++) for (size_t k = 0; k < P.R[i].size(); k++) { const double v = P.R[i].v[k], x = P.zero[i] || (escapeBlocked && mvs[i].t->ef == E_HIT_ESCAPE && v < hp) ? 0 : std::min(v, hp); dv[i].push_back(x); DV[i].add(x, P.R[i].w[k]); }
  for (int i = 0; i < n; i++) for (double x : DV[i].v) if (std::find(tops.begin(), tops.end(), x) == tops.end()) tops.push_back(x);
  std::sort(tops.begin(), tops.end());
  for (double d : tops) {
    double eq[4], lt[4]; int can[4], nc = 0;
    for (int i = 0; i < n; i++) { eq[i] = 0; for (size_t k = 0; k < DV[i].size(); k++) if (DV[i].v[k] == d) eq[i] = DV[i].w[k]; lt[i] = pOf(DV[i], [d](double x) { return x < d; }); if (eq[i] > 0) can[nc++] = i; }
    Mask at[4], under[4]; bool made = false;
    for (int mask = 1; mask < (1 << nc); mask++) {
      unsigned inS = 0; for (int q = 0; q < nc; q++) if (mask & (1 << q)) inS |= 1u << can[q];
      double w = 1; for (int i = 0; i < n && w > 0; i++) w *= (inS >> i) & 1 ? eq[i] : lt[i];
      if (!(w > 0)) continue;
      if (!made) { made = true; for (int i = 0; i < n; i++) for (size_t k = 0; k < dv[i].size(); k++) { if (dv[i][k] == d) at[i].set(k); else if (dv[i][k] < d) under[i].set(k); } }
      Pipe::Cls k; k.inS = inS; for (int i = 0; i < n; i++) k.cand[i] = (inS >> i) & 1 ? at[i] : under[i]; P.cls.push_back(std::move(k)); P.w.push_back(w); } }
  return P;
}
static bool moxieLike(const AMon& ai) { return hasAb(ai, {AB("Moxie"), AB("Beast Boost"), AB("Chilling Neigh"), AB("Grim Neigh"), AB("As One (Glastrier)"), AB("As One (Spectrier)")}); }
static bool pipelineTrial(const std::vector<Entry>& mvs, const std::vector<SScore>& S, const Ctx& c, const Pipe& P, bool moxieAb, int* scores) {
  const int n = P.n; if (!n) return true; if (P.cls.empty()) { c.b->set("aiexact: an empty distribution"); return false; }
  const Pipe::Cls& cl = P.cls[RX->take(P.w.data(), (int)P.w.size())]; Lazy L; L.R = P.R.data(); for (int i = 0; i < n; i++) L.c[i] = cl.cand[i];
  bool killing[4], best[4]; const double hp = P.hp;
  for (int i = 0; i < n; i++) killing[i] = L.ask(i, [hp](double v) { return v > 0 && v >= hp; });
  for (int i = 0; i < n; i++) best[i] = P.ok[i] && ((cl.inS >> i) & 1);
  auto strong = [&](int i) { return best[i] ? (rBelow(0.8) ? 6 : 8) : 0; };
  for (int i = 0; i < n; i++) {
    const Entry& m = mvs[i]; const SScore& s = S[i]; scores[i] = -100; if (s.unusable) continue;
    int sc = 100 + s.bad.d; if (s.bad.rand == 1) sc += rBelow(128.0 / 255) ? -20 : 0; else if (s.bad.rand == 2) sc += rBelow(0.5) ? -20 : 0; else if (s.bad.rand == 3) sc += killing[i] ? 0 : -1;
    if (s.bad.zero || sc < 1) continue;
    const int moxie = killing[i] && c.aiFaster && moxieAb ? 1 : 0; const Eff e = m.t->ef; const int kill = c.aiFaster || m.priority > 0 ? 6 : 3;
    if (s.hasFixed) {
      const int tf = m.t->power > 0 && killing[i] && !noFaint(e) && e != E_OHKO ? kill : 0;
      sc += s.fixed + (s.rand ? s.rand(L) : 0) + moxie + tf; if (sc < 1) continue; sc += strong(i);
    } else if (killing[i] && s.fellStinger) sc += c.aiFaster ? (rBelow(0.8) ? 21 : 23) : (rBelow(0.8) ? 15 : 17);
    else {
      if (m.t->power == 0 || e == E_OHKO) sc += 6; else if (killing[i] && !noFaint(e)) sc += kill;
      sc += moxie; if (!best[i] && s.hasNonHighest) sc += s.nonHighest;
      int x = 0;
      if (s.pursuit) { auto pBelow = [&](double q) { const int pm = c.player->maxHP(); return hpMono(c.player->c, [pm, q](int h) { return 100.0 * h / pm < q; }); };
        if (killing[i]) x += 10; else if (pBelow(20)) x += 10; else if (pBelow(40)) x += rBelow(0.5) ? 8 : 0; if (c.aiFaster) x += 3; }
      for (const ExtraFn& g : s.extras) x += g(s.pursuit ? false : best[i]);
      sc += x; if (sc < 1) continue; sc += strong(i);
    }
    if (s.dbl) { if (sc < 1) continue; sc += s.dbl; }
    scores[i] = sc - 100;
  }
  return true;
}
struct Pair { Ctx ctx; std::vector<Entry> mvs; std::vector<SScore> st; ThreatSet threat; Pipe pipe; bool critRandom = false, moxieAb = false; };
// the JS's own enumeration draws the whole threat 1 + 2n times per trial: when that alone passes its limit (it throws there), the lazy threat
thread_local bool FORCE_LAZY = false;   // (checks only: the lazy threat everywhere, engine/js/aifuzz.js score --lazy)
static bool overLimit(const Pair& p) { if (!p.critRandom || !p.threat.random) return false; if (FORCE_LAZY) return true; double k = 1; for (size_t i = 0; i < 1 + 2 * p.mvs.size(); i++) k *= (double)p.threat.dist.size(); return k > 2000000; }
static bool retryLazy(Bail& b, Pair& p) { if (!b.limit || p.ctx.lazyThreat || !p.critRandom || !p.threat.random) return false; b.limit = false; b.why = nullptr; p.ctx.lazyThreat = true; return true; }
// one trial of one (AI, you) pair: with a guaranteed crit about, every max-roll KO check is one random crit roll (the scores are made again)
static bool trialScores(Pair& p, int* scores) {
  if (!p.critRandom) return pipelineTrial(p.mvs, p.st, p.ctx, p.pipe, p.moxieAb, scores);
  Ctx cx = p.ctx; cx.resample(p.ctx); cx.sampleCrit = true;
  std::vector<SScore> st; for (size_t i = 0; i < p.mvs.size(); i++) { st.push_back(staticScore(cx, p.mvs[i])); if (cx.b->why) return false; st.back().dbl = p.st[i].dbl; }
  return pipelineTrial(p.mvs, st, cx, p.pipe, p.moxieAb, scores);
}
static bool pivotIn(const std::vector<Entry>& mvs) { for (const Entry& m : mvs) if (m.t->ef == E_HIT_ESCAPE || m.t->calc == MV("U-turn") || m.t->calc == MV("Volt Switch") || m.t->calc == MV("Flip Turn")) return true; return false; }
static bool critRandomIn(const Pair& p) { if (p.threat.random) return true; for (const Entry& m : p.mvs) if (m.hasDmg && m.dmg.crit && m.dmg.rolls[0] != m.dmg.rolls[15]) return true; return false; }
static void fillCtx(Pair& p, Bail& b, const AMon& ai, const AMon& pl, const AField& f, const SState& st) {
  Ctx& c = p.ctx; c.b = &b; c.ai = &ai; c.player = &pl; c.f = &f; c.st = &st; c.mvs = &p.mvs; c.threat0 = &p.threat; c.best = p.threat.best; c.incap = isIncapacitated(pl, &st); p.moxieAb = moxieLike(ai);
  for (int i = 0; i < pl.nmoves; i++) { if (pl.moves[i].cat == CAT_PHYS) c.hasPhys = true; if (pl.moves[i].cat == CAT_SPEC) c.hasSpec = true; }
}
bool scoreMovesExact(Bail& b, AMon ai, AMon player, const SState& st, ScoreOut& out) {
  fixMoveCats(ai); fixMoveCats(player); const AField& f = st.f;
  if (f.doubles) { b.set("doubles field in the singles scorer"); return false; }
  ai = withCritVolatiles(ai, st.aiVol); player = withCritVolatiles(player, st.plVol); if (st.aiStockpile) ai = withStockpile(ai, st.aiStockpile);
  { const AMon a0 = ai; ai = withForecast(ai, f, {&player}); player = withForecast(player, f, {&a0}); }
  ai = markItemOff(ai, st.aiVol, f); player = markItemOff(player, st.plVol, f);
  Pair P; const int n = ai.nmoves; if (!n) { b.set("no moves"); return false; }
  const bool aiFaster = aiIsFaster(b, ai, player, f); const WSF wsf = aiStrikesFirst(b, ai, player, f); P.threat = playerThreat(b, player, ai, f, st); if (b.why) return false;
  fillCtx(P, b, ai, player, f, st); P.ctx.aiFaster = aiFaster; P.ctx.wsf = wsf;
  for (int i = 0; i < n; i++) { P.mvs.push_back(aiMoveEntry(P.ctx, ai.moves[i].calc)); if (b.why) return false; }
  const std::vector<Entry> mvs0 = P.mvs; int first[4]; for (int i = 0; i < n; i++) { first[i] = i; for (int j = i - 1; j >= 0; j--) if (ai.moves[j].calc == ai.moves[i].calc) first[i] = j; }
  // the U-turn rule: a draw only for a pivot move with a bench (enumerated around the whole scoring, like the JS's setup draws)
  const bool slowOrTied = player.c.rawStats[SPE] <= ai.c.rawStats[SPE]; const bool byBench = st.benchIsArray && pivotIn(P.mvs); double distNone = 0;
  if (byBench) { if (!st.bench) { b.set("bench views not handed over"); return false; } HsOpts ho; ho.movedFirst = ai.meta.movedFirst; ho.playerVol = st.plVol; HsOut hs; if (!hardSwitchTargetExact(b, *st.bench, &player, f, ho, hs)) return false; distNone = hs.distNone; }
  struct Res { double prob[4]; int lo[4], hi[4]; }; long leaves = 0; bool any = false;
  auto pass = [&]() {
    Res r; for (int i = 0; i < 4; i++) { r.prob[i] = 0; r.lo[i] = 1 << 30; r.hi[i] = -(1 << 30); }
    bool none = false; if (byBench) none = rBelow(distNone); else if (!st.benchIsArray) none = (st.aiAlive ? st.aiAlive : 2) <= 1;
    const bool esc = none && slowOrTied; P.mvs = mvs0; P.st.clear(); P.ctx.aiCanKO = -1;
    std::vector<uint8_t> unus; for (const Entry& m : P.mvs) unus.push_back(moveUnusable(m, P.ctx));
    slotEffects(P.mvs, P.ctx, unus, Carry{});
    for (const Entry& m : P.mvs) { P.st.push_back(staticScore(P.ctx, m)); if (b.why) return r; }
    P.pipe = pipelinePrep(P.mvs, P.st, P.ctx, esc); P.critRandom = critRandomIn(P);
    struct T { int s[4]; int pick; };
    P.ctx.lazyThreat = overLimit(P); for (;;) { explore(b, [&]() { T t; t.pick = 0; if (!trialScores(P, t.s)) return t; int mx = t.s[0]; for (int i = 1; i < n; i++) mx = std::max(mx, t.s[i]); int top[4], k = 0; for (int i = 0; i < n; i++) if (t.s[i] == mx) top[k++] = i; t.pick = top[rIndex(k)]; return t; },
      [&](const T& t, double w) { r.prob[first[t.pick]] += w; for (int i = 0; i < n; i++) { r.lo[i] = std::min(r.lo[i], t.s[i]); r.hi[i] = std::max(r.hi[i], t.s[i]); } }, &leaves);
      if (!retryLazy(b, P)) break; for (int i = 0; i < 4; i++) { r.prob[i] = 0; r.lo[i] = 1 << 30; r.hi[i] = -(1 << 30); } }
    if (P.ctx.lazyThreat) out.lazy = true; return r; };
  double tot[4] = {0};
  explore(b, pass, [&](const Res& r, double w) { for (int i = 0; i < n; i++) if (first[i] == i) tot[i] += w * r.prob[i];
    for (int i = 0; i < n; i++) { out.lo[i] = any ? std::min(out.lo[i], r.lo[i]) : r.lo[i]; out.hi[i] = any ? std::max(out.hi[i], r.hi[i]) : r.hi[i]; } any = true; });
  if (b.why) return false;
  out.n = n; out.leaves = leaves; for (int i = 0; i < n; i++) { out.labels[i] = mvT(ai.moves[i].calc).name; out.probs[i] = tot[first[i]]; }
  return true;
}
// ================================================================ doubles (scoreMovesDoubles)
static bool selfTarget(const MInfo* i) { static const std::vector<int> T = [] { std::vector<int> v; for (const char* s : {"self", "allySide", "all", "adjacentAlly", "adjacentAllyOrSelf", "allies", "foeSide", "allyTeam"}) v.push_back(targetByName(s)); return v; }(); return i && std::find(T.begin(), T.end(), i->target) != T.end(); }
static AMon withBattler(const AMon& p, int bt) { AMon q = withState(p, WS{}); q.meta = p.meta; q.meta.battler = bt; return q; }
static AMon plusMinusOn(const AMon& p) { AMon q = withState(p, WS{}); q.meta = p.meta; q.c.abilityOn = true; return q; }
static bool plusMinus(const AMon& p) { return hasAb(p, {AB("Plus"), AB("Minus")}); }
static bool isEQ(int mv) { return mv == MV("Earthquake") || mv == MV("Magnitude"); }
static bool trapE(Eff e) { return e == E_MEAN_LOOK || e == E_TRAP || e == E_HIT_PREVENT_ESCAPE || e == E_FAIRY_LOCK; }
struct DWorld {   // the mons after the setup (scoreMovesDoubles before its perTarget loop)
  AMon ai, partner; const AMon* pa = nullptr; bool pAlive = false; AMon t[2]; bool has[2], live[2]; int nPl = 0, aiSlot = 0; AField f0; DblIn dbl; int pm = 0; Eff pmE = E_none;
};
static int dblModifier(const DWorld& W, const DblIn& dIn, Bail& b, const Entry& m, const AMon& tgt, const AField& f, const SState& st) {
  int mod = 0; const Eff e = m.t->ef; const int id = m.t->calc; const AMon& ai = W.ai; const AMon* pa = W.pa; const Eff pmE = W.pmE;
  if (isEQ(id)) {
    auto weakTy = [](int t) { return t == TY("Fire") || t == TY("Poison") || t == TY("Electric") || t == TY("Rock"); }; int q = 0;
    if (W.pAlive) { const bool hits = engineGrounded(*pa, &f, st.partnerVol) && !hasIt(*pa, {IT("Air Balloon")});
      if (!hits) q = 2; else q = hasTy(*pa, TY("Fire")) || hasTy(*pa, TY("Poison")) || hasTy(*pa, TY("Electric")) || hasTy(*pa, TY("Rock")) ? -10 : -3;
      if (q != 2 && pmE == E_MAGNET_RISE && aiSpeed(b, *pa, f) > aiSpeed(b, ai, f)) q = 2; }
    else if (dIn.partnerDead) { bool fly = false, weak = false; for (int i = 0; i < dIn.nDead; i++) { if (dIn.deadTypes[i] == TY("Flying")) fly = true; if (weakTy(dIn.deadTypes[i])) weak = true; } q = fly ? 0 : weak ? -10 : -3; }
    mod += q; }
  const bool status = m.t->info && m.t->info->cat == CAT_STATUS;
  if (pmE == E_HELPING_HAND && status) mod -= 6;
  if (e == E_HELPING_HAND && W.pAlive && W.pm) { bool dm = false; for (int i = 0; i < pa->nmoves; i++) if (pa->moves[i].cat != CAT_STATUS) dm = true; if (!dm) mod -= 20; }
  if (pmE == E_ALWAYS_CRIT && hasAb(ai, {AB("Anger Point")}) && pa && !aiIsFaster(b, ai, *pa, f)) {
    if (e == E_ATTACK_UP || e == E_ATTACK_UP_2 || e == E_GROWTH || e == E_BELLY_DRUM || e == E_BULK_UP || e == E_DRAGON_DANCE || e == E_ATTACK_ACCURACY_UP || e == E_COIL || e == E_ATTACK_SPATK_UP) mod -= 3;
    if (m.t->info && !status && (m.t->target & 0x28)) mod += 3; }
  if (e == E_PSYCH_UP && W.pAlive) { const int *pb = pa->c.boosts, *mb = ai.c.boosts; if (pb[B_ATK] > mb[B_ATK] && pb[B_ATK] > 0) mod += 8; else if (pb[B_SPA] > mb[B_SPA] && pb[B_SPA] > 0) mod += 8; else if (pb[B_SPE] > mb[B_SPE] && pb[B_SPA] > 0) mod += 6; }
  if (e == E_PROTECT && W.pAlive && hasAb(*pa, {AB("Huge Power")}) && hasAb(ai, {AB("Receiver")})) mod += 8;
  if (pmE == E_PERISH_SONG && !(st.plVol & (vbit(VB_trapped) | vbit(VB_partiallytrapped) | vbit(VB_wrapped))) && trapE(e)) mod += 1;
  if (e == E_PERISH_SONG && W.pm && pa) { bool tr = false; for (int i = 0; i < pa->nmoves; i++) if (trapE(mvT(pa->moves[i].calc).ef)) tr = true; if (tr) mod += 1; }
  if (e == E_MAGNET_RISE && pa && engineGrounded(ai, &f, st.aiVol)) { bool eq = false; for (int i = 0; i < pa->nmoves; i++) if (isEQ(pa->moves[i].calc)) eq = true; if (eq && aiEffectiveness(TY("Ground"), ai, nullptr) != 0) mod += 2; }
  if (e == E_MAT_BLOCK) { bool all = true; for (int j = 0; j < 2; j++) if (W.live[j] && !(aiSpeed(b, ai, f) > aiSpeed(b, W.t[j], f))) all = false; mod += all ? 2 : -2; }
  if (W.pAlive && (e == E_RAIN_DANCE || e == E_SUNNY_DAY || e == E_SANDSTORM) && shouldSetWeather(e, *pa, tgt, f)) mod += 1;
  if (W.pAlive && e == E_HAIL && shouldSetWeather(e, *pa, tgt, f)) mod += 2;
  if (e == E_SKILL_SWAP) mod += hasAb(ai, {AB("Truant")}) ? 5 : !ABSET("RATING_NEG", ai.c.ability) || ABSET("RATING_TOP", tgt.c.ability) ? 2 : 0;
  return mod;
}
bool scoreMovesDoublesExact(Bail& b, const DScoreIn& in, DScoreOut& out) {
  DWorld W; const SState& base = in.base; const DblIn& dIn = base.dbl; const AField& fM = base.f;
  AMon ai = in.ai, partner = in.partner, t[2] = {in.t[0], in.t[1]}; fixMoveCats(ai); fixMoveCats(partner); fixMoveCats(t[0]); fixMoveCats(t[1]); const bool hp_ = in.hasPartner;
  ai = withCritVolatiles(ai, base.aiVol); if (base.aiStockpile) ai = withStockpile(ai, base.aiStockpile);
  { const AMon a0 = ai, p0 = partner, t0 = t[0], t1 = t[1]; const AMon *pp = hp_ ? &p0 : nullptr, *q0 = in.hasT[0] ? &t0 : nullptr, *q1 = in.hasT[1] ? &t1 : nullptr;
    ai = withForecast(ai, fM, {&a0, pp, q0, q1}); if (hp_) partner = withForecast(partner, fM, {&a0, pp, q0, q1}); for (int i = 0; i < 2; i++) if (in.hasT[i]) t[i] = withForecast(t[i], fM, {&a0, pp, q0, q1}); }
  ai = markItemOff(ai, base.aiVol, fM); if (hp_) partner = markItemOff(partner, 0, fM); for (int i = 0; i < 2; i++) if (in.hasT[i]) t[i] = markItemOff(t[i], in.st[i].plVol, fM);
  const bool pAlive = W.pAlive = hp_ && hpGT(partner.c, 0); for (int i = 0; i < 2; i++) { W.has[i] = in.hasT[i]; W.live[i] = in.hasT[i] && hpGT(t[i].c, 0); W.nPl += W.live[i]; }
  const int aiSlot = W.aiSlot = dIn.aiSlot >= 0 ? dIn.aiSlot : dIn.partnerMoveIsThisTurn ? 1 : 0;
  int bMe = aiSlot ? 3 : 1, bP = aiSlot ? 1 : 3, bT[2] = {0, 2}; if (dIn.hasBattlers) { bMe = dIn.bMe; bP = dIn.bPartner; bT[0] = dIn.bT[0]; bT[1] = dIn.bT[1]; }
  AField f0 = fM; f0.doubles = true; f0.spread = true; f0.spreadAI = 1 + (pAlive ? 1 : 0); f0.spreadPl = W.nPl; f0.spreadAlive = true; f0.alive[bMe] = true; f0.alive[bP] = pAlive; f0.alive[bT[0]] = W.live[0]; f0.alive[bT[1]] = W.live[1];
  ai = withBattler(ai, bMe); for (int i = 0; i < 2; i++) if (in.hasT[i]) t[i] = withBattler(t[i], bT[i]);
  if (pAlive && plusMinus(ai) && plusMinus(partner)) ai = plusMinusOn(ai);
  W.pm = dIn.partnerMove; W.pmE = W.pm ? mvT(W.pm).ef : E_none;
  if (pAlive && W.pm == MV("Round") && W.pm && (dIn.partnerChosen >= 0 ? dIn.partnerChosen != 0 : dIn.partnerMoveIsThisTurn)) { const AMeta m0 = ai.meta; ai = withState(ai, WS{}); ai.meta = m0; ai.meta.partnerRound = true; }
  W.ai = ai; W.partner = partner; W.t[0] = t[0]; W.t[1] = t[1]; W.pa = hp_ ? &W.partner : nullptr;
  if (pAlive && hasAb(partner, {AB("Battery")})) f0.ai.battery = true; else if (pAlive && hasAb(partner, {AB("Power Spot")})) f0.ai.powerSpot = true;
  auto anyAb = [&](std::initializer_list<int> l) { auto on = [&](const AMon& p) { return hpGT(p.c, 0) && hasAb(p, l); }; return on(ai) || (pAlive && on(partner)) || (W.live[0] && on(t[0])) || (W.live[1] && on(t[1])); };
  f0.airLock = anyAb({AB("Cloud Nine"), AB("Air Lock")}); f0.neutralizingGas = anyAb({AB("Neutralizing Gas")});
  f0.anyTargetUngrounded = false; { bool u = false; for (int i = 0; i < 2; i++) if (W.live[i] && !calcGrounded(t[i], f0)) u = true; f0.anyTargetUngrounded = u; }
  DblIn dbl = dIn; dbl.set = true; dbl.anySlower = false; dbl.partnerHex = false; dbl.aiSlot = dIn.aiSlot;
  for (const AMon* a : {(const AMon*)&W.ai, pAlive ? W.pa : nullptr}) if (a) for (int i = 0; i < 2; i++) if (W.live[i] && aiSpeed(b, *a, f0) < aiSpeed(b, t[i], f0)) dbl.anySlower = true;
  if (pAlive) for (int i = 0; i < partner.nmoves; i++) if (partner.moves[i].calc == MV("Hex")) dbl.partnerHex = true;
  W.f0 = f0; W.dbl = dbl;
  SState st[2]; AField fT[2]; Pair P[2]; Foe foes[2]; AMon atk[2]; bool pivot[2] = {false, false}; double distNone[2] = {0, 0}; bool haveNone[2] = {false, false};
  for (int i = 0; i < 2; i++) { foes[i].p = in.hasT[i] ? &W.t[i] : nullptr; foes[i].live = W.live[i]; foes[i].vols = in.st[i].plVol; }
  std::vector<Entry> mvs0[2];
  for (int ti = 0; ti < 2; ti++) { if (!W.live[ti]) continue;
    const AMon* other = W.live[1 - ti] ? &W.t[1 - ti] : nullptr; const AMon& tgt = W.t[ti]; AField& f = fT[ti]; f = f0;
    f.player.friendGuard = other && hasAb(*other, {AB("Friend Guard")}); f.player.flowerGift = other && hasAb(*other, {AB("Flower Gift")}); f.ai.friendGuard = pAlive && hasAb(partner, {AB("Friend Guard")}); f.ai.flowerGift = pAlive && hasAb(partner, {AB("Flower Gift")});
    SState& s = st[ti]; s = in.st[ti]; s.f = f; s.partner = W.pa; s.dbl = dbl;
    s.playerBenchAlive = base.playerBenchAlive >= 0 ? base.playerBenchAlive : std::max(0, (base.playerAlive ? base.playerAlive : W.nPl) - W.nPl);
    s.aiBenchAlive = base.aiBenchAlive >= 0 ? base.aiBenchAlive : std::max(0, (base.aiAlive ? base.aiAlive : 1 + (pAlive ? 1 : 0)) - 1 - (pAlive ? 1 : 0));
    const bool aiFaster = aiIsFaster(b, W.ai, tgt, f); const WSF wsf = aiStrikesFirst(b, W.ai, tgt, f);
    atk[ti] = withCritVolatiles(tgt, s.plVol); if (other && plusMinus(atk[ti]) && plusMinus(*other)) atk[ti] = plusMinusOn(atk[ti]);
    P[ti].threat = playerThreat(b, atk[ti], W.ai, f, s); if (b.why) return false;
    fillCtx(P[ti], b, W.ai, tgt, f, s); Ctx& c = P[ti].ctx; c.aiFaster = aiFaster; c.wsf = wsf; c.partner = pAlive ? W.pa : nullptr; c.targetPartner = other; c.foes = foes; c.nFoes = 2;
    for (int i = 0; i < W.ai.nmoves; i++) { P[ti].mvs.push_back(aiMoveEntry(c, W.ai.moves[i].calc)); if (b.why) return false; }
    mvs0[ti] = P[ti].mvs; pivot[ti] = pivotIn(P[ti].mvs);
    if (pivot[ti] && base.benchIsArray && tgt.c.rawStats[SPE] <= W.ai.c.rawStats[SPE]) {
      if (!base.bench) { b.set("bench views not handed over"); return false; }
      const int o1 = aiSlot == 1 ? 1 : 0; if (!W.live[o1]) { b.set("U-turn with the foe across fainted (ai.js: the exact odds are NaN)"); return false; }
      HsOpts ho; ho.movedFirst = W.ai.meta.movedFirst; ho.playerVol = in.st[o1].plVol; HsOut hs; if (!hardSwitchTargetExact(b, *base.bench, &W.t[o1], f, ho, hs)) return false; distNone[ti] = hs.distNone; haveNone[ti] = true; }
  }
  // the ally as a target (Fling, a priority hit into Weakness Policy, Role Play, Psych Up)
  struct Ally { int mv, sc; }; std::vector<Ally> ally;
  if (pAlive && W.pmE != E_PROTECT) for (int i = 0; i < W.ai.nmoves; i++) { const int mv = W.ai.moves[i].calc; auto se = [&]() { return aiEffectiveness(mvT(mv).info->type, W.partner, nullptr) > 1; };
    if (mv == MV("Fling")) ally.push_back({mv, hasIt(W.ai, {IT("Salac Berry")}) && (hasIt(partner, {IT("Weakness Policy")}) || se()) ? 12 : 9});
    if ((mv == MV("Shadow Sneak") || mv == MV("Aqua Jet") || mv == MV("Ice Shard")) && hasIt(partner, {IT("Weakness Policy")}) && se()) ally.push_back({mv, 12});
    if (mv == MV("Role Play") && hasAb(partner, {AB("Huge Power"), AB("Pure Power"), AB("Protean"), AB("Tough Claws")}) && !hasAb(W.ai, {AB("Huge Power"), AB("Pure Power"), AB("Protean"), AB("Tough Claws")})) ally.push_back({mv, 9});   // ROM cmp_doubles M12
    if (mv == MV("Psych Up")) { const int *pb = partner.c.boosts, *mb = W.ai.c.boosts; if ((pb[B_ATK] > mb[B_ATK] && pb[B_ATK] > 0) || (pb[B_SPA] > mb[B_SPA] && pb[B_SPA] > 0)) ally.push_back({mv, 8}); else if (pb[B_SPE] > mb[B_SPE] && pb[B_SPA] > 0) ally.push_back({mv, 6}); } }
  struct Key { int move, target, score; double p; }; using Keys = std::vector<Key>; long leaves = 0; const int nm = W.ai.nmoves;
  struct Out1 { int i, sc; int s[4]; }; struct TD { std::vector<Out1> v; std::vector<double> w; };
  auto pass = [&]() {
    Keys res; TD td[2]; Carry carry;   // (carry0: x0)
    for (int ti = 0; ti < 2; ti++) { if (!W.live[ti]) continue; Pair& p = P[ti]; Ctx& c = p.ctx; p.mvs = mvs0[ti]; p.st.clear(); c.aiCanKO = -1;
      Carry init; init.set = false;
      if (aiSlot == 1) { if (ti == 0) { if (pAlive) init = lastSlotEff(W.partner, W.ai, fT[ti], base.aiVol); } else { if (pAlive) init = lastSlotEff(W.ai, W.partner, fT[ti], 0); if (!init.set) init = carry; } }
      else if (ti == 1) init = carry;
      if (!init.set) init = Carry{};
      std::vector<uint8_t> unus; for (const Entry& m : p.mvs) unus.push_back(moveUnusable(m, c));
      carry = slotEffects(p.mvs, c, unus, init);
      for (const Entry& m : p.mvs) { p.st.push_back(staticScore(c, m)); if (b.why) return res; p.st.back().dbl = dblModifier(W, dIn, b, m, W.t[ti], fT[ti], st[ti]); }
      p.critRandom = critRandomIn(p); const bool esc = haveNone[ti] && rBelow(distNone[ti]); p.pipe = pipelinePrep(p.mvs, p.st, c, esc); }
    for (int ti = 0; ti < 2; ti++) { if (!W.live[ti]) continue; Pair& p = P[ti]; TD& d = td[ti];
      p.ctx.lazyThreat = overLimit(p); for (;;) { explore(b, [&]() { Out1 o; o.i = 0; o.sc = 0; if (!trialScores(p, o.s)) return o; o.sc = o.s[0]; for (int i = 1; i < nm; i++) o.sc = std::max(o.sc, o.s[i]); int top[4], k = 0; for (int i = 0; i < nm; i++) if (o.s[i] == o.sc) top[k++] = i; o.i = top[rIndex(k)]; return o; },
        [&](const Out1& o, double w) { for (size_t q = 0; q < d.v.size(); q++) if (d.v[q].i == o.i && std::equal(o.s, o.s + nm, d.v[q].s)) { d.w[q] += w; return; } d.v.push_back(o); d.w.push_back(w); }, &leaves);
        if (!retryLazy(b, p)) break; d = TD(); }
      if (p.ctx.lazyThreat) out.lazy = true; if (b.why) return res; }
    // the decision: one outcome per target, then the ally candidates, uniform over the best
    struct C { int ti, move, sc; };
    explore(b, [&]() { std::vector<C> pool; for (int ti = 0; ti < 2; ti++) if (W.live[ti]) { const Out1& o = td[ti].v[RX->take(td[ti].w.data(), (int)td[ti].w.size())]; pool.push_back({ti, W.ai.moves[o.i].calc, o.sc}); }
        for (const Ally& a : ally) pool.push_back({DT_ALLY, a.mv, a.sc});
        if (pool.empty()) return C{-9, 0, 0}; int mx = pool[0].sc; for (const C& x : pool) mx = std::max(mx, x.sc); std::vector<int> best; for (size_t i = 0; i < pool.size(); i++) if (pool[i].sc == mx) best.push_back((int)i);
        C x = pool[best[rIndex((int)best.size())]]; const MInfo* info = mvT(x.move).info; if (x.ti != DT_ALLY && info && (selfTarget(info) || info->isSpread)) x.ti = DT_NONE; return x; },
      [&](const C& x, double w) { if (x.ti == -9) return; for (Key& k : res) if (k.move == x.move && k.target == x.ti) { k.p += w; return; } res.push_back({x.move, x.ti, x.sc, 0 + w}); });
    std::stable_sort(res.begin(), res.end(), [](const Key& x, const Key& y) { return x.p > y.p; });
    return res; };
  Keys all; if (!nm) { b.set("no moves"); return false; }
  explore(b, pass, [&](const Keys& r, double w) { for (const Key& k : r) { bool f = false; for (Key& a : all) if (a.move == k.move && a.target == k.target) { a.p += w * k.p; f = true; break; } if (!f) all.push_back({k.move, k.target, k.score, w * k.p}); } });
  if (b.why) return false; std::stable_sort(all.begin(), all.end(), [](const Key& x, const Key& y) { return x.p > y.p; });
  if (all.size() > 12) { b.set("more than 12 picks"); return false; }
  out.n = (int)all.size(); out.leaves = leaves; for (int i = 0; i < out.n; i++) out.pick[i] = {all[i].move, all[i].target, all[i].p, all[i].score};
  return true;
}
}  // namespace ai
