// tool/lib/ai.js scoreMoves (exact) for singles: setup, the reached CheckBadMove / CheckViability rules, the ROM flag pipeline and the exact
// enumeration of tool/lib/aiexact.js (see aiscore.h). Function names and order follow the JS; every rule the port does not cover refuses.
#include "aiscore.h"
#include "hptrack.h"
#include <algorithm>
#include <cmath>
#include <functional>
#include <initializer_list>
#include <utility>
#include <vector>

namespace ai {
#define X(n) #n,
const char* const AI_VOL_NAMES[VB_COUNT] = {AI_VOL_LIST(X)};
#undef X
thread_local HPTrack* HPT = nullptr;   // hptrack.h: the HP box of the computation running on this thread (null: none)
namespace {
// ---------------------------------------------------------------- the explorer (aiexact.js explore): depth first, a trial replayed per leaf
struct Explorer {
  struct Ch { int k; double w; };
  std::vector<std::vector<Ch>> stack; std::vector<Ch> prefix; size_t pos = 0; double w = 1;
  int take(const double* ws, int n) {
    if (pos < prefix.size()) { const Ch& c = prefix[pos++]; w *= c.w; return c.k; }
    for (int k = n - 1; k >= 1; k--) { std::vector<Ch> p(prefix.begin(), prefix.begin() + pos); p.push_back({k, ws[k]}); stack.push_back(std::move(p)); }
    prefix.resize(pos); prefix.push_back({0, ws[0]}); pos++; w *= ws[0]; return 0;
  }
  bool below(double p) {   // rBelow(p)
    if (p >= 1) { double o[1] = {1}; take(o, 1); return true; }
    if (p <= 0) { double o[1] = {1}; take(o, 1); return false; }
    double o[2] = {p, 1 - p}; return take(o, 2) == 0;
  }
  int index(int n) { double o[16]; for (int k = 0; k < n; k++) o[k] = 1.0 / n; return take(o, n); }   // rIndex(n), n <= 4 here
};
inline bool chance(Explorer& X, double p) { return p >= 1 ? true : p <= 0 ? false : X.below(p); }   // ai.js chance(p)

struct Entry {   // aiMoveEntry(): one AI move as the ROM's AI sees it
  std::string name, label, id; const MInfo* info = nullptr; int priority = 0; bool hasDmg = false; DView dmg; const RomAI* rm = nullptr;
  bool hasSim = false; double sim[16] = {0}; double eff = 1; int slotEff0 = -1;   // -1 undefined
  int rmPowerOr(int d) const { return rm ? rm->power : d; } int rmEffect() const { return rm ? rm->effect : 0; }
};
struct Threat { double best = 0; int bestMove = -1; bool random = false; };   // (ai.js threat.ko / twoHKO: thrKO / thrTwo, read where used)
struct WSF { double p0 = 0, p1 = 0, p2 = 0; };
struct Ctx {
  AMon ai, player; const SState* st; const AField* f; bool aiFaster = false; WSF wsf; Threat threat; bool incap = false, hasPhys = false, hasSpec = false;
  std::vector<Entry> mvs; int aiCanKO = -1; Bail* b;
};
// ---------------------------------------------------------------- small helpers (ai.js)
bool holdOn(const AMon& p) { return !p.meta.itemOff && !hasAb(p, {AB("Klutz")}); }
bool sashOrSturdy(const AMon& d) { return (hasAb(d, {AB("Sturdy")}) || (hasIt(d, {IT("Focus Sash")}) && holdOn(d))) && hpEQ(d.c, d.maxHP()); }   // (the HP test last: the same boolean)
bool sashSturdyFull(const AMon& p) { return ((hasIt(p, {IT("Focus Sash")}) && holdOn(p)) || hasAb(p, {AB("Sturdy")})) && hpEQ(p.c, p.maxHP()); }
bool moldBreaker(const AMon& p) { return hasAb(p, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")}); }
int stageOf(const AMon& p, int s) { return p.c.boosts[s]; }   // boosts by stat; accuracy/evasion: B_ACC / B_EVA
bool canRise(const AMon& p, int s) { return hasAb(p, {AB("Contrary")}) ? stageOf(p, s) > -6 : stageOf(p, s) < 6; }
bool belowPlus2(const AMon& p, int s) { return hasAb(p, {AB("Contrary")}) ? stageOf(p, s) > -2 : stageOf(p, s) < 2; }
int fieldPriority(const MInfo* info, const AMon& user, const AField& f) {   // ai.js fieldInfo(info, user, f).priority
  int pr = info->priority; (void)f;
  if (hasAb(user, {AB("Gale Wings")}) && info->type == TY("Flying")) pr += 1;
  if (hasAb(user, {AB("Prankster")}) && info->cat == CAT_STATUS) pr += 1;
  if (hasAb(user, {AB("Triage")}) && (info->flags & F_HEAL)) pr += 3;
  return pr;   // (Grassy Glide in Grassy Terrain: terrain refused by the caller)
}
bool engineGrounded(const AMon& p, const AField& f) {   // (no volatiles here: the caller refuses them)
  if (f.gravity || hasIt(p, {IT("Iron Ball")})) return true;
  if (hasIt(p, {IT("Air Balloon")}) || hasAb(p, {AB("Levitate")}) || hasTy(p, TY("Flying"))) return false;
  return true;
}
void fixMoveCats(AMon& p) { for (int i = 0; i < p.nmoves; i++) { const MInfo* inf = infoOf(p.moves[i].key); if (inf && inf->cat && p.moves[i].cat != inf->cat) p.moves[i].cat = inf->cat; } }
int aiMoveType(const Entry& m, const AMon& att) { (void)att; return m.hasDmg && m.dmg.moveType ? m.dmg.moveType : (m.info ? m.info->type : 0); }   // (Protean / Libero refused)
// ---------------------------------------------------------------- speed and threat
bool aiIsFaster(Ctx& c) { const int sa = aiSpeed(*c.b, c.ai, *c.f), sp = aiSpeed(*c.b, c.player, *c.f); if (c.f->trickRoom) return sa <= sp; return sa >= sp; }
WSF aiStrikesFirst(Ctx& c) {
  const AMon &ai = c.ai, &pl = c.player;
  auto custap = [](const AMon& p, const AMon& o) { return hasIt(p, {IT("Custap Berry")}) && !hasAb(p, {AB("Klutz")}) && !hasAb(o, {AB("Unnerve"), AB("As One (Glastrier)"), AB("As One (Spectrier)"), AB("As One")}) &&
    hpGT(p.c, 0) && (hpLE(p.c, (int)std::floor(p.maxHP() / 4.0)) || (hasAb(p, {AB("Gluttony")}) && hpLE(p.c, (int)std::floor(p.maxHP() / 2.0)))); };
  const bool ca = custap(ai, pl), cp = custap(pl, ai);
  if (ca && !cp) return {1, 0, 0}; if (cp && !ca) return {0, 1, 0};
  auto lag = [](const AMon& p) { return hasIt(p, {IT("Lagging Tail"), IT("Full Incense")}); };
  if (lag(pl) && !lag(ai)) return {1, 0, 0}; if (lag(ai) && !lag(pl)) return {0, 1, 0};
  auto stall = [](const AMon& p) { return hasAb(p, {AB("Stall")}); };
  if (stall(pl) && !stall(ai)) return {1, 0, 0}; if (stall(ai) && !stall(pl)) return {0, 1, 0};
  const int sa = aiSpeed(*c.b, ai, *c.f), sp = aiSpeed(*c.b, pl, *c.f); const bool tr = c.f->trickRoom;
  if (sa == sp) return tr ? WSF{0, 0.5, 0.5} : WSF{0.5, 0, 0.5};
  const bool aiFirst = tr ? sa < sp : sa > sp; return aiFirst ? WSF{1, 0, 0} : WSF{0, 1, 0};
}
Threat playerThreat(Ctx& c) {
  const AMon &pl = c.player, &ai = c.ai; const SState& st = *c.st; Threat t;
  std::vector<double> vs; std::vector<int> names; std::vector<bool> crits; std::vector<std::pair<double, double>> mm;
  for (int s = 0; s < pl.nmoves; s++) {
    const AMove& m = pl.moves[s];
    if (m.cat == CAT_STATUS && m.key != "naturepower") continue;
    if (m.key == "belch" && !st.playerAteBerry) continue;
    if (st.nPlayerPP >= 0 && s < st.nPlayerPP && st.playerPP[s] == 0) continue;
    { const RomAI* r = romMove(m.name); if (r && r->effect == EF("PLACEHOLDER")) continue; }
    if (m.key == "naturepower") { c.b->set("Nature Power (player)"); return t; }
    VExtra x; DView d = viewDamage(*c.b, pl, ai, m.name, *c.f, MODE_BATTLE, x); if (c.b->why) return t;
    if (!d.ok) continue;
    if (d.max == 0) { const RomAI* r = romMove(m.name); if (r && r->power > 0) d.max = 1; }
    vs.push_back(d.max); names.push_back(s); crits.push_back(d.crit); mm.push_back({d.rolls[0], d.rolls[15]});
  }
  double best = 0; int bm = -1; for (size_t k = 0; k < vs.size(); k++) if (vs[k] > best) { best = vs[k]; bm = names[k]; }
  t.best = best; t.bestMove = bm;
  for (size_t k = 0; k < vs.size(); k++) if (crits[k] && mm[k].first != mm[k].second) t.random = true;
  return t;
}
bool isIncapacitated(const AMon& p, const SState& st) {
  if (p.c.status == ST_SLP) return true;
  if (p.c.status == ST_FRZ) { static const char* T[] = {"flareblitz", "flamewheel", "sacredfire", "fusionflare", "scald", "steameruption", "burnup", "pyroball", "scorchingsands"};
    for (int i = 0; i < p.nmoves; i++) for (const char* x : T) if (p.moves[i].key == x) return false; return true; }
  return st.playerRecharging || st.playerTruantLoafing;
}
// ---------------------------------------------------------------- one AI move (aiMoveEntry)
Entry aiMoveEntry(Ctx& c, const std::string& label) {
  Entry m; m.label = label; m.name = label;
  if (toID(label) == "naturepower") { c.b->set("Nature Power"); return m; }
  m.info = infoOf(toID(m.name)); m.id = toID(m.name);
  if (m.info) m.priority = fieldPriority(m.info, c.ai, *c.f);
  if (m.info && m.info->cat != CAT_STATUS) { VExtra x; x.lmf = c.st->aiLastMoveFailed; if (vhas(c.st->plVol, VB_fly)) x.semi = VB_fly; else if (vhas(c.st->plVol, VB_bounce)) x.semi = VB_bounce; m.dmg = viewDamage(*c.b, c.ai, c.player, m.name, *c.f, MODE_BATTLE, x); m.hasDmg = m.dmg.ok; }
  if (m.id == "stompingtantrum" && !c.st->lmfDefined && c.st->aiLastMove) { c.b->set("Stomping Tantrum without the LMF flag"); return m; }
  m.rm = romMove(m.name);
  if (m.info && m.info->cat != CAT_STATUS && m.hasDmg) { m.hasSim = true; for (int i = 0; i < 16; i++) m.sim[i] = m.rm && m.rm->power == 0 ? 0 : std::max(1.0, m.dmg.rolls[i]); }
  if (m.info) { const int ty = aiMoveType(m, c.ai); m.eff = aiEffectiveness(ty, c.player, c.f); }
  return m;
}
// ---------------------------------------------------------------- immunities (ai.js typeImmune / abilityImmune / aiEffZero / slotEffects)
bool abilityImmune(const Entry& m, const Ctx& c) {
  if (moldBreaker(c.ai)) return false; const int t = aiMoveType(m, c.ai); const AMon& p = c.player;
  if (t == TY("Ground")) return hasAb(p, {AB("Levitate")}); if (t == TY("Fire")) return hasAb(p, {AB("Flash Fire")});
  if (t == TY("Water")) return hasAb(p, {AB("Water Absorb"), AB("Dry Skin"), AB("Storm Drain")}); if (t == TY("Grass")) return hasAb(p, {AB("Sap Sipper")});
  if (t == TY("Electric")) return hasAb(p, {AB("Volt Absorb"), AB("Motor Drive"), AB("Lightning Rod")}); return false;
}
bool typeImmune(const Entry& m, const Ctx& c) {
  if (!m.info) return false; const AMon &ai = c.ai, &pl = c.player; const int type = aiMoveType(m, ai);
  if (type <= 0) return false;
  double e = 1;
  for (int i = 0; i < pl.c.ntypes; i++) { const int t = pl.c.types[i]; double x = typeEff(type, t);
    if (x == 0 && t == TY("Ghost") && (type == TY("Normal") || type == TY("Fighting")) && hasAb(ai, {AB("Scrappy"), AB("Mind's Eye")})) x = 1;
    if (x == 0 && t == TY("Flying") && type == TY("Ground") && (m.id == "thousandarrows" || c.f->gravity || (hasIt(pl, {IT("Iron Ball")}) && holdOn(pl)))) x = 1;
    if (x == 0 && t == TY("Ghost") && m.id == "glare") x = 1;
    e *= x; }
  if (m.id == "sheercold" && hasTy(pl, TY("Ice"))) e = 0;
  { const RomAI* r = m.rm ? m.rm : romMove(m.name); const int pw = r ? r->power : 0;
    if (e > 0 && e <= 1 && hasAb(pl, {AB("Wonder Guard")}) && pw > 0) e = 0; }
  if (e != 0 && !std::isnan(e) && type == TY("Ground") && m.id != "thousandarrows" && !engineGrounded(pl, *c.f)) e = 0;   // (JS `e &&`: NaN is falsy)
  return e == 0;
}
bool romEffZero(const Entry& m, const Ctx& c) { return m.info && m.info->cat != CAT_STATUS && (abilityImmune(m, c) || typeImmune(m, c)); }
bool aiEffZero(const Entry& m, const Ctx& c) { return m.slotEff0 >= 0 ? m.slotEff0 != 0 : romEffZero(m, c); }
void slotEffects(Ctx& c, const std::vector<bool>& unusable) {
  bool residue = true; double residueVal = 0;
  for (size_t i = 0; i < c.mvs.size(); i++) { Entry& m = c.mvs[i]; const int pw = m.rm ? m.rm->power : 0;
    if (unusable[i]) { m.slotEff0 = 1; continue; }
    if (pw > 0 || m.id == "naturepower") { residue = typeImmune(m, c); residueVal = residue ? 0 : m.eff; m.slotEff0 = (residue || abilityImmune(m, c)) ? 1 : 0; }
    else { m.slotEff0 = residue ? 1 : 0; m.eff = residueVal; } }
}
// ---------------------------------------------------------------- CheckMoveLimitations (moveUnusable)
bool moveUnusable(const Entry& m, const Ctx& c) {
  const AMon& ai = c.ai; const SState& st = *c.st;
  if (m.id == "belch" && !st.aiAteBerry) return true;
  if (m.id == "stuffcheeks") { const std::string& n = dex().it[ai.c.item].name; if (!(ai.c.item && n.size() >= 5 && n.compare(n.size() - 5, 5, "Berry") == 0)) return true; }
  const bool itemOn = !(hasAb(ai, {AB("Klutz")}) || c.f->magicRoom);
  const MInfo* slotInfo = m.info;   // (label == name: Nature Power refused)
  if (itemOn && hasIt(ai, {IT("Assault Vest")}) && slotInfo && slotInfo->cat == CAT_STATUS && m.id != "mefirst") return true;
  if (c.f->gravity && m.info && (m.info->flags & F_GRAVITY)) return true;
  { const RomAI* r = romMove(m.label); if (r && r->effect == EF("PLACEHOLDER")) return true; }
  return false;
}
// ---------------------------------------------------------------- CheckBadMove (generic part + the ported effect cases)
struct Bad { int d = 0; bool zero = false; int rand = 0; bool has = false; };   // rand 1: Sucker Punch (rBelow(128/255) ? -20 : 0)
bool aiCanSleepP(const AMon& p, const AField& f, const ASide& side) {
  (void)side;
  const bool prot = (hasAb(p, {AB("Flower Veil")}) && hasTy(p, TY("Grass"))) || (hasAb(p, {AB("Leaf Guard")}) && (f.weather == W_SUN || f.weather == W_HARSHSUN)) ||
    (hasAb(p, {AB("Shields Down")}) && p.c.name == SP("Minior-Meteor"));
  return !(hasAb(p, {AB("Insomnia"), AB("Vital Spirit")}) || p.c.status || f.terrain == TR_ELECTRIC || f.terrain == TR_MISTY || prot);
}
bool thrKO(const Ctx& c) { return hpLE(c.ai.c, c.threat.best) && !sashOrSturdy(c.ai); }   // threat.ko: best >= the AI's HP, no Sash / Sturdy at full HP
bool thrTwo(const Ctx& c) { return hpLE(c.ai.c, c.threat.best * 2); }                  // threat.twoHKO
bool koGuard(const Ctx& c) { return hpLE(c.ai.c, c.threat.best) && !sashSturdyFull(c.ai); }
struct Row { bool cond; int v; bool stop; };
Bad accRows(const std::vector<Row>& rows) { Bad r; int d = 0; for (const Row& x : rows) if (x.cond) { d += x.v; if (x.stop) break; } if (d) { r.d = d; r.has = true; } return r; }
Bad one(bool cond, int v) { Bad r; if (cond) { r.d = v; r.has = true; } return r; }
Bad setupCase(const Ctx& c, std::initializer_list<int> stats) {
  std::vector<Row> rows; for (int s : stats) rows.push_back({!canRise(c.ai, s), -20, false});
  if (koGuard(c)) rows.push_back({true, -20, false});
  else if (hpLE(c.ai.c, c.threat.best)) return accRows(rows);
  rows.push_back({hasAb(c.player, {AB("Unaware")}), -20, false});
  return accRows(rows);
}
std::vector<Row> healRows(const Ctx& c, int pct = 85, int pen = -6) {
  const bool full = hpEQ(c.ai.c, c.ai.maxHP()); const int mx = c.ai.maxHP();
  return {{full, -20, true}, {!full && hpMono(c.ai.c, [mx, pct](int h) { return (int)std::floor(100.0 * h / mx) >= pct; }), pen, false}};
}
bool subBlocks(const Ctx& c, const Entry& m) { return vhas(c.st->plVol, VB_substitute) && !(m.rm && (m.rm->flags & MF_SOUND)) && !hasAb(c.ai, {AB("Infiltrator")}); }   // DoesSubstituteBlockMove
bool cbmEffect(Ctx& c, const Entry& m, const RomAI& rm, Bad& r) {   // false = an effect case the port does not have
  const int e = rm.effect;
  if (e == EF("SLEEP")) { r = one(!aiCanSleepP(c.player, *c.f, c.f->player) || subBlocks(c, m), -20); return true; }
  if (e == EF("ATTACK_UP") || (e == EF("ATTACK_UP_HIT") && rm.chance == 100)) {
    std::vector<Row> rows; bool phys = false; for (int i = 0; i < c.ai.nmoves; i++) if (c.ai.moves[i].cat == CAT_PHYS) phys = true;
    rows.push_back({!canRise(c.ai, ATK) || !phys, -20, false}); if (!rows[0].cond) rows.push_back({!belowPlus2(c.ai, ATK), -5, false});
    if (koGuard(c)) rows.push_back({true, -20, false}); r = accRows(rows); return true; }
  if (e == EF("ATTACK_UP_HIT")) return true;   // (chance < 100: no case)
  if (e == EF("ATTACK_SPATK_UP")) { r = setupCase(c, {ATK, SPA}); return true; }
  if (e == EF("FAKE_OUT")) { r = one(!c.st->aiFirstTurn, -50); return true; }
  if (e == EF("REST")) { std::vector<Row> rows = {{!aiCanSleepP(c.ai, *c.f, c.f->ai), -20, false}}; for (auto& x : healRows(c)) rows.push_back(x); r = accRows(rows); return true; }
  if (e == EF("MORNING_SUN") || e == EF("SYNTHESIS") || e == EF("MOONLIGHT") || e == EF("RESTORE_HP") || e == EF("SOFTBOILED") || e == EF("ROOST")) { r = accRows(healRows(c)); return true; }
  if (e == EF("SUBSTITUTE")) {
    if (vhas(c.st->aiVol, VB_substitute) || hasAb(c.player, {AB("Infiltrator")})) { r = one(true, -20); return true; }
    const int mx = c.ai.maxHP(); if (hpMono(c.ai.c, [mx](int h) { return (int)std::floor(100.0 * h / mx) <= 50; })) { r = one(true, -20); return true; }
    bool snd = false; for (int i = 0; i < c.player.nmoves; i++) { const RomAI* x = romMove(c.player.moves[i].name); if (x && (x->flags & MF_SOUND)) snd = true; }
    r = one(snd, -8); return true; }
  if (e == EF("SUCKER_PUNCH")) { if (c.st->aiLastMove && dex().mv[c.st->aiLastMove].id == "suckerpunch") { r.d = 0; r.rand = 1; r.has = true; } return true; }
  // damaging effects with no CheckBadMove case in ai.js (CBM_EFFECT has no entry for them)
  static const int NONE[] = {EF("HIT"), EF("ALL_STATS_UP_HIT"), EF("STORED_POWER"), EF("SPEED_DOWN_HIT"), EF("FLINCH_HIT"), EF("PURSUIT"), EF("RETALIATE"), EF("ABSORB"),
    EF("STOMPING_TANTRUM"), EF("INCINERATE"), EF("PARALYZE_HIT"), EF("DEFENSE_DOWN_HIT"), EF("BRICK_BREAK"), EF("FREEZE_HIT"), EF("HIDDEN_POWER"), EF("SUPERPOWER"),
    EF("SMACK_DOWN"), EF("SPECIAL_ATTACK_DOWN_HIT"), EF("SPECIAL_DEFENSE_DOWN_HIT"), EF("KNOCK_OFF"), EF("LOW_KICK"), EF("BURN_HIT"), EF("POISON_HIT"), EF("ATTACK_DOWN_HIT"),
    EF("CONFUSE_HIT"), EF("HIGH_CRITICAL"), EF("RECOIL_25"), EF("RECOIL_33"), EF("RECOIL_50"), EF("DOUBLE_HIT"), EF("MULTI_HIT"), EF("ACCURACY_DOWN_HIT"),
    EF("PRIORITY"), EF("ALWAYS_HIT"), EF("VITAL_THROW"), EF("FACADE"), EF("SPECIAL_DEFENSE_DOWN_HIT_2"),
    EF("PAY_DAY"), EF("GUST"), EF("RECOIL_IF_MISS"), EF("RAMPAGE"), EF("SOLAR_BEAM"), EF("THUNDER"), EF("EARTHQUAKE"), EF("RAGE"), EF("TRI_ATTACK"), EF("SUPER_FANG"), EF("FLAIL"), EF("FALSE_SWIPE"), EF("FURY_CUTTER"), EF("DEFENSE_UP_HIT"), EF("RAPID_SPIN"), EF("TWISTER"), EF("UPROAR"), EF("FOCUS_PUNCH"), EF("SMELLINGSALT"), EF("REVENGE"), EF("ERUPTION"), EF("POISON_FANG"), EF("WEATHER_BALL"), EF("OVERHEAT"), EF("SKY_UPPERCUT"), EF("RECOIL_33_STATUS"), EF("WAKE_UP_SLAP"), EF("HAMMER_ARM"), EF("GYRO_BALL"), EF("BRINE"), EF("FEINT"), EF("BUG_BITE"), EF("HIT_ESCAPE"), EF("CLOSE_COMBAT"), EF("PAYBACK"), EF("ASSURANCE"), EF("PUNISHMENT"), EF("FLINCH_STATUS"), EF("PSYSHOCK"), EF("VENOSHOCK"), EF("ALWAYS_CRIT"), EF("FLAME_BURST"), EF("HEAT_CRASH"), EF("ELECTRO_BALL"), EF("FOUL_PLAY"), EF("SCALD"), EF("HEX"), EF("ACROBATICS"), EF("BULLDOZE"), EF("HURRICANE"), EF("V_CREATE"), EF("FUSION_COMBO"), EF("FREEZE_DRY"), EF("DEFENSE_UP2_HIT"), EF("HIT_PREVENT_ESCAPE"), EF("THROAT_CHOP"), EF("PLASMA_FISTS"), EF("BODY_PRESS"), EF("GRAV_APPLE"), EF("STEEL_BEAM"), EF("LASH_OUT"), EF("DYNAMAX_DOUBLE_DMG"), EF("SNIPE_SHOT"), EF("JAW_LOCK"), EF("BOLT_BEAK"), EF("SONICBOOM"), EF("DRAGON_RAGE"), EF("SCALE_SHOT"), EF("TRIPLE_KICK")};
  for (int x : NONE) if (x > 0 && e == x) return true;
  return false;
}
Bad checkBadMove(Ctx& c, const Entry& m) {
  const AMon &ai = c.ai, &pl = c.player; Bad none;
  if (!m.rm) { c.b->set("move without a ROM entry"); return none; }
  const RomAI& rm = *m.rm; const int eff = rm.effect, fl = rm.flags, tgt = rm.target; const bool status = rm.split == 2; const int type = aiMoveType(m, ai);
  const int prio = m.priority;
  static const std::vector<int> STAT_LOWERING = {EF("ATTACK_DOWN"), EF("DEFENSE_DOWN"), EF("SPEED_DOWN"), EF("SPECIAL_ATTACK_DOWN"), EF("SPECIAL_DEFENSE_DOWN"), EF("ACCURACY_DOWN"),
    EF("EVASION_DOWN"), EF("ATTACK_DOWN_2"), EF("DEFENSE_DOWN_2"), EF("SPEED_DOWN_2"), EF("SPECIAL_ATTACK_DOWN_2"), EF("SPECIAL_DEFENSE_DOWN_2"), EF("ACCURACY_DOWN_2"), EF("EVASION_DOWN_2")};
  static const std::vector<int> NONVOL = {EF("SLEEP"), EF("TOXIC"), EF("POISON"), EF("PARALYZE"), EF("WILL_O_WISP"), EF("YAWN")};
  static const std::vector<int> SLEEP_EFF = {EF("SLEEP"), EF("YAWN"), EF("DARK_VOID")};
  auto in = [](const std::vector<int>& v, int e) { if (e <= 0) return false; for (int x : v) if (x == e) return true; return false; };
  const bool ignoreAb = moldBreaker(ai) || m.id == "moongeistbeam" || m.id == "sunsteelstrike" || m.id == "photongeyser";
  if (!(tgt & 0x10)) {
    if ((fl & MF_POWDER) && (hasTy(pl, TY("Grass")) || hasAb(pl, {AB("Overcoat")}))) return one(true, -20);
    if (type == TY("Ground") && !engineGrounded(pl, *c.f) && (hasAb(pl, {AB("Levitate")}) && ignoreAb) && m.id != "thousandarrows") return one(true, -20);
    if ((c.st->plVol & (vbit(VB_fly) | vbit(VB_bounce))) && !(fl & MF_INAIR) && eff != EF("SEMI_INVULNERABLE") && c.aiFaster) return one(true, -20);   // romSemiInvulnerable
    if (!status && aiEffZero(m, c)) return one(true, -20);
    if (!ignoreAb) {
      const int ab = pl.c.ability; int pen = 0;   // 0 none, 1 = -20, 2 = -40, 3 = zero
      if (ab == AB("Magic Guard")) pen = (eff == EF("LEECH_SEED") || eff == EF("TOXIC") || eff == EF("POISON") || eff == EF("WILL_O_WISP") || (eff == EF("CURSE") && hasTy(ai, TY("Ghost")))) ? 1 : 0;
      else if (ab == AB("Volt Absorb") || ab == AB("Lightning Rod") || ab == AB("Motor Drive")) pen = type == TY("Electric") ? 1 : 0;
      else if (ab == AB("Water Absorb") || ab == AB("Dry Skin") || ab == AB("Storm Drain")) pen = type == TY("Water") ? 1 : 0;
      else if (ab == AB("Flash Fire")) pen = type == TY("Fire") ? 1 : 0;
      else if (ab == AB("Wonder Guard")) pen = 3;
      else if (ab == AB("Sap Sipper")) pen = type == TY("Grass") ? 1 : 0;
      else if (ab == AB("Soundproof")) pen = (fl & MF_SOUND) ? 1 : 0;
      else if (ab == AB("Bulletproof")) pen = (fl & MF_BALLISTIC) ? 1 : 0;
      else if (ab == AB("Queenly Majesty") || ab == AB("Dazzling")) pen = (prio > 0 && !(tgt & 0x50)) ? 1 : 0;
      else if (ab == AB("Aroma Veil")) pen = (m.id == "encore" || m.id == "disable" || m.id == "attract" || m.id == "taunt" || m.id == "torment" || m.id == "healblock") ? 1 : 0;
      else if (ab == AB("Sweet Veil")) pen = in(SLEEP_EFF, eff) ? 1 : 0;
      else if (ab == AB("Flower Veil")) pen = (hasTy(pl, TY("Grass")) && (in(NONVOL, eff) || in(STAT_LOWERING, eff))) ? 1 : 0;
      else if (ab == AB("Magic Bounce")) pen = (fl & MF_MAGICCOAT) ? 1 : 0;
      else if (ab == AB("Contrary")) pen = in(STAT_LOWERING, eff) ? 1 : 0;
      else if (ab == AB("Clear Body") || ab == AB("White Smoke") || ab == AB("Full Metal Body")) pen = (in(STAT_LOWERING, eff) || eff == EF("PARTING_SHOT")) ? 1 : 0;
      else if (ab == AB("Hyper Cutter")) pen = ((eff == EF("ATTACK_DOWN") || eff == EF("ATTACK_DOWN_2")) && !(m.id == "playnice" || m.id == "nobleroar" || m.id == "tearfullook" || m.id == "venomdrench")) ? 1 : 0;
      else if (ab == AB("Keen Eye")) pen = (eff == EF("ACCURACY_DOWN") || eff == EF("ACCURACY_DOWN_2")) ? 1 : 0;
      else if (ab == AB("Big Pecks")) pen = (eff == EF("DEFENSE_DOWN") || eff == EF("DEFENSE_DOWN_2")) ? 1 : 0;
      else if (ab == AB("Defiant") || ab == AB("Competitive")) pen = in(STAT_LOWERING, eff) ? 1 : 0;
      else if (ab == AB("Comatose")) pen = in(NONVOL, eff) ? 1 : 0;
      else if (ab == AB("Shields Down")) pen = (in(NONVOL, eff) && hasAb(ai, {AB("Shields Down")}) && ai.c.name == SP("Minior-Meteor")) ? 1 : 0;
      else if (ab == AB("Leaf Guard")) pen = (in(NONVOL, eff) && (c.f->weather == W_SUN || c.f->weather == W_HARSHSUN) && !(hasAb(ai, {AB("Cloud Nine"), AB("Air Lock")}) || hasAb(pl, {AB("Cloud Nine"), AB("Air Lock")}))) ? 1 : 0;
      else if (ab == AB("Shield Dust")) pen = ((eff == EF("FAKE_OUT") && m.id != "firstimpression") || m.id == "nuzzle") ? 2 : 0;
      else if (ab == AB("Inner Focus")) pen = (eff == EF("FAKE_OUT") && m.id != "firstimpression") ? 2 : 0;
      if (pen == 3) { if (!(m.eff > 1)) { Bad z; z.zero = true; z.has = true; return z; } }
      else if (pen) return one(true, pen == 2 ? -40 : -20);
    }
    if (hasAb(ai, {AB("Prankster")}) && hasTy(pl, TY("Dark")) && status && !(tgt & 0x50)) return one(true, -20);
  }
  if (!(hasAb(ai, {AB("Cloud Nine"), AB("Air Lock")}) || hasAb(pl, {AB("Cloud Nine"), AB("Air Lock")}))) {
    const int w = c.f->weather;
    if ((w == W_HEAVYRAIN || w == W_HARSHSUN || w == W_STRONGWINDS) && (m.id == "raindance" || m.id == "sunnyday" || m.id == "sandstorm" || m.id == "hail")) return one(true, -20);
    if (!status && w == W_HARSHSUN && type == TY("Water")) return one(true, -20);
    if (!status && w == W_HEAVYRAIN && type == TY("Fire")) return one(true, -20);
  }
  Bad r; if (!cbmEffect(c, m, rm, r)) { c.b->set("CheckBadMove effect case not ported"); return none; }
  return r;
}
// ---------------------------------------------------------------- CheckViability (staticScoreInner) for the ported moves
enum { XK_CONST = 0, XK_RND, XK_CHANCE };
struct XRule { int kind; double p; int a, b; };
enum { FR_NONE = 0, FR_SLOW, FR_SLEEP, FR_RECOVER, FR_REST, FR_SUB };
struct SScore {
  bool unusable = false; Bad bad;
  bool hasFixed = false; int fixed = 0; int fixRand = FR_NONE; double fixP = 0; int fixH = 0; double recPct = 0.5; bool restCures = false;
  bool hasNonHighest = false; int nonHighest = 0; bool hasExtra = false; bool pursuit = false; std::vector<XRule> extras;
};
bool aiCanKO(Ctx& c) {
  if (c.aiCanKO >= 0) return c.aiCanKO != 0;
  bool k = false;
  for (const Entry& m : c.mvs) { if (!m.hasDmg) continue; if (m.rm && m.rm->power == 0) continue; if (moveUnusable(m, c)) continue;
    if (hpLE(c.player.c, std::max(1.0, m.dmg.max))) { k = true; break; } }
  c.aiCanKO = k ? 1 : 0; return k;
}
bool hasEffectMove(const AMon& p, int eff) { for (int i = 0; i < p.nmoves; i++) { const RomAI* r = romMove(p.moves[i].name); if (r && r->effect == eff && eff > 0) return true; } return false; }
int sleepHelp(Ctx& c, const Entry& m) {
  if (aiCanKO(c) || !aiCanSleepP(c.player, *c.f, c.f->player) || subBlocks(c, m)) return 0;
  bool hex = false; for (int i = 0; i < c.ai.nmoves; i++) if (c.ai.moves[i].key == "hex") hex = true;
  return 1 + ((hasEffectMove(c.ai, EF("DREAM_EATER")) || hasEffectMove(c.ai, EF("NIGHTMARE"))) && !(hasEffectMove(c.player, EF("SNORE")) || hasEffectMove(c.player, EF("SLEEP_TALK"))) ? 1 : 0) + (hex ? 1 : 0);
}
bool inIds(const std::string& id, std::initializer_list<const char*> l) { for (const char* x : l) if (id == x) return true; return false; }
SScore statusScore(Ctx& c, const Entry& m) {
  SScore o; const std::string& id = m.id; const AMon& ai = c.ai;
  // (ai.js: slowP = threat.twoHKO ? p1 : 0, read where the setup moves use it: the HP test only when it can matter)
  auto slowPOf = [&]() { return c.wsf.p1 != 0 && thrTwo(c) ? c.wsf.p1 : 0.0; };
  if (m.rm && m.rm->effect == EF("PROTECT")) { c.b->set("Protect (viability)"); return o; }
  if (inIds(id, {"agility", "rockpolish", "autotomize"})) { o.hasFixed = true; o.fixed = c.aiFaster ? 6 : 7; return o; }
  if (inIds(id, {"dragondance", "shiftgear", "swordsdance", "howl", "sharpen", "meditate", "honeclaws", "growth", "tailglow", "nastyplot", "workup"})) {
    const double slowP = slowPOf(); const bool twoHKOslower = slowP >= 1, slowRand = slowP > 0 && slowP < 1;
    o.hasFixed = true; o.fixed = 6 + (c.incap ? 3 : 0) + (twoHKOslower ? -5 : 0); if (slowRand) { o.fixRand = FR_SLOW; o.fixP = slowP; } return o; }
  if (inIds(id, {"recover", "slackoff", "healorder", "softboiled", "roost", "strengthsap", "milkdrink", "morningsun", "synthesis", "moonlight", "rest"})) {
    if (id == "shoreup") { c.b->set("Shore Up"); return o; }
    if (id == "rest") {
      if (!aiCanSleepP(ai, *c.f, c.f->ai)) { o.hasFixed = true; o.fixed = 6; return o; }
      const std::string& itn = dex().it[ai.c.item].name; (void)itn;
      o.restCures = (hasIt(ai, {IT("Lum Berry"), IT("Chesto Berry")}) && holdOn(ai)) || hasAb(ai, {AB("Shed Skin"), AB("Early Bird")}) ||
        (hasAb(ai, {AB("Hydration")}) && (c.f->weather == W_RAIN || c.f->weather == W_HEAVYRAIN) && !(hasIt(ai, {IT("Utility Umbrella")}) && holdOn(ai)));
      o.hasFixed = true; o.fixed = 0; o.fixRand = FR_REST; o.recPct = 1; return o; }
    if (c.f->weather == W_SUN && inIds(id, {"morningsun", "synthesis", "moonlight"})) { c.b->set("sun recovery (67% check)"); return o; }
    o.hasFixed = true; o.fixed = 0; o.fixRand = FR_RECOVER; o.recPct = 0.5; return o;
  }
  if (id == "substitute") { o.hasFixed = true; o.fixed = 6 + (c.player.c.status == ST_SLP ? 2 : 0); o.fixRand = FR_SUB; return o; }
  if (inIds(id, {"yawn", "darkvoid", "sing", "grasswhistle", "hypnosis", "sleeppowder", "spore", "lovelykiss"})) {
    o.hasFixed = true; o.fixed = 6; o.fixRand = FR_SLEEP; o.fixP = 64.0 / 255; o.fixH = sleepHelp(c, m); return o; }
  c.b->set("status move viability not ported"); return o;
}
SScore staticScoreInner(Ctx& c, const Entry& m) {
  SScore o; const AMon& ai = c.ai; const AMon& pl = c.player; const std::string& id = m.id;
  if (!m.info) { o.hasFixed = true; o.fixed = 0; return o; }
  if (m.info->cat == CAT_STATUS && id != "naturepower") return statusScore(c, m);
  std::vector<XRule>& X = o.extras;
  const RomAI* rmp = romMove(m.name); const int rflags = rmp ? rmp->flags : 0;
  if (ai.c.status == ST_FRZ && (rflags & MF_THAW)) X.push_back({XK_CONST, 0, 12, 0});
  if (rmp && rmp->effect == EF("OHKO")) { c.b->set("OHKO move"); return o; }
  if (rmp && rmp->effect == EF("SNORE") && ai.c.status == ST_SLP) { c.b->set("Snore"); return o; }
  if (m.priority > 0 && !c.aiFaster && !c.incap && thrKO(c)) X.push_back({XK_CONST, 0, 11, 0});
  if ((rflags & MF_HIGHCRIT) && m.eff > 1 && !aiEffZero(m, c)) X.push_back({XK_RND, 128.0 / 255, 1, 0});
  const RomAI* rm = rmp; const int eff = rm ? rm->effect : 0; const bool full = rm && rm->chance == 100;
  auto pAb = [&](std::initializer_list<int> l) { return hasAb(pl, l); };
  if (eff == EF("SPEED_DOWN_HIT") && full) {
    const bool lowerSpe = !aiCanKO(c) && !pAb({AB("Contrary"), AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body")});
    o.hasNonHighest = true; o.nonHighest = (lowerSpe && !c.aiFaster ? 6 : 5); }
  if ((eff == EF("ATTACK_DOWN_HIT") || eff == EF("SPECIAL_ATTACK_DOWN_HIT")) && full) {
    bool low;
    if (eff == EF("ATTACK_DOWN_HIT")) low = !aiCanKO(c) && pl.c.boosts[ATK] > -2 && c.hasPhys && !pAb({AB("Contrary"), AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body"), AB("Hyper Cutter")});
    else low = !aiCanKO(c) && pl.c.boosts[SPA] > -2 && c.hasSpec && !pAb({AB("Contrary"), AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body")});
    o.hasNonHighest = true; o.nonHighest = low ? 6 : 5; }
  if (eff == EF("SPEED_UP_HIT") || eff == EF("SPECIAL_DEFENSE_DOWN_HIT_2") || (eff == EF("PARALYZE_HIT") && full) || eff == EF("DREAM_EATER") || eff == EF("CLEAR_SMOG")) { c.b->set("viability effect not ported"); return o; }
  if (eff == EF("SMACK_DOWN") && !engineGrounded(pl, *c.f)) X.push_back({XK_CONST, 0, 6, 0});
  if ((eff == EF("SUPERPOWER") || eff == EF("OVERHEAT")) && hasAb(ai, {AB("Contrary")})) { c.b->set("Contrary Superpower"); return o; }
  if (inIds(id, {"whirlpool", "firespin", "sandtomb", "magmastorm", "infestation", "bind", "wrap", "clamp", "snaptrap", "thundercage", "futuresight", "doomdesire", "relicsong", "fellstinger",
      "finalgambit", "counter", "mirrorcoat", "metalburst", "explosion", "selfdestruct", "mistyexplosion"})) { c.b->set("viability move not ported"); return o; }
  if (id == "pursuit") { o.hasExtra = true; o.pursuit = true; return o; }
  if (id == "rollout" || id == "iceball") { SScore f; f.hasFixed = true; f.fixed = 7; return f; }
  if (eff == EF("TWO_TURNS_ATTACK") || eff == EF("METEOR_BEAM")) { c.b->set("two-turn move"); return o; }
  if (id == "fakeout") X.push_back({XK_CONST, 0, 9, 0});
  if (inIds(id, {"poweruppunch", "swordsdance", "howl", "stuffcheeks", "barrier", "acidarmor", "irondefense", "withdraw", "amnesia", "cottonguard", "chargebeam", "tailglow", "nastyplot",
      "cosmicpower", "bulkup", "calmmind", "dragondance", "coil", "honeclaws", "quiverdance", "shiftgear", "shellsmash", "growth", "workup", "curse", "noretreat", "harden", "stockpile",
      "sharpen", "meditate", "defendorder"})) {
    o.hasNonHighest = true; o.nonHighest = 6 + (c.incap ? 3 : 0) + (c.wsf.p1 >= 1 && thrTwo(c) ? -5 : 0);
    if (c.wsf.p1 > 0 && c.wsf.p1 < 1 && thrTwo(c)) { o.nonHighest = 6 + (c.incap ? 3 : 0); X.push_back({XK_CHANCE, c.wsf.p1, -5, 0}); }
  }
  if (!X.empty()) o.hasExtra = true;
  return o;
}
SScore staticScore(Ctx& c, const Entry& m) {
  SScore o = staticScoreInner(c, m); if (c.b->why) return o;
  o.unusable = moveUnusable(m, c);
  if (!o.unusable) o.bad = checkBadMove(c, m);
  return o;
}
// ---------------------------------------------------------------- ShouldRecover (with the lazy per-turn roll) and AI_WhoStrikesFirst
struct Lazy;
double aiWhoStrikesFirstP(Ctx& c, const std::string& aiMoveName) {
  auto pr = [&](const AMon& mon, int mv) { const MInfo* inf = infoOf(toID(dex().mv[mv].name)); return inf ? fieldPriority(inf, mon, *c.f) : 0; };
  const MInfo* ai0 = infoOf(toID(aiMoveName)); const int aPr = ai0 ? fieldPriority(ai0, c.ai, *c.f) : 0;
  const SState& st = *c.st; std::vector<int> rev;
  if (st.nRevealed >= 0) for (int i = 0; i < st.nRevealed && i < 4; i++) rev.push_back(st.revealed[i]); else if (st.playerLastMove) rev.push_back(st.playerLastMove);
  int fc = 0, sc = 0, last = 0;
  for (int n : rev) { const int p = pr(c.player, n); last = p; if (p < aPr) fc++; else if (p > aPr) sc++; }
  if (sc < fc) return 1; if (sc <= fc && last < aPr) return 1; if (sc <= fc) return c.wsf.p0; return 0;
}
// ---------------------------------------------------------------- the pipeline (pipelinePrep / rollDist / pipelineClasses / lazyRolls / pipelineScore)
using VW = std::vector<std::pair<double, double>>;   // value -> weight, in insertion order (a JS Map)
void addW(VW& m, double v, double w) { for (auto& e : m) if (e.first == v) { e.second += w; return; } m.push_back({v, w}); }
struct Cls { std::vector<bool> inS; std::vector<VW> cand; double w; };
struct Lazy {   // lazyRolls(cand)
  std::vector<VW> c; Explorer* X;
  bool ask(int i, const std::function<bool(double)>& f) {
    double t = 0, y = 0; for (auto& e : c[i]) { t += e.second; if (f(e.first)) y += e.second; }
    if (y <= 0) return false; if (y >= t) return true;
    const bool a = X->below(y / t); VW k; for (auto& e : c[i]) if (f(e.first) == a) k.push_back(e); c[i] = k; return a;
  }
  bool ge(int i, double T) { return ask(i, [T](double v) { return v >= T; }); }
};
bool shouldRecover(Ctx& c, Explorer& X, Lazy& L, double pct, const std::string& moveName) {
  const AMon& ai = c.ai; const SState& st = *c.st;
  if (ai.c.status == ST_TOX) return false;
  const int heal = (int)std::floor(std::round(pct * 100) * ai.maxHP() / 100);
  const double net = heal - c.threat.best;
  if (net <= 0) return false;
  const int mx = ai.maxHP(); auto pctBelow = [&](int x) { return hpMono(ai.c, [mx, x](int h) { return (int)std::floor(100.0 * h / mx) < x; }); };   // hpPct < x
  const bool ko1 = hpLE(ai.c, c.threat.best);
  if (chance(X, aiWhoStrikesFirstP(c, "Scratch"))) {
    bool first = false;
    if (ko1) {
      // hpCheck = min(maxHP, hp + net): each roll's test against it, monotone in the HP
      const int k = std::min(4, st.nRevealed >= 0 ? st.nRevealed : (st.playerLastMove ? 1 : 0));
      bool withMod = false; for (int i = 0; i < k && i < (int)c.mvs.size(); i++) if (c.mvs[i].hasDmg && L.ask(i, [&](double v) { return hpMono(ai.c, [mx, net, v](int h) { return v >= std::min((double)mx, h + net); }); })) { withMod = true; break; }
      first = !withMod;
    }
    if (first) return true;
    if (!ko1 && ((pctBelow(66) && X.below(128.0 / 255)) || pctBelow(40))) return true;
  }
  if (chance(X, 1 - aiWhoStrikesFirstP(c, moveName)) && ((pctBelow(70) && X.below(192.0 / 255)) || pctBelow(50))) return true;
  return false;
}
}  // namespace

bool scoreMovesExact(Bail& b, AMon ai, AMon player, const SState& st, ScoreOut& out) {
  Ctx c; c.b = &b; c.st = &st; c.f = &st.f;
  fixMoveCats(ai); fixMoveCats(player);
  if (st.f.doubles) { b.set("doubles"); return false; }
  if (st.f.weather > W_HAIL || st.f.terrain || st.f.trickRoom || st.f.gravity || st.f.magicRoom || st.f.wonderRoom) { b.set("weather / terrain / rooms"); return false; }
  if (!ai.nmoves) { b.set("no moves"); return false; }
  if ((st.aiVol & ~vbit(VB_substitute)) || (st.plVol & ~(vbit(VB_substitute) | vbit(VB_fly) | vbit(VB_bounce)))) { b.set("volatiles"); return false; }
  if (st.perishCount != NOPERISH || st.playerLocked || st.playerEncored || st.playerDisabled || st.aiChoiceLocked || st.aiStockpile) { b.set("locked / encored / disabled moves, stockpile"); return false; }
  for (int i = 0; i < ai.nmoves; i++) for (int j = 0; j < i; j++) if (ai.moves[i].name == ai.moves[j].name) { b.set("repeated move"); return false; }
  if ((hasAb(ai, {AB("Forecast")}) && ai.c.name == SP("Castform")) || (hasAb(player, {AB("Forecast")}) && player.c.name == SP("Castform"))) { b.set("Forecast"); return false; }
  c.ai = ai; c.player = player;
  c.aiFaster = aiIsFaster(c); c.wsf = aiStrikesFirst(c); c.threat = playerThreat(c); if (b.why) return false;
  c.incap = isIncapacitated(c.player, st);
  for (int i = 0; i < c.ai.nmoves; i++) { c.mvs.push_back(aiMoveEntry(c, c.ai.moves[i].name)); if (b.why) return false; }
  for (int i = 0; i < c.player.nmoves; i++) { if (c.player.moves[i].cat == CAT_PHYS) c.hasPhys = true; if (c.player.moves[i].cat == CAT_SPEC) c.hasSpec = true; }
  for (const Entry& m : c.mvs) if ((m.rm && m.rm->effect == EF("HIT_ESCAPE")) || m.id == "uturn" || m.id == "voltswitch" || m.id == "flipturn") { b.set("pivot move (escapeBlocked)"); return false; }
  bool escapeBlocked = false;
  if (!st.benchIsArray) { if ((st.aiAlive ? st.aiAlive : 2) <= 1) escapeBlocked = c.player.c.rawStats[SPE] <= c.ai.c.rawStats[SPE]; }   // (state.aiAlive || 2)
  if (c.threat.random) { b.set("guaranteed crit (random threat)"); return false; }
  std::vector<bool> unus; for (const Entry& m : c.mvs) unus.push_back(moveUnusable(m, c));
  slotEffects(c, unus);
  std::vector<SScore> S; for (const Entry& m : c.mvs) { S.push_back(staticScore(c, m)); if (b.why) return false; }
  for (const Entry& m : c.mvs) if (m.hasDmg && m.dmg.crit && m.dmg.rolls[0] != m.dmg.rolls[15]) { b.set("guaranteed crit (random rolls)"); return false; }
  // pipelinePrep
  const int n = (int)c.mvs.size();
  for (int i = 0; i < n; i++) if (S[i].unusable && c.mvs[i].hasSim) for (double& x : c.mvs[i].sim) x = 0;
  static const std::vector<int> ROM_IGNORED = {EF("EXPLOSION"), EF("FINAL_GAMBIT"), EF("RELIC_SONG"), EF("ROLLOUT"), EF("COUNTER"), EF("MIRROR_COAT"), EF("METAL_BURST"),
    EF("TWO_TURNS_ATTACK"), EF("METEOR_BEAM"), EF("TRAP"), EF("FUTURE_SIGHT")};
  std::vector<bool> gmdrOk(n), gmdrZero(n);
  for (int i = 0; i < n; i++) { const Entry& m = c.mvs[i]; bool ign = false; for (int e : ROM_IGNORED) if (e > 0 && m.rmEffect() == e) ign = true;
    gmdrOk[i] = m.hasSim && !ign && !(m.rm && m.rm->power == 0 && m.id != "naturepower");
    if (m.rm && m.rm->effect == EF("LAST_RESORT")) { b.set("Last Resort"); return false; }
    gmdrZero[i] = !gmdrOk[i] || (m.rmEffect() == EF("FAKE_OUT") && m.rmEffect() > 0 && !st.aiFirstTurn); }
  // pipelineClasses
  std::vector<VW> R(n);
  for (int i = 0; i < n; i++) { if (!c.mvs[i].hasSim) R[i].push_back({0, 1}); else for (int k = 0; k < 16; k++) addW(R[i], c.mvs[i].sim[k], 1.0 / 16); }
  // the player's HP below is compared with these roll values only (min(v, hp) keeps their order with it; the kill tests are v >= hp): with
  // every v >= hp test the same, the classes, weights and kill draws are the same, so it is read once its rank among them is fixed
  for (int i = 0; i < n; i++) for (auto& e : R[i]) hpLE(c.player.c, e.first);
  const int hp = c.player.c.hp_;
  auto dvOf = [&](int i, double v) { return (gmdrZero[i] || (escapeBlocked && c.mvs[i].rmEffect() == EF("HIT_ESCAPE") && v < hp)) ? 0.0 : std::min(v, (double)hp); };
  std::vector<VW> DV(n); for (int i = 0; i < n; i++) for (auto& e : R[i]) addW(DV[i], dvOf(i, e.first), e.second);
  std::vector<double> tops; for (int i = 0; i < n; i++) for (auto& e : DV[i]) if (std::find(tops.begin(), tops.end(), e.first) == tops.end()) tops.push_back(e.first);
  std::sort(tops.begin(), tops.end());
  std::vector<Cls> cls;
  for (double d : tops) {
    std::vector<double> eq(n, 0), lt(n, 0); std::vector<int> can;
    for (int i = 0; i < n; i++) { for (auto& e : DV[i]) if (e.first == d) eq[i] = e.second; double p = 0; for (auto& e : DV[i]) if (e.first < d) p += e.second; lt[i] = p; if (eq[i] > 0) can.push_back(i); }
    for (int mask = 1; mask < (1 << can.size()); mask++) {
      std::vector<bool> inS(n, false); for (size_t q = 0; q < can.size(); q++) if (mask & (1 << q)) inS[can[q]] = true;
      double w = 1; for (int i = 0; i < n && w > 0; i++) w *= inS[i] ? eq[i] : lt[i];
      if (w > 0) { Cls k; k.inS = inS; k.w = w; k.cand.resize(n); for (int i = 0; i < n; i++) for (auto& e : R[i]) { const double dv = dvOf(i, e.first); if (inS[i] ? dv == d : dv < d) k.cand[i].push_back(e); } cls.push_back(k); }
    }
  }
  // the exact trials (scoreMoves' explore): counts and score ranges
  std::vector<double> counts(n, 0); std::vector<int> lo(n, 1 << 30), hi(n, -(1 << 30));
  static const std::vector<int> NO_FAINT = {EF("EXPLOSION"), EF("FINAL_GAMBIT"), EF("ROLLOUT")};
  auto noFaint = [&](int e) { for (int x : NO_FAINT) if (x > 0 && e == x) return true; return false; };
  const bool moxieAb = hasAb(c.ai, {AB("Moxie"), AB("Beast Boost"), AB("Chilling Neigh"), AB("Grim Neigh"), AB("As One (Glastrier)"), AB("As One (Spectrier)")});
  Explorer X; X.stack.push_back({}); long leaves = 0; std::vector<double> clsW(cls.size()); for (size_t k = 0; k < cls.size(); k++) clsW[k] = cls[k].w;
  std::vector<int> scores(n);
  while (!X.stack.empty()) {
    X.prefix = std::move(X.stack.back()); X.stack.pop_back(); X.pos = 0; X.w = 1;
    // pipelineTrialX
    Lazy L; L.X = &X; std::vector<bool> inS(n, false);
    if (n) { if (cls.empty()) { b.set("aiexact: an empty distribution"); return false; }
      const int ci = X.take(clsW.data(), (int)clsW.size()); inS = cls[ci].inS; L.c = cls[ci].cand; }
    std::vector<bool> killing(n), best(n);
    for (int i = 0; i < n; i++) killing[i] = L.ask(i, [hp](double v) { return v > 0 && v >= hp; });
    for (int i = 0; i < n; i++) best[i] = gmdrOk[i] && inS[i];
    // pipelineScore
    for (int i = 0; i < n; i++) {
      const Entry& m = c.mvs[i]; const SScore& s = S[i];
      if (s.unusable) { scores[i] = -100; continue; }
      int sc = 100 + s.bad.d + (s.bad.rand == 1 ? (X.below(128.0 / 255) ? -20 : 0) : 0);
      if (s.bad.zero || sc < 1) { scores[i] = -100; continue; }
      const int moxie = killing[i] && c.aiFaster && moxieAb ? 1 : 0;
      auto strong = [&]() { return best[i] ? (X.below(0.8) ? 6 : 8) : 0; };
      if (s.hasFixed) {
        const int tf = m.rm && m.rm->power > 0 && killing[i] && !noFaint(m.rm->effect) && m.rm->effect != EF("OHKO") ? ((c.aiFaster || m.priority > 0) ? 6 : 3) : 0;
        int rnd = 0;
        if (s.fixRand == FR_SLOW) rnd = chance(X, s.fixP) ? -5 : 0;
        else if (s.fixRand == FR_SUB) rnd = X.below(0.5) ? -1 : 0;
        else if (s.fixRand == FR_SLEEP) rnd = X.below(s.fixP) ? s.fixH : 0;
        else if (s.fixRand == FR_RECOVER) rnd = shouldRecover(c, X, L, s.recPct, m.name) ? 7 : 5;
        else if (s.fixRand == FR_REST) rnd = shouldRecover(c, X, L, s.recPct, m.name) ? (s.restCures ? 8 : 7) : 5;
        sc += s.fixed + rnd + moxie + tf;
        if (sc < 1) { scores[i] = -100; continue; }
        sc += strong();
      } else {
        if (m.rm && m.rm->power == 0 && m.id != "naturepower") sc += 6;
        else if (m.rmEffect() == EF("OHKO") && m.rmEffect() > 0) sc += 6;
        else if (killing[i] && !noFaint(m.rmEffect())) sc += (c.aiFaster || m.priority > 0) ? 6 : 3;
        sc += moxie;
        if (!best[i] && s.hasNonHighest) sc += s.nonHighest;
        if (s.hasExtra) {
          int e = 0;
          if (s.pursuit) { const int pm = c.player.maxHP(); auto pBelow = [&](double x) { return hpMono(c.player.c, [pm, x](int h) { return 100.0 * h / pm < x; }); };
            if (killing[i]) e += 10; else if (pBelow(20)) e += 10; else if (pBelow(40)) e += X.below(0.5) ? 8 : 0; if (c.aiFaster) e += 3; }
          for (const XRule& r : s.extras) { if (r.kind == XK_CONST) e += r.a; else if (r.kind == XK_RND) e += X.below(r.p) ? r.a : r.b; else e += chance(X, r.p) ? r.a : 0; }
          sc += e;
        }
        if (sc < 1) { scores[i] = -100; continue; }
        sc += strong();
      }
      scores[i] = sc - 100;
    }
    int mx = -(1 << 30); for (int i = 0; i < n; i++) mx = std::max(mx, scores[i]);
    std::vector<int> top; for (int i = 0; i < n; i++) if (scores[i] == mx) top.push_back(i);
    const int pick = top[X.index((int)top.size())];
    leaves++; counts[pick] += X.w; for (int i = 0; i < n; i++) { lo[i] = std::min(lo[i], scores[i]); hi[i] = std::max(hi[i], scores[i]); }
    if (leaves > 2000000) { b.set("aiexact: more than 2e6 outcomes"); return false; }
  }
  out.n = n; out.leaves = leaves;
  for (int i = 0; i < n; i++) { out.labels[i] = c.mvs[i].label; out.probs[i] = counts[i]; out.lo[i] = lo[i]; out.hi[i] = hi[i]; }
  return true;
}
// ---------------------------------------------------------------- the switch-in AI (ai.js switchIn, exact): RNB_SwitchInScore per candidate
bool switchInExact(Bail& b, std::vector<AMon> cands, AMon player, const SwOpts& o, SwOut& out) {
  const AField& f = o.f;
  if (f.doubles) { b.set("doubles"); return false; }
  if (f.weather > W_HAIL || f.terrain || f.trickRoom || f.gravity || f.magicRoom || f.wonderRoom) { b.set("weather / terrain / rooms"); return false; }
  if (cands.size() > 6) { b.set("candidates"); return false; }
  if (o.playerVol || (o.slotVol & V_SLOT3)) { b.set("volatiles (picker)"); return false; }
  for (AMon& c : cands) fixMoveCats(c); fixMoveCats(player);
  const int pSpe = aiSpeed(b, player, f);
  const bool mbPlayer = o.moldBreaker == 1 && moldBreaker(player);
  if (o.moldBreaker == 3 || mbPlayer) { b.set("Mold Breaker bypass (picker)"); return false; }
  struct Per { int s = 0; bool alive = false; };
  std::vector<Per> per(cands.size());
  auto boomOrGambit = [](const std::string& id) { return id == "explosion" || id == "selfdestruct" || id == "mistyexplosion" || id == "finalgambit"; };
  for (size_t i = 0; i < cands.size(); i++) {
    const AMon& c0 = cands[i]; AMon c = c0;
    { const std::string& n = dex().sp[c0.c.name].name; if (n.find("-Mega") != std::string::npos || n.find("-Primal") != std::string::npos) { b.set("mega candidate"); return false; } }
    if (o.movedFirst) { WS ch; AMon q = withState(c, ch); q.meta = c.meta; q.meta.movedFirst = o.movedFirst; c = q; }
    { const std::string& itn = dex().it[c.c.item].name; if (c.c.item && (itn == "Electric Seed" || itn == "Grassy Seed" || itn == "Misty Seed" || itn == "Psychic Seed")) { b.set("terrain seed candidate"); return false; } }
    if (o.moldBreaker == 2 && moldBreaker(c0)) { b.set("Mold Breaker bypass (picker)"); return false; }
    if (hasAb(c, {AB("Neutralizing Gas")}) || hasAb(player, {AB("Neutralizing Gas")})) { b.set("Neutralizing Gas"); return false; }
    const int cSpe = aiSpeed(b, c, f); const bool faster = cSpe >= pSpe;
    // AI -> player (switch view) and player -> AI (switch_player view): max rolls (guaranteed crits refused)
    double aiMax = 0, plMax = 0; bool anyAi = false;
    for (int k = 0; k < c.nmoves; k++) { const AMove& m = c.moves[k]; if (m.cat == CAT_STATUS || boomOrGambit(m.key)) continue;
      VExtra x; x.staleAbility = o.faintedAbility; x.postKO = true; DView d = viewDamage(b, c, player, m.name, f, MODE_SWITCH, x); if (b.why) return false;
      if (!d.ok) continue; if (d.crit) { b.set("guaranteed crit (switch-in)"); return false; } anyAi = true; aiMax = std::max(aiMax, d.max); }
    AMon pv = player; if (o.movedFirst) { WS ch; AMon q = withState(player, ch); q.meta = player.meta; q.meta.movedFirst = o.movedFirst; pv = q; }
    for (int k = 0; k < player.nmoves; k++) { const AMove& m = player.moves[k]; if (m.cat == CAT_STATUS || boomOrGambit(m.key)) continue;
      VExtra x; DView d = viewDamage(b, pv, c, m.name, f, MODE_SWITCH_PLAYER, x); if (b.why) return false;
      if (!d.ok) continue; if (d.crit) { b.set("guaranteed crit (switch-in)"); return false; } plMax = std::max(plMax, d.max); }
    per[i].alive = hpGT(c0.c, 0);
    if (!per[i].alive) continue;
    // scoreSI's tests, each read when the ROM's order reaches it (the same results as computing them all first)
    auto aiOHKO = [&]() { return anyAi && hpLE(player.c, aiMax); };
    auto survives = [&]() { return (hasAb(c0, {AB("Sturdy")}) || hasIt(c0, {IT("Focus Sash")})) && hpEQ(c0.c, c0.maxHP()); };
    auto plOHKO = [&]() { return hpLE(c.c, plMax) && !survives(); };
    auto aiPct = [&]() { return hpMono(player.c, [aiMax](int h) { return std::floor(100 * aiMax / h); }); };
    auto plPct = [&]() { return hpMono(c.c, [plMax](int h) { return std::floor(100 * plMax / h); }); };
    int sc = faster ? 7 : 6;
    if (c.c.name == SP("Ditto")) sc += 2;
    else if (!faster && plOHKO()) sc -= 3;
    else if (c.c.name == SP("Wynaut") || c.c.name == SP("Wobbuffet")) sc += 2;
    else if (aiOHKO()) sc += 4;
    else if (aiPct() > plPct()) sc += 2;
    per[i].s = sc;
  }
  // pickDistribution(dists, -Infinity) over one-point score distributions: the first strict maximum (later ties lose)
  const int n = (int)cands.size(); out.n = n;
  for (int i = 0; i < n; i++) {
    if (!per[i].alive) { out.byIndex[i] = 0; continue; }
    const double v = per[i].s; double pr = 1;
    for (int j = 0; j < n; j++) { if (j == i || !per[j].alive) continue; const double sj = per[j].s; pr *= j < i ? (sj < v ? 1 : 0) : (sj <= v ? 1 : 0); }
    out.byIndex[i] = pr;
  }
  return true;
}
// ---------------------------------------------------------------- the hard-switch target (ai.js hardSwitchTarget, exact) and gates
bool hardSwitchTargetExact(Bail& b, std::vector<AMon> bench, AMon player, const AField& f, int movedFirst, Vols playerVol, Vols slotVol, HsOut& out) {
  if (f.doubles) { b.set("doubles"); return false; }
  if (f.weather > W_HAIL || f.terrain || f.trickRoom || f.gravity || f.magicRoom || f.wonderRoom) { b.set("weather / terrain / rooms"); return false; }
  if (playerVol || (slotVol & V_SLOT3)) { b.set("volatiles (picker)"); return false; }
  for (AMon& c : bench) fixMoveCats(c); fixMoveCats(player);
  auto withMF = [&](const AMon& p) { if (!movedFirst) return p; AMon q = withState(p, WS{}); q.meta = p.meta; q.meta.movedFirst = movedFirst; return q; };
  const AMon pl = withMF(player); const int pSpe = aiSpeed(b, player, f); bool faster = false; double none = 1;
  std::vector<std::vector<std::pair<int, double>>> dists(bench.size());
  for (size_t i = 0; i < bench.size(); i++) {
    if (hpLE(bench[i].c, 0)) continue;
    AMon c = withMF(bench[i]);
    { const std::string& n = dex().it[c.c.item].name; if (c.c.item && n.size() > 5 && n.compare(n.size() - 5, 5, " Seed") == 0) { b.set("terrain seed candidate"); return false; } }
    if (hasAb(c, {AB("Neutralizing Gas")}) || hasAb(pl, {AB("Neutralizing Gas")})) { b.set("Neutralizing Gas"); return false; }
    const bool own = pSpe <= aiSpeed(b, c, f); if (own) faster = true;
    std::vector<DView> taken, dealt;
    for (int k = 0; k < player.nmoves; k++) if (player.moves[k].cat != CAT_STATUS) { taken.push_back(viewDamage(b, pl, c, player.moves[k].name, f, MODE_SWITCH_PLAYER, VExtra{})); if (b.why) return false; }
    for (int k = 0; k < c.nmoves; k++) if (c.moves[k].cat != CAT_STATUS) { dealt.push_back(viewDamage(b, c, pl, c.moves[k].name, f, MODE_SWITCH, VExtra{})); if (b.why) return false; }
    for (const DView& d : taken) if (d.crit) { b.set("guaranteed crit (switch-in)"); return false; } for (const DView& d : dealt) if (d.crit) { b.set("guaranteed crit (switch-in)"); return false; }
    // scoreH
    int s = own ? 51 : 50; double maxTaken = 0, maxDealt = 0;
    for (const DView& d : taken) { const double t = d.ok ? d.max : 0; maxTaken = std::max(maxTaken, t);
      if (hpLE(c.c, t) || (!faster && hpMono(c.c, [t](int h) { return t >= (h >> 1); }))) { s -= 20; break; } }
    for (const DView& d : dealt) { const double t = d.ok ? d.max : 0; maxDealt = std::max(maxDealt, t); if (hpLE(player.c, t)) { s += 4; break; } }
    if (hpMono(c.c, [maxTaken](int h) { return std::floor(maxTaken * 100 / h); }) < hpMono(player.c, [maxDealt](int h) { return std::floor(maxDealt * 100 / h); })) s += 2;
    dists[i].push_back({s, 1.0});
  }
  // pickDistribution(dists, 49)
  for (size_t i = 0; i < bench.size(); i++) { double tot = 0;
    for (auto& vq : dists[i]) { if (!(vq.first > 49)) continue; double pr = vq.second;
      for (size_t j = 0; j < bench.size(); j++) { if (j == i || dists[j].empty()) continue; double a = 0; for (auto& xq : dists[j]) if (j < i ? xq.first < vq.first : xq.first <= vq.first) a += xq.second; pr *= a; }
      tot += pr; }
    out.dist[i] = tot; }
  for (auto& d : dists) { if (d.empty()) continue; double q = 0; for (auto& vq : d) if (!(vq.first > 49)) q += vq.second; none = none * q; }
  out.distNone = none; return true;
}
bool abilityTrapsAI(const AMon& ai, const AMon& player, const AField& f) {
  if (hasTy(ai, TY("Ghost")) || hasAb(ai, {AB("Neutralizing Gas")})) return false;
  if (!hpGT(player.c, 0)) return false;
  return (hasAb(player, {AB("Shadow Tag")}) && !hasAb(ai, {AB("Shadow Tag")})) || (hasAb(player, {AB("Arena Trap")}) && [&]() { CField cf; cf.isGravity = f.gravity; return isGrounded(ai.c, cf); }()) || (hasAb(player, {AB("Magnet Pull")}) && hasTy(ai, TY("Steel")));
}
bool hardSwitchGates(const AMon& ai, const AMon& player, const AField& f, Vols aiVol, Vols playerVol) {
  int bst = 0; for (int s = 0; s < 6; s++) bst += ai.c.bs[s]; if (bst && bst <= 309) return false;
  if (aiVol & V_TRAP) return false; if (abilityTrapsAI(ai, player, f)) return false; if (playerVol & V_SEMI) return false;
  return !hpLT(ai.c, std::floor(ai.maxHP() / 2.0));
}
}  // namespace ai
