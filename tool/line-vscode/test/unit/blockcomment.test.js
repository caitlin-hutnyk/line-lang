'use strict';

// ### opens and closes a block comment (user, 2026-12-18): the editor blanks block-commented text the way the checker does,
// colours it as a comment, and its writers leave the real text alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const { maskBlocks, hasBlockMark, locateCases } = require('../../src/core/lines');
const { splitLines } = require('../../src/core/viewmodel');
const checker = require(path.join(__dirname, '..', '..', '..', 'checker', 'line.js'));

const SAMPLES = [
  'trainer: Team Aqua Grunt Museum #2 ### a note ###\nMasquerain vs Kubfu -> Gust\n### IDEAS\nMasquerain vs Kubfu -> Bug Buzz\n###\n## a header\n#### also one\nMasquerain vs Kubfu 1-20 -> Gust ### inline ### \n# a line comment ### not a block\nMasquerain vs Kubfu 21-40 -> Gust',
  'Masquerain vs Kubfu -> Gust\n### never closed\nMasquerain vs Kubfu -> Bug Buzz',
  'live: Masquerain ### stays\nMasquerain vs Kubfu -> Gust ###\n  then -> Bug Buzz\n### -> Gust'
];

test('maskBlocks: the same text and open block as the checker, on examples and every .line file in the repository', () => {
  const files = SAMPLES.slice();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.line')) files.push(fs.readFileSync(full, 'utf8'));
    }
  };
  for (const dir of ['tool/checker/plans', 'examples', 'play', 'v2'].map(d => path.join(__dirname, '..', '..', '..', '..', d))) if (fs.existsSync(dir)) walk(dir);
  for (const text of files) {
    const ours = maskBlocks(text.split('\n')), theirs = checker.maskBlocks(text.split('\n'));
    assert.deepStrictEqual([...ours], [...theirs]);
    assert.equal(ours.open, theirs.open);
    ours.forEach((line, k) => assert.equal(line.length, text.split('\n')[k].length));
  }
});

test('maskBlocks: what is blanked', () => {
  const masked = splitLines(SAMPLES[0]);
  assert.equal(masked[0].trimEnd(), 'trainer: Team Aqua Grunt Museum #2');
  assert.equal(masked[3].trim(), '');
  assert.equal(masked[5], '## a header');
  assert.equal(masked[7].trimEnd(), 'Masquerain vs Kubfu 1-20 -> Gust');
  assert.equal(masked[8], '# a line comment ### not a block');
  assert.equal(masked.open, null);
  assert.equal(splitLines(SAMPLES[1]).open, 1);
  assert.equal(splitLines(SAMPLES[2])[0], 'live: Masquerain ### stays');
});

test('a case inside a block comment is not located', () => {
  const text = 'Masquerain vs Kubfu -> Gust\n### IDEAS\nMasquerain vs Kubfu -> Bug Buzz\n###\nMasquerain vs Kubfu -> Bug Buzz';
  const rows = [{ line: 3, text: 'Masquerain vs Kubfu -> Bug Buzz' }, { line: 1, text: 'Masquerain vs Kubfu -> Gust' }];
  assert.deepEqual(locateCases(text.split('\n'), rows), [2, 0]);   // unmasked, the commented copy on line 3 would win
  assert.deepEqual(locateCases(splitLines(text), rows), [4, 0]);    // masked: the real case on line 5
});

test('hasBlockMark: only a run of exactly three', () => {
  assert.deepEqual(['###', '### IDEAS', 'x ### y', '##', '####', '# ## #', '#####'].map(hasBlockMark), [true, true, true, false, false, false, false]);
});

test('grammar: a block comment colours every line it covers', async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer;
  await oniguruma.loadWASM(wasm).catch(() => {});
  const grammarPath = path.join(__dirname, '../../syntaxes/line.tmLanguage.json');
  const registry = new vsctm.Registry({
    onigLib: Promise.resolve({ createOnigScanner: s => new oniguruma.OnigScanner(s), createOnigString: t => new oniguruma.OnigString(t) }),
    loadGrammar: async scope => (scope === 'source.line' ? vsctm.parseRawGrammar(fs.readFileSync(grammarPath, 'utf8'), grammarPath) : null)
  });
  const grammar = await registry.loadGrammar('source.line');
  let stack = vsctm.INITIAL;
  const scopes = ['### IDEAS', 'Masquerain vs Kubfu -> Bug Buzz', '###', 'Masquerain vs Kubfu -> Gust'].map(text => {
    const r = grammar.tokenizeLine(text, stack); stack = r.ruleStack;
    return r.tokens.filter(t => text.slice(t.startIndex, t.endIndex).trim()).every(t => t.scopes.includes('comment.block.line'));
  });
  assert.deepEqual(scopes, [true, true, true, false]);
});

test('language configuration: ### toggles a block comment', () => {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../../language-configuration.json'), 'utf8'));
  assert.deepEqual(config.comments, { lineComment: '#', blockComment: ['###', '###'] });
});
