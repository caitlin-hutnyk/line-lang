'use strict';

/*
 * The AI's picks and the Fill options at an open spot where a mon has a status (user, 2026-12-10: "how come the AI next choice appears sometimes
 * but sometimes it doesn't?"). The report says "Torterra 19-38 vs Purugly full  [me psn]", the tree "Torterra 19-38 (psn) vs Purugly full".
 * angelina_psn_*: the checker's real report and `--tree --json --goals 3` of that plan (per-edge paths and per-node mons cut away).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseReport } = require('../../src/core/report');
const { parseTreeOutput } = require('../../src/core/tree');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8');
const text = read('angelina_psn.line');

const modelOf = ({ reportText = read('angelina_psn_prove.txt'), change = () => {}, sameText = true } = {}) => {
  const report = parseReport(reportText);
  const { tree } = parseTreeOutput(read('angelina_psn_tree.json'));
  change(tree);
  const state = {
    status: 'done', version: 2, text, mode: 'text', report, tree: sameText ? tree : null, treeStatus: sameText ? 'done' : 'running', treeNote: '',
    lastTree: { tree, text, version: 1, seconds: 1, finishedAt: 1 },
    good: { version: 2, text, mode: 'text', report, tree: sameText ? tree : null, treeSeconds: 1, finishedAt: 1, seconds: 1, args: [] }
  };
  return buildViewModel({ fileName: 'plan.line', lines: splitLines(text), documentVersion: 2, state });
};

for (const sameText of [true, false]) {
  test(`a spot with a status has the AI's picks and its options (${sameText ? 'tree of this text' : 'tree of the text before'})`, () => {
    const [purugly, sendIn] = modelOf({ sameText }).steer;
    assert.equal(purugly.situation, 'Torterra 19-38 vs Purugly full');
    assert.deepEqual(purugly.ai, [{ move: 'Double-Edge', percent: 100 }]);
    assert.equal(purugly.options.length, 8);
    assert.equal(purugly.routeCoverage, undefined, 'the very goal, not a lookalike');
    assert.equal(sendIn.options.length, 4);
    assert.deepEqual(sendIn.ai, [], 'a send-in: the AI is not choosing');
  });
}

// the same spot as the sampled engine words it: other HP, the mon's name in the tag, no goal id
const sampled = read('angelina_psn_prove.txt').replace('g1  ERROR Torterra 19-38 vs Purugly full  [me psn]', 'ERROR Torterra 21-32 vs Purugly full  [Torterra psn]');

test('a sampled row has the AI\'s picks too, weighted over the goals it covers', () => {
  assert.deepEqual(modelOf({ reportText: sampled }).steer[0].ai, [{ move: 'Double-Edge', percent: 100 }]);
  const two = modelOf({
    reportText: sampled,
    change: tree => {
      const goal = tree.goals[0];
      tree.goals.push({ ...goal, id: 'g3', p: goal.p / 3, ai: [{ move: 'Fake Out', p: 1 }] });
    }
  }).steer[0];
  assert.deepEqual(two.ai, [{ move: 'Double-Edge', percent: 75 }, { move: 'Fake Out', percent: 25 }]);
});

test('a healthy row never takes the picks of the statused spot with the same HP', () => {
  const healthy = read('angelina_psn_prove.txt').replace('g1  ERROR Torterra 19-38 vs Purugly full  [me psn]', 'ERROR Torterra 19-38 vs Purugly full');
  assert.equal(modelOf({ reportText: healthy }).steer[0].options, null);
});
