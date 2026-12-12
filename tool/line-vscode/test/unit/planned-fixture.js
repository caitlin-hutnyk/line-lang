'use strict';

/*
 * A plan that steers on purpose: `Togedemaru vs Combusken if not first turn -> steer` (line 24). All of the steer in this run is planned.
 *
 *   brawly2_moved.line / brawly2_moved_tree.json  the REAL output of the line-tree checker (blocked-spot version, 2026-11-28) on the
 *     reproduction plan after its two cases were moved above the blocker, with the branch tree itself (nodes, edges, traces: 1.4 MB) cut
 *     away: the summary, the goals (two, both "steer by line 24"), the cases and the warnings are as the checker printed them.
 *   plannedContractTree() lays the fields the checker is adding (summary.planned / plannedBy / unplanned, goals[].planned) over it by hand,
 *     with the numbers the checker's own summary gives (all of summary.steer is planned), until the checker has them: swap in real output then.
 */

const fs = require('node:fs');
const path = require('node:path');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');

const planText = read('brawly2_moved.line');
/** What the checker printed, without the fields of the planned / unplanned split (an older checker). */
const movedTree = () => JSON.parse(read('brawly2_moved_tree.json'));

/** The same with the fields of the contract. */
const plannedContractTree = () => {
  const tree = movedTree();
  tree.summary.planned = tree.summary.steer;
  tree.summary.plannedBy = [{ line: 24, p: tree.summary.steer }];
  tree.summary.unplanned = 0;
  for (const goal of tree.goals) goal.planned = { line: 24 };
  return tree;
};

module.exports = { read, planText, movedTree, plannedContractTree };

/**
 * The REAL output of the line-tree checker that has the planned / unplanned split (2026-11-28) on the same plan, branch tree cut away:
 * 10 goals, two of them planned (`steer by line 24`, goals[].planned = {line: 24}), the others cases that cannot act ("Togedemaru cannot use
 * Fake Out here"); summary.planned / plannedBy / unplanned; an else-steer warning on the old last line.
 */
const realSplitTree = () => JSON.parse(read('brawly2_moved_new_tree.json'));

module.exports.realSplitTree = realSplitTree;
