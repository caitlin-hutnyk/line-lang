'use strict';

/*
 * One turn of a way in, in words (src/core/turn.js). The wordings are the checker's own (tool/checker/tree.js, sayBeats), taken from real
 * trees of her plans (a4_roxanne, Brawly's), with the events and the AI's picks that came with them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describeTurn, stagesText, hpWords } = require('../../src/core/turn');
const { parseTreeOutput, indexTree, describeStep } = require('../../src/core/tree');
const { foldTags } = require('../../src/core/chips');

const fixtures = path.join(__dirname, '..', 'fixtures');

const names = ['Hitmonlee', 'Linoone-Galar', 'Seadra', 'Octillery', 'Huntail', 'Breloom', 'Bisharp', 'Zygarde-10%', 'Aurorus', 'Carracosta', 'Lunatone', 'Solrock', 'Masquerain', 'Togedemaru', 'Kubfu', 'Lopunny', 'Combusken', 'Mr. Mime'];
const tree = { names, ours: 6, trainer: 'Leader Roxanne', maxhp: names.map(() => 80) };
const side = (name, extra = {}) => ({ mon: names.indexOf(name), name, hp: [80, 80], max: 80, status: '', boosts: {}, ...extra });

/** The turn as the panel says it: lines of words, with the parts that have a tone marked in angle brackets. */
const say = (text, { me = side('Hitmonlee'), foe = side('Solrock'), ai = [], events = [], p = 1, edgeP = 1, forced = false } = {}) => {
  const turn = describeTurn(tree, { me, foe, ai, p, forced }, { text, events, p: edgeP });
  return turn.events.map(event => event.parts.map(part => (part.tone ? `<${part.tone}>${part.text}</${part.tone}>` : part.text)).join(''));
};

test('turn: a move with its damage, a faint and the send-in that follows it are two lines', () => {
  assert.deepEqual(say('Hitmonlee Double Kick 48-60 x2; Bisharp faints; Solrock comes in', { foe: side('Bisharp'), events: ['Bisharp Iron Head', 'Roxanne sends Solrock'] }), [
    'Hitmonlee: Double Kick, 48-60 x2',
    '<faint>Bisharp faints.</faint> Roxanne sends Solrock.'
  ]);
  // the trainer is named as the checker names it in the events; without them, by the tree's trainer
  assert.deepEqual(say('Hitmonlee Low Kick 252-300; Aurorus faints; Zygarde-10% comes in', { foe: side('Aurorus'), events: [] }), ['Hitmonlee: Low Kick, 252-300', '<faint>Aurorus faints.</faint> Roxanne sends Zygarde-10%.']);
  assert.deepEqual(say('Kubfu Mega Punch 17-21; Kubfu faints; Lopunny comes in', { foe: side('Kubfu'), events: ['Brawly sends Lopunny'] }).slice(1), ['<faint>Kubfu faints.</faint> Brawly sends Lopunny.']);
});

test('turn: our switch, our send-in after a faint, and a move that fails', () => {
  assert.deepEqual(say('Linoone-Galar comes in; Solrock Psycho Cut fails'), ['You switch to Linoone-Galar.', 'Solrock: Psycho Cut, fails']);
  assert.deepEqual(say('Octillery faints; Hitmonlee comes in', { me: side('Octillery'), foe: side('Carracosta') }), ['<faint>Octillery faints.</faint> You send Hitmonlee.']);
  // a forced send-in is a turn of its own
  assert.deepEqual(say('Hitmonlee comes in', { me: side('Octillery', { hp: [0, 0] }), foe: side('Carracosta'), forced: true }), ['You send Hitmonlee.']);
  assert.deepEqual(say('Carracosta Ancient Power misses', { foe: side('Carracosta') }), ['Carracosta: Ancient Power, misses']);
});

test('turn: a crit, a stat change that says where the stage ends up, and the damage of a hit that crit among others that did not', () => {
  const foe = side('Solrock', { boosts: { atk: -1 } });
  assert.deepEqual(say('Linoone-Galar Baby-Doll Eyes (Solrock atk -1); Solrock Rock Slide 54-64 crit; Linoone-Galar faints', { me: side('Linoone-Galar'), foe }), [
    'Linoone-Galar: Baby-Doll Eyes, Solrock Atk -2',
    'Solrock: Rock Slide (crit), 54-64',
    '<faint>Linoone-Galar faints.</faint>'
  ]);
  assert.deepEqual(say('Kubfu Mega Punch 10-12, 14-16 crit', { foe: side('Kubfu') }), ['Kubfu: Mega Punch, 10-12, 14-16 (crit)']);
  // the boost of every stat is said once, and as the stages are after it
  assert.deepEqual(say('Lunatone Ancient Power 12-14 (atk +1, def +1, spa +1, spd +1, spe +1)', { foe: side('Lunatone') }), ['Lunatone: Ancient Power, 12-14, +1 all stats']);
  const boosted = side('Lunatone', { boosts: { atk: 1, def: 1, spa: 1, spd: 1, spe: 1 } });
  assert.deepEqual(say('Lunatone Ancient Power 12-14 (atk +1, def +1, spa +1, spd +1, spe +1)', { foe: boosted }), ['Lunatone: Ancient Power, 12-14, +2 all stats']);
  assert.deepEqual(say('Carracosta Octazooka 20-24 (Hitmonlee accuracy -1)', { foe: side('Carracosta') }), ['Carracosta: Octazooka, 20-24, Hitmonlee Accuracy -1']);
  assert.deepEqual(say('Combusken spe +1', { foe: side('Combusken') }), ['Combusken: Speed +1.']);
  assert.deepEqual(say('Combusken Incinerate 36-38 (spe +1)', { foe: side('Combusken') }), ['Combusken: Incinerate, 36-38, Speed +1']);
});

test('turn: the odds of the AI\'s pick are told only when the pick was not certain, as "(84%; Psycho Cut 16%)"', () => {
  const ai = [
    { move: 'Rock Slide', p: 0.84 },
    { move: 'Psycho Cut', p: 0.16 }
  ];
  assert.deepEqual(say('Solrock Rock Slide 13-16', { ai }), ['Solrock: Rock Slide (84%; Psycho Cut 16%), 13-16']);
  assert.deepEqual(say('Solrock Psycho Cut 13-16', { ai }), ['Solrock: Psycho Cut (16%; Rock Slide 84%), 13-16']);
  assert.deepEqual(say('Solrock Rock Slide 13-16', { ai: [{ move: 'Rock Slide', p: 0.995 }] }), ['Solrock: Rock Slide, 13-16']);
  assert.deepEqual(say('Solrock Rock Slide 13-16', { ai: [{ move: 'Rock Slide', p: 0.98 }, { move: 'Psycho Cut', p: 0.02 }] }), ['Solrock: Rock Slide, 13-16'], 'a pick of 97% or more is as good as certain');
  // our own moves are the plan's, not the AI's
  assert.deepEqual(say('Hitmonlee Rock Slide 13-16', { ai }), ['Hitmonlee: Rock Slide, 13-16']);
  // a crit and odds are both said
  assert.deepEqual(say('Solrock Rock Slide 54-64 crit', { ai }), ['Solrock: Rock Slide (crit) (84%; Psycho Cut 16%), 54-64']);
  // the others are the likeliest three of 1% or more
  const many = [
    { move: 'A', p: 0.4 },
    { move: 'B', p: 0.3 },
    { move: 'C', p: 0.2 },
    { move: 'D', p: 0.08 },
    { move: 'E', p: 0.015 },
    { move: 'F', p: 0.005 }
  ];
  assert.deepEqual(say('Solrock A 1-2', { ai: many }), ['Solrock: A (40%; B 30%, C 20%, D 8%), 1-2']);
});

test('turn: a status, what caused it, and what ends it', () => {
  const foe = side('Zygarde-10%');
  assert.deepEqual(say('Breloom comes in; Zygarde-10% Dragon Claw 28-34; Zygarde-10% asleep', { me: side('Hitmonlee'), foe, events: ['Zygarde-10% Dragon Claw', 'Effect Spore sleep'] }), [
    'You switch to Breloom.',
    'Zygarde-10%: Dragon Claw, 28-34',
    'Zygarde-10% falls asleep (Effect Spore).'
  ]);
  assert.deepEqual(say('Togedemaru Spark 25-30; Combusken paralyzed; Combusken cured of par', { foe: side('Combusken'), events: ['Combusken Double Kick', 'Spark paralysis (30%)'] }), [
    'Togedemaru: Spark, 25-30',
    'Combusken is paralyzed (Spark, 30%).',
    'Combusken is cured of paralysis.'
  ]);
  assert.deepEqual(say('Kubfu Zen Headbutt 17-21; Masquerain Oran Berry +10; Masquerain flinches', { foe: side('Kubfu'), events: ['Kubfu Zen Headbutt', 'Zen Headbutt flinch (20%)'] }), [
    'Kubfu: Zen Headbutt, 17-21',
    'Masquerain eats its Oran Berry, +10 HP',
    'Masquerain flinches (Zen Headbutt, 20%).'
  ]);
  assert.deepEqual(say('Zygarde-10% is fully paralyzed; Combusken asleep; Combusken wakes up; Combusken is asleep; Zygarde-10% is frozen; Togedemaru frozen'), [
    'Zygarde-10% is fully paralyzed.',
    'Combusken falls asleep.',
    'Combusken wakes up.',
    'Combusken is asleep.',
    'Zygarde-10% is frozen.',
    'Togedemaru is frozen.'
  ]);
  assert.deepEqual(say('Zygarde-10% poisoned; Zygarde-10% -8 (psn); Zygarde-10% burned; Zygarde-10% badly poisoned', { events: ['Effect Spore poison'] }), [
    'Zygarde-10% is poisoned (Effect Spore).',
    'Zygarde-10% loses 8 HP (poison).',
    'Zygarde-10% is burned.',
    'Zygarde-10% is badly poisoned.'
  ]);
});

test('turn: items, residual damage and drain', () => {
  assert.deepEqual(say('Combusken Double Kick 24; Combusken -7 (Iron Barbs); Togedemaru Oran Berry +10; Togedemaru takes 24', { foe: side('Combusken') }), [
    'Combusken: Double Kick, 24',
    'Combusken loses 7 HP (Iron Barbs).',
    'Togedemaru eats its Oran Berry, +10 HP',
    'Togedemaru takes 24 damage.'
  ]);
  assert.deepEqual(say('Masquerain Quick Attack 6-8 [Lopunny Eject Button]; Combusken comes in', { me: side('Masquerain'), foe: side('Lopunny'), events: ['Lopunny Retaliate', 'Brawly sends Combusken'] }), [
    'Masquerain: Quick Attack, 6-8',
    "Lopunny's Eject Button goes off.",
    'Brawly sends Combusken.'
  ]);
  // a berry that was not eaten (the hit fainted the mon) is not a line of its own
  assert.deepEqual(say('Combusken Incinerate 42 [Togedemaru Oran Berry]; Togedemaru faints; Combusken spe +1', { me: side('Togedemaru'), foe: side('Combusken') }), [
    'Combusken: Incinerate, 42',
    '<faint>Togedemaru faints.</faint>',
    'Combusken: Speed +1.'
  ]);
  assert.deepEqual(say('Lopunny Drain Punch 20-24; Lopunny drain +10; Lopunny Leftovers +5', { foe: side('Lopunny') }), ['Lopunny: Drain Punch, 20-24', 'Lopunny drains 10 HP.', 'Lopunny regains 5 HP (Leftovers).']);
});

test('turn: moves with no damage, a mon whose name has a space, and wording it does not know', () => {
  assert.deepEqual(say('Breloom Stun Spore; Breloom Stun Spore fails', { me: side('Breloom') }), ['Breloom: Stun Spore', 'Breloom: Stun Spore, fails']);
  assert.deepEqual(say('Mr. Mime Psychic 20-24', { foe: side('Mr. Mime') }), ['Mr. Mime: Psychic, 20-24']);
  // wording that no pattern knows is kept, as a sentence
  assert.deepEqual(say('something odd happens; Hitmonlee is dazzled'), ['Something odd happens.', 'Hitmonlee is dazzled.']);
  assert.deepEqual(say('Hitmonlee must recharge; Solrock loafs around (Truant)'), ['Hitmonlee must recharge.', 'Solrock loafs around (Truant).']);
  assert.deepEqual(say('Hitmonlee must recharge; Solrock can\'t move (taunt)'), ['Hitmonlee must recharge.', "Solrock can't move (taunt)."]);
  assert.deepEqual(say('miss'), ['It misses.']);
  assert.deepEqual(say(''), []);
});

test('turn: the matchup, with HP only when it is not full and states in parentheses; the chance only when it is below 99%', () => {
  const turn = describeTurn(
    tree,
    { me: side('Linoone-Galar', { hp: [39, 45] }), foe: side('Solrock', { boosts: { atk: -1 }, status: 'par' }), ai: [], p: 0.5 },
    { text: 'Solrock Rock Slide 18-22', events: [], p: 0.47 }
  );
  assert.deepEqual(turn.us, { name: 'Linoone-Galar', hp: '39-45 HP', extras: '' });
  assert.deepEqual(turn.them, { name: 'Solrock', hp: '', extras: 'paralyzed, Atk -1' });
  assert.equal(turn.chanceText, '94%');
  assert.equal(describeTurn(tree, { me: side('Seadra'), foe: side('Solrock'), p: 0.5 }, { text: '', p: 0.499 }).chanceText, '', '99.8% is as good as certain');
  assert.equal(describeTurn(tree, { me: side('Seadra'), foe: side('Solrock'), p: 1 }, { text: '', p: 0.0004 }).chanceText, '<0.1%');
  assert.equal(describeTurn(tree, { me: side('Seadra'), foe: side('Solrock'), p: 1 }, { text: '', p: 0.064 }).chanceText, '6.4%');
  assert.equal(hpWords([37, 37], 80), '37 HP');
  assert.equal(hpWords([0, 0], 80), 'fainted');
  assert.equal(hpWords([80, 80], 80), '');
  assert.equal(stagesText([['atk', 1], ['def', 1], ['spa', 1], ['spd', 1], ['spe', 1], ['accuracy', -1]]), '+1 all stats, Accuracy -1');
  assert.equal(stagesText([['atk', -2], ['spa', 1]]), 'Atk -2, Sp. Atk +1');
});

test('turn: on her real plan, the first turns of the way into Carracosta are the ones the coordinator described', () => {
  const real = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'a4_roxanne_tree.json'), 'utf8')).tree;
  const index = indexTree(real);
  // follow the likeliest outcomes from the start for four turns
  const lines = [];
  let node = real.nodes[0];
  for (let turn = 0; turn < 4; turn++) {
    const edge = node.out.map(id => index.edges.get(id)).filter(candidate => candidate && candidate.end === 'turn' && candidate.to && index.nodes.has(candidate.to)).sort((left, right) => right.p - left.p)[0];
    const step = describeStep(index, node, edge, line => line - 1);
    lines.push([step.turn, step.us.name, step.them.name, step.events.map(event => event.parts.map(part => part.text).join(''))]);
    node = index.nodes.get(edge.to);
  }
  assert.deepEqual(lines[0], [1, 'Hitmonlee', 'Bisharp', ['Hitmonlee: Double Kick, 48-60 x2', 'Bisharp faints. Roxanne sends Solrock.']]);
  assert.deepEqual(lines[1], [2, 'Hitmonlee', 'Solrock', ['You switch to Linoone-Galar.', 'Solrock: Psycho Cut, fails']]);
});

test('chips: the boost of every stat is one chip, the others stay', () => {
  assert.deepEqual(foldTags(['Carracosta atk +1', 'Carracosta def +1', 'Carracosta spa +1', 'Carracosta spd +1', 'Carracosta spe +1', 'par', 'Carracosta accuracy -1']), ['Carracosta +1 all stats', 'par', 'Carracosta accuracy -1']);
  assert.deepEqual(foldTags(['foe atk +1', 'foe def +1', 'foe spa +1', 'foe spd +1', 'foe spe +1', 'foe accuracy -1', 'send'], { foe: 'Lunatone' }), ['Lunatone +1 all stats', 'Lunatone accuracy -1', 'send']);
  assert.deepEqual(foldTags(['foe atk +1', 'foe def +2'], { foe: 'Lunatone' }), ['Lunatone atk +1', 'Lunatone def +2'], 'not all five: nothing to fold');
  assert.deepEqual(foldTags(['Lunatone atk +1', 'Lunatone def +1', 'Lunatone spa +1', 'Lunatone spd +1', 'Lunatone spe +2']), ['Lunatone atk +1', 'Lunatone def +1', 'Lunatone spa +1', 'Lunatone spd +1', 'Lunatone spe +2']);
  assert.deepEqual(foldTags([]), []);
});

test('no panel text has an em or en dash', () => {
  const roots = [path.join(__dirname, '..', '..', 'media'), path.join(__dirname, '..', '..', 'src')];
  const files = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|css)$/.test(entry.name)) files.push(full);
    }
  };
  roots.forEach(walk);
  assert.ok(files.length > 20);
  for (const file of files) assert.ok(!/[–—]/.test(fs.readFileSync(file, 'utf8')), `${path.relative(path.join(__dirname, '..', '..'), file)} has an em or en dash`);
});

// what the game says on screen besides hits (user, 2026-12-20): side conditions, weather and field ending, confusion, volatile effects, items
// knocked off (tool/checker/tree.js sayBeats words them; these are its wordings)
test('turn: battle events in the game\'s words', () => {
  assert.deepEqual(say('Solrock Rock Slide 20-24; our Tailwind ends; their Reflect ends; rain ends; Trick Room ends'), [
    'Solrock: Rock Slide, 20-24', 'Your Tailwind ends.', 'Roxanne\'s Reflect ends.', 'The rain stops.', 'Trick Room ends.'
  ]);
  assert.deepEqual(say('Hitmonlee perish count 3 (Perish Body); Hitmonlee perish count 0; Hitmonlee faints'), [
    "Hitmonlee's perish count falls to 3 (Perish Body).", "Hitmonlee's perish count falls to 0.", '<faint>Hitmonlee faints.</faint>'
  ]);
  assert.deepEqual(say('Hitmonlee is confused; Hitmonlee -12 (confusion); Hitmonlee snaps out of confusion; Hitmonlee confused (fatigue)'), [
    'Hitmonlee is confused.', 'Hitmonlee hurts itself in confusion, 12 HP.', 'Hitmonlee snaps out of confusion.', 'Hitmonlee becomes confused (fatigue).'
  ]);
  assert.deepEqual(say('Hitmonlee Knock Off 30-36 [Solrock Starf Berry lost]; Solrock Encore starts; Solrock Encore ends; Solrock Substitute starts; Solrock Substitute ends'), [
    'Hitmonlee: Knock Off, 30-36', 'Knock Off removes Solrock\'s Starf Berry.', 'Solrock must repeat its move (Encore).', 'Solrock\'s Encore ends.', 'Solrock puts up a substitute.', 'Solrock\'s substitute fades.'
  ]);
  // leah.line, 2026-12-23: a White Herb that went off after a Baton Pass was not told at all
  assert.deepEqual(say('Solrock White Herb clears its stat drops'), ['Solrock\'s White Herb clears its stat drops.']);
  assert.deepEqual(say('sandstorm starts (Sand Stream); their Stealth Rock cleared (Rapid Spin); Solrock protects itself; Solrock hangs on (Sturdy); Solrock mega evolves; all stat changes are gone'), [
    'A sandstorm kicks up (Sand Stream).', 'Roxanne\'s Stealth Rock is cleared (Rapid Spin).', 'Solrock protects itself.', 'Solrock hangs on with 1 HP (Sturdy).', 'Solrock mega evolves.', 'All stat changes are gone.'
  ]);
  // the hit it hung on from has only a sample's number (its HP - 1): not told (mho2.line, 2026-12-25)
  assert.deepEqual(say('Solrock hangs on (Focus Band); Solrock takes 0'), ['Solrock hangs on with 1 HP (Focus Band).']);
  assert.deepEqual(say('Solrock takes 12'), ['Solrock takes 12 damage.']);
});

/* ---------- the rows the panel lays a turn out in ---------- */

const rowsOf = (text, { me = side('Hitmonlee'), foe = side('Solrock'), ai = [] } = {}) => describeTurn(tree, { me, foe, ai, p: 1 }, { text, events: [], p: 1 }).rows;

test('rows: damage told apart from its move is the move\'s, and small things in a row are one line by mon', () => {
  const rows = rowsOf("Solrock Reflect; Hitmonlee Brick Break; their Reflect ends; Solrock takes 60; Solrock -8 (Recoil); Solrock +5 (Leftovers); Hitmonlee -5 (brn)", { ai: [{ move: 'Reflect', p: 0.6 }, { move: 'Rock Slide', p: 0.4 }] });
  assert.deepEqual(rows.map(row => row.kind), ['move', 'move', 'asides']);
  assert.deepEqual([rows[0].who, rows[0].move, rows[0].damage, rows[0].odds], ['Solrock', 'Reflect', '', '60%; Rock Slide 40%']);
  assert.deepEqual([rows[1].move, rows[1].damage], ['Brick Break', '60']);
  assert.deepEqual(rows[2].notes, [{ who: '', text: 'their Reflect ends' }, { who: 'Solrock', text: '-8 HP (recoil), +5 HP (Leftovers)' }, { who: 'Hitmonlee', text: '-5 HP (burn)' }]);
});

test('rows: who comes in goes with the faint, also after a burn; our switch and the rest of the events keep their mon', () => {
  const [faint, asides] = rowsOf('Bisharp faints; Hitmonlee -5 (brn); Solrock comes in', { foe: side('Bisharp') });
  assert.deepEqual(faint, { kind: 'faint', who: 'Bisharp', ours: false, next: 'Solrock' });
  assert.deepEqual(asides.notes, [{ who: 'Hitmonlee', text: '-5 HP (burn)' }]);
  assert.deepEqual(rowsOf('Seadra comes in; Solrock Rock Slide 54-64 crit; Seadra flinches'), [
    { kind: 'switch', who: 'Seadra', sent: false },
    { kind: 'move', who: 'Solrock', move: 'Rock Slide', damage: '54-64', crit: true, failure: '', odds: '', changes: '' },
    { kind: 'event', who: 'Seadra', text: 'flinches' }
  ]);
});
