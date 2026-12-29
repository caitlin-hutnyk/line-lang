// Shared by the files of the native scorer (aicbm.cpp, aistatic.cpp, aiscore.cpp, aiswitch.cpp): the explorer that enumerates the AI's draws
// (tool/lib/aiexact.js), one move's facts by calc move id, one AI move as the ROM's AI sees it (ai.js aiMoveEntry), the threat (playerThreat)
// and the context of one (AI mon, your mon) pair (ai.js ctx), for singles and doubles alike. Names and order follow tool/lib/ai.js.
#pragma once
#include <functional>
#include <initializer_list>
#include <memory>
#include <utility>
#include <vector>
#include "aiscore.h"
#include "hptrack.h"

namespace ai {
// ---------------------------------------------------------------- the draws (aiexact.js explore): depth first, the trial replayed per leaf
struct Explorer {
  struct Ch { int k, n; size_t off; };
  std::vector<Ch> tape; std::vector<double> ws; size_t pos = 0; double w = 1;
  int take(const double* o, int n) {
    if (pos < tape.size()) { const Ch& c = tape[pos++]; w *= ws[c.off + c.k]; return c.k; }
    tape.push_back({0, n, ws.size()}); ws.insert(ws.end(), o, o + n); pos++; w *= o[0]; return 0;
  }
  bool next() { while (!tape.empty()) { Ch& c = tape.back(); if (c.k + 1 < c.n) { c.k++; pos = 0; w = 1; return true; } ws.resize(c.off); tape.pop_back(); } return false; }
};
extern thread_local bool FORCE_LAZY; extern thread_local Explorer* RX;   // ai.js RNG.x
inline bool rBelow(double p) { if (p >= 1 || p <= 0) { const double o[1] = {1}; RX->take(o, 1); return p >= 1; } const double o[2] = {p, 1 - p}; return RX->take(o, 2) == 0; }
inline int rIndex(int n) { double o[32]; for (int k = 0; k < n; k++) o[k] = 1.0 / n; return RX->take(o, n); }   // (n: tied moves or targets)
inline bool chance(double p) { return p >= 1 ? true : p <= 0 ? false : rBelow(p); }
// (the JS throws past 2e6 outcomes; the scorers then retry with a lazily drawn threat, see Ctx::lazyThreat)
// every outcome of trial() with its weight; false: refused (b), or more than 2e6 outcomes (where the JS throws)
template <class T, class L> bool explore(Bail& b, T trial, L onLeaf, long* leaves = nullptr) {
  Explorer X; Explorer* const prev = RX; long n = 0;
  do { RX = &X; auto r = trial(); RX = prev; if (b.why) return false; if (++n > 2000000) { b.set("aiexact: more than 2e6 outcomes"); b.limit = true; return false; } onLeaf(r, X.w); } while (X.next());
  if (leaves) *leaves += n; return true;
}
// a JS Map value -> weight, in insertion order
struct RDist { std::vector<double> v, w; void add(double x, double p) { for (size_t i = 0; i < v.size(); i++) if (v[i] == x) { w[i] += p; return; } v.push_back(x); w.push_back(p); }
  void push(double x, double p) { v.push_back(x); w.push_back(p); } size_t size() const { return v.size(); } };
inline RDist valDist(const double* a, int n) { RDist d; for (int k = 0; k < n; k++) d.add(a[k], 1.0 / n); return d; }
template <class F> double pOf(const RDist& d, F f) { double p = 0; for (size_t i = 0; i < d.v.size(); i++) if (f(d.v[i])) p += d.w[i]; return p; }
template <class F> bool rPickTest16(const double* a, F f) { return rBelow(pOf(valDist(a, 16), f)); }   // f(rPick(a, 16)) (exact mode)
// the turn's rolls, asked about lazily (ai.js lazyRolls): what each move's roll can still be is a set of its distribution's values
struct Mask { uint64_t a = 0; std::vector<uint64_t> more;
  void set(size_t i) { if (i < 64) a |= 1ull << i; else { const size_t k = (i - 64) >> 6; if (more.size() <= k) more.resize(k + 1, 0); more[k] |= 1ull << ((i - 64) & 63); } }
  template <class F> void each(F f) const { for (uint64_t x = a; x; x &= x - 1) f((size_t)__builtin_ctzll(x)); for (size_t k = 0; k < more.size(); k++) for (uint64_t x = more[k]; x; x &= x - 1) f(64 * (k + 1) + __builtin_ctzll(x)); } };
struct Lazy { const RDist* R = nullptr; Mask c[4];
  template <class F> bool ask(int i, F f) {
    double t = 0, y = 0; Mask yes, no; c[i].each([&](size_t j) { t += R[i].w[j]; if (f(R[i].v[j])) { y += R[i].w[j]; yes.set(j); } else no.set(j); });
    if (y <= 0) return false; if (y >= t) return true;
    const bool a = rBelow(y / t); c[i] = a ? std::move(yes) : std::move(no); return a; } };

// ---------------------------------------------------------------- one move by calc move id
#define AI_EFF_LIST(X) X(ABSORB) X(ACCURACY_DOWN) X(ACCURACY_DOWN_2) X(ACUPRESSURE) X(AFTER_YOU) X(ALWAYS_CRIT) X(AQUA_RING) X(AROMATIC_MIST) X(ASSIST) X(ATTACK_ACCURACY_UP) \
  X(ATTACK_DOWN) X(ATTACK_DOWN_2) X(ATTACK_DOWN_HIT) X(ATTACK_SPATK_UP) X(ATTACK_UP) X(ATTACK_UP_2) X(ATTACK_UP_HIT) X(ATTRACT) X(AURORA_VEIL) X(AUTOTOMIZE) X(BATON_PASS) X(BELCH) \
  X(BELLY_DRUM) X(BESTOW) X(BIDE) X(BULK_UP) X(BURN_UP) X(CALM_MIND) X(CAMOUFLAGE) X(CAPTIVATE) X(CHARGE) X(CLEAR_SMOG) X(COACHING) X(COIL) X(CONFUSE) X(CONVERSION) X(COPYCAT) X(COSMIC_POWER) \
  X(COUNTER) X(CURSE) X(DARK_VOID) X(DEFENSE_CURL) X(DEFENSE_DOWN) X(DEFENSE_DOWN_2) X(DEFENSE_UP) X(DEFENSE_UP_2) X(DEFENSE_UP_3) X(DEFOG) X(DESTINY_BOND) X(DISABLE) X(DO_NOTHING) X(DRAGON_DANCE) \
  X(DREAM_EATER) X(ELECTRIC_TERRAIN) X(ELECTRIFY) X(EMBARGO) X(ENCORE) X(ENDEAVOR) X(ENDURE) X(ENTRAINMENT) X(EVASION_DOWN) X(EVASION_DOWN_2) X(EVASION_UP) X(EVASION_UP_2) X(EXPLOSION) X(FAIRY_LOCK) \
  X(FAKE_OUT) X(FINAL_GAMBIT) X(FLAIL) X(FLATTER) X(FLINCH_HIT) X(FLING) X(FLOWER_SHIELD) X(FOCUS_ENERGY) X(FOLLOW_ME) X(FORESIGHT) X(FOUL_PLAY) X(FUTURE_SIGHT) X(GASTRO_ACID) X(GEAR_UP) X(GEOMANCY) \
  X(GRASSY_TERRAIN) X(GRAVITY) X(GROWTH) X(GUARD_SPLIT) X(GUARD_SWAP) X(HAIL) X(HAZE) X(HEALING_WISH) X(HEAL_BELL) X(HEAL_BLOCK) X(HEAL_PULSE) X(HEART_SWAP) X(HELPING_HAND) X(HEX) X(HIT) \
  X(HIT_ENEMY_HEAL_ALLY) X(HIT_ESCAPE) X(HIT_PREVENT_ESCAPE) X(HIT_SWITCH_TARGET) X(HOWL_RNB) X(HURRICANE) X(IMPRISON) X(INGRAIN) X(INSTRUCT) X(ION_DELUGE) X(LASER_FOCUS) X(LAST_RESORT) X(LEECH_SEED) \
  X(LEVEL_DAMAGE) X(LIGHT_SCREEN) X(LOCK_ON) X(LUCKY_CHANT) X(MAGIC_COAT) X(MAGIC_ROOM) X(MAGNETIC_FLUX) X(MAGNET_RISE) X(MAGNITUDE) X(MAT_BLOCK) X(MEAN_LOOK) X(MEMENTO) X(METAL_BURST) X(METEOR_BEAM) X(METRONOME) \
  X(ME_FIRST) X(MIMIC) X(MINIMIZE) X(MIRACLE_EYE) X(MIRROR_COAT) X(MIRROR_MOVE) X(MIST) X(MISTY_TERRAIN) X(MOONLIGHT) X(MORNING_SUN) X(MUD_SPORT) X(NATURAL_GIFT) X(NATURE_POWER) X(NIGHTMARE) X(NOBLE_ROAR) \
  X(NO_RETREAT) X(OHKO) X(OVERHEAT) X(PAIN_SPLIT) X(PARALYZE) X(PARALYZE_HIT) X(PARTING_SHOT) X(PERISH_SONG) X(PLACEHOLDER) X(PLEDGE) X(POISON) X(POLTERGEIST) X(POWDER) X(POWER_SPLIT) X(POWER_SWAP) X(POWER_TRICK) \
  X(PROTECT) X(PSYCHIC_TERRAIN) X(PSYCHO_SHIFT) X(PSYCH_UP) X(PURIFY) X(QUASH) X(QUIVER_DANCE) X(RAIN_DANCE) X(RAPID_SPIN) X(RECHARGE) X(RECYCLE) X(REFLECT) X(REFRESH) X(RELIC_SONG) X(REMOVE_TERRAIN) X(REST) \
  X(RESTORE_HP) X(ROAR) X(ROLE_PLAY) X(ROLLOUT) X(ROOST) X(ROTOTILLER) X(SAFEGUARD) X(SANDSTORM) X(SEMI_INVULNERABLE) X(SHELL_SMASH) X(SHIFT_GEAR) X(SHORE_UP) X(SIMPLE_BEAM) X(SKETCH) X(SKILL_SWAP) X(SKY_DROP) \
  X(SLEEP) X(SLEEP_TALK) X(SMACK_DOWN) X(SNATCH) X(SNORE) X(SOAK) X(SOFTBOILED) X(SOLAR_BEAM) X(SPECIAL_ATTACK_DOWN) X(SPECIAL_ATTACK_DOWN_2) X(SPECIAL_ATTACK_DOWN_HIT) X(SPECIAL_ATTACK_UP) X(SPECIAL_ATTACK_UP_2) \
  X(SPECIAL_ATTACK_UP_3) X(SPECIAL_DEFENSE_DOWN) X(SPECIAL_DEFENSE_DOWN_2) X(SPECIAL_DEFENSE_DOWN_HIT_2) X(SPECIAL_DEFENSE_UP) X(SPECIAL_DEFENSE_UP_2) X(SPECTRAL_THIEF) X(SPEED_DOWN) X(SPEED_DOWN_2) X(SPEED_DOWN_HIT) \
  X(SPEED_SWAP) X(SPEED_UP) X(SPEED_UP_2) X(SPEED_UP_HIT) X(SPIKES) X(SPITE) X(SPIT_UP) X(SP_ATTACK_UP_HIT) X(STEALTH_ROCK) X(STICKY_WEB) X(STOCKPILE) X(STRENGTH_SAP) X(STUFF_CHEEKS) X(SUBSTITUTE) X(SUCKER_PUNCH) \
  X(SUNNY_DAY) X(SUPERPOWER) X(SWAGGER) X(SWALLOW) X(SYNCHRONOISE) X(SYNTHESIS) X(TAILWIND) X(TAUNT) X(TEETER_DANCE) X(TELEKINESIS) X(TELEPORT) X(THIRD_TYPE) X(THUNDER) X(TICKLE) X(TOPSY_TURVY) X(TORMENT) X(TOXIC) \
  X(TOXIC_SPIKES) X(TOXIC_THREAD) X(TRANSFORM) X(TRAP) X(TRICK) X(TRICK_ROOM) X(TWO_TURNS_ATTACK) X(VENOM_DRENCH) X(VENOSHOCK) X(WATER_SPORT) X(WEATHER_BALL) X(WILL_O_WISP) X(WISH) X(WONDER_ROOM) X(WORRY_SEED) X(YAWN)
enum Eff : int { E_none = 0,
#define X(n) E_##n,
  AI_EFF_LIST(X)
#undef X
  E_COUNT };
struct MvT {   // what ai.js looks up by a move's name
  int calc = 0; std::string id, name; const MInfo* info = nullptr;   // D.moveInfo (null: none)
  bool hasRm = false; int eff = 0; Eff ef = E_none;                   // romMove(name): the effect's id, and as an Eff
  int power = -1, flags = 0, target = 0, split = -1, chance = -1;     // (-1: undefined)
  int cat() const { return info ? info->cat : 0; }
  bool isHP = false;                                                  // /^hiddenpower/
};
const MvT& mvT(int calcMove);            // calcMove 0: MOVE_NONE (a 0-power physical Normal HIT); -1: a name ai.js finds nothing for ('Recharge' as the partner's chosen move)
const std::vector<uint8_t>& mvSetOf(const char* n); const std::vector<uint8_t>& efSetOf(const char* n);   // an ai.js constant set of move ids (by calc id) / effect names (by Eff)
#define IDSET(s, v) ([](int x_) { static const std::vector<uint8_t>& set_ = ::ai::mvSetOf(s); return x_ > 0 && set_[x_]; }(v))
#define EFSET(s, v) ([](int x_) { static const std::vector<uint8_t>& set_ = ::ai::efSetOf(s); return set_[x_] != 0; }(v))
inline int normHP(int mv) { return mv && mvT(mv).isHP ? -2 : mv; }     // R3-57: one Hidden Power

// ---------------------------------------------------------------- an AI move (aiMoveEntry), the threat, the context
struct Entry { const MvT* t = nullptr; int label = 0;   // t: the move it is scored as (Nature Power: the called one); label: the slot's own (calc id; 0: none given)
  int priority = 0; bool hasDmg = false; DView dmg; bool hasSim = false; double sim[16] = {0}; double eff = 1; int slotEff0 = -1; };   // slotEff0: -1 undefined
struct ThreatSet { double best = 0; bool random = false; std::vector<std::pair<double, double>> dist; };   // dist: threatFrom(views, ai, true)'s outcomes {best, w}
struct WSF { double p0 = 0, p1 = 0, p2 = 0; };
// a threat drawn lazily (lazyThreat below): what its value can still be, narrowed by each question
struct LazyBest { const ThreatSet* t; Mask c; explicit LazyBest(const ThreatSet* x) : t(x) { for (size_t i = 0; i < x->dist.size(); i++) c.set(i); }
  template <class F> bool ask(F f) { double all = 0, y = 0; Mask yes, no; c.each([&](size_t j) { const double w = t->dist[j].second; all += w; if (f(t->dist[j].first)) { y += w; yes.set(j); } else no.set(j); });
    if (y <= 0) return false; if (y >= all) return true; const bool a = rBelow(y / all); c = a ? std::move(yes) : std::move(no); return a; }
  double value() { std::vector<double> w, v; double all = 0; c.each([&](size_t j) { all += t->dist[j].second; }); c.each([&](size_t j) { w.push_back(t->dist[j].second / all); v.push_back(t->dist[j].first); }); const int k = RX->take(w.data(), (int)w.size());
    Mask m; int i = 0; c.each([&](size_t j) { if (i++ == k) m.set(j); }); c = m; return v[k]; } };
struct Foe { const AMon* p = nullptr; bool live = false; Vols vols = 0; };
struct Ctx {
  Bail* b = nullptr; const AMon* ai = nullptr; const AMon* player = nullptr; const AField* f = nullptr; const SState* st = nullptr;
  bool aiFaster = false; WSF wsf; double best = 0; const ThreatSet* threat0 = nullptr; bool sampleCrit = false; int aiCanKO = -1;   // best: threat.best (ko / twoHKO: thrKO / thrTwo)
  bool incap = false, hasPhys = false, hasSpec = false; const std::vector<Entry>* mvs = nullptr;
  const AMon* partner = nullptr; const AMon* targetPartner = nullptr; const Foe* foes = nullptr; int nFoes = 0;   // doubles (foes null: singles)
  // lazyThreat: a guaranteed crit's threat is asked threshold questions instead of being drawn whole at every check. The same odds (up to rounding) with
  // far fewer outcomes; used only where the JS's own enumeration passes its limit of 2e6 outcomes (there the JS throws).
  bool lazyThreat = false; std::shared_ptr<LazyBest> lb;
  template <class F> bool bestIs(F f) const { return lb ? lb->ask(f) : f(best); }          // f(threat.best)
  double bestValue() const { return lb ? lb->value() : best; }
  void resample(const Ctx& c) { if (c.lazyThreat) lb = std::make_shared<LazyBest>(c.threat0); else best = c.sample(); aiCanKO = -1; }   // threat: threat0.sample()
  template <class F> bool sampleIs(F f) const { return lazyThreat ? LazyBest(threat0).ask(f) : f(sample()); }
  double sample() const { std::vector<double> w; for (auto& d : threat0->dist) w.push_back(d.second); return threat0->dist[RX->take(w.data(), (int)w.size())].first; }   // threat0.sample().best
};
struct Bad { int d = 0; bool zero = false; int rand = 0; };   // checkBadMove; rand: 1 Sucker Punch (128/255 -20), 2 Protect (50% -20), 3 recharge (-1 unless the roll kills)
using RollFn = std::function<int(Lazy&)>; using ExtraFn = std::function<int(bool hi)>;
struct SScore { bool unusable = false; Bad bad; bool hasFixed = false; int fixed = 0; RollFn rand; bool hasNonHighest = false; int nonHighest = 0; bool pursuit = false, fellStinger = false; std::vector<ExtraFn> extras; int dbl = 0; };
// aicbm.cpp
const std::string& itemName(int it); bool isBerry(int it);
bool holdOn(const AMon& p); bool sashOrSturdy(const AMon& d); bool moldBreaker(const AMon& p); bool canRise(const AMon& p, int s); bool belowPlus2(const AMon& p, int s);
int fieldPriority(const MInfo* info, const AMon& user, const AField& f);
void fixMoveCats(AMon& p); int aiMoveType(const Entry& m, const AMon& att);
bool aiIsFaster(Bail& b, const AMon& ai, const AMon& player, const AField& f);
bool isIncapacitated(const AMon& p, const SState* st);
bool playerTrapped(const Ctx& c);
bool abilityImmune(const Entry& m, const Ctx& c); bool typeImmune(const Entry& m, const Ctx& c); bool romEffZero(const Entry& m, const Ctx& c); bool aiEffZero(const Entry& m, const Ctx& c);
bool thrKO(const Ctx& c); bool thrTwo(const Ctx& c); bool koGuard(const Ctx& c);
bool moveUnusable(int mv, int label, const Ctx& c); inline bool moveUnusable(const Entry& m, const Ctx& c) { return moveUnusable(m.t->calc, m.label ? m.label : m.t->calc, c); }
Bad checkBadMove(Ctx& c, const Entry& m);
bool aiCanSleepP(const AMon& p, const AField& f, const AMon* ally, Vols vols); bool aiCanPoison(const Entry& m, const Ctx& c); bool aiCanParalyze(const Entry& m, const Ctx& c); bool aiCanConfuse(const Entry& m, const Ctx& c);
bool aiCanBurn(const Entry& m, const Ctx& c); bool subBlocks(const Ctx& c, const Entry& m); bool pStatusT(const Ctx& c); bool pEffNT(const Ctx& c, const Entry& m);
int usableFoes(const Ctx& c); bool sharesMove(const AMon& a, const AMon& b); bool onlyMovesWithSplit(const AMon& p, int cat); bool lastResortUnusable(const Ctx& c);
int secondaryDamage(const AMon& p, const Ctx& c, Vols vols); bool hasEffectMove(const AMon& p, Eff e); int anyRaisedCount(const AMon& p);
template <class F> bool pctIs(const AMon& p, F f) { const int mx = p.maxHP(); return hpMono(p.c, [mx, f](int h) { return f((int)std::floor(100.0 * h / mx)); }); }   // f(floor(hp%)), f a threshold test
bool hpNotLess(const AMon& a, const AMon& b);   // a.curHP() >= b.curHP()
// aistatic.cpp
SScore staticScore(Ctx& c, const Entry& m); bool shouldSetWeather(Eff e, const AMon& ai, const AMon& player, const AField& f);
bool aiCanKO(Ctx& c); AMon withCritVolatiles(const AMon& p, Vols v); int naturePowerMove(const AField& f);
// aiscore.cpp
AMon withForecast(const AMon& p, const AField& f, std::initializer_list<const AMon*> others); AMon markItemOff(const AMon& p, Vols v, const AField& f); int semiOf(Vols v);
inline int fl100(double x) { return (int)std::floor(x); }
inline bool isSun(int w) { return w == W_SUN || w == W_HARSHSUN; } inline bool isRain(int w) { return w == W_RAIN || w == W_HEAVYRAIN; }
inline bool noWeatherAb(const AMon& p) { return hasAb(p, {AB("Cloud Nine"), AB("Air Lock")}); }
}  // namespace ai
