'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { parseBox } = require('./core/box');
const { parseTrainer, parseFind, foeNamesOf, foeMovesOf } = require('./core/trainer');
const { rnbCommand } = require('./core/root');

/*
 * What completion needs from the checkout: the box (mons and their moves), the trainer's party, trainer names,
 * owned items. Each lookup is cached; the trainer ones shell out to `./rnb` (about half a second, not a checker run).
 */

const TRAINER_TTL_MS = 10 * 60 * 1000;
const systemPath = existing => [existing, '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);

const runRnb = (root, args) =>
  new Promise(resolve => {
    const rnb = rnbCommand(root);   // the checkout's own Node on tool/rnb.js (Windows cannot start the ./rnb sh launcher)
    execFile(rnb.command, [...rnb.args, ...args], { cwd: root, timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: { ...process.env, PATH: systemPath(process.env.PATH) } }, (error, stdout) => {
      resolve(error ? '' : String(stdout));
    });
  });

/** The checker's path rule (tool/checker/line.js findUp): the plan's folder, each folder above it, then the checkout root. Of several names, the nearest folder with any of them wins. */
const findUp = (relative, fromDirectory, root) => {
  const names = [].concat(relative);
  const inDirectory = directory => names.map(name => path.resolve(directory, name)).find(file => fs.existsSync(file));
  for (let directory = path.resolve(fromDirectory); ; directory = path.dirname(directory)) {
    const found = inDirectory(directory);
    if (found) return found;
    if (path.dirname(directory) === directory) break;
  }
  return inDirectory(root) || path.resolve(root, names[0]);
};

/** The box of a plan with no `box:` line (the checker's DEFAULT_BOX). */
const DEFAULT_BOX = ['box.txt', 'box/box.txt'];

class EditorData {
  constructor() {
    this.boxCache = new Map();
    this.foeCache = new Map();
    this.findCache = new Map();
    this.itemCache = new Map();
  }

  /** Mons of the box file named in the plan, found as the checker finds it: from the plan's folder upwards, then the checkout root. With no `box:` line: the nearest box.txt. */
  boxMons(root, boxPath, planDirectory) {
    const file = findUp(boxPath || DEFAULT_BOX, planDirectory || root, root);
    try {
      const modified = fs.statSync(file).mtimeMs;
      const cached = this.boxCache.get(file);
      if (cached && cached.modified === modified) return cached.mons;
      const mons = parseBox(fs.readFileSync(file, 'utf8'));
      this.boxCache.set(file, { modified, mons });
      return mons;
    } catch (error) {
      return [];
    }
  }

  /** The names of the trainer's mons, in order (one of several of a species gets its level: core/trainer.js foeNamesOf). */
  async foes(root, trainerName) {
    if (!trainerName) return [];
    const key = `${root}|${trainerName}`;
    const cached = this.foeCache.get(key);
    if (cached && Date.now() - cached.at < TRAINER_TTL_MS) return cached.foes;
    const parsed = parseTrainer(await runRnb(root, ['trainer', trainerName]));
    const foes = parsed ? foeNamesOf(parsed.mons) : [];
    if (foes.length) this.foeCache.set(key, { at: Date.now(), foes, moves: foeMovesOf(parsed.mons) });
    return foes;
  }

  /** Each foe's moves by name, once `foes` has looked the trainer up ({} before that). */
  foeMoves(root, trainerName) {
    const cached = this.foeCache.get(`${root}|${trainerName}`);
    return (cached && cached.moves) || {};
  }

  /** `./rnb find <text>` for trainer-name completion. */
  async findTrainers(root, text) {
    const query = text.trim();
    if (query.length < 2) return [];
    const key = `${root}|${query.toLowerCase()}`;
    const cached = this.findCache.get(key);
    if (cached && Date.now() - cached.at < TRAINER_TTL_MS) return cached.found;
    const found = parseFind(await runRnb(root, ['find', query])).slice(0, 60);
    this.findCache.set(key, { at: Date.now(), found });
    return found;
  }

  /** Box files worth offering after `box:`: box/*.txt and *.txt next to the plan, as paths from the checkout root. */
  boxFiles(root, planDirectory) {
    const found = new Set();
    const add = directory => {
      try {
        for (const name of fs.readdirSync(directory)) {
          if (name.endsWith('.txt') && /box/i.test(name)) found.add(directory === planDirectory ? name : path.relative(root, path.join(directory, name)));
        }
      } catch (error) {
        // a folder that does not exist simply offers nothing
      }
    };
    add(path.join(root, 'box'));
    if (planDirectory) add(planDirectory);
    return [...found].sort();
  }

  /** Held items listed in docs/owned_items.txt (the checker warns about anything else). */
  items(root) {
    const file = path.join(root, 'docs', 'owned_items.txt');
    try {
      const modified = fs.statSync(file).mtimeMs;
      const cached = this.itemCache.get(file);
      if (cached && cached.modified === modified) return cached.items;
      const items = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(line => line.trim() && !line.startsWith('#'))
        .map(line => line.split(/[\t(:|]/)[0].trim())
        .filter(Boolean);
      this.itemCache.set(file, { modified, items });
      return items;
    } catch (error) {
      return [];
    }
  }
}

module.exports = { EditorData };
