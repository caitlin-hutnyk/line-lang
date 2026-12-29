#include <deque>
#include <array>
// The native fight player: tool/checker/pop.js's population of weighted fights, played one decision step at a time on threads
// (docs/design/fast_engine.md, "The fight player"). A step = restore the fight, our choice, the AI's choices (its real odds), every die at its
// real odds, until we are asked again or the fight ends. The plan's logic stays in JS: it runs once per distinct situation (popSit) and per
// distinct course of events (popEvents), never per fight.
//   popBegin(regId, flags, ivs: Int8Array 72) a fresh population of one fight, the registered start state; flags: 1 exact PP in the situation, 2 the fights set aside stay
//   popKeep(runs) / popFrom(ids)              (--try) fights of this generation set aside; a generation made of them
//   popStep(runs: Int32Array [state, choice, k, n] x R, choices: string[], seed, out: {hp: Int16Array R x 12, sit, ev: Int32Array R, end: Uint8Array R}, threads)
//                                             run r continues state `state` with choices[choice]; k of n in its group (the first dice are
//                                             spread evenly over a group); -> [situations known, event courses known, '' | why a run could not be played]
//                                             end: 0 goes on, 1 won, 2 lost, 3 not playable here. The R results are the next generation
//   popSit(id)                                the situation's representative becomes the checker's current state (ckView reads it)
//   popEvents(id) -> Int32Array               a course of events as LOGX / LOG records (O_LOGX or O_LOG and their fields)
//   popState(i)                               fight i of the current generation becomes the checker's current state
//   popReplay(steps: Int32Array [run, k, n] x S, choices: string[], seeds: BigUint64Array (popSteps), [reg, hp, pp: a gauntlet's start]) -> records of every step (Int32Array[]), then the situation before each step (Int32Array)
//   popStart(reg: Int32Array n, hp: Int16Array n x 6, pp: Int8Array n x 24, sit: Int32Array n, outhp: Int16Array n x 12)
//                                             (a gauntlet) the generation = registered start states with that HP and PP; their situations
#include <node_api.h>
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <functional>
#include <map>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>
#include "core.h"
#include "hooks.h"
#include "pop.h"

using namespace rnb;
namespace {
napi_value fail(napi_env env, const std::string& m) { napi_throw_error(env, nullptr, m.c_str()); return nullptr; }
template <class T> bool typed(napi_env env, napi_value v, T** data, size_t* len) {
  napi_typedarray_type tt; napi_value ab; size_t off; void* d = nullptr; bool is = false; napi_is_typedarray(env, v, &is); if (!is) return false;
  if (napi_get_typedarray_info(env, v, &tt, len, &d, &ab, &off) != napi_ok) return false; *data = (T*)d; return true;
}
std::string argStr(napi_env env, napi_value v) { size_t n = 0; napi_get_value_string_utf8(env, v, nullptr, 0, &n); std::string s(n, '\0'); napi_get_value_string_utf8(env, v, &s[0], n + 1, &n); return s; }
napi_value prop(napi_env env, napi_value o, const char* k) { napi_value v; napi_get_named_property(env, o, k, &v); return v; }
bool strings(napi_env env, napi_value a, std::vector<std::string>& out) { uint32_t n = 0; if (napi_get_array_length(env, a, &n) != napi_ok) return false; out.resize(n); for (uint32_t i = 0; i < n; i++) { napi_value v; napi_get_element(env, a, i, &v); out[i] = argStr(env, v); } return true; }

inline uint64_t mix(uint64_t x) { x += 0x9E3779B97F4A7C15ull; x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull; x = (x ^ (x >> 27)) * 0x94D049BB133111EBull; return x ^ (x >> 31); }
inline uint64_t hcomb(uint64_t h, uint64_t v) { return mix((h * 0xD6E8FEB86659FD93ull) ^ (v + 0x632BE59BD9B4E019ull)); }   // (h may be a small number: times an odd constant, or h ^ v pairs meet)

// ---------------- a fight at rest: its difference to the start state, in 8-byte words (a Battle is ~15 KB, a fight changes ~1 KB of it)
struct alignas(16) Full { Battle b; AiMem mem; };
static_assert(std::is_trivially_copyable<Full>::value, "copied as bytes");
constexpr size_t FW = sizeof(Full) / 8;   // (alignas: a whole number of words)
inline const uint64_t* words(const Full& f) { return (const uint64_t*)&f; }
struct Slab {   // one thread's packed fights of a generation
  std::vector<std::unique_ptr<uint64_t[]>> blocks; size_t used = 0, cap = 0;
  uint64_t* take(size_t n) { if (used + n > cap) { cap = std::max<size_t>(1 << 17, n); blocks.emplace_back(new uint64_t[cap]); used = 0; } uint64_t* p = blocks.back().get() + used; used += n; return p; }
};
struct Gen { std::vector<const uint64_t*> at; std::vector<Slab> slabs; };
// what of a Battle at rest nothing reads: the unused ends of its lists, the event frames and the last roll's table. A packed fight leaves them out
// (unpacked it has the start's there): most of a Battle's bytes, and the only ones that change every step for nothing
struct Hole { size_t a, z; };   // [a, z) in words
int holesOf(const Battle& b, Hole* H) {
  const char* o = (const char*)&b; int n = 0; auto add = [&](const void* from, const void* to) { const size_t a = ((const char*)from - o + 7) / 8, z = ((const char*)to - o) / 8; if (z > a) H[n++] = {a, z}; };
  for (int s = 0; s < 2; s++) { const Side& sd = b.side[s]; for (int i = 0; i < 6; i++) { const Mon& m = sd.team[i]; add(&m.vol[m.nvol], &m.vol[MAXV]); } add(&sd.cond[sd.ncond], &sd.cond[MAXSC]); }
  add(&b.queue[b.nq], &b.queue[MAXQ]); add(&b.pseudo[b.npseudo], &b.pseudo[MAXPW]); add(&b.slotc[b.nslotc], &b.slotc[MAXSL]); if (!b.eventDepth) add(&b.frames[0], &b.frames[16]); if (!b.dfr.on) add(&b.dfr.tg, &b.dfr + 1);
  for (int i = 1; i < n; i++) for (int k = i; k > 0 && H[k].a < H[k - 1].a; k--) std::swap(H[k], H[k - 1]); return n;
}
const uint64_t* pack(Slab& s, const uint64_t* __restrict base, const Full& f) {   // [bitmap words, changed words]
  constexpr size_t BM = (FW + 63) / 64; uint64_t bm[BM] = {}, ch[FW]; size_t n = 0; const uint64_t* __restrict w = words(f); Hole H[24]; const int nh = holesOf(f.b, H);
  auto one = [&](size_t i) { if (w[i] != base[i]) { ch[n++] = w[i]; bm[i >> 6] |= 1ull << (i & 63); } };
  size_t i = 0; for (int k = 0; k <= nh; k++) { const size_t z = k < nh ? H[k].a : FW; for (; i < z && (i & 7); i++) one(i);
    for (; i + 8 <= z; i += 8) { uint64_t d = 0; for (int q = 0; q < 8; q++) d |= w[i + q] ^ base[i + q]; if (!d) continue;
      uint64_t m = 0; for (int q = 0; q < 8; q++) { const bool x = w[i + q] != base[i + q]; ch[n] = w[i + q]; n += x; m |= (uint64_t)x << q; } bm[i >> 6] |= m << (i & 63); }
    for (; i < z; i++) one(i); if (k < nh) i = std::max(i, H[k].z); }
  uint64_t* p = s.take(BM + n); std::memcpy(p, bm, sizeof bm); std::memcpy(p + BM, ch, n * 8); return p;
}
void unpack(const uint64_t* base, const uint64_t* p, Full& f) {
  constexpr size_t BM = (FW + 63) / 64; std::memcpy((void*)&f, base, sizeof f); uint64_t* w = (uint64_t*)&f; const uint64_t* q = p + BM;
  for (size_t k = 0; k < BM; k++) for (uint64_t m = p[k]; m; m &= m - 1) w[k * 64 + __builtin_ctzll(m)] = *q++;
}

// ---------------- the population (one per process: the checker's server plays one plan at a time)
struct SitE { const uint64_t* st; }; struct EvE { std::vector<int32_t> rec; };
struct Pop {
  std::vector<const uint64_t*> kept; Slab keptSlab; bool on = false; int era = 0, tagNpc = 0; bool byScore = false; int flags = 0, n1 = 6; std::vector<uint64_t> base; Gen gen; Slab sitSlab;
  std::unordered_map<uint64_t, int> sitIx, evIx; std::vector<SitE> sits; std::vector<EvE> evs; std::mutex mu;
};
// one of each per fight of a gauntlet (popCtx): P the population and its situations, Q the plan's side and the sums, SEE what the plan asks
std::deque<Pop> PALL(1); Pop* PCUR = &PALL[0];
#define P (*PCUR)

// ---------------- dice at their real odds
struct Rng { uint64_t s; double u() { s += 0x9E3779B97F4A7C15ull; uint64_t x = s; x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull; x = (x ^ (x >> 27)) * 0x94D049BB133111EBull; x ^= x >> 31; return (double)(x >> 11) * 0x1.0p-53; } };
struct Ctx {
  RunHooks hk; std::vector<int32_t> out; Rng rng; uint64_t gseed = 0; int k = 0, n = 1, nd = 0; const char* bad = nullptr;
  // the j-th draw of a fight: for the first draws, run k of its group's n gets its own n-th of [0, 1) (a random order per draw), so a group's
  // first dice come out in their exact shares (Latin hypercube: each draw is still uniform, and independent of the others)
  double u() {
    const double x = rng.u(); const int j = nd++;
    static const double AL[12] = {0.41421356237309515, 0.7320508075688772, 0.2360679774997898, 0.6457513110645907, 0.3166247903553998, 0.605551275463989, 0.12310562561766059, 0.35889894354067355, 0.795831523312719, 0.385164807134504, 0.5677643628300215, 0.08276253029821934};   // fractional parts of the square roots of the primes
    if (j >= 12 || n < 2) return x; double v = (double)(mix(gseed + (uint64_t)j * 0xD1342543DE82EF95ull) >> 11) * 0x1.0p-53 + (double)k * AL[j]; v -= std::floor(v); return v < 1 ? v : 0x1.fffffffffffffp-1;
  }
};
int popDie(RunHooks* h, Battle&, int kind, int n, int a, int bb) {
  Ctx* c = (Ctx*)h->user; int v = 0; const double u = c->u();
  auto two = [&](double p) { return u < p ? 0 : 1; };
  if (kind == DK_ROLL && a == -3) {   // a multi-hit total (moves.cpp deferHit): counts at the O_DIEW record
    const int32_t* q = h->out + bb; const int n2 = q[0], k = q[1]; double den = 1; for (int i = 0; i < k; i++) den *= 16; double x = u * den; v = n2 - 1; for (int i = 0; i < n2; i++) { x -= q[2 + i]; if (x < 0) { v = i; break; } }
  } else if (kind == DK_ROLL) v = (int)(u * n);
  else if (kind == DK_SEC) { if (a < 0) v = u < 0.11 ? 0 : u < 0.21 ? 1 : u < 0.30 ? 2 : 3; else { double p = a / 100.0; if (bb > 0) { double q = 1; for (int i = 0; i < bb; i++) q *= 1 - p; p = 1 - q; } v = two(p); } }
  else if (kind == DK_CHANCE) v = two((a < 0 ? -(double)a : (double)a) / bb);
  else if (a == -2) v = u < 0.35 ? 0 : u < 0.70 ? 1 : u < 0.85 ? 2 : 3;
  else v = (int)(u * n);
  if (v >= n) v = n - 1; h->lastKind = kind; h->lastT = v; h->lastV = v; h->pos++; return v;
}

// ---------------- three keys of a fight at our request. SM_ASK: what the plan's conditions can tell apart (popSee: whose status and marks, which stat
// stages they ask about) and what our choice can be; SM_GROUP: every status, item, stage and mark, with no HP (native only: the kinds of
// situation fights are drawn from evenly); SM_FULL: both, unmasked, and the turns the field effects have left (what the report says of an open spot)
enum { SM_ASK, SM_GROUP, SM_FULL };
struct PPAsk { int side, move, exact; std::vector<int> at; }; struct See { uint32_t st = ~0u, mk = ~0u, bo = ~0u; std::vector<PPAsk> pp; uint64_t sig = 0; }; std::deque<See> SEEALL(1); See* SEECUR = &SEEALL[0];
#define SEE (*SEECUR)
   // pp: a move whose PP a condition asks about (at: where its answer changes)
inline uint64_t ppAsked(int side, const MoveSlot& m) { uint64_t r = 0; for (const PPAsk& a : SEE.pp) if (a.side == side && a.move == m.id) { if (a.exact) return 1000 + (uint64_t)m.pp; for (int t : a.at) r += m.pp >= t; } return r; }
   // st, mk: bit per mon (side * 6 + index), bit 12 our active mons, bit 13 the foe's; bo: bit per stat
uint64_t effH(uint64_t h, const EffState& e, bool fine) { h = hcomb(h, e.id); if (fine) h = hcomb(h, (uint16_t)e.duration); return hcomb(h, (uint16_t)e.layers); }
inline bool volSeen(Vid v, int flags) { return v == C_CONFUSION || v == C_TRUANT || v == (VMOVE | M_ENCORE) || v == (VMOVE | M_SUBSTITUTE) || v == (VMOVE | M_DESTINYBOND) || ((flags & 4) && v == C_STALL); }   // (what else a volatile does to us shows in the request)
uint64_t sitHash(const Battle& b, int flags, int mode) {   // flags: 1 exact PP, 4 a case asks for a ready Protect (its streak)
  const bool fine = mode == SM_FULL, ask = mode == SM_ASK; uint64_t h = (uint64_t)mode + 1; h = hcomb(h, ask ? SEE.sig : (uint64_t)flags); h = hcomb(h, b.requestState | b.ended << 4 | b.nAct << 8); h = hcomb(h, b.weather | (fine ? (uint64_t)(uint16_t)b.weatherState.duration << 32 : 0));
  h = popFieldHash(h, b, fine);
  for (int s = 0; s < 2; s++) { const Side& sd = b.side[s];
    for (int k = 0; k < b.nAct; k++) h = hcomb(h, (uint8_t)sd.active[k]);
    { uint64_t c = 0; for (int i = 0; i < sd.ncond; i++) c += effH(7, sd.cond[i], fine); h = hcomb(h, c); }   // (their order does not matter)
    h = hcomb(h, sd.reqForceSwitch | sd.reqWait << 1 | sd.reqMove << 2);
    for (int i = 0; i < sd.n; i++) { const Mon& m = sd.team[i]; const int bit = s * 6 + i; const bool act = m.isActive; auto seen = [&](uint32_t mask) { return !ask || (mask >> bit & 1) || (act && (mask >> (12 + s) & 1)); };
      const bool st = seen(SEE.st), mk = seen(SEE.mk); uint64_t q = (m.hp <= 0) << 9 | m.isActive << 11 | m.transformed << 12 | (uint64_t)m.species << 16 | (uint64_t)m.ability << 32; if (st) q |= m.status | m.statusFnt << 8; if (mk) q |= (m.item == I_NONE) << 10; h = hcomb(h, q);
      if (s && ask && !SEE.pp.empty()) for (int k = 0; k < m.nmoves; k++) h = hcomb(h, ppAsked(1, m.moves[k]));
      if (s && fine && (flags & 1)) for (int k = 0; k < m.nmoves; k++) h = hcomb(h, (uint8_t)m.moves[k].pp);
      if (!act) continue;
      uint64_t bo = 0; for (int k = 0; k < 7; k++) bo = bo * 16 + (ask && !(SEE.bo >> k & 1) ? 0 : (uint64_t)(m.boosts[k] + 6)); h = hcomb(h, bo);
      uint64_t vs = 0; for (int k = 0; k < m.nvol; k++) if (volSeen(m.vol[k].id, flags) && (mk || m.vol[k].id == C_STALL)) vs += mix(m.vol[k].id + 1); h = hcomb(h, vs);
      if (!s && mode != SM_GROUP) { h = hcomb(h, m.activeMoveActions == 0 && m.activeTurns <= 1); for (int k = 0; k < m.nmoves; k++) h = hcomb(h, m.moves[k].id | (uint64_t)m.moves[k].disabled << 16 | (uint64_t)(fine && (flags & 1) ? (uint8_t)m.moves[k].pp : m.moves[k].pp > 0) << 24 | (ask && !SEE.pp.empty() ? ppAsked(0, m.moves[k]) << 32 : 0)); }
    }
    if (!s && mode != SM_GROUP) for (int k = 0; k < b.nAct; k++) { const Side::Req& r = sd.req[k]; h = hcomb(h, r.locked | r.trapped << 1 | r.force << 2 | r.canMega << 3 | (uint64_t)r.nMoves << 4 | (uint64_t)r.lockedMove << 8 | (uint64_t)((uint8_t)r.slot[0] | (uint32_t)(uint8_t)r.slot[1] << 8 | (uint32_t)(uint8_t)r.slot[2] << 16) << 32); h = hcomb(h, (uint8_t)r.slot[3]); const int a = b.activeRef(s, k); h = hcomb(h, a >= 0 ? (uint8_t)b.M(a).maybeTrapped | (uint32_t)(uint8_t)b.M(a).trapped << 8 : 0); }
  }
  return h;
}
// the course of a step: the records JS reads for the step's events, the cause of a faint, the turn as text without numbers (HP only as fainted or not)
uint64_t evHash(const RunHooks& h, std::vector<int32_t>& rec) {
  rec.clear(); uint64_t x = 3; const int32_t* o = h.out; int i = 0;
  auto put = [&](const int32_t* a, int n) { for (int k = 0; k < n; k++) { rec.push_back(a[k]); x = hcomb(x, (uint32_t)a[k]); } };
  while (i < h.len) { const int tag = o[i];
    if (tag == O_LOG) { if (o[i + 1] != LG_TURN) put(o + i, 4); i += 4; }
    else if (tag == O_LOGX) { const int k = o[i + 1]; int32_t r[2 + LX_N]; std::memcpy(r, o + i, sizeof r); bool keep = false;
      if (k == LX_MOVE || k == LX_CANT || k == LX_MISS || k == LX_ENDITEM || k == LX_ACTIVATE || k == LX_ATTR) keep = true;
      else if (k == LX_SWITCH) { r[4] = r[5] = 1; keep = true; }   // (its HP: full, not read)
      else if (k == LX_DAMAGE) { keep = o[i + 3] <= 0; }
      if (keep) put(r, 2 + LX_N); i += 2 + LX_N; }
    else if (tag == O_DIEW) i += 3 + 2 * o[i + 1]; else if (tag == O_DMG || tag == O_HEAL) i += 4; else if (tag == O_STOP) i += 2; else if (tag == O_ACT || tag == O_FRD) i += 3;
    else if (tag == O_ROLL) i += 10 + std::max(0, o[i + 9]); else break; }
  return x;
}

// ---------------- a trust block's end (tool/checker/trust.js apply; pop.js trustOf resolved the names): "trust <risk>;<mon that dies>;<foes that
// faint, ->;{m<mon>:h<hp,..>:s<status>:b<stat><v>:i:p<slot>=<n>}..;{c<o|f><cond> | t | w | p<cond>}.."
void trustEnd(Battle& b, const char* q, Ctx& c) {
  auto num = [&]() { char* e; const long v = strtol(q, &e, 10); q = e; return (int)v; }; q += 6; char* e0; const double risk = strtod(q, &e0); q = e0 + 1; const int die = num(); q++;
  auto settle = [&]() { b.midTurn = true; checkFainted(b); for (int s = 0; s < 2; s++) if (!canSwitch(b, s)) for (int k = 0; k < b.nAct; k++) { const int r = b.activeRef(s, k); if (r >= 0) b.M(r).switchFlag = 0; }
    bool any = false; for (int s = 0; s < 2; s++) for (int k = 0; k < b.nAct; k++) { const int r = b.activeRef(s, k); any |= r >= 0 && b.M(r).switchFlag; }
    if (any) { makeRequest(b, RQ_SWITCH); return; } endTurn(b); b.midTurn = false; b.nq = 0; };
  if (risk > 0 && c.u() < risk) { pokemonFaint(b, die, -1, EffRef()); faintMessages(b, false, false, false); if (!b.ended) { b.ended = true; b.winner = 1; b.requestState = RQ_NONE; } return; }
  std::vector<int> gone; while (*q >= '0' && *q <= '9') { gone.push_back(num()); if (*q == ',') q++; } q++;
  while (*q == 'm') { q++; const int r = num(); Mon& m = b.M(r); while (*q == ':') { q++; const char k = *q++;
      if (k == 'h') { int v[8], n = 0; for (;;) { v[n++] = num(); if (*q != ',' || n == 8) break; q++; } m.hp = (int16_t)v[n > 1 ? std::min(n - 1, (int)(c.u() * n)) : 0]; }
      else if (k == 's') { const int st = num(); if (!st) cureStatus(b, r, true); else setStatus(b, r, (CondId)st, -1, EffRef(), true, false, false); }
      else if (k == 'b') { const int st = num(); q++; m.boosts[st] = (int8_t)num(); }
      else if (k == 'i') { if (m.item) { EffState old = m.itemState; const ItemId it = m.item; m.item = I_NONE; m.itemState = EffState(); singleEvent(b, E_End, {EK_ITEM, it}, &old, r, -1, EffRef(), Relay::undef()); } }
      else if (k == 'p') { const int sl = num(); q++; m.moves[sl].pp = (int8_t)num(); } } }
  q++;
  while (*q) { const char k = *q++; if (k == 'c') { const int s = num(); q++; removeSideCondition(b, s, (Vid)num()); } else if (k == 't') clearTerrain(b); else if (k == 'w') clearWeather(b); else if (k == 'p') { c.bad = "a trust block that ends a room"; return; } }
  for (int r : gone) pokemonFaint(b, r, -1, EffRef()); faintMessages(b); if (b.ended) return; settle();
}

int sitNo(uint64_t sh, const Full& f) { auto x = P.sitIx.find(sh); if (x != P.sitIx.end()) return x->second; const int id = (int)P.sits.size(); P.sits.push_back({pack(P.sitSlab, P.base.data(), f)}); P.sitIx.emplace(sh, id); return id; }
// ---------------- one step of one fight (tool/checker/snap.js drive / drive2 between two of our decisions)
// our choice string: JS says "switch @<team index>" (the party's order differs between fights of one situation)
const char* ourChoice(const Battle& b, const std::string& c, char* buf, size_t cap) { if (c.find('@') == std::string::npos) return c.c_str(); size_t o = 0; for (size_t i = 0; i < c.size() && o + 4 < cap; i++) { if (c[i] != '@') { buf[o++] = c[i]; continue; } const int t = c[++i] - '0'; int pos = 0; for (int k = 0; k < b.side[0].n; k++) if (b.side[0].pokemon[k] == t) pos = k + 1; o += snprintf(buf + o, cap - o, "%d", pos); } buf[o] = 0; return buf; }
int step(Full& f, const std::string& choice0, Ctx& c) {   // 0 goes on, 1 won, 2 lost, 3 not playable
  Battle& b = f.b; char cbuf[96], full[96]; const char* choice = ourChoice(b, choice0, cbuf, sizeof cbuf); RunHooks& h = c.hk; h.len = 0; h.overflow = false; h.pos = 0; h.forcing = -1; h.lastKind = -1; b.rnbHooks = false; b.tape = nullptr; b.hooks = &h; b.trace = nullptr; b.effectState = nullptr; b.eventDepth = 0;
  bool acted = false; int r = 3; auto req = [&](int s) { return b.requestState != RQ_NONE && !b.side[s].reqWait && (b.side[s].reqMove || b.side[s].reqForceSwitch); }; Dice draw{[](void* x) { return ((Ctx*)x)->u(); }, &c};
  const Side& us = b.side[0]; const bool tag = us.split;   // a tag battle: our second slot is the partner's, and it is lost when our own mons are all down
  auto asks = [&]() { if (!tag) return true; const int q = b.activeRef(0, 0); if (!us.reqForceSwitch) return q >= 0 && b.M(q).hp > 0 && !b.M(q).fainted; if (!us.req[0].force) return false; for (int i = 0; i < us.n; i++) if (us.team[i].slotOwn == 0 && us.team[i].hp > 0 && !us.team[i].isActive) return true; return false; };
  for (int guard = 0; guard < 400; guard++) {
    if (b.errors || b.unsupported) { c.bad = b.unsupported ? b.unsupported : "engine error"; break; }
    if (tag && !popOursLeft(b)) { r = 2; break; } if (b.ended) { r = b.winner == 0 ? 1 : 2; break; }
    const bool r1 = req(0), r2 = req(1), us1 = r1 && asks(); if (us1 && acted) { r = 0; break; } if (!r1 && !r2) { c.bad = "no request"; break; }
    if (us1 && !strncmp(choice, "trust ", 6)) { acted = true; trustEnd(b, choice, c); if (c.bad) break; continue; }
    const char* mine = choice; if (b.dbl()) popNote(b, f.mem);
    if (tag && r1) { char par[48]; const char* o = us1 ? choice : "pass"; const char* w = popAiPartner(b, !strncmp(o, "switch ", 7) ? us.pokemon[atoi(o + 7) - 1] : -1, P.byScore, draw, par, sizeof par); if (w) { c.bad = w; break; } snprintf(full, sizeof full, "%s, %s", o, par); mine = full; }
    char ai[96]; if (r2) { const char* w = popAiChoose(b, f.mem, r1 ? mine : nullptr, draw, ai, sizeof ai); if (w) { c.bad = w; break; } }
    if (b.errors || b.unsupported) continue; static thread_local char why[200];
    if (r2 && !b.choose(1, ai)) { if (!b.unsupported) snprintf(why, sizeof why, "the AI's choice was refused: %s (turn %d, force %d)", ai, b.turn, b.side[1].reqForceSwitch); c.bad = b.unsupported ? b.unsupported : why; break; }
    if (r1) { acted |= us1; if (!b.choose(0, mine)) { if (!b.unsupported) { const int me = b.activeRef(0, 0); snprintf(why, sizeof why, "our choice was refused: %s (team %d, species %d, hp %d, %d moves, force %d, trapped %d)", mine, me, me >= 0 ? b.M(me).species : -1, me >= 0 ? b.M(me).hp : 0, us.req[0].nMoves, us.reqForceSwitch, us.req[0].trapped); } c.bad = b.unsupported ? b.unsupported : why; break; } }
  }
  if (h.overflow) { c.bad = "output overflow"; r = 3; }
  b.hooks = nullptr; b.tape = nullptr; b.effectState = nullptr; return r;
}
void initCtx(Ctx& c, napi_env env) { c.hk = popHooks(env); c.hk.evOn = false; c.hk.model = false; c.hk.fullLog = true; c.hk.n1 = P.n1; c.hk.die = popDie; c.hk.user = &c; c.out.resize(1 << 14); c.hk.out = c.out.data(); c.hk.cap = (int)c.out.size() - 4; }
void seedRun(Ctx& c, uint64_t seed, int run, int k, int n, int group) { c.rng.s = mix(hcomb(seed, (uint64_t)run)); c.gseed = mix(hcomb(seed ^ 0xA5A5A5A5ull, (uint64_t)group)); c.k = k; c.n = n; c.nd = 0; }
uint64_t seedOf(napi_env env, napi_value v) { double d = 0; napi_get_value_double(env, v, &d); return mix((uint64_t)(int64_t)d); }

napi_value PopBegin(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t id = -1, fl = 0; { int8_t* iv; size_t m; if (argc < 3 || !typed(env, a[2], &iv, &m) || m < 72) return fail(env, "popBegin: IVs"); if (const char* w = popAiInit()) return fail(env, std::string("popBegin: ") + w); popIvs(iv); popAiForget(); } napi_get_value_int32(env, a[0], &id); napi_get_value_int32(env, a[1], &fl);
  const Battle* r = popReg(env, id); if (!r) return fail(env, "popBegin: bad state id");
  static Full f; f = Full(); f.b = *r; P.n1 = r->side[0].n; P.flags = fl; if (P.tagNpc) { f.b.side[0].split = true; for (int i = 0; i < 6; i++) f.b.side[0].team[i].slotOwn = (int8_t)(P.tagNpc >> i & 1); } std::vector<uint64_t> w(words(f), words(f) + FW);
  if (w != P.base || !P.on) { P.base = w; P.sitIx.clear(); P.evIx.clear(); P.sits.clear(); P.evs.clear(); P.sitSlab = Slab(); P.era++; }   // another start: the situations' texts belong to it
  P.on = true; P.gen = Gen(); if (!(fl & 2)) { P.kept.clear(); P.keptSlab = Slab(); } P.gen.slabs.resize(1); P.gen.at.assign(1, pack(P.gen.slabs[0], P.base.data(), f));
  napi_value u; napi_create_int32(env, P.era, &u); return u;   // (the numbering of the situations and courses: another one when this changes)
}
// the player's threads, kept between turns (never joined: they sleep when there is nothing to play)
struct Crew { std::mutex mu; std::condition_variable go, done; const std::function<void(int)>* job = nullptr; int gen = 0, want = 0, left = 0, n = 0; };
void crew(int nt, const std::function<void(int)>& job) {
  static Crew& C = *new Crew(); { std::lock_guard<std::mutex> l(C.mu); C.job = &job; C.want = nt - 1; C.left = nt - 1; C.gen++;
    while (C.n < nt - 1) { const int id = ++C.n, g0 = C.gen - 1; std::thread([id, g0] { int g = g0; for (;;) { const std::function<void(int)>* j; { std::unique_lock<std::mutex> l(C.mu); C.go.wait(l, [&] { return C.gen != g; }); g = C.gen; if (id > C.want) continue; j = C.job; } (*j)(id); { std::lock_guard<std::mutex> l(C.mu); if (!--C.left) C.done.notify_one(); } } }).detach(); } }
  C.go.notify_all(); job(0); std::unique_lock<std::mutex> l(C.mu); C.done.wait(l, [&] { return !C.left; });
}
// R runs: run r plays the fight from[r] of this generation on with choices[cho[r]]; k[r] of its group's n[r]. The results are the next generation
void playRuns(napi_env env, int R, const int32_t* from, const int32_t* cho, const int32_t* kk, const int32_t* nn, const std::vector<std::string>& ch, uint64_t seed, int nt, int16_t* hp, int32_t* sit, uint64_t* gh, int32_t* ev, uint8_t* end, std::string& bad) {
  nt = std::max(1, std::min(nt, 16)); if (R < 64) nt = 1;
  Gen next; next.at.assign(R, nullptr); next.slabs.resize(nt); std::atomic<int> at{0}; static std::vector<std::unique_ptr<Ctx>> cx; while ((int)cx.size() < nt) cx.emplace_back(new Ctx()); for (int t = 0; t < nt; t++) initCtx(*cx[t], env);
  auto work = [&](int t) {
    Ctx& c = *cx[t]; Slab& sl = next.slabs[t]; auto f = std::make_unique<Full>(); std::vector<int32_t> rec; std::unordered_map<uint64_t, int> ls, le;   // (ids this thread knows: no lock)
    for (;;) { const int r0 = at.fetch_add(16); if (r0 >= R) break; for (int r = r0; r < std::min(R, r0 + 16); r++) {
      unpack(P.base.data(), P.gen.at[from[r]], *f); seedRun(c, seed, r, kk[r], nn[r], r - kk[r]); c.bad = nullptr;
      const int e = step(*f, ch[cho[r]], c); end[r] = (uint8_t)e; Battle& b = f->b;
      for (int s = 0, k = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++, k++) hp[12 * r + k] = b.side[s].team[i].hp;
      if (e == 3) { std::lock_guard<std::mutex> g(P.mu); if (bad.empty()) { bad = c.bad ? c.bad : "?"; if (bad.compare(0, 10, "our choice") == 0) bad += " #" + std::to_string(r); } sit[r] = ev[r] = -1; next.at[r] = P.gen.at[from[r]]; continue; }
      const uint64_t eh = evHash(c.hk, rec); auto ie = le.find(eh); if (ie != le.end()) ev[r] = ie->second;
      else { std::lock_guard<std::mutex> g(P.mu); auto x = P.evIx.find(eh); int id; if (x != P.evIx.end()) id = x->second; else { id = (int)P.evs.size(); P.evs.push_back({rec}); P.evIx.emplace(eh, id); } le.emplace(eh, id); ev[r] = id; }
      next.at[r] = pack(sl, P.base.data(), *f); if (e) { sit[r] = -1; continue; }
      if (gh) gh[r] = sitHash(b, P.flags, SM_GROUP); const uint64_t sh = sitHash(b, P.flags, gh ? SM_ASK : SM_FULL); auto is = ls.find(sh); if (is != ls.end()) sit[r] = is->second;
      else { std::lock_guard<std::mutex> g(P.mu); const int id = sitNo(sh, *f); ls.emplace(sh, id); sit[r] = id; }
    } }
  };
  if (nt == 1) work(0); else crew(nt, work);
  P.gen = std::move(next);
}
napi_value PopStep(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); if (!P.on) return fail(env, "popStep: no population");
  int32_t* runs; size_t nr; if (!typed(env, a[0], &runs, &nr) || nr % 4) return fail(env, "popStep: runs"); const int R = (int)(nr / 4);
  std::vector<std::string> ch; if (!strings(env, a[1], ch)) return fail(env, "popStep: choices"); const uint64_t seed = seedOf(env, a[2]);
  int16_t* hp; int32_t *sit, *ev; uint8_t* end; size_t n; if (!typed(env, prop(env, a[3], "hp"), &hp, &n) || n < (size_t)R * 12) return fail(env, "popStep: hp"); if (!typed(env, prop(env, a[3], "sit"), &sit, &n) || n < (size_t)R) return fail(env, "popStep: sit");
  if (!typed(env, prop(env, a[3], "ev"), &ev, &n) || n < (size_t)R) return fail(env, "popStep: ev"); if (!typed(env, prop(env, a[3], "end"), &end, &n) || n < (size_t)R) return fail(env, "popStep: end");
  int32_t nt = 1; napi_get_value_int32(env, a[4], &nt); std::vector<int32_t> q[4]; for (int r = 0; r < R; r++) { if (runs[4 * r] < 0 || runs[4 * r] >= (int)P.gen.at.size() || runs[4 * r + 1] < 0 || runs[4 * r + 1] >= (int)ch.size()) return fail(env, "popStep: run out of range"); for (int i = 0; i < 4; i++) q[i].push_back(runs[4 * r + i]); }
  std::string bad; playRuns(env, R, q[0].data(), q[1].data(), q[2].data(), q[3].data(), ch, seed, nt, hp, sit, nullptr, ev, end, bad);
  napi_value res, v; napi_create_array_with_length(env, 3, &res); napi_create_double(env, (double)P.sits.size(), &v); napi_set_element(env, res, 0, v); napi_create_double(env, (double)P.evs.size(), &v); napi_set_element(env, res, 1, v);
  napi_create_string_utf8(env, bad.data(), bad.size(), &v); napi_set_element(env, res, 2, v); return res;
}
napi_value toCur(napi_env env, const uint64_t* st) { auto f = std::make_unique<Full>(); unpack(P.base.data(), st, *f); f->b.hooks = nullptr; popSetCur(env, f->b, P.n1); napi_value u; napi_get_undefined(env, &u); return u; }
napi_value PopSit(napi_env env, napi_callback_info info) { size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t i = -1; napi_get_value_int32(env, a[0], &i); if (i < 0 || i >= (int)P.sits.size()) return fail(env, "popSit: bad id"); return toCur(env, P.sits[i].st); }
napi_value PopState(napi_env env, napi_callback_info info) { size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t i = -1; napi_get_value_int32(env, a[0], &i); if (i < 0 || i >= (int)P.gen.at.size()) return fail(env, "popState: bad index"); return toCur(env, P.gen.at[i]); }
napi_value i32(napi_env env, const std::vector<int32_t>& v) { void* d; napi_value ab, r; napi_create_arraybuffer(env, v.size() * 4, &d, &ab); if (!v.empty()) std::memcpy(d, v.data(), v.size() * 4); napi_create_typedarray(env, napi_int32_array, v.size(), ab, 0, &r); return r; }
napi_value PopEvents(napi_env env, napi_callback_info info) { size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t i = -1; napi_get_value_int32(env, a[0], &i); if (i < 0 || i >= (int)P.evs.size()) return fail(env, "popEvents: bad id"); return i32(env, P.evs[i].rec); }
void setStart(Battle& b, const int16_t* hp, const int8_t* pp);
napi_value PopReplay(napi_env env, napi_callback_info info) {
  size_t argc = 6; napi_value a[6]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t* q; size_t n; if (!P.on || !typed(env, a[0], &q, &n) || n % 3) return fail(env, "popReplay: steps"); const int S = (int)(n / 3);
  std::vector<std::string> ch; uint64_t* sd; if (!strings(env, a[1], ch) || (int)ch.size() != S || !typed(env, a[2], &sd, &n) || (int)n != S) return fail(env, "popReplay: choices / seeds");
  auto f = std::make_unique<Full>(); std::memcpy((void*)f.get(), P.base.data(), sizeof(Full));
  if (argc > 5) { int32_t id = -1; napi_get_value_int32(env, a[3], &id); const Battle* r = popReg(env, id); int16_t* hp; int8_t* pp; size_t m; if (!r || !typed(env, a[4], &hp, &m) || m < 6 || !typed(env, a[5], &pp, &m) || m < 24) return fail(env, "popReplay: start"); *f = Full(); f->b = *r; setStart(f->b, hp, pp); }   // a gauntlet's later fight
  Ctx c; initCtx(c, env); napi_value res; napi_create_array_with_length(env, S + 1, &res); std::vector<int32_t> sits;
  for (int s = 0; s < S; s++) { sits.push_back(sitNo(sitHash(f->b, P.flags, SM_FULL), *f)); seedRun(c, sd[s], q[3 * s], q[3 * s + 1], q[3 * s + 2], q[3 * s] - q[3 * s + 1]); step(*f, ch[s], c); std::vector<int32_t> rec;
    const int32_t* o = c.hk.out; for (int i = 0; i < c.hk.len;) { const int tag = o[i], l = tag == O_LOG ? 4 : tag == O_LOGX ? 2 + LX_N : tag == O_DIEW ? 3 + 2 * o[i + 1] : 0; if (!l) break; if (tag != O_DIEW) rec.insert(rec.end(), o + i, o + i + l); i += l; }
    napi_set_element(env, res, s, i32(env, rec)); }
  f->b.hooks = nullptr; napi_set_element(env, res, S, i32(env, sits)); popSetCur(env, f->b, P.n1); return res;
}
// --try: fights set aside (popKeep: indexes of the current generation -> the first of their ids), and a generation of them (popFrom: ids)
napi_value PopKeep(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t* q; size_t n; if (!P.on || !typed(env, a[0], &q, &n)) return fail(env, "popKeep"); napi_value v; napi_create_int32(env, (int)P.kept.size(), &v); auto f = std::make_unique<Full>();
  for (size_t i = 0; i < n; i++) { if (q[i] < 0 || q[i] >= (int)P.gen.at.size()) return fail(env, "popKeep: bad index"); unpack(P.base.data(), P.gen.at[q[i]], *f); P.kept.push_back(pack(P.keptSlab, P.base.data(), *f)); } return v;
}
napi_value PopFrom(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t* q; size_t n; if (!P.on || !typed(env, a[0], &q, &n)) return fail(env, "popFrom"); Gen g; g.slabs.resize(1);
  for (size_t i = 0; i < n; i++) { if (q[i] < 0 || q[i] >= (int)P.kept.size()) return fail(env, "popFrom: bad id"); g.at.push_back(P.kept[q[i]]); } P.gen = std::move(g); napi_value u; napi_get_undefined(env, &u); return u;
}
// a gauntlet: our side after a won fight, and the next fight's starts (one registered state per lead / items / statuses; HP and PP per fight)
void setStart(Battle& b, const int16_t* hp, const int8_t* pp) { Side& sd = b.side[0]; for (int k = 0; k < sd.n; k++) { Mon& m = sd.team[k]; if (hp[k] >= 0 && m.hp > 0) m.hp = hp[k]; for (int j = 0; j < m.nmoves; j++) if (pp[4 * k + j] >= 0) m.moves[j].pp = pp[4 * k + j]; } }
napi_value PopStart(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t *q, *sit; int16_t *hp, *oh; int8_t* pp; size_t n, m;
  if (!P.on || !typed(env, a[0], &q, &n) || !typed(env, a[1], &hp, &m) || m < n * 6 || !typed(env, a[2], &pp, &m) || m < n * 24 || !typed(env, a[3], &sit, &m) || m < n || !typed(env, a[4], &oh, &m) || m < n * 12) return fail(env, "popStart");
  Gen g; g.slabs.resize(1); auto f = std::make_unique<Full>();
  for (size_t i = 0; i < n; i++) { const Battle* r = popReg(env, q[i]); if (!r) return fail(env, "popStart: bad state id"); *f = Full(); f->b = *r; setStart(f->b, hp + 6 * i, pp + 24 * i); g.at.push_back(pack(g.slabs[0], P.base.data(), *f));
    sit[i] = -1;
    for (int s = 0, k = 0; s < 2; s++) for (int j = 0; j < f->b.side[s].n; j++, k++) oh[12 * i + k] = f->b.side[s].team[j].hp; }
  P.gen = std::move(g); napi_value u; napi_get_undefined(env, &u); return u;
}
// our side of won fights, as a gauntlet's next fight takes it over: per run 6 mons x [hp, status, sleep turns, has an item, PP x 4]
void carryOf(const std::vector<int32_t>& runs, std::vector<int32_t>& o) {
  auto f = std::make_unique<Full>(); for (int r : runs) { const size_t at = o.size(); o.resize(at + 48, 0); unpack(P.base.data(), P.gen.at[r], *f); const Side& sd = f->b.side[0];
    for (int k = 0; k < sd.n; k++) { const Mon& m = sd.team[k]; int32_t* p = &o[at + k * 8]; p[0] = m.hp; p[1] = m.hp > 0 && !m.statusFnt ? m.status : 0; p[2] = p[1] == C_SLP ? std::max(0, std::min<int>(3, (int)m.statusState.time)) : 0; p[3] = m.item != I_NONE; const MoveSlot* mv = m.baseMoves[0].id ? m.baseMoves : m.moves; for (int j = 0; j < 4; j++) p[4 + j] = j < m.nmoves ? mv[j].pp : 0; } }
}
// ---------------- a whole pass (pop.js fight): every loop over the fights is here; JS says what the plan does in a decision (a kind of situation,
// the last turn's events some case asks about, the lines in reach, the line before) over the HP range seen, and what a new course of events is.
//   popNew(once, npcMask, sackMask, NM, N1, keep)     forget the plan side: decisions, pieces, choices, sums (a new check)
//   popSee(status, marks, stats, pp: Int32Array)      what the plan's conditions ask about (See; pp: per move [side, move, exact PP, n, n x a PP where the answer changes])
//   popCtx(k)                                        the calls after this are about fight k of a gauntlet
//   popOdds(kept ids, weights)                       the AI's exact odds at kept open spots
//   popTag(npc, byScore)                             before popBegin: a tag battle's partner mons (bits), and whether it picks its send-ins by score
//   popPass(seed, weight, w?, hurt?)                  a pass starts (after popBegin, or popStart with the fights' weights); weight: what the pass counts (its fights)
//   popAsk(t) -> Int32Array n x 30                    the decisions this turn's fights are at that JS must (re)do: [id, sit, ev, scope, line before, ., lo x 12, hi x 12]
//   popPieces(id, Int32Array)                         a decision's pieces: [n, then per piece: choice | -1, scope after, case, group class, coarse class, nd, nd x (mon, lo, hi)]; -> the first piece's number
//   popChoice(string) -> index                        a choice string's number
//   popGo(t, N, threads) -> [situations, courses, why | '', fights played]   the turn: pieces, groups, who is played, the turn itself, the sums
//   popEvInfo(first, Int32Array n x 2)                the courses' [events some case asks about, comings and goings] classes
//   popLearn(v?) -> per start [death, win]             (a gauntlet's, last fight first; popNew's fed) what the pass taught; v: per won fight what followed
//   popPassEnd() -> Float64Array [any, win, loss, open]; popWon() -> {v, w, hurt} the won fights (a gauntlet)
//   popTake() -> the sums of all passes since popNew / popClear; popClear() forgets the sums; popSteps(pass, t, run) -> a fight's course
struct PieceN { int choice, scope, cas, grp, coarse, nd, d0; };
struct Deci { int sit, ev, kid, sc, pv; bool has = false; int stamp = -1; int16_t lo[12], hi[12], clo[12], chi[12]; int p0 = 0, np = 0; };
struct WayE { double w = 0, top = -1; int32_t isl = 0, t = 0, r = 0; };
struct DeathE { double w = 0, top = -1; int32_t n = 0, isl = 0, t = 0, r = 0, died = 0; };
struct K3 { uint64_t a, b; bool operator==(const K3& o) const { return a == o.a && b == o.b; } }; struct K3H { size_t operator()(const K3& k) const { return (size_t)mix(k.a ^ (k.b * 0x9FB21C651E98DF25ull)); } };
struct SteerE { int kisl = -9, nk = 0; bool kon = false; double w = 0; std::unordered_map<int, double> sits; int16_t lo[12], hi[12]; int32_t t0 = 1 << 30, t1 = 0; };
struct LinT {   // a turn of a pass: who played it (from: the fight before), what, its dice; hp0: the HP the fights before had
  std::vector<int32_t> from, cho, k, n, pid, ev; std::vector<int16_t> hp0; uint64_t seed = 0;
  std::vector<int32_t> pid0; std::vector<double> w0; std::vector<uint64_t> gh0; std::vector<uint8_t> hurt0, end; };   // (the branch tree, poptree.inc) of the fights before: piece (-1: over), weight, situation class, an unplanned death; end: how each run ended
// What earlier passes learnt, to spend the next pass's fights where they tell the most: ValE: how fights that stood at a spot (group, HP quarters)
// ended (first unplanned death, win); VarE: how much one step from a group moves those odds. Any choice of numbers is unbiased (a fight stands
// for its group's weight / n), so a bad estimate costs precision, never truth.
struct ValE { double w = 0, d = 0, v = 0; }; struct VarE { double n = 0, d = 0, v = 0; };
struct Trail { std::vector<int32_t> won; std::vector<uint64_t> kg, k2, gs, nkg, nk2; std::vector<double> w; std::vector<uint8_t> flag; };   // a turn: per played fight its spot, the group it was played in, what happened (1 first death, 2 won, 4 over); nkg / nk2: its spot next turn (0: none)
struct Run {
  std::unordered_map<uint64_t, ValE> val; std::unordered_map<uint64_t, VarE> var; std::vector<Trail> trail; std::vector<uint64_t> kg0, k20; int16_t maxhp[12] = {0}; double sumWS = 0, sumNT = 0, lastWS = 0, lastNT = 0;
  int fed = 0, once = 0, NM = 12, N1 = 6, npc = 0, sack = 0, keep = 0, stamp = 0; std::vector<Deci> dec; std::unordered_map<uint64_t, int> decIx; std::vector<PieceN> pc; std::vector<int32_t> dims; std::vector<std::string> cho; std::unordered_map<std::string, int> choIx;
  std::vector<int32_t> evKid, evIo;
  // the sums
  int isl = -1; std::vector<double> pw; std::vector<SteerE> steer; std::unordered_map<K3, WayE, K3H> ways; std::vector<double> ph, pn, pword; std::unordered_map<uint64_t, double> ai; std::unordered_map<K3, DeathE, K3H> deaths;
  std::vector<std::vector<LinT>> lin; std::vector<LinT> fin; std::vector<int32_t> tn, tg; double open = 0; int64_t runs = 0, anyN = 0; std::vector<int32_t> keptIx, keptPid, keptT, keptSit; std::vector<double> keptW; std::vector<int16_t> keptHp;
  // the pass
  std::vector<int16_t> hp; std::vector<int32_t> sit, ev, sc, pv, dq, alive, line; std::vector<double> w; std::vector<uint8_t> hurt; std::vector<uint64_t> path, gh; Rng rng; double scale = 1, any = 0, win = 0, loss = 0; std::vector<int32_t> wonV; std::vector<double> wonW; std::vector<uint8_t> wonH;
  void clearSums() { isl = -1; pw.assign(pc.size() * 2, 0); steer.assign(pc.size() * 2, SteerE()); ways.clear(); ph.assign(pc.size() * 24, 0); pn.assign(pc.size(), 0); pword.assign(pc.size(), 0); ai.clear(); deaths.clear(); lin.clear(); fin.clear(); tn.clear(); tg.clear(); open = 0; runs = anyN = 0; keptIx.clear(); keptPid.clear(); keptSit.clear(); keptT.clear(); keptW.clear(); keptHp.clear(); }
};
std::deque<Run> QALL(1); Run* QCUR = &QALL[0];
#define Q (*QCUR)
int32_t argI(napi_env env, napi_value v) { int32_t i = 0; napi_get_value_int32(env, v, &i); return i; }
napi_value undef(napi_env env) { napi_value u; napi_get_undefined(env, &u); return u; }
template <class T> napi_value arr(napi_env env, napi_typedarray_type ty, const T* p, size_t n) { void* d; napi_value ab, r; napi_create_arraybuffer(env, n * sizeof(T), &d, &ab); if (n) std::memcpy(d, p, n * sizeof(T)); napi_create_typedarray(env, ty, n, ab, 0, &r); return r; }
#define ARGS(N) size_t argc = N; napi_value a[N]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr)
napi_value PopNew(napi_env env, napi_callback_info info) { ARGS(8); const std::vector<int32_t> ek = Q.evKid, eo = Q.evIo; auto val = std::move(Q.val); auto var = std::move(Q.var); const double ws = Q.lastWS, nt = Q.lastNT; Q = Run(); Q.evKid = ek; Q.evIo = eo; Q.once = argI(env, a[0]); Q.npc = argI(env, a[1]); Q.sack = argI(env, a[2]); Q.NM = argI(env, a[3]); Q.N1 = argI(env, a[4]); Q.keep = argI(env, a[5]); if (argc > 6) Q.fed = argI(env, a[6]);
  // the last check of this fight (an edit later): what it learnt starts this one off, with the weight of about two passes (where the plan now differs it is soon outvoted; it only says where fights go)
  if (argc > 7 && argI(env, a[7]) && ws > 0 && val.size() < 3000000) { for (auto& e : val) { ValE& v = e.second; if (v.w <= 0) continue; const double f = std::min(1.0, 2 / v.w); v.w *= f; v.d *= f; v.v *= f; } for (auto& e : var) { VarE& v = e.second; const double f = v.n > 60 ? 60 / v.n : 1; v.n *= f; v.d *= f; v.v *= f; } Q.val = std::move(val); Q.var = std::move(var); Q.lastWS = ws; Q.lastNT = nt; }
  return undef(env); }
napi_value PopCtx(napi_env env, napi_callback_info info) { ARGS(1); const size_t k = (size_t)std::max(0, argI(env, a[0])); if (k > 63) return fail(env, "popCtx"); while (PALL.size() <= k) { PALL.emplace_back(); QALL.emplace_back(); SEEALL.emplace_back(); } PCUR = &PALL[k]; QCUR = &QALL[k]; SEECUR = &SEEALL[k]; return undef(env); }
napi_value PopTag(napi_env env, napi_callback_info info) { ARGS(2); P.tagNpc = argI(env, a[0]); P.byScore = argI(env, a[1]) != 0; return undef(env); }
napi_value PopSee(napi_env env, napi_callback_info info) { ARGS(4); SEE = See(); SEE.st = (uint32_t)argI(env, a[0]); SEE.mk = (uint32_t)argI(env, a[1]); SEE.bo = (uint32_t)argI(env, a[2]); int32_t* q; size_t n; if (!typed(env, a[3], &q, &n)) return fail(env, "popSee"); uint64_t h = hcomb(hcomb(SEE.st, SEE.mk), SEE.bo); for (size_t i = 0; i < n; i++) h = hcomb(h, (uint32_t)q[i]); SEE.sig = h;
  for (size_t i = 0; i + 4 <= n;) { PPAsk p{q[i], q[i + 1], q[i + 2], {}}; const int m = q[i + 3]; i += 4; for (int k = 0; k < m && i < n; k++) p.at.push_back(q[i++]); SEE.pp.push_back(p); } return undef(env); }
napi_value PopClear(napi_env env, napi_callback_info) { Q.clearSums(); return undef(env); }
napi_value PopChoice(napi_env env, napi_callback_info info) { ARGS(1); const std::string s = argStr(env, a[0]); auto it = Q.choIx.find(s); int i; if (it != Q.choIx.end()) i = it->second; else { i = (int)Q.cho.size(); Q.cho.push_back(s); Q.choIx.emplace(s, i); } napi_value v; napi_create_int32(env, i, &v); return v; }
void hpOf(const uint64_t* st, int16_t* out, Full& f) { unpack(P.base.data(), st, f); for (int s = 0, k = 0; s < 2; s++) for (int i = 0; i < f.b.side[s].n; i++, k++) out[k] = f.b.side[s].team[i].hp; }
napi_value PopPass(napi_env env, napi_callback_info info) {
  ARGS(4); if (!P.on) return fail(env, "popPass: no population"); napi_get_value_double(env, a[1], &Q.scale); Q.isl++; Q.lin.emplace_back(); Q.fin.emplace_back(); Q.any = Q.win = Q.loss = 0; Q.wonV.clear(); Q.wonW.clear(); Q.wonH.clear(); Q.rng.s = seedOf(env, a[0]); const int n = (int)P.gen.at.size(); auto f = std::make_unique<Full>();
  Q.hp.assign(12 * n, 0); Q.sit.resize(n); Q.gh.resize(n); for (int r = 0; r < n; r++) { hpOf(P.gen.at[r], &Q.hp[12 * r], *f); if (!r) for (int q = 0, k = 0; q < 2; q++) for (int i = 0; i < f->b.side[q].n && k < 12; i++, k++) Q.maxhp[k] = f->b.side[q].team[i].maxhp; Q.sit[r] = sitNo(sitHash(f->b, P.flags, SM_ASK), *f); Q.gh[r] = sitHash(f->b, P.flags, SM_GROUP); }
  Q.w.assign(n, Q.scale); Q.hurt.assign(n, 0); if (argc > 3) { double* w; uint8_t* h; size_t m; if (typed(env, a[2], &w, &m) && (int)m == n) Q.w.assign(w, w + n); if (typed(env, a[3], &h, &m) && (int)m == n) Q.hurt.assign(h, h + n); }
  Q.ev.assign(n, -1); Q.sc.assign(n, 0); Q.pv.assign(n, 0); Q.line.assign(n, 0); Q.path.assign(n, 1); Q.alive.resize(n); for (int r = 0; r < n; r++) Q.alive[r] = r; return undef(env);
}
napi_value PopEvInfo(napi_env env, napi_callback_info info) { ARGS(2); const int at = argI(env, a[0]); int32_t* q; size_t n; if (!typed(env, a[1], &q, &n)) return fail(env, "popEvInfo"); if (Q.evKid.size() < at + n / 2) { Q.evKid.resize(at + n / 2, 0); Q.evIo.resize(at + n / 2, 0); } for (size_t i = 0; i < n / 2; i++) { Q.evKid[at + i] = q[2 * i]; Q.evIo[at + i] = q[2 * i + 1]; } return undef(env); }
napi_value PopAsk(napi_env env, napi_callback_info info) {
  ARGS(1); const int t = argI(env, a[0]), NM = Q.NM; std::vector<int32_t> out; std::vector<int> seen; Q.stamp++; Q.dq.resize(Q.alive.size());
  for (size_t j = 0; j < Q.alive.size(); j++) { const int r = Q.alive[j], e = Q.ev[r]; if (e >= 0) Q.path[r] = hcomb(Q.path[r], ((uint64_t)(uint32_t)Q.line[r] << 32) | (uint32_t)Q.evIo[e]);
    const int kid = e >= 0 ? Q.evKid[e] : 0; uint64_t k = hcomb(((uint64_t)(uint32_t)Q.sit[r] << 32) | (uint32_t)kid, ((uint64_t)(uint32_t)Q.sc[r] << 32) | (uint32_t)Q.pv[r]); if (Q.once) k = hcomb(k, (uint64_t)t);
    auto it = Q.decIx.find(k); int d; if (it != Q.decIx.end()) d = it->second; else { d = (int)Q.dec.size(); Q.decIx.emplace(k, d); Q.dec.emplace_back(); Deci& q = Q.dec.back(); q.sit = Q.sit[r]; q.ev = e; q.kid = kid; q.sc = Q.sc[r]; q.pv = Q.pv[r]; }
    Q.dq[j] = d; Deci& q = Q.dec[d]; const int16_t* h = &Q.hp[12 * r]; if (q.stamp != Q.stamp) { q.stamp = Q.stamp; seen.push_back(d); std::memcpy(q.clo, h, 24); std::memcpy(q.chi, h, 24); } else for (int i = 0; i < NM; i++) { q.clo[i] = std::min(q.clo[i], h[i]); q.chi[i] = std::max(q.chi[i], h[i]); } }
  for (int d : seen) { Deci& q = Q.dec[d]; bool in = q.has; for (int i = 0; in && i < NM; i++) in = q.clo[i] >= q.lo[i] && q.chi[i] <= q.hi[i]; if (in) continue;
    for (int i = 0; i < 12; i++) { if (i >= NM) q.lo[i] = q.hi[i] = 0; else if (!q.has) { q.lo[i] = q.clo[i]; q.hi[i] = q.chi[i]; } else { q.lo[i] = std::min(q.lo[i], q.clo[i]); q.hi[i] = std::max(q.hi[i], q.chi[i]); } }
    q.has = true; out.insert(out.end(), {d, q.sit, q.ev, q.sc, q.pv, 0}); for (int i = 0; i < 12; i++) out.push_back(q.lo[i]); for (int i = 0; i < 12; i++) out.push_back(q.hi[i]); }
  return i32(env, out);
}
napi_value PopPieces(napi_env env, napi_callback_info info) {
  ARGS(2); const int d = argI(env, a[0]); int32_t* q; size_t n; if (d < 0 || d >= (int)Q.dec.size() || !typed(env, a[1], &q, &n) || !n) return fail(env, "popPieces"); Deci& D = Q.dec[d]; D.p0 = (int)Q.pc.size(); D.np = q[0]; size_t i = 1;
  for (int k = 0; k < D.np; k++) { if (i + 6 > n) return fail(env, "popPieces: short"); PieceN p{q[i], q[i + 1], q[i + 2], q[i + 3], q[i + 4], q[i + 5], (int)Q.dims.size()}; i += 6; if (i + 3 * p.nd > n) return fail(env, "popPieces: short"); Q.dims.insert(Q.dims.end(), q + i, q + i + 3 * p.nd); i += 3 * p.nd; Q.pc.push_back(p); }
  const size_t m = Q.pc.size(); Q.pw.resize(2 * m, 0); Q.steer.resize(2 * m); Q.ph.resize(24 * m, 0); Q.pn.resize(m, 0); Q.pword.resize(m, 0); napi_value v; napi_create_int32(env, D.p0, &v); return v;
}
struct Grp { uint64_t key = 0; double w = 0, ws = 0; int coarse = 0, hurt = 0; std::vector<int32_t> j; };
napi_value PopGo(napi_env env, napi_callback_info info) {
  ARGS(3); const int t = argI(env, a[0]), N = argI(env, a[1]); int nt = argI(env, a[2]); const int NM = Q.NM, N1 = Q.N1; std::string bad; static std::vector<Grp> G; std::unordered_map<uint64_t, int> ix; int ng = 0; std::vector<int32_t> pid(Q.alive.size(), -1), keepR;
  std::vector<uint64_t> kg(Q.sit.size(), 0), k2(Q.sit.size(), 0); if (t == 1) { Q.trail.clear(); Q.sumWS = Q.sumNT = 0; }
  auto sf = std::make_unique<Full>(); auto grp = [&](uint64_t k) { auto it = ix.find(k); if (it != ix.end()) return it->second; if (ng == (int)G.size()) G.emplace_back(); G[ng].w = 0; G[ng].key = k; G[ng].j.clear(); ix.emplace(k, ng); return ng++; };
  for (size_t j = 0; j < Q.alive.size() && bad.empty(); j++) { const int r = Q.alive[j]; const Deci& D = Q.dec[Q.dq[j]]; const int16_t* h = &Q.hp[12 * r]; int p = -1;
    if (D.np == 1) p = D.p0; else for (int k = 0; k < D.np && p < 0; k++) { const PieceN& z = Q.pc[D.p0 + k]; const int32_t* d = &Q.dims[z.d0]; bool ok = true; for (int i = 0; i < z.nd && ok; i++, d += 3) ok = h[d[0]] >= d[1] && h[d[0]] <= d[2]; if (ok) p = D.p0 + k; }
    if (p < 0) { bad = "no piece of the plan covers a fight"; break; } const PieceN& z = Q.pc[p]; const double W = Q.w[r]; const int hu = Q.hurt[r]; Q.pw[2 * p + hu] += W; pid[j] = p;
    if (z.choice < 0) { SteerE& s = Q.steer[2 * p + hu]; if (s.w == 0) { std::memcpy(s.lo, h, 24); std::memcpy(s.hi, h, 24); } else for (int i = 0; i < NM; i++) { s.lo[i] = std::min(s.lo[i], h[i]); s.hi[i] = std::max(s.hi[i], h[i]); } s.w += W; s.t0 = std::min(s.t0, t); s.t1 = std::max(s.t1, t);
      unpack(P.base.data(), P.gen.at[r], *sf); const int full = sitNo(sitHash(sf->b, P.flags, SM_FULL), *sf); s.sits[full] += W;
      WayE& e = Q.ways[K3{(uint64_t)(2 * p + hu), Q.path[r]}]; e.w += W; if (W > e.top) { e.top = W; e.isl = Q.isl; e.t = t - 1; e.r = r; }
      if (s.kisl != Q.isl) { s.kisl = Q.isl; s.kon = s.nk < Q.keep; } if (s.kon) { s.nk++; keepR.push_back(r); Q.keptPid.push_back(2 * p + hu); Q.keptT.push_back(t); Q.keptW.push_back(W); Q.keptSit.push_back(full); Q.keptHp.insert(Q.keptHp.end(), h, h + 12); } continue; }
    const int g = grp(hcomb(Q.gh[r], ((uint64_t)(uint32_t)z.grp << 32) | (uint32_t)hu)); G[g].w += W; G[g].coarse = z.coarse; G[g].hurt = hu; G[g].j.push_back((int32_t)j); kg[r] = G[g].key; { uint64_t q = G[g].key; for (int i = 0; i < NM; i++) q = hcomb(q, (uint64_t)(4 * std::max<int>(h[i], 0) / std::max(1, (int)Q.maxhp[i]))); k2[r] = q; } }
  if (!keepR.empty()) { auto f = std::make_unique<Full>(); for (int r : keepR) { unpack(P.base.data(), P.gen.at[r], *f); Q.keptIx.push_back((int32_t)P.kept.size()); P.kept.push_back(pack(P.keptSlab, P.base.data(), *f)); } }
  // very rare versions of a situation share one group
  std::vector<int> use; { std::unordered_map<uint64_t, int> C; const int n0 = ng; for (int g = 0; g < n0; g++) { if (G[g].w >= 4.0 * Q.scale / N) { use.push_back(g); continue; } const uint64_t k = ((uint64_t)(uint32_t)G[g].coarse << 32) | (uint32_t)G[g].hurt; auto it = C.find(k); if (it == C.end()) { C.emplace(k, g); use.push_back(g); } else { Grp& e = G[it->second]; e.key = mix(k ^ 0x51ED270B); e.w += G[g].w; e.j.insert(e.j.end(), G[g].j.begin(), G[g].j.end()); } } }
  double tot = 0, all = 0; for (int g : use) { tot += std::sqrt(G[g].w); all += G[g].w; } const double NT = std::max(20.0, N * std::min(1.0, 2 * std::sqrt(all / Q.scale)));
  if (t == 1) { Q.kg0 = kg; Q.k20 = k2; }
  if (!Q.trail.empty()) { Q.trail.back().nkg = kg; Q.trail.back().nk2 = k2; }
  const bool learnt = Q.lastWS > 0; const double A = learnt ? 0.4 : 1, B = learnt ? 0.6 * N * Q.lastNT / Q.lastWS : 0; double ws = 0; for (int g : use) { Grp& e = G[g]; auto it = Q.var.find(e.key); double v = 0.02; if (it != Q.var.end()) v = (0.08 + it->second.d + it->second.v / 2.25) / (4 + it->second.n); e.ws = e.w / Q.scale * std::sqrt(v); ws += e.ws; }
  Q.sumWS += ws; Q.sumNT += NT / N; const double cap = learnt && B * ws > 3.0 * N ? 3.0 * N / (B * ws) : 1; Trail T;
  LinT L; std::vector<double> nw; std::vector<std::pair<double, int32_t>> ord;
  if (bad.empty()) for (int g : use) { Grp& e = G[g]; const int n = std::max(1, (int)std::lround(A * NT * std::sqrt(e.w) / tot + B * cap * e.ws)), m = (int)e.j.size(); const double each = e.w / n; ord.resize(m);   // systematic choice in HP order: a chosen fight stands for e.w / n
    for (int i = 0; i < m; i++) { const int16_t* h = &Q.hp[12 * Q.alive[e.j[i]]]; double v = 0; for (int k = 0; k < NM; k++) v = v * 1.7 + h[k]; ord[i] = {v, e.j[i]}; } std::sort(ord.begin(), ord.end());
    double u = each * Q.rng.u(), acc = 0; int c = 0; for (int i = 0; i < m; i++) { const int j = ord[i].second, r = Q.alive[j]; acc += Q.w[r]; while ((u < acc || i == m - 1) && c < n) { L.from.push_back(r); L.pid.push_back(pid[j]); L.cho.push_back(Q.pc[pid[j]].choice); L.k.push_back(c); L.n.push_back(n); nw.push_back(each); T.kg.push_back(kg[r]); T.k2.push_back(k2[r]); T.gs.push_back(e.key); c++; u += each; } } }
  const int R = (int)L.from.size(); Q.runs += R; std::vector<int16_t> hp(12 * R, 0); std::vector<int32_t> sit(R), ev(R); std::vector<uint64_t> gh(R); std::vector<uint8_t> end(R), hu(R); std::vector<int32_t> al, sc(R), pv(R), line(R), wonR; std::vector<uint64_t> path(R);
  if (R && bad.empty()) { L.seed = Q.rng.s = mix(Q.rng.s); playRuns(env, R, L.from.data(), L.cho.data(), L.k.data(), L.n.data(), Q.cho, L.seed, nt, hp.data(), sit.data(), gh.data(), ev.data(), end.data(), bad); const size_t at = bad.find(" #"); if (at != std::string::npos) { const int r = atoi(bad.c_str() + at + 2), f = L.from[r]; bad += " t " + std::to_string(t) + " sit " + std::to_string(Q.sit[f]) + " ev " + std::to_string(Q.ev[f]) + " sc " + std::to_string(Q.sc[f]) + " pv " + std::to_string(Q.pv[f]) + " piece " + std::to_string(L.pid[r]) + " hp"; for (int i = 0; i < NM; i++) bad += " " + std::to_string(Q.hp[12 * f + i]); } }
  if ((int)Q.tn.size() < t) { Q.tn.resize(t, 0); Q.tg.resize(t, 0); } Q.tn[t - 1] += R; Q.tg[t - 1] = std::max(Q.tg[t - 1], (int32_t)use.size());
  T.w = nw; T.flag.assign(R, 0);
  if (bad.empty()) for (int r = 0; r < R; r++) { const int f = L.from[r], p = L.pid[r]; const double W = nw[r]; const int16_t *h = &hp[12 * r], *h0 = &Q.hp[12 * f]; const PieceN& z = Q.pc[p]; Q.pn[p] += 1; Q.pword[p] += W; double* H = &Q.ph[24 * p]; int died = 0;
    for (int i = 0; i < NM; i++) { H[2 * i] += W * h[i]; H[2 * i + 1] += W * h[i] * h[i]; if (i < N1 && h[i] <= 0 && h0[i] > 0 && !(Q.npc >> i & 1)) died |= 1 << i; }
    Q.ai[((uint64_t)(uint32_t)p << 32) | (uint32_t)ev[r]] += W; hu[r] = Q.hurt[f]; path[r] = Q.path[f]; line[r] = z.cas; sc[r] = z.scope; pv[r] = z.cas;
    if (died) { DeathE& e = Q.deaths[K3{((uint64_t)(uint32_t)p << 32) | (uint32_t)ev[r], hcomb(Q.path[f], (uint64_t)died | (uint64_t)t << 16)}]; e.died = died; e.w += W; e.n++; if (W > e.top) { e.top = W; e.isl = Q.isl; e.t = t; e.r = r; } }
    if (((died & ~Q.sack) || end[r] == 2) && !hu[r]) { hu[r] = 1; Q.any += W; Q.anyN++; T.flag[r] |= 1; }
    if (end[r]) T.flag[r] |= end[r] == 1 ? 6 : 4;
    if (end[r] == 1) { Q.win += W; wonR.push_back(r); } else if (end[r] == 2) Q.loss += W; else al.push_back(r); }
  for (int r : wonR) { Q.wonW.push_back(nw[r]); Q.wonH.push_back(hu[r]); } if (!wonR.empty()) carryOf(wonR, Q.wonV);
  T.won = wonR; Q.trail.push_back(std::move(T)); L.ev = ev; L.hp0 = std::move(Q.hp); L.w0 = std::move(Q.w); L.gh0 = std::move(Q.gh); L.hurt0 = std::move(Q.hurt); L.end = end; L.pid0.assign(L.w0.size(), -1); for (size_t j = 0; j < pid.size(); j++) L.pid0[Q.alive[j]] = pid[j]; Q.lin.back().push_back(std::move(L));
  Q.hp = std::move(hp); Q.sit = std::move(sit); Q.gh = std::move(gh); Q.ev = std::move(ev); Q.w = std::move(nw); Q.hurt = std::move(hu); Q.sc = std::move(sc); Q.pv = std::move(pv); Q.line = std::move(line); Q.path = std::move(path); Q.alive = std::move(al);
  napi_value res, v; napi_create_array_with_length(env, 5, &res); auto num = [&](int i, double d) { napi_create_double(env, d, &v); napi_set_element(env, res, i, v); }; num(0, (double)P.sits.size()); num(1, (double)P.evs.size()); napi_create_string_utf8(env, bad.data(), bad.size(), &v); napi_set_element(env, res, 2, v); num(3, R); num(4, (double)Q.alive.size()); return res;
}
// the pass, from its last turn back: what each spot was worth, and how much each group's step moved it
// wd / wv: a gauntlet's: what the fights that follow made of each won fight (in popWon's order); out: the same of this fight's starts
void learn(const double* wd = nullptr, const double* wv = nullptr, size_t nw = 0, std::vector<double>* out = nullptr) {
  size_t wi = 0; for (const Trail& T : Q.trail) wi += T.won.size(); const bool fed = wd && wi == nw;
  const double S = 1 / Q.scale; std::vector<double> d, v; std::unordered_map<uint64_t, std::array<double, 5>> M;
  for (size_t t = Q.trail.size(); t-- > 0;) { const Trail& T = Q.trail[t]; const size_t R = T.w.size(); d.assign(R, 0); v.assign(R, 0); M.clear();
    for (size_t r = 0; r < R; r++) { d[r] = T.flag[r] & 1; v[r] = T.flag[r] >> 1 & 1; }
    if (fed) { wi -= T.won.size(); for (size_t i = 0; i < T.won.size(); i++) { const int r = T.won[i]; if (!d[r]) d[r] = wd[wi + i]; v[r] = wv[wi + i]; } }
    for (size_t r = 0; r < R; r++) {
      if (!(T.flag[r] & 4) && r < T.nkg.size() && T.nkg[r]) { auto it = Q.val.find(T.nk2[r]); if (it == Q.val.end()) it = Q.val.find(T.nkg[r]); if (it != Q.val.end() && it->second.w > 0) { if (!d[r]) d[r] = it->second.d / it->second.w; v[r] = it->second.v / it->second.w; } }
      auto& m = M[T.gs[r]]; m[0] += 1; m[1] += d[r]; m[2] += d[r] * d[r]; m[3] += v[r]; m[4] += v[r] * v[r]; }
    for (size_t r = 0; r < R; r++) for (uint64_t k : {T.kg[r], T.k2[r]}) { ValE& e = Q.val[k]; const double w = T.w[r] * S; e.w += w; e.d += w * d[r]; e.v += w * v[r]; }
    for (auto& e : M) { const auto& m = e.second; if (m[0] < 2) continue; VarE& q = Q.var[e.first]; q.n += m[0] - 1; q.d += std::max(0.0, m[2] - m[1] * m[1] / m[0]); q.v += std::max(0.0, m[4] - m[3] * m[3] / m[0]); } }
  Q.lastWS = Q.sumWS; Q.lastNT = Q.sumNT;
  if (out) for (size_t r = 0; r < Q.kg0.size(); r++) { auto it = Q.val.find(Q.k20[r]); if (it == Q.val.end()) it = Q.val.find(Q.kg0[r]); const bool ok = it != Q.val.end() && it->second.w > 0; out->push_back(ok ? it->second.d / it->second.w : 0); out->push_back(ok ? it->second.v / it->second.w : 0); }
  if (getenv("RNB_PROVE_VARDBG") && Q.isl == 20) { FILE* o = fopen(getenv("RNB_PROVE_VARDBG"), "w"); double T0 = 0; fprintf(o, "turn: runs groups predicted-variance\n"); for (size_t t = 0; t < Q.trail.size(); t++) { const Trail& T = Q.trail[t]; std::unordered_map<uint64_t, std::pair<double, int>> g; for (size_t r = 0; r < T.w.size(); r++) { auto& e = g[T.gs[r]]; e.first += T.w[r] * S; e.second++; }
      double q = 0, top = 0, tw = 0, tv = 0; int tn = 0; for (auto& e : g) { auto it = Q.var.find(e.first); if (it == Q.var.end()) continue; const double x = e.second.first * e.second.first * it->second.d / it->second.n / e.second.second; q += x; if (x > top) { top = x; tn = e.second.second; tw = e.second.first; tv = it->second.d / it->second.n; } } T0 += q; fprintf(o, "%zu: %zu %zu %.3g   top %.3g (w %.3g n %d var %.3g)\n", t + 1, T.w.size(), g.size(), q, top, tw, tn, tv); } fprintf(o, "sum %.3g -> se per pass %.3f%%\n", T0, 100 * std::sqrt(T0)); fclose(o); }
}
napi_value PopPassEnd(napi_env env, napi_callback_info) { static const bool OFF = getenv("RNB_PROVE_NOLEARN") != nullptr; if (!OFF && !Q.fed) learn(); double o = 0; for (int r : Q.alive) o += Q.w[r]; Q.open += o; Q.fin.back().w0 = Q.w; Q.fin.back().hp0 = Q.hp; const double v[4] = {Q.any, Q.win, Q.loss, o}; return arr(env, napi_float64_array, v, 4); }
napi_value PopLearn(napi_env env, napi_callback_info info) { ARGS(1); double* q = nullptr; size_t n = 0; std::vector<double> d, v, out; if (argc > 0 && typed(env, a[0], &q, &n)) for (size_t i = 0; i + 1 < n; i += 2) { d.push_back(q[i]); v.push_back(q[i + 1]); }
  learn(d.empty() ? nullptr : d.data(), v.data(), d.size(), &out); return arr(env, napi_float64_array, out.data(), out.size()); }
napi_value PopWon(napi_env env, napi_callback_info) { napi_value o; napi_create_object(env, &o); napi_set_named_property(env, o, "v", i32(env, Q.wonV)); napi_set_named_property(env, o, "w", arr(env, napi_float64_array, Q.wonW.data(), Q.wonW.size())); napi_set_named_property(env, o, "hurt", arr(env, napi_uint8_array, Q.wonH.data(), Q.wonH.size())); return o; }
napi_value PopTake(napi_env env, napi_callback_info) {
  napi_value o; napi_create_object(env, &o); auto put = [&](const char* n, napi_value v) { napi_set_named_property(env, o, n, v); }; auto F64 = [&](const std::vector<double>& v) { return arr(env, napi_float64_array, v.data(), v.size()); };
  put("pw", F64(Q.pw)); put("pn", F64(Q.pn)); put("pword", F64(Q.pword)); put("ph", F64(Q.ph)); put("tn", i32(env, Q.tn)); put("tg", i32(env, Q.tg));
  { std::vector<double> v; for (auto& e : Q.ai) { v.push_back((double)(e.first >> 32)); v.push_back((double)(uint32_t)e.first); v.push_back(e.second); } put("ai", F64(v)); }
  { std::vector<double> v; for (size_t i = 0; i < Q.steer.size(); i++) { const SteerE& s = Q.steer[i]; if (!(s.w > 0)) continue; v.push_back((double)i); v.push_back(s.w); v.push_back(s.t0); v.push_back(s.t1); for (int k = 0; k < 12; k++) v.push_back(s.lo[k]); for (int k = 0; k < 12; k++) v.push_back(s.hi[k]); } put("steer", F64(v)); }
  { std::vector<double> v; for (size_t i = 0; i < Q.steer.size(); i++) { std::vector<std::pair<double, int>> z; for (auto& e : Q.steer[i].sits) z.push_back({-e.second, e.first}); std::sort(z.begin(), z.end()); if (z.size() > 300) z.resize(300); for (auto& e : z) { v.push_back((double)i); v.push_back(e.second); v.push_back(-e.first); } } put("steerSits", F64(v)); }
  { std::vector<double> v; for (auto& e : Q.ways) { v.push_back((double)e.first.a); v.push_back((double)(e.first.b >> 11)); v.push_back(e.second.w); v.push_back(e.second.top); v.push_back(e.second.isl); v.push_back(e.second.t); v.push_back(e.second.r); } put("ways", F64(v)); }
  { std::vector<double> v; for (auto& e : Q.deaths) { const DeathE& d = e.second;
      v.push_back((double)(e.first.a >> 32)); v.push_back((double)(uint32_t)e.first.a); v.push_back(d.died); v.push_back(d.t); v.push_back((double)(e.first.b >> 11)); v.push_back(d.w); v.push_back(d.top); v.push_back(d.n); v.push_back(d.isl); v.push_back(d.r); } put("deaths", F64(v)); }
  { std::vector<double> v; for (size_t i = 0; i < Q.keptIx.size(); i++) { v.push_back(Q.keptIx[i]); v.push_back(Q.keptPid[i]); v.push_back(Q.keptT[i]); v.push_back(Q.keptW[i]); v.push_back(Q.keptSit[i]); for (int k = 0; k < 12; k++) v.push_back(Q.keptHp[12 * i + k]); } put("kept", F64(v)); }
  const double m[3] = {(double)Q.runs, (double)Q.anyN, Q.open}; put("sum", arr(env, napi_float64_array, m, 3)); return o;
}
// the course of one fight: its run r of turn t in a pass, back to the start: per turn [run, k, n, choice, piece, course, HP before x 12] and the seeds; the run of the start
napi_value PopOdds(napi_env env, napi_callback_info info) {   // (kept ids, weights) -> [mon, kind, move | team, target, weight ...]
  ARGS(2); int32_t* q; double* w; size_t n, m; if (!P.on || !typed(env, a[0], &q, &n) || !typed(env, a[1], &w, &m) || m != n) return fail(env, "popOdds: ids, weights"); std::map<std::array<int, 4>, double> M; auto f = std::make_unique<Full>();
  for (size_t i = 0; i < n; i++) { if (q[i] < 0 || q[i] >= (int)P.kept.size()) return fail(env, "popOdds: bad id"); unpack(P.base.data(), P.kept[q[i]], *f); f->b.hooks = nullptr; f->b.tape = nullptr; f->b.trace = nullptr; const char* y = popAiOdds(f->b, f->mem, w[i], M); if (y) return fail(env, y); }
  std::vector<double> v; for (auto& e : M) { for (int k : e.first) v.push_back(k); v.push_back(e.second); } void* d; napi_value ab, r; napi_create_arraybuffer(env, v.size() * 8, &d, &ab); if (!v.empty()) std::memcpy(d, v.data(), v.size() * 8); napi_create_typedarray(env, napi_float64_array, v.size(), ab, 0, &r); return r;
}
napi_value PopSteps(napi_env env, napi_callback_info info) {
  ARGS(3); const int isl = argI(env, a[0]), t = argI(env, a[1]); int r = argI(env, a[2]); if (isl < 0 || isl >= (int)Q.lin.size() || t < 0 || t > (int)Q.lin[isl].size()) return fail(env, "popSteps"); std::vector<int32_t> v(18 * t); std::vector<uint64_t> sd(t);
  for (int k = t; k >= 1; k--) { const LinT& L = Q.lin[isl][k - 1]; if (r < 0 || r >= (int)L.from.size()) return fail(env, "popSteps: run"); int32_t* q = &v[18 * (k - 1)]; const int f = L.from[r]; q[0] = r; q[1] = L.k[r]; q[2] = L.n[r]; q[3] = L.cho[r]; q[4] = L.pid[r]; q[5] = L.ev[r]; for (int i = 0; i < 12; i++) q[6 + i] = L.hp0[12 * f + i]; sd[k - 1] = L.seed; r = f; }
  napi_value o; napi_create_object(env, &o); napi_set_named_property(env, o, "v", i32(env, v)); napi_set_named_property(env, o, "seeds", arr(env, napi_biguint64_array, sd.data(), sd.size())); napi_value x; napi_create_int32(env, r, &x); napi_set_named_property(env, o, "start", x); return o;
}
#include "poptree.inc"
}  // namespace
void registerPop(napi_env env, napi_value exports) {
  auto D = [&](const char* n, napi_callback f) { napi_property_descriptor d = {n, nullptr, f, nullptr, nullptr, nullptr, napi_default, nullptr}; napi_define_properties(env, exports, 1, &d); };
  D("popBegin", PopBegin); D("popStep", PopStep); D("popSit", PopSit); D("popState", PopState); D("popEvents", PopEvents); D("popReplay", PopReplay); D("popKeep", PopKeep); D("popFrom", PopFrom); D("popStart", PopStart);
  D("popNew", PopNew); D("popSee", PopSee); D("popOdds", PopOdds); D("popTag", PopTag); D("popCtx", PopCtx); D("popClear", PopClear); D("popPass", PopPass); D("popAsk", PopAsk); D("popPieces", PopPieces); D("popChoice", PopChoice); D("popGo", PopGo); D("popEvInfo", PopEvInfo); D("popPassEnd", PopPassEnd); D("popWon", PopWon); D("popLearn", PopLearn); D("popTake", PopTake); D("popSteps", PopSteps);
  D("popTreeRows", PopTreeRows); D("popTreeStarts", PopTreeStarts); D("popWonRuns", PopWonRuns); D("popOrigin", PopOrigin); D("popTreeEdges", PopTreeEdges); D("popRetell", PopRetell); D("popFacts", PopFacts); D("popTreePaths", PopTreePaths);
}
