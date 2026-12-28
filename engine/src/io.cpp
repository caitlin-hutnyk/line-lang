// State <-> JSON. The format is produced from a live @pkmn/sim battle by engine/js/convert.js and compared field by field by engine/js/diff.js.
#include <algorithm>
#include "core.h"
#include "json.h"

namespace rnb {
using json::Value;
static int idx(const std::vector<std::string>& ids, const std::string& id) { if (id.empty()) return 0; auto it = std::lower_bound(ids.begin(), ids.end(), id); return (it != ids.end() && *it == id) ? (int)(it - ids.begin()) + 1 : -1; }
static std::string nameOf(const std::vector<std::string>& ids, int i) { return i <= 0 ? "" : ids[i - 1]; }
static Vid vidOf(const std::string& id) { int c = idx(DEX.condIds, id); if (c > 0) return (Vid)c; int m = idx(DEX.moveIds, id); if (m > 0) return (Vid)(VMOVE | m); return 0; }
static std::string vidName(Vid v) { return (v & VMOVE) ? nameOf(DEX.moveIds, v & ~VMOVE) : nameOf(DEX.condIds, v); }
static std::string effKeyOut(EffRef e) { return e.none() ? "" : effKey(e); }
static EffRef effFromKey(const std::string& k) {
  if (k.empty()) return EffRef();
  auto p = k.find(':'); std::string t = k.substr(0, p), id = k.substr(p + 1);
  if (t == "m") return {EK_MOVE, (uint16_t)std::max(0, idx(DEX.moveIds, id))};
  if (t == "a") return {EK_ABILITY, (uint16_t)std::max(0, idx(DEX.abilityIds, id))};
  if (t == "i") return {EK_ITEM, (uint16_t)std::max(0, idx(DEX.itemIds, id))};
  if (t == "c") { int c = idx(DEX.condIds, id); return {EK_COND, (uint16_t)std::max(0, c)}; }
  if (t == "s") { int c = idx(DEX.condIds, id); return {EK_STATUS, (uint16_t)std::max(0, c)}; }
  if (t == "mc") return {EK_COND, (uint16_t)(VMOVE | std::max(0, idx(DEX.moveIds, id)))};
  if (t == "p") return {EK_PSEUDO, (uint16_t)(id == "drain" ? PS_DRAIN : id == "recoil" ? PS_RECOIL : PS_CONFUSED)};
  return EffRef();
}
static int8_t triOf(const Value& v) { if (v.kind == Value::Bool) return v.b ? TR_TRUE : TR_FALSE; if (v.kind == Value::Null) return TR_NULL; return TR_UNDEF; }
static Value triOut(int8_t t) { if (t == TR_TRUE) return Value::boolean(true); if (t == TR_FALSE) return Value::boolean(false); if (t == TR_NULL) return Value::null(); return Value::str("undef"); }
static void stateIn(EffState& s, const Value& v) {
  s = EffState();
  s.duration = v["duration"].kind == Value::Num ? (int16_t)v["duration"].n : -1;
  s.effectOrder = v["effectOrder"].int_or(0); s.source = (int8_t)v["source"].int_or(-1); s.sourceSlot = (int8_t)v["sourceSlot"].int_or(-1);
  s.sourceEffect = effFromKey(v["sourceEffect"].str_or(""));
  if (v.has("time")) { s.time = (int16_t)v["time"].int_or(0); s.hasTime = true; }
  if (v.has("startTime")) { s.startTime = (int16_t)v["startTime"].int_or(0); s.hasStartTime = true; }
  if (v.has("stage")) { s.stage = (int16_t)v["stage"].int_or(0); s.hasStage = true; }
  if (v.has("counter")) { s.counter = (int16_t)v["counter"].int_or(0); s.hasCounter = true; }
  s.boundDivisor = (int16_t)v["boundDivisor"].int_or(0); s.totalDamage = v["totalDamage"].int_or(0);
  if (v["hitCount"].kind == Value::Num) { s.hasHitCount = true; s.hitCount = (int16_t)v["hitCount"].int_or(0); s.contactHitCount = (int16_t)v["contactHitCount"].int_or(0); }
  s.gluttony = v["gluttony"].truthy(); s.seek = v["seek"].truthy(); s.eject = v["eject"].truthy(); s.ending = v["ending"].truthy(); s.busted = v["busted"].truthy(); s.berryWeaken = v["berryWeaken"].truthy(); s.unnerved = v["unnerved"].truthy();
  if (v.has("subHp")) s.subHp = (int16_t)v["subHp"].int_or(0);
  if (v.has("move")) s.move = (MoveId)std::max(0, idx(DEX.moveIds, v["move"].str_or("")));
  if (v.has("targetLoc")) { s.targetLoc = (int8_t)v["targetLoc"].int_or(0); s.hasTargetLoc = true; }
  s.layers = (int16_t)v["layers"].int_or(0); s.trueDuration = (int16_t)v["trueDuration"].int_or(0); s.num = (int16_t)v["num"].int_or(0); s.lastTurn = (int16_t)v["lastTurn"].int_or(-1);
  s.lostFocus = v["lostFocus"].truthy();
  if (v.has("multiplier")) s.multiplier = v["multiplier"].num_or(0);
  if (v.has("linkedStatus")) { s.linkStatus = vidOf(v["linkedStatus"].str_or("")); for (size_t i = 0; i < v["linkedPokemon"].size() && i < 4; i++) s.linked[s.nLinked++] = (int8_t)v["linkedPokemon"][i].int_or(-1); }
  if (v.has("ctrSlot")) s.ctrSlot = (int8_t)v["ctrSlot"].int_or(-1);
  if (v.has("gemTarget")) s.gemTarget = (int8_t)v["gemTarget"].int_or(-1);
  { const Value& rt = v["rnbTypes"]; if (rt.kind == Value::Arr) { s.hasRnbTypes = true; s.rnbNTypes = 0; for (size_t i = 0; i < rt.size() && i < 2; i++) s.rnbTypes[s.rnbNTypes++] = (uint8_t)DEX.typeIndex(rt[i].str_or("")); } }
  s.lastDamageSource = (int8_t)v["lastDamageSource"].int_or(-1);
  for (size_t i = 0; i < v["sources"].size() && i < 4; i++) s.sources[s.nSources++] = (int8_t)v["sources"][i].int_or(-1);
}
static Value stateOut(const EffState& s, bool withOrder) {
  Value o = Value::obj();
  o.set("duration", s.duration >= 0 ? Value::num(s.duration) : Value::null());
  o.set("effectOrder", Value::num(s.effectOrder)); (void)withOrder;
  o.set("source", Value::num(s.source)); o.set("sourceEffect", Value::str(effKeyOut(s.sourceEffect)));
  if (s.hasTime) o.set("time", Value::num(s.time));
  if (s.hasStartTime) o.set("startTime", Value::num(s.startTime));
  if (s.hasStage) o.set("stage", Value::num(s.stage));
  if (s.hasCounter) o.set("counter", Value::num(s.counter));
  if (s.boundDivisor) o.set("boundDivisor", Value::num(s.boundDivisor));
  if (s.hasHitCount) { o.set("hitCount", Value::num(s.hitCount)); o.set("contactHitCount", Value::num(s.contactHitCount)); }
  if (s.hasRnbTypes) { Value rt = Value::arr(); for (int i = 0; i < s.rnbNTypes; i++) rt.push(Value::str(DEX.types[s.rnbTypes[i]].name)); o.set("rnbTypes", rt); }
  if (s.id == (Vid)(VMOVE | M_BIDE)) { o.set("totalDamage", Value::num(s.totalDamage)); o.set("lastDamageSource", Value::num(s.lastDamageSource)); }
  if (s.id == (Vid)(VMOVE | M_SUBSTITUTE)) o.set("subHp", Value::num(s.subHp));
  if (s.linkStatus) { o.set("linkedStatus", Value::str((s.linkStatus & VMOVE) ? DEX.moveIds[(s.linkStatus & ~VMOVE) - 1] : DEX.condIds[s.linkStatus - 1])); Value a = Value::arr(); for (int i = 0; i < s.nLinked; i++) a.push(Value::num(s.linked[i])); o.set("linkedPokemon", a); }
  if (s.id == (Vid)(VMOVE | M_COUNTER) || s.id == (Vid)(VMOVE | M_MIRRORCOAT)) { o.set("ctrSlot", Value::num(s.ctrSlot)); o.set("totalDamage", Value::num(s.totalDamage)); }
  if (s.move) o.set("move", Value::str(nameOf(DEX.moveIds, s.move)));
  if (s.hasTargetLoc) o.set("targetLoc", Value::num(s.targetLoc));
  if (s.id == C_METRONOME) { o.set("num", Value::num(s.num)); o.set("lastTurn", Value::num(s.lastTurn)); }
  if (s.id == C_LOCKEDMOVE) o.set("trueDuration", Value::num(s.trueDuration));
  if (s.layers) o.set("layers", Value::num(s.layers));
  if (s.lostFocus) o.set("lostFocus", Value::boolean(true));
  if (s.multiplier) o.set("multiplier", Value::num(s.multiplier));
  if (s.gemTarget >= 0) o.set("gemTarget", Value::num(s.gemTarget));
  if (s.nSources) { Value a = Value::arr(); for (int i = 0; i < s.nSources; i++) a.push(Value::num(s.sources[i])); o.set("sources", a); }
  return o;
}
static const char* CHN[] = {"", "start", "move", "beforeTurnMove", "switch", "instaswitch", "runSwitch", "beforeTurn", "residual", "pass", "megaEvo", "priorityChargeMove"};
static Choice choiceOf(const std::string& s) { for (int i = 0; i < 10; i++) if (s == CHN[i]) return (Choice)i; return CH_NONE; }

bool stateFromJson(Battle& b, const Value& v, std::string* err) {
  b = Battle();
  b.turn = v["turn"].int_or(0); b.midTurn = v["midTurn"].truthy(); b.ended = v["ended"].truthy(); b.winner = (int8_t)v["winner"].int_or(-1);
  std::string rq = v["requestState"].str_or(""); b.requestState = rq == "move" ? RQ_MOVE : rq == "switch" ? RQ_SWITCH : RQ_NONE;
  b.effectOrder = v["effectOrder"].int_or(0);
  if (v.has("weather")) { const std::string w = v["weather"].str_or(""); if (!w.empty()) { const int k = idx(DEX.condIds, w); if (k <= 0) { if (err) *err += "unknown weather " + w + "; "; } else b.weather = (CondId)k; }
    stateIn(b.weatherState, v["weatherState"]); b.weatherState.id = b.weather; b.wHasOrder = v["weatherState"]["hasOrder"].truthy(); b.wHasSlot = v["weatherState"]["hasSlot"].truthy(); }
  for (size_t k = 0; k < v["pseudo"].size(); k++) { const Value& cv = v["pseudo"][k]; const Vid id = vidOf(cv["id"].str_or("")); if (!id || b.npseudo >= MAXPW) { if (err) *err += "field condition " + cv["id"].str_or("") + "; "; continue; }
    EffState& es = b.pseudo[b.npseudo++]; stateIn(es, cv); es.id = id; es.fieldTgt = cv["fieldTgt"].truthy(); es.instance = b.instanceCounter++; }
  if (v.has("terrain")) { const std::string w = v["terrain"].str_or(""); if (!w.empty()) { const int k = idx(DEX.moveIds, w); if (k <= 0) { if (err) *err += "unknown terrain " + w + "; "; } else b.terrain = (Vid)(VMOVE | k);
      stateIn(b.terrainState, v["terrainState"]); b.terrainState.id = b.terrain; } }
  { const Value& f = v["mfl"]; if (f.size() == 4) { b.mflCur = (int8_t)f[0].int_or(0); b.mflCurAny = (int8_t)f[1].int_or(0); b.mflPrevAny = (int8_t)f[2].int_or(0); b.mflTurns = (uint8_t)f[3].int_or(0); } }
  for (int s = 0; s < 2; s++) {
    const Value& sv = v["sides"][s]; Side& sd = b.side[s];
    sd.pokemonLeft = sv["pokemonLeft"].int_or(0); sd.totalFainted = sv["totalFainted"].int_or(0);
    sd.faintedLastTurn = (int8_t)sv["faintedLastTurn"].int_or(-1); sd.faintedThisTurn = (int8_t)sv["faintedThisTurn"].int_or(-1);
    for (size_t k = 0; k < sv["active"].size() && k < 2; k++) sd.active[k] = (int8_t)sv["active"][k].int_or(-1);
    b.nAct = std::max(b.nAct, (int8_t)std::min<size_t>(2, sv["active"].size())); sd.split = sv["split"].truthy();
    sd.retalTimer = sv["retalTimer"].kind == Value::Num ? (int16_t)sv["retalTimer"].n : -128; sd.retal2 = sv["retal2"].truthy(); sd.retalPending = sv["retalPending"].truthy();
    sd.reqForceSwitch = sv["reqForceSwitch"].truthy(); sd.reqWait = sv["reqWait"].truthy(); sd.reqMove = sv["reqMove"].truthy();
    sd.rnbEjectPend = sv["ejectPend"].truthy(); sd.rnbEPMon = (int8_t)sv["epMon"].int_or(-1); sd.rnbEPPos = (int8_t)sv["epPos"].int_or(0);
    for (size_t k = 0; k < sv["conds"].size() && k < MAXSC; k++) { const Value& cv = sv["conds"][k]; const Vid id = vidOf(cv["id"].str_or("")); if (!id) { if (err) *err += "unknown side condition " + cv["id"].str_or("") + "; "; continue; }
      EffState& es = sd.cond[sd.ncond++]; stateIn(es, cv); es.id = id; es.instance = b.instanceCounter++; }
    const Value& mons = sv["mons"];
    if (mons.size() > 6) { if (err) *err += "more than 6 mons on a side; "; return false; }   // team[6] / pokemon[6]: never write past them
    sd.n = (uint8_t)mons.size();
    if (sd.active[0] < -1 || sd.active[0] >= sd.n || sd.active[1] < -1 || sd.active[1] >= sd.n) { if (err) *err += "active mon out of range; "; return false; }
    for (int i = 0; i < sd.n; i++) { const int o = sv["order"][i].int_or(i); if (o < 0 || o >= sd.n) { if (err) *err += "side order out of range; "; return false; } sd.pokemon[i] = (int8_t)o; }
    for (int i = 0; i < sd.n; i++) {
      const Value& m = mons[i]; Mon& p = sd.team[i];
      auto need = [&](int id, const char* what, const std::string& name) { if (id < 0 && err) *err += std::string("unknown ") + what + " " + name + "; "; return id < 0 ? 0 : id; };
      p.species = (SpeciesId)need(idx(DEX.speciesIds, m["species"].str_or("")), "species", m["species"].str_or(""));
      p.baseSpecies = (SpeciesId)need(idx(DEX.speciesIds, m["baseSpecies"].str_or(m["species"].str_or(""))), "species", m["baseSpecies"].str_or(""));
      p.level = (uint8_t)m["level"].int_or(1); p.nature = (NatureId)std::max(0, idx(DEX.natureIds, m["nature"].str_or(""))); p.gender = m["gender"].str_or("N")[0];
      p.hp = (int16_t)m["hp"].int_or(0); p.maxhp = (int16_t)m["maxhp"].int_or(0); p.baseMaxhp = (int16_t)m["baseMaxhp"].int_or(p.maxhp);
      for (int k = 0; k < 5; k++) { p.stats[k] = (int16_t)m["stats"][k].int_or(0); p.baseStats[k] = (int16_t)m["bstats"][k].int_or(p.stats[k]); }
      p.ntypes = (uint8_t)std::min<size_t>(2, m["types"].size()); for (int k = 0; k < p.ntypes; k++) p.types[k] = (uint8_t)std::max(0, idx(DEX.typeIds, m["types"][k].str_or("")));
      p.hpType = (uint8_t)std::max(0, idx(DEX.typeIds, m["hpType"].str_or(""))); p.weighthg = (int16_t)m["weighthg"].int_or(1);
      p.unported = m["unported"].truthy(); p.slotOwn = (int8_t)m["slotOwn"].int_or(-1);
      if (m["mega"].kind == Value::Obj) { const Value& g = m["mega"]; p.megaForm = (SpeciesId)need(idx(DEX.speciesIds, g["species"].str_or("")), "species", g["species"].str_or(""));
        p.megaSpecies = g["can"].truthy() ? p.megaForm : S_NONE;
        p.megaHp = (int16_t)g["hp"].int_or(0); for (int k = 0; k < 5; k++) p.megaStats[k] = (int16_t)g["stats"][k].int_or(0);
        p.megaAbility = (AbilityId)need(idx(DEX.abilityIds, g["ability"].str_or("")), "ability", g["ability"].str_or(""));
        const Value& f = m["setForm"]; p.setForm = (SpeciesId)need(idx(DEX.speciesIds, f["species"].str_or("")), "species", f["species"].str_or(""));
        p.setHp = (int16_t)f["hp"].int_or(0); for (int k = 0; k < 5; k++) p.setStats[k] = (int16_t)f["stats"][k].int_or(0);
        p.setAbility = (AbilityId)std::max(0, idx(DEX.abilityIds, f["ability"].str_or(""))); p.formeRegression = m["formeRegression"].truthy(); }
      if (m["forms"].size()) { FormSet fs; for (size_t i = 0; i < m["forms"].size(); i++) { const Value& f = m["forms"][i]; FormData d; d.species = (uint16_t)need(idx(DEX.speciesIds, f["species"].str_or("")), "species", f["species"].str_or(""));
          d.ability = (uint16_t)std::max(0, idx(DEX.abilityIds, f["ability"].str_or(""))); d.hp = (int16_t)f["hp"].int_or(0); for (int k = 0; k < 5; k++) d.stats[k] = (int16_t)f["stats"][k].int_or(0); fs.f.push_back(d); } p.forms = internForms(fs); }
      p.ability = (AbilityId)need(idx(DEX.abilityIds, m["ability"].str_or("")), "ability", m["ability"].str_or(""));
      p.baseAbility = (AbilityId)std::max(0, idx(DEX.abilityIds, m["baseAbility"].str_or(m["ability"].str_or(""))));
      p.item = (ItemId)need(idx(DEX.itemIds, m["item"].str_or("")), "item", m["item"].str_or("")); p.lastItem = (ItemId)std::max(0, idx(DEX.itemIds, m["lastItem"].str_or("")));
      p.usedItemThisTurn = m["usedItemThisTurn"].truthy(); p.ateBerry = m["ateBerry"].truthy();
      std::string st = m["status"].str_or("");
      if (st == "fnt") { p.statusFnt = true; p.status = C_NONE; } else p.status = (CondId)need(idx(DEX.condIds, st), "status", st);
      stateIn(p.statusState, m["statusState"]); p.statusState.id = p.status;
      stateIn(p.abilityState, m["abilityState"]); p.abilityState.id = p.ability;
      stateIn(p.itemState, m["itemState"]); p.itemState.id = p.item;
      for (int k = 0; k < 7; k++) p.boosts[k] = (int8_t)m["boosts"][k].int_or(0);
      p.nmoves = (uint8_t)std::min<size_t>(4, m["moves"].size());
      p.transformed = m["transformed"].truthy(); if (p.transformed) { p.nbase = (uint8_t)std::min<size_t>(4, m["baseMoves"].size()); for (int k = 0; k < p.nbase; k++) { const Value& mv = m["baseMoves"][k]; MoveSlot& ms = p.baseMoves[k];
        ms.id = (MoveId)need(idx(DEX.moveIds, mv["id"].str_or("")), "move", mv["id"].str_or("")); ms.pp = (int8_t)mv["pp"].int_or(0); ms.maxpp = (int8_t)mv["maxpp"].int_or(0); ms.disabled = mv["disabled"].truthy() ? 1 : 0; ms.used = mv["used"].truthy(); } }
      for (int k = 0; k < p.nmoves; k++) { const Value& mv = m["moves"][k]; MoveSlot& ms = p.moves[k]; ms.id = (MoveId)need(idx(DEX.moveIds, mv["id"].str_or("")), "move", mv["id"].str_or(""));
        ms.pp = (int8_t)mv["pp"].int_or(0); ms.maxpp = (int8_t)mv["maxpp"].int_or(0); ms.disabled = mv["disabled"].truthy() ? mv["hidden"].truthy() ? 2 : 1 : 0; ms.used = mv["used"].truthy(); }
      p.nvol = 0;
      for (size_t k = 0; k < m["volatiles"].size() && k < MAXV; k++) { const Value& vv = m["volatiles"][k]; Vid id = vidOf(vv["id"].str_or(""));
        if (!id) { if (err) *err += "unknown volatile " + vv["id"].str_or("") + "; "; continue; }
        EffState& es = p.vol[p.nvol++]; stateIn(es, vv); es.id = id; es.instance = b.instanceCounter++; }
      p.statusState.instance = b.instanceCounter++;
      p.isActive = m["isActive"].truthy(); p.fainted = m["fainted"].truthy(); p.faintQueued = m["faintQueued"].truthy(); p.isStarted = m["isStarted"].truthy();
      p.beingCalledBack = m["beingCalledBack"].truthy(); p.skipBeforeSwitchOutEventFlag = m["skipBeforeSwitchOutEventFlag"].truthy(); p.newlySwitched = m["newlySwitched"].truthy();
      p.statsRaisedThisTurn = m["statsRaisedThisTurn"].truthy(); p.statsLoweredThisTurn = m["statsLoweredThisTurn"].truthy();
      p.maybeDisabled = m["maybeDisabled"].truthy(); p.maybeLocked = m["maybeLocked"].truthy(); p.trapped = (int8_t)m["trapped"].int_or(0); p.maybeTrapped = (int8_t)m["maybeTrapped"].int_or(0);
      p.position = (int8_t)m["position"].int_or(i);
      const Value& sf = m["switchFlag"]; if (sf.kind == Value::Str) { p.switchFlag = 2; p.switchFlagMove = (MoveId)std::max(0, idx(DEX.moveIds, sf.s)); } else p.switchFlag = sf.truthy() ? 1 : 0;
      p.forceSwitchFlag = m["forceSwitchFlag"].truthy();
      p.activeTurns = m["activeTurns"].int_or(0); p.activeMoveActions = m["activeMoveActions"].int_or(0); p.previouslySwitchedIn = m["previouslySwitchedIn"].int_or(0);
      p.lastMove = (MoveId)std::max(0, idx(DEX.moveIds, m["lastMove"].str_or(""))); p.lastMoveTargetLoc = (int8_t)m["lastMoveTargetLoc"].int_or(0); p.rnbChargeNoTgt = (MoveId)std::max(0, idx(DEX.moveIds, m["chargeNoTgt"].str_or("")));
      p.moveThisTurn = (MoveId)std::max(0, idx(DEX.moveIds, m["moveThisTurn"].str_or("")));
      p.moveThisTurnResult = triOf(m["moveThisTurnResult"]); p.moveLastTurnResult = triOf(m["moveLastTurnResult"]);
      p.speed = m["speed"].num_or(0); p.lastDamage = m["lastDamage"].int_or(0); p.hurtThisTurn = m["hurtThisTurn"].kind == Value::Num ? (int32_t)m["hurtThisTurn"].n : -1;
      p.timesAttacked = m["timesAttacked"].int_or(0);
      const Value& r = m["rnb"];
      p.rnbLMF = r["lmf"].truthy(); p.rnbFatigue = r["fatigue"].truthy(); p.rnbEEPend = r["eePend"].truthy(); p.rnbEEOut = r["eeOut"].truthy(); p.rnbEPOwnDrop = r["epOwn"].truthy(); p.rnbEPOut = r["epOut"].truthy(); if (p.ability == A_NEUTRALIZINGGAS || p.baseAbility == A_NEUTRALIZINGGAS) b.gas = true; p.rnbIntimPending = r["intimPending"].truthy(); p.rnbDLPending = r["dlPending"].truthy(); p.rnbSwIn = r["swIn"].truthy(); p.rnbHoldBerry = r["holdBerry"].truthy(); p.rnbHoldEOT = r["holdEOT"].truthy(); p.rnbStoleBlock = r["stole"].truthy(); p.rnbMoxieDone = r["moxieDone"].truthy(); p.rnbFaintTurn = r["faintNow"].truthy() ? b.turn : -1;
      p.rnbEotTurn = r["eotTurn"].kind == Value::Num ? (int32_t)r["eotTurn"].n : -1; p.rnbEotPrio = r["eotPrio"].num_or(0); p.rnbEotFrac = r["eotFrac"].num_or(0);
      p.rnbMoveHitTurn = r["moveHitTurn"].kind == Value::Num ? (int32_t)r["moveHitTurn"].n : -1;
      p.ltm = (MoveId)(idx(DEX.moveIds, r["ltm"].str_or("")) < 0 ? 0 : idx(DEX.moveIds, r["ltm"].str_or(""))); for (int k = 0; k < 4; k++) { const int x = idx(DEX.moveIds, r["ltmFrom"][k].str_or("")); p.ltmFrom[k] = (MoveId)(x < 0 ? 0 : x); }
      p.rnbRaisedTurn = r["raisedTurn"].kind == Value::Num ? (int32_t)r["raisedTurn"].n : -1;
      p.rnbLoweredTurn = r["loweredTurn"].kind == Value::Num ? (int32_t)r["loweredTurn"].n : -1;
      for (int k = 0; k < 2; k++) { const Value& a = r["atkBy"][k]; if (a.kind == Value::Arr) { p.atkBy[k].src = (int8_t)a[0].int_or(-1); p.atkBy[k].slot = (int8_t)a[1].int_or(-1); p.atkBy[k].dmg = a[2].int_or(0); } }
      p.rnbKnockedOff = r["knockedOff"].truthy();
      p.rnbProtUses = r["protUses"].int_or(0); p.rnbProtTry = r["protTry"].truthy(); p.rnbLastProt = r["lastProt"].truthy();
    }
  }
  auto actionIn = [&](const Value& a, Action& x) {
    x.choice = choiceOf(a["choice"].str_or("")); x.order = a["order"].num_or(0); x.hasOrder = a["order"].kind == Value::Num;
    x.priority = a["priority"].num_or(0); x.hasPriority = a["priority"].kind == Value::Num; x.fractionalPriority = a["fractionalPriority"].num_or(0); x.speed = a["speed"].num_or(0);
    x.pokemon = (int8_t)a["pokemon"].int_or(-1); x.target = (int8_t)a["target"].int_or(-1); x.move = (MoveId)std::max(0, idx(DEX.moveIds, a["move"].str_or("")));
    x.targetLoc = (int8_t)a["targetLoc"].int_or(0); x.originalTarget = (int8_t)a["originalTarget"].int_or(-1); x.sourceEffect = effFromKey(a["sourceEffect"].str_or(""));
    x.rnbRequeued = a["rnbRequeued"].truthy(); x.pranksterBoosted = a["pranksterBoosted"].truthy(); };
  const Value& q = v["queue"]; b.nq = 0;
  for (size_t i = 0; i < q.size() && i < MAXQ; i++) actionIn(q[i], b.queue[b.nq++]);
  for (int s = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++) { const Value& h = v["sides"][s]["mons"][i]["rnb"]["inherit"]; if (h.kind != Value::Obj) continue;   // rnbmod S83: __rnbInherit
    Mon& p = b.M(s * 6 + i); p.rnbHasInherit = true; p.rnbInheritIdx = (int8_t)h["idx"].int_or(-1); p.rnbInheritItem = (ItemId)std::max(0, idx(DEX.itemIds, h["item0"].str_or("")));
    p.rnbInheritWt = (CondId)std::max(0, idx(DEX.condIds, h["weather"].str_or(""))); { const int t = idx(DEX.moveIds, h["terrain"].str_or("")); p.rnbInheritTer = t > 0 ? (Vid)(VMOVE | t) : (Vid)0; }
    actionIn(h["act"], b.rnbInheritActs[s * 6 + i]); }
  b.nslotc = 0; for (size_t k = 0; k < v["slotc"].size() && k < MAXSL; k++) { const Value& c = v["slotc"][k]; SlotCond& s = b.slotc[b.nslotc++]; s = SlotCond();   // side.slotConditions
    const Vid id = vidOf(c["id"].str_or("")); if (!id && err) *err += "unknown slot condition " + c["id"].str_or("") + "; "; stateIn(s.st, c); s.st.id = id; s.st.instance = b.instanceCounter++;
    s.bid = (int8_t)c["bid"].int_or(0); s.pend = c["pend"].truthy(); s.st.time = (int16_t)c["time"].int_or(0); s.st.move = (MoveId)std::max(0, idx(DEX.moveIds, c["move"].str_or(""))); s.st.subHp = (int16_t)c["hp2"].int_or(0);
    const Value& n = c["snap"]; if (n.kind != Value::Obj) continue; s.snap = true; for (int i = 0; i < 7; i++) s.boosts[i] = (int8_t)n["boosts"][i].int_or(0);
    s.ntypes = 0; for (size_t i = 0; i < n["types"].size() && i < 2; i++) s.types[s.ntypes++] = (uint8_t)std::max(0, idx(DEX.typeIds, n["types"][i].str_or("")));
    s.status = (CondId)std::max(0, idx(DEX.condIds, n["status"].str_or(""))); s.hp = (int16_t)n["hp"].int_or(0); s.item = (ItemId)std::max(0, idx(DEX.itemIds, n["item"].str_or(""))); }
  const Value& rb = v["rnb"];
  b.rnbTgt = rb["tgt"].kind == Value::Num ? (int32_t)rb["tgt"].n : -1; b.rnbP1InstaTurn = rb["p1Insta"].truthy() ? b.turn : -1; b.rnbSB0 = rb["sb0"].truthy(); b.rnbIgnDisg = rb["ignDisg"].truthy(); b.rnbIgnDisgEOT = rb["ignDisgEOT"].truthy() ? b.turn : -1;
  b.rnbHooks = rb["hooks"].truthy(); b.rnbLastUsedMove = (MoveId)std::max(0, idx(DEX.moveIds, rb["lastUsed"].str_or("")));
  b.rnbResidualTurn = rb["residualTurn"].kind == Value::Num ? (int32_t)rb["residualTurn"].n : -1;
  b.rnbHpDealt = rb["hpDealt"].int_or(0);
  b.rnbLastDealt = rb["lastDealt"].int_or(0); b.rnbHasLastDealt = rb["lastDealt"].kind == Value::Num;
  if (rb["actTurn"].kind == Value::Num) { b.rnbActTurn = (int32_t)rb["actTurn"].n; const Value& ac = rb["acted"]; b.nActed = 0; for (size_t i = 0; i < ac.size() && i < 4; i++) b.rnbActed[b.nActed++] = (int8_t)ac[i].int_or(0); }
  for (int i = 0; i < 4; i++) b.speedOrder[i] = (int8_t)v["speedOrder"][i].int_or(i);
  return !err || err->empty();
}
Value stateToJson(const Battle& b, bool withOrder) {
  Value o = Value::obj();
  o.set("turn", Value::num(b.turn)); o.set("midTurn", Value::boolean(b.midTurn)); o.set("ended", Value::boolean(b.ended)); o.set("winner", Value::num(b.winner));
  o.set("requestState", Value::str(b.requestState == RQ_MOVE ? "move" : b.requestState == RQ_SWITCH ? "switch" : ""));
  o.set("effectOrder", Value::num(b.effectOrder));
  { Value f = Value::arr(); f.push(Value::num(b.mflCur)); f.push(Value::num(b.mflCurAny)); f.push(Value::num(b.mflPrevAny)); f.push(Value::num(b.mflTurns)); o.set("mfl", f); }
  o.set("weather", Value::str(b.weather ? nameOf(DEX.condIds, b.weather) : "")); o.set("weatherDur", b.weather && b.weatherState.duration >= 0 ? Value::num(b.weatherState.duration) : Value::null());
  { Value cs = Value::arr(); for (int k = 0; k < b.npseudo; k++) { Value x = stateOut(b.pseudo[k], withOrder); x.set("id", Value::str(vidName(b.pseudo[k].id))); x.set("fieldTgt", Value::boolean(b.pseudo[k].fieldTgt)); cs.push(x); } o.set("pseudo", cs); }
  o.set("terrain", Value::str(b.terrain ? nameOf(DEX.moveIds, b.terrain & ~VMOVE) : "")); o.set("terrainDur", b.terrain && b.terrainState.duration >= 0 ? Value::num(b.terrainState.duration) : Value::null());
  { Value cs = Value::arr(); for (int k = 0; k < b.nslotc; k++) { const SlotCond& s = b.slotc[k]; Value x = Value::obj(); x.set("id", Value::str(vidName(s.st.id))); x.set("bid", Value::num(s.bid)); x.set("pend", Value::boolean(s.pend));
    x.set("source", Value::num(s.st.source)); x.set("time", Value::num(s.st.time)); x.set("move", Value::str(nameOf(DEX.moveIds, s.st.move))); x.set("hp2", Value::num(s.st.subHp));
    if (withOrder) x.set("effectOrder", Value::num(s.st.effectOrder));
    if (s.snap) { Value n = Value::arr(); for (int i = 0; i < 7; i++) n.push(Value::num(s.boosts[i])); n.push(Value::num(s.hp)); n.push(Value::str(nameOf(DEX.itemIds, s.item))); n.push(Value::str(nameOf(DEX.condIds, s.status))); x.set("snap", n); } cs.push(x); } o.set("slotc", cs); }
  Value sides = Value::arr();
  for (int s = 0; s < 2; s++) {
    const Side& sd = b.side[s]; Value so = Value::obj();
    so.set("pokemonLeft", Value::num(sd.pokemonLeft)); so.set("totalFainted", Value::num(sd.totalFainted));
    so.set("faintedLastTurn", Value::num(sd.faintedLastTurn)); so.set("faintedThisTurn", Value::num(sd.faintedThisTurn));
    { Value a = Value::arr(); for (int k = 0; k < b.nAct; k++) a.push(Value::num(sd.active[k])); so.set("active", a); }
    Value ord = Value::arr(); for (int i = 0; i < sd.n; i++) ord.push(Value::num(sd.pokemon[i])); so.set("order", ord);
    so.set("retalTimer", sd.retalTimer == -128 ? Value::null() : Value::num(sd.retalTimer)); so.set("retal2", Value::boolean(sd.retal2));
    so.set("reqForceSwitch", Value::boolean(sd.reqForceSwitch)); so.set("reqWait", Value::boolean(sd.reqWait));
    { Value cs = Value::arr(); for (int k = 0; k < sd.ncond; k++) { Value x = stateOut(sd.cond[k], withOrder); x.set("id", Value::str(vidName(sd.cond[k].id))); cs.push(x); } so.set("conds", cs); }
    so.set("ejectPend", Value::boolean(sd.rnbEjectPend)); so.set("epMon", Value::num(sd.rnbEPMon)); so.set("epPos", Value::num(sd.rnbEPMon >= 0 ? sd.rnbEPPos : 0));
    Value mons = Value::arr();
    for (int i = 0; i < sd.n; i++) {
      const Mon& p = sd.team[i]; Value m = Value::obj();
      m.set("species", Value::str(nameOf(DEX.speciesIds, p.species))); m.set("hp", Value::num(p.hp));
      { Value g = Value::obj(); g.set("canMega", Value::str(p.megaSpecies ? nameOf(DEX.speciesIds, p.megaSpecies) : "")); g.set("baseSpecies", Value::str(nameOf(DEX.speciesIds, p.baseSpecies)));
        g.set("baseAbility", Value::str(nameOf(DEX.abilityIds, p.baseAbility))); g.set("maxhp", Value::num(p.maxhp)); g.set("weighthg", Value::num(p.weighthg)); g.set("regress", Value::boolean(p.formeRegression));
        Value st = Value::arr(); for (int k = 0; k < 5; k++) st.push(Value::num(p.stats[k])); g.set("stats", st);
        Value ty = Value::arr(); for (int k = 0; k < p.ntypes; k++) ty.push(Value::str(p.types[k] ? DEX.typeIds[p.types[k] - 1] : "")); g.set("types", ty); m.set("form", g); }
      m.set("ability", Value::str(nameOf(DEX.abilityIds, p.ability))); m.set("item", Value::str(nameOf(DEX.itemIds, p.item))); m.set("lastItem", Value::str(nameOf(DEX.itemIds, p.lastItem)));
      m.set("usedItemThisTurn", Value::boolean(p.usedItemThisTurn)); m.set("ateBerry", Value::boolean(p.ateBerry));
      m.set("status", Value::str(p.statusFnt ? "fnt" : nameOf(DEX.condIds, p.status)));
      m.set("abilityOrder", Value::num(p.abilityState.effectOrder)); m.set("itemOrder", Value::num(p.itemState.effectOrder));
      m.set("abilityGluttony", Value::boolean(p.abilityState.gluttony)); m.set("abilityUnnerved", Value::boolean(p.abilityState.unnerved)); m.set("abilityBusted", Value::boolean(p.abilityState.busted)); m.set("abilitySeek", Value::boolean(p.abilityState.seek)); m.set("abilityWeaken", Value::boolean(p.abilityState.berryWeaken)); m.set("abilityLock", Value::str(p.abilityState.move ? DEX.moveIds[p.abilityState.move - 1] : std::string()));
      if (p.status) m.set("statusState", stateOut(p.statusState, withOrder));
      Value bo = Value::arr(); for (int k = 0; k < 7; k++) bo.push(Value::num(p.boosts[k])); m.set("boosts", bo);
      Value mv = Value::arr(); for (int k = 0; k < p.nmoves; k++) { Value x = Value::obj(); x.set("id", Value::str(nameOf(DEX.moveIds, p.moves[k].id))); x.set("pp", Value::num(p.moves[k].pp));
        x.set("disabled", Value::boolean(p.moves[k].disabled)); x.set("used", Value::boolean(p.moves[k].used)); mv.push(x); } m.set("moves", mv);
      Value vo = Value::arr(); for (int k = 0; k < p.nvol; k++) { Value x = stateOut(p.vol[k], withOrder); x.set("id", Value::str(vidName(p.vol[k].id))); vo.push(x); } m.set("volatiles", vo);
      m.set("isActive", Value::boolean(p.isActive)); m.set("fainted", Value::boolean(p.fainted)); m.set("isStarted", Value::boolean(p.isStarted));
      m.set("beingCalledBack", Value::boolean(p.beingCalledBack)); m.set("skipBeforeSwitchOutEventFlag", Value::boolean(p.skipBeforeSwitchOutEventFlag));
      m.set("newlySwitched", Value::boolean(p.newlySwitched)); m.set("statsRaisedThisTurn", Value::boolean(p.statsRaisedThisTurn)); m.set("statsLoweredThisTurn", Value::boolean(p.statsLoweredThisTurn));
      m.set("trapped", Value::num(p.trapped)); m.set("position", Value::num(p.position));
      m.set("switchFlag", p.switchFlag == 2 ? Value::str(nameOf(DEX.moveIds, p.switchFlagMove)) : Value::boolean(p.switchFlag == 1));
      m.set("activeTurns", Value::num(p.activeTurns)); m.set("activeMoveActions", Value::num(p.activeMoveActions));
      m.set("lastMove", Value::str(nameOf(DEX.moveIds, p.lastMove))); m.set("lastMoveTargetLoc", Value::num(p.lastMoveTargetLoc)); m.set("chargeNoTgt", Value::str(nameOf(DEX.moveIds, p.rnbChargeNoTgt))); m.set("moveThisTurn", Value::str(nameOf(DEX.moveIds, p.moveThisTurn)));
      m.set("moveThisTurnResult", triOut(p.moveThisTurnResult)); m.set("moveLastTurnResult", triOut(p.moveLastTurnResult));
      m.set("speed", Value::num(p.speed)); m.set("timesAttacked", Value::num(p.timesAttacked));
      Value r = Value::obj(); r.set("lmf", Value::boolean(p.rnbLMF)); r.set("fatigue", Value::boolean(p.rnbFatigue && p.hp > 0)); r.set("transformed", Value::boolean(p.transformed)); r.set("eePend", Value::boolean(p.rnbEEPend)); r.set("eeOut", Value::boolean(p.rnbEEOut)); r.set("epOwn", Value::boolean(p.rnbEPOwnDrop)); r.set("epOut", Value::boolean(p.rnbEPOut)); r.set("eject", Value::boolean(p.itemState.eject)); r.set("ending", Value::boolean(p.abilityState.ending)); r.set("intimPending", Value::boolean(p.rnbIntimPending)); r.set("dlPending", Value::boolean(p.rnbDLPending)); r.set("holdEOT", Value::boolean(p.rnbHoldEOT)); r.set("stole", Value::boolean(p.rnbStoleBlock)); r.set("moxieDone", Value::boolean(p.rnbMoxieDone)); r.set("faintNow", Value::boolean(p.fainted && p.rnbFaintTurn == b.turn)); r.set("eotTurn", Value::num(p.rnbEotTurn));
      r.set("eotPrio", Value::num(p.rnbEotPrio)); r.set("knockedOff", Value::boolean(p.rnbKnockedOff));
      r.set("protUses", Value::num(p.rnbProtUses)); r.set("protTry", Value::boolean(p.rnbProtTry)); r.set("lastProt", Value::boolean(p.rnbLastProt));
      { Value lt = Value::arr(); lt.push(Value::str(p.ltm ? DEX.moveIds[p.ltm - 1] : "")); for (MoveId x : p.ltmFrom) lt.push(Value::str(x ? DEX.moveIds[x - 1] : "")); r.set("ltm", lt); }
      r.set("raised", Value::boolean(p.rnbRaisedTurn == b.turn && b.turn > 0));
      r.set("lowered", Value::boolean(p.rnbLoweredTurn == b.turn && b.turn > 0));
      { Value ab = Value::arr(); for (auto& a : p.atkBy) { if (a.src < 0) { ab.push(Value::null()); continue; } Value x = Value::arr(); x.push(Value::num(a.src)); x.push(Value::num(a.slot)); x.push(Value::num(a.dmg)); ab.push(x); } r.set("atkBy", ab); } r.set("inherit", p.rnbHasInherit ? Value::num(p.rnbInheritIdx) : Value::null()); m.set("rnb", r);
      mons.push(m);
    }
    so.set("mons", mons); sides.push(so);
  }
  o.set("sides", sides);
  Value q = Value::arr();
  for (int i = 0; i < b.nq; i++) { const Action& a = b.queue[i]; Value x = Value::obj(); x.set("choice", Value::str(CHN[a.choice])); x.set("pokemon", Value::num(a.pokemon));
    x.set("target", Value::num(a.target)); x.set("move", Value::str(nameOf(DEX.moveIds, a.move))); x.set("priority", a.hasPriority ? Value::num(a.priority) : Value::null());
    x.set("speed", Value::num(a.speed)); x.set("pranksterBoosted", Value::boolean(a.pranksterBoosted)); q.push(x); }
  o.set("queue", q);
  Value rb = Value::obj(); rb.set("tgt", b.rnbTgt < 0 ? Value::null() : Value::num(b.rnbTgt)); rb.set("p1Insta", Value::boolean(b.rnbP1InstaTurn == b.turn)); rb.set("sb0", Value::boolean(b.rnbSB0)); rb.set("ignDisg", Value::boolean(b.rnbIgnDisg)); rb.set("ignDisgEOT", Value::boolean(b.rnbIgnDisgEOT == b.turn)); rb.set("lastUsed", Value::str(nameOf(DEX.moveIds, b.rnbLastUsedMove))); o.set("rnb", rb);
  return o;
}
}  // namespace rnb
