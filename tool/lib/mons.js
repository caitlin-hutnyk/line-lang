// Building calc Pokemon objects: trainer mons (exactly as the website builds them) and player mons
// from a Showdown export (mGBA lua script output). Also the box file.
'use strict';
const fs = require('fs');
const path = require('path');
const D = require('./data');
const {calc, gen, toID} = D;

const STAT_MAP = {hp: 'hp', at: 'atk', df: 'def', sa: 'spa', sd: 'spd', sp: 'spe'};

// The website strips any item containing "ite" (mega stones) except Eviolite -- we keep the real
// item in `.realItem` for reference but mirror the website for damage.
function calcItem(item) {
  if (!item) return '';
  // (the site's rule also strips White Herb -- harmless for damage, but we keep it so the AI logic sees it)
  return item === 'White Herb' || item === 'Eviolite' || item.indexOf('ite') < 0 ? item : '';
}

function isMegaStone(item) {
  return !!item && item !== 'Eviolite' && /ite( [XY])?$/.test(item);
}

// opts: {curHP, hpPercent, boosts, status, item (override), ability (override), species (override),
//        abilityOn, toxicCounter, level}
function trainerMon(trainerName, idx, opts = {}) {
  const party = D.TRAINERS[trainerName];
  if (!party) throw new Error('Unknown trainer: ' + trainerName);
  const entry = party[idx];
  if (!entry) throw new Error(`${trainerName} has no mon #${idx}`);
  return buildTrainerMon(entry, opts, trainerName);
}

function buildTrainerMon(entry, opts, trainerName) {
  const set = entry.set;
  const ivs = {}, evs = {};
  for (const [k, v] of Object.entries(STAT_MAP)) {
    ivs[v] = set.ivs && set.ivs[k] !== undefined ? set.ivs[k] : 31;
    evs[v] = set.evs && set.evs[k] !== undefined ? set.evs[k] : 0;
  }
  // BUG-336: ivs=/iv.<stat>=/nature= spec modifiers apply to a trainer mon too (an Imposter copy's exact stats), with or without species=
  if (opts.ivs) Object.assign(ivs, opts.ivs);
  if (opts.ivPatch) Object.assign(ivs, opts.ivPatch);
  // Battle Bond (user, 2026-10-06): trainer data lists 'Greninja-Ash', but it starts as plain Greninja and only becomes Ash after it KOs
  // something. Default = pre-transform; pass {species=Greninja-Ash} for the post-KO view.
  // Stance Change (director 2026-10-12, Seafloor Archie): the calc's trainer sets say 'Aegislash-Blade' (bug_list: calc shows the wrong entry form),
  // Trainer Battles.txt says plain 'Aegislash' = ROM SPECIES_AEGISLASH (Shield). It ENTERS in Shield form and turns Blade only when it attacks.
  // Pass {species=Aegislash-Blade} for the view after it has attacked.
  const species = opts.species || (entry.species === 'Greninja-Ash' && set.ability === 'Battle Bond' ? 'Greninja'
    : entry.species === 'Aegislash-Blade' && set.ability === 'Stance Change' ? 'Aegislash-Shield' : entry.species);
  const ability = opts.ability || set.ability;
  const item = opts.item !== undefined ? opts.item : calcItem(set.item);
  const moves = (opts.moves || set.moves).map(m => new calc.Move(gen, m, {ability, item, species}));
  const p = new calc.Pokemon(gen, species, {
    level: opts.level || set.level, ability, abilityOn: !!opts.abilityOn, // toggle abilities (Intimidate/Unburden/Flash Fire...) off by default, like the website
    item, nature: opts.nature || set.nature, ivs, evs, moves, boosts: opts.boosts || {}, status: opts.status || '',
    toxicCounter: opts.toxicCounter || 0,
  });
  applyHP(p, opts);
  p.meta = {side: 'ai', trainer: trainerName, index: entry.index, slot: null, realItem: set.item || '', docMoves: set.moves};
  // Shields Down (ROM 2026-10-10): the game's SPECIES_MINIOR is the METEOR form (60/60/100/60/60/100); it becomes Core (the calc's
  // 'Minior') only at <= 1/2 HP. The trainer data says 'Minior' (= calc Core). Swimmer Dean's Minior. Pass {species=Minior} to force Core.
  if (!opts.species && species === 'Minior' && ability === 'Shields Down' && p.curHP() > Math.floor(p.maxHP() / 2)) {
    const q = buildTrainerMon(entry, Object.assign({}, opts, {species: 'Minior-Meteor'}), trainerName);
    return q;
  }
  return p;
}

// The AI calcs megas as their base form (with the base form's ability) until they actually mega evolve.
function baseFormOf(p) {
  const sp = gen.species.get(toID(p.name));
  if (!sp || !/-Mega|-Primal/.test(p.name)) return null;
  const baseName = sp.baseSpecies;
  const ls = D.learnset(baseName);
  const baseSp = gen.species.get(toID(baseName));
  let abilities = ls ? ls.abilities.filter(Boolean) : Object.values(baseSp.abilities || {});
  // The trainer doc lists the BASE form's ability for megas -- that is what the AI calcs with before mega evolving.
  let docAbility = null;
  if (p.meta && p.meta.trainer) {
    const doc = D.docEntryFor(p.meta.trainer);
    const i = D.TRAINERS[p.meta.trainer].findIndex(e => e.index === p.meta.index);
    if (doc && doc.mons[i]) docAbility = doc.mons[i].ability;
  }
  if (docAbility) abilities = [docAbility, ...abilities.filter(a => a !== docAbility)];
  return {species: baseName, abilities, docAbility};
}

// Fix 2026-10-06 (w_colin): the calc's Pokemon.clone() deep-extends the ORIGINAL species with the override, which merges arrays
// index-wise: ['Fire','Flying'] + ['Flying'] -> ['Flying','Flying'] (Rock/Ice 4x into a Burn-Up Charizard). Re-apply the types on every clone.
function setTypes(p, ty) {
  p.species.types = ty.slice(); p.types = ty.slice();
  const orig = p.clone;
  p.clone = function () { const c = orig.call(this); setTypes(c, ty); return c; };
}

function applyHP(p, opts) {
  if (opts.types) setTypes(p, opts.types.slice());   // types=???  (Burn Up typeless, Soak Water...)
  if (opts.curHP !== undefined) p.originalCurHP = Math.max(0, Math.min(p.maxHP(), opts.curHP));
  else if (opts.hpPercent !== undefined) p.originalCurHP = Math.floor(p.maxHP() * opts.hpPercent / 100);
}

// ---------- Showdown import ----------
function parseShowdown(text) {
  const mons = [];
  // BUG-823: a blank line INSIDE a set must not split the mon: a block that opens with a set-detail line continues the previous mon
  const blocks = [];
  for (const b of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const first = b.split('\n').map(l => l.trim()).filter(Boolean)[0] || '';
    if (blocks.length && /^(- |Ability:|Level:|IVs:|EVs:|Shiny:|Happiness:|Tera Type:|\w+ Nature\b)/.test(first)) blocks[blocks.length - 1] += '\n' + b; else blocks.push(b);
  }
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const m = {moves: [], ivs: {hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31}, level: 100, nature: 'Serious', item: '', ability: ''};
    let head = lines[0];
    const at = head.split(' @ ');
    if (at[1]) m.item = at[1].trim();
    head = at[0].trim();
    const gm = head.match(/\s*\(([MF])\)$/);   // BUG-283: Showdown gender tag
    if (gm) { m.gender = gm[1]; head = head.slice(0, gm.index).trim(); }
    const nick = head.match(/^(.*)\s+\(([^)]+)\)$/);
    if (nick && gen.species.get(toID(nick[2]))) { m.nickname = nick[1]; m.species = nick[2]; } else m.species = head.replace(/\s*\([MF]\)$/, '');
    for (const l of lines.slice(1)) {
      let r;
      if ((r = l.match(/^Ability:\s*(.+)$/))) m.ability = r[1].trim();
      else if ((r = l.match(/^Level:\s*(\d+)/))) m.level = +r[1];
      else if ((r = l.match(/^(\w+) Nature/))) m.nature = r[1];
      else if ((r = l.match(/^IVs:\s*(.+)$/))) {
        for (const part of r[1].split('/')) {
          const [v, s] = part.trim().split(/\s+/);
          const key = {HP: 'hp', Atk: 'atk', Def: 'def', SpA: 'spa', SpD: 'spd', Spe: 'spe'}[s];
          if (key) m.ivs[key] = +v;
        }
      } else if (l.startsWith('- ')) m.moves.push(l.slice(2).trim().replace(/\[(\w+)\]/, '$1'));
    }
    mons.push(m);
  }
  return mons;
}

const BOX_FILE = path.join(D.ROOT, 'box', 'box.txt');
function loadBox(file = process.env.RNB_BOX || BOX_FILE) {
  if (!fs.existsSync(file)) return [];
  const mons = parseShowdown(fs.readFileSync(file, 'utf8'));
  // unique handles: nickname or species (+ #n for dupes)
  const seen = {};
  for (const m of mons) {
    const base = m.nickname || m.species;
    seen[base] = (seen[base] || 0) + 1;
    m.handle = seen[base] > 1 ? `${base}#${seen[base]}` : base;
  }
  return mons;
}

// Build a player Pokemon from a parsed set. By default items are REMOVED (the lua export includes held
// items; FAQ: "remove all items first"). Pass opts.item to equip something for the calc.
function playerMon(set, opts = {}) {
  const species = opts.species || set.species;
  const ability = opts.ability || set.ability;
  const item = opts.item !== undefined ? opts.item : '';
  const evs = {hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0};
  const moveNames = opts.moves || set.moves;
  const moves = moveNames.map(mv => new calc.Move(gen, mv, {ability, item, species}));
  const p = new calc.Pokemon(gen, species, {
    level: opts.level || set.level, ability, abilityOn: !!opts.abilityOn, // toggle abilities (Intimidate/Unburden/Flash Fire...) off by default, like the website
    item, nature: set.nature, ivs: set.ivs, evs, moves, boosts: opts.boosts || {}, status: opts.status || '',
    toxicCounter: opts.toxicCounter || 0,
  });
  applyHP(p, opts);
  p.meta = {side: 'player', handle: set.handle || set.species, set};
  return p;
}

function findInBox(box, name) {
  const id = toID(name);
  return box.find(m => toID(m.handle) === id) || box.find(m => toID(m.species) === id) ||
    box.find(m => toID(m.handle).startsWith(id) || toID(m.species).startsWith(id));
}

// copy a calc Pokemon with modifications {curHP, hpPercent, boosts (merged), status, item, ability, abilityOn, species}
function withState(p, ch = {}) {
  const species = ch.species || p.name;
  const item = ch.item !== undefined ? ch.item : p.item;
  const ability = ch.ability || p.ability;
  const moves = ch.species || ch.item !== undefined || ch.ability
    ? p.moves.map(m => new calc.Move(gen, m.name, {ability, item, species}))
    : p.moves.slice();
  const q = new calc.Pokemon(gen, species, {
    level: p.level, ability, abilityOn: ch.abilityOn !== undefined ? ch.abilityOn : p.abilityOn,
    item, gender: p.gender, nature: p.nature, ivs: Object.assign({}, p.ivs), evs: Object.assign({}, p.evs),
    boosts: Object.assign({}, p.boosts, ch.boosts || {}), status: ch.status !== undefined ? ch.status : p.status,
    toxicCounter: ch.toxicCounter !== undefined ? ch.toxicCounter : p.toxicCounter, moves,
    overrides: ch.species ? undefined : p.species,
  });
  if (ch.curHP !== undefined) q.originalCurHP = Math.max(0, Math.min(q.maxHP(), ch.curHP));
  else if (ch.hpPercent !== undefined) q.originalCurHP = Math.floor(q.maxHP() * ch.hpPercent / 100);
  else q.originalCurHP = Math.min(p.originalCurHP, q.maxHP());
  // BUG-588: a type change (Burn Up / Double Shock lose a type) survives later withState copies; ch.types sets it, ch.types=null restores the species' own
  const ty = ch.types === null ? null : (ch.types || p.__ty || null);
  if (ty && !ch.species) { setTypes(q, ty); q.__ty = ty.slice(); }
  q.meta = Object.assign({}, p.meta);
  return q;
}

module.exports = {trainerMon, buildTrainerMon, playerMon, parseShowdown, loadBox, findInBox, BOX_FILE, withState, baseFormOf, calcItem, isMegaStone};
