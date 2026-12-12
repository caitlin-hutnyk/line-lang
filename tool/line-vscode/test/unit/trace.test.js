'use strict';

/*
 * How a death happens (src/core/trace.js): the key line and the replay of each top death cause, built from the trace of the
 * checker's tree JSON. Tested on real v2 output: the traces of her plan (brawly_route_tree.json), and one trace the checker
 * could not replay with concrete dice (trace_not_concrete.json, from a later version of her plan).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, describeTraces } = require('../../src/core/tree');
const { keyLine, parseEvent, rangesOf, stepsText } = require('../../src/core/trace');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8'));
const tree = parsed.tree;
const planText = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
const notConcrete = JSON.parse(fs.readFileSync(path.join(fixtures, 'trace_not_concrete.json'), 'utf8'));

const traces = describeTraces(tree, new Set());
const traceFor = cause => traces.find(trace => trace.cause.startsWith(cause));

const TOGEDEMARU_KEY =
  "frozen at step 5 by Poliwhirl's Ice Beam as it switched in, still frozen steps 6-7; Masquerain flinched at step 2 · took Ice Beam 6, Superpower 50, Superpower 14 (healed 10), landed nothing";

test('real output: four traces, the likeliest deaths of her plan', () => {
  assert.equal(traces.length, 4);
  assert.deepEqual(
    traces.map(trace => trace.cause),
    [
      'Togedemaru: Poliwhirl Superpower, step 7 (Togedemaru in)',
      'Masquerain: Kubfu Mega Punch, step 4 (Masquerain in)',
      'Masquerain: Kubfu Zen Headbutt, step 4 (Masquerain in)',
      'Togedemaru: Poliwhirl Superpower, step 6 (Togedemaru in)'
    ]
  );
  assert.ok(traces.every(trace => trace.concrete));
  assert.deepEqual(traces[0].steps.map(step => step.step), [1, 2, 3, 4, 5, 6, 7]);
});

test('key line: how Togedemaru dies when Fake Out then Spark always kills Poliwhirl', () => {
  // frozen by the Ice Beam it switched in on, still frozen through its Fake Out and Spark turns, and two Superpowers
  const trace = traceFor('Togedemaru: Poliwhirl Superpower, step 7');
  assert.equal(trace.key.text, TOGEDEMARU_KEY);
  assert.equal(trace.key.events, "frozen at step 5 by Poliwhirl's Ice Beam as it switched in, still frozen steps 6-7; Masquerain flinched at step 2");
  assert.equal(trace.key.ledger, 'took Ice Beam 6, Superpower 50, Superpower 14 (healed 10), landed nothing');
  assert.equal(trace.key.note, '');
  // the two lost turns are told by the freeze, not a second time
  assert.ok(!trace.key.text.includes('lost'));
});

test('key line: flinches, and a crit of the foe that is not the dying mon', () => {
  assert.equal(
    traceFor('Masquerain: Kubfu Mega Punch').key.text,
    'flinched at steps 2-3 · took Mega Punch 19, Zen Headbutt 19, Zen Headbutt 19, Mega Punch 19 (healed 10), landed Gust 36'
  );
  assert.equal(
    traceFor('Togedemaru: Poliwhirl Superpower, step 6').key.events,
    "frozen at step 4 by Poliwhirl's Ice Beam as it switched in, still frozen steps 5-6; Kubfu's Mega Punch crit at step 2"
  );
});

test('replay: one line per step, each with the plan line that decided it', () => {
  const trace = traceFor('Togedemaru: Poliwhirl Superpower, step 7');
  assert.deepEqual(
    trace.steps.map(step => [step.step, step.caseLine, step.line]),
    [
      [1, 13, 12],
      [2, 13, 12],
      [3, 13, 12],
      [4, 15, 14],
      [5, 26, 25],
      [6, 27, 26],
      [7, 28, 27]
    ]
  );
  assert.match(trace.steps[4].text, /switch Togedemaru: Togedemaru comes in; Poliwhirl Ice Beam 6 \(Togedemaru 54\); Togedemaru frozen$/);
  assert.match(trace.steps[6].text, /Togedemaru is frozen; Poliwhirl Superpower 14 \(Togedemaru 0\).*Togedemaru faints$/);
});

test('replay: lines follow edits made after the run, and a line that is gone has no link', () => {
  const moved = describeTraces(tree, { open: new Set(), lineOf: line => line - 1 + 2 })[0];
  assert.deepEqual(moved.steps.map(step => step.line), [14, 14, 14, 16, 27, 28, 29]);
  const gone = describeTraces(tree, { open: new Set(), lineOf: line => (line === 26 ? -1 : line - 1) })[0];
  assert.equal(gone.steps[4].line, null);
  assert.equal(gone.steps[4].caseLine, 26);
  assert.equal(gone.steps[5].line, 26);
});

test('a death the checker could not replay with concrete dice says so, and still lists its steps', () => {
  const described = describeTraces({ names: notConcrete.names, ours: notConcrete.ours, traces: [notConcrete.trace] }, new Set())[0];
  assert.equal(described.concrete, false);
  assert.equal(described.key.events, '');
  assert.equal(described.key.ledger, '');
  assert.equal(described.key.text, 'no exact replay of the dice: these steps follow the tree path, with HP ranges');
  assert.equal(described.steps.length, 14);
  assert.match(described.steps[0].text, /^66 vs 60: Kubfu Mega Punch 17-21; Masquerain Gust 32-38$/);
  assert.equal(described.steps[13].line, 30);
});

test('view model: the traces carry their key lines, and only the likeliest causes are listed', () => {
  const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  const model = buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 0 });
  assert.equal(model.traces[0].key.text, TOGEDEMARU_KEY);
  assert.equal(model.causes.length, 8);
  assert.deepEqual(model.causes.slice(0, 4).map(cause => cause.trace), [0, 1, 2, 3]);
  assert.ok(model.causes.slice(4).every(cause => cause.trace === null));
  assert.equal(tree.summary.causes.length, 26);
  assert.equal(model.causesMore.count, 18);
  const rest = tree.summary.causes.slice(8).reduce((sum, cause) => sum + cause.p, 0);
  assert.equal(model.causesMore.share, require('../../src/core/tree').formatPercent(rest));
  assert.ok(rest > 0 && rest < tree.summary.causes[0].p * 18, 'the rest is small causes');
});

/* ---------- the pieces, on small inputs ---------- */

test('events: what they are, and a step list as words', () => {
  const names = ['Mr. Mime', 'Mr.', 'Kubfu', 'Masquerain', 'Togedemaru'];
  assert.deepEqual(parseEvent('step 5 Togedemaru frz', names), { kind: 'status', mon: 'Togedemaru', status: 'frz', step: 5 });
  assert.deepEqual(parseEvent('step 2 Masquerain flinched', names), { kind: 'flinch', mon: 'Masquerain', step: 2 });
  assert.deepEqual(parseEvent('step 2 Kubfu Mega Punch crit', names), { kind: 'crit', mon: 'Kubfu', move: 'Mega Punch', step: 2 });
  assert.deepEqual(parseEvent('step 3 Mr. Mime flinched', names), { kind: 'flinch', mon: 'Mr. Mime', step: 3 });
  assert.deepEqual(parseEvent('step 4 Gust missed', names), { kind: 'other', text: 'Gust missed', step: 4 });
  assert.equal(parseEvent('not an event', names), null);

  assert.deepEqual(rangesOf([5, 6, 7]), [[5, 7]]);
  assert.deepEqual(rangesOf([2, 3, 5, 3]), [[2, 3], [5, 5]]);
  assert.equal(stepsText([2]), 'step 2');
  assert.equal(stepsText([6, 7]), 'steps 6-7');
  assert.equal(stepsText([2, 3, 5]), 'steps 2-3 and 5');
  assert.equal(stepsText([1, 3, 5]), 'steps 1, 3 and 5');
});

const miniTree = { names: ['Alpha', 'Beta', 'Kubfu', 'Mr. Mime'], ours: 2 };
const miniTrace = fields => ({ cause: 'Alpha: Kubfu Gust, step 3', p: 0.01, mon: 'Alpha', concrete: true, events: [], summary: '', steps: [], ...fields });

test('key line: what happened to the dying mon comes before what happened to the others', () => {
  const key = keyLine(miniTree, miniTrace({ events: ['step 1 Beta flinched', 'step 2 Alpha flinched', 'step 3 Kubfu Gust crit'] }));
  assert.equal(key.events, "flinched at step 2; Beta flinched at step 1; Kubfu's Gust crit at step 3");
});

test('key line: a status whose wording we do not know is still told, without the cause', () => {
  const trace = miniTrace({
    events: ['step 2 Alpha par', 'step 3 Alpha par'],
    steps: [{ step: 2, text: 'Alpha 30 vs Kubfu 20, Gust: Kubfu Thunder Wave 0; Alpha is now unable to move' }]
  });
  assert.equal(keyLine(miniTree, trace).events, 'paralyzed at step 2, still paralyzed step 3');
});

test('key line: a summary in a form we do not know is shown as it is; turns the events do not explain are told', () => {
  assert.equal(keyLine(miniTree, miniTrace({ summary: 'something new the checker says' })).ledger, 'something new the checker says');
  const quiet = miniTrace({ summary: 'Alpha took 1 hit (Gust 9) and landed 0 (none); lost 2 turns (asleep at step 1, asleep at step 2)' });
  assert.equal(keyLine(miniTree, quiet).text, 'took Gust 9, landed nothing, lost 2 turns');
  const oneTurn = miniTrace({ summary: 'Alpha took 2 hits (Gust 9, Gust 9) and landed 1 (Gust 5); lost 1 turn (flinched at step 1)', events: ['step 1 Alpha flinched'] });
  assert.equal(keyLine(miniTree, oneTurn).text, 'flinched at step 1 · took Gust 9, Gust 9, landed Gust 5');
});

test('key line: a freeze found in the step text names who froze it, and whether the mon was switching in', () => {
  const trace = miniTrace({
    mon: 'Beta',
    events: ['step 2 Beta frz'],
    steps: [{ step: 2, text: 'Alpha 30 vs Kubfu 20, Gust: Kubfu Ice Beam 6 (Alpha 24); Kubfu Surf 9 (Beta 20); Beta frozen' }]
  });
  assert.equal(keyLine(miniTree, trace).events, "frozen at step 2 by Kubfu's Surf");
  const switchedIn = miniTrace({
    mon: 'Beta',
    events: ['step 2 Beta frz'],
    steps: [{ step: 2, text: 'Alpha 30 vs Kubfu 20, switch Beta: Beta comes in; Kubfu Ice Beam 6 (Beta 54); Beta frozen' }]
  });
  assert.equal(keyLine(miniTree, switchedIn).events, "frozen at step 2 by Kubfu's Ice Beam as it switched in");
});
