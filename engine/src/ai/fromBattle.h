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
  bool aiWish = false;           // a Wish is pending on the AI's slot (rnb::Battle has no slot conditions: it refuses Wish, so false until it does)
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
//  field        weather, terrain, pseudo (Trick Room), nAct; both sides' conditions (id, layers); mflTurns / mflCur / mflPrevAny; midTurn, nq (only while retalTimer is -128)
//  a side       n, active, who is alive (hp > 0) and isActive, retalTimer, faintedThisTurn / faintedLastTurn (>= 0)
//  each view    (the actives, the AI's living bench, the send-in's candidates and foe) species, current types (getTypes: types, added type, Roost...),
//               level, gender, ability, abilityState.counter (Slow Start), item, nature, boosts, status, statusFnt, statusState.stage, the moves' ids, hpType, and AiExtra.ivs
//  the actives  (move decision) activeTurns <= 1, lastMove, ateBerry, lastItem, rnbLMF, rnbProtUses, trapped, maybeTrapped, each slot's used / disabled / pp > 0,
//               volatiles: every id, + Perish Song's duration, Stockpile's layers, the move of Choice lock / Encore / Disable
//  the request  side[1].req[0]: locked, lockedMove, slot[], nMoves, trapped, canMega
//  the send-in  also the leaving mon's ability, hp > 0 / fainted, volatiles, moveThisTurn, lastMove; the candidates' position
// box sources: candidate i (candTeam[i] = its team index), then your mon at source n = the number of candidates.

// ---------------------------------------------------------------- doubles (tool/sim/sim2.js aiMoveChoices / aiSwitchChoices; tag battles: partnerMoveChoice / partnerSwitchChoice)
// The game asks slot by slot, slot 2 seeing what slot 1 chose, so there is one distribution per slot:
//   every request (moves or send-ins):  aiNoteRequest(b, mem)
//   a move request: a tag partner first (aiBeforePartner(b); aiPartnerDecision: sim2.js answers our side before the AI's), then aiBeforeDecision(b) once,
//     aiSlotDecision(slot 0, SlotPrev()), draw a pick, prev = aiSlotChosen(...), aiSlotDecision(slot 1, prev), draw, aiSlotChosen(...)
//   a send-in request: a tag partner's aiPartnerSend, then aiSlotSend(slot 0, used = 0), aiSlotSend(slot 1, used | 1 << the team index slot 0 sends)
// Two trainers on one side: rnb::Side.split + Mon.slotOwn (each slot sends in its own trainer's mons). A tag battle: side 0 is split and the partner's
// mons have slotOwn 1; oursLeft(b) false = the fight is lost, whatever the partner still has.
// AI memory outside rnb::Battle (sim2.js mem): one per fight, copied with the battle
struct AiMem { uint8_t lastTypes[2][3] = {{0, 0, 0}, {0, 0, 0}}, nLast[2] = {0, 0};   // the typing (engine type ids) of the last living mon seen in each AI slot (mem.lastPartner: the dead-partner Earthquake rule)
  uint16_t megaSeen = 0; };                                                           // bit per mon ref: a mega that has made its first decision (mem.megaSeen)
void aiNoteRequest(const rnb::Battle& b, AiMem& mem);
enum { SK_PASS, SK_MOVE, SK_SWITCH };
// SK_MOVE: "move entry+1 [loc] [mega]" (entry = the request's; loc = Showdown's target location, 0 none, 1 / 2 a foe slot, -1 / -2 an own slot; move = its engine id);
// SK_SWITCH: to team index `team`; SK_PASS: nothing to choose (a fainted mon)
struct SlotPick { int8_t kind = SK_PASS, entry = 0, loc = 0, team = -1; rnb::MoveId move = rnb::M_NONE; double p = 0; };
struct SlotDecision { int n = 0; SlotPick pick[18]; bool mega = false, lazy = false; };   // the p's add up to 1 (up to rounding); mega: with every move pick; lazy: past the JS's outcome limit
struct SlotPrev { rnb::MoveId move = rnb::M_NONE; int team = -1; };                          // slot 1's choice as slot 2 sees it
struct SlotInputs { DScoreIn score; };
bool slotInputs(const rnb::Battle& b, const AiExtra& x, const AiMem& mem, int slot, const SlotPrev& prev, SlotInputs& in, const char** why);
bool aiSlotDecision(const rnb::Battle& b, const AiExtra& x, const AiMem& mem, int slot, const SlotPrev& prev, SlotDecision& out, const char** why, HPTrack* box = nullptr);
SlotPrev aiSlotChosen(const rnb::Battle& b, AiMem& mem, int slot, const SlotDecision& d, const SlotPick& pick);
// box sources of a slot's move decision: 0 the slot's mon, 1 its partner, 2 / 3 your slots, 4 + i the bench (Perish Song at count 0 only: the AI's living bench that may
// fill the slot, by team index, without prev.team). A source not there is left at [INT_MIN, INT_MAX]. HP 1 of either AI mon is its own box (romAiProbe).
struct SlotSend { bool pass = false; double to[6] = {0}; int nCand = 0, cand[6] = {0}; };   // to[t] = P(team index t); pass: no send-in for this slot
bool aiSlotSend(const rnb::Battle& b, const AiExtra& x, int slot, uint8_t used, const int pend[2], SlotSend& out, const char** why, HPTrack* box = nullptr);
// pend[i] = the mon ref you send into your slot i this same request, -1 none (sim2.js pendingP1). Box sources: candidate i (team index cand[i]), the mon it looks at at nCand, the AI's
// partner that stays at nCand + 1
bool npcMon(const rnb::Battle& b, int team);   // team index of side 0: the tag partner's
bool oursLeft(const rnb::Battle& b);
void aiBeforePartner(rnb::Battle& b);          // sim.js romProtectUses on the partner (state change, once per decision)
bool partnerInputs(const rnb::Battle& b, const AiExtra& x, SlotInputs& in, const char** why);
bool aiPartnerDecision(const rnb::Battle& b, const AiExtra& x, SlotDecision& out, const char** why, HPTrack* box = nullptr);
bool aiPartnerSend(const rnb::Battle& b, const AiExtra& x, bool byScore, uint8_t used, SlotSend& out, const char** why, HPTrack* box = nullptr);   // byScore: sim2.js TAG_PARTNER_SEND 'score' (else party order)
// WHAT IS READ of the battle, besides every HP (the lists of the singles decisions hold here too, for every mon named as a view):
//  slot move decision  views: the slot's mon, its partner (alive), your two actives (alive); side[1].req[slot]; side[1 - slot]'s mon alive; turn == 1 and weatherState.source (is its
//                      species a mega); AiMem.lastTypes[1 - slot] (partner down), the megaSeen bit of the slot's mon (a mega), prev; hidden seals (disabled == 2: slot 1 with
//                      its partner alive); at Perish count 0 also: the living bench as views, Side.split / Mon.slotOwn, your active across even at 0 HP
//  slot send-in        views: the living benched mons the slot may take (split / slotOwn), the mon looked at, the AI's partner if it stays (req[1 - slot].force); used, pend,
//                      who of your two is alive, the looked-at mon's position; the leaving mon as in the singles send-in
//  the partner         move: as a slot move decision with the sides swapped (side[0].req[1]), rnbProtTry, which of side 0's mons are the partner's; send-in: side[0].pokemon
//                      (the order), used; byScore: the views of its living bench and the AI's mon across
}  // namespace ai
