// The fight player's AI (pop.h): one draw from the trainer AI's exact odds (ai/fromBattle.h) at each of its requests
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <array>
#include <atomic>
#include <map>
#include <memory>
#include <mutex>
#include <unordered_map>
#include <vector>
#include "pop.h"
#include "ai/fromBattle.h"
#include "ai/hptrack.h"
namespace rnb {
namespace {
ai::AiExtra X;   // the sets' IVs (popIvs): set before a step, only read while it runs
}  // namespace
static inline uint64_t mixh(uint64_t x) { x += 0x9E3779B97F4A7C15ull; x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull; x = (x ^ (x >> 27)) * 0x94D049BB133111EBull; return x ^ (x >> 31); }
uint64_t popFieldHash(uint64_t h, const Battle& b, bool turns) { h ^= (uint64_t)b.terrain * 0x9E3779B97F4A7C15ull; if (turns) h ^= (uint64_t)(uint16_t)b.terrainState.duration * 0xC2B2AE3D27D4EB4Full;
  for (int i = 0; i < b.npseudo; i++) h += mixh((uint64_t)b.pseudo[i].id | (turns ? (uint64_t)(uint16_t)b.pseudo[i].duration << 32 : 0));
  for (int i = 0; i < b.nslotc; i++) h += mixh((uint64_t)b.slotc[i].st.id << 8 | (uint64_t)(uint8_t)b.slotc[i].bid << 24 | 1ull << 33 | (turns ? (uint64_t)(uint8_t)(b.slotc[i].st.time - b.turn) << 40 : 0)); return h; }   // Wish (the AI looks for its own), Future Sight, Healing Wish
const char* popAiInit() { static std::string err; static bool ok = ai::initFromBattle(&err); return ok ? nullptr : err.c_str(); }
namespace {
// ---------------- the AI's answers, remembered: a fight player asks the same question hundreds of thousands of times. The key is everything the
// AI reads of the battle but the mons' HP (fromBattle.cpp moveInputs / aiSendDecision: a read added there goes in here too; RNB_PROVE_AIVERIFY=1
// works every answer out again and compares); under a key, the HP boxes (hptrack.h) with their odds
struct Ans { int16_t lo[8], hi[8]; uint8_t n = 0; int8_t np = 0; bool mega = false; float cut[18]; struct P { int8_t kind, entry, loc, team; uint16_t move; } pick[18]; };   // cut: running sums of the odds of pick[] (ai::SlotPick: a move entry with its target, a switch to a team index, a pass)
struct Shelf { std::vector<Ans> v; };
constexpr int SHARDS = 64; struct Shard { std::mutex mu; std::unordered_map<uint64_t, Shelf> m; } SH[SHARDS]; std::atomic<int> GEN{1};
thread_local std::unordered_map<uint64_t, Shelf> LOC; thread_local int LOCGEN = 0;
struct H { uint64_t h = 0x51ED27; void a(uint64_t v) { h = (h ^ v) * 0x9FB21C651E98DF25ull; h ^= h >> 32; } };
uint64_t IVH[12];
void hashMon(H& k, const Battle& b, int ref, bool act, bool foeSide) {
  const Mon& m = b.M(ref); uint64_t bo = 0; for (int i = 0; i < 7; i++) bo = bo * 16 + (uint64_t)(m.boosts[i] + 6);
  k.a((uint64_t)ref | (uint64_t)m.species << 8 | (uint64_t)m.ability << 24 | (uint64_t)m.item << 40 | (uint64_t)m.level << 56); k.a((uint64_t)m.status | (uint64_t)m.statusFnt << 16 | (uint64_t)m.nature << 24 | (uint64_t)(uint8_t)m.gender << 32 | (uint64_t)m.hpType << 40 | (uint64_t)m.nmoves << 48 | (uint64_t)m.transformed << 56);
  k.a((m.statusState.hasStage ? (uint64_t)(uint16_t)m.statusState.stage : 0xFFFF) | (uint64_t)m.types[0] << 16 | (uint64_t)m.types[1] << 24 | (uint64_t)m.ntypes << 32 | (uint64_t)(m.abilityState.hasCounter && m.abilityState.counter) << 40 | (uint64_t)(uint8_t)m.position << 48 | (uint64_t)(uint8_t)m.rnbProtUses << 56); k.a(bo + IVH[ref]);
  for (int i = 0; i < m.nmoves; i++) k.a(m.moves[i].id | (uint64_t)m.moves[i].disabled << 16 | (uint64_t)(m.moves[i].pp > 0) << 17 | (uint64_t)m.moves[i].used << 18); if (!act) return;
  k.a((uint64_t)(m.activeTurns <= 1) | (uint64_t)m.ateBerry << 1 | (uint64_t)m.rnbLMF << 2 | (uint64_t)(uint8_t)m.trapped << 8 | (uint64_t)(uint8_t)m.maybeTrapped << 16 | (uint64_t)m.lastMove << 24 | (uint64_t)m.lastItem << 40 | (uint64_t)(m.moveThisTurn != M_NONE) << 56 | (uint64_t)m.fainted << 57);
  uint64_t vs = 0; for (int i = 0; i < m.nvol; i++) { const EffState& e = m.vol[i]; vs += mixh((uint64_t)e.id | (uint64_t)e.move << 16 | (uint64_t)(uint16_t)e.layers << 32 | (uint64_t)(e.id == (VMOVE | M_PERISHSONG) ? (uint8_t)e.duration : 0) << 48); } k.a(vs); (void)foeSide;
}
uint64_t keyOf(const Battle& b, int kind, int foe, uint64_t more = 0) {   // kind: 0 a move, 1 a send-in, + 2 for the second slot, + 4 the tag partner's; more: what else a doubles decision reads
  H k; k.a(more); k.a((uint64_t)kind | (uint64_t)(uint8_t)(foe + 1) << 8 | (uint64_t)b.weather << 16 | (uint64_t)b.nAct << 32 | (uint64_t)b.mflTurns << 40 | (uint64_t)(uint8_t)b.mflCur << 48 | (uint64_t)(uint8_t)b.mflPrevAny << 56); k.a(popFieldHash(7, b, false)); k.a((uint64_t)b.midTurn | (uint64_t)(b.nq > 0) << 1);
  for (int s = 0; s < 2; s++) { const Side& sd = b.side[s]; uint64_t c = 0, alive = 0; for (int i = 0; i < sd.ncond; i++) c += mixh((uint64_t)sd.cond[i].id | (uint64_t)(uint16_t)sd.cond[i].layers << 32); for (int i = 0; i < sd.n; i++) alive |= (uint64_t)(sd.team[i].hp > 0) << i;
    k.a(c); k.a(alive | (uint64_t)(uint8_t)(sd.active[0] + 1) << 8 | (uint64_t)(uint8_t)(sd.active[1] + 1) << 16 | (uint64_t)(uint16_t)sd.retalTimer << 24 | (uint64_t)(sd.faintedThisTurn >= 0) << 40 | (uint64_t)(sd.faintedLastTurn >= 0) << 41);
    for (int i = 0; i < b.nAct; i++) { const int r = b.activeRef(s, i); if (r >= 0) hashMon(k, b, r, true, !s); }
    if (s || kind >= 4) for (int i = 0; i < sd.n; i++) if (sd.team[i].hp > 0 && !sd.team[i].isActive) hashMon(k, b, 6 * s + i, false, false); }
  if (foe >= 0) hashMon(k, b, foe, true, true);
  for (int i = 0; i < b.nAct; i++) { const Side::Req& r = b.side[kind >= 4 ? 0 : 1].req[i]; k.a((uint64_t)r.locked | (uint64_t)r.trapped << 1 | (uint64_t)r.canMega << 2 | (uint64_t)r.force << 3 | (uint64_t)r.nMoves << 8 | (uint64_t)r.lockedMove << 16 | (uint64_t)((uint8_t)r.slot[0] | (uint32_t)(uint8_t)r.slot[1] << 8 | (uint32_t)(uint8_t)r.slot[2] << 16 | (uint32_t)(uint8_t)r.slot[3] << 24) << 32); }
  return k.h;
}
const Ans* findIn(const Shelf& s, const int16_t* hp, int n) { for (const Ans& a : s.v) { bool ok = true; for (int i = 0; i < n && ok; i++) ok = hp[i] >= a.lo[i] && hp[i] <= a.hi[i]; if (ok) return &a; } return nullptr; }
void addTo(Ans& a, Ans::P q, double p) { if (p > 0 && a.np < 18) { a.cut[a.np] = (float)((a.np ? a.cut[a.np - 1] : 0) + p); a.pick[a.np++] = q; } }
int posOf(const Side& s, int team) { for (int i = 0; i < s.n; i++) if (s.pokemon[i] == team) return i + 1; return 0; }
bool sameAns(const Ans& a, const Ans& b) { if (a.np != b.np || a.mega != b.mega) return false; for (int i = 0; i < a.np; i++) if (std::memcmp(&a.pick[i], &b.pick[i], sizeof(Ans::P)) || std::fabs(a.cut[i] - b.cut[i]) > 1e-6) return false; return true; }
bool upMon(const Battle& b, int r) { return r >= 0 && b.M(r).hp > 0 && !b.M(r).fainted; }
void addSlot(Ans& a, const ai::SlotDecision& d) { a.mega = d.mega; for (int i = 0; i < d.n; i++) { const ai::SlotPick& q = d.pick[i]; addTo(a, {q.kind, q.entry, q.loc, q.team, (uint16_t)q.move}, q.p); } }
void addSend(Ans& a, const ai::SlotSend& d) { if (d.pass) return addTo(a, {ai::SK_PASS, 0, 0, -1, 0}, 1); for (int i = 0; i < 6; i++) addTo(a, {ai::SK_SWITCH, 0, 0, (int8_t)i, 0}, d.to[i]); }
// an answer out of the memory, else from the AI itself: f(a, box, why) fills in the odds. hp: what the HP box is over (n values: the sources of hptrack.h)
template <class F> const char* answer(uint64_t key, const int16_t* hp, int n, const Ans*& a, F&& f) {
  auto fresh = [&](Ans& z, bool box) -> const char* { const char* why = nullptr; ai::HPTrack T; for (int i = 0; i < ai::HP_SOURCES; i++) { T.lo[i] = INT_MIN; T.hi[i] = INT_MAX; } z = Ans(); std::memset((void*)&z, 0, sizeof z); z.n = (uint8_t)n;
    if (!f(z, box ? &T : nullptr, &why)) return why ? why : "the AI's decision"; if (!z.np) return "the AI: no choice"; for (int i = 0; i < n; i++) { z.lo[i] = (int16_t)std::max(-1, std::min(32000, T.lo[i])); z.hi[i] = (int16_t)std::max(-1, std::min(32000, T.hi[i])); } return nullptr; };
  if (LOCGEN != GEN.load(std::memory_order_relaxed)) { LOC.clear(); LOCGEN = GEN; } Shelf& L = LOC[key]; a = findIn(L, hp, n); static const bool VERIFY = getenv("RNB_PROVE_AIVERIFY") != nullptr;
  if (!a) { Shard& g = SH[key >> 58]; { std::lock_guard<std::mutex> l(g.mu); auto it = g.m.find(key); if (it != g.m.end()) if (const Ans* q = findIn(it->second, hp, n)) { L.v.push_back(*q); a = &L.v.back(); } }
    if (!a) { Ans z; const char* w = fresh(z, true); if (w) return w; for (int i = 0; i < n; i++) if (hp[i] < z.lo[i] || hp[i] > z.hi[i]) z.lo[i] = z.hi[i] = hp[i]; { std::lock_guard<std::mutex> l(g.mu); g.m[key].v.push_back(z); } L.v.push_back(z); a = &L.v.back(); } }
  if (VERIFY) { Ans z; const char* w = fresh(z, false); if (w) return w; if (!sameAns(z, *a)) return "AI memo: another answer"; }
  return nullptr;
}
const Ans::P& drawOf(const Ans& a, double u) { const double x = u * a.cut[a.np - 1]; int k = 0; while (k < a.np - 1 && x >= a.cut[k]) k++; return a.pick[k]; }
int say(char* out, int cap, const Side& s, const Ans& a, const Ans::P& q) {   // the pick as a choice string
  if (q.kind == ai::SK_PASS) return snprintf(out, cap, "pass"); if (q.kind == ai::SK_SWITCH) return snprintf(out, cap, "switch %d", posOf(s, q.team));
  if (q.loc) return snprintf(out, cap, "move %d %d%s", q.entry + 1, q.loc, a.mega ? " mega" : ""); return snprintf(out, cap, "move %d%s", q.entry + 1, a.mega ? " mega" : ""); }
uint64_t memKey(const Battle& b, const AiMem& m, uint64_t v) { H k; k.a(v); k.a((uint64_t)m.lastTypes[0][0] | (uint64_t)m.lastTypes[0][1] << 8 | (uint64_t)m.lastTypes[0][2] << 16 | (uint64_t)m.lastTypes[1][0] << 24 | (uint64_t)m.lastTypes[1][1] << 32 | (uint64_t)m.lastTypes[1][2] << 40 | (uint64_t)m.nLast[0] << 48 | (uint64_t)m.nLast[1] << 52);
  uint64_t own = 0; for (int s = 0; s < 2; s++) { own = own * 2 + b.side[s].split; for (int i = 0; i < 6; i++) own = own * 3 + (uint64_t)(b.side[s].team[i].slotOwn + 1); } k.a(own); k.a((uint64_t)m.megaSeen | (uint64_t)(b.turn == 1) << 16 | (uint64_t)(b.weatherState.source >= 0 ? b.M(b.weatherState.source).species : 0) << 20); return k.h; }
int hpAt(const Battle& b, int r) { return r >= 0 ? b.M(r).hp : -1; }
// one slot's move decision, the second seeing what the first chose
const char* slotAns(Battle& b, const AiMem& mem, int k, const ai::SlotPrev& prev, const Ans*& a) {
  const Side& s = b.side[1]; int16_t hp[8]; int n = 0; hp[n++] = (int16_t)hpAt(b, b.activeRef(1, k)); hp[n++] = (int16_t)hpAt(b, b.activeRef(1, 1 - k)); hp[n++] = (int16_t)hpAt(b, b.activeRef(0, 0)); hp[n++] = (int16_t)hpAt(b, b.activeRef(0, 1));
  for (int t = 0; t < s.n && n < 8; t++) if (upMon(b, 6 + t) && !s.team[t].isActive && t != prev.team && (!s.split || s.team[t].slotOwn == k)) hp[n++] = s.team[t].hp;
  return answer(keyOf(b, k ? 2 : 0, -1, memKey(b, mem, (uint64_t)prev.move | (uint64_t)(uint8_t)(prev.team + 1) << 16)), hp, n, a, [&](Ans& z, ai::HPTrack* T, const char** why) { ai::SlotDecision d; if (!ai::aiSlotDecision(b, X, mem, k, prev, d, why, T)) return false; addSlot(z, d); return true; });
}
ai::SlotPrev chosen(const Battle& b, AiMem& mem, int k, const Ans& a, const Ans::P& q) { ai::SlotDecision d; d.mega = a.mega; ai::SlotPick c; c.kind = q.kind; c.entry = q.entry; c.loc = q.loc; c.team = q.team; c.move = (MoveId)q.move; return ai::aiSlotChosen(b, mem, k, d, c); }
// the single battle's move decision (aiBeforeDecision done)
const char* moveAns(Battle& b, const Ans*& a) {
  const Side& s = b.side[1]; int16_t hp[8]; int n = 0; hp[n++] = b.M(b.activeRef(1)).hp; hp[n++] = b.M(b.activeRef(0)).hp; for (int i = 0; i < s.n; i++) if (s.team[i].hp > 0 && !s.team[i].isActive) hp[n++] = s.team[i].hp;
  return answer(keyOf(b, 0, -1), hp, n, a, [&](Ans& z, ai::HPTrack* T, const char** why) { ai::MoveDecision d; if (!ai::aiMoveDecision(b, X, d, why, T, false)) return false; z.mega = d.mega; const Side::Req& r = s.req[0]; const Mon& m = b.M(b.activeRef(1));
    for (int i = 0; i < d.nMoves; i++) addTo(z, {ai::SK_MOVE, (int8_t)i, 0, -1, (uint16_t)(r.locked ? r.lockedMove : i < 4 && r.slot[i] >= 0 ? m.moves[r.slot[i]].id : (MoveId)M_STRUGGLE)}, d.move[i]); for (int i = 0; i < 6; i++) addTo(z, {ai::SK_SWITCH, 0, 0, (int8_t)i, 0}, d.sw[i]); return true; });
}
// doubles: the two slots one after the other
const char* doubles(Battle& b, AiMem& mem, const char* ours, Dice& u, char* out, int cap) {
  const Side& s = b.side[1]; int len = 0; auto part = [&](const Ans& a, const Ans::P& q) { if (len) len += snprintf(out + len, cap - len, ", "); len += say(out + len, cap - len, s, a, q); };
  if (s.reqForceSwitch) { int pend[2] = {-1, -1}; if (ours && b.side[0].reqForceSwitch) { const char* p = ours; for (int k = 0; k < 2 && p; k++) { while (*p == ' ' || *p == ',') p++; if (!strncmp(p, "switch ", 7)) pend[k] = b.side[0].pokemon[atoi(p + 7) - 1]; p = strchr(p, ','); } }
    uint8_t used = 0; for (int k = 0; k < 2; k++) { const Ans* a; int16_t hp[8]; int n = 0; if (s.req[k].force) for (int t = 0; t < s.n; t++) if (upMon(b, 6 + t) && !s.team[t].isActive && !(used >> t & 1) && (!s.split || s.team[t].slotOwn == k)) hp[n++] = s.team[t].hp;
      int rv = pend[k] >= 0 ? pend[k] : b.activeRef(0, k); if (!upMon(b, rv)) rv = pend[1 - k] >= 0 ? pend[1 - k] : b.activeRef(0, 1 - k); hp[n++] = (int16_t)hpAt(b, rv); if (n < 8) hp[n++] = (int16_t)hpAt(b, b.activeRef(1, 1 - k));
      H m; m.a(memKey(b, mem, used)); for (int q = 0; q < 2; q++) { m.a((uint64_t)(uint8_t)(pend[q] + 1)); if (pend[q] >= 0) hashMon(m, b, pend[q], true, true); }
      const char* w = answer(keyOf(b, k ? 3 : 1, -1, m.h), hp, n, a, [&](Ans& z, ai::HPTrack* T, const char** why) { ai::SlotSend d; if (!ai::aiSlotSend(b, X, k, used, pend, d, why, T)) return false; addSend(z, d); return true; }); if (w) return w;
      const Ans::P& q = drawOf(*a, a->np > 1 ? u() : 0); if (q.kind == ai::SK_SWITCH) used |= (uint8_t)(1 << q.team); part(*a, q); }
    return nullptr; }
  ai::aiBeforeDecision(b); ai::SlotPrev prev;
  for (int k = 0; k < 2; k++) { const Ans* a; const char* w = slotAns(b, mem, k, prev, a); if (w) return w; const Ans::P& q = drawOf(*a, a->np > 1 ? u() : 0); part(*a, q); prev = chosen(b, mem, k, *a, q); }
  return nullptr;
}
}  // namespace
// a tag battle: the partner's slot (our side's second); used: our send-in's team index, or -1
const char* popAiPartner(Battle& b, int used, bool byScore, Dice& u, char* out, int cap) {
  const Side& s = b.side[0]; const bool send = s.reqForceSwitch; if (send ? !s.req[1].force : !upMon(b, b.activeRef(0, 1))) { snprintf(out, cap, "pass"); return nullptr; }
  const Ans* a; int16_t hp[8]; int n = 0; const uint8_t us = used >= 0 ? (uint8_t)(1 << used) : 0; AiMem none;
  if (send) { for (int k = 0; k < s.n; k++) { const int t = s.pokemon[k]; if (ai::npcMon(b, t) && upMon(b, t) && !s.team[t].isActive && !(us >> t & 1)) hp[n++] = s.team[t].hp; } int rv = b.activeRef(1, 1); if (!upMon(b, rv)) rv = b.activeRef(1, 0); hp[n++] = (int16_t)hpAt(b, rv); }
  else { ai::aiBeforePartner(b); hp[n++] = (int16_t)hpAt(b, b.activeRef(0, 1)); hp[n++] = (int16_t)hpAt(b, b.activeRef(0, 0)); hp[n++] = (int16_t)hpAt(b, b.activeRef(1, 0)); hp[n++] = (int16_t)hpAt(b, b.activeRef(1, 1)); }
  uint64_t ord = 0; for (int k = 0; k < s.n; k++) ord = ord * 7 + (uint64_t)s.pokemon[k];
  const char* w = answer(keyOf(b, send ? 5 : 4, -1, memKey(b, none, (uint64_t)us | (uint64_t)byScore << 8 | ord << 16)), hp, n, a, [&](Ans& z, ai::HPTrack* T, const char** why) {
    if (send) { ai::SlotSend d; if (!ai::aiPartnerSend(b, X, byScore, us, d, why, T)) return false; addSend(z, d); } else { ai::SlotDecision d; if (!ai::aiPartnerDecision(b, X, d, why, T)) return false; addSlot(z, d); } return true; }); if (w) return w;
  say(out, cap, s, *a, drawOf(*a, a->np > 1 ? u() : 0)); return nullptr;
}
bool popOursLeft(const Battle& b) { return ai::oursLeft(b); }
void popNote(const Battle& b, AiMem& m) { ai::aiNoteRequest(b, m); }
void popIvs(const int8_t* v) { memcpy(X.ivs, v, 72); for (int i = 0; i < 12; i++) { IVH[i] = 0; for (int k = 0; k < 6; k++) IVH[i] = IVH[i] * 37 + (uint64_t)v[6 * i + k]; IVH[i] = mixh(IVH[i]); } }
const char* popAiChoose(Battle& b, AiMem& mem, const char* ours, Dice& draw, char* out, int cap) {
  static const bool UNI = getenv("RNB_PROVE_UNIFORM_AI") && !strcmp(getenv("RNB_PROVE_UNIFORM_AI"), "1");   // tests: every choice equally likely (prove.js UNIAI)
  if (UNI) { const double u = draw(); const Side& s = b.side[1]; int o[12], n = 0; if (b.dbl()) return "doubles";
    if (s.reqForceSwitch) { for (int i = 0; i < s.n; i++) { const Mon& m = s.team[s.pokemon[i]]; if (m.hp > 0 && !m.isActive) o[n++] = i + 1; } if (!n) return "no send-in"; snprintf(out, cap, "switch %d", o[(int)(u * n)]); return nullptr; }
    const Side::Req& r = s.req[0]; const Mon& m = b.M(b.activeRef(1)); if (r.locked) { snprintf(out, cap, "move 1"); return nullptr; }
    for (int i = 0; i < r.nMoves; i++) if (r.slot[i] < 0 || (!m.moves[r.slot[i]].disabled && m.moves[r.slot[i]].pp > 0)) o[n++] = i + 1; if (!n) return "no move"; snprintf(out, cap, "move %d", o[(int)(u * n)]); return nullptr; }
  if (b.dbl()) return doubles(b, mem, ours, draw, out, cap);
  const Side& s = b.side[1]; const Ans* a; const char* w; if (!s.reqForceSwitch) { ai::aiBeforeDecision(b); w = moveAns(b, a); } else {
    const int foe = ours && !strncmp(ours, "switch ", 7) ? b.side[0].pokemon[atoi(ours + 7) - 1] : -1, r = foe >= 0 ? foe : b.activeRef(0); int16_t hp[8]; int n = 0; for (int i = 0; i < s.n; i++) if (s.team[i].hp > 0 && !s.team[i].isActive) hp[n++] = s.team[i].hp; hp[n++] = (int16_t)(r >= 0 ? b.M(r).hp : 0);
    w = answer(keyOf(b, 1, foe), hp, n, a, [&](Ans& z, ai::HPTrack* T, const char** why) { ai::SendDecision d; if (!ai::aiSendDecision(b, X, foe, d, why, T)) return false; for (int i = 0; i < 6; i++) addTo(z, {ai::SK_SWITCH, 0, 0, (int8_t)i, 0}, d.to[i]); return true; }); }
  if (w) return w; say(out, cap, s, *a, drawOf(*a, draw())); return nullptr;
}
// what the AI would do at this spot: every pick with its odds times w, by (mon, kind, move | team, target mon or -1); nothing when it is not asked for a move
const char* popAiOdds(Battle& b, const AiMem& mem, double w, std::map<std::array<int, 4>, double>& M) {
  const Side& s = b.side[1]; if (b.requestState == RQ_NONE || s.reqWait || !s.reqMove) return nullptr; ai::aiBeforeDecision(b); const Ans* a; const char* y;
  auto put = [&](int k, const Ans::P& q, double p) { if (q.kind != ai::SK_PASS) M[{b.activeRef(1, k), q.kind, q.kind == ai::SK_MOVE ? (int)q.move : (int)q.team, q.kind == ai::SK_MOVE && q.loc ? b.activeRef(q.loc < 0 ? 1 : 0, std::abs(q.loc) - 1) : -1}] += p; };
  auto each = [&](const Ans& z, auto&& f) { const Ans c = z; for (int i = 0; i < c.np; i++) f(c, c.pick[i], (c.cut[i] - (i ? c.cut[i - 1] : 0)) / c.cut[c.np - 1]); };   // (a copy: the memory may grow meanwhile)
  if (!b.dbl()) { if ((y = moveAns(b, a))) return y; each(*a, [&](const Ans&, const Ans::P& q, double p) { put(0, q, w * p); }); return nullptr; }
  if ((y = slotAns(b, mem, 0, ai::SlotPrev(), a))) return y; const char* bad = nullptr;
  each(*a, [&](const Ans& z, const Ans::P& q, double p) { put(0, q, w * p); AiMem m = mem; const ai::SlotPrev prev = chosen(b, m, 0, z, q); const Ans* a2; if (const char* e = slotAns(b, m, 1, prev, a2)) { bad = e; return; } each(*a2, [&](const Ans&, const Ans::P& q2, double p2) { put(1, q2, w * p * p2); }); });
  return bad;
}
int popAiForget() { int n = 0; for (Shard& g : SH) { std::lock_guard<std::mutex> l(g.mu); for (auto& e : g.m) n += (int)e.second.v.size(); } if (n > 600000) { for (Shard& g : SH) { std::lock_guard<std::mutex> l(g.mu); g.m.clear(); } GEN++; } return n; }
}
