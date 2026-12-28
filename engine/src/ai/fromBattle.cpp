// See fromBattle.h. Function by function the same as tool/sim/sim.js toCalc / fieldOf / romAiPlayerState / romAiSelfState / pickerContext /
// aiMoveChoice / aiSwitchChoice and rnbmod.js movedFirstLast (checked field by field and answer by answer: engine/js/aibattle.js).
#include "fromBattle.h"
#include "../core.h"
#include "hptrack.h"
#include <cmath>
#include <mutex>

namespace ai {
void initTables();
namespace {
struct Maps { bool ok = false; std::string err; std::vector<int> sp, ab, it, ty, na, mv; std::vector<int> hp;   // engine id -> AI dex id (-1: the AI's dex has none); hp: type -> Hidden Power <type>
  std::vector<int8_t> cond, mvol;   // CondId / MoveId of a volatile -> VolBit (-1: ai.js never reads it)
  std::vector<uint8_t> romEff, choice, selfSwitch; int terr[4] = {-1, -1, -1, -1}; } MAPS;
int nameIx(const std::unordered_map<std::string, int>& m, const std::string& n) { auto it = m.find(n); return it == m.end() ? -1 : it->second; }
void build() {
  Maps& M = MAPS; const Dex& D = dex(); const rnb::Dex& R = rnb::DEX;
  if (R.moveIds.empty() || D.mv.empty()) { M.err = "load both dexes first"; return; }
  const size_t nM = R.moves.size();
  M.sp.assign(R.species.size(), -1); for (size_t i = 1; i < R.species.size(); i++) { std::string n = R.species[i].name; if (n == "Greninja-Bond") n = "Greninja"; else if (n == "Aegislash") n = "Aegislash-Shield"; M.sp[i] = nameIx(D.spName, n); }
  M.ab.assign(R.abilities.size(), -1); M.ab[0] = 0; for (size_t i = 1; i < R.abilities.size(); i++) M.ab[i] = nameIx(D.abName, R.abilities[i].name);
  M.it.assign(R.items.size(), -1); M.it[0] = 0; M.choice.assign(R.items.size(), 0); for (size_t i = 1; i < R.items.size(); i++) { M.it[i] = nameIx(D.itName, R.items[i].name); M.choice[i] = R.itemIds[i - 1].rfind("choice", 0) == 0; }
  M.ty.assign(R.types.size(), -1); M.ty[0] = nameIx(D.tyName, "???"); M.hp.assign(R.types.size(), -1);
  for (size_t i = 1; i < R.types.size(); i++) { M.ty[i] = nameIx(D.tyName, R.types[i].name); M.hp[i] = nameIx(D.mvId, toID("Hidden Power " + R.types[i].name)); }
  M.na.assign(R.natures.size(), -1); for (size_t i = 1; i < R.natures.size(); i++) M.na[i] = nameIx(D.naName, R.natures[i].name);
  M.mv.assign(nM, -1); M.mv[0] = 0; M.romEff.assign(nM, 0); M.selfSwitch.assign(nM, 0);
  { const char* T[4] = {"electricterrain", "grassyterrain", "mistyterrain", "psychicterrain"}; for (size_t i = 1; i < nM; i++) for (int k = 0; k < 4; k++) if (R.moveIds[i - 1] == T[k]) M.terr[k] = (int)i; }
  for (size_t i = 1; i < nM; i++) { const std::string& id = R.moveIds[i - 1]; M.mv[i] = nameIx(D.mvId, toID(R.moves[i].name.empty() ? id : R.moves[i].name)); M.selfSwitch[i] = R.moves[i].selfSwitch || R.moves[i].selfSwitchCopy;
    const RomD* r = romDOf(id); const int e = r ? r->effect : 0;   // rnbmod romAiProbe's effects (checker_run.js ckInit romEff)
    if (e > 0) M.romEff[i] = e == effectId("ENDURE") ? 1 : e == effectId("PROTECT") ? (id == "wideguard" || id == "quickguard" || id == "craftyshield" ? 0 : 2) : e == effectId("ATTRACT") ? 3 : 0; }
  auto bitOf = [](const std::string& id) { for (int k = 0; k < VB_COUNT; k++) if (id == AI_VOL_NAMES[k]) return k; return -1; };
  M.cond.assign(R.condIds.size() + 1, -1); for (size_t i = 1; i <= R.condIds.size(); i++) M.cond[i] = (int8_t)bitOf(R.condIds[i - 1]);
  M.mvol.assign(nM, -1); for (size_t i = 1; i < nM; i++) M.mvol[i] = (int8_t)bitOf(R.moveIds[i - 1]);
  M.ok = true;
}
using rnb::Battle; using rnb::Mon; using rnb::EffState; using rnb::Vid;
const EffState* volOf(const Mon& m, Vid v) { for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) return &m.vol[i]; return nullptr; }
Vols volsOf(const Mon& m) { Vols r = 0; for (int i = 0; i < m.nvol; i++) { const Vid v = m.vol[i].id; const int k = (v & rnb::VMOVE) ? MAPS.mvol[v & ~rnb::VMOVE] : MAPS.cond[v]; if (k >= 0) r |= vbit(k); } return r; }
constexpr Vid mvVol(int m) { return (Vid)(rnb::VMOVE | m); }
bool sideCond(const rnb::Side& s, int mv, int* layers = nullptr) { for (int i = 0; i < s.ncond; i++) if (s.cond[i].id == mvVol(mv)) { if (layers) *layers = s.cond[i].layers; return true; } return false; }
ASide sideView(const rnb::Side& s) { ASide o; o.sr = sideCond(s, rnb::M_STEALTHROCK); sideCond(s, rnb::M_SPIKES, &o.spikes); sideCond(s, rnb::M_TOXICSPIKES, &o.toxicSpikes); o.stickyWeb = sideCond(s, rnb::M_STICKYWEB);
  o.reflect = sideCond(s, rnb::M_REFLECT); o.lightScreen = sideCond(s, rnb::M_LIGHTSCREEN); o.auroraVeil = sideCond(s, rnb::M_AURORAVEIL); o.tailwind = sideCond(s, rnb::M_TAILWIND); return o; }
// Battle::terrain where the engine has it (VMOVE | the terrain move), else 0: written so that this file builds with either battle.h
template <class B> auto terrainOf(const B& b, int) -> decltype((int)b.terrain) { const int m = (int)b.terrain ? ((int)b.terrain & ~(int)rnb::VMOVE) : 0; return !m ? 0 : m == MAPS.terr[0] ? TR_ELECTRIC : m == MAPS.terr[1] ? TR_GRASSY : m == MAPS.terr[2] ? TR_MISTY : m == MAPS.terr[3] ? TR_PSYCHIC : 0; }
template <class B> int terrainOf(const B&, long) { return 0; }
AField fieldView(const Battle& b, const AiExtra& x) {   // sim.js fieldOf
  AField f; const int w = b.weather;
  f.weather = x.weather >= 0 ? x.weather : w == rnb::C_RAINDANCE ? W_RAIN : w == rnb::C_SUNNYDAY ? W_SUN : w == rnb::C_SANDSTORM ? W_SAND : w == rnb::C_HAIL ? W_HAIL : w == rnb::C_PRIMORDIALSEA ? W_HEAVYRAIN : w == rnb::C_DESOLATELAND ? W_HARSHSUN : WEATHER_NONE;
  const auto tr = [&](int m) { return b.terrain == mvVol(m); }; f.terrain = tr(rnb::M_ELECTRICTERRAIN) ? TR_ELECTRIC : tr(rnb::M_GRASSYTERRAIN) ? TR_GRASSY : tr(rnb::M_MISTYTERRAIN) ? TR_MISTY : tr(rnb::M_PSYCHICTERRAIN) ? TR_PSYCHIC : TERRAIN_NONE;
  f.trickRoom = false; for (int i = 0; i < b.npseudo; i++) f.trickRoom |= b.pseudo[i].id == mvVol(rnb::M_TRICKROOM); f.player = sideView(b.side[0]); f.ai = sideView(b.side[1]); return f; }
int movedFirst(const Battle& b) {   // rnbmod movedFirstLast: 0 undefined, 1 'you', 2 'ai', 3 'none'
  if (!b.mflTurns) return b.mflCur; if (b.mflCur) return b.mflCur; if (b.mflTurns == 1) return 3; return b.mflPrevAny; }
int retaliate1(const Battle& b, const rnb::Side& s) {   // sim.js retaliateTimer1
  if (s.retalTimer != -128) return s.retalTimer == 1; const bool eot = !b.midTurn || !b.nq; return eot ? s.faintedThisTurn >= 0 : (s.faintedThisTurn < 0 && s.faintedLastTurn >= 0); }
bool live(const Battle& b, int s, int t) { const Mon& m = b.side[s].team[t]; return m.hp > 0; }
int lockName(const Mon& m, const EffState* v) { if (!v || !v->move) return 0; for (int i = 0; i < m.nmoves; i++) if (m.moves[i].id == v->move) return MAPS.mv[v->move]; return 0; }   // the slot's name, undefined when no slot has the move
int choiceLock(const Mon& m) { const EffState* v = volOf(m, rnb::C_CHOICELOCK); return v && m.item && MAPS.choice[m.item] ? lockName(m, v) : 0; }
struct TrackOn { HPTrack* prev; TrackOn(HPTrack* t) : prev(HPT) { if (t) HPT = t; } ~TrackOn() { HPT = prev; } };
void trackSet(HPTrack* T, int s, const AMon& p) { if (!T) return; const int hp = p.c.hp_, mx = p.maxHP(); if (hp >= 1 && hp <= mx) { T->lo[s] = 1; T->hi[s] = mx; } else T->lo[s] = T->hi[s] = hp; }
#define NO(w) do { *why = (w); return false; } while (0)
}  // namespace

bool initFromBattle(std::string* err) { static std::once_flag once; std::call_once(once, [] { initTables(); build(); }); if (!MAPS.ok && err) *err = MAPS.err; return MAPS.ok; }

bool monView(const Battle& b, int ref, int side, const AiExtra& x, AMon& out, const char** why, int hpSrc) {
  const Mon& m = b.M(ref); const Maps& M = MAPS; out = AMon{}; CMon& c = out.c;
  c.name = M.sp[m.species]; if (c.name <= 0) NO("a species the AI's dex does not have");
  const SpeciesD& d = dex().sp[c.name];
  // this.species: the dex entry (+ the current types when they differ from the species': applyCurTypes)
  out.sBase = d.base; for (int s = 0; s < 6; s++) { out.sBs[s] = d.bs[s]; c.bs[s] = d.bs[s]; }
  out.sW = d.w; out.sWdef = true; out.sAb0 = d.ab.empty() ? -2 : d.ab[0]; out.sGenderDef = d.gender != 0; out.sGender = d.gender;
  c.sBase = 0; c.weightkg = d.w; if (c.weightkg == 0 && d.base > 0) c.weightkg = dex().sp[d.base].w;
  uint8_t ty[3]; const int nt = rnb::getTypes(b, ref, ty); const rnb::SpeciesData& sd = rnb::DEX.species[m.species];
  bool same = nt == sd.ntypes; for (int i = 0; same && i < nt; i++) same = ty[i] == sd.types[i];
  if (same) { out.nsTypes = d.ntypes; for (int i = 0; i < d.ntypes; i++) out.sTypes[i] = d.types[i]; }
  else { if (nt > 2) NO("three types"); out.nsTypes = nt; for (int i = 0; i < nt; i++) { out.sTypes[i] = M.ty[ty[i]]; if (out.sTypes[i] <= 0) NO("a type the AI's dex does not have"); }
    out.wrapped = true; out.nwTypes = nt; out.wTypes[0] = out.sTypes[0]; out.wTypes[1] = nt > 1 ? out.sTypes[1] : 0; }
  c.ntypes = out.nsTypes; c.types[0] = out.sTypes[0]; c.types[1] = out.nsTypes > 1 ? out.sTypes[1] : 0;
  c.level = m.level; const char g = m.gender == 'M' || m.gender == 'F' ? m.gender : 0; c.gender = g ? g : d.gender ? d.gender : 'M';
  c.ability = M.ab[m.ability]; if (c.ability < 0) NO("an ability the AI's dex does not have"); if (!c.ability) c.ability = out.sAb0 > 0 ? out.sAb0 : 0;
  c.abilityOn = m.ability == rnb::A_UNBURDEN ? volOf(m, rnb::C_UNBURDEN) != nullptr : m.ability == rnb::A_FLASHFIRE ? volOf(m, rnb::C_FLASHFIRE) != nullptr :
    m.ability == rnb::A_SLOWSTART ? (m.abilityState.hasCounter && m.abilityState.counter != 0) : false;
  c.item = M.it[m.item]; if (c.item < 0) NO("an item the AI's dex does not have");
  c.nature = M.na[m.nature]; if (c.nature <= 0) NO("nature");
  for (int s = 0; s < 6; s++) { c.ivs[s] = x.ivs[ref][s]; c.evs[s] = 0; }
  for (int k = 0; k < 5; k++) c.boosts[B_ATK + k] = m.boosts[k];
  switch (m.statusFnt ? 999 : (int)m.status) { case 0: c.status = ST_NONE; break; case rnb::C_BRN: c.status = ST_BRN; break; case rnb::C_PAR: c.status = ST_PAR; break; case rnb::C_PSN: c.status = ST_PSN; break;
    case rnb::C_TOX: c.status = ST_TOX; break; case rnb::C_SLP: c.status = ST_SLP; break; case rnb::C_FRZ: c.status = ST_FRZ; break; case 999: c.status = ST_FNT; break; default: NO("a status the AI does not know"); }
  c.toxicCounter = m.statusState.hasStage ? m.statusState.stage : 0;
  for (int s = 0; s < 6; s++) c.rawStats[s] = c.stats[s] = calcStat(s, c.bs[s], c.ivs[s], 0, c.level, c.nature);
  c.hp_ = m.hp; c.hpSrc = hpSrc;
  out.nmoves = m.nmoves; for (int i = 0; i < m.nmoves; i++) { const int id = m.moves[i].id == rnb::M_HIDDENPOWER ? M.hp[m.hpType] : M.mv[m.moves[i].id]; if (id <= 0) NO("a move the AI's dex does not have");
    AMove& v = out.moves[i]; v.calc = id; v.name = dex().mv[id].name; v.key = toID(v.name); v.cat = dex().mv[id].cat ? dex().mv[id].cat : CAT_STATUS; }
  out.meta.side = side; out.meta.realBoosts = true; out.meta.focusEnergy = (volsOf(m) & vbit(VB_focusenergy)) != 0; out.meta.gender = g ? g : 'N';
  return true;
}
// which entries of the move request can be chosen (request.moves: disabled = no PP left or disabled); a locked or Struggle request has one entry
static int reqEntries(const rnb::Side::Req& rq, const Mon& m, int* ids, bool* off, bool* struggle) {   // ids: AI dex move ids
  const Maps& M = MAPS; *struggle = false;
  if (rq.locked) { ids[0] = rq.slot[0] >= 0 ? M.mv[m.moves[rq.slot[0]].id] : M.mv[rq.lockedMove]; off[0] = false; return 1; }
  if (!rq.nMoves) { ids[0] = M.mv[rnb::M_STRUGGLE]; off[0] = false; *struggle = true; return 1; }
  for (int i = 0; i < rq.nMoves; i++) { const rnb::MoveSlot& s = m.moves[rq.slot[i]]; ids[i] = s.id == rnb::M_HIDDENPOWER ? M.hp[m.hpType] : M.mv[s.id]; off[i] = s.disabled || s.pp <= 0; }
  return rq.nMoves;
}
bool moveInputs(const Battle& b, const AiExtra& x, MoveInputs& in, const char** why) {
  const Maps& M = MAPS; if (!M.ok) NO("initFromBattle was not called"); if (b.dbl()) NO("doubles");
  const int ra = b.activeRef(1), rp = b.activeRef(0); if (ra < 0 || rp < 0) NO("no active mon");
  const Mon &me = b.M(ra), &foe = b.M(rp); const rnb::Side &p1 = b.side[0], &p2 = b.side[1];
  if (!monView(b, ra, 1, x, in.ai, why, 0) || !monView(b, rp, 2, x, in.player, why, 1)) return false;
  SState& st = in.st = SState(); st.f = fieldView(b, x);
  auto mvN = [&](int id, int& out) { out = id ? M.mv[id] : 0; return out >= 0; };
  st.aiFirstTurn = me.activeTurns <= 1; if (!mvN(me.lastMove, st.aiLastMove) || !mvN(foe.lastMove, st.playerLastMove)) NO("a last move the AI's dex does not have");
  st.nRevealed = 0; for (int i = 0; i < foe.nmoves; i++) if (foe.moves[i].used) st.revealed[st.nRevealed++] = M.mv[foe.moves[i].id];
  st.nAiUsed = 0; for (int i = 0; i < me.nmoves; i++) if (me.moves[i].used) st.aiUsed[st.nAiUsed++] = M.mv[me.moves[i].id];
  st.aiAteBerry = me.ateBerry; st.aiAliveDef = st.playerAliveDef = true; for (int t = 0; t < p2.n; t++) st.aiAlive += live(b, 1, t); for (int t = 0; t < p1.n; t++) st.playerAlive += live(b, 0, t);
  st.aiVol = volsOf(me); st.plVol = volsOf(foe);
  if (const EffState* ps = volOf(me, mvVol(rnb::M_PERISHSONG))) st.perishCount = ps->duration - 1;
  st.lmfDefined = true; st.aiLastMoveFailed = me.rnbLMF; st.aiProtectCount = me.rnbProtUses;
  // romAiPlayerState(foe), romAiSelfState(me)
  st.playerLocked = choiceLock(foe); st.playerEncored = lockName(foe, volOf(foe, mvVol(rnb::M_ENCORE))); st.playerDisabled = lockName(foe, volOf(foe, mvVol(rnb::M_DISABLE)));
  st.nPlayerPP = foe.nmoves; for (int i = 0; i < foe.nmoves; i++) st.playerPP[i] = foe.moves[i].pp;
  st.playerAteBerry = foe.ateBerry; st.playerRecharging = volOf(foe, rnb::C_MUSTRECHARGE) != nullptr; st.playerTruantLoafing = volOf(foe, rnb::C_TRUANT) && rnb::hasAbility(b, rp, rnb::A_TRUANT);
  if (const EffState* s = volOf(me, mvVol(rnb::M_STOCKPILE))) st.aiStockpile = s->layers;
  st.aiUsedItem = me.lastItem ? M.it[me.lastItem] : 0; st.aiWish = x.aiWish; st.aiChoiceLocked = choiceLock(me);
  // aiCalc(): the retaliate flag, the usable moves when only some are, last turn's order, the base form on a mega's first turn
  in.ai.meta.retaliateBoost = retaliate1(b, p2);
  { int ids[4]; bool off[4], str; const int n = reqEntries(p2.req[0], me, ids, off, &str); int keep[4], k = 0;
    for (int i = 0; i < in.ai.nmoves; i++) { bool u = false; for (int j = 0; j < n; j++) if (!off[j] && ids[j] == in.ai.moves[i].calc) u = true; if (u) keep[k++] = i; }
    if (k && k < in.ai.nmoves) { for (int i = 0; i < k; i++) if (keep[i] != i) in.ai.moves[i] = in.ai.moves[keep[i]]; in.ai.nmoves = k; } }
  in.ai.meta.movedFirst = movedFirst(b);
  if (st.aiFirstTurn && dex().sp[in.ai.c.name].preMega) { const SpeciesD& d = dex().sp[in.ai.c.name]; WS ch; ch.species = d.preMega; ch.ability = d.preMegaAb; if (d.preMega < 0 || d.preMegaAb <= 0) NO("the base form of a mega"); const AMeta t = in.ai.meta; in.ai = withState(in.ai, ch); in.ai.meta = t; }
  in.bench.clear(); for (int t = 0; t < p2.n; t++) if (live(b, 1, t) && !p2.team[t].isActive) { const int k = (int)in.bench.size(); in.benchTeam[k] = t; in.bench.emplace_back(); if (!monView(b, 6 + t, 1, x, in.bench.back(), why, 2 + k)) return false; }
  st.benchIsArray = true; st.bench = &in.bench;
  return true;
}
void aiBeforeDecision(Battle& b) { rnb::romAiDecision(b, MAPS.romEff.data()); }
bool aiMoveDecision(Battle& b, const AiExtra& x, MoveDecision& out, const char** why, HPTrack* box, bool before) {
  out = MoveDecision(); if (!MAPS.ok) NO("initFromBattle was not called");
  if (b.dbl()) NO("doubles"); if (!b.side[1].reqMove) NO("not a move request");
  if (before) rnb::romAiDecision(b, MAPS.romEff.data());   // (before the AI reads the state, as aiMoveChoice does)
  MoveInputs in; if (!moveInputs(b, x, in, why)) return false;
  if (box) { trackSet(box, 0, in.ai); trackSet(box, 1, in.player); for (size_t i = 0; i < in.bench.size(); i++) trackSet(box, 2 + (int)i, in.bench[i]); if (in.ai.c.hp_ == 1) box->lo[0] = box->hi[0] = 1; else if (box->lo[0] < 2) box->lo[0] = 2; }
  TrackOn on(box); Bail bl; ScoreOut& r = out.scores;
  if (!scoreMovesExact(bl, in.ai, in.player, in.st, r)) NO(bl.why ? bl.why : "refused");
  const Mon& me = b.M(b.activeRef(1)); const rnb::Side::Req& rq = b.side[1].req[0]; double stay = 1;
  int ids[4]; bool off[4], strug; const int n = reqEntries(rq, me, ids, off, &strug);
  // request.trapped, request.maybeTrapped (Pokemon.getMoveRequestData: only when the side can switch; never set on a locked request)
  const bool trapped = rq.trapped || (!rq.locked && !in.bench.empty() && me.trapped != 1 && me.maybeTrapped);
  if (!trapped && !in.bench.empty()) {
    HsOpts ho; ho.movedFirst = in.ai.meta.movedFirst; ho.playerVol = in.st.plVol; ho.slotVol = in.st.aiVol;
    auto go = [&]() { HsOut h; if (!hardSwitchTargetExact(bl, in.bench, &in.player, in.st.f, ho, h)) return false;
      if (h.distNone >= 1) return true; const double w = stay * 0.5 * 1; for (size_t i = 0; i < in.bench.size(); i++) out.sw[in.benchTeam[i]] += w * h.dist[i]; stay -= w * (1 - h.distNone); return true; };
    if (in.st.perishCount == 0 && !(in.st.aiVol & V_TRAP) && !abilityTrapsAI(in.ai, {&in.player}, in.st.f) && !go()) NO(bl.why ? bl.why : "refused");
    bool allBad = true; for (int i = 0; i < r.n; i++) if (!strug && !(r.lo[i] <= -5)) allBad = false;
    if (allBad && hardSwitchGates(in.ai, in.player, in.st.f, in.st.aiVol, in.st.plVol) && !go()) NO(bl.why ? bl.why : "refused");
  }
  // the scored move -> the request's entry: the first usable one of that name, else the first usable one
  int first = 0; while (first < n && off[first]) first++; if (first >= n) NO("no usable move in the request");
  out.nMoves = n; out.mega = rq.canMega && !strug;   // (a Struggle request offers no mega evolution)
  for (int i = 0; i < r.n; i++) { bool dup = false; for (int j = 0; j < i; j++) if (r.labels[j] == r.labels[i]) dup = true; if (dup || !(r.probs[i] > 0)) continue; int k = -1; for (int j = 0; j < n && k < 0; j++) if (!off[j] && ids[j] == in.ai.moves[i].calc) k = j; out.move[k < 0 ? first : k] += r.probs[i] * stay; }
  return true;
}
bool aiSendDecision(const Battle& b, const AiExtra& x, int foe, SendDecision& out, const char** why, HPTrack* box, int* candTeam) {
  out = SendDecision(); if (!MAPS.ok) NO("initFromBattle was not called"); if (b.dbl()) NO("doubles");
  const rnb::Side& p2 = b.side[1]; const bool over = foe >= 0; if (!over) foe = b.activeRef(0);
  std::vector<AMon> cands; int team[6]; int n = 0; for (int t = 0; t < p2.n; t++) if (live(b, 1, t) && !p2.team[t].isActive) team[n++] = t;
  if (!n) NO("no candidate"); if (candTeam) for (int i = 0; i < n; i++) candTeam[i] = team[i];
  if (n == 1) { out.to[team[0]] = 1; if (box) for (int s = 0; s < 2; s++) { box->lo[s] = 1; box->hi[s] = INT_MAX; } return true; }
  const int rt = retaliate1(b, p2);
  for (int i = 0; i < n; i++) { cands.emplace_back(); if (!monView(b, 6 + team[i], 1, x, cands.back(), why, i)) return false; cands.back().meta.slot = p2.team[team[i]].position; cands.back().meta.retaliateBoost = rt; }
  if (foe < 0) NO("no player mon"); const Mon& pm = b.M(foe); AMon pl; if (!monView(b, foe, 2, x, pl, why, n)) return false;
  if (box) { for (int i = 0; i < n; i++) trackSet(box, i, cands[i]); trackSet(box, n, pl); }
  if (over && sideCond(b.side[0], rnb::M_STEALTHROCK)) {   // seen after its rock damage: max(1, hp - floor(maxhp * 2^eff / 8))
    uint8_t ty[3]; const int nt = rnb::getTypes(b, foe, ty); int eff = 0; for (int i = 0; i < nt; i++) { const uint8_t d = rnb::DEX.types[ty[i]].damageTaken[rnb::T_ROCK]; eff += d == 1 ? 1 : d == 2 ? -1 : 0; }
    const int dmg = (int)std::floor(pm.maxhp * std::pow(2.0, eff) / 8); const AMeta t = pl.meta; if (box) box->lo[n] = box->hi[n] = pm.hp; WS ch; ch.curHP = std::max(1, pm.hp - dmg); pl = withState(pl, ch); pl.meta = t; }
  SwOpts o; o.f = fieldView(b, x); o.movedFirst = movedFirst(b); o.playerVol = volsOf(pm);
  const int ro = b.activeRef(1);
  if (ro >= 0) { const Mon& old = b.M(ro); o.faintedAbility = MAPS.ab[old.ability]; if (o.faintedAbility < 0) NO("an ability the AI's dex does not have");
    if (!old.fainted && old.hp > 0) { o.slotVol = volsOf(old); o.moldBreaker = old.moveThisTurn && old.lastMove && MAPS.selfSwitch[old.lastMove] ? 2 : 1; } }
  TrackOn on(box); Bail bl; SwOut r; if (!switchInExact(bl, cands, pl, o, r)) NO(bl.why ? bl.why : "refused");
  for (int i = 0; i < n; i++) out.to[team[i]] = r.byIndex[i];
  return true;
}
}  // namespace ai
