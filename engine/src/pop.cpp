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
//   popReplay(steps: Int32Array [run, k, n] x S, choices: string[], seeds: Float64Array, [reg, hp, pp: a gauntlet's start]) -> records of every step (Int32Array[]), from the start state
//   popCarry(run: Int32Array n) -> Int32Array n x 6 x 8 (a gauntlet) our side after a fight: per mon hp, status, sleep turns, has an item, PP
//   popStart(reg: Int32Array n, hp: Int16Array n x 6, pp: Int8Array n x 24, sit: Int32Array n, outhp: Int16Array n x 12)
//                                             (a gauntlet) the generation = registered start states with that HP and PP; their situations
#include <node_api.h>
#include <algorithm>
#include <atomic>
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
inline uint64_t hcomb(uint64_t h, uint64_t v) { return mix(h ^ (v + 0x632BE59BD9B4E019ull)); }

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
const uint64_t* pack(Slab& s, const uint64_t* __restrict base, const Full& f) {   // [bitmap words, changed words]
  constexpr size_t BM = (FW + 63) / 64; uint64_t bm[BM] = {}, ch[FW]; size_t n = 0; const uint64_t* __restrict w = words(f);
  for (size_t i = 0; i + 8 <= FW; i += 8) { uint64_t d = 0; for (int k = 0; k < 8; k++) d |= w[i + k] ^ base[i + k]; if (!d) continue;
    uint64_t m = 0; for (int k = 0; k < 8; k++) { const bool x = w[i + k] != base[i + k]; ch[n] = w[i + k]; n += x; m |= (uint64_t)x << k; } bm[i >> 6] |= m << (i & 63); }
  for (size_t i = FW & ~(size_t)7; i < FW; i++) if (w[i] != base[i]) { ch[n++] = w[i]; bm[i >> 6] |= 1ull << (i & 63); }
  uint64_t* p = s.take(BM + n); std::memcpy(p, bm, sizeof bm); std::memcpy(p + BM, ch, n * 8); return p;
}
void unpack(const uint64_t* base, const uint64_t* p, Full& f) {
  constexpr size_t BM = (FW + 63) / 64; std::memcpy((void*)&f, base, sizeof f); uint64_t* w = (uint64_t*)&f; const uint64_t* q = p + BM;
  for (size_t k = 0; k < BM; k++) for (uint64_t m = p[k]; m; m &= m - 1) w[k * 64 + __builtin_ctzll(m)] = *q++;
}

// ---------------- the population (one per process: the checker's server plays one plan at a time)
struct SitE { const uint64_t* st; }; struct EvE { std::vector<int32_t> rec; };
struct Pop {
  std::vector<const uint64_t*> kept; Slab keptSlab; bool on = false; int flags = 0, n1 = 6; std::vector<uint64_t> base; Gen gen; Slab sitSlab;
  std::unordered_map<uint64_t, int> sitIx, evIx; std::vector<SitE> sits; std::vector<EvE> evs; std::mutex mu;
} P;

// ---------------- dice at their real odds
struct Rng { uint64_t s; double u() { s += 0x9E3779B97F4A7C15ull; uint64_t x = s; x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull; x = (x ^ (x >> 27)) * 0x94D049BB133111EBull; x ^= x >> 31; return (double)(x >> 11) * 0x1.0p-53; } };
struct Ctx {
  RunHooks hk; std::vector<int32_t> out; Rng rng; uint64_t gseed = 0; int k = 0, n = 1, nd = 0; const char* bad = nullptr;
  // the j-th draw of a fight: for the first draws, run k of its group's n gets its own n-th of [0, 1) (a random order per draw), so a group's
  // first dice come out in their exact shares (Latin hypercube: each draw is still uniform, and independent of the others)
  double u() {
    const double x = rng.u(); const int j = nd++; if (j >= 8 || n < 2) return x;
    const uint64_t h = mix(gseed + (uint64_t)j * 0xD1342543DE82EF95ull);   // k -> (a k + c) mod n, a coprime to n
    uint64_t a = 1 + h % (uint64_t)n; auto gcd = [](uint64_t p, uint64_t q) { while (q) { uint64_t t = p % q; p = q; q = t; } return p; }; while (gcd(a, n) != 1) a = 1 + a % (uint64_t)n;
    const uint64_t c = mix(h) % (uint64_t)n, at = (a * (uint64_t)k + c) % (uint64_t)n; double v = ((double)at + x) / n; return v < 1 ? v : 0x1.fffffffffffffp-1;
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

// ---------------- what a plan can see of a situation (prove.js descOf / desc2) but the HP: equal hashes = the same description
uint64_t effH(uint64_t h, const EffState& e) { h = hcomb(h, e.id); h = hcomb(h, (uint16_t)e.duration); return hcomb(h, (uint16_t)e.layers); }
uint64_t sitHash(const Battle& b, int flags) {
  uint64_t h = 1; h = hcomb(h, b.requestState | b.ended << 4 | b.nAct << 8); h = hcomb(h, b.weather | (uint64_t)(uint16_t)b.weatherState.duration << 32);
  h = popFieldHash(h, b);
  for (int s = 0; s < 2; s++) { const Side& sd = b.side[s];
    for (int k = 0; k < b.nAct; k++) h = hcomb(h, (uint8_t)sd.active[k]);
    { uint64_t c = 0; for (int i = 0; i < sd.ncond; i++) c += effH(7, sd.cond[i]); h = hcomb(h, c); }   // (their order does not matter)
    h = hcomb(h, sd.reqForceSwitch | sd.reqWait << 1 | sd.reqMove << 2);
    for (int i = 0; i < sd.n; i++) { const Mon& m = sd.team[i]; uint64_t q = m.status | m.statusFnt << 8 | (m.hp <= 0) << 9 | (m.item == I_NONE) << 10 | m.isActive << 11 | (uint64_t)m.species << 16 | (uint64_t)m.ability << 32 | (uint64_t)(uint8_t)(s ? 0 : sd.pokemon[i]) << 48; h = hcomb(h, q);
      if (s && (flags & 1)) for (int k = 0; k < m.nmoves; k++) h = hcomb(h, (uint8_t)m.moves[k].pp);
      if (!m.isActive) continue;
      uint64_t bo = 0; for (int k = 0; k < 7; k++) bo = bo * 16 + (uint64_t)(m.boosts[k] + 6); h = hcomb(h, bo);
      uint64_t vs = 0; for (int k = 0; k < m.nvol; k++) vs += mix(m.vol[k].id + 1); h = hcomb(h, vs);
      if (!s) { h = hcomb(h, m.activeMoveActions == 0 && m.activeTurns <= 1); for (int k = 0; k < m.nmoves; k++) h = hcomb(h, m.moves[k].id | (uint64_t)m.moves[k].disabled << 16 | (uint64_t)((flags & 1) ? (uint8_t)m.moves[k].pp : m.moves[k].pp > 0) << 24); }
    }
    if (!s) for (int k = 0; k < b.nAct; k++) { const Side::Req& r = sd.req[k]; h = hcomb(h, r.locked | r.trapped << 1 | r.force << 2 | r.canMega << 3 | (uint64_t)r.nMoves << 4 | (uint64_t)r.lockedMove << 8 | (uint64_t)((uint8_t)r.slot[0] | (uint32_t)(uint8_t)r.slot[1] << 8 | (uint32_t)(uint8_t)r.slot[2] << 16) << 32); h = hcomb(h, (uint8_t)r.slot[3]); const int a = b.activeRef(s, k); h = hcomb(h, a >= 0 ? (uint8_t)b.M(a).maybeTrapped | (uint32_t)(uint8_t)b.M(a).trapped << 8 : 0); }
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

// ---------------- one step of one fight (tool/checker/snap.js drive / drive2 between two of our decisions)
int step(Full& f, const std::string& choice, Ctx& c) {   // 0 goes on, 1 won, 2 lost, 3 not playable
  Battle& b = f.b; RunHooks& h = c.hk; h.len = 0; h.overflow = false; h.pos = 0; h.forcing = -1; h.lastKind = -1; b.rnbHooks = false; b.tape = nullptr; b.hooks = &h; b.trace = nullptr; b.effectState = nullptr; b.eventDepth = 0;
  bool acted = false; int r = 3; auto req = [&](int s) { return b.requestState != RQ_NONE && !b.side[s].reqWait && (b.side[s].reqMove || b.side[s].reqForceSwitch); };
  for (int guard = 0; guard < 400; guard++) {
    if (b.errors || b.unsupported) { c.bad = b.unsupported ? b.unsupported : "engine error"; break; }
    if (b.ended) { r = b.winner == 0 ? 1 : 2; break; }
    const bool r1 = req(0), r2 = req(1); if (r1 && acted) { r = 0; break; } if (!r1 && !r2) { c.bad = "no request"; break; }
    if (r1 && !strncmp(choice.c_str(), "trust ", 6)) { acted = true; trustEnd(b, choice.c_str(), c); if (c.bad) break; continue; }
    char ai[64]; if (r2) { const char* w = popAiChoose(b, f.mem, r1 ? choice.c_str() : nullptr, c.u(), ai, sizeof ai, h); if (w) { c.bad = w; break; } }
    if (b.errors || b.unsupported) continue;
    if (r2 && !b.choose(1, ai)) { if (!b.unsupported) c.bad = "the AI's choice was refused"; else c.bad = b.unsupported; break; }
    if (r1) { acted = true; if (!b.choose(0, choice.c_str())) { c.bad = b.unsupported ? b.unsupported : "our choice was refused"; break; } }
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
  static Full f; f = Full(); f.b = *r; P.n1 = r->side[0].n; P.flags = fl; std::vector<uint64_t> w(words(f), words(f) + FW);
  if (w != P.base || !P.on) { P.base = w; P.sitIx.clear(); P.evIx.clear(); P.sits.clear(); P.evs.clear(); P.sitSlab = Slab(); }   // another start: the situations' texts belong to it
  P.on = true; P.gen = Gen(); if (!(fl & 2)) { P.kept.clear(); P.keptSlab = Slab(); } P.gen.slabs.resize(1); P.gen.at.assign(1, pack(P.gen.slabs[0], P.base.data(), f));
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value PopStep(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); if (!P.on) return fail(env, "popStep: no population");
  int32_t* runs; size_t nr; if (!typed(env, a[0], &runs, &nr) || nr % 4) return fail(env, "popStep: runs"); const int R = (int)(nr / 4);
  std::vector<std::string> ch; if (!strings(env, a[1], ch)) return fail(env, "popStep: choices"); const uint64_t seed = seedOf(env, a[2]);
  int16_t* hp; int32_t *sit, *ev; uint8_t* end; size_t n; if (!typed(env, prop(env, a[3], "hp"), &hp, &n) || n < (size_t)R * 12) return fail(env, "popStep: hp"); if (!typed(env, prop(env, a[3], "sit"), &sit, &n) || n < (size_t)R) return fail(env, "popStep: sit");
  if (!typed(env, prop(env, a[3], "ev"), &ev, &n) || n < (size_t)R) return fail(env, "popStep: ev"); if (!typed(env, prop(env, a[3], "end"), &end, &n) || n < (size_t)R) return fail(env, "popStep: end");
  int32_t nt = 1; napi_get_value_int32(env, a[4], &nt); nt = std::max(1, std::min(nt, 16)); if (R < 64) nt = 1;
  for (int r = 0; r < R; r++) if (runs[4 * r] < 0 || runs[4 * r] >= (int)P.gen.at.size() || runs[4 * r + 1] < 0 || runs[4 * r + 1] >= (int)ch.size()) return fail(env, "popStep: run out of range");
  Gen next; next.at.assign(R, nullptr); next.slabs.resize(nt); std::atomic<int> at{0}; std::string bad; std::vector<Ctx> cx(nt); for (Ctx& c : cx) initCtx(c, env);
  auto work = [&](int t) {
    Ctx& c = cx[t]; Slab& sl = next.slabs[t]; auto f = std::make_unique<Full>(); std::vector<int32_t> rec; std::unordered_map<uint64_t, int> ls, le;   // (ids this thread knows: no lock)
    for (;;) { const int r0 = at.fetch_add(32); if (r0 >= R) break; for (int r = r0; r < std::min(R, r0 + 32); r++) {
      const int32_t* q = runs + 4 * r; unpack(P.base.data(), P.gen.at[q[0]], *f); seedRun(c, seed, r, q[2], q[3], r - q[2]); c.bad = nullptr;
      const int e = step(*f, ch[q[1]], c); end[r] = (uint8_t)e; Battle& b = f->b;
      for (int s = 0, k = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++, k++) hp[12 * r + k] = b.side[s].team[i].hp;
      if (e == 3) { std::lock_guard<std::mutex> g(P.mu); if (bad.empty()) bad = c.bad ? c.bad : "?"; sit[r] = ev[r] = -1; next.at[r] = P.gen.at[q[0]]; continue; }
      const uint64_t eh = evHash(c.hk, rec); auto ie = le.find(eh); if (ie != le.end()) ev[r] = ie->second;
      else { std::lock_guard<std::mutex> g(P.mu); auto x = P.evIx.find(eh); int id; if (x != P.evIx.end()) id = x->second; else { id = (int)P.evs.size(); P.evs.push_back({rec}); P.evIx.emplace(eh, id); } le.emplace(eh, id); ev[r] = id; }
      next.at[r] = pack(sl, P.base.data(), *f); if (e) { sit[r] = -1; continue; }
      const uint64_t sh = sitHash(b, P.flags); auto is = ls.find(sh); if (is != ls.end()) sit[r] = is->second;
      else { std::lock_guard<std::mutex> g(P.mu); auto x = P.sitIx.find(sh); int id; if (x != P.sitIx.end()) id = x->second; else { id = (int)P.sits.size(); P.sits.push_back({pack(P.sitSlab, P.base.data(), *f)}); P.sitIx.emplace(sh, id); } ls.emplace(sh, id); sit[r] = id; }
    } }
  };
  if (nt == 1) work(0); else { std::vector<std::thread> th; for (int t = 0; t < nt; t++) th.emplace_back(work, t); for (auto& x : th) x.join(); }
  P.gen = std::move(next);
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
  std::vector<std::string> ch; double* sd; if (!strings(env, a[1], ch) || (int)ch.size() != S || !typed(env, a[2], &sd, &n) || (int)n != S) return fail(env, "popReplay: choices / seeds");
  auto f = std::make_unique<Full>(); std::memcpy((void*)f.get(), P.base.data(), sizeof(Full));
  if (argc > 5) { int32_t id = -1; napi_get_value_int32(env, a[3], &id); const Battle* r = popReg(env, id); int16_t* hp; int8_t* pp; size_t m; if (!r || !typed(env, a[4], &hp, &m) || m < 6 || !typed(env, a[5], &pp, &m) || m < 24) return fail(env, "popReplay: start"); *f = Full(); f->b = *r; setStart(f->b, hp, pp); }   // a gauntlet's later fight
  Ctx c; initCtx(c, env); napi_value res; napi_create_array_with_length(env, S, &res);
  for (int s = 0; s < S; s++) { seedRun(c, mix((uint64_t)(int64_t)sd[s]), q[3 * s], q[3 * s + 1], q[3 * s + 2], q[3 * s] - q[3 * s + 1]); step(*f, ch[s], c); std::vector<int32_t> rec;
    const int32_t* o = c.hk.out; for (int i = 0; i < c.hk.len;) { const int tag = o[i], l = tag == O_LOG ? 4 : tag == O_LOGX ? 2 + LX_N : tag == O_DIEW ? 3 + 2 * o[i + 1] : 0; if (!l) break; if (tag != O_DIEW) rec.insert(rec.end(), o + i, o + i + l); i += l; }
    napi_set_element(env, res, s, i32(env, rec)); }
  f->b.hooks = nullptr; popSetCur(env, f->b, P.n1); return res;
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
napi_value PopCarry(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t* q; size_t n; if (!P.on || !typed(env, a[0], &q, &n)) return fail(env, "popCarry");
  std::vector<int32_t> o(n * 48, 0); auto f = std::make_unique<Full>();
  for (size_t i = 0; i < n; i++) { if (q[i] < 0 || q[i] >= (int)P.gen.at.size()) return fail(env, "popCarry: bad index"); unpack(P.base.data(), P.gen.at[q[i]], *f); const Side& sd = f->b.side[0];
    for (int k = 0; k < sd.n; k++) { const Mon& m = sd.team[k]; int32_t* p = &o[i * 48 + k * 8]; p[0] = m.hp; p[1] = m.hp > 0 && !m.statusFnt ? m.status : 0; p[2] = p[1] == C_SLP ? std::max(0, std::min<int>(3, (int)m.statusState.time)) : 0; p[3] = m.item != I_NONE; const MoveSlot* mv = m.baseMoves[0].id ? m.baseMoves : m.moves; for (int j = 0; j < 4; j++) p[4 + j] = j < m.nmoves ? mv[j].pp : 0; } }
  return i32(env, o);
}
void setStart(Battle& b, const int16_t* hp, const int8_t* pp) { Side& sd = b.side[0]; for (int k = 0; k < sd.n; k++) { Mon& m = sd.team[k]; if (hp[k] >= 0 && m.hp > 0) m.hp = hp[k]; for (int j = 0; j < m.nmoves; j++) if (pp[4 * k + j] >= 0) m.moves[j].pp = pp[4 * k + j]; } }
napi_value PopStart(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value a[5]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr); int32_t *q, *sit; int16_t *hp, *oh; int8_t* pp; size_t n, m;
  if (!P.on || !typed(env, a[0], &q, &n) || !typed(env, a[1], &hp, &m) || m < n * 6 || !typed(env, a[2], &pp, &m) || m < n * 24 || !typed(env, a[3], &sit, &m) || m < n || !typed(env, a[4], &oh, &m) || m < n * 12) return fail(env, "popStart");
  Gen g; g.slabs.resize(1); auto f = std::make_unique<Full>();
  for (size_t i = 0; i < n; i++) { const Battle* r = popReg(env, q[i]); if (!r) return fail(env, "popStart: bad state id"); *f = Full(); f->b = *r; setStart(f->b, hp + 6 * i, pp + 24 * i); g.at.push_back(pack(g.slabs[0], P.base.data(), *f));
    const uint64_t sh = sitHash(f->b, P.flags); auto x = P.sitIx.find(sh); if (x != P.sitIx.end()) sit[i] = x->second; else { sit[i] = (int)P.sits.size(); P.sits.push_back({pack(P.sitSlab, P.base.data(), *f)}); P.sitIx.emplace(sh, sit[i]); }
    for (int s = 0, k = 0; s < 2; s++) for (int j = 0; j < f->b.side[s].n; j++, k++) oh[12 * i + k] = f->b.side[s].team[j].hp; }
  P.gen = std::move(g); napi_value u; napi_get_undefined(env, &u); return u;
}
}  // namespace
void registerPop(napi_env env, napi_value exports) {
  auto D = [&](const char* n, napi_callback f) { napi_property_descriptor d = {n, nullptr, f, nullptr, nullptr, nullptr, napi_default, nullptr}; napi_define_properties(env, exports, 1, &d); };
  D("popBegin", PopBegin); D("popStep", PopStep); D("popSit", PopSit); D("popState", PopState); D("popEvents", PopEvents); D("popReplay", PopReplay); D("popKeep", PopKeep); D("popFrom", PopFrom); D("popCarry", PopCarry); D("popStart", PopStart);
}
