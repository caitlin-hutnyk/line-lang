// The native scorer, first part: move facts, small helpers, immunities, CheckMoveLimitations (moveUnusable) and CheckBadMove with every effect
// case (tool/lib/ai.js checkBadMove / CBM_EFFECT), singles and doubles. Same rows, same order as the JS; none of it draws except Bad::rand.
#include "aictx.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <mutex>

namespace ai {
#define X(n) #n,
const char* const AI_VOL_NAMES[VB_COUNT] = {AI_VOL_LIST(X)};
static const char* const EFF_NAMES[E_COUNT] = {"", AI_EFF_LIST(X)};
#undef X
thread_local HPTrack* HPT = nullptr;   // hptrack.h: the HP box of the computation running on this thread (null: none)
thread_local Explorer* RX = nullptr;
// ---------------------------------------------------------------- move facts
static const std::vector<MvT>& mvTable() {
  static const std::vector<MvT> T = [] {
    std::vector<int> byRaw; auto effOf = [&](int raw) { for (int e = 1; e < E_COUNT; e++) if (effectId(EFF_NAMES[e]) == raw) return (Eff)e; return E_none; };
    for (const std::string& n : dex().aiSets.at("CBM_EFFECT")) { bool ok = false; for (int e = 1; e < E_COUNT && !ok; e++) ok = n == EFF_NAMES[e]; if (!ok) { fprintf(stderr, "ai: CBM_EFFECT case %s is not in aictx.h's list\n", n.c_str()); abort(); } }
    std::vector<MvT> v(dex().mv.size());
    for (size_t i = 1; i < v.size(); i++) { MvT& m = v[i]; m.calc = (int)i; m.name = dex().mv[i].name; m.id = toID(m.name); m.info = infoOf(m.id); m.isHP = m.id.rfind("hiddenpower", 0) == 0;
      if (const RomAI* r = romMove(m.name)) { m.hasRm = true; m.eff = r->effect; m.ef = r->effect > 0 ? effOf(r->effect) : E_none; m.power = r->power; m.flags = r->flags; m.target = r->target; m.split = r->split; m.chance = r->chance; } }
    static MInfo none; none.ok = true; none.cat = CAT_PHYS; none.type = TY("Normal");
    v[0].info = &none; v[0].hasRm = true; v[0].ef = E_HIT; v[0].eff = effectId("HIT"); v[0].power = 0; v[0].split = 0; return v; }();
  return T;
}
const MvT& mvT(int m) { static const std::vector<MvT>& T = mvTable(); static const MvT NONE; return m < 0 ? NONE : T[m]; }
static const std::vector<std::string>& setNames(const char* n) { auto it = dex().aiSets.find(n); if (it == dex().aiSets.end()) { fprintf(stderr, "ai: no set %s\n", n); abort(); } return it->second; }
const std::vector<uint8_t>& mvSetOf(const char* n) { static std::mutex mu; static std::unordered_map<std::string, std::vector<uint8_t>> M; std::lock_guard<std::mutex> g(mu); auto it = M.find(n); if (it != M.end()) return it->second;
  std::vector<uint8_t> v(dex().mv.size(), 0); for (const std::string& x : setNames(n)) { auto k = dex().mvId.find(x); if (k != dex().mvId.end()) v[k->second] = 1; } return M[n] = v; }
const std::vector<uint8_t>& efSetOf(const char* n) { static std::mutex mu; static std::unordered_map<std::string, std::vector<uint8_t>> M; std::lock_guard<std::mutex> g(mu); auto it = M.find(n); if (it != M.end()) return it->second;
  std::vector<uint8_t> v(4096, 0); for (const std::string& x : setNames(n)) { const int e = effectId(x); if (e > 0 && e < 4096) v[e] = 1; } return M[n] = v; }
// ---------------------------------------------------------------- small helpers (ai.js)
const std::string& itemName(int it) { static const std::string none; return it > 0 ? dex().it[it].name : none; }
bool isBerry(int it) { if (it == -2) return true; if (it <= 0) return false; const std::string& n = dex().it[it].name; return n.size() >= 5 && n.compare(n.size() - 5, 5, "Berry") == 0; }   // /Berry$/ (-2: a berry the calc does not know)
bool holdOn(const AMon& p) { return !p.meta.itemOff && !hasAb(p, {AB("Klutz")}); }
bool sashOrSturdy(const AMon& d) { return ((hasIt(d, {IT("Focus Sash")}) && holdOn(d)) || hasAb(d, {AB("Sturdy")})) && hpEQ(d.c, d.maxHP()); }   // (also SASH_STURDY_FULL)
bool moldBreaker(const AMon& p) { return hasAb(p, {AB("Mold Breaker"), AB("Teravolt"), AB("Turboblaze")}); }
static int stage(const AMon& p, int s) { return p.c.boosts[s]; }
bool canRise(const AMon& p, int s) { return hasAb(p, {AB("Contrary")}) ? stage(p, s) > -6 : stage(p, s) < 6; }
bool belowPlus2(const AMon& p, int s) { return hasAb(p, {AB("Contrary")}) ? stage(p, s) > -2 : stage(p, s) < 2; }
int anyRaisedCount(const AMon& p) { int n = 0; for (int s = B_ATK; s < B_N; s++) if (stage(p, s) > 0) n++; return n; }
static int loweredCount(const AMon& p) { int n = 0; for (int s = B_ATK; s < B_N; s++) if (stage(p, s) < 0) n++; return n; }
bool hpNotLess(const AMon& a, const AMon& b) { const int v = b.c.hp_; if (hpGE(a.c, v)) { hpLE(b.c, v); return true; } hpGE(b.c, v); return false; }   // (the box splits the two HPs at b's)
int fieldPriority(const MInfo* info, const AMon& user, const AField& f) {   // ai.js fieldInfo(info, user, f).priority
  int pr = info->priority;
  static const int GG = MV("Grassy Glide");
  if (info->id == "grassyglide" && f.terrain == TR_GRASSY && GG && calcGrounded(user, f)) pr += 1;
  if (hasAb(user, {AB("Gale Wings")}) && info->type == TY("Flying")) pr += 1;
  if (hasAb(user, {AB("Prankster")}) && info->cat == CAT_STATUS) pr += 1;
  if (hasAb(user, {AB("Triage")}) && (info->flags & F_HEAL)) pr += 3;
  return pr;
}
void fixMoveCats(AMon& p) { for (int i = 0; i < p.nmoves; i++) { const int c = mvT(p.moves[i].calc).cat(); if (c) p.moves[i].cat = c; } }
int aiMoveType(const Entry& m, const AMon& att) {
  if (hasAb(att, {AB("Protean"), AB("Libero")})) return m.t->isHP ? dex().mv[m.t->calc].type : m.t->info ? m.t->info->type : 0;
  return m.hasDmg && m.dmg.moveType ? m.dmg.moveType : m.t->info ? m.t->info->type : 0;
}
bool aiIsFaster(Bail& b, const AMon& ai, const AMon& pl, const AField& f) { const int sa = aiSpeed(b, ai, f), sp = aiSpeed(b, pl, f); return f.trickRoom ? sa <= sp : sa >= sp; }
bool isIncapacitated(const AMon& p, const SState* st) {
  if (p.c.status == ST_SLP) return true;
  if (p.c.status == ST_FRZ) { for (int i = 0; i < p.nmoves; i++) { const int m = p.moves[i].calc; for (int x : {MV("Flare Blitz"), MV("Flame Wheel"), MV("Sacred Fire"), MV("Fusion Flare"), MV("Scald"), MV("Steam Eruption"), MV("Burn Up"), MV("Pyro Ball"), MV("Scorching Sands")}) if (m == x) return false; } return true; }
  return st && (st->playerRecharging || st->playerTruantLoafing);
}
bool playerTrapped(const Ctx& c) {
  const AMon& pl = *c.player; if (hasTy(pl, TY("Ghost"))) return false;
  if (c.st->plVol & (vbit(VB_partiallytrapped) | vbit(VB_wrapped) | vbit(VB_trapped) | vbit(VB_ingrain) | vbit(VB_skydrop))) return true;
  const AMon* two[2] = {c.ai, c.st->partner && hpGT(c.st->partner->c, 0) ? c.st->partner : nullptr};
  for (const AMon* t : two) { if (!t) continue;
    if (hasAb(*t, {AB("Shadow Tag")}) && !hasAb(pl, {AB("Shadow Tag")})) return true;
    if (hasAb(*t, {AB("Arena Trap")}) && calcGrounded(pl, *c.f)) return true;
    if (hasAb(*t, {AB("Magnet Pull")}) && hasTy(pl, TY("Steel"))) return true; }
  return false;
}
bool hasEffectMove(const AMon& p, Eff e) { for (int i = 0; i < p.nmoves; i++) if (mvT(p.moves[i].calc).ef == e) return true; return false; }
static bool hasMoveCat(const AMon& p, int cat) { for (int i = 0; i < p.nmoves; i++) if (p.moves[i].cat == cat) return true; return false; }
static bool hasMoveFlag(const AMon& p, int fl) { for (int i = 0; i < p.nmoves; i++) if (mvT(p.moves[i].calc).flags & fl) return true; return false; }
bool onlyMovesWithSplit(const AMon& p, int cat) { for (int i = 0; i < p.nmoves; i++) if (p.moves[i].cat != CAT_STATUS && p.moves[i].cat != cat) return false; return true; }
bool sharesMove(const AMon& a, const AMon& b) { if (a.nmoves < 4 && b.nmoves < 4) return true; for (int i = 0; i < a.nmoves; i++) for (int j = 0; j < b.nmoves; j++) if (a.moves[i].calc == b.moves[j].calc) return true; return false; }
static Entry entryOf(int mv) { Entry e; e.t = &mvT(mv); return e; }
// ---------------------------------------------------------------- immunities (typeImmune / abilityImmune / aiEffZero)
bool abilityImmune(const Entry& m, const Ctx& c) {
  if (moldBreaker(*c.ai)) return false; const int t = aiMoveType(m, *c.ai); const AMon& p = *c.player;
  if (t == TY("Ground")) return hasAb(p, {AB("Levitate")}); if (t == TY("Fire")) return hasAb(p, {AB("Flash Fire")});
  if (t == TY("Water")) return hasAb(p, {AB("Water Absorb"), AB("Dry Skin"), AB("Storm Drain")}); if (t == TY("Grass")) return hasAb(p, {AB("Sap Sipper")});
  if (t == TY("Electric")) return hasAb(p, {AB("Volt Absorb"), AB("Motor Drive"), AB("Lightning Rod")}); return false;
}
bool typeImmune(const Entry& m, const Ctx& c) {
  if (!m.t->info) return false; const AMon &ai = *c.ai, &pl = *c.player; const int type = aiMoveType(m, ai); const Vols pv = c.st->plVol;
  if (type <= 0) return false;
  double e = 1; const bool arrows = m.t->calc == MV("Thousand Arrows");
  for (int i = 0; i < pl.c.ntypes; i++) { const int t = pl.c.types[i]; double x = typeEff(type, t);
    if (x == 0 && t == TY("Ghost") && (type == TY("Normal") || type == TY("Fighting")) && ((hasAb(ai, {AB("Scrappy"), AB("Mind's Eye")}) && !vhas(c.st->aiVol, VB_gastroacid)) || vhas(pv, VB_foresight))) x = 1;
    if (x == 0 && t == TY("Dark") && type == TY("Psychic") && vhas(pv, VB_miracleeye)) x = 1;
    if (x == 0 && t == TY("Flying") && type == TY("Ground") && (arrows || c.f->gravity || vhas(pv, VB_ingrain) || vhas(pv, VB_smackdown) || (hasIt(pl, {IT("Iron Ball")}) && holdOn(pl)))) x = 1;
    if (x == 0 && t == TY("Ghost") && m.t->calc == MV("Glare")) x = 1;
    e *= x; }
  if (m.t->calc == MV("Sheer Cold") && hasTy(pl, TY("Ice"))) e = 0;
  if (e > 0 && e <= 1 && hasAb(pl, {AB("Wonder Guard")}) && !vhas(pv, VB_gastroacid) && m.t->power > 0) e = 0;
  if (e != 0 && !std::isnan(e) && type == TY("Ground") && !arrows && !engineGrounded(pl, c.f, pv)) e = 0;   // (JS `e &&`: NaN is falsy)
  return e == 0;
}
bool romEffZero(const Entry& m, const Ctx& c) { return m.t->info && m.t->info->cat != CAT_STATUS && (abilityImmune(m, c) || typeImmune(m, c)); }
bool aiEffZero(const Entry& m, const Ctx& c) { return m.slotEff0 >= 0 ? m.slotEff0 != 0 : romEffZero(m, c); }
// ---------------------------------------------------------------- grounding / terrain as the AI reads it (aiGrounded, terrainAffects)
static bool aiGrounded(const AMon& p, const AField& f, Vols v, bool sideAI) {
  if (f.gravity || vhas(v, VB_ingrain) || vhas(v, VB_smackdown) || (sideAI && hasIt(p, {IT("Iron Ball")}))) return true;
  if (vhas(v, VB_telekinesis) || vhas(v, VB_magnetrise) || (sideAI && hasIt(p, {IT("Air Balloon")})) || hasAb(p, {AB("Levitate")}) || hasTy(p, TY("Flying"))) return false;
  return true;
}
static bool terrainAffects(const AMon& p, const AField& f, Vols v, int terrain) {
  if (f.terrain != terrain) return false;
  if (v & (vbit(VB_fly) | vbit(VB_bounce) | vbit(VB_dig) | vbit(VB_dive) | vbit(VB_phantomforce) | vbit(VB_shadowforce))) return false;
  return aiGrounded(p, f, v, false);
}
// ---------------------------------------------------------------- the partner-duplicate checks (doubles)
static const DblIn& D_(const Ctx& c) { return c.st->dbl; }
static bool pChosen(const Ctx& c) { const DblIn& d = D_(c); return c.f->doubles && d.partnerMove && (d.partnerChosen >= 0 ? d.partnerChosen != 0 : d.partnerMoveIsThisTurn); }
static bool pTgt(const Ctx& c) { const DblIn& d = D_(c); return d.partnerTarget >= 0 && d.partnerTarget == c.player->meta.battler; }
bool pEffNT(const Ctx& c, const Entry& m) { return pChosen(c) && mvT(D_(c).partnerMove).eff == m.t->eff; }
static bool pEffT(const Ctx& c, const Entry& m) { return pEffNT(c, m) && pTgt(c); }
static bool pMoveNT(const Ctx& c, const Entry& m) { return pChosen(c) && D_(c).partnerMove == m.t->calc; }
static bool pMoveT(const Ctx& c, const Entry& m) { return pMoveNT(c, m) && pTgt(c); }
static bool isAny(Eff e, std::initializer_list<Eff> l) { for (Eff x : l) if (x == e) return true; return false; }
static bool isMv(int m, std::initializer_list<int> l) { for (int x : l) if (x == m) return true; return false; }
static bool pWeather(const Ctx& c) { return pChosen(c) && isAny(mvT(D_(c).partnerMove).ef, {E_SUNNY_DAY, E_RAIN_DANCE, E_SANDSTORM, E_HAIL}); }
static bool pTerrain(const Ctx& c) { return pChosen(c) && isAny(mvT(D_(c).partnerMove).ef, {E_GRASSY_TERRAIN, E_ELECTRIC_TERRAIN, E_PSYCHIC_TERRAIN, E_MISTY_TERRAIN}); }
static bool pMoveIs(const Ctx& c, int mv) { const DblIn& d = D_(c); return c.f->doubles && d.partnerMove && !(c.partner && hpLE(c.partner->c, 0)) && d.partnerMove == mv; }
bool pStatusT(const Ctx& c) { return pChosen(c) && pTgt(c) && isAny(mvT(D_(c).partnerMove).ef, {E_SLEEP, E_POISON, E_TOXIC, E_PARALYZE, E_WILL_O_WISP, E_YAWN}); }
// ---------------------------------------------------------------- the AI_Can* status helpers
static bool meteorMinior(const AMon& p) { return p.c.name == SP("Minior-Meteor"); }
static bool statusProtected(const AMon& p, const AField& f, const AMon* ally, Vols v) {
  const bool own = !vhas(v, VB_gastroacid);
  return (((own && hasAb(p, {AB("Flower Veil")})) || (ally && hasAb(*ally, {AB("Flower Veil")}) && hpGT(ally->c, 0))) && hasTy(p, TY("Grass"))) || (own && hasAb(p, {AB("Leaf Guard")}) && isSun(f.weather) && !f.airLock) ||
    (own && hasAb(p, {AB("Shields Down")}) && meteorMinior(p));
}
bool subBlocks(const Ctx& c, const Entry& m) { return vhas(c.st->plVol, VB_substitute) && !(m.t->flags & MF_SOUND) && !hasAb(*c.ai, {AB("Infiltrator")}); }
bool aiCanSleepP(const AMon& p, const AField& f, const AMon* ally, Vols v) { return !(hasAb(p, {AB("Insomnia"), AB("Vital Spirit")}) || p.c.status || f.terrain == TR_ELECTRIC || f.terrain == TR_MISTY || statusProtected(p, f, ally, v)); }
bool aiCanPoison(const Entry& m, const Ctx& c) {
  const AMon& pl = *c.player; const bool psnType = hasTy(pl, TY("Poison")) || hasTy(pl, TY("Steel"));
  if ((psnType && !hasAb(*c.ai, {AB("Corrosion")})) || pl.c.status || hasAb(pl, {AB("Immunity"), AB("Comatose"), AB("Pastel Veil")}) || statusProtected(pl, *c.f, c.targetPartner, c.st->plVol) || terrainAffects(pl, *c.f, c.st->plVol, TR_MISTY)) return false;
  return !(subBlocks(c, m) || pStatusT(c));
}
bool aiCanParalyze(const Entry& m, const Ctx& c) {
  const AMon& pl = *c.player; if (hasAb(pl, {AB("Limber")}) || hasTy(pl, TY("Electric")) || pl.c.status || statusProtected(pl, *c.f, c.targetPartner, c.st->plVol)) return false;
  return !(typeImmune(m, c) || subBlocks(c, m) || pStatusT(c));
}
bool aiCanConfuse(const Entry& m, const Ctx& c) {
  const AMon& pl = *c.player; if (vhas(c.st->plVol, VB_confusion) || hasAb(pl, {AB("Own Tempo")}) || (c.f->terrain == TR_MISTY && engineGrounded(pl, c.f, c.st->plVol))) return false;
  return !(typeImmune(m, c) || subBlocks(c, m) || pEffT(c, m));
}
bool aiCanBurn(const Entry& m, const Ctx& c) {
  const AMon& pl = *c.player; if (hasAb(pl, {AB("Water Veil"), AB("Water Bubble")}) || hasTy(pl, TY("Fire")) || pl.c.status || statusProtected(pl, *c.f, c.targetPartner, c.st->plVol)) return false;
  return !(typeImmune(m, c) || subBlocks(c, m) || pStatusT(c));
}
static char genderOf(const AMon& p) { return p.meta.gender ? p.meta.gender : p.sGenderDef && p.sGender == 'N' ? 'N' : 0; }
static bool gendersBlock(const AMon& a, const AMon& b) { const char g1 = genderOf(a), g2 = genderOf(b); return g1 == 'N' || g2 == 'N' || (g1 && g2 && g1 == g2); }
static bool aiCanInfatuate(const Entry& m, const Ctx& c) { return !(vhas(c.st->plVol, VB_attract) || hasAb(*c.player, {AB("Oblivious"), AB("Aroma Veil")}) || typeImmune(m, c)); }
static int usableParty(const Ctx& c) { return c.st->aiBenchAlive >= 0 ? c.st->aiBenchAlive : (c.st->aiAlive ? c.st->aiAlive : 2) - 1; }
int usableFoes(const Ctx& c) { return c.st->playerBenchAlive >= 0 ? c.st->playerBenchAlive : (c.st->playerAlive ? c.st->playerAlive : 2) - 1; }
// ---------------------------------------------------------------- residual damage (secondaryDamage, willFaintFromWeather)
int secondaryDamage(const AMon& p, const Ctx& c, Vols v) {
  if (hasAb(p, {AB("Magic Guard")})) return 0;
  const int mx = p.maxHP(); auto q = [mx](int n) { return std::max(1, mx / n); }; int d = 0;
  if (vhas(v, VB_leechseed)) d += q(8);
  if (vhas(v, VB_nightmare) && p.c.status == ST_SLP) d += q(4);
  if (vhas(v, VB_curse)) d += q(4);
  if (vhas(v, VB_partiallytrapped) || vhas(v, VB_wrapped)) d += q(8);
  if (!hasAb(p, {AB("Poison Heal")})) { if (p.c.status == ST_PSN) d += q(8); else if (p.c.status == ST_TOX) d += q(16) * 2; }
  if (!(c.f->airLock || noWeatherAb(*c.ai) || noWeatherAb(*c.player)) && !(v & (vbit(VB_dig) | vbit(VB_dive)))) {
    if (c.f->weather == W_SAND && !(hasTy(p, TY("Rock")) || hasTy(p, TY("Ground")) || hasTy(p, TY("Steel")) || hasAb(p, {AB("Sand Veil"), AB("Sand Rush"), AB("Sand Force"), AB("Overcoat")}) || hasIt(p, {IT("Safety Goggles")}))) d += q(16);
    if (c.f->weather == W_HAIL && !hasAb(p, {AB("Ice Body")}) && !(hasTy(p, TY("Ice")) || hasAb(p, {AB("Snow Cloak"), AB("Overcoat")}) || hasIt(p, {IT("Safety Goggles")}))) d += q(16);
  }
  return d;
}
static bool willFaintFromWeather(const AMon& p) {
  const bool sand = !(hasTy(p, TY("Rock")) || hasTy(p, TY("Ground")) || hasTy(p, TY("Steel")) || hasAb(p, {AB("Sand Veil"), AB("Sand Rush"), AB("Sand Force"), AB("Overcoat")}));
  const bool hail = !(hasTy(p, TY("Ice")) || hasAb(p, {AB("Snow Cloak"), AB("Ice Body"), AB("Overcoat")}));
  return (sand || hail) && hpLE(p.c, p.maxHP() / 16);
}
bool lastResortUnusable(const Ctx& c) {
  const AMon& ai = *c.ai; if (ai.nmoves < 2) return true; const int LR = MV("Last Resort");
  for (int i = 0; i < ai.nmoves; i++) { if (ai.moves[i].calc == LR) continue; bool u = false; for (int k = 0; k < c.st->nAiUsed; k++) if (c.st->aiUsed[k] == ai.moves[i].calc) u = true; if (!u) return true; }
  return false;
}
// ---------------------------------------------------------------- CheckMoveLimitations (moveUnusable)
bool moveUnusable(int mv, int label, const Ctx& c) {
  const AMon& ai = *c.ai; const SState& st = *c.st; const Vols av = st.aiVol; const MvT &t = mvT(mv), &l = mvT(label);
  if (mv == MV("Belch") && !st.aiAteBerry) return true;
  if (mv == MV("Stuff Cheeks") && !isBerry(ai.c.item)) return true;
  const bool itemOn = !(vhas(av, VB_embargo) || hasAb(ai, {AB("Klutz")}) || c.f->magicRoom), status = l.info && l.info->cat == CAT_STATUS;
  if (itemOn && hasIt(ai, {IT("Assault Vest")}) && status && mv != MV("Me First")) return true;
  if (vhas(av, VB_taunt) && status) return true;
  if (vhas(av, VB_healblock) && EFSET("HEAL_BLOCKED", t.eff)) return true;
  if (vhas(av, VB_throatchop) && t.info && (t.info->flags & F_SOUND)) return true;
  if (c.f->gravity && t.info && (t.info->flags & F_GRAVITY)) return true;
  const int slot = normHP(label);
  if (vhas(av, VB_torment) && st.aiLastMove && normHP(st.aiLastMove) == slot) return true;
  { Foe one_{c.player, true, st.plVol}; const Foe* fs = c.foes ? c.foes : &one_; const int n = c.foes ? c.nFoes : 1;
    for (int k = 0; k < n; k++) if (fs[k].p && vhas(fs[k].vols, VB_imprison)) for (int i = 0; i < fs[k].p->nmoves; i++) if (normHP(fs[k].p->moves[i].calc) == slot) return true; }
  if (l.ef == E_PLACEHOLDER) return true;
  if (st.aiChoiceLocked && ((itemOn && hasIt(ai, {IT("Choice Band"), IT("Choice Scarf"), IT("Choice Specs")})) || hasAb(ai, {AB("Gorilla Tactics")}))) {
    const int lk = normHP(st.aiChoiceLocked); for (int i = 0; i < ai.nmoves; i++) if (normHP(ai.moves[i].calc) == lk) return lk != slot; }
  return false;
}
// ---------------------------------------------------------------- CheckBadMove: the rows
static bool rawKO(const Ctx& c) { return c.bestIs([&](double v) { return hpLE(c.ai->c, v); }); }                    // threat.best >= the AI's HP
bool thrKO(const Ctx& c) { return rawKO(c) && !sashOrSturdy(*c.ai); }   // threat.ko
bool thrTwo(const Ctx& c) { return c.bestIs([&](double v) { return hpLE(c.ai->c, v * 2); }); }                      // threat.twoHKO
bool koGuard(const Ctx& c) { return rawKO(c) && !sashOrSturdy(*c.ai); }
struct Row { bool cond; int v; bool stop; };
struct Rows { Row r[10]; int n = 0; void add(bool cond, int v, bool stop = false) { r[n++] = {cond, v, stop}; } Bad acc() const { Bad b; for (int i = 0; i < n; i++) if (r[i].cond) { b.d += r[i].v; if (r[i].stop) break; } return b; } };
static Bad one(bool cond, int v) { Bad b; if (cond) b.d = v; return b; }
static Bad zeroB() { Bad b; b.zero = true; return b; }
static Bad randB(int k) { Bad b; b.rand = k; return b; }
static Bad setupRows(const Ctx& c, Rows rows, bool noUnaware = false, bool post = false, bool postCond = false) {
  if (koGuard(c)) rows.add(true, -20); else if (rawKO(c)) return rows.acc();   // (the Sash / Sturdy exemption returns at once)
  if (!noUnaware) rows.add(hasAb(*c.player, {AB("Unaware")}), -20);
  if (post) rows.add(postCond, -20);
  return rows.acc();
}
static Bad setupCase(const Ctx& c, std::initializer_list<int> stats) { Rows r; for (int s : stats) r.add(!canRise(*c.ai, s), -20); return setupRows(c, r); }
static bool statdownBlock(const AMon& p) { return hasAb(p, {AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body"), AB("Defiant"), AB("Competitive"), AB("Contrary")}); }
static Bad statDown(const Ctx& c, int s, bool extra = false) { if (stage(*c.player, s) <= -6 || extra) return one(true, -20); return one(statdownBlock(*c.player), -20); }
static void healRows(const Ctx& c, Rows& r, int pct = 85, int pen = -6) { const bool full = hpEQ(c.ai->c, c.ai->maxHP()); r.add(full, -20, true); r.add(!full && pctIs(*c.ai, [pct](int h) { return h >= pct; }), pen); }
static Bad healBad(const Ctx& c, int pct = 85, int pen = -6) { Rows r; healRows(c, r, pct, pen); return r.acc(); }
static Bad counterBad(const Ctx& c, int other) { Rows r; const Vols pv = c.st->plVol; r.add(isIncapacitated(*c.player, c.st) || vhas(pv, VB_confusion) || vhas(pv, VB_attract), -20); r.add(onlyMovesWithSplit(*c.player, other), -20); r.add(koGuard(c), -20); return r.acc(); }
static Bad focusBad(const Ctx& c, bool laser) {
  Rows r; r.add(laser, -20); r.add(c.ai->meta.focusEnergy || vhas(c.st->aiVol, VB_focusenergy), -20);
  if (rawKO(c)) { if (sashOrSturdy(*c.ai)) return r.acc(); r.add(true, -20); }
  r.add(hasAb(*c.player, {AB("Shell Armor"), AB("Battle Armor"), AB("Magma Armor")}), -20); return r.acc();
}
static Bad helperBad(const Entry& m, const Ctx& c) {
  const DblIn& d = D_(c); if (!c.f->doubles || !c.partner) return one(true, -20); if (pEffNT(c, m)) return one(true, -20); if (d.partnerSwitching) return one(true, -20);
  return one(d.partnerMove && mvT(d.partnerMove).split == 2, -20);
}
static Bad protectBad(const Entry& m, const Ctx& c) {
  const int id = m.t->calc, n = c.st->aiProtectCount; const bool mat = id == MV("Mat Block"), three = isMv(id, {MV("Quick Guard"), MV("Wide Guard"), MV("Crafty Shield")});
  if (three || mat) { Rows r; r.add(!c.f->doubles, -20); r.add(mat && !c.st->aiFirstTurn, -20); const Bad b = r.acc(); if (b.d) return b; }
  if (isIncapacitated(*c.player, c.st)) return one(true, -20);
  if (three) return Bad{};
  if (hpLE(c.ai->c, secondaryDamage(*c.ai, c, c.st->aiVol)) && !hasAb(*c.player, {AB("Moxie"), AB("Beast Boost")})) return one(true, -10);
  if (n == 1) return randB(2);
  return one(n >= 2, -20);
}
static bool hazards(const ASide& s) { return s.sr || s.spikes || s.toxicSpikes || s.stickyWeb; }
static Bad defogBad(const Entry& m, const Ctx& c) {
  const ASide &p = c.f->player, &a = c.f->ai;
  if ((p.reflect || p.lightScreen || p.auroraVeil || hazards(a)) && pEffNT(c, m)) return one(true, -20);
  if (hazards(p)) return one(true, -20);
  const DblIn& d = D_(c);
  if (c.f->doubles && c.partner && hpGT(c.partner->c, 0) && d.partnerMove && isAny(mvT(d.partnerMove).ef, {E_SPIKES, E_TOXIC_SPIKES, E_STEALTH_ROCK, E_STICKY_WEB}) && aiIsFaster(*c.b, *c.partner, *c.ai, *c.f)) return one(true, -20);
  return one(stage(*c.player, B_EVA) <= -6 || hasAb(*c.player, {AB("Contrary")}), -20);
}
static bool formItem(const AMon& p) {
  if (p.c.item <= 0) return false; const ItemD& it = dex().it[p.c.item]; const std::string& n = dex().sp[p.c.name].name; auto pre = [&](const char* x) { return n.rfind(x, 0) == 0; };
  auto suf = [&](const char* x) { const std::string s = x; return it.name.size() >= s.size() && it.name.compare(it.name.size() - s.size(), s.size(), s) == 0; };
  return (suf("Plate") && pre("Arceus")) || (suf("Memory") && pre("Silvally")) || (suf("Drive") && pre("Genesect")) || (it.name == "Griseous Orb" && pre("Giratina"));
}
static Bad cbmRecurse(Ctx& c, const Entry& m, int pm) { Entry e = entryOf(pm); if (pm && e.t->info) e.priority = fieldPriority(e.t->info, *c.ai, *c.f); e.eff = m.eff; e.slotEff0 = m.slotEff0; return checkBadMove(c, e); }
static Bad rototiller(const Ctx& c) {
  auto ok = [&](const AMon& q, Vols v) { return hasTy(q, TY("Grass")) && aiGrounded(q, *c.f, v, true) && (canRise(q, ATK) || canRise(q, SPA)); };
  const AMon* p = c.st->partner; return one(!(ok(*c.ai, c.st->aiVol) || (c.f->doubles && p && !hasAb(*p, {AB("Contrary")}) && ok(*p, 0))), -10);
}
static Bad magneticFlux(const Ctx& c) {
  auto pm = [](const AMon* q) { return q && hasAb(*q, {AB("Plus"), AB("Minus")}); }; const AMon &a = *c.ai; const AMon* p = c.st->partner; const bool dbl = c.f->doubles; int d = 0;
  if (pm(&a)) d += !canRise(a, DEF) ? -10 : !canRise(a, SPD) ? -10 : 0; else if (!dbl) d += -10;
  if (dbl) { if (pm(p)) d += !canRise(*p, DEF) ? -10 : !canRise(*p, SPD) ? -8 : 0; else if (!pm(&a)) d += -10; }
  return one(d != 0, d);
}
static Bad gearUp(const Ctx& c) {
  const AMon& ai = *c.ai; auto pmAb = [](const AMon& q) { return hasAb(q, {AB("Plus"), AB("Minus")}); };
  if (pmAb(ai)) return !canRise(ai, ATK) ? one(true, -10) : !canRise(ai, SPA) ? one(true, -10) : one(!belowPlus2(ai, SPA), -5);
  Rows r; r.add(c.f->doubles && !(c.partner && pmAb(*c.partner) && (canRise(*c.partner, ATK) || canRise(*c.partner, SPA))), -20); r.add(koGuard(c), -20); return r.acc();
}
static Bad perishSong(const Entry& m, const Ctx& c) {
  const bool aiSP = hasAb(*c.ai, {AB("Soundproof")});
  if (c.foes) { bool every = true; for (int i = 0; i < c.nFoes && every; i++) { const Foe& x = c.foes[i]; every = !x.live || hpLE(x.p->c, 0) || hasAb(*x.p, {AB("Soundproof")}) || vhas(x.vols, VB_perishsong); }
    return one((usableParty(c) == 0 && !aiSP && !(c.st->partner && hasAb(*c.st->partner, {AB("Soundproof")})) && usableFoes(c) > 0) || every || pEffT(c, m), -20); }
  Rows r; r.add(usableParty(c) == 0 && !aiSP && usableFoes(c) > 0, -20); r.add(vhas(c.st->plVol, VB_perishsong) || hasAb(*c.player, {AB("Soundproof")}), -20, true); return r.acc();
}
static Bad teeterDance(const Entry& m, const Ctx& c) {
  const AMon* tp = c.targetPartner; auto blk = [&](const AMon& p, Vols v) { return (hasAb(p, {AB("Own Tempo")}) && !moldBreaker(*c.ai)) || (c.f->terrain == TR_MISTY && engineGrounded(p, c.f, v)); };
  const bool blkDef = blk(*c.player, c.st->plVol) || vhas(c.st->plVol, VB_confusion) || subBlocks(c, m);
  Vols tv = 0; if (c.foes) for (int i = 0; i < c.nFoes; i++) if (c.foes[i].p == tp) { tv = c.foes[i].vols; break; }
  const bool blkTp = tp && (blk(*tp, tv) || vhas(tv, VB_confusion) || (vhas(tv, VB_substitute) && !hasAb(*c.ai, {AB("Infiltrator")})));
  Rows r; r.add(!aiCanConfuse(m, c), -20); r.add(tp && blkDef && blkTp, -20); return r.acc();
}
static bool instructBanned(int im) {
  return isMv(im, {MV("Instruct"), MV("Bide"), MV("Focus Punch"), MV("Beak Blast"), MV("Shell Trap"), MV("Sketch"), MV("Transform"), MV("Mimic"), MV("King's Shield"), MV("Struggle"), MV("Bounce"), MV("Dig"), MV("Dive"), MV("Fly"),
    MV("Freeze Shock"), MV("Geomancy"), MV("Ice Burn"), MV("Phantom Force"), MV("Razor Wind"), MV("Shadow Force"), MV("Skull Bash"), MV("Sky Attack"), MV("Sky Drop"), MV("Solar Beam"), MV("Solar Blade")});
}
// the effect switch (CBM_EFFECT); an effect without a case: nothing
static Bad cbmEffect(Ctx& c, const Entry& m) {
  const AMon &ai = *c.ai, &pl = *c.player; const SState& st = *c.st; const Vols av = st.aiVol, pv = st.plVol; const ASide &sP = c.f->player, &sA = c.f->ai; const int w = c.f->weather, tr = c.f->terrain, mv = m.t->calc;
  auto lost = [&]() { return usableParty(c) == 0; };
  auto sleepB = [&]() { return !(aiCanSleepP(pl, *c.f, c.targetPartner, pv) && !subBlocks(c, m) && !pStatusT(c)); };
  auto primal = [&]() { return w == W_HEAVYRAIN || w == W_HARSHSUN || w == W_STRONGWINDS; };
  auto item0 = [&]() { return !ai.c.item || hasAb(ai, {AB("Klutz")}) || c.f->magicRoom || vhas(av, VB_embargo); };
  switch (m.t->ef) {
    case E_PLACEHOLDER: return zeroB();
    case E_YAWN: { Rows r; r.add(vhas(pv, VB_yawn), -20); r.add(sleepB(), -20); return r.acc(); }
    case E_SLEEP: case E_DARK_VOID: return one(sleepB(), -20);
    case E_REMOVE_TERRAIN: return one(!tr, -20);
    case E_EXPLOSION: {
      if (romEffZero(m, c)) return one(true, -20);
      bool damp = false; auto D = [&](const AMon* p) { if (!damp && p && hasAb(*p, {AB("Damp")}) && hpGT(p->c, 0)) damp = true; }; D(&pl); D(&ai); D(st.partner); D(c.targetPartner); for (int i = 0; i < c.nFoes; i++) D(c.foes[i].p);
      if (damp && !moldBreaker(ai)) return one(true, -20); if (usableParty(c) > 0) return Bad{}; return usableFoes(c) > 0 ? one(true, -20) : one(true, -1); }
    case E_DREAM_EATER: return one(pl.c.status != ST_SLP || hasAb(pl, {AB("Comatose")}), -20);
    case E_ATTACK_UP_HIT: if (m.t->chance != 100) return Bad{};   // fall through
    case E_ATTACK_UP: case E_ATTACK_UP_2: case E_HOWL_RNB: {
      Rows r; const bool no = !canRise(ai, ATK) || !hasMoveCat(ai, CAT_PHYS); r.add(no, -20); if (!no) r.add(!belowPlus2(ai, ATK), -5); if (koGuard(c)) r.add(true, -20); return r.acc(); }
    case E_SPEED_UP: case E_SPEED_UP_2: case E_AUTOTOMIZE: { Rows r; r.add(c.aiFaster, -20); r.add(!canRise(ai, SPE), -20); return r.acc(); }
    case E_STUFF_CHEEKS: if (!isBerry(ai.c.item)) return zeroB(); return setupCase(c, {DEF});
    case E_DEFENSE_UP: case E_DEFENSE_UP_2: case E_DEFENSE_CURL: case E_DEFENSE_UP_3: return setupCase(c, {DEF});
    case E_SP_ATTACK_UP_HIT: if (m.t->chance != 100) return Bad{}; return setupCase(c, {SPA});
    case E_SPECIAL_ATTACK_UP: case E_SPECIAL_ATTACK_UP_2: case E_SPECIAL_ATTACK_UP_3: case E_CALM_MIND: case E_QUIVER_DANCE: return setupCase(c, {SPA});
    case E_SPECIAL_DEFENSE_UP: case E_SPECIAL_DEFENSE_UP_2: return setupCase(c, {SPD});
    case E_EVASION_UP: case E_EVASION_UP_2: case E_MINIMIZE: return one(!canRise(ai, B_EVA), -20);
    case E_COSMIC_POWER: return setupCase(c, {DEF, SPD});
    case E_BULK_UP: case E_DRAGON_DANCE: case E_ATTACK_ACCURACY_UP: case E_COIL: case E_SHIFT_GEAR: return setupCase(c, {ATK});
    case E_CHARGE: { Rows r; r.add(vhas(av, VB_charge) || !canRise(ai, SPD), -20); return setupRows(c, r, true); }
    case E_GEOMANCY: { Rows r; r.add(true, -20); return setupRows(c, r); }
    case E_SHELL_SMASH: { Rows r; if (hasAb(ai, {AB("Contrary")})) { r.add(!canRise(ai, DEF), -20); r.add(!canRise(ai, SPD), -20); } else { r.add(!canRise(ai, ATK), -20); r.add(!canRise(ai, SPA), -20); } return setupRows(c, r, false, true, stage(ai, ATK) > 0); }
    case E_ATTACK_SPATK_UP: case E_GROWTH: return setupCase(c, {ATK, SPA});
    case E_ROTOTILLER: return rototiller(c);
    case E_GEAR_UP: return gearUp(c);
    case E_ACUPRESSURE: { bool all = true; for (int s = B_ATK; s < B_N; s++) if (stage(pl, s) < 6) all = false; return one(subBlocks(c, m) || all, -20); }
    case E_MAGNETIC_FLUX: return magneticFlux(c);
    case E_ATTACK_DOWN: case E_ATTACK_DOWN_2: case E_TICKLE: case E_NOBLE_ROAR: return statDown(c, ATK, hasAb(pl, {AB("Hyper Cutter")}));
    case E_DEFENSE_DOWN: case E_DEFENSE_DOWN_2: return statDown(c, DEF);
    case E_SPEED_DOWN: case E_SPEED_DOWN_2: return statDown(c, SPE);
    case E_SPECIAL_ATTACK_DOWN: case E_SPECIAL_ATTACK_DOWN_2: return statDown(c, SPA);
    case E_SPECIAL_DEFENSE_DOWN: case E_SPECIAL_DEFENSE_DOWN_2: return statDown(c, SPD);
    case E_ACCURACY_DOWN: case E_ACCURACY_DOWN_2: return statDown(c, B_ACC, hasAb(pl, {AB("Keen Eye")}));
    case E_EVASION_DOWN: case E_EVASION_DOWN_2: return statDown(c, B_EVA);
    case E_VENOM_DRENCH: { Rows r; r.add(stage(pl, ATK) <= -6, -20); if (pl.c.status != ST_PSN && pl.c.status != ST_TOX) r.add(true, -20, true); else r.add(hasAb(pl, {AB("Hyper Cutter")}) || statdownBlock(pl), -20); return r.acc(); }
    case E_CAPTIVATE: return one(gendersBlock(ai, pl), -10);
    case E_HAZE: {
      if (pEffNT(c, m)) return one(true, -20); int n = 0;
      for (int s = B_ATK; s < B_N; s++) { if (stage(ai, s) > 0 || (c.partner && stage(*c.partner, s) > 0)) n++; if (stage(pl, s) < 0 || (c.targetPartner && stage(*c.targetPartner, s) < 0)) n++; }
      return one(n > 0, -10 * n); }
    case E_LEVEL_DAMAGE: return one(hasAb(pl, {AB("Wonder Guard")}) && !(m.eff > 1), -20);
    case E_COUNTER: return counterBad(c, CAT_SPEC); case E_MIRROR_COAT: return counterBad(c, CAT_PHYS);
    case E_METAL_BURST: { Rows r; r.add(isIncapacitated(pl, &st) || vhas(pv, VB_confusion) || vhas(pv, VB_attract), -20); r.add(koGuard(c), -20); r.add(c.aiFaster && !(rawKO(c) && sashOrSturdy(ai)), -20); return r.acc(); }
    case E_ROAR: return usableFoes(c) == 0 ? one(true, -20) : one(hasAb(pl, {AB("Suction Cups")}), -20);
    case E_TOXIC_THREAD: { const int sp = stage(pl, SPE); const bool ok = !hasAb(pl, {AB("Clear Body"), AB("White Smoke"), AB("Full Metal Body")}) && (hasAb(pl, {AB("Contrary")}) ? sp < 6 : sp > -6); Rows r; r.add(!ok, -1); r.add(!aiCanPoison(m, c), -20); return r.acc(); }
    case E_TOXIC: case E_POISON: return one(!aiCanPoison(m, c), -20);
    case E_LIGHT_SCREEN: return one(sA.lightScreen || pEffNT(c, m), -20);
    case E_REFLECT: return one(sA.reflect || pEffNT(c, m), -20);
    case E_AURORA_VEIL: return one(sA.auroraVeil || pEffNT(c, m) || w != W_HAIL, -20);
    case E_OHKO: if (mv == MV("Sheer Cold") && hasTy(pl, TY("Ice"))) return zeroB(); return one(!(!(hasAb(pl, {AB("Sturdy")}) && !(moldBreaker(ai) || IDSET("IGNORE_ABILITY_MOVES", mv))) && ai.c.level >= pl.c.level), -20);
    case E_MIST: case E_SAFEGUARD: case E_MUD_SPORT: case E_WATER_SPORT: return one(pEffNT(c, m), -20);   // (the effect itself is never in the AI's field)
    case E_LASER_FOCUS: return focusBad(c, vhas(av, VB_laserfocus)); case E_FOCUS_ENERGY: return focusBad(c, false);
    case E_CONFUSE: case E_SWAGGER: case E_FLATTER: return one(!aiCanConfuse(m, c), -20);
    case E_PARALYZE: return one(!aiCanParalyze(m, c), -20);
    case E_SUBSTITUTE: if (vhas(av, VB_substitute) || hasAb(pl, {AB("Infiltrator")})) return one(true, -20); if (pctIs(ai, [](int h) { return h <= 50; })) return one(true, -20); return one(hasMoveFlag(pl, MF_SOUND), -8);
    case E_LEECH_SEED: return vhas(pv, VB_leechseed) || hasTy(pl, TY("Grass")) || pEffT(c, m) ? one(true, -20) : one(hasAb(pl, {AB("Liquid Ooze")}), -5);
    case E_DISABLE: return vhas(pv, VB_disable) || pEffNT(c, m) ? one(true, -10) : one(!st.playerLastMove, -10);
    case E_ENCORE: return vhas(pv, VB_encore) || pEffT(c, m) ? one(true, -10) : one(!st.playerLastMove, -10);
    case E_SNORE: case E_SLEEP_TALK: return one(ai.c.status != ST_SLP, -20);   // (state.aiWakeTurn: no caller sets it)
    case E_TRAP: case E_MEAN_LOOK: return one(playerTrapped(c) || pEffT(c, m), -20);
    case E_NIGHTMARE: return one(vhas(pv, VB_nightmare) || pl.c.status != ST_SLP || hasAb(pl, {AB("Comatose")}) || pEffT(c, m), -20);
    case E_CURSE: if (hasTy(ai, TY("Ghost"))) return one(vhas(pv, VB_curse) || pEffT(c, m) || pctIs(ai, [](int h) { return h <= 50; }), -20); return setupCase(c, {ATK});
    case E_SPIKES: return one(sP.spikes >= 3 || (pMoveNT(c, m) && sP.spikes == 2), -20);
    case E_STEALTH_ROCK: return one(sP.sr || pMoveNT(c, m), -20);
    case E_TOXIC_SPIKES: return one(sP.toxicSpikes >= 2 || (pMoveNT(c, m) && sP.toxicSpikes == 1), -20);
    case E_STICKY_WEB: return one(sP.stickyWeb, -20);
    case E_FORESIGHT: return one(vhas(pv, VB_foresight) || stage(pl, B_EVA) <= -2 || !hasTy(pl, TY("Ghost")) || pEffT(c, m), -20);
    case E_PERISH_SONG: return perishSong(m, c);
    case E_SANDSTORM: return one(w == W_SAND || primal() || pWeather(c), -20);
    case E_SUNNY_DAY: return one(w == W_SUN || primal() || pWeather(c), -20);
    case E_RAIN_DANCE: return one(w == W_RAIN || primal() || pWeather(c), -20);
    case E_HAIL: return one(w == W_HAIL || w == W_SNOW || primal() || pWeather(c), -20);
    case E_ATTRACT: return one(!aiCanInfatuate(m, c), -20);
    case E_MAGNITUDE: return one(hasAb(pl, {AB("Levitate")}), -20);
    case E_PARTING_SHOT: case E_TELEPORT: return one(lost(), -20);
    case E_BATON_PASS: { Rows r; r.add(lost(), -20); r.add(!((av & (vbit(VB_substitute) | vbit(VB_ingrain) | vbit(VB_magnetrise) | vbit(VB_aquaring) | vbit(VB_powertrick))) || anyRaisedCount(ai) > 0), -5); return r.acc(); }
    case E_BELLY_DRUM: return one(hasAb(ai, {AB("Contrary")}) || pctIs(ai, [](int h) { return h <= 50; }) || stage(ai, ATK) > 0, -20);
    case E_FUTURE_SIGHT: return Bad{};   // (a pending future attack is never in the AI's field)
    case E_FAKE_OUT: return one(!st.aiFirstTurn, -50);
    case E_STOCKPILE: return one(st.aiStockpile >= 3, -20); case E_SPIT_UP: return one(st.aiStockpile <= 1, -20);
    case E_SWALLOW: return st.aiStockpile == 0 ? one(true, -20) : hpEQ(ai.c, ai.maxHP()) ? one(true, -10) : one(pctIs(ai, [](int h) { return h >= 80; }), -5);
    case E_TORMENT: return one(vhas(pv, VB_torment) || pEffT(c, m), -10);
    case E_WILL_O_WISP: return one(!aiCanBurn(m, c), -20);
    case E_MEMENTO: return one(lost() || pEffT(c, m) || (stage(pl, ATK) <= -6 && stage(pl, SPA) <= -6), -20);
    case E_FOLLOW_ME: case E_HELPING_HAND: return helperBad(m, c);
    case E_COACHING: return one(!c.f->doubles || !c.partner || hasAb(*c.partner, {AB("Contrary")}) || isIncapacitated(*c.partner, nullptr), -20);
    case E_TRICK: return one(hasAb(pl, {AB("Sticky Hold")}), -20);
    case E_POLTERGEIST: return one(!pl.c.item, -20);
    case E_INGRAIN: return one(vhas(av, VB_ingrain), -20); case E_AQUA_RING: return one(vhas(av, VB_aquaring), -20);
    case E_RECYCLE: return one(!st.aiUsedItem || ai.c.item, -20);
    case E_IMPRISON: { Rows r; r.add(vhas(av, VB_imprison), -20); r.add(!sharesMove(ai, pl), -20); return r.acc(); }
    case E_REFRESH: { Rows r; r.add(rawKO(c), -20); r.add(!(pl.c.status == ST_PSN || pl.c.status == ST_BRN || pl.c.status == ST_PAR || pl.c.status == ST_TOX), -20); return r.acc(); }
    case E_PSYCHO_SHIFT: case E_HEAL_PULSE: case E_AFTER_YOU: return one(true, -20);
    case E_FLOWER_SHIELD: return one(!hasTy(ai, TY("Grass")) && !(c.f->doubles && c.partner && hasTy(*c.partner, TY("Grass"))), -20);
    case E_AROMATIC_MIST: return one(!c.f->doubles || !c.partner || !canRise(*c.partner, SPD), -20);
    case E_BIDE: return one(!(hasMoveCat(pl, CAT_PHYS) || hasMoveCat(pl, CAT_SPEC)) || pctIs(ai, [](int h) { return h <= 29; }) || pl.c.status == ST_SLP || pl.c.status == ST_FRZ, -20);
    case E_HIT_SWITCH_TARGET: { Rows r; r.add(vhas(pv, VB_perishsong), -20); r.add(koGuard(c), -20); return r.acc(); }
    case E_CONVERSION: { const MInfo* i = ai.nmoves ? mvT(ai.moves[0].calc).info : nullptr; return one(i && i->type && hasTy(ai, i->type), -20); }
    case E_REST: { Rows r; r.add(!aiCanSleepP(ai, *c.f, c.partner, av), -20); healRows(c, r); return r.acc(); }
    case E_RESTORE_HP: case E_MORNING_SUN: case E_SYNTHESIS: case E_MOONLIGHT: case E_SOFTBOILED: case E_ROOST: case E_STRENGTH_SAP: case E_SHORE_UP: return healBad(c);
    case E_PURIFY: return !pl.c.status ? one(true, -20) : healBad(c, 90, -5);
    case E_TEETER_DANCE: return teeterDance(m, c);
    case E_TRANSFORM: return one(vhas(av, VB_transform) || vhas(pv, VB_transform) || vhas(pv, VB_substitute), -20);
    case E_TWO_TURNS_ATTACK: case E_METEOR_BEAM: return one(!(hasIt(ai, {IT("Power Herb")}) && holdOn(ai)), -20);
    case E_RECHARGE: if (hasAb(pl, {AB("Wonder Guard")}) && !(m.eff > 1)) return one(true, -20); return hasAb(ai, {AB("Truant")}) ? Bad{} : randB(3);
    case E_MIMIC: case E_SPITE: case E_SKETCH: return one(!st.playerLastMove, -20);
    case E_PAIN_SPLIT: case E_ENDEAVOR: return one(hpNotLess(ai, pl), -20);
    case E_LOCK_ON: return one(vhas(pv, VB_lockon) || hasAb(ai, {AB("No Guard")}) || hasAb(pl, {AB("No Guard")}) || pEffT(c, m), -20);
    case E_DESTINY_BOND: { Rows r; r.add(vhas(pv, VB_destinybond), -20); r.add(sashOrSturdy(ai), -20); return r.acc(); }
    case E_HEAL_BELL: {
      if (!st.bench && st.benchIsArray) { c.b->set("bench views not handed over"); return Bad{}; }
      const bool snd = m.t->flags & MF_SOUND; bool any = false; auto P = [&](const AMon& p) { if (p.c.status && !(snd && hasAb(p, {AB("Soundproof")}))) any = true; }; P(ai); if (st.bench) for (const AMon& p : *st.bench) P(p); if (st.partner) P(*st.partner);
      return one(!any || pEffNT(c, m), -20); }
    case E_ENDURE: return one(secondaryDamage(ai, c, av) > 0 || hpEQ(ai.c, 1), -20);
    case E_PROTECT: case E_MAT_BLOCK: return protectBad(m, c);
    case E_MIRACLE_EYE: { Rows r; r.add(vhas(pv, VB_miracleeye), -20); r.add(stage(pl, B_EVA) <= -2 || !hasTy(pl, TY("Dark")) || pEffT(c, m), -20); return r.acc(); }
    case E_BURN_UP: return one(!hasTy(ai, TY("Fire")), -20);
    case E_DEFOG: return defogBad(m, c);
    case E_PSYCH_UP: { bool a = false, b = !c.f->doubles; for (int s = B_ATK; s < B_N; s++) { if (stage(ai, s) > 0 || (c.partner && stage(*c.partner, s) > 0)) a = true; if (stage(pl, s) <= 0 || !c.targetPartner || stage(*c.targetPartner, s) <= 0) b = true; } Rows r; r.add(a, -20); r.add(b, -20); return r.acc(); }
    case E_SEMI_INVULNERABLE: { Rows r; r.add(st.playerLastMove && !c.aiFaster && mvT(st.playerLastMove).ef == E_SEMI_INVULNERABLE, -20); r.add((mv == MV("Fly") || mv == MV("Bounce")) && willFaintFromWeather(ai), -20); return r.acc(); }
    case E_HEALING_WISH: {
      if (lost() || pEffT(c, m)) return one(true, -20); if (!st.bench && st.benchIsArray) { c.b->set("bench views not handed over"); return Bad{}; }
      bool hurt = false; auto P = [&](const AMon& p) { if (hpGT(p.c, 0) && hpLT(p.c, p.maxHP())) hurt = true; }; if (st.bench) for (const AMon& p : *st.bench) P(p); if (c.partner) P(*c.partner); return one(!hurt, -20); }
    case E_TAUNT: return one(vhas(pv, VB_taunt) || pEffT(c, m), -20);
    case E_BESTOW: return one(item0(), -20);
    case E_ROLE_PLAY: { Rows r; r.add(ai.c.ability == pl.c.ability || !pl.c.ability || ABSET("ROLEPLAY_BAN", pl.c.ability) || ABSET("ROLEPLAY_BAN_ATK", ai.c.ability), -20); r.add(true, -2); return r.acc(); }
    case E_WISH: return one(st.aiWish, -20);
    case E_ASSIST: case E_MAGIC_COAT: return one(!hasMoveFlag(pl, MF_MAGICCOAT), -20);
    case E_BELCH: return one(!isBerry(st.aiUsedItem), -20);
    case E_SKILL_SWAP: return one(!ai.c.ability || !pl.c.ability || ABSET("SKILLSWAP_BAN", ai.c.ability) || ABSET("SKILLSWAP_BAN", pl.c.ability), -20);
    case E_WORRY_SEED: return one(hasAb(pl, {AB("Insomnia")}) || ABSET("WORRYSEED_BAN", pl.c.ability), -20);
    case E_GASTRO_ACID: return one(vhas(pv, VB_gastroacid) || ABSET("GASTRO_BAN", pl.c.ability), -20);
    case E_ENTRAINMENT: return one(!ai.c.ability || ABSET("ENTRAIN_BAN_ATK", ai.c.ability) || ABSET("SIMPLEBEAM_BAN", pl.c.ability), -20);
    case E_SIMPLE_BEAM: return one(hasAb(pl, {AB("Simple")}) || ABSET("SIMPLEBEAM_BAN", pl.c.ability), -20);
    case E_SNATCH: return one(!hasMoveFlag(pl, 8) || pEffNT(c, m), -20);
    case E_POWER_TRICK: return one(ai.c.rawStats[DEF] >= ai.c.rawStats[ATK] && !hasMoveCat(ai, CAT_PHYS), -20);
    case E_POWER_SWAP: return one(stage(ai, ATK) >= stage(pl, ATK) && stage(ai, SPA) >= stage(pl, SPA), -20);
    case E_GUARD_SWAP: return one(stage(ai, DEF) >= stage(pl, DEF) && stage(ai, SPD) >= stage(pl, SPD), -20);
    case E_SPEED_SWAP: return one(c.f->trickRoom || ai.c.rawStats[SPE] >= pl.c.rawStats[SPE], -10);
    case E_HEART_SWAP: return one(anyRaisedCount(ai) >= anyRaisedCount(pl) && loweredCount(ai) <= loweredCount(pl), -20);
    case E_POWER_SPLIT: return one((ai.c.rawStats[ATK] & 0xff) + (ai.c.rawStats[SPA] & 0xff) >= (pl.c.rawStats[ATK] & 0xff) + (pl.c.rawStats[SPA] & 0xff), -20);
    case E_GUARD_SPLIT: return one((ai.c.rawStats[DEF] & 0xff) + (ai.c.rawStats[SPD] & 0xff) >= (pl.c.rawStats[DEF] & 0xff) + (pl.c.rawStats[SPD] & 0xff), -20);
    case E_ME_FIRST: if (!st.playerLastMove || !c.aiFaster) return one(true, -20); return cbmRecurse(c, m, st.playerLastMove);
    case E_MIRROR_MOVE: case E_COPYCAT: return cbmRecurse(c, m, st.playerLastMove);
    case E_NATURAL_GIFT: return one(hasAb(ai, {AB("Klutz")}) || c.f->magicRoom || !isBerry(ai.c.item), -20);
    case E_GRASSY_TERRAIN: return one(tr == TR_GRASSY || pTerrain(c), -20); case E_ELECTRIC_TERRAIN: return one(tr == TR_ELECTRIC || pTerrain(c), -20);
    case E_PSYCHIC_TERRAIN: return one(tr == TR_PSYCHIC || pTerrain(c), -20); case E_MISTY_TERRAIN: return one(tr == TR_MISTY || pTerrain(c), -20);
    case E_TRICK_ROOM: return one(pMoveIs(c, MV("Trick Room")) || c.f->trickRoom, -20);
    case E_MAGIC_ROOM: return one(c.f->magicRoom || pMoveNT(c, m), -20); case E_WONDER_ROOM: return one(c.f->wonderRoom || pMoveNT(c, m), -20); case E_GRAVITY: return one(c.f->gravity || pMoveNT(c, m), -20);
    case E_ION_DELUGE: case E_FAIRY_LOCK: case E_LUCKY_CHANT: return one(pMoveNT(c, m), -20);   // (never up in the AI's field)
    case E_FLING: return one(item0() || ITSET("FLING_ZERO", ai.c.item) || formItem(ai), -20);
    case E_EMBARGO: return one(hasAb(pl, {AB("Klutz")}) || c.f->magicRoom || vhas(pv, VB_embargo) || pMoveT(c, m), -20);
    case E_POWDER: { bool fire = false; for (int i = 0; i < pl.nmoves; i++) { const MInfo* x = mvT(pl.moves[i].calc).info; if (x && x->type == TY("Fire")) fire = true; } return one(!fire || pMoveT(c, m), -20); }
    case E_TELEKINESIS: { const std::string& n = dex().sp[pl.c.name].name; bool nm = false; for (const char* x : {"Diglett", "Dugtrio", "Sandygast", "Palossand", "Gengar-Mega"}) if (n.find(x) != std::string::npos) nm = true; return one((pv & (vbit(VB_ingrain) | vbit(VB_smackdown) | vbit(VB_telekinesis))) || c.f->gravity || nm || pMoveT(c, m), -20); }
    case E_HEAL_BLOCK: return one(vhas(pv, VB_healblock) || pMoveT(c, m), -20);
    case E_SOAK: return one(pMoveT(c, m) || (pl.c.ntypes == 1 && pl.c.types[0] == TY("Water")), -20);
    case E_THIRD_TYPE: return one(pMoveT(c, m) || (mv == MV("Trick-or-Treat") && hasTy(pl, TY("Ghost"))) || (mv == MV("Forest's Curse") && hasTy(pl, TY("Grass"))), -20);
    case E_ELECTRIFY: return one(c.aiFaster || pMoveT(c, m), -10);
    case E_TOPSY_TURVY: { const int pos = anyRaisedCount(pl), neg = loweredCount(pl); return pos == 0 || pMoveT(c, m) ? one(true, -20) : one(neg < pos, -5); }
    case E_DO_NOTHING: return one(true, -25);
    case E_INSTRUCT: {
      const int im = st.playerLastMove; const Eff ie = im ? mvT(im).ef : E_none;
      if (!im || instructBanned(im) || isAny(ie, {E_RECHARGE, E_MIRROR_MOVE, E_COPYCAT, E_METRONOME, E_ASSIST, E_SLEEP_TALK, E_ME_FIRST, E_NATURE_POWER}) || pMoveT(c, m) || vhas(pv, VB_lockedmove) || vhas(pv, VB_multipleturns)) return one(true, -20);
      if (c.f->doubles) return one(true, -20); if (im == MV("Mind Blown")) return Bad{};
      return (mvT(im).target & 0x6d) && im != MV("Steel Beam") ? one(true, -20) : one(true, -5); }
    case E_QUASH: return one(!c.f->doubles || !c.aiFaster || pMoveT(c, m), -20);
    case E_SUCKER_PUNCH: return st.aiLastMove && st.aiLastMove == MV("Sucker Punch") ? randB(1) : Bad{};
    case E_TAILWIND: return one(sA.tailwind || pMoveIs(c, MV("Tailwind")) || c.f->trickRoom, -20);
    case E_MAGNET_RISE: return one(c.f->gravity || (av & (vbit(VB_magnetrise) | vbit(VB_ingrain) | vbit(VB_smackdown))) || (hasIt(ai, {IT("Iron Ball")}) && holdOn(ai)) || !engineGrounded(ai, c.f, av), -20);
    case E_CAMOUFLAGE: return one(hasTy(ai, TY("Normal")), -20);
    case E_LAST_RESORT: return one(lastResortUnusable(c), -60);
    case E_SYNCHRONOISE: { bool sh = false; for (int i = 0; i < ai.c.ntypes; i++) if (hasTy(pl, ai.c.types[i])) sh = true; return one(!sh, -20); }
    case E_SKY_DROP: { Rows r; r.add(hasTy(pl, TY("Flying")), -10); r.add(willFaintFromWeather(ai) || subBlocks(c, m) || pl.c.weightkg >= 200, -10); return r.acc(); }
    case E_NO_RETREAT: { Rows r; r.add(koGuard(c), -20); r.add(hasAb(pl, {AB("Unaware")}) || stage(ai, SPA) > 0, -20, true); return r.acc(); }
    case E_PLEDGE: { const DblIn& d = D_(c); const AMon* p = st.partner; return one(c.f->doubles && p && d.partnerMove && mvT(d.partnerMove).ef == E_PLEDGE && d.partnerMove != mv && (p->c.status == ST_SLP || p->c.status == ST_FRZ) && hpGT(p->c, 0), -10); }
    default: return Bad{};
  }
}
static bool romSemiInvulnerable(Vols pv, int fl) {
  if (vhas(pv, VB_phantomforce) || vhas(pv, VB_shadowforce)) return true;
  if ((pv & (vbit(VB_fly) | vbit(VB_bounce) | vbit(VB_skydrop))) && !(fl & MF_INAIR)) return true;
  if (vhas(pv, VB_dive) && !(fl & MF_UNDERWATER)) return true;
  return vhas(pv, VB_dig) && !(fl & MF_UNDERGROUND);
}
Bad checkBadMove(Ctx& c, const Entry& m) {
  const AMon &ai = *c.ai, &pl = *c.player; const MvT& t = *m.t; const int eff = t.eff, fl = t.flags, tgt = t.target, id = t.calc; const Eff ef = t.ef; const bool status = t.split == 2; const int type = aiMoveType(m, ai);
  const Vols pv = c.st->plVol, av = c.st->aiVol; int prio = m.priority;
  const bool slotNP = m.label == MV("Nature Power") && id != MV("Nature Power"); if (slotNP) prio = hasAb(ai, {AB("Prankster")}) ? 1 : 0;
  if (!(tgt & 0x10)) {
    if ((fl & MF_POWDER) && (hasTy(pl, TY("Grass")) || hasAb(pl, {AB("Overcoat")}))) return one(true, -20);
    const bool ignoreAb = moldBreaker(ai) || IDSET("IGNORE_ABILITY_MOVES", id);
    if (type == TY("Ground") && !engineGrounded(pl, c.f, pv) && ((hasAb(pl, {AB("Levitate")}) && ignoreAb) || vhas(pv, VB_magnetrise) || vhas(pv, VB_telekinesis)) && id != MV("Thousand Arrows")) return one(true, -20);
    if (ef != E_SEMI_INVULNERABLE && c.aiFaster && romSemiInvulnerable(pv, fl)) return one(true, -20);
    if (!status && aiEffZero(m, c)) return one(true, -20);
    const bool nonvol = EFSET("NONVOL_STATUS", eff), lowering = EFSET("STAT_LOWERING", eff), sleepE = EFSET("SLEEP_EFF", eff);
    if (!ignoreAb) {
      const int ab = pl.c.ability; int pen = 0;   // 1: -20, 2: -40, 3: score 0 unless super effective
      if (ab == AB("Magic Guard")) pen = isAny(ef, {E_LEECH_SEED, E_TOXIC, E_POISON, E_WILL_O_WISP}) || (ef == E_CURSE && hasTy(ai, TY("Ghost")));
      else if (ab == AB("Volt Absorb") || ab == AB("Lightning Rod") || ab == AB("Motor Drive")) pen = type == TY("Electric");
      else if (ab == AB("Water Absorb") || ab == AB("Dry Skin") || ab == AB("Storm Drain")) pen = type == TY("Water");
      else if (ab == AB("Flash Fire")) pen = type == TY("Fire");
      else if (ab == AB("Wonder Guard")) pen = 3;
      else if (ab == AB("Sap Sipper")) pen = type == TY("Grass");
      else if (ab == AB("Soundproof")) pen = (fl & MF_SOUND) != 0;
      else if (ab == AB("Bulletproof")) pen = (fl & MF_BALLISTIC) != 0;
      else if (ab == AB("Queenly Majesty") || ab == AB("Dazzling")) pen = prio > 0 && !(tgt & 0x50);
      else if (ab == AB("Aroma Veil")) pen = IDSET("AROMA_VEIL_MOVES", id);
      else if (ab == AB("Sweet Veil")) pen = sleepE;
      else if (ab == AB("Flower Veil")) pen = hasTy(pl, TY("Grass")) && (nonvol || lowering);
      else if (ab == AB("Magic Bounce")) pen = (fl & MF_MAGICCOAT) != 0;
      else if (ab == AB("Contrary") || ab == AB("Defiant") || ab == AB("Competitive")) pen = lowering;
      else if (ab == AB("Clear Body") || ab == AB("White Smoke") || ab == AB("Full Metal Body")) pen = lowering || ef == E_PARTING_SHOT;
      else if (ab == AB("Hyper Cutter")) pen = (ef == E_ATTACK_DOWN || ef == E_ATTACK_DOWN_2) && !isMv(id, {MV("Play Nice"), MV("Noble Roar"), MV("Tearful Look"), MV("Venom Drench")});
      else if (ab == AB("Keen Eye")) pen = ef == E_ACCURACY_DOWN || ef == E_ACCURACY_DOWN_2;
      else if (ab == AB("Big Pecks")) pen = ef == E_DEFENSE_DOWN || ef == E_DEFENSE_DOWN_2;
      else if (ab == AB("Comatose")) pen = nonvol;
      else if (ab == AB("Shields Down")) pen = nonvol && hasAb(ai, {AB("Shields Down")}) && meteorMinior(ai) && !vhas(av, VB_gastroacid);
      else if (ab == AB("Leaf Guard")) pen = nonvol && isSun(c.f->weather) && !(c.f->airLock || noWeatherAb(ai) || noWeatherAb(pl));
      else if (ab == AB("Shield Dust")) pen = (ef == E_FAKE_OUT && id != MV("First Impression")) || id == MV("Nuzzle") ? 2 : 0;
      else if (ab == AB("Inner Focus")) pen = ef == E_FAKE_OUT && id != MV("First Impression") ? 2 : 0;
      if (pen == 3) { if (!(m.eff > 1)) return zeroB(); } else if (pen) return one(true, pen == 2 ? -40 : -20);
      const AMon* tp = c.targetPartner;
      if (tp && c.f->doubles) {
        const bool redirectOk = !(id == MV("Sky Drop") || id == MV("Snipe Shot") || hasAb(ai, {AB("Stalwart"), AB("Propeller Tail")}));
        if (hasAb(*tp, {AB("Aroma Veil")}) && IDSET("AROMA_VEIL_MOVES", id)) return one(true, -20);
        if (hasAb(*tp, {AB("Storm Drain")}) && type == TY("Water") && redirectOk && !(tgt & 0x138)) return one(true, -20);
        if (hasAb(*tp, {AB("Lightning Rod")}) && type == TY("Electric") && redirectOk && !(tgt & 0x138)) return one(true, -20);
        if (hasAb(*tp, {AB("Magic Bounce")}) && (fl & MF_MAGICCOAT) && (tgt & 0x48)) return one(true, -20);
        if (hasAb(*tp, {AB("Sweet Veil")}) && sleepE) return one(true, -20);
        if (hasAb(*tp, {AB("Flower Veil")}) && hasTy(pl, TY("Grass")) && (nonvol || lowering)) return one(true, -20);
        if (hasAb(*tp, {AB("Queenly Majesty"), AB("Dazzling")}) && prio > 0 && !(tgt & 0x50)) return one(true, -20);
      }
    }
    if (hasAb(ai, {AB("Prankster")}) && hasTy(pl, TY("Dark")) && (status || slotNP) && !(tgt & 0x50)) return one(true, -20);
    if (sleepE && terrainAffects(pl, *c.f, pv, TR_ELECTRIC)) return one(true, -20);
    if ((nonvol || EFSET("CONFUSION_EFF", eff)) && terrainAffects(pl, *c.f, pv, TR_MISTY)) return one(true, -20);
    if (prio > 0 && !(tgt & 0x50) && terrainAffects(pl, *c.f, pv, TR_PSYCHIC)) return one(true, -20);
  }
  if (vhas(av, VB_throatchop) && (fl & MF_SOUND)) return zeroB();
  if (vhas(av, VB_healblock) && EFSET("HEAL_BLOCKED", eff)) return zeroB();
  if (!(c.f->airLock || noWeatherAb(ai) || noWeatherAb(pl))) {
    const int w = c.f->weather;
    if ((w == W_HEAVYRAIN || w == W_HARSHSUN || w == W_STRONGWINDS) && isMv(id, {MV("Rain Dance"), MV("Sunny Day"), MV("Sandstorm"), MV("Hail")})) return one(true, -20);
    if (!status && w == W_HARSHSUN && type == TY("Water")) return one(true, -20);
    if (!status && w == W_HEAVYRAIN && type == TY("Fire")) return one(true, -20);
  }
  return cbmEffect(c, m);
}
}  // namespace ai
