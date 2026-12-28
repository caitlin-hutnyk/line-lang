// Ability handlers, part 2 (and the four terrains): one C++ function per Showdown callback, as patched by rnbmod.js. effects.cpp has the first part
// and the capability check; registerAbilities2 is called at the end of its registerHandlers.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Mon& T(Battle& b, HCtx& c) { return b.M(c.target); }
static Relay U() { return Relay::undef(); }

// ---------------------------------------------------------------- terrains
// The terrain is field.terrain / terrainState (mons.cpp setTerrain / clearTerrain; events.cpp findTerrainHandlers). Its other readers: Surge Surfer
// (mons.cpp getStatSpe), Grass Pelt, the seeds (eff_items.cpp).
static bool groundedHere(Battle& b, int r) { return isGrounded(b, r) > 0 && !semiInvulnerable(b, r); }
static Relay electricSetStatus(Battle& b, HCtx& c) { return (int)c.relay.n == C_SLP && groundedHere(b, c.target) ? Relay::f() : U(); }   // (-activate: log only)
static Relay electricTryAddVolatile(Battle& b, HCtx& c) { if (!groundedHere(b, c.target)) return U(); return (Vid)c.relay.n == (Vid)(VMOVE | M_YAWN) ? Relay::nul() : U(); }
static Relay mistySetStatus(Battle& b, HCtx& c) { return groundedHere(b, c.target) ? Relay::f() : U(); }
static Relay mistyTryAddVolatile(Battle& b, HCtx& c) { if (!groundedHere(b, c.target)) return U(); return (Vid)c.relay.n == (Vid)C_CONFUSION ? Relay::nul() : U(); }
template <int TY> static Relay terrainBasePower(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == TY && groundedHere(b, c.target)) b.chainModifyF(1.5); return U(); }   // R&B: 1.5x
static Relay grassyBasePower(Battle& b, HCtx& c) {
  if (!b.hasActiveMove) return U(); const ActiveMove& m = b.activeMove;
  if (m.type == T_GRASS && groundedHere(b, c.target)) { b.chainModifyF(1.5); return U(); }
  if ((m.id == M_EARTHQUAKE || m.id == M_BULLDOZE || m.id == M_MAGNITUDE) && groundedHere(b, c.source)) { b.chainModifyF(0.5); return U(); }
  if (m.type == T_GRASS && isGrounded(b, c.target) > 0) b.chainModify(5325, 4096);   // Showdown's own clause: a grounded semi-invulnerable user
  return U(); }
static Relay mistyBasePower(Battle& b, HCtx& c) { if (b.hasActiveMove && b.activeMove.type == T_DRAGON && groundedHere(b, c.source)) b.chainModifyF(0.5); return U(); }
static Relay grassyResidual(Battle& b, HCtx& c) { if (groundedHere(b, c.target)) battleHeal(b, T(b, c).baseMaxhp / 16.0, c.target, c.target, EffRef(), true, true, false, false); return U(); }
static Relay psychicTryHit(Battle& b, HCtx& c) {
  if (b.hasActiveMove && (b.activeMove.priority <= 0.1 || b.activeMove.target == TG_SELF)) return U();
  if (semiInvulnerable(b, c.target) || c.target / 6 == c.source / 6) return U();
  if (isGrounded(b, c.target) <= 0) return U();
  return Relay::nul(); }
static Relay surgeStart(Battle& b, HCtx& c) {
  const AbilityId a = (AbilityId)b.effect.id; const MoveId t = a == A_ELECTRICSURGE ? M_ELECTRICTERRAIN : a == A_GRASSYSURGE ? M_GRASSYTERRAIN : a == A_MISTYSURGE ? M_MISTYTERRAIN : M_PSYCHICTERRAIN;
  setTerrain(b, (Vid)(VMOVE | t), c.target, {EK_ABILITY, a}); return U(); }
static Relay grassPeltModifyDef(Battle& b, HCtx& c) { (void)c; if (isTerrain(b, M_GRASSYTERRAIN)) b.chainModifyF(1.5); return U(); }

bool inlineAbil2(EffRef e, const std::string& cb) {
  const std::string k = effKey(e) + "|" + cb;
  static const char* const L[] = {
    "mc:electricterrain|durationCallback", "mc:grassyterrain|durationCallback", "mc:mistyterrain|durationCallback", "mc:psychicterrain|durationCallback",   // mons.cpp setTerrain
    "mc:electricterrain|onFieldStart", "mc:grassyterrain|onFieldStart", "mc:mistyterrain|onFieldStart", "mc:psychicterrain|onFieldStart",               // (its log lines)
    "mc:electricterrain|onFieldEnd", "mc:grassyterrain|onFieldEnd", "mc:mistyterrain|onFieldEnd", "mc:psychicterrain|onFieldEnd",
    "a:surgesurfer|onModifySpe",   // rnbmod's getStat('spe'): mons.cpp getStatSpe
  };
  for (const char* s : L) if (k == s) return true;
  return false;
}
void registerAbilities2() {
  auto A = [](AbilityId a, Ev e, HFn f) { reg(EK_ABILITY, a, e, PRE_ON, f); };
  auto F = [](MoveId m, Ev e, HFn f) { reg(EK_COND, (uint16_t)(VMOVE | m), e, PRE_ON, f); };
  F(M_ELECTRICTERRAIN, E_SetStatus, electricSetStatus); F(M_ELECTRICTERRAIN, E_TryAddVolatile, electricTryAddVolatile); F(M_ELECTRICTERRAIN, E_BasePower, terrainBasePower<T_ELECTRIC>);
  F(M_GRASSYTERRAIN, E_BasePower, grassyBasePower); F(M_GRASSYTERRAIN, E_Residual, grassyResidual);
  F(M_MISTYTERRAIN, E_SetStatus, mistySetStatus); F(M_MISTYTERRAIN, E_TryAddVolatile, mistyTryAddVolatile); F(M_MISTYTERRAIN, E_BasePower, mistyBasePower);
  F(M_PSYCHICTERRAIN, E_TryHit, psychicTryHit); F(M_PSYCHICTERRAIN, E_BasePower, terrainBasePower<T_PSYCHIC>);
  for (AbilityId a : {A_ELECTRICSURGE, A_GRASSYSURGE, A_MISTYSURGE, A_PSYCHICSURGE}) A(a, E_Start, surgeStart);
  A(A_GRASSPELT, E_ModifyDef, grassPeltModifyDef);
}
}  // namespace rnb
