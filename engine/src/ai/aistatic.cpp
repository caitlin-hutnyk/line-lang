// The native scorer, second part: CheckViability (tool/lib/ai.js staticScore / staticScoreInner / statusScore / romStatusScore and their
// helpers), singles and doubles. A rule's random part is a closure asked once per trial, in the JS's draw order.
#include "aictx.h"
#include <algorithm>
#include <cmath>

namespace ai {
static bool isMv(int m, std::initializer_list<int> l) { for (int x : l) if (x == m) return true; return false; }
static bool isAny(Eff e, std::initializer_list<Eff> l) { for (Eff x : l) if (x == e) return true; return false; }
static bool R255(double x) { return rBelow(x / 255); }
static ExtraFn xc(int v) { return [v](bool) { return v; }; }
static ExtraFn xr(double p, int a, int b = 0) { return [p, a, b](bool) { return rBelow(p) ? a : b; }; }
static RollFn rr(double p, int a, int b = 0) { return [p, a, b](Lazy&) { return rBelow(p) ? a : b; }; }
static bool rawKO(const Ctx& c) { return c.bestIs([&](double v) { return hpLE(c.ai->c, v); }); }
static bool has(const AMon& p, int mv) { for (int i = 0; i < p.nmoves; i++) if (p.moves[i].calc == mv) return true; return false; }
static bool dropBlock(const AMon& p) { return hasAb(p, {AB("Contrary"), AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body")}); }
static bool hasCat(const AMon& p, int cat) { for (int i = 0; i < p.nmoves; i++) if (p.moves[i].cat == cat) return true; return false; }
static bool hasNonStatus(const AMon& p) { for (int i = 0; i < p.nmoves; i++) if (p.moves[i].cat != CAT_STATUS) return true; return false; }
static bool berryIs(int it, std::initializer_list<int> l) { if (it <= 0) return false; for (int x : l) if (x == it) return true; return false; }
AMon withCritVolatiles(const AMon& p, Vols v) {
  if (!(vhas(v, VB_focusenergy) || vhas(v, VB_laserfocus))) return p;
  AMon q = withState(p, WS{}); q.meta = p.meta; q.meta.focusEnergy = p.meta.focusEnergy || vhas(v, VB_focusenergy); q.meta.laserFocus = vhas(v, VB_laserfocus); return q;
}
int naturePowerMove(const AField& f) { return f.terrain == TR_MISTY ? MV("Moonblast") : f.terrain == TR_ELECTRIC ? MV("Thunderbolt") : f.terrain == TR_GRASSY ? MV("Energy Ball") : f.terrain == TR_PSYCHIC ? MV("Psychic") : MV("Tri Attack"); }
// ---------------------------------------------------------------- the KO view and the Increase*Score helpers
bool aiCanKO(Ctx& c) {
  if (c.aiCanKO >= 0) return c.aiCanKO != 0;
  bool k = false; const AMon& pl = *c.player;
  for (const Entry& m : *c.mvs) { if (!m.hasDmg || m.t->power == 0 || moveUnusable(m, c)) continue;
    if (c.sampleCrit && m.dmg.crit ? rPickTest16(m.dmg.rolls, [&](double v) { return hpLE(pl.c, std::max(1.0, v)); }) : hpLE(pl.c, std::max(1.0, m.dmg.max))) { k = true; break; } }
  c.aiCanKO = k ? 1 : 0; return k;
}
struct Para { bool ok; int help; };
static Para paraScore(Ctx& c, const Entry& m) {
  if (!aiCanParalyze(m, c)) return {false, 0};
  const int a = aiSpeed(*c.b, *c.ai, *c.f) & 0xff, d = aiSpeed(*c.b, *c.player, *c.f) & 0xff; const Vols pv = c.st->plVol;
  const bool two = (d >= a && (d >> 2) < a) || hasEffectMove(*c.ai, E_HEX) || hasEffectMove(*c.ai, E_FLINCH_HIT) || vhas(pv, VB_confusion) || vhas(pv, VB_attract);
  return {true, aiCanKO(c) ? 0 : two ? 2 : 1};
}
static bool partnerHexes(const Ctx& c) { return c.f->doubles && c.st->dbl.set && c.st->dbl.partnerHex; }
static int sleepHelp(Ctx& c, const Entry& m) {
  if (aiCanKO(c) || !aiCanSleepP(*c.player, *c.f, c.targetPartner, c.st->plVol) || subBlocks(c, m) || pStatusT(c)) return 0;
  return 1 + ((hasEffectMove(*c.ai, E_DREAM_EATER) || hasEffectMove(*c.ai, E_NIGHTMARE)) && !(hasEffectMove(*c.player, E_SNORE) || hasEffectMove(*c.player, E_SLEEP_TALK)) ? 1 : 0) + (has(*c.ai, MV("Hex")) || partnerHexes(c) ? 1 : 0);
}
static int poisonHelp(Ctx& c, const Entry& m) {
  const bool ok = !aiCanKO(c) && aiCanPoison(m, c) && pctIs(*c.player, [](int h) { return h > 20; }) && hasNonStatus(*c.player);
  return ok && (hasEffectMove(*c.ai, E_VENOSHOCK) || hasEffectMove(*c.ai, E_HEX) || hasEffectMove(*c.ai, E_VENOM_DRENCH) || hasAb(*c.ai, {AB("Merciless")})) ? 2 : 0;
}
static int burnHelp(Ctx& c, const Entry& m) { const bool hexW = has(*c.ai, MV("Hex")) || partnerHexes(c); return !aiCanKO(c) && aiCanBurn(m, c) ? (c.hasPhys ? 1 : 0) + (hexW ? 1 : 0) : 0; }
static int confusionHelp(Ctx& c, const Entry& m) {
  if (aiCanKO(c) || !aiCanConfuse(m, c)) return 0;
  return c.player->c.status == ST_PAR || vhas(c.st->plVol, VB_attract) || (hasAb(*c.ai, {AB("Serene Grace")}) && hasEffectMove(*c.ai, E_FLINCH_HIT)) ? 2 : 1;
}
// ---------------------------------------------------------------- AI_WhoStrikesFirst, ShouldRecover, ShouldSetWeather
static double aiWhoStrikesFirstP(const Ctx& c, int aiMove) {
  auto pr = [&](const AMon& mon, int mv) { const MInfo* i = mvT(mv).info; return mv && i ? fieldPriority(i, mon, *c.f) : 0; };
  const int aPr = pr(*c.ai, aiMove); const SState& st = *c.st; int fc = 0, sc = 0, last = 0;
  const int n = st.nRevealed >= 0 ? std::min(4, st.nRevealed) : st.playerLastMove ? 1 : 0;
  for (int i = 0; i < n; i++) { const int p = pr(*c.player, st.nRevealed >= 0 ? st.revealed[i] : st.playerLastMove); last = p; if (p < aPr) fc++; else if (p > aPr) sc++; }
  if (sc < fc) return 1; if (sc <= fc && last < aPr) return 1; if (sc <= fc) return c.wsf.p0; return 0;
}
static int nRevealed4(const SState& st) { return std::min(4, st.nRevealed >= 0 ? st.nRevealed : st.playerLastMove ? 1 : 0); }
static bool shouldRecover(const Ctx& c, double pct, int moveName, Lazy& L) {
  const AMon& ai = *c.ai; const SState& st = *c.st;
  if (ai.c.status == ST_TOX) return false;
  const int heal = (int)std::floor(std::floor(pct * 100 + 0.5) * ai.maxHP() / 100); if (vhas(st.aiVol, VB_healblock) || c.bestIs([heal](double v) { return heal - v <= 0; })) return false;   // net = heal - threat.best
  const int mx = ai.maxHP(); auto below = [&](int x) { return pctIs(ai, [x](int h) { return h < x; }); };   // hpPct < x
  auto smp = [&]() { auto f = [&](double v) { return hpLE(ai.c, v); }; return c.sampleCrit && c.threat0 ? c.sampleIs(f) : c.bestIs(f); };
  const bool ko1 = smp();
  if (chance(aiWhoStrikesFirstP(c, MV("Scratch")))) {
    bool first = false;
    if (ko1) {   // hpCheck = min(maxHP, hp + net): each roll's test against it, monotone in the HP
      const int k = nRevealed4(st); bool withMod = false; const double net = heal - c.bestValue();
      for (int i = 0; i < k && i < (int)c.mvs->size() && !withMod; i++) if ((*c.mvs)[i].hasDmg) withMod = L.ask(i, [&](double v) { return hpMono(ai.c, [mx, net, v](int h) { return v >= std::min((double)mx, h + net); }); });
      first = !withMod; }
    if (first) return true;
    const bool ko2 = c.sampleCrit && c.threat0 ? smp() : ko1;
    if (!ko2 && ((below(66) && R255(128)) || below(40))) return true;
  }
  return chance(1 - aiWhoStrikesFirstP(c, moveName)) && ((below(70) && R255(192)) || below(50));
}
bool shouldSetWeather(Eff e, const AMon& ai, const AMon& player, const AField& f) {
  if (f.airLock || noWeatherAb(ai) || noWeatherAb(player)) return false;
  const int w = f.weather; if ((e == E_RAIN_DANCE && isRain(w)) || (e == E_SUNNY_DAY && isSun(w)) || (e == E_SANDSTORM && w == W_SAND) || (e == E_HAIL && w == W_HAIL)) return false;
  auto types = [&](int t) { for (int i = 0; i < ai.nmoves; i++) { const MInfo* x = mvT(ai.moves[i].calc).info; if (x && x->type == t) return true; } return false; };
  auto goggles = [&]() { return hasIt(ai, {IT("Safety Goggles")}) && holdOn(ai); };
  if (e == E_RAIN_DANCE) return !(hasIt(ai, {IT("Utility Umbrella")}) && holdOn(ai)) && (hasAb(ai, {AB("Swift Swim"), AB("Forecast"), AB("Hydration"), AB("Rain Dish"), AB("Dry Skin")}) || hasEffectMove(ai, E_THUNDER) || hasEffectMove(ai, E_HURRICANE) || hasEffectMove(ai, E_WEATHER_BALL) || types(TY("Water")));
  if (e == E_SUNNY_DAY) { if (hasIt(ai, {IT("Utility Umbrella")}) && holdOn(ai)) return false; if (hasAb(ai, {AB("Chlorophyll"), AB("Flower Gift"), AB("Forecast"), AB("Leaf Guard"), AB("Solar Power"), AB("Harvest")})) return true;
    for (Eff x : {E_SOLAR_BEAM, E_MORNING_SUN, E_SYNTHESIS, E_MOONLIGHT, E_WEATHER_BALL, E_GROWTH}) if (hasEffectMove(ai, x)) return true; return types(TY("Fire")); }
  if (e == E_HAIL) return hasAb(ai, {AB("Ice Body"), AB("Snow Cloak"), AB("Forecast"), AB("Slush Rush"), AB("Magic Guard"), AB("Overcoat")}) || goggles() || hasTy(ai, TY("Ice")) || has(ai, MV("Blizzard")) || hasEffectMove(ai, E_AURORA_VEIL) || hasEffectMove(ai, E_WEATHER_BALL);
  if (e == E_SANDSTORM) return goggles() || hasTy(ai, TY("Rock")) || hasTy(ai, TY("Steel")) || hasTy(ai, TY("Ground")) || hasEffectMove(ai, E_SHORE_UP) || hasEffectMove(ai, E_WEATHER_BALL);
  return false;
}
// Explosion / Memento by the AI's HP (boomRoll)
static RollFn boomRoll(const AMon* ai) {
  return [ai](Lazy&) { auto le = [&](int x) { return pctIs(*ai, [x](int h) { return h <= x; }); };
    if (le(9)) return 10; if (le(32) && R255(178)) return 8; if (le(65) && R255(128)) return 7; return R255(13) ? 7 : 0; };
}
static SScore fixedS(int v) { SScore o; o.hasFixed = true; o.fixed = v; return o; }
static SScore fixedR(int v, RollFn r) { SScore o; o.hasFixed = true; o.fixed = v; o.rand = std::move(r); return o; }
// ---------------------------------------------------------------- status moves whose rule is keyed on the ROM effect (romStatusScore)
static bool romStatusScore(Ctx& c, const Entry& m, SScore& o) {
  const AMon &ai = *c.ai, &pl = *c.player; const SState& st = *c.st; const Vols pv = st.plVol; const Eff e = m.t->ef;
  auto stageTail = [](int s) -> RollFn { return [s](Lazy&) { return s < 0 ? -2 : R255(51) ? 1 : 0; }; };
  auto weather = [&](int rock) { const bool set = shouldSetWeather(e, ai, pl, *c.f); o = fixedR(6 + (set ? 1 + (hasIt(ai, {rock}) ? 1 : 0) : 0), rr(128.0 / 255, -2)); };
  auto hpGEp = [&ai](int x) { return pctIs(ai, [x](int h) { return h >= x; }); };
  switch (e) {
    case E_HAZE: o = fixedS(6 + ((c.partner && anyRaisedCount(*c.partner) > 0) || pEffNT(c, m) ? -3 : 0)); return true;
    case E_ATTACK_DOWN: case E_ATTACK_DOWN_2: { const bool ok = !aiCanKO(c) && pl.c.boosts[ATK] > -2 && c.hasPhys && !(dropBlock(pl) || hasAb(pl, {AB("Hyper Cutter")})); o = fixedR(6 + (ok ? 0 : -2), stageTail(pl.c.boosts[ATK])); return true; }
    case E_DEFENSE_DOWN: case E_DEFENSE_DOWN_2: { const bool ok = !aiCanKO(c) && pl.c.boosts[DEF] > -2 && hasCat(ai, CAT_PHYS) && !(dropBlock(pl) || hasAb(pl, {AB("Big Pecks")})); o = fixedR(6 + (ok ? 0 : -2), stageTail(pl.c.boosts[DEF])); return true; }
    case E_SPECIAL_ATTACK_DOWN: case E_SPECIAL_ATTACK_DOWN_2: { const bool ok = !aiCanKO(c) && pl.c.boosts[SPA] > -2 && c.hasSpec && !dropBlock(pl); o = fixedR(6 + (ok ? 0 : -2), stageTail(pl.c.boosts[SPA])); return true; }
    case E_SPECIAL_DEFENSE_DOWN: case E_SPECIAL_DEFENSE_DOWN_2: o = fixedR(6, stageTail(pl.c.boosts[SPD])); return true;
    case E_SPEED_DOWN: case E_SPEED_DOWN_2: o = fixedS(6 + (ai.c.status == ST_PAR ? 0 : -2) + (c.aiFaster ? -2 : 0)); if (!c.aiFaster) o.rand = rr(128.0 / 255, 1); return true;
    case E_EVASION_UP: case E_EVASION_UP_2: { const AMon* a = c.ai; o = fixedR(6 + (c.incap ? 2 : 0), [a](Lazy&) { auto ge = [&](int x) { return pctIs(*a, [x](int h) { return h >= x; }); }; return ge(91) && R255(204) ? 2 : (ge(61) && R255(204) ? 1 : 0); }); return true; }
    case E_ACCURACY_DOWN: case E_ACCURACY_DOWN_2: { const bool ok = !aiCanKO(c) && !(dropBlock(pl) || hasAb(pl, {AB("Keen Eye")})); const AMon* a = c.ai; const int s = pl.c.boosts[B_ACC];
      o = fixedR(6 + (ok ? 0 : -3), [a, s](Lazy&) { auto ge = [&](int x) { return pctIs(*a, [x](int h) { return h >= x; }); }; const int r = s <= -3 && R255(204) ? -2 : 0; return r + (ge(91) && R255(204) ? 2 : (ge(61) && R255(204) ? 1 : (!ge(60) ? -1 : 0))); }); return true; }
    case E_CONFUSE: case E_TEETER_DANCE: { const int h = confusionHelp(c, m); o = fixedR(6, rr(96.0 / 255, h)); return true; }
    case E_SWAGGER: case E_FLATTER: { int s = 6;
      if (e == E_SWAGGER && (hasEffectMove(ai, E_FOUL_PLAY) || hasEffectMove(ai, E_PSYCH_UP) || hasEffectMove(ai, E_SPECTRAL_THIEF))) s += 1;
      if (e == E_FLATTER && (hasEffectMove(ai, E_PSYCH_UP) || hasEffectMove(ai, E_SPECTRAL_THIEF))) s += 2;
      if (hasAb(pl, {AB("Contrary")})) s += 2;
      const int h = confusionHelp(c, m); o = fixedR(s, rr(128.0 / 255, h)); return true; }
    case E_ATTRACT:
      if (!c.f->doubles && hpLE(pl.c, secondaryDamage(pl, c, pv)) && !aiIsFaster(*c.b, ai, pl, *c.f)) { o = fixedS(6); return true; }
      if (pl.c.status == ST_PAR || vhas(pv, VB_confusion) || playerTrapped(c)) { o = fixedS(7); return true; }
      o = fixedR(6, rr(128.0 / 255, 1, -1)); return true;
    case E_LEECH_SEED: { const bool ok = !hasTy(pl, TY("Grass")) && !vhas(pv, VB_leechseed) && !hasEffectMove(pl, E_RAPID_SPIN) && !hasAb(pl, {AB("Liquid Ooze"), AB("Magic Guard")}); o = fixedS(6); if (ok) o.rand = rr(128.0 / 255, 1); return true; }
    case E_ROAR: { const int sp = c.f->player.spikes; const bool sr = c.f->player.sr;
      const int raised = c.f->doubles ? std::min(7, anyRaisedCount(pl) + (c.targetPartner ? anyRaisedCount(*c.targetPartner) : 0)) : std::min(4, anyRaisedCount(pl));
      o = fixedR(6 - 1 + raised + (sp > 2 ? 1 : 0), [sp, sr](Lazy&) { int r = sp > 1 && R255(192) ? 1 : 0; r += sp >= 1 && R255(128) ? 1 : 0; r += sr && R255(128) ? 2 : 0; return r; }); return true; }
    case E_SNORE: case E_SLEEP_TALK: o = fixedS(6 + (ai.c.status == ST_SLP ? 15 : 0)); return true;
    case E_RAIN_DANCE: weather(IT("Damp Rock")); return true; case E_SUNNY_DAY: weather(IT("Heat Rock")); return true;
    case E_SANDSTORM: weather(IT("Smooth Rock")); return true; case E_HAIL: weather(IT("Icy Rock")); return true;
    case E_PAIN_SPLIT: { const int a = hpRaw(ai.c), p = hpRaw(pl.c); const bool gain = ((a + ai.maxHP() * 3 / 10) & 0xffff) < ((a + p) >> 1); const Ctx cc = c; const int mv = m.t->calc; o = fixedR(0, [cc, gain, mv](Lazy& L) { return gain && shouldRecover(cc, 0.3, mv, L) ? 8 : 5; }); return true; }
    case E_DISABLE: {
      if (vhas(pv, VB_disable) || !c.aiFaster) { o = fixedS(4); return true; }
      const int lm = st.playerLastMove; DView d; if (lm) d = viewDamage(*c.b, pl, ai, mvT(lm).name, *c.f, MODE_BATTLE, VExtra{});
      const int bs = st.dbl.set && st.dbl.aiSlot > 0 ? 3 : 1; const int sm = bs < pl.nmoves ? pl.moves[bs].calc : 0;
      const bool slotOk = sm && !(st.nPlayerPP >= 0 && bs < st.nPlayerPP && st.playerPP[bs] == 0) && !(st.playerDisabled && st.playerDisabled == sm) && !(st.playerEncored && st.playerEncored != sm);
      o = fixedS(slotOk && d.ok && hpLE(ai.c, d.max) ? 7 : 6); return true; }
    case E_ENDURE: { const int n = st.aiProtectCount; int s = 6 + (n >= 2 ? -10 : 0);
      if (!rawKO(c)) s -= 1;
      else if (hasIt(ai, {IT("Salac Berry"), IT("Petaya Berry"), IT("Liechi Berry"), IT("Ganlon Berry"), IT("Apicot Berry"), IT("Lansat Berry"), IT("Starf Berry"), IT("Micle Berry"), IT("Custap Berry")}) && hpGT(ai.c, ai.maxHP() >> 2)) s += 2;
      else if (hpLT(ai.c, 2)) s -= 1;
      else if (hasEffectMove(ai, E_FLAIL) || hasEffectMove(ai, E_ENDEAVOR)) s += 2;
      o = fixedS(s); if (n == 1) o.rand = rr(0.5, -10); return true; }
    case E_MAGNET_RISE: { bool hit = false; for (int i = 0; i < pl.nmoves; i++) { const MInfo* x = mvT(pl.moves[i].calc).info; if (pl.moves[i].cat != CAT_STATUS && x && x->type == TY("Ground")) hit = true; }
      if (!engineGrounded(ai, c.f, st.aiVol) || !hit || !c.aiFaster) { o = fixedS(5); return true; } o = fixedR(6, rr(230.0 / 255, 2)); return true; }
    case E_DEFENSE_CURL: o = fixedS(6 + (hasEffectMove(ai, E_ROLLOUT) && !vhas(st.aiVol, VB_defensecurl) ? 1 : 0)); return true;
    case E_PERISH_SONG: o = fixedS(6 + (playerTrapped(c) ? 2 : 0)); return true;
    case E_PSYCHO_SHIFT: { const int s = ai.c.status; o = fixedS(6 + (s == ST_PSN || s == ST_TOX ? poisonHelp(c, m) : s == ST_BRN ? burnHelp(c, m) : s == ST_PAR ? paraScore(c, m).help : s == ST_SLP ? sleepHelp(c, m) : 0)); return true; }
    case E_GRAVITY: o = fixedS(7); return true;
    case E_REFRESH: o = fixedS(6 + (ai.c.status ? 1 : 0)); return true;
    case E_SPEED_SWAP: o = fixedS(6 + (ai.c.rawStats[SPE] < pl.c.rawStats[SPE] ? 3 : 0)); return true;
    case E_POWER_SPLIT: case E_GUARD_SPLIT: { const int x = e == E_POWER_SPLIT ? ATK : DEF, y = e == E_POWER_SPLIT ? SPA : SPD; const int a1 = ai.c.rawStats[x], a2 = ai.c.rawStats[y], m1 = (a1 + pl.c.rawStats[x]) >> 1, m2 = (a2 + pl.c.rawStats[y]) >> 1;
      o = fixedS(6 + ((a1 < m1 && a2 <= m2) || (a2 < m2 && a1 <= m1) ? 1 : 0)); return true; }
    case E_TICKLE: { auto sl = [&](int s, int extra) { return !aiCanKO(c) && pl.c.boosts[s] > -2 && !(dropBlock(pl) || hasAb(pl, {extra})); };
      int s0 = 6 + (sl(ATK, AB("Hyper Cutter")) && c.hasPhys ? 0 : -2); s0 += pl.c.boosts[ATK] < 0 ? -2 : 0; s0 += sl(DEF, AB("Big Pecks")) && hasCat(ai, CAT_PHYS) ? 0 : -2;
      if (pl.c.boosts[DEF] < 0) o = fixedS(s0 - 2); else o = fixedR(s0, rr(51.0 / 255, 1)); return true; }
    case E_HEAL_BELL: case E_WISH: {
      const bool gate = (st.aiAlive ? st.aiAlive : 2) > 1 || !(rawKO(c) || hpLE(ai.c, secondaryDamage(ai, c, st.aiVol)));
      if (gate && e == E_WISH && c.f->doubles) { const Ctx cc = c; const int mv = m.t->calc; o = fixedR(6, [cc, mv](Lazy& L) { return shouldRecover(cc, 0.5, mv, L) ? 1 : 0; }); return true; }
      bool ok = false;
      if (gate) { if (st.benchIsArray && !st.bench) { c.b->set("bench views not handed over"); return true; }
        auto P = [&](const AMon& p) { if (ok) return;
          if (e == E_HEAL_BELL) { if (p.c.status && !(m.t->calc == MV("Heal Bell") && hasAb(p, {AB("Soundproof")})) && hpGT(p.c, 0)) ok = true; }
          else if (hpGT(p.c, 0) && pctIs(p, [](int h) { return h < 65; })) ok = true; };
        P(ai); if (st.bench) for (const AMon& p : *st.bench) P(p); if (st.partner) P(*st.partner); }
      o = fixedS(6 + (ok ? 1 : 0)); return true; }
    case E_NIGHTMARE: { const bool ok = !hasAb(pl, {AB("Magic Guard")}) && !vhas(pv, VB_nightmare) && (pl.c.status == ST_SLP || hasAb(pl, {AB("Comatose")})); o = fixedS(6 + (ok ? 1 + (playerTrapped(c) ? 1 : 0) : 0)); return true; }
    default: break;
  }
  (void)hpGEp; return false;
}
// ---------------------------------------------------------------- Shell Smash and Belly Drum: the AI's own KO views of your moves
static bool yourSlotSeen(const Ctx& c, int i) { return i < c.ai->nmoves && !moveUnusable(c.ai->moves[i].calc, c.ai->moves[i].calc, c); }   // (your slot i is read under the AI's own limitation bit i)
static SScore shellSmash(Ctx& c) {
  const AMon &ai = *c.ai, &pl = *c.player; const int NP = MV("Nature Power"); std::vector<DView> dms;   // (a null view: skipped, it changes nothing)
  for (int i = 0; i < pl.nmoves; i++) { const int mv = pl.moves[i].calc; if (!(i < ai.nmoves && (pl.moves[i].cat != CAT_STATUS || mv == NP) && yourSlotSeen(c, i))) continue;
    dms.push_back(viewDamage(*c.b, pl, ai, mvT(mv == NP ? naturePowerMove(*c.f) : mv).name, *c.f, MODE_BATTLE, VExtra{})); }   // (!ok: {max: 0})
  bool crit = false; for (const DView& d : dms) if (d.ok && d.crit) crit = true;
  double best = 0; for (const DView& d : dms) best = std::max(best, std::max(1.0, d.ok ? d.max : 0));
  const bool rawSash = (hasAb(ai, {AB("Sturdy")}) || hasIt(ai, {IT("Focus Sash")})) && hpEQ(ai.c, ai.maxHP());
  const double pFirst = hasIt(ai, {IT("White Herb")}) ? 0 : c.wsf.p0; const int base = 6 + (c.incap ? 3 : 0); const AMon* a = c.ai;
  if (crit) return fixedR(base, [dms, rawSash, pFirst, a](Lazy&) {
    const double mult = pFirst > 0 && chance(pFirst) ? 1.5 : 1; double pko = 0;
    if (!rawSash) { double pr = 1; for (const DView& d : dms) { RDist one; if (d.ok && d.crit) one = valDist(d.rolls, 16); else one.push(d.ok ? d.max : 0, 1); pr = pr * pOf(one, [&](double v) { return !hpLE(a->c, std::floor(std::max(1.0, v) * mult)); }); } pko = 1 - pr; }
    return rBelow(pko) ? -2 : 2; });
  auto ko = [&](double mult) { return !rawSash && hpLE(ai.c, std::floor(best * mult)); };
  if (pFirst > 0 && pFirst < 1) { const bool k15 = ko(1.5), k1 = ko(1); if (k15 != k1) return fixedR(base, [pFirst, k15, k1](Lazy&) { return (chance(pFirst) ? k15 : k1) ? -2 : 2; }); }
  return fixedS(base + (ko(pFirst >= 1 ? 1.5 : 1) ? -2 : 2));
}
static SScore bellyDrum(Ctx& c) {
  const AMon& ai = *c.ai; if (c.incap) return fixedS(9);
  const int thr = ((hpRaw(ai.c) + (hasIt(ai, {IT("Sitrus Berry")}) ? (int)std::floor(ai.maxHP() * 0.25) : 0)) - (ai.maxHP() >> 1)) & 0xffff;
  const AMon pc = withCritVolatiles(*c.player, c.st->plVol); struct V { bool crit; double max; double rolls[16]; }; std::vector<V> ds; bool rnd = false;
  for (int i = 0; i < c.player->nmoves; i++) { if (!yourSlotSeen(c, i)) continue; V v{false, 0, {0}};
    if (c.player->moves[i].cat != CAT_STATUS) { const DView d = viewDamage(*c.b, pc, ai, mvT(c.player->moves[i].calc).name, *c.f, MODE_BATTLE, VExtra{}); if (d.ok) { v.crit = d.crit; v.max = d.max; std::copy(d.rolls, d.rolls + 16, v.rolls); } }
    if (v.crit && v.rolls[0] != v.rolls[15]) rnd = true; ds.push_back(v); }
  if (rnd) return fixedR(8, [ds, thr](Lazy&) { for (const V& d : ds) if (d.crit ? rPickTest16(d.rolls, [&](double v) { return v >= thr; }) : d.max >= thr) return -4; return 0; });
  for (const V& d : ds) if (d.max >= thr) return fixedS(4); return fixedS(8);
}
// ---------------------------------------------------------------- status moves (statusScore)
static SScore statusScore(Ctx& c, const Entry& m) {
  const AMon &ai = *c.ai, &pl = *c.player; const SState& st = *c.st; const int id = m.t->calc; const Vols av = st.aiVol, pv = st.plVol; const ASide &aiSide = c.f->ai, &pSide = c.f->player; const int w = c.f->weather;
  auto slowPOf = [&]() { return c.wsf.p1 != 0 && thrTwo(c) ? c.wsf.p1 : 0.0; };   // threat.twoHKO ? p1 : 0
  const bool dbl = c.f->doubles && st.dbl.set;
  if (m.t->ef == E_PROTECT) { int s = 6; auto bad = [](int x) { return x == ST_PSN || x == ST_TOX || x == ST_BRN; };
    if (bad(ai.c.status) || (av & (vbit(VB_curse) | vbit(VB_attract) | vbit(VB_perishsong) | vbit(VB_leechseed) | vbit(VB_yawn)))) s -= 2;
    if (bad(pl.c.status) || (pv & (vbit(VB_curse) | vbit(VB_perishsong) | vbit(VB_leechseed) | vbit(VB_yawn)))) s += 2;
    if (st.aiFirstTurn && !c.f->doubles) s -= 1; return fixedS(s); }
  if (IDSET("SPEED_SETUP", id)) return fixedS(c.aiFaster ? 6 : 7);
  if (id == MV("Shell Smash")) return shellSmash(c);
  if (id == MV("Belly Drum")) return bellyDrum(c);
  if (id == MV("Curse") && hasTy(ai, TY("Ghost"))) return fixedS(6);
  int kind = 0;   // 1 off, 2 def (3 'spc': no move)
  if (IDSET("OFFENSIVE_SETUP", id)) kind = 1; if (IDSET("DEFENSIVE_SETUP", id)) kind = 2; if (IDSET("SPECIAL_SETUP", id)) kind = 3;
  if (IDSET("HYBRID_SETUP", id)) { if (isMv(id, {MV("Coil"), MV("Bulk Up"), MV("No Retreat"), MV("Curse")})) kind = c.hasPhys && !c.hasSpec ? 2 : 1; else kind = c.hasSpec && !c.hasPhys ? 2 : 1; }
  if (kind == 1 || kind == 2) {
    const double slowP = slowPOf(); const bool sl = slowP >= 1, sr = slowP > 0 && slowP < 1; auto slow = [slowP]() { return chance(slowP) ? -5 : 0; };
    if (kind == 1) { SScore o = fixedS(6 + (c.incap ? 3 : 0) + (sl ? -5 : 0)); if (sr) o.rand = [slow](Lazy&) { return slow(); }; return o; }
    const int s = 6 + (sl ? -5 : 0) + (id == MV("Stuff Cheeks") && isBerry(ai.c.item) ? 2 : 0); const bool both = isMv(id, {MV("Cosmic Power"), MV("Defend Order"), MV("Stockpile")});
    const int add = (c.incap ? 2 : 0) + (both && (ai.c.boosts[DEF] <= 0 || ai.c.boosts[SPD] <= 0) ? 2 : 0);
    return fixedR(s, [sr, slow, add](Lazy&) { const int a = sr ? slow() : 0; return a + (!R255(13) ? add : 0); }); }
  if (id == MV("Focus Energy") || id == MV("Laser Focus")) { bool hi = hasAb(ai, {AB("Super Luck"), AB("Sniper")}) || (hasIt(ai, {IT("Scope Lens")}) && holdOn(ai));
    for (int i = 0; i < ai.nmoves && !hi; i++) { const MvT& x = mvT(ai.moves[i].calc); if (x.info) hi = x.hasRm ? (x.flags & MF_HIGHCRIT) != 0 : x.info->critRatio >= 2; } return fixedS(hi ? 7 : 6); }
  const bool sunRec = IDSET("SUN_RECOVERY", id);
  if (IDSET("RECOVERY", id) || sunRec || id == MV("Rest")) {
    const bool wxOn = !(c.f->airLock || noWeatherAb(ai) || noWeatherAb(pl)); const Ctx cc = c;
    if (id == MV("Rest")) {
      if (!aiCanSleepP(ai, *c.f, c.partner, av)) return fixedS(6);
      const bool cures = (hasIt(ai, {IT("Lum Berry"), IT("Chesto Berry")}) && holdOn(ai)) || hasAb(ai, {AB("Shed Skin"), AB("Early Bird")}) || (hasAb(ai, {AB("Hydration")}) && isRain(w) && !(hasIt(ai, {IT("Utility Umbrella")}) && holdOn(ai)));
      return fixedR(0, [cc, id, cures](Lazy& L) { return shouldRecover(cc, 1, id, L) ? (cures ? 8 : 7) : 5; }); }
    if (wxOn && ((sunRec && isSun(w)) || (id == MV("Shore Up") && w == W_SAND))) return fixedR(0, [cc, id](Lazy& L) { return shouldRecover(cc, 0.67, id, L) || shouldRecover(cc, 0.5, id, L) ? 7 : 5; });
    return fixedR(0, [cc, id](Lazy& L) { return shouldRecover(cc, 0.5, id, L) ? 7 : 5; });
  }
  if (IDSET("HAZARDS", id)) {
    if (usableFoes(c) == 0 || hasAb(pl, {AB("Magic Bounce")})) return fixedS(6);
    const bool already = id == MV("Spikes") ? pSide.spikes > 0 : id == MV("Toxic Spikes") ? pSide.toxicSpikes > 0 : false; const int first = st.aiFirstTurn ? 2 : 0;
    return already ? fixedS(6 + first - 1) : fixedR(6 + first, rr(192.0 / 255, 1)); }
  if (id == MV("Sticky Web")) { if (usableFoes(c) == 0 || hasAb(pl, {AB("Magic Bounce")})) return fixedS(6); return fixedR(0, st.aiFirstTurn ? rr(0.25, 9, 12) : rr(0.25, 6, 9)); }
  if (IDSET("PARA_MOVES", id)) { const Para p = paraScore(c, m); return fixedR(p.ok ? 6 + p.help : 6, rr(128.0 / 255, -1)); }
  if (id == MV("Will-O-Wisp")) { const int h = burnHelp(c, m); return fixedR(6, rr(96.0 / 255, h)); }
  if (IDSET("SLEEP_MOVES", id)) { const int h = sleepHelp(c, m); return fixedR(6, rr(64.0 / 255, h)); }
  if (IDSET("POISON_MOVES", id)) { const int h = poisonHelp(c, m); SScore o = fixedS(6); if (h) o.rand = rr(96.0 / 255, h); return o; }
  if (id == MV("Tailwind")) return fixedS((dbl ? st.dbl.anySlower : aiSpeed(*c.b, pl, *c.f) > aiSpeed(*c.b, ai, *c.f)) ? 9 : 5);
  if (id == MV("Trick Room")) return fixedS((dbl ? st.dbl.anySlower : aiSpeed(*c.b, pl, *c.f) > aiSpeed(*c.b, ai, *c.f)) ? 10 : 5);
  if (isMv(id, {MV("Electric Terrain"), MV("Psychic Terrain"), MV("Grassy Terrain"), MV("Misty Terrain")})) return fixedS(hasIt(ai, {IT("Terrain Extender")}) && holdOn(ai) ? 9 : 8);
  const bool clay = hasIt(ai, {IT("Light Clay")}) && holdOn(ai);
  if (id == MV("Reflect") || id == MV("Light Screen")) { const bool rel = id == MV("Reflect") ? c.hasPhys && !aiSide.reflect : c.hasSpec && !aiSide.lightScreen; SScore o = fixedS(6 + (rel && clay ? 1 : 0)); if (rel) o.rand = rr(128.0 / 255, 1); return o; }
  if (id == MV("Aurora Veil")) { const bool ok = w == W_HAIL && !aiSide.reflect && !aiSide.lightScreen && !aiSide.auroraVeil; SScore o = fixedS(6 + (ok && clay ? 1 : 0)); if (ok) o.rand = rr(128.0 / 255, 1); return o; }
  if (id == MV("Substitute")) return fixedR(6 + (pl.c.status == ST_SLP ? 2 : 0) + (vhas(pv, VB_leechseed) && c.aiFaster ? 2 : 0), rr(0.5, -1));
  if (id == MV("Memento")) return fixedR(6, boomRoll(c.ai));
  if (id == MV("Trick") || id == MV("Switcheroo")) { if (hasIt(ai, {IT("Toxic Orb"), IT("Flame Orb"), IT("Black Sludge")}) && holdOn(ai)) return fixedR(6, rr(0.5, 1)); return fixedS(hasIt(ai, {IT("Iron Ball"), IT("Lagging Tail"), IT("Sticky Barb")}) && holdOn(ai) ? 7 : 5); }
  if (id == MV("Taunt")) return fixedS((has(pl, MV("Trick Room")) && !c.f->trickRoom) || (has(pl, MV("Defog")) && aiSide.auroraVeil && c.aiFaster) ? 9 : 5);
  if (id == MV("Encore")) { if (c.aiFaster && !vhas(pv, VB_encore)) return fixedS(st.playerLastMove && EFSET("ENCORE_ENC", mvT(st.playerLastMove).eff) ? 7 : 6); return fixedR(0, rr(0.5, 6, 5)); }
  if (id == MV("Destiny Bond")) { if (c.aiFaster && rawKO(c)) return fixedR(0, rr(208.0 / 255, 7, 6)); return c.aiFaster ? fixedS(6) : fixedR(0, rr(0.5, 5, 6)); }
  if (id == MV("Baton Pass")) return fixedS(anyRaisedCount(ai) > 0 || (av & (vbit(VB_substitute) | vbit(VB_ingrain) | vbit(VB_magnetrise) | vbit(VB_aquaring) | vbit(VB_powertrick))) ? 14 : 5);
  if (id == MV("Quash")) { const bool ok = c.f->doubles && c.partner && !aiIsFaster(*c.b, *c.partner, pl, *c.f); return fixedR(6, [ok](Lazy&) { return ok && R255(128) ? 1 : 0; }); }
  if (id == MV("Imprison")) return fixedS(6 + (sharesMove(ai, pl) ? 3 : 0));
  if (id == MV("Recycle")) {
    const int u = st.aiUsedItem; const int s = 6 + (berryIs(u, {IT("Chesto Berry"), IT("Lum Berry"), IT("Starf Berry"), IT("Sitrus Berry"), IT("Salac Berry"), IT("Liechi Berry"), IT("Petaya Berry"), IT("Figy Berry"), IT("Wiki Berry"), IT("Mago Berry"), IT("Aguav Berry"), IT("Iapapa Berry"), IT("Custap Berry"), IT("Mental Herb"), IT("Focus Sash")}) ? 1 : 0);
    if (!hasAb(ai, {AB("Ripen")})) return fixedS(s);
    if (berryIs(u, {IT("Liechi Berry"), IT("Ganlon Berry"), IT("Salac Berry"), IT("Petaya Berry"), IT("Apicot Berry"), IT("Starf Berry"), IT("Micle Berry")}) && pctIs(ai, [](int h) { return h > 60; })) return fixedS(s + 1);
    const bool oran = berryIs(u, {IT("Oran Berry")}), sit = berryIs(u, {IT("Sitrus Berry")}), figy = berryIs(u, {IT("Figy Berry"), IT("Wiki Berry"), IT("Mago Berry"), IT("Aguav Berry"), IT("Iapapa Berry")});
    if (!((oran && ai.maxHP() <= 50) || sit || figy) || aiCanKO(c)) return fixedS(s);
    const int toHeal = oran ? 10 : ai.maxHP() / (sit ? 25 : 2), k = std::min(nRevealed4(st), (int)c.mvs->size()); const std::vector<Entry>* mvs = c.mvs; const AMon* a = c.ai; const bool fast = c.aiFaster; const int mx = ai.maxHP();
    return fixedR(s, [=](Lazy& L) { auto withMod = [&](int mod) { for (int i = 0; i < k; i++) if ((*mvs)[i].hasDmg && L.ask(i, [&](double v) { return hpMono(a->c, [mx, mod, v](int h) { return v >= std::min(mx, h + mod); }); })) return true; return false; };
      return (fast && withMod(0)) || !withMod(toHeal) ? 1 : 0; }); }
  if (id == MV("Coaching")) { const AMon* p = st.partner; if (!c.f->doubles || !p || hasAb(*p, {AB("Contrary")})) return fixedS(-14); return fixedR(6 + (p->c.boosts[ATK] < 2 ? 1 - p->c.boosts[ATK] : 0) + (p->c.boosts[DEF] < 2 ? 1 - p->c.boosts[DEF] : 0), rr(0.8, 1)); }
  if (id == MV("Fling")) return fixedS(6);
  SScore o; if (romStatusScore(c, m, o)) return o;
  return fixedS(6);
}
// ---------------------------------------------------------------- damaging moves (staticScoreInner), Counter / Mirror Coat, Metal Burst
static SScore counterScore(Ctx& c, int id) {
  const bool only = onlyMovesWithSplit(*c.player, id == MV("Counter") ? CAT_PHYS : CAT_SPEC), ko = rawKO(c); int base = 6; if (ko && only && sashOrSturdy(*c.ai)) base += 2;
  const bool a = !ko && only, b = c.aiFaster, s = hasCat(*c.player, CAT_STATUS);
  return fixedR(base, [a, b, s](Lazy&) { int r = 0; if (a) r += R255(204) ? 2 : 0; if (b) r += R255(64) ? -1 : 0; if (s) r += R255(64) ? -1 : 0; return r; });
}
static SScore staticScoreInner(Ctx& c, const Entry& m) {
  const AMon &ai = *c.ai, &pl = *c.player; const MvT& t = *m.t; const int id = t.calc; const SState& st = *c.st;
  if (!t.info) return fixedS(0);
  if (t.info->cat == CAT_STATUS && id != MV("Nature Power")) return statusScore(c, m);
  SScore o; std::vector<ExtraFn>& X = o.extras; const Eff e = t.ef; const bool full = t.chance == 100, spreadBoth = c.f->doubles && t.target == 8;
  if (ai.c.status == ST_FRZ && (t.flags & MF_THAW)) X.push_back(xc(12));
  if (e == E_OHKO && vhas(st.aiVol, VB_lockon)) X.push_back(xc(15));
  if (e == E_SNORE && ai.c.status == ST_SLP) X.push_back(xc(15));
  if (m.priority > 0 && !c.aiFaster && !c.incap && thrKO(c)) X.push_back(xc(11));
  if ((t.flags & MF_HIGHCRIT) && m.eff > 1 && !aiEffZero(m, c)) X.push_back(xr(128.0 / 255, 1));
  auto nonHigh = [&](int v) { o.hasNonHighest = true; o.nonHighest = v; };
  if (e == E_SPEED_DOWN_HIT && full) { const bool low = !aiCanKO(c) && !dropBlock(pl); nonHigh((low && !c.aiFaster ? 6 : 5) + (spreadBoth ? 1 : 0)); }
  if ((e == E_ATTACK_DOWN_HIT || e == E_SPECIAL_ATTACK_DOWN_HIT) && full) {
    const bool low = e == E_ATTACK_DOWN_HIT ? !aiCanKO(c) && pl.c.boosts[ATK] > -2 && c.hasPhys && !(dropBlock(pl) || hasAb(pl, {AB("Hyper Cutter")})) : !aiCanKO(c) && pl.c.boosts[SPA] > -2 && c.hasSpec && !dropBlock(pl);
    nonHigh((low ? 6 : 5) + (spreadBoth ? 1 : 0)); }
  if (e == E_SPEED_UP_HIT) { const bool slow = !c.aiFaster; X.push_back([slow](bool) { return slow ? 6 + (R255(204) ? 1 : 0) : -1; }); }
  if (e == E_SPECIAL_DEFENSE_DOWN_HIT_2 && full) { const bool neg = pl.c.boosts[SPD] < 0; X.push_back([neg](bool) { return 6 + (neg ? -2 : R255(51) ? 1 : 0); }); }
  if (e == E_PARALYZE_HIT && full) { const int h = paraScore(c, m).help; X.push_back([h](bool) { return 6 + h + (R255(128) ? -1 : 0); }); }
  if (e == E_DREAM_EATER && pl.c.status == ST_SLP) X.push_back(xc(1));
  if (e == E_CLEAR_SMOG) { const int n = c.f->doubles ? std::min(7, anyRaisedCount(pl) + (c.targetPartner ? anyRaisedCount(*c.targetPartner) : 0)) : std::min(4, anyRaisedCount(pl)); if (n) X.push_back(xc(n)); }
  if (e == E_SMACK_DOWN && !engineGrounded(pl, c.f, st.plVol)) X.push_back(xc(6));
  if ((e == E_SUPERPOWER || e == E_OVERHEAT) && hasAb(ai, {AB("Contrary")})) {
    const bool def = e == E_SUPERPOWER && c.hasPhys && !c.hasSpec, incap = c.incap; const double slowP = c.wsf.p1 != 0 && thrTwo(c) ? c.wsf.p1 : 0;
    nonHigh(6 + (def ? 0 : incap ? 3 : 0)); X.push_back([def, incap, slowP](bool hi) { if (hi) return 0; const int a = chance(slowP) ? -5 : 0; return a + (def && !R255(13) && incap ? 2 : 0); }); }
  if (IDSET("TRAPPING", id)) { o.hasNonHighest = false; X.push_back(xr(0.8, 6, 8)); }
  if (id == MV("Future Sight") || id == MV("Doom Desire")) X.push_back(xc(c.aiFaster && rawKO(c) ? 8 : 6));
  if (id == MV("Relic Song")) { const std::string& n = dex().sp[ai.c.name].name; const int v = n.find("Pirouette") != std::string::npos ? -20 : n.rfind("Meloetta", 0) == 0 ? 10 : 0; if (v) X.push_back(xc(v)); }
  if (id == MV("Pursuit")) { o.pursuit = true; return o; }
  if (id == MV("Fell Stinger") && ai.c.boosts[ATK] < 6 && !hasAb(ai, {AB("Contrary")})) o.fellStinger = true;
  if (id == MV("Rollout") || id == MV("Ice Ball")) return fixedS(7);
  if ((e == E_TWO_TURNS_ATTACK || e == E_METEOR_BEAM) && hasIt(ai, {IT("Power Herb")}) && holdOn(ai)) X.push_back(xc(9));
  if (id == MV("Fake Out")) X.push_back(xc(9));
  if (IDSET("BOOM", id)) return fixedR(0, boomRoll(c.ai));
  if (id == MV("Final Gambit")) { if (!c.aiFaster) return fixedS(6); return fixedS(!hpNotLess(pl, ai) ? 8 : thrKO(c) ? 7 : 0); }
  if (id == MV("Counter") || id == MV("Mirror Coat")) return counterScore(c, id);
  if (id == MV("Metal Burst")) { const bool s = hasCat(pl, CAT_STATUS); return fixedR(sashOrSturdy(ai) ? 8 : 6, [s](Lazy&) { const int a = R255(64) ? 1 : 0; return a + (s && R255(128) ? -1 : 0); }); }
  if (IDSET("GENERAL_SETUP", id)) {
    nonHigh(6 + (c.incap ? 3 : 0) + (c.wsf.p1 >= 1 && thrTwo(c) ? -5 : 0));
    if (c.wsf.p1 > 0 && c.wsf.p1 < 1 && thrTwo(c)) { nonHigh(6 + (c.incap ? 3 : 0)); const double p = c.wsf.p1; X.push_back([p](bool) { return chance(p) ? -5 : 0; }); } }
  return o;
}
SScore staticScore(Ctx& c, const Entry& m) {
  if (!c.sampleCrit || !c.threat0) { SScore o = staticScoreInner(c, m); o.unusable = moveUnusable(m, c); if (!o.unusable) o.bad = checkBadMove(c, m); return o; }
  Ctx cV = c, cB = c; cV.resample(c); cB.resample(c);   // (R2-V48: each KO check of a guaranteed crit is its own roll)
  SScore o = staticScoreInner(cV, m); o.unusable = moveUnusable(m, c); if (!o.unusable) o.bad = checkBadMove(cB, m); return o;
}
}  // namespace ai
