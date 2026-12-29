#!/usr/bin/env node
// Exports what the native AI (engine/src/ai/) reads, from the JS modules the JS AI uses (never typed by hand):
//   the damage calc's dex (tool/lib/data.js D.gen: species, moves, items, abilities, types, natures, with the R&B changes data.js applies)
//   and the item helper tables of calc/dist/calc/items.js, evaluated per item name;
//   the AI's move metadata (D.moveInfo: the patched sim dex + the ROM move table) and the two ROM move tables ai.js reads
//   (D.ROM_MOVES: data.js's, flags as a set; tool/lib/rom_moves.json: ai.js romMove(), numeric flags).
// Output: engine/data/aidex.json. Re-run after changes to tool/lib/data.js, tool/lib/rom_moves.json or calc/dist (engine/Makefile does).
// usage: tools/node/bin/node engine/gen/export_ai.js
'use strict';
const fs = require('fs'), path = require('path');
const REPO = path.join(__dirname, '..', '..');
const D = require(path.join(REPO, 'tool/lib/data')), gen = D.gen, toID = D.toID;
const ITEMS = require(path.join(REPO, 'calc/dist/calc/items'));
const all = it => { const o = []; for (const x of it) o.push(x); return o.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); };
const species = all(gen.species).map(s => ({id: s.id, name: s.name, types: s.types, bs: ['hp', 'atk', 'def', 'spa', 'spd', 'spe'].map(k => s.baseStats[k]), w: s.weightkg,
  ab: s.abilities ? Object.values(s.abilities) : [], gender: s.gender || '', nfe: !!s.nfe, base: s.baseSpecies || '', formes: s.otherFormes || []}));
// the form the AI scores a mega / primal as before it changes (mons.js baseFormOf with no trainer entry): [base species, its ability]
const MB = require(path.join(REPO, 'tool/lib/mons')).baseFormOf;
for (const s of species) { const b = MB({name: s.name}); if (b) s.preMega = [b.species, b.abilities[0] || '']; }
const SKIP = new Set(['kind', 'id', 'name', 'flags', 'type', 'category', 'basePower', 'zMove', 'maxMove']);
const moves = all(gen.moves).map(m => {
  const o = {id: m.id, name: m.name, type: m.type, cat: m.category || '', bp: m.basePower, flags: Object.keys(m.flags || {}).filter(f => m.flags[f]), zbp: m.zMove ? m.zMove.basePower || 0 : 0,
    maxbp: m.maxMove ? m.maxMove.basePower || 0 : 0};
  for (const k of Object.keys(m)) if (!SKIP.has(k)) o[k] = m[k];   // everything else the calc's Move constructor may read, as data (secondaries, self, multihit, ...)
  return o;
});
const known = new Set(all(gen.items).map(i => toID(i.name))), items = [...all(gen.items), ...require('./inert_items').filter(n => !known.has(toID(n))).map(name => ({name}))].map(i => {
  const o = {id: i.id || toID(i.name), name: i.name, berry: !!i.isBerry, ng: i.naturalGift ? {p: i.naturalGift.basePower, t: i.naturalGift.type} : null, mega: i.megaEvolves || '',
    boostType: ITEMS.getItemBoostType(i.name) || '', resistType: ITEMS.getBerryResistType(i.name) || '', fling: ITEMS.getFlingPower(i.name),
    techno: ITEMS.getTechnoBlast ? ITEMS.getTechnoBlast(i.name) || '' : '', multi: ITEMS.getMultiAttack ? ITEMS.getMultiAttack(i.name) || '' : '',
    seed: ITEMS.SEED_BOOSTED_STAT[i.name] || ''};
  try { const g = ITEMS.getNaturalGift(gen, i.name); o.gift = g ? {p: g.p, t: g.t} : null; } catch (e) { o.gift = null; }
  return o;
});
const abilities = all(gen.abilities).map(a => ({id: a.id, name: a.name}));
const typeList = all(gen.types), types = typeList.map(t => ({id: t.id, name: t.name, eff: typeList.map(u => ((t.effectiveness || {})[u.name] === undefined ? null : t.effectiveness[u.name]))}));
const natures = all(gen.natures).map(n => ({id: n.id, name: n.name, plus: n.plus || '', minus: n.minus || ''}));
// the AI's move metadata: every move name the AI can be handed (sim dex moves; moveInfo is keyed by name)
const SD = require(path.join(REPO, 'tool/node_modules/@pkmn/dex')).Dex.forGen(8);
// keyed by toID of the NAME asked (moveInfo('Hidden Power Grass') has id 'hiddenpower' and type Grass: the typed variants share that id)
const info = {}, addInfo = n => { const k = toID(n); if (info[k] !== undefined) return; const i = D.moveInfo(n); if (i) info[k] = JSON.parse(JSON.stringify(i)); };
for (const id of Object.keys(SD.data.Moves)) { const m = SD.moves.get(id); if (m && m.exists) addInfo(m.name); }
for (const m of moves) addInfo(m.name);
const romD = {}; for (const [id, r] of Object.entries(D.ROM_MOVES)) romD[id] = Object.assign({}, r, {flags: [...(r.flags || [])]});
const romAI = {}; for (const [n, r] of Object.entries(require(path.join(REPO, 'tool/lib/rom_moves.json')))) if (!n.includes('#')) romAI[toID(n)] = r;
// ai.js's own constant tables (not exported by the module): its source is run once more with an extra line that hands them out, so they are
// the very values the JS AI uses. Sets by name; item tables per item name ('' = no item); friendship per species id.
const AIC = (() => { const Module = require('module'), f = path.join(REPO, 'tool/lib/ai.js'), m = new Module(f, null); m.filename = f; m.paths = Module._nodeModulePaths(path.dirname(f));
  const N = ['TRAPPING', 'BOOM', 'PROTECTS', 'GENERAL_SETUP', 'OFFENSIVE_SETUP', 'DEFENSIVE_SETUP', 'SPECIAL_SETUP', 'HYBRID_SETUP', 'SPEED_SETUP', 'RECOVERY', 'SUN_RECOVERY', 'PARA_MOVES', 'SLEEP_MOVES', 'POISON_MOVES',
    'HAZARDS', 'AROMA_VEIL_MOVES', 'IGNORE_ABILITY_MOVES', 'MB_BREAKABLE', 'NG_BANNED', 'RATING_NEG', 'RATING_TOP', 'SIMPLEBEAM_BAN', 'SKILLSWAP_BAN', 'ROLEPLAY_BAN', 'ROLEPLAY_BAN_ATK', 'WORRYSEED_BAN', 'GASTRO_BAN',
    'ENTRAIN_BAN_ATK', 'NO_FAINT', 'STAT_LOWERING', 'NONVOL_STATUS', 'CONFUSION_EFF', 'SLEEP_EFF', 'ROM_IGNORED', 'HEAL_BLOCKED', 'ENCORE_ENC', 'FLING_ZERO', 'ROM_FLING', 'BASE_FRIENDSHIP', 'naturalGiftOOB', 'CBM_EFFECT'];
  m._compile(fs.readFileSync(f, 'utf8') + `\nmodule.exports.__consts = {${N.join(', ')}};`, f); return m.exports.__consts; })();
const aiSets = {}; for (const [k, v] of Object.entries(AIC)) if (v instanceof Set) aiSets[k] = [...v];
const aiItems = {}; for (const n of ['', ...items.map(i => i.name)]) { const [bp, ty] = AIC.naturalGiftOOB(n); aiItems[n] = {fling: AIC.ROM_FLING[toID(n)] || 0, ngBP: +bp, ngType: ty}; }
const aiFriend = AIC.BASE_FRIENDSHIP, aiCbm = Object.keys(AIC.CBM_EFFECT);
// the files this export reads (engine/js/ainative.js refuses an aidex.json whose hash no longer matches: run `make` in engine/)
const SOURCES = ['engine/gen/export_ai.js', 'engine/gen/inert_items.js', 'tool/lib/data.js', 'tool/lib/mons.js', 'tool/lib/rom_moves.json', 'tool/lib/ai.js', 'data/rom/rom_items.tsv', 'calc/dist/calc/items.js', ...['species', 'moves', 'items', 'abilities', 'types', 'natures'].map(f => `calc/dist/calc/data/${f}.js`)];
const sources = (() => { const h = require('crypto').createHash('sha1'); for (const f of SOURCES) h.update(fs.readFileSync(path.join(REPO, f))); return h.digest('hex'); })();
const out = {generated: new Date().toISOString(), note: 'the damage calc dex + AI move tables, via engine/gen/export_ai.js', sources, sourceFiles: SOURCES, species, moves, items, abilities, types, natures, info, romD, romAI, aiSets, aiItems, aiFriend, aiCbm};
const ddir = path.join(__dirname, '..', 'data'); fs.mkdirSync(ddir, {recursive: true});
fs.writeFileSync(path.join(ddir, 'aidex.json'), JSON.stringify(out));
console.log(`aidex.json: ${species.length} species, ${moves.length} moves, ${items.length} items, ${abilities.length} abilities, ${types.length} types, ${natures.length} natures, ` +
  `${Object.keys(info).length} move infos, ${Object.keys(romD).length} + ${Object.keys(romAI).length} ROM moves`);
