// Checker instrumentation (phase 1): what tool/checker/prove.js gets from its Showdown prototype hooks, emitted by the engine instead.
// A RunHooks is attached to a Battle (b.hooks) only for a checker run; everything here is a no-op without it.
//   dice      -> RunHooks::die (checker.cpp: resolved there from the run's tape as prove.js choose() does, an O_DIE record each; or the JS
//                callback to choose(), whose exceptions abort the run)
//   P.damage  -> EV {i, d, hp}            P.heal (CH items) -> EV {i, d: -heal, hp, heal}, other heals -> EV {stop: 'heal'}
//   P.sethp   -> EV {stop: 'sethp'}       modifyDamage wrapper -> EV {roll ...} with the forced-roll table, or {stop: 'move' | 'dice' | 'side effect'}
//   runMove   -> ACTED + fieldReads tokens (FRD)
//   battle.log lines the checker reads (movedFirstLast, Line v2 step events) -> LOG records
//   with fullLog (--tree's replays): every battle.log line tool/checker/tree.js readLog reads -> LOGX records (engine/js/checker_run.js renders them)
#pragma once
#include <cstdint>
#include "battle.h"

namespace rnb {
struct Battle; struct ActiveMove;

enum OutTag : int32_t { O_END = 0, O_DMG = 1, O_HEAL = 2, O_STOP = 3, O_ROLL = 4, O_ACT = 5, O_FRD = 6, O_LOG = 7, O_LOGX = 8,
                        O_DIE = 9,     // O_DIE (native dice, checker.cpp): kind, n, a, b, move, critRatio, effect kind, effect id, event, t, v
                        O_DIEW = 10 }; // O_DIEW (moves.cpp deferHit): n, k, counts[n], vals[n]: a multi-hit total's odds (count / 16^k) and extra damage, before its die (a = -3, b = the record's offset)
enum StopWhy : int32_t { SW_SETHP = 1, SW_HEAL = 2, SW_MOVE = 3, SW_DICE = 4, SW_SIDE = 5 };
enum LogKind : int32_t { LG_MOVE = 1, LG_CANT_FLINCH = 2, LG_CRIT = 3, LG_ENDITEM_EAT = 4, LG_ENDITEM = 5, LG_SWITCH = 6, LG_DRAG = 7, LG_FAINT = 8, LG_TURN = 9 };
enum FrdKind : int32_t { FR_ALL = 0, FR_PINCH = 1, FR_HALF = 2, FR_QUART = 3 };
// LOGX records: [O_LOGX, kind, p0..p6]. Mon refs: mons(b) index, | LX_INACTIVE when the mon is not active then (Pokemon.toString() 'p1: X',
// not 'p1a: X'), -1 none. Effect codes: EffKind << 16 | id, 0 none. A [miss] / [still] / [notarget] attribute goes on the last |move| line
// (battle.attrLastMove). The mons' HP text is taken when the line is written (getHealth: 'hp/maxhp status', '0 fnt').
enum LogX : int32_t {
  LX_MOVE = 1,     // who, move, target, from effect                     |move|who|Move|target[|[from] fullname]
  LX_ATTR,         // attribute: LA_MISS, LA_STILL, LA_NOTARGET          appended to the last |move| line ([still] also blanks its target)
  LX_CANT,         // who, reason (LC_*), move                            |cant|who|slp  ...  |cant|who|nopp|Move
  LX_MISS,         // who, target (-1 none)                               |-miss|who[|target]
  LX_DAMAGE,       // who, hp, maxhp, status, from effect, of, flags      |-damage|who|hp/maxhp st[|[from] X][|[of] Y]  (flags LF_*)
  LX_HEAL,         // the same fields                                     |-heal|...
  LX_SWITCH,       // who, species, hp, maxhp, status, from move, drag    |switch|who|details|hp/maxhp st[|[from] Move]
  LX_STATUS,       // who, status, from effect, of                        |-status|who|st[|[from] X][|[of] Y]
  LX_CURE,         // who, status, from effect (0: [msg]), silent         |-curestatus|who|st|[msg]
  LX_BOOST,        // who, stat, amount, unboost, from item               |-boost|who|atk|1[|[from] item: X]
  LX_ENDITEM,      // who, item, mode (LE_*), of                          |-enditem|who|Item|...
  LX_START,        // who, from effect, of, fatigue                       |-start|who|confusion[...]
  LX_FAIL,         // who, mode (LF2_*), extra                            |-fail|who[|heal]...
  LX_IMMUNE,       // who, from effect, ohko                              |-immune|who[|[from] X]
  // the battle events tree.js readLog also reads (2026-12-20: "Tailwind ends", confusion, Encore ...)
  LX_END,          // who, condition effect, trap (1: [partiallytrapped], the effect is the trapping move)   |-end|who|Name[|[partiallytrapped]]
  LX_ACTIVATE,     // who, code (LV_*)                                    |-activate|who|confusion / move: Protect / ...
  LX_ABILITY,      // who, ability                                         |-ability|who|Sturdy
  LX_SIDEEND,      // side, move (the side condition), from move, of      |-sideend|p1: Player|Name[|[from] move: X][|[of] Y]
  LX_WEATHER,      // weather (0: none), mode (LW_*), ability, of         |-weather|RainDance[|[upkeep]][|[from] ability: X|[of] Y]
  LX_MEGA,         // who, species                                         |-mega|who|Species
  LX_START2,       // who, condition effect, move, of                      |-start|who|Name[|Move][|[of] Y]   (the -start lines but confusion / Substitute)
  LX_FIELD,        // move (its field condition), 1 start / 0 end, ability, of   |-fieldstart|move: X[|[from] ability: Y|[of] Z]   |-fieldend|move: X
  LX_PERISH = 32,   // who, the count, silent                               |-start|who|perishN[|[silent]]
  LX_CLEARALL = 33,   //                                                   |-clearallboost
  LX_FIELDEND = 30,   // move (a field condition)                          |-fieldend|move: Trick Room
  LX_ANIM,            // who, move, target                                  |-anim|who|Move|target   (battle.addMove: later attributes go on this line)
};
enum : int32_t { LV_CONFUSION = 1, LV_PROTECT, LV_ENDURE, LV_FOCUSBAND, LV_QUICKCLAW, LV_DESTINYBOND, LV_DISGUISE, LV_ICEFACE };
enum : int32_t { LW_SET = 0, LW_UPKEEP, LW_ABILITY };
constexpr int32_t LX_INACTIVE = 0x100, LX_SLOTB = 0x200, LX_N = 7;   // ref bits: not active ('p1: X'), in the second slot ('p1b: X'; LOG records too)
enum : int32_t { LA_MISS = 1, LA_STILL = 2, LA_NOTARGET = 3, LA_RETARGET = 4, LA_SPREAD = 5 };   // RETARGET: p1 = the new target (battle.retargetLastMove); SPREAD: p1 = count, p2.. = the targets hit
enum : int32_t { LC_SLP = 1, LC_PAR = 2, LC_FRZ = 3, LC_NOPP = 4, LC_DISABLE = 5, LC_THROATCHOP = 6, LC_QUEENLY = 7, LC_TRUANT = 8, LC_DAZZLING = 9, LC_DAMP = 10,
                 LC_GRAVITY = 20, LC_TAUNT, LC_IMPRISON, LC_RECHARGE, LC_ATTRACT, LC_FOCUSPUNCH };   // 20 up: eff_moves.cpp
enum : int32_t { LF_TRAPPED = 1, LF_SILENT = 2, LF_CONFUSION = 4, LF_DRAIN = 8, LF_STRUGGLE = 16 };   // [partiallytrapped] suffix, [silent], [from] confusion, [from] drain, [from] recoil (Struggle's)
enum : int32_t { LE_GEM = 1, LE_KNOCKOFF, LE_INCINERATE, LE_STEALEAT, LE_WEAKEN, LE_TRICK, LE_SWITCHEROO, LE_FLING };
enum : int32_t { LF2_PLAIN = 0, LF2_HEAL, LF2_STATUS, LF2_UNBOOST_ATK, LF2_ABILITY, LF2_UNBOOST_ACC, LF2_SUB, LF2_SUBWEAK, LF2_UNBOOST };   // -fail|who, |heal, |<status>, |unboost|Attack|[from] ability: X|[of] who, |[from] ability: X|[of] who, |unboost|accuracy|[from] ability: X|[of] who


// per-effect flags for fieldReads (computed in JS from prove.js readsHP / INERT / PINCH / HALF / QUART)
enum : uint8_t { FF_READS = 1, FF_INERT = 2, FF_HALF = 4, FF_QUART = 8,
                 FF_DFT = 16, FF_DFS = 32, FF_DFA = 64,   // prove.js deferFlags (effects): blocks deferHit on the target / the attacker / any active mon
                 FF_DFM = 16, FF_DFC = 32 };              // (move table) prove.js deferMove; a Counter-family move (DEFER_COUNTERS)
struct FrdTables {
  const uint8_t* ability = nullptr; const int8_t* abilityPinchType = nullptr;   // pinch: type index the ability boosts at 1/3, -1 none
  const uint8_t* item = nullptr; const uint8_t* cond = nullptr; const uint8_t* moveCond = nullptr; const uint8_t* move = nullptr;
  const uint8_t* healCH = nullptr;      // items that heal a fixed amount (prove.js CH)
  const uint8_t* stopMove = nullptr;    // moves the modifyDamage wrapper stops on (drain, recoil, damageCallback, HP-based power)
  bool defer = false;                    // prove.js deferHit on (ckInit defer; off: --no-defer / RNB_NO_DEFER=1, and outside the checker)
};

struct RunHooks {
  // output stream (Int32Array shared with JS)
  int32_t* out = nullptr; int cap = 0, len = 0; bool overflow = false;
  bool evOn = false;      // prove.js EV !== null
  bool model = false;     // MODE === 'model' (roll tables)
  bool fullLog = false;   // LOGX records (--tree's replays read the whole log)
  int pos = 0;            // prove.js POS: dice consumed in this run (JS ai/coin dice included; the addon resyncs it per step)
  int n1 = 6;             // party size of p1: mons(b) index = side 0 ? team index : n1 + team index
  int forcing = -1;       // FORCEV: forced roll value during a roll-table recomputation, -1 off
  int lastKind = -1;      // kind of the last die (DieKind)
  int32_t lastT = 0;      // tape entry t of the last die (from JS choose)
  int32_t lastV = 0;      // its value v
  FrdTables frd;
  // die(kind, n, a, b): a/b = num/den for 'chance', chance (or -1 for Effect Spore) for 'sec'; returns the tape value v
  int (*die)(RunHooks* h, Battle& b, int kind, int n, int a, int bb) = nullptr;
  void* user = nullptr;   // the addon's per-call context (napi env, callback)

  void put(int32_t v) { if (len < cap) out[len++] = v; else overflow = true; }
};

// mons(b) index of an engine mon ref (side*6 + team index)
inline int hkIdx(const RunHooks* h, int r) { return r < 0 ? -1 : (r / 6 == 0 ? r % 6 : h->n1 + r % 6); }

void hkDamage(Battle& b, int r, double d);                       // Pokemon.damage entry
void hkStop(Battle& b, int why);
void hkRunMove(Battle& b, int pokemon, int moveId);              // runMove entry (ACTED + FRD)
void hkLog(Battle& b, int kind, int r, int extra = 0);           // a battle.log line the checker reads
// full-log lines (no-ops unless hooked with fullLog, and while a roll table is being recomputed)
inline bool hkFull(const Battle& b) { return b.hooks && b.hooks->fullLog && b.hooks->forcing < 0; }
int32_t hkRef(const Battle& b, int r);
inline int32_t hkEff(EffRef e) { return e.k == EK_NONE ? 0 : ((int32_t)e.k << 16) | e.id; }
void hkLogX(Battle& b, int kind, int32_t p0, int32_t p1 = 0, int32_t p2 = 0, int32_t p3 = 0, int32_t p4 = 0, int32_t p5 = 0, int32_t p6 = 0);
void lxMove(Battle& b, int pokemon, int move, int target, EffRef from);
inline void lxAttr(Battle& b, int code, int32_t a = 0, int32_t p2 = 0, int32_t p3 = 0, int32_t p4 = 0) { hkLogX(b, LX_ATTR, code, a, p2, p3, p4); }
void lxCant(Battle& b, int r, int reason, int move = 0);
void lxMiss(Battle& b, int pokemon, int target);
void lxHP(Battle& b, int kind, int r, EffRef from, int of, int flags);   // LX_DAMAGE / LX_HEAL with the mon's HP now
void lxSwitch(Battle& b, int r, EffRef from, bool drag);
void lxStatus(Battle& b, int r, int status, EffRef from, int of);
void lxCure(Battle& b, int r, int status, EffRef from, bool silent);
void lxBoost(Battle& b, int r, int stat, int by, bool unboost, EffRef fromItem);
void lxEndItem(Battle& b, int r, int item, int mode, int of);
void lxFail(Battle& b, int r, int mode, int extra = 0);
void lxImmune(Battle& b, int r, EffRef from = EffRef(), bool ohko = false);
void hkFieldReads(Battle& b);                                     // FRD tokens for the current active mons
int  hkModifyDamage(Battle& b, int baseDamage, int pokemon, int target, ActiveMove& move, bool suppress);   // the prove.js modifyDamage wrapper
}
