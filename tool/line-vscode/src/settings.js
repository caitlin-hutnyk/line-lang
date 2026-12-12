'use strict';

const vscode = require('vscode');

const section = () => vscode.workspace.getConfiguration('line');

/** `auto` (the branch tree follows the report, whatever the size of the plan) or `off`. (`always` was a value of 0.2.16: it means the same as `auto` now.) */
const treeSetting = value => (value === 'off' ? 'off' : 'auto');

/** Settings read by the checker service each time it needs them (so changes apply without a reload). */
const serviceSettings = () => {
  const config = section();
  return {
    debounceMs: Math.max(300, Number(config.get('check.debounceMs', 1500))),
    args: config.get('check.args', []).filter(argument => typeof argument === 'string' && argument.trim()),
    rootOverride: String(config.get('checkerRoot', '')).trim(),
    tree: treeSetting(config.get('check.tree', 'auto')),
    goals: Math.max(0, Math.min(20, Number(config.get('check.goals', 3))))
  };
};

const flag = (name, fallback) => Boolean(section().get(name, fallback));

module.exports = { serviceSettings, flag };
