// tool/lib/ai.js scoreMoves(ai, player, state) with state.exact (the line checker's exact AI odds), ported for singles. The exact odds are
// enumerated like tool/lib/aiexact.js explore(): the same draws in the same order, depth first, the same weights multiplied in the same order,
// so the probabilities are bit-identical. Anything the port does not cover refuses (Bail) and the JS AI answers.
#pragma once
#include <vector>
#include "aidmg.h"

namespace ai {
struct SState {   // the state object the AI is handed (sim.js aiMoveChoice st + prove.js {trials, exact}), the fields the port reads
  AField f;
  bool aiFirstTurn = false, aiAteBerry = false, aiLastMoveFailed = false, lmfDefined = false, playerAteBerry = false, playerRecharging = false, playerTruantLoafing = false;
  int aiLastMove = 0, playerLastMove = 0;   // calc move ids (0 = undefined)
  int revealed[8] = {0}; int nRevealed = -1;   // playerRevealed (-1 = undefined)
  int aiUsed[4] = {0}; int nAiUsed = -1;
  int aiAlive = 0, playerAlive = 0; bool aiAliveDef = false, playerAliveDef = false;
  int aiProtectCount = 0; bool aiSub = false, plSub = false, plAir = false;   // a Substitute up; you are in the air (Fly / Bounce)
  int playerPP[4] = {0}; int nPlayerPP = -1;
  bool benchIsArray = false;   // Array.isArray(state.aiBench) (the bench views themselves are not read by the ported effects)
};
struct ScoreOut { int n = 0; std::string labels[4]; double probs[4] = {0}; int lo[4] = {0}, hi[4] = {0}; long leaves = 0; };
bool scoreMovesExact(Bail& b, AMon ai, AMon player, const SState& st, ScoreOut& out);
// ai.js switchIn(candidates, player, opts) with opts.exact: the pick distribution by candidate index (probsByIndex)
struct SwOpts { AField f; int movedFirst = 0; int faintedAbility = 0; int moldBreaker = 0; };   // moldBreaker: 0 undefined, 1 'player', 2 'candidate', 3 'move' / true
struct SwOut { int n = 0; double byIndex[6] = {0}; };
bool switchInExact(Bail& b, std::vector<AMon> cands, AMon player, const SwOpts& o, SwOut& out);
}  // namespace ai
