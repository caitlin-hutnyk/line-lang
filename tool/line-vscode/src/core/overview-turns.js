'use strict';

/*
 * The overview of a double battle: turn by turn. Two enemies are in at a time and either can fall first, so there is no "while this enemy is in";
 * what a fight has at every point is a turn and a board. A turn has the board most fights are on and what each of our mons does there, and a line
 * for each thing that can be different and matters: another board or case, a mon that goes out in the middle of the turn, a spot without a plan,
 * a death. Turns in a row where nearly every fight is on the same board are one, and so are the rounds of a stall.
 */

const { foldList } = require('./loops');
const { MIN_CASE, MIN_DEATH, add, sum, largest, outcomesOf, targetOf, everReached, reasonOf, hpWords, thenOf } = require('./overview-parts');

/** This many other boards of a turn get a line, the likeliest ones; the rest of the turn is a count. */
const MAX_BOARDS = 4;
/** Turns that fewer fights than this get to are the tail: only what goes wrong there is told. */
const MIN_TURN = 0.05;
/** Turns become one when this part of the fights that are still going is on the same board in each. */
const SETTLED = 0.8;
/** With fewer fights than this followed to their end, the overview says that its numbers are low. */
const MOSTLY_FOLLOWED = 0.8;
/** A fight of a gauntlet starts at turn 1 again: its turns are kept apart by this much. */
const FIGHT = 10000;

const isDoubles = index => [...index.nodes.values()].some(node => node.mes);
const oursOf = node => node.mes || [node.me];
const foesOf = node => node.foes || [node.foe];
const stands = mon => !(mon.hp && mon.hp[1] <= 0);
const standing = mons => (mons.some(stands) ? mons.filter(stands) : mons);
const pair = mons => mons.map(mon => mon.name).join(' + ');
const sameBoard = mons => mons.map(mon => mon.mon).sort((left, right) => left - right).join(',');

/** What each of our mons does, by slot: "Endure | -" -> ["Endure", ""]. One part alone is the first mon's that stands. */
const slotActions = node => {
  const ours = oursOf(node);
  const parts = String(node.action || '').split(' | ').map(part => (part === '-' ? '' : part));
  if (parts.length === ours.length) return parts;
  const first = Math.max(0, ours.findIndex(stands));
  return ours.map((mon, slot) => (slot === first ? parts.filter(Boolean).join(' | ') : ''));
};

/**
 * The turn of every decision: node id -> (turn -> part of all fights). Counted along the tree, because `turn` of a node is only one of its
 * fights'; a send-in belongs to the turn it interrupts. What came over ways that are not drawn is spread like the rest.
 */
const turnsOf = (index, order) => {
  const came = new Map([[index.root.id, new Map([[(index.root.fight || 0) * FIGHT + 1, 1]])]]);
  const turns = new Map();
  for (const node of order) {
    const known = came.get(node.id) || new Map([[(node.fight || 0) * FIGHT + (node.turn || node.step), 1]]);
    const total = sum(known.values());
    const here = new Map([...known].map(([turn, p]) => [turn, total > 0 ? (node.p * p) / total : 0]));
    turns.set(node.id, here);
    for (const edge of outcomesOf(index, node)) {
      const target = targetOf(index, edge);
      if (!target || !(node.p > 0)) continue;
      if (!came.has(target.id)) came.set(target.id, new Map());
      const next = turn => ((target.fight || 0) !== (node.fight || 0) ? (target.fight || 0) * FIGHT + 1 : target.forced ? turn : turn + 1);
      for (const [turn, p] of here) add(came.get(target.id), next(turn), (p * edge.p) / node.p);
    }
  }
  return turns;
};

/** One thing that is done on one of our boards, whatever slots the mons are in and whichever case says it: the unit a turn is told in. */
const groupKey = node => {
  const actions = slotActions(node);
  const ours = oursOf(node).map((mon, slot) => `${mon.mon}:${stands(mon) ? actions[slot] : 'down'}`).sort();
  return node.goal ? `goal|${ours.map(part => part.split(':')[0])}|${sameBoard(standing(foesOf(node)))}|${(node.decided && node.decided.line) || ''}` : ours.join('|');
};

/** The decisions of a turn by what is done there, likeliest first: [{key, p, nodes: node id -> p, node}]. */
const groupsOf = (index, here) => {
  const groups = new Map();
  for (const [id, p] of here) {
    const key = groupKey(index.nodes.get(id));
    if (!groups.has(key)) groups.set(key, { key, p: 0, nodes: new Map() });
    const group = groups.get(key);
    group.p += p;
    add(group.nodes, id, p);
  }
  return [...groups.values()].map(group => ({ ...group, node: index.nodes.get(largest(group.nodes)[0]) })).sort((left, right) => right.p - left.p);
};

/** The enemies a case acts on: "Heliolisk + Whimsicott / Lilligant" when one of them is always there, else the likeliest two and how many more. */
const foesText = (index, group) => {
  const boards = new Map();
  for (const [id, p] of group.nodes) {
    const foes = standing(foesOf(index.nodes.get(id)));
    const key = sameBoard(foes);
    if (!boards.has(key)) boards.set(key, { p: 0, foes });
    boards.get(key).p += p;
  }
  // a pair that hardly comes up is not worth its names
  const known = [...boards.values()].sort((left, right) => right.p - left.p).filter(board => board.p >= 0.05 * group.p);
  if (known.length === 1) return pair(known[0].foes);
  const shared = known[0].foes.find(foe => known.every(board => board.foes.some(other => other.mon === foe.mon)));
  if (shared) {
    const others = known.map(board => board.foes.find(foe => foe.mon !== shared.mon)).filter(Boolean).map(foe => foe.name).join(' / ');
    return known.some(board => board.foes.length === 1) ? `${shared.name} (+ ${others})` : `${shared.name} + ${others}`;
  }
  const said = known.slice(0, 2).map(board => pair(board.foes)).join(' or ');
  return known.length > 2 ? `${said} (+${known.length - 2} more)` : said;
};

/** "A 222+ + B vs C any + D if not A encore -> ...": when the case acts, without the mons: "A at 222 HP or more, if not A encore". */
const whenPair = text => {
  const [sides, condition = ''] = String(text || '').split(/\s*->/)[0].split(/\s+if\s+(.*)$/i);
  const bands = sides.split(/\s+vs\s+|\s+\+\s+/i).map(side => /^(.+?)\s+(\d+(?:\+|-\d+)?|full)$/i.exec(side.trim())).filter(band => band && !/^[01]\+$/.test(band[2]));
  return [...bands.map(([, name, range]) => `${name} at ${hpWords(range.toLowerCase())}`), condition.trim() && `if ${condition.trim()}`].filter(Boolean).join(', ');
};
const whenOf = (index, node) => whenPair((index.casesByLine.get(node.case) || {}).text);

/** What is done on a board, or that nothing is yet. `like`: a node with the same two mons, whose order the actions are told in. */
const doneOn = (node, like = null) => {
  if (node.goal) return thenOf(node);
  const actions = slotActions(node);
  const turned = like && oursOf(like)[0].mon !== oursOf(node)[0].mon;
  return { kind: 'case', text: (turned ? actions.reverse() : actions).filter(Boolean).join(' | '), snapshotLine: node.case };
};

const boardOf = (index, group) => {
  const { node } = group;
  const actions = slotActions(node);
  const ours = oursOf(node).map((mon, slot) => ({ name: mon.name, action: node.goal ? '' : actions[slot], up: stands(mon) })).filter(mon => mon.up);
  const done = doneOn(node);
  return { p: group.p, kind: done.kind, mons: ours.map(({ name, action }) => ({ name, action })), foes: foesText(index, group), text: node.goal ? done.text : '', snapshotLine: done.snapshotLine };
};

/** The ways into a group's decisions, for the reason they come up. */
const arrivalsOf = (index, group) =>
  [...group.nodes.keys()].flatMap(id => (index.nodes.get(id).in || []).map(edge => index.edges.get(edge)).filter(Boolean).map(edge => ({ from: index.nodes.get(edge.from), edge, p: edge.p }))).filter(arrival => arrival.from);

const boardKey = (index, group) => `${sameBoard(standing(oursOf(group.node)))}|${foesText(index, group)}`;

/** Another board or case of a turn, told by what is different from the main one; `alone`: no other line of the turn is on this board. */
const boardLine = (index, group, main, alone) => {
  const { node } = group;
  const foes = foesText(index, group);
  const sameOurs = sameBoard(standing(oursOf(node))) === sameBoard(standing(oursOf(main.node)));
  const sameFoes = foes === foesText(index, main);
  const when = node.goal ? '' : whenOf(index, node);
  const ours = pair(standing(oursOf(node)));
  const board = sameOurs && sameFoes ? '' : sameOurs ? `vs ${foes}` : sameFoes ? ours : `${ours} vs ${foes}`;
  const text = [board, board && alone ? '' : when].filter(Boolean).join(', ') || ours;
  const done = doneOn(node, sameOurs ? main.node : null);
  return { kind: done.kind, p: group.p, text, why: sameOurs && sameFoes ? reasonOf(index, arrivalsOf(index, group)) : '', then: done };
};

/** What the plan does right after something in the middle of a turn: the send-in, or how it ends; the next turn tells the rest. */
const afterwards = (target, end) => {
  if (!target) return thenOf(null, end);
  return target.goal || target.forced ? doneOn(target) : null;
};

/** A mon of ours that goes out without fainting (Emergency Exit, Eject Button), and who comes in. */
const pivotLines = (index, here, acting) => {
  const lines = new Map();
  for (const [id, p] of here) {
    const node = index.nodes.get(id);
    // the send of a U-turn is the case that did it
    if (node.goal || acting.has(node.case)) continue;
    const actions = slotActions(node);
    const out = oursOf(node).find((mon, slot) => actions[slot] && stands(mon));
    if (!out) continue;
    const key = `${out.mon}|${node.case}`;
    if (!lines.has(key)) lines.set(key, { kind: 'case', p: 0, text: `${out.name} goes out`, why: '', then: doneOn(node) });
    lines.get(key).p += p;
  }
  return [...lines.values()];
};

/** The deaths of a turn: per mon the part of all fights, how it mostly happens and what the plan does then. */
const deathLines = (index, here, sacks) => {
  const byMon = new Map();
  for (const [id, mass] of here) {
    const node = index.nodes.get(id);
    for (const edge of outcomesOf(index, node)) {
      const p = node.p > 0 ? (mass * edge.p) / node.p : 0;
      for (const death of edge.deaths || []) {
        const name = death.name || (index.tree.names || [])[death.mon];
        if (!byMon.has(name)) byMon.set(name, { p: 0, sack: false, causes: new Map(), thens: new Map() });
        const entry = byMon.get(name);
        entry.p += p;
        entry.sack = entry.sack || sacks.has(name) || Boolean(death.sack);
        if (death.by && death.by !== 'unknown') add(entry.causes, `${death.by}${death.crit ? ' crit' : ''}`, p);
        const then = afterwards(targetOf(index, edge), edge.end);
        const key = then && then.text ? `${then.kind}|${then.text}|${then.snapshotLine}` : '';
        if (!entry.thens.has(key)) entry.thens.set(key, { p: 0, then });
        entry.thens.get(key).p += p;
      }
    }
  }
  return [...byMon].map(([mon, entry]) => {
    const cause = largest(entry.causes);
    const told = [...entry.thens.values()].sort((left, right) => right.p - left.p)[0];
    return { kind: 'death', p: entry.p, sack: entry.sack, text: `${mon} dies`, why: cause && cause[1] >= entry.p / 2 ? cause[0] : '', then: told && told.then && told.then.text ? told.then : null };
  });
};

/** A send-in the plan has nothing for. */
const openSends = (index, here) => {
  const lines = new Map();
  for (const [id, p] of here) {
    const node = index.nodes.get(id);
    if (!node.goal) continue;
    const down = oursOf(node).filter(mon => !stands(mon));
    const text = `${down.length ? `${pair(down)} down` : pair(oursOf(node))} vs ${pair(standing(foesOf(node)))}, a send-in`;
    if (!lines.has(text)) lines.set(text, { kind: thenOf(node).kind, p: 0, text, why: '', then: thenOf(node) });
    lines.get(text).p += p;
  }
  return [...lines.values()];
};

/** Decisions of several turns as one: node id -> part of all fights. */
const together = maps => {
  const all = new Map();
  for (const map of maps) for (const [id, p] of map) add(all, id, p);
  return all;
};

/**
 * @returns {{turns: object[], rare: number, followed: number|null}}  turns: {from, to, fight, main, lines, more}: `main` the board most fights are on (several when they
 *   take turns in a stall), none for the tail, which has `p`, the part of the fights that get to it; rare: the cases that act somewhere and are not told;
 *   followed: the part of the fights that the tree draws to their end, when that is not most of them
 */
const buildTurns = index => {
  const order = [...index.nodes.values()].sort((left, right) => left.step - right.step);
  const sacks = new Set((index.tree.summary && index.tree.summary.sacks) || []);
  const byTurn = new Map();
  for (const [id, turns] of turnsOf(index, order)) {
    for (const [turn, p] of turns) {
      if (!byTurn.has(turn)) byTurn.set(turn, { turn, decisions: new Map(), sends: new Map() });
      add(byTurn.get(turn)[index.nodes.get(id).forced ? 'sends' : 'decisions'], id, p);
    }
  }
  const all = [...byTurn.values()].sort((left, right) => left.turn - right.turn).map(entry => ({ ...entry, groups: groupsOf(index, entry.decisions) }));
  const told = new Set();
  const tell = (rows, period) => {
    const here = together(rows.map(row => row.decisions));
    const sends = together(rows.map(row => row.sends));
    const mainKeys = rows.slice(0, period).map(row => row.groups[0].key);
    // over several turns a board counts once for a fight: at least its most common turn, at most every fight that ever gets to it
    const share = group => (rows.length === 1 ? group.p : Math.max(everReached(index, order, node => group.nodes.has(node.id)).p, ...rows.map(row => (row.groups.find(other => other.key === group.key) || { p: 0 }).p)));
    const groups = groupsOf(index, here).map(group => ({ ...group, p: share(group) }));
    const main = mainKeys.map(key => groups.find(group => group.key === key));
    const others = groups.filter(group => !main.includes(group) && group.p >= MIN_CASE).sort((left, right) => right.p - left.p);
    const open = others.filter(group => group.node.goal);
    const boards = others.filter(group => !group.node.goal);
    const acting = new Set(groups.map(group => group.node.case));
    const byShare = (lines, least) => lines.filter(line => line.p >= least).sort((left, right) => right.p - left.p);
    const pivots = byShare(pivotLines(index, sends, acting), MIN_CASE);
    // one that is part of what mostly happens comes right under it
    const usual = line => line.p >= main[0].p / 2;
    const lines = [
      ...pivots.filter(usual),
      ...boards.slice(0, MAX_BOARDS).map((group, position, shown) => boardLine(index, group, main[0], !shown.some(other => other !== group && boardKey(index, other) === boardKey(index, group)))),
      ...pivots.filter(line => !usual(line)),
      ...open.map(group => boardLine(index, group, main[0], true)),
      ...byShare(openSends(index, sends), MIN_CASE),
      ...byShare(deathLines(index, together([here, sends]), sacks), MIN_DEATH)
    ];
    for (const group of [...main, ...boards.slice(0, MAX_BOARDS)]) for (const id of group.nodes.keys()) told.add(index.nodes.get(id).case);
    for (const line of lines) if (line.then && line.then.kind === 'case') told.add(line.then.snapshotLine);
    return { main: main.map(group => boardOf(index, group)), lines, more: Math.max(0, boards.length - MAX_BOARDS) };
  };
  const turns = [];
  const fights = index.tree.fights || [];
  for (const fight of new Set(all.map(row => Math.floor(row.turn / FIGHT)))) {
    const rows = all.filter(row => Math.floor(row.turn / FIGHT) === fight);
    const reached = sum(rows[0].decisions.values());
    const last = rows.findIndex(row => !row.groups.length || row.groups[0].p < MIN_CASE || sum(row.decisions.values()) < MIN_TURN * reached);
    const played = last < 0 ? rows : rows.slice(0, last);
    const same = (left, right) => left.groups[0].key === right.groups[0].key;
    const settled = row => row.groups[0].p >= SETTLED * sum(row.decisions.values());
    const stalls = foldList(played, same).filter(fold => played.slice(fold.from, fold.to).every(settled));
    const name = fights.length > 1 && fights[fight] ? fights[fight].trainer : '';
    const place = (from, to, period) => turns.push({ from: played[from].turn % FIGHT, to: played[to - 1].turn % FIGHT, fight: from === 0 ? name : '', ...tell(played.slice(from, to), period) });
    for (let from = 0; from < played.length; ) {
      const stall = stalls.find(fold => fold.from === from);
      let to = stall ? stall.to : from + 1;
      while (!stall && to < played.length && same(played[from], played[to]) && settled(played[from]) && settled(played[to]) && !stalls.some(fold => fold.from === to)) to++;
      place(from, to, stall ? stall.period : 1);
      from = to;
    }
    const rest = rows.slice(played.length);
    if (!rest.length) continue;
    const decisions = together(rest.map(row => row.decisions));
    const lines = [
      ...groupsOf(index, decisions).filter(group => group.node.goal && group.p >= MIN_CASE).map(group => ({ kind: thenOf(group.node).kind, p: group.p, text: `${pair(standing(oursOf(group.node)))} vs ${foesText(index, group)}`, why: '', then: thenOf(group.node) })),
      ...deathLines(index, together([decisions, ...rest.map(row => row.sends)]), sacks).filter(line => line.p >= MIN_DEATH).sort((left, right) => right.p - left.p)
    ];
    const p = sum(rest[0].decisions.values());
    if (lines.length || p >= MIN_CASE) turns.push({ from: rest[0].turn % FIGHT, to: null, fight: played.length ? '' : name, p, main: [], lines, more: 0 });
  }
  const used = new Set(order.filter(node => node.case && !node.goal).map(node => node.case));
  // the tree draws no spot that is too rare: a fight that branches a lot soon has only such ones, and what happens there is in no turn
  const ended = sum([...index.edges.values()].filter(edge => edge.end !== 'turn' && edge.end !== 'cut').map(edge => edge.p)) + sum(order.filter(node => node.goal).map(node => node.p));
  return { turns, followed: ended < MOSTLY_FOLLOWED ? ended : null, rare: [...used].filter(line => !told.has(line)).length };
};

module.exports = { buildTurns, isDoubles, whenPair };
