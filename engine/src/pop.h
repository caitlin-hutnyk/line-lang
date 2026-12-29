// The native fight player's seams (pop.cpp): the checker binding's state (checker.cpp) and the AI (popai.cpp).
#pragma once
#include "ai/fromBattle.h"
#include <node_api.h>
#include <array>
#include <map>
#include "core.h"
#include "hooks.h"
namespace rnb {
using AiMem = ai::AiMem;   // what the AI remembers between turns beside the battle (doubles)
struct Dice { double (*f)(void*); void* x; double operator()() { return f(x); } };   // the AI's draws
RunHooks popHooks(napi_env env);                    // checker.cpp: a copy of the hooks with the flag tables of ckInit
const Battle* popReg(napi_env env, int id);         // a ckReg'd state, or null
void popSetCur(napi_env env, const Battle& b, int n1);   // the checker's current state (ckView, ckDump)
const char* popAiInit();                              // popai.cpp: the AI's tables (once; aiLoad first), or why not
void popIvs(const int8_t* v);                         // the sets' IVs, [side * 6 + team index][hp atk def spa spd spe]
int popAiForget();                                    // popai.cpp: answers remembered (all forgotten when there are too many)
uint64_t popFieldHash(uint64_t h, const Battle& b, bool turns);   // popai.cpp: terrain, rooms (turns: and how long they last)
// the AI's choice at its request (moves, switches, send-ins), drawn from its exact odds; ours: our choice string when we are asked too, else null.
// Writes the choice string; returns null, or why it cannot be made here. popNote: before every request of a double battle
const char* popAiChoose(Battle& b, AiMem& mem, const char* ours, Dice& draw, char* out, int cap);
const char* popAiPartner(Battle& b, int used, bool byScore, Dice& draw, char* out, int cap);
const char* popAiOdds(Battle& b, const AiMem& mem, double w, std::map<std::array<int, 4>, double>& M);   // every pick with its odds
void popNote(const Battle& b, AiMem& mem); bool popOursLeft(const Battle& b);
}
