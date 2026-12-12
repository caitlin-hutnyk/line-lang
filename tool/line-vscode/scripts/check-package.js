'use strict';

/*
 * Checks the packaged extension without opening any editor: unpacks the .vsix of the version in package.json, loads src/extension.js with a
 * stand-in `vscode` module, and fails if a file the extension needs is missing from the package or activation throws.
 *   npm run package && npm run check-package
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
// the package of the version in package.json (a name sort would take 0.2.9 over 0.2.10)
const { version } = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const vsix = `line-vscode-${version}.vsix`;
assert.ok(fs.existsSync(path.join(projectRoot, vsix)), `no ${vsix} here; run npm run package first`);

const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'line-vscode-check-'));
execFileSync('unzip', ['-q', path.join(projectRoot, vsix), '-d', unpacked]);
const extensionRoot = path.join(unpacked, 'extension');

const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
const packaged = relative => assert.ok(fs.existsSync(path.join(extensionRoot, relative)), `${relative} is missing from ${vsix}`);
packaged(manifest.main);
for (const grammar of manifest.contributes.grammars) packaged(grammar.path);
for (const language of manifest.contributes.languages) packaged(language.configuration);
packaged('media/infoview.js');
packaged('media/infoview.css');
packaged('README.md');

/** A stand-in for the vscode module: any property is another callable stub, with a few real values where code reads them. */
const stub = () =>
  new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || key === Symbol.toPrimitive ? undefined : stub()),
    set: () => true,
    apply: () => stub(),
    construct: () => stub()
  });
const vscode = stub();
const real = {
  workspace: { textDocuments: [], getConfiguration: () => ({ get: (key, fallback) => fallback }) },
  window: { activeTextEditor: undefined, visibleTextEditors: [], createOutputChannel: () => ({ appendLine() {}, dispose() {}, show() {} }) }
};
const patched = new Proxy(vscode, { get: (target, key) => (key in real ? new Proxy(stub(), { get: (_, inner) => (inner in real[key] ? real[key][inner] : stub()) }) : target[key]) });

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return patched;
  return originalLoad.call(this, request, parent, isMain);
};

const extension = require(path.join(extensionRoot, manifest.main));
const subscriptions = [];
const api = extension.activate({ subscriptions, extensionUri: stub() });
for (const part of ['service', 'infoview', 'diagnostics', 'lenses', 'completion', 'data', 'status']) assert.ok(api[part], `activate() returned no ${part}`);
assert.ok(subscriptions.length > 5, 'activate() registered its providers and listeners');
api.service.dispose();
console.log(`${vsix}: ${manifest.name}@${manifest.version} loads and activates; every file it needs is in the package`);
fs.rmSync(unpacked, { recursive: true, force: true });
