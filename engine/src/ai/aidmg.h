// The AI's damage view: tool/lib/ai.js viewDamage() over tool/lib/engine.js damage() over the calc, for singles and doubles fields. Every rule of
// the two JS functions is here except the ones that read a state no caller builds (aipack.js refuses the keys: Gravity / Magic Room / Wonder Room,
// Lucky Chant, meta.sameMoveTurns / switchedInThisTurn / friendship / partyLeadSpecies / realItem, f.turnOrder / beatUpLead / gAttackerGrounded /
// presentBasePower / magnitudeBasePower); a situation the calc port refuses still sets Bail, and the JS AI answers.
#pragma once
#include "aiview.h"
#include "aivol.h"

namespace ai {
struct ASide { bool sr = false, stickyWeb = false, reflect = false, lightScreen = false, auroraVeil = false, tailwind = false, helpingHand = false, protect = false, friendGuard = false,
  seeded = false, switching = false, battery = false, powerSpot = false, steelySpirit = false, flowerGift = false, unnerve = false; int spikes = 0, toxicSpikes = 0; };
struct AField { bool doubles = false; int weather = 0, terrain = 0; bool trickRoom = false, gravity = false, magicRoom = false, wonderRoom = false, afterExplosion = false;
  ASide player, ai;
  bool mbBypass = false;            // f.mbBypass (the pickers: a live Mold Breaker bypass)
  bool neutralizingGas = false;     // f.neutralizingGas (doubles: any live battler's)
  bool airLock = false;             // f.airLock (doubles: Cloud Nine / Air Lock anywhere)
  bool anyTargetUngrounded = false;
  bool noSpread = false;            // set by spreadField (doubles: one target left)
  bool spread = false; int spreadAI = 0, spreadPl = 0; bool spreadAlive = false; bool alive[4] = {false, false, false, false}; };   // f.spread {ai, player, alive}
struct DView { bool ok = false; double rolls[16] = {0}; double min = 0, max = 0, minPct = 0, maxPct = 0; bool crit = false; int moveType = 0; int hits = 1;
  bool hasHits = false; double hitRolls[3][16] = {{0}}; };   // hitRolls: Triple Kick / Triple Axel, one roll array per hit
struct Bail { const char* why = nullptr; bool limit = false;   // limit: refused for its number of outcomes
  void set(const char* w) { if (!why) why = w; } };
enum { MODE_BATTLE = 0, MODE_SWITCH = 1, MODE_SWITCH_PLAYER = 2 };
// viewDamage's extra: lmf (the AI's last move failed), airborne (the attacker is not terrain-affected), semi (the target's first
// semi-invulnerable volatile, a VolBit; -1 none), revealed (1 'ghost', 2 'dark'), postKO + staleAbility (the send-in picker), the volatiles
struct VExtra { bool lmf = false; bool airborne = false; int semi = -1; int revealed = 0; bool postKO = false; int staleAbility = 0; Vols defVols = 0, attVols = 0; };
// viewDamage(att, def, moveName, f, mode, extra) for a move the AI reads by name; ok = false when D.moveInfo has no such move
DView viewDamage(Bail& b, const AMon& att, const AMon& def, const std::string& moveName, const AField& f, int mode, const VExtra& extra);
int aiSpeed(Bail& b, const AMon& p, const AField& f);   // ai.js speedOf -> engine.js speed (the ROM order of speed modifiers)
bool guaranteedCrit(const AMon& att, const AMon& def, const MInfo* mv);
double aiEffectiveness(int moveType, const AMon& def, const AField* f);   // ai.js effectiveness(mv, def, f)
bool engineGrounded(const AMon& p, const AField* f, Vols v);              // ai.js engineGrounded(p, f, vols)
bool calcGrounded(const AMon& p, const AField& f);                       // ai.js isGrounded (the calc's rule on the view)
AMon withAbility(const AMon& p, int ability);                            // M.withState(p, {ability}) with p's meta kept
inline int inertAbility() { return AB("Illuminate"); }                   // ai.js's stand-in for "no ability" ('Illuminate', and 'No Ability' for the pickers' Neutralizing Gas)
}  // namespace ai
