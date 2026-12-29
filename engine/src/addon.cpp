// Node-API binding. JSON in / JSON out for the differential harness; a native loop for the benchmark.
//   load(dexJsonPath)                                   -> true (throws on error)
//   run(stateJson, choicesJson, tapeJson, trace, fullLog) -> resultJson {state, dice:[[kind,n,w0,v]...], trace, errors, unsupported, tapeLeft,
//                                                          log: the LOG / LOGX record stream (fullLog: hooked like a --tree replay, dice from the tape)}
//   capability(abilities[], items[], moves[])           -> problems[]
//   bench(stateJson, choicesJson, tapeJson, iterations) -> {ns, turns, perTurnNs}
#include <node_api.h>
#include <chrono>
#include <cstring>
#include <mutex>
#include <string>
#include "core.h"
#include "json.h"
#include "hooks.h"

namespace rnb {
bool stateFromJson(Battle& b, const json::Value& v, std::string* err);
json::Value stateToJson(const Battle& b, bool withOrder);
std::vector<std::string> capabilityProblems(const std::vector<int>& species, const std::vector<int>& abilities, const std::vector<int>& items, const std::vector<int>& moves);
}
using namespace rnb;
void registerChecker(napi_env env, napi_value exports);   // checker.cpp
void registerPop(napi_env env, napi_value exports);       // pop.cpp (the native fight player)
void registerAI(napi_env env, napi_value exports);        // ai/ai_addon.cpp (the native AI)

static std::string argStr(napi_env env, napi_value v) { size_t n = 0; napi_get_value_string_utf8(env, v, nullptr, 0, &n); std::string s(n, '\0'); napi_get_value_string_utf8(env, v, &s[0], n + 1, &n); return s; }
static napi_value str(napi_env env, const std::string& s) { napi_value r; napi_create_string_utf8(env, s.data(), s.size(), &r); return r; }
static napi_value fail(napi_env env, const std::string& m) { napi_throw_error(env, nullptr, m.c_str()); return nullptr; }
static const char* KN[] = {"roll", "sec", "chance", "die"};

static napi_value Load(napi_env env, napi_callback_info info) {   // once per process (worker threads share the dex and the handler registry)
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  static std::mutex mu; static bool loaded = false; std::lock_guard<std::mutex> lk(mu);
  if (!loaded) { std::string err; if (!loadDex(argStr(env, argv[0]), &err)) return fail(env, err); loaded = true; }
  napi_value t; napi_get_boolean(env, true, &t); return t;
}
// apply the recorded choices in order; stops early on a refused choice or an engine error
static int applyChoices(Battle& b, const json::Value& ch) {
  int applied = 0;
  for (size_t i = 0; i < ch.size(); i++) {
    int s = ch[i][0].int_or(0); std::string c = ch[i][1].str_or("");
    if (b.ended || b.errors) break;
    if (!b.choose(s, c.c_str())) { b.errors++; if (!b.unsupported) b.unsupported = "choice refused by the engine"; break; }
    applied++;
  }
  return applied;
}
// the dice of a hooked run from the tape (Battle::draw without hooks)
static int tapeDie(RunHooks*, Battle& b, int kind, int n, int a, int bb) {
  float w0 = kind == DK_CHANCE ? (float)a / (float)bb : kind == DK_SEC ? (a < 0 ? 0.11f : a / 100.0f) : -1.0f;
  return b.tape->next((DieKind)kind, n, w0);
}
static napi_value Run(napi_env env, napi_callback_info info) {
  size_t argc = 5; napi_value argv[5]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  json::Value st, ch, tp;
  try { st = json::parse(argStr(env, argv[0])); ch = json::parse(argStr(env, argv[1])); tp = json::parse(argStr(env, argv[2])); } catch (std::exception& e) { return fail(env, e.what()); }
  bool trace = false; if (argc > 3) napi_get_value_bool(env, argv[3], &trace);
  static Battle b; std::string err;
  if (!stateFromJson(b, st, &err)) return fail(env, "state: " + err);
  std::vector<int16_t> vals; for (size_t i = 0; i < tp.size(); i++) vals.push_back((int16_t)tp[i].int_or(0));
  Tape tape; tape.vals = vals.data(); tape.nvals = (int)vals.size(); b.tape = &tape;
  std::string tr; if (trace) b.trace = &tr;
  bool full = false; if (argc > 4) napi_get_value_bool(env, argv[4], &full);
  static std::vector<int32_t> lbuf; RunHooks hk;
  if (full) { lbuf.assign(1 << 16, 0); hk.out = lbuf.data(); hk.cap = (int)lbuf.size() - 1; hk.fullLog = true; hk.n1 = b.side[0].n; hk.die = tapeDie; b.hooks = &hk; }
  int applied = applyChoices(b, ch);
  b.tape = nullptr; b.trace = nullptr; b.hooks = nullptr;
  json::Value out = json::Value::obj();
  out.set("state", stateToJson(b, false));
  json::Value dice = json::Value::arr();
  for (auto& r : tape.rec) { json::Value d = json::Value::arr(); d.push(json::Value::str(KN[r.kind])); d.push(json::Value::num(r.n)); d.push(r.w0 < 0 ? json::Value::null() : json::Value::num(std::round(r.w0 * 1e6) / 1e6)); d.push(json::Value::num(r.v)); dice.push(d); }
  out.set("dice", dice); out.set("applied", json::Value::num(applied)); out.set("errors", json::Value::num(b.errors));
  out.set("unsupported", json::Value::str(b.unsupported ? b.unsupported : "")); out.set("tapeExhausted", json::Value::boolean(tape.exhausted));
  if (trace) out.set("trace", json::Value::str(tr));
  if (full) { json::Value lg = json::Value::arr(); for (int i = 0; i < hk.len; i++) lg.push(json::Value::num(lbuf[i])); lg.push(json::Value::num(O_END)); out.set("log", lg); out.set("logOverflow", json::Value::boolean(hk.overflow)); }
  return str(env, json::dump(out));
}
static std::vector<int> intList(napi_env env, napi_value arr) {
  std::vector<int> v; uint32_t n = 0; napi_get_array_length(env, arr, &n);
  for (uint32_t i = 0; i < n; i++) { napi_value e; napi_get_element(env, arr, i, &e); v.push_back(0); std::string s = argStr(env, e);
    // ids by name
    v.back() = 0; (void)s; }
  return v;
}
static int idOf(const std::vector<std::string>& ids, const std::string& s) { auto it = std::lower_bound(ids.begin(), ids.end(), s); return (it != ids.end() && *it == s) ? (int)(it - ids.begin()) + 1 : 0; }
namespace rnb { std::vector<std::string> volatileProblems(const std::vector<std::string>& ids); }
static napi_value CapabilityVolatiles(napi_env env, napi_callback_info info) {   // capabilityVolatiles([volatile ids]) -> problems (a snapshot's volatiles)
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::vector<std::string> ids; uint32_t n = 0; napi_get_array_length(env, argv[0], &n);
  for (uint32_t i = 0; i < n; i++) { napi_value e; napi_get_element(env, argv[0], i, &e); ids.push_back(argStr(env, e)); }
  auto probs = rnb::volatileProblems(ids);
  napi_value arr; napi_create_array_with_length(env, probs.size(), &arr);
  for (size_t i = 0; i < probs.size(); i++) napi_set_element(env, arr, (uint32_t)i, str(env, probs[i]));
  return arr;
}
static napi_value Capability(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  auto names = [&](napi_value arr) { std::vector<std::string> v; uint32_t n = 0; napi_get_array_length(env, arr, &n); for (uint32_t i = 0; i < n; i++) { napi_value e; napi_get_element(env, arr, i, &e); v.push_back(argStr(env, e)); } return v; };
  std::vector<int> ab, it, mv;
  std::vector<std::string> unknown;
  for (auto& s : names(argv[0])) { int i = idOf(DEX.abilityIds, s); if (!i && !s.empty()) unknown.push_back("ability " + s); ab.push_back(i); }
  for (auto& s : names(argv[1])) { int i = idOf(DEX.itemIds, s); if (!i && !s.empty()) unknown.push_back("item " + s); it.push_back(i); }
  for (auto& s : names(argv[2])) { int i = idOf(DEX.moveIds, s); if (!i) unknown.push_back("move " + s); mv.push_back(i); }
  auto probs = capabilityProblems({}, ab, it, mv);
  for (auto& u : unknown) probs.push_back("unknown " + u);
  napi_value arr; napi_create_array_with_length(env, probs.size(), &arr);
  for (size_t i = 0; i < probs.size(); i++) napi_set_element(env, arr, (uint32_t)i, str(env, probs[i]));
  return arr;
}
static napi_value Bench(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value argv[4]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  json::Value st, ch, tp;
  try { st = json::parse(argStr(env, argv[0])); ch = json::parse(argStr(env, argv[1])); tp = json::parse(argStr(env, argv[2])); } catch (std::exception& e) { return fail(env, e.what()); }
  int64_t iters = 0; napi_get_value_int64(env, argv[3], &iters);
  static Battle snap, b; std::string err; if (!stateFromJson(snap, st, &err)) return fail(env, "state: " + err);
  std::vector<int16_t> vals; for (size_t i = 0; i < tp.size(); i++) vals.push_back((int16_t)tp[i].int_or(0));
  std::vector<std::pair<int, std::string>> chs; for (size_t i = 0; i < ch.size(); i++) chs.emplace_back(ch[i][0].int_or(0), ch[i][1].str_or(""));
  Tape tape; tape.vals = vals.data(); tape.nvals = (int)vals.size(); tape.record = false;
  auto t0 = std::chrono::steady_clock::now(); int64_t ok = 0;
  for (int64_t k = 0; k < iters; k++) {
    b = snap; tape.pos = 0; tape.exhausted = false; b.tape = &tape;   // restore = struct copy
    for (auto& c : chs) { if (b.ended || b.errors) break; if (!b.choose(c.first, c.second.c_str())) break; }
    if (!b.errors) ok++;
  }
  auto ns = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - t0).count();
  json::Value out = json::Value::obj(); out.set("ns", json::Value::num((double)ns)); out.set("iterations", json::Value::num((double)iters)); out.set("ok", json::Value::num((double)ok));
  out.set("perRunNs", json::Value::num(iters ? (double)ns / iters : 0)); out.set("stateBytes", json::Value::num(sizeof(Battle)));
  return str(env, json::dump(out));
}
// registered snapshots: the integration shape (state stays in C++, a call carries only choices + dice)
static std::vector<Battle> REGS;
static napi_value Reg(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value argv[1]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  json::Value st; try { st = json::parse(argStr(env, argv[0])); } catch (std::exception& e) { return fail(env, e.what()); }
  REGS.emplace_back(); std::string err; if (!stateFromJson(REGS.back(), st, &err)) return fail(env, "state: " + err);
  napi_value r; napi_create_int32(env, (int32_t)REGS.size() - 1, &r); return r;
}
// runReg(id, [side, choice, side, choice...], Int16Array tape) -> dice used (negative on engine error)
static napi_value RunReg(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value argv[3]; napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t id = 0; napi_get_value_int32(env, argv[0], &id);
  static Battle b; b = REGS[id];
  void* data; size_t len; napi_typedarray_type tt; napi_value ab; size_t off;
  napi_get_typedarray_info(env, argv[2], &tt, &len, &data, &ab, &off);
  Tape tape; tape.vals = (const int16_t*)data; tape.nvals = (int)len; tape.record = false; b.tape = &tape;
  uint32_t n = 0; napi_get_array_length(env, argv[1], &n);
  char buf[32];
  for (uint32_t i = 0; i + 1 < n; i += 2) { napi_value e; int32_t s = 0; napi_get_element(env, argv[1], i, &e); napi_get_value_int32(env, e, &s);
    napi_get_element(env, argv[1], i + 1, &e); size_t l = 0; napi_get_value_string_utf8(env, e, buf, sizeof buf, &l);
    if (b.ended || b.errors || !b.choose(s, buf)) break; }
  b.tape = nullptr;
  napi_value r; napi_create_int32(env, b.errors ? -1 : tape.pos, &r); return r;
}
static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor d[] = {{"load", nullptr, Load, nullptr, nullptr, nullptr, napi_default, nullptr}, {"run", nullptr, Run, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"capability", nullptr, Capability, nullptr, nullptr, nullptr, napi_default, nullptr}, {"capabilityVolatiles", nullptr, CapabilityVolatiles, nullptr, nullptr, nullptr, napi_default, nullptr}, {"bench", nullptr, Bench, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"reg", nullptr, Reg, nullptr, nullptr, nullptr, napi_default, nullptr}, {"runReg", nullptr, RunReg, nullptr, nullptr, nullptr, napi_default, nullptr}};
  napi_define_properties(env, exports, 6, d);
  registerChecker(env, exports);
  registerPop(env, exports); registerAI(env, exports);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
