// Loads engine/data/aidex.json (see aidex.h).
#include "aidex.h"
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <mutex>
#include <sstream>
#include <utility>

namespace ai {
static Dex D;
const Dex& dex() { return D; }
const char* TARGETS[] = {"any", "normal", "self", "adjacentAlly", "adjacentAllyOrSelf", "adjacentFoe", "allAdjacent", "allAdjacentFoes", "allies", "allySide",
  "allyTeam", "foeSide", "all", "randomNormal", "scripted", nullptr};
int targetByName(const std::string& s) { for (int i = 0; TARGETS[i]; i++) if (s == TARGETS[i]) return i; return -1; }
uint64_t flagBit(const std::string& f) {
  static const std::pair<const char*, uint64_t> T[] = {{"contact", F_CONTACT}, {"protect", F_PROTECT}, {"mirror", F_MIRROR}, {"punch", F_PUNCH}, {"bite", F_BITE},
    {"sound", F_SOUND}, {"powder", F_POWDER}, {"bullet", F_BULLET}, {"pulse", F_PULSE}, {"slicing", F_SLICING}, {"wind", F_WIND}, {"defrost", F_DEFROST}, {"heal", F_HEAL},
    {"gravity", F_GRAVITY}, {"charge", F_CHARGE}, {"recharge", F_RECHARGE}, {"bypasssub", F_BYPASSSUB}, {"dance", F_DANCE}};
  for (auto& p : T) if (f == p.first) return p.second;
  return F_OTHER;
}
static int look(const std::unordered_map<std::string, int>& m, const std::string& s) { auto it = m.find(s); return it == m.end() ? -1 : it->second; }
int spByName(const std::string& s) { return look(D.spName, s); }
int mvByName(const std::string& s) { return look(D.mvName, s); }
int itByName(const std::string& s) { return s.empty() ? 0 : look(D.itName, s); }
int abByName(const std::string& s) { return s.empty() ? 0 : look(D.abName, s); }
int tyByName(const std::string& s) { return look(D.tyName, s); }
int naByName(const std::string& s) { return look(D.naName, s); }
int weatherByName(const std::string& s) {
  static const char* W[] = {"", "Sun", "Rain", "Sand", "Hail", "Snow", "Harsh Sunshine", "Heavy Rain", "Strong Winds"};
  for (int i = 0; i < 9; i++) if (s == W[i]) return i; return -1; }
int terrainByName(const std::string& s) { static const char* T[] = {"", "Electric", "Grassy", "Misty", "Psychic"}; for (int i = 0; i < 5; i++) if (s == T[i]) return i; return -1; }
const std::vector<uint8_t>& abSetOf(const std::string& n) { auto it = D.abSets.find(n); if (it == D.abSets.end()) { fprintf(stderr, "ai: no set %s\n", n.c_str()); abort(); } return it->second; }
const std::vector<uint8_t>& itSetOf(const std::string& n) { auto it = D.itSets.find(n); if (it == D.itSets.end()) { fprintf(stderr, "ai: no set %s\n", n.c_str()); abort(); } return it->second; }
static int statOf(const std::string& s) { static const char* S[] = {"hp", "atk", "def", "spa", "spd", "spe"}; for (int i = 0; i < 6; i++) if (s == S[i]) return i; return -1; }

bool loadDex(const std::string& path, std::string* err) {
  static std::mutex mu; static bool done = false; std::lock_guard<std::mutex> lk(mu); if (done) return true;
  std::ifstream f(path); if (!f) { *err = "cannot read " + path; return false; }
  std::stringstream ss; ss << f.rdbuf(); json::Value j;
  try { j = json::parse(ss.str()); } catch (std::exception& e) { *err = e.what(); return false; }
  // types first (every other table refers to them by name); index 0 = '???' in the calc's list, so types are kept 1-based: 0 = no type
  D.ty.push_back(TypeD{});
  // (an effectiveness of null = JS undefined: a product with it is NaN)
  for (size_t i = 0; i < j["types"].size(); i++) { auto& t = j["types"][i]; TypeD d; d.id = t["id"].s; d.name = t["name"].s;
    for (size_t k = 0; k < t["eff"].size(); k++) d.eff.push_back(t["eff"][k].kind == json::Value::Num ? t["eff"][k].n : __builtin_nan(""));
    D.ty.push_back(d); D.tyName[d.name] = (int)D.ty.size() - 1; }
  auto tid = [&](const json::Value& v) { return v.kind == json::Value::Str ? tyByName(v.s) : 0; };
  D.ab.push_back(""); for (size_t i = 0; i < j["abilities"].size(); i++) { D.ab.push_back(j["abilities"][i]["name"].s); D.abName[D.ab.back()] = (int)D.ab.size() - 1; }
  D.na.push_back(NatureD{});
  for (size_t i = 0; i < j["natures"].size(); i++) { auto& n = j["natures"][i]; NatureD d; d.id = n["id"].s; d.name = n["name"].s; d.plus = statOf(n["plus"].s); d.minus = statOf(n["minus"].s); D.na.push_back(d); D.naName[d.name] = (int)D.na.size() - 1; }
  D.sp.push_back(SpeciesD{});
  for (size_t i = 0; i < j["species"].size(); i++) { auto& s = j["species"][i]; SpeciesD d; d.id = s["id"].s; d.name = s["name"].s;
    for (size_t k = 0; k < s["types"].size() && k < 2; k++) d.types[d.ntypes++] = tid(s["types"][k]);
    for (int k = 0; k < 6; k++) d.bs[k] = (int)s["bs"][k].n;
    d.w = s["w"].n; for (size_t k = 0; k < s["ab"].size(); k++) d.ab.push_back(abByName(s["ab"][k].s));
    d.gender = s["gender"].s.empty() ? 0 : s["gender"].s[0]; d.nfe = s["nfe"].truthy();
    D.sp.push_back(d); D.spName[d.name] = (int)D.sp.size() - 1; D.spId[d.id] = (int)D.sp.size() - 1; }
  for (size_t i = 1; i < D.sp.size(); i++) { auto& s = j["species"][i - 1]; D.sp[i].base = s["base"].s.empty() ? 0 : spByName(s["base"].s);
    if (s["preMega"].size() == 2) { D.sp[i].preMega = spByName(s["preMega"][0].s); D.sp[i].preMegaAb = s["preMega"][1].s.empty() ? 0 : abByName(s["preMega"][1].s); } }
  D.it.push_back(ItemD{});
  for (size_t i = 0; i < j["items"].size(); i++) { auto& t = j["items"][i]; ItemD d; d.id = t["id"].s; d.name = t["name"].s; d.berry = t["berry"].truthy();
    if (!t["ng"].isNull()) { d.hasNg = true; d.ngP = (int)t["ng"]["p"].n; d.ngT = tid(t["ng"]["t"]); }
    if (!t["gift"].isNull()) { d.hasGift = true; d.giftP = (int)t["gift"]["p"].num_or(0); d.giftT = tid(t["gift"]["t"]); }
    d.mega = t["mega"].s.empty() ? 0 : spByName(t["mega"].s); d.boostType = tid(t["boostType"]); d.resistType = tid(t["resistType"]); d.fling = (int)t["fling"].num_or(0);
    d.seedStat = t["seed"].s.empty() ? -1 : statOf(t["seed"].s);
    const std::string& n = d.name; d.isZ = n.find(" Z") != std::string::npos; d.isPlate = n.find("Plate") != std::string::npos; d.isDrive = n.find("Drive") != std::string::npos;
    d.isMemory = n.find("Memory") != std::string::npos; d.isGriseous = n.find("Griseous") != std::string::npos;
    if (d.isMemory) d.holdType = tyByName(n.substr(0, n.find(' ')));
    if (d.isDrive) d.holdType = n == "Burn Drive" ? tyByName("Fire") : n == "Chill Drive" ? tyByName("Ice") : n == "Douse Drive" ? tyByName("Water") : n == "Shock Drive" ? tyByName("Electric") : 0;
    if (n.size() > 4 && n.compare(n.size() - 4, 4, " Gem") == 0) d.gemType = tyByName(n.substr(0, n.size() - 4));
    if (n.find("Seed") != std::string::npos) { size_t sp = n.find(' '); d.seedTerrain = terrainByName(sp == std::string::npos ? n : n.substr(0, sp)); if (d.seedTerrain < 0) d.seedTerrain = 0; }
    D.it.push_back(d); D.itName[d.name] = (int)D.it.size() - 1; if (d.gemType > 0 && d.gemType < 32) D.gemOf[d.gemType] = (int)D.it.size() - 1; }
  D.mv.push_back(MoveD{});
  for (size_t i = 0; i < j["moves"].size(); i++) { auto& m = j["moves"][i]; MoveD d; d.id = m["id"].s; d.name = m["name"].s; d.type = tid(m["type"]);
    const std::string& c = m["cat"].s; d.cat = c == "Physical" ? CAT_PHYS : c == "Special" ? CAT_SPEC : c == "Status" ? CAT_STATUS : CAT_NONE;
    d.bp = (int)m["bp"].num_or(0); for (size_t k = 0; k < m["flags"].size(); k++) d.flags |= flagBit(m["flags"][k].s);
    d.zbp = (int)m["zbp"].num_or(0); d.maxbp = (int)m["maxbp"].num_or(0);
    for (auto& kv : *m.o) { const std::string& k = kv.first; const json::Value& v = kv.second;
      if (k == "id" || k == "name" || k == "type" || k == "cat" || k == "bp" || k == "flags" || k == "zbp" || k == "maxbp") continue;
      if (k == "priority") d.priority = (int)v.n; else if (k == "secondaries") d.hasSecondaries = v.truthy(); else if (k == "willCrit") d.willCrit = v.truthy();
      else if (k == "recoil") d.hasRecoil = v.truthy(); else if (k == "drain") d.hasDrain = v.truthy(); else if (k == "hasCrashDamage") d.hasCrashDamage = v.truthy();
      else if (k == "mindBlownRecoil") d.mindBlownRecoil = v.truthy(); else if (k == "struggleRecoil") d.struggleRecoil = v.truthy();
      else if (k == "breaksProtect") d.breaksProtect = v.truthy(); else if (k == "ignoreDefensive") d.ignoreDefensive = v.truthy();
      else if (k == "isZ") d.isZ = v.truthy(); else if (k == "isMax") d.isMax = v.truthy();
      else if (k == "multihit") { if (v.kind == json::Value::Num) d.multihit0 = d.multihit1 = (int)v.n; else { d.multihit0 = (int)v[0].n; d.multihit1 = (int)v[1].n; } }
      else if (k == "self") { d.selfBoostAtk = (int)v["boosts"]["atk"].num_or(0); d.selfBoostSpa = (int)v["boosts"]["spa"].num_or(0); }
      else if (k == "target") d.target = targetByName(v.s);
      else if (k == "overrideOffensiveStat") d.overrideOffStat = v.s; else if (k == "overrideDefensiveStat") d.overrideDefStat = v.s;
      else if (k == "overrideOffensivePokemon") d.overrideOffPokemon = v.s; else if (k == "overrideDefensivePokemon") d.overrideDefPokemon = v.s;
      else d.unknownFields = true; }
    D.mv.push_back(d); D.mvName[d.name] = (int)D.mv.size() - 1; D.mvId[d.id] = (int)D.mv.size() - 1; }
  // ai.js's own constants
  { std::vector<std::string> v; for (size_t i = 0; i < j["aiCbm"].size(); i++) v.push_back(j["aiCbm"][i].s); D.aiSets["CBM_EFFECT"] = v; }
  for (auto& kv : *j["aiSets"].o) { std::vector<std::string> v; for (size_t i = 0; i < kv.second.size(); i++) v.push_back(kv.second[i].s);
    std::vector<uint8_t> a(D.ab.size() + 1, 0), t(D.it.size() + 1, 0); for (auto& n : v) { const int x = abByName(n), y = itByName(n); if (x > 0) a[x] = 1; if (y > 0) t[y] = 1; }
    D.abSets[kv.first] = a; D.itSets[kv.first] = t; D.aiSets[kv.first] = v; }
  for (size_t i = 0; i < D.it.size(); i++) { auto& x = j["aiItems"][i ? D.it[i].name : std::string()]; D.it[i].romFling = (int)x["fling"].num_or(0); D.it[i].oobP = (int)x["ngBP"].num_or(0); D.it[i].oobT = tid(x["ngType"]); }
  for (auto& kv : *j["aiFriend"].o) { auto it = D.spId.find(kv.first); if (it != D.spId.end()) D.sp[it->second].friendship = (int)kv.second.n; }
  D.info = j["info"]; D.romD = j["romD"]; D.romAI = j["romAI"];
  done = true; return true;
}
}  // namespace ai
