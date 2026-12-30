'use strict';

/* The overview: the branch tree told as the fight goes, a block per enemy (src/core/overview.js), on real trees and small made-up ones. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseTreeOutput, indexTree } = require('../../src/core/tree');
const { describeOverview, shortPercent, whenOf } = require('../../src/core/overview');

const lineOf = line => line - 1;
const fixture = name => describeOverview(indexTree(parseTreeOutput(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8')).tree), lineOf);
const said = block => block.pieces.map(piece => `${piece.kind === 'in' ? '-> ' : ''}${piece.text}${piece.again ? ' (repeat)' : ''}`).join(', ');
const MONS = { A: 0, B: 1, X: 6, Y: 7, Z: 8 };

/** nodes: [id, step, me, foe, case line, action, extra]; edges: [from, to | end, p, extra]; cases: {line: text}. */
const small = (nodes, edges, cases = {}) => {
  const side = name => ({ mon: MONS[name], name, hp: [50, 50], max: 50, status: '', boosts: {} });
  const list = nodes.map(([id, step, me, foe, line, action, extra = {}]) => ({ id, key: id, step, turn: step, p: 0, case: line, action, goal: null, forced: false, out: [], ai: [], mons: [], ...extra, me: { ...side(me), ...(extra.fainted ? { hp: [0, 0] } : {}) }, foe: side(foe) }));
  const byId = new Map(list.map(node => [node.id, node]));
  list[0].p = 1;
  const made = edges.map(([from, to, p, extra = {}], position) => {
    const target = byId.get(to);
    if (target) target.p += p;
    byId.get(from).out.push(`e${position}`);
    return { id: `e${position}`, from, to: target ? to : null, end: target ? 'turn' : to, p, hits: [], events: [], deaths: [], ...extra };
  });
  const lines = [...new Set(list.map(node => node.case).filter(Boolean))];
  return describeOverview(indexTree({ schema: 'line-tree/1', names: ['A', 'B', '', '', '', '', 'X', 'Y', 'Z'], ours: 6, maxhp: [50, 50], cases: lines.map(line => ({ line, text: cases[line] || '' })), nodes: list, edges: made, goals: [] }), lineOf);
};

test('overview: a block per enemy in the order they come in, whatever the order of the lines', () => {
  const overview = small(
    [['a', 1, 'A', 'X', 9, 'Hit'], ['b', 2, 'A', 'Y', 4, 'switch B'], ['c', 3, 'B', 'Y', 2, 'Kick']],
    [['a', 'b', 1], ['b', 'c', 1], ['c', 'win', 1]]
  );
  assert.deepEqual(overview.blocks.map(block => [block.foe, said(block)]), [['X', 'A, Hit'], ['Y', 'A, -> B, Kick']]);
  assert.equal(overview.blocks[0].pieces[1].line, 8);
  assert.equal(overview.orderText, '');
  assert.equal(overview.rare, 0);
});

test('overview: cases that take turns are one instruction and a rule', () => {
  const overview = small(
    [['a', 1, 'A', 'X', 1, 'Toss'], ['b', 2, 'A', 'X', 2, 'Rest'], ['c', 3, 'A', 'X', 1, 'Toss'], ['d', 4, 'A', 'X', 2, 'Rest'], ['e', 5, 'A', 'X', 1, 'Toss']],
    [['a', 'b', 1], ['b', 'c', 1], ['c', 'd', 1], ['d', 'e', 1], ['e', 'win', 1]],
    { 1: 'A vs X -> Toss', 2: 'A 1-20 vs X -> Rest' }
  );
  assert.equal(said(overview.blocks[0]), 'A, Toss (repeat)');
  assert.deepEqual(overview.blocks[0].rules, [{ text: 'Rest', when: 'at 20 HP or less', line: 1 }]);
});

test('overview: what can go differently is a line with how often, why and what the plan does; the rarest is counted', () => {
  const overview = small(
    [['a', 1, 'A', 'X', 1, 'Hit'], ['b', 2, 'A', 'X', 2, 'Guard'], ['c', 2, 'A', 'X', 3, 'Rare'], ['f', 2, 'A', 'X', 4, 'send B', { forced: true, fainted: true }], ['g', 2, 'A', 'Y', null, '', { goal: 'g1' }], ['h', 3, 'B', 'X', 1, 'Hit']],
    [['a', 'win', 0.6], ['a', 'b', 0.2, { events: ['X Dance'] }], ['a', 'c', 0.004], ['a', 'f', 0.096, { deaths: [{ mon: 0, name: 'A', by: 'X Punch', crit: true }] }], ['a', 'g', 0.1], ['b', 'win', 0.2], ['c', 'win', 0.004], ['f', 'h', 0.096], ['h', 'win', 0.096]]
  );
  const [block] = overview.blocks;
  assert.deepEqual(block.lines.map(line => [line.kind, line.pText, line.text, line.why, line.then.text]), [
    ['case', '20%', 'A is in', 'X Dance', 'Guard'],
    ['open', '10%', 'Y comes in on A', '', 'no plan yet'],
    ['death', '9.6%', 'A dies', 'X Punch crit', 'send B']
  ]);
  assert.equal(overview.rare, 1);
});

test('overview: when the order of the enemies varies, the most common one is told, each block going on from the one before', () => {
  const overview = small(
    [['a', 1, 'A', 'X', 1, 'Hit'], ['y', 2, 'A', 'Y', 2, 'switch B'], ['y2', 3, 'B', 'Y', 3, 'Kick'], ['z', 4, 'B', 'Z', 4, 'Bite'], ['z1', 2, 'A', 'Z', 5, 'Hit'], ['y1', 3, 'A', 'Y', 2, 'switch B'], ['y3', 4, 'B', 'Y', 3, 'Kick']],
    [['a', 'y', 0.6], ['a', 'z1', 0.4], ['y', 'y2', 0.6], ['y2', 'z', 0.6], ['z', 'win', 0.6], ['z1', 'y1', 0.4], ['y1', 'y3', 0.4], ['y3', 'win', 0.4]]
  );
  assert.deepEqual(overview.blocks.map(block => [block.foe, said(block)]), [['X', 'A, Hit'], ['Y', 'A, -> B, Kick'], ['Z', 'B, Bite']]);
  assert.equal(overview.orderText, '60%');
  assert.deepEqual(overview.blocks[2].lines.map(line => [line.pText, line.text, line.then.text]), [['40%', 'Comes in on A', 'Hit']]);
  assert.deepEqual(overview.orders, [{ pText: '40%', foes: ['X', 'Z', 'Y'] }]);
});

test('overview: the real trees', () => {
  const roxanne = fixture('a4_roxanne_tree.json');
  assert.equal(roxanne.blocks[0].foe, 'Bisharp');
  assert.equal(said(roxanne.blocks[1]), 'Hitmonlee, -> Linoone-Galar, Baby-Doll Eyes, -> Seadra, Bubble Beam');
  const route = fixture('brawly_route_tree.json');
  assert.deepEqual(route.blocks.map(block => block.foe), ['Kubfu', 'Lopunny', 'Poliwhirl']);
  assert.ok(route.blocks[1].lines.some(line => line.kind === 'planned' && line.then.text === 'you play it by hand'));
  for (const name of ['a4_roxanne_tree.json', 'angelina_psn_tree.json', 'brawly_v2_rich_tree.json', 'shadowed_tree.json']) {
    for (const block of fixture(name).blocks) assert.ok(block.pieces.length > 1 && block.pieces.every(piece => piece.text), name);
  }
});

test('overview: when a case acts, read from its text; percentages never round to a certainty', () => {
  assert.deepEqual(whenOf('Slowbro 1-135 vs Celesteela 1-70 if first turn -> Slack Off', 'Slowbro', 'Celesteela'), { me: '1-135', foe: '1-70', condition: 'first turn' });
  assert.deepEqual(whenOf('any vs Bewear -> switch Primarina', 'Roserade', 'Bewear'), { me: '', foe: '', condition: '' });
  assert.deepEqual([1, 0.9999, 0.996, 0.75, 0.066, 0.0004, 0].map(shortPercent), ['100%', '>99.9%', '99.6%', '75%', '6.6%', '<0.1%', '0%']);
});

/** `count` turns of A (and B, when `swap`) against X, then B's Kick; each turn goes on for certain. */
const stall = (count, swap, cases) => {
  const nodes = [];
  for (let k = 1; k <= count; k++) nodes.push([`n${k}`, k, swap && k % 2 === 0 ? 'B' : 'A', 'X', swap && k % 2 === 0 ? 2 : 1, swap ? (k % 2 ? 'switch B' : 'switch A') : 'Rest']);
  nodes.push(['last', count + 1, swap && count % 2 ? 'B' : 'A', 'X', 3, 'Kick']);
  const edges = nodes.slice(1).map((node, k) => [nodes[k][0], node[0], 1]);
  return small(nodes, [...edges, ['last', 'win', 1]], cases);
};
const stalled = overview => overview.blocks[0].pieces.map(({ text, turns, until, swap }) => [text, turns, until, swap].filter(Boolean).join(' | '));

test('overview: a move that is repeated says for how many turns, and what PP it waits for', () => {
  assert.deepEqual(stalled(stall(8, false, { 1: 'A vs X if foe Big Hit left -> Rest', 3: 'A vs X -> Kick' })), ['A', 'Rest | 8 | until Big Hit runs out', 'Kick']);
  // the end of it in the case above, a foe named instead of `foe`, a count, and among other conditions
  assert.deepEqual(stalled(stall(4, false, { 1: 'A vs X -> Rest', 3: 'A vs X if no foe Big Hit left -> Kick' }))[1], 'Rest | 4 | until Big Hit runs out');
  assert.deepEqual(stalled(stall(4, false, { 1: 'A vs X if B alive, X Big Hit left -> Rest' }))[1], 'Rest | 4 | until Big Hit runs out');
  assert.deepEqual(stalled(stall(4, false, { 1: 'A vs X if foe Big Hit 3+ left -> Rest' }))[1], 'Rest | 4 | until Big Hit has 2 PP left');
  // our own PP is not what it waits for, and one turn is not a stay
  assert.deepEqual(stalled(stall(4, false, { 1: 'A vs X if Rest left -> Rest' }))[1], 'Rest | 4');
  assert.deepEqual(stalled(stall(1, false, { 1: 'A vs X if foe Big Hit left -> Rest' }))[1], 'Rest');
});

test('overview: two mons that switch into each other are one step, then the one that stays', () => {
  const overview = stall(10, true, { 1: 'A vs X if foe Big Hit left -> switch B', 2: 'B vs X -> switch A', 3: 'A vs X -> Kick' });
  assert.deepEqual(stalled(overview), ['A ⇄ B | 10 | until Big Hit runs out | true', 'A', 'Kick']);
  assert.deepEqual(overview.blocks[0].lines, []);
});

/* ---------- double battles: turn by turn ---------- */

const PAIRS = { ...MONS, C: 2 };
/** nodes: [id, step, 'A+B', 'X+Y', case line, action, extra]; a name with a ! has fainted. */
const pairs = (nodes, edges, cases = {}, sacks = []) => {
  const side = names => names.split('+').map(name => ({ mon: PAIRS[name[0]], name: name[0], hp: name.endsWith('!') ? [0, 0] : [50, 50], max: 50, status: '', boosts: {} }));
  const list = nodes.map(([id, step, ours, foes, line, action, extra = {}]) => ({ id, key: id, step, turn: step, p: 0, case: line, action, goal: null, forced: false, out: [], in: [], ai: [], mons: [], me: side(ours)[0], foe: side(foes)[0], mes: side(ours), foes: side(foes), ...extra }));
  const byId = new Map(list.map(node => [node.id, node]));
  list[0].p = 1;
  const made = edges.map(([from, to, p, extra = {}], position) => {
    const target = byId.get(to);
    byId.get(from).out.push(`e${position}`);
    if (target) {
      target.p += p;
      target.in.push(`e${position}`);
    }
    return { id: `e${position}`, from, to: target ? to : null, end: target ? 'turn' : to, p, hits: [], events: [], deaths: [], ...extra };
  });
  const lines = [...new Set(list.map(node => node.case).filter(Boolean))];
  return describeOverview(indexTree({ schema: 'line-tree/1', names: ['A', 'B', 'C', '', '', '', 'X', 'Y', 'Z'], ours: 6, maxhp: [50, 50], summary: { sacks }, cases: lines.map(line => ({ line, text: cases[line] || '' })), nodes: list, edges: made, goals: [] }), lineOf);
};
const board = ({ mons, foes, pText }) => `${mons.map(mon => `${mon.name}: ${mon.action || '-'}`).join(', ')} vs ${foes}${pText ? ` ${pText}` : ''}`;
const turnsOf = overview => overview.turns.map(turn => [turn.from, turn.to, ...turn.main.map(board)]);
const linesOf = turn => turn.lines.map(line => [line.kind, line.pText, line.text, line.then && line.then.text]);

test('overview: a double battle is told turn by turn, with what each mon does and the other boards of the turn', () => {
  const overview = pairs(
    [
      ['a', 1, 'A+B', 'X+Y', 1, 'Hit > X | Guard'],
      ['b', 2, 'A+B', 'Y+Z', 2, 'Hit > Y | Kick > Y'],
      ['c', 2, 'B+A', 'X+Y', 3, 'Kick > X | switch C'],
      ['d', 2, 'A+C', 'X+Y', null, null, { goal: 'g1' }]
    ],
    [['a', 'b', 0.7], ['a', 'c', 0.2, { events: ['Hit missed'] }], ['a', 'd', 0.1], ['b', 'win', 0.7], ['c', 'win', 0.2]]
  );
  assert.deepEqual(overview.blocks, []);
  assert.deepEqual(turnsOf(overview), [[1, 1, 'A: Hit > X, B: Guard vs X + Y'], [2, 2, 'A: Hit > Y, B: Kick > Y vs Y + Z 70%']]);
  assert.equal(overview.turns[1].main[0].line, 1);
  // the actions of a line without our mons' names are in the order of the board above it
  assert.deepEqual(linesOf(overview.turns[1]), [['case', '20%', 'vs X + Y', 'switch C | Kick > X'], ['open', '10%', 'A + C vs X + Y', 'no plan yet']]);
  assert.equal(overview.followedText, '');
});

test('overview: in a double battle the slots, and which of two cases says it, make no difference; a send-in is part of its turn', () => {
  const overview = pairs(
    [
      ['a', 1, 'A+B', 'X+Y', 1, 'Hit > X | Kick > X'],
      ['s', 2, 'A!+B', 'X!+Y', 2, 'send C | -', { forced: true, turn: 9 }],
      ['b', 2, 'A+B', 'Y+Z', 3, 'Hit > Y | Kick > Y'],
      ['b2', 2, 'B+A', 'Y+Z', 4, 'Kick > Y | Hit > Y'],
      ['c', 3, 'C+B', 'Y+Z', 5, 'Bite > Y | Kick > Y', { turn: 9 }]
    ],
    [['a', 's', 0.2, { deaths: [{ mon: 0, name: 'A', by: 'X Punch', crit: true }] }], ['a', 'b', 0.4], ['a', 'b2', 0.4], ['s', 'c', 0.2], ['b', 'win', 0.4], ['b2', 'win', 0.4], ['c', 'win', 0.2]]
  );
  assert.deepEqual(turnsOf(overview), [[1, 1, 'A: Hit > X, B: Kick > X vs X + Y'], [2, 2, 'A: Hit > Y, B: Kick > Y vs Y + Z 80%']]);
  assert.deepEqual(linesOf(overview.turns[0]), [['death', '20%', 'A dies', 'send C']]);
  assert.equal(overview.turns[0].lines[0].why, 'X Punch crit');
  assert.deepEqual(linesOf(overview.turns[1]), [['case', '20%', 'C + B', 'Bite > Y | Kick > Y']]);
  assert.equal(overview.rare, 0);
});

test('overview: in a double battle turns on one board are one, a stall is its boards in turn, and the rare last turns only say what goes wrong', () => {
  const stay = [1, 2, 3].map(k => [`n${k}`, k, 'A+B', 'X+Y', 1, 'Rest | Guard']);
  const same = pairs([...stay, ['t', 4, 'A+B', 'X+Y', 2, 'Hit > X | Guard']], [['n1', 'n2', 1], ['n2', 'n3', 1], ['n3', 'win', 0.98], ['n3', 't', 0.02], ['t', 'win', 0.02, { deaths: [{ mon: 1, name: 'B', by: 'Y Bite' }] }]]);
  assert.deepEqual(turnsOf(same), [[1, 3, 'A: Rest, B: Guard vs X + Y'], [4, null]]);
  assert.equal(same.turns[1].pText, '2.0%');
  assert.deepEqual(linesOf(same.turns[1]), [['death', '2.0%', 'B dies', 'the fight is won']]);

  const nodes = [];
  for (let k = 1; k <= 8; k++) nodes.push(k % 2 ? [`n${k}`, k, 'A+C', 'X+Y', 1, 'switch B | Rest'] : [`n${k}`, k, 'B+C', 'X+Y', 2, 'switch A | Rest']);
  const stall = pairs(nodes, [...nodes.slice(1).map((node, k) => [nodes[k][0], node[0], 1]), ['n8', 'win', 1]]);
  assert.deepEqual(turnsOf(stall), [[1, 8, 'A: switch B, C: Rest vs X + Y', 'B: switch A, C: Rest vs X + Y']]);
});

test('overview: a double battle whose tree follows few fights to the end says so; an unfinished plan shows where it stops', () => {
  const cut = pairs([['a', 1, 'A+B', 'X+Y', 1, 'Hit > X | Guard']], [['a', 'win', 0.3], ['a', 'cut', 0.7]]);
  assert.equal(cut.followedText, '30%');
  const started = pairs([['a', 1, 'A+B', 'X+Y', 1, 'Hit > X | Guard'], ['g', 2, 'A+B', 'Y+Z', null, null, { goal: 'g1' }]], [['a', 'g', 1]]);
  assert.deepEqual([started.turns[1].main[0].kind, started.turns[1].main[0].text, started.followedText], ['open', 'no plan yet', '']);
});
