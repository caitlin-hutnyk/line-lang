'use strict';
/*
 * engine/js/build.js judging a build against its sources, on a small stand-in checkout (a copy of build.js and pins.txt, a tiny
 * Makefile and placeholder inputs), so it runs in a second and never builds anything. Covers the device that had an engine before
 * setup existed (a binary, no stamp): its sources must be read, not taken as missing, so an old binary is stale and a newer one is
 * adopted with a real stamp. Exit 1 on a failure.
 *   node tool/setup/test-build.js
 */
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert/strict');

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCES = ['engine/src/a.cpp', 'engine/src/a.h', 'engine/src/addon.cpp', 'engine/src/checker.cpp', 'engine/gen/export.js',
  'engine/gen/export_ai.js', 'engine/js/fixture.js', 'tool/sim/rnbmod.js', 'tool/lib/data.js', 'tool/lib/rom_moves.json',
  'calc/dist/calc/items.js', 'tool/package-lock.json'];
const GENERATED = ['engine/data/dex.json', 'engine/data/aidex.json'];

const makeCheckout = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rnb-buildtest-'));
  const write = (relative, text) => {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  };
  write('engine/Makefile', 'SRC = src/a.cpp\nHDR = src/a.h\nAI_SRC =\nAI_HDR =\nCXXFLAGS ?= -O2\n');
  for (const relative of [...SOURCES, ...GENERATED]) write(relative, `${relative}\n`);
  write('engine/js/build.js', fs.readFileSync(path.join(ROOT, 'engine', 'js', 'build.js')));
  write('tool/setup/pins.txt', fs.readFileSync(path.join(ROOT, 'tool', 'setup', 'pins.txt')));
  return root;
};

// file times a minute apart, so "newer" never depends on the file system's clock resolution
const setTime = (file, secondsFromNow) => {
  const when = new Date(Date.now() + secondsFromNow * 1000);
  fs.utimesSync(file, when, when);
};

const tests = [];
const test = (name, run) => tests.push({ name, run });

const withCheckout = run => () => {
  const root = makeCheckout();
  try {
    const build = require(path.join(root, 'engine', 'js', 'build.js'));
    const sources = fs.readdirSync(root, { recursive: true }).map(relative => path.join(root, relative)).filter(file => fs.statSync(file).isFile());
    for (const file of sources) setTime(file, -600);
    run({ root, build, binary: build.BINARY, stamp: path.join(root, 'engine', 'build', 'rnb_engine.stamp.json') });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const placeBinary = (binary, secondsFromNow) => {
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, 'not a real addon');
  setTime(binary, secondsFromNow);
};

test('no binary: missing', withCheckout(({ build }) => {
  assert.equal(build.status().state, 'missing');
}));

test('a binary from before setup, older than a source: stale (its sources are read, not taken as missing)', withCheckout(({ root, build, binary }) => {
  placeBinary(binary, -300);
  setTime(path.join(root, 'engine', 'src', 'a.cpp'), -60);
  const now = build.status();
  assert.equal(now.state, 'stale');
  assert.equal(Object.values(now.current.files).filter(entry => entry.missing).length, 0);
}));

test('a binary from before setup, newer than every source: hand-built, and ensure() stamps the real sources', withCheckout(({ build, binary, stamp }) => {
  placeBinary(binary, -60);
  assert.equal(build.status().state, 'hand-built');
  const result = build.ensure({ log: () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.built, false);
  const written = JSON.parse(fs.readFileSync(stamp, 'utf8'));
  assert.equal(Object.values(written.files).filter(entry => entry.missing).length, 0);
  assert.equal(build.status().state, 'current');
}));

test('after a stamp: a source whose content changes makes it stale; a touch without a change does not', withCheckout(({ root, build, binary }) => {
  placeBinary(binary, -60);
  build.ensure({ log: () => {} });
  const source = path.join(root, 'engine', 'src', 'a.h');
  setTime(source, -30);
  assert.equal(build.status().state, 'current');
  fs.writeFileSync(source, 'changed\n');
  setTime(source, -30);
  assert.equal(build.status().state, 'stale');
}));

test('a generated data file gone: stale', withCheckout(({ root, build, binary }) => {
  placeBinary(binary, -60);
  build.ensure({ log: () => {} });
  fs.rmSync(path.join(root, 'engine', 'data', 'aidex.json'));
  assert.equal(build.status().state, 'stale');
}));

let failures = 0;
for (const { name, run } of tests) {
  try {
    run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').join('\n      ')}`);
  }
}
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exitCode = failures ? 1 : 0;
