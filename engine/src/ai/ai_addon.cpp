// Node-API entries of the native AI (docs/design/fast_engine.md phase 3). Registered by addon.cpp (registerAI). The dex loads once per process;
// every entry is reentrant (worker threads call them concurrently; nothing here keeps state between calls except the read-only dex).
//   aiLoad(aidexJsonPath)                                   -> true (throws on error)
//   aiCalc(att, def, move, field: Float64Array, out: Float64Array(24))
//        -> 0 = computed: out = [kind (1 number, 2 rolls), fixed, moveType, hits, moveCat, 0, 0, 0, rolls x16]; 1 = refused (aiWhy() says why)
//        calc.calculate(gen, att, def, move, field) on packed calc objects (engine/js/aipack.js), for the calc's differential test
//   aiWhy()                                                 -> the last refusal's reason on this thread
#include <node_api.h>
#include <string>
#include <vector>
#include <mutex>
#include <unordered_map>
#include <cstring>
#include "hptrack.h"
#include "pack.h"
#include "aiscore.h"
#include "aictx.h"
#include "fromBattle.h"
#include "../core.h"
namespace ai { void initTables(); }
namespace rnb { bool stateFromJson(Battle& b, const json::Value& v, std::string* err); }

using namespace ai;
namespace {
thread_local std::string WHY;
napi_value str(napi_env env, const std::string& s) { napi_value r; napi_create_string_utf8(env, s.data(), s.size(), &r); return r; }
std::string argStr(napi_env env, napi_value v) { size_t n = 0; napi_get_value_string_utf8(env, v, nullptr, 0, &n); std::string s(n, '\0'); napi_get_value_string_utf8(env, v, &s[0], n + 1, &n); return s; }
double* f64(napi_env env, napi_value v, size_t* len) {
  napi_typedarray_type t; size_t n = 0; void* data = nullptr; napi_value ab; size_t off = 0;
  if (napi_get_typedarray_info(env, v, &t, &n, &data, &ab, &off) != napi_ok || t != napi_float64_array) return nullptr;
  if (len) *len = n; return (double*)data;
}
napi_value retInt(napi_env env, int v) { napi_value r; napi_create_int32(env, v, &r); return r; }
napi_value Load(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string err; if (!loadDex(argStr(env, argv[0]), &err)) { napi_throw_error(env, nullptr, ("aiLoad: " + err).c_str()); return nullptr; }
  initTables();
  napi_value t; napi_get_boolean(env, true, &t); return t;
}
napi_value Why(napi_env env, napi_callback_info) { return str(env, WHY); }
napi_value CalcE(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value argv[5]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t n[5] = {0}; double* p[5]; for (int i = 0; i < 5; i++) { p[i] = f64(env, argv[i], &n[i]); if (!p[i]) { napi_throw_type_error(env, nullptr, "aiCalc: Float64Array arguments"); return nullptr; } }
  if (n[0] < MON_N || n[1] < MON_N || n[2] < MOVE_N || n[3] < FIELD_N || n[4] < 24) { napi_throw_range_error(env, nullptr, "aiCalc: array sizes"); return nullptr; }
  CMon a, d; CMove m; CField f; const char* e;
  if ((e = monFromPack(p[0], a)) || (e = monFromPack(p[1], d)) || (e = moveFromPack(p[2], m)) || (e = fieldFromPack(p[3], f))) { WHY = e; return retInt(env, 1); }
  Calc cx; CalcResult r = calculate(cx, a, d, m, f);
  if (cx.bail) { WHY = cx.bail; return retInt(env, 1); }
  double* o = p[4]; o[0] = r.kind; o[1] = r.fixed; o[2] = r.moveType; o[3] = r.hits; o[4] = r.moveCat; o[5] = o[6] = o[7] = 0;
  for (int i = 0; i < 16; i++) o[8 + i] = r.damage[i];
  return retInt(env, 0);
}
// aiViewDamage(att, def: Float64Array(VIEW_N), moveName, field: Float64Array(AFIELD_N), x: Float64Array(24), out: Float64Array(72)) -> 0 computed, 1 refused, 2 null
//   x = [mode, lmf, staleAbility, postKO, airborne, semi (a volatile bit, -1 none), revealed, defVols, attVols, mbBypass, neutralizingGas, airLock, spread, spreadAI, spreadPl,
//   spreadAlive, alive x4]; out = [min, max, crit, hasHits, moveType, hits, minPct, maxPct, rolls x16, hitRolls x48]: ai.js viewDamage on packed views (aifuzz.js view)
napi_value ViewDamageE(napi_env env, napi_callback_info info) {
  size_t argc = 6; napi_value argv[6]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 6) { napi_throw_type_error(env, nullptr, "aiViewDamage: arguments"); return nullptr; }
  size_t n0, n1, n3, n4, n6; double* A = f64(env, argv[0], &n0); double* B = f64(env, argv[1], &n1); double* F = f64(env, argv[3], &n3); double* X = f64(env, argv[4], &n4); double* O = f64(env, argv[5], &n6);
  if (!A || !B || !F || !O || !X || n0 < VIEW_N || n1 < VIEW_N || n3 < AFIELD_N || n4 < 24 || n6 < 72) { napi_throw_type_error(env, nullptr, "aiViewDamage: arguments"); return nullptr; }
  std::string mv = argStr(env, argv[2]);
  AMon a, d; AField f; const char* e;
  if ((e = viewFromPack(A, a)) || (e = viewFromPack(B, d)) || (e = afieldFromPack(F, f))) { WHY = e; return retInt(env, 1); }
  Bail b; VExtra x; x.lmf = X[1]; x.staleAbility = (int)X[2]; x.postKO = X[3]; x.airborne = X[4]; x.semi = (int)X[5]; x.revealed = (int)X[6]; x.defVols = (Vols)X[7]; x.attVols = (Vols)X[8];
  f.mbBypass = X[9]; f.neutralizingGas = X[10]; f.airLock = X[11]; f.spread = X[12]; f.spreadAI = (int)X[13]; f.spreadPl = (int)X[14]; f.spreadAlive = X[15]; for (int i = 0; i < 4; i++) f.alive[i] = X[16 + i];
  DView r = viewDamage(b, a, d, mv, f, (int)X[0], x);
  if (b.why) { WHY = b.why; return retInt(env, 1); }
  if (!r.ok) return retInt(env, 2);
  O[0] = r.min; O[1] = r.max; O[2] = r.crit; O[3] = r.hasHits; O[4] = r.moveType; O[5] = r.hits; O[6] = r.minPct; O[7] = r.maxPct; for (int i = 0; i < 16; i++) O[8 + i] = r.rolls[i];
  for (int k = 0; k < 3; k++) for (int i = 0; i < 16; i++) O[24 + 16 * k + i] = r.hitRolls[k][i];
  return retInt(env, 0);
}
napi_value ForceLazyE(napi_env env, napi_callback_info info) { size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr); bool v = false; napi_get_value_bool(env, argv[0], &v); FORCE_LAZY = v; return retInt(env, 0); }   // (checks only)
// argv[at], argv[at + 1] = the AI's bench views (Float64Array(n x VIEW_N)) and n, when they are handed over: st.bench (HP sources 2..)
const char* benchArg(napi_env env, size_t argc, napi_value* argv, size_t at, SState& st, std::vector<AMon>& bn, double** raw) {
  if (argc < at + 2) return nullptr; int32_t n = -1; napi_get_value_int32(env, argv[at + 1], &n); if (n < 0) return nullptr; if (n > 5) return "bench size";
  size_t sz = 0; double* C = f64(env, argv[at], &sz); if (!C || sz < (size_t)n * VIEW_N) return "bench views"; if (raw) *raw = C;
  bn.resize(n); for (int i = 0; i < n; i++) if (const char* e = viewFromPack(C + (size_t)i * VIEW_N, bn[i], 2 + i)) return e;
  st.bench = &bn; return nullptr;
}
// aiScoreMoves(ai, player: Float64Array(VIEW_N), state: Float64Array(STATE_N), out: Float64Array(OUT_N)[, bench, n]) -> 0 computed, 1 refused
//   out = [n, leaves (negative: the JS itself throws here, past its outcome limit), then per move: prob, lo, hi]: ai.js scoreMoves(ai, player, state) with state.exact (labels = the AI view's move names, in order)
napi_value ScoreMovesE(napi_env env, napi_callback_info info) {
  size_t argc = 6; napi_value argv[6]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t n0, n1, n2, n3; double* A = f64(env, argv[0], &n0); double* B = f64(env, argv[1], &n1); double* S = f64(env, argv[2], &n2); double* O = f64(env, argv[3], &n3);
  if (!A || !B || !S || !O || n0 < VIEW_N || n1 < VIEW_N || n2 < STATE_N || n3 < 16) { napi_throw_type_error(env, nullptr, "aiScoreMoves: arguments"); return nullptr; }
  AMon a, p; SState st; std::vector<AMon> bn; const char* e;
  if ((e = viewFromPack(A, a)) || (e = viewFromPack(B, p)) || (e = stateFromPack(S, st)) || (e = benchArg(env, argc, argv, 4, st, bn, nullptr))) { WHY = e; return retInt(env, 1); }
  Bail b; ScoreOut r; if (!scoreMovesExact(b, a, p, st, r)) { WHY = b.why ? b.why : "refused"; return retInt(env, 1); }
  O[0] = r.n; O[1] = (double)(r.lazy ? -r.leaves : r.leaves); for (int i = 0; i < r.n; i++) { O[2 + 3 * i] = r.probs[i]; O[3 + 3 * i] = r.lo[i]; O[4 + 3 * i] = r.hi[i]; }
  return retInt(env, 0);
}
// aiSwitchIn(cands: Float64Array(n x VIEW_N), n, player: Float64Array(VIEW_N), field: Float64Array(AFIELD_N), opts: Float64Array(SWOPT_N), out: Float64Array(6))
//   -> 0 computed: out[i] = P(candidate i is sent in) (probsByIndex); 1 refused. ai.js switchIn(candidates, player, opts) with opts.exact
//   opts = [movedFirst (0 undefined, 1 'you', 2 'ai', 3 'none'), faintedAbility (ability id, 0 none), moldBreaker (0 off, 1 'player', 2 'candidate', 3 'move')]
napi_value SwitchInE(napi_env env, napi_callback_info info) {
  size_t argc = 6; napi_value argv[6]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t nc = 0, np = 0, nf = 0, no = 0, nout = 0; int32_t n = 0;
  double* C = f64(env, argv[0], &nc); napi_get_value_int32(env, argv[1], &n); double* P = f64(env, argv[2], &np); double* F = f64(env, argv[3], &nf);
  double* Op = f64(env, argv[4], &no); double* O = f64(env, argv[5], &nout);
  if (!C || !P || !F || !Op || !O || n < 1 || n > 6 || nc < (size_t)n * VIEW_N || np < VIEW_N || nf < AFIELD_N || no < 5 || nout < 6) { napi_throw_type_error(env, nullptr, "aiSwitchIn: arguments"); return nullptr; }
  std::vector<AMon> cs(n); AMon p; SwOpts o; const char* e;
  for (int i = 0; i < n; i++) if ((e = viewFromPack(C + (size_t)i * VIEW_N, cs[i]))) { WHY = e; return retInt(env, 1); }
  if ((e = viewFromPack(P, p)) || (e = afieldFromPack(F, o.f))) { WHY = e; return retInt(env, 1); }
  o.movedFirst = (int)Op[0]; o.faintedAbility = (int)Op[1]; o.moldBreaker = (int)Op[2]; o.playerVol = (Vols)Op[3]; o.slotVol = (Vols)Op[4];
  Bail b; SwOut r; if (!switchInExact(b, cs, p, o, r)) { WHY = b.why ? b.why : "refused"; return retInt(env, 1); }
  for (int i = 0; i < 6; i++) O[i] = i < n ? r.byIndex[i] : 0;
  return retInt(env, 0);
}
// ---------------------------------------------------------------- the HP box store: answers by their inputs with the views' HP masked
// An answer computed with an HP tracker is the answer for every HP vector in its box (hptrack.h). The store keeps, per input (all of its
// packed floats except the views' HP, compared bit for bit), the answers and their boxes; a lookup returns an answer whose box holds the HPs.
// One store per process (every worker thread), behind a mutex.
struct BoxEntry { int ns; int lo[HP_SOURCES], hi[HP_SOURCES]; std::vector<double> out; };
struct BoxGroup { std::vector<double> key; std::vector<BoxEntry> entries; };
struct BoxStore { std::mutex mu; std::unordered_map<uint64_t, std::vector<BoxGroup>> map; size_t entries = 0, bytes = 0; double lookups = 0, hits = 0, stores = 0, clears = 0; };
constexpr size_t BOXBYTES = 256u << 20;   // per store: cleared past 400k answers or ~256 MB (bytes: the entries, keys and groups, roughly)
BoxStore BOXM, BOXS, BOXD;
uint64_t fnv(const std::vector<double>& k) { uint64_t h = 1469598103934665603ull; const unsigned char* p = (const unsigned char*)k.data(); for (size_t i = 0; i < k.size() * 8; i++) { h ^= p[i]; h *= 1099511628211ull; } return h; }
// a hit: the entry's answer into out (n values) and its box into box; false: none
bool boxGet(BoxStore& S, const std::vector<double>& key, const int* hp, int ns, double* out, int n, int* box) {
  const uint64_t h = fnv(key); std::lock_guard<std::mutex> g(S.mu); S.lookups++;
  auto it = S.map.find(h); if (it == S.map.end()) return false;
  for (BoxGroup& G : it->second) { if (G.key.size() != key.size() || std::memcmp(G.key.data(), key.data(), key.size() * 8)) continue;
    for (const BoxEntry& e : G.entries) { if (e.ns != ns) continue; bool in = true; for (int s = 0; s < ns && in; s++) in = hp[s] >= e.lo[s] && hp[s] <= e.hi[s];
      if (!in) continue; for (int i = 0; i < n; i++) out[i] = e.out[i]; for (int s = 0; s < ns; s++) { box[2 * s] = e.lo[s]; box[2 * s + 1] = e.hi[s]; } S.hits++; return true; }
    return false; }
  return false;
}
void boxPut(BoxStore& S, const std::vector<double>& key, const HPTrack& T, int ns, const double* out, int n) {
  const uint64_t h = fnv(key); std::lock_guard<std::mutex> g(S.mu);
  if (S.entries > 400000 || S.bytes > BOXBYTES) { S.map.clear(); S.entries = 0; S.bytes = 0; S.clears++; }
  std::vector<BoxGroup>& v = S.map[h]; BoxGroup* G = nullptr;
  for (BoxGroup& x : v) if (x.key.size() == key.size() && !std::memcmp(x.key.data(), key.data(), key.size() * 8)) { G = &x; break; }
  if (!G) { v.push_back(BoxGroup{key, {}}); G = &v.back(); S.bytes += sizeof(BoxGroup) + key.size() * sizeof(double) + 32; }
  BoxEntry e; e.ns = ns; for (int s = 0; s < ns; s++) { e.lo[s] = T.lo[s]; e.hi[s] = T.hi[s]; } e.out.assign(out, out + n);
  G->entries.push_back(e); S.entries++; S.stores++; S.bytes += sizeof(BoxEntry) + (size_t)n * 8;
}
// the tracker's start for an input view: [1, maxHP] for a live HP within it, else the point
void trackInit(HPTrack& T, int s, const AMon& p) { const int hp = p.c.hp_, mx = p.maxHP(); if (hp >= 1 && hp <= mx) { T.lo[s] = 1; T.hi[s] = mx; } else { T.lo[s] = T.hi[s] = hp; } }
struct TrackScope { HPTrack* prev; TrackScope(HPTrack* t) : prev(HPT) { HPT = t; } ~TrackScope() { HPT = prev; } };
// aiScoreMovesBox(ai, player, state, out: Float64Array(32), flags[, bench, n]) -> 0 computed, 3 found in the store, 1 refused
//   out[0..15] as aiScoreMoves; out[16 + 2s], out[17 + 2s] = the HP box (s = 0 the AI view, 1 the player view, 2.. the bench). flags & 1: look up / store
napi_value ScoreMovesBoxE(napi_env env, napi_callback_info info) {
  size_t argc = 7; napi_value argv[7]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t n0, n1, n2, n3; double* A = f64(env, argv[0], &n0); double* B = f64(env, argv[1], &n1); double* S = f64(env, argv[2], &n2); double* O = f64(env, argv[3], &n3);
  int32_t flags = 0; if (argc > 4) napi_get_value_int32(env, argv[4], &flags);
  if (!A || !B || !S || !O || n0 < VIEW_N || n1 < VIEW_N || n2 < STATE_N || n3 < 32) { napi_throw_type_error(env, nullptr, "aiScoreMovesBox: arguments"); return nullptr; }
  AMon a, p; SState st; std::vector<AMon> bn; double* C = nullptr; const char* e;
  if ((e = viewFromPack(A, a, 0)) || (e = viewFromPack(B, p, 1)) || (e = stateFromPack(S, st)) || (e = benchArg(env, argc, argv, 5, st, bn, &C))) { WHY = e; return retInt(env, 1); }
  std::vector<double> key; const int nb = (int)bn.size(), ns = 2 + nb; int hp[HP_SOURCES] = {a.c.hp_, p.c.hp_}; for (int i = 0; i < nb; i++) hp[2 + i] = bn[i].c.hp_;
  if (flags & 1) { key.assign(A, A + VIEW_N); key.insert(key.end(), B, B + VIEW_N); if (nb) key.insert(key.end(), C, C + (size_t)nb * VIEW_N); for (int i = 0; i < ns; i++) key[(size_t)i * VIEW_N + 30] = 0; key.insert(key.end(), S, S + STATE_N);
    int box[2 * HP_SOURCES]; if (boxGet(BOXM, key, hp, ns, O, 16, box)) { for (int i = 0; i < 2 * ns; i++) O[16 + i] = box[i]; return retInt(env, 3); } }
  HPTrack T; trackInit(T, 0, a); trackInit(T, 1, p); for (int i = 0; i < nb; i++) trackInit(T, 2 + i, bn[i]);
  Bail b; ScoreOut r; bool ok; { TrackScope ts(&T); ok = scoreMovesExact(b, a, p, st, r); }
  if (!ok) { WHY = b.why ? b.why : "refused"; return retInt(env, 1); }
  for (int i = 0; i < 16; i++) O[i] = 0;
  O[0] = r.n; O[1] = (double)(r.lazy ? -r.leaves : r.leaves); for (int i = 0; i < r.n; i++) { O[2 + 3 * i] = r.probs[i]; O[3 + 3 * i] = r.lo[i]; O[4 + 3 * i] = r.hi[i]; }
  for (int i = 0; i < ns; i++) { O[16 + 2 * i] = T.lo[i]; O[17 + 2 * i] = T.hi[i]; }
  if (flags & 1) boxPut(BOXM, key, T, ns, O, 16);
  return retInt(env, 0);
}
const char* doublesFromPack(const double* V, int mask, const double* S, const double* D, DScoreIn& in) {
  const char* e; in.hasPartner = mask & 1; in.hasT[0] = mask & 2; in.hasT[1] = mask & 4; if ((e = viewFromPack(V, in.ai, 0)) || (in.hasPartner && (e = viewFromPack(V + VIEW_N, in.partner, 1)))) return e;
  for (int i = 0; i < 2; i++) if (in.hasT[i] && (e = viewFromPack(V + (2 + i) * VIEW_N, in.t[i], 2 + i))) return e;
  DblIn d; d.set = true; d.aiSlot = (int)D[0]; d.partnerMove = (int)D[1]; d.partnerMoveIsThisTurn = D[2]; d.partnerDead = D[3]; d.nDead = (int)D[4]; d.deadTypes[0] = (int)D[5]; d.deadTypes[1] = (int)D[6];
  d.hasBattlers = D[7]; if (D[7]) { d.bMe = (int)D[8]; d.bPartner = (int)D[9]; d.bT[0] = (int)D[10]; d.bT[1] = (int)D[11]; }
  if ((e = stateFromPack(S, in.base)) || (e = stateFromPack(S + STATE_N, in.st[0])) || (e = stateFromPack(S + 2 * STATE_N, in.st[1]))) return e; in.base.dbl = in.st[0].dbl = in.st[1].dbl = d; return nullptr;
}
// aiScoreDoubles(views: Float64Array(4 x VIEW_N: ai, partner, target 0, target 1), mask (1 partner, 2 target 0, 4 target 1 present), states: Float64Array(3 x
//   STATE_N: no target, as target 0 / 1 sees it), dbl: Float64Array(DBL_N), out: Float64Array(64), flags & 1: look up / store) -> 0 computed, 3 found, 1 refused
//   out = [n, leaves (negative: past the JS's outcome limit), then per pick: move id, target (-1 none, 0 / 1, 2 the ally), probability, score]; out[52 + 2s] = the HP box of view s
napi_value ScoreDoublesE(napi_env env, napi_callback_info info) {
  size_t argc = 6; napi_value argv[6]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t n0, n1, n2, n3; double* V = f64(env, argv[0], &n0); int32_t mask = 0, flags = 0; napi_get_value_int32(env, argv[1], &mask); double* S = f64(env, argv[2], &n1); double* D = f64(env, argv[3], &n2); double* O = f64(env, argv[4], &n3);
  if (argc > 5) napi_get_value_int32(env, argv[5], &flags);
  if (!V || !S || !D || !O || n0 < 4 * VIEW_N || n1 < 3 * STATE_N || n2 < 16 || n3 < 64) { napi_throw_type_error(env, nullptr, "aiScoreDoubles: arguments"); return nullptr; }
  DScoreIn in; if (const char* e = doublesFromPack(V, mask, S, D, in)) { WHY = e; return retInt(env, 1); }
  const AMon* vs[4] = {&in.ai, in.hasPartner ? &in.partner : nullptr, in.hasT[0] ? &in.t[0] : nullptr, in.hasT[1] ? &in.t[1] : nullptr}; int hp[4]; for (int i = 0; i < 4; i++) hp[i] = vs[i] ? vs[i]->c.hp_ : 0;
  std::vector<double> key; if (flags & 1) { key.assign(V, V + 4 * VIEW_N); for (int i = 0; i < 4; i++) key[(size_t)i * VIEW_N + 30] = 0; key.push_back(mask); key.insert(key.end(), S, S + 3 * STATE_N); key.insert(key.end(), D, D + 16);
    int box[2 * HP_SOURCES]; if (boxGet(BOXD, key, hp, 4, O, 50, box)) { for (int i = 0; i < 8; i++) O[52 + i] = box[i]; return retInt(env, 3); } }
  HPTrack T; for (int i = 0; i < 4; i++) if (vs[i]) trackInit(T, i, *vs[i]); else T.lo[i] = T.hi[i] = 0;
  Bail b; DScoreOut r; bool ok; { TrackScope ts(&T); ok = scoreMovesDoublesExact(b, in, r); } if (!ok) { WHY = b.why ? b.why : "refused"; return retInt(env, 1); }
  for (int i = 0; i < 64; i++) O[i] = 0; O[0] = r.n; O[1] = (double)(r.lazy ? -r.leaves : r.leaves); for (int i = 0; i < r.n; i++) { O[2 + 4 * i] = r.pick[i].move; O[3 + 4 * i] = r.pick[i].target; O[4 + 4 * i] = r.pick[i].p; O[5 + 4 * i] = r.pick[i].score; }
  for (int i = 0; i < 4; i++) { O[52 + 2 * i] = T.lo[i]; O[53 + 2 * i] = T.hi[i]; }
  if (flags & 1) boxPut(BOXD, key, T, 4, O, 50);
  return retInt(env, 0);
}
// aiSwitchInBox(cands: Float64Array(n x VIEW_N), n, player, field, opts, out: Float64Array(24), flags[, partner view]) -> 0 computed, 3 found, 1 refused
//   out[0..5] = probsByIndex; out[8 + 2s], out[9 + 2s] = the HP box of source s (the candidates 0..n-1, then the player at s = n, the partner at n + 1)
napi_value SwitchInBoxE(napi_env env, napi_callback_info info) {
  size_t argc = 8; napi_value argv[8]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  size_t nc = 0, np = 0, nf = 0, no = 0, nout = 0; int32_t n = 0, flags = 0;
  double* C = f64(env, argv[0], &nc); napi_get_value_int32(env, argv[1], &n); double* P = f64(env, argv[2], &np); double* F = f64(env, argv[3], &nf);
  double* Op = f64(env, argv[4], &no); double* O = f64(env, argv[5], &nout); if (argc > 6) napi_get_value_int32(env, argv[6], &flags);
  if (!C || !P || !F || !Op || !O || n < 1 || n > 6 || nc < (size_t)n * VIEW_N || np < VIEW_N || nf < AFIELD_N || no < 5 || nout < 24) { napi_throw_type_error(env, nullptr, "aiSwitchInBox: arguments"); return nullptr; }
  std::vector<AMon> cs(n); AMon p; SwOpts o; const char* e;
  for (int i = 0; i < n; i++) if ((e = viewFromPack(C + (size_t)i * VIEW_N, cs[i], i))) { WHY = e; return retInt(env, 1); }
  if ((e = viewFromPack(P, p, n)) || (e = afieldFromPack(F, o.f))) { WHY = e; return retInt(env, 1); }
  o.movedFirst = (int)Op[0]; o.faintedAbility = (int)Op[1]; o.moldBreaker = (int)Op[2]; o.playerVol = (Vols)Op[3]; o.slotVol = (Vols)Op[4];
  AMon par; double* Q = nullptr; if (argc > 7) { napi_valuetype vt; napi_typeof(env, argv[7], &vt); if (vt == napi_object) { size_t nq = 0; Q = f64(env, argv[7], &nq); if (!Q || nq < VIEW_N) { napi_throw_type_error(env, nullptr, "aiSwitchInBox: partner"); return nullptr; }
    if ((e = viewFromPack(Q, par, n + 1))) { WHY = e; return retInt(env, 1); } o.partner = &par; } }
  if (n + (Q ? 2 : 1) > HP_SOURCES) { WHY = "candidates"; return retInt(env, 1); }
  const int ns = n + (Q ? 2 : 1); std::vector<double> key; int hp[HP_SOURCES]; for (int i = 0; i < n; i++) hp[i] = cs[i].c.hp_; hp[n] = p.c.hp_; if (Q) hp[n + 1] = par.c.hp_;
  if (flags & 1) { key.assign(C, C + (size_t)n * VIEW_N); for (int i = 0; i < n; i++) key[(size_t)i * VIEW_N + 30] = 0; key.insert(key.end(), P, P + VIEW_N); key[(size_t)n * VIEW_N + 30] = 0;
    key.insert(key.end(), F, F + AFIELD_N); key.insert(key.end(), Op, Op + 5); key.push_back(n); if (Q) { const size_t at = key.size(); key.insert(key.end(), Q, Q + VIEW_N); key[at + 30] = 0; }
    int box[2 * HP_SOURCES]; double tmp[16]; if (boxGet(BOXS, key, hp, ns, tmp, 6, box)) { for (int i = 0; i < 6; i++) O[i] = tmp[i]; for (int s = 0; s < ns; s++) { O[8 + 2 * s] = box[2 * s]; O[9 + 2 * s] = box[2 * s + 1]; } return retInt(env, 3); } }
  HPTrack T; for (int i = 0; i < n; i++) trackInit(T, i, cs[i]); trackInit(T, n, p); if (Q) trackInit(T, n + 1, par);
  Bail b; SwOut r; bool ok; { TrackScope ts(&T); ok = switchInExact(b, cs, p, o, r); }
  if (!ok) { WHY = b.why ? b.why : "refused"; return retInt(env, 1); }
  for (int i = 0; i < 6; i++) O[i] = i < n ? r.byIndex[i] : 0;
  for (int s = 0; s < ns; s++) { O[8 + 2 * s] = T.lo[s]; O[9 + 2 * s] = T.hi[s]; }
  if (flags & 1) boxPut(BOXS, key, T, ns, O, 6);
  return retInt(env, 0);
}
// ---------------------------------------------------------------- fromBattle.h's checks (engine/js/aibattle.js)
// one view / state field against the other: "" when every field is the same, else the first one that differs
std::string viewDiff(const AMon& a, const AMon& b) {
  char t[200]; auto D = [&](const char* w, double x, double y) { snprintf(t, sizeof t, "%s: %g (from the battle) != %g (the JS view)", w, x, y); return std::string(t); };
#define CK(f) if ((double)(a.f) != (double)(b.f)) return D(#f, (double)(a.f), (double)(b.f));
  CK(c.name) CK(c.ntypes) CK(c.types[0]) CK(c.types[1]) CK(c.weightkg) CK(c.level) CK(c.gender) CK(c.ability) CK(c.abilityOn) CK(c.isDynamaxed) CK(c.isSaltCure) CK(c.alliesFainted) CK(c.teraType)
  CK(c.item) CK(c.nature) CK(c.hp_) CK(c.status) CK(c.toxicCounter) CK(nsTypes) CK(sTypes[0]) CK(sTypes[1]) CK(sW) CK(sWdef) CK(sAb0) CK(sGender) CK(sGenderDef) CK(sBase) CK(wrapped) CK(nwTypes) CK(wTypes[0]) CK(wTypes[1])
  CK(hasTy) CK(nty) CK(nmoves) CK(meta.side) CK(meta.realBoosts) CK(meta.focusEnergy) CK(meta.laserFocus) CK(meta.itemOff) CK(meta.gender) CK(meta.retaliateBoost) CK(meta.movedFirst) CK(meta.slot)
  for (int i = 0; i < 6; i++) { CK(c.bs[i]) CK(c.ivs[i]) CK(c.evs[i]) CK(c.rawStats[i]) CK(c.stats[i]) CK(sBs[i]) } for (int i = 0; i < B_N; i++) CK(c.boosts[i])
  for (int i = 0; i < a.nmoves; i++) { CK(moves[i].calc) CK(moves[i].cat) if (a.moves[i].name != b.moves[i].name) return "a move's name"; }
  return "";
}
std::string fieldDiff(const AField& a, const AField& b) {
  char t[200]; auto D = [&](const char* w, double x, double y) { snprintf(t, sizeof t, "field %s: %g (from the battle) != %g (the JS state)", w, x, y); return std::string(t); };
  CK(doubles) CK(weather) CK(terrain) CK(trickRoom) CK(gravity) CK(magicRoom) CK(wonderRoom) CK(afterExplosion)
#define CS(s) CK(s.sr) CK(s.spikes) CK(s.toxicSpikes) CK(s.stickyWeb) CK(s.reflect) CK(s.lightScreen) CK(s.auroraVeil) CK(s.tailwind)
  CS(player) CS(ai) return "";
}
std::string stateDiff(const SState& a, const SState& b) {
  { std::string e = fieldDiff(a.f, b.f); if (!e.empty()) return e; }
  char t[200]; auto D = [&](const char* w, double x, double y) { snprintf(t, sizeof t, "state %s: %g (from the battle) != %g (the JS state)", w, x, y); return std::string(t); };
  CK(aiFirstTurn) CK(aiAteBerry) CK(aiLastMoveFailed) CK(lmfDefined) CK(playerAteBerry) CK(playerRecharging) CK(playerTruantLoafing) CK(aiLastMove) CK(playerLastMove) CK(nRevealed) CK(nAiUsed) CK(aiAlive) CK(playerAlive)
  CK(aiAliveDef) CK(playerAliveDef) CK(aiProtectCount) CK(aiVol) CK(plVol) CK(perishCount) CK(playerLocked) CK(playerEncored) CK(playerDisabled) CK(aiChoiceLocked) CK(nPlayerPP) CK(aiStockpile) CK(aiUsedItem) CK(aiWish) CK(benchIsArray)
  for (int i = 0; i < 8; i++) CK(revealed[i]) for (int i = 0; i < 4; i++) { CK(aiUsed[i]) CK(playerPP[i]) }
  return "";
}
#undef CK
#undef CS
bool battleArgs(napi_env env, napi_value st, napi_value iv, rnb::Battle& b, AiExtra& x, std::string& err) {   // (state JSON, Float64Array(72) IVs by mon ref)
  if (!initFromBattle(&err)) return false; json::Value v; try { v = json::parse(argStr(env, st)); } catch (std::exception& e) { err = e.what(); return false; }
  if (!rnb::stateFromJson(b, v, &err)) return false;
  if (b.requestState == rnb::RQ_MOVE) for (int s = 0; s < 2; s++) if (b.side[s].reqMove) rnb::fillMoveRequest(b, s);   // (the request's moves are not in the JSON)
  if (b.requestState == rnb::RQ_MOVE) for (int s = 0; s < 2; s++) { const json::Value& qs = v["sides"][s]["reqs"];   // (aibattle.js --any: the JS request itself)
    for (size_t p = 0; p < qs.size(); p++) { const json::Value& q = qs[p]; if (q.isNull()) continue; rnb::Side::Req& rq = b.side[s].req[p]; const json::Value& sl = q["slots"]; rq.locked = q["locked"].truthy(); rq.lockedMove = (rnb::MoveId)q["lockedMove"].int_or(0);
      rq.nMoves = (uint8_t)sl.size(); for (size_t k = 0; k < sl.size(); k++) rq.slot[k] = (int8_t)sl[k].int_or(-1); rq.trapped = q["trapped"].truthy(); rq.canMega = q["canMega"].truthy(); } }
  if (b.requestState == rnb::RQ_SWITCH) for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int r = b.activeRef(s, p); b.side[s].req[p].force = b.side[s].reqForceSwitch && r >= 0 && b.M(r).switchFlag; }
  size_t n = 0; double* I = f64(env, iv, &n); if (!I || n < 72) { err = "IVs"; return false; }
  for (int r = 0; r < 12; r++) for (int s = 0; s < 6; s++) x.ivs[r][s] = (int8_t)I[r * 6 + s]; return true;
}
// aiBattleMove(state, ivs, ai, player: VIEW_N, st: STATE_N, bench: n x VIEW_N, n, out: Float64Array(32)) -> [what differs ('' = nothing), what is refused ('' = nothing)]
//   the inputs aiMoveDecision builds from the engine battle against the packed JS ones; out = [nMoves, mega, move x4, sw x6, box lo/hi...]
napi_value two(napi_env env, const std::string& a, const std::string& b) { napi_value r; napi_create_array_with_length(env, 2, &r); napi_set_element(env, r, 0, str(env, a)); napi_set_element(env, r, 1, str(env, b)); return r; }
napi_value BattleMoveE(napi_env env, napi_callback_info info) {
  size_t argc = 8; napi_value argv[8]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  static thread_local rnb::Battle b; AiExtra x; std::string err; if (!battleArgs(env, argv[0], argv[1], b, x, err)) { napi_throw_error(env, nullptr, err.c_str()); return nullptr; }
  double *A = f64(env, argv[2], nullptr), *B = f64(env, argv[3], nullptr), *S = f64(env, argv[4], nullptr), *C = f64(env, argv[5], nullptr), *O = f64(env, argv[7], nullptr); int32_t n = 0; napi_get_value_int32(env, argv[6], &n);
  AMon a, p; SState st; std::vector<AMon> bench(n); const char* e;
  if ((e = viewFromPack(A, a, 0)) || (e = viewFromPack(B, p, 1)) || (e = stateFromPack(S, st))) return two(env, std::string("pack: ") + e, "");
  for (int i = 0; i < n; i++) if ((e = viewFromPack(C + (size_t)i * VIEW_N, bench[i], 2 + i))) return two(env, std::string("pack: ") + e, "");
  MoveDecision d; const char* why = nullptr; HPTrack T; const bool ok = aiMoveDecision(b, x, d, &why, &T);
  MoveInputs in; const char* w2 = nullptr; std::string df; if (!moveInputs(b, x, in, &w2)) df = std::string("inputs: ") + w2;
  if (df.empty() && !(df = viewDiff(in.ai, a)).empty()) df = "AI view " + df;
  if (df.empty() && !(df = viewDiff(in.player, p)).empty()) df = "player view " + df;
  if (df.empty()) df = stateDiff(in.st, st);
  if (df.empty() && (int)in.bench.size() != n) df = "bench size";
  for (int i = 0; df.empty() && i < n; i++) if (!(df = viewDiff(in.bench[i], bench[i])).empty()) df = "bench view " + df;
  O[0] = d.nMoves; O[1] = d.mega; for (int i = 0; i < 4; i++) O[2 + i] = d.move[i]; for (int i = 0; i < 6; i++) O[6 + i] = d.sw[i]; O[12] = T.lo[0]; O[13] = T.hi[0]; O[14] = T.lo[1]; O[15] = T.hi[1];
  return two(env, df, ok ? "" : why);
}
// aiBattleSend(state, ivs, foe (mon ref, -1 = the active one), cands: n x VIEW_N, n, player: VIEW_N, field, opts, out: Float64Array(6)) -> [difference, refused]; out[t] = P(team index t)
napi_value BattleSendE(napi_env env, napi_callback_info info) {
  size_t argc = 9; napi_value argv[9]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  static thread_local rnb::Battle b; AiExtra x; std::string err; if (!battleArgs(env, argv[0], argv[1], b, x, err)) { napi_throw_error(env, nullptr, err.c_str()); return nullptr; }
  int32_t foe = -1; napi_get_value_int32(env, argv[2], &foe); double* O = f64(env, argv[8], nullptr);
  SendDecision d; const char* why = nullptr; const bool ok = aiSendDecision(b, x, foe, d, &why); for (int i = 0; i < 6; i++) O[i] = d.to[i];
  return two(env, "", ok ? "" : why);
}
// doubles: the memory as Float64Array(9): [types of the last mon in AI slot 1 (n, 3 engine type ids), of slot 2, megaSeen mask]
void memArg(const double* M, AiMem& m) { for (int i = 0; i < 2; i++) { m.nLast[i] = (uint8_t)M[4 * i]; for (int k = 0; k < 3; k++) m.lastTypes[i][k] = (uint8_t)M[4 * i + 1 + k]; } m.megaSeen = (uint16_t)M[8]; }
void memOut(double* M, const AiMem& m) { for (int i = 0; i < 2; i++) { M[4 * i] = m.nLast[i]; for (int k = 0; k < 3; k++) M[4 * i + 1 + k] = m.lastTypes[i][k]; } M[8] = m.megaSeen; }
void slotOut(const SlotDecision& d, const HPTrack& T, double* O) { O[0] = d.n; O[1] = d.mega; O[2] = d.lazy; for (int i = 0; i < d.n; i++) { double* q = O + 4 + 6 * i; const SlotPick& k = d.pick[i]; q[0] = k.kind; q[1] = k.entry; q[2] = k.loc; q[3] = k.team; q[4] = k.p; q[5] = k.move; } for (int s = 0; s < HP_SOURCES; s++) { O[112 + 2 * s] = T.lo[s]; O[113 + 2 * s] = T.hi[s]; } }
std::string slotDiff(const DScoreIn& a, const double* V, int mask, const double* S, const double* D) {   // the inputs built from the battle against the packed JS ones
  DScoreIn w; const char* e = doublesFromPack(V, mask, S, D, w); if (e) return std::string("pack: ") + e; std::string r;
  if (!(r = viewDiff(a.ai, w.ai)).empty()) return "AI view " + r; if (a.hasPartner != w.hasPartner) return "partner"; if (a.hasPartner && !(r = viewDiff(a.partner, w.partner)).empty()) return "partner view " + r;
  for (int i = 0; i < 2; i++) { if (a.hasT[i] != w.hasT[i]) return "targets"; if (a.hasT[i] && !(r = viewDiff(a.t[i], w.t[i])).empty()) return "target view " + r; }
  if (!(r = stateDiff(a.base, w.base)).empty()) return "base " + r; for (int i = 0; i < 2; i++) if (!(r = stateDiff(a.st[i], w.st[i])).empty()) return "target " + std::to_string(i + 1) + " " + r;
  const DblIn &x = a.base.dbl, &y = w.base.dbl; if (x.partnerMove != y.partnerMove || x.partnerMoveIsThisTurn != y.partnerMoveIsThisTurn) return "partner move " + std::to_string(x.partnerMove) + " " + std::to_string(y.partnerMove);
  if (x.partnerDead != y.partnerDead || x.nDead != y.nDead || (x.nDead > 0 && x.deadTypes[0] != y.deadTypes[0]) || (x.nDead > 1 && x.deadTypes[1] != y.deadTypes[1])) return "dead partner";
  if (x.aiSlot != y.aiSlot || x.hasBattlers != y.hasBattlers || (x.hasBattlers && (x.bMe != y.bMe || x.bPartner != y.bPartner || x.bT[0] != y.bT[0] || x.bT[1] != y.bT[1]))) return "battler ids"; return "";
}
// aiBattleSlot(state, ivs, mem (updated), slot, prev: [move id, team], who: 0 the AI, 1 the tag partner, V, mask (-1: nothing to compare), S, D, out: Float64Array(128), before: 1 = run aiBeforeDecision / aiBeforePartner first, 2 = aiNoteRequest too) -> [difference, refused]
// out = [n, mega, lazy, -, then (kind, entry, loc, team, p, engine move id) each; 112: box lo / hi]; prev[0]: slot 1's engine move id
napi_value BattleSlotE(napi_env env, napi_callback_info info) {
  size_t argc = 12; napi_value argv[12]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  static thread_local rnb::Battle b; AiExtra x; std::string err; if (!battleArgs(env, argv[0], argv[1], b, x, err)) { napi_throw_error(env, nullptr, err.c_str()); return nullptr; }
  double *MM = f64(env, argv[2], nullptr), *PV = f64(env, argv[4], nullptr), *V = f64(env, argv[6], nullptr), *Q = f64(env, argv[8], nullptr), *D = f64(env, argv[9], nullptr), *O = f64(env, argv[10], nullptr);
  int32_t slot = 0, who = 0, mask = 0, before = 0; napi_get_value_int32(env, argv[3], &slot); napi_get_value_int32(env, argv[5], &who); napi_get_value_int32(env, argv[7], &mask); napi_get_value_int32(env, argv[11], &before);
  AiMem m; memArg(MM, m); if (before & 2) aiNoteRequest(b, m); if (before & 1) { if (who) aiBeforePartner(b); else aiBeforeDecision(b); } SlotPrev pv; pv.move = (rnb::MoveId)PV[0]; pv.team = (int)PV[1];
  SlotDecision d; const char* why = nullptr; HPTrack T; const bool ok = who ? aiPartnerDecision(b, x, d, &why, &T) : aiSlotDecision(b, x, m, slot, pv, d, &why, &T); std::string df;
  if (mask >= 0) { SlotInputs in; const char* w2 = nullptr; if (!(who ? partnerInputs(b, x, in, &w2) : slotInputs(b, x, m, slot, pv, in, &w2))) df = std::string("inputs: ") + w2; else df = slotDiff(in.score, V, mask, Q, D); }
  slotOut(d, T, O); if (!who && ok && d.n) { const SlotPrev nx = aiSlotChosen(b, m, slot, d, d.pick[0]); (void)nx; } memOut(MM, m); return two(env, df, ok ? "" : why);
}
// aiBattleSlotSend(state, ivs, slot, used mask, pend: [ref, ref], who (0 AI, 1 partner in party order, 2 partner by score), out: Float64Array(32)) -> [difference, refused]; out = [pass, P(team index) x6, n candidates, box lo / hi...]
napi_value BattleSlotSendE(napi_env env, napi_callback_info info) {
  size_t argc = 7; napi_value argv[7]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  static thread_local rnb::Battle b; AiExtra x; std::string err; if (!battleArgs(env, argv[0], argv[1], b, x, err)) { napi_throw_error(env, nullptr, err.c_str()); return nullptr; }
  int32_t slot = 0, used = 0, who = 0; napi_get_value_int32(env, argv[2], &slot); napi_get_value_int32(env, argv[3], &used); napi_get_value_int32(env, argv[5], &who); double *PD = f64(env, argv[4], nullptr), *O = f64(env, argv[6], nullptr); const int pend[2] = {(int)PD[0], (int)PD[1]};
  SlotSend d; const char* why = nullptr; HPTrack T; const bool ok = who ? aiPartnerSend(b, x, who == 2, (uint8_t)used, d, &why, &T) : aiSlotSend(b, x, slot, (uint8_t)used, pend, d, &why, &T);
  O[0] = d.pass; for (int i = 0; i < 6; i++) O[1 + i] = d.to[i]; O[7] = d.nCand; for (int s = 0; s < HP_SOURCES; s++) { O[8 + 2 * s] = T.lo[s]; O[9 + 2 * s] = T.hi[s]; } return two(env, "", ok ? "" : why);
}
// aiVolNames() -> the names behind the volatile bits (aivol.h), for engine/js/aipack.js's check of its own list
napi_value VolNamesE(napi_env env, napi_callback_info) { std::string s; for (int i = 0; i < VB_COUNT; i++) { if (i) s += ' '; s += AI_VOL_NAMES[i]; } return str(env, s); }
// aiBoxInfo(out: Float64Array(10)) -> [M lookups, hits, stores, entries, clears, S lookups, hits, stores, entries, clears]; aiBoxClear()
napi_value BoxInfoE(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr); size_t n = 0; double* O = f64(env, argv[0], &n);
  if (!O || n < 10) { napi_throw_type_error(env, nullptr, "aiBoxInfo: arguments"); return nullptr; }
  BoxStore* SS[2] = {&BOXM, &BOXS}; for (int k = 0; k < 2; k++) { std::lock_guard<std::mutex> g(SS[k]->mu); O[5 * k] = SS[k]->lookups; O[5 * k + 1] = SS[k]->hits; O[5 * k + 2] = SS[k]->stores; O[5 * k + 3] = (double)SS[k]->entries; O[5 * k + 4] = SS[k]->clears; }
  return retInt(env, 0);
}
napi_value BoxClearE(napi_env env, napi_callback_info) { BoxStore* SS[3] = {&BOXM, &BOXS, &BOXD}; for (BoxStore* S : SS) { std::lock_guard<std::mutex> g(S->mu); S->map.clear(); S->entries = 0; S->bytes = 0; } return retInt(env, 0); }
// the two stores' bytes (process-wide), for the server's memory guard
napi_value BoxMemE(napi_env env, napi_callback_info) { size_t b = 0; BoxStore* SS[3] = {&BOXM, &BOXS, &BOXD}; for (BoxStore* S : SS) { std::lock_guard<std::mutex> g(S->mu); b += S->bytes; } napi_value r; napi_create_double(env, (double)b, &r); return r; }
}  // namespace
void registerAI(napi_env env, napi_value exports) {
  napi_property_descriptor d[] = {{"aiLoad", nullptr, Load, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiCalc", nullptr, CalcE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiWhy", nullptr, Why, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiScoreDoubles", nullptr, ScoreDoublesE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiForceLazy", nullptr, ForceLazyE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiViewDamage", nullptr, ViewDamageE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiScoreMoves", nullptr, ScoreMovesE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiSwitchIn", nullptr, SwitchInE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiScoreMovesBox", nullptr, ScoreMovesBoxE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiSwitchInBox", nullptr, SwitchInBoxE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiBoxInfo", nullptr, BoxInfoE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiBoxClear", nullptr, BoxClearE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiBoxMem", nullptr, BoxMemE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiBattleMove", nullptr, BattleMoveE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiBattleSend", nullptr, BattleSendE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiBattleSlot", nullptr, BattleSlotE, nullptr, nullptr, nullptr, napi_default, nullptr}, {"aiBattleSlotSend", nullptr, BattleSlotSendE, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"aiVolNames", nullptr, VolNamesE, nullptr, nullptr, nullptr, napi_default, nullptr}};
  napi_define_properties(env, exports, sizeof d / sizeof d[0], d);
}
