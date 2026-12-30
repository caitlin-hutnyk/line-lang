'use strict';

/*
 * Language v2 (branch line-tree-output): `if` lines under a case, helpers (def), matchup blocks, events, -> steer, and
 * on every edge of the tree a `decidedBy`. The two trees are real `prove --tree --json` output of the v2 checker:
 *   brawly_v2_tree.json       the sandbox plan brawly_v2.line (one if line)
 *   brawly_v2_rich_tree.json  brawly_v2_rich.line (if lines with events, a helper, a matchup block, a deliberate -> steer)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, indexTree } = require('../../src/core/tree');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { helpersFromLines, inheritedOurNames } = require('../../src/core/lines');
const { completionContext, completionItems } = require('../../src/core/completion');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');

const load = (treeName, planName) => {
  const parsed = parseTreeOutput(read(treeName));
  assert.equal(parsed.ok, true, parsed.reason);
  return { tree: parsed.tree, index: indexTree(parsed.tree), planText: read(planName) };
};

const simple = load('brawly_v2_tree.json', 'brawly_v2.line');
const rich = load('brawly_v2_rich_tree.json', 'brawly_v2_rich.line');


test('v2 trees: the checker output parses, with helpers and a decidedBy on every edge that goes on', () => {
  assert.equal(simple.tree.schema, 'line-tree/1');
  assert.deepEqual(simple.tree.helpers, []);
  assert.deepEqual(rich.tree.helpers, [{ name: 'lopunny_entry', line: 18, cases: [19, 21, 22] }]);
  for (const { tree } of [simple, rich]) {
    for (const edge of tree.edges) {
      if (edge.end === 'turn') assert.ok(edge.decidedBy && edge.decidedBy.kind, `edge ${edge.id} has no decidedBy`);
      else assert.equal(edge.decidedBy, null);
    }
  }
});

const planFor = ({ tree, planText }) => ({ version: 3, text: planText, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] });
const modelFor = (fixture, lines, extra = {}) => buildViewModel({ fileName: 'x.line', lines, documentVersion: 3, state: { status: 'done', good: planFor(fixture), version: 3, mode: 'tree' }, cursorLine: 0, ...extra });

/** Every outcome row under a node, however deep the user opened the tree. */
test('view model: cases know how they hang (if / then, or a helper)', () => {
  const model = modelFor(rich, splitLines(rich.planText));
  const byLine = line => model.cases.find(entry => entry.line === line - 1);
  assert.equal(byLine(8).keyword, 'if');
  assert.equal(byLine(7).keyword, null);
  assert.equal(byLine(19).helper, 'lopunny_entry');
  assert.equal(byLine(21).helper, 'lopunny_entry');
  assert.equal(byLine(14).helper, null);
});

test('helpersFromLines lists the def blocks', () => {
  const lines = splitLines(rich.planText);
  assert.deepEqual(helpersFromLines(lines), [{ name: 'lopunny_entry', line: 17 }]);
  assert.deepEqual(helpersFromLines(['  def not_a_helper', '# def hidden:', 'def a-b:   # c', 'def 9x:']), [{ name: 'a-b', line: 2 }]);
});

test('inheritedOurNames: under a case that switches, the line is about the mon that came in', () => {
  const lines = ['Masquerain vs Kubfu -> switch Grotle', '  if flinched -> ', 'Masquerain vs Kubfu -> Gust', '  if flinched -> '];
  assert.deepEqual(inheritedOurNames(lines, 1), ['Grotle']);
  assert.deepEqual(inheritedOurNames(lines, 3), ['Masquerain']);
  assert.deepEqual(inheritedOurNames(['Masquerain 1-20 vs Kubfu -> Gust', '  if Lopunny came in -> '], 1), ['Masquerain']);
});

const completionData = {
  boxMons: [
    { species: 'Masquerain', nickname: '', handle: 'Masquerain', item: '', level: 22, moves: ['Gust', 'Quick Attack', 'Scary Face', 'Bubble Beam'] },
    { species: 'Togedemaru', nickname: '', handle: 'Togedemaru', item: '', level: 21, moves: ['Fake Out', 'Spark'] }
  ],
  partyNames: ['Masquerain', 'Togedemaru'],
  foes: ['Kubfu', 'Lopunny', 'Combusken'],
  helpers: [{ name: 'lopunny_entry', line: 17 }],
  inheritedOur: ['Masquerain']
};

const complete = (text, extra = {}) => {
  const data = { ...completionData, ...extra };
  const context = completionContext(text, text.length, data);
  return { context, labels: completionItems(context, data).map(item => item.label), items: completionItems(context, data) };
};

test('completion: line start offers if / then / def / any depending on where you are', () => {
  const indented = complete('  ');
  assert.equal(indented.context.kind, 'line-start');
  for (const word of ['if', 'then', 'then:', 'any', 'flinched', 'me crit', 'first turn', 'Masquerain']) assert.ok(indented.labels.includes(word), `indented: ${word}`);
  assert.ok(!indented.labels.includes('def'));
  const top = complete('de');
  for (const word of ['def', 'any', 'trainer:', 'turns:', 'Masquerain']) assert.ok(top.labels.includes(word), `top level: ${word}`);
  assert.ok(!top.labels.includes('else steer'), 'else steer is not offered any more: a spot no case matches is an unplanned steer without it');
  assert.ok(!top.labels.includes('if'));
  assert.equal(top.items.find(item => item.label === 'def').insertText, 'def ');
});

test('completion: after if the conditions come, with the events of the last turn', () => {
  const afterIf = complete('  if ');
  assert.equal(afterIf.context.kind, 'condition');
  assert.equal(afterIf.context.start, 5);
  for (const word of ['flinched', 'not flinched', 'me crit', 'foe crit', 'first turn', 'Kubfu', 'me']) assert.ok(afterIf.labels.includes(word), word);

  const second = complete('  if flinched, ');
  assert.equal(second.context.kind, 'condition');
  assert.ok(second.labels.includes('foe crit'));

  const unindented = complete('if ');
  assert.equal(unindented.context.kind, 'condition');

  const negated = complete('  if not ');
  assert.equal(negated.context.kind, 'condition');
  assert.equal(negated.context.start, 9);
  assert.ok(negated.labels.includes('flinched'));
});

test('completion: after a mon in a condition the mon events, and vs only straight after the if keyword', () => {
  const afterMon = complete('  if Kubfu ');
  assert.equal(afterMon.context.kind, 'condition-suffix');
  assert.equal(afterMon.context.subject, 'Kubfu');
  for (const word of ['flinched', 'ate', 'came in', 'fainted', 'alive', 'brn']) assert.ok(afterMon.labels.includes(word), word);
  assert.ok(!afterMon.labels.includes('crit'));
  assert.ok(afterMon.labels.includes('vs'), 'if Kubfu vs ... starts a matchup');
  // fainted is a state (the mon is down at this decision), told like alive; it is not an event of the last turn, and `dead` is gone
  assert.equal(afterMon.items.find(item => item.label === 'fainted').kind, 'condition');
  assert.equal(afterMon.items.find(item => item.label === 'alive').kind, 'condition');
  assert.match(afterMon.items.find(item => item.label === 'fainted').detail, /down now/);
  assert.ok(!afterMon.labels.includes('dead'));
  assert.equal(afterMon.labels.filter(label => label === 'fainted').length, 1, 'not offered twice, as an HP word as well');
  for (const word of ['flinched', 'ate', 'came in']) assert.equal(afterMon.items.find(item => item.label === word).kind, 'event', word);
  assert.equal(afterMon.items.find(item => item.label === 'ate').insertText, 'ate ');

  const side = complete('  if foe ');
  assert.ok(side.labels.includes('crit'));
  assert.ok(side.labels.includes('spe +N'));

  const later = complete('  if flinched, Kubfu ');
  assert.equal(later.context.kind, 'condition-suffix');
  assert.ok(!later.labels.includes('vs'), 'vs belongs right after the if keyword');

  const inCase = complete('Masquerain vs Kubfu if Lopunny ');
  assert.ok(inCase.labels.includes('came in'));
  assert.ok(!inCase.labels.includes('vs'));
});

test('completion: after "<mon> ate" the items come', () => {
  const ate = complete('  if Kubfu ate ');
  assert.equal(ate.context.kind, 'item');
  assert.equal(ate.context.partial, '');
  const partial = complete('  if Kubfu ate Ora');
  assert.equal(partial.context.kind, 'item');
  assert.equal(partial.context.partial, 'Ora');
  assert.equal(partial.context.start, '  if Kubfu ate '.length);
  assert.ok(partial.labels.includes('Oran Berry'));
});

test('completion: an if line with its own matchup completes like a case', () => {
  const foes = complete('  if Masquerain vs ');
  assert.equal(foes.context.kind, 'foe-mon');
  assert.ok(foes.labels.includes('Lopunny'));
  assert.ok(foes.labels.includes('any'));
  const then = complete('  then ');
  assert.equal(then.context.kind, 'our-mon');
  assert.equal(then.context.start, 7);
  assert.ok(then.labels.includes('Togedemaru'));
  const thenFoe = complete('  then Togedemaru vs ');
  assert.equal(thenFoe.context.kind, 'foe-mon');
  const thenCond = complete('  then Togedemaru vs Combusken if ');
  assert.equal(thenCond.context.kind, 'condition');
  assert.ok(thenCond.labels.includes('flinched'));
});

test('completion: after -> the helpers, steer and the moves; helpers only as the whole action (doubles too)', () => {
  const action = complete('Masquerain vs Lopunny -> ');
  assert.equal(action.context.kind, 'action');
  for (const word of ['Gust', 'switch', 'send', 'steer', 'lopunny_entry']) assert.ok(action.labels.includes(word), word);
  const helper = action.items.find(item => item.label === 'lopunny_entry');
  assert.equal(helper.kind, 'helper');
  assert.match(helper.detail, /line 18/);

  const onIf = complete('  if Lopunny came in -> ');
  assert.ok(onIf.labels.includes('lopunny_entry'));
  assert.ok(onIf.labels.includes('Gust'), 'the if line continues the parent matchup');

  const second = complete('Medicham full + Golisopod full vs Perrserker full -> Fake Out | ');
  assert.ok(!second.labels.includes('lopunny_entry'));
  const doubles = complete('Medicham full + Golisopod full vs Perrserker full -> ');
  assert.ok(doubles.labels.includes('lopunny_entry'));
  const noHelpers = complete('Masquerain vs Lopunny -> ', { helpers: [] });
  assert.ok(!noHelpers.items.some(item => item.kind === 'helper'));
});

test('completion: nothing new leaks into the old contexts', () => {
  const our = complete('Masq');
  assert.equal(our.context.kind, 'line-start');
  const vs = complete('Masquerain ');
  assert.equal(vs.context.kind, 'hp');
  assert.deepEqual(complete('Masquerain any vs ').labels.filter(label => label === 'any'), ['any']);
  const hpDone = complete('Masquerain full ');
  assert.equal(hpDone.context.kind, 'after-our-hp');
  const comment = complete('  if flinched # ');
  assert.equal(comment.context.kind, 'none');
});

const { parseReport } = require('../../src/core/report');
const { locateProblems } = require('../../src/core/problems');

test('plan errors of the v2 syntax land on the word they name', () => {
  const lines = splitLines(rich.planText);
  const wordOf = (errorText, source = lines) => {
    const [problem] = locateProblems(parseReport(`PLAN ERROR ${errorText}\n`), source);
    return { problem, text: source[problem.line].slice(problem.start, problem.end) };
  };

  const typo = lines.map(line => line.replace('-> lopunny_entry', '-> lopunny_entri'));
  const unknown = wordOf('line 10: no def lopunny_entri (unknown helper)', typo);
  assert.equal(unknown.text, 'lopunny_entri');
  assert.equal(unknown.problem.line, 9);
  assert.equal(unknown.problem.code, 'unknown-helper');

  const empty = wordOf('line 18: def lopunny_entry has no cases');
  assert.equal(empty.text, 'lopunny_entry');
  assert.equal(empty.problem.line, 17);
  assert.equal(wordOf('line 18: def lopunny_entry is already defined at line 3').text, 'lopunny_entry');
  assert.equal(wordOf('line 18: def lopunny_entry: a helper name is letters, digits, _ and - (lopunny_entry), not steer').text, 'lopunny_entry');
  assert.equal(wordOf('line 10: -> lopunny_entry takes the whole turn: write it alone, not with |').text, 'lopunny_entry');

  // an error of a checker that still had else steer: no special place for it, it is an error like any other
  const after = parseReport('PLAN ERROR line 17: nothing can follow else steer (except def blocks)\n').planErrors[0];
  assert.equal(after.kind, 'other');
  // a name that merely starts like another one is not matched inside it
  const near = ['-> lopunny_entry_two  # not it', '-> lopunny_entry'];
  const [located] = locateProblems(parseReport('PLAN ERROR line 2: no def lopunny_entry (unknown helper)\n'), near);
  assert.equal(near[located.line].slice(located.start, located.end), 'lopunny_entry');
  const [wrongLine] = locateProblems(parseReport('PLAN ERROR line 1: no def lopunny_entry (unknown helper)\n'), near);
  assert.equal(wrongLine.start, 0, 'a name inside a longer one is not found, so the whole code part is marked');
});

test('language configuration: a helper name is one word, and Enter after a def or block header indents', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'language-configuration.json'), 'utf8'));
  assert.deepEqual('if Lopunny came in -> lopunny_entry'.match(new RegExp(config.wordPattern, 'g')), ['if', 'Lopunny', 'came', 'in', 'lopunny_entry']);
  // (a rule's beforeText is a string, or {pattern, flags}: they are case-insensitive, as Line is)
  const regexOf = beforeText => (typeof beforeText === 'string' ? new RegExp(beforeText) : new RegExp(beforeText.pattern, beforeText.flags));
  const indents = text => config.onEnterRules.some(rule => regexOf(rule.beforeText).test(text));
  assert.equal(indents('def lopunny_entry:'), true);
  assert.equal(indents('DEF Lopunny_Entry:'), true);
  assert.equal(indents('Togedemaru VS Combusken:'), true);
  assert.equal(indents('  THEN:'), true);
  assert.equal(indents('Masquerain VS Kubfu -> Gust'), false);
  assert.equal(indents('  def helper:   # comment'), true);
  assert.equal(indents('Togedemaru vs Combusken:'), true);
  assert.equal(indents('  then:'), true);
  assert.equal(indents('def lopunny_entry'), false);
  assert.equal(indents('Masquerain vs Kubfu -> Gust'), false);
});

test('goal rows: a deliberate steer knows its line', () => {
  const lines = splitLines(rich.planText);
  const model = modelFor(rich, lines);
  const deliberate = model.steer.filter(item => item.deliberate);
  assert.ok(deliberate.length >= 3, 'the plan steers Combusken on purpose');
  for (const item of deliberate) {
    assert.equal(item.steerLine, 14);
    assert.equal(item.error, null, 'shown as a link, not as the checker\'s words');
  }
  const open = model.steer.filter(item => !item.deliberate);
  assert.ok(open.length >= 3);
  for (const item of open) {
    assert.equal(item.steerLine, null);
  }

  const shifted = modelFor(rich, ['# one', '# two', ...lines]);
  assert.ok(shifted.steer.filter(item => item.deliberate).every(item => item.steerLine === 16));
  const edited = modelFor(rich, lines.filter((line, index) => index !== 14));
  assert.ok(edited.steer.filter(item => item.deliberate).every(item => item.steerLine === null), 'the line was deleted since the run: no link');
});

