'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const grammarPath = path.join(__dirname, '../../syntaxes/line.tmLanguage.json');

const loadGrammar = async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
  await oniguruma.loadWASM(wasm);
  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: sources => new oniguruma.OnigScanner(sources),
      createOnigString: text => new oniguruma.OnigString(text)
    }),
    loadGrammar: async scopeName => (scopeName === 'source.line' ? vsctm.parseRawGrammar(fs.readFileSync(grammarPath, 'utf8'), grammarPath) : null)
  });
  return registry.loadGrammar('source.line');
};

/** [{text, scope}] with the most specific scope of each token, blanks and bare punctuation-free gaps dropped. */
const tokens = (grammar, text) => {
  const result = grammar.tokenizeLine(text, vsctm.INITIAL);
  return result.tokens
    .map(token => ({ text: text.slice(token.startIndex, token.endIndex), scope: token.scopes[token.scopes.length - 1] }))
    .filter(token => token.text.trim() !== '');
};

const scopeOf = (list, text) => (list.find(token => token.text === text) || {}).scope;

test('grammar is valid JSON with the expected scope name', () => {
  const grammar = JSON.parse(fs.readFileSync(grammarPath, 'utf8'));
  assert.equal(grammar.scopeName, 'source.line');
});

test('a case line', async () => {
  const grammar = await loadGrammar();
  const list = tokens(grammar, 'Masquerain any vs Kubfu any -> Gust');
  assert.equal(scopeOf(list, 'Masquerain'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, 'any'), 'constant.language.hp.line');
  assert.equal(scopeOf(list, 'vs'), 'keyword.operator.vs.line');
  assert.equal(scopeOf(list, 'Kubfu'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, '->'), 'keyword.operator.arrow.line');
  assert.equal(scopeOf(list, 'Gust'), 'support.function.move.line');
});

test('conditions and multi-word moves', async () => {
  const grammar = await loadGrammar();
  const list = tokens(grammar, 'Togedemaru any vs Combusken 1-25 if first turn, Buizel fainted, foe spe +4, not me brn -> Fake out # why');
  assert.equal(scopeOf(list, 'if'), 'keyword.control.if.line');
  assert.equal(scopeOf(list, 'first turn'), 'support.constant.field.line');
  assert.equal(scopeOf(list, 'Buizel'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, 'fainted'), 'constant.language.status.line');
  assert.equal(scopeOf(list, 'foe'), 'variable.language.side.line');
  assert.equal(scopeOf(list, 'spe'), 'variable.parameter.stat.line');
  assert.equal(scopeOf(list, '+4'), 'constant.numeric.stage.line');
  assert.equal(scopeOf(list, 'not'), 'keyword.operator.negation.line');
  assert.equal(scopeOf(list, '1-25'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(list, 'Fake out'), 'support.function.move.line');
  assert.equal(scopeOf(list, '# why'), 'comment.line.number-sign.line');
});

test('switch, send, doubles and species with spaces', async () => {
  const grammar = await loadGrammar();
  const list = tokens(grammar, 'Tapu Fini 20+ + Mr. Mime full vs Perrserker any + none -> switch Gyarados | Hammer Arm > Perrserker mega');
  assert.equal(scopeOf(list, 'Tapu Fini'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, 'Mr. Mime'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, '20+'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(list, 'none'), 'constant.language.none.line');
  assert.equal(scopeOf(list, 'switch'), 'keyword.control.switch.line');
  assert.equal(scopeOf(list, 'Gyarados'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, 'Hammer Arm'), 'support.function.move.line');
  assert.equal(scopeOf(list, '|'), 'keyword.operator.pipe.line');
  assert.equal(scopeOf(list, '>'), 'keyword.operator.target.line');

  const send = tokens(grammar, 'Kingdra fainted vs Kartana 4-190 -> send Pyroar');
  assert.equal(scopeOf(send, 'fainted'), 'constant.language.hp.line');
  assert.equal(scopeOf(send, 'send'), 'keyword.control.switch.line');
  assert.equal(scopeOf(send, 'Pyroar'), 'entity.name.type.mon.line');
});

test('headers', async () => {
  const grammar = await loadGrammar();
  const trainer = tokens(grammar, 'trainer: Leader Brawly');
  assert.equal(scopeOf(trainer, 'trainer'), 'keyword.other.header-key.line');
  assert.equal(scopeOf(trainer, 'Leader Brawly'), 'entity.name.class.trainer.line');

  const box = tokens(grammar, 'box: tool/checker/plans/brawly2_order_box.txt');
  assert.equal(scopeOf(box, 'tool/checker/plans/brawly2_order_box.txt'), 'string.unquoted.path.line');

  const party = tokens(grammar, 'party: Masquerain@Oran Berry, Mr. Mime{lvl=33}, Paras # c');
  assert.equal(scopeOf(party, 'Masquerain'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(party, 'Oran Berry'), 'string.unquoted.item.line');
  assert.equal(scopeOf(party, 'Mr. Mime'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(party, 'lvl'), 'variable.parameter.mod.line');
  assert.equal(scopeOf(party, 'Paras'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(party, '# c'), 'comment.line.number-sign.line');

  const start = tokens(grammar, 'start: Primarina 214, Conkeldurr 254:brn');
  assert.equal(scopeOf(start, 'Primarina'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(start, '214'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(start, 'brn'), 'constant.language.status.line');

  const sacks = tokens(grammar, 'sacks: Kingdra, Pyroar');
  assert.equal(scopeOf(sacks, 'Kingdra'), 'entity.name.type.mon.line');

  const live = tokens(grammar, 'live: --start "A=1" --weather sun');
  assert.equal(scopeOf(live, '--start'), 'variable.parameter.flag.line');
  assert.equal(scopeOf(live, '"A=1"'), 'string.quoted.double.line');
});

test('comments, and else is not a keyword any more', async () => {
  const grammar = await loadGrammar();
  // `else` is not part of Line any more: the checker fails a plan that has one, so it is not coloured as if it were fine
  const steer = tokens(grammar, 'else steer');
  assert.ok(steer.every(token => !token.scope.includes('keyword.control')), JSON.stringify(steer));
  const comment = tokens(grammar, '# Case:  Mon HP vs Foe HP if cond -> Move');
  assert.equal(comment.length, 1);
  assert.equal(comment[0].scope, 'comment.line.number-sign.line');
});

test('every line of the real brawly plan tokenizes without throwing', async () => {
  const grammar = await loadGrammar();
  const file = path.join(__dirname, '../../../checker/plans/brawly_pair.line');
  let state = vsctm.INITIAL;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
  }
});

test('new syntax from the tree session: optional HP, matchup blocks, then', async () => {
  const grammar = await loadGrammar();

  const noHp = tokens(grammar, 'Masquerain vs Kubfu -> Gust');
  assert.equal(scopeOf(noHp, 'Masquerain'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(noHp, 'Kubfu'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(noHp, 'Gust'), 'support.function.move.line');

  const header = tokens(grammar, 'Togedemaru vs Combusken any if web:   # block');
  assert.equal(scopeOf(header, 'Togedemaru'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(header, 'vs'), 'keyword.operator.vs.line');
  assert.equal(scopeOf(header, 'if'), 'keyword.control.if.line');
  assert.equal(scopeOf(header, 'web'), 'support.constant.field.line');
  assert.equal(scopeOf(header, ':'), 'punctuation.separator.matchup.line');

  const block = tokens(grammar, '  first turn -> Fake Out');
  assert.equal(scopeOf(block, 'first turn'), 'support.constant.field.line');
  assert.equal(scopeOf(block, '->'), 'keyword.operator.arrow.line');
  assert.equal(scopeOf(block, 'Fake Out'), 'support.function.move.line');

  const bare = tokens(grammar, '  -> Spark');
  assert.equal(scopeOf(bare, '->'), 'keyword.operator.arrow.line');
  assert.equal(scopeOf(bare, 'Spark'), 'support.function.move.line');

  const thenCase = tokens(grammar, '  then me 1-20 -> switch Grotle');
  assert.equal(scopeOf(thenCase, 'then'), 'keyword.control.then.line');
  assert.equal(scopeOf(thenCase, 'me'), 'variable.language.side.line');
  assert.equal(scopeOf(thenCase, '1-20'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(thenCase, 'switch'), 'keyword.control.switch.line');
  assert.equal(scopeOf(thenCase, 'Grotle'), 'entity.name.type.mon.line');

  const thenBlock = tokens(grammar, '  then:');
  assert.equal(scopeOf(thenBlock, 'then'), 'keyword.control.then.line');

  const full = tokens(grammar, '    Grotle vs Kubfu -> Razor Leaf');
  assert.equal(scopeOf(full, 'vs'), 'keyword.operator.vs.line');
  assert.equal(scopeOf(full, 'Razor Leaf'), 'support.function.move.line');
  const inherited = tokens(grammar, '    me 21+ -> Gust');
  assert.equal(scopeOf(inherited, '21+'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(inherited, 'Gust'), 'support.function.move.line');

  const thenFull = tokens(grammar, '  then Grotle vs Kubfu -> Razor Leaf');
  assert.equal(scopeOf(thenFull, 'then'), 'keyword.control.then.line');
  assert.equal(scopeOf(thenFull, 'Razor Leaf'), 'support.function.move.line');
});

test('v2: if lines under a case, with and without their own matchup', async () => {
  const grammar = await loadGrammar();

  const withMatchup = tokens(grammar, '  if Masquerain vs Lopunny -> Quick Attack');
  assert.equal(scopeOf(withMatchup, 'if'), 'keyword.control.if.line');
  assert.equal(scopeOf(withMatchup, 'Masquerain'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(withMatchup, 'vs'), 'keyword.operator.vs.line');
  assert.equal(scopeOf(withMatchup, 'Lopunny'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(withMatchup, 'Quick Attack'), 'support.function.move.line');

  const withHp = tokens(grammar, '  if me 1-21 -> switch Grotle');
  assert.equal(scopeOf(withHp, 'if'), 'keyword.control.if.line');
  assert.equal(scopeOf(withHp, 'me'), 'variable.language.side.line');
  assert.equal(scopeOf(withHp, '1-21'), 'constant.numeric.hp.line');
  assert.equal(scopeOf(withHp, 'Grotle'), 'entity.name.type.mon.line');

  // <mon> fainted in a condition is a state (the mon is down at that decision), like alive: not an event of the last turn
  const thenFaint = tokens(grammar, '  then Kubfu fainted -> send Lopunny');
  assert.equal(scopeOf(thenFaint, 'then'), 'keyword.control.then.line');
  assert.equal(scopeOf(thenFaint, 'fainted'), 'constant.language.status.line');
});

test('v2: the events of the last turn', async () => {
  const grammar = await loadGrammar();

  const flinched = tokens(grammar, '  if flinched -> Gust');
  assert.equal(scopeOf(flinched, 'flinched'), 'support.constant.event.line');
  assert.equal(scopeOf(flinched, 'Gust'), 'support.function.move.line');

  const monFlinched = tokens(grammar, '  if Kubfu flinched -> Gust');
  assert.equal(scopeOf(monFlinched, 'Kubfu'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(monFlinched, 'flinched'), 'support.constant.event.line');

  const crit = tokens(grammar, '  if foe crit, me crit -> Gust');
  assert.deepEqual(crit.filter(token => token.text === 'foe' || token.text === 'me').map(token => token.scope), ['variable.language.side.line', 'variable.language.side.line']);
  assert.deepEqual(crit.filter(token => token.text === 'crit').map(token => token.scope), ['support.constant.event.line', 'support.constant.event.line']);

  const ate = tokens(grammar, '  if Kubfu ate iapapa -> Gust');
  assert.equal(scopeOf(ate, 'Kubfu'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(ate, 'ate'), 'support.constant.event.line');
  assert.equal(scopeOf(ate, 'iapapa'), 'string.unquoted.item.line');
  assert.equal(scopeOf(ate, 'Gust'), 'support.function.move.line');
  const ateWithSpace = tokens(grammar, '  if Kubfu ate Oran Berry, first turn -> Gust');
  assert.equal(scopeOf(ateWithSpace, 'Oran Berry'), 'string.unquoted.item.line');
  assert.equal(scopeOf(ateWithSpace, 'first turn'), 'support.constant.field.line');
  const ateNoItem = tokens(grammar, '  if Kubfu ate -> Gust');
  assert.equal(scopeOf(ateNoItem, 'ate'), 'support.constant.event.line');
  assert.equal(scopeOf(ateNoItem, 'Gust'), 'support.function.move.line');

  const ready = tokens(grammar, '  if not Spiky Shield ready and first turn -> Gust');
  assert.equal(scopeOf(ready, 'not'), 'keyword.operator.negation.line');
  assert.equal(scopeOf(ready, 'Spiky Shield'), 'support.function.move.line');
  assert.equal(scopeOf(ready, 'ready'), 'support.constant.pp.line');
  assert.equal(scopeOf(ready, 'first turn'), 'support.constant.field.line');

  const cameIn = tokens(grammar, '  if Lopunny came in -> lopunny_entry');
  assert.equal(scopeOf(cameIn, 'Lopunny'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(cameIn, 'came in'), 'support.constant.event.line');

  // fainted is a state, told like alive: "not <mon> fainted" is alive. It is no longer an event of the last turn, and `dead` is gone
  const fainted = tokens(grammar, '  if Kubfu fainted -> Gust');
  assert.equal(scopeOf(fainted, 'Kubfu'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(fainted, 'fainted'), 'constant.language.status.line');
  const alive = tokens(grammar, '  if Kubfu alive, not Lopunny fainted -> Gust');
  assert.equal(scopeOf(alive, 'alive'), 'constant.language.status.line');
  assert.equal(scopeOf(alive, 'not'), 'keyword.operator.negation.line');
  assert.deepEqual(alive.filter(token => token.text === 'fainted').map(token => token.scope), ['constant.language.status.line']);
  const dead = tokens(grammar, '  if Buizel dead -> Gust');
  assert.notEqual(scopeOf(dead, 'dead'), 'constant.language.status.line', 'dead is a plan error now: it is not coloured like a state');

  const negated = tokens(grammar, '  if not flinched -> Gust');
  assert.equal(scopeOf(negated, 'not'), 'keyword.operator.negation.line');
  assert.equal(scopeOf(negated, 'flinched'), 'support.constant.event.line');

  // in a full case the HP after a name is still an HP, and the old words keep their colors
  const hp = tokens(grammar, 'Kingdra fainted vs Kartana 4-190 -> send Pyroar');
  assert.equal(scopeOf(hp, 'fainted'), 'constant.language.hp.line');
});

test('v2: def blocks, helper calls, -> steer and any', async () => {
  const grammar = await loadGrammar();

  const def = tokens(grammar, 'def lopunny_entry:   # helper');
  assert.equal(scopeOf(def, 'def'), 'keyword.control.def.line');
  assert.equal(scopeOf(def, 'lopunny_entry'), 'entity.name.function.helper.line');
  assert.equal(scopeOf(def, ':'), 'punctuation.separator.matchup.line');
  assert.equal(scopeOf(def, '# helper'), 'comment.line.number-sign.line');

  const call = tokens(grammar, '  if Lopunny came in -> lopunny_entry');
  assert.equal(scopeOf(call, 'lopunny_entry'), 'entity.name.function.helper.line');
  const callInCase = tokens(grammar, 'Masquerain vs Lopunny -> lopunny_entry');
  assert.equal(scopeOf(callInCase, 'lopunny_entry'), 'entity.name.function.helper.line');
  const move = tokens(grammar, 'Masquerain vs Lopunny -> Quick Attack');
  assert.equal(scopeOf(move, 'Quick Attack'), 'support.function.move.line');

  // "any" (any mon in that slot) is colored like the HP words, never as a mon name
  const steer = tokens(grammar, 'any vs Kartana -> steer');
  assert.equal(scopeOf(steer, 'any'), 'constant.language.hp.line');
  assert.equal(scopeOf(steer, 'Kartana'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(steer, 'steer'), 'keyword.control.steer.line');
  const indentedSteer = tokens(grammar, '  if me 1-5 -> steer  # on purpose');
  assert.equal(scopeOf(indentedSteer, 'steer'), 'keyword.control.steer.line');
  const blockSteer = tokens(grammar, '  -> steer');
  assert.equal(scopeOf(blockSteer, 'steer'), 'keyword.control.steer.line');

  const hp = tokens(grammar, 'Masquerain any vs Kubfu any -> Gust');
  assert.deepEqual(hp.filter(token => token.text === 'any').map(token => token.scope), ['constant.language.hp.line', 'constant.language.hp.line']);
  const anyFoe = tokens(grammar, 'Masquerain vs any full -> Gust');
  assert.equal(scopeOf(anyFoe, 'any'), 'constant.language.hp.line');
  assert.equal(scopeOf(anyFoe, 'full'), 'constant.language.hp.line');
});

test('v2: whole plans tokenize line by line; no event word is ever taken for a mon', async () => {
  const grammar = await loadGrammar();
  for (const name of ['brawly_v2.line', 'brawly_v2_rich.line']) {
    let state = vsctm.INITIAL;
    for (const line of fs.readFileSync(path.join(__dirname, '..', 'fixtures', name), 'utf8').split('\n')) {
      const result = grammar.tokenizeLine(line, state);
      state = result.ruleStack;
      for (const token of result.tokens) {
        const word = line.slice(token.startIndex, token.endIndex).trim();
        if (['flinched', 'came in', 'steer', 'def'].includes(word)) assert.notEqual(token.scopes[token.scopes.length - 1], 'entity.name.type.mon.line', `${name}: "${word}" in "${line}"`);
      }
    }
  }
});

test('statements over several lines: every piece is coloured like the same piece on one line', async () => {
  const grammar = await loadGrammar();
  const lines = [
    'party: Arcanine-Hisui@Wise Glasses, Carracosta,',
    '  Roserade@Sitrus Berry, Floatzel',
    'start: Carracosta 11,',
    '  Floatzel 30',
    'Medicham full + Golisopod full',
    '    vs Perrserker full + Meowstic full',
    '    -> Fake Out > Perrserker',
    '     | First Impression > Meowstic',
    'Arcanine-Hisui + Ampharos vs Poliwrath + Crobat ->',
    '    switch Floatzel | Protect',
    'Medicham + Golisopod vs X + Y if me 1-20',
    '    and foe 1-50 -> Protect | Protect',
    'trust grind:',
    '  plan: Growl to -2,',
    '    Leppa refills Synthesis',
    '  risk: 0.1%',
    '',
    '# a comment after them',
    'Grotle vs Hitmontop full -> switch Togedemaru'
  ];
  let state = vsctm.INITIAL;
  const at = lines.map(line => { const result = grammar.tokenizeLine(line, state); state = result.ruleStack;
    return result.tokens.map(token => ({ text: line.slice(token.startIndex, token.endIndex).trim(), scope: token.scopes[token.scopes.length - 1] })).filter(token => token.text); });
  const scope = (n, text) => (at[n].find(token => token.text === text) || {}).scope;
  assert.equal(scope(1, 'Roserade'), 'entity.name.type.mon.line');
  assert.equal(scope(1, 'Sitrus Berry'), 'string.unquoted.item.line');
  assert.equal(scope(3, 'Floatzel'), 'entity.name.type.mon.line');
  assert.equal(scope(3, '30'), 'constant.numeric.hp.line');
  assert.equal(scope(4, '+'), 'keyword.operator.plus.line');
  assert.equal(scope(4, 'Golisopod'), 'entity.name.type.mon.line');
  assert.equal(scope(5, 'vs'), 'keyword.operator.vs.line');
  assert.equal(scope(5, 'Meowstic'), 'entity.name.type.mon.line');
  assert.equal(scope(7, '|'), 'keyword.operator.pipe.line');
  assert.equal(scope(7, 'First Impression'), 'support.function.move.line');
  assert.equal(scope(8, '->'), 'keyword.operator.arrow.line');
  assert.equal(scope(9, 'switch'), 'keyword.control.switch.line', 'an action part left open goes on to the next line');
  assert.equal(scope(9, 'Protect'), 'support.function.move.line');
  assert.equal(scope(10, 'if'), 'keyword.control.if.line');
  assert.equal(scope(11, 'foe'), 'variable.language.side.line');
  assert.equal(scope(14, 'Leppa refills Synthesis'), 'string.unquoted.trust.line');
  assert.equal(scope(15, 'risk'), 'keyword.other.trust-key.line');
  assert.equal(at[17][0].scope, 'comment.line.number-sign.line');
  assert.equal(scope(18, 'Togedemaru'), 'entity.name.type.mon.line', 'the next statement starts fresh');
  assert.equal(scope(18, 'switch'), 'keyword.control.switch.line');
});

test('the edit: header, on one line and as a block', async () => {
  const grammar = await loadGrammar();
  const list = tokens(grammar, 'edit: Torterra lvl: 40, Torterra Earthquake > Bulldoze # prep');
  assert.equal(scopeOf(list, 'edit'), 'keyword.other.header-key.line');
  assert.equal(scopeOf(list, 'lvl'), 'keyword.operator.edit.line');
  assert.equal(scopeOf(list, '>'), 'keyword.operator.edit.line');
  assert.equal(scopeOf(list, '40'), 'constant.numeric.level.line');
  assert.equal(scopeOf(list, '# prep'), 'comment.line.number-sign.line');
  // a block: the deeper lines stay in it, the next line at the left margin is a case again
  let state = vsctm.INITIAL;
  const scopes = [];
  for (const line of ['edit:', '  Krokorok > Krookodile', '  Krookodile ability: Intimidate', 'Torterra vs Magnezone -> Earthquake']) {
    const result = grammar.tokenizeLine(line, state);
    scopes.push(result.tokens.map(token => [line.slice(token.startIndex, token.endIndex), token.scopes[token.scopes.length - 1]]));
    state = result.ruleStack;
  }
  assert.ok(scopes[1].some(([text, scope]) => text === '>' && scope === 'keyword.operator.edit.line'));
  assert.ok(scopes[2].some(([text, scope]) => text === 'ability' && scope === 'keyword.operator.edit.line'));
  assert.ok(!scopes[3].some(([, scope]) => scope === 'keyword.operator.edit.line'), 'the case below is out of the block');
  assert.ok(scopes[3].some(([, scope]) => /mon/.test(scope)));
});

test('one of several foes of a species: the level is part of the name', async () => {
  const grammar = await loadGrammar();
  const list = tokens(grammar, 'Primarina 40+ vs Luvdisc Lv80 1-50 if Luvdisc Lv70 fainted -> Moonblast');
  assert.equal(scopeOf(list, 'Luvdisc Lv80'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(list, 'Moonblast'), 'support.function.move.line');
});

test('mega is the word on either side of a target and before a pivot\'s to; a move that starts with Mega is not cut up', async () => {
  const grammar = await loadGrammar();
  for (const action of ['U-turn mega > Meowstic to Roserade', 'U-turn > Meowstic mega to Roserade', 'Fake Out | U-turn mega > Meowstic']) {
    const list = tokens(grammar, `Beedrill + Togedemaru vs Perrserker + Meowstic -> ${action}`);
    assert.equal(scopeOf(list, 'U-turn'), 'support.function.move.line', action);
    assert.equal(scopeOf(list, 'mega'), 'storage.modifier.mega.line', action);
    if (/ to /.test(action)) assert.equal(scopeOf(list, 'Roserade'), 'entity.name.type.mon.line', action);
  }
  const plain = tokens(grammar, 'A vs B -> U-turn mega to Roserade');
  assert.equal(scopeOf(plain, 'mega'), 'storage.modifier.mega.line');
  assert.equal(scopeOf(plain, 'to'), 'keyword.control.to.line');
  assert.equal(scopeOf(tokens(grammar, 'A vs B -> Mega Punch > Gyarados'), 'Mega Punch'), 'support.function.move.line');
});
