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
  std::vector<uint8_t> romEff, choice, selfSwitch, mega; } MAPS;   // mega: species.isMega
int nameIx(const std::unordered_map<std::string, int>& m, const std::string& n) { auto it = m.find(n); return it == m.end() ? -1 : it->second; }
void build() {
  Maps& M = MAPS; const Dex& D = dex(); const rnb::Dex& R = rnb::DEX;
  if (R.moveIds.empty() || D.mv.empty()) { M.err = "load both dexes first"; return; }
  const size_t nM = R.moves.size();
  M.sp.assign(R.species.size(), -1); for (size_t i = 1; i < R.species.size(); i++) { std::string n = R.species[i].name; if (n == "Greninja-Bond") n = "Greninja"; else if (n == "Aegislash") n = "Aegislash-Shield"; M.sp[i] = nameIx(D.spName, n); }
  M.mega.assign(R.species.size(), 0); for (size_t i = 1; i < R.species.size(); i++) { const std::string& n = R.species[i].name; for (const char* e : {"-Mega", "-Mega-X", "-Mega-Y"}) { const std::string x = e; if (n.size() > x.size() && !n.compare(n.size() - x.size(), x.size(), x)) M.mega[i] = 1; } }
  M.ab.assign(R.abilities.size(), -1); M.ab[0] = 0; for (size_t i = 1; i < R.abilities.size(); i++) M.ab[i] = nameIx(D.abName, R.abilities[i].name);
  M.it.assign(R.items.size(), -1); M.it[0] = 0; M.choice.assign(R.items.size(), 0); for (size_t i = 1; i < R.items.size(); i++) { M.it[i] = nameIx(D.itName, R.items[i].name); M.choice[i] = R.itemIds[i - 1].rfind("choice", 0) == 0; }
  M.ty.assign(R.types.size(), -1); M.ty[0] = nameIx(D.tyName, "???"); M.hp.assign(R.types.size(), -1);
  for (size_t i = 1; i < R.types.size(); i++) { M.ty[i] = nameIx(D.tyName, R.types[i].name); M.hp[i] = nameIx(D.mvId, toID("Hidden Power " + R.types[i].name)); }
  M.na.assign(R.natures.size(), -1); for (size_t i = 1; i < R.natures.size(); i++) M.na[i] = nameIx(D.naName, R.natures[i].name);
  M.mv.assign(nM, -1); M.mv[0] = 0; M.romEff.assign(nM, 0); M.selfSwitch.assign(nM, 0);
  for (size_t i = 1; i < nM; i++) { const std::string& id = R.moveIds[i - 1]; M.mv[i] = nameIx(D.mvId, toID(R.moves[i].name.empty() ? id : R.moves[i].name)); M.selfSwitch[i] = R.moves[i].selfSwitch || R.moves[i].selfSwitchCopy;
    const RomD* r = romDOf(id); const int e = r ? r->effect : 0;   // rnbmod romAiProbe's effects (checker_run.js ckInit romEff)
    if (e > 0) M.romEff[i] = e == effectId("ENDURE") ? 1 : e == effectId("PROTECT") ? (id == "wideguard" || id == "quickguard" || id == "craftyshield" ? 0 : 2) : e == effectId("ATTRACT") ? 3 : 0; }
  auto bitOf = [](const std::string& id) { for (int k = 0; k < VB_COUNT; k++) if (id == AI_VOL_NAMES[k]) return k; return -1; };
  M.cond.assign(R.condIds.size() + 1, -1); for (size_t i = 1; i <= R.condIds.size(); i++) M.cond[i] = (int8_t)bitOf(R.condIds[i - 1]);
  M.mvol.assign(nM, -1); for (size_t i = 1; i < nM; i++) M.mvol[i] = (int8_t)bitOf(R.moveIds[i - 1]);
  M.ok = true;
}
using rnb::Battle; using rnb::Mon; using rnb::EffState; using rnb::Vid; using rnb::MoveId;
const EffState* volOf(const Mon& m, Vid v) { for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) return &m.vol[i]; return nullptr; }
Vols volsOf(const Mon& m) { Vols r = 0; for (int i = 0; i < m.nvol; i++) { const Vid v = m.vol[i].id; const int k = (v & rnb::VMOVE) ? MAPS.mvol[v & ~rnb::VMOVE] : MAPS.cond[v]; if (k >= 0) r |= vbit(k); } return r; }
constexpr Vid mvVol(int m) { return (Vid)(rnb::VMOVE | m); }
bool sideCond(const rnb::Side& s, int mv, int* layers = nullptr) { for (int i = 0; i < s.ncond; i++) if (s.cond[i].id == mvVol(mv)) { if (layers) *layers = s.cond[i].layers; return true; } return false; }
ASide sideView(const rnb::Side& s) { ASide o; o.sr = sideCond(s, rnb::M_STEALTHROCK); sideCond(s, rnb::M_SPIKES, &o.spikes); sideCond(s, rnb::M_TOXICSPIKES, &o.toxicSpikes); o.stickyWeb = sideCond(s, rnb::M_STICKYWEB);
  o.reflect = sideCond(s, rnb::M_REFLECT); o.lightScreen = sideCond(s, rnb::M_LIGHTSCREEN); o.auroraVeil = sideCond(s, rnb::M_AURORAVEIL); o.tailwind = sideCond(s, rnb::M_TAILWIND); return o; }
AField fieldView(const Battle& b) {   // sim.js fieldOf
  AField f; const int w = b.weather;
  f.weather = w == rnb::C_RAINDANCE ? W_RAIN : w == rnb::C_SUNNYDAY ? W_SUN : w == rnb::C_SANDSTORM ? W_SAND : w == rnb::C_HAIL ? W_HAIL : w == rnb::C_PRIMORDIALSEA ? W_HEAVYRAIN : w == rnb::C_DESOLATELAND ? W_HARSHSUN : WEATHER_NONE;
  const auto tr = [&](int m) { return b.terrain == mvVol(m); }; f.terrain = tr(rnb::M_ELECTRICTERRAIN) ? TR_ELECTRIC : tr(rnb::M_GRASSYTERRAIN) ? TR_GRASSY : tr(rnb::M_MISTYTERRAIN) ? TR_MISTY : tr(rnb::M_PSYCHICTERRAIN) ? TR_PSYCHIC : TERRAIN_NONE;
  f.trickRoom = false; for (int i = 0; i < b.npseudo; i++) f.trickRoom |= b.pseudo[i].id == mvVol(rnb::M_TRICKROOM); f.doubles = b.dbl(); f.player = sideView(b.side[0]); f.ai = sideView(b.side[1]); return f; }
int movedFirst(const Battle& b) {   // rnbmod movedFirstLast: 0 undefined, 1 'you', 2 'ai', 3 'none'
  if (!b.mflTurns) return b.mflCur; if (b.mflCur) return b.mflCur; if (b.mflTurns == 1) return 3; return b.mflPrevAny; }
int retaliate1(const Battle& b, const rnb::Side& s) {   // sim.js retaliateTimer1
  if (s.retalTimer != -128) return s.retalTimer == 1; const bool eot = !b.midTurn || !b.nq; return eot ? s.faintedThisTurn >= 0 : (s.faintedThisTurn < 0 && s.faintedLastTurn >= 0); }
bool live(const Battle& b, int s, int t) { const Mon& m = b.side[s].team[t]; return m.hp > 0; }
int slotName(const Mon& m, int i) { const MoveId id = m.moves[i].id; return m.transformed && id == rnb::M_HIDDENPOWER ? MAPS.hp[m.hpType] : MAPS.mv[id]; }   // moveSlots[i].move (transformInto writes a copied Hidden Power with its type)
int lockName(const Mon& m, const EffState* v) { if (!v || !v->move) return 0; for (int i = 0; i < m.nmoves; i++) if (m.moves[i].id == v->move) return slotName(m, i); return 0; }   // the slot's name, undefined when no slot has the move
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
  c.abilityOn = m.ability == rnb::A_UNBURDEN ? !m.item && volOf(m, rnb::C_UNBURDEN) != nullptr : m.ability == rnb::A_FLASHFIRE ? volOf(m, rnb::C_FLASHFIRE) != nullptr :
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
static int reqEntries(const rnb::Side::Req& rq, const Mon& m, bool last, int* ids, bool* off, bool* struggle) {   // ids: AI dex move ids; last: the side's last active mon (Pokemon.isLastActive: a move sealed by Imprison shows as usable there)
  const Maps& M = MAPS; *struggle = false;
  if (rq.locked) { ids[0] = rq.slot[0] >= 0 ? M.mv[m.moves[rq.slot[0]].id] : M.mv[rq.lockedMove]; off[0] = false; return 1; }
  if (!rq.nMoves) { ids[0] = M.mv[rnb::M_STRUGGLE]; off[0] = false; *struggle = true; return 1; }
  for (int i = 0; i < rq.nMoves; i++) { const rnb::MoveSlot& s = m.moves[rq.slot[i]]; ids[i] = s.id == rnb::M_HIDDENPOWER ? M.hp[m.hpType] : M.mv[s.id]; off[i] = (s.disabled == 2 ? !last : s.disabled != 0) || s.pp <= 0; }
  return rq.nMoves;
}
// romAiPlayerState(foe) and the volatiles / last move / revealed moves next to it
static bool foeState(const Battle& b, int rp, SState& st, const char** why) {
  const Mon& foe = b.M(rp); const Maps& M = MAPS; st.playerLastMove = foe.lastMove ? M.mv[foe.lastMove] : 0; if (st.playerLastMove < 0) NO("a last move the AI's dex does not have");
  { const auto copies = [](MoveId m) { return m == rnb::M_MIRRORMOVE || m == rnb::M_COPYCAT || m == rnb::M_MEFIRST; };   // (ai.js cbmRecurse: one of these against one of these never ends)
    if (copies(foe.lastMove)) for (int j = 0; j < b.nAct; j++) { const int q = b.activeRef(1 - rp / 6, j); if (q >= 0) for (int i = 0; i < b.M(q).nmoves; i++) if (copies(b.M(q).moves[i].id)) NO("Mirror Move against a last Mirror Move: the AI's check does not end"); } }
  st.nRevealed = 0; for (int i = 0; i < foe.nmoves; i++) if (foe.moves[i].used) st.revealed[st.nRevealed++] = slotName(foe, i);
  st.plVol = volsOf(foe); st.playerLocked = choiceLock(foe); st.playerEncored = lockName(foe, volOf(foe, mvVol(rnb::M_ENCORE))); st.playerDisabled = lockName(foe, volOf(foe, mvVol(rnb::M_DISABLE)));
  st.nPlayerPP = foe.nmoves; for (int i = 0; i < foe.nmoves; i++) st.playerPP[i] = foe.moves[i].pp;
  st.playerAteBerry = foe.ateBerry; st.playerRecharging = volOf(foe, rnb::C_MUSTRECHARGE) != nullptr; st.playerTruantLoafing = volOf(foe, rnb::C_TRUANT) && rnb::hasAbility(b, rp, rnb::A_TRUANT);
  return true;
}
// what the AI knows of its own mon: first turn, last move, volatiles, Perish count, Protect uses, romAiSelfState
static bool wishOn(const Battle& b, int r) { for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].st.id == mvVol(rnb::M_WISH) && b.slotc[i].bid == b.bid(r)) return true; return false; }
static bool selfState(const Battle& b, int r, SState& st, const char** why) {
  const Mon& me = b.M(r);
  const Maps& M = MAPS; st.aiFirstTurn = me.activeTurns <= 1; st.aiLastMove = me.lastMove ? M.mv[me.lastMove] : 0; if (st.aiLastMove < 0) NO("a last move the AI's dex does not have");
  st.aiAteBerry = me.ateBerry; st.aiVol = volsOf(me); st.aiProtectCount = me.rnbProtUses; if (const EffState* s = volOf(me, mvVol(rnb::M_STOCKPILE))) st.aiStockpile = s->layers;
  st.aiUsedItem = me.lastItem ? M.it[me.lastItem] : 0; st.aiWish = wishOn(b, r); st.aiChoiceLocked = choiceLock(me); return true;
}
static void usedMoves(const Mon& me, SState& st) { st.nAiUsed = 0; for (int i = 0; i < me.nmoves; i++) if (me.moves[i].used) st.aiUsed[st.nAiUsed++] = slotName(me, i); }
// only the usable moves are scored (when some, but not all, are)
static void keepUsable(AMon& ai, int n, const int* ids, const bool* off) { int keep[4], k = 0;
  for (int i = 0; i < ai.nmoves; i++) { bool u = false; for (int j = 0; j < n; j++) if (!off[j] && ids[j] == ai.moves[i].calc) u = true; if (u) keep[k++] = i; }
  if (k && k < ai.nmoves) { for (int i = 0; i < k; i++) if (keep[i] != i) ai.moves[i] = ai.moves[keep[i]]; ai.nmoves = k; } }
bool moveInputs(const Battle& b, const AiExtra& x, MoveInputs& in, const char** why) {
  if (!MAPS.ok) NO("initFromBattle was not called"); if (b.dbl()) NO("doubles");
  const int ra = b.activeRef(1), rp = b.activeRef(0); if (ra < 0 || rp < 0) NO("no active mon");
  const Mon &me = b.M(ra), &foe = b.M(rp); const rnb::Side &p1 = b.side[0], &p2 = b.side[1];
  if (!monView(b, ra, 1, x, in.ai, why, 0) || !monView(b, rp, 2, x, in.player, why, 1)) return false;
  SState& st = in.st = SState(); st.f = fieldView(b);
  if (!foeState(b, rp, st, why) || !selfState(b, ra, st, why)) return false; usedMoves(me, st);
  st.aiAliveDef = st.playerAliveDef = true; for (int t = 0; t < p2.n; t++) st.aiAlive += live(b, 1, t); for (int t = 0; t < p1.n; t++) st.playerAlive += live(b, 0, t);
  if (const EffState* ps = volOf(me, mvVol(rnb::M_PERISHSONG))) st.perishCount = ps->duration - 1;
  st.lmfDefined = true; st.aiLastMoveFailed = me.rnbLMF;
  // aiCalc(): the retaliate flag, the usable moves when only some are, last turn's order, the base form on a mega's first turn
  in.ai.meta.retaliateBoost = retaliate1(b, p2);
  { int ids[4]; bool off[4], str; const int n = reqEntries(p2.req[0], me, true, ids, off, &str); keepUsable(in.ai, n, ids, off); }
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
  int ids[4]; bool off[4], strug; const int n = reqEntries(rq, me, true, ids, off, &strug);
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
// what the leaving mon (ref ro, -1 none) leaves in the picker's view (sim.js pickerContext, the stale ability)
static bool leaving(const Battle& b, int ro, SwOpts& o, const char** why) {
  if (ro < 0) return true; const Mon& old = b.M(ro); o.faintedAbility = MAPS.ab[old.ability]; if (o.faintedAbility < 0) NO("an ability the AI's dex does not have");
  if (!old.fainted && old.hp > 0) { o.slotVol = volsOf(old); o.moldBreaker = old.moveThisTurn && old.lastMove && MAPS.selfSwitch[old.lastMove] ? 2 : 1; } return true; }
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
  SwOpts o; o.f = fieldView(b); o.movedFirst = movedFirst(b); o.playerVol = volsOf(pm);
  if (!leaving(b, b.activeRef(1), o, why)) return false;
  TrackOn on(box); Bail bl; SwOut r; if (!switchInExact(bl, cands, pl, o, r)) NO(bl.why ? bl.why : "refused");
  for (int i = 0; i < n; i++) out.to[team[i]] = r.byIndex[i];
  return true;
}

// ---------------------------------------------------------------- doubles (tool/sim/sim2.js)
namespace {
bool up(const Battle& b, int r) { return r >= 0 && !b.M(r).fainted && b.M(r).hp > 0; }   // sim2.js alive
// mon m (a mon of side s) may fill slot (two trainers on that side: Side.split, Mon.slotOwn)
bool mayFill(const rnb::Side& sd, const Mon& m, int slot) { return !sd.split || m.slotOwn == slot; }
bool lastActive(const Battle& b, int s, int slot) { return slot == 1 || !(b.activeRef(s, 1) >= 0 && !b.M(b.activeRef(s, 1)).fainted); }
void initTrack(HPTrack* box) { if (box) for (int s = 0; s < HP_SOURCES; s++) { box->lo[s] = INT_MIN; box->hi[s] = INT_MAX; } }
void add(SlotDecision& d, const SlotPick& q) { if (!(q.p > 0)) return; for (int i = 0; i < d.n; i++) if (d.pick[i].kind == q.kind && d.pick[i].entry == q.entry && d.pick[i].loc == q.loc && d.pick[i].team == q.team) { d.pick[i].p += q.p; return; } if (d.n < 18) d.pick[d.n++] = q; }
}  // namespace

void aiNoteRequest(const Battle& b, AiMem& mem) { for (int i = 0; i < 2; i++) { const int r = b.activeRef(1, i); if (!up(b, r)) continue; uint8_t ty[3]; const int n = rnb::getTypes(b, r, ty); mem.nLast[i] = (uint8_t)n; for (int k = 0; k < n && k < 3; k++) mem.lastTypes[i][k] = ty[k]; } }

bool slotInputs(const Battle& b, const AiExtra& x, const AiMem& mem, int slot, const SlotPrev& prev, SlotInputs& in, const char** why) {
  const Maps& M = MAPS; if (!M.ok) NO("initFromBattle was not called"); if (!b.dbl()) NO("singles");
  const int ra = b.activeRef(1, slot), rq = b.activeRef(1, 1 - slot); if (!up(b, ra)) NO("no active mon"); const Mon& me = b.M(ra); const rnb::Side &p1 = b.side[0], &p2 = b.side[1]; DScoreIn& d = in.score = DScoreIn();
  const bool pAlive = up(b, rq); DblIn& db = d.base.dbl; db.set = true; db.aiSlot = slot; bool recharge = false;
  if (pAlive) { if (slot == 0) { const MoveId lm = b.M(rq).lastMove; db.partnerMove = lm ? M.mv[lm] : 0; } else { db.partnerMove = prev.move ? M.mv[prev.move] : 0; db.partnerMoveIsThisTurn = true; if (db.partnerMove < 0 && rnb::DEX.moves[prev.move].name == "Recharge") recharge = true; } if (db.partnerMove < 0 && !recharge) NO("a last move the AI's dex does not have"); }
  else if (mem.nLast[1 - slot]) { if (mem.nLast[1 - slot] > 2) NO("three types"); db.partnerDead = true; db.nDead = mem.nLast[1 - slot]; for (int k = 0; k < db.nDead; k++) db.deadTypes[k] = M.ty[mem.lastTypes[1 - slot][k]]; }
  SState& st = d.base; st.f = fieldView(b);
  if (b.turn == 1 && b.weather && ((up(b, b.activeRef(1, 0)) && M.mega[b.M(b.activeRef(1, 0)).species]) || (up(b, b.activeRef(1, 1)) && M.mega[b.M(b.activeRef(1, 1)).species])) && b.weatherState.source >= 0 && M.mega[b.M(b.weatherState.source).species]) st.f.weather = WEATHER_NONE;   // the mega's own Drought / Drizzle is not up yet
  if (!selfState(b, ra, st, why)) return false; for (int t = 0; t < p2.n; t++) st.aiAlive += up(b, 6 + t); for (int t = 0; t < p1.n; t++) st.playerAlive += up(b, t); st.aiAliveDef = st.playerAliveDef = true;
  if (const EffState* ps = volOf(me, mvVol(rnb::M_PERISHSONG))) st.perishCount = ps->duration - 1;
  if (!monView(b, ra, 1, x, d.ai, why, 0)) return false;
  if (M.mega[me.species] && !(mem.megaSeen >> ra & 1)) {   // a mega's first decision: its base form (and its view's plain meta)
    const SpeciesD& sp = dex().sp[d.ai.c.name]; if (!sp.preMega) { d.ai.meta.retaliateBoost = retaliate1(b, p2); } else { WS ch; ch.species = sp.preMega; ch.ability = sp.preMegaAb; if (sp.preMega < 0 || sp.preMegaAb <= 0) NO("the base form of a mega"); const AMeta t = d.ai.meta; d.ai = withState(d.ai, ch); d.ai.meta = t; } }
  else d.ai.meta.retaliateBoost = retaliate1(b, p2);
  d.ai.meta.movedFirst = movedFirst(b);
  { int ids[4]; bool off[4], str; const int n = reqEntries(p2.req[slot], me, lastActive(b, 1, slot), ids, off, &str); keepUsable(d.ai, n, ids, off); }
  if (pAlive) { d.hasPartner = true; if (!monView(b, rq, 1, x, d.partner, why, 1)) return false; }
  for (int j = 0; j < 2; j++) { d.st[j] = st; const int r = b.activeRef(0, j); if (r < 0) continue; if (!foeState(b, r, d.st[j], why)) return false; if (up(b, r)) { d.hasT[j] = true; if (!monView(b, r, 2, x, d.t[j], why, 2 + j)) return false; } }
  return true;
}
// a scored pick -> what the AI answers the request with (sim2.js: the entry of that name, its target as Showdown writes it)
static void answer(const Battle& b, bool enemy, int slot, const rnb::Side::Req& rq, const Mon& me, const int* ids, const bool* off, int n, int first, bool pAlive, const DPick& pk, double p, SlotDecision& out) {
  SlotPick q; q.kind = SK_MOVE; int k = -1; for (int j = 0; j < n && k < 0; j++) if (!off[j] && ids[j] == pk.move) k = j; const bool ok = k >= 0; if (!ok) k = first; q.entry = (int8_t)k; q.p = p;
  const MoveId id = rq.locked ? rq.lockedMove : rq.nMoves ? me.moves[rq.slot[k]].id : (MoveId)rnb::M_STRUGGLE; const rnb::Tgt tg = rnb::DEX.moves[id].target; const int foes = enemy ? 0 : 1;
  const int ally = enemy ? -(2 - slot) : -1, self = enemy ? -(slot + 1) : -2;
  if (enemy && id == rnb::M_ROLEPLAY && pAlive) q.loc = (int8_t)ally;
  else if (enemy && tg == rnb::TG_NORMAL && ok && pk.target == DT_ALLY && pAlive) q.loc = (int8_t)ally;
  else if (tg == rnb::TG_NORMAL || tg == rnb::TG_ANY || tg == rnb::TG_ADJFOE) { const int fst = up(b, b.activeRef(foes, 0)) ? 0 : 1; int j = ok && (pk.target == 0 || pk.target == 1) ? pk.target : fst; if (!up(b, b.activeRef(foes, j))) j = fst; q.loc = (int8_t)(j + 1); }
  else if (tg == rnb::TG_ADJALLY) q.loc = (int8_t)ally;
  else if (tg == rnb::TG_ADJALLYORSELF) q.loc = (int8_t)(enemy ? (pk.target == DT_ALLY ? ally : self) : self);
  q.move = id; add(out, q);
}
bool aiSlotDecision(const Battle& b, const AiExtra& x, const AiMem& mem, int slot, const SlotPrev& prev, SlotDecision& out, const char** why, HPTrack* box) {
  out = SlotDecision(); initTrack(box); if (!MAPS.ok) NO("initFromBattle was not called"); if (!b.dbl() || !b.side[1].reqMove) NO("not a doubles move request");
  const int ra = b.activeRef(1, slot); if (!up(b, ra)) { SlotPick q; q.kind = SK_PASS; q.p = 1; add(out, q); return true; }
  const Mon& me = b.M(ra); const rnb::Side& p2 = b.side[1]; const rnb::Side::Req& rq = p2.req[slot]; Bail bl; double stay = 1; TrackOn on(box);
  const EffState* ps = volOf(me, mvVol(rnb::M_PERISHSONG)); bool any = false; for (int t = 0; t < p2.n; t++) if (up(b, 6 + t) && !p2.team[t].isActive) any = true;
  const bool mayTrap = !rq.locked && any && me.trapped != 1 && me.maybeTrapped, perish = ps && ps->duration == 1 && !rq.trapped && !mayTrap, locked = rq.locked || !rq.nMoves;
  SlotInputs in; if ((perish || !locked) && !slotInputs(b, x, mem, slot, prev, in, why)) return false; const DScoreIn& d = in.score;
  if (box) { if (perish || !locked) trackSet(box, 0, d.ai);   // (a locked request: no input is read)
    if (d.hasPartner) trackSet(box, 1, d.partner); for (int j = 0; j < 2; j++) if (d.hasT[j]) trackSet(box, 2 + j, d.t[j]);
    for (int k = 0; k < 2; k++) { const int r = b.activeRef(1, k ? 1 - slot : slot); if (!up(b, r)) continue; if (b.M(r).hp == 1) box->lo[k] = box->hi[k] = 1; else if (box->lo[k] < 2) box->lo[k] = 2; } }   // (romAiProbe: hp === 1)
  if (perish) {   // count 0: half the time it switches to the hard switch's pick, scored against the foe across (a fainted one's 0-HP view when that slot is empty)
    std::vector<AMon> bc; int team[6]; for (int t = 0; t < p2.n; t++) if (up(b, 6 + t) && !p2.team[t].isActive && t != prev.team && mayFill(p2, p2.team[t], slot)) { const int k = (int)bc.size(); team[k] = t; bc.emplace_back(); if (!monView(b, 6 + t, 1, x, bc.back(), why, 4 + k)) return false; if (box) trackSet(box, 4 + k, bc.back()); }
    const int rv = b.activeRef(0, slot) >= 0 ? b.activeRef(0, slot) : b.activeRef(0, 1 - slot);
    if (!bc.empty() && rv >= 0) { const int sv = b.activeRef(0, 0) == rv ? 2 : 3; AMon vs; if (!monView(b, rv, 2, x, vs, why, up(b, rv) ? sv : -1)) return false; if (!up(b, rv)) hpConst(vs.c, 0);
      if (!(d.base.aiVol & V_TRAP) && !abilityTrapsAI(d.ai, {&vs}, d.base.f)) { HsOpts ho; ho.movedFirst = d.ai.meta.movedFirst; ho.slotVol = d.base.aiVol; HsOut h; if (!hardSwitchTargetExact(bl, bc, &vs, d.base.f, ho, h)) NO(bl.why ? bl.why : "refused");
        if (h.distNone < 1) { for (size_t i = 0; i < bc.size(); i++) { SlotPick q; q.kind = SK_SWITCH; q.team = (int8_t)team[i]; q.p = 0.5 * h.dist[i]; add(out, q); } stay = 1 - 0.5 * (1 - h.distNone); } } } }
  if (locked) { SlotPick q; q.kind = SK_MOVE; q.entry = 0; q.move = rq.locked ? rq.lockedMove : (MoveId)rnb::M_STRUGGLE; q.p = stay; add(out, q); return true; }   // (its target was fixed earlier; Struggle has none)
  DScoreOut r; if (!scoreMovesDoublesExact(bl, d, r)) NO(bl.why ? bl.why : "refused"); out.lazy = r.lazy; out.mega = rq.canMega;
  int ids[4]; bool off[4], str; const int n = reqEntries(rq, me, lastActive(b, 1, slot), ids, off, &str); int first = 0; while (first < n && off[first]) first++; if (first >= n) NO("no usable move in the request");
  if (!r.n) { DPick none; answer(b, true, slot, rq, me, ids, off, n, first, d.hasPartner, none, stay, out); return true; }   // (nobody to aim at: the first usable move)
  for (int i = 0; i < r.n; i++) answer(b, true, slot, rq, me, ids, off, n, first, d.hasPartner, r.pick[i], r.pick[i].p * stay, out);
  return true;
}
SlotPrev aiSlotChosen(const Battle& b, AiMem& mem, int slot, const SlotDecision& d, const SlotPick& q) {
  SlotPrev r; const int ra = b.activeRef(1, slot); if (q.kind == SK_PASS || ra < 0) return r; if (MAPS.mega[b.M(ra).species]) mem.megaSeen |= (uint16_t)(1u << ra);
  if (q.kind == SK_SWITCH) { r.team = q.team; return r; } r.move = q.move; if (d.mega) mem.megaSeen |= (uint16_t)(1u << ra); return r; }

// the send-in of one slot: cands (team indices of side s, in the picker's order), the mon it looks at
static bool sendInto(const Battle& b, const AiExtra& x, int s, int n, const int* team, int rv, bool npc, int slot, const int pend[2], uint8_t used, SlotSend& out, const char** why, HPTrack* box) {
  std::vector<AMon> cs; const rnb::Side& sd = b.side[s]; for (int i = 0; i < n; i++) { cs.emplace_back(); if (!monView(b, 6 * s + team[i], 1, x, cs.back(), why, i)) return false; AMeta& m = cs.back().meta; m.slot = sd.team[team[i]].position; if (!npc) { m.retaliateBoost = retaliate1(b, sd); m.battler = slot == 0 ? 1 : 3; } }
  AMon vs; if (!monView(b, rv, 2, x, vs, why, n)) return false; if (box) { for (int i = 0; i < n; i++) trackSet(box, i, cs[i]); trackSet(box, n, vs); }
  SwOpts o; o.f = fieldView(b); if (npc) std::swap(o.f.player, o.f.ai); o.f.spread = true; o.f.spreadAI = 2; AMon par;
  if (npc) { o.f.spreadPl = up(b, b.activeRef(1, 0)) + up(b, b.activeRef(1, 1)); }
  else { vs.meta.battler = b.M(rv).position == 1 ? 2 : 0; const int now[2] = {pend[0] >= 0 ? pend[0] : b.activeRef(0, 0), pend[1] >= 0 ? pend[1] : b.activeRef(0, 1)};
    o.f.spreadPl = up(b, now[0]) + up(b, now[1]); o.f.spreadAlive = true; o.f.alive[0] = up(b, now[0]); o.f.alive[2] = up(b, now[1]); o.f.alive[1] = slot == 0 || up(b, b.activeRef(1, 0)) || used; o.f.alive[3] = true;
    o.movedFirst = movedFirst(b); o.playerVol = volsOf(b.M(rv)); if (!leaving(b, b.activeRef(1, slot), o, why)) return false;
    const int rp = b.activeRef(1, 1 - slot); if (up(b, rp) && !sd.req[1 - slot].force) { if (n + 2 > HP_SOURCES) NO("candidates"); if (!monView(b, rp, 1, x, par, why, n + 1)) return false; if (box) trackSet(box, n + 1, par); o.partner = &par; } }
  TrackOn on(box); Bail bl; SwOut r; if (!switchInExact(bl, cs, vs, o, r)) NO(bl.why ? bl.why : "refused"); for (int i = 0; i < n; i++) out.to[team[i]] = r.byIndex[i]; return true;
}
bool aiSlotSend(const Battle& b, const AiExtra& x, int slot, uint8_t used, const int pend[2], SlotSend& out, const char** why, HPTrack* box) {
  out = SlotSend(); initTrack(box); if (!MAPS.ok) NO("initFromBattle was not called"); const rnb::Side& p2 = b.side[1]; if (!p2.req[slot].force) { out.pass = true; return true; }
  int team[6], n = 0; for (int t = 0; t < p2.n; t++) if (up(b, 6 + t) && !p2.team[t].isActive && !(used >> t & 1) && mayFill(p2, p2.team[t], slot)) team[n++] = t; out.nCand = n; for (int i = 0; i < n; i++) out.cand[i] = team[i];
  if (!n) { out.pass = true; return true; } int rv = pend[slot] >= 0 ? pend[slot] : b.activeRef(0, slot); if (!up(b, rv)) rv = pend[1 - slot] >= 0 ? pend[1 - slot] : b.activeRef(0, 1 - slot);
  if (n == 1 || !up(b, rv)) { out.to[team[0]] = 1; return true; }
  return sendInto(b, x, 1, n, team, rv, false, slot, pend, used, out, why, box);
}
// ---------------------------------------------------------------- a tag battle's NPC partner (your slot 2: battler 2; its foes are the AI's two)
bool npcMon(const Battle& b, int t) { return b.side[0].split && b.side[0].team[t].slotOwn == 1; }
bool oursLeft(const Battle& b) { for (int t = 0; t < b.side[0].n; t++) if (up(b, t) && !npcMon(b, t)) return true; return false; }
void aiBeforePartner(Battle& b) { const int r = b.activeRef(0, 1); if (up(b, r) && b.M(r).rnbProtTry) { b.M(r).rnbProtUses = 0; b.M(r).rnbProtTry = false; } }
bool partnerInputs(const Battle& b, const AiExtra& x, SlotInputs& in, const char** why) {
  const Maps& M = MAPS; if (!M.ok) NO("initFromBattle was not called"); if (!b.dbl()) NO("singles"); const int ra = b.activeRef(0, 1), rq = b.activeRef(0, 0); if (!up(b, ra)) NO("no active mon");
  const Mon& me = b.M(ra); const rnb::Side &p1 = b.side[0], &p2 = b.side[1]; DScoreIn& d = in.score = DScoreIn(); DblIn& db = d.base.dbl; db.set = true; db.hasBattlers = true; db.bMe = 2; db.bPartner = 0; db.bT[0] = 1; db.bT[1] = 3;
  if (up(b, rq)) { const MoveId lm = b.M(rq).lastMove; db.partnerMove = lm ? M.mv[lm] : 0; if (db.partnerMove < 0) NO("a last move the AI's dex does not have"); d.hasPartner = true; if (!monView(b, rq, 1, x, d.partner, why, 1)) return false; }
  SState& st = d.base; st.f = fieldView(b); std::swap(st.f.player, st.f.ai); if (!selfState(b, ra, st, why)) return false; if (me.rnbProtTry) st.aiProtectCount = 0; usedMoves(me, st);
  for (int t = 0; t < p1.n; t++) st.aiAlive += up(b, t) && npcMon(b, t); for (int t = 0; t < p2.n; t++) st.playerAlive += up(b, 6 + t); st.aiAliveDef = st.playerAliveDef = true;
  if (!monView(b, ra, 1, x, d.ai, why, 0)) return false; { int ids[4]; bool off[4], str; const int n = reqEntries(p1.req[1], me, true, ids, off, &str); keepUsable(d.ai, n, ids, off); }
  for (int j = 0; j < 2; j++) { d.st[j] = st; const int r = b.activeRef(1, j); if (r < 0) continue; if (!foeState(b, r, d.st[j], why)) return false; if (up(b, r)) { d.hasT[j] = true; if (!monView(b, r, 2, x, d.t[j], why, 2 + j)) return false; } }
  return true;
}
bool aiPartnerDecision(const Battle& b, const AiExtra& x, SlotDecision& out, const char** why, HPTrack* box) {
  out = SlotDecision(); initTrack(box); if (!MAPS.ok) NO("initFromBattle was not called"); const int ra = b.activeRef(0, 1); if (!up(b, ra) || !b.side[0].reqMove) { SlotPick q; q.kind = SK_PASS; q.p = 1; add(out, q); return true; }
  SlotInputs in; if (!partnerInputs(b, x, in, why)) return false; const DScoreIn& d = in.score; if (box) { trackSet(box, 0, d.ai); if (d.hasPartner) trackSet(box, 1, d.partner); for (int j = 0; j < 2; j++) if (d.hasT[j]) trackSet(box, 2 + j, d.t[j]); }
  const Mon& me = b.M(ra); const rnb::Side::Req& rq = b.side[0].req[1]; int ids[4]; bool off[4], str; const int n = reqEntries(rq, me, true, ids, off, &str); int first = 0; while (first < n && off[first]) first++; if (first >= n) NO("no usable move in the request");
  out.mega = rq.canMega && !str; TrackOn on(box); Bail bl; DScoreOut r; if (!scoreMovesDoublesExact(bl, d, r)) NO(bl.why ? bl.why : "refused"); out.lazy = r.lazy;
  if (!r.n) { DPick none; answer(b, false, 1, rq, me, ids, off, n, first, d.hasPartner, none, 1, out); return true; }
  for (int i = 0; i < r.n; i++) answer(b, false, 1, rq, me, ids, off, n, first, d.hasPartner, r.pick[i], r.pick[i].p, out);
  return true;
}
bool aiPartnerSend(const Battle& b, const AiExtra& x, bool byScore, uint8_t used, SlotSend& out, const char** why, HPTrack* box) {
  out = SlotSend(); initTrack(box); if (!MAPS.ok) NO("initFromBattle was not called"); const rnb::Side& p1 = b.side[0]; int team[6], n = 0;
  for (int k = 0; k < p1.n; k++) { const int t = p1.pokemon[k]; if (npcMon(b, t) && up(b, t) && !p1.team[t].isActive && !(used >> t & 1)) team[n++] = t; } out.nCand = n; for (int i = 0; i < n; i++) out.cand[i] = team[i];   // (in the side's current order)
  if (!n) { out.pass = true; return true; } int rv = b.activeRef(1, 1); if (!up(b, rv)) rv = b.activeRef(1, 0);
  if (!byScore || n == 1 || !up(b, rv)) { out.to[team[0]] = 1; return true; }
  const int none[2] = {-1, -1}; return sendInto(b, x, 0, n, team, rv, true, 1, none, used, out, why, box);
}
}  // namespace ai
