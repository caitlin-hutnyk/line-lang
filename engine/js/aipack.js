// Packs the JS AI's calc objects (calc/dist Pokemon / Move / Field) into the flat arrays the native AI reads (engine/src/ai/).
// Closed world: every property of every object is either packed or known to be inert; anything else (an unknown key, an unknown name, a
// value the native side does not model) makes the pack refuse (returns a reason string) and the caller keeps the JS path.
// Layouts: MON_*, MOVE_*, FIELD_* (keep in step with engine/src/ai/pack.h).
'use strict';
const path = require('path');
const AIDEX = path.join(__dirname, '..', 'data', 'aidex.json');
let J = null, IDX = null;
function idx() {
  if (IDX) return IDX; J = require(AIDEX);
  const m = (list, key = 'name', base = 1) => { const o = new Map(); list.forEach((x, i) => o.set(x[key], i + base)); return o; };
  IDX = {sp: m(J.species), spId: m(J.species, 'id'), mv: m(J.moves), mvId: m(J.moves, 'id'), it: m(J.items), ab: m(J.abilities), ty: m(J.types), na: m(J.natures)};
  return IDX;
}
const toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const WEATHER = ['', 'Sun', 'Rain', 'Sand', 'Hail', 'Snow', 'Harsh Sunshine', 'Heavy Rain', 'Strong Winds'], TERRAIN = ['', 'Electric', 'Grassy', 'Misty', 'Psychic'];
const STATUS = {'': 0, brn: 1, par: 2, psn: 3, tox: 4, slp: 5, frz: 6, fnt: 7};
const CATS = {Physical: 1, Special: 2, Status: 3};
const TARGETS = ['any', 'normal', 'self', 'adjacentAlly', 'adjacentAllyOrSelf', 'adjacentFoe', 'allAdjacent', 'allAdjacentFoes', 'allies', 'allySide', 'allyTeam', 'foeSide', 'all', 'randomNormal', 'scripted'];
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
class Refuse extends Error {}
const no = why => { throw new Refuse(why); };
const nameIx = (map, v, what) => { if (v === undefined || v === null || v === '') return 0; const i = map.get(v); if (i === undefined) no('unknown ' + what + ' ' + v); return i; };
const num = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) no(what + ' not a number'); return v; };
const bool = v => (v ? 1 : 0);
const GENDER = g => (g === 'M' ? 77 : g === 'F' ? 70 : g === 'N' ? 78 : g === undefined || g === '' ? 0 : no('gender ' + g));
const typeList = (map, ty, what) => { if (!Array.isArray(ty) || ty.length > 2) no(what + ' types'); return ty.map(t => nameIx(map, t, 'type')); };
// ---------------------------------------------------------------- calc Pokemon
const MON_N = 64;
const MON_KEYS = new Set(['species', 'gen', 'name', 'types', 'weightkg', 'level', 'gender', 'ability', 'abilityOn', 'isDynamaxed', 'isSaltCure', 'alliesFainted', 'teraType', 'item',
  'nature', 'ivs', 'evs', 'boosts', 'rawStats', 'stats', 'originalCurHP', 'status', 'toxicCounter', 'moves', 'meta', 'clone', '__ty', 'rnbRawItem']);
const SPECIES_KEYS = new Set(['kind', 'id', 'name', 'baseStats', 'types', 'weightkg', 'nfe', 'abilities', 'gender', 'otherFormes', 'baseSpecies', 'cosmeticFormes']);
const BOOST_KEYS = ['atk', 'def', 'spa', 'spd', 'spe', 'accuracy', 'evasion'];
const CLONE_SRC = [/^function \(\) \{ return set\(oc\.call\(this\)\); \}$/, /^function \(\) \{ const c = orig\.call\(this\); setTypes\(c, ty\); return c; \}$/, /^function \(\) \{ return setT\(base\.call\(this\), ty\); \}$/];
function packMon(p, out, o = 0) {
  const X = idx();
  for (const k of Object.keys(p)) if (!MON_KEYS.has(k)) no('pokemon key ' + k);
  const sp = X.spId.get(toID(p.name)); if (sp === undefined || J.species[sp - 1].name !== p.name) no('species name ' + p.name);
  out[o] = sp; out[o + 1] = num(p.level, 'level'); out[o + 2] = GENDER(p.gender); out[o + 3] = nameIx(X.ab, p.ability, 'ability'); out[o + 4] = bool(p.abilityOn);
  out[o + 5] = bool(p.isDynamaxed); out[o + 6] = bool(p.isSaltCure); out[o + 7] = p.alliesFainted === undefined ? -1 : num(p.alliesFainted, 'alliesFainted');
  out[o + 8] = p.teraType ? nameIx(X.ty, p.teraType, 'tera type') : 0; out[o + 9] = nameIx(X.it, p.item, 'item'); out[o + 10] = nameIx(X.na, p.nature, 'nature') || no('nature');
  STATS.forEach((s, i) => { out[o + 11 + i] = num(p.ivs[s], 'iv'); out[o + 17 + i] = num(p.evs[s], 'ev'); });
  for (const k of Object.keys(p.boosts)) if (k !== 'hp' && !BOOST_KEYS.includes(k)) no('boost key ' + k);
  if (p.boosts.hp) no('hp boost');
  BOOST_KEYS.forEach((k, i) => { out[o + 23 + i] = p.boosts[k] === undefined ? 0 : num(p.boosts[k], 'boost'); });
  out[o + 30] = num(p.originalCurHP, 'hp'); const st = STATUS[p.status || '']; if (st === undefined) no('status ' + p.status); out[o + 31] = st; out[o + 32] = num(p.toxicCounter || 0, 'toxic');
  const s = p.species; if (!s || typeof s !== 'object') no('species');
  for (const k of Object.keys(s)) if (!SPECIES_KEYS.has(k)) no('species key ' + k);
  const st2 = s.types === undefined ? null : typeList(X.ty, s.types, 'species'); out[o + 33] = st2 ? st2.length : -1; out[o + 34] = st2 && st2[0] || 0; out[o + 35] = st2 && st2[1] || 0;
  if (s.baseStats) STATS.forEach((k, i) => { out[o + 37 + i] = s.baseStats[k] === undefined ? -1 : num(s.baseStats[k], 'base stat'); }); else for (let i = 0; i < 6; i++) out[o + 37 + i] = -1;
  out[o + 43] = s.weightkg === undefined ? NaN : num(s.weightkg, 'weight');
  out[o + 44] = s.abilities && s.abilities[0] !== undefined ? nameIx(X.ab, s.abilities[0], 'species ability') : -2;
  out[o + 45] = s.gender === undefined ? -1 : GENDER(s.gender); out[o + 46] = s.baseSpecies ? nameIx(X.sp, s.baseSpecies, 'base species') : 0;
  out[o + 47] = 0;
  if (Object.prototype.hasOwnProperty.call(p, 'clone')) { if (typeof p.clone !== 'function' || !CLONE_SRC.some(r => r.test(p.clone.toString()))) no('clone override');
    const w = typeList(X.ty, p.types, 'wrapped'); out[o + 47] = 1; out[o + 48] = w.length; out[o + 49] = w[0] || 0; out[o + 50] = w[1] || 0; }
  const it = typeList(X.ty, p.types, 'instance'); out[o + 51] = it.length; out[o + 52] = it[0] || 0; out[o + 53] = it[1] || 0;
  out[o + 54] = num(p.weightkg, 'weightkg');
  if (p.rnbRawItem) no('rnbRawItem on a view');
  return out;
}
// ---------------------------------------------------------------- calc Move
const MOVE_N = 32;
const MOVE_KEYS = new Set(['originalName', 'hits', 'timesUsedWithMetronome', 'gen', 'name', 'ability', 'item', 'useZ', 'useMax', 'overrides', 'species', 'bp', 'type', 'category',
  'dropsStats', 'timesUsed', 'secondaries', 'target', 'recoil', 'hasCrashDamage', 'mindBlownRecoil', 'struggleRecoil', 'isCrit', 'drain', 'flags', 'priority', 'ignoreDefensive',
  'overrideOffensiveStat', 'overrideDefensiveStat', 'overrideOffensivePokemon', 'overrideDefensivePokemon', 'breaksProtect', 'isZ', 'isMax']);
const OV_KEYS = new Set(['basePower', 'type', 'category', 'name', 'multihit', 'target', 'rnbAIView', 'rnbAIFails', 'rnbHalveDef', 'rnbEffType', 'rnbNeutralizingGas', 'rnbAnalyticLast']);
function packMove(m, out, o = 0) {
  const X = idx();
  for (const k of Object.keys(m)) if (!MOVE_KEYS.has(k)) no('move key ' + k);
  const mid = X.mvId.get(toID(m.originalName)); if (mid === undefined) no('calc move ' + m.originalName);
  out[o] = mid; out[o + 1] = nameIx(X.ab, m.ability, 'move ability'); out[o + 2] = nameIx(X.it, m.item, 'move item'); out[o + 3] = m.species ? nameIx(X.sp, m.species, 'move species') : 0;
  out[o + 4] = bool(m.useZ); out[o + 5] = bool(m.useMax); out[o + 6] = bool(m.isCrit); out[o + 7] = m.hits === undefined ? -1 : num(m.hits, 'hits');
  out[o + 8] = m.timesUsed === undefined ? -1 : num(m.timesUsed, 'timesUsed'); out[o + 9] = m.timesUsedWithMetronome === undefined ? -1 : num(m.timesUsedWithMetronome, 'metronome');
  const ov = m.overrides || {}; for (const k of Object.keys(ov)) if (!OV_KEYS.has(k)) no('override ' + k);
  out[o + 10] = ov.basePower === undefined ? 0 : 1; out[o + 11] = ov.basePower === undefined ? 0 : num(ov.basePower, 'override bp');
  out[o + 12] = ov.type === undefined ? 0 : nameIx(X.ty, ov.type, 'override type') || no('override type');
  out[o + 13] = ov.category === undefined ? 0 : CATS[ov.category] || no('override category ' + ov.category);
  out[o + 14] = ov.name === undefined ? 0 : nameIx(X.mv, ov.name, 'override name') || no('override name');
  out[o + 15] = ov.multihit === undefined ? -1 : (typeof ov.multihit === 'number' ? ov.multihit : no('override multihit range'));
  out[o + 16] = ov.target === undefined ? -1 : (TARGETS.indexOf(ov.target) >= 0 ? TARGETS.indexOf(ov.target) : no('override target ' + ov.target));
  out[o + 17] = bool(ov.rnbAIView); out[o + 18] = bool(ov.rnbAIFails); out[o + 19] = bool(ov.rnbHalveDef);
  out[o + 20] = ov.rnbEffType ? nameIx(X.ty, ov.rnbEffType, 'effType') : 0; out[o + 21] = bool(ov.rnbNeutralizingGas);
  out[o + 22] = ov.rnbAnalyticLast === undefined || ov.rnbAnalyticLast === null ? -1 : bool(ov.rnbAnalyticLast);
  return out;
}
// ---------------------------------------------------------------- calc Field
const FIELD_N = 64;
const SIDE_F = ['spikes', 'steelsurge', 'vinelash', 'wildfire', 'cannonade', 'volcalith', 'isSR', 'isReflect', 'isLightScreen', 'isProtected', 'isSeeded', 'isForesight', 'isTailwind',
  'isHelpingHand', 'isFlowerGift', 'isFriendGuard', 'isAuroraVeil', 'isBattery', 'isPowerSpot', 'isUnnerve', 'isSteelySpirit'];
const SIDE_KEYS = new Set([...SIDE_F, 'isSwitching']);
const FIELD_KEYS = new Set(['gameType', 'terrain', 'weather', 'isMagicRoom', 'isWonderRoom', 'isGravity', 'isAuraBreak', 'isFairyAura', 'isDarkAura', 'isBeadsOfRuin', 'isSwordOfRuin',
  'isTabletsOfRuin', 'isVesselOfRuin', 'attackerSide', 'defenderSide']);
function packSide(s, out, o) {
  for (const k of Object.keys(s)) if (!SIDE_KEYS.has(k)) no('side key ' + k);
  SIDE_F.forEach((k, i) => { out[o + i] = k === 'spikes' ? num(s.spikes || 0, 'spikes') : bool(s[k]); });
  out[o + 21] = s.isSwitching === undefined ? 0 : s.isSwitching === 'out' ? 1 : s.isSwitching === 'in' ? 2 : no('isSwitching ' + s.isSwitching);
}
function packField(f, out, o = 0) {
  for (const k of Object.keys(f)) if (!FIELD_KEYS.has(k)) no('field key ' + k);
  out[o] = f.gameType === 'Singles' ? 0 : f.gameType === 'Doubles' ? 1 : no('gameType ' + f.gameType);
  const w = WEATHER.indexOf(f.weather || ''), t = TERRAIN.indexOf(f.terrain || ''); if (w < 0) no('weather ' + f.weather); if (t < 0) no('terrain ' + f.terrain);
  out[o + 1] = w; out[o + 2] = t;
  ['isMagicRoom', 'isWonderRoom', 'isGravity', 'isAuraBreak', 'isFairyAura', 'isDarkAura', 'isBeadsOfRuin', 'isSwordOfRuin', 'isTabletsOfRuin', 'isVesselOfRuin'].forEach((k, i) => { out[o + 3 + i] = bool(f[k]); });
  packSide(f.attackerSide, out, o + 13); packSide(f.defenderSide, out, o + 35);
  return out;
}
// ---------------------------------------------------------------- an AI view (calc Pokemon + meta + its moves), as ai.js holds it
const VIEW_N = 112;
const META_KEYS = new Set(['side', 'realBoosts', 'focusEnergy', 'laserFocus', 'itemOff', 'gender', 'retaliateBoost', 'movedFirst', 'slot', 'battler', 'handle', 'partnerRound', 'stockpile']);
const MOVE_VIEW_KEYS = MOVE_KEYS;
function packView(p, out, o = 0) {
  packMon(p, out, o);
  STATS.forEach((s, i) => { out[o + 64 + i] = num(p.rawStats[s], 'raw stat'); if (p.stats[s] !== p.rawStats[s]) no('stats differ from rawStats'); });
  const X = idx(), ms = p.moves || []; if (!Array.isArray(ms) || ms.length > 4) no('moves');
  out[o + 70] = ms.length;
  ms.forEach((m, i) => { for (const k of Object.keys(m)) if (!MOVE_VIEW_KEYS.has(k)) no('view move key ' + k); if (m.overrides) no('view move overrides'); if (m.useZ || m.useMax) no('Z / Max move');
    const id = X.mvId.get(toID(m.originalName)); if (id === undefined || J.moves[id - 1].name !== m.name) no('view move ' + m.name);
    out[o + 71 + 2 * i] = id; out[o + 72 + 2 * i] = CATS[m.category] || no('move category ' + m.category); });
  const meta = p.meta || {}; for (const k of Object.keys(meta)) if (!META_KEYS.has(k)) no('meta key ' + k);
  out[o + 80] = meta.side === 'ai' ? 1 : meta.side === 'player' ? 2 : no('meta side ' + meta.side); out[o + 81] = bool(meta.realBoosts); out[o + 82] = bool(meta.focusEnergy);
  out[o + 83] = bool(meta.laserFocus); out[o + 84] = bool(meta.itemOff); out[o + 85] = GENDER(meta.gender);
  out[o + 86] = meta.retaliateBoost === undefined ? -1 : bool(meta.retaliateBoost);
  out[o + 87] = meta.movedFirst === undefined ? 0 : meta.movedFirst === 'you' ? 1 : meta.movedFirst === 'ai' ? 2 : meta.movedFirst === 'none' ? 3 : no('movedFirst ' + meta.movedFirst);
  out[o + 88] = meta.slot === undefined ? -1 : num(meta.slot, 'slot');
  out[o + 89] = meta.battler === undefined ? 0 : num(meta.battler, 'battler') + 1; out[o + 90] = bool(meta.partnerRound); out[o + 91] = num(meta.stockpile || 0, 'stockpile');
  if (p.__ty) { const t = typeList(X.ty, p.__ty, '__ty'); out[o + 96] = 1; out[o + 97] = t.length; out[o + 98] = t[0] || 0; out[o + 99] = t[1] || 0; } else out[o + 96] = 0;
  return out;
}
// ---------------------------------------------------------------- the AI's field (sim.js fieldOf, the state.f the AI reads)
const AFIELD_N = 48;
const AF_KEYS = new Set(['gameType', 'weather', 'terrain', 'trickRoom', 'player', 'ai', 'afterExplosion', 'spread']);
const AS_KEYS = ['sr', 'spikes', 'toxicSpikes', 'stickyWeb', 'reflect', 'lightScreen', 'auroraVeil', 'tailwind'];
function packAField(f, out, o = 0) {
  for (const k of Object.keys(f)) if (!AF_KEYS.has(k)) no('AI field key ' + k);
  out[o] = f.gameType === 'Singles' || f.gameType === undefined ? 0 : f.gameType === 'Doubles' ? 1 : no('gameType ' + f.gameType);
  const w = WEATHER.indexOf(f.weather || ''), t = TERRAIN.indexOf(f.terrain || ''); if (w < 0) no('weather ' + f.weather); if (t < 0) no('terrain ' + f.terrain);
  out[o + 1] = w; out[o + 2] = t; out[o + 3] = bool(f.trickRoom); out[o + 4] = 0; out[o + 5] = 0; out[o + 6] = 0; out[o + 7] = bool(f.afterExplosion);
  [['player', 8], ['ai', 28]].forEach(([k, b]) => { const s = f[k] || {}; for (const x of Object.keys(s)) if (!AS_KEYS.includes(x)) no('AI side key ' + x);
    AS_KEYS.forEach((x, i) => { out[o + b + i] = x === 'spikes' || x === 'toxicSpikes' ? num(s[x] || 0, x) : bool(s[x]); }); });
  if (f.spread) { for (const k of Object.keys(f.spread)) if (!['ai', 'player', 'alive'].includes(k)) no('spread key ' + k); out[o + 40] = 1; out[o + 41] = num(f.spread.ai, 'spread'); out[o + 42] = num(f.spread.player, 'spread');   // doubles send-ins (sim2.js)
    if (f.spread.alive) { out[o + 43] = 1; for (let k = 0; k < 4; k++) out[o + 44 + k] = bool(f.spread.alive[k]); } }
  return out;
}
// ---------------------------------------------------------------- the AI's state object (scoreMoves: sim.js aiMoveChoice st + prove.js {trials, exact})
const STATE_N = 96;
const ST_KEYS = new Set(['f', 'trials', 'exact', 'exactPass', 'aiFirstTurn', 'aiLastMove', 'playerLastMove', 'playerRevealed', 'aiAteBerry', 'aiUsedMoves', 'aiAlive', 'playerAlive',
  'aiVolatiles', 'playerVolatiles', 'aiPerishCount', 'aiLastMoveFailed', 'aiProtectCount', 'playerLockedMove', 'playerEncoredMove', 'playerDisabledMove', 'playerMovePP',
  'playerAteBerry', 'playerRecharging', 'playerTruantLoafing', 'aiStockpile', 'aiUsedItem', 'aiWish', 'aiChoiceLocked', 'aiBench']);
const mvIx = (n, what) => { if (n === undefined || n === null) return 0; const i = idx().mvId.get(toID(n)); if (i === undefined) no('unknown ' + what + ' ' + n); return i; };
// the volatiles ai.js reads, one bit each (engine/src/ai/aivol.h AI_VOL_LIST, same names, same order: ainative.js compares the two at load); any
// other name is one ai.js never mentions, so its answer is the same with and without it (aifuzz.js adds them at random)
const AI_VOLN = ('focusenergy laserfocus powertrick gastroacid charge imprison foresight miracleeye fly bounce skydrop dig dive phantomforce shadowforce embargo ingrain smackdown telekinesis magnetrise ' +
  'throatchop healblock perishsong leechseed nightmare curse partiallytrapped trapped confusion attract taunt torment lockon yawn encore substitute aquaring disable defensecurl minimize ' +
  'lockedmove multipleturns destinybond transform wrapped').split(' ');
const VOLBIT = new Map(AI_VOLN.map((n, i) => [n, 2 ** i]));
const volMask = (v, what) => { if (v === undefined) return 0; if (!Array.isArray(v)) no(what); let m = 0; const seen = new Set(); for (const x of v) { const b = VOLBIT.get(x); if (b && !seen.has(x)) { seen.add(x); m += b; } } return m; };
const INERT_VOLS = new Set(['twoturnmove', 'stall', 'unburden', 'choicelock', 'flinch', 'mustrecharge', 'roost', 'furycutter', 'truant']);
function packState(st, out, o = 0) {
  for (const k of Object.keys(st)) if (!ST_KEYS.has(k)) no('state key ' + k);
  if (st.exact !== true) no('not exact');
  if (st.exactPass) no('state exactPass');
  out[o + 73] = volMask(st.aiVolatiles, 'aiVolatiles'); out[o + 74] = volMask(st.playerVolatiles, 'playerVolatiles');
  out[o + 75] = st.aiPerishCount === undefined ? -1000 : num(st.aiPerishCount, 'perish count');
  out[o + 76] = mvIx(st.playerLockedMove, 'locked move'); out[o + 77] = mvIx(st.playerEncoredMove, 'encored move'); out[o + 78] = mvIx(st.playerDisabledMove, 'disabled move'); out[o + 79] = mvIx(st.aiChoiceLocked, 'choice lock');
  out[o + 80] = num(st.aiStockpile || 0, 'stockpile'); out[o + 81] = st.aiUsedItem ? idx().it.get(st.aiUsedItem) || (/Berry$/.test(st.aiUsedItem) ? -2 : -1) : 0; out[o + 82] = bool(st.aiWish);
  packAField(st.f || {}, out, o);
  const fl = (st.aiFirstTurn ? 1 : 0) | (st.aiAteBerry ? 2 : 0) | (st.aiLastMoveFailed ? 4 : 0) | (st.aiLastMoveFailed !== undefined ? 8 : 0) | (st.playerAteBerry ? 16 : 0) |
    (st.playerRecharging ? 32 : 0) | (st.playerTruantLoafing ? 64 : 0) | (Array.isArray(st.aiBench) ? 128 : 0) | (st.aiAlive !== undefined ? 256 : 0) | (st.playerAlive !== undefined ? 512 : 0);
  out[o + 48] = fl; out[o + 49] = mvIx(st.aiLastMove, 'aiLastMove'); out[o + 50] = mvIx(st.playerLastMove, 'playerLastMove');
  out[o + 51] = st.aiAlive === undefined ? 0 : num(st.aiAlive, 'aiAlive'); out[o + 52] = st.playerAlive === undefined ? 0 : num(st.playerAlive, 'playerAlive');
  out[o + 53] = num(st.aiProtectCount || 0, 'protect count');
  const list = (v, at, max, f) => { if (v === undefined) { out[o + at] = -1; return; } if (!Array.isArray(v) || v.length > max) no('state list'); out[o + at] = v.length; v.forEach((x, i) => { out[o + at + 1 + i] = f(x); }); };
  list(st.playerRevealed, 54, 8, x => mvIx(x, 'revealed') || no('revealed'));
  list(st.aiUsedMoves, 63, 4, x => mvIx(x, 'used') || no('used'));
  list(st.playerMovePP, 68, 4, x => num(x, 'pp'));
  return out;
}
// ---------------------------------------------------------------- the doubles AI's inputs (ai.js scoreMovesDoubles(ai, partner, targets, state))
// V = the views of [ai, partner, target 0, target 1] (the returned mask: 1 partner, 2 target 0, 4 target 1 present); S = the state three times: without a
// target, and as each target sees it (state.perTarget[i] merged in); D = state.dbl
const DBL_N = 16, DBL_KEYS = new Set(['stress', 'pairwise', 'aiSlot', 'partnerMove', 'partnerMoveIsThisTurn', 'partnerDead', 'battlers']);
const PT_KEYS = new Set(['playerVolatiles', 'playerLastMove', 'playerRevealed', 'playerLockedMove', 'playerEncoredMove', 'playerDisabledMove', 'playerMovePP', 'playerAteBerry', 'playerRecharging', 'playerTruantLoafing']);
function packDoubles(ai, partner, targets, st, V, S, D) {
  V.fill(0); S.fill(0); D.fill(0); let mask = 0; if (targets.length !== 2) no('targets'); if (process.env.RNB_DOUBLES_STRESS || process.env.RNB_DOUBLES_PAIRWISE) no('a doubles option is set');
  packView(ai, V, 0); if (partner) { mask |= 1; packView(partner, V, VIEW_N); } targets.forEach((t, i) => { if (t) { mask |= 2 << i; packView(t, V, (2 + i) * VIEW_N); } });
  const base = Object.assign({}, st, {exact: true}); delete base.perTarget; delete base.dbl; packState(base, S, 0);
  const pt = st.perTarget || []; for (let i = 0; i < 2; i++) { const q = pt[i] || {}; for (const k of Object.keys(q)) if (!PT_KEYS.has(k)) no('per-target key ' + k); packState(Object.assign({}, base, q), S, (1 + i) * STATE_N); }
  const d = st.dbl || {}; for (const k of Object.keys(d)) if (!DBL_KEYS.has(k)) no('dbl key ' + k); if (d.stress || d.pairwise) no('stress / pairwise');
  D[0] = d.aiSlot === undefined ? -1 : num(d.aiSlot, 'aiSlot'); D[1] = d.partnerMove ? (d.partnerMove === 'Recharge' ? -1 : mvIx(d.partnerMove, 'partner move')) : 0;   // (a name ai.js has no data for)
  D[2] = bool(d.partnerMoveIsThisTurn);
  if (d.partnerDead) { const t = typeList(idx().ty, d.partnerDead.types, 'dead partner'); D[3] = 1; D[4] = t.length; D[5] = t[0] || 0; D[6] = t[1] || 0; }
  if (d.battlers) { D[7] = 1; D[8] = num(d.battlers.me, 'battler'); D[9] = num(d.battlers.partner, 'battler'); D[10] = num(d.battlers.targets[0], 'battler'); D[11] = num(d.battlers.targets[1], 'battler'); }
  return mask;
}
const moveName = id => J.moves[id - 1].name;
// ---------------------------------------------------------------- the switch-in AI's options (ai.js switchIn opts: sim.js aiSwitchChoice so + prove.js {trials, exact})
// out = [movedFirst, faintedAbility, moldBreaker] (engine/src/ai/ai_addon.cpp aiSwitchIn), the field into F (packAField)
const SWOPT_N = 8;
const SW_KEYS = new Set(['f', 'trials', 'exact', 'movedFirst', 'faintedAbility', 'playerVolatiles', 'slotVolatiles', 'moldBreaker', 'partner']);   // (partner: a view, packed by the caller)
function packSwOpts(so, out, F) {
  for (const k of Object.keys(so)) if (!SW_KEYS.has(k)) no('switch option ' + k);
  if (so.exact !== true) no('not exact');
  out[3] = volMask(so.playerVolatiles, 'player volatiles'); out[4] = volMask(so.slotVolatiles, 'slot volatiles');
  packAField(so.f || {}, F);
  const mf = so.movedFirst;
  out[0] = mf === undefined || mf === null || mf === '' ? 0 : mf === 'you' ? 1 : mf === 'ai' ? 2 : mf === 'none' ? 3 : no('movedFirst ' + mf);
  out[1] = nameIx(idx().ab, so.faintedAbility, 'fainted ability');
  const mb = so.moldBreaker;
  out[2] = mb === undefined || mb === null || mb === false ? 0 : mb === 'player' ? 1 : mb === 'candidate' ? 2 : mb === true || mb === 'move' ? 3 : no('moldBreaker ' + mb);
  return out;
}
module.exports = {packDoubles, moveName, DBL_N, volMask, INERT_VOLS, AI_VOLN, idx, packMon, packMove, packField, packView, packAField, packState, packSwOpts, Refuse, MON_N, MOVE_N, FIELD_N, VIEW_N, AFIELD_N, STATE_N, SWOPT_N, toID, WEATHER, TERRAIN, STATUS, TARGETS};
