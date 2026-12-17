// tool/lib/engine.js damage() / speed() and tool/lib/ai.js viewDamage() (see aidmg.h). Each JS special case is either ported or refused.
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
    if (x > 1 && t == TY("Flying") && f && f->weather == W_STRONGWINDS) x = 1; e *= x; }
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
// ---- engine.js damage(att, def, moveName, f, opts) for the AI view (opts.aiView is always set here)
struct EOpts { bool crit = false, aiFails = false, afterExplosion = false; int effType = 0; bool ovBP = false; int bp = 0, ovType = 0, ovCat = 0; bool ovSet = false; int hits = 0; };
struct EDmg { double rolls[16] = {0}; double min = 0, max = 0, minPct = 0, maxPct = 0; int moveType = 0, hits = 1; };
static bool edamage(Bail& b, const AMon& att, const AMon& def, const std::string& moveName, const AField& f, const EOpts& o, EDmg& out) {
  const std::string id = toID(moveName);
  MoveOpts mo; mo.ability = att.c.ability; mo.item = att.c.item; mo.isCrit = o.crit; if (o.hits > 0) mo.hits = o.hits;   // (engine.js: if (opts.hits) moveOpts.hits)
  if (o.ovSet) { mo.ovBP = o.ovBP; mo.ovBPv = o.bp; mo.ovType = o.ovType; mo.ovCat = o.ovCat; }
  mo.rnbAIView = true; mo.rnbAIFails = o.aiFails; mo.rnbHalveDef = o.afterExplosion; mo.rnbEffType = o.effType;
  if (id == "acrobatics" && !att.c.item) { /* meta.realItem (a mega stone holder): refused by the packer */ }
  if (!(o.ovSet && o.ovBP)) {   // D.romBP(id, baseBP(moveName)): the ROM power where both the ROM and the calc have a fixed BP (> 1) that differs
    const int cm = calcMoveByName(moveName); if (!cm) { b.set("move unknown to the calc"); return false; }
    CMove probe; if (makeMove(cm, MoveOpts{}, probe)) { b.set("calc move"); return false; }
    const RomD* rm = romDOf(id);
    if (rm && rm->power > 1 && probe.bp > 1 && rm->power != probe.bp) { mo.ovBP = true; mo.ovBPv = rm->power; }
  }
  if (id == "present" || id == "magnitude" || id == "triplekick" || id == "tripleaxel" || id == "psywave") { b.set("present / magnitude / triple kick / psywave"); return false; }
  const int cm = calcMoveByName(moveName); if (!cm) { b.set("move unknown to the calc"); return false; }
  CMove mv; if (const char* e = makeMove(cm, mo, mv)) { b.set(e); return false; }
  CField field = makeField(f, att.meta.side == 1);
  Calc cx; CalcResult r = calculate(cx, calcClone(att), calcClone(def), mv, field);
  if (cx.bail) { b.set(cx.bail); return false; }
  // normRolls(r.damage, move)
  double arr[16];
  if (r.kind == 1) for (int i = 0; i < 16; i++) arr[i] = r.fixed;
  else { for (int i = 0; i < 16; i++) arr[i] = r.damage[i]; if (mv.hits > 1) for (int i = 0; i < 16; i++) arr[i] = arr[i] * mv.hits; }
  std::sort(arr, arr + 16);
  // FIXED_DAMAGE (the AI view ignores immunity)
  const std::string mid = dex().mv[mv.name].id;
  if (mid == "superfang" || mid == "naturesmadness" || mid == "ruination") { const double v = std::max(1.0, std::floor(hpRaw(def.c) / 2.0)); for (double& x : arr) x = v; }
  else if (mid == "endeavor") { const double v = std::max(0, hpRaw(def.c) - hpRaw(att.c)); for (double& x : arr) x = v; }
  for (int i = 0; i < 16; i++) out.rolls[i] = arr[i];
  out.min = arr[0]; out.max = arr[15]; out.minPct = 100 * arr[0] / def.maxHP(); out.maxPct = 100 * arr[15] / def.maxHP();
  out.moveType = r.moveType; out.hits = r.hits; return true;
}
static void fillRolls(DView& d, double v) { for (double& x : d.rolls) x = v; d.min = d.max = v; }
DView viewDamage(Bail& b, const AMon& att0, const AMon& def0, const std::string& moveName, const AField& f, int mode, const VExtra& extra) {
  DView d; const MInfo* mv = infoOf(toID(moveName)); if (!mv) return d;
  if (f.doubles) { b.set("doubles field"); return d; }
  AMon att = att0, def = def0;
  if (hpEQ(att.c, 0)) { WS ch; ch.curHP = 1; AMon q = withState(att, ch); q.meta = att.meta; att = q; }
  if (hpEQ(def.c, 0)) { WS ch; ch.curHP = 1; AMon q = withState(def, ch); q.meta = def.meta; def = q; }
  EOpts o; o.afterExplosion = f.afterExplosion; o.aiFails = true;
  const bool rawMB = hasAb(att, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")}); const int rawDefAb = def.c.ability;
  int absType = mv->type;
  if (hasAb(att, {AB("Normalize")})) absType = TY("Normal");
  else if (mv->id == "weatherball") {   // ai.js dynMoveType: the type by the weather (no weather change for an umbrella holder in rain / sun)
    const bool umb = hasIt(att, {IT("Utility Umbrella")});
    absType = f.weather == W_SUN && !umb ? TY("Fire") : f.weather == W_RAIN && !umb ? TY("Water") : f.weather == W_SAND ? TY("Rock") : f.weather == W_HAIL ? TY("Ice") : TY("Normal"); }
  else if (mv->id == "terrainpulse") { b.set("Terrain Pulse"); return d; }
  auto absorbs = [&](int t, int ab) { if (!ab) return false;
    if (t == TY("Fire")) return ab == AB("Flash Fire"); if (t == TY("Water")) return ab == AB("Water Absorb") || ab == AB("Dry Skin") || ab == AB("Storm Drain");
    if (t == TY("Grass")) return ab == AB("Sap Sipper"); if (t == TY("Electric")) return ab == AB("Volt Absorb") || ab == AB("Motor Drive") || ab == AB("Lightning Rod"); return false; };
  const bool absorbRaw = absorbs(absType, rawDefAb);
  if (rawMB) { b.set("Mold Breaker attacker"); return d; }
  if (def.c.item == IT("Eviolite") && dex().sp[def.c.name].name.rfind("Basculin", 0) == 0) { b.set("Eviolite Basculin"); return d; }
  if (hasAb(att, {AB("Parental Bond")})) { b.set("Parental Bond"); return d; }
  if (hasAb(att, {AB("Neutralizing Gas")}) || hasAb(def, {AB("Neutralizing Gas")})) { b.set("Neutralizing Gas"); return d; }
  { const bool lcOn = def.meta.side == 1 ? f.ai.luckyChant : f.player.luckyChant;   // Lucky Chant on the TARGET's side (battler ids 0 / 1 only: singles)
    if (guaranteedCrit(att, def, mv) && !lcOn) o.crit = true; }
  if (att.c.abilityOn && hasAb(att, {AB("Plus"), AB("Minus")}) && mv->cat == CAT_PHYS) { b.set("Plus / Minus"); return d; }
  if (f.magicRoom) { b.set("Magic Room"); return d; }
  if (hasIt(def, {IT("Ring Target")})) { b.set("Ring Target"); return d; }
  if (extra.air && (mv->id == "gust" || mv->id == "twister")) { b.set("Gust / Twister into the air"); return d; }
  if (f.terrain) { b.set("terrain"); return d; }
  if (f.weather > W_HAIL) { b.set("primal weather / snow"); return d; }
  if (f.weather == W_RAIN && (mv->id == "solarbeam" || mv->id == "solarblade") && hasIt(att, {IT("Utility Umbrella")})) { b.set("Solar Beam with an umbrella in rain"); return d; }
  if (((mode == MODE_SWITCH || att.meta.realBoosts) && hasAb(att, {AB("Download"), AB("Intrepid Sword")})) ||
      ((mode == MODE_SWITCH_PLAYER || def.meta.realBoosts) && hasAb(def, {AB("Dauntless Shield")}))) { b.set("Download / Intrepid Sword / Dauntless Shield"); return d; }
  // the post-KO picker reads the stale AI_DATA ability of the fainted mon: a 2-5-hit move is 3 hits, 5 under a stale Skill Link (Parental Bond: refused)
  if (mv->multihitArr && mode == MODE_SWITCH) o.hits = extra.staleAbility == AB("Skill Link") ? 5 : 3;
  if (mode == MODE_SWITCH && extra.staleAbility == AB("Parental Bond")) { b.set("stale Parental Bond (switch view)"); return d; }
  if (mv->id == "rollout" || mv->id == "iceball") { o.ovSet = true; o.ovBP = true; o.bp = 480; o.ovType = 0; o.ovCat = 0; }   // opts.overrides = {basePower: 480} (replaces)
  if (mv->id == "retaliate" && att.meta.retaliateBoost == 1) { o.ovSet = true; o.ovBP = true; o.bp = 140; o.ovType = 0; o.ovCat = 0; }
  if (mv->id == "stompingtantrum" && extra.lmf) { o.ovSet = true; o.ovBP = true; o.bp = mv->bp * 2; }
  if (mode == MODE_SWITCH && mv->id == "poltergeist") { b.set("Poltergeist (switch view)"); return d; }
  const bool aiSide = att.meta.side == 1;
  const RomD* rm0 = romDOf(mv->id);
  std::string calcName = moveName;
  { int acc = std::max(0, att.c.boosts[B_ACC]) + std::max(0, att.c.boosts[B_EVA]);
    if ((mv->id == "storedpower" || mv->id == "powertrip") && acc) {
      int pos = 0; for (int s : {ATK, DEF, SPA, SPD, SPE}) pos += std::max(0, att.c.boosts[s]); pos += acc;
      calcName = mv->cat == CAT_PHYS ? "Pound" : "Power Gem"; o.ovSet = true; o.ovBP = true; o.bp = 20 + 20 * pos; o.ovType = mv->type; o.ovCat = mv->cat; } }
  if (mv->id == "spectralthief" || mv->id == "pikapapow" || mv->id == "veeveevolley" || mv->id == "beatup" || mv->id == "shellsidearm" || mv->id == "photongeyser" || mv->id == "echoedvoice" ||
      mv->id == "round" || mv->id == "spitup" || mv->id == "naturalgift" || mv->id == "fling" || mv->id == "expandingforce") { b.set("special-cased move"); return d; }
  {   // R&B power-1 moves (Counter, Mirror Coat, Metal Burst, OHKO, Bide, Spit Up): the ordinary formula with BP 1 (stand-in)
    static const int P1[] = {EF("COUNTER"), EF("MIRROR_COAT"), EF("METAL_BURST"), EF("OHKO"), EF("BIDE"), EF("SPIT_UP")};
    bool p1 = false; if (rm0 && rm0->power == 1) for (int e : P1) if (e > 0 && rm0->effect == e) p1 = true;
    if (p1) { calcName = mv->cat == CAT_SPEC ? "Power Gem" : "Rock Throw"; o.ovSet = true; o.ovBP = true; o.bp = 1; o.ovType = mv->type; o.ovCat = mv->cat == CAT_STATUS ? CAT_PHYS : mv->cat; }
  }
  if (!calcMoveByName(moveName) && mv->cat != CAT_STATUS && mv->bp) { b.set("move unknown to the calc (stand-in)"); return d; }
  if (hasAb(att, {AB("Protean"), AB("Libero")})) { b.set("Protean / Libero"); return d; }
  const bool power0 = rm0 && rm0->power == 0 && mv->cat != CAT_STATUS;
  if (power0) { o.ovSet = true; o.ovBP = true; o.bp = 0; }
  {   // the Analytic / Payback turn-order bug (att.meta.movedFirst)
    const int mf = att.meta.movedFirst; const bool pay = mv->id == "payback" || mv->id == "boltbeak" || mv->id == "fishiousrend";
    if (mf && !aiSide && !pay && !hasAb(att, {AB("Analytic")})) {}
    else if (mf) {
      const bool you = aiSide ? mf == 1 : mf == 2, none = mf == 3;
      if (hasAb(att, {AB("Analytic")}) && mv->id != "pursuit") { b.set("Analytic"); return d; }
      if (pay) { const int want = !none && (mv->id == "payback") == you ? 2 * mv->bp : mv->bp;
        const bool attFaster = aiSpeed(b, att, f) > aiSpeed(b, def, f); const bool calcDoubles = mv->id == "payback" ? !attFaster : attFaster;
        if (calcDoubles && want % 2) { b.set("fractional Payback base power"); return d; }
        o.ovSet = true; o.ovBP = true; o.bp = calcDoubles ? want / 2 : want; }
    }
  }
  EDmg e;
  if (power0) { EOpts o2 = o; o2.ovSet = false; o2.ovBP = false; if (!edamage(b, att, def, calcName, f, o2, e)) return d; for (double& x : e.rolls) x = 0; e.min = e.max = 0; e.minPct = e.maxPct = 0; }
  else if (!edamage(b, att, def, calcName, f, o, e)) return d;
  d.ok = true; for (int i = 0; i < 16; i++) d.rolls[i] = e.rolls[i]; d.min = e.min; d.max = e.max; d.minPct = e.minPct; d.maxPct = e.maxPct; d.moveType = e.moveType; d.hits = e.hits;
  if (mv->willCrit && d.max == 0) fillRolls(d, 1);
  if (mv->id == "finalgambit") fillRolls(d, hpRaw(att.c));
  if (((hasAb(def, {AB("Levitate")}) && hasIt(def, {IT("Iron Ball")}) && mv->type == TY("Ground") && mv->id != "thousandarrows") ||
       (hasAb(def, {AB("Wonder Guard")}) && !(aiEffectiveness(mv->type, def, nullptr) > 1))) && d.max > 0 && !(rm0 && rm0->power == 0)) fillRolls(d, 0);
  if (absorbRaw && !rawMB && !(def.c.ability == rawDefAb && rawDefAb) && mv->cat != CAT_STATUS && d.max > 0) fillRolls(d, 1);
  if (absType == TY("Ground") && rawDefAb == AB("Levitate") && rawDefAb > 0 && !rawMB && mv->cat != CAT_STATUS && d.max > 0) fillRolls(d, 1);
  if (rm0 && rm0->power > 0 && d.max == 0) { fillRolls(d, 1); d.minPct = d.maxPct = 100.0 / def.maxHP(); d.realZero = true; }
  d.crit = o.crit;
  return d;
}
}  // namespace ai
