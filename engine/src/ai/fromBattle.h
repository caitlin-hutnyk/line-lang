// The trainer AI's decisions straight from an engine battle, in C++ only (no napi, no JS): the views the AI reads and its state object built
// from a rnb::Battle (the C++ twin of tool/sim/sim.js toCalc + aiMoveChoice's st + aiSwitchChoice's options), and one function per decision that
// returns the whole distribution over what the AI ends up doing. Everything here is a pure function of its arguments (plus the two dexes, read
// only once loaded), so any number of threads may call it at once; the HP tracker (hptrack.h) is thread_local.
//
// Setup, once per process: rnb::loadDex(dex.json), ai::loadDex(aidex.json), ai::initTables(), then ai::initFromBattle() (all idempotent).
//
// Not covered: a decision function returns false and *why says what (a static string or one that lives as long as the thread's next call);
// nothing is approximated, the caller must ask the JS AI (or stop).
#pragma once
#include "../battle.h"
#include "aiscore.h"
#include "hptrack.h"

namespace ai {
bool initFromBattle(std::string* err);   // the id maps between the two dexes (built once; after both dexes are loaded)

// What the AI reads that rnb::Battle does not hold. sim.js keeps nothing else for the singles AI (its `mem` holds only messages there).
struct AiExtra {
  int8_t ivs[12][6];             // per mon ref (side * 6 + team index): the set's IVs, hp atk def spa spd spe (the engine keeps final stats only)
  // field state the engine does not model (leave at the defaults while rnb::Battle refuses it): the AI's names (aidex.h TR_*, W_*)
  int terrain = 0; bool trickRoom = false; int weather = -1;   // terrain: 0 = Battle::terrain where battle.h has it; weather: -1 = from the battle, else W_HEAVYRAIN / W_HARSHSUN...
  bool aiWish = false;           // a Wish is pending on the AI's slot
  AiExtra() { for (auto& m : ivs) for (int8_t& x : m) x = 31; }
};

// The view of one mon (sim.js toCalc(p, side)): side 1 = 'ai', 2 = 'player'; hpSrc = its HP's source in an HP box (-1 none).
bool monView(const rnb::Battle& b, int ref, int side, const AiExtra& x, AMon& out, const char** why, int hpSrc = -1);

// The AI's inputs at a move request (sim.js aiMoveChoice: aiCalc(), foeCalcA(), st, benchCalc()), after its romAiProbe
struct MoveInputs { AMon ai, player; SState st; std::vector<AMon> bench; int benchTeam[6]; };   // benchTeam[i] = bench i's team index (fixed party order)
bool moveInputs(const rnb::Battle& b, const AiExtra& x, MoveInputs& in, const char** why);

// (a) The singles move decision (a move request on side 1): the AI's own state changes at a decision first (sim.js: rnbmod romAiProbe's toxic
// counters and romProtectUses = rnb::romAiDecision, which is why b is not const: the caller's battle must keep them), then the whole
// distribution. move[k] = P("move k+1") for the k-th entry of the request (side[1].req[0]: a locked move or Struggle is entry 0), with ' mega'
// when mega is true (the AI always megas on the first turn it can); sw[t] = P(hard switch to team index t). The 50% coins of the Perish Song
// switch and of the "every move is bad" switch and their targets' odds are multiplied in (sum = 1 up to rounding, as sim.js aiMoveOdds adds them).
// The "every move is bad" gate is the checker's (prove.js): each move's LOWEST score over the AI's draws; Struggle scores everything -100.
struct MoveDecision { int nMoves = 0; double move[4] = {0}; bool mega = false; double sw[6] = {0}; ScoreOut scores; };
bool aiMoveDecision(rnb::Battle& b, const AiExtra& x, MoveDecision& out, const char** why, HPTrack* box = nullptr, bool before = true);   // before = false: the caller did aiBeforeDecision
// its first step alone: the AI's own state changes at a decision (once per decision: it counts)
void aiBeforeDecision(rnb::Battle& b);
// Its HP box (box != null): sources 0 = the AI's active, 1 = your active, 2 + i = bench i (benchTeam order): the answer holds for every HP in
// [lo, hi] of each source. (An AI HP of 1 is its own box: romAiProbe's Endure test reads hp == 1.) box is set by the call.

// (b) The singles forced send-in (sim.js aiSwitchChoice): to[t] = P(team index t). foe = the mon ref the AI sees: -1 = your active mon; when
// both sides send, your new mon's ref (sim.js foeOverride: seen after its Stealth Rock damage).
struct SendDecision { double to[6] = {0}; };
bool aiSendDecision(const rnb::Battle& b, const AiExtra& x, int foe, SendDecision& out, const char** why, HPTrack* box = nullptr, int* candTeam = nullptr);
// WHAT IS READ of the battle, besides every HP (for a caller that remembers answers: all of it belongs in the key):
//  field        weather, terrain, nAct; both sides' conditions (id, layers); mflTurns / mflCur / mflPrevAny; midTurn, nq (only while retalTimer is -128)
//  a side       n, active, who is alive (hp > 0) and isActive, retalTimer, faintedThisTurn / faintedLastTurn (>= 0)
//  each view    (the actives, the AI's living bench, the send-in's candidates and foe) species, current types (getTypes: types, added type, Roost...),
//               level, gender, ability, abilityState.counter (Slow Start), item, nature, boosts, status, statusFnt, statusState.stage, the moves' ids, hpType, and AiExtra.ivs
//  the actives  (move decision) activeTurns <= 1, lastMove, ateBerry, lastItem, rnbLMF, rnbProtUses, trapped, maybeTrapped, each slot's used / disabled / pp > 0,
//               volatiles: every id, + Perish Song's duration, Stockpile's layers, the move of Choice lock / Encore / Disable
//  the request  side[1].req[0]: locked, lockedMove, slot[], nMoves, trapped, canMega
//  the send-in  also the leaving mon's ability, hp > 0 / fainted, volatiles, moveThisTurn, lastMove; the candidates' position
// box sources: candidate i (candTeam[i] = its team index), then your mon at source n = the number of candidates.
}  // namespace ai
