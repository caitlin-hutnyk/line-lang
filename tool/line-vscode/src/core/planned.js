'use strict';

const { STEER_BY_LINE, positiveInteger } = require('./blocked');

/*
 * Planned and unplanned steers. A case whose action is `-> steer` is a PLANNED STEER: the plan stops there on purpose and the player
 * takes over. A spot no case matches, or where the case that matches cannot act (see blocked.js), is an UNPLANNED STEER: the plan is
 * missing something. The checker's tree JSON says which in fields added to line-tree/1:
 *
 *   summary.planned                 how often fights end in a planned steer (a fraction of all fights)
 *   summary.plannedBy [{line, p}]   the same per `-> steer` line (1-based)
 *   summary.unplanned               how often they end in an unplanned steer; summary.steer = planned + unplanned (kept for older readers)
 *   goals[].planned = {line}        a goal that is a planned steer, and the `-> steer` line it steers at
 *
 * A checker without them only says `goals[].reason` = "steer by line N" for a planned goal: the readers fall back to it, and take
 * everything else as unplanned. Then the totals are the sums of the goals the checker listed (it lists the biggest few).
 */

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const finiteNumber = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * Is this goal a planned steer, and at which line? `item` is a goal (or a goal node) of the tree JSON; `reason` is the goal's reason
 * when the item is a node (a node has no reason of its own).
 * @returns {{line: number|null, fromChecker: boolean}|null}  line: 1-based line of the `-> steer` case, null when not known
 */
const readPlanned = (item, reason) => {
  if (isObject(item) && isObject(item.planned)) return { line: positiveInteger(item.planned.line), fromChecker: true };
  let given = '';
  if (typeof reason === 'string') given = reason;
  else if (isObject(item) && typeof item.reason === 'string') given = item.reason;
  const match = STEER_BY_LINE.exec(given);
  return match ? { line: positiveInteger(Number(match[1])), fromChecker: false } : null;
};

/**
 * The totals of a run: how much ends in a planned steer, how much in an unplanned one, and the planned part per line.
 * @param {{steer?: number, planned?: number, plannedBy?: {line: number, p: number}[], unplanned?: number}} summary  the checker's summary
 * @param {{p: number, reason?: string, planned?: object}[]} goals  the goals the checker listed
 * @returns {{planned: number, unplanned: number, steer: number, plannedBy: {line: number|null, p: number}[], fromChecker: boolean}}
 */
const readSteerTotals = (summary, goals = []) => {
  const given = isObject(summary) ? summary : {};
  const steer = finiteNumber(given.steer) || 0;
  const fromGoals = new Map();
  for (const goal of goals) {
    const planned = readPlanned(goal);
    if (!planned) continue;
    fromGoals.set(planned.line, (fromGoals.get(planned.line) || 0) + (finiteNumber(goal.p) || 0));
  }
  const listed = [...fromGoals.values()].reduce((sum, p) => sum + p, 0);

  const checkerPlanned = finiteNumber(given.planned);
  const planned = checkerPlanned === null ? Math.min(listed, steer || listed) : checkerPlanned;
  const checkerUnplanned = finiteNumber(given.unplanned);
  const unplanned = checkerUnplanned === null ? Math.max(0, (steer || planned) - planned) : checkerUnplanned;

  let plannedBy;
  if (Array.isArray(given.plannedBy)) {
    plannedBy = given.plannedBy
      .filter(isObject)
      .map(entry => ({ line: positiveInteger(entry.line), p: finiteNumber(entry.p) || 0 }))
      .filter(entry => entry.p > 0);
  } else {
    plannedBy = [...fromGoals.entries()].map(([line, p]) => ({ line, p }));
  }
  plannedBy.sort((left, right) => right.p - left.p);
  return { planned, unplanned, steer: steer || planned + unplanned, plannedBy, fromChecker: checkerPlanned !== null };
};

/** A case whose action is `-> steer` ("Togedemaru vs Combusken if not first turn -> steer"; an if line too). */
const isSteerCase = text => /->\s*steer\s*$/i.test(String(text || '').replace(/#.*$/, '').trim());

/**
 * The planned steers of a plan, one per `-> steer` line: how often fights end there, the case, and the goals (positions in `steer`) that
 * steer there. Most likely first.
 * @param {ReturnType<typeof readSteerTotals>} totals
 * @param {{planned: {snapshotLine: number|null}|null}[]} steer  the goals as the panel has them
 * @param {{lineOf: (snapshotLine: number) => number, textOf: (snapshotLine: number|null, line: number) => string, formatPercent: (p: number) => string}} how
 */
const plannedSteers = (totals, steer, how) =>
  totals.plannedBy.map(entry => {
    const current = entry.line === null ? -1 : how.lineOf(entry.line);
    const written = how.textOf(entry.line, current) || '';
    return {
      line: current >= 0 ? current : null,
      snapshotLine: entry.line,
      text: written.replace(/\s*->\s*steer\s*$/i, ''),
      p: entry.p,
      pText: how.formatPercent(entry.p),
      items: steer.reduce((positions, item, position) => (item.planned && item.planned.snapshotLine === entry.line ? [...positions, position] : positions), [])
    };
  });

module.exports = { readPlanned, readSteerTotals, isSteerCase, plannedSteers };
