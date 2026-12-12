'use strict';

/*
 * A case that MATCHES a spot but cannot act (her brawly2.line: `any vs Combusken full -> switch Paras` above her Paras / Sealeo cases).
 * Real output today (a checker without the new fields) is the fallback; the fields of the contract the line-tree session is
 * building are laid over it by hand (blocked-fixture.js).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseReport, parseWarning, warningsFromTree } = require('../../src/core/report');
const { parseTreeOutput, indexTree, describeGoal, describeNode, nextSummary, formatPercent } = require('../../src/core/tree');
const { readBlocked, readCaseBlocked, readCaughtBy } = require('../../src/core/blocked');
const { moveCaseAbove, matchupOf } = require('../../src/core/move');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { makeVscode, installVscode, documentFor, serviceFor } = require('./vscode-stub');
const { read, planText, realTree, contractTree, stateFor, SELF_SWITCH_TEXT, TIMBURR_SELF_SWITCH_TEXT } = require('./blocked-fixture');

const lines = splitLines(planText);
const modelOf = (tree, documentLines = lines) => buildViewModel({ fileName: 'brawly2.line', lines: documentLines, documentVersion: 3, state: stateFor(tree), cursorLine: 0 });

test('the fixture plan: line 17 sits above the Paras and Sealeo cases', () => {
  assert.equal(lines[16], 'any vs Combusken full -> switch Paras');
  assert.equal(lines[18], 'Paras vs Combusken -> Spore');
  assert.equal(lines[20], 'Sealeo vs Combusken -> Brine');
});

/* ---------- reading what the checker says ---------- */

test('readBlocked: the contract, a reason alone, and never a deliberate steer', () => {
  assert.deepEqual(readBlocked({ reason: 'Paras is already in', blocked: { line: 17, why: 'Paras is already in', fits: 19 } }), { line: 17, why: 'Paras is already in', fits: 19, fromChecker: true });
  // fits may be an object with a line, or null
  assert.equal(readBlocked({ blocked: { line: 17, why: 'x', fits: { line: 19 } } }).fits, 19);
  assert.equal(readBlocked({ blocked: { line: 17, why: 'x', fits: null } }).fits, null);
  // the older checker: only the reason
  assert.deepEqual(readBlocked({ reason: 'Paras is already in' }), { line: null, why: 'Paras is already in', fits: null, fromChecker: false });
  // the why of the object wins; without one the reason stands in
  assert.equal(readBlocked({ reason: 'the reason', blocked: { line: 3, fits: null } }).why, 'the reason');
  // a deliberate steer is not a case that cannot act, whatever else is on the goal
  assert.equal(readBlocked({ reason: 'steer by line 16' }), null);
  assert.equal(readBlocked({ reason: 'steer by line 16', blocked: { line: 16, why: 'x' } }), null);
  assert.equal(readBlocked({ reason: null }), null);
  assert.equal(readBlocked({}), null);
  // a node has no reason of its own: its goal's reason is passed in
  assert.deepEqual(readBlocked({ goal: 'g1' }, 'Paras has fainted').why, 'Paras has fainted');
  assert.equal(readBlocked({ goal: 'g1', blocked: { line: 17, why: 'w', fits: 19 } }, 'steer by line 3'), null);
  // junk in the fields does not break it
  assert.deepEqual(readBlocked({ blocked: { line: 'seventeen', why: 'w', fits: -3 } }), { line: null, why: 'w', fits: null, fromChecker: true });
});

test('readCaseBlocked / readCaughtBy: how often, and by whom', () => {
  assert.deepEqual(readCaseBlocked({ blocked: { p: 0.9, why: [{ why: 'a', p: 0.5 }, { why: 'b', p: 0.4 }, { why: '' }, 7] } }), { p: 0.9, why: [{ why: 'a', p: 0.5 }, { why: 'b', p: 0.4 }] });
  assert.equal(readCaseBlocked({ blocked: { p: 0, why: [] } }), null);
  assert.equal(readCaseBlocked({}), null);
  assert.equal(readCaseBlocked({ blocked: { why: [{ why: 'a', p: 0.25 }] } }).p, 0.25, 'the total is the sum when it is not given');
  assert.deepEqual(readCaughtBy({ caughtBy: { line: 17, p: 0.58 } }), { line: 17, p: 0.58 });
  assert.equal(readCaughtBy({ caughtBy: { p: 0.5 } }), null);
  assert.equal(readCaughtBy({}), null);
});

/* ---------- today's real output: only the reason ---------- */

test('real output today: the goals carry only a reason, and the editor still says a case matches but cannot act', () => {
  const tree = realTree();
  assert.deepEqual(tree.goals.map(goal => [goal.reason, 'blocked' in goal]), [['Paras is already in', false], ['Paras has fainted', false], ['Paras is already in', false]]);
  const model = modelOf(tree);
  assert.equal(model.steer.length, 3);
  for (const item of model.steer) {
    assert.equal(item.error, null, 'no yellow badge');
    assert.equal(item.deliberate, false);
    assert.equal(item.canFill, false);
    assert.equal(item.blocked.line, null);
    assert.equal(item.blocked.snapshotLine, null);
    assert.equal(item.blocked.fits, null);
    assert.equal(item.blocked.fromChecker, false);
  }
  assert.deepEqual(model.steer.map(item => item.blocked.why), ['Paras is already in', 'Paras has fainted', 'Paras is already in']);
  assert.deepEqual(model.blockedCases, []);
  assert.ok(model.cases.every(entry => entry.blocked === null && entry.caughtBy === null));
});

test('real output today: where line 17 leads is "can\'t act", not "steer"', () => {
  const tree = realTree();
  const index = indexTree(tree);
  // line 17: Paras switched in is matched by line 17 again, which cannot switch Paras to Paras
  const next = nextSummary(index, 17, new Set());
  assert.ok(next.every(part => part.kind !== 'goal'), 'no branch is called steer');
  assert.deepEqual(next.filter(part => part.kind === 'blocked').map(part => part.label), ["can't act (Paras is already in)"]);
  assert.equal(next[0].label, "can't act (Paras is already in)", 'the likeliest branch');
  // the two goals with that reason are one entry
  assert.equal(next.filter(part => part.label === "can't act (Paras is already in)").length, 1);
  const share = next.reduce((sum, part) => sum + part.share, 0);
  assert.ok(Math.abs(share - 1) < 1e-9);
  assert.equal(next[0].shareText, formatPercent(next[0].share));
  // line 20, Paras fainted: Sealeo comes in and line 17 matches it, but Paras has fainted
  const afterFaint = nextSummary(index, 20, new Set());
  assert.deepEqual(afterFaint.filter(part => part.kind === 'blocked').map(part => part.label), ["can't act (Paras has fainted)"]);
  assert.ok(afterFaint.every(part => part.kind !== 'goal'));
});

test('real output today: the text report says the same in "!! why"', () => {
  const report = parseReport(read('brawly2_order_prove.txt'));
  assert.deepEqual(report.steer.map(item => [item.goalId, item.error, item.tags]), [
    ['g1', 'Paras is already in', ['foe spe +1']],
    ['g2', 'Paras has fainted', ['foe spe +1']],
    ['g3', 'Paras is already in', ['me par', 'foe spe +1']]
  ]);
  const textLines = lines;
  const model = buildViewModel({
    fileName: 'brawly2.line',
    lines: textLines,
    documentVersion: 3,
    state: { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, finishedAt: 1, seconds: 1, args: [] } },
    cursorLine: 0
  });
  assert.equal(model.steer.length, 3);
  for (const item of model.steer) {
    assert.equal(item.error, null);
    assert.equal(item.canFill, false);
    assert.equal(item.blocked.fromChecker, false);
    assert.equal(item.blocked.line, null);
  }
  assert.equal(model.steer[1].blocked.why, 'Paras has fainted');
});

/* ---------- the contract ---------- */

test('contract: a goal says which line matched, why, and the case that fits (and whether moving it above is safe)', () => {
  const model = modelOf(contractTree());
  const [first, second, third] = model.steer;
  // line 18 (Paras, Combusken asleep) would stop running under line 19 (Paras), so it moves with it
  assert.deepEqual(first.blocked, { line: 16, snapshotLine: 17, why: 'Paras is already in', fits: { line: 18, snapshotLine: 19, canMove: true, moveFirst: 17 }, fromChecker: true });
  assert.deepEqual(second.blocked, { line: 16, snapshotLine: 17, why: 'Paras has fainted', fits: { line: 20, snapshotLine: 21, canMove: true, moveFirst: 20 }, fromChecker: true });
  assert.equal(third.blocked.fits.snapshotLine, 19);
  for (const item of model.steer) {
    assert.equal(item.error, null);
    assert.equal(item.canFill, false);
    assert.equal(item.deliberate, false);
  }
});

test('contract: the lines follow edits; a line that is gone is no link, and nothing is offered to move', () => {
  const shifted = modelOf(contractTree(), ['# one', '# two', ...lines]);
  assert.deepEqual([shifted.steer[0].blocked.line, shifted.steer[0].blocked.fits.line], [18, 20]);
  assert.equal(shifted.steer[0].blocked.fits.canMove, true);
  const noBlocker = modelOf(contractTree(), lines.filter((line, index) => index !== 16));
  const blocked = noBlocker.steer[0].blocked;
  assert.equal(blocked.line, null);
  assert.equal(blocked.snapshotLine, 17);
  assert.equal(blocked.fits.canMove, undefined);
  const noFit = modelOf(contractTree(), lines.filter((line, index) => index !== 18));
  assert.equal(noFit.steer[0].blocked.fits.line, null);
  assert.equal(noFit.steer[0].blocked.fits.canMove, undefined);
});

test('contract: a case says how often it matched but could not act, and the cases it hides say who caught their spots', () => {
  const tree = contractTree();
  const model = modelOf(tree);
  const byLine = line => model.cases.find(entry => entry.line === line);
  // the checker's own numbers: how often line 17 matched and could not act, and how often each of the cases that fit was caught by it
  const checker = line => tree.cases.find(entry => entry.line === line);
  const caught = checker(19).caughtBy.p;
  const fainted = checker(21).caughtBy.p;
  assert.equal(byLine(16).blocked.pText, formatPercent(checker(17).blocked.p));
  assert.deepEqual(byLine(16).blocked.why.map(item => [item.why, item.pText]), [
    ['Paras is already in', formatPercent(caught)],
    ['Paras has fainted', formatPercent(fainted)]
  ]);
  assert.deepEqual(byLine(18).caughtBy, { line: 16, snapshotLine: 17, p: caught, pText: formatPercent(caught) });
  assert.deepEqual(byLine(20).caughtBy, { line: 16, snapshotLine: 17, p: fainted, pText: formatPercent(fainted) });
  assert.equal(byLine(13).blocked, null);
  assert.equal(byLine(13).caughtBy, null);
  assert.equal(byLine(21).caughtBy, null, 'a case nothing reaches and nothing caught is just unused');
});

test('contract: one warning for the case that cannot act, naming both reasons and the cases that fit', () => {
  const model = modelOf(contractTree());
  assert.equal(model.blockedCases.length, 1);
  const [warning] = model.blockedCases;
  assert.equal(warning.line, 16);
  assert.match(warning.message, /^can't act in 9\d\.\d% of fights: Paras is already in \(5\d\.\d%\), Paras has fainted \(3\d\.\d%\)$/);
  assert.deepEqual(warning.fits.map(fit => [fit.line, fit.text]), [
    [18, 'Paras vs Combusken -> Spore'],
    [20, 'Sealeo vs Combusken -> Brine']
  ]);
  // a single reason is told once, without a percent of its own
  const tree = contractTree();
  tree.cases.find(entry => entry.line === 17).blocked = { p: 0.52, why: [{ why: 'Paras is already in', p: 0.52 }] };
  assert.equal(modelOf(tree).blockedCases[0].message, "can't act in 52.0% of fights: Paras is already in");
});

test('contract: a goal node knows it too, and where a case leads says so', () => {
  const tree = contractTree();
  const index = indexTree(tree);
  const goalNode = tree.nodes.find(node => node.goal === 'g2');
  const described = describeNode(index, goalNode, new Set());
  assert.deepEqual(described.blocked, { line: 16, snapshotLine: 17, why: 'Paras has fainted', fits: { line: 20, snapshotLine: 21 }, fromChecker: true });
  assert.deepEqual(describeGoal(index, tree.goals[0], 0).blocked, { line: 17, why: 'Paras is already in', fits: 19, fromChecker: true });
  const next = nextSummary(index, 17, new Set());
  assert.deepEqual(next.filter(part => part.kind === 'blocked').map(part => part.label), ["can't act (Paras is already in)"]);
  assert.ok(next.every(part => part.kind !== 'goal'));
  // a node that is not a goal has nothing blocked
  assert.equal(describeNode(index, tree.nodes[0], new Set()).blocked, null);
});

test('a deliberate steer is not a blocked case, with or without the new fields', () => {
  const { tree } = parseTreeOutput(read('shadowed_tree.json'));
  const index = indexTree(tree);
  const model = buildViewModel({ fileName: 'shadowed.line', lines: splitLines(read('shadowed.line')), documentVersion: 3, state: stateFor(tree, read('shadowed.line')), cursorLine: 0 });
  assert.ok(model.steer.length > 0);
  assert.ok(model.steer.every(item => item.blocked === null));
  const route = parseTreeOutput(read('brawly_route_tree.json')).tree;
  const routeModel = buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(read('brawly_route.line')), documentVersion: 3, state: stateFor(route, read('brawly_route.line')), cursorLine: 0 });
  const deliberate = routeModel.steer.filter(item => item.deliberate);
  assert.ok(deliberate.length > 0);
  assert.ok(deliberate.every(item => item.blocked === null));
  assert.ok(index);
});

/* ---------- the static warning: a mon switched to itself ---------- */

test('self-switch warning: from the text report and from the tree JSON, with the case that has to go above it', () => {
  const fromText = parseWarning(SELF_SWITCH_TEXT);
  assert.deepEqual([fromText.kind, fromText.line, fromText.by], ['self-switch', 17, 19]);
  assert.equal(fromText.message, 'when Paras is in, this switches Paras to itself; give Paras its own Combusken case above this line (line 19 is below it)');
  const [fromJson] = warningsFromTree({ warnings: [{ kind: 'self-switch', line: 17, text: SELF_SWITCH_TEXT }] });
  assert.deepEqual([fromJson.kind, fromJson.line, fromJson.by, fromJson.message], ['self-switch', 17, 19, fromText.message]);
  assert.deepEqual(parseReport(`WARNING ${SELF_SWITCH_TEXT}\n`).warnings.map(warning => [warning.kind, warning.line, warning.by]), [['self-switch', 17, 19]]);
  // without "(line N is below it)" there is no line to point at
  assert.equal(parseWarning('line 17: when Paras is in, this switches Paras to itself; add a case').by, null);
  // her real line 52, which the checker words differently (no case for the mon below it): still a self-switch, with no line to point at
  const timburr = parseWarning(TIMBURR_SELF_SWITCH_TEXT);
  assert.deepEqual([timburr.kind, timburr.line, timburr.by], ['self-switch', 52, null]);
  assert.equal(timburr.message, 'this switches Timburr to itself (Timburr is the one in); pick a move or another mon');
  // other warnings are as before
  assert.equal(parseWarning('line 5: something else').kind, 'other');
});

test('self-switch warning: a warning on the line, with the case below it as the related line', () => {
  const model = modelOf(contractTree());
  const problem = model.problems.find(entry => entry.code === 'self-switch');
  assert.equal(problem.line, 16);
  assert.equal(problem.severity, 'warning');
  assert.match(problem.message, /^when Paras is in, this switches Paras to itself/);
  assert.deepEqual(problem.related, [{ line: 18, message: 'the case for it, below this line: Paras vs Combusken -> Spore' }]);
  // after an edit above, the lines move
  const shifted = modelOf(contractTree(), ['# one', ...lines]).problems.find(entry => entry.code === 'self-switch');
  assert.equal(shifted.line, 17);
  assert.equal(shifted.related[0].line, 19);
  // her real line 52 (Timburr vs Scraggy -> switch Timburr): the checker has no case to point at, so there is no related line
  const timburr = model.problems.find(entry => entry.line === 51);
  assert.deepEqual([timburr.code, timburr.severity, timburr.message, timburr.related], ['self-switch', 'warning', 'this switches Timburr to itself (Timburr is the one in); pick a move or another mon', []]);
});

/* ---------- the editor: squiggles and lenses ---------- */

const withEditor = (settings, fn) => {
  const vscode = makeVscode(settings);
  const restore = installVscode(vscode);
  const loaded = ['../../src/diagnostics', '../../src/codelens', '../../src/settings'];
  for (const name of loaded) delete require.cache[require.resolve(name)];
  try {
    return fn(vscode);
  } finally {
    restore();
    for (const name of loaded) delete require.cache[require.resolve(name)];
  }
};

test('squiggles: a warning on the case that cannot act, with the cases that fit; the self-switch warning beside it', () => {
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(stateFor(contractTree()))).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');

    const blocked = list.find(diagnostic => diagnostic.code === 'blocked');
    assert.equal(blocked.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(blocked.source, 'Line checker');
    assert.equal(blocked.range.start.line, 16);
    assert.equal(blocked.range.end.character, 'any vs Combusken full -> switch Paras'.length);
    assert.match(blocked.message, /^can't act in 9\d\.\d% of fights: Paras is already in \(5\d\.\d%\), Paras has fainted \(3\d\.\d%\)$/);
    assert.deepEqual(blocked.relatedInformation.map(entry => [entry.location.range.line, entry.message]), [
      [18, 'fits the spots this case cannot act in: put it above this one (Paras vs Combusken -> Spore)'],
      [20, 'fits the spots this case cannot act in: put it above this one (Sealeo vs Combusken -> Brine)']
    ]);

    const selfSwitch = list.find(diagnostic => diagnostic.code === 'self-switch');
    assert.equal(selfSwitch.range.start.line, 16);
    assert.equal(selfSwitch.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(selfSwitch.relatedInformation[0].location.range.line, 18);
    // the case that cannot act already says how often and why: the goals it blocks add no line of their own
    assert.ok(!list.some(diagnostic => diagnostic.code === 'unplanned-steer'));
  });
});

test('squiggles: nothing about blocked cases from a checker that does not say, and not while the plan has an error', () => {
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(stateFor(realTree()))).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');
    assert.ok(!list.some(diagnostic => diagnostic.code === 'blocked'));
    // without lines to point at, each goal says so itself: a case matches here but cannot act, and why
    const goals = list.filter(diagnostic => diagnostic.code === 'unplanned-steer');
    assert.equal(goals.length, 3);
    assert.match(goals[0].message, /^52\.3% of fights reach Paras 30-38 vs Combusken full \(foe spe \+1\), where a case matches but can't act: Paras is already in$/);
    assert.ok(!goals.some(diagnostic => diagnostic.message.includes('no case covers it')));
  });
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const state = stateFor(contractTree());
    state.report = parseReport('PLAN ERROR line 14: Masquerian is not in the party\n');
    new LineDiagnostics(serviceFor(state)).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');
    assert.ok(list.some(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
    assert.ok(!list.some(diagnostic => diagnostic.code === 'blocked' || diagnostic.code === 'unplanned-steer'));
  });
});

test('code lens: the next list says can\'t act, not steer, and a case that was caught says who caught it', () => {
  withEditor({}, () => {
    const { LineCodeLenses } = require('../../src/codelens');
    const lensesFor = tree => new LineCodeLenses(serviceFor(stateFor(tree))).provideCodeLenses(documentFor(planText));
    const titles = (lenses, line) => lenses.filter(lens => lens.range.start.line === line).map(lens => lens.command.title);

    const contract = lensesFor(contractTree());
    const next = titles(contract, 16).find(title => title.startsWith('next:'));
    assert.match(next, /^next: 5\d\.\d% → can't act \(Paras is already in\)/);
    assert.ok(!next.includes('steer'));
    const afterFaint = titles(contract, 19).find(title => title.startsWith('next:'));
    assert.match(afterFaint, /can't act \(Paras has fainted\)/);
    assert.match(titles(contract, 18)[0], /^\$\(circle-slash\) unused: line 17 catches these spots first \(5\d\.\d%\)$/);
    assert.match(titles(contract, 20)[0], /^\$\(circle-slash\) unused: line 17 catches these spots first \(3\d\.\d%\)$/);
    assert.ok(titles(contract, 17).includes('$(circle-slash) unused: nothing reaches this case'), 'a case nobody caught keeps its words');

    // today's checker: the branch is still not "steer"; nothing says who caught the cases below
    const real = lensesFor(realTree());
    const realNext = titles(real, 16).find(title => title.startsWith('next:'));
    assert.match(realNext, /can't act \(Paras is already in\)/);
    assert.ok(!realNext.includes('steer'));
    assert.ok(titles(real, 18).includes('$(circle-slash) unused: nothing reaches this case'));
  });
});

/* ---------- moving a case above another ---------- */

/** The document after a move: the lines it replaces, and the same lines in another order. */
const afterMove = (documentLines, result) => [...documentLines.slice(0, result.startLine), ...result.lines, ...documentLines.slice(result.endLine + 1)];

test('move: a case nothing in between is for the same mons as goes directly above the other, and nothing else changes', () => {
  // line 21 (Sealeo) above line 17: lines 18 to 20 are Paras cases
  const result = moveCaseAbove(lines, 20, 16);
  assert.equal(result.ok, true);
  assert.deepEqual([result.startLine, result.endLine, result.firstLine], [16, 20, 20]);
  const moved = afterMove(lines, result);
  assert.equal(moved.length, lines.length);
  assert.deepEqual(moved.slice(16, 21), ['Sealeo vs Combusken -> Brine', 'any vs Combusken full -> switch Paras', 'Paras vs Combusken if Combusken slp -> switch Sealeo', 'Paras vs Combusken -> Spore', 'Paras fainted vs Combusken -> send Sealeo']);
  assert.deepEqual([...moved].sort(), [...lines].sort(), 'the same lines, only in another order');
  assert.deepEqual(moved.slice(0, 16), lines.slice(0, 16));
  assert.deepEqual(moved.slice(21), lines.slice(21));
});

test('move: line 19 goes above line 17 together with line 18, which it would otherwise hide', () => {
  const result = moveCaseAbove(lines, 18, 16);
  assert.equal(result.ok, true);
  assert.deepEqual([result.startLine, result.endLine, result.firstLine], [16, 18, 17]);
  const moved = afterMove(lines, result);
  assert.deepEqual(moved.slice(16, 19), ['Paras vs Combusken if Combusken slp -> switch Sealeo', 'Paras vs Combusken -> Spore', 'any vs Combusken full -> switch Paras']);
  assert.deepEqual([...moved].sort(), [...lines].sort());
  assert.deepEqual(moved.slice(19), lines.slice(19));
});

test('move: the two moves of the reproduction (Paras above the blocker, then Sealeo) leave no case hidden by another for the same mons', () => {
  const first = moveCaseAbove(lines, 18, 16);
  const once = afterMove(lines, first);
  // the blocker is on line 19 now (index 18), Sealeo's case is still on line 21 (index 20)
  const second = moveCaseAbove(once, 20, 18);
  assert.equal(second.ok, true);
  assert.deepEqual([second.startLine, second.firstLine], [18, 20]);
  const twice = afterMove(once, second);
  assert.deepEqual(twice.slice(16, 21), [
    'Paras vs Combusken if Combusken slp -> switch Sealeo',
    'Paras vs Combusken -> Spore',
    'Sealeo vs Combusken -> Brine',
    'any vs Combusken full -> switch Paras',
    'Paras fainted vs Combusken -> send Sealeo',
  ]);
  // every case still comes after the cases for the same mons that are narrower than it
  const sameMons = twice.slice(16, 21).map(line => matchupOf(line));
  assert.deepEqual(sameMons.map(entry => `${entry.ours} vs ${entry.foes}`), ['paras vs combusken', 'paras vs combusken', 'sealeo vs combusken', 'any vs combusken', 'paras fainted vs combusken']);
});

test('move: a case that would hide the one it goes above, or that has other mons in between, does not move', () => {
  const no = (documentLines, from, to) => moveCaseAbove(documentLines, from, to);
  // the case that moves up would match everything the one below it matches
  assert.match(no(['A vs B full -> x', 'A vs B -> y'], 1, 0).reason, /line 1 is another case for the same mons: it would stop running/);
  assert.match(no(['any vs B -> x', 'any vs B -> y'], 1, 0).reason, /it would stop running/);
  assert.equal(no(['A vs B -> x', 'any vs B full -> y'], 1, 0).ok, false, 'a wildcard hides it as well');
  // a case for other mons between the case that goes along and the one that moves would have to move too
  const unrelated = ['any vs B -> x', 'A vs B if slp -> y', 'C vs D -> z', 'A vs B -> w'];
  assert.match(no(unrelated, 3, 0).reason, /line 3 sits between them and is for other mons/);
  // a block under a case that goes along
  const underneath = ['any vs B -> x', 'A vs B if slp -> y', '  if flinched -> z', 'A vs B -> w'];
  assert.match(no(underneath, 3, 0).reason, /line 3 sits between them and is not a plain case/);
  // a fainted mon is another spot than the mon in: nothing is hidden, so nothing goes along
  const fainted = ['any vs B -> x', 'A fainted vs B -> y', 'A vs B -> z'];
  const result = no(fainted, 2, 0);
  assert.equal(result.ok, true);
  assert.equal(result.firstLine, 2);
  // HP words and ranges may overlap: the same mons
  const ranges = ['any vs B -> x', 'A 1-50 vs B full -> y', 'A vs B -> z'];
  assert.equal(no(ranges, 2, 0).firstLine, 1);
});

test('move: matchupOf reads the mons of a full case and nothing else', () => {
  assert.deepEqual(matchupOf('Paras vs Combusken if Combusken slp -> switch Sealeo'), { ours: 'paras', foes: 'combusken' });
  assert.deepEqual(matchupOf('any vs Combusken full -> switch Paras'), { ours: 'any', foes: 'combusken' });
  assert.deepEqual(matchupOf('Paras fainted vs Combusken -> send Sealeo'), { ours: 'paras fainted', foes: 'combusken' });
  assert.deepEqual(matchupOf('Medicham full + Golisopod 1-100 vs Meowstic any + Perrserker full -> Fake Out | Gust'), { ours: 'golisopod+medicham', foes: 'meowstic+perrserker' });
  assert.deepEqual(matchupOf('  if web -> Gust'), null);
  assert.deepEqual(matchupOf('  -> Spark'), null);
  assert.deepEqual(matchupOf('# Combusken'), null);
});

test('move: it refuses whenever it could change more than the order of two cases', () => {
  const no = (documentLines, from, to) => moveCaseAbove(documentLines, from, to);
  assert.equal(no(lines, 16, 18).ok, false, 'not below');
  assert.equal(no(lines, 16, 16).ok, false);
  assert.equal(no(lines, 99, 16).ok, false);
  assert.equal(no(lines, 18, -1).ok, false);
  assert.match(no(lines, 14, 16).reason, /not below/);
  // not a case: a blank line, a comment, else steer
  assert.match(no(lines, 24, 16).reason, /not a case/, 'a blank line');
  assert.match(no(lines, 25, 16).reason, /not a case/, 'a comment');
  assert.match(no(['x vs y -> a', '# comment', 'else steer'], 2, 0).reason, /not a case/, 'else steer');
  assert.equal(no(lines, 22, 16).ok, true, 'line 23 is a case like line 19');

  const children = ['A vs B -> Gust', 'C vs D -> Gust', '  if flinched -> Gust', 'E vs F -> Gust'];
  assert.match(no(children, 1, 0).reason, /under it/);
  assert.equal(no(children, 3, 0).ok, true);
  assert.equal(no(children, 3, 1).ok, true, 'a case with children can stay put while another goes above it');

  const indented = ['A vs B -> Gust', '  if flinched -> Gust', 'C vs D -> Gust'];
  assert.match(no(indented, 1, 0).reason, /not the same|indentation/);
  const sameBlock = ['A vs B:', '  first turn -> Fake Out', '  -> Spark', '  if web -> Gust', 'C vs D -> Gust'];
  assert.match(no(sameBlock, 2, 1).reason, /no matchup of its own/, 'a line of a matchup block takes its mons from the block');
  assert.match(no(sameBlock, 3, 1).reason, /not the same kind/);
  assert.match(no(sameBlock, 4, 1).reason, /indentation/);
  const betweenBlocks = ['  if a -> x', 'D vs E -> Gust', '  if b -> y'];
  assert.match(no(betweenBlocks, 2, 0).reason, /not in the same block/);
  const withElse = ['A vs B -> x', 'else steer', 'def h:', '  C vs D -> y'];
  assert.equal(no(withElse, 3, 0).ok, false);
});

test('move: a comment or a blank line between the two cases is fine, and stays where it is', () => {
  const documentLines = ['A vs B -> x', '', '# the next one', 'C vs D -> y', 'E vs F -> z'];
  const result = moveCaseAbove(documentLines, 4, 0);
  assert.equal(result.ok, true);
  assert.deepEqual(result.lines, ['E vs F -> z', 'A vs B -> x', '', '# the next one', 'C vs D -> y']);
  // and they go along with a block that moves together
  const together = ['any vs B -> x', 'A vs B if slp -> y', '', '# the plain one', 'A vs B -> z'];
  assert.deepEqual(moveCaseAbove(together, 4, 0).lines, ['A vs B if slp -> y', '', '# the plain one', 'A vs B -> z', 'any vs B -> x']);
});

test('the move command: one edit that replaces the lines between, and a message when it will not', async () => {
  const documents = new Map();
  const doc = documentFor(planText);
  documents.set('file:///plan.line', doc);
  const vscode = makeVscode({}, { documents });
  const restore = installVscode(vscode);
  delete require.cache[require.resolve('../../src/move-command')];
  try {
    const { moveCase } = require('../../src/move-command');
    const outcome = await moveCase(doc.uri, 18, 16);
    assert.deepEqual(outcome, { ok: true, reason: undefined });
    assert.equal(vscode.applied.length, 1);
    const [edit] = vscode.applied[0].replaced;
    assert.deepEqual([edit.range.start.line, edit.range.start.character, edit.range.end.line, edit.range.end.character], [16, 0, 18, lines[18].length]);
    assert.equal(edit.text, ['Paras vs Combusken if Combusken slp -> switch Sealeo', 'Paras vs Combusken -> Spore', 'any vs Combusken full -> switch Paras'].join('\n'));

    // a CRLF document keeps its line breaks
    const windows = documentFor(planText.replace(/\n/g, '\r\n'), 3, 2);
    documents.set('file:///plan.line', windows);
    await moveCase(windows.uri, 18, 16);
    assert.ok(vscode.applied[1].replaced[0].text.includes('\r\n'));

    // not safe: nothing is edited, and it says why
    const refused = await moveCase(doc.uri, 16, 18);
    assert.equal(refused.ok, false);
    assert.equal(vscode.applied.length, 2);
    assert.match(vscode.warnings[0], /^Line: not moved, the case to move is not below the other one\.$/);
  } finally {
    restore();
    delete require.cache[require.resolve('../../src/move-command')];
  }
});
