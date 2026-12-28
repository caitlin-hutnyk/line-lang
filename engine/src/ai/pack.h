// The flat layouts engine/js/aipack.js writes (keep in step with it) and their readers: a calc Pokemon / Move / Field as the JS objects hold
// them, rebuilt here the way the calc's clone() rebuilds them (calc/dist/calc/pokemon.js / move.js / field.js constructors).
#pragma once
#include "calc.h"

namespace ai {
enum { MON_N = 64, MOVE_N = 32, FIELD_N = 64, VIEW_N = 112, AFIELD_N = 48, STATE_N = 96 };
// a packed view -> the CMon its clone() gives (species merged with the dex entry as util.extend(true, {}, dex, species) does: arrays by index,
// then the type-restoring clone wrapper if the view has one); returns a reason when the view uses something the port does not model
const char* monFromPack(const double* a, CMon& p);
const char* moveFromPack(const double* a, CMove& m);
const char* fieldFromPack(const double* a, CField& f);
// new calc.Move(gen, name, options): the dex move + overrides (an override field set; ovType/ovCat 0 = none, ovName 0 = none, -1 = a name the calc does not know, ovMultihit -1 = none, ovTarget -1 = none)
struct MoveOpts { int ability = 0, item = 0; bool isCrit = false; int hits = -1; int timesUsed = -1; double metronome = -1;
  bool ovBP = false; double ovBPv = 0; int ovType = 0, ovCat = 0, ovName = 0, ovMultihit = -1, ovTarget = -1; bool rnbAIView = false, rnbAIFails = false, rnbHalveDef = false, rnbNG = false;
  int rnbEffType = 0, rnbAnalyticLast = -1; };
const char* makeMove(int id, const MoveOpts& o, CMove& m);
}  // namespace ai
#include "aidmg.h"
namespace ai {
const char* viewFromPack(const double* a, AMon& p, int hpSrc = -1);     // an AI view as the JS holds it (instance fields, no clone); hpSrc: its HP's source in the HP box
const char* afieldFromPack(const double* a, AField& f);
}  // namespace ai
#include "aiscore.h"
namespace ai {
const char* stateFromPack(const double* a, SState& s);   // the AI's state object (scoreMoves)
}  // namespace ai
