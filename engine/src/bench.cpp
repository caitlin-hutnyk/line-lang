// Native benchmark: engine/build/workload.json (from js/bench.js --dump) -> steps per second, restore = struct copy. Profile with `sample`.
//   build/bench <dex.json> <workload.json> [passes]
#include <chrono>
#include <cstdio>
#include <fstream>
#include <sstream>
#include "core.h"
#include "json.h"
namespace rnb { bool stateFromJson(Battle& b, const json::Value& v, std::string* err); }
using namespace rnb;
int main(int argc, char** argv) {
  if (argc < 3) { fprintf(stderr, "usage: bench dex.json workload.json [passes]\n"); return 2; }
  std::string err; if (!loadDex(argv[1], &err)) { fprintf(stderr, "%s\n", err.c_str()); return 1; }
  std::ifstream f(argv[2]); std::stringstream ss; ss << f.rdbuf(); json::Value w = json::parse(ss.str());
  int passes = argc > 3 ? atoi(argv[3]) : 50;
  struct Step { Battle st; std::vector<std::pair<int, std::string>> ch; std::vector<int16_t> tape; };
  std::vector<Step> steps(w.size());
  for (size_t i = 0; i < w.size(); i++) { if (!stateFromJson(steps[i].st, w[i]["st"], &err)) { fprintf(stderr, "state %zu: %s\n", i, err.c_str()); return 1; }
    for (size_t k = 0; k < w[i]["choices"].size(); k++) steps[i].ch.emplace_back(w[i]["choices"][k][0].int_or(0), w[i]["choices"][k][1].str_or(""));
    for (size_t k = 0; k < w[i]["tape"].size(); k++) steps[i].tape.push_back((int16_t)w[i]["tape"][k].int_or(0)); }
  static Battle b; long errors = 0;
  auto t0 = std::chrono::steady_clock::now();
  for (int p = 0; p < passes; p++) for (auto& s : steps) {
    b = s.st; Tape tape; tape.vals = s.tape.data(); tape.nvals = (int)s.tape.size(); tape.record = false; b.tape = &tape;
    for (auto& c : s.ch) { if (b.ended || b.errors) break; if (!b.choose(c.first, c.second.c_str())) break; }
    errors += b.errors != 0;
  }
  double ns = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - t0).count();
  long n = (long)passes * steps.size();
  printf("%ld steps in %.1f ms: %.2f us/step, %.0f steps/s (state %zu B, %ld with engine errors)\n", n, ns / 1e6, ns / 1e3 / n, n / (ns / 1e9), sizeof(Battle), errors);
}
