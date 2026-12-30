'use strict';

const { remapLine, normalizeLine, toId, logicalLines } = require('./lines');
const tree = require('./tree');
const route = require('./route');
const { describeFlow, likeliestPath } = require('./flow');
const { warningsFromTree, shadowedLines } = require('./report');
const { readCaseBlocked, readCaughtBy } = require('./blocked');
const { moveCaseAbove } = require('./move');
const { foldTags } = require('./chips');
const { readSteerTotals, isSteerCase, plannedSteers } = require('./planned');

/*
 * The tree-mode half of the infoview model: what the branch tree (schema line-tree/1) adds to the plain report.
 * Everything here maps the checker's line numbers (lines of the checked snapshot) to lines of the document as it is
 * now, so clicking a branch or a lens goes to the right place even after the file was edited.
 */

/** The flowchart along the path the user clicked, or, when asked for, on from there with the likeliest branch each time. */
const flowOf = (index, context, ctx) => {
  const { path = [], likeliest = false } = context.flow || {};
  return describeFlow(index, likeliest ? likeliestPath(index, path) : path, ctx);
};

const BAR_FALLBACK = 0.001;
/** The causes of death listed in the panel (the likeliest ones; the checker's list can run to dozens). */
const MAX_CAUSE_ROWS = 8;

const usageFromUses = uses => {
  if (uses >= 1.02) return { text: `${uses.toFixed(1)} turns per fight`, kind: 'turns' };
  if (uses > 0) return { text: `${tree.formatPercent(uses)} of fights`, kind: 'share' };
  return { text: 'never used', kind: 'share' };
};

/** The AI's picks at the places a case acts, averaged by how likely each place is. */
const caseAi = (index, entry) => {
  const weights = new Map();
  let total = 0;
  for (const id of entry.nodes || []) {
    const node = index.nodes.get(id);
    if (!node || !node.ai || !node.ai.length) continue;
    total += node.p;
    for (const pick of node.ai) weights.set(pick.move, (weights.get(pick.move) || 0) + node.p * pick.p);
  }
  if (!total) return [];
  return [...weights.entries()]
    .map(([move, weight]) => ({ move, percent: Math.round((100 * weight) / total) }))
    .filter(pick => pick.percent >= 2)
    .sort((left, right) => right.percent - left.percent)
    .slice(0, 4);
};

/**
 * A blocked spot (blocked.readBlocked) as the panel has it: the lines as the document has them now, and, when the case that fits is a line
 * of the document, whether it can be moved above the case that blocks (and the cases that go along), or why not.
 */
const mapBlockedWithMove = (raw, lineOf, lines) => {
  const blocked = tree.mapBlocked(raw, { lineOf });
  if (blocked && blocked.fits && blocked.fits.line !== null && blocked.line !== null) {
    const move = moveCaseAbove(lines, blocked.fits.line, blocked.line);
    blocked.fits.canMove = move.ok;
    if (move.ok) blocked.fits.moveFirst = move.firstLine;
    else blocked.fits.whyNot = move.reason;
  }
  return blocked;
};

/**
 * A spot where the next decision is a send-in (our mon fainted, or a pivot asks who comes in) is not "a spot no case covers": it needs a
 * `send` case. The line to paste, with no HP and no conditions (who comes in rarely depends on them): `Linoone-Galar fainted vs Solrock -> send <mon>`.
 */
const sendLineOf = (meName, foeName, fainted) => `${meName}${fainted ? ' fainted' : ''} vs ${foeName} -> send <mon>`;

const goalToSteer = (goal, lineOf, routes = [], lines = []) => {
  // a planned steer: the plan says `-> steer` here, and this is the line (as the document has it now; null when gone or not said)
  const steerLine = goal.planned && goal.planned.line ? lineOf(goal.planned.line) : -1;
  // a case matches this spot but cannot act: which line, why, and the later case that fits (and whether moving it above is safe)
  const blocked = mapBlockedWithMove(goal.blocked, lineOf, lines);
  const showReason = !goal.planned && !blocked;
  const needsSend = Boolean(goal.forced || goal.meFainted) && !goal.planned;
  return {
    index: goal.index,
    id: goal.id,
    share: goal.share,
    shareValue: goal.shareValue,
    situation: goal.situation,
    tags: goal.tags,
    tagChips: foldTags(needsSend ? goal.tags.filter(tag => tag !== 'send') : goal.tags, { foe: goal.foeName, me: goal.meName }),
    otherVersions: 0,
    turn: goal.turn,
    afterDeath: goal.afterDeath,
    // a planned steer is listed under its line, a case that matches but cannot act is a card of its own (blocked); anything else is unplanned
    error: showReason ? goal.reason : null,
    blocked,
    planned: goal.planned ? { line: steerLine >= 0 ? steerLine : null, snapshotLine: goal.planned.line } : null,
    deliberate: Boolean(goal.planned),
    steerLine: steerLine >= 0 ? steerLine : null,
    // how the fight gets here (up to three routes), and the bench mons that are hurt; the whole party is not listed
    routes,
    bench: goal.bench,
    // a send-in: the plan needs a `send` case here, and this is the line to start from
    needsSend,
    sendLine: needsSend ? sendLineOf(goal.meName, goal.foeName, goal.meFainted) : null,
    stub: goal.stub,
    ai: goal.ai,
    aiByHp: goal.aiByHp || null,
    overBar: goal.overBar,
    parentLine: goal.parentCase ? (lineOf(goal.parentCase) >= 0 ? lineOf(goal.parentCase) : null) : null,
    sides: { ours: [{ name: goal.meName, hp: '' }], foes: [{ name: goal.foeName, hp: '' }], mon: goal.meName, foe: goal.foeName }
  };
};

/** How often fights end at a `-> steer` case: the checker's number for its line, else the case's own use (a share: it ends the plan's say in the fight). */
const steerShareOf = (entry, byLine) => {
  if (byLine) return byLine.p;
  if (entry.uses > 0 && entry.uses <= 1) return entry.uses;
  return null;
};

/** "can't act in 91% of fights: Paras is already in (52%), Paras has fainted (39%)" */
const blockedCaseMessage = blocked => {
  let detail = 'it has nothing it can do there';
  if (blocked.why.length === 1) detail = blocked.why[0].why;
  else if (blocked.why.length > 1) detail = blocked.why.map(item => `${item.why} (${item.pText})`).join(', ');
  return `can't act in ${blocked.pText} of fights: ${detail}`;
};

/**
 * A warning for each case that matches spots it cannot act in (cases[].blocked): on its line, with the later cases that fit those
 * spots (from the goals it blocks) as the lines to look at. Most likely first, at most two.
 */
const blockedCaseWarnings = (cases, steer, lines) =>
  cases
    .filter(entry => entry.blocked && entry.line !== null)
    .map(entry => {
      const fitting = new Map();
      for (const item of steer) {
        const blocked = item.blocked;
        if (!blocked || blocked.snapshotLine !== entry.snapshotLine || !blocked.fits || blocked.fits.line === null) continue;
        fitting.set(blocked.fits.line, (fitting.get(blocked.fits.line) || 0) + item.shareValue);
      }
      const fits = [...fitting.entries()].sort((left, right) => right[1] - left[1]).slice(0, 2).map(([line]) => ({ line, text: (logicalLines(lines || [])[line] || '').trim() }));
      return { line: entry.line, snapshotLine: entry.snapshotLine, p: entry.blocked.p, message: blockedCaseMessage(entry.blocked), fits };
    });

/**
 * @param {object} model  the model being built (mutated here: it is local to buildViewModel)
 * @param {{tree: object, text: string, version: number}} good
 * @param {{lines: string[], cursorLine: number, expanded: Set<string>, splitLines: (text: string) => string[]}} context
 */
const applyTree = (model, good, context) => {
  const treeJson = good.tree;
  const index = tree.indexTree(treeJson);
  const snapshotLines = context.splitLines(good.text);
  const lineOf = snapshotLine => remapLine(snapshotLines, context.lines, snapshotLine - 1);
  const ctx = { open: context.expanded, lineOf };

  model.mode = 'tree';
  const shadows = shadowedLines(warningsFromTree(treeJson));
  // how much of the plan ends in a planned steer (a `-> steer` case) and how much in an unplanned one (nothing acts there yet)
  const totals = readSteerTotals(treeJson.summary, treeJson.goals || []);
  model.cases = treeJson.cases.map((entry, position) => {
    const line = lineOf(entry.line);
    const usage = usageFromUses(entry.uses || 0);
    // the checker says a case above it matches whatever reaches it: it never runs
    const by = shadows.get(entry.line);
    const byLine = by ? lineOf(by) : -1;
    const shadowedBy = by ? { line: byLine >= 0 ? byLine : null, snapshotLine: by } : null;
    const parentLine = entry.then ? lineOf(entry.then) : -1;
    const caseBlocked = readCaseBlocked(entry);
    const caught = readCaughtBy(entry);
    const caughtLine = caught ? lineOf(caught.line) : -1;
    // a `-> steer` case: how often fights end there (when the checker says), instead of "unused" for a case that never acts
    let planned = null;
    if (isSteerCase(entry.text)) {
      const share = steerShareOf(entry, totals.plannedBy.find(item => item.line === entry.line));
      planned = { p: share, pText: share === null ? null : tree.formatPercent(share) };
    }
    return {
      index: position,
      line: line < 0 ? null : line,
      snapshotLine: entry.line,
      text: entry.text,
      usage: shadowedBy ? 'never runs' : usage.text,
      shadowedBy,
      unused: !(entry.uses > 0 || (planned && planned.p > 0)) || Boolean(shadowedBy),
      planned,
      // how often the case matched but could not act (and why), and, on a case that fits spots another case blocked, which line caught them first
      blocked: caseBlocked
        ? { p: caseBlocked.p, pText: tree.formatPercent(caseBlocked.p), why: caseBlocked.why.map(item => ({ why: item.why, p: item.p, pText: tree.formatPercent(item.p) })) }
        : null,
      caughtBy: caught ? { line: caughtLine >= 0 ? caughtLine : null, snapshotLine: caught.line, p: caught.p, pText: tree.formatPercent(caught.p) } : null,
      usageValue: entry.uses || 0,
      usageKind: usage.kind,
      death: entry.death ? tree.formatPercent(entry.death) : null,
      deathValue: entry.death || 0,
      ai: caseAi(index, entry),
      current: line >= 0 && line === context.cursorLine,
      thenLine: parentLine >= 0 ? parentLine : null,
      // v2: how the case hangs from its parent ("if" / "then") and the def it belongs to
      keyword: entry.kw || null,
      helper: entry.helper || null,
      next: tree.nextSummary(index, entry.line, ctx)
    };
  });
  model.cursorCase = model.cases.findIndex(entry => entry.current);

  const summary = treeJson.summary || {};
  model.summary = {
    unplannedDeath: tree.formatPercent(summary.anyDeath || 0),
    unplannedDeathValue: summary.anyDeath || 0,
    note: summary.verdict ? `verdict: ${summary.verdict}` : '',
    win: tree.formatPercent(summary.win || 0),
    steer: tree.formatPercent(totals.steer),
    steerValue: totals.steer,
    planned: tree.formatPercent(totals.planned),
    plannedValue: totals.planned,
    unplanned: tree.formatPercent(totals.unplanned),
    unplannedValue: totals.unplanned,
    tooRare: summary.cut ? tree.formatPercent(summary.cut) : null,
    afterDeath: null,
    loss: summary.loss ? tree.formatPercent(summary.loss) : null,
    stillGoing: summary.open ? tree.formatPercent(summary.open) : null,
    // probability the checker's bookkeeping lost; above about 1% its odds are not to be trusted (checker README)
    unaccounted: tree.formatPercent(Math.abs(summary.unaccounted || 0)),
    unaccountedValue: Math.abs(summary.unaccounted || 0)
  };
  model.bar = typeof treeJson.bar === 'number' ? treeJson.bar : BAR_FALLBACK;

  model.steer = (treeJson.goals || []).map((goal, position) => goalToSteer(tree.describeGoal(index, goal, position), lineOf, route.describeGoalRoutes(index, goal, lineOf), context.lines));
  model.blockedCases = blockedCaseWarnings(model.cases, model.steer, context.lines);
  model.plannedSteers = plannedSteers(totals, model.steer, {
    lineOf,
    textOf: (snapshotLine, current) => {
      const entry = snapshotLine ? index.casesByLine.get(snapshotLine) : null;
      if (entry) return entry.text;
      return current >= 0 ? normalizeLine(logicalLines(context.lines)[current]) : '';
    },
    formatPercent: tree.formatPercent
  });
  model.steerMore = 0;

  const sacks = new Set(summary.sacks || []);
  model.deaths = Object.entries(summary.deaths || {})
    .sort((left, right) => right[1] - left[1])
    .map(([mon, p]) => ({ mon, share: tree.formatPercent(p), value: p, planned: sacks.has(mon) }));

  model.traces = tree.describeTraces(treeJson, ctx);
  const causes = summary.causes || [];
  model.causes = causes.slice(0, MAX_CAUSE_ROWS).map(entry => {
    const traceIndex = model.traces.findIndex(trace => trace.cause === entry.what);
    return { share: tree.formatPercent(entry.p), text: entry.what, line: null, trace: traceIndex >= 0 ? traceIndex : null };
  });
  const rest = causes.slice(MAX_CAUSE_ROWS);
  model.causesMore = rest.length ? { count: rest.length, share: tree.formatPercent(rest.reduce((sum, entry) => sum + entry.p, 0)) } : null;

  const current = model.cursorCase >= 0 ? model.cases[model.cursorCase] : null;
  model.branches = current ? tree.branchesForCase(index, current.snapshotLine, ctx) : [];
  model.fightTree = tree.fightTree(index, ctx);
  model.flow = flowOf(index, context, ctx);
  return model;
};

/** What the tree calls "too rare to follow", in the panel that has the report's own numbers next to it: the tree just does not go there. */
const NOT_FOLLOWED = 'not followed by the tree';

/** The fight tree's cut edges say "not followed by the tree" (the report's numbers count those fights; the tree leaves them out), at every depth. */
const relabelCuts = node => {
  if (!node) return node;
  for (const edge of node.edges || []) {
    if (edge.end === 'cut') {
      edge.text = NOT_FOLLOWED;
      edge.notFollowed = true;
    }
    if (edge.next) relabelCuts(edge.next);
  }
  for (const exit of (node.loop && node.loop.exits) || []) {
    if (exit.end === 'cut') exit.notFollowed = true;
    relabelCuts(exit);
  }
  return node;
};

/** "What comes next" shares of a case, with the tree's cut shown as not followed. */
const relabelNext = parts => parts.map(part => (part.kind === 'cut' ? { ...part, label: NOT_FOLLOWED, notFollowed: true } : part));

const normalizeText = text => String(text).toLowerCase().replace(/\s+/g, ' ').trim();

/** The tags of a text row and of a tree goal, told apart from the `send` word the text report adds to a send-in; the turns an effect has left are not part of it. */
const tagKey = tags => tags.filter(tag => tag !== 'send' && !/% of these\)$/.test(tag)).map(tag => normalizeText(tag).replace(/ \d+(-\d+)? turns? left$/, '')).sort().join('|');

/**
 * A situation in the words both sides share: the tree writes a mon's status into it ("Torterra 19-38 (psn) vs Purugly full"), the report
 * gives it as a tag ("Torterra 19-38 vs Purugly full  [me psn]").
 */
const situationKey = text => normalizeText(String(text).replace(/ \([^)]*\)(?= vs |$)/g, ''));

/** Tags with the two mons of the spot as me / foe: the exact report says "me psn", the sampled one "Torterra psn". */
const spotTags = (tags, me, foe) =>
  tagKey(tags.map(tag => {
    for (const [name, word] of [[me, 'me'], [foe, 'foe']]) if (name && tag.toLowerCase().startsWith(`${name.toLowerCase()} `)) return word + tag.slice(name.length);
    return tag;
  }));

/**
 * The AI's picks at a row that covers several of the tree's goals: their odds, weighted by how often the fight is in each. One goal keeps
 * its odds by HP. null when the tree has no odds for one of them (a send-in has none: the AI is not choosing).
 */
const picksOf = entries => {
  if (!entries.length || entries.some(entry => !entry.ai || !entry.ai.length)) return { ai: null, aiByHp: null };
  if (entries.length === 1) return { ai: entries[0].ai, aiByHp: entries[0].aiByHp };
  const total = entries.reduce((sum, entry) => sum + entry.p, 0);
  if (!(total > 0)) return { ai: null, aiByHp: null };
  const odds = new Map();
  for (const entry of entries) for (const pick of entry.goal.ai) odds.set(pick.move, (odds.get(pick.move) || 0) + (pick.p * entry.p) / total);
  return { ai: [...odds].sort((a, b) => b[1] - a[1]).map(([move, p]) => ({ move, percent: Math.round(100 * p) })), aiByHp: null };
};

/**
 * The HP words of a row of the report ("full", "fainted", "1-55", "20") as a range, given the mon's maximum HP; null when it says nothing
 * ("any"). The tree's own ranges are [low, high] numbers.
 */
const hpRangeOf = (text, max) => {
  const word = String(text || '').trim().toLowerCase();
  if (!word || word === 'any') return null;
  if (word === 'fainted') return [0, 0];
  if (word === 'full') return max ? [max, max] : null;
  const range = /^(\d+)(?:-(\d+))?$/.exec(word);
  if (!range) return null;
  const low = Number(range[1]);
  return [low, range[2] === undefined ? low : Number(range[2])];
};

const overlaps = (left, right) => left === null || right === null || (left[0] <= right[1] && right[0] <= left[1]);

/**
 * Do a row of the report's open situations and a goal of the tree stand for the same spot? The sampled engine merges more than the tree does
 * (one row "Hitmonlee 1-55 vs Carracosta 3-40" covers the tree's goals "36-55 vs 4-16", "36-55 vs 3-28", ...): the same two mons, both after a
 * death or both not, and HP ranges that overlap.
 */
const sameSpot = (item, goal, tree) => {
  if (!item.sides) return false;
  const us = item.sides.ours[0];
  const them = item.sides.foes[0];
  if (toId(us.name) !== toId(goal.me.name) || toId(them.name) !== toId(goal.foe.name)) return false;
  // a send-in (our mon fainted) is after a death by definition: the tree says so and the text report's row may not
  const fainted = String(us.hp || '').trim().toLowerCase() === 'fainted';
  if (!fainted && Boolean(item.afterDeath) !== Boolean(goal.afterDeath)) return false;
  const maxOf = side => (tree.maxhp && tree.maxhp[side.mon]) || 0;
  return overlaps(hpRangeOf(us.hp, maxOf(goal.me)), goal.me.hp || null) && overlaps(hpRangeOf(them.hp, maxOf(goal.foe)), goal.foe.hp || null);
};

/** The tree's routes stand for a spot when it follows at least this part of its fights (they have the AI's odds and the roll ranges; a sampled fight has not). */
const LITTLE = 0.1;

/**
 * Is what the tree follows of a spot too little to stand for it, when the sampled report brought routes of its own? (A mon with Moody: 42 stat
 * changes a turn, each of them soon below the tree's bar, 7% of the fights together.)
 */
const treeSeesLittle = (item, seen) => Boolean(item.routesSampled && item.routes.length) && seen < LITTLE * item.shareValue;

const percentOfFights = value => tree.formatPercent(value);

/**
 * Add the branch tree to the model of a text report (applyText): the tree is the way to click through the fights, the report keeps
 * the numbers. `source` is the tree with the text it checked: the text of the report's own run, or, until the tree of a newer text is done,
 * the last tree there was (`sameText` false: its numbers and lines are those of an older text, which is said in the panel).
 *   - cases[].next: where each case's branches lead (what the code lens says); only when the tree checked the same text, because the cases
 *     are told apart by their line in it
 *   - steer[]: for every open situation, how you get there: the routes of the tree's goals for the same spot (the very goal when the report
 *     has its id or says the situation in the same words, else the goals the sampled engine's row covers) and the AI's picks there
 *   - deaths: the replay of the likeliest deaths, under the cause of the report that has the same words
 *   - fightTree: the branch tree from the first turn; what it leaves out is "not followed by the tree"
 * @param {object} model  the model of the text report (mutated: it is local to buildViewModel)
 * @param {{tree: object, text: string, sameText: boolean}} source
 */
const applyTreeExtras = (model, source, context) => {
  const treeJson = source.tree;
  const index = tree.indexTree(treeJson);
  const snapshotLines = context.splitLines(source.text);
  const lineOf = snapshotLine => remapLine(snapshotLines, context.lines, snapshotLine - 1);
  const ctx = { open: context.expanded, lineOf };

  if (source.sameText) for (const entry of model.cases) entry.next = relabelNext(tree.nextSummary(index, entry.snapshotLine, ctx));

  const described = (treeJson.goals || []).map((goal, position) => ({ goal, ...tree.describeGoal(index, goal, position) }));
  const bySituation = new Map();
  for (const entry of described) {
    const key = situationKey(entry.situation);
    bySituation.set(key, [...(bySituation.get(key) || []), entry]);
  }
  // a tree of an older text may simply not have a spot the plan reaches now (a case added since): that is not "too rare to follow"
  const unreached = source.sameText
    ? item => `the branch tree does not reach this spot: each single way here is rarer than 0.1% of fights, but together they are ${item.share}`
    : () => 'the branch tree is of the plan before your last edit, which did not reach this spot: its routes come with the new tree';
  for (const item of model.steer) {
    // the very goal: the report names it (the exact report prints the tree's goal ids) or says the situation in the same words
    let exact = null;
    if (source.sameText && item.goalId) exact = described.find(entry => entry.id === item.goalId && sameSpot(item, entry.goal, treeJson)) || null;
    if (!exact) {
      const candidates = bySituation.get(situationKey(item.situation)) || [];
      const me = item.sides ? item.sides.mon : '';
      const foe = item.sides ? item.sides.foe : '';
      const wanted = spotTags(item.tags, me, foe);
      const statuses = key => key.split('|').filter(tag => /^(me|foe) (brn|par|psn|tox|slp|frz)$/.test(tag)).join('|');
      // the same conditions, else a spot in these words with the same statuses (the AI picks differently there)
      exact = candidates.find(entry => spotTags(entry.tags, entry.meName, entry.foeName) === wanted)
        || candidates.find(entry => statuses(spotTags(entry.tags, entry.meName, entry.foeName)) === statuses(wanted))
        || null;
    }
    if (exact && !treeSeesLittle(item, exact.p)) {
      const goal = goalToSteer(exact, lineOf, route.describeGoalRoutes(index, exact.goal, lineOf), context.lines);
      item.routes = goal.routes;
      item.routesSampled = false;
      item.ai = goal.ai;
      item.aiByHp = goal.aiByHp;
      item.stub = goal.stub;
      item.id = goal.id;
      continue;
    }
    // the tree's goals for the same spot: the sampled report's row covers several of them
    const like = described.filter(entry => sameSpot(item, entry.goal, treeJson));
    if (like.length) {
      const seen = like.reduce((sum, entry) => sum + entry.p, 0);
      if (!treeSeesLittle(item, seen)) {
        item.routes = route.describeGoalsRoutes(index, like.map(entry => entry.goal), lineOf);
        item.routesSampled = false;
        // the tree keeps apart what the sampled report merges, and follows only the fights above its bar: how much of this spot it sees
        item.routeCoverage = { seen: percentOfFights(seen), counts: item.share };
      }
      const picks = picksOf(like);
      item.ai = picks.ai;
      item.aiByHp = picks.aiByHp;
    } else {
      if (!item.routes.length) item.routeNote = unreached(item);
    }
  }

  model.traces = tree.describeTraces(treeJson, ctx);
  model.causes = model.causes.map(entry => {
    const traceIndex = model.traces.findIndex(trace => trace.cause === entry.text);
    return traceIndex >= 0 ? { ...entry, trace: traceIndex } : entry;
  });

  const summary = treeJson.summary || {};
  model.bar = typeof treeJson.bar === 'number' ? treeJson.bar : BAR_FALLBACK;
  model.fightTree = relabelCuts(tree.fightTree(index, ctx));
  model.flow = flowOf(index, context, ctx);
  const unaccounted = Math.abs(summary.unaccounted || 0);
  model.tree = {
    ...model.tree,
    cut: summary.cut ? { text: tree.formatPercent(summary.cut), value: summary.cut } : null,
    unaccounted: unaccounted > 0.01 ? tree.formatPercent(unaccounted) : null
  };
  const current = model.cursorCase >= 0 ? model.cases[model.cursorCase] : null;
  model.branches = source.sameText && current ? relabelNextBranches(tree.branchesForCase(index, current.snapshotLine, ctx)) : [];
};

const relabelNextBranches = nodes => nodes.map(relabelCuts);

module.exports = { applyTree, applyTreeExtras, usageFromUses, caseAi, goalToSteer, mapBlockedWithMove, blockedCaseWarnings, steerShareOf, spotTags, NOT_FOLLOWED };
