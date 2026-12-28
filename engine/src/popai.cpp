// The fight player's AI (pop.h): one draw from the trainer AI's exact odds (ai/fromBattle.h) at each of its requests
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <atomic>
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
  for (int i = 0; i < b.npseudo; i++) h += mixh((uint64_t)b.pseudo[i].id | (turns ? (uint64_t)(uint16_t)b.pseudo[i].duration << 32 : 0)); return h; }
const char* popAiInit() { static std::string err; static bool ok = ai::initFromBattle(&err); return ok ? nullptr : err.c_str(); }
namespace {
// ---------------- the AI's answers, remembered: a fight player asks the same question hundreds of thousands of times. The key is everything the
// AI reads of the battle but the mons' HP (fromBattle.cpp moveInputs / aiSendDecision: a read added there goes in here too; RNB_PROVE_AIVERIFY=1
// works every answer out again and compares); under a key, the HP boxes (hptrack.h) with their odds
struct Ans { int16_t lo[7], hi[7]; uint8_t n, nMoves; bool mega; int8_t ncut; float cut[10]; int8_t what[10]; };   // cut: running sums of the odds; what: 0-3 a move entry, 10 + t a switch to team index t
struct Shelf { std::vector<Ans> v; };
constexpr int SHARDS = 64; struct Shard { std::mutex mu; std::unordered_map<uint64_t, Shelf> m; } SH[SHARDS]; std::atomic<int> GEN{1};
thread_local std::unordered_map<uint64_t, Shelf> LOC; thread_local int LOCGEN = 0;
struct H { uint64_t h = 0x51ED27; void a(uint64_t v) { h = (h ^ v) * 0x9FB21C651E98DF25ull; h ^= h >> 32; } };
uint64_t IVH[12];
void hashMon(H& k, const Battle& b, int ref, bool act, bool foeSide) {
  const Mon& m = b.M(ref); uint64_t bo = 0; for (int i = 0; i < 7; i++) bo = bo * 16 + (uint64_t)(m.boosts[i] + 6);
  k.a((uint64_t)ref | (uint64_t)m.species << 8 | (uint64_t)m.ability << 24 | (uint64_t)m.item << 40 | (uint64_t)m.level << 56); k.a((uint64_t)m.status | (uint64_t)m.statusFnt << 16 | (uint64_t)m.nature << 24 | (uint64_t)(uint8_t)m.gender << 32 | (uint64_t)m.hpType << 40 | (uint64_t)m.nmoves << 48);
  k.a((m.statusState.hasStage ? (uint64_t)(uint16_t)m.statusState.stage : 0xFFFF) | (uint64_t)m.types[0] << 16 | (uint64_t)m.types[1] << 24 | (uint64_t)m.ntypes << 32 | (uint64_t)(m.abilityState.hasCounter && m.abilityState.counter) << 40 | (uint64_t)(uint8_t)m.position << 48 | (uint64_t)(uint8_t)m.rnbProtUses << 56); k.a(bo + IVH[ref]);
  for (int i = 0; i < m.nmoves; i++) k.a(m.moves[i].id | (uint64_t)m.moves[i].disabled << 16 | (uint64_t)(m.moves[i].pp > 0) << 17 | (uint64_t)m.moves[i].used << 18); if (!act) return;
  k.a((uint64_t)(m.activeTurns <= 1) | (uint64_t)m.ateBerry << 1 | (uint64_t)m.rnbLMF << 2 | (uint64_t)(uint8_t)m.trapped << 8 | (uint64_t)(uint8_t)m.maybeTrapped << 16 | (uint64_t)m.lastMove << 24 | (uint64_t)m.lastItem << 40 | (uint64_t)(m.moveThisTurn != M_NONE) << 56 | (uint64_t)m.fainted << 57);
  uint64_t vs = 0; for (int i = 0; i < m.nvol; i++) { const EffState& e = m.vol[i]; vs += mixh((uint64_t)e.id | (uint64_t)e.move << 16 | (uint64_t)(uint16_t)e.layers << 32 | (uint64_t)(e.id == (VMOVE | M_PERISHSONG) ? (uint8_t)e.duration : 0) << 48); } k.a(vs); (void)foeSide;
}
uint64_t keyOf(const Battle& b, int kind, int foe) {
  H k; k.a((uint64_t)kind | (uint64_t)(uint8_t)(foe + 1) << 8 | (uint64_t)b.weather << 16 | (uint64_t)b.nAct << 32 | (uint64_t)b.mflTurns << 40 | (uint64_t)(uint8_t)b.mflCur << 48 | (uint64_t)(uint8_t)b.mflPrevAny << 56); k.a(popFieldHash(7, b, true));   // (the AI counts Trick Room's turns) k.a((uint64_t)b.midTurn | (uint64_t)(b.nq > 0) << 1);
  for (int s = 0; s < 2; s++) { const Side& sd = b.side[s]; uint64_t c = 0, alive = 0; for (int i = 0; i < sd.ncond; i++) c += mixh((uint64_t)sd.cond[i].id | (uint64_t)(uint16_t)sd.cond[i].layers << 32); for (int i = 0; i < sd.n; i++) alive |= (uint64_t)(sd.team[i].hp > 0) << i;
    k.a(c); k.a(alive | (uint64_t)(uint8_t)(sd.active[0] + 1) << 8 | (uint64_t)(uint8_t)(sd.active[1] + 1) << 16 | (uint64_t)(uint16_t)sd.retalTimer << 24 | (uint64_t)(sd.faintedThisTurn >= 0) << 40 | (uint64_t)(sd.faintedLastTurn >= 0) << 41);
    for (int i = 0; i < b.nAct; i++) { const int r = b.activeRef(s, i); if (r >= 0) hashMon(k, b, r, true, !s); }
    if (s) for (int i = 0; i < sd.n; i++) if (sd.team[i].hp > 0 && !sd.team[i].isActive) hashMon(k, b, 6 + i, false, false); }
  if (foe >= 0) hashMon(k, b, foe, true, true);
  for (int i = 0; i < b.nAct; i++) { const Side::Req& r = b.side[1].req[i]; k.a((uint64_t)r.locked | (uint64_t)r.trapped << 1 | (uint64_t)r.canMega << 2 | (uint64_t)r.force << 3 | (uint64_t)r.nMoves << 8 | (uint64_t)r.lockedMove << 16 | (uint64_t)((uint8_t)r.slot[0] | (uint32_t)(uint8_t)r.slot[1] << 8 | (uint32_t)(uint8_t)r.slot[2] << 16 | (uint32_t)(uint8_t)r.slot[3] << 24) << 32); }
  return k.h;
}
const Ans* findIn(const Shelf& s, const int16_t* hp, int n) { for (const Ans& a : s.v) { bool ok = true; for (int i = 0; i < n && ok; i++) ok = hp[i] >= a.lo[i] && hp[i] <= a.hi[i]; if (ok) return &a; } return nullptr; }
void addTo(Ans& a, int what, double p) { if (p > 0 && a.ncut < 10) { a.cut[a.ncut] = (float)((a.ncut ? a.cut[a.ncut - 1] : 0) + p); a.what[a.ncut++] = (int8_t)what; } }
int posOf(const Side& s, int team) { for (int i = 0; i < s.n; i++) if (s.pokemon[i] == team) return i + 1; return 0; }
const char* fresh(Battle& b, bool send, int foe, Ans& a, int n, bool box) {   // the AI itself; box: with the HP box of its answer
  const char* why = nullptr; ai::HPTrack T; for (int i = 0; i < ai::HP_SOURCES; i++) { T.lo[i] = INT_MIN; T.hi[i] = INT_MAX; } a = Ans(); a.n = (uint8_t)n;
  if (send) { ai::SendDecision d; if (!ai::aiSendDecision(b, X, foe, d, &why, box ? &T : nullptr)) return why ? why : "the AI's send-in"; for (int i = 0; i < 6; i++) addTo(a, 10 + i, d.to[i]); if (!a.ncut) return "no send-in"; }
  else { ai::MoveDecision d; if (!ai::aiMoveDecision(b, X, d, &why, box ? &T : nullptr, false)) return why ? why : "the AI's move"; a.nMoves = (uint8_t)d.nMoves; a.mega = d.mega; for (int i = 0; i < d.nMoves; i++) addTo(a, i, d.move[i]); for (int i = 0; i < 6; i++) addTo(a, 10 + i, d.sw[i]); if (!a.ncut) return "no move"; }
  for (int i = 0; i < n; i++) { a.lo[i] = (int16_t)std::max(-1, std::min(32000, T.lo[i])); a.hi[i] = (int16_t)std::max(-1, std::min(32000, T.hi[i])); } return nullptr;
}
bool sameAns(const Ans& a, const Ans& b) { if (a.ncut != b.ncut || a.nMoves != b.nMoves || a.mega != b.mega) return false; for (int i = 0; i < a.ncut; i++) if (a.what[i] != b.what[i] || std::fabs(a.cut[i] - b.cut[i]) > 1e-6) return false; return true; }
}  // namespace
void popIvs(const int8_t* v) { memcpy(X.ivs, v, 72); for (int i = 0; i < 12; i++) { IVH[i] = 0; for (int k = 0; k < 6; k++) IVH[i] = IVH[i] * 37 + (uint64_t)v[6 * i + k]; IVH[i] = mixh(IVH[i]); } }
const char* popAiChoose(Battle& b, AiMem&, const char* ours, double u, char* out, int cap, RunHooks&) {
  static const bool UNI = getenv("RNB_PROVE_UNIFORM_AI") && !strcmp(getenv("RNB_PROVE_UNIFORM_AI"), "1");   // tests: every choice equally likely (prove.js UNIAI)
  if (UNI) { const Side& s = b.side[1]; int o[12], n = 0; if (b.dbl()) return "doubles";
    if (s.reqForceSwitch) { for (int i = 0; i < s.n; i++) { const Mon& m = s.team[s.pokemon[i]]; if (m.hp > 0 && !m.isActive) o[n++] = i + 1; } if (!n) return "no send-in"; snprintf(out, cap, "switch %d", o[(int)(u * n)]); return nullptr; }
    const Side::Req& r = s.req[0]; const Mon& m = b.M(b.activeRef(1)); if (r.locked) { snprintf(out, cap, "move 1"); return nullptr; }
    for (int i = 0; i < r.nMoves; i++) if (r.slot[i] < 0 || (!m.moves[r.slot[i]].disabled && m.moves[r.slot[i]].pp > 0)) o[n++] = i + 1; if (!n) return "no move"; snprintf(out, cap, "move %d", o[(int)(u * n)]); return nullptr; }
  const Side& s = b.side[1]; if (b.dbl()) return "the doubles AI"; const bool send = s.reqForceSwitch; int foe = -1; if (send && ours && !strncmp(ours, "switch ", 7)) foe = b.side[0].pokemon[atoi(ours + 7) - 1];
  int16_t hp[8]; int n = 0; if (!send) { ai::aiBeforeDecision(b); hp[n++] = b.M(b.activeRef(1)).hp; hp[n++] = b.M(b.activeRef(0)).hp; } for (int i = 0; i < s.n; i++) if (s.team[i].hp > 0 && !s.team[i].isActive) hp[n++] = s.team[i].hp;
  if (send) { const int r = foe >= 0 ? foe : b.activeRef(0); hp[n++] = r >= 0 ? b.M(r).hp : 0; }
  const uint64_t key = keyOf(b, send, foe); if (LOCGEN != GEN.load(std::memory_order_relaxed)) { LOC.clear(); LOCGEN = GEN; } Shelf& L = LOC[key]; const Ans* a = findIn(L, hp, n); static const bool VERIFY = getenv("RNB_PROVE_AIVERIFY") != nullptr;
  if (!a) { Shard& g = SH[key >> 58]; { std::lock_guard<std::mutex> l(g.mu); auto it = g.m.find(key); if (it != g.m.end()) if (const Ans* q = findIn(it->second, hp, n)) { L.v.push_back(*q); a = &L.v.back(); } }
    if (!a) { Ans z; const char* w = fresh(b, send, foe, z, n, true); if (w) return w; for (int i = 0; i < n; i++) if (hp[i] < z.lo[i] || hp[i] > z.hi[i]) z.lo[i] = z.hi[i] = hp[i]; { std::lock_guard<std::mutex> l(g.mu); g.m[key].v.push_back(z); } L.v.push_back(z); a = &L.v.back(); } }
  if (VERIFY) { Ans z; const char* w = fresh(b, send, foe, z, n, false); if (w) return w; if (!sameAns(z, *a)) return "AI memo: another answer"; }
  const double x = u * a->cut[a->ncut - 1]; int k = 0; while (k < a->ncut - 1 && x >= a->cut[k]) k++; const int wh = a->what[k];
  if (wh < 10) snprintf(out, cap, "move %d%s", wh + 1, a->mega ? " mega" : ""); else snprintf(out, cap, "switch %d", posOf(s, wh - 10)); return nullptr;
}
int popAiForget() { int n = 0; for (Shard& g : SH) { std::lock_guard<std::mutex> l(g.mu); for (auto& e : g.m) n += (int)e.second.v.size(); } if (n > 2000000) { for (Shard& g : SH) { std::lock_guard<std::mutex> l(g.mu); g.m.clear(); } GEN++; } return n; }
}
