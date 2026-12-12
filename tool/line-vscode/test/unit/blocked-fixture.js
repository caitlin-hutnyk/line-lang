'use strict';

/*
 * Her blocked case (brawly2.line: `any vs Combusken full -> switch Paras` sits above her Paras / Sealeo cases, so it matches Paras itself
 * ("Paras is already in") and Sealeo after Paras faints ("Paras has fainted") but cannot act).
 *
 *   brawly2_order.line is a copy of the line-tree session's reproduction of that plan (only the comment line and the box: path differ).
 *   brawly2_order_blocked_tree.json is the REAL output of the checker that has the blocked-case fields (line-tree-output, 2026-11-28):
 *     goals[].blocked, nodes[].blocked, cases[].blocked / caughtBy, and two self-switch warnings (line 17, and her real line 52).
 *   brawly2_order_tree.json / brawly2_order_prove.txt are the real output of a checker WITHOUT those fields (goals with a `reason` only),
 *     which stays the test of the fallback.
 */

const fs = require('node:fs');
const path = require('node:path');
const { parseReport, warningsFromTree } = require('../../src/core/report');

const fixtures = path.join(__dirname, '..', 'fixtures');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8');

const planText = read('brawly2_order.line');
const realTree = () => JSON.parse(read('brawly2_order_tree.json'));

const SELF_SWITCH_TEXT = 'line 17: when Paras is in, this switches Paras to itself; give Paras its own Combusken case above this line (line 19 is below it)';
const TIMBURR_SELF_SWITCH_TEXT = 'line 52: this switches Timburr to itself (Timburr is the one in); pick a move or another mon';

/** The real output of the checker that has the blocked-case fields. */
const contractTree = () => JSON.parse(read('brawly2_order_blocked_tree.json'));

/** What the service would hand the view model after a tree run. */
const stateFor = (tree, text = planText) => ({
  status: 'done',
  version: 3,
  mode: 'tree',
  text,
  report: { ...parseReport(''), warnings: warningsFromTree(tree) },
  tree,
  good: { version: 3, text, tree, mode: 'tree', report: parseReport(''), finishedAt: 1, seconds: 1, args: [] }
});

module.exports = { read, planText, realTree, contractTree, stateFor, SELF_SWITCH_TEXT, TIMBURR_SELF_SWITCH_TEXT };
