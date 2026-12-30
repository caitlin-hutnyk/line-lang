'use strict';

/* The deaths of a plan (src/core/deaths.js): what kills each mon, from the report's causes and the branch tree. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, indexTree } = require('../../src/core/tree');
const { describeDeaths, parseCause } = require('../../src/core/deaths');

const lineOf = line => line - 1;
const told = route => route.turns[route.turns.length - 1].events.map(event => event.parts.map(part => part.text).join('')).join(' ');

/** One decision with one outcome in which Togedemaru may die, in the ways given. */
const treeWith = paths => {
  const p = paths.reduce((sum, way) => sum + way.p, 0);
  return indexTree({
    schema: 'line-tree/1', names: ['Togedemaru', 'Rotom-Fan'], ours: 1, maxhp: [100, 100], cases: [{ line: 3, text: 'x' }], goals: [],
    nodes: [{ id: 'n1', key: 'n1', step: 6, turn: 5, p: 1, case: 3, action: 'Zing Zap', me: { mon: 0, name: 'Togedemaru', hp: [60, 60] }, foe: { mon: 1, name: 'Rotom-Fan', hp: [100, 100] }, out: ['e1'] }],
    edges: [{ id: 'e1', from: 'n1', to: null, end: 'loss', p, share: p, text: paths[0].text, deaths: [{ mon: 0, name: 'Togedemaru', by: 'Rotom Hex', crit: false, sack: false }], paths }]
  });
};
const PATHS = [
  { p: 0.4, text: 'Rotom-Fan Hex 60-70; Togedemaru faints' },
  { p: 0.2, text: 'Rotom-Fan Discharge 60-65; Togedemaru faints' },
  { p: 0.1, text: 'Rotom-Fan Hex 90-99 crit; Togedemaru faints' },
  { p: 0.05, text: 'Rotom-Fan Air Slash 20; Togedemaru -40 (brn); Togedemaru faints' },
  { p: 0.25, text: 'Rotom-Fan Air Slash 20; Togedemaru -10 (brn)' }
];
const DEATHS = [{ mon: 'Togedemaru', share: '75.0%', value: 0.75, planned: false }];

test('a cause of the report: the mon, what killed it, a crit, the turn', () => {
  assert.deepEqual(parseCause('Slowbro: Celesteela Earthquake (crit), turn 14'), { mon: 'Slowbro', by: 'Celesteela Earthquake', crit: true, turn: 14 });
  assert.deepEqual(parseCause('Togedemaru: Poliwhirl Superpower, step 7 (Togedemaru in)'), { mon: 'Togedemaru', by: 'Poliwhirl Superpower', crit: false, turn: 7 });
  assert.equal(parseCause('something new').mon, 'something new');
});

test('one outcome with several ways to die is a row for each, and each row ends in its own killing move', () => {
  const [death] = describeDeaths({ deaths: DEATHS, index: treeWith(PATHS), lineOf });
  assert.deepEqual(death.ways.map(way => [way.title, way.share, way.turns]), [['Rotom-Fan Hex', '40.0%', 'turn 5'], ['Rotom-Fan Discharge', '20.0%', 'turn 5'], ['Rotom-Fan Hex crit', '10.0%', 'turn 5']]);
  assert.equal(death.more, 1, 'the burn');
  assert.match(told(death.ways[1].routes[0]), /Discharge.*Togedemaru faints\./);
});

test('the fights the mon lives through are not counted, and what it loses its last HP to is named', () => {
  const [death] = describeDeaths({ deaths: DEATHS, index: treeWith(PATHS.slice(3)), lineOf });
  assert.deepEqual(death.ways.map(way => [way.title, way.share]), [['burn', '5.0%']]);
});

test('the report and the tree name the same death: one row, with the tree\'s way there; the turns of a cause are one row', () => {
  const causes = [
    { text: 'Togedemaru: Rotom Hex, turn 6', share: '30%', value: 0.3, line: 2, routes: [] },
    { text: 'Togedemaru: Rotom Hex, turn 7', share: '15%', value: 0.15, line: 2, routes: [] }
  ];
  const [death] = describeDeaths({ deaths: DEATHS, causes, index: treeWith(PATHS), lineOf });
  assert.deepEqual(death.ways.map(way => [way.title, way.share]).slice(0, 2), [['Rotom-Fan Hex', '45.0%'], ['Rotom-Fan Discharge', '20.0%']]);
  assert.equal(death.ways[0].routes.length, 1);
  // before there is a tree: the report alone, with its line
  const [alone] = describeDeaths({ deaths: DEATHS, causes });
  assert.deepEqual(alone.ways, [{ title: 'Rotom Hex', share: '45.0%', turns: 'turns 6-7', line: 2, sampled: false, routes: [] }]);
  // a tree of an older text adds no deaths of its own
  assert.equal(describeDeaths({ deaths: DEATHS, causes, index: treeWith(PATHS), sameText: false, lineOf })[0].ways.length, 1);
});

test('real output: every drawer ends in the faint and the move of its row, and the ways are no more than the deaths', () => {
  for (const name of ['brawly_route_tree.json', 'a4_roxanne_tree.json', 'brawly_pair_tree.json']) {
    const { tree } = parseTreeOutput(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8'));
    const deaths = Object.entries(tree.summary.deaths).map(([mon, value]) => ({ mon, value, share: '', planned: false }));
    const described = describeDeaths({ deaths, index: indexTree(tree), lineOf });
    let drawers = 0;
    for (const death of described) {
      for (const way of death.ways) {
        for (const route of way.routes) {
          drawers++;
          assert.ok(told(route).includes(`${death.mon} faints`), `${name} ${death.mon} ${way.title}: ${told(route)}`);
        }
      }
    }
    assert.ok(drawers > 0, name);
  }
});

test('a drawer counts its own turns: a step that merges fights of several turns carries the commonest one\'s number', () => {
  const mon = { mon: 0, name: 'Togedemaru', hp: [60, 60] };
  const foe = { mon: 1, name: 'Rotom-Fan', hp: [100, 100] };
  const node = (id, step, turn, forced, out) => ({ id, key: id, step, turn, p: 1, case: 3, action: forced ? 'send Togedemaru' : 'Zing Zap', forced, me: mon, foe, out: [out] });
  const go = (id, from, to) => ({ id, from, to, end: 'turn', p: 1, share: 1, text: 'Rotom-Fan Hex 1', deaths: [] });
  const index = indexTree({
    schema: 'line-tree/1', names: ['Togedemaru', 'Rotom-Fan'], ours: 1, maxhp: [100, 100], cases: [{ line: 3, text: 'x' }], goals: [],
    nodes: [node('a', 1, 1, false, 'ab'), node('b', 2, 4, false, 'bc'), node('c', 3, 4, true, 'cd'), node('d', 4, 3, false, 'end')],
    edges: [go('ab', 'a', 'b'), go('bc', 'b', 'c'), go('cd', 'c', 'd'), { id: 'end', from: 'd', to: null, end: 'loss', p: 1, share: 1, text: PATHS[0].text, deaths: [{ mon: 0, name: 'Togedemaru', by: 'Rotom Hex' }], paths: [{ ...PATHS[0], p: 1 }] }]
  });
  const [way] = describeDeaths({ deaths: DEATHS, index, lineOf })[0].ways;
  assert.deepEqual(way.routes[0].turns.map(turn => turn.turn), [1, 2, 2, 3]);
  assert.equal(way.turns, 'turn 3');
});
