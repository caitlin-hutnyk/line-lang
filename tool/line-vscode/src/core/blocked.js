'use strict';

/*
 * A case that MATCHES a spot but cannot act: "Paras is already in" (the case switches to the mon that is in), "Paras has fainted",
 * "Masquerain cannot use Gust here". Nothing covers the spot, so it is an open goal, but the plan is not missing a case: one is in
 * the wrong place. The checker's tree JSON says so in fields added to line-tree/1:
 *
 *   goals[].blocked = {line, why, fits}     line: the case that matched (1-based); why: the reason; fits: the first later case that
 *                                           matches the spot and can act, or null. Never set for a deliberate steer ("steer by line N").
 *   nodes[].blocked                         the same object on a goal node
 *   cases[].blocked = {p, why: [{why, p}]}  how often the case matched but could not act (fractions of all fights), and why
 *   cases[].caughtBy = {line, p}            on a case that fits spots another case blocked: which line caught them first, how often
 *   warnings[]  {kind: 'self-switch', line, text}
 *
 * A checker without these fields only has `goals[].reason` (the "!! <why>" of its text report): the readers fall back to it, and say
 * "a case matches here but can't act: <why>" without the lines.
 */

const STEER_BY_LINE = /^steer by line (\d+)$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const positiveInteger = value => (Number.isInteger(value) && value > 0 ? value : null);

/** `fits` is a line number, or an object with one. */
const fitsLine = fits => positiveInteger(fits) || (isObject(fits) ? positiveInteger(fits.line) : null);

/**
 * Is a case blocked here, and how does the checker tell? `item` is a goal or a goal node; `reason` is the goal's `reason` when the
 * item is a node (a node has no reason of its own).
 * @returns {{line: number|null, why: string, fits: number|null, fromChecker: boolean}|null}  lines are 1-based lines of the checked file
 */
const readBlocked = (item, reason) => {
  let given = '';
  if (typeof reason === 'string') given = reason;
  else if (typeof item.reason === 'string') given = item.reason;
  if (STEER_BY_LINE.test(given)) return null;
  if (isObject(item.blocked)) {
    const why = String(item.blocked.why || given);
    if (!why) return null;
    return { line: positiveInteger(item.blocked.line), why, fits: fitsLine(item.blocked.fits), fromChecker: true };
  }
  return given ? { line: null, why: given, fits: null, fromChecker: false } : null;
};

/** cases[].blocked: {p, why: [{why, p}]} or null. */
const readCaseBlocked = entry => {
  const given = entry && entry.blocked;
  if (!isObject(given)) return null;
  const why = (Array.isArray(given.why) ? given.why : [])
    .filter(isObject)
    .map(item => ({ why: String(item.why || ''), p: Number(item.p) || 0 }))
    .filter(item => item.why);
  const p = Number(given.p) || why.reduce((sum, item) => sum + item.p, 0);
  return p > 0 || why.length ? { p, why } : null;
};

/** cases[].caughtBy: {line, p} or null. */
const readCaughtBy = entry => {
  const given = entry && entry.caughtBy;
  if (!isObject(given)) return null;
  const line = positiveInteger(given.line);
  return line ? { line, p: Number(given.p) || 0 } : null;
};

/** What a branch that leads to a blocked spot is called in a list of where a case leads: "can't act (Paras is already in)". */
const blockedLabel = why => `can't act (${why})`;

module.exports = { STEER_BY_LINE, readBlocked, readCaseBlocked, readCaughtBy, blockedLabel, positiveInteger };
