// AI move tables and the calc Pokemon constructors the AI uses (see aiview.h).
#include "aiview.h"
#include "hptrack.h"
#include <algorithm>
#include <cmath>
#include <mutex>
#include <unordered_map>

namespace ai {
static std::unordered_map<std::string, MInfo> INFO;
static std::unordered_map<std::string, RomAI> ROMAI;
static std::unordered_map<std::string, RomD> ROMD;
static std::unordered_map<std::string, int> EFFECTS;
std::string toID(const std::string& s) { std::string o; o.reserve(s.size()); for (char ch : s) { char c = ch; if (c >= 'A' && c <= 'Z') c = c - 'A' + 'a'; if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) o += c; } return o; }
int effectId(const std::string& e) { auto it = EFFECTS.find(e); return it == EFFECTS.end() ? -1 : it->second; }
static int internEffect(const std::string& e) { if (e.empty()) return 0; auto it = EFFECTS.find(e); if (it != EFFECTS.end()) return it->second; int id = (int)EFFECTS.size() + 1; EFFECTS[e] = id; return id; }
const MInfo* infoOf(const std::string& key) { auto it = INFO.find(key); return it == INFO.end() || !it->second.ok ? nullptr : &it->second; }
const RomAI* romAIOf(const std::string& key) { auto it = ROMAI.find(key); return it == ROMAI.end() ? nullptr : &it->second; }
const RomD* romDOf(const std::string& key) { auto it = ROMD.find(key); return it == ROMD.end() ? nullptr : &it->second; }
const RomAI* romMove(const std::string& name) { std::string id = toID(name); const RomAI* r = romAIOf(id); if (r) return r; if (id.rfind("hiddenpower", 0) == 0) return romAIOf("hiddenpower"); return nullptr; }
static int catOf(const std::string& c) { return c == "Physical" ? CAT_PHYS : c == "Special" ? CAT_SPEC : c == "Status" ? CAT_STATUS : CAT_NONE; }
void initTables() {
  static std::once_flag once; std::call_once(once, [] {
    const Dex& D = dex();
    // every effect name the tables use (ids in table order, so they are stable for a given aidex.json)
    for (auto& kv : *D.romAI.o) internEffect(kv.second["effect"].str_or(""));
    for (auto& kv : *D.romD.o) internEffect(kv.second["effect"].str_or(""));
    for (auto& kv : *D.info.o) internEffect(kv.second["romEffect"].str_or(""));
    for (auto& kv : *D.info.o) { const json::Value& v = kv.second; MInfo m; m.ok = true; m.id = v["id"].str_or(""); m.name = v["name"].str_or("");
      m.type = tyByName(v["type"].str_or("")); m.cat = catOf(v["category"].str_or("")); m.bp = (int)v["bp"].num_or(0); m.priority = (int)v["priority"].num_or(0);
      if (v["accuracy"].kind == json::Value::Bool) m.accTrue = v["accuracy"].b; else m.acc = (int)v["accuracy"].num_or(0);
      m.critRatio = v["critRatio"].num_or(1); m.willCrit = v["willCrit"].truthy();
      if (v["flags"].kind == json::Value::Obj) for (auto& f : *v["flags"].o) if (f.second.truthy()) m.flags |= flagBit(f.first);
      m.target = v["target"].kind == json::Value::Str ? targetByName(v["target"].s) : -1; m.isSpread = v["isSpread"].truthy();
      m.romEffect = internEffect(v["romEffect"].str_or(""));
      const json::Value& mh = v["multihit"]; if (mh.kind == json::Value::Arr) { m.multihitArr = true; m.multihit0 = (int)mh[0].n; m.multihit1 = (int)mh[1].n; } else if (mh.kind == json::Value::Num) m.multihit0 = m.multihit1 = (int)mh.n;
      INFO[kv.first] = m; }
    for (auto& kv : *D.romAI.o) { const json::Value& v = kv.second; RomAI r; r.ok = true; r.effect = internEffect(v["effect"].str_or("")); r.power = (int)v["power"].num_or(0);
      r.type = (int)v["type"].num_or(0); r.acc = (int)v["acc"].num_or(0); r.pp = (int)v["pp"].num_or(0); r.chance = (int)v["chance"].num_or(0); r.target = (int)v["target"].num_or(0);
      r.priority = (int)v["priority"].num_or(0); r.flags = (int)v["flags"].num_or(0); r.split = (int)v["split"].num_or(0); ROMAI[kv.first] = r; }
    for (auto& kv : *D.romD.o) { const json::Value& v = kv.second; RomD r; r.ok = true; r.effect = internEffect(v["effect"].str_or("")); r.power = (int)v["power"].num_or(0);
      if (v["target"].kind == json::Value::Str) r.target = (int)strtol(v["target"].s.c_str(), nullptr, 16); ROMD[kv.first] = r; }
  });
}
bool hasAbility(const AMon& p, int a) { return a > 0 && p.c.ability == a; }
bool hasItem(const AMon& p, int i) { return i > 0 && p.c.item == i; }

// new Pokemon(gen, name, options) with options.overrides = a species override (or none) -> the CMon; ab / item / etc. as given
static void speciesMerge(CMon& r, int name, const AMon* ov) {
  const SpeciesD& d = dex().sp[name];
  if (ov && ov->nsTypes >= 0) { int n = ov->nsTypes > d.ntypes ? ov->nsTypes : d.ntypes; if (n > 2) n = 2; for (int i = 0; i < n; i++) r.types[i] = i < ov->nsTypes ? ov->sTypes[i] : d.types[i]; r.ntypes = n; }
  else { r.ntypes = d.ntypes; for (int i = 0; i < d.ntypes; i++) r.types[i] = d.types[i]; }
  for (int s = 0; s < 6; s++) r.bs[s] = ov && ov->sBs[s] >= 0 ? ov->sBs[s] : d.bs[s];
  r.weightkg = ov && ov->sWdef ? ov->sW : d.w;
  r.sAb0 = ov && ov->sAb0 >= 0 ? ov->sAb0 : (d.ab.empty() ? 0 : d.ab[0]);
  r.sGender = ov && ov->sGenderDef ? ov->sGender : d.gender;
  r.sBase = ov && ov->sBase > 0 ? ov->sBase : d.base;
}
CMon calcClone(const AMon& p) {
  CMon r; r.name = p.c.name; speciesMerge(r, r.name, &p);
  r.level = p.c.level ? p.c.level : 100; r.gender = p.c.gender ? p.c.gender : r.sGender ? r.sGender : 'M'; r.ability = p.c.ability ? p.c.ability : r.sAb0;
  r.abilityOn = p.c.abilityOn; r.isDynamaxed = p.c.isDynamaxed; r.isSaltCure = p.c.isSaltCure; r.alliesFainted = p.c.alliesFainted; r.teraType = p.c.teraType;
  r.item = p.c.item; r.nature = p.c.nature ? p.c.nature : naByName("Serious");
  for (int s = 0; s < 6; s++) { r.ivs[s] = p.c.ivs[s]; r.evs[s] = p.c.evs[s]; } for (int k = 0; k < B_N; k++) r.boosts[k] = p.c.boosts[k];
  if (r.weightkg == 0 && !r.isDynamaxed && r.sBase > 0) r.weightkg = dex().sp[r.sBase].w;
  finishMon(r, 0); if (!hpEQ(p.c, 0) && hpLE(p.c, r.rawStats[HP])) hpCopy(r, p.c);   // the constructor's curHP option: options.curHP || max, at most max
  r.status = p.c.status; r.toxicCounter = p.c.toxicCounter;
  if (p.wrapped) { r.ntypes = p.nwTypes; r.types[0] = p.wTypes[0]; r.types[1] = p.wTypes[1]; }
  return r;
}
AMon withState(const AMon& p, const WS& ch) {
  AMon q; const int name = ch.species ? ch.species : p.c.name;
  CMon& r = q.c; r.name = name;
  speciesMerge(r, name, ch.species ? nullptr : &p);
  if (!ch.species) { q.nsTypes = p.nsTypes >= 0 ? (r.ntypes) : -1; for (int i = 0; i < 2; i++) q.sTypes[i] = r.types[i];   // this.species of the copy = the merged species
    if (q.nsTypes < 0) q.nsTypes = r.ntypes; for (int s = 0; s < 6; s++) q.sBs[s] = r.bs[s]; q.sW = r.weightkg; q.sWdef = true; q.sAb0 = r.sAb0; q.sGender = r.sGender; q.sGenderDef = r.sGender != 0; q.sBase = r.sBase; }
  else { q.nsTypes = r.ntypes; for (int i = 0; i < 2; i++) q.sTypes[i] = r.types[i]; for (int s = 0; s < 6; s++) q.sBs[s] = r.bs[s]; q.sW = r.weightkg; q.sWdef = true; q.sAb0 = r.sAb0; q.sGender = r.sGender; q.sGenderDef = r.sGender != 0; q.sBase = r.sBase; }
  r.level = p.c.level ? p.c.level : 100; r.gender = p.c.gender ? p.c.gender : r.sGender ? r.sGender : 'M';
  const int ability = ch.ability ? ch.ability : p.c.ability; r.ability = ability ? ability : r.sAb0;
  r.abilityOn = p.c.abilityOn; r.item = ch.hasItem ? ch.item : p.c.item; r.nature = p.c.nature ? p.c.nature : naByName("Serious");
  for (int s = 0; s < 6; s++) { r.ivs[s] = p.c.ivs[s]; r.evs[s] = p.c.evs[s]; } for (int k = 0; k < B_N; k++) r.boosts[k] = p.c.boosts[k];
  if (r.weightkg == 0 && !r.isDynamaxed && r.sBase > 0) r.weightkg = dex().sp[r.sBase].w;
  finishMon(r, 0);   // (no curHP option: max HP; set below)
  r.status = p.c.status; r.toxicCounter = p.c.toxicCounter;
  if (ch.curHP >= 0) hpConst(r, std::max(0, std::min(r.rawStats[HP], ch.curHP))); else if (hpLE(p.c, r.rawStats[HP])) hpCopy(r, p.c); else hpConst(r, r.rawStats[HP]);   // min(p.originalCurHP, maxHP)
  const bool rebuild = ch.species || ch.hasItem || ch.ability;
  q.nmoves = p.nmoves; for (int i = 0; i < p.nmoves; i++) { q.moves[i] = p.moves[i]; if (rebuild) q.moves[i].cat = q.moves[i].calc > 0 ? (dex().mv[q.moves[i].calc].cat ? dex().mv[q.moves[i].calc].cat : CAT_STATUS) : CAT_STATUS; }
  if (p.hasTy && !ch.species) { q.hasTy = true; q.nty = p.nty; q.ty[0] = p.ty[0]; q.ty[1] = p.ty[1];   // setTypes(q, ty): species.types = types = ty, clone keeps them
    r.ntypes = p.nty; r.types[0] = p.ty[0]; r.types[1] = p.ty[1]; q.nsTypes = p.nty; q.sTypes[0] = p.ty[0]; q.sTypes[1] = p.ty[1]; q.wrapped = true; q.nwTypes = p.nty; q.wTypes[0] = p.ty[0]; q.wTypes[1] = p.ty[1]; }
  q.meta = p.meta;
  return q;
}
}  // namespace ai
