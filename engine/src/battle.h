// Fast battle engine (singles and doubles) for the Line checker: a C++ port of @pkmn/sim 0.10.11 (gen 8) + the R&B layer (tool/sim/rnbmod.js),
// for the mechanics a fight's capability check accepts. Design: docs/design/fast_engine.md.
//
// Rules of the port (they are what keeps parity):
//  * Same control flow as Showdown: queue / runAction / runMove / useMoveInner / hit steps / spreadMoveHit / runEvent, in the same order,
//    so every die is asked for in the same order with the same (kind, n) as the checker's patched PRNG sees it.
//  * The event core mirrors findEventHandlers / resolvePriority / speedSort (speed ties shuffle with dice, exactly like Showdown).
//    Handler order / priority / subOrder come from dex.json (exported from the patched dex), never typed by hand.
//  * State is plain data (no pointers at rest): snapshot = struct copy.
#pragma once
#include <algorithm>   // (llvm-mingw's libc++ does not bring these in through other headers as Apple's does)
#include <cmath>
#include <cstdlib>
#include <utility>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>
#include "ids.h"

namespace rnb {

// ---------------------------------------------------------------- data (loaded from engine/data/dex.json)
enum Cat : uint8_t { PHYSICAL, SPECIAL, STATUS };
enum Tgt : uint8_t { TG_NORMAL, TG_ANY, TG_SELF, TG_ADJFOE, TG_ALLADJFOES, TG_ALLADJ, TG_ALL, TG_FOESIDE, TG_ALLYSIDE, TG_ALLYTEAM,
  TG_ALLIES, TG_ADJALLY, TG_ADJALLYORSELF, TG_RANDOMNORMAL, TG_SCRIPTED, TG_NONE };   // TG_NONE: the pseudo move recharge
enum MoveFlag : uint64_t {
  F_CONTACT = 1ull << 0, F_PROTECT = 1ull << 1, F_MIRROR = 1ull << 2, F_PUNCH = 1ull << 3, F_BITE = 1ull << 4, F_SOUND = 1ull << 5,
  F_POWDER = 1ull << 6, F_BYPASSSUB = 1ull << 7, F_HEAL = 1ull << 8, F_DEFROST = 1ull << 9, F_PULSE = 1ull << 10, F_SLICING = 1ull << 11,
  F_WIND = 1ull << 12, F_DISTANCE = 1ull << 13, F_CHARGE = 1ull << 14, F_RECHARGE = 1ull << 15, F_FUTUREMOVE = 1ull << 16,
  F_SNATCH = 1ull << 17, F_REFLECTABLE = 1ull << 18, F_NOSLEEPTALK = 1ull << 19, F_FAILINSTRUCT = 1ull << 20, F_CANTUSETWICE = 1ull << 21,
  F_DANCE = 1ull << 22, F_GRAVITY = 1ull << 23, F_NONSKY = 1ull << 24, F_MUSTPRESSURE = 1ull << 25, F_ALLYANIM = 1ull << 26,
  F_METRONOME = 1ull << 27, F_NOPARENTALBOND = 1ull << 28, F_BULLET = 1ull << 29,
  F_PLEDGECOMBO = 1ull << 30, F_FAILENCORE = 1ull << 31, F_FAILCOPYCAT = 1ull << 32, F_FAILMEFIRST = 1ull << 33, F_FAILMIMIC = 1ull << 34, F_NOASSIST = 1ull << 35, F_NOSKETCH = 1ull << 36 };
enum Stat : uint8_t { ATK, DEF, SPA, SPD, SPE, ACC, EVA };   // boost order = Showdown's boost table key order

struct Boosts {   // a JS boost object: keys in insertion order (battle.boost iterates them)
  uint8_t n = 0; int8_t stat[7]; int8_t val[7];
  void add(int s, int v) { for (int i = 0; i < n; i++) if (stat[i] == s) { val[i] = (int8_t)v; return; } stat[n] = (int8_t)s; val[n++] = (int8_t)v; }
  int get(int s, bool* has = nullptr) const { for (int i = 0; i < n; i++) if (stat[i] == s) { if (has) *has = true; return val[i]; } if (has) *has = false; return 0; }
  void del(int s) { for (int i = 0; i < n; i++) if (stat[i] == s) { for (int j = i; j + 1 < n; j++) { stat[j] = stat[j + 1]; val[j] = val[j + 1]; } n--; return; } }
};
struct SecData {   // one entry of move.secondaries
  int16_t chance = -1;            // -1 = undefined
  CondId status = C_NONE;         // 'par', 'frz'... (statuses live in the conditions table)
  uint16_t volatileStatus = 0;    // Vid
  Boosts boosts; bool hasBoosts = false;
  Boosts selfBoosts; bool hasSelf = false;   // secondary.self.boosts
};
struct MoveData {
  bool exists = false; std::string name; int num = 0;
  uint8_t type = 0; Cat category = PHYSICAL; int basePower = 0; int accuracy = 0;   // accuracy 0 = true (never misses)
  int pp = 0, priority = 0, critRatio = 1; Tgt target = TG_NORMAL; uint64_t flags = 0;
  std::vector<SecData> secondaries; bool hasSecondaries = false;
  bool hasSelf = false; Boosts selfBoostsData; int selfChance = -1; uint16_t selfVolatile = 0;   // move.self
  int drainN = 0, drainD = 0, recoilN = 0, recoilD = 0, multihit = 0, multihitMax = 0;
  CondId status = C_NONE; uint16_t volatileStatus = 0; Boosts boosts; bool hasBoosts = false;
  bool multiaccuracy = false, tracksTarget = false, forceSwitch = false, selfSwitch = false, ohko = false, sleepUsable = false, thawsTarget = false, ignoreAbility = false, ignoreEvasion = false;
  bool ignoreDefensive = false;   // getDamage: the defender's boosts count 0 (Sacred Sword, Chip Away, Darkest Lariat)
  bool offenseFromTarget = false; int8_t defStatOverride = -1;   // overrideOffensivePokemon 'target' (Foul Play), overrideDefensiveStat (Psyshock: def)
  int8_t willCrit = -1;   // -1 undefined
  int8_t ignoreImmunity = -1;   // -1 undefined, 0 false, 1 true, 2 an object {Type: true} (ignoreImmunityTypes: bit per type)
  uint32_t ignoreImmunityTypes = 0;
  bool selfSwitchCopy = false;  // selfSwitch is a string ('copyvolatile', 'shedtail'): not the plain pivot (U-turn)
  bool hasFixedDamage = false;  // move.damage data ('level' or a number: Seismic Toss, Dragon Rage...)
  bool hasCrashDamage = false;  // move.hasCrashDamage (Jump Kick, High Jump Kick: Reckless reads it)
  int8_t atkStatOverride = -1;  // move.overrideOffensiveStat (Body Press: 'def'): the attacker's stat and stages the damage uses
  uint8_t selfdestruct = 0;     // move.selfdestruct: 1 'always' (Explosion, Self-Destruct, Misty Explosion, rnbmod's Memento), 2 'ifHit'
  bool damageLevel = false; int damageValue = 0;   // move.damage: 'level' (Seismic Toss, Night Shade) or a number (Dragon Rage 40, Sonic Boom 20)
  bool unmodelledData = false;  // data fields getDamage / runMoveEffects do not read (selfBoost, override*Stat / *Pokemon, ignoreDefensive, slotCondition,
                                // pseudoWeather on a single target, smartTarget, multiaccuracy): the capability rule refuses the move
  int8_t romSheerForce = -1;    // R&B ROM flag 'sheerforce' (-1: move not in the ROM table)
  bool hasHeal = false; int healN = 0, healD = 0;
  uint16_t sideCondition = 0;   // move.sideCondition (a Vid)
  CondId weather = C_NONE;      // move.weather
  Boosts selfBoost; bool hasSelfBoost = false;   // move.selfBoost.boosts (Scale Shot, Clanging Scales): once, after the move
  bool mindBlownRecoil = false; // move.mindBlownRecoil (Mind Blown, Steel Beam)
  uint16_t terrain = 0;        // move.terrain (a MoveId: the terrain's condition is VMOVE | it)
  uint16_t slotCondition = 0;        // move.slotCondition (Wish, Healing Wish)
  uint16_t pseudoWeather = 0;   // move.pseudoWeather (a MoveId): the move's own condition (Trick Room, Gravity ...); Plasma Fists: iondeluge
  int conditionDuration = 0; int condResidualOrder = 0;   // move.condition.onResidualOrder (0 = none)
  int condSideOrder = 0, condSideSub = 0;   // move.condition.onSideResidualOrder / SubOrder
  uint32_t cbMask = 0;   // which move callbacks exist (see MoveCb)
  std::vector<std::string> cbNames, condCbNames;
  bool hasCondition = false;   // move.condition exists (a volatile of this id is the move's; see volatileProblems)
  std::vector<std::string> subCbNames;   // callbacks inside the move's secondaries / self ('secondary.onHit', 'self.onHit'): none is ported
  bool breaksProtect = false;            // move.breaksProtect (Feint, Hyperspace Hole): hitStepBreakProtect
};
struct SpeciesData { std::string ability0; bool exists = false; std::string name; uint8_t types[2] = {0, 0}; uint8_t ntypes = 0; int weighthg = 0; bool nfe = false; std::string baseSpecies; int16_t baseAtk = 0; };
enum AbilityFlag : uint32_t { AF_CANTSUPPRESS = 1u << 0, AF_BREAKABLE = 1u << 1, AF_FAILSKILLSWAP = 1u << 2, AF_NORECEIVER = 1u << 3, AF_NOTRACE = 1u << 4, AF_FAILROLEPLAY = 1u << 5, AF_NOENTRAIN = 1u << 6, AF_NOTRANSFORM = 1u << 7 };
struct FormData { uint16_t species = 0, ability = 0; int16_t hp = 0, stats[5] = {0, 0, 0, 0, 0}; };
struct FormSet { std::vector<FormData> f; };
const FormSet* internForms(const FormSet& s);   // eff_abil.cpp
struct NamedData { std::vector<std::string> megaFrom, megaTo; /* items: item.megaStone's keys (base species names) and values (the megas) */ double switchInPriority = 0; bool exists = false; std::string name; bool isBerry = false, ignoreKlutz = false; bool isGem = false; int residualOrder = 0; std::vector<std::string> cbNames;
  int16_t flingBP = -1 /* no item.fling */, giftBP = 0; uint8_t giftType = 0;   // items: fling.basePower, naturalGift
  std::vector<std::string> condCbNames;     // abilities / items: the callbacks of their own condition (Flash Fire's boost, Micle Berry's...): none is ported
  bool hasCondition = false;                // abilities / items: a condition exists
  uint32_t flags = 0;                       // abilities: AbilityFlag
  Boosts boosts; bool hasBoosts = false;    // items: item.boosts (Weakness Policy), applied by useItem
};
struct TypeData { std::string name; uint8_t damageTaken[24]; std::vector<std::pair<std::string, uint8_t>> other; };   // damageTaken[attacking type]: 0 normal, 1 weak, 2 resist, 3 immune; other = status keys (par, powder, trapped...)
struct NatureData { std::string name; int8_t plus = -1, minus = -1; };

struct Dex {
  std::vector<MoveData> moves; std::vector<SpeciesData> species; std::vector<NamedData> abilities, items; std::vector<NamedData> conds;
  std::vector<TypeData> types; std::vector<NatureData> natures; int ntypes = 0;
  // handler metadata from the export: (effect key, callback name) -> order/priority/subOrder; effect key = "m:id" "a:id" "i:id" "c:id" "mc:id"
  struct Meta { bool has = false; bool hasOrder = false; double order = 0, priority = 0, subOrder = 0; };
  std::vector<std::pair<std::string, Meta>> metaList;
  std::vector<std::string> moveIds, speciesIds, abilityIds, itemIds, condIds, typeIds, natureIds;   // index -> id string
  int typeIndex(const std::string& name) const;
};
extern Dex DEX;
bool loadDex(const std::string& path, std::string* err);

// ---------------------------------------------------------------- effect references
using Vid = uint16_t;                    // volatile / condition id: a CondId, or VMOVE | MoveId for a move's own condition (bide, pursuit)
constexpr Vid VMOVE = 0x8000;
enum EffKind : uint8_t { EK_NONE, EK_MOVE, EK_ABILITY, EK_ITEM, EK_STATUS, EK_COND, EK_SPECIES, EK_PSEUDO };
enum Pseudo : uint16_t { PS_NONE, PS_DRAIN, PS_RECOIL, PS_CONFUSED, PS_SYNC = 100 };   // PS_SYNC + status: Synchronize's {status, id: 'synchronize'} (no effectType)
struct EffRef { EffKind k = EK_NONE; uint16_t id = 0; bool operator==(const EffRef& o) const { return k == o.k && id == o.id; } bool none() const { return k == EK_NONE; } };
inline EffRef effMove(int id) { return {EK_MOVE, (uint16_t)id}; }
inline EffRef effCond(Vid v) { return {EK_COND, v}; }

// ---------------------------------------------------------------- dice: the checker's choose() kinds (tool/checker/prove.js PRNG patch)
enum DieKind : uint8_t { DK_ROLL, DK_SEC, DK_CHANCE, DK_DIE };
struct DieRec { DieKind kind; uint16_t n; float w0; int16_t v; };   // w0 = weight of outcome 0 (sec/chance), -1 for unweighted
struct Tape {
  const int16_t* vals = nullptr; int nvals = 0; int pos = 0;
  bool record = true; std::vector<DieRec> rec;
  bool exhausted = false;
  int next(DieKind k, int n, float w0) {
    int v = 0;
    if (pos < nvals) v = vals[pos]; else exhausted = true;
    if (v < 0 || v >= n) { v = 0; exhausted = true; }
    pos++;
    if (record) rec.push_back({k, (uint16_t)n, w0, (int16_t)v});
    return v;
  }
};

// ---------------------------------------------------------------- state (plain data)
constexpr int MAXSC = 10;    // side conditions per side
constexpr int MAXPW = 6;    // field.pseudoWeather (Trick Room, Gravity ...) at once
constexpr int MAXV = 10;    // volatiles per mon
constexpr int MAXQ = 24;    // queued actions
enum Tri : int8_t { TR_UNDEF = -1, TR_NULL = 2, TR_FALSE = 0, TR_TRUE = 1 };

struct EffState {   // Showdown effectState (status, volatile, ability or item)
  Vid id = 0; int16_t duration = -1; int32_t effectOrder = 0; uint32_t instance = 0;
  int8_t source = -1, sourceSlot = -1; EffRef sourceEffect;
  int16_t time = 0, startTime = 0, stage = 0, counter = 0, boundDivisor = 0;
  uint8_t rnbTypes[2] = {0, 0}; uint8_t rnbNTypes = 0; bool hasRnbTypes = false;   // rnbmod Roost: effectState.rnbTypes (types at onStart)
  int16_t hitCount = 0, contactHitCount = 0; bool hasHitCount = false;               // Rollout: effectState.hitCount / contactHitCount
  bool unnerved = false;                                                             // Unnerve: abilityState.unnerved
  int16_t subHp = 0;                                                                 // Substitute: effectState.hp
  MoveId move = M_NONE; int8_t targetLoc = 0; bool hasTargetLoc = false;             // Disable / twoturnmove: effectState.move; a charging move's own volatile: targetLoc
  int16_t layers = 0;                                                                // Spikes / Toxic Spikes: effectState.layers (0 = none)
  Vid linkStatus = 0; uint8_t nLinked = 0; int8_t linked[4] = {-1, -1, -1, -1};      // effectState.linkedStatus / linkedPokemon (trapped <-> trapper); 0 = none
  int8_t ctrSlot = -1;                                                               // Counter / Mirror Coat: effectState.slot (battler id; -1 = null); .damage = totalDamage
  bool lostFocus = false;                                                            // Focus Punch: effectState.lostFocus
  int8_t gemTarget = -1;                                                             // gem: effectState.gemTarget (the mon its boost went to)
  bool eject = false;                                                                // Eject Pack: itemState.eject
  bool ending = false;                                                               // Neutralizing Gas: abilityState.ending
  bool busted = false;                                                               // Disguise, Ice Face: abilityState.busted
  bool seek = false;                                                                 // Trace: abilityState.seek
  bool berryWeaken = false;                                                          // Ripen: abilityState.berryWeaken (set and used within one ModifyDamage event)
  bool gluttony = false;                                                             // Gluttony: abilityState.gluttony (pinch berries at 1/2)
  int32_t totalDamage = 0; int8_t lastDamageSource = -1;
  int16_t num = 0, lastTurn = -1;                                                    // Metronome (item): numConsecutive, lastTurn (.move = lastMove)
  int16_t trueDuration = 0;                                                          // Thrash / Outrage: lockedmove's effectState.trueDuration
  double multiplier = 0;                                                             // Helping Hand: effectState.multiplier
  uint8_t nSources = 0; int8_t sources[4] = {-1, -1, -1, -1};
  bool hasTime = false, hasStartTime = false, hasStage = false;
  bool hasCounter = false;                                                           // effectState.counter is set (the stall condition)
  bool fieldTgt = false;                                                             // field.pseudoWeather: effectState.target is set (runEvent has run a handler of it): subOrder 5, else 2
};
struct MoveSlot { MoveId id = M_NONE; int8_t pp = 0, maxpp = 0; uint8_t disabled = 0; bool used = false; };   // disabled 2 = 'hidden' (Imprison): the request of the side's last active mon shows the move as usable
struct Mon {
  SpeciesId species = S_NONE, baseSpecies = S_NONE; uint8_t level = 1; NatureId nature = N_NONE; char gender = 'N';
  int16_t hp = 0, maxhp = 0, baseMaxhp = 0; int16_t stats[5] = {0, 0, 0, 0, 0};
  uint8_t types[2] = {0, 0}; uint8_t ntypes = 0; uint8_t hpType = 0; int16_t weighthg = 0;
  AbilityId ability = A_NONE, baseAbility = A_NONE; ItemId item = I_NONE, lastItem = I_NONE;
  bool usedItemThisTurn = false, ateBerry = false;
  CondId status = C_NONE; bool statusFnt = false; EffState statusState; EffState abilityState, itemState;   // statusFnt: Showdown's status 'fnt' (checkFainted)
  int8_t boosts[7] = {0, 0, 0, 0, 0, 0, 0};
  MoveSlot moves[4]; uint8_t nmoves = 0; MoveSlot baseMoves[4];
  EffState vol[MAXV]; uint8_t nvol = 0;
  bool rnbHW = false;            // __rnbHW (Healing Wish: replaced at once)
  bool isActive = false, fainted = false, faintQueued = false, isStarted = false, beingCalledBack = false, skipBeforeSwitchOutEventFlag = false;
  bool newlySwitched = false, statsRaisedThisTurn = false, statsLoweredThisTurn = false, maybeDisabled = false, maybeLocked = false;
  int8_t trapped = 0, maybeTrapped = 0;   // trapped: 0 false, 1 true, 2 'hidden'
  int8_t position = 0;                    // index in side.pokemon
  uint8_t switchFlag = 0; MoveId switchFlagMove = M_NONE;   // 0 false, 1 true, 2 = a move id (U-turn...)
  bool forceSwitchFlag = false;
  int32_t activeTurns = 0, activeMoveActions = 0, previouslySwitchedIn = 0;
  MoveId rnbChargeNoTgt = M_NONE;   // rnbmod __rnbChargeNoTgt (S271)
  MoveId lastMove = M_NONE; int8_t lastMoveTargetLoc = 0; MoveId moveThisTurn = M_NONE;
  int8_t moveThisTurnResult = TR_UNDEF, moveLastTurnResult = TR_UNDEF;
  double speed = 0;                        // Pokemon.speed (cached by updateSpeed; event handlers sort by it)
  int32_t lastDamage = 0, hurtThisTurn = -1, timesAttacked = 0;
  // R&B layer state (tool/sim/rnbmod.js, sim.js)
  bool rnbLMF = false;                     // __rnbLMF: last move failed (Stomping Tantrum, AI); read by the checker's structure key
  bool rnbIntimPending = false, rnbDLPending = false, rnbSwIn = false, rnbHoldBerry = false, rnbHoldEOT = false, rnbStoleBlock = false;   // __rnbHoldEOT: Bad Dreams (S121)
  int32_t rnbSelfHurtAct = -1, rnbFaintAct = -1, rnbFaintTurn = -1; bool rnbMoxieDone = false;   // rnbmod: the action of its own recoil / Life Orb, of its faint; the faint's turn
  int32_t rnbEotTurn = -1; double rnbEotPrio = 0, rnbEotFrac = 0;   // __rnbEotTurn/__rnbEotPrio/__rnbEotFrac (end-of-turn order)
  int32_t rnbMoveHitTurn = -1;
  MoveId ltm = M_NONE, ltmFrom[4] = {};    // rnbmod S220 (Mirror Move): __rnbLTM, __rnbLTMFrom[battler]
  int32_t rnbRaisedTurn = -1;              // __rnbRaisedTurn: the last turn one of its stats rose (Burning Jealousy)
  int16_t baseStats[5] = {0, 0, 0, 0, 0};  // baseStoredStats: what clearVolatile gives back after Power Split / Transform
  int32_t rnbLoweredTurn = -1;             // __rnbLoweredTurn: the last turn one of its stats fell (Lash Out)
  // attackedBy, as far as anything reads it (Revenge, Avalanche, Metal Burst): the last physical / special move that did damage to it this
  // turn: the attacker (mon ref, -1 none), its battler id then, the damage
  struct AtkBy { int8_t src = -1, slot = -1; int32_t dmg = 0; } atkBy[2];
  int16_t rnbHpBefore = -1, rnbHpAfterHit = -1;   // rnbmod S105 (Berserk): HP at the move action's start / right after this move's hit (-1 = undefined; transient within an action)
  int8_t rnbInheritIdx = -1; int8_t rnbInheritItem0 = 0; ItemId rnbInheritItem = I_NONE; bool rnbHasInherit = false;   // S83
  CondId rnbInheritWt = C_NONE; Vid rnbInheritTer = 0;   // the weather and terrain at the time of the switch (S299)
  int8_t rnbInheritAct = -1;   // index of the inherited action's data in rnbInheritActs
  bool rnbKnockedOff = false;  // __rnbKnockedOff: lost its item to Knock Off this battle (rnbmod S140; Trick / Switcheroo / Magician read it)
  int8_t slotOwn = -1;         // Side.split: the active slot this mon's trainer fills
  bool unported = false;       // its ability, item or a move's choice rule is not ported (checker_run.js monsBad): it cannot come in here
  bool rnbEjectIn = false;     // __rnbEjectIn: coming in for a mon its Eject Button sent out (S221: the rocks / spikes hit the last battler instead)
  bool rnbPivotFaint = false;  // __rnbPivotFaint: a U-turn user that fainted after its hit (rnbmod S120: replaced at once)
  // sim.js e2e E-04, the ROM's gDisableStructs.protectUses (the AI reads it as aiProtectCount): __rnbProtUses, __rnbProtTry (a Protect-family
  // move was used and its volatile not yet added), __rnbLastProt (the last move used was one)
  int32_t rnbProtUses = 0; bool rnbProtTry = false, rnbLastProt = false;
  // Pokemon.canMegaEvo: the mega species (S_NONE: cannot), and what setSpecies gives it (battle.spreadModify of the set, made by convert.js)
  SpeciesId megaSpecies = S_NONE; int16_t megaHp = 0, megaStats[5] = {0, 0, 0, 0, 0}; AbilityId megaAbility = A_NONE;
  SpeciesId megaForm = S_NONE;   // the mega's species (kept after canMegaEvo goes)
  bool rnbEEPend = false;       // __rnbEEPend: an Explosion's Emergency Exit waits for the next move's end (S119)
  bool rnbEEOut = false;        // __rnbEEOutTurn === turn: leaving by Emergency Exit (no Pursuit intercept, S172)
  bool rnbEPOwnDrop = false, rnbEPSelf = false, rnbEPOut = false;   // Eject Pack: __rnbEPOwnDrop / __rnbEPSelf / __rnbEPOut (S273)
  bool rcDrag = false; int8_t rcHolder = -1; int32_t rcDmg = 0;     // __rnbRCDrag (Red Card, S262 / S268)
  bool rnbOozeHit = false;      // __rnbOozeHit: Liquid Ooze hurt this mover (an Eject Button then goes off)
  bool rnbFatigue = false;      // __rnbFatigue === turn: the confusion a Thrash / Outrage ends in, given at the end of the turn
  bool bondTriggered = false;   // Battle Bond
  bool transformed = false; uint8_t nbase = 0;   // Pokemon.transformed; baseMoves = baseMoveSlots while it is
  const struct FormSet* forms = nullptr;   // the other formes this mon can take in a battle (convert.js formsOf), shared by all copies
  SpeciesId setForm = S_NONE; int16_t setHp = 0, setStats[5] = {0, 0, 0, 0, 0}; AbilityId setAbility = A_NONE; bool formeRegression = false;   // the set's own forme
};
struct Side {
  Mon team[6]; uint8_t n = 0;
  int8_t pokemon[6] = {0, 1, 2, 3, 4, 5};   // side.pokemon order: position -> team index
  int8_t active[2] = {-1, -1};              // team index of side.active[slot] (singles: slot 0 only)
  bool split = false;                       // each slot refills only from its own trainer's bench (Mon.slotOwn): sim2.js refillHooks / tag battles
  int32_t pokemonLeft = 0, totalFainted = 0;
  int8_t faintedLastTurn = -1, faintedThisTurn = -1;
  EffState cond[MAXSC]; uint8_t ncond = 0;  // side.sideConditions, in the order they were set (id = VMOVE | move)
  int8_t rnbEPMon = -1, rnbEPPos = 0;       // __rnbEPEntry: who left by Eject Pack on turn 0, and from which slot
  bool rnbEjectPend = false;                // __rnbEjectPend: an Eject Button went off during a move (rnbmod S221)
  // R&B retaliate timer (rnbmod: __rnbRetalTimer / __rnbRetal2 / __rnbRetalPending); retalTimer -128 = undefined
  int16_t retalTimer = -128; bool retal2 = false, retalPending = false;
  // request
  bool reqForceSwitch = false, reqWait = false, reqMove = false;
  // the move request as made (getMoveRequestData at makeRequest): request.moves = slot indices (-1 = a locked move outside the slots)
  struct Req { bool locked = false, trapped = false, force = false; uint8_t nMoves = 0; int8_t slot[4] = {-1, -1, -1, -1}; MoveId lockedMove = M_NONE; bool canMega = false; } req[2];   // per active slot (force: request.forceSwitch[slot])
  // choice
  bool choiceDone = false;
};
// side.slotConditions (Future Sight's futuremove, Wish, Healing Wish), in the order they were set. pend: rnbmod S270's __rnbFSPending (the
// target had fainted: the hit waits for the replacement). snap: rnbmod S267's __rnbSnap (the user's battle state when the move was used)
struct SlotCond { EffState st; int8_t bid = 0; bool pend = false, snap = false, snapItem = false; int8_t boosts[7] = {}; uint8_t types[2] = {0, 0}, ntypes = 0; CondId status = C_NONE; int16_t hp = 0; ItemId item = (ItemId)0; };
constexpr int MAXSL = 9;
struct SideChoice;
enum Choice : uint8_t { CH_NONE, CH_START, CH_MOVE, CH_BEFORETURNMOVE, CH_SWITCH, CH_INSTASWITCH, CH_RUNSWITCH, CH_BEFORETURN, CH_RESIDUAL, CH_PASS, CH_MEGAEVO, CH_PRIORITYCHARGE };
struct Action {
  Choice choice = CH_NONE; double order = 0; bool hasOrder = false; double priority = 0, fractionalPriority = 0, speed = 0; bool hasPriority = false;
  int8_t pokemon = -1, target = -1; MoveId move = M_NONE; int8_t targetLoc = 0; int8_t originalTarget = -1;
  EffRef sourceEffect; bool rnbRequeued = false; bool rnbFromInherit = false;
  bool pranksterBoosted = false;   // action.move.pranksterBoosted (Prankster's ModifyPriority set it)
  bool mega = false;   // a move chosen with ' mega': resolveAction adds the megaEvo action
};
struct FaintEntry { int8_t target = -1, source = -1; EffRef effect; };
enum ReqState : uint8_t { RQ_NONE, RQ_MOVE, RQ_SWITCH };

struct ActiveMove {
  MoveId id = M_NONE;
  uint8_t type = 0; Cat category = PHYSICAL; int basePower = 0; int accuracy = 0; int priority = 0, critRatio = 1; Tgt target = TG_NORMAL; uint64_t flags = 0;
  int8_t hit = 0; bool lastHit = false; int32_t totalDamage = 0; bool spreadHit = false, hasSheerForce = false, selfDropped = false, curseSelf = false, pranksterBoosted = false;   // curseSelf: a non-Ghost Curse (its onTryHit: no volatile / onHit, self boosts)
  bool secondariesDeleted = false, selfDeleted = false;
  int8_t boostMul = 1;           // move.boosts x this (Growth in the sun: 2)
  bool infiltrates = false;      // move.infiltrates
  bool rnbTargetsKO = false, rnbSubHit = false;   // __rnbTargetsKO / __rnbSubHit (Burn Up)
  bool rnbFirstHit1 = false;     // a spreadMoveHit reached rnbFirstTgt (__rnbHitTargets): move.selfBoost stays
  uint8_t krFlinch = 0;          // King's Rock / Razor Fang: an added flinch secondary (chance, before chanceMul)
  uint8_t krMul = 0;             // 1: a rainbow's doubling is in chanceMul and does not count for krFlinch
  uint8_t chanceMul = 1;         // Serene Grace: secondary (and self) chances x2
  int8_t ignoreImmunity = -1; bool ignoreAbility = false, ignoreAccuracy = false, ignoreEvasion = false, isExternal = false;
  EffRef sourceEffect; bool hasSourceEffect = false;
  int fixedDamage = -1;          // moveData.damage (Bide release)
  bool isBideRelease = false;    // the inline Bide moveData (no secondaries / callbacks)
  bool mindBlownRecoil = false;
  uint8_t selfdestruct = 0;      // move.selfdestruct (MoveData's; rnbmod clears 'always' against a semi-invulnerable target: those are refused)
  int8_t hitTargets = -1;
  EffRef typeChangerBoosted;     // move.typeChangerBoosted (Refrigerate & co: the ability that changed the type)
  bool hasAuraBreak = false;     // move.hasAuraBreak (Aura Break's onAnyTryPrimaryHit; read only by the auras)
  int8_t rnbFirstTgt = -1; int8_t knockPend[4] = {-1, -1, -1, -1}; uint8_t nKnockPend = 0;   // rnbmod move.__rnbKnockPending (Knock Off: targets whose item goes after the hit)
  // per-target move hit data (getMoveHitData), by mon ref
  bool crit[12] = {}; int8_t typeMod[12] = {};
  // R&B per-move bookkeeping
  uint8_t rnbAccDone = 0;        // __rnbAccDone (bitmask of battler ids)
  int32_t rnbSavedDmg = 0; bool rnbHasSavedDmg = false;
  int32_t rnbFirstHit[4] = {0, 0, 0, 0};   // __rnbHits (first nonzero damage per battler id)
  bool rnbHitsAny = false;
  uint8_t disg = 0, iceFaceT = 0; bool iceFace = false, ifOff = false, ifUsed = false; int8_t ifEarly = -1; int32_t savedDmg = 0;   // __rnbDisg / __rnbIceFaceT (battler ids), __rnbIceFace, __rnbIFOff, __rnbIFUsed, __rnbIFEarly, __rnbSavedDmg
  int8_t rnbWS = -1; bool rnbWSIn = false, rnbWSShown = false, rnbWSNoLO = false;   // __rnbWS (S132): the later hits strike the holder itself; __rnbWSNoLO (S193): no Life Orb recoil
  bool hasBounced = false;       // move.hasBounced (Magic Bounce)
  uint8_t eeSet = 0; int16_t eeStart[4] = {0, 0, 0, 0};   // __eeMove / __eeStart: the HP before a multi-hit move
  uint8_t cdDone = 0; bool magDone = false; int8_t nHitTg = -1, hitTg[4] = {-1, -1, -1, -1};   // __rnbCDDone (battler ids), __rnbMagDone, move.hitTargets
  bool noMultiAcc = false, pbond = false; uint8_t relicN = 0 /* __rnbRelicN */; uint8_t hitKeys = 0;   // Loaded Dice deleted move.multiaccuracy; multihitType parentalbond; which keys __rnbHits has
  int8_t mh = 0;   // move.multihit set by an ability (Battle Bond's Water Shuriken, Parental Bond), 0: the move's own
  bool tracksTarget = false;   // (tracksTarget: only Stalwart / Propeller Tail set it here; the move's own is MoveData's)
  int soulSaved = 0;             // move.__rnbSoulSaved (S260)
  int8_t auraBooster = -1;       // move.auraBooster (Dark Aura / Fairy Aura)
  int8_t multiOver = -1;         // move.multihit replaced (0: undefined, a called multi-hit move hits once; 1: one Dragon Dart)
  bool smartTarget = false;      // move.smartTarget still true during rnbmod2 DD1's silent accuracy roll
  bool smartOff = false;         // move.smartTarget = false after a redirection (Follow Me, Lightning Rod)
  bool forceSTAB = false; uint16_t sideCondOver = 0, selfSideCond = 0;   // a combined pledge: move.forceSTAB, .sideCondition, .self.sideCondition (move ids)
  ItemId flingItem = I_NONE; CondId flingSec = C_NONE;   // Fling: the item thrown, the status / volatile of the secondary it adds
  bool volDeleted = false, selfSwitchOff = false;        // No Retreat: move.volatileStatus deleted; Parting Shot: move.selfSwitch deleted
  int8_t allies[6] = {}, nAllies = 0; mutable int8_t iAlly = 0;         // Beat Up: move.allies
  bool futureHit = false;        // the hit of Future Sight / Doom Desire: a move object without callbacks
  bool scrappy = false;          // Scrappy: move.ignoreImmunity.Fighting / .Normal
  bool rnbStop = false;          // __rnbStop: a multi-hit move ends after a hit-triggered ability's stat change at the cap (D028)
};

struct Battle {
  Side side[2];
  bool rnbIgnDisg = false; int32_t rnbIgnDisgEOT = -1;   // HITMARKER_IGNORE_DISGUISE (S82)
  int8_t wsT = -1, wsS = -1; AbilityId wsTA = (AbilityId)0; int8_t symb[4][2], nSymb = 0;   // __rnbWSPend, __rnbSymbPend
  uint16_t rnbSoulDone = 0, rnbSoulBy = 0; bool rnbNoRipen = false;   // __rnbSoulDone (targets; who already reacted), a pinch berry's redirected raise skips the receiver's Ripen
  bool rnbSB0 = false; int32_t rnbActSeq = 0, rnbP1InstaTurn = -1; uint8_t rnbDeferMask = 0;   // __rnbActSeq, __rnbP1InstaTurn, __rnbDeferEat (battler ids)
  Action rnbAction;   // __rnbAction: the action being run
  int32_t turn = 0; bool midTurn = false, ended = false; int8_t winner = -1;   // winner: -1 none, 0 p1, 1 p2, 2 tie
  ReqState requestState = RQ_NONE;
  Action queue[MAXQ]; uint8_t nq = 0;
  CondId weather = C_NONE; EffState weatherState;   // field.weather / weatherState (duration 0: permanent)
  EffState pseudo[MAXPW]; uint8_t npseudo = 0;      // field.pseudoWeather, in the order they were set (id = VMOVE | move)
  uint16_t dancing = 0;         // __rnbDancing: the mons using a Dancer copy now (S291)
  bool gas = false;             // some mon has Neutralizing Gas: ignoringAbility has to look
  SlotCond slotc[MAXSL]; uint8_t nslotc = 0; bool rnbFSRun = false; struct { int8_t src = -1; bool live = false; int8_t boosts[7] = {}; uint8_t types[2] = {}, ntypes = 0; CondId status = C_NONE; int16_t hp = 0; ItemId item = I_NONE; } fut;   // a Future Sight hit in progress (S267): the user's own state, put back after it (restoreFutureUser)
    // side.slotConditions of all slots; __rnbFSRun
  bool wHasOrder = false, wHasSlot = false;         // which keys Showdown's weatherState object has (prove.js skey prints them)
  Vid terrain = 0; EffState terrainState;           // field.terrain (VMOVE | the terrain move: its condition) / terrainState (duration 0: permanent)
  FaintEntry faintQueue[12]; uint8_t nfq = 0;
  int32_t effectOrder = 0; uint32_t instanceCounter = 1;
  MoveId lastSuccessfulMoveThisTurn = M_NONE;
  int8_t nAct = 1;                 // active mons per side: 1 singles, 2 doubles (activePerHalf)
  int32_t rnbActTurn = -1; int8_t rnbActed[4] = {}, nActed = 0;        // rnbmod __rnbActed: battler ids that acted this turn (S238)
  int8_t rnbOrder[4] = {}, nOrder = 0; int32_t rnbOrderTurn = -1;      // rnbmod __rnbTurnOrder (Analytic); rebuilt at every move / switch action while an Analytic mon is in
  bool krRoll = false;                                                // the next random(100) is King's Rock's own (battle.__rnbRollKind)
  int8_t speedOrder[4] = {0, 1, 2, 3};   // speedOrder (field position values, runSwitch)
  // R&B battle state
  uint8_t rnbDying = 0;            // __rnbSpreadDying: battler ids this spread move has KO'd so far (one bit each)
  int32_t rnbTgt = -1;             // __rnbTgt (gBattlerTarget), battler id or -1 (undefined)
  bool rnbPursuitIntercept = false;   // __rnbPursuitIntercept: an intercepting Pursuit is running (pursuit's onBeforeSwitchOut; no Life Orb recoil)
  MoveId rnbLastUsedMove = M_NONE, rnbLastUsedNext = M_NONE;   // __rnbLastUsedMove (Fusion Bolt / Flare), and the running runMove's
  bool rnbSwapCat = false;         // __rnbSwapCat (Shell Side Arm, Photon Geyser): reset by every runMove
  Choice curActChoice = CH_NONE; int8_t curActPk = -1, curActLoc = 0;   // the running action (__rnbAction): Fell Stinger
  bool rnbHooks = false;           // __rnbHooks: rnbmod's per-battle action hooks are in (installActionHooks, at the battle's first runAction;
                                   // a snapshot restore drops them: snap.js). S203's instaswitch order is one of them (queueSort)
  int32_t rnbLastDealt = 0; bool rnbHasLastDealt = false;   // __rnbLastDealt
  int32_t rnbHpDealt = 0;          // __rnbHpDealt
  bool rnbHitReset = false;
  bool rnbHazardOwn = false;       // __rnbHazardOwn (rnbmod S144), during a runMove
  int32_t rnbResidualTurn = -1;    // __rnbResidualTurn
  bool rnbDeferFaint = false, rnbResidual = false, rnbInResidual = false;
  int16_t rnbEOTRank[4] = {9, 9, 9, 9}; bool rnbHasEOTRank = false;
  int8_t rnbSwitchSrcMove = 0;     // __rnbSwitchSrc set (a move with selfSwitch)
  Action rnbInheritActs[12];       // S83 inherited pending actions (per mon ref: a dragged-in mon keeps its record until a later runSwitch action finds it active)
  Action choiceAct[2][2]; uint8_t nChoiceAct[2] = {0, 0};   // side.choice.actions
  // battle.log facts read by rnbmod movedFirstLast (1 = p1 'you', 2 = p2 'ai', 0 = none): first |move| side since the last |turn|,
  // first |move| or |switch| side since the last |turn|, the same for the previous turn, number of |turn| lines (saturates at 2)
  int8_t mflCur = 0, mflCurAny = 0, mflPrevAny = 0; uint8_t mflTurns = 0;
  // ---- execution context (never at rest between calls)
  Tape* tape = nullptr;
  struct RunHooks* hooks = nullptr;   // checker instrumentation (hooks.h); null outside checker runs
  bool hasActiveMove = false; ActiveMove activeMove; int8_t activePokemon = -1, activeTarget = -1;
  Boosts whBoosts; bool rnbWHSplit = false;   // White Herb: effectState.boosts for its onUse; rnbmod S84's multi-stat split in progress
  bool rnbNested = false; ActiveMove rnbNestedAM;   // a move called inside another (Me First): Showdown leaves battle.activeMove = the called move (moves.cpp useMoveNested)
  EffRef effect; EffState* effectState = nullptr; EffState scratchState;
  struct Frame { int id; int8_t target, source; EffRef effect; double modifier; bool hasModifier; };
  Frame frames[16]; int eventDepth = 0;
  bool rolling = false;            // inside randomizer (damage roll)
  // moves.cpp deferHit (prove.js): a multi-hit move's damage rolls, deferred to one weighted total on its last hit (checker runs only)
  struct Dfr { bool on = false, sec = false, critOn = false, critMore = false; int8_t tg = -1, n = 0, k = 0, critTg = -1; int16_t tab[5][16]; int32_t tail[6]; } dfr;   // sec: its flinch chance is one die on the last hit; crit*: the crits drawn as a count (moves.cpp critDie)
  // log facts the R&B layer reads from battle.log (runMove segment flags)
  int32_t logCant = 0, logImmune = 0, logMiss = 0, logProtect = 0, logFailHeal = 0; uint8_t logMissBy[4] = {0, 0, 0, 0};   // (logMissBy: -miss lines per battler id)
  bool logMoveLine = false;
  bool rnbHasPrioNext = false; int rnbPrioNext = 0;   // the running move action's move.priority after ModifyPriority (runMove0: Psychic Terrain, Quick Guard... read it)
  bool rnbPrankSet = false, rnbPrankNext = false;   // Prankster: set by its ModifyPriority handler / the running move action's flag (flow.cpp, moves.cpp runMove0)
  bool rnbMLFound = false; int8_t rnbMLTgt = -1, rnbMLUser = -1; MoveId rnbMLWant = M_NONE;   // rnbmod S205: the running move's first |move| line (moves.cpp runMove0)
  std::string* trace = nullptr;    // optional readable log (diff harness)
  int32_t errors = 0; const char* unsupported = nullptr;

  // ------------------------------------------------ API
  bool choose(int s, const char* choiceStr);   // per active slot, comma-separated: "move N [targetLoc]" / "switch N" / "pass"
  bool chooseOne(int s, int pos, const char* str, Action& out, uint8_t& used);
  void commitChoices();
  bool needsChoice(int s) const;
  // ------------------------------------------------ helpers
  Mon& M(int ref) { return side[ref / 6].team[ref % 6]; }
  const Mon& M(int ref) const { return side[ref / 6].team[ref % 6]; }
  int ref(int s, int teamIdx) const { return s * 6 + teamIdx; }
  int sideOf(int r) const { return r / 6; }
  bool dbl() const { return nAct > 1; }
  int activeRef(int s, int pos = 0) const { return side[s].active[pos] < 0 ? -1 : s * 6 + side[s].active[pos]; }
  // getAllActive(includeFainted): p1a, p1b, p2a, p2b
  int allActive(int* out, bool includeFainted = false) const { int n = 0; for (int s = 0; s < 2; s++) for (int p = 0; p < nAct; p++) { const int r = activeRef(s, p); if (r >= 0 && (includeFainted || !M(r).fainted)) out[n++] = r; } return n; }
  // allActive in battler-id order (p1a, p2a, p1b, p2b)
  int allByBid(int* out, bool includeFainted = false) const { int n = 0; for (int p = 0; p < nAct; p++) for (int s = 0; s < 2; s++) { const int r = activeRef(s, p); if (r >= 0 && (includeFainted || !M(r).fainted)) out[n++] = r; } return n; }
  int alliesAndSelf(int s, int* out, bool all = false) const { int n = 0; for (int p = 0; p < nAct; p++) { const int r = activeRef(s, p); if (r >= 0 && (all || M(r).hp)) out[n++] = r; } return n; }   // side.allies(all)
  int foes(int r, int* out, bool all = false) const { return alliesAndSelf(1 - r / 6, out, all); }   // pokemon.foes(all)
  int partner(int r) const { if (nAct < 2 || M(r).position > 1) return -1; const int p = activeRef(r / 6, 1 - M(r).position); return p == r ? -1 : p; }   // the mon in the other slot of its side (fainted too)
  bool anyFoe(int r) const { int f[2]; return foes(r, f) > 0; }
  int bid(int r) const { return r < 0 ? -1 : (r / 6 == 0 ? 0 : 1) + 2 * M(r).position; }   // ROM battler id (singles: p1 0, p2 1)
  int monAtBid(int b) const { const int pos = b >> 1; return b < 0 || pos >= nAct ? -1 : activeRef(b & 1, pos); }
  void trace1(const std::string& s) { if (trace) { *trace += s; *trace += '\n'; } }

  // dice (prove.js PRNG.random / randomChance semantics)
  int random(int from, int to = 0);
  bool randomChance(int num, int den);
  int draw(DieKind k, int n, int a, int bb);   // one die from the tape or the checker (a/bb: num/den, or the secondary chance, -1 = Effect Spore)
  void shuffleRange(void* items, int elemSize, int start, int end);
  // math (dex.trunc / battle.modify / chainModify)
  static uint32_t trunc(double x) { return (uint32_t)(int64_t)std::floor(x) ; }
  int modify(int value, int num, int den = 1);
  int modifyF(int value, double mod);
  void chainModify(int num, int den = 1);
  void chainModifyF(double m);
};

std::string monName(const Battle& b, int r);
}  // namespace rnb
