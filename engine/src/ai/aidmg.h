// The AI's damage view: tool/lib/ai.js viewDamage() over tool/lib/engine.js damage() over the calc. Ported for the situations the checker's
// fights reach; everything else refuses (Bail) and the JS AI answers.
#pragma once
#include "aiview.h"

namespace ai {
struct ASide { bool sr = false, stickyWeb = false, reflect = false, lightScreen = false, auroraVeil = false, tailwind = false, helpingHand = false, protect = false, friendGuard = false,
  seeded = false, switching = false, battery = false, powerSpot = false, steelySpirit = false, flowerGift = false, unnerve = false, luckyChant = false; int spikes = 0, toxicSpikes = 0; };
struct AField { bool doubles = false; int weather = 0, terrain = 0; bool trickRoom = false, gravity = false, magicRoom = false, wonderRoom = false, afterExplosion = false;
  ASide player, ai; };
struct DView { bool ok = false; double rolls[16] = {0}; double min = 0, max = 0, minPct = 0, maxPct = 0; bool crit = false, realZero = false; int moveType = 0; int hits = 1; double killsCur = 0; };
struct Bail { const char* why = nullptr; void set(const char* w) { if (!why) why = w; } };
enum { MODE_BATTLE = 0, MODE_SWITCH = 1, MODE_SWITCH_PLAYER = 2 };
struct VExtra { bool lmf = false; bool air = false; bool postKO = false; int staleAbility = 0; };   // (air: the target is in Fly / Bounce; other semi / revealed / volatiles: refused by the caller when present)
// viewDamage(att, def, moveName, f, mode, extra) for a move the AI reads by name; ok = false when D.moveInfo has no such move
DView viewDamage(Bail& b, const AMon& att, const AMon& def, const std::string& moveName, const AField& f, int mode, const VExtra& extra);
int aiSpeed(Bail& b, const AMon& p, const AField& f);   // ai.js speedOf -> engine.js speed (the ROM order of speed modifiers)
bool guaranteedCrit(const AMon& att, const AMon& def, const MInfo* mv);
double aiEffectiveness(int moveType, const AMon& def, const AField* f);   // ai.js effectiveness(mv, def, f)
}  // namespace ai
