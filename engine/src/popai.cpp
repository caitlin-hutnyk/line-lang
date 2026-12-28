// The fight player's AI (pop.h). DEVELOPMENT STUB: legal choices, all equally likely, until ai/fromBattle.cpp is in.
#include <cstdio>
#include "pop.h"
namespace rnb {
uint64_t popFieldHash(uint64_t h, const Battle& b) { h ^= (uint64_t)b.terrain * 0x9E3779B97F4A7C15ull; return h ^ (uint64_t)(uint16_t)b.terrainState.duration * 0xC2B2AE3D27D4EB4Full; }
const char* popAiChoose(Battle& b, AiMem&, const char*, double u, char* out, int cap, RunHooks&) {
  const Side& s = b.side[1]; if (b.dbl()) return "doubles AI"; const char* L[12]; (void)L; int o[12], n = 0;
  if (s.reqForceSwitch) { for (int i = 0; i < s.n; i++) { const Mon& m = s.team[s.pokemon[i]]; if (m.hp > 0 && !m.isActive) o[n++] = i + 1; } if (!n) return "no send-in"; snprintf(out, cap, "switch %d", o[(int)(u * n)]); return nullptr; }
  const Side::Req& r = s.req[0]; const Mon& m = b.M(b.activeRef(1)); if (r.locked) { snprintf(out, cap, "move 1"); return nullptr; }
  for (int i = 0; i < r.nMoves; i++) if (r.slot[i] < 0 || (!m.moves[r.slot[i]].disabled && m.moves[r.slot[i]].pp > 0)) o[n++] = i + 1; if (!n) return "no move"; snprintf(out, cap, "move %d", o[(int)(u * n)]); return nullptr;
}
}
