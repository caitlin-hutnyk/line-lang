'use strict';

/*
 * Auto-add to the party (src/core/party.js, setting line.party.autoAdd): a box mon written on our side and not on the party line goes on
 * the end of it while the party has fewer than 6; foes, a full party, a name still being typed and lines not just edited add nothing.
 * Completion offers the box mons outside the party, each carrying the party edit.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { partyAdditions, appendToParty, ourSegments } = require('../../src/core/party');
const { completionContext, completionItems } = require('../../src/core/completion');

const box = [
  { species: 'Togedemaru', handle: 'Togedemaru', moves: ['Fake Out', 'Spark'] },
  { species: 'Ampharos', handle: 'Ampharos', moves: ['Shock Wave'] },
  { species: 'Grotle', handle: 'Groot', nickname: 'Groot', moves: ['Mega Drain'] },
  { species: 'Masquerain', handle: 'Masquerain', moves: ['Bug Buzz'] },
  { species: 'Linoone-Galar', handle: 'Linoone-Galar', moves: ['Night Slash'] },
  { species: 'Hariyama', handle: 'Hariyama', moves: ['Vital Throw'] },
  { species: 'Gurdurr', handle: 'Gurdurr', moves: ['Rock Throw'] },
  { species: 'Diggersby', handle: 'Diggersby', moves: ['Dig'] }
];

const plan = (party, ...cases) => ['trainer: School Kid Jerry & Johnson', 'box: tool/checker/plans/early_box.txt', `party: ${party}`, '', ...cases];

test('auto party: our side of vs, switch, send and to add; the foe side does not', () => {
  const lines = plan('Togedemaru@Oran Berry', 'Togedemaru + Grotle vs Masquerain + Sneasel -> Spark > Masquerain | switch Ampharos', 'Togedemaru vs Masquerain -> U-turn to Linoone-Galar');
  const result = partyAdditions(lines, box);
  assert.equal(result.line, 2);
  assert.deepEqual(result.added, ['Groot', 'Ampharos', 'Linoone-Galar']);
  assert.equal(result.text, 'party: Togedemaru@Oran Berry, Groot, Ampharos, Linoone-Galar');
});

test('auto party: start, sacks and save lines are ours; conditions and move targets are not', () => {
  const lines = plan('Togedemaru', 'start: Gurdurr full:brn', 'sacks: Diggersby', 'Togedemaru vs Purugly if Hariyama 1-50 -> Spark > Purugly');
  assert.deepEqual(partyAdditions(lines, box).added, ['Gurdurr', 'Diggersby']);
  assert.deepEqual(ourSegments('  if Hariyama 1-50 -> Spark > Masquerain').map(([, text]) => text), []);
});

test('auto party: stops at 6, skips mons already in (by nickname or species) and keeps the comment', () => {
  const full = plan('Togedemaru, Groot, Ampharos, Hariyama, Gurdurr', 'Togedemaru + Diggersby vs A + B -> Spark > A | switch Masquerain');
  assert.deepEqual(partyAdditions(full, box).added, ['Diggersby']);
  const six = plan('Togedemaru, Groot, Ampharos, Hariyama, Gurdurr, Diggersby', 'Togedemaru vs A -> switch Linoone-Galar');
  assert.equal(partyAdditions(six, box), null);
  const bySpecies = plan('Grotle@Oran Berry   # lead', 'Groot vs A -> switch Ampharos');
  assert.equal(partyAdditions(bySpecies, box).text, 'party: Grotle@Oran Berry, Ampharos   # lead');
});

test('auto party: a name ending at the cursor waits; only the lines just edited count', () => {
  const lines = plan('Togedemaru', 'Togedemaru vs A -> switch Ampharos');
  assert.equal(partyAdditions(lines, box, { cursor: { line: 4, character: lines[4].length } }), null);
  assert.deepEqual(partyAdditions(lines, box, { cursor: { line: 5, character: 0 } }).added, ['Ampharos']);
  assert.equal(partyAdditions(lines, box, { onlyLines: [3] }), null);
  assert.deepEqual(partyAdditions(lines, box, { onlyLines: [4] }).added, ['Ampharos']);
  assert.equal(partyAdditions(['trainer: X', 'Togedemaru vs A -> switch Ampharos'], box), null);
});

test('auto party: an empty party line gets the first mon without a comma', () => {
  assert.equal(appendToParty(['party:'], ['Ampharos']).text, 'party: Ampharos');
  assert.equal(appendToParty(['party: A, '], ['B']).text, 'party: A, B');
});

test('completion: box mons outside the party come after the party, each carrying the party edit', () => {
  const lines = plan('Togedemaru, Hariyama', '');
  const data = { boxMons: box, foes: ['Simipour'], partyNames: ['Togedemaru', 'Hariyama'], outsideParty: box.filter(mon => !['Togedemaru', 'Hariyama'].includes(mon.handle)) };
  const text = 'Togedemaru vs Simipour -> switch ';
  const items = completionItems(completionContext(text, text.length, data), data);
  const labels = items.map(entry => entry.label);
  assert.ok(labels.indexOf('Hariyama') < labels.indexOf('Ampharos'));
  assert.equal(items.find(entry => entry.label === 'Grotle').addsToParty, 'Groot');
  assert.equal(items.find(entry => entry.label === 'Hariyama').addsToParty, undefined);
  assert.equal(appendToParty(lines, ['Groot']).text, 'party: Togedemaru, Hariyama, Groot');
  const lead = completionItems(completionContext('', 0, data), data).map(entry => entry.label);
  assert.ok(lead.length > 0);
});

test('a plan with no box: line gets the mons of the nearest box.txt, as the checker does', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { EditorData } = require('../../src/data');
  const top = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'line-box-'));
  const write = (file, species) => {
    fs.mkdirSync(path.dirname(path.join(top, file)), { recursive: true });
    fs.writeFileSync(path.join(top, file), `${species}\nLevel: 20\n- Tackle\n`);
  };
  write('box/box.txt', 'Grotle');
  write('play/box.txt', 'Ampharos');
  write('play/other.txt', 'Hariyama');
  fs.mkdirSync(path.join(top, 'none'));
  const data = new EditorData();
  const names = (boxPath, directory) => data.boxMons(top, boxPath, path.join(top, directory)).map(mon => mon.species);
  assert.deepEqual(names('', 'play'), ['Ampharos']);
  assert.deepEqual(names('', 'none'), ['Grotle']);
  assert.deepEqual(names('other.txt', 'play'), ['Hariyama']);
  assert.deepEqual(names('nope.txt', 'play'), []);
  fs.rmSync(top, { recursive: true });
});
