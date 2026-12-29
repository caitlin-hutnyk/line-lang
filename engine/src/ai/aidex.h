// The native AI's data (docs/design/fast_engine.md phase 3): the damage calc's dex and the AI's move tables, loaded once per process from
// engine/data/aidex.json (engine/gen/export_ai.js exports them from the JS modules the JS AI uses; nothing here is typed by hand).
// Names: the JS code compares names (move.named('Low Kick'), hasAbility('Levitate')); here every name is an index into its table, and code
// refers to a name through the NAME macros (looked up once per call site). Index 0 of every table is "none"; an unknown name is -1.
#pragma once
#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>
#include "../json.h"

namespace ai {
enum Stat : int { HP = 0, ATK, DEF, SPA, SPD, SPE };
enum Status : int { ST_NONE = 0, ST_BRN, ST_PAR, ST_PSN, ST_TOX, ST_SLP, ST_FRZ, ST_FNT };
enum Cat : int { CAT_NONE = 0, CAT_PHYS, CAT_SPEC, CAT_STATUS };
// move flags (calc dex and moveInfo share Showdown's flag names)
enum MFlag : uint64_t { F_CONTACT = 1ull << 0, F_PROTECT = 1ull << 1, F_MIRROR = 1ull << 2, F_PUNCH = 1ull << 3, F_BITE = 1ull << 4, F_SOUND = 1ull << 5,
  F_POWDER = 1ull << 6, F_BULLET = 1ull << 7, F_PULSE = 1ull << 8, F_SLICING = 1ull << 9, F_WIND = 1ull << 10, F_DEFROST = 1ull << 11, F_HEAL = 1ull << 12,
  F_GRAVITY = 1ull << 13, F_CHARGE = 1ull << 14, F_RECHARGE = 1ull << 15, F_BYPASSSUB = 1ull << 16, F_DANCE = 1ull << 17, F_OTHER = 1ull << 63 };
uint64_t flagBit(const std::string& f);

struct SpeciesD { std::string id, name; int types[2] = {0, 0}; int ntypes = 0; int bs[6] = {0}; double w = 0; std::vector<int> ab; char gender = 0; bool nfe = false; int base = 0; int preMega = 0, preMegaAb = 0; int friendship = 70; };
struct MoveD {   // the calc dex move (calc/dist data): what new calc.Move() reads
  std::string id, name; int type = 0; int cat = 0; int bp = 0; uint64_t flags = 0; int zbp = 0, maxbp = 0; int priority = 0;
  bool hasSecondaries = false, willCrit = false, hasRecoil = false, hasDrain = false, hasCrashDamage = false, mindBlownRecoil = false, struggleRecoil = false;
  bool breaksProtect = false, ignoreDefensive = false, isZ = false, isMax = false; int multihit0 = 0, multihit1 = 0;   // multihit: number -> both equal; range [a, b]
  int selfBoostAtk = 0, selfBoostSpa = 0;   // data.self.boosts (dropsStats)
  int target = 0;   // index in TARGETS
  std::string overrideOffStat, overrideDefStat, overrideOffPokemon, overrideDefPokemon;
  bool unknownFields = false;   // a data field the native calc does not read (refused at use)
};
struct ItemD { std::string id, name; bool berry = false; int ngP = 0, ngT = 0; bool hasNg = false; int mega = 0; int boostType = 0, resistType = 0, fling = 0;
  int giftP = 0, giftT = 0; bool hasGift = false; int seedStat = -1; bool isZ = false, isPlate = false, isDrive = false, isMemory = false; int holdType = 0, isGriseous = false;
  int gemType = 0; int seedTerrain = 0;
  int romFling = 0, oobP = 0, oobT = 0; };   // ai.js ROM_FLING / naturalGiftOOB
struct TypeD { std::string id, name; std::vector<double> eff; };
struct NatureD { std::string id, name; int plus = -1, minus = -1; };

struct Dex {
  std::vector<SpeciesD> sp; std::vector<MoveD> mv; std::vector<ItemD> it; std::vector<std::string> ab; std::vector<TypeD> ty; std::vector<NatureD> na;
  std::unordered_map<std::string, int> spName, spId, mvName, mvId, itName, abName, tyName, naName;
  json::Value info, romD, romAI;   // the AI's move tables, by move id (raw; the AI code indexes them later)
  int gemOf[32] = {0};   // type -> its gem item
  std::unordered_map<std::string, std::vector<uint8_t>> abSets, itSets;   // ai.js's constant sets of abilities / items, by table index
  std::unordered_map<std::string, std::vector<std::string>> aiSets;       // all of them, as the names / ids ai.js holds
};
bool loadDex(const std::string& path, std::string* err);
const Dex& dex();
const std::vector<uint8_t>& abSetOf(const std::string& name); const std::vector<uint8_t>& itSetOf(const std::string& name);   // (an unknown set name aborts)
int spByName(const std::string& s); int mvByName(const std::string& s); int itByName(const std::string& s); int abByName(const std::string& s);
int tyByName(const std::string& s); int naByName(const std::string& s);
enum { WEATHER_NONE = 0, W_SUN, W_RAIN, W_SAND, W_HAIL, W_SNOW, W_HARSHSUN, W_HEAVYRAIN, W_STRONGWINDS };
enum { TERRAIN_NONE = 0, TR_ELECTRIC, TR_GRASSY, TR_MISTY, TR_PSYCHIC };
int weatherByName(const std::string& s); int terrainByName(const std::string& s);
extern const char* TARGETS[];
int targetByName(const std::string& s);
}  // namespace ai

// a name used by the code, looked up once per call site (the dex is loaded before any of them runs)
#define AB(s) ([]() { static const int id_ = ::ai::abByName(s); return id_; }())
#define IT(s) ([]() { static const int id_ = ::ai::itByName(s); return id_; }())
#define MV(s) ([]() { static const int id_ = ::ai::mvByName(s); return id_; }())
#define SP(s) ([]() { static const int id_ = ::ai::spByName(s); return id_; }())
#define ABSET(s, v) ([](int x_) { static const std::vector<uint8_t>& set_ = ::ai::abSetOf(s); return x_ > 0 && set_[x_]; }(v))
#define ITSET(s, v) ([](int x_) { static const std::vector<uint8_t>& set_ = ::ai::itSetOf(s); return x_ > 0 && set_[x_]; }(v))
#define TY(s) ([]() { static const int id_ = ::ai::tyByName(s); return id_; }())
