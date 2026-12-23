'use strict';

/*
 * Loops in the branch tree (2026-12-23, PP stalls). A stall is two cases that hand over to each other ("Primarina vs Dracozolt -> switch
 * Torterra", "Torterra vs Dracozolt -> switch Primarina") for ten rounds and more. The checker follows every turn of it, and keeps situations
 * apart that differ in things the stall does not care about (which mon on the bench used its berry), so the tree has dozens of near-identical
 * steps. Here they fold into one: the cycle, how often it runs, one row per round, and only the outcomes that leave it.
 *
 *   loopFrom(index, node)   the loop that starts at a decision point, or null
 *   foldList(items, same)   the same for a plain list (a route's runs, the turns of "How you get here")
 */

/** The longest cycle looked for: this many cases in a row, then the first one again. */
const MAX_PERIOD = 4;
/** A loop runs at least this many rounds (and, for a single case that repeats, this many turns) ... */
const MIN_ROUNDS = 3;
const MIN_STEPS = 4;
/** ... in at least this part of the fights that start it. Two or three hits that knock a mon out are not a loop. */
const MIN_STAY = 0.5;
/** A move counts as run out for a way out when it is in this part of its fights, and for a round in nearly as many. */
const MOSTLY = 0.99;
const NEARLY = 0.95;

const minSteps = period => Math.max(MIN_STEPS, MIN_ROUNDS * period);

/** What makes two decision points the same turn of a loop: the case that acts, what it does, and the two mons. */
const turnKey = node => (node.case ? [node.case, node.action, node.me && node.me.mon, node.foe && node.foe.mon, Boolean(node.forced)].join('|') : null);

const targetOf = (index, edge) => (edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) || null : null);

const outcomesOf = (index, node) => (node.out || []).map(id => index.edges.get(id)).filter(Boolean);

/** The turns the likeliest outcomes lead through from here: the cycle to try. */
const likeliestKeys = (index, node, length) => {
  const keys = [];
  let at = node;
  while (at && turnKey(at) && keys.length < length) {
    keys.push(turnKey(at));
    const best = outcomesOf(index, at).filter(edge => targetOf(index, edge)).sort((left, right) => right.p - left.p)[0];
    at = best ? targetOf(index, best) : null;
  }
  return keys;
};

const add = (map, key, value) => map.set(key, (map.get(key) || 0) + value);

/**
 * The fights that start at `nodes`, followed for as long as they go round the cycle `keys`.
 * layers[k]: node id -> how many fights (a fraction of all fights) are there after k turns; exits: the outcomes that leave, with their share.
 */
const follow = (index, nodes, keys) => {
  const layers = [new Map(nodes.map(node => [node.id, node.p]))];
  const exits = [];
  for (let step = 0; layers[step].size; step++) {
    const next = new Map();
    for (const [id, mass] of layers[step]) {
      const from = index.nodes.get(id);
      for (const edge of outcomesOf(index, from)) {
        const p = from.p > 0 ? (mass * edge.p) / from.p : 0;
        if (!(p > 0)) continue;
        const target = targetOf(index, edge);
        if (target && target.step > from.step && turnKey(target) === keys[(step + 1) % keys.length]) add(next, target.id, p);
        else exits.push({ edge, target, p, steps: step + 1 });
      }
    }
    layers.push(next);
  }
  return { layers: layers.slice(0, -1), exits };
};

const massOf = layer => [...layer.values()].reduce((sum, p) => sum + p, 0);

const loopOf = (nodes, keys, layers, exits) => {
  const byRounds = new Map();
  for (const exit of exits) add(byRounds, Math.floor(exit.steps / keys.length), exit.p);
  const rounds = exits.length ? [...byRounds].sort((left, right) => right[1] - left[1])[0][0] : Math.floor(layers.length / keys.length);
  const start = [...nodes].sort((left, right) => right.p - left.p)[0];
  return { start, p: nodes.reduce((sum, node) => sum + node.p, 0), starts: nodes.length, keys, period: keys.length, rounds, layers, exits };
};

const CACHE = new WeakMap();

/**
 * The loop that starts at a decision point: {keys, period, rounds, layers, exits, start, p}, or null. `rounds` is how many full rounds the
 * most fights make before they leave.
 */
const loopFrom = (index, node) => {
  if (!CACHE.has(index)) CACHE.set(index, new Map());
  const known = CACHE.get(index);
  if (known.has(node.id)) return known.get(node.id);
  let loop = null;
  const likely = likeliestKeys(index, node, minSteps(MAX_PERIOD) + 1);
  for (let period = 1; period <= MAX_PERIOD && !loop; period++) {
    const need = minSteps(period);
    if (likely.length < need || likely.slice(0, need).some((key, position) => key !== likely[position % period])) continue;
    const keys = likely.slice(0, period);
    const { layers, exits } = follow(index, [node], keys);
    // `need` turns of the cycle were played: that many layers, the first one included
    if (layers.length < need || massOf(layers[need - 1]) < MIN_STAY * node.p) continue;
    loop = loopOf([node], keys, layers, exits);
  }
  known.set(node.id, loop);
  return loop;
};

/**
 * Several decision points where the same loop starts on the same step (they differ in what the loop does not care about: a berry used on the
 * bench, the AI's pick before) as one loop. `loops` come from loopFrom.
 */
const mergeLoops = (index, loops) => {
  if (loops.length < 2) return loops[0];
  const nodes = loops.map(loop => loop.start);
  const { layers, exits } = follow(index, nodes, loops[0].keys);
  return loopOf(nodes, loops[0].keys, layers, exits);
};

/** The heaviest decision point of a layer. */
const likeliestOf = (index, layer) => index.nodes.get([...layer].sort((left, right) => right[1] - left[1])[0][0]);

/** The moves out of PP in (nearly) all these fights that were not out when the loop started: [{name, move}]; `entries` are [node, share] pairs. */
const ranOut = (start, entries, least = MOSTLY) => {
  const total = entries.reduce((sum, entry) => sum + entry[1], 0);
  const out = [];
  for (const side of ['foe', 'me']) {
    const counts = new Map();
    for (const [node, p] of entries) {
      const mon = node && node[side];
      if (mon) for (const move of mon.dry || []) add(counts, `${mon.mon}|${mon.name}|${move}`, p);
    }
    for (const [key, p] of counts) {
      const [mon, name, move] = key.split('|');
      const before = start[side] && String(start[side].mon) === mon ? start[side].dry || [] : [];
      if (p >= least * total && !before.includes(move)) out.push({ name, move });
    }
  }
  return out;
};

/** One row per round: its turns, how many fights are still in the loop, what the foe uses, the HP of the likeliest fight as the round starts. */
const roundRows = (index, loop) => {
  const rows = [];
  const seen = new Set();
  for (let first = 0; first < loop.layers.length; first += loop.period) {
    const layers = loop.layers.slice(first, first + loop.period);
    const picks = new Map();
    let picked = 0;
    for (const layer of layers) {
      for (const [id, p] of layer) for (const pick of index.nodes.get(id).ai || []) {
        add(picks, pick.move, p * pick.p);
        picked += p * pick.p;
      }
    }
    const from = likeliestOf(index, layers[0]);
    const to = likeliestOf(index, layers[layers.length - 1]);
    const dry = layers.flatMap(layer => ranOut(loop.start, [...layer].map(([id, p]) => [index.nodes.get(id), p]), NEARLY));
    const news = dry.filter(entry => {
      const key = `${entry.name}|${entry.move}`;
      return !seen.has(key) && seen.add(key);
    });
    rows.push({
      round: first / loop.period + 1,
      turns: [from.turn, to.turn],
      p: massOf(layers[0]),
      node: from,
      // a round's moves as shares of its turns: a two-turn round shows both ("Bolt Beak 50%, Draco Meteor 49%")
      picks: [...picks].map(([move, p]) => ({ move, p: picked ? p / picked : 0 })).sort((left, right) => right.p - left.p),
      ranOut: news
    });
  }
  return rows;
};

/** The outcomes that leave a loop, together when the same case (or the same open spot, or the same end) comes next; likeliest first. */
const exitGroups = (index, loop) => {
  const groups = new Map();
  for (const exit of loop.exits) {
    const { target, edge } = exit;
    let key = `end:${edge.end}`;
    if (target) key = target.goal ? `goal:${target.goal}` : `case:${turnKey(target)}`;
    if (!groups.has(key)) groups.set(key, { key, p: 0, steps: [Infinity, 0], turns: [Infinity, 0], targets: new Map() });
    const group = groups.get(key);
    group.p += exit.p;
    group.steps = [Math.min(group.steps[0], exit.steps), Math.max(group.steps[1], exit.steps)];
    const turn = target ? target.turn : index.nodes.get(edge.from).turn;
    if (typeof turn === 'number') group.turns = [Math.min(group.turns[0], turn), Math.max(group.turns[1], turn)];
    // outcomes into one situation are one row, told by the likeliest of them; ends of the fight are told apart by their words
    const id = target ? target.id : `${edge.end}:${edge.text}`;
    const known = group.targets.get(id);
    if (!known) group.targets.set(id, { edge, target, p: exit.p, best: exit.p });
    else {
      known.p += exit.p;
      if (exit.p > known.best) Object.assign(known, { edge, best: exit.p });
    }
  }
  return [...groups.values()]
    .map(group => {
      const targets = [...group.targets.values()].sort((left, right) => right.p - left.p);
      return { ...group, targets, ranOut: ranOut(loop.start, targets.filter(entry => entry.target).map(entry => [entry.target, entry.p])) };
    })
    .sort((left, right) => right.p - left.p);
};

/** "Primarina ⇄ Torterra" for mons that switch into each other, else what is done in turn ("Protect → Toxic"). */
const cycleLabel = steps => {
  const names = steps.map(step => step.name);
  if (steps.length > 1 && steps.every(step => /^switch\s/i.test(step.action)) && new Set(names).size === names.length) return names.join(steps.length === 2 ? ' ⇄ ' : ' → ');
  return steps.map(step => step.action).join(' → ');
};

const loopLabel = (index, loop) =>
  cycleLabel(loop.layers.slice(0, loop.period).map(layer => {
    const node = likeliestOf(index, layer);
    return { name: node.me.name, action: node.action || '' };
  }));

/**
 * Runs of a repeating cycle in a list: [{from, to, period, rounds}], the items [from, to) being `rounds` full rounds. The first cycle from the
 * left wins, the shortest period that fits, and a cycle has at least two different items (a plain repeat is not one) unless `single`.
 */
const foldList = (items, same, { single = false } = {}) => {
  const folds = [];
  for (let from = 0; from < items.length; ) {
    let fold = null;
    for (let period = single ? 1 : 2; period <= MAX_PERIOD && !fold; period++) {
      let end = from + period;
      while (end < items.length && same(items[end], items[end - period])) end++;
      const rounds = Math.floor((end - from) / period);
      // (AAAA is not the cycle AA: without `single`, a plain repeat stays as it is)
      const varied = period === 1 || items.slice(from + 1, from + period).some(item => !same(item, items[from]));
      if (varied && rounds * period >= minSteps(period)) fold = { from, to: from + rounds * period, period, rounds };
    }
    if (fold) folds.push(fold);
    from = fold ? fold.to : from + 1;
  }
  return folds;
};

/** The loops among the turns of "How you get here", each with its label ("Primarina ⇄ Torterra") and its game turns. */
const foldTurns = turns => {
  const same = (left, right) => left.caseLine === right.caseLine && left.us.name === right.us.name && left.them.name === right.them.name && Boolean(left.forced) === Boolean(right.forced);
  return foldList(turns, same).map(fold => ({
    ...fold,
    label: cycleLabel(turns.slice(fold.from, fold.from + fold.period).map(turn => ({ name: turn.us.name, action: turn.action || `line ${turn.line === null || turn.line === undefined ? turn.caseLine : turn.line + 1}` }))),
    turns: [turns[fold.from].turn, turns[fold.to - 1].turn]
  }));
};

module.exports = { loopFrom, mergeLoops, roundRows, exitGroups, loopLabel, cycleLabel, foldList, foldTurns, turnKey, MIN_ROUNDS, MIN_STEPS, MAX_PERIOD };
