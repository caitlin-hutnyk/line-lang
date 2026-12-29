// The native AI's view of the mons (tool/lib/ai.js reads calc Pokemon "views" built by tool/sim/sim.js toCalc + their meta) and the AI's own
// move tables (D.moveInfo, ai.js romMove = tool/lib/rom_moves.json, data.js D.ROM_MOVES). Ported from the JS: same fields, same rules.
#pragma once
#include <string>
#include "calc.h"

namespace ai {
// ---- move tables (by toID of a move name)
struct MInfo {   // D.moveInfo(name)
  bool ok = false; std::string id, name; int type = 0, cat = 0, bp = 0, priority = 0; bool accTrue = false; int acc = 0; double critRatio = 1; bool willCrit = false;
  uint64_t flags = 0; int target = -1; bool isSpread = false; int romEffect = 0; bool multihitArr = false; int multihit0 = 0, multihit1 = 0;
};
struct RomAI { bool ok = false; int effect = 0, power = 0, type = 0, acc = 0, pp = 0, chance = 0, target = 0, priority = 0, flags = 0, split = 0; };   // rom_moves.json
struct RomD { bool ok = false; int effect = 0, power = 0, target = -1; };   // D.ROM_MOVES (target parsed from hex; -1 = absent)
const MInfo* infoOf(const std::string& key);    // nullptr = D.moveInfo returns null
const RomAI* romAIOf(const std::string& key);   // ROM_MOVES[key] (ai.js), nullptr = undefined
const RomD* romDOf(const std::string& key);     // D.ROM_MOVES[key], nullptr = undefined
const RomAI* romMove(const std::string& name);  // ai.js romMove(name): ROM_MOVES[toID(name)] || (hiddenpower* -> hiddenpower)
int effectId(const std::string& e);             // ROM effect name -> id (0 = none / unknown)
std::string toID(const std::string& s);
#define EF(s) ([]() { static const int id_ = ::ai::effectId(s); return id_; }())
enum RomFlag { MF_CONTACT = 1, MF_MAGICCOAT = 4, MF_HIGHCRIT = 0x40, MF_UNDERGROUND = 0x4000, MF_UNDERWATER = 0x8000, MF_SOUND = 0x10000, MF_BALLISTIC = 0x20000,
  MF_POWDER = 0x80000, MF_INAIR = 0x800000, MF_THAW = 0x2000000 };

// ---- a view (calc Pokemon + meta), as the AI holds it
struct AMove { int calc = 0; std::string name; std::string key; int cat = 0; };   // the view's calc Move: name, category (fixMoveCats may set it)
struct AMeta {
  int side = 0;            // 1 'ai', 2 'player'
  bool realBoosts = false, focusEnergy = false, laserFocus = false, itemOff = false; char gender = 0;
  int retaliateBoost = -1; // -1 undefined, 0 / 1
  int movedFirst = 0;      // 0 undefined, 1 'you', 2 'ai', 3 'none'
  int slot = -1;           // switch-in candidates: the party slot
  int battler = -1;        // doubles: the ROM battler id (-1 undefined)
  bool partnerRound = false; int stockpile = 0;   // set by the scorer (R3-45 / R3-30)
};
struct AMon {
  CMon c;                  // the instance (this.types / weightkg / level / ... / rawStats / stats / originalCurHP...)
  // this.species as an override for clone() / withState: types (may differ in length from the dex), the rest (-1 / NaN = undefined)
  int sTypes[2] = {0, 0}; int nsTypes = -1; int sBs[6] = {-1, -1, -1, -1, -1, -1}; double sW = 0; bool sWdef = false; int sAb0 = -2; char sGender = 0; bool sGenderDef = false; int sBase = 0;
  bool wrapped = false; int wTypes[2] = {0, 0}; int nwTypes = 0;   // the type-restoring clone (sim.js applyCurTypes / mons.js setTypes)
  bool hasTy = false; int ty[2] = {0, 0}; int nty = 0;             // __ty (mons.js withState carries it)
  AMove moves[4]; int nmoves = 0;
  AMeta meta;
  int maxHP() const { return c.rawStats[HP]; }   // (the HP: c.hp_, read through hptrack.h)
};
// calc Pokemon constructors as the AI's code uses them
CMon calcClone(const AMon& p);            // p.clone() (what calc.calculate() does to its inputs)
struct WS { int species = 0; bool hasItem = false; int item = 0; int ability = 0; int curHP = -1; };   // M.withState(p, changes) (the fields the port uses)
AMon withState(const AMon& p, const WS& ch);
bool hasAbility(const AMon& p, int a); bool hasItem(const AMon& p, int i);
inline bool hasAb(const AMon& p, std::initializer_list<int> l) { if (!p.c.ability) return false; for (int x : l) if (x == p.c.ability) return true; return false; }
inline bool hasIt(const AMon& p, std::initializer_list<int> l) { if (!p.c.item) return false; for (int x : l) if (x == p.c.item) return true; return false; }
inline bool hasTy(const AMon& p, int t) { return p.c.hasType(t); }
}  // namespace ai
