'use strict';
/*
 * A stand-in checker for the tests that run the service against a fake checkout, on every platform. The stand-in itself is Node
 * (tool/checker/prove_client.js), the file the service starts on Windows; tool/checker/prove is a sh shim onto it, which the
 * service starts on macOS and Linux when the checkout has no tools/node, and which findRoot looks for on every platform.
 * Without tools/node the service starts `node` from PATH on Windows, so the folder of the Node running the tests goes first on PATH.
 */
const fs = require('node:fs');
const path = require('node:path');

process.env.PATH = [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter);

const shellQuote = text => `'${text.replace(/'/g, `'\\''`)}'`;

/** The stand-in's own file, for tests that change it later. */
const fakeCheckerFile = root => path.join(root, 'tool', 'checker', 'prove_client.js');

/**
 * Writes the stand-in checker into a fake checkout.
 * @param {string} root  the fake checkout
 * @param {string} source  the stand-in's Node source (it gets the plan file and the flags as its arguments)
 */
const writeFakeChecker = (root, source) => {
  const folder = path.join(root, 'tool', 'checker');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(fakeCheckerFile(root), source);
  fs.writeFileSync(path.join(folder, 'prove'), `#!/bin/sh\nexec ${shellQuote(process.execPath)} "$(dirname "$0")/prove_client.js" "$@"\n`, { mode: 0o755 });
};

module.exports = { writeFakeChecker, fakeCheckerFile };
