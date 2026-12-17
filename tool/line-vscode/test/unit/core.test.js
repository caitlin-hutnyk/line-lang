'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { normalizeLine, locateCases, partyNamesFromLines } = require('../../src/core/lines');
const { locateProblems } = require('../../src/core/problems');
const { parseBox } = require('../../src/core/box');
const { parseTrainer, parseFind } = require('../../src/core/trainer');
const { buildCase, tagsToConditions, tryQuery, insertionPoint } = require('../../src/core/fill');
const { findRoot } = require('../../src/core/root');

const fixture = name => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');
const repoRoot = path.resolve(__dirname, '../../../..');
const brawlyPath = path.join(repoRoot, 'tool/checker/plans/brawly_pair.line');
/** A frozen copy of the committed plan the checker fixtures were recorded from: the live file gets edited, so line numbers there drift. */
const brawlyFixturePath = path.join(__dirname, '..', 'fixtures', 'brawly.line');

test('findRoot walks up to the checkout holding tool/checker/prove', () => {
  assert.equal(findRoot(brawlyPath), repoRoot);
  assert.equal(findRoot(path.dirname(brawlyPath)), repoRoot);
  assert.equal(findRoot('/'), null);
});

test('normalizeLine matches what the checker prints for a case', () => {
  assert.equal(normalizeLine('Togedemaru   any vs Combusken any if first turn -> Fake out   # comment'), 'Togedemaru any vs Combusken any if first turn -> Fake out');
  assert.equal(normalizeLine('# only a comment'), '');
  assert.equal(normalizeLine('live: --start "A=1" # kept'), 'live: --start "A=1" # kept');
});

test('locateCases follows cases when lines move or the checker numbered them differently', () => {
  const lines = fs.readFileSync(brawlyFixturePath, 'utf8').split('\n');
  const report = parseReport(fixture('brawly_prove.txt'));
  const same = locateCases(lines, report.cases);
  assert.deepEqual(same, report.cases.map(row => row.line - 1));

  const shifted = ['# new comment', '# another', ...lines];
  assert.deepEqual(locateCases(shifted, report.cases), report.cases.map(row => row.line + 1));

  const edited = lines.map(line => line.replace('Aqua jet', 'Aqua Jet!'));
  const located = locateCases(edited, report.cases);
  assert.equal(located[located.length - 1], -1);
  assert.equal(located[0], 12);
});

test('locateCases pairs duplicate cases in order', () => {
  const lines = ['A any vs B any -> C', 'x', 'A any vs B any -> C'];
  const rows = [{ line: 1, text: 'A any vs B any -> C' }, { line: 3, text: 'A any vs B any -> C' }];
  assert.deepEqual(locateCases(lines, rows), [0, 2]);
});

test('partyNamesFromLines drops items and mods', () => {
  assert.deepEqual(partyNamesFromLines(['trainer: x', 'party: Araquanid, Kingdra@Sitrus Berry, Mr. Mime{lvl=3,moves=A/B}@Leftovers # c']), ['Araquanid', 'Kingdra', 'Mr. Mime']);
  assert.deepEqual(partyNamesFromLines(['nothing']), []);
});

test('problems: every checker error lands on the word it names', () => {
  const lines = fs.readFileSync(brawlyFixturePath, 'utf8').split('\n');
  const edit = (from, to) => lines.map(line => line.replace(from, to));
  const range = (name, source) => {
    const [problem] = locateProblems(parseReport(fixture(`${name}.txt`)), source);
    return { problem, text: source[problem.line].slice(problem.start, problem.end) };
  };

  assert.equal(range('err_typo_case_mon', edit('Masquerain any vs Kubfu', 'Masquerian any vs Kubfu')).text, 'Masquerian');
  assert.equal(range('err_typo_case_mon', edit('Masquerain any vs Kubfu', 'Masquerian any vs Kubfu')).problem.line, 12);
  assert.equal(range('err_typo_foe', edit('vs Kubfu any', 'vs Kubfoo any')).text, 'Kubfoo');
  assert.equal(range('err_typo_move', edit('-> Gust', '-> Gutt')).text, 'Gutt');
  assert.equal(range('err_bad_cond', edit('Combusken full ->', 'Combusken full if wibble ->')).text, 'wibble');
  assert.equal(range('err_bad_switch', edit('switch Togedemaru', 'switch Togedemarou')).text, 'Togedemarou');

  const party = range('err_typo_party', edit('party: Masquerain', 'party: Masquerian'));
  assert.equal(party.text, 'Masquerian');
  assert.equal(party.problem.line, 10);

  const trainer = range('err_bad_trainer', edit('Leader Brawly', 'Leader Brawlyy'));
  assert.equal(trainer.text, 'Leader Brawlyy');
  const box = range('err_bad_box', lines.map(line => line.replace(/^box: .*/, 'box: nope/box.txt')));
  assert.equal(box.text, 'nope/box.txt');

  const garbage = range('err_garbage', edit('Buizel any vs Combusken any -> Aqua jet', 'this is nonsense'));
  assert.equal(garbage.text, 'this is nonsense');
  // an older checker that still wants an `else steer` says so: an error with no line of its own, on the first line of the plan (nothing in the editor looks for a missing one)
  const noElse = range('err_no_else', lines.filter(line => !line.startsWith('else steer')));
  assert.equal(noElse.problem.severity, 'error');
  assert.equal(noElse.problem.message, 'the last case must be: else steer');
  assert.match(lines[noElse.problem.line], /^trainer:/);
});

test('problems: unowned item warning points at the item inside its party entry', () => {
  const lines = ['party: Alpha@Oran Berry, Beta@Choice Band'];
  const report = parseReport('WARNING Beta: Choice Band is not in docs/owned_items.txt\n');
  const [problem] = locateProblems(report, lines);
  assert.equal(problem.severity, 'warning');
  assert.equal(lines[0].slice(problem.start, problem.end), 'Choice Band');
});

test('parseBox reads names, nicknames, items, levels and moves', () => {
  const mons = parseBox(fs.readFileSync(path.join(repoRoot, 'tool/checker/plans/brawly2_order_box.txt'), 'utf8'));
  const grotle = mons.find(mon => mon.species === 'Grotle');
  assert.equal(grotle.level, 21);
  assert.deepEqual(grotle.moves, ['Bite', 'Growl', 'Sand Tomb', 'Razor Leaf']);
  assert.ok(mons.length >= 6);

  const sample = parseBox('Chomper (Garchomp) (M) @ Life Orb\nLevel: 70\n- Earthquake\n- Outrage\n\nMr. Mime (F)\n- Psychic');
  assert.equal(sample[0].species, 'Garchomp');
  assert.equal(sample[0].nickname, 'Chomper');
  assert.equal(sample[0].handle, 'Chomper');
  assert.equal(sample[0].item, 'Life Orb');
  assert.equal(sample[1].species, 'Mr. Mime');
  assert.deepEqual(sample[1].moves, ['Psychic']);
});

test('several foes of one species: the names the checker uses, then the plain name', () => {
  const { foeNamesOf } = require('../../src/core/trainer');
  const { parseSituation } = require('../../src/core/report');
  const { moveCaseAbove } = require('../../src/core/move');
  const mons = (...list) => list.map(([species, level]) => ({ species, level }));
  assert.deepEqual(foeNamesOf(mons(['Luvdisc', 70], ['Luvdisc', 80], ['Luvdisc', 90])), ['Luvdisc Lv70', 'Luvdisc Lv80', 'Luvdisc Lv90', 'Luvdisc']);
  assert.deepEqual(foeNamesOf(mons(['Dratini', 70], ['Kubfu', 70], ['Dratini', 70])), ['Dratini-1', 'Kubfu', 'Dratini-2', 'Dratini']);
  assert.deepEqual(foeNamesOf(mons(['Gyarados', 90], ['Gyarados-Mega', 90])), ['Gyarados-1', 'Gyarados-2', 'Gyarados']);
  assert.deepEqual(foeNamesOf(mons(['Dugtrio', 25], ['Dugtrio-Alola', 25], ['Gyarados-Mega', 30])), ['Dugtrio', 'Dugtrio-Alola', 'Gyarados-Mega']);
  assert.deepEqual(parseSituation('Primarina 6-195 vs Luvdisc Lv80 27-183').foes, [{ name: 'Luvdisc Lv80', hp: '27-183' }]);
  assert.deepEqual(parseSituation('Primarina vs Luvdisc Lv80').foes, [{ name: 'Luvdisc Lv80', hp: '' }]);
  // the plain name above a named one would hide it; the other way round is fine
  assert.equal(moveCaseAbove(['A vs Luvdisc Lv80 -> X', 'A vs Luvdisc -> Y'], 1, 0).ok, false);
  assert.equal(moveCaseAbove(['A vs Luvdisc -> X', 'A vs Luvdisc Lv80 -> Y'], 1, 0).ok, true);
});

test('rnb trainer and rnb find output', () => {
  const trainer = parseTrainer(
    '== Leader Brawly ==  [Dewford Gym] [Boss]  -> SINGLE\n#0 Kubfu Lv20 @Iapapa Berry [Jolly|Inner Focus]\n    60 HP\n#1 Lopunny Lv19 @Eject Button [Jolly|Limber]\n#5 Gyarados-Mega Lv82 @Gyaradosite [Jolly|Mold Breaker]\n'
  );
  assert.equal(trainer.name, 'Leader Brawly');
  assert.equal(trainer.kind, 'SINGLE');
  assert.deepEqual(trainer.mons.map(mon => mon.species), ['Kubfu', 'Lopunny', 'Gyarados-Mega']);
  assert.equal(trainer.mons[0].item, 'Iapapa Berry');

  const found = parseFind('  77  Leader Brawly  -- Dewford Gym Boss  (Kubfu, Lopunny)\n1241  Aqua Admin ShellySeafloorCavern  -- Seafloor Cavern, permanent Aurora Veil   (Tapu Fini, Hawlucha)\n');
  assert.equal(found[0].name, 'Leader Brawly');
  assert.deepEqual(found[0].mons, ['Kubfu', 'Lopunny']);
  assert.equal(found[1].name, 'Aqua Admin ShellySeafloorCavern');
  assert.deepEqual(found[1].mons, ['Tapu Fini', 'Hawlucha']);
});

test('fill: tags become conditions, names become me/foe', () => {
  const sides = { mon: 'Buizel', foe: 'Combusken' };
  assert.deepEqual(tagsToConditions(['send', 'foe spe +4'], sides), { conditions: ['foe spe +4'], ignored: [] });
  assert.deepEqual(tagsToConditions(['web', 'rocks', 'Combusken par', 'Combusken spe +4', 'Buizel atk -1'], sides).conditions, [
    'web',
    'rocks',
    'Combusken par',
    'foe spe +4',
    'me atk -1'
  ]);
  assert.deepEqual(tagsToConditions(['spikes 2', 'toxic spikes'], sides).conditions, ['spikes 2', 'toxic spikes']);
  // doubles: a mon that is not the first on its side keeps its name
  const doubles = tagsToConditions(['Golisopod atk +1', 'Luvdisc Lv80 spe -1'], sides);
  assert.deepEqual(doubles, { conditions: ['Golisopod atk +1', 'Luvdisc Lv80 spe -1'], ignored: [] });
});

test('fill: a steer item plus an option makes a case', () => {
  const report = parseReport(fixture('brawly_prove.txt'));
  const top = report.steer[0];
  assert.equal(buildCase(top, 'switch Togedemaru').text, 'Masquerain 1-42 vs Lopunny full -> switch Togedemaru');
  const sent = report.steer[2];
  assert.equal(buildCase(sent, 'send Lopunny').text, 'Buizel fainted vs Combusken 1-25 if foe spe +4 -> send Lopunny');
  assert.equal(tryQuery(top.sides), 'Masquerain vs Lopunny');

  const doubles = parseReport(fixture('dez_prove.txt')).steer[0];
  assert.equal(tryQuery(doubles.sides), 'Medicham + Conkeldurr vs Perrserker + Raticate-Alola');
});

test('fill: the new case goes after the last line of the plan (no else steer: the language has none)', () => {
  // (the saved plan still has an old `else steer` as its last line: it is just the last line)
  const lines = fs.readFileSync(brawlyPath, 'utf8').split('\n').filter(line => !line.startsWith('else steer'));
  const point = insertionPoint(lines);
  assert.equal(lines[point.line], '');
  assert.equal(point.character, 0);
  assert.deepEqual(insertionPoint(['trainer: x']), { line: 0, character: 10, prefix: '\n', suffix: '\n' });
  assert.deepEqual(insertionPoint(['trainer: x', '']), { line: 1, character: 0, prefix: '', suffix: '\n' });
});

test('block lines inherit the mon of the matchup they hang from', () => {
  const { inheritedOurNames } = require('../../src/core/lines');
  const lines = [
    'Togedemaru any vs Combusken full:',
    '  first turn -> Fake Out',
    'Masquerain 1-20 vs Kubfu -> Gust',
    '  then:',
    '    Grotle vs Kubfu -> Razor Leaf',
    '    me 21+ -> Gust',
    '  then me 1-5 -> switch Grotle'
  ];
  assert.deepEqual(inheritedOurNames(lines, 1), ['Togedemaru']);
  assert.deepEqual(inheritedOurNames(lines, 5), ['Masquerain'], 'skips the then: line, which has no vs');
  assert.deepEqual(inheritedOurNames(lines, 6), ['Masquerain']);
  assert.deepEqual(inheritedOurNames(lines, 0), []);
});

test('completion: actions on a block line use the inherited mon', () => {
  const { completionContext, completionItems } = require('../../src/core/completion');
  const data = {
    boxMons: [{ species: 'Togedemaru', nickname: '', handle: 'Togedemaru', item: '', level: 21, moves: ['Fake Out', 'Spark'] }],
    partyNames: ['Togedemaru'],
    foes: ['Combusken'],
    inheritedOur: ['Togedemaru']
  };
  const text = '  first turn -> ';
  const context = completionContext(text, text.length, data);
  assert.equal(context.kind, 'action');
  const labels = completionItems(context, data).map(item => item.label);
  assert.ok(labels.includes('Fake Out') && labels.includes('Spark'));
});

test('fill: a goal stub plus an action, with or without the send verb already in the stub', () => {
  const plain = { situation: 'x', stub: 'Masquerain 1-42 vs Lopunny -> ', tags: [], sides: null };
  assert.equal(buildCase(plain, 'switch Paras').text, 'Masquerain 1-42 vs Lopunny -> switch Paras');
  assert.equal(buildCase(plain, 'Gust').text, 'Masquerain 1-42 vs Lopunny -> Gust');
  const forced = { situation: 'x', stub: 'Masquerain fainted vs Kubfu 2-42 -> send ', tags: [], sides: null };
  assert.equal(buildCase(forced, 'send Paras').text, 'Masquerain fainted vs Kubfu 2-42 -> send Paras');
  assert.equal(buildCase(forced, 'Paras').text, 'Masquerain fainted vs Kubfu 2-42 -> send Paras');
  const noSpace = { situation: 'x', stub: 'A vs B ->', tags: [], sides: null };
  assert.equal(buildCase(noSpace, 'Gust').text, 'A vs B -> Gust');
});

test('checkerCommand and the dex lookup (rnbCommand) run the scripts on the checkout\'s own Node, the way the sh launchers do (Windows cannot start those)', () => {
  const root = require('../../src/core/root');
  const node = root.nodePath(repoRoot);
  const checker = root.checkerCommand(repoRoot);
  const rnb = root.rnbCommand(repoRoot);
  if (node) {
    assert.equal(checker.command, node);
    assert.deepEqual(checker.args, [path.join(repoRoot, 'tool', 'checker', 'prove_client.js')]);
    assert.equal(rnb.command, node);
    assert.deepEqual(rnb.args, [path.join(repoRoot, 'tool', 'dex.js')]);
  } else if (process.platform === 'win32') {
    assert.equal(checker.command, 'node');
  } else {
    assert.equal(checker.command, path.join(repoRoot, 'tool', 'checker', 'prove'));
  }
});
