'use strict';

const { foldList, cycleLabel } = require('./loops');

/*
 * How a death happens. For each of the top death causes the checker's tree JSON holds a trace (`traces[]`, schema line-tree/1):
 * the likeliest path to that death through the tree, replayed on the simulator with concrete dice. It comes with
 *   events   what made it happen, one string per step: "step 5 Togedemaru frz", "step 2 Masquerain flinched", "step 2 Kubfu Mega Punch crit"
 *   summary  what the dying mon took and landed, and the turns it lost:
 *            "Togedemaru took 3 hits (Ice Beam 6, Superpower 50, Superpower 14; healed 10) and landed 0 (none); lost 2 turns (frz at step 6, frz at step 7)"
 *   steps    the replay, a line of text per step with the plan line (case) that decided it
 *   concrete false when no replay with concrete dice reproduced the death: the steps then describe the tree path (HP ranges), events and summary are empty
 *
 * This turns one trace into what the infoview shows: a key line,
 *
 *   frozen at step 5 by Poliwhirl's Ice Beam as it switched in, still frozen steps 6-7 · took Ice Beam 6, Superpower 50, Superpower 14 (healed 10), landed nothing
 *
 * and the replay, one line per step. The key line is built from the trace's own fields; where the wording of a step is needed (what
 * froze it) and cannot be read, that part is left out and the rest stands.
 */

/** How the events spell a status, and how a step's text says the status was just inflicted ("Togedemaru frozen"). */
const STATUS = {
  frz: { name: 'frozen', inflicted: ['frozen'] },
  par: { name: 'paralyzed', inflicted: ['paralyzed', 'paralysed'] },
  slp: { name: 'asleep', inflicted: ['fell asleep', 'asleep'] },
  brn: { name: 'burned', inflicted: ['burned', 'was burned'] },
  psn: { name: 'poisoned', inflicted: ['poisoned', 'was poisoned'] },
  tox: { name: 'badly poisoned', inflicted: ['badly poisoned'] }
};

/** Mon names, longest first, so that "Mr. Mime" wins over "Mr.". */
const namesLongestFirst = tree => [...(tree.names || [])].sort((left, right) => right.length - left.length);

/** `text` begins with a mon name and a space: {mon, rest}. */
const splitMon = (text, names) => {
  const mon = names.find(name => text.startsWith(`${name} `));
  return mon ? { mon, rest: text.slice(mon.length + 1) } : null;
};

/** "step 5 Togedemaru frz" -> {kind: 'status', mon, status, step}; flinches, crits ("Kubfu Mega Punch crit") and anything else too. */
const parseEvent = (raw, names) => {
  const match = /^step (\d+) (.+)$/.exec(String(raw));
  if (!match) return null;
  const step = Number(match[1]);
  const text = match[2];
  const named = splitMon(text, names);
  if (named) {
    if (named.rest === 'flinched') return { kind: 'flinch', mon: named.mon, step };
    if (STATUS[named.rest]) return { kind: 'status', mon: named.mon, status: named.rest, step };
    const crit = /^(.+) crit$/.exec(named.rest);
    if (crit) return { kind: 'crit', mon: named.mon, move: crit[1], step };
  }
  return { kind: 'other', text, step };
};

/** [5, 6, 7] -> [[5, 7]]; [2, 3, 5] -> [[2, 3], [5, 5]] */
const rangesOf = steps => {
  const sorted = [...new Set(steps)].sort((left, right) => left - right);
  const ranges = [];
  for (const step of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && step === last[1] + 1) last[1] = step;
    else ranges.push([step, step]);
  }
  return ranges;
};

/** "step 2", "steps 2-3", "steps 2-3 and 5" */
const stepsText = steps => {
  const ranges = rangesOf(steps).map(([from, to]) => (from === to ? String(from) : `${from}-${to}`));
  const list = ranges.length > 1 ? `${ranges.slice(0, -1).join(', ')} and ${ranges[ranges.length - 1]}` : ranges[0];
  const plural = steps.length > 1 ? 'steps' : 'step';
  return `${plural} ${list}`;
};

/** A hit segment of a step's text ("Poliwhirl Ice Beam 6 (Togedemaru 54)", "Kubfu Mega Punch 27 crit (...)"): {attacker, move}. */
const hitOf = (segment, names) => {
  const match = /^(.+?) (\d+(?:-\d+)?)(?: crit)?(?: \(.*\))?(?: \[.*\])?$/.exec(segment);
  if (!match) return null;
  const named = splitMon(match[1], names);
  return named && named.rest ? { attacker: named.mon, move: named.rest } : null;
};

/**
 * What inflicted a status, from the text of the step where it came: "by Poliwhirl's Ice Beam", and whether the mon was
 * switching in at the time. Both are best effort: the text of a step is free-form, so anything unexpected gives less.
 */
const statusCause = (trace, event, names) => {
  const step = (trace.steps || []).find(candidate => candidate.step === event.step);
  const text = step ? String(step.text || '') : '';
  const colon = text.indexOf(': ');
  if (colon < 0) return { by: '', switchedIn: false };
  const segments = text.slice(colon + 2).split(';').map(part => part.trim());
  const words = (STATUS[event.status] || { inflicted: [] }).inflicted;
  const at = segments.findIndex(segment => words.some(word => segment === `${event.mon} ${word}`));
  if (at < 0) return { by: '', switchedIn: false };
  let by = '';
  for (let position = at - 1; position >= 0 && !by; position--) {
    const hit = hitOf(segments[position], names);
    if (hit && hit.attacker !== event.mon) by = `${hit.attacker}'s ${hit.move}`;
  }
  return { by, switchedIn: segments[0] === `${event.mon} comes in` };
};

/** The sentences for the key events: what happened to the dying mon first, what happened to others after. */
const eventPhrases = (trace, names) => {
  const events = (trace.events || []).map(raw => parseEvent(raw, names)).filter(Boolean);
  const groups = new Map();
  for (const event of events) {
    const key = [event.kind, event.mon || '', event.status || '', event.move || '', event.text || ''].join('|');
    if (!groups.has(key)) groups.set(key, { first: event, steps: [] });
    groups.get(key).steps.push(event.step);
  }
  const phrases = [];
  for (const { first, steps } of groups.values()) {
    const own = first.mon === undefined || first.mon === trace.mon;
    const who = own ? '' : `${first.mon} `;
    let text;
    if (first.kind === 'flinch') {
      text = `${who}flinched at ${stepsText(steps)}`;
    } else if (first.kind === 'status') {
      const sorted = [...new Set(steps)].sort((left, right) => left - right);
      const { by, switchedIn } = statusCause(trace, { ...first, step: sorted[0] }, names);
      const name = STATUS[first.status].name;
      text = `${who}${name} at step ${sorted[0]}${by ? ` by ${by}` : ''}${switchedIn ? ' as it switched in' : ''}`;
      if (sorted.length > 1) text += `, still ${name} ${stepsText(sorted.slice(1))}`;
    } else if (first.kind === 'crit') {
      text = `${first.mon}'s ${first.move} crit at ${stepsText(steps)}`;
    } else {
      text = `${first.text} at ${stepsText(steps)}`;
    }
    phrases.push({ text, own, step: Math.min(...steps), turnsLost: own && (first.kind === 'flinch' || first.kind === 'status') ? new Set(steps).size : 0 });
  }
  phrases.sort((left, right) => Number(right.own) - Number(left.own) || left.step - right.step);
  return phrases;
};

const SUMMARY = /^(.+?) took (\d+) hits? \((.*?)\) and landed (\d+) \((.*?)\)(?:; lost (\d+) turns? \((.*)\))?$/;

/** "took Ice Beam 6, Superpower 50 (healed 10), landed nothing" from the summary of the trace; '' when the summary is not in the form we know. */
const ledgerText = (summary, explainedTurns) => {
  const match = SUMMARY.exec(String(summary || ''));
  if (!match) return String(summary || '');
  const [hits, healed] = match[3].split(';').map(part => part.trim());
  const landed = match[5] === 'none' ? 'nothing' : match[5];
  const parts = [`took ${hits}${healed ? ` (${healed})` : ''}`, `landed ${landed}`];
  const lost = match[6] ? Number(match[6]) : 0;
  // the turns the key events already tell ("frozen ... still frozen steps 6-7") are not told twice
  if (lost > 0 && explainedTurns < lost) parts.push(`lost ${lost} turn${lost === 1 ? '' : 's'}`);
  return parts.join(', ');
};

/**
 * The key line of a trace.
 * @returns {{events: string, ledger: string, note: string, text: string}}
 *   events: the key events in words; ledger: what the mon took and landed; note: set when there is no exact replay; text: all of it as one line
 */
const keyLine = (tree, trace) => {
  const names = namesLongestFirst(tree);
  const phrases = eventPhrases(trace, names);
  const events = phrases.map(phrase => phrase.text).join('; ');
  const ledger = trace.concrete === false ? '' : ledgerText(trace.summary, phrases.reduce((sum, phrase) => sum + phrase.turnsLost, 0));
  const note = trace.concrete === false ? 'no exact replay of the dice: these steps follow the tree path, with HP ranges' : '';
  return { events, ledger, note, text: [events, ledger, note].filter(Boolean).join(' · ') };
};

/** The rounds of a stall in the replay: folds of its steps, each named by the actions of its cycle ("Primarina ⇄ Torterra"). */
const withFolds = described => {
  // "Primarina 205 vs Dracozolt 227, switch Torterra: Torterra comes in; ..."
  const actionOf = step => (/^[^:;]*?, ([^:;,]+):/.exec(step.text || '') || [])[1] || `line ${step.line === null ? step.caseLine : step.line + 1}`;
  const folds = foldList(described.steps, (left, right) => left.caseLine !== null && left.caseLine === right.caseLine && actionOf(left) === actionOf(right));
  return { ...described, folds: folds.map(fold => ({ ...fold, label: cycleLabel(described.steps.slice(fold.from, fold.from + fold.period).map(step => ({ name: (/^(.+?) \S+ vs /.exec(step.text || '') || [])[1] || '', action: actionOf(step) }))) })) };
};

/**
 * One trace for the infoview.
 * @param {object} tree  the tree JSON (names)
 * @param {object} trace  one of tree.traces
 * @param {(snapshotLine: number) => number} lineOf  line of the checked snapshot -> 0-based line of the document now (-1: gone)
 */
const describeTrace = (tree, trace, lineOf, formatPercent) => withFolds({
  cause: trace.cause,
  p: trace.p,
  pText: formatPercent(trace.p),
  mon: trace.mon || '',
  concrete: trace.concrete !== false,
  key: keyLine(tree, trace),
  steps: (trace.steps || []).map(step => {
    const line = step.case ? lineOf(step.case) : -1;
    return {
      step: step.step,
      turn: step.turn,
      caseLine: step.case || null,
      line: line >= 0 ? line : null,
      text: step.text,
      node: step.node || null,
      edge: step.edge || null
    };
  })
});

module.exports = { describeTrace, keyLine, parseEvent, rangesOf, stepsText };
