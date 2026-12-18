'use strict';

/*
 * Statements over several lines (user, 2026-12-02: long doubles cases scrolled sideways; no semicolons). The editor reads a file the way the
 * checker does (tool/checker/line.js joinLines): a deeper line continues an unfinished statement, or one it starts with -> | > + , vs and.
 * Case numbers, completion, the party line, moving a case and the doubles check all see the whole statement.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { statements, logicalLines, statementPrefix, locateCases, inheritedOurNames, partyNamesFromLines, maskBlocks } = require('../../src/core/lines');
const { completionContext } = require('../../src/core/completion');
const { moveCaseAbove } = require('../../src/core/move');
const { partyAdditions, appendToParty } = require('../../src/core/party');

const DOUBLES = [
  'trainer: X',
  'party: Medicham,',
  '  Golisopod',
  'Medicham full + Golisopod full   # the lead',
  '    vs Perrserker full + Meowstic full',
  '    -> Fake Out > Perrserker',
  '     | First Impression > Meowstic',
  'Medicham + Golisopod vs Perrserker + Meowstic:',
  '  first turn',
  '    -> Fake Out > Perrserker | Leech Life > Meowstic',
  '  -> Close Combat > Perrserker',
  '   | Leech Life > Meowstic'
];

test('statements: the same joins as the checker, on these examples and every .line file in the repository', () => {
  const checker = path.join(__dirname, '..', '..', '..', 'checker', 'line.js');
  const { joinLines } = require(checker);
  const files = [DOUBLES.join('\n')];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.line')) files.push(fs.readFileSync(full, 'utf8'));
    }
  };
  for (const dir of ['tool/checker/plans', 'play', 'v2'].map(d => path.join(__dirname, '..', '..', '..', '..', d))) if (fs.existsSync(dir)) walk(dir);
  assert.ok(files.length > 10, `${files.length} files`);
  for (const text of files) {
    const lines = maskBlocks(text.split('\n'));   // the editor reads every document through maskBlocks (viewmodel.js splitLines)
    const ours = logicalLines(lines).map(line => line.trim()), theirs = joinLines(text).map(line => line.replace(/#.*/, '').trim());
    // the checker keeps a live: line's # and strips comments again after joining; compare the code
    assert.deepStrictEqual(ours.map(line => (/^live:/i.test(line) ? line : line.replace(/#.*/, '').trim())), theirs.map((line, i) => (/^live:/i.test(ours[i]) ? ours[i] : line)));
  }
});

test('statements: where each line starts and ends', () => {
  const { text, start, end } = statements(DOUBLES);
  assert.strictEqual(text[1], 'party: Medicham, Golisopod');
  assert.strictEqual(text[3], 'Medicham full + Golisopod full vs Perrserker full + Meowstic full -> Fake Out > Perrserker | First Impression > Meowstic');
  assert.deepStrictEqual([start[6], end[3]], [3, 6]);
  assert.strictEqual(text[8], '  first turn -> Fake Out > Perrserker | Leech Life > Meowstic');
  assert.strictEqual(text[10], '  -> Close Combat > Perrserker | Leech Life > Meowstic');
  assert.deepStrictEqual(partyNamesFromLines(DOUBLES), ['Medicham', 'Golisopod']);
});

test('case numbers: a report row finds its case on the line the statement starts', () => {
  const rows = [{ line: 4, text: 'Medicham full + Golisopod full vs Perrserker full + Meowstic full -> Fake Out > Perrserker | First Impression > Meowstic' }, { line: 9, text: 'first turn -> Fake Out > Perrserker | Leech Life > Meowstic' }];
  assert.deepStrictEqual(locateCases(DOUBLES, rows), [3, 8]);
});

test('completion: a | line knows it is the second mon\'s action, an -> line the matchup', () => {
  const at = (lines, line, character) => { const p = statementPrefix(lines, line); return completionContext(p.text, character + p.shift, { partyNames: ['Medicham', 'Golisopod'], boxMons: [], foes: [] }); };
  const second = at([...DOUBLES.slice(0, 6), '     | Fi'], 6, 9);
  assert.strictEqual(second.kind, 'action');
  assert.strictEqual(second.ourMon, 'Golisopod');
  assert.strictEqual(statementPrefix([...DOUBLES.slice(0, 6), '     | Fi'], 6).text.endsWith('| Fi'), true);
  const blank = statementPrefix(['Medicham full + Golisopod full', '    '], 1);
  assert.strictEqual(blank.text, 'Medicham full + Golisopod full ');
  assert.deepStrictEqual(inheritedOurNames(DOUBLES, 9), ['Medicham', 'Golisopod']);
});

test('move: a case over several lines moves whole', () => {
  const lines = ['A vs B -> X', 'A vs C', '  -> Y'];
  const result = moveCaseAbove(lines, 1, 0);
  assert.ok(result.ok, result.reason);
  assert.deepStrictEqual([result.startLine, result.endLine], [0, 2]);
  assert.deepStrictEqual(result.lines, ['A vs C', '  -> Y', 'A vs B -> X']);
});

test('party: names on every line of the party, added at the end of its last line; a case over several lines adds its mons', () => {
  const box = ['Medicham', 'Golisopod', 'Torterra'].map(name => ({ species: name, handle: name }));
  const lines = ['party: Medicham,', '  Torterra', 'Medicham full + Golisopod full', '    vs X + Y', '    -> A > X', '     | B > Y'];
  assert.deepStrictEqual(partyAdditions(lines, box), { line: 1, text: '  Torterra, Golisopod', added: ['Golisopod'] });
  assert.strictEqual(partyAdditions(lines, box, { cursor: { line: 2, character: 25 } }), null, 'still typing Golisopod');
  assert.strictEqual(partyAdditions(lines, box, { onlyLines: [4] }).added[0], 'Golisopod', 'an edit on any line of the case reads the case');
  assert.strictEqual(appendToParty(['party: A, B'], ['C']).text, 'party: A, B, C');
});
