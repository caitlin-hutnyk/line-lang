'use strict';

/*
 * `Togedemaru vs Solrock -> U-turn to Linoone-Galar`: use the move, then send that mon at the prompt it causes (for that one decision only).
 * Only moves that switch their user out take `to`. In the tree JSON the send step after it is decided by the same line (decided.kind 'if',
 * line = the U-turn line), and a node's scope can hold a negative number (-line: that pivot is pending for the next decision).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const tree = require('../../src/core/tree');
const { isPivotMove } = require('../../src/core/lines');
const { buildViewModel, splitLines } = require('../../src/core/viewmodel');
const { completionContext, completionItems } = require('../../src/core/completion');

const fixtures = path.join(__dirname, '..', 'fixtures');

/* ---------- the language ---------- */

const grammarPath = path.join(__dirname, '../../syntaxes/line.tmLanguage.json');
const loadGrammar = async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
  await oniguruma.loadWASM(wasm);
  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({ createOnigScanner: sources => new oniguruma.OnigScanner(sources), createOnigString: text => new oniguruma.OnigString(text) }),
    loadGrammar: async scopeName => (scopeName === 'source.line' ? vsctm.parseRawGrammar(fs.readFileSync(grammarPath, 'utf8'), grammarPath) : null)
  });
  return registry.loadGrammar('source.line');
};
const tokens = (grammar, text) =>
  grammar
    .tokenizeLine(text, vsctm.INITIAL)
    .tokens.map(token => ({ text: text.slice(token.startIndex, token.endIndex), scope: token.scopes[token.scopes.length - 1] }))
    .filter(token => token.text.trim() !== '');
const scopeOf = (list, text) => (list.find(token => token.text === text) || {}).scope;

test('isPivotMove: the moves that switch their user out, however they are spelled', () => {
  for (const move of ['U-turn', 'u-turn', 'Volt Switch', 'volt switch', 'Flip Turn', 'Parting Shot', 'Teleport', 'Baton Pass']) assert.equal(isPivotMove(move), true, move);
  for (const move of ['Gust', 'Fake Out', 'Spark', 'switch', '']) assert.equal(isPivotMove(move), false, move);
});

test('grammar: to after a switching move is a keyword, and the mon after it is a mon', async () => {
  const grammar = await loadGrammar();
  const plain = tokens(grammar, 'Togedemaru vs Solrock -> U-turn to Linoone-Galar');
  assert.deepEqual(
    ['U-turn', 'to', 'Linoone-Galar'].map(word => scopeOf(plain, word)),
    ['support.function.move.line', 'keyword.control.to.line', 'entity.name.type.mon.line']
  );
  // with conditions, a comment, an if line, a two-word move
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Solrock if first turn -> Volt Switch to Masquerain # why'), 'Volt Switch'), 'support.function.move.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Solrock if first turn -> Volt Switch to Masquerain # why'), 'to'), 'keyword.control.to.line');
  assert.equal(scopeOf(tokens(grammar, '  if flinched -> Baton Pass to Sealeo'), 'Sealeo'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Solrock if Fake Out 2+ left and first turn -> Parting Shot to Paras'), 'to'), 'keyword.control.to.line');
  // the other actions are as they were
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Solrock -> Gust'), 'Gust'), 'support.function.move.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Solrock -> U-turn'), 'U-turn'), 'support.function.move.line');
  const switched = tokens(grammar, 'Togedemaru vs Solrock -> switch Masquerain');
  assert.deepEqual([scopeOf(switched, 'switch'), scopeOf(switched, 'Masquerain')], ['keyword.control.switch.line', 'entity.name.type.mon.line']);
  // a word `to` elsewhere is not the keyword (a header, the matchup, a condition)
  assert.ok(tokens(grammar, 'trainer: Back to the Future').every(token => token.scope !== 'keyword.control.to.line'));
  assert.ok(tokens(grammar, 'Togedemaru vs Solrock if first turn -> Spark').every(token => token.scope !== 'keyword.control.to.line'));
});

const data = {
  boxMons: [
    { species: 'Togedemaru', nickname: '', handle: 'Togedemaru', item: '', level: 21, moves: ['U-turn', 'Spark', 'Fake Out'] },
    { species: 'Masquerain', nickname: '', handle: 'Masquerain', item: '', level: 21, moves: ['Gust', 'Volt Switch'] },
    { species: 'Linoone-Galar', nickname: '', handle: 'Linoone-Galar', item: '', level: 21, moves: ['Pin Missile'] }
  ],
  partyNames: ['Togedemaru', 'Masquerain', 'Linoone-Galar'],
  foes: ['Solrock', 'Combusken'],
  helpers: []
};
const complete = (text, extra = {}) => {
  const all = { ...data, ...extra };
  const context = completionContext(text, text.length, all);
  return { context, items: completionItems(context, all) };
};

test('completion: after a switching move comes to, and after to the party mons but the one that is in', () => {
  // the moves: a switching one says what it takes
  const moves = complete('Togedemaru vs Solrock -> ');
  assert.equal(moves.context.kind, 'action');
  assert.match(moves.items.find(item => item.label === 'U-turn').detail, /add "to <mon>"/);
  assert.doesNotMatch(moves.items.find(item => item.label === 'Spark').detail, /to <mon>/);

  // to
  const word = complete('Togedemaru vs Solrock -> U-turn ');
  assert.deepEqual([word.context.kind, word.context.partial, word.context.start], ['pivot-word', '', 'Togedemaru vs Solrock -> U-turn '.length]);
  assert.deepEqual(word.items.map(item => [item.label, item.insertText]), [['to', 'to ']]);
  assert.deepEqual(complete('Togedemaru vs Solrock -> U-turn t').items.map(item => item.label), ['to']);
  assert.equal(complete('Togedemaru vs Solrock -> U-turn t').context.partial, 't');
  // a move that does not switch takes no to; neither does one that is still being written
  assert.equal(complete('Togedemaru vs Solrock -> Spark ').context.kind, 'action');
  assert.equal(complete('Togedemaru vs Solrock -> U-tu').context.kind, 'action');
  assert.equal(complete('Togedemaru vs Solrock -> U-turn x').context.kind, 'action', 'not a prefix of to');
  // a two-word switching move
  assert.equal(complete('Masquerain vs Solrock -> Volt Switch ').context.kind, 'pivot-word');

  // the mon: the party, without the one that is in
  const target = complete('Togedemaru vs Solrock -> U-turn to ');
  assert.deepEqual([target.context.kind, target.context.partial, target.context.start], ['pivot-target', '', 'Togedemaru vs Solrock -> U-turn to '.length]);
  assert.deepEqual(target.items.map(item => item.label), ['Masquerain', 'Linoone-Galar']);
  assert.equal(complete('Togedemaru vs Solrock -> U-turn to Lin').context.partial, 'Lin');
  // after conditions, after a comment-free if line that continues a matchup
  assert.equal(complete('Togedemaru vs Solrock if first turn and Fake Out left -> U-turn to ').context.kind, 'pivot-target');
  const inherited = { inheritedOur: ['Togedemaru'] };
  assert.deepEqual(complete('  if flinched -> U-turn to ', inherited).items.map(item => item.label), ['Masquerain', 'Linoone-Galar']);
  // switch still has its own list
  assert.equal(complete('Togedemaru vs Solrock -> switch ').context.kind, 'switch-target');
});

test('completion in doubles: a named mon takes stages and first turn, and its own moves take left', () => {
  const start = 'Togedemaru + Masquerain vs Solrock + Combusken if ';
  const ours = complete(`${start}Masquerain `).items.map(item => item.label);
  for (const word of ['atk +N', 'first turn', 'fainted']) assert.ok(ours.includes(word), word);
  const foe = complete(`${start}Combusken `).items.map(item => item.label);
  assert.ok(foe.includes('spe +N') && !foe.includes('first turn'));
  const named = complete(`${start}Masquerain Volt Switch l`);
  assert.deepEqual([named.context.kind, named.context.subject, named.context.partial, named.context.move], ['condition-suffix', 'Volt Switch', 'l', true]);
  assert.ok(named.items.some(item => item.label === 'left'));
  // the moves are that mon's: Togedemaru has no Volt Switch
  assert.notEqual(complete(`${start}Togedemaru Volt Switch l`).context.kind, 'condition-suffix');
});

/* ---------- the tree: the send after a pivot, and a scope with negative entries ---------- */

/** Her real v2 tree with line 13 turned into `U-turn to Fletchinder`: the step after its first edge is the send, decided by the same line. */
const pivotTree = () => {
  const copy = JSON.parse(fs.readFileSync(path.join(fixtures, 'brawly_v2_tree.json'), 'utf8'));
  copy.cases.find(entry => entry.line === 13).text = 'Masquerain vs Kubfu -> U-turn to Fletchinder';
  const edge = copy.edges.find(candidate => candidate.from === 'n1' && candidate.to);
  const send = copy.nodes.find(node => node.id === edge.to);
  Object.assign(send, { case: 13, action: 'send Fletchinder', forced: true, decided: { kind: 'if', line: 13, helper: null, via: null, goal: null, repeat: false }, scope: [-13] });
  edge.decidedBy = { kind: 'if', line: 13, helper: null, via: null, goal: null, repeat: false };
  return { copy, edgeId: edge.id, sendId: send.id };
};

test('decider: the send after a pivot is told as the send after the line that used the move', () => {
  const { copy, edgeId, sendId } = pivotTree();
  const index = tree.indexTree(copy);
  const opened = tree.fightTree(index, new Set());
  const edge = opened.edges.find(candidate => candidate.id === edgeId);
  assert.equal(edge.decider.summary, 'send after line 13: U-turn to Fletchinder');
  assert.equal(edge.decider.pivot, true);
  assert.deepEqual(edge.decider.parts.map(part => part.text), ['send after ', 'line 13', ': U-turn to Fletchinder']);
  assert.equal(edge.decider.parts[1].line, 12, 'the line is a link');
  // the node of the send says the same
  assert.equal(tree.describeNode(index, copy.nodes.find(node => node.id === sendId)).decider.summary, 'send after line 13: U-turn to Fletchinder');
  // an edge that leads to another kind of step keeps its words, and an if line is still an if line
  const others = opened.edges.filter(candidate => candidate.id !== edgeId && candidate.decider);
  assert.ok(others.length > 0 && others.every(other => other.decider.pivot === false && !other.decider.summary.startsWith('send after')));
  const plain = tree.describeDecider(index, { kind: 'if', line: 13 }, new Set(), { action: 'Gust', case: 13 });
  assert.equal(plain.summary, 'if line 13: Masquerain vs Kubfu');
  // a move that is not a switching one is never a pivot, even when its edge leads to a send
  copy.cases.find(entry => entry.line === 13).text = 'Masquerain vs Kubfu -> Gust to Fletchinder';
  const gust = tree.describeDecider(tree.indexTree(JSON.parse(JSON.stringify(copy))), { kind: 'if', line: 13 }, new Set(), { action: 'send Fletchinder', case: 13 });
  assert.equal(gust.pivot, false);
});

test('pivotOf: the move and the mon of a case that ends in a pivot', () => {
  assert.deepEqual(tree.pivotOf('Togedemaru vs Solrock -> U-turn to Linoone-Galar'), { move: 'U-turn', to: 'Linoone-Galar' });
  assert.deepEqual(tree.pivotOf('Togedemaru vs Solrock if first turn -> Volt Switch to Masquerain  # why'), { move: 'Volt Switch', to: 'Masquerain' });
  for (const text of ['A vs B -> Gust to Kubfu', 'A vs B -> switch Kubfu', 'A vs B -> U-turn', 'A vs B -> send Kubfu', '', undefined]) assert.equal(tree.pivotOf(text), null, String(text));
});

test('scope: negative entries (a pivot pending for the next decision) change nothing in the model: nothing reads node.scope', () => {
  const parsed = tree.parseTreeOutput(fs.readFileSync(path.join(fixtures, 'brawly_route_tree.json'), 'utf8')).tree;
  const planText = fs.readFileSync(path.join(fixtures, 'brawly_route.line'), 'utf8');
  const modelOf = source => {
    const state = { status: 'done', version: 3, mode: 'tree', good: { version: 3, text: planText, tree: source, mode: 'tree', finishedAt: 1, seconds: 1, args: [] } };
    return JSON.parse(JSON.stringify(buildViewModel({ fileName: 'brawly_route.line', lines: splitLines(planText), documentVersion: 3, state, cursorLine: 12, expanded: new Set() })));
  };
  const negative = JSON.parse(JSON.stringify(parsed));
  // a pending pivot, a pivot with a then-scope, and a line that does not exist
  const scopes = [[-14], [-6, 13], [-9999]];
  negative.nodes.forEach((node, position) => {
    node.scope = scopes[position % scopes.length];
  });
  assert.deepEqual(modelOf(negative), modelOf(parsed));
  // and nothing in the extension's source looks at it
  for (const file of fs.readdirSync(path.join(__dirname, '..', '..', 'src', 'core'))) {
    assert.ok(!/\.scope\b/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', file), 'utf8')), `${file} reads a scope`);
  }
});
