'use strict';

/*
 * Reader for the checker's branch tree: `tool/checker/prove x.line --tree --json`, schema `line-tree/1`
 * (docs/design/line_tree_schema.md on branch line-tree-output). Fields are only ever added inside a major
 * version, so unknown fields are ignored and anything optional is read defensively.
 *
 * Pure functions, no editor dependency. The infoview shows plain objects built here:
 *   describeGoal / describeCase        one row of the goals list / cases table
 *   nextSummary(index, caseLine)       "what comes next" after a case: where its branches lead, as shares
 *   describeStep(index, node, edge)    one turn of a way through the tree ("how you get here", a death)
 */

const { toId } = require('./lines');
const route = require('./route');
const { readBlocked, blockedLabel } = require('./blocked');
const { readPlanned } = require('./planned');
const { describeTurn } = require('./turn');

const SUPPORTED_SCHEMA = /^line-tree\/1(?:\.|$)/;

/**
 * What the describe functions need to know about the editor: how a line number of the checked snapshot maps to a 0-based line of the
 * document as it is now (-1 = gone). Without a mapping the document is taken not to have changed.
 */
const asContext = value => ({ lineOf: (value && value.lineOf) || (line => line - 1) });

const currentLine = (context, snapshotLine) => {
  if (!snapshotLine) return null;
  const line = context.lineOf(snapshotLine);
  return line >= 0 ? line : null;
};

/** Same rounding the checker's report uses, so numbers read the same in both modes. */
const formatPercent = fraction => {
  const value = 100 * fraction;
  if (value === 0) return '0%';
  if (value >= 99.95 && value < 100) return `${value.toFixed(3)}%`;
  if (value >= 1) return `${value.toFixed(1)}%`;
  if (value >= 0.00095) return `${+value.toPrecision(2)}%`;
  return '<0.001%';
};

/**
 * Stdout of `prove --tree --json` -> {ok, tree} | {ok: false, reason} | {ok: true, planErrors}.
 * The JSON is the last line of stdout; earlier lines can be notes such as "(waiting: ...)".
 * @param {string} stdout
 */
const parseTreeOutput = stdout => {
  const lines = String(stdout).split('\n').map(line => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].startsWith('{')) continue;
    let json;
    try {
      json = JSON.parse(lines[index]);
    } catch (error) {
      return { ok: false, reason: 'the last line is not valid JSON' };
    }
    if (typeof json.schema !== 'string') return { ok: false, reason: 'the JSON has no schema field (an older checker)' };
    if (!SUPPORTED_SCHEMA.test(json.schema)) return { ok: false, reason: `schema ${json.schema} is newer than this extension understands` };
    if (json.error) return { ok: true, planErrors: Array.isArray(json.errors) ? json.errors.map(String) : [String(json.error)], tree: null };
    const problem = shapeProblem(json);
    if (problem) return { ok: false, reason: `unexpected tree shape: ${problem}` };
    return { ok: true, planErrors: [], tree: json };
  }
  return { ok: false, reason: 'no JSON in the output' };
};

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The fields the readers below depend on. Optional fields are read defensively where they are used; this only checks
 * the skeleton, so that an output we cannot read makes the extension use the text report instead of failing later.
 * @returns {string|null} what is wrong, or null
 */
const shapeProblem = json => {
  if (!Array.isArray(json.nodes) || json.nodes.length === 0) return 'no nodes';
  if (!Array.isArray(json.cases)) return 'no cases';
  if (json.edges !== undefined && !Array.isArray(json.edges)) return 'edges is not a list';
  if (json.goals !== undefined && !Array.isArray(json.goals)) return 'goals is not a list';
  for (const node of json.nodes) {
    if (!isObject(node) || typeof node.id !== 'string') return 'a node without an id';
    if (node.out !== undefined && !Array.isArray(node.out)) return `node ${node.id}: out is not a list`;
  }
  for (const edge of json.edges || []) if (!isObject(edge) || typeof edge.id !== 'string') return 'an edge without an id';
  for (const entry of json.cases) if (!isObject(entry) || typeof entry.line !== 'number') return 'a case without a line';
  for (const goal of json.goals || []) if (!isObject(goal) || !isObject(goal.me) || !isObject(goal.foe)) return 'a goal without me and foe';
  return null;
};

const INDEXES = new WeakMap();

/** Lookup tables over one tree (cached per tree object). */
const indexTree = tree => {
  let index = INDEXES.get(tree);
  if (index) return index;
  index = {
    tree,
    nodes: new Map(tree.nodes.map(node => [node.id, node])),
    edges: new Map((tree.edges || []).map(edge => [edge.id, edge])),
    goals: new Map((tree.goals || []).map(goal => [goal.id, goal])),
    casesByLine: new Map(tree.cases.map(entry => [entry.line, entry])),
    root: tree.nodes[0] || null
  };
  // how the routes (route.js) say a turn: they cannot require this file
  index.describeStep = (node, edge, lineOf) => describeStep(index, node, edge, lineOf);
  INDEXES.set(tree, index);
  return index;
};

const hpText = (range, max) => {
  if (!range) return '';
  const [low, high] = range;
  if (high <= 0) return 'fainted';
  if (low === high) return low === max ? 'full' : String(low);
  return `${low}-${high}`;
};

const maxHpOf = (tree, mon) => (tree.maxhp && tree.maxhp[mon]) || 0;

const boostText = boosts =>
  Object.entries(boosts || {})
    .filter(([, stage]) => stage)
    .map(([stat, stage]) => `${stat} ${stage > 0 ? '+' : ''}${stage}`)
    .join(', ');

/** "Masquerain 45-49" / "Kubfu full" for one side of a node. */
const sideText = (tree, side) => {
  if (!side) return '';
  const extras = [side.status, boostText(side.boosts)].filter(Boolean).join(', ');
  return `${side.name} ${hpText(side.hp, side.max || maxHpOf(tree, side.mon))}${extras ? ` (${extras})` : ''}`;
};

const actionOf = node => (node.action ? node.action : node.goal ? 'steer' : '');

/**
 * A blocked spot (blocked.readBlocked) with its lines as the document has them now: line / fits.line are 0-based document lines
 * (null: gone, or the checker did not say), snapshotLine / fits.snapshotLine the lines the checker named.
 */
const mapBlocked = (blocked, contextLike) => {
  if (!blocked) return null;
  const context = asContext(contextLike);
  return {
    line: currentLine(context, blocked.line),
    snapshotLine: blocked.line,
    why: blocked.why,
    fits: blocked.fits ? { line: currentLine(context, blocked.fits), snapshotLine: blocked.fits } : null,
    fromChecker: blocked.fromChecker
  };
};

/**
 * One turn of a path through the tree, for "how you get here": the two mons on the field with their HP and states, the line of the plan that
 * acted, and everything that happened in the order it happened, in words (turn.js: "Hitmonlee: Double Kick, 48-60 x2", "Bisharp faints.
 * Roxanne sends Solrock."), with what the AI could have picked and how likely this outcome is.
 * @param {object} node  the decision point the turn starts at
 * @param {object} edge  the outcome the path takes from it
 * @param {(snapshotLine: number) => number} lineOf  line of the checked text -> 0-based line of the document now (-1: gone)
 */
const describeStep = (index, node, edge, lineOf) => {
  const context = asContext({ lineOf });
  return {
    turn: node.turn,
    step: node.step,
    ...describeTurn(index.tree, node, edge),
    caseLine: node.case || null,
    line: currentLine(context, node.case),
    helper: node.helper || null,
    via: node.via ? { line: currentLine(context, node.via), snapshotLine: node.via } : null,
    action: actionOf(node),
    forced: Boolean(node.forced)
  };
};

/** nodes[].decided on a goal names the line of a `-> steer` case (and nothing else). */
const plannedFromDecided = decided => (isObject(decided) && decided.kind === 'goal' && decided.line ? { line: decided.line, fromChecker: false } : null);

const goalSituation = (index, goal) => {
  const { tree } = index;
  const mine = sideText(tree, { ...goal.me, boosts: null, status: goal.me.status });
  const theirs = sideText(tree, { ...goal.foe, boosts: null, status: goal.foe.status });
  return `${mine} vs ${theirs}`;
};

/**
 * The bench mons of ours that are not at full HP: the only ones worth a line on a goal ("bench: Masquerain 14-43").
 * @param {{name: string, hp: string}[]} party  our mons with HP text ("full", "fainted", "40", "20-45")
 * @param {string} activeName  the mon in the situation, which is not on the bench
 */
const benchOf = (party, activeName) => (party || []).filter(entry => entry.hp && entry.hp !== 'full' && toId(entry.name) !== toId(activeName));

/** One goal (a situation no case covers) for the goals list. */
const describeGoal = (index, goal, position) => {
  const { tree } = index;
  const steps = goal.steps || [];
  const first = steps.length ? steps[0] : null;
  const last = steps.length ? steps[steps.length - 1] : null;
  return {
    index: position,
    id: goal.id,
    p: goal.p,
    share: formatPercent(goal.p),
    shareValue: goal.p,
    overBar: Boolean(goal.error),
    situation: goalSituation(index, goal),
    meName: goal.me.name,
    foeName: goal.foe.name,
    // with the turns left ("trick room 2 turns left"); a tree of an older checker has only the conditions
    tags: goal.tags || goal.conds || [],
    afterDeath: Boolean(goal.afterDeath),
    forced: Boolean(goal.forced),
    // our mon has fainted (hp 0): the spot is a send-in
    meFainted: Boolean(goal.me && Array.isArray(goal.me.hp) && goal.me.hp[1] === 0),
    reason: goal.reason || null,
    blocked: readBlocked(goal),
    planned: readPlanned(goal),
    parentCase: goal.parentCase || null,
    turn: first === null ? '' : first === last ? `step ${first}` : `steps ${first}-${last}`,
    party: (goal.mons || []).map(mon => ({ name: mon.name, hp: hpText(mon.hp, maxHpOf(tree, mon.mon)) })),
    bench: benchOf(
      (goal.mons || []).filter(mon => mon.mon < (tree.ours || 0)).map(mon => ({ name: mon.name, hp: hpText(mon.hp, maxHpOf(tree, mon.mon)) })),
      goal.me.name
    ),
    ai: goal.ai === null || goal.ai === undefined ? null : goal.ai.map(pick => ({ move: pick.move, percent: Math.round(100 * pick.p) })),
    // the AI's odds by our HP at the spot, when they change over its range (the checker's bands: [{hp: [lo, hi], ai}])
    aiByHp: Array.isArray(goal.aiByHp) && goal.aiByHp.length > 1
      ? goal.aiByHp.map(band => ({
          hp: band.hp[0] === band.hp[1] ? `${band.hp[0]}` : `${band.hp[0]}-${band.hp[1]}`,
          picks: band.ai.filter(pick => Math.round(100 * pick.p) > 0).map(pick => ({ move: pick.move, percent: Math.round(100 * pick.p) }))
        }))
      : null,
    stub: goal.stub || ''
  };
};

/** Where the branches of a case lead, as shares of all the places the case acts. Answers "what comes next". */
const nextSummary = (index, caseLine, contextLike = null) => {
  const context = asContext(contextLike);
  const entry = index.casesByLine.get(caseLine);
  if (!entry) return [];
  const buckets = new Map();
  let total = 0;
  const add = (key, fields, p) => {
    total += p;
    const existing = buckets.get(key);
    if (existing) existing.p += p;
    else buckets.set(key, { ...fields, p });
  };
  for (const id of entry.nodes || []) {
    const node = index.nodes.get(id);
    if (!node) continue;
    for (const edgeId of node.out || []) {
      const edge = index.edges.get(edgeId);
      if (!edge) continue;
      const target = edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) : null;
      if (!target) add(`end:${edge.end}`, { kind: edge.end, line: null, label: endLabel(edge.end) }, edge.p);
      else if (target.case) add(`case:${target.case}`, { kind: 'case', line: currentLine(context, target.case), snapshotLine: target.case, label: nextCaseLabel(index, target) }, edge.p);
      else {
        const goal = target.goal ? index.goals.get(target.goal) : null;
        const blocked = readBlocked(target, goal ? goal.reason : '');
        const planned = readPlanned(goal || {}, goal ? goal.reason : '') || plannedFromDecided(target.decided);
        if (blocked) add(`blocked:${blocked.why}`, { kind: 'blocked', line: null, goal: target.goal, why: blocked.why, label: blockedLabel(blocked.why) }, edge.p);
        else if (planned) add('planned', { kind: 'planned', line: null, goal: target.goal, label: 'planned steer' }, edge.p);
        else add('unplanned', { kind: 'goal', line: null, goal: target.goal, label: 'unplanned steer' }, edge.p);
      }
    }
  }
  return [...buckets.values()]
    .sort((left, right) => right.p - left.p)
    .map(bucket => ({ ...bucket, share: total ? bucket.p / total : 0, shareText: formatPercent(total ? bucket.p / total : 0) }));
};

const endLabel = end => {
  if (end === 'win') return 'win';
  if (end === 'loss') return 'loss';
  if (end === 'cut') return 'too rare to follow';
  if (end === 'open') return 'still going';
  return end;
};

const nextCaseLabel = (index, node) => `${node.action || ''}`.trim() || `line ${node.case}`;

const describeCase = (entry, position, caseNext) => ({
  index: position,
  line: entry.line,
  text: entry.text,
  then: entry.then || null,
  keyword: entry.kw || null,
  helper: entry.helper || null,
  uses: entry.uses || 0,
  death: entry.death || 0,
  nodeCount: (entry.nodes || []).length,
  next: caseNext
});

module.exports = {
  asContext,
  currentLine,
  SUPPORTED_SCHEMA,
  formatPercent,
  parseTreeOutput,
  indexTree,
  hpText,
  describeStep,
  mapBlocked,
  benchOf,
  describeGoal,
  describeCase,
  nextSummary,
  goalSituation
};
