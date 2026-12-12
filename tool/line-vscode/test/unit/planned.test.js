'use strict';

/*
 * Planned steers (a case that says `-> steer`: the plan stops here on purpose) apart from unplanned steers (no case matches the spot,
 * or the one that matches cannot act), the old `else steer` line that is not needed any more, and the two language additions that came with
 * them: the `turns: N` header and the PP condition `<move> left`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const { parseReport, parseWarning, warningsFromTree } = require('../../src/core/report');
const { parseTreeOutput, formatPercent } = require('../../src/core/tree');
const { readPlanned, readSteerTotals, isSteerCase, plannedSteers } = require('../../src/core/planned');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { insertionPoint } = require('../../src/core/fill');
const { lastMainLine } = require('../../src/core/lines');
const { completionContext, completionItems } = require('../../src/core/completion');
const { makeVscode, installVscode, documentFor, serviceFor } = require('./vscode-stub');
const { stateFor, contractTree: blockedTree, planText: blockedPlan } = require('./blocked-fixture');
const { planText, movedTree, plannedContractTree, realSplitTree } = require('./planned-fixture');

const fixtures = path.join(__dirname, '..', 'fixtures');
const lines = splitLines(planText);

const modelOf = (tree, documentLines = lines, text = planText) =>
  buildViewModel({ fileName: 'brawly2.line', lines: documentLines, documentVersion: 3, state: stateFor(tree, text), cursorLine: 0 });

/** Her real line with planned and unplanned goals side by side (brawly_route.line, real output). */
const mixedModel = () => {
  const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8'));
  const text = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text, tree: parsed.tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  return { tree: parsed.tree, text, model: buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(text), documentVersion: 3, state, cursorLine: 12 }) };
};

/* ---------- reading what the checker says ---------- */

test('readPlanned: the contract (goals[].planned), the reason of an older checker, and nothing for an unplanned goal', () => {
  assert.deepEqual(readPlanned({ planned: { line: 24 }, reason: 'whatever' }), { line: 24, fromChecker: true });
  assert.deepEqual(readPlanned({ planned: {} }), { line: null, fromChecker: true });
  assert.deepEqual(readPlanned({ reason: 'steer by line 24' }), { line: 24, fromChecker: false });
  assert.equal(readPlanned({ reason: 'Paras is already in' }), null, 'a case that cannot act is unplanned');
  assert.equal(readPlanned({ reason: null }), null);
  assert.equal(readPlanned({}), null);
  // a node has no reason of its own: its goal's reason is passed in
  assert.deepEqual(readPlanned({ goal: 'g1' }, 'steer by line 3'), { line: 3, fromChecker: false });
  assert.equal(readPlanned({ planned: 'yes' }), null, 'junk is not a planned steer');
});

test('readSteerTotals: the checker\'s own numbers, else the goals it listed', () => {
  const goals = [
    { p: 0.07, reason: 'steer by line 24' },
    { p: 0.05, reason: 'steer by line 24' },
    { p: 0.4, reason: 'Paras is already in' },
    { p: 0.2, reason: null }
  ];
  const fallback = readSteerTotals({ steer: 0.72 }, goals);
  assert.equal(fallback.fromChecker, false);
  assert.ok(Math.abs(fallback.planned - 0.12) < 1e-9);
  assert.ok(Math.abs(fallback.unplanned - 0.6) < 1e-9);
  assert.deepEqual(fallback.plannedBy.map(entry => [entry.line, Math.round(entry.p * 100)]), [[24, 12]]);

  const given = readSteerTotals({ steer: 0.72, planned: 0.13, plannedBy: [{ line: 24, p: 0.1 }, { line: 30, p: 0.03 }], unplanned: 0.59 }, goals);
  assert.deepEqual([given.planned, given.unplanned, given.steer, given.fromChecker], [0.13, 0.59, 0.72, true]);
  assert.deepEqual(given.plannedBy, [{ line: 24, p: 0.1 }, { line: 30, p: 0.03 }], 'most likely first, as the checker gave them');

  // only some of the fields: the rest is worked out
  const onlyPlanned = readSteerTotals({ steer: 0.5, planned: 0.2 }, []);
  assert.ok(Math.abs(onlyPlanned.unplanned - 0.3) < 1e-9);
  // no summary at all
  assert.deepEqual(readSteerTotals(undefined, []), { planned: 0, unplanned: 0, steer: 0, plannedBy: [], fromChecker: false });
  // the listed goals cannot be more than the whole steer
  assert.equal(readSteerTotals({ steer: 0.1 }, [{ p: 0.3, reason: 'steer by line 2' }]).planned, 0.1);
});

test('isSteerCase: a case whose action is steer, if lines too', () => {
  assert.equal(isSteerCase('Togedemaru vs Combusken if not first turn -> steer'), true);
  assert.equal(isSteerCase('  if web -> steer # on purpose'), true);
  assert.equal(isSteerCase('Togedemaru vs Combusken -> Fake Out'), false);
  assert.equal(isSteerCase('A vs B -> steer_helper'), false, 'a helper whose name starts with steer is not a steer');
  assert.equal(isSteerCase(''), false);
});

/* ---------- the model ---------- */

test('model: all of the steer is planned when every goal steers by a line, and the case says so', () => {
  for (const [name, tree] of [['the contract fields', plannedContractTree()], ['an older checker (reasons only)', movedTree()]]) {
    const model = modelOf(tree);
    const total = tree.summary.steer;
    assert.equal(model.summary.planned, formatPercent(total), name);
    assert.equal(model.summary.plannedValue > 0, true, name);
    assert.equal(model.summary.unplanned, '0%', name);
    assert.equal(model.summary.unplannedValue, 0, name);
    // the goals are planned, under their line
    assert.ok(model.steer.every(item => item.planned && item.planned.snapshotLine === 24 && item.planned.line === 23), name);
    assert.ok(model.steer.every(item => item.canFill === false && item.error === null && item.blocked === null), name);
    assert.equal(model.plannedSteers.length, 1, name);
    const [entry] = model.plannedSteers;
    assert.deepEqual([entry.line, entry.snapshotLine, entry.text, entry.items], [23, 24, 'Togedemaru vs Combusken if not first turn', [0, 1]], name);
    assert.equal(entry.pText, formatPercent(total), name);
    // the case itself: not "unused"
    const steerCase = model.cases.find(candidate => candidate.snapshotLine === 24);
    assert.deepEqual(steerCase.planned, { p: total, pText: formatPercent(total) }, name);
    assert.equal(steerCase.unused, false, name);
    assert.equal(model.cases.find(candidate => candidate.snapshotLine === 23).planned, null, 'an ordinary case is not a planned steer');
  }
});

test('model: the lines follow edits, and a deleted `-> steer` line is no link', () => {
  const shifted = modelOf(plannedContractTree(), ['# one', ...lines]);
  assert.equal(shifted.plannedSteers[0].line, 24);
  assert.equal(shifted.steer[0].planned.line, 24);
  const gone = modelOf(plannedContractTree(), lines.filter((line, index) => index !== 23));
  assert.equal(gone.plannedSteers[0].line, null);
  assert.equal(gone.plannedSteers[0].snapshotLine, 24);
  assert.equal(gone.steer[0].planned.line, null);
  assert.equal(gone.steer[0].planned.snapshotLine, 24);
});

test('model: planned and unplanned side by side (her real line)', () => {
  const { tree, model } = mixedModel();
  const planned = model.steer.filter(item => item.planned);
  const unplanned = model.steer.filter(item => !item.planned);
  assert.ok(planned.length > 0 && unplanned.length > 0, 'the plan steers on purpose in some places and misses others');
  assert.equal(planned.length + unplanned.length, tree.goals.length);
  const plannedMass = tree.goals.filter(goal => /^steer by line/.test(goal.reason || '')).reduce((sum, goal) => sum + goal.p, 0);
  assert.ok(Math.abs(model.summary.plannedValue - plannedMass) < 1e-9);
  assert.ok(Math.abs(model.summary.plannedValue + model.summary.unplannedValue - model.summary.steerValue) < 1e-9, 'steer is the two together');
  assert.equal(model.plannedSteers.reduce((count, entry) => count + entry.items.length, 0), planned.length);
  for (const entry of model.plannedSteers) for (const position of entry.items) assert.equal(model.steer[position].planned.snapshotLine, entry.snapshotLine);
});

test('plannedSteers: one entry per `-> steer` line, most likely first, with the goals that steer there', () => {
  const totals = readSteerTotals({ steer: 0.3 }, [
    { p: 0.05, reason: 'steer by line 30' },
    { p: 0.15, reason: 'steer by line 24' },
    { p: 0.1, reason: null }
  ]);
  const steer = [{ planned: { snapshotLine: 30 } }, { planned: { snapshotLine: 24 } }, { planned: null }];
  const entries = plannedSteers(totals, steer, { lineOf: snapshotLine => snapshotLine - 1, textOf: (snapshotLine, line) => `case at ${snapshotLine} / ${line} -> steer`, formatPercent });
  assert.deepEqual(entries.map(entry => [entry.snapshotLine, entry.line, entry.text, entry.items]), [
    [24, 23, 'case at 24 / 23', [1]],
    [30, 29, 'case at 30 / 29', [0]]
  ]);
});

/** The text report of a checker (no branch tree) as the model reads it. */
const textModel = reportText => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly2_order.line'), 'utf8');
  const report = parseReport(reportText);
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  return buildViewModel({ fileName: 'brawly2.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
};

test('model: the text report has no else steer in the model, and with no `steer by line` row all of its steer is unplanned', () => {
  const model = textModel(fs.readFileSync(path.join(fixtures, 'brawly2_order_prove.txt'), 'utf8'));
  assert.equal(model.mode, 'text');
  assert.ok(model.steer.length > 0);
  assert.equal(model.summary.plannedValue, 0);
  assert.equal(model.summary.unplanned, model.summary.steer);
  assert.deepEqual(model.plannedSteers, []);
  assert.equal('elseSteer' in model, false);
  assert.equal('elseSteerLine' in model, false);
});

test('model: a text report with `steer by line N` rows plans them, under that line', () => {
  const real = fs.readFileSync(path.join(fixtures, 'brawly2_order_prove.txt'), 'utf8');
  // the first two goals steer on purpose at line 24 (`!! steer by line 24`, as the checker prints it); the third is a case that cannot act
  const edited = real.replace('!! Paras is already in', '!! steer by line 24').replace('!! Paras has fainted', '!! steer by line 24');
  const model = textModel(edited);
  assert.deepEqual(model.steer.map(item => (item.planned ? item.planned.snapshotLine : null)), [24, 24, null]);
  assert.ok(Math.abs(model.summary.plannedValue - (0.523 + 0.389)) < 1e-9);
  assert.equal(model.summary.planned, formatPercent(0.523 + 0.389));
  assert.ok(Math.abs(model.summary.unplannedValue - (0.977 - 0.523 - 0.389)) < 1e-9);
  assert.equal(model.plannedSteers.length, 1);
  const [entry] = model.plannedSteers;
  assert.deepEqual([entry.snapshotLine, entry.line, entry.text, entry.items], [24, 23, 'Togedemaru vs Combusken if not first turn', [0, 1]]);
  // the third goal is still a case that cannot act, told from the reason alone
  assert.equal(model.steer[2].blocked.why, 'Paras is already in');
  assert.equal(model.steer[0].blocked, null);
  assert.equal(model.steer[0].canFill, false);
});

/* ---------- the editor: lenses, squiggles, the quick fix ---------- */

const withEditor = (settings, fn) => {
  const vscode = makeVscode(settings);
  const restore = installVscode(vscode);
  const loaded = ['../../src/diagnostics', '../../src/codelens', '../../src/settings', '../../src/code-actions'];
  for (const name of loaded) delete require.cache[require.resolve(name)];
  try {
    return fn(vscode);
  } finally {
    restore();
    for (const name of loaded) delete require.cache[require.resolve(name)];
  }
};

const titlesAt = (lenses, line) => lenses.filter(lens => lens.range.start.line === line).map(lens => lens.command.title);

test('code lens: a `-> steer` case says "planned steer" and how often, not "unused"', () => {
  withEditor({}, () => {
    const { LineCodeLenses } = require('../../src/codelens');
    const lenses = new LineCodeLenses(serviceFor(stateFor(plannedContractTree()))).provideCodeLenses(documentFor(planText));
    assert.equal(titlesAt(lenses, 23)[0], `$(milestone) planned steer: ${formatPercent(movedTree().summary.steer)} of fights`);
    assert.ok(titlesAt(lenses, 23).every(title => !title.includes('unused')));
    // without a share, it still says what it is
    const noShare = plannedContractTree();
    noShare.summary.plannedBy = [];
    noShare.cases.find(entry => entry.line === 24).uses = 0;
    const bare = new LineCodeLenses(serviceFor(stateFor(noShare))).provideCodeLenses(documentFor(planText));
    assert.equal(titlesAt(bare, 23)[0], '$(milestone) planned steer');
  });
});

test('code lens: the first line has the totals, planned and unplanned apart, and nothing hangs on an else steer line any more', () => {
  withEditor({}, () => {
    const { LineCodeLenses } = require('../../src/codelens');
    const first = lens => lens.range.start.line === 8;
    // all planned: the planned total, and an unplanned one of 0%
    const lenses = new LineCodeLenses(serviceFor(stateFor(plannedContractTree()))).provideCodeLenses(documentFor(planText));
    const top = lenses.filter(first).map(lens => lens.command.title);
    assert.match(top[0], /^\$\(beaker\) unplanned death [\d.<>%]+ · win 0%[^·]* · planned steer 12\.6% · unplanned steer 0%$/);
    assert.ok(!top.join(' ').includes('else steer'));
    assert.ok(!top.some(title => title.includes('fill the biggest gap')), 'nothing unplanned to fill');

    // no planned steer: no planned total; the unplanned one says how many open situations
    const blocked = new LineCodeLenses(serviceFor(stateFor(blockedTree()))).provideCodeLenses(documentFor(blockedPlan));
    const blockedTop = blocked.filter(lens => lens.range.start.line === 8).map(lens => lens.command.title);
    assert.match(blockedTop[0], /unplanned steer 96\.9% \(3 open situations\)$/);
    assert.ok(!blockedTop[0].includes('planned steer ·') && !/ · planned steer/.test(blockedTop[0]));
    // a lens on the old else steer line is gone
    const withElse = [...lines, 'else steer'].join('\n');
    const stale = new LineCodeLenses(serviceFor(stateFor(plannedContractTree()))).provideCodeLenses(documentFor(withElse));
    assert.deepEqual(titlesAt(stale, lines.length), []);
  });
});

test('code lens: "next" says planned steer or unplanned steer for a branch that ends in one', () => {
  withEditor({}, () => {
    const { LineCodeLenses } = require('../../src/codelens');
    const { tree, text, model } = mixedModel();
    const state = { status: 'done', version: 3, mode: 'tree', report: parseReport(''), good: { version: 3, text, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
    const lenses = new LineCodeLenses(serviceFor(state)).provideCodeLenses(documentFor(text));
    const nexts = lenses.map(lens => lens.command.title).filter(title => title.startsWith('next:'));
    assert.ok(nexts.some(title => title.includes('→ unplanned steer')), nexts.join('\n'));
    assert.ok(nexts.some(title => title.includes('→ planned steer')), nexts.join('\n'));
    assert.ok(nexts.every(title => !/→ steer\b/.test(title)), 'plain "steer" is gone');
    assert.ok(model.steer.length > 0);
  });
});

test('squiggles: only unplanned steers are problems, on the last line of the main plan', () => {
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const { tree, text } = mixedModel();
    const state = { status: 'done', version: 3, mode: 'tree', text, report: parseReport(''), good: { version: 3, text, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
    new LineDiagnostics(serviceFor(state)).update(documentFor(text));
    const list = vscode.collections[0].store.get('file:///plan.line');
    const goals = list.filter(diagnostic => diagnostic.code === 'unplanned-steer');
    const unplanned = tree.goals.filter(goal => !/^steer by line/.test(goal.reason || ''));
    assert.equal(goals.length, Math.min(unplanned.length, 8));
    assert.ok(goals.length > 0);
    // a spot no case matches says so; a spot where our mon fainted needs a send-in and says that instead (below)
    const sends = goals.filter(diagnostic => diagnostic.message.includes(': pick who comes in ('));
    assert.ok(goals.filter(diagnostic => !sends.includes(diagnostic)).every(diagnostic => diagnostic.message.endsWith('and no case covers it')));
    assert.ok(sends.every(diagnostic => !diagnostic.message.includes('no case covers it')));
    const anchor = lastMainLine(splitLines(text));
    assert.ok(goals.every(diagnostic => diagnostic.range.start.line === anchor), 'on the last line of the main plan, where the next case goes');
    assert.equal(list.some(diagnostic => diagnostic.message.includes('else steer')), false);
  });
  // all planned: nothing to mark
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(stateFor(plannedContractTree()))).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');
    assert.equal(list.filter(diagnostic => diagnostic.code === 'unplanned-steer').length, 0);
  });
});

test('squiggles: an interim build of the checker warned about an old else steer line (kind else-steer); the same quick fix applies', () => {
  const text = [...lines, 'else steer'].join('\n');
  const tree = plannedContractTree();
  tree.warnings = [...tree.warnings, { kind: 'else-steer', line: lines.length + 1, text: `line ${lines.length + 1}: else steer isn't needed any more; delete this line` }];
  const model = modelOf(tree, splitLines(text), text);
  const problem = model.problems.find(entry => entry.code === 'else-steer');
  assert.deepEqual([problem.line, problem.severity, problem.message], [lines.length, 'warning', "else steer isn't needed any more; delete this line"]);

  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const { LineCodeActions, wholeLine } = require('../../src/code-actions');
    new LineDiagnostics(serviceFor(stateFor(tree, text))).update(documentFor(text, 3));
    const list = vscode.collections[0].store.get('file:///plan.line');
    const diagnostic = list.find(entry => entry.code === 'else-steer');
    assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(diagnostic.range.start.line, lines.length);

    const document = documentFor(text);
    const actions = new LineCodeActions().provideCodeActions(document, diagnostic.range, { diagnostics: [diagnostic] });
    assert.equal(actions.length, 1);
    assert.equal(actions[0].title, 'Delete this line');
    assert.equal(actions[0].kind, vscode.CodeActionKind.QuickFix);
    assert.equal(actions[0].isPreferred, true);
    // the last line of the file: the line break before it goes too
    const [deleted] = actions[0].edit.deleted;
    assert.deepEqual([deleted.range.start.line, deleted.range.start.character, deleted.range.end.line, deleted.range.end.character], [lines.length - 1, lines[lines.length - 1].length, lines.length, 'else steer'.length]);

    // in the middle of a file: the whole line with its line break
    const middle = documentFor(['trainer: x', 'else steer', 'def h_x:', '  A vs B -> Gust'].join('\n'));
    const inMiddle = new LineCodeActions().provideCodeActions(middle, null, { diagnostics: [{ code: 'else-steer', range: { start: { line: 1 } } }] });
    const range = inMiddle[0].edit.deleted[0].range;
    assert.deepEqual([range.start.line, range.start.character, range.end.line, range.end.character], [1, 0, 2, 0]);
    assert.deepEqual([wholeLine(documentFor('else steer'), 0).end.character], [10], 'the only line of a file');

    // only ever the line it was about: a diagnostic that no longer points at an else line, or another kind, offers nothing
    assert.equal(new LineCodeActions().provideCodeActions(documentFor('trainer: x\nA vs B -> Gust'), null, { diagnostics: [{ code: 'else-steer', range: { start: { line: 1 } } }] }).length, 0);
    assert.equal(new LineCodeActions().provideCodeActions(document, null, { diagnostics: [{ code: 'shadowed', range: { start: { line: lines.length } } }] }).length, 0);
  });
});

test('else is a plan error: the checker\'s words on that line, an error squiggle, and Delete this line removes it', () => {
  const message = "else isn't part of Line any more: spots no case covers are unplanned steers; delete this line";
  // the error, from the text report
  const [error] = parseReport(`PLAN ERROR line 55: ${message}\n`).planErrors;
  assert.deepEqual([error.kind, error.line, error.message], ['else-steer', 55, message]);
  assert.equal(parseReport("PLAN ERROR line 7: else steer isn't part of Line any more\n").planErrors[0].kind, 'else-steer');
  assert.equal(parseReport('PLAN ERROR line 7: elsewhere is not a mon\n').planErrors[0].kind, 'other', 'only the else line');

  // a plan that still has one: an error on its line, over the code of the line
  assert.equal(lines[54], 'else steer');
  const state = stateFor(movedTree(), planText);
  state.report = parseReport(`PLAN ERROR line 55: ${message}\n`);
  const model = buildViewModel({ fileName: 'brawly2.line', lines, documentVersion: 3, state, cursorLine: 0 });
  assert.deepEqual(model.problems, [{ line: 54, start: 0, end: 'else steer'.length, severity: 'error', message, code: 'else-steer', related: [] }]);

  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const { LineCodeActions } = require('../../src/code-actions');
    new LineDiagnostics(serviceFor(state)).update(documentFor(planText, 3));
    const list = vscode.collections[0].store.get('file:///plan.line');
    // an error: nothing else is listed while it stands, and it is the only thing
    assert.deepEqual(list.map(diagnostic => [diagnostic.code, diagnostic.severity, diagnostic.range.start.line, diagnostic.message]), [['else-steer', vscode.DiagnosticSeverity.Error, 54, message]]);

    const document = documentFor(planText);
    const [action, ...others] = new LineCodeActions().provideCodeActions(document, list[0].range, { diagnostics: list });
    assert.equal(others.length, 0);
    assert.equal(action.title, 'Delete this line');
    assert.equal(action.kind, vscode.CodeActionKind.QuickFix);
    assert.deepEqual(action.diagnostics, list);
    const range = action.edit.deleted[0].range;
    // the line with its line break (the file goes on after it, or it is the last line and the break before it goes)
    assert.equal(range.start.line === 54 && range.end.line === 55, true);
  });

  // nothing offers else any more, and a plan with none is not flagged
  const top = completionItems(completionContext('', 0, completionData), completionData).map(entry => entry.label);
  assert.ok(!top.some(label => /^else\b/.test(label)));
  const without = lines.filter((line, index) => index !== 54);
  const clean = buildViewModel({ fileName: 'brawly2.line', lines: without, documentVersion: 3, state: stateFor(plannedContractTree(), without.join('\n')), cursorLine: 0 });
  assert.deepEqual(clean.problems.filter(problem => problem.severity === 'error'), []);
});

test('the else-steer warning in the text report is the same warning', () => {
  const warning = parseWarning("line 55: else steer isn't needed any more; delete this line");
  assert.deepEqual([warning.kind, warning.line, warning.message], ['else-steer', 55, "else steer isn't needed any more; delete this line"]);
  assert.deepEqual(parseReport("WARNING line 55: else steer isn't needed any more; delete this line\n").warnings.map(entry => [entry.kind, entry.line]), [['else-steer', 55]]);
  assert.deepEqual(warningsFromTree({ warnings: [{ kind: 'else-steer', line: 55, text: "line 55: else steer isn't needed any more" }] }).map(entry => [entry.kind, entry.line]), [['else-steer', 55]]);
  assert.equal(parseWarning('line 5: else is fine here').kind, 'other');
});

/* ---------- fill and the lines of the plan without an else steer ---------- */

test('fill: the new case goes after the last case of the main line, above the helpers', () => {
  // no else steer, no helpers: the end of the file, as before
  assert.deepEqual(insertionPoint(['trainer: x', 'A vs B -> Gust']), { line: 1, character: 14, prefix: '\n', suffix: '\n' });
  // helpers come after the main line: the new case goes above the first one
  const withHelpers = ['trainer: x', 'A vs B -> h_x', '', '# the helper', 'def h_x:', '  A vs B -> Gust'];
  assert.deepEqual(insertionPoint(withHelpers), { line: 1, character: 13, prefix: '\n', suffix: '' });
  // nothing but a helper
  assert.deepEqual(insertionPoint(['def h_x:', '  A vs B -> Gust']), { line: 0, character: 0, prefix: '', suffix: '\n' });
});

test('lastMainLine: the last line with content before the first def, or the end', () => {
  assert.equal(lastMainLine(['trainer: x', 'A vs B -> Gust', '', '# done']), 1);
  assert.equal(lastMainLine(['trainer: x', 'A vs B -> h_x', '# the helper', 'def h_x:', '  A vs B -> Gust']), 1);
  assert.equal(lastMainLine(['# nothing yet']), 0);
});

/* ---------- the language: turns: N and <move> left ---------- */

const grammarPath = path.join(__dirname, '../../syntaxes/line.tmLanguage.json');
const loadGrammar = async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
  await oniguruma.loadWASM(wasm);
  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({ createOnigScanner: sources => new oniguruma.OnigScanner(sources), createOnigString: text => new oniguruma.OnigString(text) }),
    loadGrammar: async scopeName => (scopeName === 'source.line' ? vsctm.parseRawGrammar(fs.readFileSync(grammarPath, 'utf8'), grammarPath) : null)
  });
  return registry.loadGrammar('source.line');
};
const tokens = (grammar, text) =>
  grammar
    .tokenizeLine(text, vsctm.INITIAL)
    .tokens.map(token => ({ text: text.slice(token.startIndex, token.endIndex), scope: token.scopes[token.scopes.length - 1] }))
    .filter(token => token.text.trim() !== '');
const scopeOf = (list, text) => (list.find(token => token.text === text) || {}).scope;

test('grammar: the turns header and the PP condition', async () => {
  const grammar = await loadGrammar();
  const turns = tokens(grammar, 'turns: 40 # a long fight');
  assert.equal(scopeOf(turns, 'turns'), 'keyword.other.header-key.line');
  assert.equal(scopeOf(turns, ':'), 'punctuation.separator.key-value.line');
  assert.equal(scopeOf(turns, '40'), 'constant.numeric.turns.line');
  assert.equal(scopeOf(turns, '# a long fight'), 'comment.line.number-sign.line');

  const pp = tokens(grammar, 'Togedemaru vs Hitmontop if first turn, Fake Out left -> Fake Out');
  assert.equal(scopeOf(pp, 'left'), 'support.constant.pp.line');
  assert.equal(scopeOf(pp, 'first turn'), 'support.constant.field.line');
  assert.equal(scopeOf(pp.slice(0, 8), 'Fake Out'), 'support.function.move.line', 'the move in the condition is a move, not a mon');
  const negated = tokens(grammar, 'Togedemaru vs Hitmontop if no Fake Out left -> Spark');
  assert.equal(scopeOf(negated, 'no'), 'keyword.operator.negation.line');
  assert.equal(scopeOf(negated, 'Fake Out'), 'support.function.move.line');
  assert.equal(scopeOf(negated, 'left'), 'support.constant.pp.line');
  // an if line
  const ifLine = tokens(grammar, '  if Spark left -> Spark');
  assert.equal(scopeOf(ifLine, 'left'), 'support.constant.pp.line');
  assert.equal(scopeOf(ifLine, 'Spark'), 'support.function.move.line');
  // the other conditions around it keep their colours
  const around = tokens(grammar, 'Togedemaru vs Hitmontop if Hitmontop slp, Hitmontop 0-18, Fake Out left, me crit -> Spark');
  assert.equal(scopeOf(around, 'slp'), 'constant.language.status.line');
  assert.equal(scopeOf(around, '0-18'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(around, 'crit'), 'support.constant.event.line');
  assert.equal(scopeOf(around, 'Fake Out'), 'support.function.move.line');
  assert.equal(around.filter(token => token.text === 'Hitmontop' && token.scope === 'entity.name.type.mon.line').length, 3, 'the matchup and both mons of the conditions');
  // else is not a keyword any more
  assert.ok(tokens(grammar, 'else steer').every(token => !token.scope.includes('keyword.control')));
});

const completionData = {
  boxMons: [
    { species: 'Togedemaru', nickname: '', handle: 'Togedemaru', item: '', level: 21, moves: ['Fake Out', 'Spark', 'Nuzzle'] },
    { species: 'Masquerain', nickname: '', handle: 'Masquerain', item: '', level: 21, moves: ['Gust', 'Bubble Beam'] }
  ],
  partyNames: ['Togedemaru', 'Masquerain'],
  foes: ['Hitmontop', 'Combusken'],
  trainers: [],
  boxFiles: [],
  items: [],
  helpers: []
};
const complete = text => {
  const context = completionContext(text, text.length, completionData);
  return { context, items: completionItems(context, completionData) };
};

test('completion: the turns header is offered and takes a number by hand; else steer is not offered', () => {
  const top = complete('');
  const labels = top.items.map(item => item.label);
  assert.ok(labels.includes('turns:'));
  assert.equal(top.items.find(item => item.label === 'turns:').insertText, 'turns: ');
  assert.match(top.items.find(item => item.label === 'turns:').documentation, /1 to 200 \(default 40\)/);
  assert.ok(!labels.includes('else steer'));
  assert.equal(complete('turns: ').context.kind, 'none');
  assert.deepEqual(complete('turns: 4').items, []);
  // `steer` stays an action word: a planned steer
  const action = complete('Togedemaru vs Hitmontop -> ');
  assert.ok(action.items.some(item => item.label === 'steer' && /planned steer/.test(item.detail)));
});

test('completion: "<move> left" for the moves of the mon that is in, and "left" after a move name', () => {
  const afterIf = complete('Togedemaru vs Hitmontop if ');
  assert.equal(afterIf.context.kind, 'condition');
  const labels = afterIf.items.map(item => item.label);
  for (const word of ['Fake Out left', 'Spark left', 'Nuzzle left', 'first turn']) assert.ok(labels.includes(word), word);
  assert.ok(!labels.includes('Gust left'), 'the moves of the mon that is in, not of the whole party');
  assert.match(afterIf.items.find(item => item.label === 'Fake Out left').detail, /PP/);

  // after a comma, after no, in an if line, with a matchup of its own
  assert.ok(complete('Togedemaru vs Hitmontop if first turn, ').items.some(item => item.label === 'Spark left'));
  const negated = complete('Togedemaru vs Hitmontop if no ');
  assert.equal(negated.context.kind, 'condition');
  assert.ok(negated.items.some(item => item.label === 'Fake Out left'));
  assert.ok(complete('Togedemaru vs Hitmontop if first turn, Fake O').items.some(item => item.label === 'Fake Out left'));
  assert.ok(complete('if Masquerain vs Hitmontop if ').items.some(item => item.label === 'Gust left'));

  // the word after the move: `left`, or a count first (an HP-style number: 1, 1-2, 2+)
  const suffix = complete('Togedemaru vs Hitmontop if first turn, Fake Out ');
  assert.equal(suffix.context.kind, 'condition-suffix');
  assert.equal(suffix.context.subject, 'Fake Out');
  assert.deepEqual(suffix.items.map(item => item.label), ['left', 'spare', '1 left', '2+ left', '1-2 left', '1 spare', '2+ spare', '1-2 spare']);
  assert.match(suffix.items.find(item => item.label === '2+ left').detail, /2 or more/);
  // no Fake Out left: the negated form has no count
  const negatedSuffix = complete('Togedemaru vs Hitmontop if no Spark ');
  assert.deepEqual(negatedSuffix.items.map(item => item.label), ['left', 'spare']);
  // a mon's suffix list is not touched
  assert.ok(complete('Togedemaru vs Hitmontop if Hitmontop ').items.some(item => item.label === 'slp'));

  // a line with no matchup (an if line under a case) takes the mon of the case above it
  const inherited = completionItems(completionContext('  if ', 5, { ...completionData, inheritedOur: ['Togedemaru'] }), { ...completionData, inheritedOur: ['Togedemaru'] });
  assert.ok(inherited.some(item => item.label === 'Fake Out left'));
});

/* ---------- the text report of the checker that has the planned / unplanned split (real output, 2026-11-28) ---------- */

test('real text report: the summary, the totals row, the notes on the cases, the notes under a steer row, the warnings', () => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_order_new_prove.txt'), 'utf8'));
  assert.equal(report.cases.length, 29);
  assert.equal(report.steerRow.text, '97.1%', 'the row that totals the steer no case acts on');
  assert.deepEqual([report.summary.planned.text, report.summary.unplanned.text, report.summary.steer.text, report.summary.coverageErrors], ['0%', '97.1%', '97.1%', 3]);
  assert.deepEqual(report.warnings.map(warning => [warning.kind, warning.line]), [['self-switch', 17], ['self-switch', 52], ['else-steer', 55]]);

  // line 17 cannot act in 97.1% of fights; line 19 and 21 fit spots it caught
  const seventeen = report.cases.find(entry => entry.line === 17);
  assert.equal(seventeen.usage.text, '97.8%');
  assert.deepEqual(seventeen.blockedNote.why.map(item => item.why), ['Paras is already in', 'Paras has fainted']);
  assert.ok(Math.abs(seventeen.blockedNote.p - 0.971) < 1e-9 && Math.abs(seventeen.blockedNote.why[0].p - 0.578) < 1e-9);
  assert.deepEqual(report.cases.find(entry => entry.line === 19).caughtBy, { line: 17, p: 0.578 });
  assert.equal(report.cases.find(entry => entry.line === 19).unused, true, 'the note does not hide that the case is unused');
  assert.equal(report.cases.find(entry => entry.line === 14).blockedNote, undefined);

  assert.deepEqual(report.steer.map(item => [item.goalId, item.coverageError, item.blockedNote]), [
    ['g1', true, { line: 17, why: 'Paras is already in', fits: 19 }],
    ['g2', true, { line: 17, why: 'Paras has fainted', fits: 21 }],
    ['g3', true, { line: 17, why: 'Paras is already in', fits: 19 }]
  ]);
  assert.equal(report.steer[0].situation, 'Paras 30-38 vs Combusken full');
  assert.deepEqual(report.steer[0].tags, ['foe spe +1']);
});

test('real text report: the model has the lines, the case that fits and the move, as the tree has', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly2_order.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_order_new_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'brawly2.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  assert.equal(model.mode, 'text');
  assert.deepEqual([model.summary.planned, model.summary.unplanned, model.summary.plannedValue], ['0%', '97.1%', 0]);
  assert.deepEqual(model.plannedSteers, []);
  const [first, second] = model.steer;
  assert.deepEqual(first.blocked, { line: 16, snapshotLine: 17, why: 'Paras is already in', fits: { line: 18, snapshotLine: 19, canMove: true, moveFirst: 17 }, fromChecker: true });
  assert.deepEqual([second.blocked.why, second.blocked.fits.line, second.blocked.fits.canMove], ['Paras has fainted', 20, true]);
  assert.equal(first.canFill, false);
  assert.equal(first.planned, null);
  // the case that cannot act, and the cases that fit what it caught
  assert.equal(model.blockedCases.length, 1);
  assert.equal(model.blockedCases[0].message, "can't act in 97.1% of fights: Paras is already in (57.8%), Paras has fainted (39.3%)");
  assert.deepEqual(model.blockedCases[0].fits.map(fit => fit.line), [18, 20]);
  const caught = model.cases.find(entry => entry.snapshotLine === 19);
  assert.deepEqual([caught.caughtBy.line, caught.caughtBy.snapshotLine, caught.caughtBy.pText], [16, 17, '57.8%']);
  // the old else steer line, which the checker warns about
  const warning = model.problems.find(problem => problem.code === 'else-steer');
  assert.equal(warning.line, 54);
  assert.equal(warning.severity, 'warning');
});

test('real sampled text report: a planned row, blocked rows, a case that both blocks and fits, and the paste line is not a note', () => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_moved_new_prove.txt'), 'utf8'));
  assert.deepEqual(report.notes, ['(too many branches to enumerate: sampled fights instead; --prove insists)']);
  assert.equal(report.steerRow.text, '87.0%');
  // "planned steer 13.0%   unplanned steer 79.4%   unplanned after a death 7.5%": the three end states (win 0) add up to every fight, and
  // the unplanned steer is the last two together (the "unplanned steer (no case acts)" row of the cases table, 87.0%, is their sum)
  assert.deepEqual([report.summary.planned.text, report.summary.unplanned.text, report.summary.unplannedNoDeath.text, report.summary.afterDeath.text], ['13.0%', '86.9%', '79.4%', '7.5%']);
  assert.equal(report.summary.steer.text, '99.9%', 'the steer is all of them together');
  assert.equal(report.summary.deathError.text, '0.67%');
  assert.equal(report.steer.length, 9);
  assert.deepEqual([report.steer[0].plannedLine, report.steer[0].situation, report.steer[0].share.text], [24, 'Togedemaru full vs Combusken 1', '13.0%']);
  assert.ok(report.steer.slice(1).every(item => item.plannedLine === null && item.coverageError && item.goalId === null), 'the sampled report has the ERROR flag and no goal ids');
  assert.equal(report.steer[1].situation, 'Togedemaru 6-39 vs Hitmontop 19-56');
  assert.deepEqual(report.steer[1].blockedNote, { line: 27, why: 'Togedemaru cannot use Fake Out here', fits: 29 });
  assert.equal(report.steer[2].blockedNote.fits, null, 'no case after it fits');
  assert.equal(report.steer[4].blockedNote, undefined, 'a row with no note');

  const twenty9 = report.cases.find(entry => entry.line === 29);
  assert.equal(twenty9.death.text, '0.31%');
  assert.equal(twenty9.ai[0].move, 'machpunch');
  assert.deepEqual(twenty9.blockedNote.why, [{ why: 'Masquerain has fainted', p: 0 }]);
  assert.deepEqual(twenty9.caughtBy, { line: 27, p: 0.725 });
});

test('real sampled text report: the model lists the planned steer under its line and the blocked ones with their cards', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly2_moved.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_moved_new_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'brawly2.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  assert.deepEqual(model.plannedSteers.map(entry => [entry.line, entry.snapshotLine, entry.text, entry.pText, entry.items]), [[23, 24, 'Togedemaru vs Combusken if not first turn', '13.0%', [0]]]);
  assert.deepEqual([model.summary.planned, model.summary.unplanned, model.summary.steer, model.summary.stillGoing], ['13.0%', '86.9%', '99.9%', null]);
  // the unplanned steer says how much of it is after a death, and the death number has its error
  assert.deepEqual([model.summary.unplannedNoDeath, model.summary.afterDeath, model.summary.unplannedDeath, model.summary.deathError], ['79.4%', '7.5%', '7.5%', '0.67%']);
  assert.equal(model.sampled, true);
  assert.deepEqual(model.notes, [], 'the sampled note is said by the panel in its own words');
  assert.ok(model.steer[0].planned && !model.steer[0].canFill && model.steer[0].blocked === null);
  // a case that cannot act and has a case below it that fits: but moving it above would hide the Fake Out case (same mons), so no button, and it says why
  assert.deepEqual(model.steer[1].blocked.fits, { line: 28, snapshotLine: 29, canMove: false, whyNot: 'line 27 is another case for the same mons: it would stop running' });
  assert.equal(model.steer[2].blocked.fits, null);
  // the steer case itself: planned steer and its share, from the row of the planned list
  assert.deepEqual(model.cases.find(entry => entry.snapshotLine === 24).planned, { p: 0.13, pText: '13.0%' });
  assert.deepEqual(model.blockedCases.map(entry => entry.snapshotLine), [23, 27, 29, 31, 36]);
  assert.equal(model.blockedCases[1].message, "can't act in 75.7% of fights: Togedemaru cannot use Fake Out here");
  // one reason is told once, without a share of its own
  assert.equal(model.blockedCases[0].message, "can't act in 0.85% of fights: Togedemaru cannot use Fake Out here");
  assert.equal(model.cases.find(entry => entry.snapshotLine === 29).caughtBy.pText, '72.5%');
});

/* ---------- the tree JSON of the checker that has the split (real output, 2026-11-28) ---------- */

test('real output: the fields as the checker prints them are the fields the readers take', () => {
  const tree = realSplitTree();
  // the by-hand fields of the contract have the same shape as the real ones
  const overlay = plannedContractTree();
  for (const key of ['planned', 'plannedBy', 'unplanned']) assert.equal(typeof tree.summary[key], typeof overlay.summary[key], key);
  assert.deepEqual(Object.keys(tree.summary.plannedBy[0]).sort(), Object.keys(overlay.summary.plannedBy[0]).sort());
  assert.deepEqual(tree.goals.filter(goal => goal.planned).map(goal => goal.planned), [{ line: 24 }, { line: 24 }]);
  assert.ok(tree.goals.filter(goal => !goal.planned).every(goal => goal.planned === null), 'null on every other goal');
  assert.ok(Math.abs(tree.summary.planned + tree.summary.unplanned - tree.summary.steer) < 1e-9, 'steer is both, for older readers');

  const model = modelOf(tree);
  assert.deepEqual([model.summary.planned, model.summary.unplanned, model.summary.steer], [formatPercent(tree.summary.planned), formatPercent(tree.summary.unplanned), formatPercent(tree.summary.steer)]);
  assert.deepEqual(model.steer.map(item => (item.planned ? item.planned.line : null)), [null, null, 23, null, 23, null, null, null, null, null]);
  assert.deepEqual(model.plannedSteers.map(entry => [entry.line, entry.items, entry.pText]), [[23, [2, 4], formatPercent(tree.summary.plannedBy[0].p)]]);
  // the unplanned goals are cases that cannot act (and one with no case at all)
  assert.equal(model.steer.filter(item => item.blocked).length, 7);
  assert.equal(model.steer[7].blocked, null, 'a goal no case matches');
  assert.equal(model.steer[7].planned, null);
  assert.equal(model.steer[0].blocked.fromChecker, true);
  assert.equal(model.steer[5].blocked.fits, null, 'no case after it fits');
  // the `-> steer` case
  assert.equal(model.cases.find(entry => entry.snapshotLine === 24).planned.pText, formatPercent(tree.summary.plannedBy[0].p));
  // the old last line of her plan gets the checker's warning (line 55 of the file the checker read, line 54 here)
  const warning = model.problems.find(problem => problem.code === 'else-steer');
  assert.deepEqual([warning.line, warning.severity, warning.message], [54, 'warning', "else steer isn't needed any more: spots no case covers are unplanned steers; delete this line"]);
  assert.equal(lines[54], 'else steer');
});

test('real output: only the unplanned goals that no case line says anything about are problems of their own', () => {
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(stateFor(realSplitTree(), planText))).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');
    // the goals whose blocking case is named have a warning on that case instead; the one with no case at all is listed, on the last line of the main plan
    assert.deepEqual(list.filter(diagnostic => diagnostic.code === 'unplanned-steer').map(diagnostic => diagnostic.range.start.line), [lastMainLine(lines)]);
    assert.deepEqual(list.filter(diagnostic => diagnostic.code === 'blocked').map(diagnostic => diagnostic.range.start.line), [26, 35], 'lines 27 and 36 cannot act where the goals are');
    assert.ok(list.some(diagnostic => diagnostic.code === 'else-steer'));
    assert.ok(!list.some(diagnostic => diagnostic.message.includes('no case covers it') && diagnostic.range.start.line === 23), 'a planned steer is no problem');
  });
});

/* ---------- the PP condition with a count: <move> 2+ left, <move> 1 left, <move> 1-2 left ---------- */

test('grammar: the count before left is an HP-style number, and the move is a move', async () => {
  const grammar = await loadGrammar();
  for (const [text, count] of [
    ['Togedemaru vs Poliwhirl if Fake Out 2+ left -> Fake Out', '2+'],
    ['Togedemaru vs Poliwhirl if first turn, Fake Out 1 left -> Spark', '1'],
    ['  if Fake Out 1-2 left -> Spark', '1-2']
  ]) {
    const list = tokens(grammar, text);
    assert.equal(scopeOf(list, count), 'constant.numeric.hp.line', text);
    assert.equal(scopeOf(list, 'left'), 'support.constant.pp.line', text);
    assert.equal(list.find(token => token.text === 'Fake Out').scope, 'support.function.move.line', text);
  }
  // and the HP of a mon right next to it is still an HP
  const mixed = tokens(grammar, 'Togedemaru vs Poliwhirl if Fake Out 2+ left, Hitmontop 0-18 -> Spark');
  assert.deepEqual([scopeOf(mixed, '2+'), scopeOf(mixed, '0-18'), scopeOf(mixed, ',')], ['constant.numeric.hp.line', 'constant.numeric.hp.line', 'punctuation.separator.comma.line']);
});

test('completion: after the move the count and left are offered, after the count only left, and after no only left', () => {
  const counts = complete('Togedemaru vs Poliwhirl if Fake Out ');
  assert.deepEqual(counts.items.map(item => item.label), ['left', 'spare', '1 left', '2+ left', '1-2 left', '1 spare', '2+ spare', '1-2 spare']);
  // typing the number narrows to the counts: the context is still the word after the move
  const typing = complete('Togedemaru vs Poliwhirl if Fake Out 2');
  assert.equal(typing.context.kind, 'condition-suffix');
  assert.deepEqual([typing.context.subject, typing.context.partial], ['Fake Out', '2']);
  assert.ok(typing.items.some(item => item.label === '2+ left'));
  // after the count: left
  for (const count of ['1', '1-2', '2+']) {
    const after = complete(`Togedemaru vs Poliwhirl if Fake Out ${count} `);
    assert.equal(after.context.kind, 'condition-suffix', count);
    assert.deepEqual([after.context.subject, after.context.partial], ['Fake Out', ''], count);
    assert.deepEqual(after.items.map(item => item.label), ['left', 'spare'], count);
    const typed = complete(`Togedemaru vs Poliwhirl if Fake Out ${count} le`);
    assert.deepEqual([typed.context.partial, typed.items.map(item => item.label)], ['le', ['left', 'spare']], count);
    assert.equal(typed.context.start, `Togedemaru vs Poliwhirl if Fake Out ${count} `.length);
  }
  // not for a mon's HP: "Hitmontop 0-18 " is still the suffix list of a mon
  const mon = complete('Togedemaru vs Poliwhirl if Hitmontop 0-18 ');
  assert.equal(mon.context.kind, 'condition');
  assert.ok(!mon.items.some(item => item.label === 'left'));
  // a move that is not one of the mon that is in is not offered a left
  assert.equal(complete('Togedemaru vs Poliwhirl if Gust ').context.kind, 'condition');
  // after a comma too, and in an if line that continues the matchup of its case
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if first turn, Spark 1-2 ').items.map(item => item.label), ['left', 'spare']);
  const inherited = { ...completionData, inheritedOur: ['Togedemaru'] };
  const ifLine = completionItems(completionContext('  if Nuzzle ', 12, inherited), inherited);
  assert.deepEqual(ifLine.map(item => item.label), ['left', 'spare', '1 left', '2+ left', '1-2 left', '1 spare', '2+ spare', '1-2 spare']);
});

/* ---------- `and` joins conditions like a comma ---------- */

test('grammar: and between conditions is a separator keyword, in every line that has conditions', async () => {
  const grammar = await loadGrammar();
  const AND = 'keyword.operator.logical.and.line';
  for (const text of [
    'Togedemaru vs Poliwhirl if first turn and Fake Out 2+ left -> Fake Out',
    '  if flinched and me crit -> Gust',
    '  first turn and Fake Out left -> Fake Out',
    '  then Togedemaru vs Hitmontop if no Fake Out left and Hitmontop 0-18 -> Spark',
    'Masquerain vs Kubfu if web, flinched and Kubfu ate -> Gust',
    'Togedemaru vs Hitmontop: ',
    'Togedemaru vs Hitmontop if first turn and Fake Out left:'
  ]) {
    const list = tokens(grammar, text);
    const separators = list.filter(token => token.text === 'and');
    if (text.includes(' and ')) assert.ok(separators.length > 0 && separators.every(token => token.scope === AND), text);
  }

  // what is around it keeps its colours: a field word, a move with a count, a mon with an HP, an item
  const mixed = tokens(grammar, 'Togedemaru vs Poliwhirl if first turn and Fake Out 2+ left and Hitmontop 0-18 -> Fake Out');
  assert.deepEqual(
    [scopeOf(mixed, 'first turn'), scopeOf(mixed, 'Fake Out'), scopeOf(mixed, '2+'), scopeOf(mixed, 'left'), scopeOf(mixed, '0-18')],
    ['support.constant.field.line', 'support.function.move.line', 'constant.numeric.hp.line', 'support.constant.pp.line', 'constant.numeric.hp.line']
  );
  assert.equal(mixed.filter(token => token.text === 'and').length, 2);
  // a status next to it is not swallowed into a move name
  const status = tokens(grammar, 'Togedemaru vs Hitmontop if Hitmontop slp and Fake Out left -> Spark');
  assert.equal(scopeOf(status, 'slp'), 'constant.language.status.line');
  assert.equal(scopeOf(status, 'Fake Out'), 'support.function.move.line');
  // the item of `ate` stops at and
  const ate = tokens(grammar, 'Togedemaru vs Hitmontop if Kubfu ate Iapapa and first turn -> Spark');
  assert.equal(scopeOf(ate, 'Iapapa'), 'string.unquoted.item.line');
  assert.equal(scopeOf(ate, 'first turn'), 'support.constant.field.line');
  // the matchup words around an if line are not part of a move name either
  const then = tokens(grammar, '  then Togedemaru vs Hitmontop if no Fake Out left -> Spark');
  assert.deepEqual([scopeOf(then, 'Togedemaru'), scopeOf(then, 'Hitmontop'), scopeOf(then, 'Fake Out'), scopeOf(then, 'no')], ['entity.name.type.mon.line', 'entity.name.type.mon.line', 'support.function.move.line', 'keyword.operator.negation.line']);
  // it is only a keyword among conditions: a name in a header or after the arrow stays what it is
  assert.ok(tokens(grammar, 'trainer: Dan and Sue').every(token => token.scope !== AND));
  assert.ok(tokens(grammar, 'party: Sandslash, Mr. Mime').every(token => token.scope !== AND));
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop -> Fake Out'), 'Fake Out'), 'support.function.move.line');
  // a comma still does it
  assert.equal(scopeOf(tokens(grammar, 'Masquerain vs Kubfu if web, flinched -> Gust'), ','), 'punctuation.separator.comma.line');
});

test('completion: after and the next condition is offered, as after a comma', () => {
  const afterAnd = complete('Togedemaru vs Poliwhirl if first turn and ');
  assert.equal(afterAnd.context.kind, 'condition');
  assert.deepEqual([afterAnd.context.partial, afterAnd.context.start], ['', 'Togedemaru vs Poliwhirl if first turn and '.length]);
  const labels = afterAnd.items.map(item => item.label);
  for (const word of ['Fake Out left', 'Spark left', 'first turn', 'flinched', 'Hitmontop']) assert.ok(labels.includes(word), word);

  // the same after a comma, and the two mixed
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if first turn, ').items.map(item => item.label), labels);
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if web, flinched and ').items.map(item => item.label), labels);

  // what is being typed is the piece after the last separator
  const typing = complete('Togedemaru vs Poliwhirl if first turn and Fake O');
  assert.deepEqual([typing.context.kind, typing.context.partial], ['condition', 'Fake O']);
  assert.equal(typing.context.start, 'Togedemaru vs Poliwhirl if first turn and '.length);
  assert.ok(typing.items.some(item => item.label === 'Fake Out left'));

  // a move, a count, an event with an item, a mon and its status: each reads as the start of the piece
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if first turn and Fake Out ').items.map(item => item.label), ['left', 'spare', '1 left', '2+ left', '1-2 left', '1 spare', '2+ spare', '1-2 spare']);
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if first turn and Fake Out 2+ ').items.map(item => item.label), ['left', 'spare']);
  assert.deepEqual(complete('Togedemaru vs Poliwhirl if first turn and no Fake Out ').items.map(item => item.label), ['left', 'spare']);
  const ate = complete('Togedemaru vs Poliwhirl if Hitmontop slp and Hitmontop ate ');
  assert.equal(ate.context.kind, 'item');
  assert.equal(complete('Togedemaru vs Poliwhirl if first turn and Hitmontop ').context.kind, 'condition-suffix');

  // an if line (no matchup of its own) and a block line
  assert.equal(complete('  if flinched and ').context.kind, 'condition');
  const inherited = { ...completionData, inheritedOur: ['Togedemaru'] };
  const ifLine = completionItems(completionContext('  if flinched and ', 18, inherited), inherited);
  assert.ok(ifLine.some(item => item.label === 'Fake Out left'));

  // the word and is only a separator between conditions: a mon whose name has it inside is not split
  assert.equal(complete('Togedemaru vs Poliwhirl if Sandslash ').context.kind, 'condition');
});

/* ---------- save: <mon> <move> for <foe>, <foe>, the `spare` condition, and the save-spend warning ---------- */

const { savesFromLines } = require('../../src/core/lines');
const { saveSpendMessage } = require('../../src/core/report');

test('grammar: the save header, complete and while it is being typed', async () => {
  const grammar = await loadGrammar();
  const complete = tokens(grammar, 'save: Togedemaru Fake Out for Combusken, Poliwhirl');
  assert.deepEqual(
    ['save', ':', 'Togedemaru', 'Fake Out', 'for', 'Combusken', ',', 'Poliwhirl'].map(word => scopeOf(complete, word)),
    [
      'keyword.other.header-key.line',
      'punctuation.separator.key-value.line',
      'entity.name.type.mon.line',
      'support.function.move.line',
      'keyword.operator.for.line',
      'entity.name.type.mon.line',
      'punctuation.separator.comma.line',
      'entity.name.type.mon.line'
    ]
  );
  // and works for a comma, a comment ends it
  const joined = tokens(grammar, 'save: Togedemaru Fake Out for Combusken and Poliwhirl # one each');
  assert.equal(scopeOf(joined, 'and'), 'keyword.operator.logical.and.line');
  assert.equal(scopeOf(joined, 'Poliwhirl'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(joined, '# one each'), 'comment.line.number-sign.line');
  // a foe with a space in its name stays one name
  assert.equal(scopeOf(tokens(grammar, 'save: Togedemaru Fake Out for Tapu Fini, Mr. Mime'), 'Tapu Fini'), 'entity.name.type.mon.line');
  // half written: the key is a key, and `for` is a keyword as soon as it is there
  assert.equal(scopeOf(tokens(grammar, 'save:'), 'save'), 'keyword.other.header-key.line');
  const typing = tokens(grammar, 'save: Togedemaru Fake Out for');
  assert.equal(scopeOf(typing, 'for'), 'keyword.operator.for.line');
  assert.equal(scopeOf(typing, 'Togedemaru'), 'entity.name.type.mon.line');
  // `save` is only a header at the start of a line
  assert.notEqual(scopeOf(tokens(grammar, 'Masquerain vs Kubfu if web -> save'), 'save'), 'keyword.other.header-key.line');
});

test('grammar: spare is the PP keyword like left, with a count and with no', async () => {
  const grammar = await loadGrammar();
  for (const [text, count] of [
    ['Togedemaru vs Poliwhirl if Fake Out spare -> Fake Out', null],
    ['Togedemaru vs Poliwhirl if first turn and Fake Out 2+ spare -> Fake Out', '2+'],
    ['  if Fake Out 1-2 spare -> Spark', '1-2'],
    ['Togedemaru vs Poliwhirl if no Fake Out spare, first turn -> Spark', null]
  ]) {
    const list = tokens(grammar, text);
    assert.equal(scopeOf(list, 'spare'), 'support.constant.pp.line', text);
    assert.equal(list.find(token => token.text === 'Fake Out').scope, 'support.function.move.line', text);
    if (count) assert.equal(scopeOf(list, count), 'constant.numeric.hp.line', text);
  }
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Poliwhirl if no Fake Out spare, first turn -> Spark'), 'no'), 'keyword.operator.negation.line');
});

test('savesFromLines: the save: lines as the checker reads them', () => {
  const plan = [
    'party: Togedemaru@Oran Berry, Mr. Mime, Sealeo',
    'save: Togedemaru Fake Out for Combusken, Poliwhirl',
    'save: Mr. Mime Psychic for Hitmontop and Lopunny # two',
    'save: Nobody Gust for Kubfu',
    'save: broken',
    '# save: Sealeo Brine for Kubfu'
  ];
  assert.deepEqual(savesFromLines(plan), [
    { mon: 'Togedemaru', move: 'Fake Out', foes: ['Combusken', 'Poliwhirl'], line: 1 },
    { mon: 'Mr. Mime', move: 'Psychic', foes: ['Hitmontop', 'Lopunny'], line: 2 },
    // a mon that is not in the party: the first word, as the checker's error will say
    { mon: 'Nobody', move: 'Gust', foes: ['Kubfu'], line: 3 }
  ]);
});

const saveData = {
  ...completionData,
  saves: [{ mon: 'Togedemaru', move: 'Fake Out', foes: ['Combusken', 'Poliwhirl'], line: 4 }]
};
const completeWith = (text, data) => {
  const context = completionContext(text, text.length, data);
  return { context, items: completionItems(context, data) };
};

test('completion: the save header, step by step', () => {
  // the key
  const top = completeWith('', saveData);
  assert.ok(top.items.some(item => item.label === 'save:' && item.insertText === 'save: ' && /one PP per listed foe/.test(item.documentation)));

  // the party mon
  const mon = completeWith('save: ', saveData);
  assert.deepEqual([mon.context.kind, mon.context.partial, mon.context.start], ['save-mon', '', 6]);
  assert.deepEqual(mon.items.map(item => item.label), ['Togedemaru', 'Masquerain']);
  assert.equal(mon.items[0].insertText, 'Togedemaru ');
  assert.equal(completeWith('save: Toge', saveData).context.partial, 'Toge');

  // its move
  const move = completeWith('save: Togedemaru ', saveData);
  assert.deepEqual([move.context.kind, move.context.partial, move.context.mon], ['save-move', '', 'Togedemaru']);
  assert.deepEqual(move.items.map(item => item.label), ['Fake Out', 'Spark', 'Nuzzle']);
  assert.equal(move.items[0].insertText, 'Fake Out ');
  const typing = completeWith('save: Togedemaru Fa', saveData);
  assert.deepEqual([typing.context.kind, typing.context.partial, typing.context.start], ['save-move', 'Fa', 'save: Togedemaru '.length]);
  // a move of another mon is not offered
  assert.ok(!completeWith('save: Masquerain ', saveData).items.some(item => item.label === 'Fake Out'));

  // `for`, once the move is written out
  const keyword = completeWith('save: Togedemaru Fake Out ', saveData);
  assert.equal(keyword.context.kind, 'save-for');
  assert.deepEqual(keyword.items.map(item => [item.label, item.insertText]), [['for', 'for ']]);
  assert.equal(completeWith('save: Togedemaru Fake Out', saveData).context.kind, 'save-move', 'not yet: the move may go on');

  // the foes, with a comma or and between them
  const foe = completeWith('save: Togedemaru Fake Out for ', saveData);
  assert.deepEqual([foe.context.kind, foe.context.partial, foe.context.start], ['save-foe', '', 'save: Togedemaru Fake Out for '.length]);
  assert.deepEqual(foe.items.map(item => item.label), ['Hitmontop', 'Combusken']);
  const second = completeWith('save: Togedemaru Fake Out for Combusken, Hi', saveData);
  assert.deepEqual([second.context.kind, second.context.partial, second.context.start], ['save-foe', 'Hi', 'save: Togedemaru Fake Out for Combusken, '.length]);
  assert.equal(completeWith('save: Togedemaru Fake Out for Combusken and ', saveData).context.start, 'save: Togedemaru Fake Out for Combusken and '.length);
});

test('completion: spare, after a move name and, for a saved move, at the start of a condition', () => {
  const afterIf = completeWith('Togedemaru vs Hitmontop if first turn and ', saveData);
  const labels = afterIf.items.map(item => item.label);
  assert.ok(labels.includes('Fake Out left') && labels.includes('Fake Out spare'));
  assert.ok(!labels.includes('Spark spare'), 'only a move a save: line keeps back');
  assert.match(afterIf.items.find(item => item.label === 'Fake Out spare').detail, /save: keeps back/);
  // another mon saves nothing
  assert.ok(!completeWith('Masquerain vs Hitmontop if ', saveData).items.some(item => /spare$/.test(item.label)));
  // with no save: line there is nothing to be spare of at the start of a condition
  assert.ok(!completeWith('Togedemaru vs Hitmontop if ', completionData).items.some(item => /spare$/.test(item.label)));

  // after the move: either word, and the counts for either
  const suffix = completeWith('Togedemaru vs Hitmontop if Fake Out ', saveData);
  assert.deepEqual(suffix.items.map(item => item.label), ['left', 'spare', '1 left', '2+ left', '1-2 left', '1 spare', '2+ spare', '1-2 spare']);
  assert.match(suffix.items.find(item => item.label === '2+ spare').detail, /beyond the save/);
  assert.deepEqual(completeWith('Togedemaru vs Hitmontop if Fake Out 2+ ', saveData).items.map(item => item.label), ['left', 'spare']);
  assert.deepEqual(completeWith('Togedemaru vs Hitmontop if no Fake Out ', saveData).items.map(item => item.label), ['left', 'spare']);
});

/* the save-spend warning: the checker's words, retold with the line numbers of the document as it is now */

const saveWarning = 'line 9: this can spend the Fake Out saved for Combusken and Poliwhirl (save: on line 5); add "Fake Out spare" or a PP count';

test('save-spend: parsed from the text report and from JSON, with the line that keeps the PP back', () => {
  const fromText = parseWarning(saveWarning);
  assert.deepEqual(
    [fromText.kind, fromText.line, fromText.by, fromText.move, fromText.foes, fromText.message],
    ['save-spend', 9, 5, 'Fake Out', 'Combusken and Poliwhirl', 'this can spend the Fake Out saved for Combusken and Poliwhirl (save: on line 5); add "Fake Out spare" or a PP count']
  );
  assert.equal(fromText.message, saveSpendMessage('Fake Out', 'Combusken and Poliwhirl', 5));
  const [fromJson] = warningsFromTree({ warnings: [{ kind: 'save-spend', line: 9, text: saveWarning }] });
  assert.deepEqual([fromJson.kind, fromJson.line, fromJson.by, fromJson.move, fromJson.message], ['save-spend', 9, 5, 'Fake Out', fromText.message]);
  assert.deepEqual(parseReport(`WARNING ${saveWarning}\n`).warnings.map(warning => [warning.kind, warning.line, warning.by]), [['save-spend', 9, 5]]);
  // a wording the reader does not know is still a warning on its line
  const other = parseWarning('line 9: something about a save');
  assert.deepEqual([other.kind, other.line, other.message], ['other', 9, 'something about a save']);
});

test('real text report: the save-spend warning comes with a never-runs warning, and the plan reads as before', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'save_demo.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'save_demo_prove.txt'), 'utf8'));
  assert.deepEqual(report.warnings.map(warning => [warning.kind, warning.line, warning.by]), [['shadowed', 10, 9], ['save-spend', 9, 5]]);
  assert.equal(report.warnings[1].message, 'this can spend the Fake Out saved for Combusken and Poliwhirl (save: on line 5); add "Fake Out spare" or a PP count');
  assert.equal(report.cases.length, 5);
  const documentLines = splitLines(planText);
  assert.equal(documentLines[4], 'save: Togedemaru Fake Out for Combusken, Poliwhirl');
  assert.equal(savesFromLines(documentLines)[0].line, 4);

  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'save_demo.line', lines: documentLines, documentVersion: 3, state, cursorLine: 0 });
  const problem = model.problems.find(entry => entry.code === 'save-spend');
  assert.deepEqual([problem.line, problem.severity, problem.message], [8, 'warning', report.warnings[1].message]);
  assert.deepEqual(problem.related, [{ line: 4, message: 'keeps it back: save: Togedemaru Fake Out for Combusken, Poliwhirl' }]);

  // after an edit above, the numbers in the words follow the lines
  const shifted = buildViewModel({ fileName: 'save_demo.line', lines: ['# one', ...documentLines], documentVersion: 4, state, cursorLine: 0 });
  const moved = shifted.problems.find(entry => entry.code === 'save-spend');
  assert.deepEqual([moved.line, moved.related[0].line], [9, 5]);
  assert.equal(moved.message, 'this can spend the Fake Out saved for Combusken and Poliwhirl (save: on line 6); add "Fake Out spare" or a PP count');
  // the save: line is gone: the checker's words stand, with no link
  const gone = buildViewModel({ fileName: 'save_demo.line', lines: documentLines.filter((line, index) => index !== 4), documentVersion: 4, state, cursorLine: 0 });
  const orphan = gone.problems.find(entry => entry.code === 'save-spend');
  assert.deepEqual([orphan.related, orphan.message], [[], report.warnings[1].message]);

  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(state)).update(documentFor(planText));
    const list = vscode.collections[0].store.get('file:///plan.line');
    const squiggle = list.find(diagnostic => diagnostic.code === 'save-spend');
    assert.equal(squiggle.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(squiggle.range.start.line, 8);
    assert.equal(squiggle.range.end.character, 'Togedemaru vs Hitmontop if first turn -> Fake Out'.length);
    assert.deepEqual(squiggle.relatedInformation.map(entry => [entry.location.range.line, entry.message]), [[4, 'keeps it back: save: Togedemaru Fake Out for Combusken, Poliwhirl']]);
  });
});

/* ---------- a spot where our mon fainted needs a send-in, not "a case" ---------- */

/** Her Roxanne plan in miniature: `Linoone-Galar vs Solrock -> Night Slash` has no HP and never matched a fainted Linoone-Galar. */
const sendInTree = () => {
  const copy = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_v2_rich_tree.json'), 'utf8'));
  const goal = copy.goals.find(entry => entry.id === 'g2');
  goal.me.name = 'Linoone-Galar';
  goal.foe.name = 'Solrock';
  goal.foe.hp = [1, 37];
  goal.stub = 'Linoone-Galar fainted vs Solrock 1-37 -> send ';
  goal.p = 0.04;
  return { copy, text: fs.readFileSync(path.join(fixtures, 'brawly_v2_rich.line'), 'utf8') };
};

const diagnosticsFor = (state, text) => {
  let list = null;
  withEditor({}, vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    new LineDiagnostics(serviceFor(state)).update(documentFor(text));
    list = vscode.collections[0].store.get('file:///plan.line');
  });
  return list.filter(diagnostic => diagnostic.code === 'unplanned-steer');
};

test('send-in: the model says a spot where our mon fainted needs a send, with the line to start from', () => {
  const { copy, text } = sendInTree();
  const model = buildViewModel({
    fileName: 'x.line',
    lines: splitLines(text),
    documentVersion: 3,
    state: { status: 'done', version: 3, mode: 'tree', good: { version: 3, text, tree: copy, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } },
    cursorLine: 0
  });
  const spot = model.steer.find(item => item.situation.startsWith('Linoone-Galar fainted vs Solrock'));
  assert.equal(spot.needsSend, true);
  assert.equal(spot.sendLine, 'Linoone-Galar fainted vs Solrock -> send <mon>');
  // a spot with our mon alive is a missing case, not a send-in; a planned one is neither
  const alive = model.steer.find(item => item.situation === 'Masquerain 1-42 vs Lopunny full');
  assert.deepEqual([alive.needsSend, alive.sendLine], [false, null]);
  const planned = model.steer.filter(item => item.planned);
  assert.ok(planned.length > 0 && planned.every(item => item.needsSend === false));
});

test('send-in: the squiggle says "pick who comes in" with the line to paste, not "no case covers it"', () => {
  const { copy, text } = sendInTree();
  const state = { status: 'done', version: 3, mode: 'tree', text, report: parseReport(''), good: { version: 3, text, tree: copy, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  const goals = diagnosticsFor(state, text);
  const spot = goals.find(diagnostic => diagnostic.message.includes('Linoone-Galar fainted'));
  assert.equal(spot.message, '4.0% of fights: Linoone-Galar fainted vs Solrock 1-37: pick who comes in (Linoone-Galar fainted vs Solrock -> send <mon>)');
  assert.ok(!spot.message.includes('no case covers it'));
  assert.ok(goals.some(diagnostic => diagnostic.message.endsWith('and no case covers it')), 'a spot with our mon alive still says it');
  // the conditions of the spot stay, "after a death" and the send tag are what a send-in is
  const other = goals.find(diagnostic => diagnostic.message.includes('Masquerain fainted vs Kubfu'));
  assert.equal(other.message, '1.1% of fights: Masquerain fainted vs Kubfu 2-42: pick who comes in (Masquerain fainted vs Kubfu -> send <mon>)');
  copy.goals.find(entry => entry.id === 'g2').conds = ['foe spe +1'];
  const withCondition = diagnosticsFor({ ...state, good: { ...state.good, tree: JSON.parse(JSON.stringify(copy)) } }, text).find(diagnostic => diagnostic.message.includes('Linoone-Galar fainted'));
  assert.equal(withCondition.message, '4.0% of fights: Linoone-Galar fainted vs Solrock 1-37 (foe spe +1): pick who comes in (Linoone-Galar fainted vs Solrock -> send <mon>)');
});

test('send-in: the text report says the same, from the send tag and the fainted mon', () => {
  const planText = fs.readFileSync(path.join(fixtures, 'brawly2_order.line'), 'utf8');
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly2_moved_new_prove.txt'), 'utf8'));
  const state = { status: 'done', version: 3, text: planText, report, good: { version: 3, text: planText, report, mode: 'text', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'x.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  const sends = model.steer.filter(item => item.needsSend);
  assert.deepEqual(sends.map(item => item.situation), ['Togedemaru fainted vs Hitmontop 11-24', 'Togedemaru fainted vs Lopunny 29-52']);
  assert.equal(sends[0].sendLine, 'Togedemaru fainted vs Hitmontop -> send <mon>');
  assert.ok(sends[0].tags.includes('send'), 'the row of the text report carries the send tag');
  assert.equal(model.steer.filter(item => !item.needsSend && !item.planned).every(item => item.sendLine === null), true);
  const messages = diagnosticsFor(state, planText).map(diagnostic => diagnostic.message);
  // (the send tag and "after a death" are what a send-in is; the conditions of the spot stay)
  assert.ok(messages.includes('2.9% of fights: Togedemaru fainted vs Hitmontop 11-24 (Hitmontop atk -3): pick who comes in (Togedemaru fainted vs Hitmontop -> send <mon>)'), messages.join('\n'));
  assert.ok(messages.includes('0.68% of fights: Togedemaru fainted vs Lopunny 29-52 (Lopunny atk -1): pick who comes in (Togedemaru fainted vs Lopunny -> send <mon>)'));
  assert.ok(messages.every(message => !(/fainted vs/.test(message) && message.includes('no case covers it'))));
});

test('completion: the edit header, step by step', () => {
  const top = completeWith('', completionData);
  assert.ok(top.items.some(item => item.label === 'edit:' && /Earthquake > Bulldoze/.test(item.documentation)));
  const mon = completeWith('edit: ', completionData);
  assert.deepEqual([mon.context.kind, mon.items.map(item => item.label)], ['edit-mon', ['Togedemaru', 'Masquerain']]);
  const second = completeWith('edit: Togedemaru lvl: 40, Ma', completionData);
  assert.deepEqual([second.context.kind, second.context.partial, second.context.start], ['edit-mon', 'Ma', 'edit: Togedemaru lvl: 40, '.length]);
  const verb = completeWith('edit: Togedemaru ', completionData);
  assert.equal(verb.context.kind, 'edit-verb');
  assert.deepEqual(verb.items.map(item => item.label), ['lvl:', 'ability:', 'nature:', '>', 'Fake Out', 'Spark', 'Nuzzle']);
  const set = completeWith('edit: Togedemaru Fake Out / Sp', completionData);
  assert.deepEqual([set.context.kind, set.context.partial, set.items.map(item => item.label)], ['edit-verb', 'Sp', ['Fake Out', 'Spark', 'Nuzzle']]);
  const forgets = completeWith('edit: Togedemaru Iron Head > ', completionData);
  assert.deepEqual([forgets.context.kind, forgets.items.map(item => item.label)], ['edit-move', ['Fake Out', 'Spark', 'Nuzzle']]);
  assert.equal(completeWith('edit: Togedemaru Iron Head > Sp', completionData).context.partial, 'Sp');
  assert.equal(completeWith('edit: Togedemaru lvl: ', completionData).context.kind, 'none');
});
