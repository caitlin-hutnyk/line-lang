// The native fight player's seams (pop.cpp): the checker binding's state (checker.cpp) and the AI (popai.cpp).
#pragma once
#include <node_api.h>
#include "core.h"
#include "hooks.h"
namespace rnb {
struct AiMem { int8_t pad = 0; };   // what the AI remembers between turns beside the battle
RunHooks popHooks(napi_env env);                    // checker.cpp: a copy of the hooks with the flag tables of ckInit
const Battle* popReg(napi_env env, int id);         // a ckReg'd state, or null
void popSetCur(napi_env env, const Battle& b, int n1);   // the checker's current state (ckView, ckDump)
const char* popAiInit();                              // popai.cpp: the AI's tables (once; aiLoad first), or why not
void popIvs(const int8_t* v);                         // the sets' IVs, [side * 6 + team index][hp atk def spa spd spe]
int popAiForget();                                    // popai.cpp: answers remembered (all forgotten when there are too many)
uint64_t popFieldHash(uint64_t h, const Battle& b, bool turns);   // popai.cpp: terrain, rooms (turns: and how long they last)
// the AI's choice at its request (a move, a switch, a send-in), drawn with u from its exact odds; ours: our choice string when we are asked too,
// else null. Writes the choice string; returns null, or why it cannot be made here
const char* popAiChoose(Battle& b, AiMem& mem, const char* ours, double u, char* out, int cap, RunHooks& h);
}
