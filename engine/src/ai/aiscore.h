// tool/lib/ai.js scoreMoves(ai, player, state) with state.exact (the line checker's exact AI odds), ported for singles. The exact odds are
// enumerated like tool/lib/aiexact.js explore(): the same draws in the same order, depth first, the same weights multiplied in the same order,
// so the probabilities are bit-identical. Anything the port does not cover refuses (Bail) and the JS AI answers.
#pragma once
#include <vector>
#include "aidmg.h"
#include "aivol.h"

namespace ai {
constexpr int NOPERISH = -1000;
struct SState {   // the state object the AI is handed (sim.js aiMoveChoice st + prove.js {trials, exact}), as ai.js reads it
  AField f;
  bool aiFirstTurn = false, aiAteBerry = false, aiLastMoveFailed = false, lmfDefined = false, playerAteBerry = false, playerRecharging = false, playerTruantLoafing = false;
  int aiLastMove = 0, playerLastMove = 0;   // calc move ids (0 = undefined)
  int revealed[8] = {0}; int nRevealed = -1;   // playerRevealed (-1 = undefined)
  int aiUsed[4] = {0}; int nAiUsed = -1;
  int aiAlive = 0, playerAlive = 0; bool aiAliveDef = false, playerAliveDef = false;
  int aiProtectCount = 0;
  Vols aiVol = 0, plVol = 0;                 // aiVolatiles / playerVolatiles (aivol.h: the names ai.js reads)
  int perishCount = NOPERISH;                // aiPerishCount (NOPERISH = undefined; 0 = the last turn)
  int playerLocked = 0, playerEncored = 0, playerDisabled = 0, aiChoiceLocked = 0;   // calc move ids (0 = undefined)
  int playerPP[4] = {0}; int nPlayerPP = -1;
  int aiStockpile = 0; int aiUsedItem = 0;   // aiUsedItem: calc item id (0 = none, -1 = one the calc does not know)
  bool aiWish = false;
  bool benchIsArray = false;                 // Array.isArray(state.aiBench)
  const std::vector<AMon>* bench = nullptr;  // its views (null: not handed over; an answer that needs them refuses)
};
struct ScoreOut { int n = 0; std::string labels[4]; double probs[4] = {0}; int lo[4] = {0}, hi[4] = {0}; long leaves = 0; };
bool scoreMovesExact(Bail& b, AMon ai, AMon player, const SState& st, ScoreOut& out);
// ai.js switchIn(candidates, player, opts) with opts.exact: the pick distribution by candidate index (probsByIndex)
struct SwOpts { AField f; int movedFirst = 0; int faintedAbility = 0; int moldBreaker = 0; Vols playerVol = 0, slotVol = 0; };   // moldBreaker: 0 undefined, 1 'player', 2 'candidate', 3 'move' / true
struct SwOut { int n = 0; double byIndex[6] = {0}; };
bool switchInExact(Bail& b, std::vector<AMon> cands, AMon player, const SwOpts& o, SwOut& out);
// ai.js hardSwitchTarget(bench, player, f, {movedFirst, playerVolatiles, slotVolatiles, exact}): dist[i] = P(bench i is the pick),
// distNone = P(no eligible switch-in: the ROM's 6)
struct HsOut { double dist[6] = {0}; double distNone = 1; };
bool hardSwitchTargetExact(Bail& b, std::vector<AMon> bench, AMon player, const AField& f, int movedFirst, Vols playerVol, Vols slotVol, HsOut& out);
// the gates of ai.js hardSwitchPossible / perishSwitch before the target (the scores' gate and the perish count are the caller's)
bool abilityTrapsAI(const AMon& ai, const AMon& player, const AField& f);
bool hardSwitchGates(const AMon& ai, const AMon& player, const AField& f, Vols aiVol, Vols playerVol);
}  // namespace ai
