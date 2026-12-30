// Pokemon methods (pokemon.js) and the battle-level damage / heal / boost (battle.js), with the R&B wrappers inlined where they apply.
#include <algorithm>
#include <cstdio>
#include "core.h"
#include "hooks.h"

namespace rnb {

bool isNoneType(int t) { return t == 0; }
// Pokemon.getTypes(): runEvent('Type', this.types). Roost (onType, priority -1) drops Flying while its volatile lasts; no types left -> Normal
int getTypes(const Battle& b, int r, uint8_t* out) { const Mon& m = b.M(r); int n = 0; bool roost = false;
  if (m.ability == A_MULTITYPE) { const int t = plateType(m.item); if (DEX.species[m.baseSpecies].baseSpecies == "Arceus") { out[n++] = t ? (uint8_t)t : (uint8_t)T_NORMAL; return n; } }   // conditions.js arceus.onType
  for (int i = 0; i < m.nvol; i++) roost |= m.vol[i].id == (Vid)(VMOVE | M_ROOST);
  for (int i = 0; i < m.ntypes; i++) if (!(roost && m.types[i] == T_FLYING)) out[n++] = m.types[i];
  if (!n) out[n++] = T_NORMAL; return n; }
bool setType(Battle& b, int r, const uint8_t* types, int n) { Mon& m = b.M(r); const std::string& bs = DEX.species[m.species].baseSpecies; if (bs == "Arceus" || bs == "Silvally") return false;
  m.ntypes = (uint8_t)std::min(n, 2); for (int i = 0; i < 2; i++) m.types[i] = i < n ? types[i] : 0; return true; }
bool hasType(const Battle& b, int r, int type) { uint8_t t[3]; int n = getTypes(b, r, t); for (int i = 0; i < n; i++) if (t[i] == type) return true; return false; }
static bool volIs(const Mon& m, Vid v) { for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) return true; return false; }
bool ignoringAbility(const Battle& b, int r) { const Mon& m = b.M(r); if (!m.isActive) return true; if (m.transformed && (DEX.abilities[m.ability].flags & AF_NOTRANSFORM)) return true; if (!b.gas && !m.nvol) return false;
  if (DEX.abilities[m.ability].flags & AF_CANTSUPPRESS) return false; if (m.nvol && volIs(m, (Vid)(VMOVE | M_GASTROACID))) return true; if (!b.gas) return false;   // Neutralizing Gas
  if (m.ability == A_NEUTRALIZINGGAS || (m.item == I_ABILITYSHIELD && hasItem(b, r, I_ABILITYSHIELD))) return false;
  int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) { const Mon& q = b.M(act[i]); if (q.ability == A_NEUTRALIZINGGAS && !q.transformed && !q.abilityState.ending && !volIs(q, (Vid)(VMOVE | M_GASTROACID))) return true; } return false; }
bool suppressingAbility(const Battle& b, int r) {   // (gen 9: not the user itself)
  const int ap = b.activePokemon; return ap >= 0 && b.M(ap).isActive && ap != r && b.hasActiveMove && b.activeMove.ignoreAbility && !(r >= 0 && b.M(r).item == I_ABILITYSHIELD); }
bool ignoringItem(const Battle& b, int r) { const Mon& m = b.M(r); if (m.item == I_BLUEORB || m.item == I_REDORB) return false;
  return !m.isActive || (m.nvol && volIs(m, (Vid)(VMOVE | M_EMBARGO))) || (b.npseudo && hasPseudo(b, M_MAGICROOM)) || (m.ability == A_KLUTZ && !DEX.items[m.item].ignoreKlutz && hasAbility(b, r, A_KLUTZ)); }
bool hasAbility(const Battle& b, int r, AbilityId a) { if (ignoringAbility(b, r)) return false; return b.M(r).ability == a; }
bool hasItem(const Battle& b, int r, ItemId it) { if (b.M(r).item != it) return false; return !ignoringItem(b, r); }

// ---------------------------------------------------------------- stats
int getStatSpe(Battle& b, int r) {   // rnbmod getStat('spe') replacement
  static const int STAGE[13][2] = {{10, 40}, {10, 35}, {10, 30}, {10, 25}, {10, 20}, {10, 15}, {10, 10}, {15, 10}, {20, 10}, {25, 10}, {30, 10}, {35, 10}, {40, 10}};
  Mon& m = b.M(r);
  int sp = m.stats[SPE];
  if (rainy(b.weather) ? m.ability == A_SWIFTSWIM && !hasItem(b, r, I_UTILITYUMBRELLA) : sunnyW(b.weather) ? m.ability == A_CHLOROPHYLL && !hasItem(b, r, I_UTILITYUMBRELLA) : b.weather == C_SANDSTORM ? m.ability == A_SANDRUSH : b.weather == C_HAIL && m.ability == A_SLUSHRUSH) sp *= 2;
  // (the weather speed abilities come first) then Quick Feet x1.5 with any status (this.status: 'fnt' counts, so a fainted
  // Quick Feet mon's switch action is faster too); the raw ability (getAbility), as rnbmod reads it
  if (m.ability == A_QUICKFEET && (m.status != C_NONE || m.statusFnt)) sp = (int)std::floor(sp * 150 / 100.0);
  else if (m.ability == A_SURGESURFER && isTerrain(b, M_ELECTRICTERRAIN)) sp *= 2;
  int bo = modBoost(b, r, SPE, m.boosts[SPE]);
  bo = std::max(-6, std::min(6, bo));
  sp = (int)std::floor((double)sp * STAGE[bo + 6][0] / STAGE[bo + 6][1]);
  if (!ignoringItem(b, r)) {
    switch (m.item) { case I_MACHOBRACE: case I_POWERANKLET: case I_POWERBAND: case I_POWERBELT: case I_POWERBRACER: case I_POWERLENS: case I_POWERWEIGHT: case I_IRONBALL: sp = sp / 2; break;
      case I_CHOICESCARF: sp = (int)std::floor(sp * 150 / 100.0); break; default: break; }
  }
  if (hasSideCond(b, r / 6, (Vid)(VMOVE | M_TAILWIND))) sp *= 2;
  if (hasVol(b, r, C_UNBURDEN) && !m.item) sp *= 2;   // ROM StealTargetItem / Trick / Bestow: gaining an item clears the flag
  if (m.status == C_PAR && m.ability != A_QUICKFEET) sp = sp / 4;
  return sp;
}
int getActionSpeed(Battle& b, int r) { int sp = getStatSpe(b, r); if (b.npseudo && hasPseudo(b, M_TRICKROOM)) sp = 10000 - sp; return sp; }   // (battle.trunc drops the 13-bit wrap)
void updateSpeed(Battle& b) { int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) b.M(act[i]).speed = getActionSpeed(b, act[i]); }
// runEvent('ModifyBoost') of one stage: only Unaware has a handler (two of them on the field: a speed tie's shuffle, so every reader must ask)
int modBoost(Battle& b, int r, int stat, int stage) {
  bool any = false; for (int s = 0; s < 2; s++) for (int p = 0; p < b.nAct; p++) { const int q = b.activeRef(s, p); any |= q >= 0 && b.M(q).ability == A_UNAWARE; }
  if (!any) return stage;
  Boosts bo; bo.add(stat, stage); runEvent(b, E_ModifyBoost, r, -1, EffRef(), Relay::obj(0, &bo));
  for (int i = 0; i < bo.n; i++) if (bo.stat[i] == stat) stage = bo.val[i];
  return stage; }
int calculateStat(Battle& b, int r, int stat, int boost, int statUser) {
  boost = modBoost(b, statUser >= 0 ? statUser : r, stat, boost);
  static const double T[7] = {1, 1.5, 2, 2.5, 3, 3.5, 4};
  if (b.npseudo && (stat == DEF || stat == SPD) && hasPseudo(b, M_WONDERROOM)) stat = stat == DEF ? SPD : DEF;
  int v = b.M(r).stats[stat];
  boost = std::max(-6, std::min(6, boost));
  if (boost >= 0) v = (int)std::floor(v * T[boost]); else v = (int)std::floor(v / T[-boost]);
  return b.modify(v, 1);
}
int getWeight(Battle& b, int r) {   // runEvent('ModifyWeight', this, null, null, this.weighthg) (Heavy / Light Metal, Float Stone)
  Relay w = runEvent(b, E_ModifyWeight, r, -1, EffRef(), Relay::num(b.M(r).weighthg));
  return std::max(1, w.k == Relay::NUM ? (int)w.n : (int)b.M(r).weighthg); }

// ---------------------------------------------------------------- type chart
int typeEffectiveness(int atk, int def) { if (!def || !atk) return 0; uint8_t d = DEX.types[def].damageTaken[atk]; return d == 1 ? 1 : d == 2 ? -1 : 0; }
bool typeImmune(int atk, int def) { if (!def || !atk) return false; return DEX.types[def].damageTaken[atk] == 3; }
bool statusTypeImmune(Battle& b, int r, const char* what) {
  const Mon& m = b.M(r);
  uint8_t ty[3]; int nt = getTypes(b, r, ty); (void)m;
  for (int i = 0; i < nt; i++) for (auto& p : DEX.types[ty[i]].other) if (p.first == what && p.second == 3) return true;
  return false;
}
bool runStatusImmunity(Battle& b, int r, const char* type, bool message) {
  if (b.M(r).fainted) return false;
  if (!type || !*type) return true;
  if (statusTypeImmune(b, r, type)) { if (message) { b.logImmune++; lxImmune(b, r); } return false; }
  Relay im = runEvent(b, E_Immunity, r, -1, EffRef(), Relay::obj(0), false, false, type);
  if (!im.truthy()) { if (message && im.k != Relay::NUL) { b.logImmune++; lxImmune(b, r); } return false; }
  return true;
}
// Pokemon.isGrounded(negateImmunity): 1 true, 0 false, -1 null (Levitate). Gravity is a field condition (none in the supported set); Burn Up's
// '???' type cannot occur (Burn Up is not supported)
int isGrounded(Battle& b, int r, bool negateImmunity) {
  if (b.npseudo && hasPseudo(b, M_GRAVITY)) return 1;
  if (hasVol(b, r, (Vid)(VMOVE | M_INGRAIN))) return 1;
  if (hasVol(b, r, (Vid)(VMOVE | M_SMACKDOWN))) return 1;
  ItemId item = ignoringItem(b, r) ? I_NONE : b.M(r).item;
  if (item == I_IRONBALL) return 1;
  if (!negateImmunity && hasType(b, r, T_FLYING)) return 0;
  if ((hasAbility(b, r, A_LEVITATE) || hasAbility(b, r, A_EELEVATE)) && !suppressingAbility(b, r)) return -1;
  if (hasVol(b, r, (Vid)(VMOVE | M_MAGNETRISE)) || hasVol(b, r, (Vid)(VMOVE | M_TELEKINESIS))) return 0;
  return item != I_AIRBALLOON ? 1 : 0;
}
bool runImmunityType(Battle& b, int r, int type, bool message, int8_t ignoreImmunity, uint32_t ignoreTypes) {
  if (ignoreImmunity == 1) return true;
  if (ignoreImmunity == 2 && type > 0 && type < 32 && ((ignoreTypes >> type) & 1)) return true;   // move.ignoreImmunity[type] (Thousand Arrows: Ground)
  if (!type) return true;
  Relay neg = runEvent(b, E_NegateImmunity, r, -1, EffRef(), Relay::obj(type));
  bool negate = !neg.truthy();
  bool notImmune, levitate = false;
  if (type == T_GROUND) { int g = isGrounded(b, r, negate); notImmune = g > 0; levitate = g < 0; }
  else { notImmune = negate; if (!notImmune) { notImmune = true; uint8_t ty[3]; int nt = getTypes(b, r, ty); for (int i = 0; i < nt; i++) if (typeImmune(type, ty[i])) notImmune = false; } }
  if (notImmune) return true;
  if (message) { b.logImmune++; lxImmune(b, r, levitate ? EffRef{EK_ABILITY, (uint16_t)A_LEVITATE} : EffRef()); }
  return false;
}
// Pokemon.runEffectiveness(move): per type, dex.getEffectiveness, then the move's own Effectiveness (singleEvent: Thousand Arrows), then the
// runEvent (the type name is the event's source argument)
int runEffectiveness(Battle& b, int r, const ActiveMove& move) {
  int total = 0;
  uint8_t ty[3]; int nt = getTypes(b, r, ty);
  bool own = hasHandler(effMove(move.id), E_Effectiveness, PRE_ON);
  for (int i = 0; i < nt; i++) {
    int typeMod = typeEffectiveness(move.type, ty[i]);
    const char* tn = DEX.types[ty[i]].name.c_str();
    if (own) { Relay sv = singleEvent(b, E_Effectiveness, effMove(move.id), nullptr, r, -1, effMove(move.id), Relay::num(typeMod), nullptr, nullptr, tn); if (sv.k == Relay::NUM) typeMod = (int)sv.n; }
    Relay rv = runEvent(b, E_Effectiveness, r, -1, effMove(move.id), Relay::num(typeMod), false, false, tn);
    total += rv.k == Relay::NUM ? (int)rv.n : 0;
  }
  return total;
}

// ---------------------------------------------------------------- HP
int pokemonFaint(Battle& b, int r, int source, EffRef eff) {
  if (b.hasActiveMove && (b.activeMove.id == M_HEALINGWISH || b.activeMove.id == M_LUNARDANCE) && b.activePokemon == r) b.M(r).rnbHW = true;   // S255
  b.M(r).rnbFaintTurn = b.turn; b.M(r).rnbFaintAct = b.rnbActSeq;   // rnbmod __rnbFaintTurn / __rnbFaintAct
  Mon& m = b.M(r);
  // rnbmod Pokemon.faint wrapper: retaliate timer; an exploding user's (selfdestruct 'always') waits: the next action's start or the Residual
  Side& sd = b.side[r / 6];
  if (b.hasActiveMove && b.activePokemon == r && b.activeMove.selfdestruct == 1) sd.retalPending = true; else { sd.retal2 = true; sd.retalTimer = 2; }
  if (!b.hasActiveMove && b.rnbResidualTurn == b.turn && b.effect.k == EK_COND && b.effect.id == b.weather && b.weather) { sd.retal2 = false; sd.retalTimer = 1; }   // fainted to sand / hail: the timer ran down after it
  // rnbmod R2 S120: a U-turn / Volt Switch / Flip Turn user that faints after its hit (switchFlag already set) is replaced at once (faintMessages)
  if (b.hasActiveMove && DEX.moves[b.activeMove.id].selfSwitch && !DEX.moves[b.activeMove.id].selfSwitchCopy && b.activePokemon == r && m.switchFlag && !m.fainted) m.rnbPivotFaint = true;
  if (m.fainted || m.faintQueued) return 0;
  int d = m.hp; m.hp = 0; m.switchFlag = 0; m.faintQueued = true;
  if (b.nfq < 12) b.faintQueue[b.nfq++] = {(int8_t)r, (int8_t)source, eff};
  return d;
}
int monDamage(Battle& b, int r, double d, int source, EffRef eff) {
  if (b.hooks) hkDamage(b, r, d);
  Mon& m = b.M(r); int res;
  if (!m.hp || d != d || d <= 0) res = 0;
  else {
    if (d < 1 && d > 0) d = 1;
    int di = (int)Battle::trunc(d);
    m.hp -= di;
    if (m.hp <= 0) { di += m.hp; pokemonFaint(b, r, source, eff); }
    res = di;
  }
  b.rnbLastDealt = res; b.rnbHasLastDealt = true;   // rnbmod Pokemon.damage wrapper
  // R7 S295: an attacker hurt by Rocky Helmet / Iron Barbs / Rough Skin during its own recoil move checks its berry right then (its hold ends)
  if (res > 0 && m.rnbHoldBerry && m.hp > 0 && b.activePokemon == r && ((eff.k == EK_ITEM && eff.id == I_ROCKYHELMET) || (eff.k == EK_ABILITY && (eff.id == A_IRONBARBS || eff.id == A_ROUGHSKIN)))) {
    m.rnbHoldBerry = false;
    if (m.item && DEX.items[m.item].isBerry && itemHasCb(m.item, "onUpdate")) singleEvent(b, E_Update, {EK_ITEM, m.item}, &m.itemState, r, -1, EffRef(), Relay::undef()); }
  if (res > 0) b.rnbHpDealt = res;
  if (res && ((eff.k == EK_MOVE && DEX.moves[eff.id].category != STATUS && source != r) || false)) m.rnbMoveHitTurn = b.turn;
  return res;
}
// ---------------------------------------------------------------- side conditions and weather (side.js, field.js, rnbmod)
EffState* getSideCond(Battle& b, int s, Vid v) { Side& sd = b.side[s]; for (int i = 0; i < sd.ncond; i++) if (sd.cond[i].id == v) return &sd.cond[i]; return nullptr; }
bool hasSideCond(const Battle& b, int s, Vid v) { const Side& sd = b.side[s]; for (int i = 0; i < sd.ncond; i++) if (sd.cond[i].id == v) return true; return false; }
Relay addSideCondition(Battle& b, int s, Vid v, int source, EffRef srcEff) {
  Side& sd = b.side[s]; const MoveId mv = (MoveId)(v & ~VMOVE); const int maxLayers = mv == M_SPIKES ? 3 : mv == M_TOXICSPIKES ? 2 : 0;
  if (EffState* st = getSideCond(b, s, v)) {   // onSideRestart: another layer
    if (!maxLayers || st->layers >= maxLayers) return Relay::f();
    st->layers++; return Relay::t(); }
  if (sd.ncond >= MAXSC) { b.errors++; b.unsupported = "too many side conditions"; return Relay::f(); }
  EffState& st = sd.cond[sd.ncond++]; st = EffState(); st.id = v; st.effectOrder = b.effectOrder++; st.instance = b.instanceCounter++;
  st.source = (int8_t)source; st.sourceSlot = (int8_t)(source >= 0 ? b.bid(source) : -1); (void)srcEff; if (maxLayers) st.layers = 1;
  switch (mv) {
    case M_REFLECT: case M_LIGHTSCREEN: case M_AURORAVEIL: st.duration = source >= 0 && hasItem(b, source, I_LIGHTCLAY) ? 8 : 5; break;
    case M_TAILWIND: st.duration = source >= 0 && hasAbility(b, source, A_PERSISTENT) ? 6 : 4; break;
    case M_SAFEGUARD: st.duration = source >= 0 && hasAbility(b, source, A_PERSISTENT) ? 7 : 5; break;
    case M_GRASSPLEDGE: case M_WATERPLEDGE: case M_FIREPLEDGE: st.duration = 4; break;
    case M_QUICKGUARD: case M_MATBLOCK: case M_WIDEGUARD: st.duration = 1; break;
    case M_LUCKYCHANT: case M_MIST: st.duration = 5; break;
    default: break; }
  return Relay::t();
}
bool removeSideCondition(Battle& b, int s, Vid v) {
  Side& sd = b.side[s]; for (int i = 0; i < sd.ncond; i++) if (sd.cond[i].id == v) { for (int k = i; k + 1 < sd.ncond; k++) sd.cond[k] = sd.cond[k + 1]; sd.ncond--;
    const MoveId mv = (MoveId)(v & ~VMOVE); if (mv == M_REFLECT || mv == M_LIGHTSCREEN || mv == M_AURORAVEIL || mv == M_TAILWIND || mv == M_SAFEGUARD || mv == M_MIST || mv == M_LUCKYCHANT || mv == M_GRASSPLEDGE || mv == M_WATERPLEDGE || mv == M_FIREPLEDGE) hkLogX(b, LX_SIDEEND, s, mv, 0, -1);   // their onSideEnd line
    return true; }
  return false;
}
// ---------------------------------------------------------------- field.pseudoWeather (field.js). Showdown's state has no target: effectOrder 0
EffState* getPseudo(Battle& b, MoveId m) { for (int i = 0; i < b.npseudo; i++) if (b.pseudo[i].id == (Vid)(VMOVE | m)) return &b.pseudo[i]; return nullptr; }
Relay addPseudoWeather(Battle& b, MoveId m, int source, EffRef srcEff) {
  (void)srcEff;
  if (getPseudo(b, m)) {   // onFieldRestart: the rooms end
    if (m == M_ECHOEDVOICE) { EffState* st = getPseudo(b, m); if (st->duration != 2) { st->duration = 2; if (st->multiplier < 5) st->multiplier++; } return Relay::undef(); }
    if (m == M_TRICKROOM || m == M_MAGICROOM || m == M_WONDERROOM) { removePseudoWeather(b, m); return Relay::t(); }
    return Relay::f(); }
  if (b.npseudo >= MAXPW) { b.errors++; b.unsupported = "too many field conditions"; return Relay::f(); }
  EffState& st = b.pseudo[b.npseudo++]; st = EffState(); st.id = VMOVE | m; st.instance = b.instanceCounter++; st.source = (int8_t)source; st.sourceSlot = (int8_t)(source >= 0 ? b.bid(source) : -1);
  if (m == M_ECHOEDVOICE) st.multiplier = 1;
  st.duration = m == M_FAIRYLOCK || m == M_ECHOEDVOICE ? 2 : m == M_IONDELUGE ? 1 : source >= 0 && hasAbility(b, source, A_PERSISTENT) ? 7 : 5;   // (the rooms' and Gravity's durationCallback)
  if (m == M_GRAVITY) {   // onFieldStart
    int act[4]; const int n = b.allActive(act);
    for (int i = 0; i < n; i++) { const int r = act[i]; const bool a = removeVolatile(b, r, (Vid)(VMOVE | M_BOUNCE)), f = a || removeVolatile(b, r, (Vid)(VMOVE | M_FLY));
      if (f) { cancelMove(b, r); removeVolatile(b, r, C_TWOTURNMOVE); }
      deleteVol(b, r, (Vid)(VMOVE | M_MAGNETRISE)); deleteVol(b, r, (Vid)(VMOVE | M_TELEKINESIS)); }
  } else if (m == M_MAGICROOM) {   // onFieldStart: singleEvent('End', item)
    int act[4]; const int n = b.allActive(act);
    for (int i = 0; i < n; i++) if (b.M(act[i]).item) singleEvent(b, E_End, {EK_ITEM, b.M(act[i]).item}, &b.M(act[i]).itemState, act[i], -1, EffRef(), Relay::undef());
  }
  if (source >= 0) runEvent(b, E_PseudoWeatherChange, source, source, effCond((Vid)(VMOVE | m)), Relay::undef());
  return Relay::t();
}
bool removePseudoWeather(Battle& b, MoveId m) {
  for (int i = 0; i < b.npseudo; i++) if (b.pseudo[i].id == (Vid)(VMOVE | m)) { for (int k = i; k + 1 < b.npseudo; k++) b.pseudo[k] = b.pseudo[k + 1]; b.npseudo--;
    if (m != M_FAIRYLOCK && m != M_IONDELUGE && m != M_ECHOEDVOICE) hkLogX(b, LX_FIELDEND, m); return true; }   // onFieldEnd's -fieldend
  return false;
}
// Pokemon.effectiveWeather(): sun and rain do not reach a Utility Umbrella holder
CondId effWeather(const Battle& b, int r) { return (rainy(b.weather) || sunnyW(b.weather)) && r >= 0 && b.M(r).item == I_UTILITYUMBRELLA && hasItem(b, r, I_UTILITYUMBRELLA) ? C_NONE : b.weather; }
bool setWeather(Battle& b, CondId w, int source, EffRef srcEff) { return setWeatherR(b, w, source, srcEff).truthy(); }
Relay setWeatherR(Battle& b, CondId w, int source, EffRef srcEff) {   // Field.setWeather
  if (b.weather == w) return Relay::f();
  if (source >= 0) { const Relay r = runEvent(b, E_SetWeather, source, source, effCond(w), Relay::undef());   // Primordial Sea, Desolate Land hold off the weak weathers
    if (!r.truthy()) { if (r.k == Relay::FALSE_ && srcEff.k == EK_MOVE) lxFail(b, source, LF2_PLAIN); return Relay::nul(); } }
  b.weather = w; EffState& s = b.weatherState; s = EffState(); s.id = w; s.source = (int8_t)source; s.sourceSlot = (int8_t)(source >= 0 ? b.bid(source) : -1); b.wHasOrder = true; b.wHasSlot = source >= 0;
  const ItemId rock = w == C_RAINDANCE ? I_DAMPROCK : w == C_SUNNYDAY ? I_HEATROCK : w == C_SANDSTORM ? I_SMOOTHROCK : I_ICYROCK;
  s.duration = !b.dbl() && (w == C_PRIMORDIALSEA || w == C_DESOLATELAND) ? -1 : srcEff.k == EK_ABILITY ? 0 : source >= 0 && hasItem(b, source, rock) ? 8 : 5;   // R&B: an ability's weather is permanent
  if (srcEff.k == EK_ABILITY) hkLogX(b, LX_WEATHER, w, LW_ABILITY, srcEff.id, hkRef(b, source)); else hkLogX(b, LX_WEATHER, w, LW_SET);
  eachEvent(b, E_WeatherChange);
  return Relay::t();
}
bool clearWeather(Battle& b) {
  if (!b.weather) return false;
  b.weather = C_NONE; b.weatherState = EffState(); b.wHasSlot = false;
  hkLogX(b, LX_WEATHER, 0, LW_SET);
  eachEvent(b, E_WeatherChange);
  return true;
}
bool setTerrain(Battle& b, Vid t, int source, EffRef srcEff) {   // Field.setTerrain(status, source, sourceEffect): both given by the callers
  if (b.terrain == t) return false;
  b.terrain = t; EffState& s = b.terrainState; s = EffState(); s.id = t; s.source = (int8_t)source; s.sourceSlot = (int8_t)(source >= 0 ? b.bid(source) : -1);
  s.duration = srcEff.k == EK_ABILITY ? 0 : source >= 0 && hasItem(b, source, I_TERRAINEXTENDER) ? 8 : 5;   // R&B: an ability's terrain is permanent
  hkLogX(b, LX_FIELD, t & ~VMOVE, 1, srcEff.k == EK_ABILITY ? srcEff.id : 0, srcEff.k == EK_ABILITY ? hkRef(b, source) : -1);   // onFieldStart
  eachEvent(b, E_TerrainChange);
  return true;
}
bool clearTerrain(Battle& b) {
  if (!b.terrain) return false;
  hkLogX(b, LX_FIELD, b.terrain & ~VMOVE, 0, 0, -1);   // onFieldEnd
  b.terrain = 0; b.terrainState = EffState();
  eachEvent(b, E_TerrainChange);
  return true;
}
bool semiInvulnerable(const Battle& b, int r) {   // (Sky Drop: not ported)
  for (MoveId m : {M_FLY, M_BOUNCE, M_DIVE, M_DIG, M_PHANTOMFORCE, M_SHADOWFORCE}) if (hasVol(b, r, (Vid)(VMOVE | m))) return true; return false; }
void directDamage(Battle& b, double d, int target, int source, EffRef eff) {
  if (target < 0 || !b.M(target).hp || !d) return;
  monDamage(b, target, std::max(1.0, std::floor(d)), source, eff); lxHP(b, LX_DAMAGE, target, EffRef(), -1, 0);
}
int monHeal(Battle& b, int r, double d) {
  Mon& m = b.M(r);
  if (!m.hp) return -1;
  int di = (int)Battle::trunc(d);
  if (d != d) return -1;
  if (di <= 0) return -1;
  if (m.hp >= m.maxhp) return -1;
  m.hp += di;
  if (m.hp > m.maxhp) { di -= m.hp - m.maxhp; m.hp = m.maxhp; }
  return di;
}
// ---------------------------------------------------------------- status
// sourceEffect.status: a status move's, or Synchronize's pseudo effect
CondId effStatus(EffRef e) { return e.k == EK_MOVE ? (CondId)DEX.moves[e.id].status : e.k == EK_PSEUDO && e.id >= PS_SYNC ? (CondId)(e.id - PS_SYNC) : (CondId)0; }
static int32_t newEffectOrder(Battle& b, int r, bool hasId) { if (hasId && (r < 0 || b.M(r).isActive)) return b.effectOrder++; return 0; }
Relay setStatus(Battle& b, int r, CondId st, int source, EffRef srcEff, bool ignoreImm, bool srcGiven, bool effGiven) {
  Mon& m = b.M(r);
  EffRef argEff = effGiven ? srcEff : EffRef();
  if (!m.hp) return Relay::f();
  if (b.eventDepth > 0) { if (!srcGiven || source < 0) source = b.frames[b.eventDepth - 1].source; }
  if (!effGiven || srcEff.none()) srcEff = b.effect;
  // rnbmod (galecorr): Corrosion poisons a Poison / Steel type only with a status move; a damaging move's secondary fails silently
  if ((st == C_PSN || st == C_TOX) && source >= 0 && source != r && hasAbility(b, source, A_CORROSION) && srcEff.k == EK_MOVE && DEX.moves[srcEff.id].category != STATUS &&
      (hasType(b, r, T_POISON) || hasType(b, r, T_STEEL))) return Relay::f();
  if (source < 0) source = r;
  if (m.status == st) {   // -fail messages only: a status move's own status again -> |-fail|target|st; another status move -> |-fail|source + [still]
    if (effStatus(srcEff) == m.status) lxFail(b, r, LF2_STATUS, m.status);
    else if (effStatus(srcEff)) { lxFail(b, source, LF2_PLAIN); lxAttr(b, LA_STILL); }
    return Relay::f();
  }
  if (!ignoreImm && st && !((st == C_PSN || st == C_TOX) && hasAbility(b, source, A_CORROSION))) {   // (Corrosion: no poison immunity)
    const char* nm = st == C_TOX ? "psn" : DEX.condIds[st - 1].c_str();
    if (!runStatusImmunity(b, r, nm, false)) { if (effStatus(srcEff)) { b.logImmune++; lxImmune(b, r); } return Relay::f(); }
  }
  CondId prev = m.status; EffState prevState = m.statusState;
  if (st) {
    Relay res = runEvent(b, E_SetStatus, r, source, srcEff, Relay::obj(st));
    if (!res.truthy()) return res;
  }
  m.status = st; m.statusState = EffState(); m.statusState.id = st; m.statusState.effectOrder = newEffectOrder(b, r, st != 0); m.statusState.instance = b.instanceCounter++;
  m.statusState.source = (int8_t)source;
  if (st) {
    Relay ok = singleEvent(b, E_Start, {EK_STATUS, st}, &m.statusState, r, source, srcEff, Relay::undef());
    if (!ok.truthy()) { m.status = prev; m.statusState = prevState; return Relay::f(); }
    Relay a = runEvent(b, E_AfterSetStatus, r, source, srcEff, Relay::obj(st));
    if (!a.truthy()) return Relay::f();   // (rnbmod's S290 wrapper only acts on a truthy result)
  }
  // rnbmod S290: sleep / freeze from a move cancels the target's multi-turn moves (bide, lockedmove, ...); no End event
  if ((m.status == C_FRZ || m.status == C_SLP)) { EffRef e = !argEff.none() ? argEff : b.effect; if (e.k == EK_MOVE && r != b.activePokemon && !(e.id == M_TRIATTACK && b.hasActiveMove && b.activeMove.id == M_TRIATTACK)) {   // (Tri Attack: battle.effect is its secondary there, no Move: the lock stays)
    if (const EffState* tt = getVol(b, r, C_TWOTURNMOVE)) { const MoveId mid = tt->move; deleteVol(b, r, C_TWOTURNMOVE); if (mid) deleteVol(b, r, (Vid)(VMOVE | mid)); }
    deleteVol(b, r, C_LOCKEDMOVE); deleteVol(b, r, (Vid)(VMOVE | M_ROLLOUT)); deleteVol(b, r, (Vid)(VMOVE | M_BIDE)); } }
  return Relay::t();
}
Relay trySetStatus(Battle& b, int r, CondId st, int source, EffRef srcEff) {
  Mon& m = b.M(r);
  return setStatus(b, r, m.status ? m.status : st, source, srcEff, false, source >= 0, !srcEff.none());
}
bool cureStatus(Battle& b, int r, bool silent) {
  Mon& m = b.M(r); (void)silent;
  if (!m.hp || !m.status) return false;
  b.trace1("-curestatus " + monName(b, r)); lxCure(b, r, m.status, EffRef(), silent);
  if (m.status == C_SLP) removeVolatile(b, r, (Vid)(VMOVE | M_NIGHTMARE));
  setStatus(b, r, C_NONE, -1, EffRef(), false, false, false);
  return true;
}
bool clearStatus(Battle& b, int r) {
  Mon& m = b.M(r);
  if (!m.hp || !m.status) return false;
  if (m.status == C_SLP) removeVolatile(b, r, (Vid)(VMOVE | M_NIGHTMARE));
  setStatus(b, r, C_NONE, -1, EffRef(), false, false, false);
  return true;
}
// ---------------------------------------------------------------- volatiles
EffState* getVol(Battle& b, int r, Vid v) { Mon& m = b.M(r); for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) return &m.vol[i]; return nullptr; }
bool hasVol(const Battle& b, int r, Vid v) { const Mon& m = b.M(r); for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) return true; return false; }
void deleteVol(Battle& b, int r, Vid v) { Mon& m = b.M(r); for (int i = 0; i < m.nvol; i++) if (m.vol[i].id == v) { for (int j = i; j + 1 < m.nvol; j++) m.vol[j] = m.vol[j + 1]; m.nvol--; return; } }
static std::string volIdName(Vid v) { return (v & VMOVE) ? DEX.moveIds[(v & ~VMOVE) - 1] : DEX.condIds[v - 1]; }
// sim.js e2e E-04 (the ROM's gDisableStructs.protectUses): the moves whose use moveUsed counts, and the volatiles whose landing counts it
bool protectUseMove(MoveId m) {
  switch (m) { case M_PROTECT: case M_DETECT: case M_ENDURE: case M_KINGSSHIELD: case M_SPIKYSHIELD: case M_BANEFULBUNKER: case M_OBSTRUCT: case M_SILKTRAP:
    case M_WIDEGUARD: case M_QUICKGUARD: case M_CRAFTYSHIELD: case M_MATBLOCK: return true; default: return false; } }   // (not Defend Order: its id)
static bool protectUseVol(Vid v) {
  if (!(v & VMOVE)) return false;
  switch ((MoveId)(v & ~VMOVE)) { case M_PROTECT: case M_ENDURE: case M_KINGSSHIELD: case M_SPIKYSHIELD: case M_BANEFULBUNKER: case M_OBSTRUCT: case M_SILKTRAP: return true;
    default: return false; } }
static Relay addVolatile0(Battle& b, int r, Vid v, int source, EffRef srcEff, bool srcGiven, bool effGiven);
Relay addVolatile(Battle& b, int r, Vid v, int source, EffRef srcEff, bool srcGiven, bool effGiven) {
  Relay res = addVolatile0(b, r, v, source, srcEff, srcGiven, effGiven);
  if (res.truthy() && protectUseVol(v)) { Mon& m = b.M(r); if (m.rnbProtTry) { m.rnbProtUses++; m.rnbProtTry = false; } }   // the sim.js addVolatile hook
  return res;
}
static Relay addVolatile0(Battle& b, int r, Vid v, int source, EffRef srcEff, bool srcGiven, bool effGiven) {
  Mon& m = b.M(r);
  if (!m.hp && v != C_GEM) return Relay::f();   // (the gem condition: affectsFainted)
  if (b.eventDepth > 0) { if (!srcGiven || source < 0) source = b.frames[b.eventDepth - 1].source; }
  if (!effGiven || srcEff.none()) srcEff = b.effect;
  if (source < 0) source = r;
  if (hasVol(b, r, v)) {
    if (!hasHandler(effCond(v), E_Restart, PRE_ON)) return Relay::f();   // status.onRestart
    return singleEvent(b, E_Restart, effCond(v), getVol(b, r, v), r, source, srcEff, Relay::undef());
  }
  if (!runStatusImmunity(b, r, volIdName(v).c_str(), false)) { if (effStatus(srcEff)) { b.logImmune++; lxImmune(b, r); } return Relay::f(); }
  Relay res = runEvent(b, E_TryAddVolatile, r, source, srcEff, Relay::obj(v));
  if (!res.truthy()) return res;
  if (m.nvol >= MAXV) { b.errors++; b.unsupported = "too many volatiles"; return Relay::f(); }
  EffState& s = m.vol[m.nvol++]; s = EffState(); s.id = v; s.effectOrder = newEffectOrder(b, r, true); s.instance = b.instanceCounter++;
  s.source = (int8_t)source; s.sourceSlot = (int8_t)(source >= 0 ? b.bid(source) : -1); s.sourceEffect = srcEff;
  // duration / durationCallback
  if (v & VMOVE) { int dur = DEX.moves[v & ~VMOVE].conditionDuration; if (dur) s.duration = (int16_t)dur; }
  else if (v == C_FLINCH || v == C_GEM) s.duration = 1;
  else if (v == C_STALL || v == C_TWOTURNMOVE || v == C_LOCKEDMOVE || v == C_MUSTRECHARGE) s.duration = 2;
  else if (v == C_PARTIALLYTRAPPED) { s.duration = 5; s.duration = (int16_t)((source >= 0 && hasItem(b, source, I_GRIPCLAW)) ? 7 : b.random(4, 6)); }
  uint32_t inst = s.instance;
  Relay st = singleEvent(b, E_Start, effCond(v), getVol(b, r, v), r, source, srcEff, Relay::undef());
  if (!st.truthy()) { EffState* cur = getVol(b, r, v); if (cur && cur->instance == inst) deleteVol(b, r, v); return st; }
  return Relay::t();
}
// Pokemon.removeLinkedVolatiles: each linked mon's volatile drops this mon from its linkedPokemon (indexOf -1: splice(-1, 1) drops the last), and
// goes once that list is empty
static void removeLinkedVolatiles(Battle& b, int self, Vid ls, const int8_t* lp0, int n) {
  int8_t lp[4]; for (int i = 0; i < n; i++) lp[i] = lp0[i];
  for (int i = 0; i < n; i++) { const int o = lp[i]; if (o < 0) continue; EffState* vd = getVol(b, o, ls); if (!vd) continue;
    int at = -1; for (int k = 0; k < vd->nLinked; k++) if (vd->linked[k] == self) { at = k; break; }
    if (at < 0) at = vd->nLinked - 1;
    if (at >= 0) { for (int k = at; k + 1 < vd->nLinked; k++) vd->linked[k] = vd->linked[k + 1]; vd->nLinked--; }
    if (vd->nLinked == 0) removeVolatile(b, o, ls); }
}
bool removeVolatile(Battle& b, int r, Vid v) {
  Mon& m = b.M(r);
  if (!m.hp) return false;
  EffState* s = getVol(b, r, v); if (!s) return false;
  EffState copy = *s;
  singleEvent(b, E_End, effCond(v), &copy, r, -1, EffRef(), Relay::undef());
  deleteVol(b, r, v);
  if (copy.linkStatus) removeLinkedVolatiles(b, r, copy.linkStatus, copy.linked, copy.nLinked);
  return true;
}
Relay addVolatileLinked(Battle& b, int r, Vid v, int source, EffRef srcEff, Vid linked) {
  if (source >= 0 && !b.M(source).hp) return Relay::f();
  if (b.M(r).hp && hasVol(b, r, v)) return addVolatile(b, r, v, source, srcEff, true, true);   // (Restart / false: no link)
  Relay res = addVolatile(b, r, v, source, srcEff, true, true);
  if (!res.truthy() || source < 0) return res;
  EffState* sv = getVol(b, source, linked);
  if (!sv) { addVolatile(b, source, linked, r, srcEff, true, true); sv = getVol(b, source, linked); if (sv) { sv->linkStatus = v; sv->nLinked = 1; sv->linked[0] = (int8_t)r; } }
  else if (sv->nLinked < 4) sv->linked[sv->nLinked++] = (int8_t)r;
  EffState* tv = getVol(b, r, v); if (tv) { tv->linkStatus = linked; tv->nLinked = 1; tv->linked[0] = (int8_t)source; }
  return res;
}
// sim.js aiMoveChoice's first two steps at an AI move decision (p2's active mon), which change the state:
// - rnbmod romAiProbe (ROM-DIFF C08): the R&B AI's scoring advances the real toxic counter (statusState.stage, capped at 15), per foe and usable
//   move (pp > 0, not disabled): CheckBadMove ENDURE (the AI at more than 1 HP) and PROTECT (not Wide / Quick Guard / Crafty Shield; the foe not
//   incapacitated: asleep, frozen without a defrost move, recharging, Truant loafing) bump the AI's own counter, CheckViability ATTRACT (singles)
//   the foe's; never for Magic Guard / Poison Heal. romEff: D.ROM_MOVES effect per move id (1 ENDURE, 2 a PROTECT that counts, 3 ATTRACT); null
//   with RNB_TOXPROBE_OFF.
// - romProtectUses: a Protect-family use whose volatile never landed resets the count (the AI reads it as aiProtectCount).
// Returns whether the state changed.
bool romAiDecision(Battle& b, const uint8_t* romEff) {
  bool changed = false;
  for (int pos = 0; pos < b.nAct; pos++) {
  int ai = b.activeRef(1, pos); if (ai < 0) continue;
  Mon& me = b.M(ai);
  auto bump = [&](int r, int n) {
    Mon& p = b.M(r);
    if (!n || p.status != C_TOX || hasAbility(b, r, A_MAGICGUARD) || hasAbility(b, r, A_POISONHEAL)) return;
    int st = std::min(15, (p.statusState.hasStage ? (int)p.statusState.stage : 0) + n);
    if (!p.statusState.hasStage || p.statusState.stage != st) { p.statusState.stage = (int16_t)st; p.statusState.hasStage = true; changed = true; } };
  if (romEff && me.isActive && !me.fainted && me.hp > 0) {
    int nAi = 0;
    for (int fp = 0; fp < b.nAct; fp++) { const int f = b.activeRef(0, fp); if (f < 0 || b.M(f).fainted || b.M(f).hp <= 0) continue;
      const Mon& d = b.M(f);
      bool defrost = false; for (int k = 0; k < d.nmoves; k++) if (DEX.moves[d.moves[k].id].flags & F_DEFROST) defrost = true;
      bool incap = d.status == C_SLP || (d.status == C_FRZ && !defrost) || hasVol(b, f, C_MUSTRECHARGE) || (hasAbility(b, f, A_TRUANT) && hasVol(b, f, C_TRUANT));
      for (int k = 0; k < me.nmoves; k++) {
        const MoveSlot& ms = me.moves[k]; if (ms.pp <= 0 || ms.disabled) continue;
        uint8_t e = romEff[ms.id];
        if (e == 1) { if (me.hp != 1) nAi++; }
        else if (e == 2) { if (!incap) nAi++; }
        else if (e == 3 && !b.dbl()) bump(f, 1);
      }
    }
    bump(ai, nAi);
  }
  if (me.rnbProtTry) { me.rnbProtUses = 0; me.rnbProtTry = false; changed = true; }
  }
  return changed;
}
// pokemon.copyVolatileFrom(old, 'copyvolatile'): Baton Pass (the noCopy conditions stay behind)
static bool noCopy(Vid v) {
  if (v & VMOVE) switch (v & ~VMOVE) { case M_MIRRORCOAT: case M_ATTRACT: case M_COUNTER: case M_DEFENSECURL: case M_DESTINYBOND: case M_DISABLE: case M_ENCORE: case M_FORESIGHT: case M_GLAIVERUSH: case M_IMPRISON: case M_LOCKON: case M_MINIMIZE:
    case M_MIRACLEEYE: case M_NIGHTMARE: case M_SALTCURE: case M_SMACKDOWN: case M_SPOTLIGHT: case M_STOCKPILE: case M_SYRUPBOMB: case M_TORMENT: case M_YAWN: return true; default: return false; }
  const std::string id = v <= DEX.condIds.size() ? DEX.condIds[v - 1] : "";
  for (const char* k : {"trapped", "trapper", "choicelock", "dynamax", "commanded", "commanding", "hellroommagmastorm", "gmaxchistrike", "flashfire", "protosynthesis", "quarkdrive"}) if (id == k) return true;
  return id.compare(0, 5, "rnbic") == 0;
}
void copyVolatileFrom(Battle& b, int r, int from) {
  clearVolatile(b, r, true);
  Mon& m = b.M(r); Mon& o = b.M(from);
  for (int i = 0; i < 7; i++) m.boosts[i] = o.boosts[i];
  for (int i = 0; i < o.nvol; i++) { EffState& e = o.vol[i]; if (noCopy(e.id)) continue; EffState& n = m.vol[m.nvol++]; n = e; n.effectOrder = 0; n.instance = b.instanceCounter++;   // (not active yet: no effect order)
    if (e.id == (Vid)(VMOVE | M_POWERTRICK) || e.id == (Vid)(VMOVE | M_POWERSHIFT)) { b.errors++; b.unsupported = "Baton Pass with a volatile that has onCopy"; }
    if (e.id == (Vid)(VMOVE | M_GASTROACID) && (DEX.abilities[m.ability].flags & AF_CANTSUPPRESS)) { m.nvol--; continue; }   // its onCopy
    if (e.linkStatus) { for (int k = 0; k < e.nLinked; k++) if (e.linked[k] >= 0) if (EffState* q = getVol(b, e.linked[k], e.linkStatus)) for (int j = 0; j < q->nLinked; j++) if (q->linked[j] == from) q->linked[j] = (int8_t)r; e.linkStatus = 0; e.nLinked = 0; } }
  clearVolatile(b, from, true);
}
void clearVolatile(Battle& b, int r, bool includeSwitchFlags) {
  Mon& m = b.M(r);
  for (int i = 0; i < 7; i++) m.boosts[i] = 0;
  m.ability = m.baseAbility; const bool tf = m.transformed; if (tf) { m.transformed = false; m.nmoves = m.nbase; for (int i = 0; i < 4; i++) m.moves[i] = m.baseMoves[i]; }
  { EffState vs[MAXV]; const int nv = m.nvol; for (int i = 0; i < nv; i++) vs[i] = m.vol[i];   // linked volatiles (trapped / trapper)
    for (int i = 0; i < nv; i++) if (vs[i].linkStatus) { const EffState* cur = getVol(b, r, vs[i].id); const EffState& e = cur ? *cur : vs[i]; removeLinkedVolatiles(b, r, e.linkStatus, e.linked, e.nLinked); } }
  m.nvol = 0;
  if (includeSwitchFlags) { m.switchFlag = 0; m.switchFlagMove = M_NONE; m.forceSwitchFlag = false; }
  m.lastMove = M_NONE; m.moveThisTurn = M_NONE; m.moveLastTurnResult = TR_UNDEF; m.moveThisTurnResult = TR_UNDEF;
  m.atkBy[0] = m.atkBy[1] = Mon::AtkBy();
  m.lastDamage = 0; m.hurtThisTurn = -1; m.newlySwitched = true; m.beingCalledBack = false;
  m.rnbProtUses = 0; m.rnbProtTry = false; m.rnbLastProt = false;   // the sim.js clearVolatile hook (e2e E-04)
  // setSpecies(baseSpecies): types / weight back to the species, speed = raw Spe; the stats of that forme (a mega's set forme after it fainted)
  const bool pirouette = m.species == S_MELOETTAPIROUETTE && m.hp > 0 && !m.fainted && !tf;   // rnbmod S211: Meloetta keeps that forme when it switches out
  if (m.forms && (tf || m.species != m.baseSpecies) && formOf(m, m.baseSpecies)) setSpecies(b, r, m.baseSpecies);
  else if (m.species != m.baseSpecies && (m.baseSpecies == m.setForm || m.baseSpecies == m.megaForm)) { const bool set = m.baseSpecies == m.setForm; m.species = m.baseSpecies;
    for (int k = 0; k < 5; k++) m.baseStats[k] = set ? m.setStats[k] : m.megaStats[k]; }
  for (int k = 0; k < 5; k++) m.stats[k] = m.baseStats[k];
  const SpeciesData& sp = DEX.species[m.baseSpecies];
  m.ntypes = sp.ntypes; m.types[0] = sp.types[0]; m.types[1] = sp.types[1]; m.weighthg = (int16_t)sp.weighthg;
  m.speed = m.stats[SPE];
  if (pirouette && m.species != S_MELOETTAPIROUETTE) setSpecies(b, r, S_MELOETTAPIROUETTE);
}
// ---------------------------------------------------------------- items
// the R&B berry hold (rnbmod S160 / S181, set by a recoil move: holdBerries): a held mon eats nothing at this move's end, except a resist / damaging-hit /
// after-move item, and a TARGET's HP berry after a hit this turn (MOVEEND_ITEM_EFFECTS_TARGET runs before the recoil)
static bool isHPBerry(ItemId it) { switch (it) { case I_SITRUSBERRY: case I_ORANBERRY: case I_BERRYJUICE: case I_FIGYBERRY: case I_WIKIBERRY: case I_MAGOBERRY: case I_AGUAVBERRY:
  case I_IAPAPABERRY: case I_LIECHIBERRY: case I_GANLONBERRY: case I_SALACBERRY: case I_PETAYABERRY: case I_APICOTBERRY: case I_STARFBERRY: case I_LANSATBERRY: case I_MICLEBERRY:
  case I_CUSTAPBERRY: case I_ENIGMABERRY: return true; default: return false; } }
bool itemHasCb(ItemId it, const char* cb) { for (auto& s : DEX.items[it].cbNames) if (s == cb) return true; return false; }
void holdBerries(Battle& b) { int act[4]; const int n = b.allActive(act); for (int i = 0; i < n; i++) b.M(act[i]).rnbHoldBerry = true; }
bool eatItem(Battle& b, int r, bool force, int source, EffRef srcEff) {
  Mon& m = b.M(r);
  if (m.rnbStoleBlock) { if (m.rnbSwIn && DEX.items[m.item].isBerry) return false; if (b.rnbResidualTurn != b.turn) return false; m.rnbStoleBlock = false; }   // S243
  if (m.rnbHoldEOT && !force && !itemHasCb(m.item, "onSourceModifyDamage") && !itemHasCb(m.item, "onDamagingHit") && !itemHasCb(m.item, "onAfterMoveSecondary")) return false;   // S121
  if (m.rnbHoldBerry && !force && !(b.activePokemon >= 0 && b.activePokemon != r && m.rnbMoveHitTurn == b.turn && isHPBerry(m.item)) &&
      !itemHasCb(m.item, "onSourceModifyDamage") && !itemHasCb(m.item, "onDamagingHit") && !itemHasCb(m.item, "onAfterMoveSecondary")) return false;
  if (m.rnbSwIn && DEX.items[m.item].isBerry) return false;   // rnbmod R6 S223: berries wait for the end of the switch-in effects
  if (!m.item) return false;
  if (!m.hp || !m.isActive) return false;
  if (srcEff.none() && !b.effect.none()) srcEff = b.effect;
  if (source < 0 && b.eventDepth > 0) source = b.frames[b.eventDepth - 1].target;
  ItemId it = m.item;
  if (srcEff.k == EK_ITEM && m.item != srcEff.id && source == r) return false;
  Relay u = runEvent(b, E_UseItem, r, -1, EffRef(), Relay::obj(it));
  if (!u.truthy()) return false;
  if (!force) { Relay t = runEvent(b, E_TryEatItem, r, -1, EffRef(), Relay::obj(it)); if (!t.truthy()) return false; }
  b.trace1("-enditem " + monName(b, r) + " " + DEX.items[it].name + " [eat]"); hkLog(b, LG_ENDITEM_EAT, r, it);
  singleEvent(b, E_Eat, {EK_ITEM, it}, &m.itemState, r, source, srcEff, Relay::undef());
  runEvent(b, E_EatItem, r, source, srcEff, Relay::obj(it));
  m.lastItem = it; m.item = I_NONE; m.itemState = EffState(); m.usedItemThisTurn = true; m.ateBerry = true;
  runEvent(b, E_AfterUseItem, r, -1, EffRef(), Relay::obj(it));
  return true;
}
bool useItem(Battle& b, int r, int source, EffRef srcEff) {
  Mon& m = b.M(r);
  if ((!m.hp && !DEX.items[m.item].isGem) || !m.isActive) return false;
  if (!m.item) return false;
  if (srcEff.none() && !b.effect.none()) srcEff = b.effect;
  if (source < 0 && b.eventDepth > 0) source = b.frames[b.eventDepth - 1].target;
  ItemId it = m.item;
  if (srcEff.k == EK_ITEM && m.item != srcEff.id && source == r) return false;
  Relay u = runEvent(b, E_UseItem, r, -1, EffRef(), Relay::obj(it));
  if (!u.truthy()) return false;
  b.trace1("-enditem " + monName(b, r) + " " + DEX.items[it].name); if (!DEX.items[it].isGem) hkLog(b, LG_ENDITEM, r, it); else lxEndItem(b, r, it, LE_GEM, -1);
  int bt = r; if (it == I_ROOMSERVICE) { const int q = pinchTarget(b, r, true); if (q >= 0) bt = q; }   // S248
  if (DEX.items[it].hasBoosts) battleBoost(b, DEX.items[it].boosts, bt, source, {EK_ITEM, it}, false, false, true, source >= 0, true);   // item.boosts (Weakness Policy)
  singleEvent(b, E_Use, {EK_ITEM, it}, &m.itemState, r, source, srcEff, Relay::undef());
  if ((it == I_EJECTBUTTON || it == I_EJECTPACK) && b.hasActiveMove) b.side[r / 6].rnbEjectPend = true;   // rnbmod S221
  m.lastItem = it; m.item = I_NONE; m.itemState = EffState(); m.usedItemThisTurn = true;
  runEvent(b, E_AfterUseItem, r, -1, EffRef(), Relay::obj(it));
  return true;
}
bool setItem(Battle& b, int r, ItemId it, int source, EffRef srcEff) {
  Mon& m = b.M(r); if (!m.hp || !m.isActive) return false;
  const EffRef e = b.effect; const ItemId old = m.item; EffState ost = m.itemState;
  m.item = it; m.itemState = EffState(); m.itemState.id = it; m.itemState.effectOrder = newEffectOrder(b, r, it != I_NONE); m.itemState.instance = b.instanceCounter++;
  if (old) singleEvent(b, E_End, {EK_ITEM, old}, &ost, r, -1, EffRef(), Relay::undef());
  if (it) singleEvent(b, E_Start, {EK_ITEM, it}, &m.itemState, r, source, srcEff, Relay::undef());
  if ((e.k == EK_ABILITY && (e.id == A_MAGICIAN || e.id == A_PICKPOCKET)) || (e.k == EK_MOVE && (e.id == M_THIEF || e.id == M_COVET))) m.rnbStoleBlock = true;   // S243
  if (e.k == EK_MOVE && (e.id == M_TRICK || e.id == M_SWITCHEROO) && b.activePokemon == r) m.rnbHoldBerry = true;   // S275
  return true; }
ItemId takeItem(Battle& b, int r, int source) {
  Mon& m = b.M(r);
  if (source < 0) source = r;
  if (source != r && b.M(source).rnbKnockedOff && ((b.effect.k == EK_ABILITY && (b.effect.id == A_MAGICIAN || b.effect.id == A_PICKPOCKET)) || (b.effect.k == EK_MOVE && (b.effect.id == M_THIEF || b.effect.id == M_COVET)))) return I_NONE;   // S140
  if (!m.item) return I_NONE;
  ItemId it = m.item;
  Relay t = runEvent(b, E_TakeItem, r, source, EffRef(), Relay::obj(it));
  if (!t.truthy()) return I_NONE;
  EffState old = m.itemState;
  m.item = I_NONE; m.itemState = EffState();
  singleEvent(b, E_End, {EK_ITEM, it}, &old, r, -1, EffRef(), Relay::undef());
  runEvent(b, E_AfterTakeItem, r, -1, EffRef(), Relay::obj(it));
  return it;
}
void initAbilityState(Battle& b, int r) { Mon& m = b.M(r); m.abilityState = EffState(); m.abilityState.id = m.ability; m.abilityState.effectOrder = newEffectOrder(b, r, m.ability != 0); m.abilityState.instance = b.instanceCounter++; }
// Pokemon.setAbility(ability, source, sourceEffect) (not from a forme change or Transform)
// Pokemon.transformInto (Imposter, Transform): the target's species, types, stats, moves (5 PP), stages, crit volatiles and ability. Its forms table
// holds what each species' stats are on this mon's own set (convert.js formNames): the raw speed until the next updateSpeed
bool transformInto(Battle& b, int r, int target, EffRef eff) {
  Mon& m = b.M(r); const Mon& t = b.M(target); (void)eff;
  if (t.fainted || hasVol(b, target, V_SUBSTITUTE) || t.transformed || m.transformed) return false;
  if (hasVol(b, target, (Vid)(VMOVE | M_ROOST)) || hasVol(b, target, (Vid)(VMOVE | M_DRAGONCHEER)) || hasVol(b, r, (Vid)(VMOVE | M_DRAGONCHEER))) { b.errors++; b.unsupported = "Transform with Roost or Dragon Cheer"; return false; }
  int16_t own[5]; for (int k = 0; k < 5; k++) own[k] = m.baseStats[k];   // (setSpecies(.., isTransform): baseStoredStats stay)
  if (!setSpecies(b, r, t.species)) return false;
  for (int k = 0; k < 5; k++) m.baseStats[k] = own[k];
  m.transformed = true; m.weighthg = t.weighthg; uint8_t ty[3]; const int n = getTypes(b, target, ty); m.ntypes = (uint8_t)std::min(n, 2); for (int i = 0; i < 2; i++) m.types[i] = i < n ? ty[i] : 0;
  for (int k = 0; k < 5; k++) m.stats[k] = t.stats[k];
  m.nbase = m.nmoves; for (int i = 0; i < 4; i++) m.baseMoves[i] = m.moves[i];
  m.timesAttacked = t.timesAttacked; m.nmoves = t.nmoves;
  for (int i = 0; i < 4; i++) { m.moves[i] = MoveSlot(); if (i < t.nmoves) { m.moves[i].id = t.moves[i].id; m.moves[i].pp = m.moves[i].maxpp = (int8_t)std::min(5, (int)DEX.moves[t.moves[i].id].pp); } }
  for (int k = 0; k < 7; k++) m.boosts[k] = t.boosts[k];
  const Vid fe = (Vid)(VMOVE | M_FOCUSENERGY), lf = (Vid)(VMOVE | M_LASERFOCUS); removeVolatile(b, r, fe); removeVolatile(b, r, lf); if (hasVol(b, target, fe)) addVolatile(b, r, fe); if (hasVol(b, target, lf)) addVolatile(b, r, lf);
  if (b.trace) b.trace1("-transform " + monName(b, r) + " " + monName(b, target));
  setAbility(b, r, t.ability, r, EffRef(), true, true); return true; }
int setAbility(Battle& b, int r, AbilityId ab, int source, EffRef srcEff, bool fromForme, bool transform) {
  if (ab == A_NEUTRALIZINGGAS) b.gas = true;
  Mon& m = b.M(r);
  if (!m.hp) return -1;
  if (srcEff.none() && !b.effect.none()) srcEff = b.effect;
  AbilityId old = m.ability;
  if (!fromForme) {
    if ((DEX.abilities[ab].flags & AF_CANTSUPPRESS) || (DEX.abilities[old].flags & AF_CANTSUPPRESS)) return -1;
    Relay e = runEvent(b, E_SetAbility, r, source, srcEff, Relay::obj(ab));
    if (!e.truthy()) return e.k == Relay::NUL ? -2 : -1;   // (Ability Shield: null)
  }
  singleEvent(b, E_End, {EK_ABILITY, old}, &m.abilityState, r, source, EffRef(), Relay::undef());
  m.ability = ab;
  m.abilityState = EffState(); m.abilityState.id = ab; m.abilityState.effectOrder = newEffectOrder(b, r, ab != 0); m.abilityState.instance = b.instanceCounter++;
  b.trace1("-ability " + monName(b, r) + " " + DEX.abilities[ab].name);
  if (ab == A_STURDY && !fromForme && !srcEff.none()) hkLogX(b, LX_ABILITY, hkRef(b, r), A_STURDY);   // (the one ability name readLog reads; Mummy, Lingering Aroma write -activate)
  if (ab && !(transform && old == ab)) singleEvent(b, E_Start, {EK_ABILITY, ab}, &m.abilityState, r, source, EffRef(), Relay::undef());
  return old;
}
// BattleActions.runMegaEvo: Pokemon.formeChange(mega, the stone, permanent) = setSpecies (types, weight, stats from the set: convert.js megaOf),
// baseSpecies, details, updateMaxHp, '-mega', moveThisTurnResult = true, setAbility(the mega's ability, from a forme change) + baseAbility; every
// side-mate's canMegaEvo goes (sim2.js ownerHooks: only the same trainer's in a two-trainer side); runEvent('AfterMega')
bool runMegaEvo(Battle& b, int r) {
  Mon& m = b.M(r); const SpeciesId sp = m.megaSpecies; if (!sp) return false;
  const SpeciesData& d = DEX.species[sp];
  m.species = sp; m.ntypes = d.ntypes; m.types[0] = d.types[0]; m.types[1] = d.types[1]; m.weighthg = (int16_t)d.weighthg;
  for (int k = 0; k < 5; k++) m.stats[k] = m.baseStats[k] = m.megaStats[k];
  m.speed = m.stats[SPE];
  m.baseSpecies = sp;
  if (m.megaHp != m.baseMaxhp) { const int nm = m.megaHp; m.hp = m.hp <= 0 ? 0 : (int16_t)std::max(1, nm - (m.maxhp - m.hp)); m.baseMaxhp = m.maxhp = (int16_t)nm; }
  b.trace1("-mega " + monName(b, r) + " " + d.name); hkLogX(b, LX_MEGA, hkRef(b, r), sp);
  m.moveThisTurnResult = TR_TRUE; m.formeRegression = true;
  const AbilityId ab = m.megaAbility; setAbility(b, r, ab, -1, EffRef(), true); m.baseAbility = ab;
  const int s = r / 6; Side& sd = b.side[s];
  for (int i = 0; i < sd.n; i++) { Mon& a = sd.team[i]; if (sd.split && i != r % 6 && a.slotOwn != m.slotOwn) continue; a.megaSpecies = S_NONE; }
  runEvent(b, E_AfterMega, r, -1, EffRef(), Relay::undef());
  return true;
}
// ---------------------------------------------------------------- boosts
Boosts getCappedBoost(Battle& b, int r, const Boosts& in) {
  Boosts out; const Mon& m = b.M(r);
  for (int i = 0; i < in.n; i++) { int s = in.stat[i], v = in.val[i]; if (!v) continue; int nv = std::max(-6, std::min(6, m.boosts[s] + v)); out.add(s, nv - m.boosts[s]); }
  return out;
}
int boostBy(Battle& b, int r, const Boosts& bo) {
  Boosts c = getCappedBoost(b, r, bo); int delta = 0; Mon& m = b.M(r);
  for (int i = 0; i < c.n; i++) { delta = c.val[i]; m.boosts[c.stat[i]] += (int8_t)delta; }
  return delta;
}
bool foePokemonLeft(const Battle& b, int s) { return b.side[1 - s].pokemonLeft > 0; }
Relay battleBoost(Battle& b, const Boosts& boost0, int target, int source, EffRef eff, bool isSecondary, bool isSelf, bool tgtGiven, bool srcGiven, bool effGiven) {
  const bool noSt = b.eventDepth > 0 && (!tgtGiven || target < 0) && b.effect.k == EK_MOVE;   // this.boost({...}) in a move's own callback: rnbmod's marks look at effectState.target (a move's state is {})
  if (b.eventDepth > 0) { if (!tgtGiven || target < 0) target = b.frames[b.eventDepth - 1].target; if (!srcGiven || source < 0) source = b.frames[b.eventDepth - 1].source; }
  if (!effGiven || eff.none()) eff = b.effect;   // (battle.event is never null: {id: ''} between events)
  // rnbmod S84: a status move's multi-stat change on a White Herb holder runs stat by stat, the herb checked after each one
  if (!b.rnbWHSplit && target >= 0 && hasItem(b, target, I_WHITEHERB) && eff.k == EK_MOVE && DEX.moves[eff.id].category == STATUS && boost0.n > 1) {
    int nk = 0; bool neg = false; for (int i = 0; i < boost0.n; i++) if (boost0.val[i]) { nk++; neg |= boost0.val[i] < 0; }
    if (nk > 1 && neg) { b.rnbWHSplit = true; Relay r0; bool has = false;
      for (int i = 0; i < boost0.n; i++) { if (!boost0.val[i]) continue; Boosts one; one.add(boost0.stat[i], boost0.val[i]);
        Relay r = battleBoost(b, one, target, source, eff, isSecondary, isSelf, true, true, true); if (!has || r.truthy()) { r0 = r; has = true; }
        whiteHerbCheck(b, target); }
      b.rnbWHSplit = false; return r0; } }
  if (target >= 0 && !noSt) for (int i = 0; i < boost0.n; i++) if (boost0.val[i] < 0 && b.M(target).boosts[boost0.stat[i]] > -6) b.M(target).rnbLoweredTurn = b.turn;   // rnbmod __rnbLoweredTurn (even when it is blocked)
  if (target >= 0 && !noSt) for (int i = 0; i < boost0.n; i++) if (boost0.val[i] > 0 && b.M(target).boosts[boost0.stat[i]] < 6) b.M(target).rnbRaisedTurn = b.turn;
  // rnbmod D028: an ability's stat change at the cap ends a multi-hit move (Triple Kick / Axel excepted)
  if (eff.k == EK_ABILITY && b.hasActiveMove && target >= 0 && target != b.activePokemon && multihitOf(b.activeMove) && !DEX.moves[b.activeMove.id].multiaccuracy)
    for (int i = 0; i < boost0.n; i++) if ((boost0.val[i] > 0 && b.M(target).boosts[boost0.stat[i]] >= 6) || (boost0.val[i] < 0 && b.M(target).boosts[boost0.stat[i]] <= -6)) b.activeMove.rnbStop = true;
  if (target < 0 || !b.M(target).hp) return Relay::num(0);
  if (!b.M(target).isActive) return Relay::f();
  if (!foePokemonLeft(b, target / 6)) return Relay::f();
  Boosts bo = boost0;
  { Relay r = runEvent(b, E_ChangeBoost, target, source, eff, Relay::obj(0, &bo)); (void)r; }
  bo = getCappedBoost(b, target, bo);
  { Relay r = runEvent(b, E_TryBoost, target, source, eff, Relay::obj(0, &bo)); (void)r; }
  bool success = false, anySuccess = false; bool boosted = isSecondary;
  for (int i = 0; i < bo.n; i++) {
    Boosts cur; cur.add(bo.stat[i], bo.val[i]);
    int by = boostBy(b, target, cur);
    bool un = bo.val[i] < 0 || b.M(target).boosts[bo.stat[i]] == -6;   // msg '-unboost'
    if (un) by = -by;
    if (by) {
      success = anySuccess = true;
      lxBoost(b, target, bo.stat[i], by, un, eff.k == EK_ITEM || (eff.k == EK_MOVE && eff.id == M_BELLYDRUM) || (eff.k == EK_ABILITY && eff.id == A_ANGERPOINT) ? eff : EffRef());   // (Belly Drum / Anger Point: '-setboost')   // a move / ability (after its '-ability' line) / item ([from] item: X)
      if (eff.k == EK_ABILITY && !boosted) boosted = true;
      runEvent(b, E_AfterEachBoost, target, source, eff, Relay::obj(0, &cur));
    } else if (eff.k == EK_ABILITY) { if (isSecondary || isSelf) lxBoost(b, target, bo.stat[i], by, un, EffRef()); }
    else if (!isSecondary && !isSelf) lxBoost(b, target, bo.stat[i], by, un, EffRef());   // nothing changed (already at +6 / -6): '|-boost|X|atk|0'
  }
  runEvent(b, E_AfterBoost, target, source, eff, Relay::obj(0, &bo));
  if (anySuccess) {
    bool up = false, down = false; for (int i = 0; i < bo.n; i++) { up |= bo.val[i] > 0; down |= bo.val[i] < 0; }
    if (up) b.M(target).statsRaisedThisTurn = true;
    if (down) b.M(target).statsLoweredThisTurn = true;
  }
  // rnbmod S240: in a damaging spread move the target's White Herb fires at once (its own per-target move end)
  if (success && b.hasActiveMove && b.activeMove.spreadHit && eff.k == EK_MOVE && b.activeMove.category != STATUS && target != b.activePokemon) whiteHerbCheck(b, target);
  return success ? Relay::t() : Relay::nul();
}
// ---------------------------------------------------------------- damage / heal
static bool effIsMove(EffRef e) { return e.k == EK_MOVE; }
static int spreadDamage1_(Battle& b, Relay dmg, int target, int source, EffRef eff, bool instafaint, Relay* out);
int spreadDamage1(Battle& b, Relay dmg, int target, int source, EffRef eff, bool instafaint, Relay* out) {   // + rnbmod's spreadDamage hook (S105): __rnbHpAfterHit
  const int r = spreadDamage1_(b, dmg, target, source, eff, instafaint, out);
  if (eff.k == EK_MOVE && out->k == Relay::NUM && target >= 0 && target != source) b.M(target).rnbHpAfterHit = (int16_t)b.M(target).hp;
  if (target >= 0 && b.M(target).rnbStoleBlock) { Mon& m = b.M(target); m.rnbStoleBlock = false; if (m.hp > 0 && DEX.items[m.item].isBerry && itemHasCb(m.item, "onUpdate")) singleEvent(b, E_Update, {EK_ITEM, m.item}, &m.itemState, target, -1, EffRef(), Relay::undef()); }   // S243
  return r; }
static int spreadDamage1_(Battle& b, Relay dmg, int target, int source, EffRef eff, bool instafaint, Relay* out) {
  (void)instafaint;
  if (!(dmg.truthy() || (dmg.k == Relay::NUM && dmg.n == 0))) { *out = dmg; return 0; }
  if (target < 0 || !b.M(target).hp) { *out = Relay::num(0); return 0; }
  if (!b.M(target).isActive) { *out = Relay::f(); return 0; }
  if (eff.k == EK_COND && (eff.id == C_SANDSTORM || eff.id == C_HAIL) && !runStatusImmunity(b, target, DEX.condIds[eff.id - 1].c_str(), false)) { *out = Relay::num(0); return 0; }
  double td = dmg.k == Relay::NUM ? dmg.n : 1;   // `true` damage only reaches here via move effects that pass `true` (never with a number)
  if (dmg.k == Relay::TRUE_) { *out = dmg; return 0; }
  if (td != 0) td = std::max(1.0, std::floor(td));
  Relay r = runEvent(b, E_Damage, target, source, eff, Relay::num(td), true);
  if (!(r.truthy() || (r.k == Relay::NUM && r.n == 0))) { *out = r; return 0; }
  td = r.k == Relay::NUM ? r.n : td;
  if (td != 0) td = std::max(1.0, std::floor(td));
  int d = monDamage(b, target, td, source, eff);
  if (d != 0) b.M(target).hurtThisTurn = b.M(target).hp;
  if (source >= 0 && effIsMove(eff)) b.M(source).lastDamage = d;
  if (b.trace) { char buf[96]; snprintf(buf, sizeof buf, "-damage %s %d/%d [%s]", monName(b, target).c_str(), b.M(target).hp, b.M(target).maxhp, effKey(eff).c_str()); b.trace1(buf); }
  if (hkFull(b)) {   // battle.spreadDamage's -damage line: [from] the trap's move + [partiallytrapped], [from] confusion; a move or no effect: none;
                     // an effect from another mon (or an ability): [from] X|[of] source
    if (eff.k == EK_COND && eff.id == C_PARTIALLYTRAPPED) { const EffState* tv = getVol(b, target, C_PARTIALLYTRAPPED); lxHP(b, LX_DAMAGE, target, tv ? tv->sourceEffect : EffRef(), -1, LF_TRAPPED); }
    else if (eff.k == EK_PSEUDO && eff.id == PS_CONFUSED) lxHP(b, LX_DAMAGE, target, EffRef(), -1, LF_CONFUSION);
    else if (eff.k == EK_MOVE || eff.none()) lxHP(b, LX_DAMAGE, target, EffRef(), -1, 0);
    else lxHP(b, LX_DAMAGE, target, eff, source >= 0 && (source != target || eff.k == EK_ABILITY) ? source : -1, 0);
  }
  if (d && effIsMove(eff) && source >= 0) {
    const MoveData& md = DEX.moves[eff.id];
    bool drainMove = md.drainN && !(b.hasActiveMove && b.activeMove.isBideRelease && b.activeMove.id == eff.id);
    if (drainMove) { double amount = std::round((double)d * md.drainN / md.drainD); battleHeal(b, amount, source, target, {EK_PSEUDO, PS_DRAIN}, true, true, true, true); }
  }
  *out = Relay::num(d);
  return d;
}
static void ignDisg(Battle& b);
Relay battleDamage(Battle& b, double dmg, int target, int source, EffRef eff, bool instafaint, bool tgtGiven, bool srcGiven, bool effGiven) {
  if (b.eventDepth > 0) { if (!tgtGiven || target < 0) target = b.frames[b.eventDepth - 1].target; if (!srcGiven || source < 0) source = b.frames[b.eventDepth - 1].source; }
  if (!effGiven || eff.none()) eff = b.effect;
  if (b.ended) return Relay::f();   // rnbmod S124
  Relay out; spreadDamage1(b, Relay::num(dmg), target, source, eff, instafaint, &out);
  if (out.truthy() && target >= 0 && ((eff.k == EK_ITEM && eff.id == I_LIFEORB) || (eff.k == EK_PSEUDO && eff.id == PS_RECOIL))) b.M(target).rnbSelfHurtAct = b.rnbActSeq;   // S95
  if (out.truthy()) { bool ig = (eff.k == EK_ITEM && (eff.id == I_LIFEORB || eff.id == I_BLACKSLUDGE || eff.id == I_STICKYBARB)) || (eff.k == EK_PSEUDO && eff.id == PS_RECOIL);
    if (eff.k == EK_COND) for (MoveId x : {M_HIGHJUMPKICK, M_JUMPKICK, M_CLANGOROUSSOUL, M_MINDBLOWN, M_STEELBEAM}) ig |= eff.id == (VMOVE | x);
    if (ig) ignDisg(b); }
  if (instafaint && target >= 0 && out.truthy() && b.M(target).hp <= 0) faintMessages(b, true);   // Steel Beam's recoil: that faint first
  // rnbmod R4 S192: a battler's HP berry is checked right after each of its own end-of-turn damage ticks
  if (out.truthy() && b.rnbDeferFaint && target >= 0 && b.M(target).hp > 0) {
    bool tick = (eff.k == EK_STATUS && (eff.id == C_PSN || eff.id == C_TOX || eff.id == C_BRN)) || (eff.k == EK_COND && (eff.id == C_PARTIALLYTRAPPED || eff.id == C_HELLROOMMAGMASTORM || eff.id == (Vid)(VMOVE | M_CURSE) || eff.id == (Vid)(VMOVE | M_LEECHSEED) || eff.id == (Vid)(VMOVE | M_NIGHTMARE)));
    if (tick && !b.M(target).rnbHoldEOT) { Mon& m = b.M(target); if (m.item && DEX.items[m.item].isBerry && handlersOf({EK_ITEM, m.item})) {
        bool hasUpd = false; for (auto& h : *handlersOf({EK_ITEM, m.item})) hasUpd |= h.ev == E_Update && h.pre == PRE_ON;
        if (hasUpd) singleEvent(b, E_Update, {EK_ITEM, m.item}, &m.itemState, target, -1, EffRef(), Relay::undef()); } }
  }
  return out;
}
static Relay battleHeal1(Battle& b, double dmg, int target, int source, EffRef eff, bool tgtGiven, bool srcGiven, bool effGiven, bool drainStr) {
  if (b.eventDepth > 0) { if (!tgtGiven || target < 0) target = b.frames[b.eventDepth - 1].target; if (!srcGiven || source < 0) source = b.frames[b.eventDepth - 1].source; }
  if (!effGiven || eff.none()) eff = b.effect;
  if (target >= 0 && b.M(target).forms && disguiseHeal(b, target, eff)) return Relay::num(0);
  // rnbmod heal wrapper (instance): drain = max(1, floor(lastDealt * n / d))
  if (drainStr && b.hasActiveMove && DEX.moves[b.activeMove.id].drainN && !b.activeMove.isBideRelease && b.rnbHasLastDealt && b.rnbLastDealt > 0) {
    const MoveData& md = DEX.moves[b.activeMove.id]; dmg = std::max(1.0, std::floor((double)b.rnbLastDealt * md.drainN / md.drainD));
  }
  if (eff.k == EK_MOVE && target >= 0 && b.M(target).baseMaxhp) {   // rnbmod heal wrapper (RNB_HEAL_SHOWDOWN off)
    const MoveData& md = DEX.moves[eff.id]; double mx = b.M(target).baseMaxhp;
    if (effGiven && md.hasHeal) dmg = std::max(1.0, std::floor(mx * md.healN / md.healD));   // ROM Cmd_tryhealhalfhealth (move heal data)
    else if (eff.id == M_SYNTHESIS || eff.id == M_MOONLIGHT || eff.id == M_MORNINGSUN) { const CondId w = effWeather(b, target); dmg = std::max(1.0, std::floor(!w ? mx / 2 : sunnyW(w) ? 20 * mx / 30 : mx / 4)); }   // Cmd_recoverbasedonsunlight
    else if (eff.id == M_SHOREUP) dmg = std::max(1.0, std::floor(b.weather == C_SANDSTORM ? 20 * mx / 30 : mx / 2));
    else if ((eff.id == M_HEALPULSE || eff.id == M_FLORALHEALING || eff.id == M_PURIFY) && std::fabs(dmg - mx / 2) <= 1) dmg = std::max(1.0, std::floor(mx / 2));
  }
  if (b.ended) return Relay::f();   // rnbmod S124 (prototype wrapper)
  if (dmg && dmg <= 1) dmg = 1;
  dmg = Battle::trunc(dmg);
  Relay r = runEvent(b, E_TryHeal, target, source, eff, Relay::num(dmg));
  if (!r.truthy()) return r;
  dmg = r.k == Relay::NUM ? r.n : dmg;
  if (target < 0 || !b.M(target).hp) return Relay::f();
  if (!b.M(target).isActive) return Relay::f();
  if (b.M(target).hp >= b.M(target).maxhp) return Relay::f();
  int fin;
  if (b.hooks && b.hooks->evOn) {   // prove.js P.heal wrapper: fixed heals (CH items) are traced, any other heal stops the bounds argument
    RunHooks* h = b.hooks; Mon& t = b.M(target);
    if (eff.k == EK_ITEM && h->frd.healCH[eff.id] && t.hp) { int h0 = t.hp, td = (int)Battle::trunc(dmg); fin = monHeal(b, target, dmg);
      h->put(O_HEAL); h->put(hkIdx(h, target)); h->put(-td); h->put(h0); if (t.hp - h0 != td && t.hp != t.maxhp) hkStop(b, SW_HEAL); }
    else { hkStop(b, SW_HEAL); fin = monHeal(b, target, dmg); }
  } else fin = monHeal(b, target, dmg);
  if (b.trace) { char buf[96]; snprintf(buf, sizeof buf, "-heal %s %d/%d [%s]", monName(b, target).c_str(), b.M(target).hp, b.M(target).maxhp, effKey(eff).c_str()); b.trace1(buf); }
  if (hkFull(b)) {   // battle.heal's -heal line: Rest (and Leech Seed) [silent]; drain [from] drain|[of] source; no effect: none; a move: plain;
                     // from another mon: [from] X|[of] source
    if ((eff.k == EK_MOVE && eff.id == M_REST) || (eff.k == EK_COND && eff.id == (Vid)(VMOVE | M_LEECHSEED))) lxHP(b, LX_HEAL, target, EffRef(), -1, LF_SILENT);
    else if (eff.k == EK_PSEUDO && eff.id == PS_DRAIN) lxHP(b, LX_HEAL, target, EffRef(), source, LF_DRAIN);
    else if (eff.k == EK_MOVE) lxHP(b, LX_HEAL, target, EffRef(), -1, 0);
    else if (eff.k == EK_COND && eff.id == (Vid)(VMOVE | M_WISH)) lxHP(b, LX_HEAL, target, effMove(M_WISH), -1, 0);   // (its onEnd's own line)
    else if (!eff.none()) lxHP(b, LX_HEAL, target, eff, source >= 0 && source != target ? source : -1, 0);
  }
  runEvent(b, E_Heal, target, source, eff, Relay::num(fin));
  return fin < 0 ? Relay::f() : Relay::num(fin);
}
static void ignDisg(Battle& b) { b.rnbIgnDisg = true; if (b.rnbDeferFaint) b.rnbIgnDisgEOT = b.turn; }   // rnbmod S82: HITMARKER_IGNORE_DISGUISE
Relay battleHeal(Battle& b, double dmg, int target, int source, EffRef eff, bool tgtGiven, bool srcGiven, bool effGiven, bool drainStr) {
  const Relay r = battleHeal1(b, dmg, target, source, eff, tgtGiven, srcGiven, effGiven, drainStr);
  const EffRef e = !effGiven || eff.none() ? b.effect : eff; const bool drain = e.k == EK_PSEUDO && e.id == PS_DRAIN;
  if (!b.ended && ((r.truthy() && (drain || (e.k == EK_ITEM && (e.id == I_LEFTOVERS || e.id == I_BLACKSLUDGE || e.id == I_SHELLBELL)))) || (drain && target >= 0 && b.M(target).hp))) ignDisg(b);
  return r; }
bool checkMoveMakesContact(Battle& b, uint64_t flags, int attacker, int defender) {
  (void)defender;
  if ((flags & F_CONTACT) && hasItem(b, attacker, I_PROTECTIVEPADS)) return false;
  return (flags & F_CONTACT) != 0;
}
// ---------------------------------------------------------------- positions / requests
int getLocOf(const Battle& b, int user, int target) { int pos = b.M(target).position + 1; return (user / 6) == (target / 6) ? -pos : pos; }
int getAtLoc(const Battle& b, int user, int loc) { int s = loc < 0 ? user / 6 : 1 - user / 6; int a = std::abs(loc); if (a < 1 || a > b.nAct) return -1; return b.activeRef(s, a - 1); }
bool isAdjacent(const Battle& b, int a, int c) { (void)b; (void)a; (void)c; return true; }
int canSwitch(const Battle& b, int s) {
  const Side& sd = b.side[s]; if (!sd.pokemonLeft) return 0;
  if (!b.dbl() || !sd.split) return benchOf(b, s, -1);
  // two trainers (sim2.js refillHooks): only the slots that must refill and whose own trainer still has a benched mon; with none flagged, every slot's bench
  int n = 0; bool flagged = false; for (int p = 0; p < b.nAct; p++) { const int r = b.activeRef(s, p); if (r >= 0 && (b.M(r).switchFlag || b.M(r).fainted)) { flagged = true; n += benchOf(b, s, p); } }
  return flagged ? n : benchOf(b, s, -1);
}
int benchOf(const Battle& b, int s, int slot) {
  const Side& sd = b.side[s]; int n = 0;
  for (int i = b.nAct; i < sd.n; i++) { const Mon& m = sd.team[sd.pokemon[i]]; if (!m.fainted && (slot < 0 || m.slotOwn == slot)) n++; }
  return n;
}
MoveId getLockedMove(Battle& b, int r) {
  Relay l = runEvent(b, E_LockMove, r, -1, EffRef(), Relay::undef(), false, true);
  if (l.k == Relay::OBJ) return (MoveId)(int)l.n;
  return M_NONE;
}
void getMoveRequestData(Battle& b, int r, bool* trapped, std::vector<int>* slots, MoveId* lockedOut) {
  Mon& m = b.M(r);
  MoveId locked = getLockedMove(b, r);
  bool hardLocked = locked != M_NONE;
  if (locked) m.trapped = 1;
  slots->clear();   // request.moves as move-slot indices (a locked move: just it); empty = Struggle
  if (locked) { int k = -1; for (int i = 0; i < m.nmoves; i++) if (m.moves[i].id == locked) { k = i; break; } slots->push_back(k); }
  else { bool any = false; for (int i = 0; i < m.nmoves; i++) { bool dis = m.moves[i].disabled || m.moves[i].pp <= 0; if (!dis) any = true; slots->push_back(i); }
    if (!any) for (int i = 0; i < m.nmoves; i++) if (m.moves[i].disabled == 2 && m.moves[i].pp > 0) { b.errors++; b.unsupported = "every move sealed by Imprison"; }   // (Showdown hides it from the request)
    if (!any) slots->clear(); }
  if (lockedOut) *lockedOut = locked;
  bool canSw = canSwitch(b, r / 6) > 0;
  bool tr = false;
  bool last = true; for (int p = m.position + 1; p < b.nAct; p++) { const int q = b.activeRef(r / 6, p); if (q >= 0 && !b.M(q).fainted) last = false; }   // isLastActive
  if (!hardLocked && !last) { m.maybeDisabled = false; m.maybeLocked = false; m.maybeTrapped = 0; if (canSw && m.trapped) tr = true; }
  else if (hardLocked) { m.maybeDisabled = false; m.maybeLocked = false; m.maybeTrapped = 0; if (m.trapped) tr = true; }
  else { m.maybeLocked = m.maybeLocked || m.maybeDisabled; if (canSw && m.trapped == 1) tr = true; }
  *trapped = tr;
}
std::string monName(const Battle& b, int r) { if (r < 0) return "-"; const Mon& m = b.M(r); return std::string(r / 6 == 0 ? "p1:" : "p2:") + DEX.species[m.species].name; }
}  // namespace rnb
