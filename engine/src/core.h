// Internal declarations shared by the engine's translation units.
#pragma once
#include "battle.h"

namespace rnb {

// A Showdown relay variable: undefined / null / false / true / number / object (an id or pointer, always truthy, never "modified").
struct Relay {
  enum K : uint8_t { UNDEF, NUL, FALSE_, TRUE_, NUM, OBJ, STR } k = UNDEF;   // STR: Showdown's NOT_FAIL ('', falsy; a string in combineResults)
  double n = 0; void* p = nullptr;
  static Relay undef() { return {}; }
  static Relay nul() { Relay r; r.k = NUL; return r; }
  static Relay f() { Relay r; r.k = FALSE_; return r; }
  static Relay t() { Relay r; r.k = TRUE_; return r; }
  static Relay b(bool x) { return x ? t() : f(); }
  static Relay num(double x) { Relay r; r.k = NUM; r.n = x; return r; }
  static Relay obj(double id, void* ptr = nullptr) { Relay r; r.k = OBJ; r.n = id; r.p = ptr; return r; }
  static Relay notFail() { Relay r; r.k = STR; return r; }
  bool isUndef() const { return k == UNDEF; }
  bool truthy() const { switch (k) { case TRUE_: case OBJ: return true; case NUM: return n != 0 && n == n; default: return false; } }
  bool isNum() const { return k == NUM; }
};

enum Ev : uint8_t {
  E_BeforeMove, E_MoveAborted, E_AfterMove, E_ModifyType, E_ModifyMove, E_TryMove, E_UseMoveMessage, E_Try, E_PrepareHit, E_TryHit,
  E_TryPrimaryHit, E_Invulnerability, E_Immunity, E_NegateImmunity, E_ModifyAccuracy, E_Accuracy, E_ModifyBoost, E_BasePower, E_ModifyCritRatio,
  E_CriticalHit, E_ModifyAtk, E_ModifyDef, E_ModifySpA, E_ModifySpD, E_ModifySpe, E_ModifyDamage, E_WeatherModifyDamage, E_ModifySTAB,
  E_Effectiveness, E_Damage, E_DamagingHit, E_AfterHit, E_Hit, E_AfterMoveSecondary, E_AfterMoveSecondarySelf, E_ModifySecondaries,
  E_TryAddVolatile, E_Start, E_Restart, E_End, E_SetStatus, E_AfterSetStatus, E_ChangeBoost, E_TryBoost, E_AfterEachBoost, E_AfterBoost,
  E_Heal, E_TryHeal, E_Update, E_Residual, E_SwitchIn, E_BeforeSwitchIn, E_BeforeSwitchOut, E_SwitchOut, E_DragOut, E_Faint, E_BeforeFaint,
  E_AfterFaint, E_Flinch, E_TrapPokemon, E_MaybeTrapPokemon, E_DisableMove, E_LockMove, E_SemiLockMove, E_DeductPP, E_FractionalPriority,
  E_ModifyPriority, E_ModifyTarget, E_RedirectTarget, E_OverrideAction, E_BeforeTurn, E_EatItem, E_TryEatItem, E_Eat, E_UseItem, E_AfterUseItem,
  E_Use, E_TakeItem, E_AfterTakeItem, E_ModifyWeight, E_EmergencyExit, E_Type, E_MoveFail, E_TryHitSide, E_TryHitField, E_AfterSubDamage,
  E_TryImmunity, E_SetAbility, E_StallMove, E_AfterMega,
  E_Weather, E_WeatherChange, E_FieldResidual, E_SideResidual, E_TerrainChange, E_ChargeMove, E_HitField, E_HitSide, E_Swap, E_Attract, E_SetWeather, E_PseudoWeatherChange, E_COUNT };
enum Pre : uint8_t { PRE_ON, PRE_ALLY, PRE_FOE, PRE_ANY, PRE_SOURCE, PRE_COUNT };
const char* evName(Ev e);
constexpr Vid V_SUBSTITUTE = VMOVE | M_SUBSTITUTE, V_DESTINYBOND = VMOVE | M_DESTINYBOND, V_BIDE = VMOVE | M_BIDE, V_PURSUIT = VMOVE | M_PURSUIT;

struct HCtx {   // what a Showdown handler sees: args, this.effect, this.effectState (+ effectState.target = holder), this.event
  Relay relay; bool hasRelay = false;
  int target = -1, source = -1; EffRef srcEff; int holder = -1; int side = -1; EffState* st = nullptr; Ev ev = E_COUNT;
  const char* typeArg = nullptr;   // Effectiveness: the type name (source arg)
};
using HFn = Relay (*)(Battle& b, HCtx& c);
struct HEntry { Ev ev; Pre pre; HFn fn; bool isConst; Relay constVal; bool hasOrder; double order, priority, subOrder; };
// registry
void registerHandlers();   // effects.cpp
void registerAbilities2(); void registerItems2();   // eff_abil.cpp, eff_items.cpp (called by registerHandlers)
bool inlineAbil2(EffRef e, const std::string& cb);   // eff_abil.cpp / eff_items.cpp: callbacks done inline elsewhere
void reg(EffKind k, uint16_t id, Ev ev, Pre pre, HFn fn);
void regConst(EffKind k, uint16_t id, Ev ev, Pre pre, Relay v);
void regUnreached(EffKind k, uint16_t id, const char* cbName);   // callback exists in the dex but cannot be reached by this engine's paths
void regInline(EffKind k, uint16_t id, const char* cbName);      // callback done by id in moves.cpp / flow.cpp / mons.cpp (also duration / basePower / beforeTurn callbacks)
void registerMoveHandlers();   // eff_moves.cpp
const std::vector<HEntry>* handlersOf(EffRef e);
bool isImplemented(EffRef e, const std::string& cbName);   // capability check
std::string effKey(EffRef e);
std::string effName(EffRef e);

// ---------------- events (events.cpp)
Relay runEvent(Battle& b, Ev e, int target, int source, EffRef srcEff, Relay relay, bool onEffect = false, bool fastExit = false, const char* typeArg = nullptr);
void runEventArr(Battle& b, Ev e, const int* targets, int n, int source, EffRef srcEff, Relay* relays, bool hasRelay);
Relay singleEvent(Battle& b, Ev e, EffRef eff, EffState* st, int target, int source, EffRef srcEff, Relay relay, HFn custom = nullptr, const HEntry* customEntry = nullptr,
                  const char* typeArg = nullptr);
bool hasHandler(EffRef e, Ev ev, Pre pre);   // is a handler registered for (effect, event, prefix)?
void eachEvent(Battle& b, Ev e);
void fieldEvent(Battle& b, Ev e, const int* targets, int ntargets);
double numEvent(Battle& b, Ev e, int target, int source, EffRef srcEff, double v, bool onEffect = false);
template <class T, class Cmp> inline void speedSort(Battle& b, T* list, int n, Cmp cmp) {
  if (n < 2) return;
  int sorted = 0; int next[32];
  while (sorted + 1 < n) {
    int nn = 1; next[0] = sorted;
    for (int i = sorted + 1; i < n; i++) {
      int delta = cmp(list[next[0]], list[i]);
      if (delta < 0) continue;
      if (delta > 0) { nn = 1; next[0] = i; }
      if (delta == 0) next[nn++] = i;
    }
    for (int i = 0; i < nn; i++) { int index = next[i]; if (index != sorted + i) std::swap(list[sorted + i], list[index]); }
    if (nn > 1) {   // prng.shuffle(list, sorted, sorted + nn)
      int start = sorted, end = sorted + nn;
      while (start < end - 1) { int ni = b.random(start, end); if (start != ni) std::swap(list[start], list[ni]); start++; }
    }
    sorted += nn;
  }
}
EffState* stateOf(Battle& b, int holder, EffRef e);
EffRef curEffect(Battle& b);

// ---------------- pokemon (mons.cpp)
bool isNoneType(int t);
bool hasType(const Battle& b, int r, int type);
int getTypes(const Battle& b, int r, uint8_t* out);
bool ignoringAbility(const Battle& b, int r);
bool suppressingAbility(const Battle& b, int r);   // Battle.suppressingAbility: a Mold Breaker-like active move of another active mon
bool ignoringItem(const Battle& b, int r);
bool hasAbility(const Battle& b, int r, AbilityId a);
bool hasItem(const Battle& b, int r, ItemId it);
int getStatSpe(Battle& b, int r);   // R&B getStat('spe')
int getActionSpeed(Battle& b, int r);
void updateSpeed(Battle& b);
void initAbilityState(Battle& b, int r);   // abilityState = initEffectState({id: ability, target})
Relay skillSwap(Battle& b, int source, int target);   // battle.skillSwap (eff_abil.cpp)
bool setType(Battle& b, int r, int type);            // Pokemon.setType(type) (eff_abil.cpp)
void wanderingSpiritKO(Battle& b); void cottonDownNow(Battle& b, int t, int source); void magicianEarly(Battle& b, const int* tg, int n, int pokemon); void symbiosisPending(Battle& b);
const FormData* formOf(const Mon& m, int sp); bool setSpecies(Battle& b, int r, int sp); bool formeChange(Battle& b, int r, int sp, EffRef src, bool permanent);   // eff_abil.cpp
bool disguiseHeal(Battle& b, int t, EffRef e); void iceFaceStart(Battle& b, int pokemon, int t); bool iceFaceExplode(Battle& b, int pokemon);
inline bool rainy(int w) { return w == C_RAINDANCE || w == C_PRIMORDIALSEA; } inline bool sunnyW(int w) { return w == C_SUNNYDAY || w == C_DESOLATELAND; }
CondId effWeather(const Battle& b, int r); Relay setWeatherR(Battle& b, CondId w, int source, EffRef srcEff);   // Pokemon.effectiveWeather; Field.setWeather (null: a strong weather holds)
int memoryType(int item); int plateType(int item);   // item.onPlate (eff_items.cpp)
inline int multihitOf(const ActiveMove& m) { return m.multiOver >= 0 ? m.multiOver : m.mh ? m.mh : DEX.moves[m.id].multihit; } inline int mhOf(const ActiveMove& m) { return multihitOf(m); } inline int mhMax(const ActiveMove& m) { return m.mh ? m.mh : DEX.moves[m.id].multihitMax; }   // move.multihit
void fatigueConfusion(Battle& b);   // the end of the residual action (eff_abil.cpp)
inline void recordHit(ActiveMove& m, int bid, int d) { const uint8_t k = (uint8_t)(1u << bid); if (!(m.hitKeys & k) || !m.rnbFirstHit[bid]) m.rnbFirstHit[bid] = d; m.hitKeys |= k; }   // rnbmod rnbRecHit
bool eeCanSwitch(const Battle& b, int r); void eePending(Battle& b, MoveId id); int pinchTarget(Battle& b, int hold, bool roomService); bool isMoxie(int a); void spreadKO(Battle& b, int target, int source, MoveId move);   // eff_abil.cpp
bool setItem(Battle& b, int r, ItemId it, int source = -1, EffRef srcEff = {});   // Pokemon.setItem (+ rnbmod S243, S275)
int modBoost(Battle& b, int r, int stat, int stage);   // runEvent('ModifyBoost')
int calculateStat(Battle& b, int r, int stat, int boost, int statUser);
int getWeight(Battle& b, int r);
int monDamage(Battle& b, int r, double d, int source, EffRef eff);   // Pokemon.damage (+ R&B wrapper)
int monHeal(Battle& b, int r, double d);
int pokemonFaint(Battle& b, int r, int source, EffRef eff);         // Pokemon.faint (+ R&B wrappers)
Relay setStatus(Battle& b, int r, CondId st, int source, EffRef srcEff, bool ignoreImm, bool srcGiven, bool effGiven);
CondId effStatus(EffRef e);   // effect.status
Relay trySetStatus(Battle& b, int r, CondId st, int source, EffRef srcEff);
bool cureStatus(Battle& b, int r, bool silent = false);
bool clearStatus(Battle& b, int r);
Relay addVolatile(Battle& b, int r, Vid v, int source = -1, EffRef srcEff = {}, bool srcGiven = false, bool effGiven = false);
bool removeVolatile(Battle& b, int r, Vid v);
Relay addVolatileLinked(Battle& b, int r, Vid v, int source, EffRef srcEff, Vid linked);   // Pokemon.addVolatile(status, source, sourceEffect, linkedStatus)
EffState* getVol(Battle& b, int r, Vid v);
bool hasVol(const Battle& b, int r, Vid v);
void deleteVol(Battle& b, int r, Vid v);   // `delete pokemon.volatiles[x]` (no End event)
bool protectUseMove(MoveId m);              // sim.js e2e E-04: a move whose use counts toward protectUses
bool romAiDecision(Battle& b, const uint8_t* romEff);   // rnbmod romAiProbe + sim.js romProtectUses at an AI move decision (mons.cpp)
bool itemHasCb(ItemId it, const char* cb);
void computeMoveSupport();
bool moveSupported(MoveId m);
void holdBerries(Battle& b);
EffState* getSideCond(Battle& b, int s, Vid v);   // side.sideConditions[v]
bool hasSideCond(const Battle& b, int s, Vid v);
Relay addSideCondition(Battle& b, int s, Vid v, int source, EffRef srcEff);
bool removeSideCondition(Battle& b, int s, Vid v);
bool setWeather(Battle& b, CondId w, int source, EffRef srcEff);
bool clearWeather(Battle& b);
bool setTerrain(Battle& b, Vid t, int source, EffRef srcEff);   // Field.setTerrain (+ rnbmod: an ability's terrain is permanent)
bool clearTerrain(Battle& b);
inline bool isTerrain(const Battle& b, MoveId t) { return b.terrain == (Vid)(VMOVE | t); }   // Field.isTerrain (no TryTerrain handler exists)
bool semiInvulnerable(const Battle& b, int r);   // Pokemon.isSemiInvulnerable
void restoreFutureUser(Battle& b);   // Future Sight's hit is over (or the step stops inside it: JS's finally): the user's own boosts, types, status, HP, item
void directDamage(Battle& b, double d, int target, int source, EffRef eff);   // battle.directDamage (no Damage event)
int calcRecoilDamage(Battle& b, int dealt, const ActiveMove& move, int pokemon);
bool hasDamageCallback(MoveId id);
bool eatItem(Battle& b, int r, bool force = false, int source = -1, EffRef srcEff = {});
bool custapUnnerved(Battle& b, int r, bool needHp);   // effects.cpp: an opposing active Unnerve / As One (rnbmod's Custap checks)
bool useItem(Battle& b, int r, int source = -1, EffRef srcEff = {});
void whiteHerbCheck(Battle& b, int r);   // effects.cpp: rnbmod's singleEvent('Start', White Herb) once a stage is negative
ItemId takeItem(Battle& b, int r, int source);
bool runImmunityType(Battle& b, int r, int type, bool message, int8_t ignoreImmunity = -1, uint32_t ignoreTypes = 0);   // Pokemon.runImmunity
bool runStatusImmunity(Battle& b, int r, const char* type, bool message);
int runEffectiveness(Battle& b, int r, const ActiveMove& move);
int typeEffectiveness(int atkType, int defType);   // -1/0/1, 9 = immune handled separately
bool typeImmune(int atkType, int defType);
bool statusTypeImmune(Battle& b, int r, const char* what);
void clearVolatile(Battle& b, int r, bool includeSwitchFlags = true);
Boosts getCappedBoost(Battle& b, int r, const Boosts& in);
int boostBy(Battle& b, int r, const Boosts& bo);
Relay battleBoost(Battle& b, const Boosts& boost, int target, int source, EffRef eff, bool isSecondary, bool isSelf, bool tgtGiven, bool srcGiven, bool effGiven);
int spreadDamage1(Battle& b, Relay dmg, int target, int source, EffRef eff, bool instafaint, Relay* out);   // one target
Relay battleDamage(Battle& b, double dmg, int target, int source, EffRef eff, bool instafaint = false, bool tgtGiven = true, bool srcGiven = true, bool effGiven = true);
Relay battleHeal(Battle& b, double dmg, int target, int source, EffRef eff, bool tgtGiven = true, bool srcGiven = true, bool effGiven = true, bool drainStr = false);
bool checkMoveMakesContact(Battle& b, uint64_t flags, int attacker, int defender);
EffState* getPseudo(Battle& b, MoveId m);   // field.pseudoWeather[m], or null
inline bool hasPseudo(const Battle& b, MoveId m) { for (int i = 0; i < b.npseudo; i++) if (b.pseudo[i].id == (Vid)(VMOVE | m)) return true; return false; }
Relay addPseudoWeather(Battle& b, MoveId m, int source, EffRef srcEff);
bool removePseudoWeather(Battle& b, MoveId m);
int isGrounded(Battle& b, int r, bool negateImmunity = false);   // 1 true, 0 false, -1 null (Levitate)
int setAbility(Battle& b, int r, AbilityId ab, int source = -1, EffRef srcEff = {}, bool fromForme = false, bool transform = false); bool transformInto(Battle& b, int r, int target, EffRef eff);
bool runMegaEvo(Battle& b, int r);   // BattleActions.runMegaEvo (mons.cpp)   // Pokemon.setAbility: -1 false, else the old ability id
int getLocOf(const Battle& b, int user, int target);
int getAtLoc(const Battle& b, int user, int loc);
bool isAdjacent(const Battle& b, int a, int c);
int canSwitch(const Battle& b, int s);
int benchOf(const Battle& b, int s, int slot);   // unfainted benched mons of a side (slot >= 0: of the trainer who fills that slot)
bool intimDefer(const Battle& b, int r);          // rnbmod rnbIntimDefer (S218)
bool validTargetLoc(const Battle& b, int loc, int src, Tgt t);
bool foePokemonLeft(const Battle& b, int s);
void getMoveRequestData(Battle& b, int r, bool* trapped, std::vector<int>* moveSlots, MoveId* locked);
MoveId getLockedMove(Battle& b, int r);
void fillMoveRequest(Battle& b, int s);   // side.reqLocked / reqSlot / reqTrapped from getMoveRequestData

// ---------------- moves (moves.cpp)
void runMove(Battle& b, MoveId move, int pokemon, int targetLoc, EffRef sourceEffect, int originalTarget, bool externalMove);
bool useMove(Battle& b, MoveId move, int pokemon, int target, EffRef sourceEffect);
bool useMoveNested(Battle& b, MoveId move, int pokemon, int target, EffRef sourceEffect, bool bounced = false);   // actions.useMove from a move's handler
Relay tryMoveHitBide(Battle& b, int target, int pokemon, int fixedDamage);
int getDamage(Battle& b, int source, int target, ActiveMove& move, bool suppress, bool* undefinedOut);
int modifyDamage(Battle& b, int baseDamage, int pokemon, int target, ActiveMove& move, bool suppress, int forceRoll, int* randBase = nullptr);   // randBase: the damage the randomizer is given
void setActiveMove(Battle& b, const ActiveMove* m, int pokemon, int target);
void clearActiveMove(Battle& b, bool failed);
ActiveMove makeActiveMove(MoveId id);
void copyVolatileFrom(Battle& b, int r, int from);
SlotCond* getSlotCond(Battle& b, int bid, Vid v);   // side.slotConditions[slot][v]
bool addSlotCondition(Battle& b, int bid, Vid v, int source, EffRef srcEff);
bool removeSlotCondition(Battle& b, int bid, Vid v);
void futureMoveHit(Battle& b, int source, int target, MoveId id, bool infiltrates, bool normal);   // moves.cpp: the futuremove condition's trySpreadMoveHit
void runPendingFuture(Battle& b);   // rnbmod S270
bool canDrag(const Battle& b, int s);   // battle.canSwitch(side) inside forceSwitch / Red Card (rnbmod S252)
int getRandomTarget(Battle& b, int pokemon, Tgt t);
int getTarget(Battle& b, int pokemon, MoveId move, int targetLoc, int originalTarget);
bool sheerForceEligible(const ActiveMove& m);
void mindBlown(Battle& b, int pokemon, MoveId id);   // half of max HP as recoil (Steel Beam)
bool setType(Battle& b, int r, const uint8_t* types, int n);   // Pokemon.setType (0 = '???'); false for Arceus / Silvally

// ---------------- flow (flow.cpp)
void addToQueue(Battle& b, Action a);   // queue.addChoice (resolveAction)
void insertChoice(Battle& b, Action a, bool midTurn = false);
void queueSort(Battle& b);
bool cancelAction(Battle& b, int pokemon);
bool cancelMove(Battle& b, int pokemon);
int willMove(Battle& b, int pokemon);   // index or -1
void getActionSpeedA(Battle& b, Action& a);
void turnLoop(Battle& b);
bool runAction(Battle& b, Action a);
void endTurn(Battle& b);
void makeRequest(Battle& b, ReqState t);
bool faintMessages(Battle& b, bool lastFirst = false, bool forceCheck = false, bool checkWin = true);
bool checkWin(Battle& b, int faintSide);
void checkFainted(Battle& b);
Relay switchIn(Battle& b, int pokemon, int pos, EffRef sourceEffect, bool isDrag);   // returns TRUE_/FALSE_/OBJ(1)='pursuitfaint'
void runSwitch(Battle& b, int pokemon);
int comparePriorityA(const Action& a, const Action& c);
void addLog(Battle& b, const char* what, int mon = -1, const char* extra = nullptr);
}  // namespace rnb
