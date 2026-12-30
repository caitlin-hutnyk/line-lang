'use strict';

/*
 * Routes: how the fight gets to a situation. A route is the chain of decisions and events that leads there:
 * the plan line (or helper) that decided each step with our action, and between them the key events
 * (who fainted, who came in, the Eject Button, a flinch of ours, a crit, a berry).
 *
 *   line 13 Gust x2 -> Kubfu faints, Lopunny in -> line 15 Quick Attack -> Eject Button, Combusken in
 *   -> early_poliwhirl (called by line 17): line 26 switch Togedemaru -> line 27 Fake Out -> line 28 Spark -> Poliwhirl faints, Hitmontop in
 *
 * Many paths of the branch tree make the same route (the AI picked another move, a roll was a point higher), so the share
 * of a route is not that of the likeliest path into the situation. It comes from one forward pass over the tree (a DAG):
 * every node carries the routes that reach it with their mass, a step turns a route into a longer one, and routes
 * that come out the same (after repeats are folded: "x2") are added. A node keeps its likeliest routes only; the rest of its
 * mass is carried along as "other" so that shares still add up.
 *
 * A route is a summary of many paths, so each carries the likeliest concrete path that makes it (`rep`: the nodes and outcomes of the tree it
 * goes through). The panel lists that path turn by turn, with everything that happens on each turn (steps: tree.describeStep), because the
 * summary line alone does not say how the fight goes.
 *
 * Pure functions over the tree of `prove --tree --json` (schema line-tree/1); the line numbers a route names are lines of the
 * checked snapshot, and `lineOf` maps them to the document as it is now.
 */

const { foldList, foldTurns } = require('./loops');

const MAX_ROUTES_PER_NODE = 40;
const MAX_ROUTES_SHOWN = 3;
/** A route below this share of its situation is not worth a line, unless it is the only one. */
const MIN_ROUTE_SHARE = 0.01;
const OTHER = '*';

const BERRY = /^(.+?) (\S+ Berry)\b/;
const EJECT_BUTTON = /\[[^\]]*Eject Button[^\]]*\]/;

/** Is `name` one of our mons? (the trainer's mons follow ours in tree.names) */
const ourNameCheck = tree => {
  const ours = new Set((tree.names || []).slice(0, tree.ours || 0));
  return name => ours.has(name);
};

const countsOf = list => {
  const counts = new Map();
  for (const label of list) counts.set(label, (counts.get(label) || 0) + 1);
  return [...counts.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1));
};

/**
 * What happened on this edge that belongs in a route. Read from the structured fields where there are some (hits, deaths,
 * sends) and from the edge text for what has none (a flinch, a berry, the Eject Button).
 * @returns {{notes: {flinch: number, critMe: number, critFoe: number, berries: [string, number][]}, after: string[]}}
 *   notes: what happened during the step and is told after the action ("x2, one flinch"); after: what ends the step ("Kubfu faints, Lopunny in")
 */
const keyEvents = (tree, edge) => {
  const names = tree.names || [];
  const ours = tree.ours || 0;
  const isOurs = ourNameCheck(tree);
  const faintedOurs = new Set();
  const faintedTheirs = new Set();
  const sentIn = [];
  const berries = [];
  let flinch = 0;
  let critMe = 0;
  let critFoe = 0;

  for (const death of edge.deaths || []) faintedOurs.add(death.name || names[death.mon]);
  for (const hit of edge.hits || []) {
    if (hit.ko) (hit.target < ours ? faintedOurs : faintedTheirs).add(names[hit.target]);
    if (hit.crit) {
      if (hit.by < ours) critMe++;
      else critFoe++;
    }
  }
  const text = String(edge.text || '');
  for (const segment of text.split(';').map(part => part.trim()).filter(Boolean)) {
    let match;
    if ((match = /^(.+) faints$/.exec(segment))) (isOurs(match[1]) ? faintedOurs : faintedTheirs).add(match[1]);
    else if ((match = /^(.+) flinches$/.exec(segment))) {
      if (isOurs(match[1])) flinch++;
    } else if ((match = /^(.+) comes in$/.exec(segment))) {
      if (!isOurs(match[1])) sentIn.push(match[1]);
    } else if ((match = BERRY.exec(segment))) berries.push(isOurs(match[1]) ? match[2] : `their ${match[2]}`);
  }
  for (const send of edge.sends || []) sentIn.push(send.name || names[send.mon]);

  const after = [];
  if (EJECT_BUTTON.test(text)) after.push('Eject Button');
  for (const name of faintedOurs) after.push(`${name} faints`);
  for (const name of faintedTheirs) after.push(`${name} faints`);
  for (const name of new Set(sentIn)) after.push(`${name} in`);
  return { notes: { flinch, critMe, critFoe, berries: countsOf(berries) }, after };
};

/** The step an edge is: what decided at its node and what came of it. */
const stepFor = (tree, node, edge) => {
  const { notes, after } = keyEvents(tree, edge);
  return {
    decider: { line: node.case || null, helper: node.helper || null, via: node.via || null, action: node.action || '', forced: Boolean(node.forced) },
    notes,
    after
  };
};

const mergeNotes = (left, right) => ({
  flinch: left.flinch + right.flinch,
  critMe: left.critMe + right.critMe,
  critFoe: left.critFoe + right.critFoe,
  berries: countsOf([...left.berries, ...right.berries].flatMap(([label, count]) => Array(count).fill(label)))
});

/** Can this step carry on the run `item` (the same line deciding the same action, and nothing ended the last step)? */
const continuesRun = (item, step) =>
  item.after.length === 0 &&
  item.line === step.decider.line &&
  item.helper === step.decider.helper &&
  item.action === step.decider.action &&
  item.forced === step.decider.forced &&
  (step.decider.via === null || step.decider.via === item.via);

/** The route (a list of runs, each "line L does A, n times") with one more step. Repeats fold into the last run. */
const extendRoute = (route, step) => {
  const last = route[route.length - 1];
  if (last && continuesRun(last, step)) {
    return [...route.slice(0, -1), { ...last, count: last.count + 1, notes: mergeNotes(last.notes, step.notes), after: step.after }];
  }
  return [...route, { ...step.decider, count: 1, notes: step.notes, after: step.after }];
};

const routeKey = route => JSON.stringify(route);

/** Likeliest routes of a node; the rest of the mass becomes one "other" entry that no longer says how it got there. */
const prune = entries => {
  if (entries.length <= MAX_ROUTES_PER_NODE) return entries;
  const sorted = [...entries].sort((left, right) => right.mass - left.mass);
  const kept = sorted.slice(0, MAX_ROUTES_PER_NODE - 1);
  const others = sorted.slice(MAX_ROUTES_PER_NODE - 1);
  const otherMass = others.reduce((sum, entry) => sum + entry.mass, 0);
  const existing = kept.find(entry => entry.route === null);
  if (existing) existing.mass += otherMass;
  else kept.push({ key: OTHER, route: null, mass: otherMass, rep: null, repMass: 0 });
  return kept;
};

const CACHE = new WeakMap();

/**
 * One forward pass over the tree. Returns, for each goal node (a situation no case covers), the routes that reach it
 * with their mass (fractions of all fights), likeliest first.
 * @param {{tree: object, nodes: Map, edges: Map}} index  from tree.indexTree
 * @returns {Map<string, {key: string, route: object[]|null, mass: number}[]>}
 */
/** Where computeRouteMaps keeps the ways to a death: under its outcome (the turn it happens on is their last one). */
const deathKey = edgeId => `death:${edgeId}`;

const computeRouteMaps = index => {
  const cached = CACHE.get(index.tree);
  if (cached) return cached;
  const { tree } = index;
  const result = new Map();
  CACHE.set(index.tree, result);
  const root = tree.nodes[0];
  if (!root) return result;

  const pending = new Map(tree.nodes.map(node => [node.id, 0]));
  for (const edge of tree.edges || []) if (edge.end === 'turn' && pending.has(edge.to)) pending.set(edge.to, pending.get(edge.to) + 1);

  const arriving = new Map([[root.id, new Map([[routeKey([]), { key: routeKey([]), route: [], mass: root.p, rep: null, repMass: root.p }]])]]);
  const queue = tree.nodes.filter(node => pending.get(node.id) === 0);

  while (queue.length) {
    const node = queue.shift();
    const entries = prune([...(arriving.get(node.id) || new Map()).values()]);
    arriving.delete(node.id);
    if (node.goal) result.set(node.id, entries.sort((left, right) => right.mass - left.mass));
    for (const edgeId of node.out || []) {
      const edge = index.edges.get(edgeId);
      if (!edge) continue;
      const goesOn = edge.end === 'turn' && index.nodes.has(edge.to);
      const kills = Boolean(edge.deaths && edge.deaths.length);
      if (!goesOn && !kills) continue;
      const fraction = node.p > 0 ? edge.p / node.p : 0;
      const step = stepFor(tree, node, edge);
      if (kills) {
        result.set(deathKey(edge.id), entries.filter(entry => entry.route !== null && entry.mass * fraction > 0).map(entry => {
          const route = extendRoute(entry.route, step);
          return { key: routeKey(route), route, mass: entry.mass * fraction, rep: { node, edge, prev: entry.rep }, repMass: entry.repMass * fraction };
        }));
      }
      if (!goesOn) continue;
      if (!arriving.has(edge.to)) arriving.set(edge.to, new Map());
      const target = arriving.get(edge.to);
      for (const entry of entries) {
        const mass = entry.mass * fraction;
        if (!(mass > 0)) continue;
        const route = entry.route === null ? null : extendRoute(entry.route, step);
        const key = route === null ? OTHER : routeKey(route);
        // the likeliest single path of this route: a list of (node, outcome) links, shared between the routes that continue it
        const repMass = route === null ? 0 : entry.repMass * fraction;
        const rep = route === null ? null : { node, edge, prev: entry.rep };
        const known = target.get(key);
        if (known) {
          known.mass += mass;
          if (repMass > known.repMass) {
            known.rep = rep;
            known.repMass = repMass;
          }
        } else target.set(key, { key, route, mass, rep, repMass });
      }
      pending.set(edge.to, pending.get(edge.to) - 1);
      if (pending.get(edge.to) === 0) queue.push(index.nodes.get(edge.to));
    }
  }
  return result;
};

/* ---------- to words ---------- */

const linePiece = (snapshotLine, lineOf) => {
  const line = lineOf(snapshotLine);
  return line >= 0 ? { text: `line ${line + 1}`, line } : { text: `line ${snapshotLine}` };
};

const noteWords = notes => {
  const words = [];
  if (notes.flinch) words.push(notes.flinch === 1 ? 'one flinch' : `${notes.flinch} flinches`);
  if (notes.critMe) words.push(notes.critMe === 1 ? 'our crit' : `our crit x${notes.critMe}`);
  if (notes.critFoe) words.push(notes.critFoe === 1 ? 'their crit' : `their crit x${notes.critFoe}`);
  for (const [label, count] of notes.berries) words.push(count === 1 ? label : `${label} x${count}`);
  return words;
};

/** Runs that belong together: the top level, or one helper (a new call of the helper starts a new segment). */
const segmentsOf = route => {
  const segments = [];
  for (const item of route) {
    const last = segments[segments.length - 1];
    const startsNew = !last || last.helper !== item.helper || (item.helper !== null && item.via !== null && item.via !== last.via);
    if (startsNew) segments.push({ helper: item.helper, via: item.via, items: [item] });
    else last.items.push(item);
  }
  return segments;
};

const segmentPieces = (segment, isFirst, lineOf) => {
  const pieces = isFirst ? [] : [{ text: '-> ' }];
  if (segment.helper) {
    pieces.push({ text: segment.helper });
    if (segment.via) pieces.push({ text: ' (called by ' }, linePiece(segment.via, lineOf), { text: ')' });
    pieces.push({ text: ': ' });
  }
  let started = false;
  const add = (...added) => {
    if (started) pieces.push({ text: ' -> ' });
    pieces.push(...added);
    started = true;
  };
  const wordsOf = notes => noteWords(notes).map(word => `, ${word}`).join('');
  const stepPieces = item => [linePiece(item.line, lineOf), { text: ` ${item.action}${item.count > 1 ? ` x${item.count}` : ''}` }];
  // a stall: "(line 18 switch Torterra -> line 19 switch Primarina) x10", its crits and berries together after it
  const { items } = segment;
  const folds = foldList(items, (left, right) => !left.after.length && !right.after.length && left.line === right.line && left.action === right.action && left.count === right.count);
  for (let position = 0; position < items.length; ) {
    const fold = folds.find(entry => entry.from === position);
    if (fold) {
      const cycle = items.slice(position, position + fold.period).flatMap((item, k) => [...(k ? [{ text: ' -> ' }] : []), ...stepPieces(item)]);
      add({ text: '(' }, ...cycle, { text: `) x${fold.rounds}${wordsOf(items.slice(position, fold.to).map(item => item.notes).reduce(mergeNotes))}` });
      position = fold.to;
      continue;
    }
    const item = items[position++];
    const [where, what] = stepPieces(item);
    add(where, { text: `${what.text}${wordsOf(item.notes)}` });
    if (item.after.length) add({ text: item.after.join(', ') });
  }
  return pieces;
};

/**
 * A route as lines of pieces: {text} or {text, line} (a link to the 0-based document line). The first line is the top level;
 * each helper the route goes through gets a line of its own, named and with the line that called it.
 */
const percentText = share => {
  const percent = 100 * share;
  if (percent >= 1) return `${Math.round(percent)}%`;
  if (percent >= 0.1) return `${percent.toFixed(1)}%`;
  return '<0.1%';
};

/** Do two HP spans lists ([mon, lo, hi]) agree on every mon both name? (no spans on either side: they do) */
const spansMeet = (ends, starts) => (ends || []).every(([mon, lo, hi]) => (starts || []).every(([other, from, to]) => other !== mon || (lo <= to && from <= hi)));

/**
 * The way each edge of a path goes (2026-12-20). An edge holds every way between two situations: Bullet Punch 67-79 and its crit 100-118 both
 * leave Arcanine in the 97-148 box, and the edge text is the likeliest of them. When the next turn of the path only happens from part of
 * that box (a crit that kills only at <= 112 HP), the turn before must show the way that leaves the mon there: the crit. Backwards over the
 * chain, each edge keeps its likeliest replayed way (edge.paths[] with text) whose end HP meets where the next chosen way starts; its usual
 * text when that one does, or when none does or the tree has no ways (an older tree).
 * @returns {Array<object>} per link: the edge to describe (the edge itself, or a copy with that way's text, events and probability)
 */
const waysOf = chain => {
  const out = new Array(chain.length);
  let starts = null;
  for (let k = chain.length - 1; k >= 0; k--) {
    const edge = chain[k].edge || {};
    const ways = (Array.isArray(edge.paths) ? edge.paths : []).filter(way => typeof way.text === 'string');
    const usual = ways.find(way => way.text === edge.text) || ways[0] || null;
    let way = usual;
    if (starts && usual && !spansMeet(usual.hp, starts)) way = ways.filter(other => spansMeet(other.hp, starts)).sort((a, b) => b.p - a.p)[0] || usual;
    out[k] = way && way !== usual ? { ...edge, text: way.text, events: way.events || edge.events, p: way.p, hp: way.hp } : edge;
    starts = way ? way.from : null;
  }
  return out;
};

/** The HP the way an edge is told with leaves the mons at. */
const endOf = edge => edge.hp || ((edge.paths || []).find(way => way.text === edge.text) || {}).hp || null;

/**
 * How likely an outcome is for the fight being told: among the ways out of the decision point that start where the turn before left the mons. A
 * decision point also stands for fights that got there with other HP, and against all of them a turn would repeat the odds of the one before (the
 * grunt sends Eelektross only after a crit: 5% of the fights at that point, and every one of those that took the crit).
 * @returns {{all: number, this: number}|null}  null when the tree does not say where its ways start
 */
const chanceFrom = (outs, edge, chosen, starts) => {
  if (!starts) return null;
  const massOf = (out, only = null) =>
    (out.paths || []).filter(way => way.from && (!only || way.text === only) && spansMeet(way.from, starts)).reduce((sum, way) => sum + way.p, 0);
  const own = massOf(edge, chosen === edge ? null : chosen.text);
  const met = outs.reduce((sum, out) => sum + massOf(out), 0);
  // what the tree does not detail (rarer branches, rolled up) starts anywhere: the same part of it is taken as of the ways it does
  const detailed = outs.reduce((sum, out) => sum + (out.paths || []).filter(way => way.from).reduce((total, way) => total + way.p, 0), 0);
  const total = outs.reduce((sum, out) => sum + out.p, 0);
  return own > 0 ? { all: (met * Math.max(total, detailed)) / detailed, this: own } : null;
};

const describeRoute = (route, share, lineOf, rep = null, repShare = 0, index = null) => {
  const describeStep = index && index.describeStep;
  const segments = segmentsOf(route);
  const lines = segments.map((segment, position) => segmentPieces(segment, position === 0, lineOf));
  const percent = 100 * share;
  let shareText = '<1%';
  if (percent >= 1) shareText = `${Math.round(percent)}%`;
  // the likeliest concrete path, turn by turn (oldest first); a tree reader without describeStep gets no turns
  const chain = [];
  for (let link = rep; link; link = link.prev) chain.push(link);
  chain.reverse();
  const edges = describeStep ? waysOf(chain) : [];
  // a turn after a way that is not its edge's usual one starts from that way's HP (97-115 after the crit, not the edge's 97-148)
  const narrowed = (node, ends) => {
    if (!ends) return node;
    const side = mon => {
      const span = mon && Array.isArray(mon.hp) ? ends.find(([index]) => index === mon.mon) : null;
      return span ? { ...mon, hp: [Math.max(mon.hp[0], span[1]), Math.min(mon.hp[1], span[2])] } : mon;
    };
    return { ...node, me: side(node.me), foe: side(node.foe) };
  };
  const told = (link, k) => {
    const node = k > 0 && edges[k - 1] !== chain[k - 1].edge ? narrowed(link.node, edges[k - 1].hp) : link.node;
    const odds = k > 0 ? chanceFrom((link.node.out || []).map(id => index.edges.get(id)).filter(Boolean), link.edge, edges[k], endOf(edges[k - 1])) : null;
    return odds ? describeStep({ ...node, p: odds.all }, { ...edges[k], p: odds.this }, lineOf) : describeStep(node, edges[k], lineOf);
  };
  const turns = describeStep ? chain.map(told) : [];
  // a decision point stands for fights that reach it on different turns, and carries the commonest one's number; this is one fight, so its turns
  // are counted: a send-in is still the turn before it, and a gauntlet's next fight starts over
  for (let k = 1; k < turns.length; k++) if (chain[k].node.fight === chain[k - 1].node.fight) turns[k].turn = turns[k - 1].turn + (chain[k].node.forced ? 0 : 1);
  // that path is then the one with those ways: its share shrinks by each way's part of its edge
  for (let k = 0; k < edges.length; k++) if (edges[k] !== chain[k].edge && chain[k].edge.p > 0) repShare *= edges[k].p / chain[k].edge.p;
  return {
    share,
    shareText,
    steps: route.reduce((sum, item) => sum + item.count, 0),
    lines,
    summary: lines.map(pieces => pieces.map(piece => piece.text).join('')).join('\n'),
    turns,
    folds: foldTurns(turns),
    // how likely that one path is, of everything that reaches the situation
    pathShare: repShare,
    pathShareText: percentText(repShare)
  };
};

const describeEntries = (entries, lineOf, index = null) => {
  const total = entries.reduce((sum, entry) => sum + entry.mass, 0);
  if (!(total > 0)) return [];
  return entries
    .filter(entry => entry.route !== null && entry.route.length > 0)
    .sort((left, right) => right.mass - left.mass)
    .slice(0, MAX_ROUTES_SHOWN)
    .filter((entry, position) => position === 0 || entry.mass / total >= MIN_ROUTE_SHARE)
    .map(entry => describeRoute(entry.route, entry.mass / total, lineOf, entry.rep, entry.repMass / total, index));
};

/** Several lists of ways (the nodes of a goal, the turns of a death) as one: the same way in two of them is counted together. */
const describeMergedRoutes = (lists, lineOf, index) => {
  const merged = new Map();
  for (const entry of lists.flat()) {
    const known = merged.get(entry.key);
    if (!known) merged.set(entry.key, { ...entry });
    else {
      known.mass += entry.mass;
      if (entry.repMass > known.repMass) {
        known.rep = entry.rep;
        known.repMass = entry.repMass;
      }
    }
  }
  return describeEntries([...merged.values()], lineOf, index);
};


/** How the fight gets to several goals together (the nodes of all of them): the likeliest routes with their share of those goals, up to three. */
const describeGoalsRoutes = (index, goals, lineOf) => {
  const maps = computeRouteMaps(index);
  return describeMergedRoutes(goals.flatMap(goal => (goal.nodes || []).map(id => maps.get(id) || [])), lineOf, index);
};

/** How the fight gets to a goal (all its nodes together): the likeliest routes with their share of the goal, up to three. */
const describeGoalRoutes = (index, goal, lineOf) => describeGoalsRoutes(index, [goal], lineOf);

module.exports = { computeRouteMaps, describeMergedRoutes, deathKey, describeGoalRoutes, describeGoalsRoutes, describeRoute, keyEvents, stepFor, extendRoute, waysOf, spansMeet, MAX_ROUTES_PER_NODE };
