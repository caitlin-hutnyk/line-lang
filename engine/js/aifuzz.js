// Randomized differential tests of the native AI (engine/src/ai) against the JS AI, beyond the corpus (engine/js/aicorpus.js): inputs the
// corpus never had, each answered by both (the JS AI is the oracle). Any input the native side accepts must give the JS answer bit for bit.
//   node engine/js/aifuzz.js calc [--n N] [--seed S]            random calc.calculate() battles (any species / ability / item / move / field)
//   node engine/js/aifuzz.js view [--n N] [--seed S]            random ai.js viewDamage() calls (views, fields, volatiles, extras)
//   node engine/js/aifuzz.js score <corpus> [--n N] [--seed S]   'M' records with random changes (moves, abilities, items, HP, boosts, status, state)
//   node engine/js/aifuzz.js switch <corpus> [--n N] [--seed S]  'S' records with random changes (candidates, player, options)
'use strict';
const path = require('path');
const ENG = path.join(__dirname, '..'), ROOT = path.join(ENG, '..');
const C = require('./aicorpus'), P = require('./aipack');
const E = require(path.join(ENG, 'build', 'rnb_engine.node'));
E.aiLoad(path.join(ENG, 'data', 'aidex.json'));
const D = require(path.join(ROOT, 'tool/lib/data')), M = require(path.join(ROOT, 'tool/lib/mons')), AI = require(path.join(ROOT, 'tool/lib/ai'));
const {calc, gen, toID} = D;
const J = require(path.join(ENG, 'data', 'aidex.json'));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i >= 0 ? +process.argv[i + 1] : d; };
const rnd = C.mulberry32(arg('seed', 1));
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;
const MOVES = J.moves.map(m => m.name).filter(n => { const d = gen.moves.get(toID(n)); return d && !d.isZ && !d.isMax && D.moveInfo(n); });
const ABILITIES = J.abilities.map(a => a.name), ITEMS = J.items.map(i => i.name), NATURES = J.natures.map(n => n.name);
const SPECIES = J.species.map(s => s.name).filter(n => !/-(Mega|Primal|Gmax)/.test(n));
const STATUSES = ['', 'brn', 'par', 'psn', 'tox', 'slp', 'frz'];
const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => v + ' ' + k).join('; ');
const count = (o, k) => { o[k] = (o[k] || 0) + 1; };
const BOXPTS = arg('box', 0);   // --box K: K HP points inside each native answer's HP box, checked against the JS AI
const withHP = (v, h) => { if (v.curHP() === h) return v; const q = M.withState(v, {curHP: h}); q.meta = v.meta; return q; };
const sameMasked = (a, b) => { for (let i = 0; i < a.length; i++) if (i % P.VIEW_N !== 30 && !Object.is(a[i], b[i])) return false; return true; };
const desc = p => `${p.name}@${p.item || '-'}[${p.ability}] ${p.curHP()}/${p.maxHP()} ${p.status || ''} ${JSON.stringify(p.boosts)} {${p.moves.map(m => m.name).join('/')}}`;

// ---------------------------------------------------------------- the calc
function randMon() {
  const sp = pick(SPECIES), s = gen.species.get(toID(sp)), own = Object.values((s && s.abilities) || {}).filter(Boolean);
  const boosts = {}; for (const k of ['atk', 'def', 'spa', 'spd', 'spe']) if (chance(0.25)) boosts[k] = Math.floor(rnd() * 13) - 6;
  const ev = () => (chance(0.5) ? 0 : 4 * Math.floor(rnd() * 64)), iv = () => (chance(0.7) ? 31 : Math.floor(rnd() * 32));
  const p = new calc.Pokemon(gen, sp, {level: 1 + Math.floor(rnd() * 100), ability: own.length && chance(0.6) ? pick(own) : pick(ABILITIES), abilityOn: chance(0.3),
    item: chance(0.3) ? undefined : pick(ITEMS), nature: pick(NATURES), boosts, status: pick(STATUSES), toxicCounter: chance(0.2) ? Math.floor(rnd() * 8) : 0,
    ivs: {hp: iv(), atk: iv(), def: iv(), spa: iv(), spd: iv(), spe: iv()}, evs: {hp: ev(), atk: ev(), def: ev(), spa: ev(), spd: ev(), spe: ev()}});
  p.originalCurHP = Math.max(1, Math.floor(p.maxHP() * rnd()));
  return p;
}
function randSide() {
  const s = {}; if (chance(0.2)) s.isReflect = true; if (chance(0.2)) s.isLightScreen = true; if (chance(0.05)) s.isAuroraVeil = true; if (chance(0.1)) s.isTailwind = true;
  if (chance(0.1)) s.isHelpingHand = true; if (chance(0.1)) s.isSR = true; if (chance(0.1)) s.spikes = 1 + Math.floor(rnd() * 3); if (chance(0.05)) s.isFriendGuard = true;
  if (chance(0.05)) s.isBattery = true; if (chance(0.05)) s.isPowerSpot = true; if (chance(0.05)) s.isSwitching = pick(['out', 'in']); if (chance(0.05)) s.isFlowerGift = true; return s;
}
function calcFuzz() {
  const n = arg('n', 20000), A = new Float64Array(P.MON_N), B = new Float64Array(P.MON_N), Mv = new Float64Array(P.MOVE_N), F = new Float64Array(P.FIELD_N), O = new Float64Array(24);
  const S = {tried: 0, jsThrew: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0}; let shown = 0;
  for (let t = 0; t < n; t++) {
    S.tried++;
    const att = randMon(), def = randMon(), mn = pick(MOVES);
    const ov = chance(0.5) ? Object.assign({rnbAIView: true}, chance(0.5) ? {rnbAIFails: true} : {}, chance(0.1) ? {rnbHalveDef: true} : {}) : undefined;
    const mv = new calc.Move(gen, mn, Object.assign({ability: att.ability, item: att.item, species: att.name, isCrit: chance(0.15)}, ov ? {overrides: ov} : {}, chance(0.1) ? {hits: 2 + Math.floor(rnd() * 4)} : {}));
    const field = new calc.Field({gameType: 'Singles', weather: chance(0.3) ? pick(['Sun', 'Rain', 'Sand', 'Hail', 'Harsh Sunshine', 'Heavy Rain', 'Strong Winds']) : undefined,
      terrain: chance(0.25) ? pick(['Electric', 'Grassy', 'Misty', 'Psychic']) : undefined, isGravity: chance(0.05), isMagicRoom: chance(0.03), isWonderRoom: chance(0.03),
      attackerSide: randSide(), defenderSide: randSide()});
    try { A.fill(0); B.fill(0); Mv.fill(0); F.fill(0); P.packMon(att, A); P.packMon(def, B); P.packMove(mv, Mv); P.packField(field, F); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; count(S.packRefused, e.message.replace(/ [A-Z].*$/, ' ...')); continue; }
    const rc = E.aiCalc(A, B, Mv, F, O);
    if (rc !== 0) { count(S.refused, E.aiWhy()); continue; }
    let r; try { r = calc.calculate(gen, att, def, mv, field); } catch (e) { S.jsThrew++; continue; }
    S.native++;
    const want = r.damage; let ok;
    if (typeof want === 'number') ok = O[0] === 1 && Object.is(O[1], want);
    else if (Array.isArray(want) && want.length === 16 && typeof want[0] === 'number') { ok = O[0] === 2; for (let i = 0; ok && i < 16; i++) if (!Object.is(O[8 + i], want[i])) ok = false; }
    else ok = false;
    const ty = O[2] > 0 ? J.types[O[2] - 1].name : undefined;
    if (ty !== r.move.type || O[3] !== r.move.hits) ok = false;
    if (ok) S.same++; else { S.bad++; if (shown++ < 8) console.log('MISMATCH', desc(att), '->', desc(def), mn, JSON.stringify(ov || {}), JSON.stringify(field), '| JS', JSON.stringify(want), r.move.type, r.move.hits, '| native', O[0], O[1], ty, O[3], JSON.stringify([...O.slice(8)])); }
  }
  console.log(`calc fuzz: tried ${S.tried}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), JS threw ${S.jsThrew}`);
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}

// ---------------------------------------------------------------- ai.js viewDamage on random views, fields, volatiles and extras (singles and doubles)
const FOCUS = {m: ['Earthquake', 'Magnitude', 'Surf', 'Whirlpool', 'Gust', 'Twister', 'Thousand Arrows', 'Weather Ball', 'Terrain Pulse', 'Rollout', 'Retaliate', 'Stomping Tantrum', 'Poltergeist', 'Stored Power', 'Power Trip',
  'Expanding Force', 'Natural Gift', 'Fling', 'Round', 'Spit Up', 'Counter', 'Mirror Coat', 'Metal Burst', 'Fissure', 'Beat Up', 'Spectral Thief', 'Shell Side Arm', 'Photon Geyser', 'Payback', 'Bolt Beak', 'Fishious Rend',
  'Electro Ball', 'Triple Kick', 'Triple Axel', 'Psywave', 'Super Fang', 'Endeavor', 'Seismic Toss', 'Dragon Rage', 'Sonic Boom', 'Final Gambit', 'Present', 'Wring Out', 'Solar Beam', 'Knock Off', 'Acrobatics', 'Body Slam',
  'Heavy Slam', 'Surging Strikes', 'Frost Breath', 'Dragon Rush', 'Thunderbolt', 'Flamethrower', 'Hydro Pump', 'Rock Slide', 'Avalanche', 'Discharge', 'Hidden Power Fire', 'Eruption', 'Icicle Spear', 'Bulldoze', 'Dragon Claw', 'Tackle', 'Psychic', 'Assurance'],
  a: ['Mold Breaker', 'Teravolt', 'Protean', 'Libero', 'Parental Bond', 'Neutralizing Gas', 'Levitate', 'Normalize', 'Analytic', 'Download', 'Intrepid Sword', 'Dauntless Shield', 'Wonder Guard', 'Flash Fire', 'Water Absorb', 'Dry Skin', 'Storm Drain', 'Sap Sipper',
    'Volt Absorb', 'Lightning Rod', 'Skill Link', 'Plus', 'Minus', 'Mega Launcher', 'Cloud Nine', 'Forecast', 'Multitype', 'Disguise', 'Sheer Force', 'Shell Armor', 'Super Luck', 'Merciless', 'Unaware', 'Klutz', 'Adaptability'],
  i: ['Iron Ball', 'Air Balloon', 'Ring Target', 'Utility Umbrella', 'Eviolite', 'Flying Gem', 'Fire Gem', 'Normal Gem', 'Grassy Seed', 'Electric Seed', 'Oran Berry', 'Occa Berry', 'Scope Lens', 'Life Orb', 'Expert Belt', 'Big Root', 'White Herb']};
const VOLS2 = ['powertrick', 'gastroacid', 'charge', 'embargo', 'ingrain', 'smackdown', 'telekinesis', 'magnetrise', 'minimize', 'leechseed'], SEMIS = ['dig', 'dive', 'fly', 'bounce', 'skydrop', 'phantomforce', 'shadowforce'];
function viewFuzz() {
  const n = arg('n', 20000), S = {tried: 0, jsThrew: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0}; let shown = 0; const names = J.moves.map(m => m.name).filter(x => D.moveInfo(x) && !/Max |G-Max/.test(x));
  const A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), F = new Float64Array(P.AFIELD_N), X = new Float64Array(24), O = new Float64Array(72);
  for (let t = 0; t < n; t++) {
    S.tried++; const dbl = chance(0.4), aiAtt = chance(0.5), mode = pick(['battle', 'battle', 'switch', 'switch_player']);
    const mk = side => { let p = randMon(); if (chance(0.4)) { const a2 = pick(FOCUS.a); p = M.withState(Object.assign(p, {meta: {}, moves: []}), {ability: a2}); } if (chance(0.4)) p = M.withState(Object.assign(p, {meta: {}, moves: p.moves || []}), {item: pick(FOCUS.i)});
      if (chance(0.1)) { p.boosts.accuracy = pick([1, 2, -1]); } if (chance(0.05)) p.boosts.evasion = 2; if (chance(0.03)) p.originalCurHP = 0; if (chance(0.06)) p.originalCurHP = p.maxHP();
      if (chance(0.12)) { const ty = chance(0.6) ? [pick(J.types).name] : [pick(J.types).name, pick(J.types).name]; if (chance(0.5)) { p.moves = []; p.meta = {}; p = M.withState(p, {types: ty}); } else { const set = x => { x.species = Object.assign({}, x.species, {types: ty.slice()}); x.types = ty.slice(); const oc = x.clone; x.clone = function () { return set(oc.call(this)); }; return x; }; p = set(p); } }
      p.moves = []; p.meta = {side}; if (chance(0.5)) p.meta.realBoosts = true; if (chance(0.1)) p.meta.focusEnergy = true; if (chance(0.05)) p.meta.laserFocus = true; if (chance(0.3)) p.meta.movedFirst = pick(['you', 'ai', 'none']); if (chance(0.1)) p.meta.retaliateBoost = true;
      if (chance(0.05)) p.meta.stockpile = 1 + Math.floor(rnd() * 3); return p; };
    const att = mk(aiAtt ? 'ai' : 'player'), def = mk(aiAtt ? 'player' : 'ai'), mn = chance(0.7) ? pick(FOCUS.m) : pick(names);
    const f = {gameType: dbl ? 'Doubles' : 'Singles'}; if (chance(0.4)) f.weather = pick(['Sun', 'Rain', 'Sand', 'Hail', 'Harsh Sunshine', 'Heavy Rain']); if (chance(0.45)) f.terrain = pick(['Electric', 'Grassy', 'Misty', 'Psychic']); if (chance(0.1)) f.trickRoom = true;
    for (const k of ['player', 'ai']) { f[k] = {}; if (chance(0.15)) f[k].reflect = true; if (chance(0.15)) f[k].lightScreen = true; if (chance(0.05)) f[k].auroraVeil = true; if (chance(0.1)) f[k].tailwind = true; }
    if (chance(0.1)) f.afterExplosion = true;
    F.fill(0); P.packAField(f, F); X.fill(0); X[5] = -1;
    if (chance(0.08)) { f.mbBypass = true; X[9] = 1; }
    if (dbl) { if (chance(0.1)) { f.neutralizingGas = true; X[10] = 1; } if (chance(0.1)) { f.airLock = true; X[11] = 1; }
      if (chance(0.8)) { f.spread = {ai: pick([1, 2]), player: pick([1, 2])}; X[12] = 1; X[13] = f.spread.ai; X[14] = f.spread.player; if (chance(0.7)) { f.spread.alive = {}; X[15] = 1; for (let k = 0; k < 4; k++) { const al = chance(0.7); f.spread.alive[k] = al; X[16 + k] = al ? 1 : 0; } } }
      if (chance(0.8)) { const a = pick([1, 3]), p = pick([0, 2]); att.meta.battler = aiAtt ? a : p; def.meta.battler = aiAtt ? p : a; } if (chance(0.1)) att.meta.partnerRound = true; }
    const extra = {}, vs = () => { const v = []; if (chance(0.3)) for (const x of VOLS2) if (chance(0.15)) v.push(x); return v; };
    extra.defVols = vs(); extra.attVols = vs(); if (chance(0.1)) { extra.semi = pick(SEMIS); X[5] = P.AI_VOLN.indexOf(extra.semi); } if (chance(0.1)) { extra.airborne = true; X[4] = 1; }
    if (chance(0.15)) { extra.revealed = pick(['ghost', 'dark']); X[6] = extra.revealed === 'ghost' ? 1 : 2; } if (chance(0.3)) { extra.lmf = true; X[1] = 1; }
    if (mode === 'switch') { if (chance(0.5)) { extra.postKO = true; X[3] = 1; } if (chance(0.2)) { extra.staleAbility = pick(['Skill Link', 'Parental Bond', 'Levitate']); X[2] = J.abilities.findIndex(a => a.name === extra.staleAbility) + 1; } }
    X[0] = mode === 'battle' ? 0 : mode === 'switch' ? 1 : 2; X[7] = P.volMask(extra.defVols); X[8] = P.volMask(extra.attVols);
    try { A.fill(0); B.fill(0); P.packView(att, A); P.packView(def, B); } catch (e) { if (!(e instanceof P.Refuse)) throw e; count(S.packRefused, e.message); continue; }
    const rc = E.aiViewDamage(A, B, mn, F, X, O); if (rc === 1) { count(S.refused, E.aiWhy() + ' ' + (E.aiWhy() === 'special' ? mn : '')); continue; }
    let d; try { d = AI.viewDamage(att, def, mn, f, mode, extra); } catch (e) { S.jsThrew++; count(S.packRefused, 'JS threw ' + mn + ' ' + e.message); continue; }
    S.native++; let ok = (rc === 2) === !d;
    if (ok && d) { const w = [d.min, d.max, d.crit ? 1 : 0, d.hitRolls ? 1 : 0]; ok = w.every((x, i) => Object.is(x, O[i])) && d.minPct === O[6] && d.maxPct === O[7] && d.rolls.length === 16 && d.rolls.every((x, i) => Object.is(x, O[8 + i])) &&
      (!d.move || d.move.type === undefined || J.types[O[4] - 1] && J.types[O[4] - 1].name === d.move.type) && (!d.hitRolls || d.hitRolls.every((h, k) => h.every((x, i) => Object.is(x, O[24 + 16 * k + i])))); }
    if (ok) S.same++; else { S.bad++; if (shown++ < 10) console.log('MISMATCH', desc(att), JSON.stringify(att.types), JSON.stringify(att.meta), '->', desc(def), JSON.stringify(def.types), JSON.stringify(def.meta), '|', mn, mode, JSON.stringify(f), JSON.stringify(extra), '\n   JS', d && [d.min, d.max, d.crit, d.minPct, d.maxPct, d.move && d.move.type, JSON.stringify(d.rolls), d.desc].join(' '), '\n   native', rc, O.slice(0, 24).join(' '), J.types[O[4] - 1] && J.types[O[4] - 1].name); }
  }
  console.log(`viewDamage fuzz: tried ${S.tried}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), JS threw ${S.jsThrew}`); console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}

// ---------------------------------------------------------------- AI views with random changes
function keepMeta(p, ch) { const m0 = p.meta, q = M.withState(p, ch); q.meta = m0; return q; }
function mutateView(p, moves) {
  if (chance(0.5)) { const ms = p.moves.slice(), i = Math.floor(rnd() * Math.max(1, ms.length)), nm = chance(0.5) && moves.length ? pick(moves) : pick(MOVES);
    if (!ms.some(m => m.name === nm)) { ms[Math.min(i, 3)] = new calc.Move(gen, nm, {ability: p.ability, item: p.item, species: p.name}); p = keepMeta(p, {}); p.moves = ms; } }
  if (chance(0.2)) p = keepMeta(p, {ability: pick(ABILITIES)});
  if (chance(0.25)) p = keepMeta(p, {item: chance(0.2) ? '' : pick(ITEMS)});
  if (chance(0.4)) p = keepMeta(p, {curHP: 1 + Math.floor(rnd() * p.maxHP())});
  if (chance(0.15)) { const b = {}; for (const k of ['atk', 'def', 'spa', 'spd', 'spe']) if (chance(0.4)) b[k] = Math.floor(rnd() * 13) - 6; p = keepMeta(p, {boosts: b}); }
  if (chance(0.15)) p = keepMeta(p, {status: pick(STATUSES)});
  return p;
}
function corpusMoves(file, kind) { const s = new Set(); let k = 0;
  for (const rec of C.records(file)) { if (rec.t !== kind || k++ % 20) continue; const a = C.dec(rec.i, rec.dict); const vs = kind === 'M' ? [a[0], a[1]] : [...a[0], a[1]]; for (const v of vs) for (const m of v.moves || []) s.add(m.name); }
  return [...s]; }
const WX = [undefined, 'Sun', 'Rain', 'Sand', 'Hail', 'Harsh Sunshine', 'Heavy Rain'], TERR = [undefined, 'Electric', 'Grassy', 'Misty', 'Psychic'];
const fuzzSide = s => { s = Object.assign({}, s); for (const k of ['sr', 'stickyWeb', 'reflect', 'lightScreen', 'auroraVeil', 'tailwind']) if (chance(0.15)) s[k] = chance(0.6); if (chance(0.15)) s.spikes = Math.floor(rnd() * 4); if (chance(0.15)) s.toxicSpikes = Math.floor(rnd() * 3); return s; };
const fuzzField = o => { if (chance(0.5)) o.f = Object.assign({}, o.f, {weather: pick(WX)}); if (chance(0.35)) o.f = Object.assign({}, o.f, {terrain: pick(TERR)}); if (chance(0.15)) o.f = Object.assign({}, o.f, {trickRoom: true});
  if (chance(0.3)) o.f = Object.assign({}, o.f, {player: fuzzSide((o.f || {}).player), ai: fuzzSide((o.f || {}).ai)}); };
const STATUSM = MOVES.filter(m => D.moveInfo(m).category === 'Status'), RULEM = MOVES.filter(m => { const r = AI.romMove(m); return r && !['HIT', 'BURN_HIT', 'FREEZE_HIT', 'FLINCH_HIT', 'POISON_HIT', 'RECOIL_33', 'RECOIL_25', 'ABSORB'].includes(r.effect); });
const fuzzVols = p => { const v = []; for (const x of P.AI_VOLN) if (chance(p)) v.push(x); const s = v.filter(x => SEMIS.includes(x)); if (chance(0.3)) v.push(pick([...P.INERT_VOLS])); return s.length > 1 ? v.filter(x => !SEMIS.includes(x) || x === s[0]) : v; };
const ruleMove = p => { const ms = p.moves.slice(), i = Math.floor(rnd() * Math.max(1, ms.length)), nm = chance(0.5) ? pick(STATUSM) : pick(RULEM); if (chance(0.98) && ms.some(m => m.name === nm)) return p; ms[Math.min(i, 3)] = new calc.Move(gen, nm, {ability: p.ability, item: p.item, species: p.name}); p = keepMeta(p, {}); p.moves = ms; return p; };
const spice = p => { if (chance(0.08)) p = keepMeta(p, {boosts: Object.assign({}, p.boosts, {accuracy: pick([1, -1, -6, 6]), evasion: pick([0, 0, 2, -6, 6])})}); if (chance(0.1)) { p = keepMeta(p, {}); p.meta = Object.assign({}, p.meta, {gender: pick(['M', 'F', 'N'])}); } if (chance(0.2)) p = keepMeta(p, {curHP: p.maxHP()}); return p; };
// the rest of the state object, at random: every field sim.js / sim2.js can fill in (locks, PP, Stockpile, Perish count, used item, the bench...)
function fuzzState(st, ai, pl, views) {
  const pm = () => pick(pl.moves).name, am = () => pick(ai.moves).name;
  if (chance(0.3)) st.aiVolatiles = fuzzVols(pick([0.02, 0.05, 0.12])); if (chance(0.3)) st.playerVolatiles = fuzzVols(pick([0.02, 0.05, 0.12]));
  if (chance(0.08)) st.playerLockedMove = pm(); if (chance(0.08)) st.playerEncoredMove = pm(); if (chance(0.08)) st.playerDisabledMove = pm(); if (chance(0.08)) st.aiChoiceLocked = am(); if (chance(0.1)) st.playerMovePP = pl.moves.map(() => (chance(0.3) ? 0 : 5));
  if (chance(0.1)) st.aiStockpile = Math.floor(rnd() * 4); if (chance(0.1)) st.aiPerishCount = Math.floor(rnd() * 4); if (chance(0.15)) st.aiUsedItem = pick(ITEMS); if (chance(0.1)) st.aiWish = true; if (chance(0.15)) st.aiProtectCount = Math.floor(rnd() * 4);
  if (chance(0.1)) st.aiUsedMoves = ai.moves.filter(() => chance(0.7)).map(m => m.name); if (chance(0.1)) st.playerRevealed = pl.moves.filter(() => chance(0.6)).map(m => m.name); if (chance(0.05)) st.playerRecharging = true; if (chance(0.05)) st.playerTruantLoafing = true; if (chance(0.1)) st.playerAteBerry = true;
  if (chance(0.5) && Array.isArray(st.aiBench)) { const n = Math.floor(rnd() * 4); st.aiBench = []; for (let i = 0; i < n; i++) st.aiBench.push(mutateView(pick(views()), [])); if (chance(0.1)) delete st.aiBench; }
}
const LAZY = process.argv.includes('--lazy'), EXL = require(path.join(ROOT, 'tool/lib/aiexact')), ex0 = EXL.explore; if (LAZY) E.aiForceLazy(true);
function scoreFuzz(file) {
  const n = arg('n', 5000), moves = corpusMoves(file, 'M'), A = new Float64Array(P.VIEW_N), B = new Float64Array(P.VIEW_N), St = new Float64Array(P.STATE_N), O = new Float64Array(16), BN = new Float64Array(5 * P.VIEW_N);
  const recs = []; for (const rec of C.records(file)) if (rec.t === 'M') recs.push(rec);
  const S = {tried: 0, jsThrew: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0, boxPts: 0, boxSame: 0, boxBad: 0}; let shown = 0;
  for (let t = 0; t < n; t++) {
    S.tried++;
    const rec = pick(recs), [ai0, pl0, st0] = C.dec(rec.i, rec.dict);
    let ai = mutateView(ai0, moves), pl = mutateView(pl0, moves); const st = Object.assign({}, st0); const rich = LAZY || chance(0.7);
    if (rich) { ai = spice(ai); pl = spice(pl); for (let k = 0; k < 4; k++) if (chance(0.45)) ai = ruleMove(ai); if (chance(0.3)) pl = ruleMove(pl); if (LAZY) { const ms = pl.moves.slice(); ms[0] = new calc.Move(gen, pick(['Frost Breath', 'Storm Throw', 'Wicked Blow', 'Surging Strikes']), {ability: pl.ability, item: pl.item, species: pl.name}); pl = keepMeta(pl, {boosts: {atk: -4, spa: -4}}); pl.moves = ms; if (chance(0.5)) { ai = keepMeta(ai, {}); ai.moves = ai.moves.slice(0, 1 + Math.floor(rnd() * 2)); } } }
    if (chance(0.2)) st.aiFirstTurn = !st.aiFirstTurn;
    if (chance(0.15)) st.aiLastMove = chance(0.3) ? undefined : pick(ai.moves).name;
    if (chance(0.15)) st.playerLastMove = chance(0.3) ? undefined : pick(pl.moves).name;
    if (chance(0.1)) st.aiLastMoveFailed = pick([true, false, undefined]);
    if (chance(0.1)) st.aiAteBerry = !st.aiAteBerry;
    if (chance(0.1)) st.aiAlive = 1 + Math.floor(rnd() * 6);
    if (chance(0.1)) st.playerAlive = 1 + Math.floor(rnd() * 6);
    fuzzField(st); if (rich) fuzzState(st, ai, pl, () => { const r2 = pick(recs); return [C.dec(r2.i, r2.dict)[0]]; }); else for (const k of ['aiVolatiles', 'playerVolatiles']) if (chance(0.15)) st[k] = [pick([...P.INERT_VOLS, ...P.AI_VOLN])];
    try { A.fill(0); B.fill(0); St.fill(0); P.packView(ai, A); P.packView(pl, B); P.packState(st, St); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; count(S.packRefused, e.message); continue; }
    let nb = -1; if (Array.isArray(st.aiBench)) try { BN.fill(0); st.aiBench.forEach((c, i) => P.packView(c, BN, i * P.VIEW_N)); nb = st.aiBench.length; } catch (e) { if (!(e instanceof P.Refuse)) throw e; }
    const rc = E.aiScoreMoves(A, B, St, O, BN, nb); if (rc === 0 && O[1] < 0) { let sum = 0; for (const l of new Set(ai.moves.map(m => m.name))) sum += O[2 + 3 * ai.moves.findIndex(m => m.name === l)]; S.lazy = (S.lazy || 0) + 1; if (!(Math.abs(sum - 1) < 1e-9)) { S.bad++; console.log('LAZY: the odds add up to', sum, desc(ai), desc(pl)); } continue; }
    if (rc === 0 && O[1] > arg('leaves', 30000)) { count(S.packRefused, 'skipped: many outcomes'); continue; }
    if (rc !== 0) { count(S.refused, E.aiWhy()); continue; }
    let js; try { js = C.fixed(() => AI.scoreMoves(ai, pl, Object.assign({}, st, {trials: 2000, exact: true}))); } catch (e) { S.jsThrew++; count(S.packRefused, 'JS threw ' + e.message); continue; }
    S.native++;
    const nn = O[0], labels = ai.moves.map(m => m.name), pk = Object.keys(js.probs), ulab = [...new Set(labels)]; let ok = nn === labels.length && pk.length === ulab.length && pk.every((x, i) => x === ulab[i]);
    for (let i = 0; ok && i < nn; i++) { if (!Object.is(js.probs[labels[i]], O[2 + 3 * i])) ok = false;
      const d = js.detail[i]; if (!d || d.move !== labels[i] || !d.scoreRange || d.scoreRange[0] !== O[3 + 3 * i] || d.scoreRange[1] !== O[4 + 3 * i]) ok = false; }
    if (ok) S.same++; else { S.bad++; if (shown++ < 8) console.log('MISMATCH', desc(ai), 'vs', desc(pl), JSON.stringify(Object.assign({}, st, {aiBench: (st.aiBench || []).map(desc)})), '\n   JS', JSON.stringify(js.probs), JSON.stringify(js.detail.map(d => d.scoreRange)),
      '\n   native', JSON.stringify(labels.map((l, i) => [l, O[2 + 3 * i], O[3 + 3 * i], O[4 + 3 * i]]))); }
    // the HP box: the JS AI at HP points inside it gives the box's answer
    if (BOXPTS) { const OB = new Float64Array(32); if (E.aiScoreMovesBox(A, B, St, OB, 0, BN, nb) !== 0) continue; const bh = i => OB[20 + 2 * i] + Math.floor(rnd() * (OB[21 + 2 * i] - OB[20 + 2 * i] + 1));
      for (let j = 0; j < BOXPTS; j++) { const ha = OB[16] + Math.floor(rnd() * (OB[17] - OB[16] + 1)), hb = OB[18] + Math.floor(rnd() * (OB[19] - OB[18] + 1));
        const a2 = withHP(ai, ha), p2 = withHP(pl, hb), A3 = new Float64Array(P.VIEW_N), B3 = new Float64Array(P.VIEW_N);
        try { P.packView(a2, A3); P.packView(p2, B3); } catch (e) { continue; } if (!sameMasked(A3, A) || !sameMasked(B3, B)) continue;
        S.boxPts++; let j2; try { j2 = C.fixed(() => AI.scoreMoves(a2, p2, Object.assign({}, st, nb > 0 ? {aiBench: st.aiBench.map((c, i) => withHP(c, bh(i)))} : {}, {trials: 2000, exact: true}))); } catch (e) { continue; }
        const lb = a2.moves.map(m => m.name); let ok2 = Object.keys(j2.probs).length === new Set(lb).size;
        for (let i = 0; ok2 && i < OB[0]; i++) if (!Object.is(j2.probs[lb[i]], OB[2 + 3 * i]) || j2.detail[i].scoreRange[0] !== OB[3 + 3 * i] || j2.detail[i].scoreRange[1] !== OB[4 + 3 * i]) ok2 = false;
        if (ok2) S.boxSame++; else { S.boxBad++; if (shown++ < 8) console.log('BOX MISMATCH', desc(ai), 'vs', desc(pl), 'box', [OB[16], OB[17], OB[18], OB[19]], 'at', ha, hb, '| JS', JSON.stringify(j2.probs), '| box', JSON.stringify([...OB.slice(0, 14)])); } } }
  }
  console.log(`scoreMoves fuzz: tried ${S.tried}, lazy threat (the JS throws) ${S.lazy || 0}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), JS threw ${S.jsThrew}` + (BOXPTS ? `; HP box points ${S.boxPts}: JS same ${S.boxSame}, MISMATCH ${S.boxBad}` : ''));
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
const MEGAS = J.species.map(s => s.name).filter(n => /-(Mega|Primal)/.test(n) && M.baseFormOf({name: n, meta: {}}));
function switchFuzz(file) {
  const n = arg('n', 5000), moves = corpusMoves(file, 'S'), C6 = new Float64Array(6 * P.VIEW_N), B = new Float64Array(P.VIEW_N), F = new Float64Array(P.AFIELD_N), SO = new Float64Array(P.SWOPT_N), O = new Float64Array(6);
  const recs = []; for (const rec of C.records(file)) if (rec.t === 'S') recs.push(rec);
  const S = {tried: 0, jsThrew: 0, packRefused: {}, refused: {}, native: 0, same: 0, bad: 0, boxPts: 0, boxSame: 0, boxBad: 0}; let shown = 0;
  for (let t = 0; t < n; t++) {
    S.tried++;
    const rec = pick(recs), [c0, pl0, so0] = C.dec(rec.i, rec.dict);
    const cands = c0.map(c => { c = chance(0.5) ? mutateView(c, moves) : c; if (chance(0.06)) c = keepMeta(c, {item: pick(['Electric Seed', 'Grassy Seed', 'Misty Seed', 'Psychic Seed'])}); if (chance(0.03)) c = keepMeta(c, {species: pick(MEGAS), ability: pick(ABILITIES)}); if (chance(0.02)) { c = keepMeta(c, {}); c.originalCurHP = 0; } return c; }), pl = mutateView(pl0, moves), so = Object.assign({}, so0);
    if (chance(0.3)) so.movedFirst = pick([undefined, 'you', 'ai', 'none']);
    if (chance(0.3)) so.faintedAbility = chance(0.5) ? 'Skill Link' : pick(ABILITIES);
    fuzzField(so); if (chance(0.1)) so.playerVolatiles = [pick([...P.INERT_VOLS, ...P.AI_VOLN])]; else if (chance(0.3)) so.playerVolatiles = fuzzVols(0.05); if (chance(0.25)) so.slotVolatiles = fuzzVols(0.06); if (chance(0.2)) so.moldBreaker = pick([undefined, 'player', 'candidate', 'move', true, false]);
    try { C6.fill(0); B.fill(0); F.fill(0); SO.fill(0); cands.forEach((c, i) => P.packView(c, C6, i * P.VIEW_N)); P.packView(pl, B); P.packSwOpts(so, SO, F); }
    catch (e) { if (!(e instanceof P.Refuse)) throw e; count(S.packRefused, e.message); continue; }
    const rc = E.aiSwitchIn(C6, cands.length, B, F, SO, O);
    if (rc !== 0) { count(S.refused, E.aiWhy()); continue; }
    let js; try { js = C.fixed(() => AI.switchIn(cands, pl, Object.assign({}, so, {trials: 2000, exact: true}))); } catch (e) { S.jsThrew++; count(S.packRefused, 'JS threw ' + e.message); continue; }
    S.native++;
    const tally = new Map(), byIdx = cands.map((c, i) => { if (O[i] > 0) tally.set(c.name, (tally.get(c.name) || 0) + O[i]); return O[i]; });
    let ok = js.probsByIndex.length === byIdx.length && js.probsByIndex.every((v, i) => Object.is(v, byIdx[i]));
    const wk = Object.keys(js.probs), nk = [...tally.keys()]; if (wk.length !== nk.length || wk.some((x, i) => x !== nk[i] || !Object.is(js.probs[x], tally.get(x)))) ok = false;
    if (ok) S.same++; else { S.bad++; if (shown++ < 8) console.log('MISMATCH', cands.map(desc).join(' | '), 'vs', desc(pl), JSON.stringify(Object.assign({}, so, {f: undefined})), '\n   JS', JSON.stringify(js.probsByIndex), '| native', JSON.stringify(byIdx)); }
    if (BOXPTS) { const OB = new Float64Array(24), n = cands.length; if (E.aiSwitchInBox(C6, n, B, F, SO, OB, 0) !== 0) continue;
      for (let j = 0; j < BOXPTS; j++) { const h = []; for (let s2 = 0; s2 <= n; s2++) h.push(OB[8 + 2 * s2] + Math.floor(rnd() * (OB[9 + 2 * s2] - OB[8 + 2 * s2] + 1)));
        const c2 = cands.map((c, i) => withHP(c, h[i])), p2 = withHP(pl, h[n]); let skip = false;
        try { const T3 = new Float64Array(6 * P.VIEW_N), B3 = new Float64Array(P.VIEW_N); c2.forEach((c, i) => P.packView(c, T3, i * P.VIEW_N)); P.packView(p2, B3); if (!sameMasked(T3.subarray(0, n * P.VIEW_N), C6.subarray(0, n * P.VIEW_N)) || !sameMasked(B3, B)) skip = true; } catch (e) { skip = true; }
        if (skip) continue; S.boxPts++; let j2; try { j2 = C.fixed(() => AI.switchIn(c2, p2, Object.assign({}, so, {trials: 2000, exact: true}))); } catch (e) { continue; }
        const ok2 = j2.probsByIndex.length === n && j2.probsByIndex.every((v, i) => Object.is(v, OB[i]));
        if (ok2) S.boxSame++; else { S.boxBad++; if (shown++ < 8) console.log('BOX MISMATCH switch', cands.map(desc).join(' | '), 'box', JSON.stringify([...OB.slice(8, 10 + 2 * n)]), 'at', h, '| JS', JSON.stringify(j2.probsByIndex), '| box', JSON.stringify([...OB.slice(0, n)])); } } }
  }
  console.log(`switchIn fuzz: tried ${S.tried}, native ${S.native} (same ${S.same}, MISMATCH ${S.bad}), JS threw ${S.jsThrew}` + (BOXPTS ? `; HP box points ${S.boxPts}: JS same ${S.boxSame}, MISMATCH ${S.boxBad}` : ''));
  console.log('  pack refused:', top(S.packRefused) || '-'); console.log('  native refused:', top(S.refused) || '-');
  return S.bad;
}
if (require.main === module) {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === 'calc') process.exitCode = calcFuzz() ? 1 : 0;
  else if (cmd === 'view') process.exitCode = viewFuzz() ? 1 : 0;
  else if (cmd === 'score') process.exitCode = scoreFuzz(file) ? 1 : 0;
  else if (cmd === 'switch') process.exitCode = switchFuzz(file) ? 1 : 0;
  else { console.error('usage: aifuzz.js calc|view|score|switch [corpus] [--n N] [--seed S]'); process.exitCode = 2; }
}
