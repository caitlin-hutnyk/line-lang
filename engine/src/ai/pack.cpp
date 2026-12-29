// Readers of the packed layouts (pack.h).
#include "pack.h"
#include <cmath>

namespace ai {
static char genderOf(double c) { return c == 77 ? 'M' : c == 70 ? 'F' : c == 78 ? 'N' : 0; }
const char* monFromPack(const double* a, CMon& p) {
  p = CMon{};
  p.name = (int)a[0]; if (p.name <= 0 || p.name >= (int)dex().sp.size()) return "species";
  const SpeciesD& d = dex().sp[p.name];
  // species = extend(true, {}, dex species, view.species): arrays merge by index, plain fields override when defined
  int nI = (int)a[33];
  if (nI < 0) { p.ntypes = d.ntypes; for (int i = 0; i < d.ntypes; i++) p.types[i] = d.types[i]; }
  else { int n = nI > d.ntypes ? nI : d.ntypes; if (n > 2) return "types";
    for (int i = 0; i < n; i++) p.types[i] = i < nI ? (int)a[34 + i] : d.types[i]; p.ntypes = n; }
  for (int s = 0; s < 6; s++) p.bs[s] = a[37 + s] >= 0 ? (int)a[37 + s] : d.bs[s];
  p.weightkg = std::isnan(a[43]) ? d.w : a[43];
  p.sAb0 = a[44] >= 0 ? (int)a[44] : (d.ab.empty() ? 0 : d.ab[0]);
  p.sGender = a[45] >= 0 ? genderOf(a[45]) : d.gender;
  p.sBase = a[46] > 0 ? (int)a[46] : d.base;
  // new Pokemon(gen, this.name, {level, ability, abilityOn, ..., overrides: species})
  p.level = a[1] ? (int)a[1] : 100;
  char g = genderOf(a[2]); p.gender = g ? g : p.sGender ? p.sGender : 'M';
  p.ability = a[3] ? (int)a[3] : p.sAb0; if (p.ability < 0) p.ability = 0;
  p.abilityOn = a[4] != 0; p.isDynamaxed = a[5] != 0; p.isSaltCure = a[6] != 0; p.alliesFainted = (int)a[7]; p.teraType = (int)a[8];
  p.item = (int)a[9]; p.nature = a[10] ? (int)a[10] : naByName("Serious");
  for (int s = 0; s < 6; s++) { p.ivs[s] = (int)a[11 + s]; p.evs[s] = (int)a[17 + s]; }
  for (int k = 0; k < 7; k++) p.boosts[B_ATK + k] = (int)a[23 + k];
  if (p.weightkg == 0 && !p.isDynamaxed && p.sBase > 0) p.weightkg = dex().sp[p.sBase].w;
  finishMon(p, (int)a[30]);
  p.status = (int)a[31]; p.toxicCounter = (int)a[32];
  if (a[47]) { p.typesWrapped = true; p.nwTypes = (int)a[48]; p.wTypes[0] = (int)a[49]; p.wTypes[1] = (int)a[50];
    p.ntypes = p.nwTypes; p.types[0] = p.wTypes[0]; p.types[1] = p.wTypes[1]; }
  return nullptr;
}
const char* makeMove(int id, const MoveOpts& o, CMove& m) {
  m = CMove{}; if (id <= 0 || id >= (int)dex().mv.size()) return "move";
  const MoveD& d = dex().mv[id]; if (d.unknownFields) return "move data";
  m.id = id; m.name = o.ovName < 0 ? 0 : o.ovName ? o.ovName : id;
  const int multihit0 = o.ovMultihit >= 0 ? o.ovMultihit : d.multihit0, multihit1 = o.ovMultihit >= 0 ? o.ovMultihit : d.multihit1;
  m.hits = 1;
  if (multihit0) { if (multihit0 == multihit1) m.hits = multihit0; else if (o.hits > 0) m.hits = o.hits; else m.hits = o.ability == AB("Skill Link") ? multihit1 : multihit0 + 1; }
  m.timesUsedWithMetronome = o.metronome;
  m.bp = o.ovBP ? o.ovBPv : d.bp;
  m.type = d.id == "struggle" ? TY("???") : (o.ovType ? o.ovType : d.type);
  m.cat = o.ovCat ? o.ovCat : (d.cat ? d.cat : CAT_STATUS);
  const int sb = m.cat == CAT_SPEC ? d.selfBoostSpa : d.selfBoostAtk; if (sb < 0) m.dropsStats = -sb;
  m.timesUsed = (m.dropsStats && o.timesUsed > 0) ? o.timesUsed : 1;
  m.secondaries = d.hasSecondaries; m.target = o.ovTarget >= 0 ? o.ovTarget : d.target;
  m.recoil = d.hasRecoil; m.hasCrashDamage = d.hasCrashDamage; m.mindBlownRecoil = d.mindBlownRecoil; m.struggleRecoil = d.struggleRecoil;
  m.isCrit = o.isCrit || d.willCrit; m.drain = d.hasDrain; m.flags = d.flags; m.priority = d.priority; m.ignoreDefensive = d.ignoreDefensive;
  m.ovOffStat = !d.overrideOffStat.empty(); m.ovDefStatDef = d.overrideDefStat == "def"; m.ovOffPokemon = !d.overrideOffPokemon.empty();
  m.breaksProtect = d.breaksProtect; m.isZ = d.isZ; m.isMax = d.isMax;
  if (!m.bp && (d.id == "return" || d.id == "frustration" || d.id == "pikapapow" || d.id == "veeveevolley")) m.bp = 102;
  m.rnbAIView = o.rnbAIView; m.rnbAIFails = o.rnbAIFails; m.rnbHalveDef = o.rnbHalveDef; m.rnbNG = o.rnbNG; m.rnbEffType = o.rnbEffType; m.rnbAnalyticLast = o.rnbAnalyticLast;
  return nullptr;
}
const char* moveFromPack(const double* a, CMove& m) {
  if (a[4] || a[5]) return "Z / Max";
  MoveOpts o; o.ability = (int)a[1]; o.item = (int)a[2]; o.isCrit = a[6] != 0; o.hits = (int)a[7]; o.timesUsed = (int)a[8]; o.metronome = a[9];
  o.ovBP = a[10] != 0; o.ovBPv = a[11]; o.ovType = (int)a[12]; o.ovCat = (int)a[13]; o.ovName = (int)a[14]; o.ovMultihit = (int)a[15]; o.ovTarget = (int)a[16];
  o.rnbAIView = a[17] != 0; o.rnbAIFails = a[18] != 0; o.rnbHalveDef = a[19] != 0; o.rnbEffType = (int)a[20]; o.rnbNG = a[21] != 0; o.rnbAnalyticLast = (int)a[22];
  return makeMove((int)a[0], o, m);
}
static void sideFrom(const double* a, CSide& s) {
  s.spikes = (int)a[0]; bool* B[] = {&s.steelsurge, &s.vinelash, &s.wildfire, &s.cannonade, &s.volcalith, &s.isSR, &s.isReflect, &s.isLightScreen, &s.isProtected, &s.isSeeded, &s.isForesight,
    &s.isTailwind, &s.isHelpingHand, &s.isFlowerGift, &s.isFriendGuard, &s.isAuroraVeil, &s.isBattery, &s.isPowerSpot, &s.isUnnerve, &s.isSteelySpirit};
  for (int i = 0; i < 20; i++) *B[i] = a[1 + i] != 0; s.isSwitching = (int)a[21];
}
const char* fieldFromPack(const double* a, CField& f) {
  f = CField{}; f.doubles = a[0] != 0; f.weather = (int)a[1]; f.terrain = (int)a[2];
  bool* B[] = {&f.isMagicRoom, &f.isWonderRoom, &f.isGravity, &f.isAuraBreak, &f.isFairyAura, &f.isDarkAura, &f.isBeadsOfRuin, &f.isSwordOfRuin, &f.isTabletsOfRuin, &f.isVesselOfRuin};
  for (int i = 0; i < 10; i++) *B[i] = a[3 + i] != 0;
  sideFrom(a + 13, f.att); sideFrom(a + 35, f.def);
  return nullptr;
}
const char* viewFromPack(const double* a, AMon& p, int hpSrc) {
  p = AMon{}; CMon& c = p.c;
  c.name = (int)a[0]; if (c.name <= 0 || c.name >= (int)dex().sp.size()) return "species";
  c.level = (int)a[1]; c.gender = genderOf(a[2]); c.ability = (int)a[3]; c.abilityOn = a[4] != 0; c.isDynamaxed = a[5] != 0; c.isSaltCure = a[6] != 0; c.alliesFainted = (int)a[7];
  c.teraType = (int)a[8]; c.item = (int)a[9]; c.nature = (int)a[10];
  for (int s = 0; s < 6; s++) { c.ivs[s] = (int)a[11 + s]; c.evs[s] = (int)a[17 + s]; }
  for (int k = 0; k < 7; k++) c.boosts[B_ATK + k] = (int)a[23 + k];
  c.status = (int)a[31]; c.toxicCounter = (int)a[32];
  // this.species (the override for clone / withState)
  p.nsTypes = (int)a[33]; p.sTypes[0] = (int)a[34]; p.sTypes[1] = (int)a[35];
  for (int s = 0; s < 6; s++) p.sBs[s] = (int)a[37 + s];
  p.sWdef = !std::isnan(a[43]); p.sW = p.sWdef ? a[43] : 0; p.sAb0 = a[44] >= 0 ? (int)a[44] : -2; p.sGenderDef = a[45] >= 0; p.sGender = p.sGenderDef ? genderOf(a[45]) : 0; p.sBase = (int)a[46];
  p.wrapped = a[47] != 0; p.nwTypes = (int)a[48]; p.wTypes[0] = (int)a[49]; p.wTypes[1] = (int)a[50];
  c.ntypes = (int)a[51]; c.types[0] = (int)a[52]; c.types[1] = (int)a[53]; c.weightkg = a[54];
  // the instance's stats: the constructor's, from this.species.baseStats (checked against the view's own)
  for (int s = 0; s < 6; s++) c.bs[s] = p.sBs[s] >= 0 ? p.sBs[s] : dex().sp[c.name].bs[s];
  for (int s = 0; s < 6; s++) { c.rawStats[s] = c.stats[s] = calcStat(s, c.bs[s], c.ivs[s], c.evs[s], c.level, c.nature ? c.nature : naByName("Serious")); if (c.rawStats[s] != (int)a[64 + s]) return "view stats"; }
  c.hp_ = (int)a[30]; c.hpSrc = hpSrc;   // (the HP box: this view's HP is source hpSrc)
  p.nmoves = (int)a[70]; for (int i = 0; i < p.nmoves; i++) { AMove& m = p.moves[i]; m.calc = (int)a[71 + 2 * i]; m.cat = (int)a[72 + 2 * i]; m.name = dex().mv[m.calc].name; m.key = toID(m.name); }
  AMeta& t = p.meta; t.side = (int)a[80]; t.realBoosts = a[81] != 0; t.focusEnergy = a[82] != 0; t.laserFocus = a[83] != 0; t.itemOff = a[84] != 0; t.gender = genderOf(a[85]);
  t.retaliateBoost = (int)a[86]; t.movedFirst = (int)a[87]; t.slot = (int)a[88]; t.battler = (int)a[89] - 1; t.partnerRound = a[90] != 0; t.stockpile = (int)a[91];
  p.hasTy = a[96] != 0; p.nty = (int)a[97]; p.ty[0] = (int)a[98]; p.ty[1] = (int)a[99];
  return nullptr;
}
static void asideFrom(const double* a, ASide& s) { s.sr = a[0] != 0; s.spikes = (int)a[1]; s.toxicSpikes = (int)a[2]; s.stickyWeb = a[3] != 0; s.reflect = a[4] != 0; s.lightScreen = a[5] != 0;
  s.auroraVeil = a[6] != 0; s.tailwind = a[7] != 0; }
const char* afieldFromPack(const double* a, AField& f) {
  f = AField{}; f.doubles = a[0] != 0; f.weather = (int)a[1]; f.terrain = (int)a[2]; f.trickRoom = a[3] != 0; f.gravity = a[4] != 0; f.magicRoom = a[5] != 0; f.wonderRoom = a[6] != 0;
  f.afterExplosion = a[7] != 0; asideFrom(a + 8, f.player); asideFrom(a + 28, f.ai);
  f.spread = a[40] != 0; f.spreadAI = (int)a[41]; f.spreadPl = (int)a[42]; f.spreadAlive = a[43] != 0; for (int i = 0; i < 4; i++) f.alive[i] = a[44 + i] != 0; return nullptr;
}
// state layout (engine/js/aipack.js packState): [0..47] the field, 48 flags, then the move-name lists (calc move ids)
const char* stateFromPack(const double* a, SState& s) {
  s = SState{}; afieldFromPack(a, s.f);
  const int fl = (int)a[48];
  s.aiFirstTurn = fl & 1; s.aiAteBerry = fl & 2; s.aiLastMoveFailed = fl & 4; s.lmfDefined = fl & 8; s.playerAteBerry = fl & 16; s.playerRecharging = fl & 32;
  s.playerTruantLoafing = fl & 64; s.benchIsArray = fl & 128; s.aiAliveDef = fl & 256; s.playerAliveDef = fl & 512;
  s.aiLastMove = (int)a[49]; s.playerLastMove = (int)a[50]; s.aiAlive = (int)a[51]; s.playerAlive = (int)a[52]; s.aiProtectCount = (int)a[53];
  s.nRevealed = (int)a[54]; for (int i = 0; i < 8 && i < s.nRevealed; i++) s.revealed[i] = (int)a[55 + i];
  s.nAiUsed = (int)a[63]; for (int i = 0; i < 4 && i < s.nAiUsed; i++) s.aiUsed[i] = (int)a[64 + i];
  s.nPlayerPP = (int)a[68]; for (int i = 0; i < 4 && i < s.nPlayerPP; i++) s.playerPP[i] = (int)a[69 + i];
  s.aiVol = (Vols)a[73]; s.plVol = (Vols)a[74]; s.perishCount = (int)a[75]; s.playerLocked = (int)a[76]; s.playerEncored = (int)a[77]; s.playerDisabled = (int)a[78]; s.aiChoiceLocked = (int)a[79];
  s.aiStockpile = (int)a[80]; s.aiUsedItem = (int)a[81]; s.aiWish = a[82] != 0;
  if (s.nRevealed > 8 || s.nAiUsed > 4 || s.nPlayerPP > 4) return "state lists";
  return nullptr;
}
}  // namespace ai
