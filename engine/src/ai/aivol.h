// The volatiles tool/lib/ai.js reads, one bit each (a mon's volatiles as a set). Any other volatile name is inert there: ai.js never mentions
// it (engine/js/aipack.js AI_VOLN is the same list in the same order; aipack.js checks it against this one at load, aifuzz.js adds inert ones).
#pragma once
#include <cstdint>
namespace ai {
using Vols = uint64_t;
#define AI_VOL_LIST(X) X(focusenergy) X(laserfocus) X(powertrick) X(gastroacid) X(charge) X(imprison) X(foresight) X(miracleeye) X(fly) X(bounce) X(skydrop) X(dig) X(dive) \
  X(phantomforce) X(shadowforce) X(embargo) X(ingrain) X(smackdown) X(telekinesis) X(magnetrise) X(throatchop) X(healblock) X(perishsong) X(leechseed) X(nightmare) X(curse) \
  X(partiallytrapped) X(trapped) X(confusion) X(attract) X(taunt) X(torment) X(lockon) X(yawn) X(encore) X(substitute) X(aquaring) X(disable) X(defensecurl) X(minimize) \
  X(lockedmove) X(multipleturns) X(destinybond) X(transform) X(wrapped)
enum VolBit : int {
#define X(n) VB_##n,
  AI_VOL_LIST(X)
#undef X
  VB_COUNT };
extern const char* const AI_VOL_NAMES[VB_COUNT];
inline bool vhas(Vols v, int b) { return (v >> b) & 1; }
inline Vols vbit(int b) { return (Vols)1 << b; }
constexpr Vols V_SEMI = (1ull << VB_dig) | (1ull << VB_dive) | (1ull << VB_fly) | (1ull << VB_bounce) | (1ull << VB_skydrop) | (1ull << VB_phantomforce) | (1ull << VB_shadowforce);
constexpr Vols V_TRAP = (1ull << VB_partiallytrapped) | (1ull << VB_trapped) | (1ull << VB_ingrain);
// ai.js SLOT_STATUS3: the volatiles of the AI slot a switch-in candidate is scored under (slotInherit); the others do not matter there
constexpr Vols V_SLOT3 = (1ull << VB_leechseed) | (1ull << VB_minimize) | (1ull << VB_charge) | (1ull << VB_ingrain) | (1ull << VB_yawn) | (1ull << VB_imprison) | (1ull << VB_gastroacid) | (1ull << VB_embargo) |
  (1ull << VB_smackdown) | (1ull << VB_telekinesis) | (1ull << VB_magnetrise) | (1ull << VB_healblock) | (1ull << VB_aquaring) | (1ull << VB_laserfocus) | (1ull << VB_powertrick);
}  // namespace ai
