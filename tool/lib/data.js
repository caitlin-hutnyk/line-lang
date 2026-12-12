// Data layer: loads the dekzeh calc engine + trainer sets, the R&B docs, and @pkmn/dex move metadata.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const calc = require(path.join(ROOT, 'calc/dist/calc'));
const {Dex} = require('@pkmn/dex');
const gen = calc.Generations.get(8);
const dex = Dex.forGen(8);
const toID = calc.toID;
// BUG-308: Intimidate's Attack drop is restored by White Herb (the sim/game do this); the calc library applied the drop. Wrap its checkIntimidate
// (gen789 calls it through the util module object) so a White Herb holder keeps its Attack stage; Competitive/Defiant side effects stay.
{
  const U = require(path.join(ROOT, 'calc/dist/calc/mechanics/util'));
  if (!U.checkIntimidate.__whiteHerb) {
    const orig = U.checkIntimidate;
    const wrapped = function (g, source, target) {
      const before = target.boosts.atk;
      orig.apply(this, arguments);
      if (target.item === 'White Herb' && target.boosts.atk < before) target.boosts.atk = before;
    };
    wrapped.__whiteHerb = true;
    U.checkIntimidate = wrapped;
  }
}
// Item names: map any spelling the calc data knows by ID ('Nevermelt Ice' -> 'Never-Melt Ice'); unknown names were silently ignored (e4_drake 2026-10-17).
{
  const Orig = calc.Pokemon;
  const fixItem = it => { if (!it) return it; const d = gen.items.get(toID(it)); return d ? d.name : it; };
  class Pokemon extends Orig { constructor(g, name, o = {}) { if (o && o.item) o = Object.assign({}, o, {item: fixItem(o.item)}); super(g, name, o); } }
  Object.assign(Pokemon, Orig);
  calc.Pokemon = Pokemon;
}

// ---------- Trainer sets (exactly what the website uses) ----------
function loadSetdex() {
  const ctx = {};
  vm.createContext(ctx);
  let src = fs.readFileSync(path.join(ROOT, 'calc/dist/js/data/sets/gen8.js'), 'utf8');
  // Duplicate trainer keys inside one species block (Bug Maniac Jeffrey's 3 Vivillon forms) would collapse to the last
  // set in JS; prefix spaces to the repeats (same convention the calc uses for Darian's 2 Magikarp; the key is trimmed below).
  src = src.replace(/"Bug Maniac Jeffrey":\{/g, (() => { let n = 0; return () => `"${' '.repeat(n++)}Bug Maniac Jeffrey":{`; })());
  vm.runInContext(src.replace(/^var SETDEX_SS/m, 'SETDEX_SS'), ctx);
  return ctx.SETDEX_SS;
}
const SETDEX = loadSetdex();
// Known calc data errors (bug list / doc cross-check). Applied so our numbers match the GAME, not the website.
const DATA_FIXES = [
  ['Zygarde', 'Elite Four Drake', {ability: 'Power Construct'}],
  ['Zygarde', 'Elite Four DrakeDouble', {ability: 'Power Construct'}],
];
for (const [sp, tr, patch] of DATA_FIXES) if (SETDEX[sp] && SETDEX[sp][tr]) Object.assign(SETDEX[sp][tr], patch);
// ---------- Species data FROM THE ROM (2026-10-10, docs/rom_re/tables/rom_species.tsv = gSpeciesInfo 0x083b7ce0) ----------
// Base stats, types (ROM order: type1 matters for the AI's Protean/Libero view) and battle weight (GetBattlerWeight 0x0804f2b4
// reads +0x22) are copied onto the calc's species objects, so every calc/AI/sim number uses the game's data. Diffs vs the calc
// at the time: Marill 35/35 Atk/SpA, Kleavor 135 Atk/70 SpD, Hisuian Sneasel/Sliggoo/Goodra type order, weights Kecleon 0.8,
// Chingling 0.2, Minior-Meteor 40 / Minior (Core) 3, Melmetal 80, Overqwil 60.5, Eternamax. ROM SPECIES_MINIOR = METEOR form
// (calc 'Minior-Meteor'); the calc's 'Minior' = Core (ROM SPECIES_MINIOR_CORE_*). Abilities: ROM_SPECIES[id].abilities.
const ROM_SPECIES = {};
const ROM_SPECIES_ALIAS = {minior: 'miniormeteor', miniorcorered: 'minior', aegislash: 'aegislashshield', aegislashblade: 'aegislashblade',
  darmanitanzenmode: 'darmanitanzen', darmanitanzenmodegalar: 'darmanitangalarzen', greninjabattlebond: null, zygarde10powerconstruct: null,
  zygarde50powerconstruct: null, rockruffowntempo: null, eiscuenoiceface: 'eiscuenoice', zaciancrownedsword: 'zaciancrowned',
  zamazentacrownedshield: 'zamazentacrowned', floetteeternalflower: 'floetteeternal', xerneasactive: null, magearnaoriginalcolor: null};
function romSpeciesToCalcId(constName, idx) {
  let id = toID(constName.replace(/^SPECIES_/, '').replace(/HISUIAN/, 'HISUI').replace(/ALOLAN/, 'ALOLA').replace(/GALARIAN/, 'GALAR'));
  if (id in ROM_SPECIES_ALIAS) return ROM_SPECIES_ALIAS[id];
  if (idx.has(id)) return id;
  const tries = [/form$/, /forme$/, /style$/, /normal$/, /plant$/, /altered$/, /ordinary$/, /incarnate$/, /aria$/, /land$/, /redstriped$/,
    /standard$/, /average$/, /midday$/, /solo$/, /amped$/, /singlestrike$/, /hero$/, /fullbelly$/, /baile$/, /male$/, /cloak$/, /drive$/]
    .map(re => id.replace(re, ''));
  tries.push(id.replace(/female$/, 'f'), id.replace(/icerider$/, 'ice'), id.replace(/shadowrider$/, 'shadow'), id.replace(/rapidstrikestyle$/, 'rapidstrike'));
  for (const t of tries) if (idx.has(t)) return t;
  return null;
}
(function loadRomSpecies() {
  const rows = fs.readFileSync(path.join(ROOT, 'data/rom/rom_species.tsv'), 'utf8').trim().split('\n').map(l => l.split('\t'));
  const H = rows.shift();
  const idx = new Map(); for (const s of gen.species) idx.set(s.id, s);
  const ab = a => a === 'ABILITY_NONE' ? null : a.replace(/^ABILITY_/, '').toLowerCase();
  for (const r of rows) {
    const o = Object.fromEntries(H.map((h, i) => [h, r[i]]));
    const id = romSpeciesToCalcId(o.const, idx);
    if (!id || ROM_SPECIES[id] || !idx.has(id)) continue;   // first ROM row per calc species (cosmetic forms share stats)
    const s = idx.get(id);
    const abilities = [o.ab1, o.ab2, o.abH].map(a => { const x = ab(a); if (!x) return null; const g = gen.abilities.get(toID(x)); return g ? g.name : x; });
    ROM_SPECIES[id] = {romId: +o.id, const: o.const, abilities, catchRate: o.catch === undefined ? null : +o.catch};
    s.baseStats = {hp: +o.hp, atk: +o.atk, def: +o.def, spa: +o.spa, spd: +o.spd, spe: +o.spe};
    const types = [...new Set([o.type1, o.type2])];
    if (types.every(t => gen.types.get(toID(t)))) s.types = types;
    s.weightkg = +o.weight_hg / 10;
    // W4 parity 2026-11-17: the calc's default ability (abilities[0], used when a spec names none) differed from the ROM on 134 species
    // (Clefable Unaware, Golduck Swift Swim, Kingler Sheer Force...). ROM slot 2 = slot 1 repeated means "no second ability".
    const [a1, a2, aH] = abilities;
    if (a1 && [a1, a2, aH].every(a => !a || gen.abilities.get(toID(a)))) {
      const ab = {0: a1};
      if (a2 && a2 !== a1) ab[1] = a2;
      if (aH) ab.H = aH;
      s.abilities = ab;
    }
  }
})();

// trainers: name -> [{species, set, index}] sorted by party order
const TRAINERS = {};
for (const [species, sets] of Object.entries(SETDEX)) {
  for (const [tname, set] of Object.entries(sets)) {
    // the calc prefixes spaces to a trainer name to hold a second set of the same species (Darian's 2 Magikarp) -> same battle
    const key = tname.trim();
    (TRAINERS[key] = TRAINERS[key] || []).push({species, set, index: set.index, setName: tname});
  }
}
for (const t of Object.values(TRAINERS)) t.sort((a, b) => a.index - b.index);
// Combined two-trainer doubles whose sight lines coincide in the game (BUG-303): two SINGLE entries in the sheet, ONE forced double in play.
// First trainer = AI slot 1 (p2a), split = size of its party. Built from the two singles (same sets, same indices); the singles stay.
// note: why the double is the format to PLAN, printed by ./rnb trainer on each member's single entry (user 2026-11-14: singles are possible, the double is required)
const COMBINED_DOUBLES = [{a: 'Parasol Lady Madeline', b: 'Camper Lawrence', location: 'Route 113',
  note: 'PLAN AS THE DOUBLE. Fighting them as two singles is possible, but the Shed Shell (14,15, missable, needed for Maxie Wobbuffet / Lavaridge Chandelure) is only taken through the double: trigger it from the west on (15,12), then walk (16,12)->(16,14)->(15,14)->(15,15), face west, before any map reload (plans/splits/09; user 2026-11-14).'}]
  .map(c => Object.assign(c, {name: c.a + ' & ' + c.b}));
for (const c of COMBINED_DOUBLES) {
  if (!TRAINERS[c.a] || !TRAINERS[c.b]) continue;
  TRAINERS[c.name] = [...TRAINERS[c.a], ...TRAINERS[c.b]].map(e => Object.assign({}, e, {setName: c.name}));
}
const TRAINER_ORDER = Object.keys(TRAINERS).sort((a, b) => TRAINERS[a][0].index - TRAINERS[b][0].index);

// ---------- Trainer Battles.txt metadata (location, [Boss]/[Double] tags, doc move order) ----------
function loadTrainerDoc() {
  const txt = fs.readFileSync(path.join(ROOT, 'data/official/Trainer Battles.txt'), 'utf8').replace(/\r/g, '');
  const lines = txt.split('\n');
  const out = [];
  let loc = null, cur = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l === '------' && lines[i + 2] === '------') { loc = lines[i + 1]; i += 2; cur = null; continue; }
    if (!l.trim()) { cur = null; continue; }
    if (l.trim() === '~') { if (cur) cur.split = cur.mons.length; continue; }
    const m = l.match(/^(.+?) Lv\.(\d+)(?: @([^:]+))?:? ?(.*?) \[([^|\]]*)\|([^\]]*)\]\s*$/);
    if (m && cur) {
      cur.mons.push({species: m[1].trim(), level: +m[2], item: m[3] ? m[3].trim() : '',
        moves: m[4] ? m[4].split(',').map(s => s.trim()).filter(Boolean) : [], nature: m[5], ability: m[6]});
      continue;
    }
    if (!m && !l.startsWith('- ')) {
      const tags = [...l.matchAll(/\[([^\]]+)\]/g)].map(x => x[1]);
      cur = {name: l.replace(/\s*\[[^\]]+\]/g, '').trim(), tags, location: loc, mons: []};
      out.push(cur);
    }
  }
  return out;
}
const TRAINER_DOC = loadTrainerDoc();
for (const c of COMBINED_DOUBLES) {
  const da = TRAINER_DOC.find(d => d.name === c.a), db = TRAINER_DOC.find(d => d.name === c.b);
  if (da && db) TRAINER_DOC.push({name: c.name, tags: ['Double'], location: da.location, mons: [...da.mons, ...db.mons], split: da.mons.length});
}
// Per-trainer field the doc header misses (user 2026-10-07; tracker sheet "Permanent Rain"): the first three R120 South fights are in the rain.
const LOCATION_OVERRIDE = {'Bird Keeper Colin': 'Route 120 (South), permanent Rain', 'Cool Trainer Gian': 'Route 120 (South), permanent Rain',
  'Cool Trainer Jennifer': 'Route 120 (South), permanent Rain',
  // Erratic weather (Routes 129-131; tracker sheet column "Permanent ...", director 2026-10-13): the doc header says only "erratic weather" / "rain" / nothing.
  'Swimmer♂ Reed': 'Route 129, erratic weather, permanent Sun', 'Triathlete Chase': 'Route 129, erratic weather, permanent Sun',
  'Swimmer♀ Tisha': 'Route 129, erratic weather, permanent Rain', 'Swimmer♂ Clarence': 'Route 129, erratic weather, permanent Rain and Electric Terrain',
  'Swimmer♂ Rodney': 'Route 130, permanent Rain', 'Swimmer♀ Katie': 'Route 130, permanent Rain',
  'Swimmer♂ Zappator': 'Route 131, permanent Sun', 'Triathlete Xayah': 'Route 131, permanent Sun', 'Sis And Bro Reli & Ian': 'Route 131, permanent Sun',
  'Swimmer♂ Herman': 'Route 131, permanent Rain',
  // Sootopolis Gym basement (tracker sheet "Permanent Hail"; soot_brianna_pearl agent 2026-10-15): the doc header says only "Sootopolis Gym (1F)".
  'Beauty Bridget': 'Sootopolis Gym (1F), permanent Hail', 'Lass Pearl': 'Sootopolis Gym (1F), permanent Hail', 'Beauty Tiffany': 'Sootopolis Gym (1F), permanent Hail'};
for (const d of TRAINER_DOC) if (LOCATION_OVERRIDE[d.name] && /^(Route 1(20|29|30|31)|Sootopolis Gym)/.test(d.location)) d.location = LOCATION_OVERRIDE[d.name];

// match a calc trainer to its doc entry by party composition
const normSp = s => toID(s.replace(/[_ ]/g, '-').split('-')[0]); // loose: first word of species (calc & doc spell forms differently)
function docEntryFor(tname) {
  const party = TRAINERS[tname];
  if (!party) return null;
  const key = party.map(p => normSp(p.species) + p.set.level).join(',');
  const firstWord = toID(tname.split(' ').slice(-1)[0]);
  const sortedKey = party.map(p => normSp(p.species) + p.set.level).sort().join(',');
  let best = null, loose = null;
  for (const d of TRAINER_DOC) {
    const dk = d.mons.map(m => normSp(m.species) + m.level).join(',');
    if (dk === key) {
      if (toID(d.name).includes(firstWord) || !best) best = d;
    } else if (!loose && d.mons.map(m => normSp(m.species) + m.level).sort().join(',') === sortedKey) {
      loose = d;
    }
  }
  return best || loose;
}

// ---------- Trainer xlsx (newest doc, 2025): battle-type tags [Double] [Boss] [Optional] [Tag Battle] ----------
const XLSX_NAMES = fs.readFileSync(path.join(ROOT, 'data/sheets/Trainer_Battles.tsv'), 'utf8').split('\n')
  .filter(l => l.startsWith('Name\t')).map(l => {
    const full = l.slice(5).trim();
    return {full, name: full.replace(/\s*\[[^\]]+\]/g, '').trim(), tags: [...full.matchAll(/\[([^\]]+)\]/g)].map(x => x[1])};
  });
function xlsxEntry(tname) {
  const words = tname.replace(/#/g, ' ').split(/\s+/).map(w => toID(w)).filter(w => w && w !== 'and');
  const cands = XLSX_NAMES.filter(x => { const id = toID(x.name); return words.every(w => id.includes(w)); });
  return cands.sort((a, b) => a.name.length - b.name.length)[0] || null;
}
const TAG_BATTLES = {
  'Aqua Leader Archie Mt Pyre': 'Tag battle: Archie (6 mons, acts as one side) vs YOU (bring 3) + NPC partner "Trainer Chelle Mt Pyre" (Delcatty/Rhyperior/Venusaur-Mega; Delcatty is a liability -- you want it dead fast). Permanent Tailwind for the AI on Mt Pyre peak.',
  'Magma Leader Maxie Space Center': 'Tag battle: Maxie + "Magma Admin Tabitha Space Center" (two-trainer side) vs YOU + NPC partner "Trainer Steven Space Center" (Dialga/Metagross/Steelix-Mega; Dialga can set Trick Room -- the only player-side TR in the game).',
  'Magma Admin Tabitha Space Center': 'Part of the Maxie & Tabitha tag battle (see Magma Leader Maxie Space Center).',
};
function battleType(tname) {
  // a trainer added from the ROM (W4): the ROM record says single or double
  if (TRAINER_ROM[tname] && TRAINER_ROM[tname].source === 'rom') {
    const d = TRAINER_ROM[tname].double, two = d.length === 2;
    return {kind: two ? 'two-trainer double' : d[0] ? 'true double' : 'single', tags: ['ROM-added'].concat(two || d[0] ? ['Double'] : []), xlsxName: null};
  }
  if (TAG_BATTLES[tname]) return {kind: 'tag', tags: ['Tag Battle', 'Boss'], note: TAG_BATTLES[tname]};
  const x = xlsxEntry(tname);
  const doc = docEntryFor(tname);
  const tags = new Set([...(x ? x.tags : []), ...(doc ? doc.tags : [])]);
  const isDouble = [...tags].some(t => /Double|Tag Battle/i.test(t)) || / & | And /.test(tname) || /Double$/.test(tname);
  let kind = 'single';
  if ([...tags].some(t => /Tag Battle/i.test(t)) || /Mt Pyre$/.test(tname) && /Archie/.test(tname)) kind = 'tag';
  else if (isDouble) kind = / & /.test(tname) || (x && / & /.test(x.name)) ? 'two-trainer double' : 'true double';
  return {kind, tags: [...tags], xlsxName: x ? x.full : null};
}

// ---------- Learnsets / abilities / evolutions (R&B-specific) ----------
function loadLearnsets() {
  const txt = fs.readFileSync(path.join(ROOT, 'data/official/Learnset, Evolution Methods and Abilities.txt'), 'utf8').replace(/\r/g, '');
  const out = {};
  for (const block of txt.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter(Boolean);
    if (!lines.length) continue;
    const e = {name: lines[0].trim(), levelup: [], abilities: [], notes: []};
    for (const l of lines.slice(1)) {
      let m;
      if ((m = l.match(/^Lv\.\s*(\d+)\s+(.+)$/))) e.levelup.push([+m[1], m[2].trim()]);
      else if ((m = l.match(/^(Ability 1|Ability 2|Hidden Ability):\s*(.+)$/))) e.abilities.push(m[2].trim() === 'None' ? null : m[2].trim());
      else e.notes.push(l.trim());
    }
    out[speciesKey(e.name)] = e;
  }
  return out;
}
function speciesKey(name) {
  let n = name.replace(/Galarian/i, '-Galar').replace(/Alolan/i, '-Alola').replace(/Hisuian/i, '-Hisui');
  return toID(n);
}
const LEARNSETS = loadLearnsets();
function learnset(species) {
  const id = toID(species);
  if (LEARNSETS[id]) return LEARNSETS[id];
  if (LEARNSETS[id + 'style']) return LEARNSETS[id + 'style'];   // 'UrshifuRapidStrikeStyle' block (fix 2026-10-12: was falling back to Single-Strike)
  const sp = gen.species.get(id);
  if (sp && sp.baseSpecies && LEARNSETS[toID(sp.baseSpecies)]) return LEARNSETS[toID(sp.baseSpecies)];
  return null;
}

// ---------- RBDex (may8th1995.github.io/RBDex) learnsets incl. TM (M) / tutor (T) / level (L) ----------
let RBDEX = null;
function rbdex() {
  if (RBDEX) return RBDEX;
  const load = f => { const ctx = {exports: {}}; vm.createContext(ctx); vm.runInContext(fs.readFileSync(path.join(ROOT, 'data/rbdex', f), 'utf8'), ctx); return ctx.exports; };
  try { RBDEX = {learnsets: load('learnsets.js').BattleLearnsets, pokedex: load('pokedex.js').BattlePokedex}; } catch (e) { RBDEX = {learnsets: {}, pokedex: {}}; }
  return RBDEX;
}
function tmTutorMoves(species) {
  const L = rbdex().learnsets[toID(species)];
  if (!L || !L.learnset) return null;
  const tm = [], tutor = [], egg = [];
  for (const [mv, how] of Object.entries(L.learnset)) {
    if (how.some(h => h.endsWith('M'))) tm.push(mv);
    if (how.some(h => h.endsWith('T'))) tutor.push(mv);
    if (how.some(h => h.endsWith('E'))) egg.push(mv);
  }
  const nm = id => { const m = dex.moves.get(id); return m && m.exists ? m.name : id; };
  return {tm: tm.map(nm), tutor: tutor.map(nm), egg: egg.map(nm)};
}

// ---------- Encounters (docs/encounters.json, parsed from the official Pokémon Locations xlsx 'Encounter Tables') ----------
let ENC = null;
// Excel turned level ranges like "2-3" into dates ("2021-03-02 00:00:00" = day 2, month 3): map them back (2026-11-08, v2 stress test 3).
const fixLevel = lv => { const m = typeof lv === 'string' && lv.match(/^20\d\d-(\d\d)-(\d\d)/); return m ? `${+m[2]}-${+m[1]}` : lv; };
function encounters() {
  if (!ENC) {
    ENC = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/encounters.json'), 'utf8'));
    for (const data of [ENC.main, ENC.underwater]) for (const ms of Object.values(data || {})) for (const ents of Object.values(ms))
      for (const e of ents) if (Array.isArray(e)) e[1] = fixLevel(e[1]);
  }
  return ENC;
}
function rate(r) { if (!r) return 0; return r.includes('%') ? parseFloat(r) / 100 : parseFloat(r); }
// all members of a species' evolution family (by @pkmn/dex prevo/evos), as IDs; regional forms kept distinct
function family(species) {
  let sp = dex.species.get(species);
  if (!sp || !sp.exists) return [toID(species)];
  while (sp.prevo) sp = dex.species.get(sp.prevo);
  const out = [];
  const walk = s => { out.push(s.id); for (const e of s.evos || []) walk(dex.species.get(e)); };
  walk(sp);
  return out;
}
const ENC_ALIAS = s => { const id = toID(s.replace(/-A$/, '-Alola').replace(/-G$/, '-Galar').replace(/-H$/, '-Hisui').replace(/-BS$/, '-Blue-Striped')); if (dex.species.get(id).exists) return id; const base = toID(s.replace(/-[^-]*$/, '')); return dex.species.get(base).exists ? base : id; }; // unknown form tags (Deerling-W) fall back to the base species (BUG-30)
// Dupe-clause family (user ruling 2026-10-04): the whole national-dex family, regional forms included (Qwilfish = Qwilfish-Hisui = Overqwil,
// Grimer = Grimer-Alola, Voltorb = Voltorb-Hisui). Closure over dex numbers: every form of every number in the family, and their evolutions.
function dupeFamily(species) {
  const ids = new Set(family(species)); let grew = true;
  while (grew) {
    grew = false;
    const nums = new Set([...ids].map(id => dex.species.get(id)).filter(s => s && s.exists).map(s => s.num));
    for (const sp of dex.species.all()) if (nums.has(sp.num) && !ids.has(sp.id)) { for (const f of family(sp.id)) if (!ids.has(f)) { ids.add(f); grew = true; } if (!ids.has(sp.id)) { ids.add(sp.id); grew = true; } }
  }
  return [...ids];
}
// Sub-rooms that belong to an encounter area but are listed under their own name in the tables.
const AREA_EXTRA = {granitecave: ["Steven's Room"]};
function where(species) {
  const fam = new Set(dupeFamily(species));
  const hits = [];
  const E = encounters();
  for (const [tbl, data] of [['main', E.main], ['underwater', E.underwater]]) {
    for (const [loc, methods] of Object.entries(data)) {
      for (const [method, ents] of Object.entries(methods)) {
        const agg = {};
        for (const [r, lv, sp] of ents) { const id = ENC_ALIAS(sp); if (fam.has(id)) { agg[sp] = agg[sp] || {rate: 0, lv}; agg[sp].rate += rate(r); } }
        for (const [sp, v] of Object.entries(agg)) hits.push({loc, method: tbl === 'underwater' ? 'Underwater' : method, species: sp, rate: v.rate, level: v.lv});
      }
    }
  }
  return {family: [...fam], hits};
}

// ---------- Move changes (R&B) ----------
// Sheet spellings that don't match a dex move id (checked 2026-10-02: every other row matches).
const SHEET_TYPOS = {precicipeblades: 'precipiceblades'};
const UNMATCHED_CHANGES = [];
function loadMoveChanges() {
  const tsv = fs.readFileSync(path.join(ROOT, 'data/sheets/Move_Changes.tsv'), 'utf8').split('\n');
  const stats = {}, effects = {};
  for (const l of tsv) {
    const c = l.split('\t');
    if (!c[0] || c[0] === 'Move' || c[0].startsWith('===')) { /* header */ } else {
      const pick = v => (v && v !== 'None' ? v.split('>').pop().trim() : null);
      let id = toID(c[0]);
      id = SHEET_TYPOS[id] || id;
      if (!dex.moves.get(id).exists) UNMATCHED_CHANGES.push(c[0]);
      stats[id] = {bp: pick(c[1]), pp: pick(c[2]), acc: pick(c[3]), chance: pick(c[4]), type: pick(c[5])};
    }
    if (c[7] && c[7] !== 'Move') effects[toID(c[7])] = c[8];
  }
  return {stats, effects};
}
const MOVE_CHANGES = loadMoveChanges();

// ---------- Move data FROM THE ROM (2026-10-10, docs/rom_re/tables/rom_moves.tsv = gBattleMoves 0x083b0c5c, 20 B records) ----------
// ROM_MOVES[dexId] = {romId, effect, power, type, acc, pp, chance, target, priority, split, flags:Set}. moveInfo() takes BP/type/
// accuracy/PP/priority from here (Move_Changes.tsv = these values for its 163 rows; the ROM also has undocumented changes:
// Blast Burn/Rock Tomb/Mud Shot 100% acc, Razor Shell 30%, Defend Order +4 priority Protect, Psychic Fangs/Mat Block 15 PP).
// EFFECT_PLACEHOLDER moves (PLA moves, not in the game) and Z-moves (ROM id >= 779) are ignored.
const ROM_MOVES = {};
const ROM_MOVE_ALIAS = {vicegrip: 'visegrip', hijumpkick: 'highjumpkick', faintattack: 'feintattack', smellingsalt: 'smellingsalts'};
(function loadRomMoves() {
  const rows = fs.readFileSync(path.join(ROOT, 'data/rom/rom_moves.tsv'), 'utf8').trim().split('\n').map(l => l.split('\t'));
  const H = rows.shift();
  for (const r of rows) {
    const o = Object.fromEntries(H.map((h, i) => [h, r[i]]));
    if (!+o.id || +o.id >= 779 || !o.const || o.effect === 'EFFECT_PLACEHOLDER') continue;
    let id = toID(o.const.replace(/^MOVE_/, ''));
    id = ROM_MOVE_ALIAS[id] || id;
    if (!dex.moves.get(id).exists) { id = toID(o.romname); if (!dex.moves.get(id).exists) continue; }
    if (ROM_MOVES[id]) continue;
    ROM_MOVES[id] = {romId: +o.id, effect: o.effect.replace(/^EFFECT_/, ''), power: +o.power, type: o.type, acc: +o.acc, pp: +o.pp,
      chance: +o.chance, target: o.target, priority: +o.priority, split: o.split, flags: new Set((o.flags || '').split(',').filter(Boolean))};
  }
})();
// secondary-effect chance from the ROM only where it is a real chance (0 < c < 100) and the dex has a comparable one;
// the ROM stores 100/0 for effect-driven moves (traps, self-drops, Rapid Spin...), which says nothing about a chance.
function romChance(m, rm) {
  if (!rm || !(rm.chance > 0 && rm.chance < 100)) return null;
  const c = m.secondary ? m.secondary.chance : (m.secondaries && m.secondaries[0] ? m.secondaries[0].chance : undefined);
  return c !== undefined && c !== rm.chance ? rm.chance : null;
}
// R&B BP for the damage engine: ROM power where both the ROM and the calc have a fixed BP (>1) that differs.
function romBP(id, calcBP) {
  const rm = ROM_MOVES[id];
  return rm && rm.power > 1 && calcBP > 1 && rm.power !== calcBP ? rm.power : null;
}
// Sheer Force eligibility = ROM FLAG_SHEER_FORCE_BOOST. The calc boosts any move with `secondaries`; make its data agree with the ROM
// (ROM has no boost on Rapid Spin, Zing Zap, Aura Wheel, Fiery Wrath; calc/dist reads move.secondaries in gen789.js:725 only for this).
for (const mv of gen.moves) {
  const rm = ROM_MOVES[mv.id];
  if (!rm || mv.category === 'Status') continue;
  const sf = rm.flags.has('sheerforce');
  if (!!mv.secondaries !== sf) mv.secondaries = sf ? (mv.secondaries || true) : undefined;
}

// ROM move target (rom_moves.tsv; 2026-10-18 w3/w4 C27): MOVE_TARGET_BOTH 0x8 = both foes ('allAdjacentFoes'), FOES_AND_ALLY 0x20 =
// 'allAdjacent', SELECTED 0x0 = single. Returns the Showdown target the ROM implies when its spread-ness differs from Showdown's
// (Avalanche / Ominous Wind hit both foes, Photon Geyser foes + ally, Heal Block / Core Enforcer single-target), '' = single, null = same.
function romSpreadTarget(m, rm) {
  if (!rm || rm.target === undefined) return null;
  const t = parseInt(rm.target, 16);
  const rom = t === 0x8 ? 'allAdjacentFoes' : t === 0x20 ? 'allAdjacent' : t === 0x0 ? '' : null;
  if (rom === null) return null;
  const sd = ['allAdjacentFoes', 'allAdjacent'].includes(m.target) ? m.target : '';
  return rom === sd ? null : rom;
}

// Human-readable list of R&B stat changes vs vanilla (@pkmn/dex gen8), e.g. "acc 95->100%". Empty string if unchanged.
function rnbDiff(m, info, ch) {
  const out = [];
  const vacc = m.accuracy === true ? 'never-miss' : m.accuracy + '%';
  const nacc = info.accuracy === true ? (m.accuracy === true ? true : 100) : info.accuracy;
  if (nacc !== m.accuracy && !(nacc === 100 && m.accuracy === 100)) out.push(`acc ${vacc}->${nacc === true ? 'never-miss' : nacc + '%'}`);
  if (info.bp !== m.basePower) out.push(`BP ${m.basePower}->${info.bp}`);
  if (info.pp !== m.pp) out.push(`PP ${m.pp}->${info.pp}`);
  if (info.type !== m.type) out.push(`type ${m.type}->${info.type}`);
  if (info.priority !== m.priority) out.push(`priority ${m.priority}->${info.priority}`);
  if (ch.chance) out.push(`effect chance ${ch.chance}`);
  else if (info._romChance !== null) out.push(`effect chance ${m.secondary ? m.secondary.chance : '?'}->${info._romChance}%`);
  return out.join(', ');
}

// Move metadata: @pkmn/dex gen8 structure + R&B numbers from the ROM move table (sheet fallback). Used for AI logic, accuracy, PP.
// memoized: a pure function of the name and RNB_POLTERGEIST_ACC; frozen (its own copies too) so a shared answer can't be changed in place
const MOVEINFO = new Map(), freezeDeep = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) freezeDeep(o[k]); } return o; };
function moveInfo(name) {
  if (typeof name !== 'string') return moveInfo0(name);
  const k = name + (process.env.RNB_POLTERGEIST_ACC ? '\u0001' : '\u0000'); let v = MOVEINFO.get(k);
  if (v === undefined) { v = moveInfo0(name); if (v) { freezeDeep(v.secondary); freezeDeep(v.secondaries); Object.freeze(v); } MOVEINFO.set(k, v); }
  return v;
}
function moveInfo0(name) {
  const m = dex.moves.get(name);
  if (!m || !m.exists) return null;
  const ch = MOVE_CHANGES.stats[m.id] || {};
  const rm = ROM_MOVES[m.id];
  let acc = rm ? (rm.acc === 0 ? true : rm.acc) : (ch.acc ? parseInt(ch.acc) : m.accuracy);
  // ROM bug (rnbmod.js R2 S117): BattleScript_EffectPoltergeist has no accuracycheck, so Poltergeist never misses although its table acc is 90 (RNB_POLTERGEIST_ACC=1 = old)
  const romNoAccCheck = m.id === 'poltergeist' && !process.env.RNB_POLTERGEIST_ACC;
  if (romNoAccCheck) acc = true;
  let neverMiss = m.category !== 'Status' && (romNoAccCheck || (rm ? rm.acc === 0 : m.accuracy === true));   // ROM acc 0 on a damaging move = never-miss (status moves like Recover also have acc 0)
  if (acc === 100) acc = true;
  const rc = romChance(m, rm);
  const chance = ch.chance ? parseInt(ch.chance) : rc;
  let secondary = m.secondary ? JSON.parse(JSON.stringify(m.secondary)) : null;
  if (chance && secondary) secondary.chance = chance;
  // multi-effect moves (Fire/Ice/Thunder Fang: 10% status + 10% flinch) use Showdown's plural `secondaries`
  // (Showdown also mirrors a single `secondary` into `secondaries`; only emit the plural field when there's no singular one)
  let secondaries = m.secondaries && !m.secondary ? JSON.parse(JSON.stringify(m.secondaries)) : null;
  if (chance && secondaries) secondaries.forEach(s => { s.chance = chance; });
  const bp = rm && rm.power > 1 && m.basePower > 1 ? rm.power : (ch.bp ? +ch.bp : m.basePower);
  // typed Hidden Power ("Hidden Power Ice"): the ROM has one Normal-typed Hidden Power entry; the type comes from the IVs, so keep the variant's type
  // (BUG-D13: moveinfo printed "Normal ... type Ice->Normal" while the damage was computed as Ice)
  const type = /^Hidden Power ./.test(m.name) ? m.type : rm && gen.types.get(toID(rm.type)) ? rm.type : (ch.type || m.type);
  const info = {
    id: m.id, name: m.name, type, category: m.category, bp,
    accuracy: acc, neverMiss, pp: rm ? rm.pp : (ch.pp ? +ch.pp : m.pp), priority: rm ? rm.priority : m.priority, critRatio: m.critRatio || 1,
    willCrit: !!m.willCrit, flags: m.flags, target: m.target, secondary, secondaries, self: m.self, selfBoost: m.selfBoost,
    boosts: m.boosts, status: m.status, volatileStatus: m.volatileStatus, multihit: m.multihit,
    drain: m.drain, recoil: m.recoil, heal: m.heal, isSpread: romSpreadTarget(m, rm) !== null ? !!romSpreadTarget(m, rm) : ['allAdjacentFoes', 'allAdjacent'].includes(m.target),
    romEffect: rm ? rm.effect : null, sheerForce: rm ? rm.flags.has('sheerforce') : !!(m.secondary || m.secondaries),
    rnbEffect: MOVE_CHANGES.effects[m.id] || null, _romChance: rc,
  };
  info.rnbChanged = rnbDiff(m, info, ch);
  delete info._romChance;
  return info;
}

// ---------- ROM parity fixes (W4 2026-11-17; tool/parity/data_diff.js finds these, docs/rom_re/tables/rom_*.tsv come from tool/parity/rom_extract.js) ----------
const ROM_SP_NAME = {};   // ROM species id -> calc species name
for (const [id, r] of Object.entries(ROM_SPECIES)) { const s = gen.species.get(id); if (s && ROM_SP_NAME[r.romId] === undefined) ROM_SP_NAME[r.romId] = s.name; }
const ROM_MV_NAME = {};   // ROM move id -> dex move name
for (const [id, r] of Object.entries(ROM_MOVES)) if (ROM_MV_NAME[r.romId] === undefined) ROM_MV_NAME[r.romId] = dex.moves.get(id).name;
function romTsv(f) {
  const p = path.join(ROOT, 'data/rom', f);
  if (!fs.existsSync(p)) return [];
  const rows = fs.readFileSync(p, 'utf8').replace(/\r/g, '').trim().split('\n').map(l => l.split('\t'));
  const H = rows.shift();
  return rows.map(r => Object.fromEntries(H.map((h, i) => [h, r[i]])));
}
const docBlockIs = (ls, sp) => toID(ls.name.replace(/Galarian/i, 'Galar').replace(/Alolan/i, 'Alola').replace(/Hisuian/i, 'Hisui')) === sp.id;
(function romLearnsetFixes() {
  // Level-up moves the doc block lacks (Bayleef Lv40-60) are added from the ROM table; ROM level evolutions that differ from the doc's
  // "Evolves at level N" add a note line (Cyndaquil 14, Totodile 18, Prinplup 36, Quilladin 36).
  const lu = {}; for (const r of romTsv('rom_levelup.tsv')) if (+r.moveId) (lu[+r.speciesId] = lu[+r.speciesId] || []).push([+r.level, +r.moveId]);
  const ev = {}; for (const r of romTsv('rom_evolutions.tsv')) (ev[+r.speciesId] = ev[+r.speciesId] || []).push(r);
  const LV = /^LEVEL/;
  const done = new Set();
  for (const [rid, name] of Object.entries(ROM_SP_NAME)) {
    const sp = gen.species.get(toID(name)), ls = learnset(name);
    if (!sp || !ls || done.has(ls) || !docBlockIs(ls, sp)) continue;
    done.add(ls);
    const have = new Set(ls.levelup.map(([l, m]) => `${l}:${toID(m)}`));
    const add = (lu[rid] || []).filter(([l, m]) => ROM_MV_NAME[m] && !have.has(`${l}:${toID(ROM_MV_NAME[m])}`) && !ls.levelup.some(([l2, m2]) => l2 === l && dex.moves.get(m2).id === toID(ROM_MV_NAME[m])));
    if (add.length) {
      for (const [l, m] of add) ls.levelup.push([l, ROM_MV_NAME[m]]);
      ls.levelup.sort((a, b) => a[0] - b[0]);
      ls.notes.push(`ROM level-up moves missing from the doc (added): ${add.map(([l, m]) => `Lv${l} ${ROM_MV_NAME[m]}`).join(', ')}`);
    }
    const romLv = (ev[rid] || []).filter(e => LV.test(e.methodName));
    const docLv = ls.notes.map(n => n.match(/at level (\d+)/i)).filter(Boolean).map(m => +m[1]);
    const rl = [...new Set(romLv.map(e => +e.param))].sort((a, b) => a - b);
    if (rl.length && rl.join() !== [...new Set(docLv)].sort((a, b) => a - b).join())
      ls.notes.push(`ROM evolution: ${romLv.map(e => `level ${e.param}${e.methodName !== 'LEVEL' ? ' (' + e.methodName + ')' : ''} -> ${ROM_SP_NAME[+e.targetId] || e.target}`).join('; ')} (the ROM is what the game uses; the doc line above differs)`);
  }
})();
(function romTeachableFixes() {
  // TM/HM/tutor moves the ROM teachable list has and RBDex lacks (Bulbasaur Magical Leaf, Charizard Dual Wingbeat, Wailord Heavy Slam,
  // Vivillon Struggle Bug): merged into the RBDex learnset that tmTutorMoves() reads, as '9M' (TM/HM) or '9T' (tutor).
  const orig = rbdex;
  let merged = false;
  rbdex = function () {
    const R = orig();
    if (merged) return R;
    merged = true;
    for (const r of romTsv('rom_teachable.tsv')) {
      const name = ROM_SP_NAME[+r.speciesId], mv = ROM_MV_NAME[+r.moveId];
      if (!name || !mv) continue;
      const L = R.learnsets[toID(name)];
      if (!L || !L.learnset) continue;   // RBDex lists only R&B-obtainable species
      const id = toID(mv), tag = r.how === 'tutor' ? '9T' : '9M';
      const cur = L.learnset[id] || (L.learnset[id] = []);
      if (!cur.some(h => h.endsWith(tag[1]))) cur.push(tag);
    }
    return R;
  };
})();

// ROM trainer data (docs/rom_re/tables/tool_rom_trainers.tsv, written by tool/parity/data_diff.js): every tool trainer's ROM gTrainers id(s)
// and aiFlags (0x27 = standard AI; 0x0 = NO AI, Wally #656: moves picked at random), plus the real fights listed in Trainer Battles.txt
// that the calc data lacks (Wally Mauville, the Jagged Pass Magma Grunt, the reporters, Optionals). Those are built from the ROM party
// (rom_trainer_mons.tsv) and flagged set.romAdded; findTrainer prefers an original entry when a name is ambiguous.
const TRAINER_ROM = {};
(function romTrainers() {
  const map = romTsv('tool_rom_trainers.tsv');
  if (!map.length) return;
  const mons = {}; for (const m of romTsv('rom_trainer_mons.tsv')) (mons[+m.trainer] = mons[+m.trainer] || []).push(m);
  const HP_TYPES = ['Fighting', 'Flying', 'Poison', 'Ground', 'Rock', 'Bug', 'Ghost', 'Steel', 'Fire', 'Water', 'Grass', 'Electric', 'Psychic', 'Ice', 'Dragon', 'Dark'];
  const hpType = iv => HP_TYPES[Math.floor(((iv[0] & 1) + 2 * (iv[1] & 1) + 4 * (iv[2] & 1) + 8 * (iv[3] & 1) + 16 * (iv[4] & 1) + 32 * (iv[5] & 1)) * 15 / 63)];
  const ITEM_FIX = {protectivepad: 'Protective Pads', utilumbrella: 'Utility Umbrella', hdutyboots: 'Heavy-Duty Boots', fightmemory: 'Fighting Memory', terextender: 'Terrain Extender'};
  const item = n => { if (!n) return ''; const g = gen.items.get(toID(ITEM_FIX[toID(n)] || n)); return g ? g.name : n; };
  const K = ['hp', 'at', 'df', 'sp', 'sa', 'sd'];
  for (const r of map) {
    const ids = r.romIds.split(',').map(Number);
    TRAINER_ROM[r.name] = {romIds: ids, aiFlags: r.aiFlags.split(',').map(x => parseInt(x, 16)), double: r.double.split(',').map(Number), source: r.source};
    if (r.source !== 'rom' || TRAINERS[r.name]) continue;
    const party = [];
    for (const id of ids) for (const m of mons[id] || []) {
      const sp = ROM_SP_NAME[+m.speciesId];
      if (!sp) { party.length = 0; break; }
      const iv = m.ivs.split(',').map(Number), ev = m.evs.split(',').map(Number);
      const moves = m.moveIds.split(',').map(Number).filter(Boolean).map(x => ROM_MV_NAME[x] === 'Hidden Power' ? 'Hidden Power ' + hpType(iv) : ROM_MV_NAME[x]).filter(Boolean);
      const ab = gen.abilities.get(toID(m.ability));
      const set = {level: +m.level, ability: ab ? ab.name : m.ability, moves, nature: m.nature === 'RANDOM' ? 'Serious' : m.nature, item: item(m.item),
        ivs: Object.fromEntries(K.map((k, j) => [k, iv[j]])), evs: Object.fromEntries(K.map((k, j) => [k, ev[j]])),
        index: 900000 + id * 8 + +m.slot, romAdded: true, romTrainer: id, randomNature: m.nature === 'RANDOM'};
      party.push({species: sp, set, index: set.index, setName: r.name});
    }
    if (party.length) TRAINERS[r.name] = party;
  }
  TRAINER_ORDER.length = 0;
  TRAINER_ORDER.push(...Object.keys(TRAINERS).sort((a, b) => TRAINERS[a][0].index - TRAINERS[b][0].index));
})();
const isRomAdded = n => !!(TRAINERS[n] && TRAINERS[n][0].set.romAdded);

// ---------- Level caps ----------
const LEVEL_CAPS = [
  ['Route 104 Aqua Grunt', 12], ['Museum Aqua Grunts', 17], ['Leader Brawly', 21], ['Leader Roxanne', 25],
  ['Route 117 Chelle', 32], ['Leader Wattson', 35], ['Cycling Road Rival', 38], ['Leader Norman', 42],
  ['Fallarbor Town Vito', 48], ['Mt. Chimney Maxie', 54], ['Leader Flannery', 57], ['Weather Institute Shelly', 65],
  ['Route 119 Rival', 66], ['Leader Winona', 69], ['Lilycove City Rival', 73], ['Mt. Pyre Archie', 76],
  ['Magma Hideout Maxie', 79], ['Aqua Hideout Matt', 81], ['Leaders Tate & Liza', 85], ['Seafloor Cavern Archie', 89],
  ['Leader Juan', 91], ['Victory Road Vito', 95], ['Champion Wallace', 99],
];

// Magma Hideout final room (Mechanic Changes.txt line 52): permanent Magma Storm on the PLAYER's side (1/8 max HP per turn + trapped).
// Trainer names as in ./rnb trainer: #13, #4teen, #15, Tabitha, Maxie (Magma Hideout versions only). Added 2026-10-09.
const HELL_ROOM = /Magma Hideout ?#(13|14|4teen|15)$|(Tabitha|Maxie) Magma Hideout$/i;

// trainer resolution shared by ./rnb and the sim steppers (BUG-51: step1 rejected the ./rnb key "mike")
function findTrainer(q) {
  if (TRAINERS[q]) return q;
  // BUG-840: runner names for the rival (Brendan, May, 'the rival') resolve to the 'Trainer Rival ...' keys: print the candidates like './rnb trainer Rival'
  if (/^(brendan|may|rival|the rival)$/i.test(String(q).trim()) && !TRAINER_ORDER.some(n => toID(n) === toID(q))) q = 'Trainer Rival';
  const id = toID(q);
  const names = TRAINER_ORDER;
  let hits = names.filter(n => toID(n) === id);
  if (!hits.length) hits = names.filter(n => toID(n).includes(id));
  if (!hits.length) {
    const words = q.toLowerCase().split(/[\s_&+\-]+/).map(toID).filter(Boolean);   // gina_mia, gina-mia, gina+mia (fight-folder style keys; s9 executor)
    hits = names.filter(n => words.every(w => toID(n).includes(w)));
  }
  if (hits.length > 1 && !/[&+]| and /i.test(q)) {   // a bare name still means the single entry, not its combined double (BUG-303)
    const singles = hits.filter(n => !COMBINED_DOUBLES.some(cd => cd.name === n));
    if (singles.length && singles.length < hits.length) hits = singles;
  }
  if (hits.length > 1) {   // BUG-760: a whole-word match beats a substring one ("chelle" must not match "Michelle")
    const qw = q.toLowerCase().split(/[\s_&+\-]+/).map(toID).filter(Boolean);
    const ww = hits.filter(n => { const nw = n.split(/[\s_&+\-]+/).map(toID); return qw.length && qw.every(w => nw.includes(w)); });
    if (ww.length && ww.length < hits.length) hits = ww;
  }
  if (hits.length > 1) {   // W4: a bare name means the original (calc) entry, not a ROM-added one (findTrainer('wally') = Wally VR)
    const orig = hits.filter(n => !isRomAdded(n));
    if (orig.length && orig.length < hits.length) hits = orig;
  }
  if (hits.length === 1) return hits[0];
  if (!hits.length) {   // BUG-760: ledger / ROM display name ("Pokemon Trainer Chelle") -> data key(s) by ROM id
    const ks = ledgerTrainerKeys(q);
    if (ks.length === 1) return ks[0];
    if (ks.length > 1) throw new Error(`"${q}" is ambiguous: ${ks.join(' | ')}. Use the exact key: ${ks.map(h => '"' + h + '"').join(' or ')}`);
  }
  if (!hits.length) throw new Error(`No trainer matches "${q}"` + (/^#?\d+$/.test(String(q).trim()) ? ' (./rnb keys are trainer NAMES; a ROM id like #20 is the ledger id: look its name up with ./rnb trainer <part of the name>, e.g. "Museum #1")' : ''));   // BUG-659
  const exactWord = hits.filter(n => n.toLowerCase().split(/\s+/).includes(q.toLowerCase()));
  if (exactWord.length === 1) return exactWord[0];
  throw new Error(`"${q}" is ambiguous: ${hits.slice(0, 15).join(' | ')}${hits.length > 15 ? ' ...' : ''}. Use the exact key: ${hits.slice(0, 15).map(h => '"' + h + '"').join(' or ')}`);
}

// BUG-760: the ledger / split plans name trainers by ROM class + name ("Pokemon Trainer Chelle", ledger "what" + ROM id #855); map that to the data key by ROM id.
function ledgerTrainerKeys(q) {
  let L;
  try { L = JSON.parse(require('fs').readFileSync(require('path').join(ROOT, 'autonomous/timeline/ledger.json'), 'utf8')); } catch (e) { return []; }
  const esc = String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\+ )' + esc + '(?= \\[| \\(#)[^(]*\\(#(\\d+)', 'i');
  const ids = new Set();
  for (const e of L.entries || []) { const m = e.kind === 'trainer' && re.exec(e.what || ''); if (m) ids.add(+m[1]); }
  const keys = TRAINER_ORDER.filter(n => (TRAINER_ROM[n] && TRAINER_ROM[n].romIds || []).some(i => ids.has(i)));
  return keys;
}

module.exports = {findTrainer, romSpreadTarget, COMBINED_DOUBLES,
  HELL_ROOM,
  encounters, family, dupeFamily, ENC_ALIAS, AREA_EXTRA, where, rbdex, tmTutorMoves, battleType, xlsxEntry, ROOT, calc, gen, dex, toID, SETDEX, TRAINERS, TRAINER_ORDER, TRAINER_DOC, docEntryFor,
  LEARNSETS, ROM_MOVE_ALIAS, learnset, MOVE_CHANGES, TRAINER_ROM, isRomAdded, UNMATCHED_CHANGES, moveInfo, LEVEL_CAPS, ROM_SPECIES, ROM_MOVES, romBP,
};
