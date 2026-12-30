'use strict';

/*
 * The flowchart of the infoview: the branch tree as boxes you click through. The tree keeps situations apart that differ in a few HP; here
 * they are one box per plan line and matchup, the turns that repeat it are folded into it (a stall is one box too), and a box has one
 * branch per next box. Only the path the user clicked is built: `path` is the list of branch keys taken from the first turn.
 *
 * A box is a set of tree nodes with the share of the fights on this path that are at each: Map(node id -> p). Percentages of a box's branches
 * are of the fights that come into that box, so they add up to 100%; fights the tree has no outcome for count as "too rare to follow".
 */

const { asContext, describeNode, hpText } = require('./tree');
const { loopFrom, loopLabel, turnKey } = require('./loops');

/** Branches drawn next to each other; when there are more, the last one stands for the rest and opens into them. */
const MAX_BRANCHES = 3;
const MORE = 'more';
/** An event is worth a word on a branch when most of its fights have it and most of the others do not. */
const TELLING = 0.8;
const ELSEWHERE = 0.4;
/** Fights of a box the tree has no outcome for (a trimmed tree, lost odds): from this part of them on they are a branch of their own. */
const MISSING = 0.001;
const MAX_REASONS = 2;
/** "Brawly sends Lopunny": the box says who is in. */
const SEND_IN = / sends? /;
/** "Likeliest line" stops here at the latest. */
const MAX_FOLLOW = 200;

/** A percentage as short as it can be: a box is read at a glance ("75%", "6.6%", "<0.1%"). */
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

const outcomesOf = (index, node) => (node.out || []).map(id => index.edges.get(id)).filter(Boolean);
const targetOf = (index, edge) => (edge.end === 'turn' && edge.to ? index.nodes.get(edge.to) || null : null);

/** What makes two situations the same box; without line numbers, so a path survives an edit above the case. */
const boxKey = (index, node) => {
  const entry = node.case ? index.casesByLine.get(node.case) : null;
  const mons = `${node.me && node.me.name}|${node.foe && node.foe.name}|${node.forced ? 'send' : ''}`;
  if (node.goal) return `goal|${mons}|${(node.decided && node.decided.line) || ''}`;
  return `case|${mons}|${node.action || ''}|${entry ? entry.text : ''}|${entry && entry.helper ? entry.helper : ''}`;
};

const branchKeyOf = (index, edge) => {
  const target = targetOf(index, edge);
  if (!target) return `end|${edge.end}`;
  return boxKey(index, target);
};

/** The likeliest node of a box. */
const mainNode = (index, nodes) => index.nodes.get([...nodes].sort((left, right) => right[1] - left[1])[0][0]);

/**
 * The fights that enter a box, followed for as long as they stay in it: `inside` has every node they pass (its share of fights), `exits` the
 * outcomes that leave it.
 */
const walkBox = (index, entries) => {
  const start = mainNode(index, entries);
  const loop = start.goal ? null : loopFrom(index, start);
  // a cycle of several cases is one box: any of its turns keeps the fight inside
  const keys = new Set(loop && loop.period > 1 ? loop.keys : [turnKey(start)]);
  const inside = new Map(entries);
  const exits = [];
  const waiting = new Set(entries.keys());
  while (waiting.size) {
    // steps only go up, so a node is complete once no earlier one is waiting
    const id = [...waiting].reduce((best, other) => (index.nodes.get(other).step < index.nodes.get(best).step ? other : best));
    waiting.delete(id);
    const node = index.nodes.get(id);
    const mass = inside.get(id);
    for (const edge of outcomesOf(index, node)) {
      const p = node.p > 0 ? (mass * edge.p) / node.p : 0;
      if (!(p > 0)) continue;
      const target = targetOf(index, edge);
      if (target && !target.goal && target.step > node.step && keys.has(turnKey(target))) {
        add(inside, target.id, p);
        waiting.add(target.id);
      } else exits.push({ edge, target, p });
    }
  }
  return { start, loop: loop && loop.period > 1 ? loop : null, inside, exits };
};

const spanOf = values => [Math.min(...values), Math.max(...values)];
const spanText = ([low, high]) => (low === high ? String(low) : `${low}-${high}`);

/** One side over all situations of a box: the name and the range of its HP. */
const sideOf = (index, nodes, side) => {
  const all = nodes.map(node => node[side]).filter(entry => entry && entry.hp);
  if (!all.length) return { name: '', hp: '' };
  const max = all[0].max || (index.tree.maxhp && index.tree.maxhp[all[0].mon]) || 0;
  return { name: all[0].name, hp: hpText([Math.min(...all.map(entry => entry.hp[0])), Math.max(...all.map(entry => entry.hp[1]))], max) };
};

/** "if flinched" of "Masquerain vs Kubfu if flinched -> Bubble Beam": what tells two boxes with the same mons apart. */
const conditionOf = text => {
  const match = /\sif\s+(.+?)\s*->/i.exec(String(text || ''));
  return match ? `if ${match[1]}` : '';
};

/** The words every box and branch shares: who is in, what the plan does, and the line that says so. */
const describeBox = (index, entries, context) => {
  const start = mainNode(index, entries);
  const nodes = [...entries.keys()].map(id => index.nodes.get(id));
  const node = describeNode(index, start, context);
  const loop = start.goal ? null : loopFrom(index, start);
  const cycle = loop && loop.period > 1 ? loop : null;
  let kind = 'case';
  if (start.goal) kind = node.planned ? 'planned' : 'goal';
  const entry = start.case ? index.casesByLine.get(start.case) : null;
  const line = kind === 'planned' ? node.planned.line : node.line;
  return {
    kind,
    us: sideOf(index, nodes, 'me'),
    them: sideOf(index, nodes, 'foe'),
    action: cycle ? loopLabel(index, cycle) : start.goal ? '' : node.action,
    loop: Boolean(cycle),
    condition: cycle || !entry ? '' : conditionOf(entry.text),
    line,
    blocked: node.blocked ? node.blocked.why : ''
  };
};

/** Deaths on the way into a branch, and the events that tell it from the others. */
const reasonsOf = (exits, others) => {
  const total = sum(exits.map(exit => exit.p));
  const rest = sum(others.map(exit => exit.p));
  const deaths = new Map();
  const faints = new Map();
  const events = new Map();
  for (const { edge, p } of exits) {
    for (const death of edge.deaths || []) add(deaths, `${death.name}|${death.sack ? 'sack' : ''}`, p);
    for (const name of new Set((edge.hits || []).filter(hit => hit.ko).map(hit => hit.target))) add(faints, name, p);
    for (const event of new Set((edge.events || []).map(String))) add(events, event, p);
  }
  const elsewhere = new Map();
  for (const { edge, p } of others) for (const event of new Set((edge.events || []).map(String))) add(elsewhere, event, p);
  return {
    deaths: [...deaths].map(([key, p]) => {
      const [mon, sack] = key.split('|');
      return { mon, sack: sack === 'sack', always: p >= TELLING * total, pText: shortPercent(p / total) };
    }),
    faints: [...faints].filter(([, p]) => p >= TELLING * total).map(([mon]) => mon),
    events: [...events]
      .filter(([event, p]) => !SEND_IN.test(event) && p >= TELLING * total && rest > 0 && (elsewhere.get(event) || 0) < ELSEWHERE * rest)
      .sort((left, right) => right[1] - left[1])
      .slice(0, MAX_REASONS)
      .map(([event]) => event)
  };
};

/** The exits of a box, one group per next box, the likeliest first ("not followed" last: it is not something that happens in the fight). */
const groupExits = (index, exits) => {
  const groups = new Map();
  for (const exit of exits) {
    const key = branchKeyOf(index, exit.edge);
    if (!groups.has(key)) groups.set(key, { key, p: 0, end: exit.target ? null : exit.edge.end, exits: [], entries: new Map() });
    const group = groups.get(key);
    group.p += exit.p;
    group.exits.push(exit);
    if (exit.target) add(group.entries, exit.target.id, exit.p);
  }
  const last = group => (group.end === 'cut' ? 1 : 0);
  return [...groups.values()].sort((left, right) => last(left) - last(right) || right.p - left.p);
};

const describeBranch = (index, group, exits, total, context) => {
  const others = exits.filter(exit => !group.exits.includes(exit));
  const { deaths, faints, events } = reasonsOf(group.exits, others);
  const names = index.tree.names || [];
  const ours = index.tree.ours === undefined ? 6 : index.tree.ours;
  const box = group.end ? { kind: group.end, us: null, them: null, action: '', loop: false, line: null, blocked: '' } : describeBox(index, group.entries, context);
  return {
    ...box,
    key: group.key,
    p: total > 0 ? group.p / total : 0,
    pText: shortPercent(total > 0 ? group.p / total : 0),
    deaths,
    foeFaints: faints.filter(mon => mon >= ours).map(mon => names[mon]).filter(Boolean),
    events,
    opens: box.kind === 'case'
  };
};

/** The branches drawn under a box: at most MAX_BRANCHES, the last one standing for the rest when there are more. */
const shownBranches = (groups, describe, total) => {
  if (groups.length <= MAX_BRANCHES) return { branches: groups.map(describe), rest: [] };
  const rest = groups.slice(MAX_BRANCHES - 1);
  const p = total > 0 ? sum(rest.map(group => group.p)) / total : 0;
  const deaths = rest.some(group => group.exits.some(exit => (exit.edge.deaths || []).some(death => !death.sack)));
  return { branches: [...groups.slice(0, MAX_BRANCHES - 1).map(describe), { kind: MORE, key: MORE, p, pText: shortPercent(p), count: rest.length, withDeath: deaths, opens: true }], rest };
};

/** The likeliest branch of the open box, when it goes on to another box; null where the likeliest thing is that the plan or the fight ends. */
const likeliestBranch = level => {
  const best = [...level.branches].filter(branch => branch.kind !== MORE).sort((left, right) => right.p - left.p)[0];
  return best && best.opens ? best : null;
};

/**
 * The flowchart along a path of clicks.
 * @param {object} index  indexTree(tree)
 * @param {string[]} path  the keys of the branches taken, from the first turn; the part that no longer exists is dropped
 * @returns {{levels: object[], path: string[], goesOn: boolean}|null}  goesOn: the likeliest branch leads to another box;  levels: the boxes from the first turn to the one that is open; the last one's
 *   `branches` are the ones to click; the others say which branch was taken (`took`) and how many were not (`others`)
 */
const describeFlow = (index, path = [], contextLike = new Set()) => {
  if (!index.root) return null;
  const context = asContext(contextLike);
  const levels = [];
  const taken = [];
  let entries = new Map([[index.root.id, index.root.p]]);
  let steps = 0;
  while (entries) {
    const { inside, exits, loop } = walkBox(index, entries);
    const reached = sum(entries.values());
    const missing = reached - sum(exits.map(exit => exit.p));
    if (missing > MISSING * reached && !mainNode(index, entries).goal) exits.push({ edge: { end: 'cut' }, target: null, p: missing });
    const total = sum(exits.map(exit => exit.p));
    const nodes = [...inside.keys()].map(id => index.nodes.get(id));
    const node = describeNode(index, mainNode(index, entries), context);
    const turns = spanOf(nodes.map(other => other.turn));
    const level = {
      ...describeBox(index, entries, context),
      turns: spanText(turns),
      rounds: loop ? loop.rounds : 0,
      pText: shortPercent(reached),
      ai: loop ? [] : node.ai.filter(pick => pick.percent > 0).slice(0, 4),
      depth: taken.length
    };
    levels.push(level);
    let groups = groupExits(index, exits);
    const describe = group => describeBranch(index, group, exits, total, context);
    entries = null;
    // "more" opens into the rest of the same box's branches: a level of its own, the percentages stay those of the box
    for (let turning = true; turning; ) {
      turning = false;
      const at = levels[levels.length - 1];
      const { branches, rest } = shownBranches(groups, describe, total);
      at.branches = branches;
      const key = path[steps];
      if (key === undefined || steps >= MAX_FOLLOW) break;
      const branch = branches.find(entry => entry.key === key && entry.opens);
      if (!branch) break;
      steps++;
      taken.push(key);
      at.took = branch;
      at.others = branches.length - 1 + (rest.length && key !== MORE ? rest.length - 1 : 0);
      at.branches = [];
      if (key === MORE) {
        levels.push({ kind: MORE, count: branch.count, pText: branch.pText, depth: taken.length });
        groups = rest;
        turning = true;
      } else entries = groups.find(group => group.key === key).entries;
    }
  }
  return { levels, path: taken, goesOn: Boolean(likeliestBranch(levels[levels.length - 1])) };
};

/** The path that goes on from `path` with the likeliest branch each time, to the end of the fight (or to where the plan stops). */
const likeliestPath = (index, path = []) => {
  const from = describeFlow(index, path);
  if (!from) return [];
  const keys = [...from.path];
  let level = from.levels[from.levels.length - 1];
  while (keys.length < MAX_FOLLOW) {
    const best = likeliestBranch(level);
    if (!best) break;
    keys.push(best.key);
    const next = describeFlow(index, keys);
    if (next.path.length < keys.length) return next.path;
    level = next.levels[next.levels.length - 1];
  }
  return keys;
};

module.exports = { describeFlow, shortPercent, likeliestPath, MAX_BRANCHES, MORE };
