'use strict';

/*
 * An unknown condition the checker has a guess for (user, 2026-12-03: `if Torterra def -1` only said "unknown condition"): the checker
 * names the rewrites that parse ("did you mean "me def -1"?"), the squiggle sits on the condition, and each guess is a quick fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { locateProblems } = require('../../src/core/problems');
const { splitLines } = require('../../src/core/viewmodel');
const { makeVscode, installVscode, documentFor } = require('./vscode-stub');

const fixtures = path.join(__dirname, '..', 'fixtures');
const plan = fs.readFileSync(path.join(fixtures, 'condition_guess.line'), 'utf8');
const report = () => parseReport(fs.readFileSync(path.join(fixtures, 'err_condition_guess.txt'), 'utf8'));

test('plan errors: an unknown condition carries the checker\'s guesses', () => {
  assert.deepEqual(report().planErrors.map(error => [error.line, error.kind, error.token, error.suggestions]), [
    [5, 'unknown-condition', 'Torterra def -1', ['me def -1']],
    [6, 'unknown-condition', 'def-1', ['me def -1', 'foe def -1']],
    [7, 'unknown-condition', 'Krookodile sneezed', []]
  ]);
});

test('quick fix: each guess replaces the condition; one guess is the preferred fix, two are a choice, none gives no fix', () => {
  const vscode = makeVscode();
  const restore = installVscode(vscode);
  delete require.cache[require.resolve('../../src/code-actions')];
  try {
    const { LineCodeActions } = require('../../src/code-actions');
    const lines = splitLines(plan);
    const problems = locateProblems(report(), lines);
    const fixesFor = (problem, document = documentFor(plan)) => {
      const diagnostic = new vscode.Diagnostic(new vscode.Range(problem.line, problem.start, problem.line, problem.end), problem.message, vscode.DiagnosticSeverity.Error);
      diagnostic.code = problem.code;
      return new LineCodeActions().provideCodeActions(document, null, { diagnostics: [diagnostic] });
    };
    const applied = (problem, action) => {
      const { range, text } = action.edit.replaced[0];
      const line = lines[problem.line];
      return line.slice(0, range.start.character) + text + line.slice(range.end.character);
    };

    const one = fixesFor(problems[0]);
    assert.deepEqual(one.map(action => [action.title, action.isPreferred]), [['Write "me def -1"', true]]);
    assert.equal(applied(problems[0], one[0]), 'Torterra vs Krookodile if me def -1 -> switch Sharpedo');

    const two = fixesFor(problems[1]);
    assert.deepEqual(two.map(action => [action.title, action.isPreferred]), [['Write "me def -1"', false], ['Write "foe def -1"', false]]);
    assert.equal(applied(problems[1], two[1]), 'Sharpedo vs Krookodile if foe def -1 -> Aqua Jet');

    assert.equal(fixesFor(problems[2]).length, 0, 'no guess, no fix');
    // the squiggle follows the text as it is now: a condition already changed by hand gets no fix
    assert.equal(fixesFor(problems[0], documentFor(plan.replace('Torterra def -1', 'me def -1 '))).length, 0);
  } finally {
    restore();
    delete require.cache[require.resolve('../../src/code-actions')];
  }
});

test('quick fix: a near-miss key in a trust block ("end:") becomes the key the checker names', () => {
  const vscode = makeVscode();
  const restore = installVscode(vscode);
  delete require.cache[require.resolve('../../src/code-actions')];
  try {
    const { LineCodeActions } = require('../../src/code-actions');
    const trustPlan = ['party: Torterra', 'Torterra vs Krookodile -> trust k', '', 'trust k:', '    plan: growl stall out reflect', '    end: Krookodile fainted, no foe reflect', '    risk: 1%', ''].join('\n');
    const parsed = parseReport('PLAN ERROR line 6: end: a trust block\'s keys are plan, ends and risk: did you mean "ends:"?\n');
    assert.deepEqual(parsed.planErrors.map(error => [error.line, error.kind, error.token, error.suggestions]), [[6, 'trust-key', 'end', ['ends']]]);
    const [problem] = locateProblems(parsed, splitLines(trustPlan));
    assert.deepEqual([problem.line, problem.start, problem.end], [5, 4, 7], 'the squiggle on the key');
    const diagnostic = new vscode.Diagnostic(new vscode.Range(problem.line, problem.start, problem.line, problem.end), problem.message, vscode.DiagnosticSeverity.Error);
    diagnostic.code = problem.code;
    const [fix] = new LineCodeActions().provideCodeActions(documentFor(trustPlan), null, { diagnostics: [diagnostic] });
    assert.equal(fix.title, 'Write "ends:"');
    const { range, text } = fix.edit.replaced[0];
    const line = splitLines(trustPlan)[5];
    assert.equal(line.slice(0, range.start.character) + text + line.slice(range.end.character), '    ends: Krookodile fainted, no foe reflect');
  } finally {
    restore();
  }
});
