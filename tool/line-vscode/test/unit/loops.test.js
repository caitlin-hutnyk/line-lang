'use strict';

/*
 * PP stalls in the panel (src/core/loops.js): a cycle of cases is one row with its rounds and the ways out. The trees here are made by hand,
 * so every share is known: Prim and Tort switch into each other until the foe's Bolt Beak runs out.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const tree = require('../../src/core/tree');
const { loopFrom, foldList, foldTurns } = require('../../src/core/loops');
const { applyTreeExtras } = require('../../src/core/treemodel');
const { splitLines } = require('../../src/core/viewmodel');
const { completionContext, completionItems } = require('../../src/core/completion');
const { parseTrainer, foeMovesOf } = require('../../src/core/trainer');

const PLAN = ['trainer: T', 'Prim vs Zolt if no foe Bolt Beak left -> Kiss', 'Prim vs Zolt -> switch Tort', 'Tort vs Zolt -> switch Prim'].join('\n');
const ACTION = { 2: 'Kiss', 3: 'switch Tort', 4: 'switch Prim' };

/**
 * A stall of `turns` turns, in `copies` parallel versions (`share` of the fights each), then Kiss, which wins. On each turn `leak` of the
 * fights that are still there lose Prim (an open spot).
 */
const stall = ({ turns, copies = [1], leak = 0 }) => {
  const nodes = [];
  const edges = [];
  const mon = (index, name, hp, dry = []) => ({ mon: index, name, hp: [hp, hp], max: 200, status: '', boosts: {}, spe: 1, item: null, ability: null, dry });
  const node = (id, step, line, p, more = {}) => {
    const prim = line !== 4;
    const made = {
      id, key: id, step, turn: step, p, case: line, action: line ? ACTION[line] : null, forced: false, goal: null, blocked: null, scope: [],
      me: prim ? mon(0, 'Prim', 200 - step) : mon(1, 'Tort', 200), foe: mon(2, 'Zolt', 200, step > turns ? ['Bolt Beak'] : []),
      mons: [{ mon: 0, name: 'Prim', hp: [200 - step, 200 - step], status: '' }, { mon: 1, name: 'Tort', hp: [200, 200], status: '' }, { mon: 2, name: 'Zolt', hp: [200, 200], status: '' }],
      field: [], first: { who: 'me', why: '' }, ai: [{ move: prim ? 'Bolt Beak' : 'Draco Meteor', p: 1 }], dmg: [], out: [], in: [], lost: 0, events: null, helper: null, via: null, ...more
    };
    nodes.push(made);
    return made;
  };
  const edge = (from, to, p, end = 'turn', text = 'x comes in') => {
    const made = { id: `e${edges.length}`, from: from.id, to: to ? to.id : null, end, p, share: p / from.p, text, first: null, hits: [], events: [], paths: [], after: null, deaths: [], sends: [], decidedBy: to ? { kind: to.goal ? 'goal' : 'case', line: to.case, helper: null, via: null, goal: to.goal, repeat: false } : null };
    edges.push(made);
    from.out.push(made.id);
    if (to) to.in.push(made.id);
  };
  const root = node('root', 0, 4, 1, { me: mon(1, 'Tort', 100), action: 'Protect' });
  root.case = 5;
  const lost = leak ? node('gone', 99, null, 0, { goal: 'g1' }) : null;
  copies.forEach((share, copy) => {
    let from = root;
    let p = share;
    for (let step = 1; step <= turns + 1; step++) {
      const next = node(`c${copy}s${step}`, step, step > turns ? 2 : step % 2 ? 3 : 4, p);
      edge(from, next, p);
      from = next;
      if (step <= turns && leak) {
        edge(next, lost, p * leak, 'turn', 'Prim faints');
        lost.p += p * leak;
        p *= 1 - leak;
      }
    }
    edge(from, null, p, 'win', 'Zolt faints');
  });
  const byLine = line => nodes.filter(entry => entry.case === line);
  return {
    schema: 'line-tree/1', trainer: 'T', names: ['Prim', 'Tort', 'Zolt'], ours: 2, maxhp: [200, 200, 200], bar: 0.001, summary: {}, warnings: [], helpers: [], traces: [],
    cases: [2, 3, 4].map(line => ({ line, text: PLAN.split('\n')[line - 1], then: null, helper: null, kw: null, uses: 1, death: 0, nodes: byLine(line).map(entry => entry.id) })),
    nodes, edges,
    goals: leak ? [{ id: 'g1', p: lost.p, error: true, nodes: ['gone'], steps: [99, 99], me: lost.me, foe: lost.foe, mons: lost.mons, conds: [], ai: [], stub: '' }] : []
  };
};

const near = (left, right) => assert.ok(Math.abs(left - right) < 1e-9, `${left} is not ${right}`);

test('loops: a stall of ten rounds is one loop, and the ways out add up to what goes in', () => {
  const index = tree.indexTree(stall({ turns: 20, leak: 0.01 }));
  const loop = loopFrom(index, index.nodes.get('c0s1'));
  assert.equal(loop.period, 2);
  assert.equal(loop.rounds, 10);
  near(loop.exits.reduce((sum, exit) => sum + exit.p, 0), 1);
  assert.equal(loopFrom(index, index.root), null, 'the turn before it is not part of it');
  assert.equal(loopFrom(index, index.nodes.get('c0s21')), null);
});

test('loops: two rounds are not a loop, and neither is a cycle most fights leave at once', () => {
  const short = tree.indexTree(stall({ turns: 4 }));
  assert.equal(loopFrom(short, short.nodes.get('c0s1')), null);
  const leaky = tree.indexTree(stall({ turns: 20, leak: 0.3 }));
  assert.equal(loopFrom(leaky, leaky.nodes.get('c0s1')), null);
});

test('loops: the case shows the stall once, copies that differ on the bench together, with the rounds behind an arrow', () => {
  const json = stall({ turns: 20, copies: [0.6, 0.4], leak: 0.01 });
  const index = tree.indexTree(json);
  const places = tree.branchesForCase(index, 3, new Set());
  assert.equal(places.length, 1);
  near(places[0].p, 1);
  const { loop } = places[0];
  assert.equal(`${loop.label} ×${loop.rounds}`, 'Prim ⇄ Tort ×10');
  assert.equal(loop.turns, '1-20');
  assert.deepEqual(loop.rows, []);
  near(loop.exits.reduce((sum, exit) => sum + exit.p, 0), 1);
  const [out, faint] = loop.exits;
  assert.equal(out.when, 'after 10 rounds, turn 21');
  assert.deepEqual(out.ranOut, [{ name: 'Zolt', move: 'Bolt Beak' }]);
  assert.equal(out.count, 2, 'one situation per copy');
  assert.equal(out.edges.length, 0, 'closed');
  assert.equal(faint.count, 1);
  assert.equal(faint.next.goal, 'g1');
  const open = tree.branchesForCase(index, 3, new Set([loop.key, out.key]))[0].loop;
  assert.equal(open.rows.length, 10);
  assert.deepEqual(open.rows[1].hp.map(entry => `${entry.name} ${entry.hp}`), ['Prim 197', 'Tort full', 'Zolt full']);
  assert.deepEqual(open.rows[0].picks.map(pick => pick.move).sort(), ['Bolt Beak', 'Draco Meteor']);
  assert.equal(open.exits[0].edges.length, 2);
  assert.equal(open.exits[0].edges[0].next.action, 'Kiss');
});

test('loops: the fight tree reaches past a stall of twenty turns', () => {
  const index = tree.indexTree(stall({ turns: 20 }));
  const closed = tree.fightTree(index, new Set());
  assert.deepEqual(closed.edges[0].next.loops, { label: 'Prim ⇄ Tort', rounds: 10 });
  const twins = tree.fightTree(tree.indexTree(stall({ turns: 20, copies: [0.6, 0.4] })), new Set(['c0s1']));
  assert.equal(twins.edges.length, 1, 'two outcomes into the same loop are one row');
  assert.equal(twins.edges[0].others, 1);
  near(twins.edges[0].p, 1);
  near(twins.edges[0].next.loop.exits[0].p, 1);
  const fight = tree.fightTree(index, new Set(['c0s1', 'c0s21']));
  const kiss = fight.edges[0].next.loop.exits[0].edges[0].next;
  assert.equal(kiss.action, 'Kiss');
  assert.equal(kiss.edges[0].end, 'win');
});

test('loops: foldList folds a cycle of three rounds and more, not a plain repeat and not two rounds', () => {
  const same = (left, right) => left === right;
  assert.deepEqual(foldList([...'xABABABABy'], same), [{ from: 1, to: 9, period: 2, rounds: 4 }]);
  assert.deepEqual(foldList([...'AAAAAAAA'], same), []);
  assert.deepEqual(foldList([...'ABABx'], same), []);
  assert.deepEqual(foldList([...'ABCABCABC'], same), [{ from: 0, to: 9, period: 3, rounds: 3 }]);
});

test('loops: "How you get here" folds the turns of the stall and the summary line', () => {
  const json = stall({ turns: 20, leak: 0.01 });
  const goal = tree.indexTree(json).goals.get('g1');
  const routes = require('../../src/core/route').describeGoalRoutes(tree.indexTree(json), goal, line => line - 1);
  const long = routes.find(route => route.turns.length > 8) || routes[0];
  assert.ok(long.folds.length === foldTurns(long.turns).length);
  const turn = (caseLine, name, action) => ({ turn: caseLine, caseLine, line: caseLine - 1, us: { name }, them: { name: 'Zolt' }, action, forced: false });
  const turns = Array.from({ length: 8 }, (_, k) => (k % 2 ? turn(4, 'Tort', 'switch Prim') : turn(3, 'Prim', 'switch Tort')));
  assert.equal(foldTurns(turns)[0].label, 'Prim ⇄ Tort');
  assert.equal(foldTurns(turns)[0].rounds, 4);
});

test('loops: the panel draws the loop, its rounds and its ways out', () => {
  const json = stall({ turns: 20, copies: [0.6, 0.4], leak: 0.01 });
  const lines = splitLines(PLAN);
  const model = { steer: [], causes: [], cases: [], cursorCase: -1, tree: {} };
  const expanded = new Set(['c0s1', 'c0s1:rounds']);
  applyTreeExtras(model, { tree: json, text: PLAN, sameText: true }, { lines, expanded, splitLines });
  const app = { innerHTML: '', addEventListener: () => {} };
  let onMessage = null;
  const sandbox = {
    acquireVsCodeApi: () => ({ getState: () => ({}), setState: () => {}, postMessage: () => {} }),
    document: { getElementById: id => (id === 'app' ? app : null) },
    window: { addEventListener: (type, handler) => { if (type === 'message') onMessage = handler; } }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'media', 'infoview.js'), 'utf8'), sandbox);
  const { buildViewModel } = require('../../src/core/viewmodel');
  const state = { status: 'done', version: 1, mode: 'tree', good: { version: 1, text: PLAN, tree: json, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
  onMessage({ data: { type: 'model', model: buildViewModel({ fileName: 'x.line', lines, documentVersion: 1, state, cursorLine: 2, expanded }) } });
  const text = app.innerHTML.replace(/<[^>]+>/g, '');
  assert.match(text, /Prim ⇄ Tort ×10/);
  assert.match(text, /How it ends/);
  assert.match(text, /Zolt is out of Bolt Beak/);
  assert.equal((app.innerHTML.match(/<table class="loop-rounds">/g) || []).length, 1);
});

test('loops: the replay of a death folds the rounds of the stall', () => {
  const { describeTrace } = require('../../src/core/trace');
  const steps = Array.from({ length: 9 }, (_, k) => (k === 8 ? { step: 9, turn: 9, case: 2, text: 'Prim 129 vs Zolt 200, Kiss: Zolt Earthquake 129 crit (Prim 0); Prim faints' }
    : { step: k + 1, turn: k + 1, case: k % 2 ? 4 : 3, text: k % 2 ? 'Tort 200 vs Zolt 200, switch Prim: Prim comes in; Zolt Draco Meteor fails' : `Prim ${200 - k} vs Zolt 200, switch Tort: Tort comes in; Zolt Bolt Beak fails` }));
  const trace = describeTrace({ names: ['Prim', 'Tort', 'Zolt'] }, { cause: 'x', p: 0.1, mon: 'Prim', summary: '', events: [], steps }, line => line - 1, p => `${p}`);
  assert.deepEqual(trace.folds, [{ from: 0, to: 8, period: 2, rounds: 4, label: 'Prim ⇄ Tort' }]);
});

test('completion: the foe\'s moves after "foe", then left and the counts', () => {
  const trainer = parseTrainer('== T ==  [R]   -> SINGLE\n#0 Zolt Lv70 @Dragon Gem [Lonely|Sand Rush]\n    moves (doc order): Draco Meteor [5pp], Bolt Beak [10pp]  -- first move PP-maxed: 8pp\n#1 Dona Lv71 @Lum Berry [Careful|Sand Stream]\n    moves (doc order): Crunch [15pp]\n');
  const foeMoves = foeMovesOf(trainer.mons);
  assert.deepEqual(foeMoves, { Zolt: ['Draco Meteor', 'Bolt Beak'], Dona: ['Crunch'] });
  const data = { boxMons: [{ species: 'Primarina', handle: 'Primarina', nickname: '', item: '', level: 1, moves: ['Moonblast'] }], partyNames: ['Primarina'], foes: ['Zolt', 'Dona'], foeMoves };
  const offered = text => completionItems(completionContext(text, text.length, data), data).map(entry => entry.label);
  const all = offered('Primarina vs Zolt if no foe ');
  assert.ok(all.includes('Bolt Beak left') && !all.includes('Crunch left'));
  assert.deepEqual(offered('Primarina vs Zolt if foe Bolt Beak '), ['left', '1-2 left', '0 left']);
  assert.deepEqual(offered('Primarina vs Zolt if no foe Bolt Beak '), ['left']);
  assert.ok(offered('Primarina vs Zolt if Zolt Bolt Beak ').includes('left'));
});
