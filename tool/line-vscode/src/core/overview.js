'use strict';

/*
 * The overview of a plan: the branch tree told as the fight goes, one block per enemy mon in the order they mostly come in, with nothing to open.
 * A block has what the plan normally does (the likeliest way through that enemy, over every way the fight gets to it), and one line for each
 * thing that can go differently and matters: another case that acts in enough fights, a death, a spot without a plan. The rest is a count.
 */

const { loopFrom, turnKey } = require('./loops');

/** A case off the main line, and a spot without a plan, get a line from this part of all fights on; a death from a smaller one. */
const MIN_CASE = 0.01;
const MIN_DEATH = 0.001;
/** An enemy that comes in in fewer fights than this is part of the rest. */
const MIN_FOE = 0.01;
/** The tree does not draw the rarest ways on; an enemy says its share of fights only when it is short by more than those (up to this part). */
const MAX_UNDRAWN = 0.05;
/** An event is the reason for a line when most of its fights have it and most of the others do not. */
const TELLING = 0.8;
const ELSEWHERE = 0.4;
const MAX_STEPS = 60;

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

/** The fights that enter a box (a case that acts, its repeats folded in) followed to the outcomes that leave it. */
const leaveBox = (index, entries) => {
  const start = index.nodes.get(largest(entries)[0]);
  const loop = loopFrom(index, start);
  const keys = new Set(loop && loop.period > 1 ? loop.keys : [turnKey(start)]);
  const inside = new Map(entries);
  // how many turns the fights at a node have been in the box, and those that leave it (a send-in is not a turn of its own)
  const turnOf = node => (node.forced ? 0 : 1);
  const spent = new Map([...entries].map(([id, p]) => [id, new Map([[turnOf(index.nodes.get(id)), p]])]));
  const stayed = new Map();
  const waiting = new Set(entries.keys());
  const exits = [];
  while (waiting.size) {
    // steps only go up: a node is complete once no earlier one is waiting
    const id = [...waiting].reduce((best, other) => (index.nodes.get(other).step < index.nodes.get(best).step ? other : best));
    waiting.delete(id);
    const node = index.nodes.get(id);
    for (const edge of outcomesOf(index, node)) {
      const p = node.p > 0 ? (inside.get(id) * edge.p) / node.p : 0;
      const target = targetOf(index, edge);
      if (target && !target.goal && target.step > node.step && keys.has(turnKey(target))) {
        add(inside, target.id, p);
        waiting.add(target.id);
        if (!spent.has(target.id)) spent.set(target.id, new Map());
        for (const [turns, mass] of spent.get(id)) add(spent.get(target.id), turns + turnOf(target), (mass * edge.p) / node.p);
      } else {
        exits.push({ edge, target, p });
        for (const [turns, mass] of spent.get(id)) add(stayed, turns, node.p > 0 ? (mass * edge.p) / node.p : 0);
      }
    }
  }
  return { start, cycle: loop && loop.period > 1 ? loop : null, inside, exits, stayed };
};

/** "8", "2-4": how many turns a stay mostly takes (without the tenth at either end); null for one that is mostly over in one turn. */
const turnsText = stayed => {
  const total = sum(stayed.values());
  const at = part => {
    let seen = 0;
    for (const [turns, p] of [...stayed].sort((left, right) => left[0] - right[0])) if ((seen += p) >= part * total - 1e-12) return turns;
    return 0;
  };
  if (!(total > 0) || at(0.5) < 2) return null;
  const [low, high] = [at(0.1), at(0.9)];
  return low === high ? String(low) : `${low}-${high}`;
};

/**
 * What a stay waits for, when that is a move of the foe running out of PP: the case that repeats asks for it ("if foe Blizzard left", "foe
 * Blizzard 3+ left"), or the case that ends it asks for its end ("if no foe Blizzard left").
 */
const untilText = (index, nodes, next) => {
  const conditionOf = node => {
    const text = (index.casesByLine.get(node.case) || {}).text;
    // a foe the case names can stand for `foe`
    return whenOf(text, node.me.name, node.foe.name).condition.split(/\s*,\s*|\s+and\s+/).map(part => part.replace(new RegExp(`^(no )?${node.foe.name.replace(/[^\w ]/g, '\\$&')} `, 'i'), '$1foe '));
  };
  for (const part of nodes.flatMap(conditionOf)) {
    const match = /^foe (.+?)(?: (\d+)\+)? left$/i.exec(part);
    if (match && !/ \d+(-\d+)?$/.test(match[1])) return Number(match[2]) > 1 ? `until ${match[1]} has ${match[2] - 1} PP left` : `until ${match[1]} runs out`;
  }
  for (const part of next ? conditionOf(next) : []) {
    const match = /^no foe (.+) left$/i.exec(part) || /^foe (.+) 0 left$/i.exec(part);
    if (match) return `until ${match[1]} runs out`;
  }
  return '';
};

/**
 * What the plan normally does while an enemy is in, along the likeliest way: {nodes, turns, until, swap}, a node per case that acts. `swap`: the
 * nodes take turns switching into each other (a stall), one entry for all of them.
 */
const mainSteps = (index, foe, entering) => {
  const steps = [];
  let entries = null;
  const firsts = new Map();
  for (const [id, p] of entering) add(firsts, turnKey(index.nodes.get(id)) || 'goal', p);
  const [firstKey] = largest(firsts);
  entries = new Map([...entering].filter(([id]) => (turnKey(index.nodes.get(id)) || 'goal') === firstKey));
  while (entries && steps.length < MAX_STEPS) {
    const start = index.nodes.get(largest(entries)[0]);
    if (start.goal) break;
    const box = leaveBox(index, entries);
    const turning = box.cycle ? box.cycle.keys.map(key => index.nodes.get([...box.inside.keys()].find(id => turnKey(index.nodes.get(id)) === key))) : [];
    const own = { turns: turnsText(box.stayed), until: '', swap: false };
    if (turning.length && turning.every(node => bringsIn(node.action) && !node.forced)) steps.push({ ...own, nodes: turning, swap: true });
    else if (turning.length) for (const node of [...turning, box.start]) steps.push({ nodes: [node], turns: null, until: '', swap: false });
    else steps.push({ ...own, nodes: [box.start] });
    const groups = new Map();
    for (const { target, edge, p } of box.exits) {
      const stays = target && !target.goal && target.foe.mon === foe;
      const key = stays ? turnKey(target) : target && target.foe.mon !== foe ? 'next' : `${edge.end}|${target ? target.id : ''}`;
      if (!groups.has(key)) groups.set(key, { p: 0, entries: stays ? new Map() : null });
      const group = groups.get(key);
      group.p += p;
      if (stays) add(group.entries, target.id, p);
    }
    const best = [...groups.values()].sort((left, right) => right.p - left.p)[0];
    entries = best ? best.entries : null;
    const last = steps[steps.length - 1];
    if (last.turns) last.until = untilText(index, last.nodes, entries && index.nodes.get(largest(entries)[0]));
  }
  return steps;
};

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

/** "Slowbro 1-135 vs Celesteela 1-70 if first turn -> Slack Off": when the case acts, without the names: {me, foe, condition}. */
const whenOf = (text, meName, foeName) => {
  const match = String(text || '').split(/\s*->/)[0];
  const [sides, condition = ''] = match.split(/\s+if\s+(.*)$/i);
  const [left = '', right = ''] = sides.split(/\s+vs\s+/i);
  const hp = (side, name) => {
    const range = side.trim().toLowerCase().startsWith(name.toLowerCase()) ? side.trim().slice(name.length).trim() : '';
    return /^\d+(\+|-\d+)?$|^full$/.test(range) ? range : '';
  };
  return { me: hp(left, meName), foe: hp(right, foeName), condition: condition.trim() };
};

const hpWords = range => (range === 'full' ? 'full HP' : range.startsWith('1-') ? `${range.slice(2)} HP or less` : range.endsWith('+') ? `${range.slice(0, -1)} HP or more` : `${range} HP`);

/** When a case acts, in words: "at 135 HP or less", "at 186 HP or less, Celesteela at 70 HP or less", "if first turn". */
const whenText = (index, node) => {
  const entry = index.casesByLine.get(node.case);
  const when = whenOf(entry && entry.text, node.me.name, node.foe.name);
  return [when.me && `at ${hpWords(when.me)}`, when.foe && `${node.foe.name} at ${hpWords(when.foe)}`, when.condition && `if ${when.condition}`].filter(Boolean).join(', ');
};

/** The mon an action brings in: "switch Slowbro", "send Gyarados". */
const bringsIn = action => {
  const match = /^(?:switch|send)(?:\s+to)?\s+(.+)$/i.exec(action || '');
  return match ? match[1] : null;
};

const piece = node => {
  const mon = bringsIn(node.action);
  return { kind: mon ? 'in' : 'do', text: mon || node.action, snapshotLine: node.case };
};

/**
 * The main steps as one sentence and the rules that go with it. Steps in a row are said once; when cases take turns (attack, heal, attack
 * again) the first of them is the sentence and the others are rules with when they act.
 */
const tellSteps = (index, steps) => {
  const pieces = [];
  const rules = [];
  if (!steps.length) return { pieces, rules };
  const firstOf = step => step.nodes[0];
  if (!firstOf(steps[0]).forced) pieces.push({ kind: 'mon', text: firstOf(steps[0]).me.name });
  for (let from = 0; from < steps.length; ) {
    if (steps[from].swap) {
      // "Ursaluna ⇄ Basculegion", in place of the mon that is already said to be in, and then the one that stays
      const { nodes, turns, until } = steps[from++];
      const before = pieces.pop();
      pieces.push({ kind: before.kind, text: nodes.map(node => node.me.name).join(' ⇄ '), snapshotLine: before.snapshotLine || nodes[0].case, swap: true, turns, until });
      const stays = steps[from] && firstOf(steps[from]).me.name;
      if (stays) pieces.push({ kind: 'in', text: stays, snapshotLine: (nodes.find(node => bringsIn(node.action) === stays) || nodes[0]).case });
      continue;
    }
    // one mon's stay
    let to = from + 1;
    while (to < steps.length && !steps[to].swap && firstOf(steps[to]).me.mon === firstOf(steps[from]).me.mon && !firstOf(steps[to]).forced) to++;
    const stay = steps.slice(from, to).map(firstOf);
    const seen = new Set();
    const cases = new Map();
    for (const node of stay) add(cases, node.case, 1);
    const firstAgain = stay.findIndex(node => cases.get(node.case) > 1);
    for (const [at, node] of stay.entries()) {
      if (seen.has(node.case)) continue;
      seen.add(node.case);
      // a case between two runs of a repeated one is a rule of it
      const last = stay.map(other => other.case).lastIndexOf(stay[Math.max(firstAgain, 0)].case);
      if (firstAgain >= 0 && at > firstAgain && (at < last || cases.get(node.case) > 1) && !bringsIn(node.action)) rules.push({ text: node.action, when: whenText(index, node).replace(new RegExp(`^(?=${node.foe.name.replace(/[^\w ]/g, '\\$&')} at )`), 'vs '), snapshotLine: node.case });
      else {
        const repeats = at === firstAgain;
        // a mon that fainted on the main line is said before the one that comes in for it
        if (node.forced && node.me.hp && node.me.hp[1] <= 0) pieces.push({ kind: 'faint', text: `${node.me.name} faints` });
        const said = piece(node);
        const before = pieces[pieces.length - 1];
        // "U-turn", then "send Slowbro": the send is the arrow
        if (said.kind === 'do' && before && before.kind === 'do' && before.text === said.text) continue;
        const { turns, until } = steps[from + at];
        pieces.push({ ...said, again: repeats, ...(turns && !repeats && said.kind === 'do' ? { turns, until } : {}) });
      }
    }
    from = to;
  }
  return { pieces, rules };
};

const thenOf = (target, end) => {
  if (!target) return { kind: end, text: end === 'win' ? 'the fight is won' : end === 'loss' ? 'the fight is lost' : '', snapshotLine: null };
  if (target.goal) {
    const planned = target.decided && target.decided.line;
    return planned ? { kind: 'planned', text: 'you play it by hand', snapshotLine: planned } : { kind: 'open', text: 'no plan yet', snapshotLine: null };
  }
  return { kind: 'case', text: target.action, snapshotLine: target.case };
};

/** The deaths while an enemy is in: per mon the share of fights, how it mostly happens, and what the plan does then. */
const deathLines = (index, nodes, sacks) => {
  const byMon = new Map();
  for (const node of nodes) {
    for (const edge of outcomesOf(index, node)) {
      for (const death of edge.deaths || []) {
        const name = death.name || (index.tree.names || [])[death.mon];
        if (!byMon.has(name)) byMon.set(name, { p: 0, sack: sacks.has(name) || Boolean(death.sack), causes: new Map(), thens: new Map() });
        const entry = byMon.get(name);
        entry.p += edge.p;
        if (death.by) add(entry.causes, `${death.by}${death.crit ? ' crit' : ''}`, edge.p);
        const then = thenOf(targetOf(index, edge), edge.end);
        const key = `${then.kind}|${then.text}|${then.snapshotLine}`;
        const known = entry.thens.get(key) || { p: 0, then };
        known.p += edge.p;
        entry.thens.set(key, known);
      }
    }
  }
  return [...byMon].map(([mon, entry]) => {
    const cause = largest(entry.causes);
    const told = [...entry.thens.values()].filter(item => item.then.text).sort((left, right) => right.p - left.p)[0];
    return { kind: 'death', p: entry.p, sack: entry.sack, text: `${mon} dies`, why: cause && cause[1] >= entry.p / 2 ? cause[0] : '', then: told ? told.then : null };
  });
};

/** The spots without a plan (or that you play by hand) reached while an enemy is in; one after a death is told with the death. */
const openLines = (index, nodes, foeName) => {
  const spots = new Map();
  for (const node of nodes) {
    for (const edge of outcomesOf(index, node)) {
      const target = targetOf(index, edge);
      if (!target || !target.goal || (edge.deaths || []).length) continue;
      const then = thenOf(target);
      const key = `${target.me.name}|${target.foe.name}|${then.kind}|${then.snapshotLine}`;
      const spot = spots.get(key) || { kind: then.kind, p: 0, then, why: '', text: target.foe.name === foeName ? `${target.me.name} vs ${foeName}` : `${target.foe.name} comes in on ${target.me.name}` };
      spot.p += edge.p;
      spots.set(key, spot);
    }
  }
  return [...spots.values()];
};

/** Another order of the enemies is told from this part of the fights on. */
const MIN_ORDER = 0.05;

/** Orders kept apart at one node: more than this many different ones are the rarest of the rare. */
const MAX_ORDERS = 12;

/**
 * The order the enemies come in: the likeliest one, enemy by enemy, then those it never meets, each after the one they mostly follow.
 * `share`: the part of the fights that keep to it, as far as they go.
 */
const orderOfFoes = (index, order) => {
  const at = new Map([[index.root.id, new Map([[String(index.root.foe.mon), index.root.p]])]]);
  const ended = new Map();
  for (const node of order) {
    const here = [...(at.get(node.id) || [])].sort((left, right) => right[1] - left[1]).slice(0, MAX_ORDERS);
    if (node.goal) for (const [sequence, p] of here) add(ended, sequence, p);
    for (const edge of outcomesOf(index, node)) {
      const target = targetOf(index, edge);
      for (const [sequence, mass] of here) {
        const p = node.p > 0 ? (mass * edge.p) / node.p : 0;
        if (!target) {
          add(ended, sequence, p);
          continue;
        }
        const seen = sequence.split(',');
        if (!at.has(target.id)) at.set(target.id, new Map());
        add(at.get(target.id), seen.includes(String(target.foe.mon)) ? sequence : `${sequence},${target.foe.mon}`, p);
      }
    }
  }
  const sequences = [...ended].map(([sequence, p]) => ({ mons: sequence.split(',').map(Number), p }));
  const main = [index.root.foe.mon];
  for (;;) {
    const next = new Map();
    for (const { mons, p } of sequences) if (mons.length > main.length && main.every((mon, position) => mons[position] === mon)) add(next, mons[main.length], p);
    if (!next.size) break;
    main.push(largest(next)[0]);
  }
  const keeping = sum(sequences.filter(({ mons }) => mons.every((mon, position) => main[position] === mon)).map(entry => entry.p));
  const all = [...main];
  for (const mon of new Set(sequences.flatMap(entry => entry.mons))) {
    if (all.includes(mon)) continue;
    const before = new Map();
    for (const { mons, p } of sequences) if (mons.indexOf(mon) > 0) add(before, mons[mons.indexOf(mon) - 1], p);
    const known = [...before].filter(([other]) => all.includes(other)).sort((left, right) => right[1] - left[1])[0];
    all.splice(known ? all.indexOf(known[0]) + 1 : all.length, 0, mon);
  }
  // the other orders, told from the last enemy they share with the main one; one that ends early is part of the likeliest that goes on
  const total = sum(sequences.map(entry => entry.p)) || 1;
  const others = [];
  for (const { mons, p } of sequences.filter(entry => !entry.mons.every((mon, position) => main[position] === mon)).sort((left, right) => right.mons.length - left.mons.length || right.p - left.p)) {
    const longer = others.filter(other => mons.every((mon, position) => other.mons[position] === mon)).sort((left, right) => right.p - left.p)[0];
    if (longer) longer.p += p;
    else others.push({ mons, p });
  }
  const orders = others
    .map(({ mons, p }) => ({ p: p / total, mons: mons.slice(Math.max(0, mons.findIndex((mon, position) => mon !== main[position]) - 1)) }))
    .filter(entry => entry.p >= MIN_ORDER)
    .sort((left, right) => right.p - left.p)
    .slice(0, 2);
  return { main, all, orders, share: keeping / (sum(sequences.map(entry => entry.p)) || 1) };
};

/** The order is worth a word when fewer fights than this keep to it. */
const SAME_ORDER = 0.9;

const CACHE = new WeakMap();

const buildOverview = index => {
  const { tree, root } = index;
  const order = [...index.nodes.values()].sort((left, right) => left.step - right.step);
  const sacks = new Set((tree.summary && tree.summary.sacks) || []);
  const foes = new Map();
  const enter = (node, p, before = null) => {
    if (!foes.has(node.foe.mon)) foes.set(node.foe.mon, { name: node.foe.name, entering: new Map(), from: new Map() });
    const foe = foes.get(node.foe.mon);
    add(foe.entering, node.id, p);
    if (before === null) return;
    if (!foe.from.has(before)) foe.from.set(before, new Map());
    add(foe.from.get(before), node.id, p);
  };
  enter(root, root.p);
  for (const node of order) {
    for (const edge of outcomesOf(index, node)) {
      const target = targetOf(index, edge);
      if (target && target.foe.mon !== node.foe.mon) enter(target, edge.p, node.foe.mon);
    }
  }
  const undrawn = Math.min(MAX_UNDRAWN, sum([...index.edges.values()].filter(edge => edge.end === 'cut').map(edge => edge.p)));
  const told = new Set();
  const blocks = [];
  const sequence = orderOfFoes(index, order);
  for (const mon of sequence.all) {
    const foe = foes.get(mon);
    if (!foe) continue;
    const nodes = order.filter(node => node.foe.mon === mon);
    const acting = nodes.filter(node => !node.goal && node.case);
    const reached = everReached(index, order, node => node.foe.mon === mon).p;
    // an enemy the plan has nothing for yet: the block before says that it comes in
    if (!acting.length || reached < MIN_FOE) continue;
    // go on from the block before, when this enemy comes in after that one
    const position = sequence.main.indexOf(mon);
    const playable = entering => new Map([...(entering || [])].filter(([id]) => !index.nodes.get(id).goal));
    const following = position > 0 ? playable(foe.from.get(sequence.main[position - 1])) : new Map();
    const entering = following.size ? following : playable(foe.entering);
    if (!entering.size) continue;
    const plan = mainSteps(index, mon, entering);
    const { pieces, rules } = tellSteps(index, plan);
    const steps = plan.flatMap(step => step.nodes);
    const main = new Set(steps.map(node => node.case));
    for (const line of main) told.add(line);
    const mainMons = new Set(steps.map(node => node.me.mon));
    const lines = [];
    // the send after a death is told with the death
    for (const line of new Set(acting.filter(node => !(node.forced && node.me.hp && node.me.hp[1] <= 0)).map(node => node.case))) {
      if (main.has(line)) continue;
      const { p, arrivals } = everReached(index, order, node => node.case === line && node.foe.mon === mon);
      if (p < MIN_CASE) continue;
      const node = acting.filter(other => other.case === line).sort((left, right) => right.p - left.p)[0];
      told.add(line);
      const when = whenText(index, node);
      // the enemy meets another mon than on the main line: that is all there is to say (what the enemy before did is not the reason)
      const comesIn = !mainMons.has(node.me.mon) && sum(arrivals.filter(arrival => arrival.from.foe.mon !== mon).map(arrival => arrival.p)) > p / 2;
      lines.push({ kind: 'case', p, step: node.step, text: comesIn ? `Comes in on ${node.me.name}${when ? `, ${when}` : ''}` : !when ? `${node.me.name} is in` : !mainMons.has(node.me.mon) ? `${node.me.name} is in, ${when}` : when.startsWith(`${node.foe.name} at `) ? `${node.me.name} vs ${when}` : `${node.me.name} ${when}`, why: comesIn ? '' : reasonOf(index, arrivals), then: { kind: 'case', text: node.action, snapshotLine: line } });
    }
    const deaths = deathLines(index, nodes, sacks).filter(line => line.p >= MIN_DEATH);
    for (const line of deaths) if (line.then && line.then.kind === 'case') told.add(line.then.snapshotLine);
    const open = openLines(index, nodes, foe.name).filter(line => line.p >= MIN_CASE);
    const byShare = list => list.sort((left, right) => right.p - left.p);
    blocks.push({ foe: foe.name, p: reached, always: reached + undrawn > 0.995, pieces, rules, lines: [...byShare(lines), ...byShare(open), ...byShare(deaths)] });
  }
  const used = new Set(order.filter(node => node.case && !node.goal).map(node => node.case));
  const orders = sequence.orders.map(({ p, mons }) => ({ p, foes: mons.map(mon => (order.find(node => node.foe.mon === mon) || { foe: {} }).foe.name || '') }));
  return { blocks, orderShare: sequence.share, orders, rare: [...used].filter(line => !told.has(line)).length };
};

/**
 * @param {object} index  indexTree(tree)
 * @param {(snapshotLine: number) => number} lineOf  line of the checked text -> 0-based line of the document now (-1: gone)
 * @returns {{blocks: object[], rare: number, orderText: string, orders: {pText: string, foes: string[]}[]}|null}  blocks: per enemy {foe, pText (empty: every fight), pieces, rules, lines}; rare: the
 *   cases that act somewhere and are not told
 */
const describeOverview = (index, lineOf) => {
  if (!index.root) return null;
  if (!CACHE.has(index)) CACHE.set(index, buildOverview(index));
  const { blocks, rare, orderShare, orders } = CACHE.get(index);
  const placed = entry => {
    if (!entry) return null;
    const { snapshotLine, ...rest } = entry;
    const line = snapshotLine ? lineOf(snapshotLine) : -1;
    return { ...rest, line: line >= 0 ? line : null };
  };
  return {
    rare,
    // how many fights keep to the order of the blocks, when that is not nearly all of them
    orderText: orderShare < SAME_ORDER ? shortPercent(orderShare) : '',
    orders: orderShare < SAME_ORDER ? orders.map(({ p, foes }) => ({ pText: shortPercent(p), foes })) : [],
    blocks: blocks.map(block => ({
      foe: block.foe,
      pText: block.always ? '' : shortPercent(block.p),
      pieces: block.pieces.map(placed),
      rules: block.rules.map(placed),
      lines: block.lines.map(({ kind, p, text, why, sack, then }) => ({ kind, pText: shortPercent(p), text, why, sack: Boolean(sack), then: placed(then) }))
    }))
  };
};

module.exports = { describeOverview, shortPercent, whenOf };
