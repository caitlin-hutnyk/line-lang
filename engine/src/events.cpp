// Event core: a port of Battle.runEvent / singleEvent / fieldEvent / eachEvent / findEventHandlers / resolvePriority / speedSort
// (@pkmn/sim 0.10.11 battle.js) plus the R&B residual ordering (rnbmod.js C19) and the checker's dice semantics (prove.js).
#include <algorithm>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static const char* EVN[E_COUNT] = {"BeforeMove", "MoveAborted", "AfterMove", "ModifyType", "ModifyMove", "TryMove", "UseMoveMessage", "Try", "PrepareHit",
  "TryHit", "TryPrimaryHit", "Invulnerability", "Immunity", "NegateImmunity", "ModifyAccuracy", "Accuracy", "ModifyBoost", "BasePower", "ModifyCritRatio",
  "CriticalHit", "ModifyAtk", "ModifyDef", "ModifySpA", "ModifySpD", "ModifySpe", "ModifyDamage", "WeatherModifyDamage", "ModifySTAB", "Effectiveness",
  "Damage", "DamagingHit", "AfterHit", "Hit", "AfterMoveSecondary", "AfterMoveSecondarySelf", "ModifySecondaries", "TryAddVolatile", "Start", "Restart",
  "End", "SetStatus", "AfterSetStatus", "ChangeBoost", "TryBoost", "AfterEachBoost", "AfterBoost", "Heal", "TryHeal", "Update", "Residual", "SwitchIn",
  "BeforeSwitchIn", "BeforeSwitchOut", "SwitchOut", "DragOut", "Faint", "BeforeFaint", "AfterFaint", "Flinch", "TrapPokemon", "MaybeTrapPokemon",
  "DisableMove", "LockMove", "SemiLockMove", "DeductPP", "FractionalPriority", "ModifyPriority", "ModifyTarget", "RedirectTarget", "OverrideAction",
  "BeforeTurn", "EatItem", "TryEatItem", "Eat", "UseItem", "AfterUseItem", "Use", "TakeItem", "AfterTakeItem", "ModifyWeight", "EmergencyExit", "Type",
  "MoveFail", "TryHitSide", "TryHitField", "AfterSubDamage", "TryImmunity", "SetAbility", "StallMove", "AfterMega", "Weather", "WeatherChange", "FieldResidual", "SideResidual", "TerrainChange", "ChargeMove", "HitField", "HitSide", "Swap", "Attract", "SetWeather", "PseudoWeatherChange"};
const char* evName(Ev e) { return e < E_COUNT ? EVN[e] : "?"; }
static const char* PREN[PRE_COUNT] = {"on", "onAlly", "onFoe", "onAny", "onSource"};

// ---------------------------------------------------------------- dice (prove.js PRNG.prototype.random / randomChance)
int Battle::random(int from, int to) {
  if (hooks && hooks->forcing >= 0) { if (rolling && from == 16 && !to) { rolling = false; return hooks->forcing; } hkStop(*this, SW_DICE); return 0; }   // FORCEV
  if (!tape && !hooks) { errors++; return from && to ? from : 0; }
  if (rolling && from == 16 && !to) { rolling = false; return draw(DK_ROLL, 16, 0, 0); }
  if (!to && from == 100) {
    EffRef e = curEffect(*this);
    if (e.k == EK_ABILITY && e.id == A_EFFECTSPORE) { static const int V[4] = {0, 11, 21, 50}; int v = draw(DK_SEC, 4, -1, 0); return V[v]; }
    const ActiveMove* m = hasActiveMove ? &activeMove : nullptr;
    if (krRoll) { krRoll = false; const int c = m->krFlinch * m->chanceMul >> m->krMul; return draw(DK_SEC, 2, c, 0) ? 99 : 0; }   // its own roll, beside the move's own secondaries
    const MoveData* md = m ? &DEX.moves[m->id] : nullptr;
    bool hasSec = md && m && !m->isBideRelease && (m->flingSec || (md->hasSecondaries && !m->secondariesDeleted) || (md->hasSelf && !m->selfDeleted) || m->curseSelf);   // (Curse: move.self, no chance: no die)
    if (!hasSec) { errors++; unsupported = "unmodelled die: random(100) outside a move with secondaries"; return 0; }
    int cs[8], nc = 0;
    if (md->hasSecondaries && !m->secondariesDeleted) for (auto& s : md->secondaries) if (s.chance >= 0) { const int ch = s.chance * m->chanceMul; bool dup = false; for (int i = 0; i < nc; i++) dup |= cs[i] == ch; if (!dup && nc < 8) cs[nc++] = ch; }
    if (md->hasSelf && !m->selfDeleted && md->selfChance >= 0) { const int ch = md->selfChance * m->chanceMul; bool dup = false; for (int i = 0; i < nc; i++) dup |= cs[i] == ch; if (!dup && nc < 8) cs[nc++] = ch; }
    int c = -1, k = 0; for (int i = 0; i < nc; i++) if (cs[i] > 0 && cs[i] < 100) { c = cs[i]; k++; }
    if (k == 0) return 0;
    if (k > 1) { errors++; unsupported = "several secondary chances"; return 0; }
    int v = draw(DK_SEC, 2, c, 0); return v ? 99 : 0;
  }
  int n = to ? to - from : from;
  return (to ? from : 0) + draw(DK_DIE, n, 0, 0);
}
bool Battle::randomChance(int num, int den) {
  if (hooks && hooks->forcing >= 0) { hkStop(*this, SW_DICE); return false; }   // FORCEV
  if (den == 24) den = 16;   // rnbmod: gen-6 crit table
  if (num <= 0) return false;
  if (num >= den) return true;
  if (!tape && !hooks) { errors++; return false; }
  return draw(DK_CHANCE, 2, num, den) == 0;
}
int Battle::draw(DieKind k, int n, int a, int bb) {
  if (hooks) return hooks->die(hooks, *this, k, n, a, bb);
  float w0 = k == DK_CHANCE ? (float)a / (float)bb : k == DK_SEC ? (a < 0 ? 0.11f : a / 100.0f) : -1.0f;
  return tape->next(k, n, w0);
}
// ---------------------------------------------------------------- math
int Battle::modify(int value, int num, int den) {
  uint32_t modifier = trunc((double)num * 4096 / den);
  return (int)trunc((trunc((double)value * modifier) + 2048 - 1) / 4096.0);
}
int Battle::modifyF(int value, double mod) {
  uint32_t modifier = trunc(mod * 4096);
  return (int)trunc((trunc((double)value * modifier) + 2048 - 1) / 4096.0);
}
void Battle::chainModify(int num, int den) {
  Frame& f = frames[eventDepth - 1];
  uint32_t prev = trunc(f.modifier * 4096); uint32_t next = trunc((double)num * 4096 / den);
  int32_t prod = (int32_t)((int64_t)prev * next + 2048);
  f.modifier = (double)(prod >> 12) / 4096;
}
void Battle::chainModifyF(double m) {
  Frame& f = frames[eventDepth - 1];
  uint32_t prev = trunc(f.modifier * 4096); uint32_t next = trunc(m * 4096);
  int32_t prod = (int32_t)((int64_t)prev * next + 2048);
  f.modifier = (double)(prod >> 12) / 4096;
}

// ---------------------------------------------------------------- registry
static std::vector<HEntry> REG_M[M_COUNT], REG_MC[M_COUNT], REG_A[A_COUNT], REG_I[I_COUNT], REG_C[C_COUNT];
static bool ANY[E_COUNT][PRE_COUNT];   // does any registered effect handle (event, prefix)? (fast skip in findPokemonHandlers)
// per effect: a bit per (event, prefix) it registered a handler for (findEntry: one test instead of a scan of its handlers)
constexpr int HBITS = E_COUNT * PRE_COUNT, HWORDS = (HBITS + 63) / 64;
struct HMask { uint64_t w[HWORDS]; };
static HMask MK_M[M_COUNT], MK_MC[M_COUNT], MK_A[A_COUNT], MK_I[I_COUNT], MK_C[C_COUNT];
static HMask* maskOf(EffKind k, uint16_t id) {
  switch (k) {
    case EK_MOVE: return &MK_M[id];
    case EK_ABILITY: return &MK_A[id];
    case EK_ITEM: return &MK_I[id];
    case EK_STATUS: return &MK_C[id];
    case EK_COND: return (id & VMOVE) ? &MK_MC[id & ~VMOVE] : &MK_C[id];
    default: return nullptr;
  }
}
static void markHandler(EffKind k, uint16_t id, Ev ev, Pre pre) { HMask* mk = maskOf(k, id); if (!mk) return; int bit = ev * PRE_COUNT + pre; mk->w[bit >> 6] |= 1ull << (bit & 63); }
static std::vector<std::string> UNREACHED;
static std::vector<HEntry>* regOf(EffKind k, uint16_t id) {
  switch (k) {
    case EK_MOVE: return &REG_M[id];
    case EK_ABILITY: return &REG_A[id];
    case EK_ITEM: return &REG_I[id];
    case EK_STATUS: return &REG_C[id];
    case EK_COND: return (id & VMOVE) ? &REG_MC[id & ~VMOVE] : &REG_C[id];
    default: return nullptr;
  }
}
std::string effKey(EffRef e) {
  switch (e.k) {
    case EK_MOVE: return "m:" + DEX.moveIds[e.id - 1];
    case EK_ABILITY: return "a:" + DEX.abilityIds[e.id - 1];
    case EK_ITEM: return "i:" + DEX.itemIds[e.id - 1];
    case EK_STATUS: return "c:" + DEX.condIds[e.id - 1];
    case EK_COND: return (e.id & VMOVE) ? "mc:" + DEX.moveIds[(e.id & ~VMOVE) - 1] : "c:" + DEX.condIds[e.id - 1];
    case EK_PSEUDO: return e.id == PS_DRAIN ? "p:drain" : e.id == PS_RECOIL ? "p:recoil" : "p:confused";
    default: return "";
  }
}
std::string effName(EffRef e) {
  switch (e.k) {
    case EK_MOVE: return DEX.moves[e.id].name;
    case EK_ABILITY: return DEX.abilities[e.id].name;
    case EK_ITEM: return DEX.items[e.id].name;
    case EK_STATUS: return DEX.conds[e.id].name;
    case EK_COND: return (e.id & VMOVE) ? DEX.moves[e.id & ~VMOVE].name : DEX.conds[e.id].name;
    default: return effKey(e);
  }
}
static Dex::Meta lookupMeta(const std::string& key, const std::string& cb) {
  std::string k = key + "|" + cb;
  auto it = std::lower_bound(DEX.metaList.begin(), DEX.metaList.end(), k, [](const std::pair<std::string, Dex::Meta>& a, const std::string& b) { return a.first < b; });
  if (it != DEX.metaList.end() && it->first == k) return it->second;
  return Dex::Meta();
}
static std::string cbName(Ev ev, Pre pre) { return std::string(PREN[pre]) + EVN[ev]; }
void reg(EffKind k, uint16_t id, Ev ev, Pre pre, HFn fn) {
  auto* v = regOf(k, id); if (!v) return;
  Dex::Meta m = lookupMeta(effKey({k, id}), cbName(ev, pre));
  v->push_back({ev, pre, fn, false, Relay(), m.hasOrder, m.order, m.priority, m.subOrder}); ANY[ev][pre] = true; markHandler(k, id, ev, pre);
}
void regConst(EffKind k, uint16_t id, Ev ev, Pre pre, Relay val) {
  auto* v = regOf(k, id); if (!v) return;
  Dex::Meta m = lookupMeta(effKey({k, id}), cbName(ev, pre));
  v->push_back({ev, pre, nullptr, true, val, m.hasOrder, m.order, m.priority, m.subOrder}); ANY[ev][pre] = true; markHandler(k, id, ev, pre);
}
void regUnreached(EffKind k, uint16_t id, const char* cb) { UNREACHED.push_back(effKey({k, id}) + "|" + cb); }
const std::vector<HEntry>* handlersOf(EffRef e) { return regOf(e.k, e.id); }
bool isImplemented(EffRef e, const std::string& cb) {
  extern bool inlineCallbackImplemented(EffRef e, const std::string& cb);   // implemented inline by id (moves.cpp / mons.cpp / flow.cpp); list in effects.cpp
  if (inlineCallbackImplemented(e, cb)) return true;
  if (cb == "durationCallback" || cb == "basePowerCallback" || cb == "beforeTurnCallback" || cb == "beforeMoveCallback") return false;
  std::string full = effKey(e) + "|" + cb;
  for (auto& u : UNREACHED) if (u == full) return true;
  auto* v = handlersOf(e); if (!v) return false;
  for (auto& h : *v) if (cbName(h.ev, h.pre) == cb) return true;
  return false;
}
static const HEntry* findEntry(EffRef e, Ev ev, Pre pre) {
  const HMask* mk = maskOf(e.k, e.id); if (!mk) return nullptr; const int bit = ev * PRE_COUNT + pre; if (!((mk->w[bit >> 6] >> (bit & 63)) & 1)) return nullptr;
  auto* v = handlersOf(e); if (!v) return nullptr;
  for (auto& h : *v) if (h.ev == ev && h.pre == pre) return &h;
  return nullptr;
}

// ---------------------------------------------------------------- handlers
struct RH {
  EffRef eff; const HEntry* he = nullptr; bool hasCb = false;
  double order = 4294967296.0, priority = 0, speed = 0, subOrder = 0; int32_t effectOrder = 0;
  int8_t holder = -1;
  uint8_t stKind = 0;   // 0 temp, 1 status, 2 volatile, 3 ability, 4 item, 5 side condition (of `side`), 6 the weather, 8 the terrain (7: pseudo-weathers)
  int8_t side = -1; bool own = false;   // own: the handler of the side / field itself (no custom holder: its duration runs down, it has an end)
  Vid vid = 0; uint32_t inst = 0; EffState tmp;
  int8_t index = -1, target = -1;
  bool switchInFromStart = false;
};
static int cmpRH(const RH& a, const RH& b) {
  double d = -((b.order) - (a.order)); if (d != 0) return d < 0 ? -1 : 1;
  d = b.priority - a.priority; if (d != 0) return d < 0 ? -1 : 1;
  d = b.speed - a.speed; if (d != 0) return d < 0 ? -1 : 1;
  d = -(b.subOrder - a.subOrder); if (d != 0) return d < 0 ? -1 : 1;
  int e = -(b.effectOrder - a.effectOrder); if (e != 0) return e < 0 ? -1 : 1;
  return 0;
}

EffState* stateOf(Battle& b, int holder, EffRef e) {
  if (holder < 0) return nullptr;
  Mon& m = b.M(holder);
  if (e.k == EK_STATUS) return &m.statusState;
  if (e.k == EK_ABILITY) return &m.abilityState;
  if (e.k == EK_ITEM) return &m.itemState;
  if (e.k == EK_COND) return getVol(b, holder, e.id);
  return nullptr;
}
EffRef curEffect(Battle& b) { return b.effect; }

static double holderSpeed(Battle& b, int holder) { return holder < 0 ? 0 : b.M(holder).speed; }
static void resolvePriority(Battle& b, RH& h, Ev ev, Pre pre, const HEntry* metaFrom, bool switchIn) {
  // order/priority/subOrder of the callback name `${pre}${ev}` (for the SwitchIn->onStart mapping: the onSwitchIn* keys, i.e. defaults)
  if (metaFrom) { if (metaFrom->hasOrder && metaFrom->order) h.order = metaFrom->order; h.priority = metaFrom->priority; h.subOrder = metaFrom->subOrder; }
  else if (ev == E_Residual && pre == PRE_ON && h.eff.k == EK_COND) { int o = (h.eff.id & VMOVE) ? DEX.moves[h.eff.id & ~VMOVE].condResidualOrder : DEX.conds[h.eff.id].residualOrder; if (o) h.order = o; }
  if (!h.subOrder) {
    switch (h.eff.k) {
      case EK_COND: h.subOrder = h.stKind == 9 ? 3 : h.stKind == 5 ? 4 : h.stKind == 6 || (h.stKind == 7 && h.tmp.fieldTgt) ? 5 : h.stKind == 8 ? 0 : 2; break;     // Condition; a side condition; weather / a field condition
      case EK_ABILITY: h.subOrder = h.eff.id == A_POISONTOUCH || h.eff.id == A_PERISHBODY ? 6 : h.eff.id == A_STALL ? 9 : 7; break;
      case EK_ITEM: h.subOrder = 8; break;
      default: h.subOrder = 0; break;           // Status, Move, Species: not in effectTypeOrder
    }
  }
  if (switchIn) { EffState* s = h.stKind == 0 ? nullptr : (h.stKind == 2 || h.stKind >= 5 ? &h.tmp : stateOf(b, h.holder, h.eff)); h.effectOrder = s ? s->effectOrder : 0; }
  if (h.holder >= 0) {   // (the speedOrder fraction: SwitchIn only; RedirectTarget takes effectOrder alone)
    h.speed = holderSpeed(b, h.holder);
    if (ev == E_TryHitSide && pre == PRE_ALLY && h.eff.k == EK_ABILITY && h.eff.id == A_MAGICBOUNCE) h.speed = b.M(h.holder).stats[SPE];   // (battle.js resolvePriority: Magic Bounce goes by the plain Speed)
    if (switchIn && ev == E_SwitchIn) { const int fpv = b.bid(h.holder); int idx = -1; for (int i = 0; i < 2 * b.nAct; i++) if (b.speedOrder[i] == fpv) idx = i; h.speed -= idx / (b.nAct * 2.0); }
  }
}
constexpr int HCAP = 48;
struct HList {   // fixed capacity, uninitialized storage (RH is trivially copyable): no per-event construction or allocation
  alignas(RH) unsigned char raw[HCAP * sizeof(RH)]; int n = 0;
  RH* h() { return reinterpret_cast<RH*>(raw); }
  void push_back(const RH& x) { if (n < HCAP) memcpy((void*)&h()[n++], &x, sizeof(RH)); }
  RH* data() { return h(); } int size() const { return n; } RH* begin() { return h(); } RH* end() { return h() + n; } RH& operator[](int i) { return h()[i]; }
  void insertFront(const RH& x) { if (n < HCAP) { memmove((void*)&h()[1], (void*)&h()[0], n * sizeof(RH)); memcpy((void*)&h()[0], &x, sizeof(RH)); n++; } } };
// findPokemonEventHandlers(pokemon, callbackName, getKey='duration' when dur)
static void findPokemonHandlers0(Battle& b, int r, Ev ev, Pre pre, bool dur, HList& out);
static inline void findPokemonHandlers(Battle& b, int r, Ev ev, Pre pre, bool dur, HList& out) {   // (most calls end here: no effect handles it)
  if (!ANY[ev][pre] && !dur && !(ev == E_SwitchIn && pre == PRE_ON)) return;
  findPokemonHandlers0(b, r, ev, pre, dur, out);
}
static void findPokemonHandlers0(Battle& b, int r, Ev ev, Pre pre, bool dur, HList& out) {
  Mon& m = b.M(r);
  auto add = [&](EffRef e, uint8_t stKind, EffState* st) {
    const HEntry* he = findEntry(e, ev, pre); bool fromStart = false; const HEntry* meta = he;
    if (!he && ev == E_SwitchIn && pre == PRE_ON && (e.k == EK_ABILITY || e.k == EK_ITEM) && !findEntry(e, E_SwitchIn, PRE_ANY)) {   // getCallback: onSwitchIn -> onStart
      he = findEntry(e, E_Start, PRE_ON); fromStart = he != nullptr; meta = nullptr;
    }
    bool durOnly = !he && dur && st && st->duration > 0;
    if (!he && !durOnly) return;
    RH h; h.eff = e; h.he = he; h.hasCb = he != nullptr; h.holder = (int8_t)r; h.stKind = stKind; h.switchInFromStart = fromStart;
    if ((stKind == 2 || stKind == 9) && st) { h.vid = st->id; h.inst = st->instance; h.tmp = *st; }
    resolvePriority(b, h, ev, pre, meta, ev == E_SwitchIn || ev == E_RedirectTarget);
    if (fromStart) h.priority = e.k == EK_ABILITY ? DEX.abilities[e.id].switchInPriority : DEX.items[e.id].switchInPriority;   // onSwitchInPriority on an effect whose onStart runs as its onSwitchIn (Unnerve 1)
    out.push_back(h);
  };
  if (m.status) add({EK_STATUS, m.status}, 1, &m.statusState);
  for (int i = 0; i < m.nvol; i++) add(effCond(m.vol[i].id), 2, &m.vol[i]);
  if (m.ability) add({EK_ABILITY, m.ability}, 3, &m.abilityState);
  if (m.item) add({EK_ITEM, m.item}, 4, &m.itemState);
  if (b.nslotc && r == b.activeRef(r / 6, m.position)) { const int bid = b.bid(r);
    for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].bid == bid && !b.slotc[i].pend) { add(effCond(b.slotc[i].st.id), 9, &b.slotc[i].st); } }
}
// findSideEventHandlers(side, callbackName, getKey, customHolder) / findFieldEventHandlers (the weather)
static void findSideHandlers(Battle& b, int s, Ev ev, Pre pre, bool dur, int custom, HList& out) {
  Side& sd = b.side[s]; if (!sd.ncond || (!ANY[ev][pre] && !dur)) return;
  for (int i = 0; i < sd.ncond; i++) { EffState& st = sd.cond[i]; const EffRef e = effCond(st.id); const HEntry* he = findEntry(e, ev, pre);
    if (!he && !(dur && st.duration > 0)) continue;
    RH h; h.eff = e; h.he = he; h.hasCb = he != nullptr; h.holder = (int8_t)custom; h.stKind = 5; h.side = (int8_t)s; h.own = custom < 0; h.vid = st.id; h.inst = st.instance; h.tmp = st;
    if (!he) { const MoveData& d = DEX.moves[st.id & ~VMOVE]; if (d.condSideOrder) h.order = d.condSideOrder; h.subOrder = d.condSideSub; }
    resolvePriority(b, h, ev, pre, he, ev == E_SwitchIn || ev == E_RedirectTarget); out.push_back(h); }
}
static void findWeatherHandlers(Battle& b, Ev ev, Pre pre, bool dur, int custom, HList& out) {
  if (!b.weather) return; const EffRef e = effCond(b.weather); const HEntry* he = findEntry(e, ev, pre);
  if (!he && !(dur && b.weatherState.duration > 0)) return;
  RH h; h.eff = e; h.he = he; h.hasCb = he != nullptr; h.holder = (int8_t)custom; h.stKind = 6; h.own = custom < 0; h.tmp = b.weatherState;
  resolvePriority(b, h, ev, pre, he, ev == E_SwitchIn || ev == E_RedirectTarget); out.push_back(h);
}
// field.pseudoWeather (Showdown's findFieldEventHandlers looks at them before the weather)
static void findPseudoHandlers(Battle& b, Ev ev, Pre pre, bool dur, int custom, HList& out) {
  for (int i = 0; i < b.npseudo; i++) { EffState& st = b.pseudo[i]; const EffRef e = effCond(st.id); const HEntry* he = findEntry(e, ev, pre);
    if (!he && !(dur && st.duration > 0)) continue;
    RH h; h.eff = e; h.he = he; h.hasCb = he != nullptr; h.holder = (int8_t)custom; h.stKind = 7; h.own = custom < 0; h.vid = st.id; h.inst = st.instance; h.tmp = st;
    if (!he) { static const MoveId O[6] = {M_TRICKROOM, M_GRAVITY, M_WATERSPORT, M_MUDSPORT, M_WONDERROOM, M_MAGICROOM};   // onFieldResidualOrder 27, SubOrder 1..6
      for (int k = 0; k < 6; k++) if (st.id == (Vid)(VMOVE | O[k])) { h.order = 27; h.subOrder = k + 1; } }
    resolvePriority(b, h, ev, pre, he, ev == E_SwitchIn || ev == E_RedirectTarget); out.push_back(h); }
}
static void findTerrainHandlers(Battle& b, Ev ev, Pre pre, bool dur, int custom, HList& out) {   // (dur: the terrain's own end-of-turn handler, no callback)
  if (!b.terrain) return; const EffRef e = effCond(b.terrain); const HEntry* he = findEntry(e, ev, pre);
  if (!he && !(dur && b.terrainState.duration > 0)) return;
  RH h; h.eff = e; h.he = he; h.hasCb = he != nullptr; h.holder = (int8_t)custom; h.stKind = 8; h.own = custom < 0; h.tmp = b.terrainState;
  if (!he) { h.order = 27; h.subOrder = 7; }   // onFieldResidualOrder / SubOrder of the four terrains
  resolvePriority(b, h, ev, pre, he, ev == E_SwitchIn || ev == E_RedirectTarget); out.push_back(h);
}
static bool prefixed(Ev e) { return !(e == E_BeforeTurn || e == E_Update || e == E_Weather || e == E_WeatherChange || e == E_TerrainChange); }
static void findEventHandlers(Battle& b, int target, Ev ev, int source, HList& out) {
  bool sides = false;   // the target bubbles up to its side
  if (target >= 0) {
    const Mon& t = b.M(target);
    if (t.isActive || (source >= 0 && b.M(source).isActive)) {
      sides = true;
      findPokemonHandlers(b, target, ev, PRE_ON, false, out);
      if (prefixed(ev)) {
        int s = target / 6;
        for (int p = 0; p < b.nAct; p++) { const int al = b.activeRef(s, p); if (al >= 0 && b.M(al).hp > 0 && !b.M(al).fainted) { findPokemonHandlers(b, al, ev, PRE_ALLY, false, out); findPokemonHandlers(b, al, ev, PRE_ANY, false, out); } }
        for (int p = 0; p < b.nAct; p++) { const int fo = b.activeRef(1 - s, p); if (fo >= 0 && b.M(fo).hp > 0 && !b.M(fo).fainted) { findPokemonHandlers(b, fo, ev, PRE_FOE, false, out); findPokemonHandlers(b, fo, ev, PRE_ANY, false, out); } }
      }
    }
  }
  if (source >= 0 && prefixed(ev)) findPokemonHandlers(b, source, ev, PRE_SOURCE, false, out);
  if (sides && (b.side[0].ncond || b.side[1].ncond)) for (int s = 0; s < 2; s++) {
    if (s == target / 6) findSideHandlers(b, s, ev, PRE_ON, false, -1, out); else if (prefixed(ev)) findSideHandlers(b, s, ev, PRE_FOE, false, -1, out);
    if (prefixed(ev)) findSideHandlers(b, s, ev, PRE_ANY, false, -1, out); }
  if (b.npseudo) findPseudoHandlers(b, ev, PRE_ON, false, -1, out);
  findWeatherHandlers(b, ev, PRE_ON, false, -1, out);
  findTerrainHandlers(b, ev, PRE_ON, false, -1, out);
}

// ---------------------------------------------------------------- calling
static EffState* liveState(Battle& b, RH& h) {
  switch (h.stKind) {
    case 1: return &b.M(h.holder).statusState;
    case 3: return &b.M(h.holder).abilityState;
    case 4: return &b.M(h.holder).itemState;
    case 2: { EffState* s = getVol(b, h.holder, h.vid); if (s && s->instance == h.inst) return s; return &h.tmp; }
    case 5: { EffState* s = getSideCond(b, h.side, h.vid); if (s && s->instance == h.inst) return s; return &h.tmp; }
    case 9: { for (int i = 0; i < b.nslotc; i++) if (b.slotc[i].st.instance == h.inst) return &b.slotc[i].st; return &h.tmp; }
    case 6: return b.weather == h.eff.id ? &b.weatherState : &h.tmp;
    case 7: { EffState* s = getPseudo(b, (MoveId)(h.vid & ~VMOVE)); if (s && s->instance == h.inst) return s; return &h.tmp; }
    case 8: return b.terrain == h.eff.id ? &b.terrainState : &h.tmp;
    default: return &h.tmp;
  }
}
static Relay callEntry(Battle& b, const HEntry* he, HCtx& c) {
  if (he->isConst) return he->constVal;
  return he->fn(b, c);
}
Relay runEvent(Battle& b, Ev ev, int target, int source, EffRef srcEff, Relay relay, bool onEffect, bool fastExit, const char* typeArg) {
  if (b.eventDepth >= 15) { b.errors++; b.unsupported = "event stack overflow"; return relay; }
  HList hs;
  findEventHandlers(b, target, ev, source, hs);
  if (onEffect && !srcEff.none()) {
    const HEntry* he = findEntry(srcEff, ev, PRE_ON);
    if (he) { RH h; h.eff = srcEff; h.he = he; h.hasCb = true; h.holder = (int8_t)target; h.stKind = 0; resolvePriority(b, h, ev, PRE_ON, he, false); hs.insertFront(h); }
  }
  if (hs.n == 0) { if (relay.k == Relay::NUM && relay.n >= 0 && relay.n == std::floor(relay.n)) relay.n = b.modifyF((int)relay.n, 1); return relay.k == Relay::UNDEF || relay.k == Relay::NUL ? Relay::t() : relay; }
  if (ev == E_Invulnerability || ev == E_TryHit || ev == E_DamagingHit) {
    std::stable_sort(hs.begin(), hs.end(), [](const RH& a, const RH& c) { if (a.order != c.order) return a.order < c.order; if (a.priority != c.priority) return a.priority > c.priority; return a.index < c.index; });
  } else if (fastExit) {
    std::stable_sort(hs.begin(), hs.end(), [&](const RH& a, const RH& c) { if (a.priority != c.priority) return a.priority > c.priority; if (a.speed != c.speed) return a.speed > c.speed;
      if (a.holder >= 0 && c.holder >= 0 && a.holder != c.holder) { int ea = b.M(a.holder).abilityState.effectOrder, ec = b.M(c.holder).abilityState.effectOrder; if (ea != ec) return ea < ec; } return false; });
  } else speedSort(b, hs.data(), (int)hs.size(), cmpRH);
  bool hasRelay = !(relay.k == Relay::UNDEF || relay.k == Relay::NUL);
  if (!hasRelay) relay = Relay::t();
  Battle::Frame& f = b.frames[b.eventDepth++]; f.id = ev; f.target = (int8_t)target; f.source = (int8_t)source; f.effect = srcEff; f.modifier = 1; f.hasModifier = true;
  for (auto& h : hs) {
    if (h.eff.k == EK_STATUS && (h.holder < 0 || b.M(h.holder).status != h.eff.id)) continue;
    if (h.eff.k == EK_ABILITY && h.holder >= 0 && (DEX.abilities[h.eff.id].flags & AF_BREAKABLE) && suppressingAbility(b, h.holder)) continue;   // suppressed by Mold Breaker
    if (h.eff.k == EK_ITEM && h.holder >= 0 && ev != E_Start && ev != E_SwitchIn && ev != E_TakeItem && ignoringItem(b, h.holder)) continue;
    if (h.eff.k == EK_ABILITY && h.holder >= 0 && ev != E_End && ignoringAbility(b, h.holder)) continue;
    if (ev == E_DamagingHit && h.eff.k == EK_ITEM && h.he->pre == PRE_ON && b.hasActiveMove && b.activeMove.disg && (b.activeMove.disg >> b.bid(h.holder) & 1)) continue;   // rnbmod S189: no "when hit" item on a Disguise-absorbed hit
    HCtx c; c.relay = relay; c.hasRelay = hasRelay; c.target = target; c.source = source; c.srcEff = srcEff; c.holder = h.holder; c.side = h.side; c.ev = ev; c.typeArg = typeArg;
    EffRef pe = b.effect; EffState* ps = b.effectState;
    b.effect = h.eff; c.st = liveState(b, h); b.effectState = c.st; if (h.stKind == 7) c.st->fieldTgt = true;
    Relay rv = callEntry(b, h.he, c);
    b.effect = pe; b.effectState = ps;
    if (!rv.isUndef()) { relay = rv; if (!relay.truthy() || fastExit) break; }
  }
  b.eventDepth--;
  if (relay.k == Relay::NUM && relay.n >= 0 && relay.n == std::floor(relay.n)) relay.n = b.modifyF((int)relay.n, f.modifier);
  return relay;
}
void runEventArr(Battle& b, Ev ev, const int* targets, int n, int source, EffRef srcEff, Relay* relays, bool hasRelay) {
  HList hs;
  for (int i = 0; i < n; i++) { HList cur; findEventHandlers(b, targets[i], ev, source, cur); for (auto& h : cur) { h.target = (int8_t)targets[i]; h.index = (int8_t)i; hs.push_back(h); } }
  if (ev == E_Invulnerability || ev == E_TryHit || ev == E_DamagingHit)
    std::stable_sort(hs.begin(), hs.end(), [](const RH& a, const RH& c) { if (a.order != c.order) return a.order < c.order; if (a.priority != c.priority) return a.priority > c.priority; return a.index < c.index; });
  else speedSort(b, hs.data(), (int)hs.size(), cmpRH);
  if (!hasRelay) for (int i = 0; i < n; i++) relays[i] = Relay::t();
  Battle::Frame& f = b.frames[b.eventDepth++]; f.id = ev; f.target = -1; f.source = (int8_t)source; f.effect = srcEff; f.modifier = 1; f.hasModifier = true;
  for (auto& h : hs) {
    if (h.index >= 0) { const Relay& tr = relays[h.index]; if (!tr.truthy() && !(tr.k == Relay::NUM && tr.n == 0 && ev == E_DamagingHit)) continue; }
    if (h.eff.k == EK_STATUS && (h.holder < 0 || b.M(h.holder).status != h.eff.id)) continue;
    if (h.eff.k == EK_ABILITY && h.holder >= 0 && (DEX.abilities[h.eff.id].flags & AF_BREAKABLE) && suppressingAbility(b, h.holder)) continue;   // suppressed by Mold Breaker
    if (h.eff.k == EK_ITEM && h.holder >= 0 && ev != E_Start && ev != E_SwitchIn && ev != E_TakeItem && ignoringItem(b, h.holder)) continue;
    if (h.eff.k == EK_ABILITY && h.holder >= 0 && ev != E_End && ignoringAbility(b, h.holder)) continue;
    if (ev == E_DamagingHit && h.eff.k == EK_ITEM && h.he->pre == PRE_ON && b.hasActiveMove && b.activeMove.disg && (b.activeMove.disg >> b.bid(h.holder) & 1)) continue;   // rnbmod S189: no "when hit" item on a Disguise-absorbed hit
    HCtx c; c.relay = hasRelay ? relays[h.index] : Relay::t(); c.hasRelay = hasRelay; c.target = h.target; c.source = source; c.srcEff = srcEff; c.holder = h.holder; c.side = h.side; c.ev = ev;
    b.frames[b.eventDepth - 1].target = h.target;
    EffRef pe = b.effect; EffState* ps = b.effectState;
    b.effect = h.eff; c.st = liveState(b, h); b.effectState = c.st; if (h.stKind == 7) c.st->fieldTgt = true;
    Relay rv = callEntry(b, h.he, c);
    b.effect = pe; b.effectState = ps;
    if (!rv.isUndef()) {
      if (!rv.truthy()) { relays[h.index] = rv; bool all = true; for (int i = 0; i < n; i++) all &= !relays[i].truthy(); if (all) break; }
      else if (hasRelay) relays[h.index] = rv;
    }
  }
  b.eventDepth--;
}
bool hasHandler(EffRef e, Ev ev, Pre pre) { return findEntry(e, ev, pre) != nullptr; }
Relay singleEvent(Battle& b, Ev ev, EffRef eff, EffState* st, int target, int source, EffRef srcEff, Relay relay, HFn custom, const HEntry* customEntry, const char* typeArg) {
  bool hasRelay = !relay.isUndef(); if (!hasRelay) relay = Relay::t();
  if (eff.k == EK_STATUS && target >= 0 && b.M(target).status != eff.id) return relay;
  if (ev == E_SwitchIn && eff.k == EK_ABILITY && (DEX.abilities[eff.id].flags & AF_BREAKABLE) && suppressingAbility(b, target)) return relay;
  if (eff.k == EK_ITEM && target >= 0 && ev != E_Start && ev != E_TakeItem && ignoringItem(b, target)) return relay;
  if (eff.k == EK_ABILITY && target >= 0 && ev != E_End && ignoringAbility(b, target)) return relay;
  const HEntry* he = customEntry ? customEntry : findEntry(eff, ev, PRE_ON);
  if (!he && !custom) return relay;
  HCtx c; c.relay = relay; c.hasRelay = hasRelay; c.target = target; c.source = source; c.srcEff = srcEff; c.holder = target; c.ev = ev; c.typeArg = typeArg;
  EffRef pe = b.effect; EffState* ps = b.effectState;
  b.effect = eff; c.st = st ? st : &b.scratchState; if (!st) b.scratchState = EffState(); b.effectState = c.st;
  Battle::Frame& f = b.frames[b.eventDepth++]; f.id = ev; f.target = (int8_t)target; f.source = (int8_t)source; f.effect = srcEff; f.modifier = 1; f.hasModifier = false;
  Relay rv = custom ? custom(b, c) : callEntry(b, he, c);
  b.eventDepth--;
  b.effect = pe; b.effectState = ps;
  return rv.isUndef() ? relay : rv;
}
double numEvent(Battle& b, Ev e, int target, int source, EffRef srcEff, double v, bool onEffect) {
  Relay r = runEvent(b, e, target, source, srcEff, Relay::num(v), onEffect);
  return r.k == Relay::NUM ? r.n : (r.truthy() ? v : 0);
}
void eachEvent(Battle& b, Ev ev) {
  int act[4]; const int n = b.allActive(act);
  EffRef eff = b.effect;
  if (ev == E_Weather && b.rnbHasEOTRank && b.rnbResidualTurn == b.turn) {   // rnbmod S234b: the end-of-turn order, until a side has nobody left
    auto rk = [&](int r) { const int i = b.bid(r); return i >= 0 && i < 4 ? (int)b.rnbEOTRank[i] : 9; };
    std::stable_sort(act, act + n, [&](int x, int y) { return rk(x) < rk(y); });
    for (int i = 0; i < n; i++) { bool out = false; for (int s = 0; s < 2; s++) { bool all = true; for (int k = 0; k < b.side[s].n; k++) all &= b.side[s].team[k].hp <= 0 || b.side[s].team[k].fainted; out |= all; }
      if (out) break; runEvent(b, ev, act[i], -1, eff, Relay::undef()); }
    eachEvent(b, E_Update); return;
  }
  speedSort(b, act, n, [&](int x, int y) { double d = b.M(y).speed - b.M(x).speed; return d < 0 ? -1 : d > 0 ? 1 : 0; });
  for (int i = 0; i < n; i++) runEvent(b, ev, act[i], -1, eff, Relay::undef());
  if (ev == E_Weather) eachEvent(b, E_Update);
}

// R&B ROM_EOT case index per Showdown residual effect (rnbmod.js), -1 = not listed
static int romEot(EffRef e) {
  if (e.k == EK_STATUS || e.k == EK_COND) {
    if (e.k == EK_STATUS || !(e.id & VMOVE)) {
      switch (e.id) { case C_PSN: return 6; case C_TOX: return 8; case C_BRN: return 10; case C_PARTIALLYTRAPPED: case C_HELLROOMMAGMASTORM: return 16;
        case C_RNBIC5: return 5; case C_RNBIC7: return 7; case C_RNBIC9: return 9; case C_RNBIC11: return 11; case C_RNBIC13: return 13; case C_RNBIC15: return 15;
        case C_RNBIC17: return 17; default: return -1; }
    }
    if (e.id == (Vid)(VMOVE | M_ROOST)) return 35;   // rnbmod ROM_EOT roost
    if (e.id == (Vid)(VMOVE | M_DISABLE)) return 22;
    if (e.id == (Vid)(VMOVE | M_ENCORE)) return 23;
    if (e.id == (Vid)(VMOVE | M_THROATCHOP)) return 38;
    if (e.id == (Vid)(VMOVE | M_CURSE)) return 14;
    switch (e.id & ~VMOVE) { case M_INGRAIN: return 0; case M_AQUARING: return 1; case M_LEECHSEED: return 4; case M_NIGHTMARE: return 12; case M_OCTOLOCK: return 18; case M_UPROAR: return 19; case M_MAGNETRISE: return 24;
      case M_TELEKINESIS: return 25; case M_HEALBLOCK: return 26; case M_EMBARGO: return 27; case M_LOCKON: return 28; case M_CHARGE: return 29; case M_LASERFOCUS: return 30; case M_TAUNT: return 31; case M_YAWN: return 32; case M_ELECTRIFY: return 36; case M_POWDER: return 37; default: break; }
    return -1;
  }
  if (e.k == EK_ITEM) { switch (e.id) { case I_LEFTOVERS: case I_BLACKSLUDGE: return 3; case I_STICKYBARB: case I_TOXICORB: case I_FLAMEORB: return 34; default: return -1; } }
  return -1;
}
static void fieldEventCore(Battle& b, Ev ev, const int* targets, int nt);
// rnbmod's fieldEvent wrapper, S206: for the Residual event every active non-Poison holder of Black Sludge (getItem: the raw item; HP > 0) gets
// the 'rnbic5'..'rnbic17' volatiles (in that order: addVolatile, so effectOrder advances as on JS), and loses them after (no End event)
void fieldEvent(Battle& b, Ev ev, const int* targets, int nt) {
  static const CondId ICK[7] = {C_RNBIC5, C_RNBIC7, C_RNBIC9, C_RNBIC11, C_RNBIC13, C_RNBIC15, C_RNBIC17};
  int on[4]; int non = 0; int act[4]; const int nact = ev == E_Residual ? b.allActive(act) : 0;
  for (int i = 0; i < nact; i++) { const int r = act[i]; Mon& m = b.M(r);
    if (m.fainted || m.hp <= 0 || m.item != I_BLACKSLUDGE || hasType(b, r, T_POISON)) continue;
    on[non++] = r; for (CondId k : ICK) addVolatile(b, r, (Vid)k, -1, EffRef(), false, false); }
  fieldEventCore(b, ev, targets, nt);
  for (int i = 0; i < non; i++) for (CondId k : ICK) deleteVol(b, on[i], (Vid)k);
}
static void fieldEventCore(Battle& b, Ev ev, const int* targets, int nt) {
  bool residual = ev == E_Residual;
  if (residual) {   // rnbmod C19 wrapper: retaliate timers, residual turn
    for (int s = 0; s < 2; s++) { Side& sd = b.side[s]; if (sd.retalPending) { sd.retalPending = false; sd.retalTimer = 2; } sd.retal2 = false; if (sd.retalTimer != -128 && sd.retalTimer) sd.retalTimer--; }
    b.rnbResidualTurn = b.turn;
    b.rnbDeferFaint = true;   // EOT faint deferral wrapper
  }
  HList hs;
  if (residual) { findPseudoHandlers(b, E_FieldResidual, PRE_ON, true, -1, hs); findWeatherHandlers(b, E_FieldResidual, PRE_ON, true, -1, hs); findTerrainHandlers(b, E_FieldResidual, PRE_ON, true, -1, hs); }
  for (int s = 0; s < 2; s++) {
    if (residual) findSideHandlers(b, s, E_SideResidual, PRE_ON, true, -1, hs);
    for (int pos = 0; pos < b.nAct; pos++) {
    int r = b.activeRef(s, pos); if (r < 0) continue;
    if (ev == E_SwitchIn) findPokemonHandlers(b, r, E_SwitchIn, PRE_ANY, false, hs);
    if (targets) { bool in = false; for (int i = 0; i < nt; i++) in |= targets[i] == r; if (!in) continue; }
    findPokemonHandlers(b, r, ev, PRE_ON, residual, hs);
    findSideHandlers(b, s, ev, PRE_ON, false, r, hs);
    if (b.npseudo) findPseudoHandlers(b, ev, PRE_ON, false, r, hs);
    findWeatherHandlers(b, ev, PRE_ON, false, r, hs);
    findTerrainHandlers(b, ev, PRE_ON, false, r, hs);
    }
  }
  if (!residual) speedSort(b, hs.data(), (int)hs.size(), cmpRH);
  else {
    // rnbmod speedSort override for the Residual handler list: Showdown's sort first (ties shuffle), then the ROM battler-major order
    speedSort(b, hs.data(), (int)hs.size(), cmpRH);
    struct A { int r; double priority, speed; } act[4]; int ar[4]; const int na = b.allActive(ar);
    for (int i = 0; i < na; i++) { const int r = ar[i]; Mon& m = b.M(r);
      const bool cus = hasItem(b, r, I_CUSTAPBERRY) && m.hp > 0 && m.hp <= m.maxhp / (hasAbility(b, r, A_GLUTTONY) ? 2 : 4) && !custapUnnerved(b, r, false);   // S234: a holder at <= 1/4 HP NOW goes first in its bracket
      double pr = cus ? 0.1 : 0; if (m.rnbEotTurn == b.turn) { double fr = m.rnbEotFrac, base = m.rnbEotPrio - fr; pr = base + ((fr > 0 && hasItem(b, r, I_QUICKCLAW)) || cus ? 0.1 : fr < 0 ? fr : 0); }   // (Quick Claw: the same roll still puts it first)
      act[i] = {r, pr, (double)getActionSpeed(b, r)}; }
    speedSort(b, act, na, [](const A& x, const A& y) { double d = y.priority - x.priority; if (d != 0) return d < 0 ? -1 : 1; d = y.speed - x.speed; return d < 0 ? -1 : d > 0 ? 1 : 0; });
    int rank[12]; for (int i = 0; i < 12; i++) rank[i] = 9;
    for (int i = 0; i < na; i++) rank[act[i].r] = i;
    b.rnbHasEOTRank = true; for (int i = 0; i < 4; i++) b.rnbEOTRank[i] = 9;
    for (int i = 0; i < na; i++) { int bid = b.bid(act[i].r); if (bid >= 0 && bid < 4) b.rnbEOTRank[bid] = (int16_t)i; }
    struct K { int k0, k1, k2, k3; } ; std::vector<std::pair<K, RH>> ks;
    for (int i = 0; i < hs.size(); i++) { RH& h = hs[i]; K k;
      if (h.eff.k == EK_COND && (h.eff.id == C_FUTUREMOVE || h.eff.id == (Vid)(VMOVE | M_PERISHSONG))) k = {2, 0, 0, (int)i}; else if (h.stKind == 9) k = {0, h.eff.id == (Vid)(VMOVE | M_WISH) ? 1 : 3, 0, (int)i};
      else if (h.stKind == 6) k = {0, 2, 0, (int)i}; else if (h.stKind == 8) k = {0, 3, 0, (int)i}; else if (h.holder < 0) k = {0, h.stKind == 5 ? 0 : 3, 0, (int)i};
      else { int c = romEot(h.eff); if (c < 0) c = h.eff.k == EK_ABILITY ? 2 : h.eff.k == EK_ITEM ? 3 : 30; k = {1, rank[h.holder], c, (int)i}; }
      ks.push_back({k, h}); }
    std::stable_sort(ks.begin(), ks.end(), [](auto& x, auto& y) { if (x.first.k0 != y.first.k0) return x.first.k0 < y.first.k0; if (x.first.k1 != y.first.k1) return x.first.k1 < y.first.k1;
      if (x.first.k2 != y.first.k2) return x.first.k2 < y.first.k2; return x.first.k3 < y.first.k3; });
    for (int i = 0; i < hs.size(); i++) hs[i] = ks[i].second;
  }
  for (int hi = 0; hi < hs.size(); hi++) {
    RH& h = hs[hi];
    if (h.holder >= 0 && b.M(h.holder).fainted && h.stKind != 9) continue;
    if (residual && h.stKind != 0) {
      EffState* s = liveState(b, h);
      if (s && s->duration > 0 && (h.stKind == 1 || h.stKind == 2 || h.own)) {
        s->duration--;
        if (!s->duration) {
          // handler.end: clearStatus / removeVolatile / clearAbility / clearItem
          if (h.stKind == 1) clearStatus(b, h.holder); else if (h.stKind == 2) removeVolatile(b, h.holder, h.vid);
          else if (h.stKind == 5) removeSideCondition(b, h.side, h.vid); else if (h.stKind == 6) clearWeather(b); else if (h.stKind == 7) removePseudoWeather(b, (MoveId)(h.vid & ~VMOVE)); else if (h.stKind == 8) clearTerrain(b);
          if (b.ended) { b.rnbDeferFaint = false; return; }
          continue;
        }
      }
    }
    // the effect may have been removed by an earlier handler
    if (h.stKind == 1) { if (b.M(h.holder).status != h.eff.id) continue; }   // statusState replaced
    if (h.stKind == 2) { EffState* s = getVol(b, h.holder, h.vid); if (!s || s->instance != h.inst) continue; }
    if (h.stKind == 5) { EffState* s = getSideCond(b, h.side, h.vid); if (!s || s->instance != h.inst) continue; }
    if (h.stKind == 7) { EffState* s = getPseudo(b, (MoveId)(h.vid & ~VMOVE)); if (!s || s->instance != h.inst) continue; }
    if (h.stKind == 3 && b.M(h.holder).ability != h.eff.id) continue;
    if (h.stKind == 4 && b.M(h.holder).item != h.eff.id) continue;
    if (h.hasCb) {
      EffState* st = liveState(b, h);
      singleEvent(b, ev, h.eff, st, h.holder, -1, EffRef(), Relay::undef(), nullptr, h.he);
    }
    faintMessages(b);
    if (b.ended) { b.rnbDeferFaint = false; return; }
  }
  if (residual) { b.rnbDeferFaint = false; faintMessages(b); }
}
}  // namespace rnb
