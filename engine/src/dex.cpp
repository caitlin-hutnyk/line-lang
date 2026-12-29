// Loads engine/data/dex.json (exported from the R&B-patched Showdown dex by engine/gen/export.js) into DEX tables indexed by the ids.h enums.
#include <algorithm>
#include <fstream>
#include <sstream>
#include "core.h"
#include "json.h"

namespace rnb {
Dex DEX;
static std::vector<std::string> sortedKeys(const json::Value& o) { std::vector<std::string> k; for (auto& p : *o.o) k.push_back(p.first); std::sort(k.begin(), k.end()); return k; }
static int indexIn(const std::vector<std::string>& ids, const std::string& id) { auto it = std::lower_bound(ids.begin(), ids.end(), id); return (it != ids.end() && *it == id) ? (int)(it - ids.begin()) + 1 : 0; }
static std::string toID(const std::string& s) { std::string o; for (char c : s) { if (c >= 'A' && c <= 'Z') o += (char)(c - 'A' + 'a'); else if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) o += c; } return o; }
int Dex::typeIndex(const std::string& name) const { std::string id = toID(name); return indexIn(typeIds, id); }
static int statIndex(const std::string& s) { if (s == "atk") return ATK; if (s == "def") return DEF; if (s == "spa") return SPA; if (s == "spd") return SPD; if (s == "spe") return SPE; if (s == "accuracy") return ACC; if (s == "evasion") return EVA; return -1; }
static Boosts boostsOf(const json::Value& v) { Boosts b; if (v.kind != json::Value::Obj) return b; for (auto& p : *v.o) { int s = statIndex(p.first); if (s >= 0) b.add(s, p.second.int_or(0)); } return b; }
static Tgt tgtOf(const std::string& t) {
  static const char* names[] = {"normal", "any", "self", "adjacentFoe", "allAdjacentFoes", "allAdjacent", "all", "foeSide", "allySide", "allyTeam", "allies", "adjacentAlly", "adjacentAllyOrSelf", "randomNormal", "scripted", "none"};
  for (int i = 0; i < 16; i++) if (t == names[i]) return (Tgt)i; return TG_NORMAL; }
static uint64_t flagOf(const std::string& f) {
  static const std::pair<const char*, uint64_t> F[] = {{"contact", F_CONTACT}, {"protect", F_PROTECT}, {"mirror", F_MIRROR}, {"punch", F_PUNCH}, {"bite", F_BITE}, {"sound", F_SOUND},
    {"powder", F_POWDER}, {"bypasssub", F_BYPASSSUB}, {"heal", F_HEAL}, {"defrost", F_DEFROST}, {"pulse", F_PULSE}, {"slicing", F_SLICING}, {"wind", F_WIND}, {"distance", F_DISTANCE},
    {"charge", F_CHARGE}, {"recharge", F_RECHARGE}, {"futuremove", F_FUTUREMOVE}, {"snatch", F_SNATCH}, {"reflectable", F_REFLECTABLE}, {"nosleeptalk", F_NOSLEEPTALK},
    {"failinstruct", F_FAILINSTRUCT}, {"cantusetwice", F_CANTUSETWICE}, {"dance", F_DANCE}, {"gravity", F_GRAVITY}, {"nonsky", F_NONSKY}, {"mustpressure", F_MUSTPRESSURE},
    {"allyanim", F_ALLYANIM}, {"metronome", F_METRONOME}, {"noparentalbond", F_NOPARENTALBOND}, {"bullet", F_BULLET},
    {"pledgecombo", F_PLEDGECOMBO}, {"failencore", F_FAILENCORE}, {"failcopycat", F_FAILCOPYCAT}, {"failmefirst", F_FAILMEFIRST}, {"failmimic", F_FAILMIMIC}, {"noassist", F_NOASSIST}, {"nosketch", F_NOSKETCH}};
  for (auto& p : F) if (f == p.first) return p.second; return 0; }
static void meta(const std::string& key, const json::Value& cbs, std::vector<std::string>* names) {
  if (cbs.kind != json::Value::Obj) return;
  for (auto& p : *cbs.o) { Dex::Meta m; m.has = true; const auto& v = p.second; if (v["order"].kind == json::Value::Num) { m.hasOrder = true; m.order = v["order"].n; }
    m.priority = v["priority"].num_or(0); m.subOrder = v["subOrder"].num_or(0); DEX.metaList.emplace_back(key + "|" + p.first, m); if (names) names->push_back(p.first); }
}
bool loadDex(const std::string& path, std::string* err) {
  std::ifstream f(path); if (!f) { if (err) *err = "cannot open " + path; return false; }
  std::stringstream ss; ss << f.rdbuf(); json::Value d;
  try { d = json::parse(ss.str()); } catch (std::exception& e) { if (err) *err = e.what(); return false; }
  DEX = Dex();
  DEX.moveIds = sortedKeys(d["moves"]); DEX.speciesIds = sortedKeys(d["species"]); DEX.abilityIds = sortedKeys(d["abilities"]); DEX.itemIds = sortedKeys(d["items"]);
  DEX.condIds = sortedKeys(d["conditions"]); DEX.typeIds = sortedKeys(d["types"]); DEX.natureIds = sortedKeys(d["natures"]);
  if ((int)DEX.moveIds.size() + 1 != M_COUNT || (int)DEX.speciesIds.size() + 1 != S_COUNT || (int)DEX.abilityIds.size() + 1 != A_COUNT || (int)DEX.itemIds.size() + 1 != I_COUNT ||
      (int)DEX.condIds.size() + 1 != C_COUNT || (int)DEX.typeIds.size() + 1 != T_COUNT) { if (err) *err = "dex.json does not match ids.h (re-run engine/gen/export.js and rebuild)"; return false; }
  DEX.ntypes = (int)DEX.typeIds.size();
  DEX.types.resize(T_COUNT);
  for (auto& id : DEX.typeIds) { int ti = indexIn(DEX.typeIds, id); const auto& t = d["types"][id]; DEX.types[ti].name = t["name"].str_or(id); memset(DEX.types[ti].damageTaken, 0, sizeof DEX.types[ti].damageTaken); }
  // status-like damageTaken keys are kept in the same array after the types: index T_COUNT + k
  for (auto& id : DEX.typeIds) { int ti = indexIn(DEX.typeIds, id); const auto& dt = d["types"][id]["damageTaken"]; if (dt.kind != json::Value::Obj) continue;
    for (auto& p : *dt.o) { int ai = DEX.typeIndex(p.first); if (ai > 0 && ai < 24 && p.first[0] >= 'A' && p.first[0] <= 'Z') DEX.types[ti].damageTaken[ai] = (uint8_t)p.second.int_or(0); else DEX.types[ti].other.emplace_back(p.first, (uint8_t)p.second.int_or(0)); } }
  DEX.natures.resize(N_COUNT);
  for (auto& id : DEX.natureIds) { int ni = indexIn(DEX.natureIds, id); const auto& n = d["natures"][id]; DEX.natures[ni].name = n["name"].str_or(id);
    DEX.natures[ni].plus = (int8_t)statIndex(n["plus"].str_or("")); DEX.natures[ni].minus = (int8_t)statIndex(n["minus"].str_or("")); }
  DEX.moves.resize(M_COUNT);
  for (auto& id : DEX.moveIds) {
    int mi = indexIn(DEX.moveIds, id); const auto& m = d["moves"][id]; MoveData& md = DEX.moves[mi];
    md.exists = true; md.name = m["name"].str_or(id); md.num = m["num"].int_or(0); md.type = (uint8_t)DEX.typeIndex(m["type"].str_or("Normal"));
    std::string cat = m["category"].str_or("Physical"); md.category = cat == "Physical" ? PHYSICAL : cat == "Special" ? SPECIAL : STATUS;
    md.basePower = m["basePower"].int_or(0); md.accuracy = m["accuracy"].kind == json::Value::Bool ? 0 : m["accuracy"].int_or(0);
    md.pp = m["pp"].int_or(0); md.priority = m["priority"].int_or(0); md.critRatio = m["critRatio"].int_or(1); md.target = tgtOf(m["target"].str_or("normal"));
    for (size_t i = 0; i < m["flags"].size(); i++) md.flags |= flagOf(m["flags"][i].str_or(""));
    const auto& sec = m["secondaries"];
    if (sec.kind == json::Value::Arr) { md.hasSecondaries = true; for (size_t i = 0; i < sec.size(); i++) { SecData sd; const auto& s = sec[i];
        sd.chance = s.has("chance") ? (int16_t)s["chance"].int_or(-1) : -1; if (s.has("status")) sd.status = (CondId)indexIn(DEX.condIds, s["status"].str_or(""));
        if (s.has("volatileStatus")) { std::string v = s["volatileStatus"].str_or(""); int c = indexIn(DEX.condIds, v); sd.volatileStatus = c ? (Vid)c : (Vid)(VMOVE | indexIn(DEX.moveIds, v)); }
        if (s.has("boosts")) { sd.hasBoosts = true; sd.boosts = boostsOf(s["boosts"]); }
        if (s.has("self") && s["self"].has("boosts")) { sd.hasSelf = true; sd.selfBoosts = boostsOf(s["self"]["boosts"]); }
        md.secondaries.push_back(sd); } }
    if (m["self"].kind == json::Value::Obj) { md.hasSelf = true; md.selfBoostsData = boostsOf(m["self"]["boosts"]); md.selfChance = m["self"].has("chance") ? m["self"]["chance"].int_or(-1) : -1;
      if (m["self"].has("volatileStatus")) { std::string v = m["self"]["volatileStatus"].str_or(""); int c = indexIn(DEX.condIds, v); md.selfVolatile = c ? (Vid)c : (Vid)(VMOVE | indexIn(DEX.moveIds, v)); } }
    if (m["drain"].kind == json::Value::Arr) { md.drainN = m["drain"][0].int_or(0); md.drainD = m["drain"][1].int_or(1); }
    if (m["recoil"].kind == json::Value::Arr) { md.recoilN = m["recoil"][0].int_or(0); md.recoilD = m["recoil"][1].int_or(1); }
    if (m["multihit"].kind == json::Value::Num) md.multihit = md.multihitMax = m["multihit"].int_or(0);
    else if (m["multihit"].kind == json::Value::Arr) { md.multihit = m["multihit"][0].int_or(0); md.multihitMax = m["multihit"][1].int_or(0); }
    if (!m["status"].str_or("").empty()) md.status = (CondId)indexIn(DEX.condIds, m["status"].str_or(""));
    if (!m["volatileStatus"].str_or("").empty()) { std::string v = m["volatileStatus"].str_or(""); int c = indexIn(DEX.condIds, v); md.volatileStatus = c ? (Vid)c : (Vid)(VMOVE | indexIn(DEX.moveIds, v)); }
    if (m["boosts"].kind == json::Value::Obj) { md.hasBoosts = true; md.boosts = boostsOf(m["boosts"]); }
    md.forceSwitch = m["forceSwitch"].truthy(); md.selfSwitch = m["selfSwitch"].truthy(); md.ohko = m["ohko"].truthy(); md.sleepUsable = m["sleepUsable"].truthy();
    md.tracksTarget = m["tracksTarget"].truthy();     md.thawsTarget = m["thawsTarget"].truthy(); md.ignoreAbility = m["ignoreAbility"].truthy(); md.ignoreEvasion = m["ignoreEvasion"].truthy();
    md.ignoreDefensive = m["ignoreDefensive"].truthy(); md.breaksProtect = m["breaksProtect"].truthy();
    for (size_t i = 0; i < m["subCallbacks"].size(); i++) md.subCbNames.push_back(m["subCallbacks"][i].str_or(""));
    if (m["self"].kind == json::Value::Obj && m["self"]["sideCondition"].truthy()) md.unmodelledData = true;   // self.sideCondition (Baddy Bad, Glitzy Glow)
    if (m["stealsBoosts"].truthy()) md.unmodelledData = true;   // Spectral Thief: hitStepStealBoosts is not ported
    md.offenseFromTarget = m["overrideOffensivePokemon"].kind == json::Value::Str && m["overrideOffensivePokemon"].s == "target";
    if (m["overrideDefensiveStat"].kind == json::Value::Str) { const std::string& ds = m["overrideDefensiveStat"].s; if (ds == "def") md.defStatOverride = DEF; else if (ds == "spd") md.defStatOverride = SPD; }
    md.willCrit = m["willCrit"].kind == json::Value::Bool ? (m["willCrit"].b ? 1 : 0) : -1;
    md.ignoreImmunity = m["ignoreImmunity"].kind == json::Value::Bool ? (m["ignoreImmunity"].b ? 1 : 0) : (m["ignoreImmunity"].kind == json::Value::Obj ? 2 : -1);
    if (md.ignoreImmunity == 2) for (auto& p : *m["ignoreImmunity"].o) { int t = DEX.typeIndex(p.first); if (t > 0 && t < 32 && p.second.truthy()) md.ignoreImmunityTypes |= 1u << t; }
    md.selfSwitchCopy = m["selfSwitch"].kind == json::Value::Str;
    md.hasFixedDamage = m["damage"].truthy(); md.hasCrashDamage = m["hasCrashDamage"].truthy();
    { const auto& sd = m["selfdestruct"]; md.selfdestruct = sd.kind == json::Value::Str ? (sd.str_or("") == "always" ? 1 : sd.str_or("") == "ifHit" ? 2 : 0) : 0; }
    { const auto& dv = m["damage"]; if (dv.kind == json::Value::Str && dv.str_or("") == "level") md.damageLevel = true; else if (dv.kind == json::Value::Num) md.damageValue = dv.int_or(0); }
    if ((m["overrideOffensivePokemon"].truthy() && !md.offenseFromTarget) || (m["overrideDefensiveStat"].truthy() && md.defStatOverride < 0)) md.unmodelledData = true;
    if (m["overrideOffensiveStat"].kind == json::Value::Str) { const std::string& os = m["overrideOffensiveStat"].s;
      md.atkStatOverride = os == "atk" ? ATK : os == "def" ? DEF : os == "spa" ? SPA : os == "spd" ? SPD : os == "spe" ? SPE : -1; }
    if (m["overrideOffensiveStat"].truthy() && md.atkStatOverride < 0) md.unmodelledData = true;
    if (m["selfBoost"].kind == json::Value::Obj) { md.hasSelfBoost = true; md.selfBoost = boostsOf(m["selfBoost"]["boosts"]); }
    md.mindBlownRecoil = id == "steelbeam" || id == "mindblown";
    for (const char* f : {"overrideDefensivePokemon",
                          "smartTarget"}) if (m[f].truthy() && id != "dragondarts") md.unmodelledData = true;
    if (!m["slotCondition"].str_or("").empty()) { std::string w = m["slotCondition"].str_or(""); for (char& ch : w) ch = (char)tolower(ch); const int k = indexIn(DEX.moveIds, w); if (k) md.slotCondition = (uint16_t)(VMOVE | k); else md.unmodelledData = true; }
    if (!m["terrain"].str_or("").empty()) md.terrain = (uint16_t)indexIn(DEX.moveIds, m["terrain"].str_or(""));
    if (!m["pseudoWeather"].str_or("").empty()) { md.pseudoWeather = (uint16_t)indexIn(DEX.moveIds, m["pseudoWeather"].str_or("")); if (!md.pseudoWeather) md.unmodelledData = true; }
    md.multiaccuracy = m["multiaccuracy"].truthy(); if (md.multiaccuracy && id != "triplekick" && id != "tripleaxel") md.unmodelledData = true;   // (moves.cpp hitStepMoveHitLoop)
    md.romSheerForce = m["romSheerForce"].kind == json::Value::Bool ? (m["romSheerForce"].b ? 1 : 0) : -1;
    if (!m["sideCondition"].str_or("").empty()) { const int k = indexIn(DEX.moveIds, m["sideCondition"].str_or("")); if (k) md.sideCondition = (uint16_t)(VMOVE | k); else md.unmodelledData = true; }
    if (!m["weather"].str_or("").empty()) { std::string w = m["weather"].str_or(""); for (char& ch : w) ch = (char)tolower(ch); md.weather = (CondId)indexIn(DEX.condIds, w); if (!md.weather) md.unmodelledData = true; }
    if (m["heal"].kind == json::Value::Arr) { md.hasHeal = true; md.healN = m["heal"][0].int_or(0); md.healD = m["heal"][1].int_or(1); }
    meta("m:" + id, m["callbacks"], &md.cbNames);
    if (m["condition"].kind == json::Value::Obj) { md.hasCondition = true; md.conditionDuration = m["condition"]["duration"].int_or(0); md.condResidualOrder = m["condition"]["residualOrder"].int_or(0); md.condSideOrder = m["condition"]["sideResidualOrder"].int_or(0); md.condSideSub = m["condition"]["sideResidualSubOrder"].int_or(0); meta("mc:" + id, m["condition"]["callbacks"], &md.condCbNames); }
  }
  DEX.species.resize(S_COUNT);
  for (auto& id : DEX.speciesIds) { int si = indexIn(DEX.speciesIds, id); const auto& s = d["species"][id]; SpeciesData& sd = DEX.species[si];
    sd.exists = true; sd.name = s["name"].str_or(id); sd.baseSpecies = s["baseSpecies"].str_or(sd.name); sd.weighthg = s["weighthg"].int_or(0); sd.nfe = s["nfe"].truthy(); sd.baseAtk = (int16_t)s["baseStats"]["atk"].int_or(0); sd.ability0 = s["abilities"]["0"].str_or("");
    for (size_t i = 0; i < s["types"].size() && i < 2; i++) sd.types[sd.ntypes++] = (uint8_t)DEX.typeIndex(s["types"][i].str_or("")); }
  DEX.abilities.resize(A_COUNT);
  for (auto& id : DEX.abilityIds) { int ai = indexIn(DEX.abilityIds, id); const auto& a = d["abilities"][id]; NamedData& nd = DEX.abilities[ai];
    nd.exists = true; nd.name = a["name"].str_or(id); nd.switchInPriority = a["switchInPriority"].num_or(0); meta("a:" + id, a["callbacks"], &nd.cbNames);
    if (a["condition"].kind == json::Value::Obj) { nd.hasCondition = true; for (auto& p : *a["condition"].o) nd.condCbNames.push_back(p.first); }
    for (size_t i = 0; i < a["flags"].size(); i++) { std::string f = a["flags"][i].str_or(""); if (f == "cantsuppress") nd.flags |= AF_CANTSUPPRESS; else if (f == "breakable") nd.flags |= AF_BREAKABLE; else if (f == "failskillswap") nd.flags |= AF_FAILSKILLSWAP; else if (f == "noreceiver") nd.flags |= AF_NORECEIVER; else if (f == "notrace") nd.flags |= AF_NOTRACE; else if (f == "failroleplay") nd.flags |= AF_FAILROLEPLAY; else if (f == "notransform") nd.flags |= AF_NOTRANSFORM; else if (f == "noentrain") nd.flags |= AF_NOENTRAIN; } }
  DEX.items.resize(I_COUNT);
  for (auto& id : DEX.itemIds) { int ii = indexIn(DEX.itemIds, id); const auto& it = d["items"][id]; NamedData& nd = DEX.items[ii];
    nd.exists = true; nd.name = it["name"].str_or(id); nd.switchInPriority = it["switchInPriority"].num_or(0); nd.isBerry = it["isBerry"].truthy(); nd.ignoreKlutz = it["ignoreKlutz"].truthy(); nd.isGem = it["isGem"].truthy();
    if (it["megaStone"].kind == json::Value::Obj) for (auto& kv : *it["megaStone"].o) { nd.megaFrom.push_back(kv.first); nd.megaTo.push_back(kv.second.str_or("")); } meta("i:" + id, it["callbacks"], &nd.cbNames);
    nd.flingBP = (int16_t)(it["fling"].kind == json::Value::Obj ? it["fling"]["basePower"].int_or(0) : -1); nd.giftBP = (int16_t)it["naturalGift"]["basePower"].int_or(0); if (nd.giftBP) nd.giftType = (uint8_t)DEX.typeIndex(it["naturalGift"]["type"].str_or(""));
    if (it["condition"].kind == json::Value::Obj) { nd.hasCondition = true; for (auto& p : *it["condition"].o) nd.condCbNames.push_back(p.first); }
    if (it["boosts"].kind == json::Value::Obj) { nd.hasBoosts = true; nd.boosts = boostsOf(it["boosts"]); } }
  DEX.conds.resize(C_COUNT);
  for (auto& id : DEX.condIds) { int ci = indexIn(DEX.condIds, id); const auto& c = d["conditions"][id]; NamedData& nd = DEX.conds[ci];
    nd.exists = true; nd.name = c["name"].str_or(id); nd.residualOrder = c["residualOrder"].int_or(0); meta("c:" + id, c["callbacks"], &nd.cbNames); }
  std::sort(DEX.metaList.begin(), DEX.metaList.end(), [](auto& a, auto& b) { return a.first < b.first; });
  registerHandlers();
  computeMoveSupport();
  return true;
}
}  // namespace rnb
