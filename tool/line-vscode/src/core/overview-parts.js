'use strict';

/* What the two overviews share: the one per enemy (overview.js, singles) and the one per turn (overview-turns.js, doubles). */

/** A case off the main line, and a spot without a plan, get a line from this part of all fights on; a death from a smaller one. */
const MIN_CASE = 0.01;
const MIN_DEATH = 0.001;

/** An event is the reason for a line when most of its fights have it and most of the others do not. */
const TELLING = 0.8;
const ELSEWHERE = 0.4;

/** A percentage as short as it can be ("75%", "6.6%", "<0.1%"), never rounded to a certainty that is not one. */
const shortPercent = p => {
  if (p >= 1 - 1e-6) return '100%';
  if (p >= 0.9995) return '>99.9%';
  if (p >= 0.995) return `${(100 * p).toFixed(1)}%`;
  if (p >= 0.0995) return `${Math.round(100 * p)}%`;
  if (p >= 0.00095) return `${(100 * p).toFixed(1)}%`;
  return p > 0 ? '<0.1%' : '0%';
};

const add = (map, key, value) => map.set(key, (map.get(key) || 0) + value);
const sum = values => [...values].reduce((total, value) => total + value, 0);
const largest = map => [...map].sort((left, right) => right[1] - left[1])[0];

const outcomesOf = (index, node) => (node.out || []).map(id => index.edges.get(id)).filter(Boolean);
const targetOf = (index, edge) => (edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) || null : null);

/** The part of all fights in which a node that `wanted` picks comes up at least once, and the outcomes that lead to the first one. */
const everReached = (index, order, wanted) => {
  const arrivals = [];
  const mass = new Map([[index.root.id, index.root.p]]);
  let p = 0;
  for (const node of order) {
    const here = mass.get(node.id) || 0;
    if (!(here > 0)) continue;
    if (wanted(node)) {
      p += here;
      continue;
    }
    for (const edge of outcomesOf(index, node)) {
      const target = targetOf(index, edge);
      if (!target || !(node.p > 0)) continue;
      const share = (here * edge.p) / node.p;
      add(mass, target.id, share);
      if (wanted(target)) arrivals.push({ from: node, edge, p: share });
    }
  }
  return { p, arrivals };
};

const eventsOf = edge => new Set((edge.events || []).map(String).filter(event => !/ sends? /.test(event)));

/** "Volcarona Quiver Dance": what the outcomes that lead somewhere have in common and the others of the same turns have not. */
const reasonOf = (index, arrivals) => {
  const own = new Map();
  const others = new Map();
  let total = 0;
  let rest = 0;
  const taken = new Set(arrivals.map(arrival => arrival.edge.id));
  for (const { edge, p } of arrivals) {
    total += p;
    for (const event of eventsOf(edge)) add(own, event, p);
  }
  for (const from of new Set(arrivals.map(arrival => arrival.from))) {
    for (const edge of outcomesOf(index, from)) {
      if (taken.has(edge.id)) continue;
      rest += edge.p;
      for (const event of eventsOf(edge)) add(others, event, edge.p);
    }
  }
  const found = [...own].filter(([event, p]) => p >= TELLING * total && rest > 0 && (others.get(event) || 0) < ELSEWHERE * rest).sort((left, right) => right[1] - left[1])[0];
  return found ? found[0] : '';
};

const hpWords = range => (range === 'full' ? 'full HP' : /^[01]-/.test(range) ? `${range.slice(2)} HP or less` : range.endsWith('+') ? `${range.slice(0, -1)} HP or more` : `${range} HP`);

const thenOf = (target, end) => {
  if (!target) return { kind: end, text: end === 'win' ? 'the fight is won' : end === 'loss' ? 'the fight is lost' : '', snapshotLine: null };
  if (target.goal) {
    const planned = target.decided && target.decided.line;
    return planned ? { kind: 'planned', text: 'you play it by hand', snapshotLine: planned } : { kind: 'open', text: 'no plan yet', snapshotLine: null };
  }
  return { kind: 'case', text: target.action, snapshotLine: target.case };
};

module.exports = { MIN_CASE, MIN_DEATH, shortPercent, add, sum, largest, outcomesOf, targetOf, everReached, reasonOf, hpWords, thenOf };
