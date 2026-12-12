'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tree = require('../../src/core/tree');

const fixturePath = path.join(__dirname, '..', 'fixtures', 'brawly_tree.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const asOutput = (object, note = '(waiting: another checker run is going on this machine)') => `${note}\n${JSON.stringify(object)}\n`;

test('formatPercent matches the report rounding', () => {
  assert.equal(tree.formatPercent(0), '0%');
  assert.equal(tree.formatPercent(0.97), '97.0%');
  assert.equal(tree.formatPercent(0.00076), '0.076%');
  assert.equal(tree.formatPercent(0.0076), '0.76%');
  assert.equal(tree.formatPercent(0.0000001), '<0.001%');
  assert.equal(tree.formatPercent(0.99981), '99.981%');
});

test('parseTreeOutput: the JSON is the last line; notes before it are ignored', () => {
  const parsed = tree.parseTreeOutput(asOutput(fixture));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.tree.trainer, 'Leader Brawly');
  assert.deepEqual(parsed.planErrors, []);
});

test('parseTreeOutput: plan errors, older checkers, newer schemas, garbage', () => {
  const planError = tree.parseTreeOutput(asOutput({ schema: 'line-tree/1', error: 'PLAN ERROR', errors: ['line 13: Masquerian is not in the party'] }));
  assert.equal(planError.ok, true);
  assert.equal(planError.tree, null);
  assert.deepEqual(planError.planErrors, ['line 13: Masquerian is not in the party']);

  const older = tree.parseTreeOutput(asOutput({ verdict: 'RISK', anyDeath: 0.03, tree: [] }));
  assert.equal(older.ok, false);
  assert.match(older.reason, /no schema/);

  const newer = tree.parseTreeOutput(asOutput({ schema: 'line-tree/2', nodes: [], cases: [] }));
  assert.equal(newer.ok, false);
  assert.match(newer.reason, /newer/);

  assert.equal(tree.parseTreeOutput(' 13  Masquerain any vs Kubfu any -> Gust   x2.3\n').ok, false);
  assert.equal(tree.parseTreeOutput('{broken json\n').ok, false);
  assert.equal(tree.parseTreeOutput('').ok, false);
  assert.equal(tree.parseTreeOutput(asOutput({ schema: 'line-tree/1.2', nodes: [{ id: 'n1', out: [] }], cases: [], extra: 'ignored' })).ok, true);
});

test('the fixture satisfies the invariants the schema lists', () => {
  const nodeIds = new Set(fixture.nodes.map(node => node.id));
  const edgeIds = new Set(fixture.edges.map(edge => edge.id));
  for (const edge of fixture.edges) {
    assert.ok(nodeIds.has(edge.from), `${edge.id} from`);
    if (edge.to !== null) assert.ok(nodeIds.has(edge.to), `${edge.id} to`);
    assert.equal(edge.to === null, edge.end !== 'turn', `${edge.id} to is null unless end is turn`);
  }
  for (const node of fixture.nodes) {
    assert.deepEqual(node.out, fixture.edges.filter(edge => edge.from === node.id).map(edge => edge.id));
    assert.deepEqual(node.in, fixture.edges.filter(edge => edge.to === node.id).map(edge => edge.id));
    for (const id of [...node.out, ...node.in]) assert.ok(edgeIds.has(id));
    const outgoing = fixture.edges.filter(edge => edge.from === node.id).reduce((sum, edge) => sum + edge.p, 0);
    if (node.out.length) assert.ok(Math.abs(node.p - outgoing - node.lost) < 1e-9, `${node.id} p = sum of out + lost`);
    assert.equal(node.goal !== null, node.case === null, `${node.id} has a goal exactly when no case acts`);
  }
  const goalsTotal = fixture.goals.reduce((sum, goal) => sum + goal.p, 0);
  assert.ok(Math.abs(fixture.summary.steer - goalsTotal) < 1e-9);
});

test('nextSummary: where the branches of a case lead', () => {
  const index = tree.indexTree(fixture);
  const next = tree.nextSummary(index, 13);
  assert.deepEqual(
    next.map(entry => [entry.kind, entry.snapshotLine || null, entry.goal || null, entry.shareText]),
    [
      ['goal', null, 'g1', '48.4%'],
      ['case', 13, null, '35.5%'],
      ['cut', null, null, '6.5%'],
      ['case', 14, null, '6.5%'],
      ['open', null, null, '3.2%']
    ]
  );
  assert.equal(next[1].line, 12, 'line is the 0-based line in the document now');
  assert.equal(next[0].label, 'unplanned steer', 'every goal that is not a planned steer is one bucket');
  assert.equal(next[1].label, 'Gust');
  assert.deepEqual(tree.nextSummary(index, 999), []);
  const last = tree.nextSummary(index, 17);
  assert.deepEqual(last.map(entry => entry.kind), ['goal', 'win']);
});

test('branchesForCase: nodes sorted by probability, outcome branches, expansion by key', () => {
  const index = tree.indexTree(fixture);
  const closed = tree.branchesForCase(index, 13, new Set());
  assert.deepEqual(closed.map(node => node.id), ['n1', 'n2']);
  const first = closed[0];
  assert.equal(first.action, 'Gust');
  assert.equal(first.me, 'Masquerain full');
  assert.equal(first.foe, 'Kubfu full');
  assert.equal(first.first.who, 'foe');
  assert.deepEqual(first.ai[0], { move: 'Zen Headbutt', percent: 49 });
  assert.equal(first.edges.length, 4);

  const toNext = first.edges[0];
  assert.equal(toNext.pText, '55.0%');
  assert.equal(toNext.next.id, 'n2');
  assert.equal(toNext.next.expanded, false);
  assert.equal(toNext.next.expandable, true);
  assert.equal(toNext.hits[0].by, 'Kubfu');
  assert.equal(toNext.hits[0].target, 'Masquerain');
  assert.equal(toNext.hits[0].low, 17);

  const toGoal = first.edges[1];
  assert.equal(toGoal.next.goal, 'g1');
  assert.equal(toGoal.next.goalText, 'Masquerain 1-42 vs Lopunny full');
  assert.equal(toGoal.next.caseLine, null);
  assert.equal(toGoal.sends[0].name, 'Lopunny');

  const death = first.edges[2];
  assert.equal(death.deaths[0].mon, 'Masquerain');
  assert.equal(death.deaths[0].crit, true);
  assert.equal(first.edges[3].end, 'cut');
  assert.equal(first.edges[3].next, null);

  const opened = tree.branchesForCase(index, 13, new Set(['k2']));
  const expanded = opened[0].edges[0].next;
  assert.equal(expanded.expanded, true);
  assert.deepEqual(expanded.edges.map(edge => edge.id), ['e5', 'e6', 'e7']);
  assert.equal(expanded.edges[1].next.caseLine, 14);
});

test('goals: situation, stub and the options the checker already worked out', () => {
  const index = tree.indexTree(fixture);
  const goals = fixture.goals.map((goal, position) => tree.describeGoal(index, goal, position));
  const [top, forced, boosted] = goals;
  assert.equal(top.share, '70.0%');
  assert.equal(top.overBar, true);
  assert.equal(top.situation, 'Masquerain 1-42 vs Lopunny full');
  assert.equal(top.turn, 'steps 2-3');
  assert.equal(top.stub, 'Masquerain 1-42 vs Lopunny -> ');
  assert.equal(top.options.length, 4);
  assert.equal(top.options[0].action, 'Quick Attack');
  assert.equal(top.options[2].riskText, '23.4%');
  assert.deepEqual(top.options[2].deaths, [{ mon: 'Paras', p: 0.234, text: '23.4%' }]);
  assert.equal(top.options[0].next[0].text, 'Masquerain 36-40 vs Combusken full');
  assert.equal(top.parentCase, 13);
  assert.deepEqual(top.ai, [{ move: 'Retaliate', percent: 89 }, { move: 'Headbutt', percent: 11 }]);
  assert.equal(top.party[0].hp, '1-42');

  assert.equal(forced.situation, 'Masquerain fainted vs Kubfu 2-42');
  assert.equal(forced.forced, true);
  assert.equal(forced.afterDeath, true);
  assert.equal(forced.options, null);
  assert.equal(forced.ai, null);
  assert.deepEqual(boosted.tags, ['foe spe +4']);
  assert.equal(boosted.turn, 'step 7');
});

test('fightTree and traces', () => {
  const index = tree.indexTree(fixture);
  const start = tree.fightTree(index, new Set());
  assert.equal(start.id, 'n1');
  assert.equal(start.edges.length, 4);
  const traces = tree.describeTraces(fixture);
  assert.equal(traces.length, 2);
  assert.equal(traces[1].steps.length, 5);
  assert.equal(traces[1].steps[4].caseLine, 16);
  assert.equal(traces[0].pText, '5.0%');
});

test('unknown fields and missing optional fields do not break the readers', () => {
  const slim = JSON.parse(JSON.stringify(fixture));
  for (const node of slim.nodes) {
    delete node.first;
    delete node.ai;
    delete node.field;
    node.futureField = { anything: true };
  }
  for (const edge of slim.edges) {
    delete edge.hits;
    delete edge.paths;
    delete edge.sends;
    delete edge.deaths;
  }
  for (const goal of slim.goals) {
    delete goal.try;
    delete goal.ai;
  }
  delete slim.traces;
  const index = tree.indexTree(slim);
  assert.equal(tree.branchesForCase(index, 13, new Set())[0].edges.length, 4);
  assert.equal(tree.describeGoal(index, slim.goals[0], 0).options, null);
  assert.deepEqual(tree.describeTraces(slim), []);
});

test('an output whose skeleton we cannot read is rejected, so the extension uses the text report', () => {
  const broken = overrides => asOutput({ ...JSON.parse(JSON.stringify(fixture)), ...overrides });
  assert.equal(tree.parseTreeOutput(broken({ nodes: [] })).ok, false);
  assert.equal(tree.parseTreeOutput(broken({ nodes: [{ out: [] }] })).ok, false);
  assert.equal(tree.parseTreeOutput(broken({ edges: {} })).ok, false);
  assert.equal(tree.parseTreeOutput(broken({ cases: [{ text: 'no line number' }] })).ok, false);
  assert.equal(tree.parseTreeOutput(broken({ goals: [{ id: 'g1', p: 1 }] })).ok, false);
  assert.match(tree.parseTreeOutput(broken({ nodes: [] })).reason, /unexpected tree shape/);
  assert.equal(tree.parseTreeOutput(broken({ edges: undefined, goals: undefined, traces: undefined })).ok, true, 'optional lists may be absent');
});

test('a node that lost probability is flagged (the checker README: above about 1% do not trust the odds)', () => {
  const lossy = JSON.parse(JSON.stringify(fixture));
  lossy.nodes.find(node => node.id === 'n2').lost = 0.05;
  lossy.nodes.find(node => node.id === 'n5').lost = -0.0004;
  const index = tree.indexTree(lossy);
  const described = id => tree.describeNode(index, index.nodes.get(id));
  assert.equal(described('n2').lostWarn, true);
  assert.equal(described('n2').lostText, '5.0%');
  assert.equal(described('n5').lostWarn, false, 'under the 0.1% coverage bar');
  assert.equal(described('n1').lostWarn, false);
});
