#!/usr/bin/env node
// Exports the R&B-patched Showdown dex (exactly what the JS simulator uses: tool/sim/rnbmod.js applied) for the C++ engine.
// Output: engine/data/dex.json (data) + engine/src/ids.h (enums for every id). Re-run after any change to tool/sim/rnbmod.js or calc data.
// usage: tools/node/bin/node engine/gen/export.js
'use strict';
const fs = require('fs'), path = require('path');
for (const k of Object.keys(process.env)) if (k.startsWith('RNB_')) delete process.env[k];   // a rebuild started inside a check inherits that plan's RNB_BOX (the fixture's party is not in it) and any rule switches
const F = require('../js/fixture');
const b = F.makeBattle();   // a real battle: its dex is the patched gen8 dex with every rnbmod change
const dex = b.dex, toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const CB_RE = /^on[A-Z]|^(basePowerCallback|beforeTurnCallback|beforeMoveCallback|damageCallback|durationCallback|priorityChargeCallback)$/;
const NOT_CB = new Set(['onDrive', 'onMemory', 'onPlate', 'onType']);   // item/ability data fields, not events (onType kept below for conditions)
// a callback's Order / SubOrder (also with no callback: onResidualOrder orders a duration's end) or Priority (onTryHitPriority: onTryHit's), not an
// event of its own. onModifyPriority (Gale Wings, Triage, Grassy Glide) and onFractionalPriority (Quick Draw, Stall, Lagging Tail) are events:
// dropped as meta before, so their effects passed the capability check unported
const isMeta = (o, k) => /(SubOrder|Order)$/.test(k) || (/Priority$/.test(k) && k.replace(/Priority$/, '') in o) || k === 'onSwitchInPriority';   // (read with the ability's / item's onStart: switchInPriority below)
function callbacks(o, isCond) {   // every event callback (functions and constant handlers) with its Order / Priority / SubOrder
  const out = {}; const seen = new Set();
  for (let x = o; x && x !== Object.prototype; x = Object.getPrototypeOf(x)) for (const k of Object.getOwnPropertyNames(x)) {
    if (seen.has(k)) continue; seen.add(k);
    if (!CB_RE.test(k) || isMeta(o, k) || (NOT_CB.has(k) && o.effectType !== 'Condition' && !isCond)) continue;
    const v = o[k]; if (v === undefined) continue;
    out[k] = {fn: typeof v === 'function', val: typeof v === 'function' ? undefined : v, order: o[k + 'Order'], priority: o[k + 'Priority'], subOrder: o[k + 'SubOrder']};
  }
  // any other function the R&B layer hangs on the effect (Kee / Maranga Berry's __rnbFire): listed, so the capability check refuses it
  for (const k of Object.keys(o)) if (typeof o[k] === 'function' && !(k in out)) out[k] = {fn: true};
  return out;
}
const FLAGS = ['contact', 'protect', 'mirror', 'punch', 'bite', 'sound', 'powder', 'bypasssub', 'heal', 'defrost', 'pulse', 'slicing', 'wind', 'distance', 'charge',
  'recharge', 'futuremove', 'snatch', 'reflectable', 'nosleeptalk', 'failinstruct', 'cantusetwice', 'dance', 'gravity', 'nonsky', 'mustpressure', 'allyanim', 'metronome', 'noparentalbond', 'bullet', 'pledgecombo', 'failencore', 'failcopycat', 'failmefirst', 'failmimic', 'noassist', 'nosketch'];
const D = F.D;
// callbacks inside a move's secondaries and self (JSON.stringify drops them from those objects): 'secondary.onHit', 'secondary.self.onHit', 'self.onHit'
const subCallbacks = m => { const out = new Set(), fns = (o, pre) => { if (o) for (const k of Object.keys(o)) if (typeof o[k] === 'function') out.add(pre + k); };
  for (const sec of m.secondaries || []) { fns(sec, 'secondary.'); fns(sec.self, 'secondary.self.'); } fns(m.self, 'self.'); return [...out]; };
const moves = {}, species = {}, abilities = {}, items = {}, conditions = {}, types = {};
for (const id of Object.keys(dex.data.Moves)) { const m = dex.moves.get(id); if (!m.exists || m.isZ || m.isMax) continue;
  const rm = D.ROM_MOVES[id];
  moves[id] = {num: m.num, name: m.name, type: m.type, category: m.category, basePower: m.basePower, accuracy: m.accuracy, pp: m.pp, priority: m.priority,
    critRatio: m.critRatio || 1, target: m.target, flags: Object.keys(m.flags).filter(f => m.flags[f]), secondaries: m.secondaries || null, self: m.self || null,
    drain: m.drain || null, recoil: m.recoil || null, multihit: m.multihit || null, status: m.status || '', volatileStatus: m.volatileStatus || '', boosts: m.boosts || null,
    selfBoost: m.selfBoost || null, sideCondition: m.sideCondition || '', slotCondition: m.slotCondition || '', weather: m.weather || '', terrain: m.terrain || '',
    pseudoWeather: m.pseudoWeather || '', forceSwitch: !!m.forceSwitch, selfSwitch: m.selfSwitch || false, selfdestruct: m.selfdestruct || false,
    ohko: m.ohko || false, willCrit: m.willCrit, ignoreImmunity: m.ignoreImmunity, ignoreAbility: !!m.ignoreAbility, ignoreEvasion: !!m.ignoreEvasion,
    ignoreDefensive: !!m.ignoreDefensive, sleepUsable: !!m.sleepUsable, thawsTarget: !!m.thawsTarget, damage: m.damage || null, heal: m.heal || null,
    stallingMove: !!m.stallingMove, breaksProtect: !!m.breaksProtect, tracksTarget: !!m.tracksTarget, smartTarget: !!m.smartTarget, multiaccuracy: !!m.multiaccuracy,
    hasCrashDamage: !!m.hasCrashDamage, struggleRecoil: !!m.struggleRecoil, overrideOffensiveStat: m.overrideOffensiveStat || '', overrideDefensiveStat: m.overrideDefensiveStat || '',
    overrideOffensivePokemon: m.overrideOffensivePokemon || '', overrideDefensivePokemon: m.overrideDefensivePokemon || '', rnbHalved: !!m.rnbHalved,
    romSheerForce: rm ? rm.flags.has('sheerforce') : null, callbacks: callbacks(m), subCallbacks: subCallbacks(m), stealsBoosts: !!m.stealsBoosts, condition: m.condition ? {duration: m.condition.duration, residualOrder: m.condition.onResidualOrder, sideResidualOrder: m.condition.onSideResidualOrder, sideResidualSubOrder: m.condition.onSideResidualSubOrder, callbacks: callbacks(m.condition, true)} : null};
}
// 'recharge' (mustrecharge's onLockMove): not a move of the dex, but the queue holds it as one; no type, category or target (dex.moves.get gives undefined)
moves.recharge = {num: 0, name: 'recharge', type: '', category: 'Special', basePower: 0, accuracy: true, pp: 0, priority: 0, critRatio: 1, target: 'none', flags: [], secondaries: null, self: null, callbacks: {}, subCallbacks: [], condition: null};
for (const id of Object.keys(dex.data.Species)) { const s = dex.species.get(id); if (!s.exists) continue;
  species[id] = {num: s.num, name: s.name, baseSpecies: s.baseSpecies, types: s.types, baseStats: s.baseStats, weighthg: s.weighthg, nfe: !!s.nfe, gender: s.gender || '',
    abilities: s.abilities, callbacks: callbacks(s)}; }
for (const id of Object.keys(dex.data.Abilities)) { const a = dex.abilities.get(id); if (!a.exists) continue;
  abilities[id] = {num: a.num, name: a.name, switchInPriority: a.onSwitchInPriority, flags: Object.keys(a.flags || {}).filter(f => a.flags[f]), callbacks: callbacks(a), condition: a.condition ? callbacks(a.condition) : null}; }
for (const id of Object.keys(dex.data.Items)) { const it = dex.items.get(id); if (!it.exists) continue;
  items[id] = {num: it.num, name: it.name, switchInPriority: it.onSwitchInPriority, isBerry: !!it.isBerry, isGem: !!it.isGem, isChoice: !!it.isChoice, ignoreKlutz: !!it.ignoreKlutz, megaStone: it.megaStone || null,
    naturalGift: it.naturalGift || null, fling: it.fling || null, boosts: it.boosts || null, callbacks: callbacks(it), condition: it.condition ? callbacks(it.condition) : null}; }
for (const name of require('./inert_items')) { const id = name.toLowerCase().replace(/[^a-z0-9]/g, ''); if (!items[id]) items[id] = {num: 0, name, isBerry: false, isGem: false, isChoice: false, ignoreKlutz: false, megaStone: null, naturalGift: null, fling: null, boosts: null, callbacks: {}, condition: null}; }
for (const id of Object.keys(dex.data.Conditions)) { const c = dex.conditions.get(id); if (!c.exists) continue;
  conditions[id] = {name: c.name, effectType: c.effectType, duration: c.duration, counterMax: c.counterMax, residualOrder: c.onResidualOrder, callbacks: callbacks(c)}; }
// an ability's / item's own condition (Unburden, Flash Fire, the Metronome item...): Showdown's dex.conditions.getByID finds it under the ability's / item's id
for (const tb of ['Abilities', 'Items']) for (const id of Object.keys(dex.data[tb])) { const a = dex.data[tb][id]; if (!a || !a.condition || conditions[id] || (dex.data.Moves[id] && dex.data.Moves[id].condition)) continue;
  const c = dex.conditions.getByID(id); if (!c.exists) continue;
  conditions[id] = {name: c.name, effectType: c.effectType, duration: c.duration, counterMax: c.counterMax, residualOrder: c.onResidualOrder, callbacks: callbacks(c)}; }
for (const t of dex.types.all()) { types[t.id] = {name: t.name, damageTaken: t.damageTaken}; }
const natures = {}; for (const n of dex.natures.all()) natures[n.id] = {name: n.name, plus: n.plus || '', minus: n.minus || ''};
const out = {generated: new Date().toISOString(), note: 'R&B-patched gen8 dex from tool/sim (rnbmod.apply), via engine/gen/export.js', sources: require('../js/sources').hash(), moves, species, abilities, items, conditions, types, natures};
const ddir = path.join(__dirname, '..', 'data'); fs.mkdirSync(ddir, {recursive: true});
fs.writeFileSync(path.join(ddir, 'dex.json'), JSON.stringify(out));
// ids.h: one enum per table, alphabetical; 0 = none
const en = (name, pre, keys) => `enum ${name} : uint16_t {\n  ${pre}NONE = 0,\n` + keys.map((k, i) => `  ${pre}${k.toUpperCase()} = ${i + 1},`).join('\n') + `\n  ${pre}COUNT = ${keys.length + 1}\n};\n`;
const sorted = o => Object.keys(o).sort();
const h = `// GENERATED by engine/gen/export.js from the R&B-patched dex. Do not edit.\n#pragma once\n#include <cstdint>\nnamespace rnb {\n` +
  en('MoveId', 'M_', sorted(moves)) + en('SpeciesId', 'S_', sorted(species)) + en('AbilityId', 'A_', sorted(abilities)) + en('ItemId', 'I_', sorted(items)) +
  en('CondId', 'C_', sorted(conditions)) + en('TypeId', 'T_', sorted(types)) + en('NatureId', 'N_', sorted(natures)) + `}\n`;
fs.writeFileSync(path.join(__dirname, '..', 'src', 'ids.h'), h);
const nfn = o => Object.values(o).filter(x => Object.keys(x.callbacks).length).length;
console.log(`dex.json: ${Object.keys(moves).length} moves (${nfn(moves)} with callbacks), ${Object.keys(species).length} species, ${Object.keys(abilities).length} abilities, ` +
  `${Object.keys(items).length} items, ${Object.keys(conditions).length} conditions, ${Object.keys(types).length} types`);
