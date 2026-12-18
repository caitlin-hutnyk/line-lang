// The per-fight capability rule (engine/js/capability.js has the CLI and the survey). No tool/ requires: the caller passes the dex helper D
// (tool/lib/data.js) and the engine addon, so prove.js's engine path uses prove.js's own modules.
'use strict';
// abilities / items that Showdown's core (battle*.js, pokemon.js) or the R&B layer special-case by id instead of through callbacks, minus the ones
// the engine's core paths handle (sheerforce, protectivepads, levitate, guts, gripclaw, bindingband, the ROM accuracy modifiers, earlybird, quickfeet,
// speed items, comatose, insomnia/vitalspirit, intimidate, ejectbutton). Extracted with grep (hasAbility/hasItem/.ability ===/.item ===); see fast_engine.md.
// Dropped once ported, because what is left of them in the core is unreachable in singles: defiant (rnbmod's Intimidate carry needs a second
// target), focussash and sturdy (rnbmod's spread-KO check: doubles; ai.js's Sturdy check is the AI's own), noguard (rnbmod's Memento rule), poisonheal (romAiProbe, which engine runs skip), gluttony (Custap Berry; the pinch
// berries read abilityState.gluttony, ported with Iapapa), hypercutter (rnbmod's Intimidate list: intimidateStart; S224: Strength Sap, refused), airballoon (isGrounded: mons.cpp; S150: no Substitute pop), custapberry (rnbmod S67 / S234 / mid-turn: effects.cpp, events.cpp, flow.cpp), moldbreaker / teravolt / turboblaze (events.cpp suppressingAbility; rnbmod's clauses: Sturdy spread, absorb pre-roll and recoil in moves.cpp; Shield Dust / Ice Face / Strength Sap refused), whiteherb (S84 split: mons.cpp battleBoost; S85 / S240 / Shell Smash: effects.cpp), download (rnbmod S174 pending entry: flow.cpp afterEntry; its Skill Swap / Wandering Spirit leak needs those moves, refused).
const CORE = new Set(('neutralizinggas loadeddice klutz utilityumbrella ultranecroziumz stalwart propellertail powerherb multitype megasol eelevate dancer ' +
  'blunderpolicy adrenalineorb arenatrap asoneglastrier asonespectrier bigroot clearbody competitive cottondown covertcloak disguise ' +
  'ejectpack emergencyexit fullmetalbody iceface liquidooze magicguard magician magnetpull metronome mirrorarmor ' +
  'overcoat pressure rattled redcard ripen runaway safetygoggles shadowtag shellbell shielddust smokeball soulheart ' +
  'symbiosis persistent throatspray truant whitesmoke wimpout').split(' '));
// sets: {species, ability, item, moves, nature} ids; kind: the trainer's battle type
function checkSets(theirs, ours, kind, D, ENG) {
  const all = theirs.concat(ours), out = [];
  // a mega stone holder: the mega's ability is checked too (runMegaEvo is ported; mons.cpp)
  const megaAb = s => { const it = s.item && D.dex.items.get(s.item), sp = D.dex.species.get(s.species); const ma = it && it.megaStone, to = ma && sp && (typeof ma === 'string' ? ma : ma[sp.baseSpecies]);
    const ms = to && D.dex.species.get(to); return ms ? [ms.abilities[0]].map(a => toID(a)) : []; }, toID = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ab = [...new Set(all.map(s => s.ability).concat(all.flatMap(megaAb)))], it = [...new Set(all.map(s => s.item).filter(Boolean))], mv = [...new Set(all.flatMap(s => s.moves))];
  out.push(...ENG.capability(ab, it, mv));
  for (const x of ab.concat(it)) if (CORE.has(x)) out.push((ab.includes(x) ? 'a:' : 'i:') + x + ' core-coded');
  for (const x of ours.concat(theirs)) { const nat = D.gen.natures.get(x.nature || 'hardy'); if (x.item === 'iapapaberry' && nat && nat.minus === 'def') out.push('i:iapapaberry confusing nature (R&B target path)'); }
  return [...new Set(out)];
}
module.exports = {CORE, checkSets};
