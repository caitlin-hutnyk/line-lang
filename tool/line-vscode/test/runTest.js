'use strict';

/*
 * Runs test/suite inside a real VS Code (extension host) with this extension loaded.
 *   npm run test:host
 * This starts a separate editor instance with its own throwaway profile and opens a window for about 20 seconds,
 * so do not run it while you are working in the editor you want to keep undisturbed.
 * Uses the VS Code installed on this Mac (override with LINE_TEST_EDITOR=/path/to/executable); nothing is downloaded.
 * LINE_TEST_PACKAGED=1 tests the unpacked .vsix instead of the source folder (run npm run package first).
 * The editor opens the brawly_pair plan folder, so the extension finds the checkout from the file's location.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

const DEFAULT_EDITOR = '/Applications/Visual Studio Code.app/Contents/MacOS/Code';

const main = async () => {
  let extensionDevelopmentPath = path.resolve(__dirname, '..');
  const repoRoot = path.resolve(extensionDevelopmentPath, '..', '..');   // before any swap to the unpacked package
  if (process.env.LINE_TEST_PACKAGED) {
    // test the packaged extension (what gets installed) instead of the source folder
    const vsix = fs.readdirSync(extensionDevelopmentPath).filter(name => name.endsWith('.vsix')).sort().pop();
    if (!vsix) throw new Error('no .vsix here; run npm run package first');
    const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'line-vscode-vsix-'));
    execFileSync('unzip', ['-q', path.join(extensionDevelopmentPath, vsix), '-d', unpacked]);
    extensionDevelopmentPath = path.join(unpacked, 'extension');
    console.log(`testing the packaged extension from ${vsix}`);
  }
  const extensionTestsPath = path.resolve(__dirname, 'suite', 'index.js');
  const workspace = path.join(repoRoot, 'v2', 'evals', 'planner', 'runs', 'brawly_pair');
  const vscodeExecutablePath = process.env.LINE_TEST_EDITOR || DEFAULT_EDITOR;
  if (!fs.existsSync(vscodeExecutablePath)) throw new Error(`no editor at ${vscodeExecutablePath} (set LINE_TEST_EDITOR)`);

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'line-vscode-host-'));
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [workspace, '--disable-extensions', `--user-data-dir=${path.join(sandbox, 'user')}`, `--extensions-dir=${path.join(sandbox, 'extensions')}`],
    extensionTestsEnv: { LINE_TEST_REPO: repoRoot, ...(process.env.LINE_TEST_GREP ? { LINE_TEST_GREP: process.env.LINE_TEST_GREP } : {}) }
  });
};

main().catch(error => {
  console.error(error);
  process.exit(1);
});
