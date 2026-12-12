'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Mocha = require('mocha');

const run = () => {
  // LINE_TEST_GREP="auto party" runs only the tests whose title matches
  const mocha = new Mocha({ ui: 'tdd', color: false, timeout: 180000, reporter: 'spec', ...(process.env.LINE_TEST_GREP ? { grep: process.env.LINE_TEST_GREP } : {}) });
  for (const file of fs.readdirSync(__dirname).filter(name => name.endsWith('.test.js')).sort()) {
    mocha.addFile(path.resolve(__dirname, file));
  }
  return new Promise((resolve, reject) => {
    mocha.run(failures => (failures ? reject(new Error(`${failures} test(s) failed`)) : resolve()));
  });
};

module.exports = { run };
