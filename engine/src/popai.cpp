// The fight player's AI (pop.h): one draw from the trainer AI's exact odds (ai/fromBattle.h) at each of its requests
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "pop.h"
#include "ai/fromBattle.h"
namespace rnb {
static ai::AiExtra X;   // the sets' IVs (popIvs): set before a step, only read while it runs
uint64_t popFieldHash(uint64_t h, const Battle& b) { h ^= (uint64_t)b.terrain * 0x9E3779B97F4A7C15ull; return h ^ (uint64_t)(uint16_t)b.terrainState.duration * 0xC2B2AE3D27D4EB4Full; }
const char* popAiInit() { static std::string err; static bool ok = ai::initFromBattle(&err); return ok ? nullptr : err.c_str(); }
void popIvs(const int8_t* v) { memcpy(X.ivs, v, 72); }
static int posOf(const Side& s, int team) { for (int i = 0; i < s.n; i++) if (s.pokemon[i] == team) return i + 1; return 0; }
const char* popAiChoose(Battle& b, AiMem&, const char* ours, double u, char* out, int cap, RunHooks&) {
  static const bool UNI = getenv("RNB_PROVE_UNIFORM_AI") && !strcmp(getenv("RNB_PROVE_UNIFORM_AI"), "1");   // tests: every choice equally likely (prove.js UNIAI)
  if (UNI) { const Side& s = b.side[1]; int o[12], n = 0; if (b.dbl()) return "doubles";
    if (s.reqForceSwitch) { for (int i = 0; i < s.n; i++) { const Mon& m = s.team[s.pokemon[i]]; if (m.hp > 0 && !m.isActive) o[n++] = i + 1; } if (!n) return "no send-in"; snprintf(out, cap, "switch %d", o[(int)(u * n)]); return nullptr; }
    const Side::Req& r = s.req[0]; const Mon& m = b.M(b.activeRef(1)); if (r.locked) { snprintf(out, cap, "move 1"); return nullptr; }
    for (int i = 0; i < r.nMoves; i++) if (r.slot[i] < 0 || (!m.moves[r.slot[i]].disabled && m.moves[r.slot[i]].pp > 0)) o[n++] = i + 1; if (!n) return "no move"; snprintf(out, cap, "move %d", o[(int)(u * n)]); return nullptr; }
  const Side& s = b.side[1]; if (b.dbl()) return "the doubles AI"; const char* why = nullptr;
  if (s.reqForceSwitch) { int foe = -1; if (ours && !strncmp(ours, "switch ", 7)) foe = b.side[0].pokemon[atoi(ours + 7) - 1];
    ai::SendDecision d; if (!ai::aiSendDecision(b, X, foe, d, &why)) return why ? why : "the AI's send-in"; double tot = 0; for (double p : d.to) tot += p; double x = u * tot; int t = -1; for (int i = 0; i < 6; i++) if (d.to[i] > 0) { t = i; x -= d.to[i]; if (x < 0) break; }
    if (t < 0) return "no send-in"; snprintf(out, cap, "switch %d", posOf(s, t)); return nullptr; }
  ai::MoveDecision d; if (!ai::aiMoveDecision(b, X, d, &why)) return why ? why : "the AI's move"; double tot = 0; for (int i = 0; i < d.nMoves; i++) tot += d.move[i]; for (double p : d.sw) tot += p;
  double x = u * tot; int k = -1; for (int i = 0; i < d.nMoves + 6; i++) { const double p = i < d.nMoves ? d.move[i] : d.sw[i - d.nMoves]; if (p > 0) { k = i; x -= p; if (x < 0) break; } }
  if (k < 0) return "no move"; if (k < d.nMoves) snprintf(out, cap, "move %d%s", k + 1, d.mega ? " mega" : ""); else snprintf(out, cap, "switch %d", posOf(s, k - d.nMoves)); return nullptr;
}
}
