// Node-API binding for the line checker (phase 1): tool/checker/prove.js run() on the engine (engine/js/checker_run.js).
// Per-instance state (prove.js runs worker threads: one isolate each, one Inst each). The dex is loaded once per process.
//   ckInit({ability, abilityPinch, item, cond, moveCond, move, healCH, stopMove, romEff, out, view, t, tape, dice})   flag tables + shared buffers + dice
//                                      callback; romEff (optional, per move id): D.ROM_MOVES effect for romAiProbe (1 ENDURE, 2 PROTECT that counts, 3 ATTRACT)
//   ckLayout()                         -> view layout offsets (JS reads the view with them)
//   ckReg(stateJson)                   -> id (a base state: one per checker snapshot)
//   ckOpen(id, Int32Array hp | null, n1)   load the base state, set HP like Pokemon.sethp (hp[i] > 0 only; mons() order)
//   ckTape(nTape, nRollv, probe, flags)   the run's dice for native dice: tape values tape[0..nTape), then nRollv (position, roll value)
//                                         pairs; probe = prove.js PROBE (-1 none); flags: 1 EXACT
//   ckStep(side, choice, pos, flags)   -> 0 ok, 1 choice refused, 2 engine error / unsupported, 3 output overflow, 4 stopped at a die;
//                                         out[0] = stream length, out[1] = POS after
//                                         flags: 1 EV trace, 2 roll tables (MODE model), 4 full log (LOGX records: --tree's replays),
//                                         8 native dice: each die resolved here as prove.js choose() does from the ckTape tape (an O_DIE
//                                         record each, no JS call). A die choose() would throw at (the probe position, or a value out of range)
//                                         stops the step there: the state is frozen at that die, the step finishes without hooks or output
//                                         (dice 0), the frozen state comes back, and the die is in t[4..13] (kind, n, a, b, move, critRatio,
//                                         effect kind, effect id, event, position) for JS to throw at (status 4). Without 8, the dice callback
//                                         (a JS exception from it propagates; the stream up to it is still in out)
//   ckAiProbe()                        -> whether the current state changed: what sim.js aiMoveChoice does to it before the AI reads it, at an AI
//                                         move decision (rnbmod romAiProbe's toxic counters, sim.js romProtectUses), with ckInit's romEff table
//   ckView()                           fill the view buffer from the current state (a mon block only when it changed since the last ckView;
//                                      DIRTY_OFF + slot = its changed field groups, G_*)
//   ckUnsupported()                    -> the engine's reason string ('' none)
//   ckSave()                           -> ArrayBuffer: the current state's bytes (a --tree trace walk's state after a step: the next step
//                                         loads it on any thread of this process, so no Showdown snapshot is made)
//   ckLoad(buffer, Int32Array hp | null, n1)   the current state <- saved bytes (then HP as ckOpen)
//   ckDump()                           -> the current state as engine JSON (stateToJson: the trace parity check compares states)
//   ckShare(key, id, json)             publish base state id under key for every thread of the process, with the JS side's json (the
//                                      static data it made from the restored snapshot); key: the snapshot's content id
//   ckShared(key)                      -> [id, json]: a copy of a published state registered here, or null (another worker prepped it)
#include <node_api.h>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include "core.h"
#include "hooks.h"
#include "json.h"

namespace rnb {
bool stateFromJson(Battle& b, const json::Value& v, std::string* err);
json::Value stateToJson(const Battle& b, bool withOrder);
}
#include <type_traits>
static_assert(std::is_trivially_copyable<rnb::Battle>::value, "ckSave / ckLoad copy a Battle as bytes");
using namespace rnb;

namespace {
struct JsAbort {};
struct Inst {
  std::vector<Battle> regs;
  Battle cur;
  RunHooks hk;
  napi_env env = nullptr;
  napi_ref dice = nullptr, refs[4] = {nullptr, nullptr, nullptr, nullptr};
  int32_t* out = nullptr; int outCap = 0;
  int32_t* view = nullptr; int viewCap = 0;
  int32_t* T = nullptr; int tCap = 0;
  int32_t* tb = nullptr; int tbCap = 0;   // ckTape's input buffer
  int n1 = 6;
  // native dice (ckStep flags 8): the run's tape, roll values by position (NOVAL none), the probe position; a die choose() throws at
  // freezes the state (frozen + the stream length and position then) and the step finishes on the empty tape `dead`
  std::vector<int32_t> tape, rollv; int probe = -1; bool exact = false, native = false;
  std::vector<int32_t> last;   // the view ckView wrote last (its mon blocks: the dirty groups of the next one)
  bool stopped = false, frozenOverflow = false; int frozenLen = 0, frozenPos = 0; Battle frozen; Tape dead;
  std::vector<uint8_t> fAbility, fItem, fCond, fMoveCond, fMove, fHealCH, fStopMove; std::vector<int8_t> fPinch;
  std::vector<uint8_t> fRomEff;   // ckInit romEff (empty: romAiProbe off)
};
Inst* inst(napi_env env) { void* d = nullptr; napi_get_instance_data(env, &d); return (Inst*)d; }
napi_value fail(napi_env env, const std::string& m) { napi_throw_error(env, nullptr, m.c_str()); return nullptr; }
napi_value num(napi_env env, double x) { napi_value r; napi_create_double(env, x, &r); return r; }
std::string argStr(napi_env env, napi_value v) { size_t n = 0; napi_get_value_string_utf8(env, v, nullptr, 0, &n); std::string s(n, '\0'); napi_get_value_string_utf8(env, v, &s[0], n + 1, &n); return s; }
napi_value prop(napi_env env, napi_value o, const char* k) { napi_value v; napi_get_named_property(env, o, k, &v); return v; }
template <class T> bool typed(napi_env env, napi_value v, T** data, size_t* len) {
  napi_typedarray_type tt; napi_value ab; size_t off; void* d = nullptr;
  if (napi_get_typedarray_info(env, v, &tt, len, &d, &ab, &off) != napi_ok) return false; *data = (T*)d; return true;
}
bool copyFlags(napi_env env, napi_value o, const char* k, size_t want, std::vector<uint8_t>& dst) {
  uint8_t* d; size_t n; if (!typed(env, prop(env, o, k), &d, &n) || n < want) return false; dst.assign(d, d + n); return true;
}

// ---------------- dice: prove.js choose(), here (native dice) or through the JS callback
constexpr int32_t NOVAL = INT32_MIN;
int ckDie(RunHooks* h, Battle& b, int kind, int n, int a, int bb) {
  Inst* I = (Inst*)h->user; napi_env env = I->env;
  if (b.errors || b.unsupported) return 0;   // an effect the engine lacks: the step ends with status 2 (no die, stop or JS exception after it)
  napi_value args[10];
  int moveId = b.hasActiveMove ? b.activeMove.id : 0, crit = b.hasActiveMove ? b.activeMove.critRatio : 0;
  int ev = b.eventDepth > 0 ? b.frames[b.eventDepth - 1].id : -1;
  if (I->native) {   // choose() without RND or SENDIN (those runs use the callback): t from the tape, else the default past it; v
    int pos = h->pos, t = 0, v = 0; bool stop = pos == I->probe;
    if (!stop) { t = pos >= 0 && pos < (int)I->tape.size() ? I->tape[pos] : (kind == DK_ROLL && !I->exact ? -1 : 0);
      if (pos >= (int)I->tape.size() && kind == DK_ROLL && a == -3 && !I->exact) t = n == 1 ? 0 : -(300 + n - 1);   // prove.js choose(): a weighted (wide) roll's full range rng(0, n - 1, true)
      v = t < 0 ? (pos >= 0 && pos < (int)I->rollv.size() && I->rollv[pos] != NOVAL ? I->rollv[pos] : (t == -1 ? 0 : t <= -300 ? (-t - 300) >> 12 : (-t - 2) >> 4)) : t; stop = v < 0 || v >= n; }
    if (stop) {   // choose() throws here (a probe's Stop, or 'tape index out of range'): freeze, finish the step silently (CkStep restores)
      I->frozen = b; I->frozenLen = h->len; I->frozenOverflow = h->overflow; I->frozenPos = pos; I->stopped = true;
      const int32_t d[10] = {kind, n, a, bb, moveId, crit, b.effect.k, b.effect.id, ev, pos}; for (int i = 0; i < 10; i++) I->T[4 + i] = d[i];
      I->dead = Tape(); I->dead.record = false; b.tape = &I->dead; b.hooks = nullptr;   // every die from here: 0, no hooks, no JS
      return 0;
    }
    h->put(O_DIE); h->put(kind); h->put(n); h->put(a); h->put(bb); h->put(moveId); h->put(crit); h->put(b.effect.k); h->put(b.effect.id); h->put(ev); h->put(t); h->put(v);
    h->lastKind = kind; h->lastT = t; h->lastV = v; h->pos++;
    return v;
  }
  int vals[10] = {kind, n, a, bb, moveId, crit, b.effect.k, b.effect.id, ev, h->pos};
  for (int i = 0; i < 10; i++) napi_create_int32(env, vals[i], &args[i]);
  napi_value fn, undef, res; napi_get_reference_value(env, I->dice, &fn); napi_get_undefined(env, &undef);
  if (napi_call_function(env, undef, fn, 10, args, &res) != napi_ok) throw JsAbort();
  int32_t v = 0; napi_get_value_int32(env, res, &v);
  h->lastKind = kind; h->lastT = I->T[0]; h->lastV = v; h->pos++;
  return v;
}

// ---------------- view layout (int32 slots; ckLayout exports these)
enum { H_TURN, H_MIDTURN, H_ENDED, H_WINNER, H_REQSTATE, H_MFL, H_NQ, H_EFFORDER, H_WEATHER, H_WORDER, H_WDUR, H_WSLOT, H_WFLAGS, H_TERRAIN, H_TDUR, H_XTRA, H_SIZE = 24 };   // H_TERRAIN: the terrain's move id
constexpr int PW_OFF = H_SIZE, PW_SZ = 5;                              // field.pseudoWeather: the count, then id, effectOrder, duration (-1 none), sourceSlot, multiplier (Echoed Voice) each
constexpr int Q_OFF = PW_OFF + 1 + MAXPW * PW_SZ, Q_SZ = 4;                                // choice, move, pokemon ref, targetLoc
enum { S_N, S_ACTIVE, S_ORDER, S_LEFT = S_ORDER + 6, S_FAINTED_THIS, S_FAINTED_LAST, S_RETAL, S_REQ, S_REQ_LOCKED, S_REQ_N, S_REQ_SLOT,
       S_REQ_DIS = S_REQ_SLOT + 4, S_REQ_TRAPPED = S_REQ_DIS + 4, S_REQ_MAYBETRAPPED, S_REQ_LOCKEDMOVE, S_REQ_CANMEGA, S_NCOND, S_CONDS,
       C_SIZE = 5, S_ACTIVE2 = S_CONDS + MAXSC * C_SIZE, S_REQ_FORCE, S_REQ2_FORCE, S_REQ2,   // the second slot (doubles): its request, laid out as S_REQ .. S_REQ_CANMEGA (its own S_REQ is unused)
       S_SIZE = S_REQ2 + (S_REQ_CANMEGA - S_REQ) + 1 };   // a side condition: id, effectOrder, duration (-1 none), sourceSlot (-1 none), layers
constexpr int SIDE_OFF = Q_OFF + MAXQ * Q_SZ;
enum { V_ID, V_ORDER, V_DUR, V_SLOT, V_FLAGS, V_TIME, V_START, V_STAGE, V_COUNTER, V_BOUND, V_TOTAL, V_SOURCE, V_HITS, V_CHITS, V_SUBHP, V_MOVE, V_LOC, V_LINK, V_SIZE };
enum { M_SPECIES, M_BASESPECIES, M_HP, M_MAXHP, M_STATUS, M_ST_ORDER, M_ST_FLAGS, M_ST_TIME, M_ST_START, M_ST_STAGE, M_ST_DUR, M_BOOSTS, M_ITEM = M_BOOSTS + 7,
       M_ABILITY, M_LASTITEM, M_XFLAGS, M_IGN, M_FLAGS, M_ACTTURNS, M_ACTMOVES, M_LASTMOVE, M_MOVETHISTURN, M_POSITION, M_TYPES, M_NTYPES = M_TYPES + 2, M_NMOVES,
       M_MOVES, M_NVOL = M_MOVES + 20, M_ETYPES, M_VOLS = M_ETYPES + 3, M_SIZE = M_VOLS + MAXV * V_SIZE };   // M_ETYPES: n, t0, t1 = getTypes() (Type event)
constexpr int MON_OFF = SIDE_OFF + 2 * S_SIZE, DIRTY_OFF = MON_OFF + 12 * M_SIZE, XM_OFF = DIRTY_OFF + 12, XM_SZ = 18, XS_OFF = XM_OFF + 12 * XM_SZ, XS_SZ = 20, VIEW_SIZE = XS_OFF + 1 + MAXSL * XS_SZ;
// H_XTRA: 1 the XM block is set (per mon: loweredTurn == turn, attackedBy slot + 1 / damage of the physical and the special hit, __rnbInherit idx + 1),
// a stat raised this turn, the weight if it is not the species', the 5 stats if they are not the mon's own (Power Split), __rnbLTM / __rnbLTMFrom (Mirror Move)),
// 2 the XS block (slot conditions: the count, then id, battler id, pending, source, turn, hp x2, move, snap, boosts 7, types 2, status, item), 4 up: __rnbLastUsedMove << 2
// a mon's field groups: DIRTY_OFF + mon slot = the groups whose ints changed since the view before (checker_run.js refreshMon rewrites only
// those). A block that did not change is not rewritten in the view either (it still holds the same ints)
enum { G_SPEC = 1, G_HP = 2, G_STATUS = 4, G_BOOSTS = 8, G_ITEMS = 16, G_FLAGS = 32, G_TYPES = 64, G_MOVES = 128, G_VOLS = 256 };
struct GRange { int g, lo, hi; };
constexpr GRange GRANGES[] = {{G_SPEC, M_SPECIES, M_BASESPECIES + 1}, {G_HP, M_HP, M_HP + 1}, {G_SPEC, M_MAXHP, M_MAXHP + 1}, {G_STATUS, M_STATUS, M_ST_DUR + 1},
  {G_BOOSTS, M_BOOSTS, M_BOOSTS + 7}, {G_ITEMS, M_ITEM, M_IGN + 1}, {G_FLAGS, M_FLAGS, M_POSITION + 1}, {G_TYPES, M_TYPES, M_NTYPES + 1},
  {G_MOVES, M_NMOVES, M_NVOL}, {G_VOLS, M_NVOL, M_NVOL + 1}, {G_TYPES, M_ETYPES, M_ETYPES + 3}, {G_VOLS, M_VOLS, M_SIZE}};
constexpr bool gTiles() { int at = 0; for (const GRange& g : GRANGES) { if (g.lo != at || g.hi <= g.lo) return false; at = g.hi; } return at == M_SIZE; }
static_assert(gTiles(), "the field groups must cover a mon's block in order, once");

int mflCode(const Battle& b) {   // rnbmod movedFirstLast: 0 undefined, 1 'you', 2 'ai', 3 'none'
  if (!b.mflTurns) return b.mflCur; if (b.mflCur) return b.mflCur; if (b.mflTurns == 1) return 3; return b.mflPrevAny;
}
void writeEff(const EffState& s, int32_t* v) {
  v[V_ID] = s.id; v[V_ORDER] = s.effectOrder; v[V_DUR] = s.duration; v[V_SLOT] = s.sourceSlot;
  v[V_FLAGS] = (s.hasTime ? 1 : 0) | (s.hasStartTime ? 2 : 0) | (s.hasStage ? 4 : 0) | (s.hasHitCount ? 8 : 0) | (s.hasCounter ? 16 : 0) | (s.hasTargetLoc ? 32 : 0) | (s.lostFocus ? 64 : 0) | ((s.ctrSlot + 1) << 8);
  v[V_SUBHP] = s.subHp; v[V_MOVE] = s.move; v[V_LOC] = s.targetLoc;
  v[V_LINK] = s.linkStatus ? (int32_t)(s.linkStatus | (s.nLinked << 12) | ((s.linked[0] + 1) << 16) | ((s.linked[1] + 1) << 22)) : 0;   // linkedStatus / linkedPokemon (trapped <-> trapper)
  v[V_HITS] = s.id == C_METRONOME ? s.num : s.hitCount; v[V_CHITS] = s.id == C_METRONOME ? s.lastTurn : s.id == C_LOCKEDMOVE ? s.trueDuration : s.contactHitCount;
  v[V_TIME] = s.time; v[V_START] = s.startTime; v[V_STAGE] = s.stage; v[V_COUNTER] = s.counter; v[V_BOUND] = s.boundDivisor; v[V_TOTAL] = s.totalDamage; v[V_SOURCE] = s.source;
}
void writeMon(const Battle& b, int s, int i, int32_t* m);
void writeView(const Battle& b, int32_t* v, int32_t* last) {   // last: the view before (VIEW_SIZE ints), updated
  std::memset(v, 0, sizeof(int32_t) * MON_OFF);
  v[H_TURN] = b.turn; v[H_MIDTURN] = b.midTurn; v[H_ENDED] = b.ended; v[H_WINNER] = b.winner; v[H_REQSTATE] = b.requestState; v[H_MFL] = mflCode(b);
  v[H_NQ] = b.nq; v[H_EFFORDER] = b.effectOrder;
  v[H_WEATHER] = b.weather; v[H_WORDER] = b.weatherState.effectOrder; v[H_WDUR] = b.weatherState.duration; v[H_WSLOT] = b.wHasSlot ? b.weatherState.sourceSlot : -1; v[H_WFLAGS] = b.wHasOrder; v[H_TERRAIN] = b.terrain & ~VMOVE; v[H_TDUR] = b.terrainState.duration;
  { int x = b.nslotc ? 2 : 0; for (int r = 0; r < 12; r++) { const Mon& p = b.side[r / 6].team[r % 6]; const bool low = b.turn > 0 && p.rnbLoweredTurn == b.turn;
      if (low || p.atkBy[0].src >= 0 || p.atkBy[1].src >= 0 || p.rnbHasInherit) x |= 1;
      int32_t* q = v + XM_OFF + r * XM_SZ; q[0] = low; for (int k = 0; k < 2; k++) { q[1 + 2 * k] = p.atkBy[k].src >= 0 ? p.atkBy[k].slot + 1 : 0; q[2 + 2 * k] = p.atkBy[k].src >= 0 ? p.atkBy[k].dmg : 0; } q[5] = p.rnbHasInherit ? p.rnbInheritIdx + 2 : 0;
      q[6] = b.turn > 0 && p.rnbRaisedTurn == b.turn; q[7] = p.weighthg != DEX.species[p.species].weighthg ? p.weighthg : 0; bool sd = false; for (int k = 0; k < 5; k++) sd |= p.stats[k] != p.baseStats[k];
      for (int k = 0; k < 5; k++) q[8 + k] = sd ? p.stats[k] : 0; q[13] = p.ltm; for (int k = 0; k < 4; k++) q[14 + k] = p.ltmFrom[k];
      for (int k = 6; k < 18; k++) if (q[k]) x |= 1; }
    v[H_XTRA] = x | b.rnbLastUsedMove << 2;
    v[XS_OFF] = b.nslotc; for (int i = 0; i < b.nslotc; i++) { const SlotCond& s = b.slotc[i]; int32_t* q = v + XS_OFF + 1 + i * XS_SZ;
      q[0] = s.st.id; q[1] = s.bid; q[2] = s.pend; q[3] = s.st.source; q[4] = s.st.time; q[5] = s.st.subHp; q[6] = s.st.move; q[7] = s.snap; for (int k = 0; k < 7; k++) q[8 + k] = s.boosts[k]; q[15] = s.ntypes > 0 ? s.types[0] : 0; q[16] = s.ntypes > 1 ? s.types[1] : 0; q[17] = s.status; q[18] = s.item; q[19] = s.st.effectOrder; } }
  v[PW_OFF] = b.npseudo; for (int i = 0; i < b.npseudo; i++) { int32_t* q = v + PW_OFF + 1 + i * PW_SZ; const EffState& e = b.pseudo[i]; q[0] = e.id; q[1] = e.effectOrder; q[2] = e.duration; q[3] = e.sourceSlot; q[4] = (int32_t)e.multiplier; }
  for (int i = 0; i < b.nq; i++) { int32_t* q = v + Q_OFF + i * Q_SZ; q[0] = b.queue[i].choice; q[1] = b.queue[i].move; q[2] = b.queue[i].pokemon; q[3] = b.queue[i].targetLoc; }
  for (int s = 0; s < 2; s++) {
    const Side& sd = b.side[s]; int32_t* o = v + SIDE_OFF + s * S_SIZE;
    o[S_N] = sd.n; o[S_ACTIVE] = sd.active[0]; o[S_ACTIVE2] = b.dbl() ? sd.active[1] : -2; o[S_REQ_FORCE] = sd.req[0].force; o[S_REQ2_FORCE] = sd.req[1].force; for (int i = 0; i < 6; i++) o[S_ORDER + i] = i < sd.n ? sd.pokemon[i] : -1;
    o[S_LEFT] = sd.pokemonLeft; o[S_FAINTED_THIS] = sd.faintedThisTurn; o[S_FAINTED_LAST] = sd.faintedLastTurn; o[S_RETAL] = sd.retalTimer;
    o[S_REQ] = b.requestState == RQ_NONE ? 0 : sd.reqWait ? 3 : sd.reqForceSwitch ? 2 : sd.reqMove ? 1 : 0;
    for (int pos = 0; pos < b.nAct; pos++) { int32_t* w = pos ? o + S_REQ2 - S_REQ : o; const Side::Req& rq = sd.req[pos]; const int r = b.activeRef(s, pos);
      w[S_REQ_LOCKED] = rq.locked; w[S_REQ_N] = rq.nMoves; w[S_REQ_LOCKEDMOVE] = rq.lockedMove; w[S_REQ_TRAPPED] = rq.trapped; w[S_REQ_CANMEGA] = rq.canMega;
      w[S_REQ_MAYBETRAPPED] = (r >= 0 && !rq.locked && canSwitch(b, s) > 0 && b.M(r).trapped != 1 && b.M(r).maybeTrapped) ? 1 : 0;
      const int q2 = pos == 0 && b.dbl() ? b.activeRef(s, 1) : -1; const bool last = q2 < 0 || b.M(q2).fainted;   // Pokemon.isLastActive: a hidden seal (Imprison) shows as usable there
      for (int i = 0; i < 4; i++) { const int k = rq.slot[i]; w[S_REQ_SLOT + i] = k;
        w[S_REQ_DIS + i] = (r >= 0 && i < rq.nMoves && k >= 0) ? ((b.M(r).moves[k].disabled == 2 ? !last : b.M(r).moves[k].disabled != 0) || b.M(r).moves[k].pp <= 0) : 0; } }
    o[S_NCOND] = sd.ncond; for (int i = 0; i < sd.ncond; i++) { const EffState& c = sd.cond[i]; int32_t* q = o + S_CONDS + i * C_SIZE; q[0] = c.id; q[1] = c.effectOrder; q[2] = c.duration; q[3] = c.sourceSlot; q[4] = c.layers; }
    for (int i = 0; i < 6; i++) {
      int32_t m[M_SIZE]; std::memset(m, 0, sizeof m); if (i >= sd.n) m[M_SPECIES] = -1; else writeMon(b, s, i, m);
      const int slot = s * 6 + i; int32_t* lm = last + MON_OFF + slot * M_SIZE; int d = 0;
      if (std::memcmp(m, lm, sizeof m)) for (const GRange& g : GRANGES) for (int k = g.lo; k < g.hi; k++) if (m[k] != lm[k]) { d |= g.g; break; }   // (most blocks: unchanged)
      v[DIRTY_OFF + slot] = d; if (d) { std::memcpy(lm, m, sizeof m); std::memcpy(v + MON_OFF + slot * M_SIZE, m, sizeof m); }
    }
  }
}
void writeMon(const Battle& b, int s, int i, int32_t* m) {   // a mon's view block (zeroed by the caller)
  const Mon& p = b.side[s].team[i];
  m[M_SPECIES] = p.species; m[M_BASESPECIES] = p.baseSpecies; m[M_HP] = p.hp; m[M_MAXHP] = p.maxhp; m[M_STATUS] = p.statusFnt ? -1 : p.status;
  m[M_ST_ORDER] = p.statusState.effectOrder; m[M_ST_FLAGS] = (p.statusState.hasTime ? 1 : 0) | (p.statusState.hasStartTime ? 2 : 0) | (p.statusState.hasStage ? 4 : 0);
  m[M_ST_TIME] = p.statusState.time; m[M_ST_START] = p.statusState.startTime; m[M_ST_STAGE] = p.statusState.stage; m[M_ST_DUR] = p.statusState.duration;
  for (int k = 0; k < 7; k++) m[M_BOOSTS + k] = p.boosts[k];
  m[M_ITEM] = p.item; m[M_ABILITY] = p.ability; m[M_LASTITEM] = p.lastItem;
  // M_XFLAGS: what else a later step reads (prove.js xmon has the same bits), + 1 << 15 when the ability is not the base one, Gorilla Tactics' move << 16
  m[M_XFLAGS] = p.hp <= 0 ? 0 : (p.itemState.eject ? 1 : 0) | (p.abilityState.ending ? 2 : 0) | (p.abilityState.busted ? 4 : 0) | (p.abilityState.seek ? 8 : 0) | (p.rnbHoldEOT ? 16 : 0) | (p.rnbStoleBlock ? 32 : 0) | (p.rnbMoxieDone ? 64 : 0) |
    (p.bondTriggered ? 128 : 0) | (p.rnbFatigue ? 256 : 0) | (p.rnbEEPend ? 512 : 0) | (p.rnbEEOut ? 1024 : 0) | (p.itemState.eject && p.rnbEPOwnDrop ? 2048 : 0) | (p.transformed ? 4096 : 0) | (p.rnbIntimPending ? 8192 : 0) | (p.rnbDLPending ? 16384 : 0) |
    (p.ability != p.baseAbility ? 32768 : 0) | (p.ability == A_GORILLATACTICS ? (int32_t)p.abilityState.move << 16 : 0);
  m[M_IGN] = (ignoringAbility(b, s * 6 + i) ? 1 : 0) | (ignoringItem(b, s * 6 + i) ? 2 : 0);   // Gastro Acid, Neutralizing Gas, a transformed mon; Embargo, Klutz, Magic Room
  m[M_FLAGS] = (p.usedItemThisTurn ? 1 : 0) | (p.ateBerry ? 2 : 0) | (p.isActive ? 4 : 0) | (p.fainted ? 8 : 0) | (p.rnbLMF ? 16 : 0) | (p.statusFnt ? 32 : 0) |
    (p.rnbProtTry ? 64 : 0) | (p.rnbLastProt ? 128 : 0) | (int32_t)((uint32_t)p.rnbProtUses << 8);   // (protectUses: bits 8 up)
  m[M_ACTTURNS] = p.activeTurns; m[M_ACTMOVES] = p.activeMoveActions; m[M_LASTMOVE] = p.lastMove; m[M_MOVETHISTURN] = p.moveThisTurn; m[M_POSITION] = p.position;
  m[M_TYPES] = p.types[0]; m[M_TYPES + 1] = p.types[1]; m[M_NTYPES] = p.ntypes; m[M_NMOVES] = p.nmoves;
  { uint8_t et[3]; int ne = getTypes(b, s * 6 + i, et); m[M_ETYPES] = ne; for (int k = 0; k < ne && k < 2; k++) m[M_ETYPES + 1 + k] = et[k]; }
  for (int k = 0; k < 4; k++) { int32_t* mv = m + M_MOVES + k * 5; mv[0] = p.moves[k].id; mv[1] = p.moves[k].pp; mv[2] = p.moves[k].maxpp; mv[3] = p.moves[k].disabled; mv[4] = p.moves[k].used; }
  m[M_NVOL] = p.nvol; for (int k = 0; k < p.nvol; k++) writeEff(p.vol[k], m + M_VOLS + k * V_SIZE);
}

// ---------------- functions
napi_value CkInit(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value o; napi_get_cb_info(env, info, &argc, &o, nullptr, nullptr);
  Inst* I = inst(env); if (!I) return fail(env, "engine: no instance data");
  if (DEX.moveIds.empty()) return fail(env, "engine: load(dex) first");
  size_t nA = DEX.abilityIds.size() + 1, nI = DEX.itemIds.size() + 1, nC = DEX.condIds.size() + 1, nM = DEX.moveIds.size() + 1;
  if (!copyFlags(env, o, "ability", nA, I->fAbility) || !copyFlags(env, o, "item", nI, I->fItem) || !copyFlags(env, o, "cond", nC, I->fCond) ||
      !copyFlags(env, o, "moveCond", nM, I->fMoveCond) || !copyFlags(env, o, "move", nM, I->fMove) || !copyFlags(env, o, "healCH", nI, I->fHealCH) ||
      !copyFlags(env, o, "stopMove", nM, I->fStopMove)) return fail(env, "engine: ckInit flag table missing or short");
  { int8_t* d; size_t n; if (!typed(env, prop(env, o, "abilityPinch"), &d, &n) || n < nA) return fail(env, "engine: abilityPinch"); I->fPinch.assign(d, d + n); }
  { napi_value rv = prop(env, o, "romEff"); napi_valuetype ty; napi_typeof(env, rv, &ty); I->fRomEff.clear();   // optional
    if (ty == napi_object && !copyFlags(env, o, "romEff", nM, I->fRomEff)) return fail(env, "engine: romEff"); }
  size_t n;
  if (!typed(env, prop(env, o, "out"), &I->out, &n)) return fail(env, "engine: out"); I->outCap = (int)n;
  if (!typed(env, prop(env, o, "view"), &I->view, &n) || (int)n < VIEW_SIZE) return fail(env, "engine: view buffer too small"); I->viewCap = (int)n;
  if (!typed(env, prop(env, o, "t"), &I->T, &n) || n < 2) return fail(env, "engine: t"); I->tCap = (int)n;
  { napi_value tv = prop(env, o, "tape"); napi_valuetype ty; napi_typeof(env, tv, &ty); I->tb = nullptr; I->tbCap = 0;   // optional (native dice)
    if (ty == napi_object) { if (!typed(env, tv, &I->tb, &n)) return fail(env, "engine: tape"); I->tbCap = (int)n; } }
  const char* keep[4] = {"out", "view", "t", "tape"};
  for (int i = 0; i < 4; i++) { if (I->refs[i]) napi_delete_reference(env, I->refs[i]); I->refs[i] = nullptr; napi_value kv = prop(env, o, keep[i]); napi_valuetype ty; napi_typeof(env, kv, &ty);
    if (ty == napi_object) napi_create_reference(env, kv, 1, &I->refs[i]); }
  if (I->dice) napi_delete_reference(env, I->dice);
  napi_create_reference(env, prop(env, o, "dice"), 1, &I->dice);
  FrdTables& t = I->hk.frd;
  t.ability = I->fAbility.data(); t.abilityPinchType = I->fPinch.data(); t.item = I->fItem.data(); t.cond = I->fCond.data(); t.moveCond = I->fMoveCond.data();
  t.move = I->fMove.data(); t.healCH = I->fHealCH.data(); t.stopMove = I->fStopMove.data();
  { napi_value dv = prop(env, o, "defer"); int32_t d = 0; napi_valuetype ty; napi_typeof(env, dv, &ty); if (ty == napi_number) napi_get_value_int32(env, dv, &d); t.defer = d != 0; }
  I->hk.die = ckDie; I->hk.user = I;
  napi_value r; napi_get_boolean(env, true, &r); return r;
}
napi_value CkLayout(napi_env env, napi_callback_info) {
  napi_value o; napi_create_object(env, &o);
  auto set = [&](const char* k, int v) { napi_set_named_property(env, o, k, num(env, v)); };
  set("VIEW_SIZE", VIEW_SIZE); set("Q_OFF", Q_OFF); set("Q_SZ", Q_SZ); set("SIDE_OFF", SIDE_OFF); set("S_SIZE", S_SIZE); set("MON_OFF", MON_OFF); set("M_SIZE", M_SIZE); set("V_SIZE", V_SIZE);
  set("H_TURN", H_TURN); set("H_MIDTURN", H_MIDTURN); set("H_ENDED", H_ENDED); set("H_WINNER", H_WINNER); set("H_REQSTATE", H_REQSTATE); set("H_MFL", H_MFL); set("H_NQ", H_NQ);
  set("H_WEATHER", H_WEATHER); set("H_WORDER", H_WORDER); set("H_WDUR", H_WDUR); set("H_WSLOT", H_WSLOT); set("H_WFLAGS", H_WFLAGS); set("H_TERRAIN", H_TERRAIN); set("H_TDUR", H_TDUR); set("S_NCOND", S_NCOND); set("S_CONDS", S_CONDS); set("C_SIZE", C_SIZE);
  set("PW_OFF", PW_OFF); set("H_XTRA", H_XTRA); set("XM_OFF", XM_OFF); set("XM_SZ", XM_SZ); set("XS_OFF", XS_OFF); set("XS_SZ", XS_SZ); set("PW_SZ", PW_SZ); set("V_SUBHP", V_SUBHP); set("V_MOVE", V_MOVE); set("V_LOC", V_LOC); set("V_LINK", V_LINK);
  set("S_N", S_N); set("S_ACTIVE", S_ACTIVE); set("S_ACTIVE2", S_ACTIVE2); set("S_REQ2", S_REQ2); set("S_REQ_FORCE", S_REQ_FORCE); set("S_REQ2_FORCE", S_REQ2_FORCE); set("S_ORDER", S_ORDER); set("S_LEFT", S_LEFT); set("S_FAINTED_THIS", S_FAINTED_THIS); set("S_FAINTED_LAST", S_FAINTED_LAST);
  set("S_RETAL", S_RETAL); set("S_REQ", S_REQ); set("S_REQ_LOCKED", S_REQ_LOCKED); set("S_REQ_N", S_REQ_N); set("S_REQ_SLOT", S_REQ_SLOT); set("S_REQ_DIS", S_REQ_DIS);
  set("S_REQ_TRAPPED", S_REQ_TRAPPED); set("S_REQ_MAYBETRAPPED", S_REQ_MAYBETRAPPED); set("S_REQ_LOCKEDMOVE", S_REQ_LOCKEDMOVE); set("S_REQ_CANMEGA", S_REQ_CANMEGA);
  set("V_ID", V_ID); set("V_ORDER", V_ORDER); set("V_DUR", V_DUR); set("V_SLOT", V_SLOT); set("V_FLAGS", V_FLAGS); set("V_TIME", V_TIME); set("V_START", V_START);
  set("V_STAGE", V_STAGE); set("V_COUNTER", V_COUNTER); set("V_BOUND", V_BOUND); set("V_TOTAL", V_TOTAL); set("V_SOURCE", V_SOURCE); set("V_HITS", V_HITS); set("V_CHITS", V_CHITS);
  set("M_SPECIES", M_SPECIES); set("M_BASESPECIES", M_BASESPECIES); set("M_HP", M_HP); set("M_MAXHP", M_MAXHP); set("M_STATUS", M_STATUS); set("M_ST_ORDER", M_ST_ORDER); set("M_ST_FLAGS", M_ST_FLAGS);
  set("M_ST_TIME", M_ST_TIME); set("M_ST_START", M_ST_START); set("M_ST_STAGE", M_ST_STAGE); set("M_ST_DUR", M_ST_DUR); set("M_BOOSTS", M_BOOSTS); set("M_ITEM", M_ITEM);
  set("M_ABILITY", M_ABILITY); set("M_LASTITEM", M_LASTITEM); set("M_XFLAGS", M_XFLAGS); set("M_IGN", M_IGN); set("M_FLAGS", M_FLAGS); set("M_ACTTURNS", M_ACTTURNS); set("M_ACTMOVES", M_ACTMOVES); set("M_LASTMOVE", M_LASTMOVE);
  set("M_MOVETHISTURN", M_MOVETHISTURN); set("M_POSITION", M_POSITION); set("M_TYPES", M_TYPES); set("M_NTYPES", M_NTYPES); set("M_NMOVES", M_NMOVES); set("M_MOVES", M_MOVES);
  set("M_NVOL", M_NVOL); set("M_ETYPES", M_ETYPES); set("M_VOLS", M_VOLS); set("VMOVE", VMOVE); set("DIRTY_OFF", DIRTY_OFF);
  set("O_END", O_END); set("O_DMG", O_DMG); set("O_HEAL", O_HEAL); set("O_STOP", O_STOP); set("O_ROLL", O_ROLL); set("O_ACT", O_ACT); set("O_FRD", O_FRD); set("O_LOG", O_LOG); set("O_LOGX", O_LOGX); set("O_DIE", O_DIE); set("O_DIEW", O_DIEW); set("LX_N", LX_N); set("LX_INACTIVE", LX_INACTIVE);
  return o;
}
napi_value CkReg(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a; napi_get_cb_info(env, info, &argc, &a, nullptr, nullptr);
  Inst* I = inst(env); json::Value st; try { st = json::parse(argStr(env, a)); } catch (std::exception& e) { return fail(env, e.what()); }
  I->regs.emplace_back(); Battle& b = I->regs.back(); std::string err;
  if (!stateFromJson(b, st, &err)) { I->regs.pop_back(); return fail(env, "state: " + err); }
  if (b.requestState == RQ_MOVE) for (int s = 0; s < 2; s++) if (b.side[s].reqMove) fillMoveRequest(b, s);
  return num(env, (double)I->regs.size() - 1);
}
void setHp(napi_env env, Battle& b, napi_value v) {   // Pokemon.sethp: hp[i] > 0 only, mons(b) order
  napi_valuetype t; napi_typeof(env, v, &t); if (t != napi_object) return;
  int32_t* hp; size_t n; if (!typed(env, v, &hp, &n)) return;
  for (int s = 0, k = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++, k++) { if (k >= (int)n) break; Mon& m = b.side[s].team[i];
    if (hp[k] > 0 && m.hp != hp[k] && m.hp) { int d = hp[k] < 1 ? 1 : hp[k]; m.hp = (int16_t)(d > m.maxhp ? m.maxhp : d); } }
}
napi_value CkOpen(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); int32_t id = 0, n1 = 6; napi_get_value_int32(env, a[0], &id); napi_get_value_int32(env, a[2], &n1);
  if (id < 0 || id >= (int)I->regs.size()) return fail(env, "engine: bad state id");
  I->cur = I->regs[id]; I->n1 = n1; setHp(env, I->cur, a[1]);
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value CkSave(napi_env env, napi_callback_info) {
  Inst* I = inst(env); void* d = nullptr; napi_value ab; napi_create_arraybuffer(env, sizeof(Battle), &d, &ab); std::memcpy(d, &I->cur, sizeof(Battle)); return ab;
}
napi_value CkLoad(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); int32_t n1 = 6; napi_get_value_int32(env, a[2], &n1);
  void* d = nullptr; size_t len = 0; bool isAb = false; napi_is_arraybuffer(env, a[0], &isAb);
  if (isAb) napi_get_arraybuffer_info(env, a[0], &d, &len); else { uint8_t* p; if (!typed(env, a[0], &p, &len)) return fail(env, "engine: ckLoad needs an ArrayBuffer or a Uint8Array"); d = p; }
  if (len != sizeof(Battle)) return fail(env, "engine: ckLoad: saved state of another build");
  std::memcpy(&I->cur, d, sizeof(Battle)); Battle& b = I->cur;
  b.tape = nullptr; b.hooks = nullptr; b.trace = nullptr; b.effectState = nullptr; b.eventDepth = 0;   // execution context: never at rest
  b.rnbHooks = false;   // the JS side of a walk step restores the step before's snapshot (snap.js: without rnbmod's per-battle hooks)
  I->n1 = n1; setHp(env, b, a[1]);
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value CkDump(napi_env env, napi_callback_info) {
  Inst* I = inst(env); std::string s = json::dump(stateToJson(I->cur, true)); napi_value r; napi_create_string_utf8(env, s.data(), s.size(), &r); return r;
}
napi_value CkTape(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value a[4]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); int32_t nt = 0, nr = 0, probe = -1, flags = 0;
  napi_get_value_int32(env, a[0], &nt); napi_get_value_int32(env, a[1], &nr); napi_get_value_int32(env, a[2], &probe); napi_get_value_int32(env, a[3], &flags);
  if (!I->tb || nt < 0 || nr < 0 || (int64_t)nt + 2 * (int64_t)nr > I->tbCap || I->tCap < 14) return fail(env, "engine: ckTape: no tape buffer, or too long");
  for (int i = 0; i < nt; i++) { const int32_t x = I->tb[i]; if ((x < -257 && x > -300) || x < -(300 + 4096 * 4095 + 4095)) return fail(env, "engine: ckTape: tape value"); }   // prove.js rng(): a value >= 0, -1, a roll range down to -(2 + 16 * 15 + 15), or a wide one -(300 + 4096 lo + hi)
  I->tape.assign(I->tb, I->tb + nt); I->rollv.clear();
  for (int i = 0; i < nr; i++) { int32_t p = I->tb[nt + 2 * i], v = I->tb[nt + 2 * i + 1]; if (p < 0 || p > (1 << 20)) return fail(env, "engine: ckTape: roll position"); if (v < 0) return fail(env, "engine: ckTape: roll value");
    if ((int)I->rollv.size() <= p) I->rollv.resize(p + 1, NOVAL); I->rollv[p] = v; }
  I->probe = probe; I->exact = (flags & 1) != 0;
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value CkStep(napi_env env, napi_callback_info info) {
  size_t argc = 4; napi_value a[4]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); int32_t side = 0, pos = 0, flags = 0; napi_get_value_int32(env, a[0], &side); napi_get_value_int32(env, a[2], &pos); napi_get_value_int32(env, a[3], &flags);
  if (side < 0 || side > 1 || pos < 0) return fail(env, "engine: ckStep: bad side or die position");
  char buf[32]; size_t l = 0; napi_get_value_string_utf8(env, a[1], buf, sizeof buf, &l);
  RunHooks& h = I->hk; h.out = I->out + 2; h.cap = I->outCap - 3; h.len = 0; h.overflow = false; h.evOn = flags & 1; h.model = (flags & 2) != 0; h.fullLog = (flags & 4) != 0;
  h.pos = pos; h.n1 = I->n1; h.forcing = -1; h.lastKind = -1; I->env = env;
  I->native = (flags & 8) != 0 && I->tCap >= 14; I->stopped = false;
  Battle& b = I->cur; b.hooks = &h; bool ok = false, aborted = false;
  try { ok = b.choose(side, buf); } catch (JsAbort&) { aborted = true; }
  if (I->stopped) { I->cur = I->frozen; h.len = I->frozenLen; h.overflow = I->frozenOverflow; h.pos = I->frozenPos; }   // the state at the die
  if (I->stopped || aborted) restoreFutureUser(I->cur);
  b.hooks = nullptr; b.tape = nullptr; h.out[h.len] = O_END; I->out[0] = h.len; I->out[1] = h.pos;
  if (aborted) return nullptr;   // the dice callback's exception is pending: it is thrown in JS
  if (I->stopped && !I->cur.errors && !I->cur.unsupported) return num(env, 4);
  return num(env, h.overflow ? 3 : (b.errors || b.unsupported) ? 2 : ok ? 0 : 1);
}
napi_value CkView(napi_env env, napi_callback_info) {
  Inst* I = inst(env); if ((int)I->last.size() != VIEW_SIZE) I->last.assign(VIEW_SIZE, 0); writeView(I->cur, I->view, I->last.data());
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value CkEvents(napi_env env, napi_callback_info) {   // event names by Ev index (Showdown battle.event.id)
  napi_value arr; napi_create_array_with_length(env, E_COUNT, &arr);
  for (int i = 0; i < E_COUNT; i++) { napi_value s; const char* n = evName((Ev)i); napi_create_string_utf8(env, n, strlen(n), &s); napi_set_element(env, arr, i, s); }
  return arr;
}
// ---------------- base states shared by the process's threads: a snapshot's state is made once (JSON.parse + Showdown restore + toState +
// ckReg, ~2 ms), not once per worker that runs it (3-4 workers do). Bounded: cleared at SPMAX entries
struct SharedPrep { Battle b; std::string js; };
std::mutex SPM; std::unordered_map<std::string, std::shared_ptr<const SharedPrep>> SPREP; constexpr size_t SPMAX = 2000;
napi_value CkShare(napi_env env, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); int32_t id = -1; napi_get_value_int32(env, a[1], &id);
  if (id < 0 || id >= (int)I->regs.size()) return fail(env, "engine: ckShare: bad state id");
  auto sp = std::make_shared<SharedPrep>(); sp->b = I->regs[id]; sp->js = argStr(env, a[2]); std::string key = argStr(env, a[0]);
  { std::lock_guard<std::mutex> g(SPM); if (SPREP.size() >= SPMAX) SPREP.clear(); SPREP.emplace(std::move(key), std::move(sp)); }
  napi_value u; napi_get_undefined(env, &u); return u;
}
napi_value CkShared(napi_env env, napi_callback_info info) {
  size_t argc = 1; napi_value a[1]; napi_get_cb_info(env, info, &argc, a, nullptr, nullptr);
  Inst* I = inst(env); std::string key = argStr(env, a[0]); std::shared_ptr<const SharedPrep> sp;
  { std::lock_guard<std::mutex> g(SPM); auto it = SPREP.find(key); if (it != SPREP.end()) sp = it->second; }
  napi_value r; if (!sp) { napi_get_null(env, &r); return r; }
  I->regs.push_back(sp->b); napi_value id, js; napi_create_double(env, (double)I->regs.size() - 1, &id); napi_create_string_utf8(env, sp->js.data(), sp->js.size(), &js);
  napi_create_array_with_length(env, 2, &r); napi_set_element(env, r, 0, id); napi_set_element(env, r, 1, js); return r;
}
napi_value CkClear(napi_env env, napi_callback_info) { Inst* I = inst(env); I->regs.clear(); I->regs.shrink_to_fit(); napi_value u; napi_get_undefined(env, &u); return u; }
// native memory, for the server's memory guard (prove.js usedMem / liveMem): [this isolate's registry bytes, one state's bytes, the
// process-wide shared preps' bytes]; ckShareClear empties the shared preps (the server's last trim)
napi_value CkMem(napi_env env, napi_callback_info) {
  Inst* I = inst(env); size_t sh = 0; { std::lock_guard<std::mutex> g(SPM); for (const auto& kv : SPREP) sh += sizeof(SharedPrep) + kv.second->js.capacity() + kv.first.capacity() + 64; }
  const double v[3] = {(double)(I->regs.capacity() * sizeof(Battle)), (double)sizeof(Battle), (double)sh};
  napi_value r; napi_create_array_with_length(env, 3, &r); for (int k = 0; k < 3; k++) { napi_value x; napi_create_double(env, v[k], &x); napi_set_element(env, r, k, x); } return r;
}
napi_value CkShareClear(napi_env env, napi_callback_info) { { std::lock_guard<std::mutex> g(SPM); SPREP.clear(); } napi_value u; napi_get_undefined(env, &u); return u; }
napi_value CkAiProbe(napi_env env, napi_callback_info) {
  Inst* I = inst(env); bool ch = romAiDecision(I->cur, I->fRomEff.empty() ? nullptr : I->fRomEff.data());
  napi_value r; napi_get_boolean(env, ch, &r); return r;
}
napi_value CkUnsupported(napi_env env, napi_callback_info) {
  Inst* I = inst(env); std::string s = I->cur.unsupported ? I->cur.unsupported : (I->cur.errors ? "engine error" : "");
  napi_value r; napi_create_string_utf8(env, s.data(), s.size(), &r); return r;
}
}  // namespace
// ---------------- the native fight player's access (pop.h)
#include "pop.h"
namespace rnb {
RunHooks popHooks(napi_env env) { return inst(env)->hk; }
const Battle* popReg(napi_env env, int id) { Inst* I = inst(env); return id < 0 || id >= (int)I->regs.size() ? nullptr : &I->regs[id]; }
void popSetCur(napi_env env, const Battle& b, int n1) { Inst* I = inst(env); I->cur = b; I->n1 = n1; }
const uint8_t* popRomEff(napi_env env) { Inst* I = inst(env); return I->fRomEff.empty() ? nullptr : I->fRomEff.data(); }
}

// called from addon.cpp Init (one per isolate: main thread and each worker)
void registerChecker(napi_env env, napi_value exports) {
  Inst* I = new Inst(); napi_set_instance_data(env, I, [](napi_env, void* d, void*) { delete (Inst*)d; }, nullptr);
  napi_property_descriptor d[] = {
    {"ckInit", nullptr, CkInit, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckLayout", nullptr, CkLayout, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckReg", nullptr, CkReg, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckOpen", nullptr, CkOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckStep", nullptr, CkStep, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckView", nullptr, CkView, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckUnsupported", nullptr, CkUnsupported, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckEvents", nullptr, CkEvents, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckClear", nullptr, CkClear, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckMem", nullptr, CkMem, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckShareClear", nullptr, CkShareClear, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckSave", nullptr, CkSave, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckLoad", nullptr, CkLoad, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckDump", nullptr, CkDump, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckTape", nullptr, CkTape, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckShare", nullptr, CkShare, nullptr, nullptr, nullptr, napi_default, nullptr}, {"ckShared", nullptr, CkShared, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"ckAiProbe", nullptr, CkAiProbe, nullptr, nullptr, nullptr, napi_default, nullptr}};
  napi_define_properties(env, exports, sizeof d / sizeof d[0], d);
}
