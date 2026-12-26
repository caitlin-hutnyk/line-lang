'use strict';

/*
 * Line is case-insensitive everywhere: keywords (`vs`, `if`, `then`, `switch`, `to`, `mega`, `first turn`, `left`, `and`, the header names, `def`, ...) and
 * names (mons, moves, items, trainer, helpers) match in any case, and names keep the case they are written in. Everything that reads the text of a plan
 * does the same: the colours, completion, the helpers over the lines, the move action and the quick fix.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const {
  stripComment,
  normalizeLine,
  findHeaderLine,
  isElseLine,
  lastMainLine,
  locateCases,
  helpersFromLines,
  partyNamesFromLines,
  savesFromLines,
  editsFromLines,
  applyEditsToBox,
  logicalLines,
  statementPrefix,
  inheritedOurNames,
  trainerFromLines,
  boxPathFromLines
} = require('../../src/core/lines');
const { moveCaseAbove, matchupOf, kindOf } = require('../../src/core/move');
const { completionContext, completionItems } = require('../../src/core/completion');
const { isSteerCase } = require('../../src/core/planned');
const { pivotOf } = require('../../src/core/tree');
const { makeVscode, installVscode, documentFor } = require('./vscode-stub');

/* ---------- the colours ---------- */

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
/** [{text, scope}] of a line: the most specific scope of each token that is not blank. */
const tokens = (grammar, text) =>
  grammar
    .tokenizeLine(text, vsctm.INITIAL)
    .tokens.map(token => ({ text: text.slice(token.startIndex, token.endIndex), scope: token.scopes[token.scopes.length - 1] }))
    .filter(token => token.text.trim() !== '');
const scopeOf = (list, text) => (list.find(token => token.text.toLowerCase() === text.toLowerCase()) || {}).scope;

/** Every keyword of the language, as it is written in lines below (the words that are never a name). Multi-word ones first. */
const KEYWORDS = [
  'first turn', 'not first turn', 'trick room', 'electric terrain', 'grassy terrain', 'misty terrain', 'psychic terrain', 'light screen', 'aurora veil', 'came in',
  'trainer', 'box', 'party', 'start', 'sacks', 'save', 'turns', 'live', 'def', 'vs', 'if', 'then', 'for', 'and', 'no', 'not', 'to', 'switch', 'send', 'steer', 'mega',
  'full', 'any', 'fainted', 'none', 'me', 'foe', 'our', 'crit', 'ate', 'flinched', 'left', 'ready', 'spare', 'web', 'rocks', 'sun', 'rain', 'sand', 'hail', 'tailwind', 'reflect',
  'safeguard', 'brn', 'par', 'psn', 'tox', 'slp', 'frz', 'healthy', 'alive', 'confused', 'encore', 'substitute', 'loafing', 'item', 'atk', 'spa', 'spd', 'spe'
];
const shout = text => text.replace(new RegExp(String.raw`\b(${KEYWORDS.join('|').replace(/ /g, String.raw`\s`)})\b`, 'g'), word => word.toUpperCase());
/** Words in the written case of a title: "Fake Out" stays, `first turn` becomes `First Turn`. */
const capitalise = text => text.replace(new RegExp(String.raw`\b(${KEYWORDS.join('|').replace(/ /g, String.raw`\s`)})\b`, 'g'), word => word.replace(/\b\w/g, letter => letter.toUpperCase()));

const LINES = [
  'trainer: Leader Brawly',
  'box: tool/checker/plans/brawly2_order_box.txt',
  'party: Masquerain@Oran Berry, Mr. Mime{lvl=33}, Paras',
  'start: Masquerain 20, Paras 14:brn',
  'sacks: Paras, Sealeo',
  'save: Togedemaru Fake Out for Combusken and Poliwhirl',
  'turns: 40',
  'live: --start "A=1"',
  'def early_poliwhirl:',
  'Masquerain full vs Kubfu any -> Gust',
  'Togedemaru vs Combusken if first turn and Fake Out 2+ left -> U-turn to Masquerain',
  'Togedemaru vs Combusken if no Fake Out spare, me crit, foe atk +1 -> switch Masquerain',
  'Togedemaru vs Hitmontop if Hitmontop 0-18 and Kubfu ate Iapapa Berry and not Web -> Fake Out mega',
  'Togedemaru vs Poliwhirl if our tailwind, foe light screen, trick room, sun -> steer',
  'Togedemaru vs Poliwhirl if Hitmontop slp, Lopunny fainted, Kubfu came in, flinched -> send Paras',
  'Togedemaru vs Combusken if not Spiky Shield ready, first turn -> Fake Out',
  'Togedemaru vs Combusken -> Mega Punch',
  'Togedemaru vs Combusken -> Mega Punch mega',
  'Togedemaru vs Hitmontop if Sand Attack left and Trick Room spare -> Spark',
  'Togedemaru vs Hitmontop if foe not encore, me encore -> Encore',
  'Togedemaru vs Slaking if not foe loafing -> Spiky Shield',
  '  if flinched and me crit -> Gust',
  '  then Togedemaru vs Hitmontop if no Fake Out left -> Spark',
  '  first turn and Fake Out left -> Fake Out',
  'Togedemaru vs Hitmontop:'
];

test('grammar: a line with every keyword shouted, or in title case, is coloured exactly like the same line in lower case', async () => {
  const grammar = await loadGrammar();
  for (const line of LINES) {
    const base = tokens(grammar, line);
    for (const [label, variant] of [['upper case', shout(line)], ['title case', capitalise(line)]]) {
      const other = tokens(grammar, variant);
      assert.deepEqual(
        other.map(token => [token.text.toLowerCase(), token.scope]),
        base.map(token => [token.text.toLowerCase(), token.scope]),
        `${label}: ${variant}`
      );
    }
  }
  // the variants really are different text (the test would be empty otherwise)
  assert.notEqual(shout(LINES[10]), LINES[10]);
  assert.equal(shout(LINES[10]), 'Togedemaru VS Combusken IF FIRST TURN AND Fake Out 2+ LEFT -> U-turn TO Masquerain');
});

test('grammar: spot checks of the keywords in capitals', async () => {
  const grammar = await loadGrammar();
  const header = tokens(grammar, 'TRAINER: Leader Brawly');
  assert.deepEqual([scopeOf(header, 'TRAINER'), scopeOf(header, 'Leader Brawly')], ['keyword.other.header-key.line', 'entity.name.class.trainer.line']);
  assert.equal(scopeOf(tokens(grammar, 'Save: Togedemaru Fake Out FOR Combusken AND Poliwhirl'), 'FOR'), 'keyword.operator.for.line');
  assert.equal(scopeOf(tokens(grammar, 'DEF early_x:'), 'DEF'), 'keyword.control.def.line');
  const full = tokens(grammar, 'Togedemaru VS Combusken IF First Turn AND Fake Out 2+ LEFT -> U-Turn TO Masquerain');
  assert.deepEqual(
    ['VS', 'IF', 'First Turn', 'AND', 'LEFT', 'TO', 'U-Turn'].map(word => scopeOf(full, word)),
    ['keyword.operator.vs.line', 'keyword.control.if.line', 'support.constant.field.line', 'keyword.operator.logical.and.line', 'support.constant.pp.line', 'keyword.control.to.line', 'support.function.move.line']
  );
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Combusken -> STEER'), 'STEER'), 'keyword.control.steer.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Combusken -> SWITCH Masquerain'), 'SWITCH'), 'keyword.control.switch.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Combusken -> Fake Out MEGA'), 'MEGA'), 'storage.modifier.mega.line');
  assert.equal(scopeOf(tokens(grammar, '  THEN Togedemaru vs Hitmontop IF no Fake Out left -> Spark'), 'THEN'), 'keyword.control.then.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop if Kubfu ATE Iapapa -> Spark'), 'ATE'), 'support.constant.event.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop if Hitmontop SLP -> Spark'), 'SLP'), 'constant.language.status.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru Full vs Combusken ANY -> Spark'), 'Full'), 'constant.language.hp.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop if Foe ATK +1 -> Spark'), 'ATK'), 'variable.parameter.stat.line');
});

test('grammar: a name that is made of keyword words in another case is still a name', async () => {
  const grammar = await loadGrammar();
  // moves whose first word is a keyword: the move, not the keyword and a word
  const mega = tokens(grammar, 'Togedemaru vs Combusken -> Mega Punch');
  assert.equal(scopeOf(mega, 'Mega Punch'), 'support.function.move.line');
  assert.ok(mega.every(token => token.scope !== 'storage.modifier.mega.line'));
  const drain = tokens(grammar, 'Togedemaru vs Combusken -> Mega Drain mega');
  assert.deepEqual([scopeOf(drain, 'Mega Drain'), drain[drain.length - 1].scope], ['support.function.move.line', 'storage.modifier.mega.line']);
  // PP conditions about such moves
  const pp = tokens(grammar, 'Togedemaru vs Hitmontop if Sand Attack left and Trick Room spare and Rain Dance 1-2 left -> Spark');
  assert.deepEqual(['Sand Attack', 'Trick Room', 'Rain Dance'].map(word => scopeOf(pp, word)), Array(3).fill('support.function.move.line'));
  assert.ok(pp.every(token => token.scope !== 'support.constant.field.line'), 'no weather in a move name');
  // encore is a condition, and a move when it is about its PP
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop if foe not encore -> Spark'), 'encore'), 'constant.language.status.line');
  assert.equal(scopeOf(tokens(grammar, 'Togedemaru vs Hitmontop if Encore 5 left -> Spark'), 'Encore'), 'support.function.move.line');
  // the same words alone are the conditions
  const field = tokens(grammar, 'Togedemaru vs Hitmontop if Sand and Trick Room and Rain -> Spark');
  assert.deepEqual(['Sand', 'Trick Room', 'Rain'].map(word => scopeOf(field, word)), Array(3).fill('support.constant.field.line'));
  // mons and items
  const names = tokens(grammar, 'party: Mr. Mime@Sitrus Berry, Mime Jr.');
  assert.equal(scopeOf(names, 'Mr. Mime'), 'entity.name.type.mon.line');
  assert.equal(scopeOf(names, 'Sitrus Berry'), 'string.unquoted.item.line');
});

/* ---------- the helpers over the lines of a plan ---------- */

test('lines: headers, helpers, party and saves are found in any case', () => {
  const plan = [
    'TRAINER: Leader Brawly',
    'Box: v2/box.txt',
    'PARTY: Masquerain@Oran Berry, Mr. Mime{lvl=33}, Paras',
    'Save: Togedemaru Fake Out FOR Combusken AND Poliwhirl # one each',
    'TURNS: 40',
    'Masquerain VS Kubfu -> Gust',
    'DEF Early_Poliwhirl:',
    '  Togedemaru vs Poliwhirl -> Spark'
  ];
  assert.equal(findHeaderLine(plan, 'trainer'), 0);
  assert.equal(findHeaderLine(plan, 'party'), 2);
  assert.equal(trainerFromLines(plan), 'Leader Brawly');
  assert.equal(boxPathFromLines(plan), 'v2/box.txt');
  assert.deepEqual(partyNamesFromLines(plan), ['Masquerain', 'Mr. Mime', 'Paras']);
  assert.deepEqual(helpersFromLines(plan), [{ name: 'Early_Poliwhirl', line: 6 }]);
  // (Togedemaru is not in this party: the first word is the mon, as the checker's own error will say)
  assert.deepEqual(savesFromLines(plan), [{ mon: 'Togedemaru', move: 'Fake Out', foes: ['Combusken', 'Poliwhirl'], line: 3 }]);
  assert.equal(lastMainLine(plan), 5, 'the last line of the main plan is before the DEF block');
  assert.equal(stripComment('LIVE: --start "A#1" # not a comment'), 'LIVE: --start "A#1" # not a comment', 'a live line keeps its #');
  assert.equal(normalizeLine('  Masquerain   VS Kubfu -> Gust  # why'), 'Masquerain VS Kubfu -> Gust', 'the written case is kept');
  assert.equal(isElseLine('ELSE STEER'), true);
  assert.equal(isElseLine('Else steer # old'), true);
  assert.equal(isElseLine('Elsewhere vs Kubfu -> Gust'), false);
});

test('lines: a save: line in capitals is read with the party mon, its move and the foes', () => {
  const plan = ['party: Togedemaru@Oran Berry, Mr. Mime', 'SAVE: Togedemaru Fake Out FOR Combusken AND Poliwhirl, Hitmontop', 'save: mr. mime Psychic for Kubfu'];
  assert.deepEqual(savesFromLines(plan), [
    { mon: 'Togedemaru', move: 'Fake Out', foes: ['Combusken', 'Poliwhirl', 'Hitmontop'], line: 1 },
    { mon: 'Mr. Mime', move: 'Psychic', foes: ['Kubfu'], line: 2 }
  ]);
});

test('lines: the matchup of a block and an if line is found in any case', () => {
  const plan = ['Togedemaru Any VS Combusken Full:', '  FIRST TURN -> Fake Out', '  If flinched -> Spark', 'Masquerain VS Kubfu -> switch Togedemaru'];
  // (names keep the case they are written in)
  assert.deepEqual(inheritedOurNames(plan, 1), ['Togedemaru']);
  assert.deepEqual(inheritedOurNames(plan, 2), ['Togedemaru']);
  assert.deepEqual(inheritedOurNames(plan.map(line => line.toLowerCase()), 1), ['togedemaru']);
});

test('locateCases: the checker may print a case in another case than it was written in', () => {
  const plan = ['trainer: x', 'Masquerain VS Kubfu -> Gust', 'MASQUERAIN vs LOPUNNY -> Quick Attack'];
  assert.deepEqual(locateCases(plan, [{ line: 2, text: 'masquerain vs kubfu -> gust' }, { line: 3, text: 'Masquerain vs Lopunny -> Quick Attack' }]), [1, 2]);
  assert.deepEqual(locateCases(plan, [{ line: 2, text: 'Masquerain vs Nobody -> Gust' }]), [-1]);
});

/* ---------- completion ---------- */

const completionData = {
  boxMons: [
    { species: 'Togedemaru', nickname: '', handle: 'Togedemaru', item: '', level: 21, moves: ['U-turn', 'Spark', 'Fake Out'] },
    { species: 'Masquerain', nickname: '', handle: 'Masquerain', item: '', level: 21, moves: ['Gust', 'Volt Switch'] }
  ],
  partyNames: ['Togedemaru', 'Masquerain'],
  foes: ['Hitmontop', 'Poliwhirl', 'Combusken'],
  trainers: [{ name: 'Leader Brawly', note: '' }],
  boxFiles: ['v2/box.txt'],
  items: ['Oran Berry'],
  helpers: [],
  saves: [{ mon: 'Togedemaru', move: 'Fake Out', foes: ['Combusken'], line: 4 }]
};
const complete = (text, extra = {}) => {
  const data = { ...completionData, ...extra };
  const context = completionContext(text, text.length, data);
  return { context, items: completionItems(context, data) };
};
const kindOfContext = text => complete(text).context.kind;

test('completion: the same contexts for a line in capitals as for the same line in lower case', () => {
  for (const line of [
    'trainer: ', 'box: ', 'party: ', 'party: Togedemaru@', 'start: ', 'turns: ', 'save: ', 'save: Togedemaru ', 'save: Togedemaru Fake Out ', 'save: Togedemaru Fake Out for ',
    'save: Togedemaru Fake Out for Combusken and ',
    'Togedemaru vs Hitmontop if ', 'Togedemaru vs Hitmontop if first turn and ', 'Togedemaru vs Hitmontop if no Fake Out ', 'Togedemaru vs Hitmontop if Fake Out 2+ ',
    'Togedemaru vs Hitmontop if Hitmontop ', 'Togedemaru vs Hitmontop if Hitmontop ate ', 'Togedemaru vs Hitmontop -> ', 'Togedemaru vs Hitmontop -> switch ',
    'Togedemaru vs Hitmontop -> U-turn ', 'Togedemaru vs Hitmontop -> U-turn to ', 'Togedemaru ', 'Togedemaru vs ', '  if ', '  then ', '  then Togedemaru vs Hitmontop if '
  ]) {
    const lower = complete(line);
    for (const variant of [shout(line), capitalise(line)]) {
      const other = complete(variant);
      assert.deepEqual([other.context.kind, other.context.partial, other.context.start], [lower.context.kind, lower.context.partial, lower.context.start], variant);
      assert.deepEqual(other.items.map(item => item.label), lower.items.map(item => item.label), variant);
    }
  }
  assert.equal(kindOfContext('TRAINER: '), 'trainer-name');
  assert.equal(kindOfContext('Save: Togedemaru Fake Out FOR '), 'save-foe');
  assert.equal(kindOfContext('Togedemaru VS Hitmontop IF First Turn AND '), 'condition');
  assert.equal(kindOfContext('Togedemaru VS Hitmontop -> U-Turn '), 'pivot-word');
  assert.deepEqual(complete('Togedemaru VS Hitmontop IF Fake Out ').items.map(item => item.label).slice(0, 2), ['left', 'spare']);
  assert.equal(kindOfContext('Togedemaru VS Hitmontop -> SWITCH '), 'switch-target');
  assert.equal(kindOfContext('  IF '), 'condition', 'an if line: the keyword is not part of what follows it');
  assert.equal(kindOfContext('TURNS: '), 'none');
  assert.equal(kindOfContext('LIVE: --x'), 'none');
});

test('completion: a mon and a move are recognised in any case', () => {
  assert.equal(kindOfContext('togedemaru vs hitmontop if fake out '), 'condition-suffix');
  assert.equal(kindOfContext('TOGEDEMARU vs HITMONTOP if FAKE OUT 2+ '), 'condition-suffix');
  assert.deepEqual(complete('togedemaru vs hitmontop if FAKE OUT ').items.map(item => item.label).slice(0, 2), ['left', 'spare']);
  assert.equal(kindOfContext('save: TOGEDEMARU '), 'save-move');
  assert.equal(kindOfContext('save: togedemaru FAKE OUT '), 'save-for');
  assert.equal(kindOfContext('togedemaru vs hitmontop -> u-TURN '), 'pivot-word');
  // a move that is not one of the mon that is in is still not offered a `left`, whatever its case
  assert.equal(kindOfContext('togedemaru vs hitmontop if GUST '), 'condition');
});

/* ---------- the move action and the quick fix ---------- */

test('move: lines in capitals are cases, and the cases in between that it would hide are found in any case', () => {
  assert.equal(kindOf('Masquerain VS Kubfu IF flinched -> Gust'), 'case');
  assert.equal(kindOf('  IF flinched -> Gust'), 'if');
  assert.equal(kindOf('  THEN Masquerain vs Kubfu -> Gust'), 'if');
  assert.equal(kindOf('TRAINER: x'), null);
  assert.equal(kindOf('DEF early_x:'), null);
  assert.equal(kindOf('SAVE: Togedemaru Fake Out for Combusken'), null);
  assert.deepEqual(matchupOf('Paras VS Combusken IF Combusken slp -> switch Sealeo'), { ours: 'paras', foes: 'combusken' });
  const plan = ['ANY VS Combusken Full -> switch Paras', 'Paras VS Combusken IF Combusken slp -> switch Sealeo', 'PARAS vs COMBUSKEN -> Spore'];
  const result = moveCaseAbove(plan, 2, 0);
  assert.equal(result.ok, true);
  assert.equal(result.firstLine, 1, 'the case in between for the same mons goes along, whatever its case');
  assert.deepEqual(result.lines, [plan[1], plan[2], plan[0]]);
  // and a case that would hide the one it goes above
  assert.match(moveCaseAbove(['A VS B Full -> x', 'a vs b -> y'], 1, 0).reason, /another case for the same mons/);
});

test('quick fix: Delete this line is offered on an ELSE STEER line, in any case', () => {
  const vscode = makeVscode();
  const restore = installVscode(vscode);
  delete require.cache[require.resolve('../../src/code-actions')];
  try {
    const { LineCodeActions } = require('../../src/code-actions');
    for (const written of ['else steer', 'ELSE STEER', 'Else Steer # old']) {
      const document = documentFor(['trainer: x', 'A vs B -> Gust', written].join('\n'));
      const actions = new LineCodeActions().provideCodeActions(document, null, { diagnostics: [{ code: 'else-steer', range: { start: { line: 2 } } }] });
      assert.equal(actions.length, 1, written);
      assert.equal(actions[0].title, 'Delete this line');
    }
    // a line that merely starts with the letters is not an else line
    const other = documentFor(['trainer: x', 'Elsewhere vs B -> Gust'].join('\n'));
    assert.equal(new LineCodeActions().provideCodeActions(other, null, { diagnostics: [{ code: 'else-steer', range: { start: { line: 1 } } }] }).length, 0);
  } finally {
    restore();
    delete require.cache[require.resolve('../../src/code-actions')];
  }
});

test('the model readers: a steer or a pivot action in capitals', () => {
  assert.equal(isSteerCase('Togedemaru vs Combusken if not first turn -> STEER'), true);
  assert.equal(isSteerCase('Togedemaru vs Combusken -> Steer # on purpose'), true);
  assert.deepEqual(pivotOf('Togedemaru VS Solrock -> U-TURN TO Linoone-Galar'), { move: 'U-TURN', to: 'Linoone-Galar' });
  assert.deepEqual(pivotOf('Togedemaru vs Solrock -> baton pass to Sealeo'), { move: 'baton pass', to: 'Sealeo' });
});

test('completion: after an HP word in capitals the next word is offered, as after the same word in lower case', () => {
  for (const line of ['Togedemaru FULL ', 'Togedemaru Any ', 'Togedemaru FAINTED ', 'Togedemaru 12-30 ', 'Togedemaru vs Hitmontop FULL ', 'Togedemaru vs Hitmontop ANY ']) {
    assert.deepEqual(complete(line).items.map(item => item.label), complete(line.toLowerCase().replace('togedemaru', 'Togedemaru').replace('hitmontop', 'Hitmontop')).items.map(item => item.label), line);
    assert.notEqual(complete(line).context.kind, 'none', line);
  }
  assert.equal(kindOfContext('Togedemaru FULL '), 'after-our-hp');
  assert.equal(kindOfContext('Togedemaru vs Hitmontop FULL '), 'after-foe-hp');
});

test('edit: changes, read like the checker reads them, and the box they leave for completion', () => {
  const plan = ['trainer: Leader Wattson', 'party: Torterra, Togedemaru@Rawst Berry, Krokorok', 'edit:', '  Torterra lvl: 40', '  Torterra Earthquake > Seed Bomb  # TM',
    '  Togedemaru Iron Head', '  Krokorok > Krookodile', '  Krookodile ability: Intimidate', '  Krookodile Earthquake', 'edit: Pikachu lvl: 3', 'Torterra vs Magnezone -> Earthquake'];
  assert.deepEqual(editsFromLines(plan), [
    { mon: 'Torterra', level: 40, line: 2 },
    { mon: 'Torterra', learn: 'Earthquake', over: 'Seed Bomb', line: 2 },
    { mon: 'Togedemaru', learn: 'Iron Head', line: 2 },
    { mon: 'Krokorok', species: 'Krookodile', line: 2 },
    { mon: 'Krokorok', learn: 'Earthquake', line: 2 }
  ]);
  const box = [{ handle: 'Torterra', species: 'Torterra', level: 36, moves: ['Seed Bomb', 'Synthesis'] }, { handle: 'Togedemaru', species: 'Togedemaru', level: 35, moves: ['Zing Zap', 'Fake Out'] },
    { handle: 'Krokorok', species: 'Krokorok', level: 35, moves: ['Crunch'] }];
  const edited = applyEditsToBox(box, plan);
  assert.deepEqual(edited.map(mon => [mon.species, mon.level, mon.moves]), [['Torterra', 40, ['Earthquake', 'Synthesis']], ['Togedemaru', 35, ['Zing Zap', 'Fake Out', 'Iron Head']], ['Krookodile', 35, ['Crunch', 'Earthquake']]]);
  assert.deepEqual(box[0].moves, ['Seed Bomb', 'Synthesis'], 'the box itself is untouched');
  // the block is one statement, its lines joined by commas; the case under it is not part of it
  assert.equal(logicalLines(plan)[2], 'edit: Torterra lvl: 40, Torterra Earthquake > Seed Bomb, Togedemaru Iron Head, Krokorok > Krookodile, Krookodile ability: Intimidate, Krookodile Earthquake');
  assert.equal(logicalLines(plan)[10], 'Torterra vs Magnezone -> Earthquake');
  assert.equal(statementPrefix([...plan.slice(0, 5), '  Toge'], 5).text, 'edit: Torterra lvl: 40, Torterra Earthquake > Seed Bomb, Toge');
});
