'use strict';

/* The flowchart: the branch tree merged into one box per plan line and matchup (src/core/flow.js), on real trees and a small made-up one. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, indexTree } = require('../../src/core/tree');
const { describeFlow, likeliestPath, shortPercent, MAX_BRANCHES } = require('../../src/core/flow');

const fixture = name => indexTree(parseTreeOutput(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8')).tree);
const lastOf = flow => flow.levels[flow.levels.length - 1];

/** A small tree: nodes {id, step, p, case, me, foe, action, goal}, edges [from, to|end, p, extra]. */
const small = (nodes, edges) => {
  const side = (mon, name, hp = [50, 50]) => ({ mon, name, hp, max: 50, status: '', boosts: {} });
  const list = nodes.map(node => ({ key: `k${node.id}`, turn: node.step, action: '', goal: null, forced: false, out: [], ai: [], mons: [], ...node, me: side(node.me === 'B' ? 1 : 0, node.me || 'A', node.hp), foe: side(node.foe === 'Y' ? 7 : 6, node.foe || 'X') }));
  const made = edges.map(([from, to, p, extra = {}], position) => {
    const ends = ['win', 'loss', 'cut', 'open'].includes(to);
    const edge = { id: `e${position}`, from, to: ends ? null : to, end: ends ? to : 'turn', p, hits: [], events: [], deaths: [], ...extra };
    list.find(node => node.id === from).out.push(edge.id);
    return edge;
  });
  const cases = [...new Set(list.map(node => node.case).filter(Boolean))].map(line => ({ line, text: `case ${line} -> x` }));
  return indexTree({ schema: 'line-tree/1', names: ['A', 'B', '', '', '', '', 'X', 'Y'], ours: 6, maxhp: [50, 50, 0, 0, 0, 0, 50, 50], cases, nodes: list, edges: made, goals: [] });
};

test('flow: turns that repeat the same case are one box, and its branches count every way out', () => {
  const index = small(
    [{ id: 'a', step: 1, p: 1, case: 5, action: 'Hit' }, { id: 'b', step: 2, p: 0.5, case: 5, action: 'Hit', hp: [20, 30] }, { id: 'c', step: 2, p: 0.2, case: 6, foe: 'Y', action: 'Kick' }, { id: 'd', step: 3, p: 0.3, case: 6, foe: 'Y', action: 'Kick' }],
    [['a', 'b', 0.5], ['a', 'c', 0.2], ['a', 'win', 0.3], ['b', 'd', 0.3], ['b', 'loss', 0.2], ['c', 'win', 0.2], ['d', 'win', 0.3]]
  );
  const flow = describeFlow(index);
  assert.equal(flow.levels.length, 1);
  assert.equal(flow.levels[0].turns, '1-2');
  // c and d are the same box: 0.2 + 0.3
  assert.deepEqual(flow.levels[0].branches.map(branch => [branch.kind, branch.pText]), [['case', '50%'], ['win', '30%'], ['loss', '20%']]);
  const next = describeFlow(index, [flow.levels[0].branches[0].key]);
  assert.equal(next.levels.length, 2);
  assert.equal(next.levels[0].others, 2);
  assert.equal(lastOf(next).pText, '50%');
  assert.deepEqual(lastOf(next).branches.map(branch => [branch.kind, branch.pText]), [['win', '100%']]);
});

test('flow: percentages are of the fights on the path, not of all fights in a box several ways lead to', () => {
  // d is reached from b and from c; on the path through b only b's share of it counts
  const index = small(
    [{ id: 'a', step: 1, p: 1, case: 5, action: 'Hit' }, { id: 'b', step: 2, p: 0.6, case: 6, action: 'Kick' }, { id: 'c', step: 2, p: 0.4, case: 7, action: 'Bite' }, { id: 'd', step: 3, p: 0.5, case: 8, me: 'B', action: 'Rest' }],
    [['a', 'b', 0.6], ['a', 'c', 0.4], ['b', 'd', 0.1], ['b', 'win', 0.5], ['c', 'd', 0.4], ['d', 'win', 0.25], ['d', 'loss', 0.25]]
  );
  const b = lastOf(describeFlow(index)).branches[0];
  const d = lastOf(describeFlow(index, [b.key])).branches[1];
  assert.equal(d.pText, '17%');
  assert.equal(lastOf(describeFlow(index, [b.key, d.key])).pText, '10%');
});

test('flow: a stall of two cases is one box', () => {
  const nodes = [];
  const edges = [];
  for (let step = 1; step <= 12; step++) {
    nodes.push({ id: `n${step}`, step, p: 1, case: step % 2 ? 5 : 6, me: step % 2 ? 'A' : 'B', action: step % 2 ? 'switch B' : 'switch A' });
    edges.push([`n${step}`, step === 12 ? 'win' : `n${step + 1}`, 1]);
  }
  const flow = describeFlow(small(nodes, edges));
  assert.equal(flow.levels[0].loop, true);
  assert.equal(flow.levels[0].rounds, 6);
  assert.equal(flow.levels[0].turns, '1-12');
  assert.deepEqual(flow.levels[0].branches.map(branch => branch.kind), ['win']);
});

test('flow: fights the tree has no outcome for are a branch, not spread over the others', () => {
  const index = small([{ id: 'a', step: 1, p: 1, case: 5, action: 'Hit' }], [['a', 'win', 0.25]]);
  assert.deepEqual(lastOf(describeFlow(index)).branches.map(branch => [branch.kind, branch.pText]), [['win', '25%'], ['cut', '75%']]);
});

test('flow: every box of the real trees adds up to 100%, shows at most three branches, and every branch opens', () => {
  for (const name of ['a4_roxanne_tree.json', 'brawly_v2_rich_tree.json', 'brawly_route_tree.json', 'angelina_psn_tree.json']) {
    const index = fixture(name);
    const waiting = [[]];
    let boxes = 0;
    while (waiting.length) {
      const at = waiting.pop();
      const flow = describeFlow(index, at);
      assert.deepEqual(flow.path, at, name);
      const box = lastOf(flow);
      boxes++;
      assert.ok(box.branches.length <= MAX_BRANCHES);
      if (box.kind === 'case') assert.ok(Math.abs(box.branches.reduce((total, branch) => total + branch.p, 0) - 1) < 1e-9, `${name} ${at.join(' / ')}`);
      for (const branch of box.branches) if (branch.opens) waiting.push([...at, branch.key]);
    }
    assert.ok(boxes > 1, name);
  }
});

test('flow: a path that no longer exists is cut where it stops, and the likeliest path goes to an end', () => {
  const index = fixture('a4_roxanne_tree.json');
  const all = likeliestPath(index);
  assert.ok(all.length > 5);
  assert.deepEqual(describeFlow(index, [...all.slice(0, 2), 'gone', ...all.slice(3)]).path, all.slice(0, 2));
  assert.equal(describeFlow(index, []).goesOn, true);
  assert.equal(describeFlow(index, all).goesOn, false);
  assert.deepEqual(likeliestPath(index, all.slice(0, 3)), all);
});

test('flow: short percentages never round to a certainty that is not one', () => {
  assert.deepEqual([1, 0.9999, 0.996, 0.75, 0.066, 0.0004, 0].map(shortPercent), ['100%', '>99.9%', '99.6%', '75%', '6.6%', '<0.1%', '0%']);
});
