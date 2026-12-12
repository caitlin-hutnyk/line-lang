'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
/** A frozen copy of the committed plan the checker fixtures were recorded from: the live file gets edited, so line numbers there drift. */
const planText = fs.readFileSync(path.join(fixtures, 'brawly.line'), 'utf8');
const good = report => ({ version: 3, text: planText, report, finishedAt: 1, seconds: 3.24, args: [] });

test('view model: current lines, cursor case, summary, steer, deaths', () => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly_prove.txt'), 'utf8'));
  const lines = splitLines(planText);
  const state = { status: 'done', version: 3, text: planText, report, good: good(report) };
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state, cursorLine: 14 });
  assert.equal(model.trainer, 'Leader Brawly');
  assert.equal(model.stale, false);
  assert.equal(model.cases.length, 5);
  assert.equal(model.cases[0].line, 12);
  assert.equal(model.cases[0].usage, '2.3 turns per fight');
  assert.equal(model.cases[1].usage, '1.7% of fights');
  assert.equal(model.cursorCase, 2);
  assert.equal(model.cases[2].current, true);
  assert.equal(model.summary.unplannedDeath, '3.4%');
  assert.equal(model.steer.length, 5);
  assert.equal(model.steer[0].canFill, true);
  assert.equal(model.steer[0].turn, 'turn 3-5');
  assert.equal(model.deaths[0].mon, 'Masquerain');
  // nothing in this report steers on purpose: all of its steer is unplanned
  assert.equal(model.summary.plannedValue, 0);
  assert.equal(model.summary.unplanned, model.summary.steer);
  assert.deepEqual(model.plannedSteers, []);
  assert.ok(model.steer.every(item => item.planned === null));
  assert.equal(model.seconds, '3.2');
});

test('view model: edits mark it stale; inserted lines keep cases attached', () => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'brawly_prove.txt'), 'utf8'));
  const lines = ['# added', ...splitLines(planText)];
  const state = { status: 'done', version: 3, text: planText, report, good: good(report) };
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 4, state });
  assert.equal(model.stale, true);
  assert.equal(model.cases[0].line, 13);
  assert.equal(model.cases[0].snapshotLine, 13);
});

test('view model: a plan error keeps the last good tables and adds a located problem', () => {
  const goodReport = parseReport(fs.readFileSync(path.join(fixtures, 'brawly_prove.txt'), 'utf8'));
  const broken = parseReport(fs.readFileSync(path.join(fixtures, 'err_typo_case_mon.txt'), 'utf8'));
  const typoText = planText.replace('Masquerain any vs Kubfu', 'Masquerian any vs Kubfu');
  const state = { status: 'done', version: 4, text: typoText, report: broken, good: good(goodReport) };
  const model = buildViewModel({ fileName: 'brawly.line', lines: splitLines(typoText), documentVersion: 4, state });
  assert.equal(model.problems.length, 1);
  assert.equal(model.problems[0].line, 12);
  assert.equal(model.problems[0].severity, 'error');
  assert.equal(model.cases.length, 5);
  assert.equal(model.cases[0].line, null);
  assert.equal(model.stale, true);
});

test('view model: no state yet', () => {
  const model = buildViewModel({ fileName: 'x.line', lines: ['trainer: A'], documentVersion: 1 });
  assert.equal(model.status, 'never');
  assert.equal(model.trainer, 'A');
  assert.deepEqual(model.cases, []);
});

test('view model: line-linked causes (sampled mode) resolve to current lines', () => {
  const report = parseReport(fs.readFileSync(path.join(fixtures, 'dez_prove.txt'), 'utf8'));
  const dezText = fs.readFileSync(path.join(__dirname, '../../../checker/plans/dez.line'), 'utf8');
  const state = { status: 'done', version: 1, text: dezText, report, good: { version: 1, text: dezText, report, finishedAt: 1, seconds: 11.2, args: [] } };
  const model = buildViewModel({ fileName: 'dez.line', lines: splitLines(dezText), documentVersion: 1, state });
  assert.equal(model.causes[0].line, 10);
  assert.equal(model.steer[0].afterDeath, true);
});

const treeFixture = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_tree.json'), 'utf8'));
const treeState = (text = planText, version = 3) => ({
  status: 'done',
  version,
  text,
  mode: 'tree',
  report: parseReport(''),
  tree: treeFixture,
  good: { version, text, mode: 'tree', report: parseReport(''), tree: treeFixture, finishedAt: 1, seconds: 3.2, args: [] }
});

test('tree view model: cases, summary, goals with ready-made options, deaths linked to traces', () => {
  const lines = splitLines(planText);
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state: treeState(), cursorLine: 12 });
  assert.equal(model.mode, 'tree');
  assert.equal(model.stale, false);
  assert.deepEqual(model.cases.map(entry => entry.line), [12, 13, 14, 15, 16]);
  assert.equal(model.cases[0].usage, '1.6 turns per fight');
  assert.equal(model.cases[1].usage, '10.0% of fights');
  assert.equal(model.cases[0].death, '5.0%');
  assert.equal(model.cases[1].death, null);
  assert.deepEqual(model.cases[0].ai[0], { move: 'Zen Headbutt', percent: 53 });
  assert.equal(model.cursorCase, 0);
  assert.equal(model.cases[0].next[0].kind, 'goal');
  assert.equal(model.cases[0].next[1].line, 12, 'a branch that loops back to the same case');

  assert.equal(model.summary.unplannedDeath, '6.0%');
  assert.equal(model.summary.steer, '78.0%');
  assert.equal(model.summary.loss, '1.0%');
  assert.equal(model.summary.tooRare, '13.0%');
  assert.equal(model.summary.stillGoing, '5.0%');
  assert.equal(model.steer.length, 3);
  assert.equal(model.steer[0].situation, 'Masquerain 1-42 vs Lopunny full');
  assert.equal(model.steer[0].stub, 'Masquerain 1-42 vs Lopunny -> ');
  assert.equal(model.steer[0].options.length, 4);
  assert.equal(model.steer[0].parentLine, 12);
  assert.equal(model.steer[0].overBar, true);
  assert.equal(model.steer[1].options, null);
  assert.deepEqual(model.deaths.map(entry => [entry.mon, entry.share]), [['Masquerain', '5.0%'], ['Buizel', '1.0%']]);
  assert.equal(model.causes[1].trace, 1);
  assert.equal(model.traces[1].steps[4].line, 15);
});

test('tree view model: the cursor case lists the places it acts and what each branch leads to', () => {
  const lines = splitLines(planText);
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state: treeState(), cursorLine: 12, expanded: new Set(['k2']) });
  assert.deepEqual(model.branches.map(node => node.id), ['n1', 'n2']);
  const first = model.branches[0];
  assert.equal(first.edges.length, 4);
  assert.equal(first.edges[0].next.line, 12);
  assert.equal(first.edges[0].next.expanded, true, 'k2 was expanded by the user');
  assert.equal(first.edges[0].next.edges[1].next.line, 13);
  assert.equal(first.edges[1].next.goal, 'g1');
  assert.equal(model.fightTree.id, 'n1');

  const elsewhere = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state: treeState(), cursorLine: 2 });
  assert.equal(elsewhere.cursorCase, -1);
  assert.deepEqual(elsewhere.branches, []);
});

test('tree view model: line numbers follow edits made after the run', () => {
  const lines = ['# new', '# new again', ...splitLines(planText)];
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 4, state: treeState(), cursorLine: 14 });
  assert.equal(model.stale, true);
  assert.deepEqual(model.cases.map(entry => entry.line), [14, 15, 16, 17, 18]);
  assert.equal(model.cursorCase, 0);
  assert.equal(model.steer[0].parentLine, 14);
  assert.equal(model.branches[0].line, 14);

  const editedCase = splitLines(planText).map(line => line.replace('-> Gust', '-> Gust again'));
  const edited = buildViewModel({ fileName: 'brawly.line', lines: editedCase, documentVersion: 4, state: treeState() });
  assert.equal(edited.cases[0].line, null, 'an edited case has no position until the next run');
  assert.equal(edited.cases[1].line, 13);
});

test('tree view model: a tree the reader chokes on becomes an error message, not an exception', () => {
  const lines = splitLines(planText);
  const hostile = JSON.parse(JSON.stringify(treeFixture));
  hostile.cases[0].nodes = 'not a list';
  const state = { ...treeState(), tree: hostile, good: { ...treeState().good, tree: hostile } };
  const model = buildViewModel({ fileName: 'brawly.line', lines, documentVersion: 3, state, cursorLine: 12 });
  assert.match(model.error, /could not read the checker's branch tree/);
});

test('tree view model: unaccounted probability is carried to the summary', () => {
  const lossy = JSON.parse(JSON.stringify(treeFixture));
  lossy.summary.unaccounted = 0.016;
  const state = { ...treeState(), tree: lossy, good: { ...treeState().good, tree: lossy } };
  const model = buildViewModel({ fileName: 'brawly.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 12 });
  assert.equal(model.summary.unaccounted, '1.6%');
  assert.ok(model.summary.unaccountedValue > 0.01);
  const clean = buildViewModel({ fileName: 'brawly.line', lines: splitLines(planText), documentVersion: 3, state: treeState(), cursorLine: 12 });
  assert.equal(clean.summary.unaccountedValue, 0);
});
