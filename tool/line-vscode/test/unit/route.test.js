'use strict';

/*
 * Routes: how the fight gets to an open situation (src/core/route.js). Tested on real v2 checker output:
 * brawly_route_tree.json is `prove --tree --json` on her real plan (brawly_route.line: if lines, deliberate steers,
 * the helper early_poliwhirl), run in the checkout that has v2 and the send-in fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, indexTree } = require('../../src/core/tree');
const route = require('../../src/core/route');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const fixtures = path.join(__dirname, '..', 'fixtures');
const parsed = parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8'));
assert.equal(parsed.ok, true, parsed.reason);
const tree = parsed.tree;
const index = indexTree(tree);
const planText = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
/** Lines of the checked file are 1-based, the document's are 0-based: nothing moved. */
const sameLines = line => line - 1;

const goalNamed = id => tree.goals.find(goal => goal.id === id);
const routesOf = id => route.describeGoalRoutes(index, goalNamed(id), sameLines);

const G1_MAIN = 'line 13 Gust x2, Oran Berry -> Kubfu faints, Lopunny in -> line 15 Quick Attack -> Eject Button, Combusken in';
const G2_TOP_LEVEL = 'line 13 Gust x3, one flinch, Oran Berry -> Kubfu faints, Lopunny in -> line 15 Quick Attack -> Eject Button, Poliwhirl in';
const G2_HELPER = '-> early_poliwhirl (called by line 17): line 26 switch Togedemaru -> line 27 Fake Out -> line 28 Spark -> Poliwhirl faints, Hitmontop in';

test('real output: the goals are the ones of her line', () => {
  assert.equal(tree.goals.length, 7);
  assert.equal(goalNamed('g1').stub, 'Masquerain 32-43 vs Combusken full -> ');
  assert.equal(goalNamed('g1').reason, 'steer by line 16');
  assert.equal(goalNamed('g2').stub, 'Togedemaru 50-56 vs Hitmontop full -> ');
  assert.equal(goalNamed('g2').reason, null);
  assert.deepEqual(tree.helpers.map(helper => helper.name), ['early_combusken', 'early_poliwhirl']);
});

test('forward pass: every goal node gets exactly the mass the checker says reaches it', () => {
  const maps = route.computeRouteMaps(index);
  for (const goal of tree.goals) {
    for (const id of goal.nodes) {
      const node = tree.nodes.find(candidate => candidate.id === id);
      const mass = (maps.get(id) || []).reduce((sum, entry) => sum + entry.mass, 0);
      assert.ok(Math.abs(mass - node.p) < 1e-9, `${id}: ${mass} vs ${node.p}`);
    }
  }
  assert.equal([...maps.keys()].filter(key => !key.startsWith('death:')).length, tree.nodes.filter(node => node.goal).length);
  assert.ok([...maps.values()].every(entries => entries.every(entry => entry.route !== null)), 'nothing was pruned on a plan this small');
});

test('forward pass: the masses are those of every path of the tree, summed by route', () => {
  // the slow way: walk every path from the start, build its route step by step, add up the mass per goal node and route
  const nodes = new Map(tree.nodes.map(node => [node.id, node]));
  const edges = new Map(tree.edges.map(edge => [edge.id, edge]));
  const expected = new Map();
  let paths = 0;
  const walk = (node, mass, routeSoFar) => {
    if (node.goal) {
      paths++;
      const perNode = expected.get(node.id) || new Map();
      expected.set(node.id, perNode);
      const key = JSON.stringify(routeSoFar);
      perNode.set(key, (perNode.get(key) || 0) + mass);
      return;
    }
    for (const edgeId of node.out || []) {
      const edge = edges.get(edgeId);
      if (edge.end !== 'turn') continue;
      walk(nodes.get(edge.to), mass * (edge.p / node.p), route.extendRoute(routeSoFar, route.stepFor(tree, node, edge)));
    }
  };
  walk(nodes.get('n1'), 1, []);
  assert.ok(paths > 100, `${paths} paths`);

  const maps = route.computeRouteMaps(index);
  for (const [nodeId, perNode] of expected) {
    const entries = maps.get(nodeId);
    assert.equal(entries.length, perNode.size, `${nodeId}: number of routes`);
    for (const entry of entries) assert.ok(Math.abs(entry.mass - perNode.get(entry.key)) < 1e-9, `${nodeId}: ${entry.key}`);
  }
});

test('goal g1 (68.8%, left open on purpose): one route carries nearly all of it, the others are variations', () => {
  const routes = routesOf('g1');
  assert.equal(routes.length, 3);
  assert.equal(routes[0].summary, G1_MAIN);
  assert.ok(routes[0].share > 0.9 && routes[0].share < 0.96, `main share ${routes[0].share}`);
  assert.equal(routes[0].shareText, '93%');
  assert.equal(routes[1].summary, 'line 13 Gust x2, Oran Berry -> Kubfu faints, Combusken in');
  assert.equal(routes[1].shareText, '5%');
  // the third one is told by its crit and the foe's berry
  assert.match(routes[2].summary, /our crit, Oran Berry, their Iapapa Berry/);
  assert.ok(routes.every((entry, position) => position === 0 || entry.share < routes[position - 1].share));

  // not the likeliest path: that one is about half of the goal
  const best = tree.nodes.find(node => node.id === 'n12').p / goalNamed('g1').p;
  assert.ok(routes[0].share > best + 0.3, `${routes[0].share} against the likeliest path's ${best}`);
});

test('goal g2: the route goes through the helper, named, with the line that called it', () => {
  const routes = routesOf('g2');
  assert.equal(routes.length, 3);
  assert.deepEqual(routes[0].summary.split('\n'), [G2_TOP_LEVEL, G2_HELPER]);
  assert.equal(routes[0].lines.length, 2);
  assert.equal(routes[0].shareText, '51%');
  assert.equal(routes[0].steps, 7);
  // the same without the flinch
  assert.deepEqual(routes[1].summary.split('\n'), [G2_TOP_LEVEL.replace('Gust x3, one flinch', 'Gust x2'), G2_HELPER]);
  assert.equal(routes[1].shareText, '35%');
  assert.match(routes[2].summary, /their Iapapa Berry/);
});

test('routes name what happened: our flinches, who fainted, ours too', () => {
  assert.equal(routesOf('g3')[0].summary, 'line 13 Gust x4, 2 flinches, Oran Berry -> Masquerain faints');
  assert.match(routesOf('g5')[0].summary, /line 27 Fake Out, Oran Berry -> line 28 Spark -> Togedemaru faints$/);
  assert.match(routesOf('g6')[0].summary, /Poliwhirl faints, Lopunny in$/);
});

test('route pieces: every line reference is a link to its line, helper and caller included', () => {
  const [main] = routesOf('g2');
  const links = main.lines.flatMap(pieces => pieces.filter(piece => piece.line !== undefined)).map(piece => [piece.text, piece.line]);
  assert.deepEqual(links, [
    ['line 13', 12],
    ['line 15', 14],
    ['line 17', 16],
    ['line 26', 25],
    ['line 27', 26],
    ['line 28', 27]
  ]);
  assert.deepEqual(main.lines[1].slice(0, 5).map(piece => piece.text), ['-> ', 'early_poliwhirl', ' (called by ', 'line 17', ')']);
});

test('route pieces follow edits: lines move with the text, and a line that is gone is no link', () => {
  const lines = splitLines(planText);
  const shifted = route.describeGoalRoutes(index, goalNamed('g2'), line => line - 1 + 2)[0];
  assert.equal(shifted.lines[0][0].text, 'line 15');
  assert.equal(shifted.lines[0][0].line, 14);
  assert.match(shifted.summary, /\(called by line 19\)/);

  const gone = route.describeGoalRoutes(index, goalNamed('g2'), line => (line === 17 ? -1 : line - 1))[0];
  const caller = gone.lines[1].find(piece => piece.text.startsWith('line 17'));
  assert.ok(caller, 'the old number is still told');
  assert.equal(caller.line, undefined);
  assert.equal(lines.length > 20, true);
});

const stateFor = text => ({ status: 'done', version: 3, mode: 'tree', good: { version: 3, text, tree, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } });
const modelFor = (lines = splitLines(planText)) => buildViewModel({ fileName: 'brawly_route.line', lines, documentVersion: 3, state: stateFor(planText), cursorLine: 12 });

test('view model: goal rows carry routes and only the bench mons that are hurt', () => {
  const model = modelFor();
  const byStub = stub => model.steer.find(item => item.situation === stub);
  const g1 = byStub('Masquerain 32-43 vs Combusken full');
  assert.equal(g1.routes[0].summary, G1_MAIN);
  assert.deepEqual(g1.bench, [], 'every bench mon is at full HP: no line');
  const g2 = byStub('Togedemaru 50-56 vs Hitmontop full');
  assert.deepEqual(g2.bench, [{ name: 'Masquerain', hp: '1-32' }]);
  assert.ok(model.steer.every(item => !('party' in item)), 'the whole party is not part of a goal row any more');
  assert.ok(model.steer.every(item => item.routes.length > 0));
  // the foes' mons are not our bench
  assert.ok(model.steer.every(item => item.bench.every(entry => !['Kubfu', 'Lopunny', 'Combusken', 'Hitmontop', 'Poliwhirl', 'Scraggy'].includes(entry.name))));
});

test('view model: the routes follow edits made after the run', () => {
  const lines = splitLines(planText);
  const model = modelFor(['# a', '# b', ...lines]);
  const g2 = model.steer.find(item => item.situation === 'Togedemaru 50-56 vs Hitmontop full');
  assert.equal(g2.routes[0].lines[0][0].line, 14);
  assert.match(g2.routes[0].summary, /\(called by line 19\)/);
});

test('benchOf: hurt or fainted bench mons only, never the active one', () => {
  const { benchOf } = require('../../src/core/tree');
  const party = [
    { name: 'Masquerain', hp: '14-43' },
    { name: 'Fletchinder', hp: 'full' },
    { name: 'Togedemaru', hp: '50-56' },
    { name: 'Buizel', hp: 'fainted' },
    { name: 'Grotle', hp: '' }
  ];
  assert.deepEqual(benchOf(party, 'Togedemaru'), [
    { name: 'Masquerain', hp: '14-43' },
    { name: 'Buizel', hp: 'fainted' }
  ]);
  assert.deepEqual(benchOf(null, 'x'), []);
});

/* ---------- the pieces of a step, on hand-made edges ---------- */

const mini = { names: ['Alpha', 'Beta', 'Kubfu', 'Lopunny'], ours: 2 };
const edgeOf = fields => ({ id: 'e', text: '', hits: [], deaths: [], sends: [], ...fields });

test('key events: crits by side, our flinch but not theirs, berries, the Eject Button', () => {
  const crits = route.keyEvents(mini, edgeOf({ hits: [{ by: 0, target: 2, crit: true }, { by: 3, target: 0, crit: true }, { by: 3, target: 0, crit: true }] }));
  assert.equal(crits.notes.critMe, 1);
  assert.equal(crits.notes.critFoe, 2);

  const flinches = route.keyEvents(mini, edgeOf({ text: 'Kubfu Zen Headbutt 17-21; Alpha flinches' }));
  assert.equal(flinches.notes.flinch, 1);
  const theirs = route.keyEvents(mini, edgeOf({ text: 'Alpha Fake Out 9-11; Kubfu flinches' }));
  assert.equal(theirs.notes.flinch, 0, 'a flinch of theirs costs us nothing');

  const berries = route.keyEvents(mini, edgeOf({ text: 'Kubfu Mega Punch 17-21; Alpha Oran Berry +10; Kubfu Iapapa Berry +30' }));
  assert.deepEqual(berries.notes.berries, [['Oran Berry', 1], ['their Iapapa Berry', 1]]);

  const eject = route.keyEvents(mini, edgeOf({ text: 'Alpha Quick Attack 6-8 [Lopunny Eject Button]; Kubfu comes in', sends: [{ mon: 2, name: 'Kubfu', p: 1 }] }));
  assert.deepEqual(eject.after, ['Eject Button', 'Kubfu in']);
});

test('key events: faints from deaths, from a knock-out, from the text; send-ins once', () => {
  const ours = route.keyEvents(mini, edgeOf({ deaths: [{ mon: 0, name: 'Alpha' }], text: 'Kubfu Mega Punch 28-31 crit; Alpha faints' }));
  assert.deepEqual(ours.after, ['Alpha faints']);
  const theirs = route.keyEvents(mini, edgeOf({ hits: [{ by: 0, target: 2, ko: true }], text: 'Alpha Gust 32-38; Kubfu faints; Lopunny comes in', sends: [{ mon: 3, name: 'Lopunny', p: 1 }] }));
  assert.deepEqual(theirs.after, ['Kubfu faints', 'Lopunny in']);
  const recoil = route.keyEvents(mini, edgeOf({ text: 'Alpha Gust 5; Lopunny -7 (Iron Barbs); Lopunny faints' }));
  assert.deepEqual(recoil.after, ['Lopunny faints']);
  const ourSwitch = route.keyEvents(mini, edgeOf({ text: 'Beta comes in; Kubfu Mega Punch 5-7' }));
  assert.deepEqual(ourSwitch.after, [], 'our own switch-in is the action of the step, not an event');
});

test('runs: repeats fold into one, unless something ended the step in between', () => {
  const step = (line, action, after = [], notes = {}) => ({
    decider: { line, helper: null, via: null, action, forced: false },
    notes: { flinch: 0, critMe: 0, critFoe: 0, berries: [], ...notes },
    after
  });
  let current = [];
  for (const next of [step(13, 'Gust'), step(13, 'Gust', [], { flinch: 1 }), step(13, 'Gust', ['Kubfu faints', 'Lopunny in'])]) current = route.extendRoute(current, next);
  assert.equal(current.length, 1);
  assert.equal(current[0].count, 3);
  assert.equal(current[0].notes.flinch, 1);
  assert.deepEqual(current[0].after, ['Kubfu faints', 'Lopunny in']);
  // the step that ended with a faint closes the run: the same line deciding again is a new run
  const again = route.extendRoute(current, step(13, 'Gust'));
  assert.equal(again.length, 2);
  // another action or another line is a new run too
  assert.equal(route.extendRoute(route.extendRoute([], step(13, 'Gust')), step(13, 'Spark')).length, 2);
  assert.equal(route.extendRoute(route.extendRoute([], step(13, 'Gust')), step(14, 'Gust')).length, 2);
});

/* ---------- a tree made to push the limits ---------- */

const node = (id, fields) => ({ id, key: id, step: 1, turn: 1, p: 1, case: 1, action: 'Gust', forced: false, goal: null, helper: null, via: null, out: [], in: [], ...fields });

test('a node with more routes than it keeps carries the rest as "other", and the shares still add up', () => {
  const count = route.MAX_ROUTES_PER_NODE + 20;
  const edges = [];
  for (let position = 0; position < count; position++) {
    edges.push({ id: `a${position}`, from: 'n1', to: 'n2', end: 'turn', p: 1 / count, text: `Alpha Fig${position} Berry +5`, hits: [] });
  }
  edges.push({ id: 'b', from: 'n2', to: 'n3', end: 'turn', p: 1, text: 'Alpha Gust 5', hits: [] });
  const crowded = {
    names: ['Alpha', 'Kubfu'],
    ours: 1,
    nodes: [node('n1', { out: edges.slice(0, count).map(edge => edge.id) }), node('n2', { step: 2, case: 2, out: ['b'] }), node('n3', { step: 3, case: null, action: null, goal: 'g1' })],
    edges,
    cases: [{ line: 1 }, { line: 2 }],
    goals: [{ id: 'g1', p: 1, nodes: ['n3'], me: { name: 'Alpha' }, foe: { name: 'Kubfu' } }]
  };
  const crowdedIndex = indexTree(crowded);
  const entries = route.computeRouteMaps(crowdedIndex).get('n3');
  assert.equal(entries.length, route.MAX_ROUTES_PER_NODE);
  assert.ok(Math.abs(entries.reduce((sum, entry) => sum + entry.mass, 0) - 1) < 1e-9, 'no mass lost by pruning');
  const other = entries.find(entry => entry.route === null);
  assert.ok(other && other.mass > 0.3, 'the routes that were not kept are one "other" entry');
  const described = route.describeGoalRoutes(crowdedIndex, crowded.goals[0], sameLines);
  assert.equal(described.length, 3);
  assert.ok(described.every(entry => Math.abs(entry.share - 1 / count) < 1e-9));
  assert.match(described[0].summary, /^line 1 Gust, Fig\d+ Berry -> line 2 Gust$/);
});

test('a goal at the very start has no route; cut branches and unreachable nodes add nothing', () => {
  const start = { names: ['Alpha', 'Kubfu'], ours: 1, nodes: [node('n1', { case: null, action: null, goal: 'g1' })], edges: [], cases: [], goals: [{ id: 'g1', p: 1, nodes: ['n1'], me: { name: 'Alpha' }, foe: { name: 'Kubfu' } }] };
  assert.deepEqual(route.describeGoalRoutes(indexTree(start), start.goals[0], sameLines), []);

  const cut = {
    names: ['Alpha', 'Kubfu'],
    ours: 1,
    nodes: [node('n1', { p: 1, out: ['a', 'c'] }), node('n2', { step: 2, p: 0.9, case: null, action: null, goal: 'g1' }), node('n9', { step: 2, p: 0.05, case: 2, out: [] })],
    edges: [
      { id: 'a', from: 'n1', to: 'n2', end: 'turn', p: 0.9, text: 'Alpha Gust 5', hits: [] },
      { id: 'c', from: 'n1', to: null, end: 'cut', p: 0.1, text: 'too rare', hits: [] }
    ],
    cases: [{ line: 1 }],
    goals: [{ id: 'g1', p: 0.9, nodes: ['n2'], me: { name: 'Alpha' }, foe: { name: 'Kubfu' } }]
  };
  const entries = route.computeRouteMaps(indexTree(cut)).get('n2');
  assert.equal(entries.length, 1);
  assert.ok(Math.abs(entries[0].mass - 0.9) < 1e-9);
  assert.equal(route.describeGoalRoutes(indexTree(cut), cut.goals[0], sameLines)[0].shareText, '100%');
});

// "How you get here" shows the way of an edge the next turn needs (2026-12-20, ashley.line): Bullet Punch 67-79 and its crit 100-118 share an
// edge into Arcanine's 97-148 box, and the death next turn (a 112 crit) only happens from 97-118, so the turn before shows the crit
test('a route step shows the way that leads into the next step (the crit the death needs)', () => {
  const plain = { p: 0.476, events: ['Scizor Bullet Punch'], text: 'Arcanine-Hisui comes in; Scizor Bullet Punch 67-79', from: [[3, 17, 121]], hp: [[5, 136, 148], [8, 194, 194]] };
  const crit = { p: 0.032, events: ['Scizor Bullet Punch', 'Bullet Punch crit'], text: 'Arcanine-Hisui comes in; Scizor Bullet Punch 100-118 crit', from: [[3, 17, 121]], hp: [[5, 97, 115], [8, 194, 194]] };
  const hit = { id: 'e14', p: 0.508, text: plain.text, events: plain.events, paths: [plain, crit] };
  const death = { id: 'e19', p: 0.0012, text: 'Scizor Bullet Punch 112 crit; Arcanine-Hisui faints', paths: [{ p: 0.0012, events: [], text: 'Scizor Bullet Punch 112 crit; Arcanine-Hisui faints', from: [[5, 97, 118], [8, 194, 194]], hp: [] }] };
  const [first, second] = route.waysOf([{ edge: hit }, { edge: death }]);
  assert.equal(first.text, crit.text);
  assert.equal(first.p, crit.p);
  assert.equal(second, death);
  // with no turn after it, or one that starts anywhere, the edge keeps its usual (likeliest) text
  assert.equal(route.waysOf([{ edge: hit }])[0], hit);
  const anywhere = { ...death, paths: [{ ...death.paths[0], from: [[5, 0, 215]] }] };
  assert.equal(route.waysOf([{ edge: hit }, { edge: anywhere }])[0], hit);
  // an older tree without ways: unchanged
  assert.equal(route.waysOf([{ edge: { text: 'x' } }, { edge: death }])[0].text, 'x');
});

test('route: a turn\'s chance is for the fight being told: what follows from the turn before is not counted twice', () => {
  const { indexTree } = require('../../src/core/tree');
  const { describeGoalRoutes } = require('../../src/core/route');
  const us = hp => ({ mon: 0, name: 'Salamence', hp });
  const foe = { mon: 1, name: 'Hariyama', hp: [300, 300] };
  const way = (p, text, from, hp) => ({ p, text, from: [[0, ...from]], hp: [[0, ...hp]] });
  // a crit (5%) leaves 40 HP; only from there does the next enemy differ
  const hit = way(0.95, 'Hariyama Close Combat 10', [100, 100], [90, 90]);
  const crit = way(0.05, 'Hariyama Close Combat 60 crit', [100, 100], [40, 40]);
  const usual = way(0.95, 'Hariyama Close Combat 10', [90, 90], [80, 80]);
  const other = way(0.05, 'Hariyama Close Combat 20', [40, 40], [20, 20]);
  const index = indexTree({
    schema: 'line-tree/1', names: ['Salamence', 'Hariyama'], ours: 1, maxhp: [100, 300], cases: [{ line: 2, text: 'x' }],
    nodes: [
      { id: 'a', step: 1, turn: 1, p: 1, case: 2, action: 'Fly', me: us([100, 100]), foe, out: ['ab'] },
      { id: 'b', step: 2, turn: 2, p: 1, case: 2, action: 'Fly', me: us([40, 90]), foe, out: ['b1', 'b2'] },
      { id: 'c', step: 3, turn: 3, p: 0.05, case: null, action: '', me: us([20, 20]), foe, goal: 'g1', out: [] }
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b', end: 'turn', p: 1, share: 1, text: hit.text, deaths: [], paths: [hit, crit] },
      { id: 'b1', from: 'b', to: null, end: 'win', p: 0.95, share: 0.95, text: usual.text, deaths: [], paths: [usual] },
      { id: 'b2', from: 'b', to: 'c', end: 'turn', p: 0.05, share: 0.05, text: other.text, deaths: [], paths: [other] }
    ],
    goals: [{ id: 'g1', nodes: ['c'], p: 0.05, me: us([20, 20]), foe }]
  });
  const [main] = describeGoalRoutes(index, index.goals.get('g1'), line => line - 1);
  assert.deepEqual(main.turns.slice(0, 2).map(turn => turn.chanceText), ['5%', ''], 'the crit is the unlucky turn; what comes of it is certain');
});
