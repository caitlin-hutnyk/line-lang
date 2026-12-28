// The damage calc the JS AI reads (calc/dist/calc: dekzeh's calc with the R&B changes, gen 8 = mechanics/gen789.js calculateSMSSSV), ported
// line by line for singles and doubles fields without Z / Max / Dynamax / Tera. Every name test of the JS is an index test here (aidex.h).
// A situation the port does not cover sets Calc::bail (the caller then runs the JS calc); nothing is approximated.
#pragma once
#include "aidex.h"

namespace ai {
enum { B_ATK = 1, B_DEF, B_SPA, B_SPD, B_SPE, B_ACC, B_EVA, B_N };   // boosts[] by stat (0 = hp, always 0)
struct CMon {   // a calc Pokemon (calc/dist/calc/pokemon.js) after construction
  int name = 0;                    // dex species of this.name
  int types[2] = {0, 0}; int ntypes = 0;   // this.types (= this.species.types)
  int bs[6] = {0}; double weightkg = 0; int sAb0 = 0; char sGender = 0; int sBase = 0;   // this.species (what the calc reads of it)
  int level = 100; char gender = 'M'; int ability = 0; bool abilityOn = false, isDynamaxed = false, isSaltCure = false; int alliesFainted = -1; int teraType = 0;
  int item = 0; int nature = 0; int ivs[6] = {31, 31, 31, 31, 31, 31}; int evs[6] = {0}; int boosts[B_N] = {0};
  int rawStats[6] = {0}, stats[6] = {0}; int hp_ = 0; int hpSrc = -1; int status = ST_NONE; int toxicCounter = 0;   // hp_: read through hptrack.h (the HP box)
  int rnbRawItem = 0;              // set by checkItem (Klutz / Magic Room: hold effect off, item still held)
  bool typesWrapped = false; int wTypes[2] = {0, 0}; int nwTypes = 0;   // the type-restoring clone of sim.js applyCurTypes / mons.js setTypes
  int maxHP() const { return rawStats[HP]; }
  bool hasType(int t) const { if (teraType) return teraType == t; for (int i = 0; i < ntypes; i++) if (types[i] == t) return true; return false; }
  bool hasOriginalType(int t) const { for (int i = 0; i < ntypes; i++) if (types[i] == t) return true; return false; }
};
struct CMove {   // a calc Move (calc/dist/calc/move.js) after construction
  int id = 0;                      // the dex move of originalName
  int name = 0;                    // data.name (an override may rename it: 0 = a name no test knows)
  double bp = 0; int type = 0, cat = 0, hits = 1, timesUsed = 1, dropsStats = 0, priority = 0, target = 0; double timesUsedWithMetronome = -1;
  bool isCrit = false, secondaries = false, recoil = false, hasCrashDamage = false, mindBlownRecoil = false, struggleRecoil = false, drain = false;
  bool ignoreDefensive = false, breaksProtect = false, isZ = false, isMax = false; uint64_t flags = 0;
  bool ovOffStat = false, ovDefStatDef = false, ovOffPokemon = false;   // overrideOffensiveStat / overrideDefensiveStat === 'def' / overrideOffensivePokemon
  // overrides the R&B blocks read (tool/lib/engine.js / ai.js)
  bool rnbAIView = false, rnbAIFails = false, rnbHalveDef = false, rnbNG = false; int rnbEffType = 0; int rnbAnalyticLast = -1;
  bool named(int n) const { return name == n; }
};
struct CSide { int spikes = 0; bool steelsurge = false, vinelash = false, wildfire = false, cannonade = false, volcalith = false, isSR = false, isReflect = false,
  isLightScreen = false, isProtected = false, isSeeded = false, isForesight = false, isTailwind = false, isHelpingHand = false, isFlowerGift = false,
  isFriendGuard = false, isAuroraVeil = false, isBattery = false, isPowerSpot = false, isUnnerve = false, isSteelySpirit = false; int isSwitching = 0; };   // 0 undefined, 1 'out', 2 'in'
struct CField { bool doubles = false; int weather = 0, terrain = 0; bool isMagicRoom = false, isWonderRoom = false, isGravity = false, isAuraBreak = false, isFairyAura = false,
  isDarkAura = false, isBeadsOfRuin = false, isSwordOfRuin = false, isTabletsOfRuin = false, isVesselOfRuin = false; CSide att, def; };

struct CalcResult { int kind = 0; double damage[16] = {0}; double fixed = 0;   // kind 0: no damage (the calc's result.damage = 0), 1: a number, 2: 16 rolls
  int moveType = 0; int hits = 1; int moveCat = 0; double moveBP = 0; };   // moveBP: rawDesc.moveBP of Electro Ball (ai.js Charge), else 0
struct Calc { const char* bail = nullptr; };   // why the port refused (nullptr = ok)

// calc.calculate(gen, attacker, defender, move, field): the inputs are the calc's own objects after their clone() (calculate() clones them first)
CalcResult calculate(Calc& cx, CMon attacker, CMon defender, CMove move, CField field);
// helpers the AI code shares with the calc
int calcStat(int stat, int base, int iv, int ev, int level, int nature);
void finishMon(CMon& p, int curHPopt);   // Pokemon constructor tail: stats from species + ivs/evs/level/nature, HP clamp (curHPopt: options.curHP || originalCurHP)
double pokeRound(double n);
double OF16(double n);
double OF32(double n);
int getModifiedStat(Calc& cx, int stat, int mod);
int chainMods(const int* mods, int n, int lo, int hi);
bool isGrounded(const CMon& p, const CField& f);
int getFinalSpeed(Calc& cx, const CMon& p, const CField& f, const CSide& side);
double typeEff(int moveType, int defType);   // gen.types.get(moveType).effectiveness[defType] (NaN where the JS reads undefined)
}  // namespace ai
