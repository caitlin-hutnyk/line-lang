// Moves (batch 2026-12-28): the handlers of moves.js callbacks as patched by rnbmod.js, a function per callback, and field.pseudoWeather's
// conditions. What the hit / turn code does by move id stays in moves.cpp / flow.cpp / mons.cpp; regInline names those callbacks here.
#include <algorithm>
#include <cmath>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Mon& T(Battle& b, HCtx& c) { return b.M(c.target); }
static Relay U() { return Relay::undef(); }
static Relay noopM(Battle& b, HCtx& c) { (void)b; (void)c; return U(); }
static constexpr Vid MV(MoveId m) { return (Vid)(VMOVE | m); }

// ---------------------------------------------------------------- field.pseudoWeather
static Relay gravityModifyAccuracy(Battle& b, HCtx& c) { if (c.relay.k != Relay::NUM) return U(); b.chainModify(6840, 4096); return U(); }
static Relay gravityDisableMove(Battle& b, HCtx& c) { Mon& p = T(b, c); for (int k = 0; k < p.nmoves; k++) if (DEX.moves[p.moves[k].id].flags & F_GRAVITY) p.moves[k].disabled = true; return U(); }
static Relay gravityBeforeMove(Battle& b, HCtx& c) { if (!b.hasActiveMove || !(b.activeMove.flags & F_GRAVITY)) return U(); b.logCant++; lxCant(b, c.target, LC_GRAVITY, b.activeMove.id); return Relay::f(); }

static Relay ionDelugeModifyType(Battle& b, HCtx& c) { (void)c; if (b.hasActiveMove && b.activeMove.type == T_NORMAL) b.activeMove.type = T_ELECTRIC; return U(); }
static Relay gravAppleBasePower(Battle& b, HCtx& c) { (void)c; if (hasPseudo(b, M_GRAVITY)) b.chainModifyF(1.5); return U(); }

void registerMoveHandlers() {
  auto V = [](Vid id, Ev e, HFn f) { reg(EK_COND, id, e, PRE_ON, f); };
  auto M = [](MoveId id, Ev e, HFn f) { reg(EK_MOVE, id, e, PRE_ON, f); }; (void)M;
  auto inl = [](EffKind k, uint16_t id, std::initializer_list<const char*> cbs) { for (auto* cb : cbs) regInline(k, id, cb); };
  // field conditions: mons.cpp addPseudoWeather / removePseudoWeather
  for (MoveId m : {M_TRICKROOM, M_GRAVITY, M_MAGICROOM, M_WONDERROOM}) inl(EK_COND, MV(m), {"durationCallback", "onFieldStart", "onFieldRestart", "onFieldEnd"});
  V(MV(M_WONDERROOM), E_ModifyMove, noopM);   // moves.cpp getDamage (Body Press); a handler all the same: it ties with Gravity's
  inl(EK_COND, MV(M_IONDELUGE), {"onFieldStart"}); V(MV(M_IONDELUGE), E_ModifyType, ionDelugeModifyType); M(M_GRAVAPPLE, E_BasePower, gravAppleBasePower);
  V(MV(M_GRAVITY), E_ModifyAccuracy, gravityModifyAccuracy); V(MV(M_GRAVITY), E_DisableMove, gravityDisableMove); V(MV(M_GRAVITY), E_BeforeMove, gravityBeforeMove); V(MV(M_GRAVITY), E_ModifyMove, gravityBeforeMove);
}
}  // namespace rnb
