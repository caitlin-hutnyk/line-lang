// Item handlers, part 2: one C++ function per Showdown callback, as patched by rnbmod.js (effects.cpp has the first part).
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include "core.h"
#include "hooks.h"

namespace rnb {

static Relay U() { return Relay::undef(); }

// ---------------------------------------------------------------- terrain seeds (item.boosts: mons.cpp useItem)
static bool seedOn(Battle& b, ItemId i) { return isTerrain(b, i == I_ELECTRICSEED ? M_ELECTRICTERRAIN : i == I_GRASSYSEED ? M_GRASSYTERRAIN : i == I_MISTYSEED ? M_MISTYTERRAIN : M_PSYCHICTERRAIN); }
static Relay seedStart(Battle& b, HCtx& c) { if (!ignoringItem(b, c.target) && seedOn(b, (ItemId)b.effect.id)) useItem(b, c.target); return U(); }
static Relay seedTerrainChange(Battle& b, HCtx& c) { if (seedOn(b, (ItemId)b.effect.id)) useItem(b, c.target); return U(); }

void registerItems2() {
  auto I = [](ItemId i, Ev e, HFn f) { reg(EK_ITEM, i, e, PRE_ON, f); };
  for (ItemId i : {I_ELECTRICSEED, I_GRASSYSEED, I_MISTYSEED, I_PSYCHICSEED}) { I(i, E_Start, seedStart); I(i, E_TerrainChange, seedTerrainChange); }
}
}  // namespace rnb
