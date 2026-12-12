'use strict';

/*
 * `<mon> fainted` in an if is a state (the mon is down at that decision, what `dead` used to mean), no longer an event of the last turn, and
 * `dead` is gone (checker: line-planner 3bf8eec9). The checker's two new plan errors, as it printed them for her a4_roxanne plan:
 *
 *   PLAN ERROR line 30: dead isn't part of Line any more: write "Seadra fainted"
 *   PLAN ERROR line 56: write a send-in as "Octillery fainted vs Carracosta -> send Hitmonlee", not with "if Octillery fainted"
 *
 * test/fixtures: a4_roxanne_dead.line (her plan with `dead` on lines 30 and 57), a4_roxanne_own_fainted.line (the same with a case that asks for its
 * own mon fainted on line 56) and the output of the checker for each (err_dead_state.txt, err_own_fainted.txt).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { locateProblems } = require('../../src/core/problems');
const { splitLines, buildViewModel } = require('../../src/core/viewmodel');
const { makeVscode, installVscode, documentFor, serviceFor } = require('./vscode-stub');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');

const deadPlan = read('a4_roxanne_dead.line');
const deadReport = () => parseReport(read('err_dead_state.txt'));
const ownPlan = read('a4_roxanne_own_fainted.line');
const ownReport = () => parseReport(read('err_own_fainted.txt'));

test('plan errors: `dead` is gone, with the mon the checker says to write', () => {
  const errors = deadReport().planErrors;
  assert.deepEqual(
    errors.map(error => [error.line, error.kind, error.token, error.mon]),
    [
      [30, 'dead-state', 'dead', 'Seadra'],
      [57, 'dead-state', 'dead', 'Octillery']
    ]
  );
  assert.equal(errors[0].message, 'dead isn\'t part of Line any more: write "Seadra fainted"');
});

test('plan errors: a case that asks for its own mon fainted says the send-in to write', () => {
  const [error] = ownReport().planErrors;
  assert.deepEqual([error.line, error.kind, error.token, error.mon, error.suggestion], [56, 'own-fainted', 'Octillery fainted', 'Octillery', 'Octillery fainted vs Carracosta -> send Hitmonlee']);
});

test('squiggles: the word `dead` on each of her two lines, and "Octillery fainted" in the case that asks for its own mon fainted', () => {
  const lines = splitLines(deadPlan);
  const problems = locateProblems(deadReport(), lines);
  assert.deepEqual(problems.map(problem => [problem.line, lines[problem.line].slice(problem.start, problem.end), problem.code, problem.severity]), [
    [29, 'dead', 'dead-state', 'error'],
    [56, 'dead', 'dead-state', 'error']
  ]);
  assert.equal(problems[0].mon, 'Seadra');

  const own = splitLines(ownPlan);
  const [problem] = locateProblems(ownReport(), own);
  assert.deepEqual([problem.line, own[problem.line].slice(problem.start, problem.end), problem.code], [55, 'Octillery fainted', 'own-fainted']);
  assert.equal(problem.suggestion, 'Octillery fainted vs Carracosta -> send Hitmonlee');
  // the squiggle is on the second Octillery (the condition), not on the one that starts the line
  assert.equal(problem.start, own[55].indexOf('if Octillery fainted') + 3);
});

const withEditor = run => {
  const vscode = makeVscode();
  const restore = installVscode(vscode);
  for (const file of ['../../src/code-actions', '../../src/diagnostics']) delete require.cache[require.resolve(file)];
  try {
    return run(vscode);
  } finally {
    restore();
    for (const file of ['../../src/code-actions', '../../src/diagnostics']) delete require.cache[require.resolve(file)];
  }
};

/** The text of a document after one replace edit of a quick fix (every fix here edits one line). */
const apply = (text, edit) => {
  const lines = text.split('\n');
  const { range, text: replacement } = edit.replaced[0];
  assert.equal(range.start.line, range.end.line);
  const line = lines[range.start.line];
  lines[range.start.line] = line.slice(0, range.start.character) + replacement + line.slice(range.end.character);
  return lines.join('\n');
};

const diagnosticFor = (vscode, problem) => {
  const diagnostic = new vscode.Diagnostic(new vscode.Range(problem.line, problem.start, problem.line, problem.end), problem.message, vscode.DiagnosticSeverity.Error);
  diagnostic.code = problem.code;
  return diagnostic;
};

test('quick fix: `dead` becomes `fainted` on the word the squiggle is on, and nothing else changes', () => {
  withEditor(vscode => {
    const { LineCodeActions } = require('../../src/code-actions');
    const lines = splitLines(deadPlan);
    const problems = locateProblems(deadReport(), lines);
    const document = documentFor(deadPlan);
    const first = new LineCodeActions().provideCodeActions(document, null, { diagnostics: [diagnosticFor(vscode, problems[0])] });
    assert.equal(first.length, 1);
    assert.equal(first[0].title, 'Write "Seadra fainted" instead of "Seadra dead"');
    assert.equal(first[0].isPreferred, true);
    assert.equal(first[0].edit.replaced.length, 1);
    const fixed = apply(deadPlan, first[0].edit).split('\n');
    assert.equal(fixed[29], 'Hitmonlee vs Solrock if Seadra fainted and first turn -> Fake Out');
    assert.deepEqual(fixed.filter((line, index) => line !== lines[index]), [fixed[29]]);

    const second = new LineCodeActions().provideCodeActions(document, null, { diagnostics: [diagnosticFor(vscode, problems[1])] });
    assert.equal(apply(deadPlan, second[0].edit).split('\n')[56], 'Hitmonlee vs Carracosta if first turn and Octillery fainted -> Fake Out');

    // the squiggle follows the text as it is now: a line whose word is not `dead` any more gets no fix
    const edited = documentFor(deadPlan.replace('Seadra dead and', 'Seadra alive and'));
    assert.equal(new LineCodeActions().provideCodeActions(edited, null, { diagnostics: [diagnosticFor(vscode, problems[0])] }).length, 0);
    const shorter = documentFor('trainer: x');
    assert.equal(new LineCodeActions().provideCodeActions(shorter, null, { diagnostics: [diagnosticFor(vscode, problems[0])] }).length, 0);
  });
});

test('quick fix: a case that asks for its own mon fainted is rewritten as the send-in the checker names', () => {
  withEditor(vscode => {
    const { LineCodeActions } = require('../../src/code-actions');
    const lines = splitLines(ownPlan);
    const [problem] = locateProblems(ownReport(), lines);
    const document = documentFor(ownPlan);
    const actions = new LineCodeActions().provideCodeActions(document, null, { diagnostics: [diagnosticFor(vscode, problem)] });
    assert.equal(actions.length, 1);
    assert.equal(actions[0].title, 'Write it as a send-in: Octillery fainted vs Carracosta -> send Hitmonlee');
    assert.equal(actions[0].isPreferred, true);
    const fixed = apply(ownPlan, actions[0].edit).split('\n');
    assert.equal(fixed[55], 'Octillery fainted vs Carracosta -> send Hitmonlee');
    assert.deepEqual(fixed.filter((line, index) => line !== lines[index]), [fixed[55]], 'only that line changes');

    // an indented line with a keyword and a comment keeps both: the line is rewritten between them
    const message = 'write a send-in as "Octillery fainted vs Carracosta -> send Hitmonlee", not with "if Octillery fainted"';
    const written = '  if Octillery vs Carracosta if Octillery fainted -> send Hitmonlee   # was dead';
    const child = documentFor(`trainer: x\n${written}`);
    const diagnostic = new vscode.Diagnostic(new vscode.Range(1, 40, 1, 57), message, vscode.DiagnosticSeverity.Error);
    diagnostic.code = 'own-fainted';
    const fixes = new LineCodeActions().provideCodeActions(child, null, { diagnostics: [diagnostic] });
    assert.equal(apply(`trainer: x\n${written}`, fixes[0].edit).split('\n')[1], '  if Octillery fainted vs Carracosta -> send Hitmonlee   # was dead');

    // a line that does not ask for fainted any more (she fixed it by hand) gets no fix
    const fixedByHand = documentFor(ownPlan.replace('Octillery vs Carracosta if Octillery fainted -> send Hitmonlee', 'Octillery fainted vs Carracosta -> send Hitmonlee'));
    assert.equal(new LineCodeActions().provideCodeActions(fixedByHand, null, { diagnostics: [diagnosticFor(vscode, problem)] }).length, 1, 'the line still says fainted: the fix is idempotent');
    const noFainted = documentFor(ownPlan.replace('Octillery vs Carracosta if Octillery fainted -> send Hitmonlee', 'Octillery vs Carracosta -> Octazooka'));
    assert.equal(new LineCodeActions().provideCodeActions(noFainted, null, { diagnostics: [diagnosticFor(vscode, problem)] }).length, 0);
    // the other quick fix is untouched
    const else1 = documentFor('trainer: x\nelse steer');
    assert.equal(new LineCodeActions().provideCodeActions(else1, null, { diagnostics: [{ code: 'else-steer', range: { start: { line: 1 } } }] }).length, 1);
  });
});

test('squiggles: both errors reach the editor as errors with the checker\'s own words and the code the quick fixes look for', () => {
  withEditor(vscode => {
    const { LineDiagnostics } = require('../../src/diagnostics');
    for (const [planText, report, expected] of [
      [deadPlan, deadReport(), [['dead-state', 29, 'dead'], ['dead-state', 56, 'dead']]],
      [ownPlan, ownReport(), [['own-fainted', 55, 'Octillery fainted']]]
    ]) {
      const state = { status: 'done', version: 3, text: planText, report, good: null };
      const diagnostics = new LineDiagnostics(serviceFor(state));
      const document = documentFor(planText);
      diagnostics.update(document);
      const list = vscode.collections[vscode.collections.length - 1].store.get('file:///plan.line');
      assert.deepEqual(
        list.map(diagnostic => [diagnostic.code, diagnostic.range.start.line, splitLines(planText)[diagnostic.range.start.line].slice(diagnostic.range.start.character, diagnostic.range.end.character)]),
        expected
      );
      assert.ok(list.every(diagnostic => diagnostic.severity === vscode.DiagnosticSeverity.Error && diagnostic.source === 'Line checker'));
      assert.ok(list.every(diagnostic => /\bfainted\b/.test(diagnostic.message)));
    }
  });
});

test('the panel lists the errors with their lines', () => {
  const model = buildViewModel({ fileName: 'a4.line', lines: splitLines(deadPlan), documentVersion: 1, state: { status: 'done', version: 1, text: deadPlan, report: deadReport(), good: null } });
  assert.deepEqual(model.problems.map(problem => [problem.line, problem.code, problem.message]), [
    [29, 'dead-state', 'dead isn\'t part of Line any more: write "Seadra fainted"'],
    [56, 'dead-state', 'dead isn\'t part of Line any more: write "Octillery fainted"']
  ]);
});
