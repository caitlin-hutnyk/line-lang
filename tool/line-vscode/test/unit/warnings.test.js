'use strict';

/*
 * The checker's warnings: a case that never runs ("shadowed": a case above it matches whatever reaches it) and the others it already
 * says (an item that is not owned). They come in the text report ("WARNING line 20: never runs, line 17 matches first (...)") and in the
 * `warnings` array of `--json` / `--tree --json` ({"kind": "shadowed", "line": 20, "by": 17, "text": "..."}, or a plain string).
 * Until the checker has them, the fixtures are written by hand from that format: warn_shadowed.txt and warn_shadowed.json, laid over
 * real output (brawly_prove.txt for text mode, brawly_route_tree.json for tree mode).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport, parseWarning, warningsFromTree, shadowedLines } = require('../../src/core/report');
const { locateProblems } = require('../../src/core/problems');
const { parseTreeOutput } = require('../../src/core/tree');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { makeVscode, installVscode, documentFor, serviceFor } = require('./vscode-stub');
const { writeFakeChecker } = require('./fake-checker');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');
const textPlan = read('brawly.line');
const treePlan = read('brawly_route.line');
const handWarnings = JSON.parse(read('warn_shadowed.json')).warnings;

const SHADOWED_15 = 'line 15 never runs: line 14 matches first (put the narrower case above it)';
const SHADOWED_17 = 'line 17 never runs: line 13 matches first (put the narrower case above it)';

const textReport = () => parseReport(read('warn_shadowed.txt') + read('brawly_prove.txt'));

test('a warning of the text report, by its words', () => {
  assert.deepEqual(parseWarning('Togedemaru: Choice Band is not in docs/owned_items.txt'), {
    message: 'Togedemaru: Choice Band is not in docs/owned_items.txt', kind: 'unowned-item', line: null, by: null, hint: '', mon: 'Togedemaru', item: 'Choice Band', move: null, foes: null
  });
  assert.deepEqual(parseWarning('line 15: never runs, line 14 matches first (put the narrower case above it)'), {
    message: SHADOWED_15, kind: 'shadowed', line: 15, by: 14, hint: 'put the narrower case above it', mon: null, item: null, move: null, foes: null
  });
  const bare = parseWarning('line 7: never runs, line 3 matches first');
  assert.equal(bare.message, 'line 7 never runs: line 3 matches first');
  assert.equal(bare.hint, '');
  assert.deepEqual([parseWarning('line 16: this line has no effect').kind, parseWarning('line 16: this line has no effect').line, parseWarning('line 16: this line has no effect').message], ['other', 16, 'this line has no effect']);
  assert.deepEqual([parseWarning('something odd').kind, parseWarning('something odd').line], ['other', null]);
});

test('text report: the warnings come first and the report after them is the same as without them', () => {
  const report = textReport();
  assert.deepEqual(report.warnings.map(warning => [warning.kind, warning.line, warning.by]), [
    ['unowned-item', null, null],
    ['shadowed', 15, 14],
    ['shadowed', 17, 13],
    ['other', 16, null]
  ]);
  assert.equal(report.warnings[1].message, SHADOWED_15);
  assert.equal(report.planErrors.length, 0);
  const plain = parseReport(read('brawly_prove.txt'));
  assert.deepEqual({ ...report, warnings: [] }, { ...plain, warnings: [] });
  assert.deepEqual([...shadowedLines(report.warnings)], [[15, 14], [17, 13]]);
});

test('JSON warnings: strings, objects, and entries it does not know', () => {
  const warnings = warningsFromTree({ warnings: handWarnings });
  assert.deepEqual(warnings.map(warning => [warning.kind, warning.line, warning.by]), [
    ['unowned-item', null, null],
    ['shadowed', 15, 14],
    ['shadowed', 17, 13],
    ['future', 16, null],
    ['shadowed', null, null]
  ]);
  assert.equal(warnings[0].mon, 'Togedemaru');
  assert.equal(warnings[1].message, SHADOWED_15);
  assert.equal(warnings[1].hint, 'put the narrower case above it');
  // the text of a warning is told one way, whichever way the checker's `text` is worded ("line 17: never runs, line 13 matches first (...)")
  assert.equal(warnings[2].message, SHADOWED_17);
  assert.equal(warnings[3].message, 'this line has no effect');
  // a shadowed warning that does not say which lines is not a shadowed case
  assert.deepEqual([...shadowedLines(warnings)], [[15, 14], [17, 13]]);
  assert.deepEqual(warningsFromTree({}), []);
  assert.deepEqual(warningsFromTree({ warnings: 'no' }), []);
  assert.deepEqual(warningsFromTree(null), []);
  // an object without text still reads
  assert.equal(warningsFromTree({ warnings: [{ kind: 'shadowed', line: 20, by: 17 }] })[0].message, 'line 20 never runs: line 17 matches first');
  // an older warning wrapped in an object keeps its meaning
  const wrapped = warningsFromTree({ warnings: [{ kind: 'item', text: 'Beta: Choice Band is not in docs/owned_items.txt' }] })[0];
  assert.deepEqual([wrapped.kind, wrapped.mon, wrapped.item], ['unowned-item', 'Beta', 'Choice Band']);
});

test('problems: a case that never runs is marked on its own line, the case that matches first is named', () => {
  const lines = splitLines(textPlan);
  const problems = locateProblems(textReport(), lines);
  const shadowed = problems.find(problem => problem.message === SHADOWED_15);
  assert.equal(shadowed.severity, 'warning');
  assert.equal(shadowed.code, 'shadowed');
  assert.equal(shadowed.line, 14);
  assert.equal(shadowed.by, 13);
  assert.equal(lines[shadowed.line].slice(shadowed.start, shadowed.end), 'Togedemaru any vs Combusken any if first turn -> Fake out');
  assert.equal(shadowed.hint, 'put the narrower case above it');
  // another warning of the same kind, and a generic one on its line
  assert.equal(problems.find(problem => problem.message === SHADOWED_17).line, 16);
  const generic = problems.find(problem => problem.message === 'this line has no effect');
  assert.equal(generic.line, 15);
  assert.equal(generic.severity, 'warning');
  // the item that is not owned stays on the party line
  const item = problems.find(problem => problem.code === 'unowned-item');
  assert.equal(item.line, 10);
});

test('problems: a warning that names no line goes on the first line of the plan, not on the party line', () => {
  const report = parseReport('WARNING something is odd\n');
  const lines = splitLines(textPlan);
  const [problem] = locateProblems(report, lines);
  assert.equal(problem.line, 8);
  assert.equal(lines[problem.line].slice(problem.start, problem.end), 'trainer: Leader Brawly');
});

const textState = report => ({ status: 'done', version: 3, text: textPlan, report, good: { version: 3, text: textPlan, report, finishedAt: 1, seconds: 1, args: [] } });
const textModel = (lines = splitLines(textPlan)) => buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state: textState(textReport()), cursorLine: 0 });

test('view model (text report): the problems carry the case that matches first, and the cases say it', () => {
  const model = textModel();
  const shadowed = model.problems.find(problem => problem.code === 'shadowed' && problem.line === 14);
  assert.equal(shadowed.message, SHADOWED_15);
  assert.deepEqual(shadowed.related, [{ line: 13, message: 'matches first: Masquerain any vs Combusken full -> switch Togedemaru' }]);
  assert.equal(model.problems.find(problem => problem.code === 'unowned-item').related.length, 0);

  const [first, , third, , fifth] = model.cases;
  assert.equal(third.usage, 'never runs');
  assert.deepEqual(third.shadowedBy, { line: 13, snapshotLine: 14 });
  assert.equal(third.unused, true);
  assert.deepEqual(fifth.shadowedBy, { line: 12, snapshotLine: 13 });
  assert.equal(first.shadowedBy, null);
  assert.equal(first.usage, '2.3 turns per fight');
});

test('view model (text report): edits move the lines and the words follow them', () => {
  const lines = splitLines(textPlan);
  const moved = textModel(['# one', '# two', ...lines]);
  const shadowed = moved.problems.find(problem => problem.code === 'shadowed' && problem.message.includes('never runs: line 16'));
  assert.equal(shadowed.line, 16);
  assert.equal(shadowed.message, 'line 17 never runs: line 16 matches first (put the narrower case above it)');
  assert.equal(shadowed.related[0].line, 15);
  assert.deepEqual(moved.cases[2].shadowedBy, { line: 15, snapshotLine: 14 });

  // the case that matches first was deleted: the case is still marked, but there is nothing to point at
  const lost = textModel(lines.filter((line, index) => index !== 13));
  const orphan = lost.problems.find(problem => problem.code === 'shadowed' && problem.line === 13);
  assert.equal(orphan.message, SHADOWED_15);
  assert.deepEqual(orphan.related, []);
  assert.deepEqual(lost.cases[2].shadowedBy, { line: null, snapshotLine: 14 });

  // the case that never runs was deleted: nothing left to say about it
  const gone = textModel(lines.filter((line, index) => index !== 14));
  assert.ok(!gone.problems.some(problem => problem.message === SHADOWED_15));
});

const treeState = warnings => {
  const tree = JSON.parse(JSON.stringify(parseTreeOutput(read('brawly_route_tree.json')).tree));
  if (warnings) tree.warnings = warnings;
  return { status: 'done', version: 3, mode: 'tree', report: { ...parseReport(''), warnings: warningsFromTree(tree) }, text: treePlan, tree, good: { version: 3, text: treePlan, tree, mode: 'tree', report: parseReport(''), finishedAt: 1, seconds: 1, args: [] } };
};
const treeModel = (warnings, lines = splitLines(treePlan)) => buildViewModel({ fileName: 'brawly_route.line', lines, documentVersion: 3, state: treeState(warnings), cursorLine: 0 });

test('view model (branch tree): the same, from the warnings of the tree JSON', () => {
  const model = treeModel(handWarnings);
  const shadowed = model.problems.filter(problem => problem.code === 'shadowed');
  assert.deepEqual(shadowed.map(problem => [problem.line, problem.message, problem.related.map(entry => entry.line)]), [
    [14, SHADOWED_15, [13]],
    [16, SHADOWED_17, [12]],
    [8, 'a shadowed warning without its lines', []]
  ]);
  const byLine = line => model.cases.find(entry => entry.line === line);
  assert.equal(byLine(14).usage, 'never runs');
  assert.equal(byLine(14).unused, true);
  assert.deepEqual(byLine(14).shadowedBy, { line: 13, snapshotLine: 14 });
  assert.deepEqual(byLine(16).shadowedBy, { line: 12, snapshotLine: 13 });
  assert.equal(byLine(12).shadowedBy, null);
  assert.equal(byLine(12).usage, '2.2 turns per fight');
  // a tree without warnings has none of this
  const quiet = treeModel(null);
  assert.deepEqual(quiet.problems, []);
  assert.ok(quiet.cases.every(entry => entry.shadowedBy === null));
});

test('view model (branch tree): after an edit the lines follow, the words with them', () => {
  const lines = splitLines(treePlan);
  const model = treeModel(handWarnings, ['# one', '# two', ...lines]);
  const shadowed = model.problems.find(problem => problem.code === 'shadowed' && problem.line === 16);
  assert.equal(shadowed.message, 'line 17 never runs: line 16 matches first (put the narrower case above it)');
  assert.deepEqual(model.cases.find(entry => entry.line === 16).shadowedBy, { line: 15, snapshotLine: 14 });
});

/* ---------- the service keeps the warnings of the tree JSON ---------- */

test('service: the warnings of the text report are in the result at once; the tree\'s warnings are the same ones, in its JSON', async () => {
  const os = require('node:os');
  const { LineService, TreeStatus } = require('../../src/service');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'line-vscode-fake-'));
  try {
    const tree = JSON.parse(JSON.stringify(parseTreeOutput(read('brawly_route_tree.json')).tree));
    tree.warnings = handWarnings;
    const jsonFile = path.join(root, 'tree.json');
    fs.writeFileSync(jsonFile, JSON.stringify(tree));
    // the stand-in checker mentions --tree, as a checker that knows it does
    const textFiles = [path.join(fixtures, 'warn_shadowed.txt'), path.join(fixtures, 'brawly_prove.txt')];
    writeFakeChecker(
      root,
      `const fs = require('fs');\n` +
        `if (process.argv.includes('--tree')) process.stdout.write(fs.readFileSync(${JSON.stringify(jsonFile)}, 'utf8') + '\\n');\n` +
        `else process.stdout.write(${JSON.stringify(textFiles)}.map(file => fs.readFileSync(file, 'utf8')).join(''));\n`
    );
    const planPath = path.join(root, 'plan.line');
    fs.writeFileSync(planPath, treePlan);
    const service = new LineService({ getSettings: () => ({ treeDelayMs: 10 }) });
    const key = `file://${planPath}`;
    const state = await service.run({ key, fsPath: planPath, version: 1, text: treePlan });
    assert.equal(state.mode, 'text');
    assert.deepEqual(state.report.warnings.map(warning => [warning.kind, warning.line, warning.by]), [
      ['unowned-item', null, null],
      ['shadowed', 15, 14],
      ['shadowed', 17, 13],
      ['other', 16, null]
    ]);
    for (let wait = 0; wait < 300 && service.state(key).treeStatus !== TreeStatus.Done; wait++) await new Promise(resolve => setTimeout(resolve, 10));
    const done = service.state(key);
    assert.equal(done.treeStatus, TreeStatus.Done);
    // what the tree's JSON says about the same warnings, and the result still has the report's
    assert.deepEqual(warningsFromTree(done.tree).map(warning => [warning.kind, warning.line, warning.by]), [
      ['unowned-item', null, null],
      ['shadowed', 15, 14],
      ['shadowed', 17, 13],
      ['future', 16, null],
      ['shadowed', null, null]
    ]);
    assert.equal(done.report.warnings.length, 4);
    service.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ---------- squiggles and lenses, with a stand-in for the editor ---------- */

const withEditor = fn => {
  const vscode = makeVscode();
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

test('squiggles: a warning on the case that never runs, with a link to the case that matches first; open goals stay', () => {
  withEditor(vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const diagnostics = new LineDiagnostics(serviceFor(textState(textReport())));
    diagnostics.update(documentFor(textPlan));
    const list = vscode.collections[0].store.get('file:///plan.line');

    const shadowed = list.find(diagnostic => diagnostic.message === SHADOWED_15);
    assert.equal(shadowed.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(shadowed.source, 'Line checker');
    assert.equal(shadowed.code, 'shadowed');
    assert.equal(shadowed.range.start.line, 14);
    assert.equal(shadowed.range.start.character, 0);
    assert.equal(shadowed.range.end.character, 'Togedemaru any vs Combusken any if first turn -> Fake out'.length);
    assert.equal(shadowed.relatedInformation.length, 1);
    assert.equal(shadowed.relatedInformation[0].location.range.line, 13);
    assert.equal(shadowed.relatedInformation[0].message, 'matches first: Masquerain any vs Combusken full -> switch Togedemaru');

    const other = list.find(diagnostic => diagnostic.message === 'this line has no effect');
    assert.equal(other.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(other.range.start.line, 15);

    // a warning does not hide what is left to plan
    assert.ok(list.some(diagnostic => diagnostic.code === 'unplanned-steer'));
    assert.ok(list.every(diagnostic => diagnostic.severity !== vscode.DiagnosticSeverity.Error));
  });
});

test('squiggles: open goals are left out while the plan has an error, as before', () => {
  withEditor(vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const report = parseReport(`PLAN ERROR line 13: Masquerian is not in the party\n${read('warn_shadowed.txt')}`);
    const state = { ...textState(textReport()), report };
    const diagnostics = new LineDiagnostics(serviceFor(state));
    diagnostics.update(documentFor(textPlan));
    const list = vscode.collections[0].store.get('file:///plan.line');
    assert.ok(list.some(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error));
    assert.ok(list.some(diagnostic => diagnostic.message === SHADOWED_15), 'the warnings are still shown');
    assert.ok(!list.some(diagnostic => diagnostic.code === 'open-goal'));
  });
});

test('squiggles: from a branch tree run too', () => {
  withEditor(vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const diagnostics = new LineDiagnostics(serviceFor(treeState(handWarnings)));
    diagnostics.update(documentFor(treePlan));
    const list = vscode.collections[0].store.get('file:///plan.line');
    const shadowed = list.find(diagnostic => diagnostic.message === SHADOWED_17);
    assert.equal(shadowed.range.start.line, 16);
    assert.equal(shadowed.relatedInformation[0].location.range.line, 12);
    assert.equal(shadowed.relatedInformation[0].message, 'matches first: Masquerain vs Kubfu -> Gust');
  });
});

test('code lens: a case that never runs says so, and which case matches first', () => {
  withEditor(vscode => {
    const { LineCodeLenses } = require('../../src/codelens');
    const lenses = new LineCodeLenses(serviceFor(textState(textReport()))).provideCodeLenses(documentFor(textPlan));
    const titleAt = line => lenses.filter(lens => lens.range.start.line === line).map(lens => lens.command.title);
    assert.ok(titleAt(14).includes('$(circle-slash) never runs: line 14 matches first'), titleAt(14).join(' | '));
    assert.ok(titleAt(16).includes('$(circle-slash) never runs: line 13 matches first'));
    assert.ok(titleAt(12).some(title => /turns per fight/.test(title)), 'a case that runs keeps its numbers');
    assert.ok(vscode);
  });
});

/* ---------- real output: the checker work in progress (in its worktree, not yet committed), run on shadowed.line ---------- */

const realPlan = read('shadowed.line');
const realTreeState = () => {
  const { tree } = parseTreeOutput(read('shadowed_tree.json'));
  return {
    tree,
    state: { status: 'done', version: 3, mode: 'tree', text: realPlan, report: { ...parseReport(''), warnings: warningsFromTree(tree) }, tree, good: { version: 3, text: realPlan, tree, mode: 'tree', report: parseReport(''), finishedAt: 1, seconds: 1, args: [] } }
  };
};
const REAL_8 = 'line 8 never runs: line 7 matches first (put the narrower case above it)';
const REAL_10 = 'line 10 never runs: line 9 matches first (put the narrower case above it)';

test('real output, branch tree: the warnings are objects with the text the text report prints', () => {
  const { tree } = realTreeState();
  assert.deepEqual(tree.warnings, [
    { kind: 'shadowed', line: 8, by: 7, text: 'line 8: never runs, line 7 matches first (put the narrower case above it)' },
    { kind: 'shadowed', line: 10, by: 9, text: 'line 10: never runs, line 9 matches first (put the narrower case above it)' }
  ]);
  assert.deepEqual(warningsFromTree(tree).map(warning => [warning.kind, warning.line, warning.by, warning.message]), [
    ['shadowed', 8, 7, REAL_8],
    ['shadowed', 10, 9, REAL_10]
  ]);
});

test('real output, text report: the warnings, and the v2 form of the rest of the report (goal ids, ERROR, coverage errors)', () => {
  const report = parseReport(read('shadowed_prove.txt'));
  assert.deepEqual(report.warnings.map(warning => [warning.kind, warning.line, warning.by, warning.message]), [
    ['shadowed', 8, 7, REAL_8],
    ['shadowed', 10, 9, REAL_10]
  ]);
  assert.deepEqual(report.cases.map(row => [row.line, row.unused]), [[6, false], [7, false], [8, true], [9, true], [10, true]]);
  assert.equal(report.steer.length, 3);
  assert.deepEqual(report.steer.map(item => [item.goalId, item.coverageError, item.situation]), [
    ['g1', true, 'Masquerain 1-31 vs Poliwhirl full'],
    ['g2', true, 'Masquerain 40-42 vs Combusken full'],
    ['g3', true, 'Masquerain fainted vs Kubfu 2-42']
  ]);
  assert.deepEqual(report.steer[2].tags, ['send']);
  assert.equal(report.steer[0].party.length, 6);
  assert.equal(report.summary.steer.text, '31.8%');
  assert.equal(report.summary.coverageErrors, 3);
  assert.equal(report.deaths.length, 1);
  assert.equal(report.causes.length, 4);
  assert.deepEqual(report.notes, [], 'nothing of the report is left unread');
  // a report of the older form is read as before
  assert.equal(parseReport(read('brawly_prove.txt')).summary.coverageErrors, 0);
  assert.equal(parseReport(read('brawly_prove.txt')).steer.length, 5);
});

test('real output: the view model marks the cases that never run, from the tree and from the text report alike', () => {
  const lines = splitLines(realPlan);
  const { state } = realTreeState();
  const fromTree = buildViewModel({ fileName: 'shadowed.line', lines, documentVersion: 3, state, cursorLine: 0 });
  const textReport = parseReport(read('shadowed_prove.txt'));
  const fromText = buildViewModel({ fileName: 'shadowed.line', lines, documentVersion: 3, state: { status: 'done', version: 3, text: realPlan, report: textReport, good: { version: 3, text: realPlan, report: textReport, finishedAt: 1, seconds: 1, args: [] } }, cursorLine: 0 });

  for (const model of [fromTree, fromText]) {
    assert.deepEqual(
      model.problems.map(problem => [problem.line, problem.code, problem.message, problem.related.map(entry => entry.line)]),
      [
        [7, 'shadowed', REAL_8, [6]],
        [9, 'shadowed', REAL_10, [8]]
      ]
    );
    assert.equal(lines[model.problems[0].line].slice(model.problems[0].start, model.problems[0].end), 'Masquerain vs Lopunny full -> Gust');
    const byLine = line => model.cases.find(entry => entry.line === line);
    assert.deepEqual(byLine(7).shadowedBy, { line: 6, snapshotLine: 7 });
    assert.deepEqual(byLine(9).shadowedBy, { line: 8, snapshotLine: 9 });
    assert.equal(byLine(7).usage, 'never runs');
    assert.equal(byLine(8).shadowedBy, null, 'a case nothing reaches is not a case that never runs');
    assert.equal(byLine(8).usage, 'never used');
    assert.equal(byLine(6).shadowedBy, null);
  }
  assert.equal(fromText.steer.length, 3, 'the text report of the v2 checker has its open goals again');
  assert.equal(fromText.summary.steer, '31.8%');
});

test('real output: the squiggles on the cases that never run, with the case that matches first', () => {
  withEditor(vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    const diagnostics = new LineDiagnostics(serviceFor(realTreeState().state));
    diagnostics.update(documentFor(realPlan));
    const list = vscode.collections[0].store.get('file:///plan.line');
    const shadowed = list.filter(diagnostic => diagnostic.code === 'shadowed');
    assert.deepEqual(shadowed.map(diagnostic => [diagnostic.range.start.line, diagnostic.message, diagnostic.relatedInformation[0].location.range.line]), [
      [7, REAL_8, 6],
      [9, REAL_10, 8]
    ]);
    assert.equal(shadowed[0].relatedInformation[0].message, 'matches first: Masquerain vs Lopunny -> Quick Attack');
    assert.equal(shadowed[1].severity, vscode.DiagnosticSeverity.Warning);
    assert.ok(list.some(diagnostic => diagnostic.code === 'unplanned-steer'), 'what is left to plan is still listed');
  });
});
