// Checker instrumentation (hooks.h): the engine side of tool/checker/prove.js's Showdown prototype hooks.
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

void hkStop(Battle& b, int why) { RunHooks* h = b.hooks; if (h && h->evOn) { h->put(O_STOP); h->put(why); } }

// prove.js: P.damage = function (d) { if (EV && this.hp) ev({i, d: trunc(d), hp: this.hp}); ... }
void hkDamage(Battle& b, int r, double d) {
  RunHooks* h = b.hooks; if (!h || !h->evOn || !b.M(r).hp) return;
  h->put(O_DMG); h->put(hkIdx(h, r)); h->put(d != d ? 0 : (int32_t)Battle::trunc(d)); h->put(b.M(r).hp);
}

// a battle.log line (movedFirstLast state always; LOG records for the checker when hooked)
void hkLog(Battle& b, int kind, int r, int extra) {
  int s = r < 0 ? -1 : r / 6;
  if (kind == LG_MOVE) { if (!b.mflCur) b.mflCur = (int8_t)(s + 1); if (!b.mflCurAny) b.mflCurAny = (int8_t)(s + 1); }
  else if (kind == LG_SWITCH) { if (!b.mflCurAny) b.mflCurAny = (int8_t)(s + 1); }
  else if (kind == LG_TURN) { b.mflPrevAny = b.mflCurAny; b.mflCur = 0; b.mflCurAny = 0; if (b.mflTurns < 2) b.mflTurns++; }
  RunHooks* h = b.hooks; if (!h || h->forcing >= 0) return;
  if (h->fullLog && (kind == LG_MOVE || kind == LG_SWITCH || kind == LG_DRAG)) return;   // the caller writes the full line (lxMove / lxSwitch)
  h->put(O_LOG); h->put(kind); h->put(r >= 0 && b.dbl() && b.M(r).position == 1 ? hkIdx(h, r) | LX_SLOTB : hkIdx(h, r)); h->put(extra);
}

// ---------------- full-log records (fullLog: --tree's replays read every line tree.js readLog reads; hooks.h LogX)
int32_t hkRef(const Battle& b, int r) { if (r < 0 || !b.hooks) return -1; return hkIdx(b.hooks, r) | (b.M(r).isActive ? (b.dbl() && b.M(r).position == 1 ? LX_SLOTB : 0) : LX_INACTIVE); }
void hkLogX(Battle& b, int kind, int32_t p0, int32_t p1, int32_t p2, int32_t p3, int32_t p4, int32_t p5, int32_t p6) {
  if (!hkFull(b)) return; RunHooks* h = b.hooks;
  h->put(O_LOGX); h->put(kind); h->put(p0); h->put(p1); h->put(p2); h->put(p3); h->put(p4); h->put(p5); h->put(p6);
}
static int32_t stCode(const Mon& m) { return m.statusFnt ? -1 : m.status; }
void lxMove(Battle& b, int pokemon, int move, int target, EffRef from) { hkLogX(b, LX_MOVE, hkRef(b, pokemon), move, hkRef(b, target), hkEff(from)); }
void lxCant(Battle& b, int r, int reason, int move) { hkLogX(b, LX_CANT, hkRef(b, r), reason, move); }
void lxMiss(Battle& b, int pokemon, int target) { if (pokemon >= 0) b.logMissBy[b.bid(pokemon) & 3]++; hkLogX(b, LX_MISS, hkRef(b, pokemon), hkRef(b, target)); }
void lxHP(Battle& b, int kind, int r, EffRef from, int of, int flags) { if (!hkFull(b)) return; const Mon& m = b.M(r); hkLogX(b, kind, hkRef(b, r), m.hp, m.maxhp, stCode(m), hkEff(from), hkRef(b, of), flags); }
void lxSwitch(Battle& b, int r, EffRef from, bool drag) { if (!hkFull(b)) return; const Mon& m = b.M(r); hkLogX(b, LX_SWITCH, hkRef(b, r), m.species, m.hp, m.maxhp, stCode(m), hkEff(from), drag ? 1 : 0); }
void lxStatus(Battle& b, int r, int status, EffRef from, int of) { hkLogX(b, LX_STATUS, hkRef(b, r), status, hkEff(from), hkRef(b, of)); }
void lxCure(Battle& b, int r, int status, EffRef from, bool silent) { hkLogX(b, LX_CURE, hkRef(b, r), status, hkEff(from), silent ? 1 : 0); }
void lxBoost(Battle& b, int r, int stat, int by, bool unboost, EffRef fromItem) { hkLogX(b, LX_BOOST, hkRef(b, r), stat, by, unboost ? 1 : 0, hkEff(fromItem)); }
void lxEndItem(Battle& b, int r, int item, int mode, int of) { hkLogX(b, LX_ENDITEM, hkRef(b, r), item, mode, hkRef(b, of)); }
void lxFail(Battle& b, int r, int mode, int extra) { hkLogX(b, LX_FAIL, hkRef(b, r), mode, extra); }
void lxImmune(Battle& b, int r, EffRef from, bool ohko) { hkLogX(b, LX_IMMUNE, hkRef(b, r), hkEff(from), ohko ? 1 : 0); }

// prove.js fieldReads(b): which HP thresholds the active mons' effects react to
void hkFieldReads(Battle& b) {
  RunHooks* h = b.hooks; const FrdTables& t = h->frd;
  for (int s = 0; s < 2; s++) for (int i = 0; i < b.side[s].n; i++) {
    const Mon& p = b.side[s].team[i]; if (!p.isActive) continue;
    int idx = hkIdx(h, s * 6 + i);
    uint8_t af = t.ability[p.ability];
    if (t.abilityPinchType[p.ability] >= 0) { h->put(O_FRD); h->put(FR_PINCH); h->put(idx); }
    else if (af & FF_HALF) { h->put(O_FRD); h->put(FR_HALF); h->put(idx); }
    else if (!(af & FF_INERT) && (af & FF_READS)) { h->put(O_FRD); h->put(FR_ALL); h->put(0); }
    uint8_t itf = t.item[p.item];
    if (itf & FF_QUART) { h->put(O_FRD); h->put(FR_QUART); h->put(idx); }
    if (itf & FF_HALF) { h->put(O_FRD); h->put(FR_HALF); h->put(idx); }
    bool all = !(itf & (FF_INERT | FF_HALF | FF_QUART)) && (itf & FF_READS);
    if (!all && (p.status || p.statusFnt)) all = p.statusFnt ? (t.cond[0] & FF_READS) != 0 : (t.cond[p.status] & FF_READS) != 0;   // cond[0] = 'fnt'
    for (int k = 0; !all && k < p.nvol; k++) { Vid v = p.vol[k].id; uint8_t f = (v & VMOVE) ? t.moveCond[v & ~VMOVE] : t.cond[v]; all = !(f & FF_INERT) && (f & FF_READS); }
    if (all) { h->put(O_FRD); h->put(FR_ALL); h->put(0); }
  }
}

// prove.js BattleActions.runMove wrapper: ACTED.add(actor); FRD = fieldReads(battle); a move that reads HP -> 'all'
void hkRunMove(Battle& b, int pokemon, int moveId) {
  RunHooks* h = b.hooks; if (!h || !h->evOn) return;
  h->put(O_ACT); h->put(hkIdx(h, pokemon)); h->put(moveId);
  hkFieldReads(b);
  uint8_t mf = h->frd.move[moveId]; if (!(mf & FF_INERT) && (mf & FF_READS)) { h->put(O_FRD); h->put(FR_ALL); h->put(0); }
}

// prove.js modifyDamage wrapper: one real call, then (if the roll came from a tape range) the damage at every roll of the range
struct Fp { ItemId ti, pi; int16_t th, ph; Vid tv[MAXV], pv[MAXV]; uint8_t tn, pn; int pos; };
static Fp fingerprint(Battle& b, int pk, int tg) {
  Fp f; std::memset(&f, 0, sizeof f); const Mon& t = b.M(tg); const Mon& p = b.M(pk);
  f.ti = t.item; f.pi = p.item; f.th = t.hp; f.ph = p.hp; f.tn = t.nvol; f.pn = p.nvol; f.pos = b.hooks->pos;
  for (int i = 0; i < t.nvol; i++) f.tv[i] = t.vol[i].id;
  for (int i = 0; i < p.nvol; i++) f.pv[i] = p.vol[i].id;
  return f;
}
int hkModifyDamage(Battle& b, int baseDamage, int pokemon, int target, ActiveMove& move, bool suppress) {
  RunHooks* h = b.hooks;
  int p0 = h->pos;
  int res = modifyDamage(b, baseDamage, pokemon, target, move, suppress, -1);
  if (!h->evOn || h->forcing >= 0) return res;
  if (h->frd.stopMove[move.id] || hasVol(b, target, V_SUBSTITUTE)) hkStop(b, SW_MOVE);
  if (h->pos != p0 + 1 || h->lastKind != DK_ROLL) { if (h->pos != p0) hkStop(b, SW_DICE); return res; }
  int t = h->lastT; if (t >= 0) return res;
  int v = h->lastV;
  int lo = t == -1 ? 0 : (-t - 2) >> 4, hi = t == -1 ? 15 : (-t - 2) & 15;
  Fp f0 = fingerprint(b, pokemon, target);
  int rb = 0; auto at = [&](int x) { h->forcing = x; int r = modifyDamage(b, baseDamage, pokemon, target, move, true, x, &rb); h->forcing = -1; return r; };
  int a = at(hi), z = at(lo), same = at(v);
  Fp f1 = fingerprint(b, pokemon, target);
  if (same != res || std::memcmp(&f0, &f1, sizeof f0) != 0) { hkStop(b, SW_SIDE); return res; }
  int n = hi - lo + 1, tab[16];
  if (h->model) {   // prove.js tabOf: modifyDamage depends on the roll only through the randomized base, so one call per distinct base
    const int B = rb; auto X = [&](int x) { return (int)Battle::trunc(Battle::trunc((double)B * (100 - x)) / 100.0); };   // (B: the base of the call at v, tabOf's LASTB)
    int mx[18], md[18], nm = 0; auto put = [&](int x, int d) { for (int j = 0; j < nm; j++) if (mx[j] == x) { md[j] = d; return; } mx[nm] = x; md[nm++] = d; };
    put(X(lo), z); put(X(hi), a);   // new Map([[X(lo), z], [X(hi), a]]): equal keys keep the later value
    for (int k = 0; k < n; k++) {
      if (k == 0) { tab[k] = z; continue; } if (k == hi - lo) { tab[k] = a; continue; }
      const int x = X(lo + k); int j = 0; while (j < nm && mx[j] != x) j++;
      if (j < nm) tab[k] = md[j]; else { const int d = at(lo + k); mx[nm] = x; md[nm++] = d; tab[k] = d; }
    }
  }
  h->put(O_ROLL); h->put(hkIdx(h, target)); h->put(hkIdx(h, pokemon));
  int8_t pt = h->frd.abilityPinchType[b.M(pokemon).ability]; h->put(pt >= 0 && pt == move.type ? 1 : 0);
  h->put(p0); h->put(a); h->put(res); h->put(std::min(a, z)); h->put(std::max(a, z));
  h->put(h->model ? n : -1); if (h->model) for (int k = 0; k < n; k++) h->put(tab[k]);
  return res;
}
}
