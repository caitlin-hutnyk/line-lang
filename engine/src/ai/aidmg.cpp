// tool/lib/engine.js damage() / speed() and tool/lib/ai.js viewDamage() (see aidmg.h).
#include "aidmg.h"
#include "pack.h"
#include "hptrack.h"
#include <algorithm>
#include <cmath>

namespace ai {
static int calcMoveByName(const std::string& n) { auto it = dex().mvId.find(toID(n)); return it == dex().mvId.end() ? 0 : it->second; }
static CSide sideOf(const ASide& s) { CSide o; o.spikes = s.spikes; o.isSR = s.sr; o.isReflect = s.reflect; o.isLightScreen = s.lightScreen; o.isAuroraVeil = s.auroraVeil; o.isTailwind = s.tailwind;
  o.isHelpingHand = s.helpingHand; o.isProtected = s.protect; o.isFriendGuard = s.friendGuard; o.isSeeded = s.seeded; o.isSwitching = s.switching ? 1 : 0; o.isBattery = s.battery;
  o.isPowerSpot = s.powerSpot; o.isSteelySpirit = s.steelySpirit; o.isFlowerGift = s.flowerGift; o.isUnnerve = s.unnerve; return o; }
// engine.js makeField(f, attackerSideName)
static CField makeField(const AField& f, bool attackerIsAI) {
  CField o; o.doubles = f.doubles; o.weather = f.weather; o.terrain = f.terrain; o.isGravity = f.gravity; o.isMagicRoom = f.magicRoom; o.isWonderRoom = f.wonderRoom;
  CSide p = sideOf(f.player), a = sideOf(f.ai); o.att = attackerIsAI ? a : p; o.def = attackerIsAI ? p : a; return o;
}
static const int STAGE_RATIO[13][2] = {{10, 40}, {10, 35}, {10, 30}, {10, 25}, {10, 20}, {10, 15}, {10, 10}, {15, 10}, {20, 10}, {25, 10}, {30, 10}, {35, 10}, {40, 10}};
static int espeed(const AMon& p, const AField& f) {   // engine.js speed(p, f)
  const ASide& side = p.meta.side == 1 ? f.ai : f.player; const int w = f.weather;
  const bool weatherOn = !hasAb(p, {AB("Cloud Nine"), AB("Air Lock")}), umbrella = hasIt(p, {IT("Utility Umbrella")});
  double s = p.c.rawStats[SPE];
  if (weatherOn && w) { const bool rain = w == W_RAIN || w == W_HEAVYRAIN, sun = w == W_SUN || w == W_HARSHSUN;
    if ((hasAb(p, {AB("Swift Swim")}) && !umbrella && rain) || (hasAb(p, {AB("Chlorophyll")}) && !umbrella && sun) || (hasAb(p, {AB("Sand Rush")}) && w == W_SAND) || (hasAb(p, {AB("Slush Rush")}) && w == W_HAIL)) s *= 2; }
  if (hasAb(p, {AB("Quick Feet")}) && p.c.status) s = std::floor(s * 150 / 100);
  else if (hasAb(p, {AB("Surge Surfer")}) && f.terrain == TR_ELECTRIC) s *= 2;
  else if (hasAb(p, {AB("Slow Start")}) && p.c.abilityOn) s = std::floor(s / 2);
  const int st = std::max(-6, std::min(6, p.c.boosts[SPE])) + 6; s = std::floor(s * STAGE_RATIO[st][0] / STAGE_RATIO[st][1]);
  if (hasIt(p, {IT("Macho Brace"), IT("Power Anklet"), IT("Power Band"), IT("Power Belt"), IT("Power Bracer"), IT("Power Lens"), IT("Power Weight"), IT("Iron Ball")})) s = std::floor(s / 2);
  else if (hasIt(p, {IT("Choice Scarf")})) s = std::floor(s * 150 / 100);
  else if (hasIt(p, {IT("Quick Powder")}) && p.c.name == SP("Ditto")) s *= 2;
  if (side.tailwind) s *= 2;
  if (hasAb(p, {AB("Unburden")}) && p.c.abilityOn) s *= 2;
  if (p.c.status == ST_PAR && !hasAb(p, {AB("Quick Feet")})) s = std::floor(s / 4);
  return (int)std::max(0.0, s);
}
int aiSpeed(Bail& b, const AMon& p, const AField& f) {
  if (p.meta.itemOff && p.c.item) { WS ch; ch.hasItem = true; ch.item = 0; AMon q = withState(p, ch); q.meta = p.meta; return espeed(q, f); }
  (void)b; return espeed(p, f);
}
double aiEffectiveness(int moveType, const AMon& def, const AField* f) {
  double e = 1; for (int i = 0; i < def.c.ntypes; i++) { const int t = def.c.types[i]; double x = typeEff(moveType, t); if (std::isnan(x)) x = 1;
    if (x > 1 && t == TY("Flying") && f && f->weather == W_STRONGWINDS && !f->airLock) x = 1; e *= x; }
  return e;
}
static bool highCrit(const MInfo* mv) { const RomAI* r = romMove(mv->name); return r ? (r->flags & MF_HIGHCRIT) != 0 : mv->critRatio >= 2; }
static int critStage(const AMon& a, const MInfo* mv) {
  int s = highCrit(mv) ? 1 : 0;
  if (hasAb(a, {AB("Super Luck")})) s += 1;
  if (hasIt(a, {IT("Scope Lens"), IT("Razor Claw")})) s += 1;
  if (hasIt(a, {IT("Leek"), IT("Stick")}) && (dex().sp[a.c.name].name.find("Farfetch") != std::string::npos || dex().sp[a.c.name].name.find("Sirfetch") != std::string::npos)) s += 2;
  if (hasIt(a, {IT("Lucky Punch")}) && a.c.name == SP("Chansey")) s += 2;
  if (a.meta.focusEnergy) s += 2;
  return s;
}
bool guaranteedCrit(const AMon& att, const AMon& def, const MInfo* mv) {
  if (!mv || mv->cat == CAT_STATUS) return false;
  if (hasAb(def, {AB("Battle Armor"), AB("Shell Armor"), AB("Magma Armor")})) return false;
  if (mv->willCrit || att.meta.laserFocus) return true;
  if (hasAb(att, {AB("Merciless")}) && (def.c.status == ST_PSN || def.c.status == ST_TOX)) return true;
  return critStage(att, mv) >= 3;
}
bool calcGrounded(const AMon& p, const AField& f) { CField cf; cf.isGravity = f.gravity; return isGrounded(p.c, cf); }
bool engineGrounded(const AMon& p, const AField* f, Vols v) {
  if ((f && f->gravity) || vhas(v, VB_ingrain) || vhas(v, VB_smackdown) || hasIt(p, {IT("Iron Ball")})) return true;
  if (vhas(v, VB_telekinesis) || vhas(v, VB_magnetrise) || hasIt(p, {IT("Air Balloon")}) || (hasAb(p, {AB("Levitate")}) && !vhas(v, VB_gastroacid)) || hasTy(p, TY("Flying"))) return false;
  return true;
}
AMon withAbility(const AMon& p, int ability) { WS ch; ch.ability = ability; AMon q = withState(p, ch); q.meta = p.meta; return q; }
static AMon withItem(const AMon& p, int item) { WS ch; ch.hasItem = true; ch.item = item; AMon q = withState(p, ch); q.meta = p.meta; return q; }
// p.clone() as a view (the calc constructor's instance; a type-restoring wrapper keeps wrapping), with p's moves and meta
static AMon cloneV(const AMon& p) {
  AMon q; q.c = calcClone(p); const CMon& r = q.c;
  q.nsTypes = r.ntypes; for (int i = 0; i < 2; i++) q.sTypes[i] = r.types[i]; for (int s = 0; s < 6; s++) q.sBs[s] = r.bs[s]; q.sW = r.weightkg; q.sWdef = true; q.sAb0 = r.sAb0; q.sGender = r.sGender; q.sGenderDef = r.sGender != 0; q.sBase = r.sBase;
  q.wrapped = p.wrapped; q.nwTypes = p.nwTypes; q.wTypes[0] = p.wTypes[0]; q.wTypes[1] = p.wTypes[1];
  q.nmoves = p.nmoves; for (int i = 0; i < p.nmoves; i++) q.moves[i] = p.moves[i]; q.meta = p.meta; return q;
}
// def.types.map(t => t === from ? to : t) on a clone (on a wrapped view the calc's own clone() restores the wrapped types, as in the JS)
static AMon swapType(const AMon& p, int from, int to) {
  AMon q = cloneV(p); q.c.ntypes = p.c.ntypes; q.nsTypes = p.c.ntypes; for (int i = 0; i < 2; i++) { const int t = i < p.c.ntypes ? (p.c.types[i] == from ? to : p.c.types[i]) : 0; q.c.types[i] = t; q.sTypes[i] = t; } return q;
}
static AMon powerTrick(const AMon& p) {   // ai.js ptSwap
  AMon q = cloneV(p); std::swap(q.sBs[ATK], q.sBs[DEF]); std::swap(q.c.ivs[ATK], q.c.ivs[DEF]); std::swap(q.c.evs[ATK], q.c.evs[DEF]);
  const NatureD& n = dex().na[p.c.nature ? p.c.nature : naByName("Serious")]; auto sw = [](int s) { return s == ATK ? DEF : s == DEF ? ATK : s; };
  if (n.plus != n.minus && (n.plus == ATK || n.plus == DEF || n.minus == ATK || n.minus == DEF)) for (size_t i = 1; i < dex().na.size(); i++) if (dex().na[i].plus == sw(n.plus) && dex().na[i].minus == sw(n.minus)) { q.c.nature = (int)i; break; }
  return cloneV(q);
}
// ---- the spread rules (ai.js romSpreadTarget / spreadField, data.js romSpreadTarget)
enum { RS_NULL = 0, RS_SINGLE, RS_FOES, RS_ALL };   // null / 'single' / 'allAdjacentFoes' / 'allAdjacent'
static int tNormal() { static const int t = targetByName("normal"); return t; }
static int tFoes() { static const int t = targetByName("allAdjacentFoes"); return t; }
static int tAll() { static const int t = targetByName("allAdjacent"); return t; }
static int romSpreadAI(const std::string& id) { const RomD* r = romDOf(id); if (!r || r->target < 0) return RS_NULL; return r->target & 0x20 ? RS_ALL : r->target & 0x08 ? RS_FOES : RS_SINGLE; }
static bool spreadToOne(const AField& f, const MInfo* mv, const AMon& att, const AMon& def) {   // spreadField's answer: noSpread
  const int rt = romSpreadAI(mv->id); const bool spread = rt ? rt != RS_SINGLE : mv->isSpread;
  if (!f.doubles || !f.spread || !spread) return false;
  const bool all = rt && rt != RS_SINGLE ? rt == RS_ALL : mv->target == tAll();
  if (f.spreadAlive && att.meta.battler >= 0 && def.meta.battler >= 0) {
    auto P = [](int x) { return x != 2 ? 1 : 0; };
    return (f.alive[def.meta.battler] ? 1 : 0) + (f.alive[P(def.meta.battler)] ? 1 : 0) + (all ? (f.alive[P(att.meta.battler)] ? 1 : 0) : 0) < 2; }
  const bool aiAtt = att.meta.side == 1; const int other = aiAtt ? f.spreadPl : f.spreadAI, mine = aiAtt ? f.spreadAI : f.spreadPl;
  return other + (all ? std::max(0, mine - 1) : 0) < 2;
}
// ---- engine.js damage(att, def, moveName, f, opts) for the AI view (opts.aiView is always set here)
struct Ov { bool hasBP = false; double bp = 0; int type = 0, cat = 0; bool renamed = false; int multihit = -1, target = -1, finalX2 = 0; };   // opts.overrides
struct EOpts { bool crit = false, afterExplosion = false; int effType = 0; int hits = 0; Ov ov; };
struct EDmg { double rolls[16] = {0}; double min = 0, max = 0, minPct = 0, maxPct = 0; int moveType = 0, hits = 1; double moveBP = 0; };
static void setPct(EDmg& o, const AMon& def) { o.min = o.rolls[0]; o.max = o.rolls[15]; o.minPct = 100 * o.rolls[0] / def.maxHP(); o.maxPct = 100 * o.rolls[15] / def.maxHP(); }
static const double* escalating(const std::string& id) { static const double K[3] = {10, 20, 30}, A[3] = {20, 40, 60}; return id == "triplekick" ? K : id == "tripleaxel" ? A : nullptr; }
static bool edamage(Bail& b, const AMon& att, const AMon& def, const std::string& moveName, const AField& f, const EOpts& o, EDmg& out, bool hit = false) {
  if (o.ov.finalX2) {   // the final-modifier x2: on the finished rolls
    EOpts o2 = o; o2.ov.finalX2 = 0; if (!edamage(b, att, def, moveName, f, o2, out, hit)) return false;
    const double k = std::pow(2.0, o.ov.finalX2); for (double& x : out.rolls) x = x * k; setPct(out, def); return true; }
  const std::string id = toID(moveName); const int cm = calcMoveByName(moveName); if (!cm) { b.set("move unknown to the calc"); return false; }
  MoveOpts mo; mo.ability = att.c.ability; mo.item = att.c.item; mo.isCrit = o.crit; if (o.hits > 0) mo.hits = o.hits;   // (engine.js: if (opts.hits) moveOpts.hits)
  const Ov& v = o.ov; mo.ovBP = v.hasBP; mo.ovBPv = v.bp; mo.ovType = v.type; mo.ovCat = v.cat; mo.ovName = v.renamed ? -1 : 0; mo.ovMultihit = v.multihit; mo.ovTarget = v.target;
  mo.rnbAIView = true; mo.rnbAIFails = true; mo.rnbHalveDef = o.afterExplosion; mo.rnbEffType = o.effType; mo.rnbNG = f.neutralizingGas;
  CMove probe; if (makeMove(cm, MoveOpts{}, probe)) { b.set("calc move"); return false; }
  if (!v.hasBP) {   // D.romBP(id, baseBP(moveName)): the ROM power where both the ROM and the calc have a fixed BP (> 1) that differs
    const RomD* rm = romDOf(id); if (rm && rm->power > 1 && probe.bp > 1 && rm->power != probe.bp) { mo.ovBP = true; mo.ovBPv = rm->power; }
    if (id == "present") { mo.ovBP = true; mo.ovBPv = 1; } }
  if (f.doubles && v.target < 0) {
    const RomD* rm = romDOf(id); int want = -1;   // data.js romSpreadTarget(gen.moves.get(id), ROM_MOVES[id])
    { const int rom = !rm || rm->target < 0 ? -1 : rm->target == 0x8 ? tFoes() : rm->target == 0x20 ? tAll() : rm->target == 0 ? tNormal() : -1;
      const int dt = dex().mv[cm].target, sd = dt == tFoes() || dt == tAll() ? dt : tNormal(); if (rom >= 0 && rom != sd) want = rom; }
    if (f.noSpread) want = tNormal();
    if (want >= 0) mo.ovTarget = want;
    if (f.noSpread && id == "expandingforce" && f.terrain == TR_PSYCHIC) { const double bp0 = mo.ovBP && mo.ovBPv ? mo.ovBPv : probe.bp; mo.ovName = -1; mo.ovBP = true; mo.ovBPv = calcGrounded(att, f) ? std::floor(bp0 * 3 / 2) : bp0; }
  }
  if (const double* bps = hit ? nullptr : escalating(id)) {   // Triple Kick / Triple Axel: the three hits at their own BP, summed per roll index
    const int nb = o.hits > 0 ? std::min(3, o.hits) : 3; EDmg first; double sum[16] = {0};
    for (int k = 0; k < nb; k++) { EOpts o2 = o; o2.hits = 0; o2.ov.renamed = true; o2.ov.multihit = 0; o2.ov.hasBP = true; o2.ov.bp = bps[k]; EDmg p; if (!edamage(b, att, def, moveName, f, o2, p, true)) return false; if (!k) first = p; for (int i = 0; i < 16; i++) sum[i] += p.rolls[i]; }
    std::sort(sum, sum + 16); out = first; for (int i = 0; i < 16; i++) out.rolls[i] = sum[i]; setPct(out, def); out.hits = nb; return true; }
  if (id == "magnitude" && !v.hasBP) {   // the mixture over the seven base powers: only its ends matter (viewDamage gives Magnitude a base power itself except into a
    static const double MAG[7] = {10, 30, 50, 70, 90, 110, 150}; double lo = 1e18, hi = -1;   // Magnet Rise target, whose rolls it replaces with 1)
    for (int k = 0; k < 7; k++) { EOpts o2 = o; o2.ov.hasBP = true; o2.ov.bp = MAG[k]; EDmg p; if (!edamage(b, att, def, moveName, f, o2, p, hit)) return false; if (k == 3) out = p; for (double x : p.rolls) { lo = std::min(lo, x); hi = std::max(hi, x); } }
    out.rolls[0] = lo; out.rolls[15] = hi; setPct(out, def); return true; }
  CMove mv; if (const char* e = makeMove(cm, mo, mv)) { b.set(e); return false; }
  Calc cx; CalcResult r = calculate(cx, calcClone(att), calcClone(def), mv, makeField(f, att.meta.side == 1));
  if (cx.bail) { b.set(cx.bail); return false; }
  // normRolls(r.damage, move)
  double* arr = out.rolls;
  if (r.kind == 1) for (int i = 0; i < 16; i++) arr[i] = r.fixed;
  else for (int i = 0; i < 16; i++) arr[i] = mv.hits > 1 ? r.damage[i] * mv.hits : r.damage[i];
  std::sort(arr, arr + 16);
  // FIXED_DAMAGE (the AI view ignores immunity); by the calc move's name (a renamed move has none)
  if (mv.name) { const std::string& mid = dex().mv[mv.name].id;
    if (mid == "psywave") for (int i = 0; i < 16; i++) arr[i] = att.c.level;
    if (mid == "superfang" || mid == "naturesmadness" || mid == "ruination") { const double x = std::max(1.0, std::floor(hpRaw(def.c) / 2.0)); for (int i = 0; i < 16; i++) arr[i] = x; }
    else if (mid == "endeavor") { const double x = std::max(0, hpRaw(def.c) - hpRaw(att.c)); for (int i = 0; i < 16; i++) arr[i] = x; } }
  setPct(out, def); out.moveType = r.moveType; out.hits = r.hits; out.moveBP = r.moveBP; return true;
}
static const char* standIn(const MInfo* mv) {   // ai.js standInName
  const RomAI* r = romMove(mv->name); const bool spread = r && (r->target & 0x28);
  if (mv->cat == CAT_SPEC) return spread ? "Swift" : "Power Gem";
  return spread ? "Rock Slide" : (mv->flags & F_CONTACT) ? "Pound" : "Rock Throw";
}
static bool isSunW(int w) { return w == W_SUN || w == W_HARSHSUN; }
static bool isRainW(int w) { return w == W_RAIN || w == W_HEAVYRAIN; }
struct Dyn { bool ok = false; int type = 0; double bp = 0; };
static Dyn dynMoveType(const AMon& att, const MInfo* mv, const AField& f) {
  Dyn d; const int w = f.weather, t = f.terrain; const bool umb = hasIt(att, {IT("Utility Umbrella")});
  if (mv->id == "weatherball") { d.ok = true; d.type = isSunW(w) && !umb ? TY("Fire") : isRainW(w) && !umb ? TY("Water") : w == W_SAND ? TY("Rock") : w == W_HAIL || w == W_SNOW ? TY("Ice") : TY("Normal");
    d.bp = mv->bp * (w && w != W_STRONGWINDS && !((isSunW(w) || isRainW(w)) && umb) ? 2 : 1); }
  else if (mv->id == "terrainpulse") { const bool g = t && calcGrounded(att, f); d.ok = true; d.type = !g ? TY("Normal") : t == TR_ELECTRIC ? TY("Electric") : t == TR_GRASSY ? TY("Grass") : t == TR_MISTY ? TY("Fairy") : TY("Psychic"); d.bp = mv->bp * (t ? 2 : 1); }
  return d;
}
static void fillRolls(DView& d, double v) { for (double& x : d.rolls) x = v; d.min = d.max = v; }
static bool isBerryName(int it) { if (it <= 0) return false; const std::string& n = dex().it[it].name; return n.size() >= 5 && n.compare(n.size() - 5, 5, "Berry") == 0; }
static bool isIn(const std::string& id, std::initializer_list<const char*> l) { for (const char* x : l) if (id == x) return true; return false; }
DView viewDamage(Bail& b, const AMon& att0, const AMon& def0, const std::string& moveName, const AField& f0, int mode, const VExtra& extra) {
  DView d; const MInfo* mv = infoOf(toID(moveName)); if (!mv) return d;
  AField f = f0; if (spreadToOne(f0, mv, att0, def0)) f.noSpread = true;
  AMon att = att0, def = def0; const std::string& id = mv->id; const bool status = mv->cat == CAT_STATUS; const Vols dv = extra.defVols, avv = extra.attVols;
  if (hpEQ(att.c, 0)) { WS ch; ch.curHP = 1; AMon q = withState(att, ch); q.meta = att.meta; att = q; }
  if (hpEQ(def.c, 0)) { WS ch; ch.curHP = 1; AMon q = withState(def, ch); q.meta = def.meta; def = q; }
  EOpts o; o.afterExplosion = f.afterExplosion; Ov& ov = o.ov; auto setBP = [&](double x) { ov.hasBP = true; ov.bp = x; };
  const int rt = romSpreadAI(id);
  if (f.doubles && rt) { const int want = rt == RS_SINGLE || f.noSpread ? tNormal() : rt == RS_ALL ? tAll() : tFoes(); if (want != mv->target) ov.target = want; }
  if (f.noSpread && !rt && mv->target != tNormal()) ov.target = tNormal();
  const bool rawMB = hasAb(att, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")}); const int rawDefAb = def.c.ability;
  { }
  const Dyn dyn0 = dynMoveType(att, mv, f); const int absType = hasAb(att, {AB("Normalize")}) ? TY("Normal") : dyn0.ok ? dyn0.type : mv->type;
  auto absorbs = [&](int t, int ab) { if (ab <= 0) return false;
    if (t == TY("Fire")) return ab == AB("Flash Fire"); if (t == TY("Water")) return ab == AB("Water Absorb") || ab == AB("Dry Skin") || ab == AB("Storm Drain");
    if (t == TY("Grass")) return ab == AB("Sap Sipper"); if (t == TY("Electric")) return ab == AB("Volt Absorb") || ab == AB("Motor Drive") || ab == AB("Lightning Rod"); return false; };
  const bool absorbRaw = absorbs(absType, rawDefAb);
  if (rawMB && absorbRaw) def = withAbility(def, inertAbility());
  if (rawMB && id == "thousandarrows" && rawDefAb > 0 && rawDefAb == AB("Levitate")) def = withAbility(def, inertAbility());
  int gcPre = -1;
  if (f.mbBypass) { gcPre = guaranteedCrit(att, def, mv) ? 1 : 0; if (ABSET("MB_BREAKABLE", att.c.ability)) att = withAbility(att, inertAbility()); if (ABSET("MB_BREAKABLE", def.c.ability)) def = withAbility(def, inertAbility()); }
  if (hasIt(def, {IT("Eviolite")}) && dex().sp[def.c.name].name.rfind("Basculin", 0) == 0) {   // the ROM's CanEvolve: every Basculin but White-Striped
    const int want = def.c.name == SP("Basculin-White-Striped") ? SP("Basculin") : SP("Basculin-White-Striped"); if (def.c.name != want) { def = cloneV(def); def.c.name = want; } }
  const bool pbReal = hasAb(att, {AB("Parental Bond")});
  if (hasAb(att, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")}) || pbReal) att = withAbility(att, inertAbility());
  if (hasAb(att, {AB("Neutralizing Gas")}) || hasAb(def, {AB("Neutralizing Gas")}) || f.neutralizingGas) {
    if (!hasAb(att, {AB("Protean"), AB("Libero")}) && !ABSET("NG_BANNED", att.c.ability)) att = withAbility(att, inertAbility());
    if (!ABSET("NG_BANNED", def.c.ability)) def = withAbility(def, inertAbility()); }
  { const int s = extra.semi; const bool x2 = s == VB_dig ? id == "earthquake" || id == "magnitude" : s == VB_dive ? id == "surf" || id == "whirlpool" : s == VB_fly || s == VB_bounce || s == VB_skydrop ? id == "gust" || id == "twister" : false;
    if (x2) { ov = Ov{}; ov.finalX2 = 1; } }   // (the JS replaces opts.overrides here)
  if (gcPre >= 0 ? gcPre == 1 : guaranteedCrit(att, def, mv)) o.crit = true;
  if (att.c.abilityOn && hasAb(att, {AB("Plus"), AB("Minus")}) && mv->cat == CAT_PHYS) att = withAbility(att, AB("Hustle"));
  const int terrain0 = f.terrain;
  const bool keepDef = id == "knockoff" || id == "poltergeist", keepAtt = id == "acrobatics" || id == "naturalgift" || id == "fling";
  if (vhas(dv, VB_embargo) && def.c.item && !keepDef) def = withItem(def, 0);
  if (vhas(avv, VB_embargo) && att.c.item && !keepAtt) att = withItem(att, 0);
  if (vhas(avv, VB_embargo) && att.c.item && id == "acrobatics") att = withItem(att, IT("Leftovers"));
  if (hasIt(def, {IT("Ring Target")})) def = withItem(def, IT("Leftovers"));
  if (f.airLock && f.weather) f.weather = 0;
  if (f.terrain == TR_MISTY && mv->type == TY("Dragon") && !engineGrounded(def, &f, dv)) f.terrain = 0;
  else if (f.terrain == TR_MISTY && mv->type == TY("Dragon") && !calcGrounded(def, f) && mv->bp > 1) { const double x = ov.hasBP && ov.bp ? ov.bp : mv->bp; setBP(std::max(1, ((int)x * 2048 + 2048) >> 12)); }
  if (vhas(avv, VB_powertrick)) att = powerTrick(att);
  if (vhas(dv, VB_powertrick)) def = powerTrick(def);
  if (isRainW(f.weather) && (id == "solarbeam" || id == "solarblade") && hasIt(att, {IT("Utility Umbrella")})) f.weather = 0;
  if (vhas(avv, VB_gastroacid) && att.c.ability && !ABSET("GASTRO_BAN", att.c.ability)) att = withAbility(att, inertAbility());
  if (vhas(dv, VB_gastroacid) && def.c.ability && !ABSET("GASTRO_BAN", def.c.ability)) def = withAbility(def, inertAbility());
  if (f.weather == W_HEAVYRAIN && absType == TY("Fire")) f.weather = W_RAIN; else if (f.weather == W_HARSHSUN && absType == TY("Water")) f.weather = W_SUN;
  const bool dGround = vhas(dv, VB_smackdown) || vhas(dv, VB_ingrain), normalize = hasAb(att, {AB("Normalize")});
  if (id == "thousandarrows" && !normalize && dGround && hasTy(def, TY("Flying"))) def = swapType(def, TY("Flying"), TY("Dragon"));
  if ((normalize ? TY("Normal") : mv->type) == TY("Ground") && id != "thousandarrows") {
    if ((vhas(dv, VB_magnetrise) || vhas(dv, VB_telekinesis)) && !engineGrounded(def, &f, dv)) {
      EDmg e; if (!edamage(b, att, def, moveName, f, o, e)) return d;
      d.ok = true; d.moveType = e.moveType; d.hits = e.hits; d.minPct = e.minPct; d.maxPct = e.maxPct; fillRolls(d, 1); d.crit = o.crit; return d; }
    if (dGround && (hasTy(def, TY("Flying")) || hasAb(def, {AB("Levitate")}))) {
      def = withAbility(def, hasAb(def, {AB("Levitate")}) ? inertAbility() : def.c.ability);
      if (hasTy(def, TY("Flying"))) def = swapType(def, TY("Flying"), TY("Dragon")); }
  }
  bool airborne = extra.airborne;
  if ((vhas(avv, VB_magnetrise) || vhas(avv, VB_telekinesis)) && !engineGrounded(att, &f, avv)) airborne = true;
  else if ((vhas(avv, VB_ingrain) || vhas(avv, VB_smackdown)) && f.terrain && (hasTy(att, TY("Flying")) || hasAb(att, {AB("Levitate")}) || hasIt(att, {IT("Air Balloon")})) && mv->type != TY("Flying")) {
    { WS ch; if (hasAb(att, {AB("Levitate")})) ch.ability = inertAbility(); if (hasIt(att, {IT("Air Balloon")})) { ch.hasItem = true; ch.item = IT("Leftovers"); } AMon q = withState(att, ch); q.meta = att.meta; att = q; }
    if (hasTy(att, TY("Flying"))) att = swapType(att, TY("Flying"), mv->type == TY("Normal") ? TY("Bug") : TY("Normal")); }
  const bool semi = extra.semi >= 0;
  if (f.terrain && (airborne || semi)) {
    const bool defSide = (f.terrain == TR_GRASSY && (id == "earthquake" || id == "bulldoze" || id == "magnitude")) || (f.terrain == TR_MISTY && mv->type == TY("Dragon"));
    if ((airborne && (semi || !defSide)) || (semi && defSide)) f.terrain = 0; }
  { const int tyRv = normalize ? TY("Normal") : mv->type;
    if (extra.revealed == 1 && hasTy(def, TY("Ghost")) && (tyRv == TY("Normal") || tyRv == TY("Fighting"))) def = swapType(def, TY("Ghost"), TY("Dragon"));
    else if (extra.revealed == 2 && hasTy(def, TY("Dark")) && mv->type == TY("Psychic")) def = swapType(def, TY("Dark"), TY("Dragon")); }
  if ((mode == MODE_SWITCH || att.meta.realBoosts) && hasAb(att, {AB("Download"), AB("Intrepid Sword")})) att = withAbility(att, inertAbility());
  if ((mode == MODE_SWITCH_PLAYER || def.meta.realBoosts) && hasAb(def, {AB("Dauntless Shield")})) def = withAbility(def, inertAbility());
  // the post-KO picker reads the stale AI_DATA ability of the fainted mon: a 2-5-hit move is 3 hits, 5 under a stale Skill Link
  if (mv->multihitArr && mode == MODE_SWITCH) o.hits = extra.staleAbility > 0 && extra.staleAbility == AB("Skill Link") ? 5 : 3;
  if (id == "rollout" || id == "iceball") { ov = Ov{}; setBP(480); }   // opts.overrides = {basePower: 480} (replaces)
  if (id == "retaliate" && att.meta.retaliateBoost == 1) { ov = Ov{}; setBP(140); }
  if (id == "stompingtantrum" && extra.lmf) setBP(mv->bp * 2);
  if (mode == MODE_SWITCH && id == "poltergeist" && !def.c.item) { WS ch; ch.hasItem = true; ch.item = IT("Oran Berry"); def = withState(def, ch); }
  const bool aiSide = att.meta.side == 1; const RomD* rm0 = romDOf(id); std::string calcName = moveName;
  auto moveOv = [&](int type, int cat) { ov.type = type; ov.cat = cat; };
  { const int acc = std::max(0, att.c.boosts[B_ACC]) + std::max(0, att.c.boosts[B_EVA]);
    if ((id == "storedpower" || id == "powertrip") && acc) { int pos = 0; for (int s : {ATK, DEF, SPA, SPD, SPE}) pos += std::max(0, att.c.boosts[s]); pos += acc;
      calcName = mv->cat == CAT_PHYS ? "Pound" : "Power Gem"; setBP(20 + 20 * pos); moveOv(mv->type, mv->cat); } }
  if (id == "terrainpulse" && terrain0 && !hasAb(att, {AB("Protean"), AB("Libero")})) {
    const bool own = engineGrounded(att, &f, avv); const int t = terrain0;
    const int ty = own ? (t == TR_ELECTRIC ? TY("Electric") : t == TR_GRASSY ? TY("Grass") : t == TR_MISTY ? TY("Fairy") : TY("Psychic")) : TY("Normal");
    calcName = hasAb(att, {AB("Mega Launcher")}) ? "Dragon Pulse" : "Power Gem"; setBP(2 * mv->bp); moveOv(ty, mv->cat); if (own && !f.terrain) f.terrain = terrain0; }
  if (extra.postKO && id == "expandingforce" && f.terrain == TR_PSYCHIC && calcName == moveName) ov.renamed = true;
  if (id == "pikapapow" || id == "veeveevolley") { calcName = mv->cat == CAT_PHYS ? "Pound" : "Power Gem"; setBP(std::max(1.0, std::floor(10 * dex().sp[att.c.name].friendship / 25.0))); moveOv(mv->type, mv->cat); }
  { static const int P1[] = {EF("COUNTER"), EF("MIRROR_COAT"), EF("METAL_BURST"), EF("OHKO"), EF("BIDE"), EF("SPIT_UP")};
    bool p1 = false; if (rm0) for (int e : P1) if (e > 0 && rm0->effect == e) p1 = true;
    if (id == "naturalgift" && !isBerryName(att.c.item)) { const ItemD& it = dex().it[att.c.item > 0 ? att.c.item : 0]; calcName = "Rock Throw"; setBP(std::max(1, it.oobP)); moveOv(it.oobT, CAT_PHYS); }
    else if (id == "fling" && att.c.item > 0 && dex().it[att.c.item].romFling > 0) { calcName = "Rock Throw"; setBP(dex().it[att.c.item].romFling); moveOv(mv->type, CAT_PHYS); }
    else if (id == "round" && att.meta.partnerRound) { calcName = standIn(mv); setBP(2 * mv->bp); moveOv(mv->type, mv->cat); }
    else if (id == "spitup" && att.meta.stockpile > 0) { calcName = "Power Gem"; setBP(100 * att.meta.stockpile); moveOv(mv->type, CAT_SPEC); }
    else if (rm0 && rm0->power == 1 && (p1 || (id == "fling" && !att.c.item))) { calcName = mv->cat == CAT_SPEC ? "Power Gem" : "Rock Throw"; setBP(1); moveOv(mv->type, status ? CAT_PHYS : mv->cat); } }
  if (id == "beatup") { calcName = "Rock Throw"; setBP(std::floor(dex().sp[att.c.name].bs[ATK] / 10.0) + 5); moveOv(TY("Dark"), CAT_PHYS); }
  if (!calcMoveByName(moveName) && !status && mv->bp) { const RomAI* r = romMove(mv->name); calcName = standIn(mv);
    setBP(hasAb(att, {AB("Sheer Force")}) && r && (r->flags & 0x200) ? (mv->bp * 5325 + 2048) >> 12 : mv->bp); moveOv(mv->type, mv->cat); }
  if (id == "spectralthief") { calcName = "Shadow Claw"; setBP(mv->bp); }
  if (id == "shellsidearm") { calcName = "Sludge Bomb"; setBP(mv->bp); }
  if (id == "photongeyser") { calcName = "Psychic"; setBP(mv->bp); }
  if (hasAb(att, {AB("Protean"), AB("Libero")}) && o.crit) { att = cloneV(att); att.c.ability = 0; }
  else if (hasAb(att, {AB("Protean"), AB("Libero")})) {
    int realType = calcName != moveName && ov.type ? ov.type : 0;
    if (!realType) { const int cm = calcMoveByName(calcName); if (!cm) { b.set("move unknown to the calc"); return d; } CMove p; if (makeMove(cm, MoveOpts{}, p)) { b.set("calc move"); return d; } realType = p.type; }
    const Dyn dy = calcName == moveName ? dynMoveType(att, mv, f) : Dyn{}; if (dy.ok) realType = dy.type;
    const int t1 = att.c.ntypes > 0 ? att.c.types[0] : 0;
    if (dy.ok && realType != t1) { calcName = mv->cat == CAT_SPEC ? "Power Gem" : (mv->flags & F_CONTACT) ? "Pound" : "Rock Throw"; setBP(dy.bp); moveOv(mv->type, mv->cat); }
    if (realType != t1) { if (!t1) { b.set("typeless Protean"); return d; }
      o.effType = realType; ov.type = t1; const int gr = realType < 32 ? dex().gemOf[realType] : 0, g1 = t1 < 32 ? dex().gemOf[t1] : 0;
      if (gr > 0 && att.c.item == gr) { if (!g1) { b.set("typeless Protean"); return d; } att = withItem(att, g1); } else if (g1 > 0 && att.c.item == g1) att = withItem(att, IT("Leftovers")); } }
  const bool power0 = rm0 && rm0->power == 0 && !status;
  if (power0) setBP(0);
  if (id == "magnitude") setBP(1);
  const bool pay = id == "payback" || id == "boltbeak" || id == "fishiousrend";
  if (const int mf = att.meta.movedFirst) {   // the Analytic / Payback turn-order bug
    if (!aiSide && !pay && !hasAb(att, {AB("Analytic")})) {}
    else { const bool you = aiSide ? mf == 1 : mf == 2, none = mf == 3;
      if (hasAb(att, {AB("Analytic")}) && id != "pursuit") {
        const bool lastOK = !(f.doubles && att.meta.battler >= 0) || att.meta.battler == (mf == 1 ? 3 : 2);
        if (you && !none && lastOK) (aiSide ? f.player : f.ai).switching = true; else att = withAbility(att, inertAbility()); }
      if (pay) { const double want = !none && (id == "payback") == you ? 2 * mv->bp : mv->bp; const bool attFaster = aiSpeed(b, att, f) > aiSpeed(b, def, f); setBP((id == "payback" ? !attFaster : attFaster) ? want / 2 : want); } } }
  if (vhas(avv, VB_charge)) { const int tyC = o.effType ? o.effType : ov.type ? ov.type : mv->type; const double bpC = ov.hasBP && ov.bp ? ov.bp : mv->bp;
    if (tyC == TY("Electric") && bpC > 1) setBP(bpC * 2);
    else if (tyC == TY("Electric") && bpC <= 1 && !status) { EDmg e; if (!edamage(b, att, def, calcName, f, o, e)) return d;
      if (toID(calcName) != "electroball") { b.set("Charge with a dynamic base power"); return d; }
      if (e.moveBP > 1) { calcName = mv->cat == CAT_PHYS ? ((mv->flags & F_CONTACT) ? "Spark" : "Fusion Bolt") : "Thunderbolt"; setBP(e.moveBP * 2); } } }
  EDmg e;
  if (power0) { EOpts o2 = o; o2.ov = Ov{}; if (!edamage(b, att, def, calcName, f, o2, e)) return d; for (double& x : e.rolls) x = 0; e.min = e.max = 0; e.minPct = e.maxPct = 0; }
  else { if (!edamage(b, att, def, calcName, f, o, e)) return d;
    const RomAI* r = romMove(mv->name); if (vhas(dv, VB_minimize) && r && (r->flags & 0x2000) && e.max > 0) { EOpts o2 = o; o2.ov.finalX2++; if (!edamage(b, att, def, calcName, f, o2, e)) return d; } }
  d.ok = true; for (int i = 0; i < 16; i++) d.rolls[i] = e.rolls[i]; d.min = e.min; d.max = e.max; d.minPct = e.minPct; d.maxPct = e.maxPct; d.moveType = e.moveType; d.hits = e.hits;
  if (const double* bps = escalating(toID(calcName))) if (d.max > 1) { d.hasHits = true;
    for (int k = 0; k < 3; k++) { EOpts o2 = o; o2.hits = 0; o2.ov.renamed = true; o2.ov.multihit = 0; o2.ov.hasBP = true; o2.ov.bp = bps[k]; EDmg p; if (!edamage(b, att, def, calcName, f, o2, p, true)) { d.ok = false; return d; } for (int i = 0; i < 16; i++) d.hitRolls[k][i] = p.rolls[i]; } }
  if (mv->willCrit && d.max == 0) fillRolls(d, 1);
  if (pbReal || (mode == MODE_SWITCH && extra.staleAbility > 0 && extra.staleAbility == AB("Parental Bond"))) {
    if (id == "seismictoss" || id == "nightshade") fillRolls(d, 2 * d.max);
    if (id == "superfang" || id == "naturesmadness" || id == "ruination") fillRolls(d, std::max(2, (hpRaw(def.c) * 3) >> 2));
    if (id == "dragonrage") fillRolls(d, 80); if (id == "sonicboom") fillRolls(d, 40); }
  if (id == "finalgambit") fillRolls(d, hpRaw(att.c));
  if (((hasAb(def, {AB("Levitate")}) && hasIt(def, {IT("Iron Ball")}) && mv->type == TY("Ground") && id != "thousandarrows") ||
       (hasAb(def, {AB("Wonder Guard")}) && !(aiEffectiveness(mv->type, def, nullptr) > 1))) && d.max > 0 && !(rm0 && rm0->power == 0)) fillRolls(d, 0);
  if (absorbRaw && !rawMB && !(def.c.ability == rawDefAb && rawDefAb) && !status && d.max > 0) fillRolls(d, 1);
  if (absType == TY("Ground") && rawDefAb > 0 && rawDefAb == AB("Levitate") && !rawMB && !status && d.max > 0) fillRolls(d, 1);
  if (rm0 && rm0->power > 0 && d.max == 0) { fillRolls(d, 1); d.minPct = d.maxPct = 100.0 / def.maxHP(); }
  d.crit = o.crit; (void)isIn;
  return d;
}
}  // namespace ai
