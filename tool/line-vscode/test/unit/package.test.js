'use strict';

/* The files that ship with the extension are not empty or out of step with each other (a README once went out empty). */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the README is there, and names the build that goes with this version', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.ok(readme.length > 2000, `README is ${readme.length} characters`);
  for (const heading of ['## What you get', '## Install', '## Settings', '## Development']) assert.ok(readme.includes(heading), heading);
  assert.ok(readme.includes(`line-vscode-${manifest.version}.vsix`), 'the install line names this version');
});

test('every file the manifest points at exists and has content', () => {
  const files = [manifest.main, ...manifest.contributes.grammars.map(grammar => grammar.path), ...manifest.contributes.languages.map(language => language.configuration)];
  for (const file of files) {
    const size = fs.statSync(path.join(root, file)).size;
    assert.ok(size > 100, `${file} is ${size} bytes`);
  }
});
