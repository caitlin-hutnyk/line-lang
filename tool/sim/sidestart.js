'use strict';
// --start-pside / --start-aside (aliases --pside / --aside) for step1/step2 (BUG-411): side conditions already up when the board is resumed
// (Stealth Rock on OUR side after the AI set it, Spikes, a running screen/Tailwind...). Same item syntax as ./rnb --pside:
//   sr | spikes[=N] | tspikes[=N] | web | reflect[=turns] | lightscreen|ls[=turns] | veil[=turns] | tailwind[=turns]   (comma separated)
// p1 = OUR side (--start-pside), p2 = the AI's side (--start-aside). Applied right after the battle starts, before turn 1's choices.
const KEYS = { sr: 'stealthrock', rocks: 'stealthrock', stealthrock: 'stealthrock', spikes: 'spikes', tspikes: 'toxicspikes', toxicspikes: 'toxicspikes',
  web: 'stickyweb', stickyweb: 'stickyweb', reflect: 'reflect', ls: 'lightscreen', lightscreen: 'lightscreen', veil: 'auroraveil', auroraveil: 'auroraveil', tailwind: 'tailwind', tw: 'tailwind' };
const LAYERED = new Set(['spikes', 'toxicspikes']), TIMED = new Set(['reflect', 'lightscreen', 'auroraveil', 'tailwind']);
function parse(str) {
  const out = [];
  for (const raw of String(str || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const [k, v] = raw.split('='), id = KEYS[String(k).toLowerCase().replace(/[^a-z]/g, '')];
    if (!id) throw new Error(`bad side condition "${raw}" (known: sr, spikes[=N], tspikes[=N], web, reflect[=turns], lightscreen|ls[=turns], veil[=turns], tailwind[=turns])`);
    if (v !== undefined && !/^\d+$/.test(v)) throw new Error(`bad side condition "${raw}": the value after = must be a number`);
    if (v !== undefined && !LAYERED.has(id) && !TIMED.has(id)) throw new Error(`bad side condition "${raw}": ${id} takes no value`);
    out.push({ id, n: v === undefined ? null : +v });
  }
  return out;
}
function apply(battle, sides) {
  const log = [];
  for (const sd of ['p1', 'p2']) {
    const list = (sides && sides[sd]) || []; if (!list.length) continue;
    const side = battle[sd], src = side.active[0] || null, shown = [];
    for (const { id, n } of list) {
      const times = LAYERED.has(id) ? (n || 1) : 1;
      for (let i = 0; i < times; i++) side.addSideCondition(id, src);
      const c = side.sideConditions[id];
      if (!c) throw new Error(`--start-${sd === 'p1' ? 'pside' : 'aside'}: ${id} could not be set`);
      if (TIMED.has(id) && n != null) c.duration = n;
      shown.push(id + (LAYERED.has(id) ? ' x' + (c.layers || times) : TIMED.has(id) ? ' (' + c.duration + ' turns)' : ''));
    }
    log.push(`start (${sd} side): ${shown.join(', ')}`);
  }
  return log;
}
function fromArgs(arg, line) {
  let p, a;
  try { p = parse(arg('start-pside', '') || arg('pside', '')); a = parse(arg('start-aside', '') || arg('aside', '')); } catch (e) { console.log('ERROR ' + e.message); process.exit(2); }
  if (p.length || a.length) line.startSides = { p1: p, p2: a };
}
module.exports = { parse, apply, fromArgs, KEYS };
