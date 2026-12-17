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
const { parseTreeOutput, indexTree, describeDecider, describeEdge, describeNode, fightTree } = require('../../src/core/tree');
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

const edgeWhere = (tree, test) => tree.edges.find(test);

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

test('decider: an if line, a repeat and a goal on the real sandbox plan', () => {
  const ifEdge = edgeWhere(simple.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'if');
  const ifDecider = describeDecider(simple.index, ifEdge.decidedBy, new Set());
  assert.equal(ifDecider.kind, 'if');
  assert.equal(ifDecider.line, 13);
  assert.equal(ifDecider.summary, 'if line 14: Masquerain vs Lopunny');
  assert.deepEqual(ifDecider.parts.map(part => part.line), [undefined, 13, undefined]);
  assert.equal(ifDecider.caseText, 'Masquerain vs Lopunny -> Quick Attack');

  const repeatEdge = edgeWhere(simple.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'repeat');
  const repeatDecider = describeDecider(simple.index, repeatEdge.decidedBy, new Set());
  assert.equal(repeatDecider.summary, 'repeats line 13');
  assert.equal(repeatDecider.repeat, true);

  const goalEdge = edgeWhere(simple.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'goal');
  const goalDecider = describeDecider(simple.index, goalEdge.decidedBy, new Set());
  assert.equal(goalDecider.summary, 'goal');
  assert.deepEqual(goalDecider.parts, []);
  assert.equal(goalDecider.deliberate, false);
  assert.equal(describeDecider(simple.index, null), null);
});

test('decider: a helper (with the line that called it), another case, an event if line and a deliberate steer', () => {
  const called = edgeWhere(rich.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'helper' && edge.decidedBy.via);
  const calledDecider = describeDecider(rich.index, called.decidedBy, new Set());
  assert.equal(calledDecider.summary, 'helper lopunny_entry, line 19 (called by line 10): Masquerain vs Lopunny');
  assert.equal(calledDecider.helper, 'lopunny_entry');
  assert.equal(calledDecider.line, 18);
  assert.equal(calledDecider.calledByLine, 9);
  assert.deepEqual(calledDecider.parts.filter(part => part.line !== undefined).map(part => part.line), [18, 9]);

  const already = edgeWhere(rich.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'helper' && !edge.decidedBy.via && edge.decidedBy.line === 22);
  assert.equal(describeDecider(rich.index, already.decidedBy, new Set()).summary, 'helper lopunny_entry, line 22: Togedemaru vs Lopunny');

  const other = edgeWhere(rich.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'case');
  assert.equal(describeDecider(rich.index, other.decidedBy, new Set()).summary, 'line 14: Togedemaru vs Combusken');

  const flinch = edgeWhere(rich.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'if' && edge.decidedBy.line === 8);
  assert.equal(describeDecider(rich.index, flinch.decidedBy, new Set()).summary, 'if line 8: Masquerain vs Kubfu if flinched');

  const steer = edgeWhere(rich.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'goal' && edge.decidedBy.line);
  const steerDecider = describeDecider(rich.index, steer.decidedBy, new Set());
  assert.equal(steerDecider.deliberate, true);
  assert.equal(steerDecider.summary, 'planned steer, line 15');
  assert.equal(steerDecider.line, 14);
});

test('decider: a line the checker names that is no longer in the document is plain text, not a link', () => {
  const ifEdge = edgeWhere(simple.tree, edge => edge.decidedBy && edge.decidedBy.kind === 'if');
  const gone = describeDecider(simple.index, ifEdge.decidedBy, { open: new Set(), lineOf: () => -1 });
  assert.equal(gone.line, null);
  assert.ok(gone.parts.every(part => part.line === undefined));
  assert.equal(gone.summary, 'if line 14: Masquerain vs Lopunny');

  const moved = describeDecider(simple.index, ifEdge.decidedBy, { open: new Set(), lineOf: line => line - 1 + 3 });
  assert.equal(moved.line, 16);
  assert.equal(moved.summary, 'if line 17: Masquerain vs Lopunny');
});

test('decider: an unknown kind from a newer checker still reads', () => {
  const decider = describeDecider(simple.index, { kind: 'macro', line: 14, repeat: false }, new Set());
  assert.equal(decider.summary, 'macro line 14');
  assert.equal(decider.parts.find(part => part.line !== undefined).line, 13);
});

test('edges carry their events and their decider; nodes carry the events that held', () => {
  const fight = fightTree(simple.index, new Set());
  assert.ok(fight.edges.length > 0);
  const first = fight.edges[0];
  assert.ok(first.events.length > 0);
  assert.ok(first.events.includes('Kubfu Mega Punch') || first.events.some(Boolean));
  assert.equal(first.decider.kind, 'repeat');
  assert.equal(first.next.line, 12);

  const withEvents = rich.tree.nodes.find(node => node.id === 'n26');
  assert.deepEqual(describeNode(rich.index, withEvents).events, ['Lopunny came in']);
  const flinched = rich.tree.nodes.find(node => node.id === 'n27');
  assert.deepEqual(describeNode(rich.index, flinched).events, ['flinched']);
  const quiet = rich.tree.nodes.find(node => node.id === 'n1');
  assert.deepEqual(describeNode(rich.index, quiet).events, []);

  const sendEdge = edgeWhere(rich.tree, edge => (edge.events || []).includes('Brawly sends Lopunny'));
  assert.deepEqual(describeEdge(rich.index, sendEdge, new Set(), 0).events, sendEdge.events);
});

test('an edge without decidedBy (a v1 tree) has no decider and nothing breaks', () => {
  const old = JSON.parse(JSON.stringify(simple.tree));
  for (const edge of old.edges) delete edge.decidedBy;
  const index = indexTree(old);
  const first = fightTree(index, new Set()).edges[0];
  assert.equal(first.decider, null);
  assert.ok(first.next);
});

const planFor = ({ tree, planText }) => ({ version: 3, text: planText, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] });
const modelFor = (fixture, lines, extra = {}) => buildViewModel({ fileName: 'x.line', lines, documentVersion: 3, state: { status: 'done', good: planFor(fixture), version: 3, mode: 'tree' }, cursorLine: 0, ...extra });

/** Every outcome row under a node, however deep the user opened the tree. */
const rowsUnder = node => node.edges.flatMap(edge => [edge, ...(edge.next && edge.next.expanded ? rowsUnder(edge.next) : [])]);

test('view model: the fight tree rows say what decides next, and edits above move the line numbers', () => {
  const lines = splitLines(simple.planText);
  const everyNodeOpen = new Set(simple.tree.nodes.map(node => node.key));
  const model = modelFor(simple, lines, { expanded: everyNodeOpen });
  assert.equal(model.mode, 'tree');
  const rows = rowsUnder(model.fightTree);
  assert.ok(rows.length > 50, 'the whole tree is open');
  const ifRow = rows.find(edge => edge.decider && edge.decider.kind === 'if');
  assert.ok(ifRow, 'some outcomes are decided by the if line');
  assert.equal(ifRow.decider.line, 13);
  assert.equal(ifRow.next.line, 13);
  assert.ok(rows.every(edge => (edge.end === 'turn') === Boolean(edge.decider)), 'a row that goes on says what decides next; one that ends the fight does not');

  const shifted = modelFor(simple, ['# one', '# two', ...lines], { expanded: everyNodeOpen });
  const movedRow = rowsUnder(shifted.fightTree).find(edge => edge.decider && edge.decider.kind === 'if');
  assert.equal(movedRow.decider.line, 15);
  assert.equal(movedRow.decider.summary, 'if line 16: Masquerain vs Lopunny');
});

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

test('goal rows: a deliberate steer knows its line, and a goal a case already matches cannot be filled', () => {
  const lines = splitLines(rich.planText);
  const model = modelFor(rich, lines);
  const deliberate = model.steer.filter(item => item.deliberate);
  assert.ok(deliberate.length >= 3, 'the plan steers Combusken on purpose');
  for (const item of deliberate) {
    assert.equal(item.steerLine, 14);
    assert.equal(item.error, null, 'shown as a link, not as the checker\'s words');
    assert.equal(item.canFill, false);
  }
  const open = model.steer.filter(item => !item.deliberate);
  assert.ok(open.length >= 3);
  for (const item of open) {
    assert.equal(item.steerLine, null);
    assert.equal(item.canFill, true);
  }

  const shifted = modelFor(rich, ['# one', '# two', ...lines]);
  assert.ok(shifted.steer.filter(item => item.deliberate).every(item => item.steerLine === 16));
  const edited = modelFor(rich, lines.filter((line, index) => index !== 14));
  assert.ok(edited.steer.filter(item => item.deliberate).every(item => item.steerLine === null), 'the line was deleted since the run: no link');
});

test('a goal node says what decides there: a deliberate steer names its line, an open goal names none', () => {
  const steerGoal = rich.tree.goals.find(goal => goal.reason === 'steer by line 15');
  const steerNode = rich.tree.nodes.find(node => node.id === steerGoal.nodes[0]);
  const described = describeNode(rich.index, steerNode, new Set());
  assert.equal(described.decider.deliberate, true);
  assert.equal(described.decider.summary, 'planned steer, line 15');
  const openGoal = rich.tree.goals.find(goal => !goal.reason);
  const openNode = rich.tree.nodes.find(node => node.id === openGoal.nodes[0]);
  assert.equal(describeNode(rich.index, openNode, new Set()).decider.deliberate, false);
  assert.equal(describeNode(rich.index, openNode, new Set()).decider.summary, 'goal');
  const caseNode = rich.tree.nodes.find(node => node.id === 'n1');
  assert.equal(describeNode(rich.index, caseNode, new Set()).decider.kind, 'case');
});
