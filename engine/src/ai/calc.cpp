// Port of calc/dist/calc/mechanics/gen789.js calculateSMSSSV + mechanics/util.js + stats.js (see calc.h). Same order of operations, same
// integer maths (pokeRound / OF16 / OF32 / chainMods with the R&B +0x7FF), same doubles (compiled without FP contraction).
#include "calc.h"
#include "hptrack.h"
#include <cmath>
#include <algorithm>
#include <initializer_list>
#include <utility>
#include <vector>

namespace ai {
static const char* BAILV(Calc& cx, const char* why) { if (!cx.bail) cx.bail = why; return why; }
#define BAIL(why) do { BAILV(cx, why); return r; } while (0)
static inline bool anyOf(int v, std::initializer_list<int> l) { if (!v) return false; for (int x : l) if (x == v) return true; return false; }
static inline bool hasAb(const CMon& p, std::initializer_list<int> l) { return anyOf(p.ability, l); }
static inline bool hasIt(const CMon& p, std::initializer_list<int> l) { return anyOf(p.item, l); }
static inline bool hasSt(const CMon& p, std::initializer_list<int> l) { return anyOf(p.status, l); }
static inline bool named(const CMon& p, std::initializer_list<int> l) { for (int x : l) if (x == p.name && x > 0) return true; return false; }
static inline bool mNamed(const CMove& m, std::initializer_list<int> l) { for (int x : l) if (x == m.name && x > 0) return true; return false; }
static inline bool mType(const CMove& m, std::initializer_list<int> l) { for (int x : l) if (x == m.type && x > 0) return true; return false; }
static inline bool hasW(const CField& f, std::initializer_list<int> l) { return anyOf(f.weather, l); }
static inline bool hasT(const CField& f, std::initializer_list<int> l) { return anyOf(f.terrain, l); }
static inline const std::string& spName(int s) { return dex().sp[s].name; }
static inline bool nameHas(const CMon& p, const char* s) { return p.name > 0 && spName(p.name).find(s) != std::string::npos; }

double pokeRound(double n) { return std::fmod(n, 1.0) > 0.5 ? std::ceil(n) : std::floor(n); }
double OF16(double n) { return n > 65535 ? std::fmod(n, 65536.0) : n; }
double OF32(double n) { return n > 4294967295.0 ? std::fmod(n, 4294967296.0) : n; }
double typeEff(int moveType, int defType) { const auto& T = dex().ty; if (moveType <= 0 || moveType >= (int)T.size() || defType <= 0) return NAN; return T[moveType].eff[defType - 1]; }
int calcStat(int stat, int base, int iv, int ev, int level, int nature) {   // stats.js calcStatADV
  if (stat == HP) return base == 1 ? base : (int)(std::floor((double)((base * 2 + iv + (int)std::floor(ev / 4.0)) * level) / 100) + level + 10);
  const NatureD& n = dex().na[nature]; double k = n.plus == stat && n.minus == stat ? 1 : n.plus == stat ? 1.1 : n.minus == stat ? 0.9 : 1;
  return (int)std::floor((std::floor((double)((base * 2 + iv + (int)std::floor(ev / 4.0)) * level) / 100) + 5) * k);
}
void finishMon(CMon& p, int curHPopt) {
  for (int s = 0; s < 6; s++) p.rawStats[s] = p.stats[s] = calcStat(s, p.bs[s], p.ivs[s], p.evs[s], p.level, p.nature);
  p.hp_ = curHPopt && curHPopt <= p.rawStats[HP] ? curHPopt : p.rawStats[HP]; p.hpSrc = -1;   // (an untracked value: the callers that copy a tracked HP set it after)
}
static const int BOOST_T[13][2] = {{2, 8}, {2, 7}, {2, 6}, {2, 5}, {2, 4}, {2, 3}, {2, 2}, {3, 2}, {4, 2}, {5, 2}, {6, 2}, {7, 2}, {8, 2}};
int getModifiedStat(Calc& cx, int stat, int mod) {
  if (mod < -6 || mod > 6) { BAILV(cx, "boost out of range"); return stat; }
  double s = OF16((double)stat * BOOST_T[6 + mod][0]); return (int)std::floor(s / BOOST_T[6 + mod][1]);
}
int chainMods(const int* mods, int n, int lo, int hi) {   // JS: (M * mod + 2047) >> 12 on int32 (ToInt32 wraps)
  int M = 4096; for (int i = 0; i < n; i++) if (mods[i] != 4096) M = ((int32_t)(uint32_t)(uint64_t)((int64_t)M * mods[i] + 2047)) >> 12; return M < lo ? lo : M > hi ? hi : M; }
bool isGrounded(const CMon& p, const CField& f) { return f.isGravity || hasIt(p, {IT("Iron Ball")}) || (!p.hasType(TY("Flying")) && !hasAb(p, {AB("Levitate")}) && !hasIt(p, {IT("Air Balloon")})); }
static int getMostProficientStat(Calc& cx, const CMon& p) {
  int best = ATK; for (int s : {DEF, SPA, SPD, SPE}) if (getModifiedStat(cx, p.rawStats[s], p.boosts[s]) > getModifiedStat(cx, p.rawStats[best], p.boosts[best])) best = s; return best;
}
static bool evItem(int it) { return anyOf(it, {IT("Macho Brace"), IT("Power Anklet"), IT("Power Band"), IT("Power Belt"), IT("Power Bracer"), IT("Power Lens"), IT("Power Weight")}); }
int getFinalSpeed(Calc& cx, const CMon& p, const CField& f, const CSide& side) {
  int w = f.weather, t = f.terrain; int speed = getModifiedStat(cx, p.rawStats[SPE], p.boosts[SPE]); int mods[4], n = 0;
  if (side.isTailwind) mods[n++] = 8192;
  const bool sun = w == W_SUN || w == W_HARSHSUN, rain = w == W_RAIN || w == W_HEAVYRAIN;   // weather.includes('Sun') / ('Rain')
  if ((hasAb(p, {AB("Unburden")}) && p.abilityOn) || (hasAb(p, {AB("Chlorophyll")}) && sun) || (hasAb(p, {AB("Sand Rush")}) && w == W_SAND) ||
      (hasAb(p, {AB("Swift Swim")}) && rain) || (hasAb(p, {AB("Slush Rush")}) && (w == W_HAIL || w == W_SNOW)) || (hasAb(p, {AB("Surge Surfer")}) && t == TR_ELECTRIC)) mods[n++] = 8192;
  else if (hasAb(p, {AB("Quick Feet")}) && p.status) mods[n++] = 6144;
  else if (hasAb(p, {AB("Slow Start")}) && p.abilityOn) mods[n++] = 2048;
  else if ((hasAb(p, {AB("Protosynthesis")}) && (sun || hasIt(p, {IT("Booster Energy")}))) || (hasAb(p, {AB("Quark Drive")}) && (t == TR_ELECTRIC || hasIt(p, {IT("Booster Energy")})))) {
    if (getMostProficientStat(cx, p) == SPE) mods[n++] = 6144; }
  if (hasIt(p, {IT("Choice Scarf")})) mods[n++] = 6144;
  else if (hasIt(p, {IT("Iron Ball")}) || evItem(p.item)) mods[n++] = 2048;
  else if (hasIt(p, {IT("Quick Powder")}) && named(p, {SP("Ditto")})) mods[n++] = 8192;
  double s = OF32(pokeRound(((double)speed * chainMods(mods, n, 410, 131172)) / 4096));
  if (hasSt(p, {ST_PAR}) && !hasAb(p, {AB("Quick Feet")})) s = std::floor(OF32(s * 25) / 100);
  s = std::min(10000.0, s); return (int)std::max(0.0, s);
}
static double getMoveEffectiveness(const CMove& m, int type, bool ghostRevealed, bool gravity, bool ringTarget) {
  if ((ringTarget || ghostRevealed) && type == TY("Ghost") && mType(m, {TY("Normal"), TY("Fighting")})) return 1;
  if ((ringTarget || gravity) && type == TY("Flying") && mType(m, {TY("Ground")})) return 1;
  if (mNamed(m, {MV("Freeze-Dry")}) && type == TY("Water")) return 2;
  if (mNamed(m, {MV("Flying Press")})) return typeEff(TY("Fighting"), type) * typeEff(TY("Flying"), type);
  return typeEff(m.type, type);
}
static int countBoosts(const int* b) { int sum = 0; for (int s : {ATK, DEF, SPA, SPD, SPE}) if (b[s] > 0) sum += b[s]; return sum; }
static double getWeightFactor(const CMon& p) { return hasAb(p, {AB("Heavy Metal")}) ? 2 : (hasAb(p, {AB("Light Metal")}) || hasIt(p, {IT("Float Stone")})) ? 0.5 : 1; }
static double getBaseDamage(int level, int bp, int attack, int defense) {
  return std::floor(OF32(std::floor(OF32(OF32(std::floor((2.0 * level) / 5 + 2) * bp) * attack) / defense) / 50 + 2));
}
static double getFinalDamage(double base, int i, double eff, bool burned, int stabMod, int finalMod) {
  double d = std::floor(OF32(base * (85 + i)) / 100);
  if (stabMod != 4096) d = OF32(d * stabMod) / 4096;
  d = pokeRound(OF32(pokeRound(d) * std::round(eff * 4096)) / 4096);   // JS Math.round = round half up; eff * 4096 > 0 here, where std::round agrees
  if (burned) d = std::floor(d / 2);
  return OF32(pokeRound(std::max(1.0, OF32(d * finalMod) / 4096)));
}
static bool shellSideArmPhysical(const CMon& s, const CMon& t) { return (double)s.stats[ATK] / t.stats[DEF] > (double)s.stats[SPA] / t.stats[SPD]; }

// ---- util.js checks (mutating the calc's own clones, as the JS does)
static void checkAirLock(const CMon& p, CField& f) { if (hasAb(p, {AB("Air Lock"), AB("Cloud Nine")})) f.weather = 0; }
static void checkForecast(CMon& p, int weather) {
  if (!(hasAb(p, {AB("Forecast")}) && named(p, {SP("Castform")}))) return;
  int t = (weather == W_SUN || weather == W_HARSHSUN) ? TY("Fire") : (weather == W_RAIN || weather == W_HEAVYRAIN) ? TY("Water") : (weather == W_HAIL || weather == W_SNOW) ? TY("Ice") : TY("Normal");
  p.types[0] = t; p.ntypes = 1;
}
static void checkItem(CMon& p, bool magicRoom) { if ((hasAb(p, {AB("Klutz")}) && !evItem(p.item)) || magicRoom) { p.rnbRawItem = p.item; p.item = 0; } }
static void checkWonderRoom(CMon& p, bool on) { if (on) { int d = p.rawStats[DEF]; p.rawStats[DEF] = p.rawStats[SPD]; p.rawStats[SPD] = d; } }
// tool/lib/data.js wraps the calc's checkIntimidate (BUG-308): a White Herb holder keeps its Attack stage (Competitive / Defiant effects stay)
static void checkIntimidate0(const CMon& src, CMon& t);
static void checkIntimidate(const CMon& src, CMon& t) { const int before = t.boosts[ATK]; checkIntimidate0(src, t); if (t.item == IT("White Herb") && t.item > 0 && t.boosts[ATK] < before) t.boosts[ATK] = before; }
static void checkIntimidate0(const CMon& src, CMon& t) {
  bool blocked = hasAb(t, {AB("Clear Body"), AB("White Smoke"), AB("Hyper Cutter"), AB("Full Metal Body")}) || hasAb(t, {AB("Inner Focus"), AB("Own Tempo"), AB("Oblivious"), AB("Scrappy")}) ||
    hasIt(t, {IT("Clear Amulet")});
  if (hasAb(src, {AB("Intimidate")}) && src.abilityOn && !blocked) {
    if (hasAb(t, {AB("Contrary"), AB("Defiant"), AB("Guard Dog")})) t.boosts[ATK] = std::min(6, t.boosts[ATK] + 1);
    else if (hasAb(t, {AB("Simple")})) t.boosts[ATK] = std::max(-6, t.boosts[ATK] - 2);
    else t.boosts[ATK] = std::max(-6, t.boosts[ATK] - 1);
    if (hasAb(t, {AB("Competitive")})) t.boosts[SPA] = std::min(6, t.boosts[SPA] + 2);
  }
}
static void checkDownload(CMon& src, const CMon& t, bool wonderRoom) {
  if (!hasAb(src, {AB("Download")})) return; int def = t.stats[DEF], spd = t.stats[SPD]; if (wonderRoom) std::swap(def, spd);
  if (spd <= def) src.boosts[SPA] = std::min(6, src.boosts[SPA] + 1); else src.boosts[ATK] = std::min(6, src.boosts[ATK] + 1);
}
static void checkIntrepidSword(CMon& p) { if (hasAb(p, {AB("Intrepid Sword")})) p.boosts[ATK] = std::min(6, p.boosts[ATK] + 1); }
static void checkDauntlessShield(CMon& p) { if (hasAb(p, {AB("Dauntless Shield")})) p.boosts[DEF] = std::min(6, p.boosts[DEF] + 1); }
static void checkInfiltrator(const CMon& p, CSide& s) { if (hasAb(p, {AB("Infiltrator")})) { s.isReflect = false; s.isLightScreen = false; s.isAuroraVeil = false; } }
static void checkSeedBoost(CMon& p, const CField& f) {
  if (!p.item || !f.terrain) return; const ItemD& it = dex().it[p.item];
  if (it.name.find("Seed") == std::string::npos || !it.seedTerrain || it.seedTerrain != f.terrain) return;
  bool def = it.seedTerrain == TR_GRASSY || it.seedTerrain == TR_ELECTRIC; int s = def ? DEF : SPD;
  p.boosts[s] = hasAb(p, {AB("Contrary")}) ? std::max(-6, p.boosts[s] - 1) : std::min(6, p.boosts[s] + 1);
  p.item = 0;
}
static void computeFinalStats(Calc& cx, CMon& a, CMon& d, const CField& f, std::initializer_list<int> stats) {
  CMon* ms[2] = {&a, &d}; const CSide* ss[2] = {&f.att, &f.def};
  for (int k = 0; k < 2; k++) for (int s : stats) { CMon& p = *ms[k]; if (s == SPE) p.stats[SPE] = getFinalSpeed(cx, p, f, *ss[k]); else p.stats[s] = getModifiedStat(cx, p.rawStats[s], p.boosts[s]); }
}

// ---- base power
static int basePowerMods(Calc& cx, const CMon& att, const CMon& def, CMove& move, const CField& f, double basePower, bool ateChange, bool turnFirst, int* mods) {
  int n = 0;
  bool resisted = !(def.item || def.rnbRawItem) || (named(def, {SP("Dialga-Origin")}) && hasIt(def, {IT("Adamant Crystal")})) || (named(def, {SP("Palkia-Origin")}) && hasIt(def, {IT("Lustrous Globe")})) ||
    (nameHas(def, "Giratina-Origin") && def.item && dex().it[def.item].isGriseous) || (nameHas(def, "Arceus") && def.item && dex().it[def.item].isPlate) ||
    (nameHas(def, "Genesect") && def.item && dex().it[def.item].isDrive) || (named(def, {SP("Groudon"), SP("Groudon-Primal")}) && hasIt(def, {IT("Red Orb")})) ||
    (named(def, {SP("Kyogre"), SP("Kyogre-Primal")}) && hasIt(def, {IT("Blue Orb")})) || (nameHas(def, "Silvally") && def.item && dex().it[def.item].isMemory) ||
    (def.item && dex().it[def.item].isZ) || (named(def, {SP("Zacian")}) && hasIt(def, {IT("Rusted Sword")})) ||
    ((named(def, {SP("Zamazenta")}) && hasIt(def, {IT("Rusted Shield")})) || (named(def, {SP("Venomicon-Epilogue")}) && hasIt(def, {IT("Vile Vial")})));
  int held = def.item ? def.item : def.rnbRawItem;
  if (!resisted && held) { const ItemD& it = dex().it[held]; resisted = it.mega > 0 && def.name > 0 && spName(def.name).find(spName(it.mega)) != std::string::npos; }
  if ((mNamed(move, {MV("Facade")}) && hasSt(att, {ST_BRN, ST_PAR, ST_PSN, ST_TOX})) || (mNamed(move, {MV("Brine")}) && hpLE(def, def.maxHP() / 2.0)) ||
      (mNamed(move, {MV("Venoshock")}) && hasSt(def, {ST_PSN, ST_TOX})) || (mNamed(move, {MV("Lash Out")}) && countBoosts(att.boosts) < 0)) mods[n++] = 8192;
  else if (mNamed(move, {MV("Expanding Force")}) && isGrounded(att, f) && hasT(f, {TR_PSYCHIC})) { move.target = targetByName("allAdjacentFoes"); mods[n++] = 6144; }
  else if ((mNamed(move, {MV("Knock Off")}) && !resisted) || (mNamed(move, {MV("Misty Explosion")}) && isGrounded(att, f) && hasT(f, {TR_MISTY})) || (mNamed(move, {MV("Grav Apple")}) && f.isGravity)) mods[n++] = 6144;
  else if (mNamed(move, {MV("Solar Beam"), MV("Solar Blade")}) && hasW(f, {W_RAIN, W_HEAVYRAIN, W_SAND, W_HAIL, W_SNOW})) mods[n++] = 2048;
  else if (mNamed(move, {MV("Collision Course"), MV("Electro Drift")})) {
    bool gr = hasAb(att, {AB("Scrappy")}) || f.def.isForesight, ring = hasIt(def, {IT("Ring Target")}) && !hasAb(def, {AB("Klutz")});
    double e1 = getMoveEffectiveness(move, def.types[0], gr, f.isGravity, ring), e2 = def.ntypes > 1 && def.types[1] ? getMoveEffectiveness(move, def.types[0], gr, f.isGravity, ring) : 1;   // (the calc reads types[0] twice)
    if (e1 * e2 >= 2) mods[n++] = 5461;
  }
  if (f.att.isHelpingHand) mods[n++] = 6144;
  if (isGrounded(att, f) && ((hasT(f, {TR_ELECTRIC}) && mType(move, {TY("Electric")})) || (hasT(f, {TR_GRASSY}) && mType(move, {TY("Grass")})) || (hasT(f, {TR_PSYCHIC}) && mType(move, {TY("Psychic")})))) mods[n++] = 6144;
  const bool eqLike = mNamed(move, {MV("Bulldoze"), MV("Earthquake"), MV("Magnitude")});
  if (isGrounded(def, f) || (hasT(f, {TR_GRASSY}) && eqLike)) { if ((hasT(f, {TR_MISTY}) && mType(move, {TY("Dragon")}) && isGrounded(def, f)) || (hasT(f, {TR_GRASSY}) && eqLike)) mods[n++] = 2048; }
  if ((hasAb(att, {AB("Technician")}) && basePower <= 60) || (hasAb(att, {AB("Flare Boost")}) && hasSt(att, {ST_BRN}) && move.cat == CAT_SPEC) ||
      (hasAb(att, {AB("Toxic Boost")}) && hasSt(att, {ST_PSN, ST_TOX}) && move.cat == CAT_PHYS) || (hasAb(att, {AB("Mega Launcher")}) && (move.flags & F_PULSE)) ||
      (hasAb(att, {AB("Strong Jaw")}) && (move.flags & F_BITE)) || (hasAb(att, {AB("Steely Spirit")}) && mType(move, {TY("Steel")})) || (hasAb(att, {AB("Sharpness")}) && (move.flags & F_SLICING))) mods[n++] = 6144;
  if (f.att.isSteelySpirit && mType(move, {TY("Steel")})) mods[n++] = 6144;
  int aura = move.type == TY("Fairy") ? AB("Fairy Aura") : move.type == TY("Dark") ? AB("Dark Aura") : -1;   // `${move.type} Aura`
  bool attAura = aura > 0 && att.ability == aura, defAura = aura > 0 && def.ability == aura;
  bool userBreak = hasAb(att, {AB("Aura Break")}) || hasAb(def, {AB("Aura Break")});
  bool auraActive = attAura || defAura || (f.isFairyAura && move.type == TY("Fairy")) || (f.isDarkAura && move.type == TY("Dark")), auraBreak = f.isAuraBreak || userBreak;
  if (auraActive) mods[n++] = auraBreak ? 3072 : 5447;
  if ((hasAb(att, {AB("Sheer Force")}) && (move.secondaries || mNamed(move, {MV("Jet Punch"), MV("Order Up")})) && !move.isMax) ||
      (hasAb(att, {AB("Sand Force")}) && hasW(f, {W_SAND}) && mType(move, {TY("Rock"), TY("Ground"), TY("Steel")})) ||
      (hasAb(att, {AB("Analytic")}) && !mNamed(move, {MV("Future Sight"), MV("Doom Desire")}) && (move.rnbAnalyticLast >= 0 ? move.rnbAnalyticLast == 1 : (!turnFirst || f.def.isSwitching == 1))) ||
      (hasAb(att, {AB("Tough Claws")}) && (move.flags & F_CONTACT) && !hasIt(att, {IT("Protective Pads")})) || (hasAb(att, {AB("Punk Rock")}) && (move.flags & F_SOUND))) mods[n++] = 5324;
  if (f.att.isBattery && move.cat == CAT_SPEC) mods[n++] = 5324;
  if (f.att.isPowerSpot) mods[n++] = 5324;
  if (hasAb(att, {AB("Rivalry")}) && att.gender != 'N' && def.gender != 'N') mods[n++] = att.gender == def.gender ? 5120 : 3072;
  if (!move.isMax && ateChange) mods[n++] = 4915;
  if ((hasAb(att, {AB("Reckless")}) && (move.recoil || move.hasCrashDamage)) || (hasAb(att, {AB("Iron Fist")}) && (move.flags & F_PUNCH))) mods[n++] = 4915;
  if (hasIt(att, {IT("Punching Glove")}) && (move.flags & F_PUNCH)) mods[n++] = 4506;
  if (hasAb(att, {AB("Water Bubble")}) && mType(move, {TY("Water")})) mods[n++] = 8192;
  if ((hasAb(att, {AB("Steelworker")}) && mType(move, {TY("Steel")})) || (hasAb(att, {AB("Dragon's Maw")}) && mType(move, {TY("Dragon")})) ||
      (hasAb(att, {AB("Transistor")}) && mType(move, {TY("Electric")})) || (hasAb(att, {AB("Gorilla Tactics")}) && move.cat == CAT_PHYS && !att.isDynamaxed)) mods[n++] = 6144;
  if (hasAb(def, {AB("Fluffy")}) && (move.flags & F_CONTACT) && !hasAb(att, {AB("Long Reach")}) && !hasIt(att, {IT("Protective Pads")})) mods[n++] = 2048;
  if (hasAb(def, {AB("Fluffy")}) && mType(move, {TY("Fire")})) mods[n++] = 8192;
  if (hasIt(att, {IT("Soul Dew")}) && move.cat == CAT_SPEC && named(att, {SP("Latios"), SP("Latias")})) mods[n++] = 6144;
  if (hasAb(def, {AB("Heatproof"), AB("Water Bubble")}) && mType(move, {TY("Fire")})) mods[n++] = 2048;
  else if (hasAb(def, {AB("Dry Skin")}) && mType(move, {TY("Fire")})) mods[n++] = 5120;
  if (hasAb(att, {AB("Supreme Overlord")}) && att.alliesFainted > 0) { static const int PM[6] = {4096, 4506, 4915, 5325, 5734, 6144}; mods[n++] = PM[std::min(5, att.alliesFainted)]; }
  const int gem = move.type > 0 && move.type < 32 ? dex().gemOf[move.type] : 0;
  if (gem > 0 && att.item == gem) mods[n++] = 6144;
  else if ((hasIt(att, {IT("Adamant Crystal")}) && named(att, {SP("Dialga-Origin")})) || ((hasIt(att, {IT("Adamant Orb")}) && named(att, {SP("Dialga")})) && mType(move, {TY("Steel"), TY("Dragon")})) ||
      ((hasIt(att, {IT("Lustrous Orb")}) && named(att, {SP("Palkia")})) || ((hasIt(att, {IT("Lustrous Globe")}) && named(att, {SP("Palkia-Origin")})) && mType(move, {TY("Water"), TY("Dragon")}))) ||
      ((hasIt(att, {IT("Griseous Orb")}) || hasIt(att, {IT("Griseous Core")})) && (named(att, {SP("Giratina-Origin")}) || named(att, {SP("Giratina")})) && mType(move, {TY("Ghost"), TY("Dragon")})) ||
      (hasIt(att, {IT("Vile Vial")}) && named(att, {SP("Venomicon-Epilogue")}) && mType(move, {TY("Poison"), TY("Flying")})) ||
      (att.item && dex().it[att.item].boostType && move.type == dex().it[att.item].boostType)) mods[n++] = 4915;
  else if ((hasIt(att, {IT("Muscle Band")}) && move.cat == CAT_PHYS) || (hasIt(att, {IT("Wise Glasses")}) && move.cat == CAT_SPEC)) mods[n++] = 4505;
  (void)cx; (void)turnFirst;
  return n;
}
static int basePowerOf(Calc& cx, const CMon& att, const CMon& def, CMove& move, const CField& f, bool ateChange) {
  const bool turnFirst = att.stats[SPE] > def.stats[SPE];   // turnOrder === 'first'
  double bp; const int nm = move.name;
  if (nm == MV("Payback")) bp = move.bp * (!turnFirst ? 2 : 1);
  else if (nm == MV("Bolt Beak") || nm == MV("Fishious Rend")) bp = move.bp * (turnFirst ? 2 : 1);
  else if (nm == MV("Pursuit")) bp = move.bp * (f.def.isSwitching == 1 ? 2 : 1);
  else if (nm == MV("Electro Ball")) { double r = std::floor((double)att.stats[SPE] / def.stats[SPE]); bp = r >= 4 ? 150 : r >= 3 ? 120 : r >= 2 ? 80 : r >= 1 ? 60 : 40; if (def.stats[SPE] == 0) bp = 40; }
  else if (nm == MV("Gyro Ball")) { bp = (int)std::min(150.0, std::floor((25.0 * def.stats[SPE]) / att.stats[SPE]) + 1); if (att.stats[SPE] == 0) bp = 1; }
  else if (nm == MV("Punishment")) bp = std::min(200, 60 + 20 * countBoosts(def.boosts));
  else if (nm == MV("Low Kick") || nm == MV("Grass Knot")) { double w = def.weightkg * getWeightFactor(def); bp = w >= 200 ? 120 : w >= 100 ? 100 : w >= 50 ? 80 : w >= 25 ? 60 : w >= 10 ? 40 : 20; }
  else if (nm == MV("Hex") || nm == MV("Infernal Parade")) bp = move.bp * (def.status || hasAb(def, {AB("Comatose")}) ? 2 : 1);
  else if (nm == MV("Barb Barrage")) bp = move.bp * (hasSt(def, {ST_PSN, ST_TOX}) ? 2 : 1);
  else if (nm == MV("Heavy Slam") || nm == MV("Heat Crash")) { double wr = (att.weightkg * getWeightFactor(att)) / (def.weightkg * getWeightFactor(def)); bp = wr >= 5 ? 120 : wr >= 4 ? 100 : wr >= 3 ? 80 : wr >= 2 ? 60 : 40; }
  else if (nm == MV("Stored Power") || nm == MV("Power Trip")) bp = 20 + 20 * countBoosts(att.boosts);
  else if (nm == MV("Acrobatics")) { const int gem = move.type > 0 && move.type < 32 ? dex().gemOf[move.type] : 0; bp = move.bp * ((gem > 0 && att.item == gem) || (!att.item && !att.rnbRawItem) ? 2 : 1); }
  else if (nm == MV("Assurance")) bp = move.bp;   // (defender 'Parental Bond (Child)': never in a calc the port runs)
  else if (nm == MV("Wake-Up Slap")) bp = move.bp * (hasSt(def, {ST_SLP}) || hasAb(def, {AB("Comatose")}) ? 2 : 1);
  else if (nm == MV("Smelling Salts")) bp = move.bp * (hasSt(def, {ST_PAR}) ? 2 : 1);
  else if (nm == MV("Weather Ball")) { bp = move.bp * (f.weather && f.weather != W_STRONGWINDS ? 2 : 1); if (hasW(f, {W_SUN, W_HARSHSUN, W_RAIN, W_HEAVYRAIN}) && hasIt(att, {IT("Utility Umbrella")})) bp = move.bp; }
  else if (nm == MV("Terrain Pulse")) bp = move.bp * (isGrounded(att, f) && f.terrain ? 2 : 1);
  else if (nm == MV("Rising Voltage")) bp = move.bp * (isGrounded(def, f) && hasT(f, {TR_ELECTRIC}) ? 2 : 1);
  else if (nm == MV("Fling")) bp = att.item ? dex().it[att.item].fling : 0;
  else if (nm == MV("Dragon Energy") || nm == MV("Eruption") || nm == MV("Water Spout")) { const int mx = att.maxHP(); bp = hpMono(att, [mx](int h) { return (int)std::max(1.0, std::floor((150.0 * h) / mx)); }); }
  else if (nm == MV("Flail") || nm == MV("Reversal")) { const int mx = att.maxHP(); bp = hpMono(att, [mx](int h) { const int p = (int)std::floor((48.0 * h) / mx); return p <= 1 ? 200 : p <= 4 ? 150 : p <= 9 ? 100 : p <= 16 ? 80 : p <= 32 ? 40 : 20; }); }
  else if (nm == MV("Natural Gift")) { if (att.item && dex().it[att.item].name.find("Berry") != std::string::npos) { const ItemD& it = dex().it[att.item]; bp = it.hasGift ? it.giftP : 1; } else bp = move.bp; }
  else if (nm == MV("Nature Power")) { move.cat = CAT_SPEC; move.secondaries = true; bp = f.terrain == TR_ELECTRIC ? 90 : f.terrain == TR_GRASSY ? 90 : f.terrain == TR_MISTY ? 95 : f.terrain == TR_PSYCHIC ? 90 : 80; }
  else if (nm == MV("Water Shuriken")) bp = named(att, {SP("Greninja-Ash")}) && hasAb(att, {AB("Battle Bond")}) ? 20 : 15;
  else if (nm == MV("Triple Axel")) bp = move.hits == 2 ? 30 : move.hits == 3 ? 40 : 20;
  else if (nm == MV("Triple Kick")) bp = move.hits == 2 ? 15 : move.hits == 3 ? 30 : 10;
  else if (nm == MV("Crush Grip") || nm == MV("Wring Out")) { const int mx = def.maxHP(); bp = hpMono(def, [mx](int h) { const int b = (int)std::floor((120.0 * h) / mx); return b ? b : 1; }); }
  else bp = move.bp;
  if (bp == 0) return 0;
  int mods[40]; int n = basePowerMods(cx, att, def, move, f, bp, ateChange, turnFirst, mods);
  return (int)OF16(std::max(1.0, pokeRound((bp * chainMods(mods, n, 41, 2097152)) / 4096)));
}
// ---- attack / defense / final modifiers
static int attackMods(Calc& cx, const CMon& att, const CMon& def, const CMove& move, const CField& f, int* mods) {
  int n = 0; const bool sun = hasW(f, {W_SUN, W_HARSHSUN});
  if ((hasAb(att, {AB("Slow Start")}) && att.abilityOn && (move.cat == CAT_PHYS || (move.cat == CAT_SPEC && move.isZ))) || (hasAb(att, {AB("Defeatist")}) && hpLE(att, att.maxHP() / 2.0))) mods[n++] = 2048;
  else if ((hasAb(att, {AB("Solar Power")}) && sun && move.cat == CAT_SPEC) || (named(att, {SP("Cherrim")}) && hasAb(att, {AB("Flower Gift")}) && sun && move.cat == CAT_PHYS)) mods[n++] = 6144;
  else if (f.att.isFlowerGift && sun && move.cat == CAT_PHYS) mods[n++] = 6144;
  else if ((hasAb(att, {AB("Guts")}) && att.status && move.cat == CAT_PHYS) ||
      (((hasAb(att, {AB("Overgrow")}) && mType(move, {TY("Grass")})) || (hasAb(att, {AB("Blaze")}) && mType(move, {TY("Fire")})) ||
        (hasAb(att, {AB("Torrent")}) && mType(move, {TY("Water")})) || (hasAb(att, {AB("Swarm")}) && mType(move, {TY("Bug")}))) && hpLE(att, att.maxHP() / 3.0)) ||   // (the HP test last: the same boolean, read only when it matters)
      (att.abilityOn && hasAb(att, {AB("Plus"), AB("Minus")}))) mods[n++] = 6144;
  else if (hasAb(att, {AB("Flash Fire")}) && att.abilityOn && mType(move, {TY("Fire")})) mods[n++] = 6144;
  else if (hasAb(att, {AB("Rocky Payload")}) && mType(move, {TY("Rock")})) mods[n++] = 6144;
  else if (hasAb(att, {AB("Stakeout")}) && att.abilityOn) mods[n++] = 8192;
  else if (hasAb(att, {AB("Huge Power"), AB("Pure Power")}) && move.cat == CAT_PHYS) mods[n++] = 8192;
  if (hasAb(att, {AB("Hustle")}) && move.cat == CAT_PHYS) mods[n++] = 6144;
  if ((hasAb(def, {AB("Thick Fat")}) && mType(move, {TY("Fire"), TY("Ice")})) || (hasAb(def, {AB("Ice Scales")}) && move.cat == CAT_SPEC) || (hasAb(def, {AB("Purifying Salt")}) && mType(move, {TY("Ghost")}))) mods[n++] = 2048;
  if (((hasAb(def, {AB("Tablets of Ruin")}) || f.isTabletsOfRuin) && move.cat == CAT_PHYS) || ((hasAb(def, {AB("Vessel of Ruin")}) || f.isVesselOfRuin) && move.cat == CAT_SPEC)) mods[n++] = 3072;
  if ((hasAb(att, {AB("Protosynthesis")}) && (hasW(f, {W_SUN}) || hasIt(att, {IT("Booster Energy")}))) || (hasAb(att, {AB("Quark Drive")}) && (hasT(f, {TR_ELECTRIC}) || hasIt(att, {IT("Booster Energy")})))) {
    if ((move.cat == CAT_PHYS && getMostProficientStat(cx, att) == ATK) || (move.cat == CAT_SPEC && getMostProficientStat(cx, att) == SPA)) mods[n++] = 5325; }
  if ((hasAb(att, {AB("Hadron Engine")}) && move.cat == CAT_SPEC && hasT(f, {TR_ELECTRIC}) && isGrounded(att, f)) ||
      (hasAb(att, {AB("Orichalcum Pulse")}) && move.cat == CAT_PHYS && sun && !hasIt(att, {IT("Utility Umbrella")}))) mods[n++] = 5461;
  if ((hasIt(att, {IT("Thick Club")}) && named(att, {SP("Cubone"), SP("Marowak"), SP("Marowak-Alola"), SP("Marowak-Alola-Totem")}) && move.cat == CAT_PHYS) ||
      (hasIt(att, {IT("Deep Sea Tooth")}) && named(att, {SP("Clamperl")}) && move.cat == CAT_SPEC) || (hasIt(att, {IT("Light Ball")}) && nameHas(att, "Pikachu") && !move.isZ)) mods[n++] = 8192;
  else if (!move.isZ && !move.isMax && ((hasIt(att, {IT("Choice Band")}) && move.cat == CAT_PHYS) || (hasIt(att, {IT("Choice Specs")}) && move.cat == CAT_SPEC))) mods[n++] = 6144;
  return n;
}
static int attackStatOf(const CMon& att, const CMon& def, const CMove& move) {
  return mNamed(move, {MV("Shell Side Arm")}) && shellSideArmPhysical(att, def) ? ATK : mNamed(move, {MV("Body Press")}) ? DEF : move.cat == CAT_SPEC ? SPA : ATK;
}
static int attackOf(Calc& cx, const CMon& att, const CMon& def, CMove& move, const CField& f, bool crit) {
  const CMon& src = mNamed(move, {MV("Foul Play")}) ? def : att;
  if (mNamed(move, {MV("Photon Geyser"), MV("Light That Burns The Sky")})) move.cat = src.stats[ATK] > src.stats[SPA] ? CAT_PHYS : CAT_SPEC;
  const int st = attackStatOf(att, def, move); int a;
  if (src.boosts[st] == 0 || (crit && src.boosts[st] < 0)) a = src.rawStats[st];
  else if (hasAb(def, {AB("Unaware")})) a = src.rawStats[st];
  else a = src.stats[st];
  int mods[24]; int n = attackMods(cx, att, def, move, f, mods);
  return (int)OF16(std::max(1.0, pokeRound(((double)a * chainMods(mods, n, 410, 131072)) / 4096)));
}
static int defenseMods(Calc& cx, const CMon& att, const CMon& def, const CMove& move, const CField& f, bool physical, int* mods) {
  int n = 0; const bool sun = hasW(f, {W_SUN, W_HARSHSUN});
  if (hasAb(def, {AB("Marvel Scale")}) && def.status && physical) mods[n++] = 6144;
  else if (named(def, {SP("Cherrim")}) && hasAb(def, {AB("Flower Gift")}) && sun && !physical) mods[n++] = 6144;
  else if (f.def.isFlowerGift && sun && !physical) mods[n++] = 6144;
  else if (hasAb(def, {AB("Grass Pelt")}) && hasT(f, {TR_GRASSY}) && physical) mods[n++] = 6144;
  else if (hasAb(def, {AB("Fur Coat")}) && physical) mods[n++] = 8192;
  if (((hasAb(att, {AB("Sword of Ruin")}) || f.isSwordOfRuin) && physical) || ((hasAb(att, {AB("Beads of Ruin")}) || f.isBeadsOfRuin) && !physical)) mods[n++] = 3072;
  if (hasAb(def, {AB("Punk Rock")}) && (move.flags & F_SOUND)) mods[n++] = 8192;
  if ((hasAb(def, {AB("Protosynthesis")}) && (hasW(f, {W_SUN}) || hasIt(att, {IT("Booster Energy")}))) || (hasAb(def, {AB("Quark Drive")}) && (hasT(f, {TR_ELECTRIC}) || hasIt(att, {IT("Booster Energy")})))) {
    if ((physical && getMostProficientStat(cx, def) == DEF) || (!physical && getMostProficientStat(cx, def) == SPD)) mods[n++] = 5324; }
  if ((hasIt(def, {IT("Eviolite")}) && def.name > 0 && dex().sp[def.name].nfe) || (!physical && hasIt(def, {IT("Assault Vest")})) || (hasIt(def, {IT("Soul Dew")}) && !physical && named(def, {SP("Latios"), SP("Latias")}))) mods[n++] = 6144;
  else if ((hasIt(def, {IT("Metal Powder")}) && named(def, {SP("Ditto")}) && physical) || (hasIt(def, {IT("Deep Sea Scale")}) && named(def, {SP("Clamperl")}) && !physical)) mods[n++] = 8192;
  return n;
}
static int defenseOf(Calc& cx, const CMon& att, const CMon& def, const CMove& move, const CField& f, bool crit) {
  const bool physical = move.ovDefStatDef || move.cat == CAT_PHYS || (mNamed(move, {MV("Shell Side Arm")}) && shellSideArmPhysical(att, def));
  const int st = physical ? DEF : SPD; int raw = def.rawStats[st];
  if (move.rnbHalveDef || (!move.rnbAIView && mNamed(move, {MV("Explosion"), MV("Self-Destruct"), MV("Misty Explosion")}))) raw = raw >> 1;
  double d;
  if (def.boosts[st] == 0 || (crit && def.boosts[st] > 0) || move.ignoreDefensive) d = raw;
  else if (hasAb(att, {AB("Unaware")})) d = raw;
  else d = getModifiedStat(cx, raw, def.boosts[st]);
  const bool sandRock = hasW(f, {W_SAND}) && def.hasType(TY("Rock")) && !physical;
  if (hasW(f, {W_SNOW}) && def.hasType(TY("Ice")) && physical) d = pokeRound((d * 3) / 2);
  int mods[24]; int n = defenseMods(cx, att, def, move, f, physical, mods);
  if (sandRock) mods[n++] = 6144;
  return (int)OF16(std::max(1.0, pokeRound((d * chainMods(mods, n, 410, 131072)) / 4096)));
}
static int finalMods(const CMon& att, const CMon& def, const CMove& move, const CField& f, bool crit, double eff, int* mods) {
  int n = 0; const int screen = f.doubles ? 2703 : 2048;
  if (f.def.isReflect && move.cat == CAT_PHYS && !crit && !f.def.isAuroraVeil) mods[n++] = screen;
  else if (f.def.isLightScreen && move.cat == CAT_SPEC && !crit && !f.def.isAuroraVeil) mods[n++] = screen;
  if (f.def.isAuroraVeil && !crit) mods[n++] = screen;
  if (hasAb(att, {AB("Neuroforce")}) && eff > 1) mods[n++] = 5120;
  else if (hasAb(att, {AB("Sniper")}) && crit) mods[n++] = 6144;
  else if (hasAb(att, {AB("Tinted Lens")}) && eff < 1) mods[n++] = 8192;
  if (hasAb(def, {AB("Multiscale"), AB("Shadow Shield")}) && hpEQ(def, def.maxHP())) mods[n++] = 2048;   // (attacker 'Parental Bond (Child)': never here)
  if (hasAb(def, {AB("Solid Rock"), AB("Filter"), AB("Prism Armor")}) && eff > 1) mods[n++] = 3072;
  if (f.def.isFriendGuard) mods[n++] = 3072;
  if (hasIt(att, {IT("Expert Belt")}) && eff > 1 && !move.isZ) mods[n++] = 4915;
  else if (hasIt(att, {IT("Life Orb")})) mods[n++] = 5324;
  else if (hasIt(att, {IT("Metronome")}) && move.timesUsedWithMetronome >= 1) { int t = (int)std::floor(move.timesUsedWithMetronome); mods[n++] = t <= 4 ? 4096 + t * 819 : 8192; }
  const int rt = def.item ? dex().it[def.item].resistType : 0;
  if (rt && move.type == rt && (eff > 1 || mType(move, {TY("Normal")})) && !hasAb(att, {AB("Unnerve"), AB("As One (Glastrier)"), AB("As One (Spectrier)")}) && !f.att.isUnnerve)
    mods[n++] = hasAb(def, {AB("Ripen")}) ? 1024 : 2048;
  return n;
}

CalcResult calculate(Calc& cx, CMon attacker, CMon defender, CMove move, CField field) {
  CalcResult r; r.kind = 1; r.fixed = 0; r.hits = move.hits;
  if (attacker.isDynamaxed || defender.isDynamaxed || attacker.teraType || defender.teraType || move.isZ || move.isMax) BAIL("dynamax / tera / Z / Max");
  const int rawDefAbility = defender.ability;
  if (hasAb(attacker, {AB("Neutralizing Gas")}) || hasAb(defender, {AB("Neutralizing Gas")}) || move.rnbNG) {
    auto banned = [](int a) { return anyOf(a, {AB("Multitype"), AB("Zen Mode"), AB("Stance Change"), AB("Power Construct"), AB("Schooling"), AB("RKS System"), AB("Shields Down"),
      AB("Comatose"), AB("Disguise"), AB("Gulp Missile"), AB("Ice Face"), AB("As One (Glastrier)"), AB("As One (Spectrier)")}); };
    if (attacker.ability && !banned(attacker.ability)) attacker.ability = 0;
    if (defender.ability && !banned(defender.ability)) defender.ability = 0;
  }
  checkAirLock(attacker, field); checkAirLock(defender, field);
  checkForecast(attacker, field.weather); checkForecast(defender, field.weather);
  checkItem(attacker, field.isMagicRoom); checkItem(defender, field.isMagicRoom);
  checkWonderRoom(attacker, field.isWonderRoom); checkWonderRoom(defender, field.isWonderRoom);
  checkSeedBoost(attacker, field); checkSeedBoost(defender, field);
  checkDauntlessShield(attacker); checkDauntlessShield(defender);
  computeFinalStats(cx, attacker, defender, field, {DEF, SPD, SPE});
  checkIntimidate(attacker, defender); checkIntimidate(defender, attacker);
  checkDownload(attacker, defender, field.isWonderRoom); checkDownload(defender, attacker, field.isWonderRoom);
  checkIntrepidSword(attacker); checkIntrepidSword(defender);
  computeFinalStats(cx, attacker, defender, field, {ATK, SPA});
  checkInfiltrator(attacker, field.def); checkInfiltrator(defender, field.att);
  if (cx.bail) return r;
  r.moveType = move.type; r.moveCat = move.cat;
  if (move.cat == CAT_STATUS && !mNamed(move, {MV("Nature Power")})) return r;
  const bool breaksProtect = move.breaksProtect || move.isZ || attacker.isDynamaxed || (hasAb(attacker, {AB("Unseen Fist")}) && (move.flags & F_CONTACT));
  if (field.def.isProtected && !breaksProtect) return r;
  const bool attIgnores = hasAb(attacker, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")});
  const bool moveIgnores = mNamed(move, {MV("G-Max Drum Solo"), MV("G-Max Fire Ball"), MV("G-Max Hydrosnipe"), MV("Light That Burns the Sky"), MV("Menacing Moonraze Maelstrom"), MV("Moongeist Beam"),
    MV("Photon Geyser"), MV("Searing Sunraze Smash"), MV("Sunsteel Strike")});
  if (attIgnores || moveIgnores) {
    static const std::vector<int> MB = [] { static const char* NM[] = {"Battle Armor", "Clear Body", "Damp", "Dry Skin", "Filter", "Flash Fire", "Flower Gift", "Heatproof", "Hyper Cutter", "Immunity", "Inner Focus",
        "Insomnia", "Keen Eye", "Leaf Guard", "Levitate", "Lightning Rod", "Limber", "Magma Armor", "Marvel Scale", "Motor Drive", "Oblivious", "Own Tempo", "Sand Veil", "Shell Armor",
        "Shield Dust", "Simple", "Snow Cloak", "Solid Rock", "Soundproof", "Sticky Hold", "Storm Drain", "Sturdy", "Suction Cups", "Tangled Feet", "Thick Fat", "Unaware", "Vital Spirit",
        "Volt Absorb", "Water Absorb", "Water Veil", "White Smoke", "Wonder Guard", "Big Pecks", "Contrary", "Friend Guard", "Heavy Metal", "Light Metal", "Magic Bounce", "Multiscale",
        "Sap Sipper", "Telepathy", "Wonder Skin", "Aroma Veil", "Bulletproof", "Flower Veil", "Fur Coat", "Overcoat", "Sweet Veil", "Dazzling", "Disguise", "Fluffy", "Queenly Majesty",
        "Water Bubble", "Mirror Armor", "Punk Rock", "Ice Scales", "Ice Face", "Pastel Veil", nullptr};
      std::vector<int> ids; for (int k = 0; NM[k]; k++) ids.push_back(abByName(NM[k])); return ids; }();   // once, thread-safe (a function-local static), for every worker thread
    bool brk = false; for (const int id : MB) if (id > 0 && defender.ability == id) brk = true;
    if (brk) defender.ability = 0;
    field.def.isFriendGuard = false; field.def.isFlowerGift = false;
  }
  const bool isCritical = !anyOf(rawDefAbility, {AB("Battle Armor"), AB("Shell Armor"), AB("Magma Armor")}) &&
    (move.isCrit || (hasAb(attacker, {AB("Merciless")}) && hasSt(defender, {ST_PSN, ST_TOX}))) && move.timesUsed == 1;
  int type = move.type;
  const int nm = move.name;
  if (nm == MV("Weather Ball")) { const bool umb = hasIt(attacker, {IT("Utility Umbrella")});
    type = hasW(field, {W_SUN, W_HARSHSUN}) && !umb ? TY("Fire") : hasW(field, {W_RAIN, W_HEAVYRAIN}) && !umb ? TY("Water") : hasW(field, {W_SAND}) ? TY("Rock") : hasW(field, {W_HAIL, W_SNOW}) ? TY("Ice") : TY("Normal"); }
  else if (nm == MV("Judgment") && attacker.item && dex().it[attacker.item].isPlate) type = dex().it[attacker.item].boostType ? dex().it[attacker.item].boostType : 0;
  else if (nm == MV("Techno Blast") && attacker.item && dex().it[attacker.item].isDrive) type = dex().it[attacker.item].holdType;
  else if (nm == MV("Multi-Attack") && attacker.item && dex().it[attacker.item].isMemory) type = dex().it[attacker.item].holdType;
  else if (nm == MV("Natural Gift") && attacker.item && dex().it[attacker.item].name.find("Berry") != std::string::npos) { const ItemD& it = dex().it[attacker.item]; type = it.hasGift ? it.giftT : TY("Normal"); }
  else if (nm == MV("Nature Power") || (nm == MV("Terrain Pulse") && isGrounded(attacker, field)))
    type = hasT(field, {TR_ELECTRIC}) ? TY("Electric") : hasT(field, {TR_GRASSY}) ? TY("Grass") : hasT(field, {TR_MISTY}) ? TY("Fairy") : hasT(field, {TR_PSYCHIC}) ? TY("Psychic") : TY("Normal");
  else if (nm == MV("Revelation Dance")) type = attacker.types[0];
  else if (nm == MV("Aura Wheel")) { if (named(attacker, {SP("Morpeko")})) type = TY("Electric"); else if (named(attacker, {SP("Morpeko-Hangry")})) type = TY("Dark"); }
  else if (nm == MV("Raging Bull")) { if (named(attacker, {SP("Tauros-Paldea")})) type = TY("Fighting"); else if (named(attacker, {SP("Tauros-Paldea-Fire")})) type = TY("Fire"); else if (named(attacker, {SP("Tauros-Paldea-Water")})) type = TY("Water"); }
  bool ateChange = false;
  const bool noTypeChange = nm == MV("Nature Power");   // (Tera Blast with a tera type: refused above)
  const bool rnbHP = nm > 0 && dex().mv[nm].name.rfind("Hidden Power", 0) == 0;
  const bool ateExempt = rnbHP || mNamed(move, {MV("Weather Ball"), MV("Judgment"), MV("Techno Blast"), MV("Multi-Attack"), MV("Natural Gift")});
  const bool normalizeExempt = rnbHP || mNamed(move, {MV("Weather Ball")});
  if (!move.isZ && !noTypeChange) {
    const bool normal = mType(move, {TY("Normal")}) && !ateExempt;
    if (hasAb(attacker, {AB("Aerilate")}) && normal) { type = TY("Flying"); ateChange = true; }
    else if (hasAb(attacker, {AB("Galvanize")}) && normal) { type = TY("Electric"); ateChange = true; }
    else if (hasAb(attacker, {AB("Liquid Voice")}) && (move.flags & F_SOUND)) type = TY("Water");
    else if (hasAb(attacker, {AB("Pixilate")}) && normal) { type = TY("Fairy"); ateChange = true; }
    else if (hasAb(attacker, {AB("Refrigerate")}) && normal) { type = TY("Ice"); ateChange = true; }
    else if (hasAb(attacker, {AB("Normalize")}) && !normalizeExempt) { type = TY("Normal"); ateChange = true; }
  }
  move.type = type; r.moveType = move.type;
  if ((hasAb(attacker, {AB("Triage")}) && move.drain) || (hasAb(attacker, {AB("Gale Wings")}) && mType(move, {TY("Flying")}) && hpEQ(attacker, attacker.maxHP()))) move.priority = 1;
  int dmgType = 0;
  if (move.rnbAIView && move.rnbEffType && move.rnbEffType != move.type) { dmgType = move.type; move.type = move.rnbEffType; r.moveType = move.type; }
  const bool ghostRevealed = hasAb(attacker, {AB("Scrappy")}) || field.def.isForesight;
  const bool ringTarget = hasIt(defender, {IT("Ring Target")}) && !hasAb(defender, {AB("Klutz")});
  const double t1 = getMoveEffectiveness(move, defender.types[0], ghostRevealed, field.isGravity, ringTarget);
  const double t2 = defender.ntypes > 1 && defender.types[1] ? getMoveEffectiveness(move, defender.types[1], ghostRevealed, field.isGravity, ringTarget) : 1;
  double eff = t1 * t2;
  if (std::isnan(eff)) BAIL("undefined type effectiveness");
  if (eff == 0 && mType(move, {TY("Ground")}) && hasIt(defender, {IT("Iron Ball")}) && !hasAb(defender, {AB("Klutz")})) {
    eff = 1; for (int k = 0; k < defender.ntypes; k++) if (defender.types[k] != TY("Flying")) eff = eff * getMoveEffectiveness(move, defender.types[k], ghostRevealed, field.isGravity, ringTarget); }
  if (eff == 0 && mNamed(move, {MV("Thousand Arrows")})) eff = 1;
  if (eff == 0 && move.rnbAIView && mNamed(move, {MV("Seismic Toss"), MV("Night Shade"), MV("Sonic Boom"), MV("Dragon Rage"), MV("Super Fang"), MV("Nature's Madness"), MV("Ruination"),
      MV("Endeavor"), MV("Final Gambit"), MV("Psywave")})) eff = 1;
  if (eff == 0) { if (dmgType) { move.type = dmgType; r.moveType = move.type; } return r; }
  if (!(move.rnbAIView && move.rnbAIFails) && ((nm == MV("Sky Drop") && (defender.hasType(TY("Flying")) || defender.weightkg >= 200 || field.isGravity)) ||
      (nm == MV("Synchronoise") && !defender.hasType(attacker.types[0]) && (!(attacker.ntypes > 1 && attacker.types[1]) || !defender.hasType(attacker.types[1]))) ||
      (nm == MV("Dream Eater") && !(hasSt(defender, {ST_SLP}) || hasAb(defender, {AB("Comatose")}))) || (nm == MV("Steel Roller") && !field.terrain) ||
      (nm == MV("Poltergeist") && !defender.item && !defender.rnbRawItem))) return r;
  if ((hasW(field, {W_HARSHSUN}) && mType(move, {TY("Water")})) || (hasW(field, {W_HEAVYRAIN}) && mType(move, {TY("Fire")}))) return r;
  if (hasW(field, {W_STRONGWINDS}) && defender.hasType(TY("Flying")) && typeEff(move.type, TY("Flying")) > 1) eff = eff / 2;
  if (move.rnbAIView && hasAb(defender, {AB("Wonder Guard")}) && eff <= 1) { if (dmgType) { move.type = dmgType; r.moveType = move.type; } r.fixed = 1; return r; }
  if (move.rnbAIView && mType(move, {TY("Ground")}) && !hasIt(defender, {IT("Iron Ball")}) && hasAb(defender, {AB("Levitate")}) && !hasAb(attacker, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")})) return r;
  if ((hasAb(defender, {AB("Wonder Guard")}) && eff <= 1) || (mType(move, {TY("Grass")}) && hasAb(defender, {AB("Sap Sipper")})) ||
      (mType(move, {TY("Fire")}) && hasAb(defender, {AB("Flash Fire"), AB("Well-Baked Body")})) || (mType(move, {TY("Water")}) && hasAb(defender, {AB("Dry Skin"), AB("Storm Drain"), AB("Water Absorb")})) ||
      (mType(move, {TY("Electric")}) && hasAb(defender, {AB("Lightning Rod"), AB("Motor Drive"), AB("Volt Absorb")})) ||
      (mType(move, {TY("Ground")}) && !field.isGravity && !mNamed(move, {MV("Thousand Arrows")}) && !hasIt(defender, {IT("Iron Ball")}) && hasAb(defender, {AB("Levitate")})) ||
      (!move.rnbAIView && (move.flags & F_BULLET) && hasAb(defender, {AB("Bulletproof")})) ||
      (!move.rnbAIView && (move.flags & F_SOUND) && !mNamed(move, {MV("Clangorous Soul")}) && hasAb(defender, {AB("Soundproof")})) ||
      (!move.rnbAIView && move.priority > 0 && hasAb(defender, {AB("Queenly Majesty"), AB("Dazzling"), AB("Armor Tail")})) ||
      (mType(move, {TY("Ground")}) && hasAb(defender, {AB("Earth Eater")})) || ((move.flags & F_WIND) && hasAb(defender, {AB("Wind Rider")}))) return r;
  if (mType(move, {TY("Ground")}) && !mNamed(move, {MV("Thousand Arrows")}) && !field.isGravity && hasIt(defender, {IT("Air Balloon")})) return r;
  if (!move.rnbAIView && move.priority > 0 && hasT(field, {TR_PSYCHIC}) && isGrounded(defender, field)) return r;
  if (dmgType) { move.type = dmgType; r.moveType = move.type; }
  if (mNamed(move, {MV("Seismic Toss"), MV("Night Shade")}) || mNamed(move, {MV("Dragon Rage")}) || mNamed(move, {MV("Sonic Boom")})) {
    if (hasAb(attacker, {AB("Parental Bond")})) BAIL("Parental Bond fixed damage");
    r.fixed = mNamed(move, {MV("Dragon Rage")}) ? 40 : mNamed(move, {MV("Sonic Boom")}) ? 20 : attacker.level; return r; }
  if (mNamed(move, {MV("Final Gambit")})) { r.fixed = hpRaw(attacker); return r; }
  if (mNamed(move, {MV("Guardian of Alola")})) BAIL("Guardian of Alola");
  if (mNamed(move, {MV("Nature's Madness")})) { r.fixed = field.def.isProtected ? 0 : std::floor(hpRaw(defender) / 2.0); return r; }
  if (mNamed(move, {MV("Spectral Thief")})) for (int k = 1; k < 6; k++) if (defender.boosts[k]) {
    attacker.boosts[k] = std::max(-6, std::min(6, attacker.boosts[k] + (hasAb(attacker, {AB("Contrary")}) ? -defender.boosts[k] : defender.boosts[k]))); attacker.stats[k] = getModifiedStat(cx, attacker.rawStats[k], attacker.boosts[k]); }
  if (nm == MV("Electro Ball")) { const double q = std::floor((double)attacker.stats[SPE] / defender.stats[SPE]); r.moveBP = defender.stats[SPE] == 0 ? 40 : q >= 4 ? 150 : q >= 3 ? 120 : q >= 2 ? 80 : q >= 1 ? 60 : 40; }
  const int basePower = basePowerOf(cx, attacker, defender, move, field, ateChange);
  if (cx.bail) return r;
  r.moveCat = move.cat;
  if (basePower == 0) return r;
  const int attack = attackOf(cx, attacker, defender, move, field, isCritical);
  r.moveCat = move.cat;
  const int defense = defenseOf(cx, attacker, defender, move, field, isCritical);
  if (cx.bail) return r;
  double base = getBaseDamage(attacker.level, basePower, attack, defense);
  const int tgt = move.target; const bool isSpread = field.doubles && (tgt == targetByName("allAdjacent") || tgt == targetByName("allAdjacentFoes"));
  if (isSpread) base = pokeRound(OF32(base * 3072) / 4096);
  const bool noWeatherBoost = hasIt(attacker, {IT("Utility Umbrella")});
  if (!noWeatherBoost && ((hasW(field, {W_SUN, W_HARSHSUN}) && mType(move, {TY("Fire")})) || (hasW(field, {W_RAIN, W_HEAVYRAIN}) && mType(move, {TY("Water")})))) base = pokeRound(OF32(base * 6144) / 4096);
  else if (!noWeatherBoost && ((hasW(field, {W_SUN}) && mType(move, {TY("Water")})) || (hasW(field, {W_RAIN}) && mType(move, {TY("Fire")})))) base = pokeRound(OF32(base * 2048) / 4096);
  if (isCritical) base = std::floor(OF32(base * 1.5));
  int stab = 4096;
  if (attacker.hasOriginalType(move.type)) stab += 2048;
  else if (hasAb(attacker, {AB("Protean"), AB("Libero")})) stab += 2048;
  if (hasAb(attacker, {AB("Adaptability")}) && attacker.hasType(move.type)) stab += 2048;
  const bool burn = hasSt(attacker, {ST_BRN}) && move.cat == CAT_PHYS && !hasAb(attacker, {AB("Guts")}) && !mNamed(move, {MV("Facade")});
  int fm[24]; int nfm = finalMods(attacker, defender, move, field, isCritical, eff, fm);
  const int finalMod = chainMods(fm, nfm, 41, 131072);
  if (hasAb(attacker, {AB("Parental Bond")}) && move.hits == 1 && !isSpread) BAIL("Parental Bond");
  if (move.dropsStats && move.timesUsed > 1) BAIL("timesUsed > 1");
  r.kind = 2; for (int i = 0; i < 16; i++) r.damage[i] = getFinalDamage(base, i, eff, burn, stab, finalMod);
  r.moveCat = move.cat;
  return r;
}
}  // namespace ai
