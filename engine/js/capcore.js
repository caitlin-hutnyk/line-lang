// The per-fight capability rule (engine/js/capability.js has the CLI and the survey). No tool/ requires: the caller passes the dex helper D
// (tool/lib/data.js) and the engine addon, so prove.js's engine path uses prove.js's own modules.
'use strict';
// abilities / items that Showdown's core (battle*.js, pokemon.js) or the R&B layer special-case by id instead of through callbacks, minus the ones
// the engine's core paths handle (sheerforce, protectivepads, levitate, guts, gripclaw, bindingband, the ROM accuracy modifiers, earlybird, quickfeet,
// speed items, comatose, insomnia/vitalspirit, intimidate, ejectbutton). Extracted with grep (hasAbility/hasItem/.ability ===/.item ===); see fast_engine.md.
// Dropped once ported, because what is left of them in the core is unreachable in singles: defiant (rnbmod's Intimidate carry needs a second
// target), focussash and sturdy (rnbmod's spread-KO check: doubles; ai.js's Sturdy check is the AI's own), noguard (rnbmod's Memento rule), poisonheal (romAiProbe, which engine runs skip), gluttony (Custap Berry; the pinch
// berries read abilityState.gluttony, ported with Iapapa).
const CORE = new Set(('neutralizinggas loadeddice klutz utilityumbrella ultranecroziumz stalwart propellertail prankster powerherb multitype megasol eelevate dancer corrosion ' +
  'blunderpolicy adrenalineorb arenatrap asoneglastrier asonespectrier bigroot clearbody competitive contrary cottondown covertcloak custapberry disguise ' +
  'download ejectpack emergencyexit fullmetalbody hypercutter iceface liquidooze magicguard magician magnetpull metronome mirrorarmor moldbreaker teravolt ' +
  'turboblaze overcoat pressure quickclaw rattled redcard ripen rockhead runaway safetygoggles shadowtag shellbell shielddust skilllink smokeball soulheart ' +
  'symbiosis throatspray truant unnerve whiteherb whitesmoke wimpout airballoon').split(' '));
// sets: {species, ability, item, moves, nature} ids; kind: the trainer's battle type
function checkSets(theirs, ours, kind, D, ENG) {
  const all = theirs.concat(ours), out = [];
  if (/double/i.test(kind)) out.push('doubles');
  for (const s of theirs) if (/-Mega|Mega$/.test(s.species) || /ite$/.test(s.item) && !['eviolite', 'whiteherb'].includes(s.item) && D.gen.items.get(s.item) && D.gen.items.get(s.item).megaStone) out.push('mega ' + s.species);
  const ab = [...new Set(all.map(s => s.ability))], it = [...new Set(all.map(s => s.item).filter(Boolean))], mv = [...new Set(all.flatMap(s => s.moves))];
  out.push(...ENG.capability(ab, it, mv));
  for (const x of ab.concat(it)) if (CORE.has(x)) out.push((ab.includes(x) ? 'a:' : 'i:') + x + ' core-coded');
  for (const x of ours.concat(theirs)) { const nat = D.gen.natures.get(x.nature || 'hardy'); if (x.item === 'iapapaberry' && nat && nat.minus === 'def') out.push('i:iapapaberry confusing nature (R&B target path)'); }
  return [...new Set(out)];
}
module.exports = {CORE, checkSets};
