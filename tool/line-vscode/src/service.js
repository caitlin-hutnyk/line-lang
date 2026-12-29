'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findRoot, checkerCommand } = require('./core/root');
const { parseReport, emptyReport, warningsFromTree } = require('./core/report');
const { parseTreeOutput } = require('./core/tree');
const { SerialScheduler, SUPERSEDED } = require('./scheduler');

/*
 * Everything between the editor and tool/checker/prove, with no dependency on the vscode module:
 * snapshots of the buffer, one checker run at a time, the latest parsed result per document.
 *
 * The checker reads a file from disk, but the user is editing a buffer, so each run writes the buffer to a
 * temp file (the box path in the plan is relative to the checkout, not to the plan file) and checks that.
 *
 * Every check is the CLI's own: `prove <file>` (exact for about 30 s, then sampled whole fights), published as soon as it is
 * done, with all the numbers the CLI prints. The branch tree (`prove --tree --json`, schema line-tree/1) follows as a second
 * request on the same warm checker server and is added to the same result when it is done, whatever the size of the plan (the
 * exhaustive tree of a plan with too many branches takes minutes: the panel is complete without it and fills in when it lands).
 * Saving again starts the cycle again, text first.
 */

/** A case of a double battle: two mons on a side ("A + B vs C + D -> ..."), outside a comment. */

const RunStatus = Object.freeze({ Running: 'running', Done: 'done', Failed: 'failed' });
const RunReason = Object.freeze({ Open: 'open', Typing: 'typing', Save: 'save', Explicit: 'explicit' });
/** `text`: the CLI's report (the tree, when there is one, is added to it). `tree`: a result that is the tree alone (kept for readers of older states). */
const ResultMode = Object.freeze({ Tree: 'tree', Text: 'text' });
/** What the branch tree is doing for the result a document has. */
const TreeStatus = Object.freeze({
  /** no tree for this result: off in the settings, a checker without --tree, a plan error, a double battle */
  None: 'none',
  /** it follows the text report in a moment (or waits for the checker slot) */
  Waiting: 'waiting',
  Running: 'running',
  /** added to the result: `state.tree` */
  Done: 'done',
  Failed: 'failed',
  /** not built by itself (a button asks for it); no longer used by the service itself, kept for readers of older states */
  Offered: 'offered',
  /** the text was checked while typing: the tree is built when the document is saved (until then the last tree stays in the panel) */
  OnSave: 'onsave'
});

const SNAPSHOT_DIR = path.join(os.tmpdir(), `line-vscode-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`);
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/**
 * An exact report that leaves out this share of the fights ("too rare to follow": every branch under the cut) is not a count of the
 * fights: of a plan with 20-turn fights it can leave out 84%. The checker answers with such a report when its exact attempt fits its time
 * budget (a warm server does within seconds) and with sampled fights only when it does not, so the next check asks for the sampled ones.
 */
const MOSTLY_CUT = 0.1;
const OWN_TIME = ['--ms', '--final', '--prove'];
const TYPING_TIME = ['--ms', '1400'];
/** The tree request has a key of its own, so it never replaces the text request of its document in the scheduler. */
const TREE_KEY_SUFFIX = '#tree';
/**
 * A saved check answers within ten seconds. Where that leaves an error bar over this share of the fights (long fights with hundreds of situations),
 * the check goes on in the background, once its report and tree are shown, and the sharper numbers replace them. Anything else that is asked
 * stops it at once.
 */
const REFINE_OVER = 0.001;
const REFINE_ARGS = ['--ms', '30000', '--se', '0.0005'];
const REFINE_KEY_SUFFIX = '#refine';
const DEFAULT_SETTINGS = {
  debounceMs: 600,
  args: [],
  rootOverride: '',
  tree: 'auto',
  /** The branch tree follows the text report this long after it (it takes about a second: it is drawn from the fights the report played). */
  treeDelayMs: 100,
  /**
   * A tree that has been running this long is stopped when another check needs the checker, so a save is checked at once: the editor's lock slot is
   * the tree client's until it ends. A younger tree is given the rest of the time to finish (a tree of a small plan takes a few seconds). The
   * checker (line-planner d4c7fc44 and later) keeps its warm server and its caches when the client hangs up, so the next tree is warm; one
   * that predates that restarts its server cold.
   */
  treePreemptMs: 3 * 1000
};

const snapshotFileFor = key => {
  fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
  return path.join(SNAPSHOT_DIR, `${crypto.createHash('sha1').update(key).digest('hex').slice(0, 16)}.line`);
};

const planDirOf = snapshot => (snapshot && snapshot.fsPath ? path.dirname(snapshot.fsPath) : undefined);

const systemPath = existing => [existing, '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin'].filter(Boolean).join(path.delimiter);

/**
 * @param {{root: string, file: string, args: string[], timeoutMs?: number, onWaiting?: () => void, signal?: AbortSignal}} options
 *   `signal`: aborting it stops the client at once (the checker's warm server then exits and starts again for the next run)
 * @returns {Promise<{stdout: string, stderr: string, code: number|null, spawnError: Error|null, ms: number, timedOut: boolean, cancelled: boolean}>}
 */
const runProve = ({ root, file, args, timeoutMs = DEFAULT_TIMEOUT_MS, onWaiting = () => {}, signal, planDir }) =>
  new Promise(resolve => {
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    let timer;
    const settle = fields => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr, code: null, spawnError: null, ms: Date.now() - startedAt, timedOut, cancelled: false, ...fields });
    };
    const onAbort = () => {
      if (child) child.kill('SIGTERM');
      settle({ cancelled: true });
    };
    if (signal && signal.aborted) {
      settle({ cancelled: true });
      return;
    }
    try {
      // the checkout's own Node on prove_client.js, which is all tool/checker/prove does (Windows cannot start that sh launcher)
      const checker = checkerCommand(root);
      child = spawn(checker.command, [...checker.args, file, ...args], {
        cwd: root,
        // RNB_PROVE_INTERACTIVE: the checker's lock gives the editor its own slot, so these checks never queue behind agents' runs
        // LINE_PLAN_DIR: the checker finds the plan's box: from the real file's folder, not the temp copy's
        env: { ...process.env, PATH: systemPath(process.env.PATH), RNB_PROVE_INTERACTIVE: '1', ...(planDir ? { LINE_PLAN_DIR: planDir } : {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (error) {
      settle({ spawnError: error, ms: 0 });
      return;
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
      if (/waiting: (?:another checker run|the previous editor check)/.test(String(chunk))) onWaiting();
    });
    child.on('error', error => settle({ spawnError: error }));
    child.on('close', code => settle({ code }));
  });

const hasReportContent = report => Boolean(report.cases.length || report.planErrors.length || report.summary || report.steer.length || report.steerRow);

/** A run is a failure when the checker never produced a report (crash, spawn error, timeout, client message). */
const failureMessage = (result, report) => {
  if (result.spawnError) return `could not start the checker: ${result.spawnError.message}`;
  if (result.timedOut) return 'the checker took longer than 10 minutes and was stopped';
  if (report.crashed) return report.crashed.split('\n')[0];
  if (hasReportContent(report)) return null;
  const client = /ERROR[: ]\s*(.*)/.exec(result.stderr);
  if (client) return client[1].trim();
  if (result.code) return `the checker exited with code ${result.code}`;
  return 'the checker printed nothing';
};

const checkerDirectory = root => path.join(root, 'tool', 'checker');

const checkerFiles = root => {
  try {
    return fs
      .readdirSync(checkerDirectory(root), { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => path.join(checkerDirectory(root), entry.name));
  } catch (error) {
    return [];
  }
};

/** Newest modification time among the checker's own files: a change means the checkout was updated (merge, pull). */
const checkerStamp = root =>
  checkerFiles(root).reduce((newest, file) => {
    try {
      return Math.max(newest, fs.statSync(file).mtimeMs);
    } catch (error) {
      return newest;
    }
  }, 0);

/**
 * Does this checkout's checker know about the branch tree at all? Looks for the flag or the schema id in its sources, so a
 * checkout that predates `--tree` costs no wasted run. (A checker that mentions it but prints something else is still
 * caught afterwards, from the output.)
 */
const checkerMentionsTree = root =>
  checkerFiles(root).some(file => {
    try {
      if (fs.statSync(file).size > 4 * 1024 * 1024) return false;
      return /--tree|line-tree\//.test(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      return false;
    }
  });

class LineService extends EventEmitter {
  /**
   * @param {{log?: (message: string) => void, getSettings?: () => typeof DEFAULT_SETTINGS}} options
   */
  constructor({ log = () => {}, getSettings = () => DEFAULT_SETTINGS } = {}) {
    super();
    this.log = log;
    this.getSettings = () => ({ ...DEFAULT_SETTINGS, ...getSettings() });
    this.scheduler = new SerialScheduler();
    this.states = new Map();
    this.timers = new Map();
    /** document key -> the timer of the branch tree that follows its text report */
    this.treeTimers = new Map();
    /** document key -> the branch tree being built now: {key, startedAt, controller, stopTimer} */
    this.treeRuns = new Map();
    /** the checks that go on in the background for a smaller error bar (key -> run) */
    this.refineRuns = new Map();
    /**
     * The Line document in front (null until the editor says: then every document is treated as in front). A tree of a file in the background
     * goes after the front file's, is stopped for it, and once stopped it waits until its file is in front again: Norman's six-minute tree in a
     * background tab started again after every check of the file in front and kept that file's own tree waiting (user, 2026-12-03).
     */
    this.focusKey = null;
    /** document key -> the tree of a background file that was stopped: {snapshot, root, args}, built again when the file comes to the front */
    this.parkedTrees = new Map();
    this.rootCache = new Map();
    this.treeSupport = new Map();
    /** document key -> true when its last plain check was sampled or left most of the fights out: the next checks go to the sampled engine at once */
    this.sampling = new Map();
    /** a tree that took less than this follows a check while typing too */
    this.quickTreeSeconds = 4;
    this.disposed = false;
  }

  rootFor(fsPath) {
    const settings = this.getSettings();
    if (settings.rootOverride) return findRoot(settings.rootOverride);
    if (!fsPath) return null;
    const directory = path.dirname(fsPath);
    if (!this.rootCache.has(directory) || this.rootCache.get(directory) === null) this.rootCache.set(directory, findRoot(fsPath));
    return this.rootCache.get(directory);
  }

  state(key) {
    return this.states.get(key);
  }

  /** Forget a document (closed). A run in flight finishes and is discarded. */
  forget(key) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.dropTree(key, { stopRunning: true });
    this.sampling.delete(key);
    this.states.delete(key);
    this.emit('change', key);
  }

  /** Debounced: runs `delayMs` after the last call for this document (default: the typing delay setting). */
  schedule(snapshotOf, { delayMs, args, reason = RunReason.Typing } = {}) {
    const { key } = snapshotOf();
    clearTimeout(this.timers.get(key));
    // the text changed: a branch tree that has not started for the old text never will
    this.dropTree(key, { stopRunning: false });
    const wait = delayMs === undefined ? this.getSettings().debounceMs : delayMs;
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.run(snapshotOf(), { args, reason });
      }, wait)
    );
  }

  /**
   * Check a snapshot as soon as the checker slot is free.
   * @param {{key: string, fsPath: string, version: number, text: string}} snapshot
   * @param {{args?: string[], priority?: number, reason?: string}} options
   */
  async run(snapshot, { args, priority = 0, reason = RunReason.Explicit } = {}) {
    const root = this.rootFor(snapshot.fsPath);
    const previous = this.states.get(snapshot.key);
    if (!root) {
      this.setState(snapshot.key, { ...(previous || {}), key: snapshot.key, status: RunStatus.Failed, error: 'no checkout with tool/checker/prove found above this file', root: null });
      return undefined;
    }
    const settings = this.getSettings();
    const extraArgs = args || settings.args || [];
    this.dropTree(snapshot.key, { stopRunning: false });
    this.makeWayForRequest();
    this.setState(snapshot.key, {
      ...(previous || {}),
      key: snapshot.key,
      fsPath: snapshot.fsPath,
      root,
      status: RunStatus.Running,
      waiting: false,
      startedAtVersion: snapshot.version,
      // a tree that has not started for the previous result is cancelled by this check (one that runs may still finish and be added to it)
      ...(previous && previous.treeStatus === TreeStatus.Waiting ? { treeStatus: TreeStatus.None, treeNote: '' } : {})
    });
    const outcome = await this.scheduler.request(snapshot.key, () => this.execute(snapshot, root, extraArgs, reason), { priority });
    return outcome === SUPERSEDED ? undefined : outcome;
  }

  treeUsable(root) {
    if (this.getSettings().tree === 'off') return false;
    const stamp = checkerStamp(root);
    let support = this.treeSupport.get(root);
    if (!support || support.stamp !== stamp) {
      const present = checkerMentionsTree(root);
      support = { supported: present, stamp, reason: present ? '' : 'its checker has no --tree yet' };
      this.treeSupport.set(root, support);
      this.log(present ? 'branch tree: this checkout\'s checker has --tree' : 'branch tree: this checkout\'s checker has no --tree yet, using the text report');
    }
    return support.supported;
  }

  markTree(root, supported, reason = '') {
    const previous = this.treeSupport.get(root);
    this.treeSupport.set(root, { supported, stamp: checkerStamp(root), reason });
    if (!previous || previous.supported !== supported) this.log(supported ? 'branch tree: supported by this checkout' : `branch tree: not available (${reason}); using the text report`);
  }

  /**
   * One check: the CLI's own run, published at once; then, when the plan is one the tree is built for by itself, the branch tree
   * follows (see followWithTree). The scheduler's slot is free again as soon as the text report is in.
   */
  async execute(snapshot, root, args, reason = RunReason.Explicit) {
    const key = snapshot.key;
    if (!this.states.has(key)) return undefined;
    const file = snapshotFileFor(key);
    fs.writeFileSync(file, snapshot.text);
    const onWaiting = () => this.patchState(key, { waiting: true });

    // the CLI's own run. Unless the user asked for an engine themselves (--sample, --prove), what its first answer is decides the next checks:
    // a plan that was sampled, or whose exact report leaves most of the fights out, goes to the sampled engine at once (skipping the exact
    // attempt of up to half a minute); a check the user asks for (Check) is the plain CLI again, so a plan that got smaller is exact again
    const mayChoose = !args.includes('--sample') && !args.includes('--prove');
    const skipExact = mayChoose && reason !== RunReason.Explicit && this.sampling.get(key) === true;
    let usedArgs = skipExact ? [...args, '--sample'] : args;
    // while typing the answer comes within about two seconds, whatever its error bar says by then (most plans are done well before); a save, or the
    // Check button, takes the time the numbers need
    const inTime = reason === RunReason.Typing && !args.some(argument => OWN_TIME.includes(argument)) ? TYPING_TIME : [];
    let outcome = await this.executeText(snapshot, root, file, [...usedArgs, ...inTime], onWaiting);
    if (!this.states.has(key)) return undefined;
    if (mayChoose && !skipExact && this.judge(outcome).clean) {
      const leavesOut = this.leavesOutTooMuch(outcome.report);
      this.sampling.set(key, Boolean(leavesOut) || outcome.report.sampled);
      if (leavesOut) {
        this.log(`the report leaves out ${leavesOut.text} of the fights (too rare to follow): counting every fight with --sample`);
        usedArgs = [...args, '--sample'];
        const sampled = await this.executeText(snapshot, root, file, usedArgs, onWaiting);
        if (!this.states.has(key)) return undefined;
        if (this.judge(sampled).clean) outcome = { report: sampled.report, result: { ...sampled.result, ms: sampled.result.ms + outcome.result.ms } };
        else usedArgs = args;
      }
    }
    const verdict = this.judge(outcome);
    const plan = verdict.clean ? this.planTree(root, reason, this.lastTreeSeconds(key)) : { status: TreeStatus.None, note: '' };
    const state = this.finish(snapshot, root, usedArgs, outcome, verdict, plan);
    const error = verdict.clean && outcome.report.summary ? outcome.report.summary.deathError : null;
    state.refine = Boolean(error) && error.value > REFINE_OVER && reason !== RunReason.Typing && !args.some(argument => OWN_TIME.includes(argument) || argument === '--sample');
    if (plan.status === TreeStatus.Waiting) this.followWithTree(snapshot, root, args);
    else this.requestRefine(key);
    return state;
  }

  /** The share of the fights an exact report leaves out when that is too much for its numbers to stand for the fights, else null. */
  leavesOutTooMuch(report) {
    const left = report.summary && report.summary.tooRare;
    return left && left.value >= MOSTLY_CUT ? left : null;
  }

  async executeText(snapshot, root, file, args, onWaiting) {
    this.log(`run  ${path.relative(root, snapshot.fsPath) || snapshot.fsPath}  prove ${args.join(' ')}`.trimEnd());
    // --ways: a sampled report says how the fight gets to each open spot and each death (all a double battle has; in singles where the branch tree
    // follows too little of a spot). An exact report has no ways and ignores it, as do checkers from before the flag
    const result = await runProve({ root, file, args: args.includes('--ways') ? args : [...args, '--ways'], onWaiting, planDir: planDirOf(snapshot) });
    if (result.stderr.trim()) this.log(`stderr: ${result.stderr.trim()}`);
    return { report: parseReport(result.stdout), result };
  }

  /** Did the checker report on the plan: no failure, no plan error, something in the report. */
  judge({ report, result }) {
    const error = failureMessage(result, report);
    const clean = !error && !report.planErrors.length && !report.crashed && report.cases.length + report.steer.length + (report.steerRow ? 1 : 0) > 0;
    return { error, clean };
  }

  /** Is the tree to be built for this text result, or not at all? It always is, unless the setting, the checker or the plan says no. */
  planTree(root, reason, lastSeconds = null) {
    const none = note => ({ status: TreeStatus.None, note });
    if (this.getSettings().tree === 'off') return none('');
    if (!this.treeUsable(root)) return none("this checkout's checker has no branch tree yet");
    // while typing the tree only follows when the document's last one was quick (it is drawn from the fights the report already played: about a
    // second). A slow one waits: saving (or opening the file, or the Check button) starts the cycle, the report first, then the tree
    if (reason === RunReason.Typing && !(lastSeconds !== null && lastSeconds < this.quickTreeSeconds)) return { status: TreeStatus.OnSave, note: '' };
    return { status: TreeStatus.Waiting, note: '' };
  }

  lastTreeSeconds(key) {
    const state = this.states.get(key);
    return state && state.lastTree && state.lastTree.seconds !== undefined ? state.lastTree.seconds : null;
  }

  /** The branch tree request, a moment after the text report (a new check or edit of the document before then cancels it). */
  followWithTree(snapshot, root, args) {
    if (this.disposed) return;
    const key = snapshot.key;
    clearTimeout(this.treeTimers.get(key));
    this.treeTimers.set(
      key,
      setTimeout(() => {
        this.treeTimers.delete(key);
        this.requestTree(snapshot, root, args, { explicit: false });
      }, this.getSettings().treeDelayMs)
    );
  }

  /** The panel's "Try again" after a tree failed: build the branch tree for the result the document shows now. */
  buildTree(key) {
    const state = this.states.get(key);
    if (!state || (state.treeStatus !== TreeStatus.Offered && state.treeStatus !== TreeStatus.Failed) || !state.root || !state.text) return false;
    const snapshot = { key, fsPath: state.fsPath, version: state.version, text: state.text };
    this.patchState(key, { treeStatus: TreeStatus.Waiting, treeNote: '' });
    this.makeWayForRequest();
    this.requestTree(snapshot, state.root, state.args || [], { explicit: true });
    return true;
  }

  /**
   * Build the tree for the text result of `snapshot` and add it to that result. It is a request of its own: behind a text request of any
   * document (a check is always more urgent than a tree), never in place of one.
   */
  async requestTree(snapshot, root, args, { explicit }) {
    try {
      // below every text request; the file in front before the files behind it
      const background = this.inBackground(snapshot.key);
      const pending = this.scheduler.request(`${snapshot.key}${TREE_KEY_SUFFIX}`, () => this.executeTree(snapshot, root, args, explicit), { priority: explicit ? 5 : background ? -2 : -1 });
      if (!background) this.makeWayForRequest();
      const outcome = await pending;
      return outcome === SUPERSEDED ? undefined : outcome;
    } catch (error) {
      this.log(`tree: ${error.message}`);
      return this.settleTree(snapshot.key, snapshot.version, { treeStatus: TreeStatus.Failed, treeNote: error.message, treeStartedAt: null });
    }
  }

  /** `prove --tree --json` on the same plan and the same warm server as the text run; the tree is added to the result of that version. */
  async executeTree(snapshot, root, args, explicit) {
    const key = snapshot.key;
    const current = this.states.get(key);
    // the document was checked again while this waited for its turn: its tree would describe an old plan
    if (!current || current.version !== snapshot.version) return undefined;
    const file = snapshotFileFor(`${key}${TREE_KEY_SUFFIX}`);
    fs.writeFileSync(file, snapshot.text);
    const run = { key, startedAt: Date.now(), controller: new AbortController(), stopTimer: null };
    this.treeRuns.set(key, run);
    this.patchState(key, { treeStatus: TreeStatus.Running, treeNote: '', treeStartedAt: run.startedAt });

    // (--sample is the report's engine: the tree is always the exact one)
    const treeArgs = ['--tree', '--json', ...args.filter(argument => argument !== '--sample')];
    this.log(`tree  ${path.relative(root, snapshot.fsPath) || snapshot.fsPath}  prove ${treeArgs.join(' ')}`);
    let result;
    try {
      result = await runProve({ root, file, args: treeArgs, signal: run.controller.signal, planDir: planDirOf(snapshot) });
    } finally {
      clearTimeout(run.stopTimer);
      if (this.treeRuns.get(key) === run) this.treeRuns.delete(key);
    }
    if (result.stderr.trim()) this.log(`stderr: ${result.stderr.trim()}`);
    const seconds = result.ms / 1000;
    if (result.cancelled) {
      this.log(`tree: stopped after ${seconds.toFixed(1)} s to make way for another check`);
      // it was stopped for another check (of this document or another): when this text is still the document's, the tree follows again after that check
      const settled = this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.Waiting, treeNote: '', treeStartedAt: null });
      // a background file's tree waits until its file is in front again (it would start again after every check of the front file)
      if (settled && !this.disposed && this.inBackground(key)) {
        this.log('tree: waits until its file is in front again');
        this.parkedTrees.set(key, { snapshot, root, args });
      } else if (settled && !this.disposed) this.followWithTree(snapshot, root, args);
      return settled;
    }
    if (result.spawnError || result.timedOut) {
      const note = result.spawnError ? `could not start the checker: ${result.spawnError.message}` : `the branch tree took longer than ${Math.round(DEFAULT_TIMEOUT_MS / 60000)} minutes and was stopped`;
      return this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.Failed, treeNote: note, treeStartedAt: null });
    }

    const parsed = parseTreeOutput(result.stdout);
    if (parsed.ok && parsed.tree) {
      this.markTree(root, true);
      this.log(`tree: done ${seconds.toFixed(1)} s  ${parsed.tree.cases.length} case(s), ${parsed.tree.goals.length} goal(s)`);
      return this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.Done, treeNote: '', treeSeconds: seconds, treeStartedAt: null, tree: parsed.tree });
    }
    if (parsed.ok) {
      // a plan error or a double battle: the text report already told which
      this.markTree(root, true);
      const why = parsed.planErrors && parsed.planErrors.length ? parsed.planErrors[0] : 'the checker has no branch tree for this plan';
      return this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.None, treeNote: why, treeStartedAt: null });
    }
    if (result.stdout.trim()) {
      // output that is not a tree at all: an older checker that mentions --tree; ask no more until the checkout changes
      this.markTree(root, false, parsed.reason);
      return this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.None, treeNote: parsed.reason, treeStartedAt: null });
    }
    const client = /ERROR[: ]\s*(.*)/.exec(result.stderr);
    return this.settleTree(key, snapshot.version, { treeStatus: TreeStatus.Failed, treeNote: client ? client[1].trim() : `the checker printed no tree${result.code ? ` (exit code ${result.code})` : ''}`, treeStartedAt: null });
  }

  /**
   * Put what became of the tree of `version` into the state, when that version is still the one the document has (the result of a
   * newer check replaced it otherwise). `tree` goes to the result and to the last good result of that version.
   */
  settleTree(key, version, fields) {
    const state = this.states.get(key);
    if (!state) return undefined;
    const isCurrent = state.version === version;
    const isGood = Boolean(state.good) && state.good.version === version;
    if (!isCurrent && !isGood) {
      this.log('tree: dropped, the document was checked again meanwhile');
      return undefined;
    }
    const { tree, ...status } = fields;
    const next = { ...state };
    if (isCurrent) Object.assign(next, status, tree ? { tree } : {});
    if (isGood && tree) next.good = { ...state.good, tree, treeSeconds: status.treeSeconds === undefined ? null : status.treeSeconds };
    // the last tree there was stays with the document, with the text it checked: until the tree of a newer text is done the panel keeps showing it
    if (isCurrent && [TreeStatus.Done, TreeStatus.None].includes(status.treeStatus)) setImmediate(() => this.requestRefine(key));
    if (tree) next.lastTree = { tree, text: isCurrent ? state.text : state.good.text, version, seconds: status.treeSeconds === undefined ? null : status.treeSeconds, finishedAt: Date.now() };
    this.setState(key, next);
    return next;
  }

  /** The document's answer still has a wide error bar and its tree is shown: go on in the background (see REFINE_OVER). */
  async requestRefine(key) {
    const state = this.states.get(key);
    if (this.disposed || !state || !state.refine || this.inBackground(key)) return;
    try {
      await this.scheduler.request(`${key}${REFINE_KEY_SUFFIX}`, () => this.executeRefine(key, state.version), { priority: -3 });
    } catch (error) {
      this.log(`refine: ${error.message}`);
    }
  }

  async executeRefine(key, version) {
    const state = this.states.get(key);
    if (this.disposed || !state || !state.refine || state.version !== version || state.status !== RunStatus.Done) return;
    const file = snapshotFileFor(`${key}${REFINE_KEY_SUFFIX}`);
    fs.writeFileSync(file, state.text);
    const run = { key, refine: true, startedAt: Date.now(), controller: new AbortController(), stopTimer: null };
    this.refineRuns.set(key, run);
    this.log(`refine  ${path.relative(state.root, state.fsPath) || state.fsPath}  +-${state.report.summary.deathError.text}: going on in the background`);
    let result;
    try {
      result = await runProve({ root: state.root, file, args: [...state.args, '--ways', ...REFINE_ARGS], signal: run.controller.signal, planDir: planDirOf(state) });
    } finally {
      if (this.refineRuns.get(key) === run) this.refineRuns.delete(key);
    }
    const now = this.states.get(key);
    if (this.disposed || !now || now.version !== version || now.status !== RunStatus.Done) return;
    if (result.cancelled) {
      // another document's check or tree came first: this one goes on after it
      this.log(`refine: stopped after ${(result.ms / 1000).toFixed(1)} s to make way`);
      setImmediate(() => this.requestRefine(key));
      return;
    }
    const outcome = { report: parseReport(result.stdout), result };
    now.refine = false;
    if (!this.judge(outcome).clean) return;
    const sharper = outcome.report.summary.deathError;
    this.log(`refine: done ${(result.ms / 1000).toFixed(1)} s${sharper ? `  +-${sharper.text}` : ''}`);
    const { report } = outcome;
    // the tree shown is the first answer's until the new one's is there
    const withTree = now.treeStatus === TreeStatus.Done;
    this.setState(key, { ...now, report, good: now.good && now.good.version === version ? { ...now.good, report } : now.good, ...(withTree ? { treeStatus: TreeStatus.Waiting } : {}) });
    if (withTree) this.followWithTree({ key, fsPath: now.fsPath, version, text: now.text }, now.root, now.args);
  }

  /** The branch tree of a document will not be built for the text it has now: clear its timer and, when asked, stop the run. */
  dropTree(key, { stopRunning }) {
    clearTimeout(this.treeTimers.get(key));
    this.treeTimers.delete(key);
    this.parkedTrees.delete(key);
    const run = this.treeRuns.get(key);
    if (run && stopRunning) run.controller.abort();
    const refining = this.refineRuns.get(key);
    if (refining) refining.controller.abort();
  }

  /** The file in front is the Line document `key` (the editor calls this; an editor that is not a Line file leaves the last one in front). */
  setFocus(key) {
    if (!key || key === this.focusKey) return;
    this.focusKey = key;
    const parked = this.parkedTrees.get(key);
    if (parked) {
      this.parkedTrees.delete(key);
      this.followWithTree(parked.snapshot, parked.root, parked.args);
    }
    this.requestRefine(key);
    // a background file's tree that is running makes way for this file's tree when it is waiting
    this.makeWayForRequest();
  }

  /** a file other than the one in front (never while the editor has not said which one is) */
  inBackground(key) {
    return this.focusKey !== null && key !== this.focusKey;
  }

  /** The running tree `run` should stop: a text request is waiting, or it is a background file's tree and the front file's tree is waiting. */
  shouldYield(run) {
    const waiting = this.scheduler.waitingKeys;
    if (waiting.some(waitingKey => !waitingKey.endsWith(TREE_KEY_SUFFIX) && !waitingKey.endsWith(REFINE_KEY_SUFFIX))) return true;
    return this.inBackground(run.key) && waiting.some(waitingKey => waitingKey.endsWith(TREE_KEY_SUFFIX) && !this.inBackground(waitingKey.slice(0, -TREE_KEY_SUFFIX.length)));
  }

  /**
   * A text request is waiting behind a branch tree that is being built: the tree is not worth making the check wait for minutes.
   * A tree that has run for `treePreemptMs` is stopped (SIGTERM to its client: the checker keeps its server and caches, so the tree that
   * follows the check is warm); a younger one is given the rest of that time to finish.
   */
  makeWayForRequest() {
    for (const run of this.refineRuns.values()) run.controller.abort();
    for (const run of this.treeRuns.values()) {
      clearTimeout(run.stopTimer);
      const wait = Math.max(0, this.getSettings().treePreemptMs - (Date.now() - run.startedAt));
      run.stopTimer = setTimeout(() => {
        if (this.treeRuns.get(run.key) !== run) return;
        if (!this.shouldYield(run)) return;
        run.controller.abort();
      }, wait);
    }
  }

  finish(snapshot, root, args, { report, result }, { error, clean }, plan) {
    const previous = this.states.get(snapshot.key) || {};
    const finishedAt = Date.now();
    const seconds = result.ms / 1000;
    const next = {
      ...previous,
      key: snapshot.key,
      fsPath: snapshot.fsPath,
      root,
      status: error ? RunStatus.Failed : RunStatus.Done,
      error,
      waiting: false,
      version: snapshot.version,
      text: snapshot.text,
      mode: ResultMode.Text,
      report,
      // the branch tree of an older text is not this text's (it is added when the tree of this text is done)
      tree: null,
      treeStatus: plan.status,
      treeNote: plan.note,
      treeSeconds: null,
      treeStartedAt: null,
      // a result that gets no tree (the setting is off, the checker has none): no new one will replace the last tree
      lastTree: clean && plan.status === TreeStatus.None ? null : previous.lastTree,
      args,
      seconds,
      finishedAt,
      good: clean ? { version: snapshot.version, text: snapshot.text, mode: ResultMode.Text, report, tree: null, treeSeconds: null, finishedAt, seconds, args } : previous.good
    };
    this.log(`done ${seconds.toFixed(1)} s  text: ${report.planErrors.length} plan error(s), ${report.cases.length} case(s), ${report.steer.length} steer${report.sampled ? ', sampled' : ''}`);
    this.setState(snapshot.key, next);
    return next;
  }

  setState(key, next) {
    this.states.set(key, next);
    this.emit('change', key);
  }

  patchState(key, patch) {
    const current = this.states.get(key);
    if (!current) return;
    this.setState(key, { ...current, ...patch });
  }

  dispose() {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.treeTimers.values()) clearTimeout(timer);
    this.treeTimers.clear();
    this.parkedTrees.clear();
    for (const run of this.treeRuns.values()) {
      clearTimeout(run.stopTimer);
      run.controller.abort();
    }
    this.treeRuns.clear();
    for (const run of this.refineRuns.values()) run.controller.abort();
    this.refineRuns.clear();
    this.removeAllListeners();
  }
}

module.exports = { LineService, RunStatus, RunReason, ResultMode, TreeStatus, runProve, snapshotFileFor, SNAPSHOT_DIR, DEFAULT_SETTINGS };
