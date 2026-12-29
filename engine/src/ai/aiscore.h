// tool/lib/ai.js scoreMoves(ai, player, state) with state.exact (the line checker's exact AI odds), ported for singles. The exact odds are
// enumerated like tool/lib/aiexact.js explore(): the same draws in the same order, depth first, the same weights multiplied in the same order,
// so the probabilities are bit-identical. Anything the port does not cover refuses (Bail) and the JS AI answers.
#pragma once
#include <initializer_list>
#include <vector>
#include "aidmg.h"
#include "aivol.h"

namespace ai {
constexpr int NOPERISH = -1000;
// doubles (state.dbl): what the AI knows of its partner's move, and where everyone stands
struct DblIn { bool set = false; int partnerMove = 0; bool partnerMoveIsThisTurn = false; int partnerChosen = -1; int partnerTarget = -1; bool partnerSwitching = false;   // partnerMove: calc id (0 none); -1: undefined
  bool partnerDead = false; int nDead = 0; int deadTypes[2] = {0, 0};   // partnerDead.types: the typing of a fainted partner
  int aiSlot = -1; bool hasBattlers = false; int bMe = 1, bPartner = 3, bT[2] = {0, 2};   // battlers: the ROM ids when given (a tag partner's), else from aiSlot
  bool anySlower = false, partnerHex = false; };                          // (filled in by the scorer)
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
  Vols partnerVol = 0;                       // doubles: aiPartnerVolatiles
  DblIn dbl; const AMon* partner = nullptr; int aiBenchAlive = -1, playerBenchAlive = -1;   // doubles (partner / benchAlive: set by the scorer; -1 undefined)
};
struct ScoreOut { int n = 0; std::string labels[4]; double probs[4] = {0}; int lo[4] = {0}, hi[4] = {0}; long leaves = 0; bool lazy = false; };   // lazy: the JS's enumeration passes its limit here (it throws); exact odds all the same
bool scoreMovesExact(Bail& b, AMon ai, AMon player, const SState& st, ScoreOut& out);
// ai.js scoreMovesDoubles(ai, partner, targets, state) with state.exact: the AI's odds over (move, target), in the JS's key order (probability
// descending, ties by first appearance). st[i]: the state as target i sees it (the JS's state with perTarget[i] merged in); base: the state without
// a target (the field, the AI's own facts, dbl, bench).
struct DScoreIn { AMon ai; bool hasPartner = false; AMon partner; bool hasT[2] = {false, false}; AMon t[2]; SState base, st[2]; };
enum { DT_NONE = -1, DT_ALLY = 2 };   // DPick::target: 0 / 1 your slot, DT_ALLY the AI's partner, DT_NONE an untargeted / spread move
struct DPick { int move = 0; int target = DT_NONE; double p = 0; int score = 0; };   // move: calc id (the slot's own move)
struct DScoreOut { int n = 0; DPick pick[12]; long leaves = 0; bool lazy = false; };
bool scoreMovesDoublesExact(Bail& b, const DScoreIn& in, DScoreOut& out);
// ai.js switchIn(candidates, player, opts) with opts.exact: the pick distribution by candidate index (probsByIndex)
struct SwOpts { AField f; int movedFirst = 0; int faintedAbility = 0; int moldBreaker = 0; Vols playerVol = 0, slotVol = 0;
  int megaBaseAbility = 0; const AMon* partner = nullptr; int battler = -1, playerBattler = -1; };   // moldBreaker: 0 undefined, 1 'player', 2 'candidate', 3 'move' / true
struct SwOut { int n = 0; double byIndex[6] = {0}; };
bool switchInExact(Bail& b, std::vector<AMon> cands, AMon player, const SwOpts& o, SwOut& out);
// ai.js hardSwitchTarget(bench, player, f, {movedFirst, playerVolatiles, slotVolatiles, exact}): dist[i] = P(bench i is the pick),
// distNone = P(no eligible switch-in: the ROM's 6)
struct HsOut { double dist[6] = {0}; double distNone = 1; };
struct HsOpts { int movedFirst = 0; Vols playerVol = 0, slotVol = 0; const AMon* partner = nullptr; };
bool hardSwitchTargetExact(Bail& b, std::vector<AMon> bench, const AMon* player, const AField& f, const HsOpts& o, HsOut& out);   // player null: not reached (the JS gives no odds there)
// the gates of ai.js hardSwitchPossible / perishSwitch before the target (the scores' gate and the perish count are the caller's)
bool abilityTrapsAI(const AMon& ai, std::initializer_list<const AMon*> foes, const AField& f);
bool hardSwitchGates(const AMon& ai, const AMon& player, const AField& f, Vols aiVol, Vols playerVol);
}  // namespace ai
