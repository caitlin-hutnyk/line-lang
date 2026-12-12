'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PROVE_SCRIPT = path.join('tool', 'checker', 'prove');
// the checkout's own Node: tools/node as the macOS tarball unpacks (bin/node), as the Windows zip unpacks (node.exe), or node.exe under bin
const NODE_CANDIDATES = [
  ['tools', 'node', 'bin', 'node'],
  ['tools', 'node', 'node.exe'],
  ['tools', 'node', 'bin', 'node.exe']
];

/**
 * The checkout a .line file belongs to: the nearest parent folder holding tool/checker/prove.
 * The extension is installed once but runs against whichever checkout (or worktree) holds the open file.
 * @param {string} startPath  a file or folder
 * @returns {string|null}
 */
const findRoot = startPath => {
  let directory = startPath;
  try {
    if (!fs.statSync(startPath).isDirectory()) directory = path.dirname(startPath);
  } catch (error) {
    directory = path.dirname(startPath);
  }
  for (;;) {
    if (fs.existsSync(path.join(directory, PROVE_SCRIPT))) return directory;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
};

const proveScriptPath = root => path.join(root, PROVE_SCRIPT);

/**
 * The checkout's own Node (tools/node), or null when it has none.
 * @param {string} root
 * @returns {string|null}
 */
const nodePath = root => {
  for (const parts of NODE_CANDIDATES) {
    const candidate = path.join(root, ...parts);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
};

/**
 * How to start one of the checkout's Node tools: its own Node on the script, on every platform (Windows cannot run the sh launchers).
 * Without tools/node: the sh launcher on macOS and Linux, `node` from PATH on Windows.
 * @returns {{command: string, args: string[]}}
 */
const toolCommand = (root, script, launcher) => {
  const node = nodePath(root);
  if (node) return { command: node, args: [path.join(root, ...script)] };
  if (process.platform === 'win32') return { command: 'node', args: [path.join(root, ...script)] };
  return { command: path.join(root, ...launcher), args: [] };
};

/** The checker as tool/checker/prove starts it. */
const checkerCommand = root => toolCommand(root, ['tool', 'checker', 'prove_client.js'], ['tool', 'checker', 'prove']);

/** The trainer / move lookup: ./dex (tool/dex.js), or ./rnb in a checkout that has no dex. */
const rnbCommand = root =>
  fs.existsSync(path.join(root, 'tool', 'dex.js')) ? toolCommand(root, ['tool', 'dex.js'], ['dex']) : toolCommand(root, ['tool', 'rnb.js'], ['rnb']);

module.exports = { findRoot, proveScriptPath, nodePath, checkerCommand, rnbCommand };
