'use strict';

/*
 * Auto-add to the party (src/core/party.js, setting line.party.autoAdd): a box mon written on our side and not on the party line goes on
 * the end of it while the party has fewer than 6; foes, a full party, a name still being typed and lines not just edited add nothing.
 * Completion offers the box mons outside the party, each carrying the party edit.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { partyAdditions, partyEdits, megaStoneEdits, appendToParty, ourSegments } = require('../../src/core/party');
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

const megaBox = [
  { species: 'Ampharos', handle: 'Ampharos', moves: ['Discharge', 'Thunderbolt'] },
  { species: 'Ampharos-Mega', handle: 'Ampharos-Mega', moves: ['Discharge', 'Thunderbolt'] },
  { species: 'Togedemaru', handle: 'Togedemaru', moves: ['Spiky Shield', 'Fake Out'] },
  { species: 'Aggron', handle: 'Tank', nickname: 'Tank', moves: ['Iron Head'] },
  { species: 'Charizard', handle: 'Charizard', moves: ['Flamethrower'] },
  { species: 'Slowbro-Galar', handle: 'Slowbro-Galar', moves: ['Surf'] }
];
const partyAfter = (party, ...cases) => {
  const lines = plan(party, ...cases);
  return Object.assign(megaStoneEdits(lines, megaBox, {}), { lines });
};

test('mega: the mon whose move megas gets its stone; doubles by slot, with a target, over several lines', () => {
  assert.deepEqual(partyAfter('Ampharos, Togedemaru', 'Ampharos vs A -> Discharge mega').edits, [{ line: 2, text: 'party: Ampharos@Ampharosite, Togedemaru' }]);
  assert.equal(partyAfter('Togedemaru@Oran Berry, Ampharos   # six', 'Togedemaru + Ampharos 74+ vs A + B', '  -> Spiky Shield | Thunderbolt > B mega').edits[0].text, 'party: Togedemaru@Oran Berry, Ampharos@Ampharosite   # six');
  assert.equal(partyAfter('Ampharos{hp=50}, Togedemaru', 'Ampharos + Togedemaru vs A + B -> Discharge mega | Spiky Shield').edits[0].text, 'party: Ampharos@Ampharosite{hp=50}, Togedemaru');
  assert.equal(partyAfter('Tank', 'Aggron vs A -> Iron Head mega').edits[0].text, 'party: Tank@Aggronite');
  // a block line and an if line take the mon of the matchup above them
  assert.equal(partyAfter('Ampharos', 'Ampharos vs A:', '  first turn -> Discharge mega').edits[0].text, 'party: Ampharos@Ampharosite');
  // a party over two lines
  const two = ['trainer: X', 'party: Togedemaru,', '  Ampharos, Charizard', '', 'Ampharos vs A -> Discharge mega'];
  assert.deepEqual(megaStoneEdits(two, megaBox).edits, [{ line: 2, text: '  Ampharos@Ampharosite, Charizard' }]);
});

test('mega: nothing for a plain move, the wrong mon, a regional form, a stone already held or an edit elsewhere', () => {
  const none = (party, line, options) => assert.deepEqual(megaStoneEdits(plan(party, line), megaBox, options).edits, []);
  none('Ampharos', 'Ampharos vs A -> Discharge');
  none('Ampharos', 'Ampharos vs A -> Iron Head mega');
  none('Togedemaru', 'Togedemaru vs A -> Fake Out mega');
  none('Slowbro-Galar', 'Slowbro-Galar vs A -> Surf mega');
  none('Ampharos@ampharosite', 'Ampharos vs A -> Discharge mega');
  none('Charizard@Charizardite Y', 'Charizard vs A -> Flamethrower mega');
  none('Ampharos', 'Ampharos vs A -> Discharge mega', { onlyLines: [1] });
});

test('mega: another item is replaced only as mega is typed; two stones are left to the user', () => {
  const text = 'Ampharos vs A -> Discharge mega', lines = plan('Ampharos@Sitrus Berry{hp=50}, Togedemaru', text);
  assert.deepEqual(megaStoneEdits(lines, megaBox, {}).edits, []);
  assert.deepEqual(megaStoneEdits(lines, megaBox, { typed: [{ line: 4, character: 8 }] }).edits, []);
  const swapped = megaStoneEdits(lines, megaBox, { typed: [{ line: 4, character: text.length }] });
  assert.equal(swapped.edits[0].text, 'party: Ampharos@Ampharosite{hp=50}, Togedemaru');
  assert.deepEqual(swapped.given, [{ mon: 'Ampharos', item: 'Ampharosite', was: 'Sitrus Berry' }]);
  const fire = 'Charizard vs A -> Flamethrower mega', two = megaStoneEdits(plan('Charizard', fire), megaBox, { typed: [{ line: 4, character: fire.length }] });
  assert.deepEqual([two.edits, two.unclear], [[], [{ mon: 'Charizard', stones: ['Charizardite X', 'Charizardite Y'] }]]);
});

test('mega: a mon not in the party yet is added with its stone in one edit', () => {
  const result = partyEdits(plan('Togedemaru', 'Ampharos vs A -> Discharge mega'), megaBox);
  assert.deepEqual(result.edits, [{ line: 2, text: 'party: Togedemaru, Ampharos@Ampharosite' }]);
  assert.deepEqual(result.added, ['Ampharos']);
});

test('mega: completion offers it after a move of a mon that has a stone', () => {
  const data = { boxMons: megaBox, foes: ['Seaking'], partyNames: ['Ampharos', 'Togedemaru'] };
  const labels = text => completionItems(completionContext(text, text.length, data), data).map(entry => entry.label);
  assert.deepEqual(labels('Ampharos vs Seaking -> Discharge m'), ['mega']);
  assert.deepEqual(labels('Ampharos + Togedemaru vs Seaking + Seaking -> Thunderbolt > Seaking me'), ['mega']);
  assert.ok(!labels('Togedemaru vs Seaking -> Fake Out m').includes('mega'));
});

test('mega: the stones are the ones in the game', () => {
  const fs = require('node:fs');
  const { STONES } = require('../../src/core/mega');
  const id = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const rows = fs.readFileSync(require('node:path').join(__dirname, '../../../../data/rom/rom_items.tsv'), 'utf8').split('\n').filter(row => row.includes('HOLD_EFFECT_MEGA_STONE'));
  assert.deepEqual(Object.values(STONES).flat().map(id).sort(), rows.map(row => id(row.split('\t')[2])).sort());
});

test('mega: typing it in the editor changes the party line (src/auto-party.js)', async () => {
  const Module = require('node:module');
  const edits = [], said = [];
  const vscode = {
    TextDocumentChangeReason: { Undo: 1, Redo: 2 },
    Range: class { constructor(...at) { this.at = at; } },
    WorkspaceEdit: class { constructor() { this.list = []; } replace(uri, range, text) { this.list.push([...range.at, text]); } },
    workspace: { applyEdit: async edit => edits.push(...edit.list) },
    window: { visibleTextEditors: [], setStatusBarMessage: text => said.push(text) }
  };
  const load = Module._load;
  Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
  let AutoParty;
  try { delete require.cache[require.resolve('../../src/auto-party')]; ({ AutoParty } = require('../../src/auto-party')); } finally { Module._load = load; }
  const auto = new AutoParty({ rootFor: () => '/' }, { boxMons: () => megaBox }, () => true);
  const lines = plan('Ampharos@Sitrus Berry', 'Ampharos vs A -> Discharge mega');
  const document = { uri: { fsPath: '/x.line', toString: () => 'x' }, getText: () => lines.join('\n') };
  const at = lines[4].length - 1;
  auto.onChange({ document, contentChanges: [{ text: 'a', range: { start: { line: 4, character: at }, end: { line: 4, character: at } } }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(edits, [[2, 0, 2, lines[2].length, 'party: Ampharos@Ampharosite']]);
  assert.deepEqual(said, ['Line: gave Ampharos Ampharosite in place of Sitrus Berry']);
});

test('mega: before or after the target, and before the mon a pivot brings in', () => {
  for (const action of ['Discharge mega > B', 'Discharge > B mega', 'Discharge mega > B to C', 'Discharge > B mega to C', 'Discharge mega to C']) {
    assert.match(partyAfter('Ampharos, Togedemaru', `Ampharos + Togedemaru vs A + B -> ${action} | Fake Out`).edits[0].text, /Ampharos@Ampharosite/, action);
  }
  assert.deepEqual(partyAfter('Ampharos, Togedemaru', 'Ampharos + Togedemaru vs A + B -> Discharge > B | Fake Out').edits, []);
});

test('completion after a move with mega: its target, `to`, and who comes in', () => {
  const { completionContext } = require('../../src/core/completion');
  const data = { boxMons: [{ species: 'Beedrill', handle: 'Beedrill', nickname: '', item: '', level: 1, moves: ['U-turn'] }], partyNames: ['Beedrill', 'Roserade'], foes: ['Perrserker', 'Meowstic'] };
  const kind = action => { const text = `Beedrill vs Meowstic -> ${action}`; const found = completionContext(text, text.length, data); return `${found.kind}:${found.partial}`; };
  // ("U-turn > Me" offered the word mega instead of Meowstic: the > was read as part of the move)
  assert.equal(kind('U-turn > Me'), 'move-target:Me');
  assert.equal(kind('U-turn > Meowstic me'), 'mega-word:me');
  for (const [mega, without] of [['U-turn mega > Me', 'U-turn > Me'], ['U-turn mega > Meowstic t', 'U-turn > Meowstic t'], ['U-turn > Meowstic mega t', 'U-turn > Meowstic t'],
    ['U-turn mega > Meowstic to Ro', 'U-turn > Meowstic to Ro'], ['U-turn > Meowstic mega to Ro', 'U-turn > Meowstic to Ro'], ['U-turn mega to Ro', 'U-turn to Ro'], ['U-turn mega t', 'U-turn t']]) assert.equal(kind(mega), kind(without), mega);
});

test('tag battles: the partner\'s mons are not added to the party, three at most, and completion offers them', () => {
  const { tagOf } = require('../../src/core/trainer');
  const checker = require('../../../checker/line');
  for (const name of ['Aqua Leader Archie Mt Pyre', 'Magma Leader Maxie Space Center', 'Magma Admin Tabitha Space Center', 'Leader Brawly']) {
    const mine = tagOf(name), theirs = checker.tagOf(name);
    assert.deepEqual(mine && { partner: mine.partner, mons: mine.mons }, theirs);
  }
  const tagBox = [...box, { species: 'Rhyperior', handle: 'Rhyperior', moves: ['Earthquake'] }];
  const lines = ['trainer: Aqua Leader Archie Mt Pyre', 'party: Togedemaru', '', 'Togedemaru + Rhyperior vs any + any -> switch Ampharos', 'Grotle vs any + any -> switch Hariyama'];
  assert.deepEqual(partyAdditions(lines, tagBox).added, ['Ampharos', 'Groot']);
  const data = { boxMons: tagBox, partyNames: ['Togedemaru', 'Rhyperior'], foes: ['Urshifu-Rapid-Strike'], tag: tagOf('Aqua Leader Archie Mt Pyre') };
  const labels = completionItems(completionContext('Togedemaru + ', 13, data), data).map(entry => entry.label);
  for (const name of ['Delcatty', 'Chelle-Rhyperior', 'Venusaur']) assert.ok(labels.includes(name), `${name} in ${labels}`);
});
