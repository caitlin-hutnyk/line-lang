'use strict';

/*
 * Reader for the checker's branch tree: `tool/checker/prove x.line --tree --json`, schema `line-tree/1`
 * (docs/design/line_tree_schema.md on branch line-tree-output). Fields are only ever added inside a major
 * version, so unknown fields are ignored and anything optional is read defensively.
 *
 * Pure functions, no editor dependency. The infoview shows plain objects built here:
 *   describeGoal / describeCase        one row of the goals list / cases table
 *   nextSummary(index, caseLine)       "what comes next" after a case: where its branches lead, as shares
 *   branchesForCase(index, line, open) the nodes where a case acts, their outcome branches, expandable
 *   fightTree(index, open)             the same view from the start of the fight
 * A stall (cases that hand over to each other round after round) is one row with its rounds and the outcomes that leave it (loops.js).
 */

const { toId, isPivotMove } = require('./lines');
const route = require('./route');
const { describeTrace } = require('./trace');
const { readBlocked, blockedLabel } = require('./blocked');
const { readPlanned } = require('./planned');
const { describeTurn } = require('./turn');
const { loopFrom, mergeLoops, roundRows, exitGroups, loopLabel } = require('./loops');

const SUPPORTED_SCHEMA = /^line-tree\/1(?:\.|$)/;
const MAX_NODES_PER_CASE = 12;
/** A node that loses at least this much of all fights (0.1%, the coverage bar) gets a warning: its odds cannot be trusted. */
const LOST_WARN = 0.001;
// (only what the user opens is expanded, so this is no more than a stop; 8 kept a long fight from being opened to its end)
const MAX_DEPTH = 60;
/** The rows of a way out of a loop (each a situation of its own) listed when it is opened. */
const MAX_EXIT_ROWS = 12;

/**
 * What the describe functions need to know about the editor: which nodes the user expanded (by node key), and how a
 * line number of the checked snapshot maps to a 0-based line of the document as it is now (-1 = gone).
 * A bare Set of keys works too; the line mapping then assumes the document did not change.
 */
const asContext = value => {
  if (value instanceof Set) return { open: value, lineOf: line => line - 1 };
  return { open: value.open || new Set(), lineOf: value.lineOf || (line => line - 1) };
};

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

/** A planned steer (planned.readPlanned) with the line of its `-> steer` case as the document has it now (null: gone, or not said). */
const mapPlanned = (planned, contextLike) => {
  if (!planned) return null;
  const context = asContext(contextLike);
  return { line: currentLine(context, planned.line), snapshotLine: planned.line, fromChecker: planned.fromChecker };
};

/** A node as the infoview shows it (no edges: those are added by the callers that expand it). */
const describeNode = (index, node, contextLike = new Set()) => {
  const { tree } = index;
  const context = asContext(contextLike);
  const goal = node.goal ? index.goals.get(node.goal) : null;
  return {
    id: node.id,
    key: node.key || node.id,
    step: node.step,
    turn: node.turn,
    p: node.p,
    pText: formatPercent(node.p),
    caseLine: node.case || null,
    line: currentLine(context, node.case),
    action: actionOf(node),
    forced: Boolean(node.forced),
    goal: node.goal || null,
    goalText: goal ? goalSituation(index, goal) : null,
    me: sideText(tree, node.me),
    foe: sideText(tree, node.foe),
    first: node.first ? { who: node.first.who, why: node.first.why || '' } : null,
    ai: (node.ai || []).map(pick => ({ move: pick.move, percent: Math.round(100 * pick.p) })),
    field: node.field || [],
    // last-turn events some case here asks about that held ("flinched", "Lopunny came in"); empty when none held or the plan asks about none
    events: Array.isArray(node.events) ? node.events.map(String) : [],
    // which line decides here (nodes[].decided, same shape as edges[].decidedBy); on a goal it names the line of a deliberate -> steer
    decider: describeDecider(index, node.decided, context, node),
    // a goal where a case matches but cannot act ("Paras is already in"): which line, why, and the later case that fits
    blocked: node.goal ? mapBlocked(readBlocked(node, goal ? goal.reason : ''), context) : null,
    // a goal the plan steers on purpose (`-> steer`): the line of that case; every other goal is an unplanned steer
    planned: node.goal ? mapPlanned(readPlanned(goal || {}, goal ? goal.reason : '') || plannedFromDecided(node.decided), context) : null,
    lost: Number(node.lost) || 0,
    lostText: formatPercent(Math.abs(Number(node.lost) || 0)),
    lostWarn: Math.abs(Number(node.lost) || 0) >= LOST_WARN,
    // a goal opens to show how the fight gets there (its routes), the others to show their outcomes
    expandable: (Array.isArray(node.out) && node.out.length > 0) || Boolean(node.goal),
    routes: node.goal ? route.describeNodeRoutes(index, node, context.lineOf) : [],
    // a loop starts here: its name and its rounds, for the row that is not open
    loops: loopSummary(index, node)
  };
};

/** "Primarina ⇄ Torterra", 10: the loop that starts at a node, or null. */
const loopSummary = (index, node) => {
  const loop = loopFrom(index, node);
  return loop ? { label: loopLabel(index, loop), rounds: loop.rounds } : null;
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

/** "Togedemaru vs Solrock -> U-turn to Linoone-Galar" -> {move: 'U-turn', to: 'Linoone-Galar'}; null for any other case. */
const pivotOf = text => {
  const match = /->\s*(.+?)\s+to\s+(\S.*?)\s*$/i.exec(String(text || '').replace(/#.*$/, ''));
  return match && isPivotMove(match[1]) ? { move: match[1], to: match[2] } : null;
};

/** "Masquerain vs Kubfu if flinched -> Bubble Beam" -> "Masquerain vs Kubfu if flinched": what a case matches, without its action. */
const caseMatch = text => {
  const written = String(text || '');
  const arrow = written.indexOf(' -> ');
  return (arrow >= 0 ? written.slice(0, arrow) : written).trim();
};

/**
 * What decides the next step after an outcome: the plan line that picks the action there, and why that line
 * (edges[].decidedBy, added in v2 of the language; null when the edge ends the fight).
 *   kind  if (an if / then line under a case) | helper (a def's case) | repeat (the same case acts again) | case (another top-level case) | goal
 *   parts the sentence as pieces for the infoview: {text} or {text, line} (a link to the 0-based document line); summary: the same as plain text
 *   line  the 0-based document line that decides now (null: none, or edited away since the run)
 * @returns {object|null}
 */
const describeDecider = (index, decidedBy, contextLike = new Set(), deciding = null) => {
  if (!isObject(decidedBy)) return null;
  const context = asContext(contextLike);
  const kind = String(decidedBy.kind || '');
  const snapshotLine = decidedBy.line || null;
  const entry = snapshotLine ? index.casesByLine.get(snapshotLine) : null;
  const line = currentLine(context, snapshotLine);
  const piece = (snapshotNumber, word = 'line') => {
    const current = currentLine(context, snapshotNumber);
    return current === null ? { text: `${word} ${snapshotNumber}` } : { text: `${word} ${current + 1}`, line: current };
  };
  const match = entry ? caseMatch(entry.text) : '';
  const again = decidedBy.repeat && kind !== 'repeat' ? ' (again)' : '';
  // the send step after a pivot (`-> U-turn to Linoone-Galar`) is decided by the line that used the move: say so, not "if line N"
  const pivot = entry && deciding && /^send\b/i.test(deciding.action || '') ? pivotOf(entry.text) : null;
  let parts;
  if (pivot) {
    parts = [{ text: 'send after ' }, ...(snapshotLine ? [piece(snapshotLine)] : []), { text: `: ${pivot.move} to ${pivot.to}` }];
  } else if (kind === 'repeat') {
    parts = snapshotLine ? [{ text: 'repeats ' }, piece(snapshotLine)] : [{ text: 'repeats the same case' }];
  } else if (kind === 'if') {
    const keyword = (entry && entry.kw) || 'if';
    parts = [{ text: `${keyword} ` }, ...(snapshotLine ? [piece(snapshotLine)] : []), { text: `${again}${match ? `: ${match}` : ''}` }];
  } else if (kind === 'case') {
    parts = [...(snapshotLine ? [piece(snapshotLine)] : [{ text: 'case' }]), { text: `${again}${match ? `: ${match}` : ''}` }];
  } else if (kind === 'helper') {
    const helperName = decidedBy.helper || (entry && entry.helper) || '';
    parts = [{ text: helperName ? `helper ${helperName}, ` : 'helper, ' }, ...(snapshotLine ? [piece(snapshotLine)] : [])];
    if (decidedBy.via) parts.push({ text: ' (called by ' }, piece(decidedBy.via), { text: ')' });
    parts.push({ text: `${again}${match ? `: ${match}` : ''}` });
  } else if (kind === 'goal') {
    // no case decides: the situation is a goal; the line is only given when the plan says -> steer there (a planned steer)
    parts = snapshotLine ? [{ text: 'planned steer, ' }, piece(snapshotLine)] : [];
  } else {
    parts = [{ text: kind }, ...(snapshotLine ? [{ text: ' ' }, piece(snapshotLine)] : [])];
  }
  parts = parts.filter(part => part.text !== '');
  return {
    kind,
    line,
    snapshotLine,
    keyword: kind === 'if' ? (entry && entry.kw) || 'if' : null,
    helper: decidedBy.helper || null,
    calledByLine: decidedBy.via ? currentLine(context, decidedBy.via) : null,
    repeat: Boolean(decidedBy.repeat),
    goal: decidedBy.goal || null,
    deliberate: kind === 'goal' && Boolean(snapshotLine),
    pivot: Boolean(pivot),
    caseText: entry ? entry.text : '',
    parts,
    summary: kind === 'goal' && !snapshotLine ? 'goal' : parts.map(part => part.text).join('')
  };
};

/** nodes[].decided on a goal names the line of a `-> steer` case (and nothing else). */
const plannedFromDecided = decided => (isObject(decided) && decided.kind === 'goal' && decided.line ? { line: decided.line, fromChecker: false } : null);

const monName = (tree, mon) => (tree.names && tree.names[mon]) || `#${mon}`;

const describeHit = (tree, hit) => ({
  by: monName(tree, hit.by),
  target: monName(tree, hit.target),
  move: hit.move,
  low: hit.dmg ? hit.dmg[0] : null,
  high: hit.dmg ? hit.dmg[1] : null,
  crit: Boolean(hit.crit),
  ko: Boolean(hit.ko)
});

/**
 * An edge (outcome group) with where it leads. `open` holds the keys of nodes the user expanded; the target node
 * of an edge is expanded (its own edges listed) when its key is in `open`, down to MAX_DEPTH.
 */
const describeEdge = (index, edge, contextLike, depth) => {
  const { tree } = index;
  const context = asContext(contextLike);
  const target = edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) : null;
  let next = null;
  if (target) {
    next = describeNode(index, target, context);
    next.expanded = context.open.has(next.key) && depth < MAX_DEPTH;
    Object.assign(next, next.expanded ? insideOf(index, target, context, depth + 1) : { edges: [], loop: null });
  }
  return {
    id: edge.id,
    p: edge.p,
    pText: formatPercent(edge.p),
    shareText: formatPercent(edge.share === undefined ? edge.p : edge.share),
    end: edge.end,
    text: edge.text || '',
    first: edge.first || null,
    hits: (edge.hits || []).map(hit => describeHit(tree, hit)),
    // what decided this outcome besides plain hits: the AI's pick, crits, misses, secondary effects, the trainer's send-in
    events: Array.isArray(edge.events) ? edge.events.map(String) : [],
    others: 0,
    decider: describeDecider(index, edge.decidedBy, context, target),
    pathCount: Array.isArray(edge.paths) ? edge.paths.length : 0,
    deaths: (edge.deaths || []).map(death => ({ mon: death.name || monName(tree, death.mon), by: death.by || '', crit: Boolean(death.crit), sack: Boolean(death.sack) })),
    sends: (edge.sends || []).map(send => ({ name: send.name || monName(tree, send.mon), p: send.p })),
    next
  };
};

const spanText = ([low, high]) => (low === high ? `${low}` : `${low}-${high}`);

/** "after 10 rounds, turn 28" / "after 3-9 rounds, turns 14-26" / "in the first round, turn 9" */
const exitWhen = (loop, group) => {
  const rounds = group.steps.map(steps => Math.floor(steps / loop.period));
  const turns = Number.isFinite(group.turns[0]) ? `, turn${group.turns[0] === group.turns[1] ? '' : 's'} ${spanText(group.turns)}` : '';
  if (rounds[1] === 0) return `in the first round${turns}`;
  return `after ${spanText(rounds)} round${rounds[1] === 1 ? '' : 's'}${turns}`;
};

/**
 * The loop that starts at a node, folded: how often it runs, a row per round (when `key:rounds` is open) and the ways out of it. A way out
 * that leads to several situations opens (`key:out:...`) into them; one that leads to a single one is that outcome's row.
 */
const describeLoop = (index, loop, context, depth) => {
  const { tree } = index;
  const start = loop.start;
  const key = start.key || start.id;
  const last = start.turn + loop.rounds * loop.period - 1;
  const roundsKey = `${key}:rounds`;
  const open = context.open.has(roundsKey);
  const ours = [...new Set(loop.layers.slice(0, loop.period).flatMap(layer => [...layer.keys()].map(id => index.nodes.get(id).me.mon)))];
  const hpOf = (node, mon) => {
    const entry = (node.mons || []).find(other => other.mon === mon);
    return entry ? { name: entry.name, hp: hpText(entry.hp, maxHpOf(tree, mon)) } : null;
  };
  return {
    label: loopLabel(index, loop),
    rounds: loop.rounds,
    turns: spanText([start.turn, last]),
    key: roundsKey,
    open,
    rows: open
      ? roundRows(index, loop).map(row => ({
          round: row.round,
          turns: spanText(row.turns),
          pText: formatPercent(row.p),
          hp: [...ours, start.foe.mon].map(mon => hpOf(row.node, mon)).filter(Boolean),
          picks: row.picks.map(pick => ({ move: pick.move, percent: Math.round(100 * pick.p) })).filter(pick => pick.percent > 0),
          ranOut: row.ranOut
        }))
      : [],
    exits: exitGroups(index, loop).map(group => {
      const groupKey = `${key}:out:${group.key}`;
      const single = group.targets.length === 1;
      const expanded = single || context.open.has(groupKey);
      const first = group.targets[0];
      return {
        key: groupKey,
        single,
        expanded,
        p: group.p,
        pText: formatPercent(group.p),
        when: exitWhen(loop, group),
        ranOut: group.ranOut,
        end: first.edge.end,
        count: group.targets.length,
        next: first.target ? describeNode(index, first.target, context) : null,
        decider: describeDecider(index, first.edge.decidedBy, context, first.target),
        edges: expanded ? group.targets.slice(0, MAX_EXIT_ROWS).map(entry => describeEdge(index, { ...entry.edge, p: entry.p, share: loop.p > 0 ? entry.p / loop.p : 0 }, context, depth)) : [],
        more: expanded ? Math.max(0, group.targets.length - MAX_EXIT_ROWS) : 0
      };
    })
  };
};

/**
 * The outcomes of a node, those that start the same loop (they differ in the AI's pick on the way in, say) as one row: the likeliest one's
 * words, `others` for how many more it stands for, and the loop from all of them.
 */
const outcomesOf = (index, node, context, depth) => {
  const rows = [];
  const byLoop = new Map();
  for (const edge of (node.out || []).map(id => index.edges.get(id)).filter(Boolean)) {
    const target = edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) : null;
    const loop = target ? loopFrom(index, target) : null;
    const key = loop && `${target.step}|${loop.keys.join('/')}`;
    if (loop && byLoop.has(key)) byLoop.get(key).push({ edge, loop });
    else {
      const group = [{ edge, loop }];
      if (loop) byLoop.set(key, group);
      rows.push(group);
    }
  }
  return rows.map(group => {
    if (group.length < 2) return describeEdge(index, group[0].edge, context, depth);
    const total = pick => group.reduce((sum, entry) => sum + pick(entry.edge), 0);
    const loop = mergeLoops(index, [...new Map(group.map(entry => [entry.loop.start.id, entry.loop])).values()]);
    const first = [...group].sort((left, right) => right.edge.p - left.edge.p)[0].edge;
    const row = describeEdge(index, { ...first, to: loop.start.id, p: total(edge => edge.p), share: total(edge => (edge.share === undefined ? edge.p : edge.share)) }, context, depth);
    Object.assign(row.next, { p: loop.p, pText: formatPercent(loop.p), starts: loop.starts });
    if (row.next.expanded) row.next.loop = describeLoop(index, loop, context, depth + 1);
    return { ...row, others: group.length - 1 };
  });
};

/** What an open node shows: its outcomes, or, where a loop starts, the loop with the ways out of it. */
const insideOf = (index, node, context, depth) => {
  const loop = loopFrom(index, node);
  return loop ? { edges: [], loop: describeLoop(index, loop, context, depth) } : { edges: outcomesOf(index, node, context, depth), loop: null };
};

/** A node together with its outgoing edges (one level; deeper levels follow the expanded keys). */
const describeNodeWithEdges = (index, node, contextLike, depth = 0) => {
  const context = asContext(contextLike);
  return { ...describeNode(index, node, context), expanded: true, ...insideOf(index, node, context, depth) };
};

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
const nextSummary = (index, caseLine, contextLike = new Set()) => {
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

/** The nodes where the case on `caseLine` acts, each with its outcome branches. */
const branchesForCase = (index, caseLine, contextLike) => {
  const context = asContext(contextLike);
  const entry = index.casesByLine.get(caseLine);
  if (!entry) return [];
  // the later rounds of a loop are not places of their own: they are inside the place where it starts
  const inside = new Map();
  const places = (entry.nodes || [])
    .map(id => index.nodes.get(id))
    .filter(Boolean)
    .sort((left, right) => left.step - right.step)
    .filter(node => {
      if ((inside.get(node.id) || 0) >= 0.999 * node.p) return false;
      const loop = loopFrom(index, node);
      if (loop) for (const layer of loop.layers.slice(1)) for (const [id, p] of layer) inside.set(id, (inside.get(id) || 0) + p);
      return true;
    });
  // the same loop started on the same step from situations that differ on the bench only is one place
  const loops = new Map();
  const single = [];
  for (const node of places) {
    const loop = loopFrom(index, node);
    const key = loop && `${node.step}|${loop.keys.join('/')}`;
    if (!loop) single.push(node);
    else loops.set(key, [...(loops.get(key) || []), loop]);
  }
  const merged = [...loops.values()].map(group => mergeLoops(index, group));
  return [...single.map(node => ({ p: node.p, node, loop: null })), ...merged.map(loop => ({ p: loop.p, node: loop.start, loop }))]
    .sort((left, right) => right.p - left.p)
    .slice(0, MAX_NODES_PER_CASE)
    .map(({ p, node, loop }) =>
      loop
        ? { ...describeNode(index, node, context), p, pText: formatPercent(p), starts: loop.starts, expanded: true, edges: [], loop: describeLoop(index, loop, context, 0) }
        : describeNodeWithEdges(index, node, context)
    );
};

/** The fight from its first decision. */
const fightTree = (index, contextLike) => (index.root ? describeNodeWithEdges(index, index.root, contextLike) : null);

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

/** Concrete replays of the likeliest path to each top death cause, each with its key line (src/core/trace.js). */
const describeTraces = (tree, contextLike = new Set()) => {
  const context = asContext(contextLike);
  return (tree.traces || []).map(trace => describeTrace(tree, trace, context.lineOf, formatPercent));
};

module.exports = {
  asContext,
  currentLine,
  SUPPORTED_SCHEMA,
  formatPercent,
  parseTreeOutput,
  indexTree,
  hpText,
  describeNode,
  describeStep,
  describeEdge,
  describeDecider,
  pivotOf,
  mapBlocked,
  benchOf,
  describeNodeWithEdges,
  describeGoal,
  describeCase,
  describeTraces,
  nextSummary,
  branchesForCase,
  fightTree,
  goalSituation
};
