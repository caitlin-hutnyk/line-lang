// Turn flow: choices, queue (battle-queue.js), turnLoop / runAction / endTurn / makeRequest / faintMessages / checkWin (battle.js),
// switchIn / runSwitch (battle-actions.js), with the rnbmod.js runAction / switchIn / runSwitch / faintMessages wrappers inlined.
#include <algorithm>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {
// the refusals' texts name what is missing (kept: a refusal outlives the battle)
static const char* lacksMove(MoveId m) { static thread_local char t[96]; snprintf(t, sizeof t, "a move the engine lacks (%s)", m ? DEX.moveIds[m - 1].c_str() : "?"); return t; }
static const char* lacks(int a, int i) { static thread_local char t[128]; snprintf(t, sizeof t, "a mon comes in whose ability or item the engine lacks (%s / %s)", a ? DEX.abilityIds[a - 1].c_str() : "-", i ? DEX.itemIds[i - 1].c_str() : "-"); return t; }

int comparePriorityA(const Action& a, const Action& c) {
  double ao = a.hasOrder && a.order ? a.order : 4294967296.0, co = c.hasOrder && c.order ? c.order : 4294967296.0;
  double d = -(co - ao); if (d != 0) return d < 0 ? -1 : 1;
  d = (c.hasPriority ? c.priority : 0) - (a.hasPriority ? a.priority : 0); if (d != 0) return d < 0 ? -1 : 1;
  d = c.speed - a.speed; if (d != 0) return d < 0 ? -1 : 1;
  return 0;
}
static double orderOf(Choice c) {
  switch (c) { case CH_START: return 2; case CH_INSTASWITCH: return 3; case CH_BEFORETURN: return 4; case CH_BEFORETURNMOVE: return 5; case CH_RUNSWITCH: return 101;
    case CH_SWITCH: return 103; case CH_MEGAEVO: return 104; case CH_PRIORITYCHARGE: return 107; case CH_RESIDUAL: return 300; default: return 200; }
}
void getActionSpeedA(Battle& b, Action& a) {
  // rnbmod: the ROM's mid-turn re-sort re-checks Custap (not eaten): <= 1/4 HP (Gluttony 1/2), no opposing Unnerve, a priority <= 0 move
  if (b.midTurn && a.choice == CH_MOVE && a.pokemon >= 0 && !a.fractionalPriority && hasItem(b, a.pokemon, I_CUSTAPBERRY) && DEX.moves[a.move].priority <= 0 && !custapUnnerved(b, a.pokemon, true)) {
    const Mon& p = b.M(a.pokemon); if (p.hp <= p.maxhp / 4.0 || (p.hp <= p.maxhp / 2.0 && hasAbility(b, a.pokemon, A_GLUTTONY))) a.fractionalPriority = 0.1; }
  if (a.choice == CH_MOVE) {
    int pr = DEX.moves[a.move].priority;
    int target = getTarget(b, a.pokemon, a.move, a.targetLoc, -1);
    b.rnbPrankSet = false;
    if (a.move == M_GRASSYGLIDE) { Relay g = singleEvent(b, E_ModifyPriority, effMove(a.move), nullptr, a.pokemon, target, EffRef(), Relay::num(pr)); if (g.k == Relay::NUM) pr = (int)g.n; }
    Relay r = runEvent(b, E_ModifyPriority, a.pokemon, target, effMove(a.move), Relay::num(pr));
    if (r.k == Relay::NUM) pr = (int)r.n;
    if (b.rnbPrankSet) a.pranksterBoosted = true; b.rnbPrankSet = false;
    a.priority = pr + a.fractionalPriority; a.hasPriority = true;
  }
  if (a.pokemon < 0) a.speed = 1; else a.speed = getActionSpeed(b, a.pokemon);
}
// resolveAction (returns the actions it expands to)
static int resolveAction(Battle& b, Action a, bool midTurn, Action* out) {
  int n = 0;
  if (a.choice == CH_PASS) return 0;
  if (!a.hasOrder) { a.order = orderOf(a.choice); a.hasOrder = true; }
  if (!midTurn) {
    if (a.choice == CH_MOVE) {
      if (a.move == M_PURSUIT || a.move == M_COUNTER || a.move == M_MIRRORCOAT) {   // move.beforeTurnCallback
        Action bt; bt.choice = CH_BEFORETURNMOVE; bt.pokemon = a.pokemon; bt.move = a.move; bt.targetLoc = a.targetLoc;
        n += resolveAction(b, bt, false, out + n);
      }
      if (a.mega) { Action me; me.choice = CH_MEGAEVO; me.pokemon = a.pokemon; n += resolveAction(b, me, false, out + n); }   // (isSkyDropped: Sky Drop is not ported)
      if (a.move == M_FOCUSPUNCH) { Action pc; pc.choice = CH_PRIORITYCHARGE; pc.pokemon = a.pokemon; pc.move = a.move; n += resolveAction(b, pc, false, out + n); }   // move.priorityChargeCallback
      Relay fp = runEvent(b, E_FractionalPriority, a.pokemon, -1, effMove(a.move), Relay::num(0));
      a.fractionalPriority = fp.k == Relay::NUM ? fp.n : 0;
    } else if (a.choice == CH_SWITCH || a.choice == CH_INSTASWITCH) {
      Mon& p = b.M(a.pokemon);
      if (p.switchFlag == 2) a.sourceEffect = effMove(p.switchFlagMove);
      p.switchFlag = 0; p.switchFlagMove = M_NONE;
    }
  }
  if (a.move) {
    if (!a.targetLoc) { int t = getRandomTarget(b, a.pokemon, DEX.moves[a.move].target); if (t >= 0) a.targetLoc = (int8_t)getLocOf(b, a.pokemon, t); }
    a.originalTarget = (int8_t)getAtLoc(b, a.pokemon, a.targetLoc);
  }
  getActionSpeedA(b, a);
  out[n++] = a;
  return n;
}
void addToQueue(Battle& b, Action a) {
  Action out[4]; int n = resolveAction(b, a, false, out);
  for (int i = 0; i < n; i++) { if (b.nq >= MAXQ) { b.errors++; return; } b.queue[b.nq++] = out[i]; }
}
static void queueInsertAt(Battle& b, int idx, const Action* acts, int n) {
  if (b.nq + n > MAXQ) { b.errors++; return; }
  memmove(&b.queue[idx + n], &b.queue[idx], (b.nq - idx) * sizeof(Action)); for (int i = 0; i < n; i++) b.queue[idx + i] = acts[i]; b.nq += n;
}
void insertChoice(Battle& b, Action a, bool midTurn) {
  if (a.pokemon >= 0) b.M(a.pokemon).speed = getActionSpeed(b, a.pokemon);   // choice.pokemon.updateSpeed()
  Action acts[4]; int n = resolveAction(b, a, midTurn, acts);
  int first = -1, last = -1;
  for (int i = 0; i < b.nq; i++) {
    int c = comparePriorityA(acts[0], b.queue[i]);
    if (c <= 0 && first < 0) first = i;
    if (c < 0) { last = i; break; }
  }
  if (first < 0) { queueInsertAt(b, b.nq, acts, n); return; }
  if (last < 0) last = b.nq;
  int index = first == last ? first : b.random(first, last + 1);
  queueInsertAt(b, index, acts, n);
}
void queueSort(Battle& b) {
  speedSort(b, b.queue, b.nq, comparePriorityA);
  // rnbmod R5 S203: an all-instaswitch queue runs in battler order. It is a per-battle hook (installActionHooks), so not before the battle's
  // first runAction: the checker's JS restores a snapshot for every run, and a double replacement chosen right at the snapshot goes in speed
  // order there (the sort runs in commitChoices, before go() runs an action)
  bool allInsta = b.nq > 1 && b.rnbHooks; for (int i = 0; i < b.nq; i++) allInsta &= b.queue[i].choice == CH_INSTASWITCH;
  if (allInsta) std::stable_sort(b.queue, b.queue + b.nq, [&](const Action& x, const Action& y) { return b.bid(x.pokemon) < b.bid(y.pokemon); });
}
static void queueRemove(Battle& b, int i) { memmove(&b.queue[i], &b.queue[i + 1], (b.nq - i - 1) * sizeof(Action)); b.nq--; }
bool cancelAction(Battle& b, int pokemon) { int old = b.nq; for (int i = 0; i < b.nq; i++) if (b.queue[i].pokemon == pokemon) { queueRemove(b, i); i--; } return b.nq != old; }
bool cancelMove(Battle& b, int pokemon) { for (int i = 0; i < b.nq; i++) if (b.queue[i].choice == CH_MOVE && b.queue[i].pokemon == pokemon) { queueRemove(b, i); return true; } return false; }
int willMove(Battle& b, int pokemon) { if (b.M(pokemon).fainted) return -1; for (int i = 0; i < b.nq; i++) if (b.queue[i].choice == CH_MOVE && b.queue[i].pokemon == pokemon) return i; return -1; }

// ---------------------------------------------------------------- faints / win
static void win(Battle& b, int s) { if (b.ended) return; b.winner = (int8_t)s; b.ended = true; b.requestState = RQ_NONE; }   // battle.win: a no-op once ended
bool checkWin(Battle& b, int faintSide) {
  if (!b.side[0].pokemonLeft && !b.side[1].pokemonLeft) { win(b, faintSide >= 0 ? faintSide : 2); return true; }   // gen 5+: the side whose mon fainted last
  for (int s = 0; s < 2; s++) if (!foePokemonLeft(b, s)) { win(b, s); return true; }
  return false;
}
static bool ctlEffect(EffRef e) { return (e.k == EK_STATUS && (e.id == C_PSN || e.id == C_TOX || e.id == C_BRN)) || (e.k == EK_COND && (e.id == C_PARTIALLYTRAPPED || e.id == C_HELLROOMMAGMASTORM || e.id == C_SANDSTORM || e.id == C_HAIL || e.id == (Vid)(VMOVE | M_CURSE) || e.id == (Vid)(VMOVE | M_NIGHTMARE))); }
static bool faintMessagesCore(Battle& b, bool lastFirst, bool forceCheck, bool doCheckWin);
bool faintMessages1(Battle& b, bool lastFirst, bool forceCheck, bool doCheckWin);
bool faintMessages(Battle& b, bool lastFirst, bool forceCheck, bool doCheckWin) {   // rnbmod S255: Healing Wish's user is replaced at once
  const bool r = faintMessages1(b, lastFirst, forceCheck, doCheckWin);
  if (b.midTurn) for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int q = b.activeRef(s, p); if (q < 0) continue; Mon& m = b.M(q); if (m.rnbHW && m.fainted) { m.rnbHW = false; if (canSwitch(b, s)) m.switchFlag = 1; } }
  return r;
}
bool faintMessages1(Battle& b, bool lastFirst, bool forceCheck, bool doCheckWin) {
  if (b.rnbDeferFaint) {   // rnbmod EOT faint deferral: only a team wiped by poison / burn / trap damage ends the battle at once
    bool lost = false;
    for (int i = 0; i < b.nfq; i++) { FaintEntry& f = b.faintQueue[i]; if (f.target < 0 || !ctlEffect(f.effect)) continue; const Side& sd = b.side[f.target / 6]; bool all = true; for (int k = 0; k < sd.n; k++) all &= sd.team[k].hp <= 0; lost |= all; }
    if (!lost) return false;
  }
  bool r = faintMessagesCore(b, lastFirst, forceCheck, doCheckWin);
  wanderingSpiritKO(b);   // S141
  // rnbmod R2 S120 (Battle.prototype.faintMessages wrapper): a pivot user that fainted after its hit is replaced at once, mid-turn
  { int act[4]; const int n = b.allActive(act, true);
    for (int i = 0; i < n; i++) { Mon& p = b.M(act[i]); if (p.rnbPivotFaint) { p.rnbPivotFaint = false; if (p.fainted && !b.ended && canSwitch(b, act[i] / 6)) p.switchFlag = 1; } } }
  return r;
}
static bool faintMessagesCore(Battle& b, bool lastFirst, bool forceCheck, bool doCheckWin) {
  if (b.ended) return false;
  int length = b.nfq;
  if (!length) { if (forceCheck && checkWin(b, -1)) return true; return false; }
  if (lastFirst) { FaintEntry l = b.faintQueue[b.nfq - 1]; memmove(&b.faintQueue[1], &b.faintQueue[0], (b.nfq - 1) * sizeof(FaintEntry)); b.faintQueue[0] = l; }
  FaintEntry fd; bool have = false;
  while (b.nfq) {
    int left = b.nfq; fd = b.faintQueue[0]; have = true; memmove(&b.faintQueue[0], &b.faintQueue[1], (b.nfq - 1) * sizeof(FaintEntry)); b.nfq--;
    int r = fd.target; Mon& p = b.M(r);
    if (!p.fainted && runEvent(b, E_BeforeFaint, r, fd.source, fd.effect, Relay::undef()).truthy()) {
      if (b.trace) b.trace1("faint " + monName(b, r)); hkLog(b, LG_FAINT, r);
      Side& sd = b.side[r / 6];
      if (sd.pokemonLeft) sd.pokemonLeft--;
      if (sd.totalFainted < 100) sd.totalFainted++;
      runEvent(b, E_Faint, r, fd.source, fd.effect, Relay::undef());
      singleEvent(b, E_End, {EK_ABILITY, p.ability}, &p.abilityState, r, -1, EffRef(), Relay::undef());
      singleEvent(b, E_End, {EK_ITEM, p.item}, &p.itemState, r, -1, EffRef(), Relay::undef());
      if (p.formeRegression) { p.baseSpecies = p.setForm; p.baseAbility = p.setAbility; }   // (before clearing volatiles; Transform: not ported)
      clearVolatile(b, r, false);
      if (p.formeRegression) if (const FormData* f = formOf(p, p.species)) p.maxhp = p.baseMaxhp = (int16_t)f->hp;   // updateMaxHp (Zygarde-Complete)
      p.fainted = true; b.rnbSoulDone &= (uint16_t)~(1u << r); p.isActive = false; p.isStarted = false; p.formeRegression = false;
      sd.faintedThisTurn = (int8_t)(r % 6);
      if (b.nfq >= left) doCheckWin = true;
    }
  }
  if (doCheckWin && checkWin(b, have ? fd.target / 6 : -1)) return true;
  if (have && length) runEvent(b, E_AfterFaint, fd.target, fd.source, fd.effect, Relay::num(length));
  return false;
}
void checkFainted(Battle& b) {
  int act[4]; const int n = b.allActive(act, true);
  for (int i = 0; i < n; i++) { Mon& p = b.M(act[i]); if (p.fainted) { p.statusFnt = true; p.status = C_NONE; p.switchFlag = 1; } }
}

// ---------------------------------------------------------------- switching
static void doRunSwitchCore(Battle& b, int pokemon) {   // original runSwitch
  int act[4]; const int n = b.allActive(act, true);   // getAllActive(true)
  speedSort(b, act, n, [&](int x, int y) { double d = b.M(y).speed - b.M(x).speed; return d < 0 ? -1 : d > 0 ? 1 : 0; });
  for (int i = 0; i < n; i++) b.speedOrder[i] = (int8_t)b.bid(act[i]);   // getFieldPositionValue: side.n + 2 * position
  int tg[1] = {pokemon};
  fieldEvent(b, E_SwitchIn, tg, 1);
  if (b.M(pokemon).hp) b.M(pokemon).isStarted = true;
}
static void runSwitch0(Battle& b, int pokemon);
// rnbmod S221: the mon that replaces one whose Eject Button went off during a move takes its Stealth Rock / Spikes on the last battler
void runSwitch(Battle& b, int pokemon) {
  { int grp[MAXQ + 1], n = 0; grp[n++] = pokemon; for (int i = 0; i < b.nq && b.queue[i].choice == CH_RUNSWITCH; i++) grp[n++] = b.queue[i].pokemon;   // rnbmod S220: Mirror Move's records
    for (int i = 0; i < n; i++) { Mon& m = b.M(grp[i]); m.ltm = M_NONE; for (MoveId& x : m.ltmFrom) x = M_NONE; const int bi = b.bid(grp[i]); int act[4]; const int na = b.allActive(act);
      for (int k = 0; k < na; k++) { if (act[k] == grp[i]) continue; if (act[k] / 6 != grp[i] / 6) b.M(act[k]).ltm = M_NONE; b.M(act[k]).ltmFrom[bi] = M_NONE; } } }
  Side& sd = b.side[pokemon / 6]; const bool ej = sd.rnbEjectPend; sd.rnbEjectPend = false;
  if (ej) b.M(pokemon).rnbEjectIn = true;
  runSwitch0(b, pokemon);
  if (ej) b.M(pokemon).rnbEjectIn = false;
}
static void hazardFaintSkip(Battle& b, int r) {   // rnbmod S176: our switch-in fainted to hazards: the foe's queued moves are skipped
  if (b.dbl() || r / 6 != 0 || (b.M(r).hp && !b.M(r).fainted) || b.turn <= 0) return;
  for (int i = b.nq - 1; i >= 0; i--) if (b.queue[i].choice == CH_MOVE && b.queue[i].pokemon >= 6) queueRemove(b, i);
}
// rnbmod R6 S218 rnbIntimDefer: doubles: a foe slot holds a fainted mon its side will replace (from that slot's own trainer's bench, BUG-850)
bool intimDefer(const Battle& b, int r) {
  if (!b.dbl()) return false;
  const int fs = 1 - r / 6; const Side& sd = b.side[fs];
  for (int p = 0; p < b.nAct; p++) { const int f = b.activeRef(fs, p); if (f < 0 || !(b.M(f).fainted || b.M(f).hp <= 0)) continue;
    for (int i = 0; i < sd.n; i++) { const Mon& q = sd.team[i]; if (!q.isActive && q.hp > 0 && !q.fainted && (!(fs == 1 && sd.split) || q.slotOwn == p)) return true; } }
  return false;
}
// the rest of rnbmod's runSwitch wrappers, after one mon's entry effects: pending Intimidates (S72 / S218, battler order), then its held berries
static void afterEntry(Battle& b, int pokemon) {
  b.M(pokemon).rnbLMF = false; hazardFaintSkip(b, pokemon);   // W1 S198, S176
  int act[4]; const int n = b.allByBid(act);
  for (int i = 0; i < n; i++) { const int q = act[i]; Mon& m = b.M(q);
    if (m.rnbDLPending) { int fs[2];   // rnbmod S174: a pending Download (entered with no foe) runs once a foe is there
      if (!hasAbility(b, q, A_DOWNLOAD) || m.fainted) m.rnbDLPending = false;
      else if (b.foes(q, fs)) { m.rnbDLPending = false; singleEvent(b, E_Start, {EK_ABILITY, m.ability}, &m.abilityState, q, -1, EffRef(), Relay::undef()); } }
    if (!m.rnbIntimPending) continue;
    if (!hasAbility(b, q, A_INTIMIDATE) || m.fainted) { m.rnbIntimPending = false; continue; }
    if (!b.anyFoe(q) || intimDefer(b, q)) continue;
    m.rnbIntimPending = false; singleEvent(b, E_Start, {EK_ABILITY, m.ability}, &m.abilityState, q, -1, EffRef(), Relay::undef()); }
  b.M(pokemon).rnbSwIn = false;   // W2: berries were held during the switch-in effects
  Mon& p = b.M(pokemon); if (p.hp > 0 && !p.fainted && p.isActive && p.item && DEX.items[p.item].isBerry) singleEvent(b, E_Update, {EK_ITEM, p.item}, &p.itemState, pokemon, -1, EffRef(), Relay::undef());
}
static void runSwitch0(Battle& b, int pokemon) {
  // W3 (rnbmod R6 S236): after turn 0, queued runSwitch actions run one at a time in battler order
  Action held[4]; int nh = 0;
  if (b.turn != 0) while (b.nq && b.queue[0].choice == CH_RUNSWITCH && nh < 4) { held[nh++] = b.queue[0]; queueRemove(b, 0); }
  int first = pokemon;
  if (nh) {
    int all[5]; int na = 0; all[na++] = pokemon; for (int i = 0; i < nh; i++) all[na++] = held[i].pokemon;
    std::stable_sort(all, all + na, [&](int x, int y) { return b.bid(x) < b.bid(y); });
    first = all[0];
    // the others go back to the front of the queue afterwards (as runSwitch actions, battler order)
    Action rest[4]; int nr = 0;
    for (int i = 1; i < na; i++) { int pk = all[i]; Action a; bool found = false; for (int k = 0; k < nh; k++) if (held[k].pokemon == pk) { a = held[k]; found = true; } if (!found) { a = Action(); a.choice = CH_RUNSWITCH; a.pokemon = (int8_t)pk; /* rnbmod re-queues the mon it was called for as a bare {choice, pokemon}: no order, no speed */ } rest[nr++] = a; }
    // W2/W1 for `first`
    int grp = first;
    doRunSwitchCore(b, grp);
    afterEntry(b, grp);
    queueInsertAt(b, 0, rest, nr);
    return;
  }
  doRunSwitchCore(b, pokemon);
  afterEntry(b, pokemon);
}
Relay switchIn(Battle& b, int pokemon, int pos, EffRef sourceEffect, bool isDrag) {
  int s = pokemon / 6; Side& sd = b.side[s];
  const int old = b.activeRef(s, pos);
  if (b.M(pokemon).unported) { b.errors++; b.unsupported = lacks(b.M(pokemon).ability, b.M(pokemon).item); }   // (this run goes to JS)
  // rnbmod main wrapper: __rnbSwitchSrc; S83 inherit capture; __rnbSwIn
  int8_t prevSrc = b.rnbSwitchSrcMove; b.rnbSwitchSrcMove = (sourceEffect.k == EK_MOVE && DEX.moves[sourceEffect.id].selfSwitch) ? 1 : 0;
  if (b.midTurn && old >= 0 && old != pokemon) {
    for (int i = 0; i < b.nq; i++) if (b.queue[i].choice == CH_MOVE && b.queue[i].pokemon == old) {
      Mon& np = b.M(pokemon); np.rnbHasInherit = true; np.rnbInheritItem = np.item; np.rnbInheritWt = b.weather; np.rnbInheritTer = b.terrain;
      int idx = -1; for (int k = 0; k < b.M(old).nmoves; k++) if (b.M(old).moves[k].id == b.queue[i].move) { idx = k; break; }
      np.rnbInheritIdx = (int8_t)idx; b.rnbInheritActs[pokemon] = b.queue[i]; break; }
  }
  if (b.M(pokemon).species == S_EISCUENOICE && b.M(pokemon).forms) { formeChange(b, pokemon, S_EISCUE, EffRef(), true); b.M(pokemon).abilityState.busted = false; }   // S76
  b.M(pokemon).rnbSwIn = true;
  Relay result;
  {
    Mon& p = b.M(pokemon);
    if (p.isActive) { b.rnbSwitchSrcMove = prevSrc; return Relay::f(); }
    bool unfainted = old >= 0 && b.M(old).hp;
    if (unfainted) {
      Mon& o = b.M(old);
      o.beingCalledBack = true;
      if (!o.skipBeforeSwitchOutEventFlag && !isDrag) { runEvent(b, E_BeforeSwitchOut, old, -1, EffRef(), Relay::undef()); eachEvent(b, E_Update); }
      o.skipBeforeSwitchOutEventFlag = false;
      Relay so = runEvent(b, E_SwitchOut, old, -1, EffRef(), Relay::undef());
      if (!so.truthy()) { b.rnbSwitchSrcMove = prevSrc; return Relay::f(); }
      if (!o.hp) { result = Relay::obj(1); goto after; }   // 'pursuitfaint'
      singleEvent(b, E_End, {EK_ABILITY, o.ability}, &o.abilityState, old, -1, EffRef(), Relay::undef());
      singleEvent(b, E_End, {EK_ITEM, o.item}, &o.itemState, old, -1, EffRef(), Relay::undef());
      cancelAction(b, old);
      if (sourceEffect.k == EK_MOVE && DEX.moves[sourceEffect.id].selfSwitchCopy) copyVolatileFrom(b, pokemon, old);   // Baton Pass
      clearVolatile(b, old, true);
    }
    if (old >= 0) {
      Mon& o = b.M(old);
      o.isActive = false; o.isStarted = false; o.usedItemThisTurn = false; o.statsRaisedThisTurn = false; o.statsLoweredThisTurn = false;
      int8_t oldPos = o.position; o.position = p.position;
      if (o.fainted) { o.status = C_NONE; o.statusFnt = false; }
      p.position = (int8_t)pos;
      sd.pokemon[p.position] = (int8_t)(pokemon % 6); sd.pokemon[o.position] = (int8_t)(old % 6); (void)oldPos;
    }
    p.isActive = true; sd.active[pos] = (int8_t)(pokemon % 6);
    p.activeTurns = 0; p.activeMoveActions = 0;
    for (int i = 0; i < p.nmoves; i++) p.moves[i].used = false;
    p.abilityState = EffState(); p.abilityState.id = p.ability; p.abilityState.effectOrder = p.ability ? b.effectOrder++ : 0; p.abilityState.instance = b.instanceCounter++;
    p.itemState = EffState(); p.itemState.id = p.item; p.itemState.effectOrder = p.item ? b.effectOrder++ : 0; p.itemState.instance = b.instanceCounter++;
    runEvent(b, E_BeforeSwitchIn, pokemon, -1, EffRef(), Relay::undef());
    if (b.trace) b.trace1("switch " + monName(b, pokemon)); hkLog(b, isDrag ? LG_DRAG : LG_SWITCH, pokemon); lxSwitch(b, pokemon, sourceEffect, isDrag);   // full log: |switch|who|details|hp[|[from] Move]
    p.previouslySwitchedIn++;
    if (isDrag) runSwitch(b, pokemon);
    else { Action a; a.choice = CH_RUNSWITCH; a.pokemon = (int8_t)pokemon; insertChoice(b, a); }
    result = Relay::t();
  }
after:
  b.rnbSwitchSrcMove = prevSrc;
  return result;
}

// actions.dragIn: a random benched mon (one die, even for a single one)
static bool dragIn0(Battle& b, int s, int pos) {
  Side& sd = b.side[s]; if (!sd.pokemonLeft) return false;
  int c[6], n = 0; for (int i = b.nAct; i < sd.n; i++) { const int r = s * 6 + sd.pokemon[i]; if (!b.M(r).fainted) c[n++] = r; }
  if (!n) return false;
  const int in = c[b.random(n)], old = b.activeRef(s, pos);
  if (old < 0 || !b.M(old).hp) return false;
  if (!runEvent(b, E_DragOut, old, -1, EffRef(), Relay::undef()).truthy()) return false;
  return switchIn(b, in, pos, EffRef(), true).truthy();
}
static bool dragIn(Battle& b, int s, int pos) {   // + rnbmod S262 / S268: after a Red Card
  const int old = b.activeRef(s, pos); bool info = false; int h = -1, dmg = 0; if (old >= 0) { info = b.M(old).rcDrag; h = b.M(old).rcHolder; dmg = b.M(old).rcDmg; b.M(old).rcDrag = false; b.M(old).rcHolder = -1; b.M(old).rcDmg = 0; }
  ItemId it0[6]; for (int i = 0; i < 6; i++) it0[i] = b.side[s].team[i].item;
  const bool r = dragIn0(b, s, pos); if (!info) return r; const int np = b.activeRef(s, pos);
  if (h >= 0) { const ItemId i0 = np >= 0 ? it0[np % 6] : I_NONE; const bool ate = r && np >= 0 && np != old && ((i0 && !b.M(np).item && DEX.items[i0].isBerry) || !b.M(np).hp || b.M(np).fainted);
    if (!ate && b.M(h).item == I_REDCARD) useItem(b, h, old >= 0 && old != np ? old : -1); }
  if (r && np >= 0 && np != old && b.M(np).hp > 0) { const Mon& n = b.M(np);
    if (n.item == I_LIFEORB && !hasAbility(b, np, A_MAGICGUARD)) battleDamage(b, std::floor(n.baseMaxhp / 10.0), np, np, {EK_ITEM, (uint16_t)I_LIFEORB}, false, true, true, true);
    else if (n.item == I_SHELLBELL && dmg > 0 && n.hp < n.maxhp) battleHeal(b, std::max(1.0, std::floor(dmg / 8.0)), np, np, {EK_ITEM, (uint16_t)I_SHELLBELL}, true, true, true); }
  return r; }
// ---------------------------------------------------------------- requests / choices
void fillMoveRequest(Battle& b, int s) {
  Side& sd = b.side[s];
  for (int p = 0; p < b.nAct; p++) {
    Side::Req& q = sd.req[p]; q = Side::Req();
    int r = b.activeRef(s, p); if (r < 0) continue;
    bool tr; std::vector<int> slots; MoveId l = M_NONE; getMoveRequestData(b, r, &tr, &slots, &l);
    q.locked = l != M_NONE; q.lockedMove = l; q.trapped = tr; q.canMega = !q.locked && !slots.empty() && b.M(r).megaSpecies;
    for (int i = 0; i < (int)slots.size() && i < 4; i++) q.slot[q.nMoves++] = (int8_t)slots[i];
  }
}
void makeRequest(Battle& b, ReqState t) {
  b.requestState = t;
  for (int s = 0; s < 2; s++) { Side& sd = b.side[s]; sd.choiceDone = false; sd.req[0].force = sd.req[1].force = false; sd.reqForceSwitch = sd.reqWait = sd.reqMove = false; }
  for (int s = 0; s < 2; s++) {
    Side& sd = b.side[s];
    if (t == RQ_SWITCH) { bool any = false; if (sd.pokemonLeft) for (int p = 0; p < b.nAct; p++) { const int r = b.activeRef(s, p); sd.req[p].force = r >= 0 && b.M(r).switchFlag; any |= sd.req[p].force; }
      if (any) sd.reqForceSwitch = true; else sd.reqWait = true; }
    else if (t == RQ_MOVE) {
      if (!sd.pokemonLeft) { sd.reqWait = true; continue; }
      fillMoveRequest(b, s);
      sd.reqMove = true;
    }
  }
}
bool Battle::needsChoice(int s) const { return requestState != RQ_NONE && !side[s].reqWait && !side[s].choiceDone; }
bool Battle::choose(int s, const char* str) {
  Side& sd = side[s];
  if (requestState == RQ_NONE || sd.reqWait) return false;
  // Side.clearChoice: forced switches / passes (a split side: only a slot whose own trainer still has a benched mon, sim2.js refillHooks)
  int passes = 0, forced = 0;
  if (requestState == RQ_SWITCH) { int out = 0; for (int p = 0; p < nAct; p++) { const int q = activeRef(s, p); if (q >= 0 && M(q).switchFlag) { out++; if (sd.split && benchOf(*this, s, p)) forced++; } }
    if (!sd.split) forced = std::min(out, benchOf(*this, s, -1)); passes = out - forced; }
  Action acts[2]; int na = 0; uint8_t used = 0;
  auto autoPass = [&]() { while (na < nAct) { const int q = activeRef(s, na); if (requestState == RQ_MOVE ? !(q < 0 || M(q).fainted) : (q >= 0 && M(q).switchFlag)) break; acts[na] = Action(); acts[na++].choice = CH_PASS; } };
  for (const char* at = str; *at;) {
    while (*at == ' ' || *at == ',') at++;
    if (!*at) break;
    const char* end = at; while (*end && *end != ',') end++;
    char tok[48]; const int tl = std::min<int>((int)(end - at), 47); memcpy(tok, at, tl); tok[tl] = 0; at = end;
    if (!strncmp(tok, "pass", 4)) {
      if (na >= nAct) return false; const int q = activeRef(s, na);
      if (requestState == RQ_SWITCH ? (q >= 0 && M(q).switchFlag && --passes < 0) : (q >= 0 && !M(q).fainted)) return false;
      acts[na] = Action(); acts[na++].choice = CH_PASS; continue; }
    autoPass(); if (na >= nAct) return false;
    Action a; if (!chooseOne(s, na, tok, a, used)) return false;
    if (requestState == RQ_SWITCH && --forced < 0) return false;
    acts[na++] = a;
  }
  if (requestState == RQ_SWITCH && forced > 0) return false;
  autoPass(); if (na < nAct) return false;
  nChoiceAct[s] = (uint8_t)na; for (int i = 0; i < na; i++) choiceAct[s][i] = acts[i];
  sd.choiceDone = true;
  bool all = true; for (int k = 0; k < 2; k++) all &= side[k].reqWait || side[k].choiceDone;
  if (all) commitChoices();
  return true;
}
// one slot's choice: "move N [targetLoc] [mega]" or "switch N" (Side.chooseMove / chooseSwitch)
bool Battle::chooseOne(int s, int pos, const char* str, Action& a, uint8_t& used) {
  Side& sd = side[s]; const int r = activeRef(s, pos);
  if (!strncmp(str, "move ", 5)) {
    if (requestState != RQ_MOVE || r < 0) return false;
    char* e = nullptr; int n = (int)strtol(str + 5, &e, 10) - 1, loc = 0;
    while (*e == ' ') e++;
    if (*e == '-' || *e == '+' || (*e >= '0' && *e <= '9')) { loc = (int)strtol(e, &e, 10); while (*e == ' ') e++; }
    bool mega = false; if (!strcmp(e, "mega")) mega = true; else if (*e) return false;
    bool tr; std::vector<int> slots; MoveId locked; getMoveRequestData(*this, r, &tr, &slots, &locked);
    if (slots.empty()) { if (n != 0 || loc) return false; a.choice = CH_MOVE; a.pokemon = (int8_t)r; a.move = M_STRUGGLE; return true; }   // the request's one entry is Struggle (no target choice, no mega evolution)
    if (n < 0 || n >= (int)slots.size()) return false;
    Mon& m = M(r);
    MoveId lockedMove = getLockedMove(*this, r);
    if (lockedMove) mega = false;   // Side.chooseMove: a locked move is pushed before the mega checks
    else if (mega && (!m.megaSpecies || (used & 0x80))) return false;   // can't mega evolve / only once a turn (side.choice.mega)
    a.choice = CH_MOVE; a.pokemon = (int8_t)r;
    if (lockedMove) { a.move = lockedMove; a.targetLoc = m.lastMoveTargetLoc; if (dbl()) { const EffState* v = getVol(*this, r, (Vid)(VMOVE | lockedMove)); if (v && v->hasTargetLoc && v->targetLoc) a.targetLoc = v->targetLoc; } }
    else { int slot = slots[n]; if (slot < 0) return false; if (m.moves[slot].disabled || m.moves[slot].pp <= 0) return false; a.move = m.moves[slot].id; a.targetLoc = 0;
      if (dbl()) { Tgt t = DEX.moves[a.move].target; if (a.move == M_CURSE && !hasType(*this, r, T_GHOST)) t = TG_SELF;   // targetTypeChoices: a target is needed exactly for these
        const bool needs = t == TG_NORMAL || t == TG_ANY || t == TG_ADJALLY || t == TG_ADJALLYORSELF || t == TG_ADJFOE;
        if (needs != (loc != 0) || (needs && !validTargetLoc(*this, loc, r, t))) return false; a.targetLoc = (int8_t)loc; } }
    if (!moveSupported(a.move)) { errors++; unsupported = lacksMove(a.move); return false; }   // the used-moves rule's guard
    if (mega) { a.mega = true; used |= 0x80; }
  } else if (!strncmp(str, "switch ", 7)) {
    int slot = atoi(str + 7) - 1;
    if (slot < nAct || slot >= sd.n || (used >> slot & 1)) return false;
    int tgt = s * 6 + sd.pokemon[slot];
    if (M(tgt).fainted) return false;
    if (requestState == RQ_MOVE) { bool tr; std::vector<int> slots; MoveId l; getMoveRequestData(*this, r, &tr, &slots, &l); if (tr || M(r).trapped) return false; }   // (trapped "hidden": the request only says maybeTrapped)
    a.choice = requestState == RQ_SWITCH ? CH_INSTASWITCH : CH_SWITCH; a.pokemon = (int8_t)r; a.target = (int8_t)tgt; used |= (uint8_t)(1u << slot);
  } else return false;
  return true;
}
void Battle::commitChoices() {
  Battle& b = *this;
  updateSpeed(b);
  Action oldQ[MAXQ]; int oldN = b.nq; memcpy(oldQ, b.queue, sizeof(Action) * oldN); b.nq = 0;
  for (int s = 0; s < 2; s++) if (b.side[s].choiceDone) { for (int i = 0; i < b.nChoiceAct[s]; i++) addToQueue(b, b.choiceAct[s][i]); b.nChoiceAct[s] = 0; }
  b.requestState = RQ_NONE; for (int s = 0; s < 2; s++) { b.side[s].choiceDone = false; b.side[s].reqForceSwitch = b.side[s].reqWait = b.side[s].reqMove = false; }
  queueSort(b);
  for (int i = 0; i < oldN; i++) b.queue[b.nq++] = oldQ[i];
  turnLoop(b);
}

// ---------------------------------------------------------------- turn
void endTurn(Battle& b) {
  if (b.nslotc) { bool any = false; for (int i = 0; i < b.nslotc; i++) any |= b.slotc[i].pend;   // rnbmod S270: deferred Future Sight hits on the replacement, before the next turn starts
    if (any) { runPendingFuture(b); faintMessages(b); if (b.ended) return;
      int act[4]; const int n = b.allActive(act, true); bool go = false; for (int i = 0; i < n; i++) go |= b.M(act[i]).fainted && canSwitch(b, act[i] / 6);
      if (go) { for (int i = 0; i < n; i++) if (b.M(act[i]).fainted && canSwitch(b, act[i] / 6)) b.M(act[i]).switchFlag = 1; makeRequest(b, RQ_SWITCH); return; } } }
  b.side[0].rnbEjectPend = b.side[1].rnbEjectPend = false;
  b.turn++; for (int s = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++) b.side[s].team[i].rnbFatigue = b.side[s].team[i].rnbEEOut = false;   // (__rnbFatigue === turn)
 
  b.lastSuccessfulMoveThisTurn = M_NONE;
  for (int s = 0; s < 2; s++) {
    for (int pos = 0; pos < b.nAct; pos++) {
    int r = b.activeRef(s, pos); if (r < 0) continue;
    Mon& p = b.M(r);
    p.moveThisTurn = M_NONE; p.newlySwitched = false; p.moveLastTurnResult = p.moveThisTurnResult; p.moveThisTurnResult = TR_UNDEF;
    if (b.turn != 1) { p.usedItemThisTurn = false; p.statsRaisedThisTurn = false; p.statsLoweredThisTurn = false; p.hurtThisTurn = -1; }
    p.maybeDisabled = false; p.maybeLocked = false;
    for (int i = 0; i < p.nmoves; i++) p.moves[i].disabled = false;
    runEvent(b, E_DisableMove, r, -1, EffRef(), Relay::undef());
    for (int i = 0; i < p.nmoves; i++) if (hasHandler(effMove(p.moves[i].id), E_DisableMove, PRE_ON)) singleEvent(b, E_DisableMove, effMove(p.moves[i].id), nullptr, r, -1, EffRef(), Relay::undef());
    p.atkBy[0] = p.atkBy[1] = Mon::AtkBy();   // attackedBy: thisTurn = false
    p.trapped = 0; p.maybeTrapped = 0;
    runEvent(b, E_TrapPokemon, r, -1, EffRef(), Relay::undef());
    if (!statusTypeImmune(b, r, "trapped")) runEvent(b, E_MaybeTrapPokemon, r, -1, EffRef(), Relay::undef());
    if (p.fainted) continue;
    p.activeTurns++;
    }
    b.side[s].faintedLastTurn = b.side[s].faintedThisTurn; b.side[s].faintedThisTurn = -1;
  }
  hkLog(b, LG_TURN, -1, b.turn);   // |turn| line
  makeRequest(b, RQ_MOVE);
}
static void inheritAfterRunSwitch(Battle& b, const Action& action) {   // rnbmod epilogue (a finally block): S83 inherit after a runSwitch action
  if (action.choice == CH_RUNSWITCH) { int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) {
    const int q = act[i]; Mon& m = b.M(q);
    if (!m.rnbHasInherit) continue; m.rnbHasInherit = false;
    const bool wt = (m.rnbInheritWt != b.weather || m.rnbInheritTer != b.terrain) && (m.ability == A_DRIZZLE || m.ability == A_DROUGHT || m.ability == A_SANDSTREAM || m.ability == A_SNOWWARNING ||
      m.ability == A_ELECTRICSURGE || m.ability == A_PSYCHICSURGE || m.ability == A_GRASSYSURGE || m.ability == A_MISTYSURGE || m.ability == A_PRIMORDIALSEA || m.ability == A_DESOLATELAND);   // S299
    if ((!wt && (!m.rnbInheritItem || m.rnbInheritItem == I_AIRBALLOON || m.item == m.rnbInheritItem)) || !m.hp || m.rnbInheritIdx < 0) continue;
    if (m.rnbInheritIdx >= m.nmoves) continue;
    Action a = b.rnbInheritActs[q]; a.pokemon = (int8_t)q; a.move = m.moves[m.rnbInheritIdx].id;
    getActionSpeedA(b, a); if (b.nq < MAXQ) b.queue[b.nq++] = a; queueSort(b);
  } }
}
static bool runAction0(Battle& b, Action action);
bool runAction(Battle& b, Action action) {
  struct CurAct { Battle& b; Choice c; int8_t p, l; CurAct(Battle& x, const Action& a) : b(x), c(x.curActChoice), p(x.curActPk), l(x.curActLoc) { b.curActChoice = a.choice; b.curActPk = a.pokemon; b.curActLoc = a.targetLoc; }
    ~CurAct() { b.curActChoice = c; b.curActPk = p; b.curActLoc = l; } } curAct(b, action);   // __rnbAction
  const bool r = runAction0(b, action);
  if (action.choice == CH_RESIDUAL) fatigueConfusion(b);
  if ((action.choice == CH_MOVE || action.choice == CH_SWITCH || action.choice == CH_INSTASWITCH) && !(action.choice != CH_MOVE && b.rnbIgnDisgEOT == b.turn)) b.rnbIgnDisg = false;   // S82
  return r; }
static bool runAction0(Battle& b, Action action) {
  b.rnbHooks = true;   // rnbmod: installActionHooks on the first runAction
  // ---- rnbmod prototype runAction wrapper (prologue)
  if (action.choice == CH_MOVE && action.pokemon >= 0) {
    int t = getTarget(b, action.pokemon, action.move, action.targetLoc, -1); if (t >= 0) b.rnbTgt = b.bid(t);
  }
  uint8_t mask = 0; bool held = false; { int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) { Mon& m = b.M(act[i]); if (m.rnbHoldBerry) { held = true; mask |= (uint8_t)(1u << b.bid(act[i])); } m.rnbHoldBerry = false;
    if (m.rnbHoldEOT && (action.choice == CH_MOVE || action.choice == CH_RESIDUAL)) { held = true; m.rnbHoldEOT = false; mask |= (uint8_t)(1u << b.bid(act[i])); } } }   // S121: Bad Dreams' hold ends at a move or the next end of turn
  b.rnbDeferMask = mask; b.rnbAction = action; b.rnbActSeq++; if (action.choice == CH_INSTASWITCH && action.pokemon >= 0 && action.pokemon < 6) b.rnbP1InstaTurn = b.turn;
  if (held && action.choice == CH_RESIDUAL) eachEvent(b, E_Update);   // end of turn: the held berries are checked before the residual damage
  // a recoil move holds the berries from the start of its use (the ROM skips its whole move-end item step; Rock Head: no skip)
  if (action.choice == CH_MOVE && action.pokemon >= 0 && DEX.moves[action.move].recoilN && action.move != M_CHLOROBLAST && !hasAbility(b, action.pokemon, A_ROCKHEAD)) holdBerries(b);
  if (b.turn == 1 && !b.rnbSB0) {   // rnbmod's battle-start scripting battler (not modelled): its sort's getStat calls roll a speed tie's shuffle with two Unaware mons
    b.rnbSB0 = true; int a[4], n = 0; for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int q = b.activeRef(s, p); if (q >= 0 && b.M(q).hp > 0) a[n++] = q; }
    int un = 0; for (int i = 0; i < n; i++) un += b.M(a[i]).ability == A_UNAWARE;
    if (un > 1) {   // V8's Array.sort of at most 4: the first run, then binary insertion
      auto pr = [&](int q) { const MoveId m = b.M(q).nmoves ? b.M(q).moves[0].id : M_NONE; return m && DEX.moves[m].exists ? (int)DEX.moves[m].priority : 0; };
      auto cmp = [&](int x, int y) { int d = pr(y) - pr(x); if (d) return d; const int sy = getStatSpe(b, y), sx = getStatSpe(b, x); if (sy != sx) return sy - sx; return b.bid(x) - b.bid(y); };
      int run = n; if (n >= 2) { run = 2; const bool desc = cmp(a[1], a[0]) < 0; for (int i = 2; i < n; i++, run++) { const int o = cmp(a[i], a[i - 1]); if (desc ? o >= 0 : o < 0) break; } if (desc) std::reverse(a, a + run); }
      for (int i = run; i < n; i++) { const int pv = a[i]; int l = 0, r = i; while (l < r) { const int m = l + (r - l) / 2; if (cmp(pv, a[m]) < 0) r = m; else l = m + 1; } for (int j = i; j > l; j--) a[j] = a[j - 1]; a[l] = pv; } } }
  // __rnbActed / __rnbTurnOrder (R2 S128, R6 S238): the ROM's gBattlerByTurnOrder for Analytic: who acted, then the queue, then absent battlers
  if (b.turn > 0 && b.rnbActTurn != b.turn) { b.rnbActTurn = b.turn; b.nActed = 0; }
  if (b.turn > 0 && (action.choice == CH_MOVE || action.choice == CH_SWITCH)) {
    auto in = [](const int8_t* l, int n, int x) { for (int i = 0; i < n; i++) if (l[i] == x) return true; return false; };
    if (action.pokemon >= 0 && !in(b.rnbActed, b.nActed, b.bid(action.pokemon)) && b.nActed < 4) b.rnbActed[b.nActed++] = (int8_t)b.bid(action.pokemon);
    int act[4]; const int na = b.allActive(act, true); bool an = false; for (int i = 0; i < na; i++) an |= b.M(act[i]).ability == A_ANALYTIC || b.M(act[i]).ability == A_UNAWARE;   // (Unaware: getStat's event below shuffles a speed tie)
    if (an) { b.rnbOrderTurn = b.turn; int n = b.nActed; for (int i = 0; i < n; i++) b.rnbOrder[i] = b.rnbActed[i];
      auto isL = [](const Action& a) { return a.pokemon >= 0 && (a.choice == CH_MOVE || a.choice == CH_SWITCH); };
      auto add = [&](const Action& a) { if (isL(a) && n < 4 && !in(b.rnbOrder, n, b.bid(a.pokemon))) b.rnbOrder[n++] = (int8_t)b.bid(a.pokemon); };
      add(action); for (int i = 0; i < b.nq; i++) add(b.queue[i]);
      auto find = [&](int bid) -> const Action* { if (isL(action) && b.bid(action.pokemon) == bid) return &action; for (int i = 0; i < b.nq; i++) if (isL(b.queue[i]) && b.bid(b.queue[i].pokemon) == bid) return &b.queue[i]; return nullptr; };
      for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int q = b.activeRef(s, p); if (q < 0 || n >= 4 || in(b.rnbOrder, n, b.bid(q))) continue;
        const double sp = getStatSpe(b, q); int i = n; while (i > 0) { const Action* pa = find(b.rnbOrder[i - 1]); if (pa && pa->priority <= 0 && pa->speed < sp) i--; else break; }
        for (int j = n; j > i; j--) b.rnbOrder[j] = b.rnbOrder[j - 1]; b.rnbOrder[i] = (int8_t)b.bid(q); n++; }
      b.nOrder = (int8_t)n; } }
  if (action.choice == CH_MOVE) { int act[4]; const int na = b.allActive(act); for (int i = 0; i < na; i++) { b.M(act[i]).rnbHpBefore = (int16_t)b.M(act[i]).hp; b.M(act[i]).rnbHpAfterHit = -1; } }   // S105
  if (action.choice == CH_MOVE && action.pokemon >= 0) { Mon& m = b.M(action.pokemon); m.rnbEotTurn = b.turn; m.rnbEotPrio = action.hasPriority ? action.priority : 0; m.rnbEotFrac = action.fractionalPriority; }
  // an exploding user's faint (selfdestruct 'always') reaches its side's Retaliate timer at the next action's start (or the Residual: events.cpp)
  for (int s = 0; s < 2; s++) { Side& sd = b.side[s]; if (sd.retalPending) { sd.retalPending = false; sd.retal2 = true; sd.retalTimer = 2; } }
  bool inResidual = action.choice == CH_RESIDUAL; if (inResidual) b.rnbInResidual = true;
  // ---- original runAction
  switch (action.choice) {
    case CH_MOVE: {
      Mon& m = b.M(action.pokemon);
      if (!m.isActive || m.fainted) goto epilogue_ret_false;
      b.rnbPrankNext = action.pranksterBoosted; b.rnbHasPrioNext = action.hasPriority; b.rnbPrioNext = (int)std::lround(action.priority - action.fractionalPriority);   // action.move.priority (getActionSpeed)
      runMove(b, action.move, action.pokemon, action.targetLoc, action.sourceEffect, action.originalTarget, false);
      b.rnbPrankNext = false; b.rnbHasPrioNext = false;
      break;
    }
    case CH_BEFORETURNMOVE: {
      Mon& m = b.M(action.pokemon);
      if (!m.isActive || m.fainted) goto epilogue_ret_false;
      int target = getTarget(b, action.pokemon, action.move, action.targetLoc, -1);
      if (target < 0) goto epilogue_ret_false;
      if (action.move == M_PURSUIT) {   // beforeTurnCallback: every foe gets the 'pursuit' volatile with this source
        int fs[2]; const int nf = b.foes(action.pokemon, fs);
        for (int i = 0; i < nf; i++) { const int f = fs[i];
          addVolatile(b, f, (Vid)(VMOVE | M_PURSUIT), -1, EffRef(), false, false);
          EffState* st = getVol(b, f, (Vid)(VMOVE | M_PURSUIT));
          if (st && st->nSources < 4) st->sources[st->nSources++] = action.pokemon;
        }
      } else if (action.move == M_COUNTER || action.move == M_MIRRORCOAT) addVolatile(b, action.pokemon, (Vid)(VMOVE | action.move), -1, EffRef(), false, false);   // pokemon.addVolatile('counter')
      break;
    }
    case CH_SWITCH: case CH_INSTASWITCH: {
      Relay r = switchIn(b, action.target, b.M(action.pokemon).position, action.sourceEffect, false);
      if (r.k == Relay::OBJ) {
        // 'pursuitfaint': rnbmod C04 re-queues the switch at priority -101 (the gen 2-4 branch), at the queue front
        if (!action.rnbRequeued && action.choice == CH_SWITCH) { Action a = action; a.rnbRequeued = true; a.priority = -101; a.hasPriority = true; queueInsertAt(b, 0, &a, 1); }
      }
      break;
    }
    case CH_RUNSWITCH: runSwitch(b, action.pokemon); break;
    case CH_BEFORETURN: eachEvent(b, E_BeforeTurn); break;
    case CH_MEGAEVO: runMegaEvo(b, action.pokemon); break;
    case CH_PRIORITYCHARGE: { const Mon& m = b.M(action.pokemon); if (!m.isActive || m.fainted) goto epilogue_ret_false; addVolatile(b, action.pokemon, (Vid)(VMOVE | M_FOCUSPUNCH)); break; }
    case CH_RESIDUAL: {
      clearActiveMove(b, true);
      updateSpeed(b);
      fieldEvent(b, E_Residual, nullptr, 0);
      break;
    }
    default: break;
  }
  for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int r = b.activeRef(s, p); if (r < 0 || !b.M(r).forceSwitchFlag) continue;   // phazing (Roar, etc)
    if (b.M(r).hp) dragIn(b, s, p); b.M(r).forceSwitchFlag = false; }
  clearActiveMove(b, false);
  faintMessages(b);
  if (b.ended) { b.rnbInResidual = false; return true; }
  if (!b.nq) checkFainted(b);
  else if (b.queue[0].choice == CH_INSTASWITCH) goto epilogue_ret_false;
  eachEvent(b, E_Update);
  {
    bool switches[2];
    auto flagged = [&](int s) { for (int p = 0; p < b.nAct; p++) { const int r = b.activeRef(s, p); if (r >= 0 && b.M(r).switchFlag) return true; } return false; };
    for (int s = 0; s < 2; s++) switches[s] = flagged(s);
    for (int s = 0; s < 2; s++) {
      if (switches[s] && !canSwitch(b, s)) { for (int k = 0; k < b.nAct; k++) { const int r = b.activeRef(s, k); if (r >= 0) { b.M(r).switchFlag = 0; b.M(r).switchFlagMove = M_NONE; } } switches[s] = false; }
      else if (switches[s]) for (int k = 0; k < b.nAct; k++) {
        const int r = b.activeRef(s, k); if (r < 0) continue; Mon& p = b.M(r);
        if (p.hp && p.switchFlag && !p.skipBeforeSwitchOutEventFlag) {
          runEvent(b, E_BeforeSwitchOut, r, -1, EffRef(), Relay::undef());
          p.skipBeforeSwitchOutEventFlag = true;
          faintMessages(b);
          if (b.ended) { b.rnbInResidual = false; return true; }
          if (p.fainted) switches[s] = flagged(s);
        }
      }
    }
    for (int s = 0; s < 2; s++) if (switches[s]) { makeRequest(b, RQ_SWITCH); goto epilogue_ret_true; }
  }
  if (b.nq && b.queue[0].choice == CH_MOVE) {   // gen 8: re-sort the rest of the turn by current speed
    updateSpeed(b);
    for (int i = 0; i < b.nq; i++) if (b.queue[i].pokemon >= 0) getActionSpeedA(b, b.queue[i]);
    queueSort(b);
  }
epilogue_ret_false:
  inheritAfterRunSwitch(b, action);
  if (inResidual) b.rnbInResidual = false;
  return false;
epilogue_ret_true:
  inheritAfterRunSwitch(b, action);
  if (inResidual) b.rnbInResidual = false;
  return true;
}
void turnLoop(Battle& b) {
  if (b.requestState) b.requestState = RQ_NONE;
  if (!b.midTurn) {
    Action bt; bt.choice = CH_BEFORETURN; insertChoice(b, bt);
    Action res; res.choice = CH_RESIDUAL; addToQueue(b, res);
    b.midTurn = true;
  }
  while (b.nq) {
    Action a = b.queue[0]; memmove(&b.queue[0], &b.queue[1], (b.nq - 1) * sizeof(Action)); b.nq--;
    runAction(b, a);
    if (b.requestState || b.ended) return;
    if (b.errors) return;
  }
  endTurn(b);
  b.midTurn = false;
  b.nq = 0;
}
}  // namespace rnb
