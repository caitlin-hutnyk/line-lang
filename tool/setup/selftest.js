'use strict';
/*
 * Checks the checker the way the editor runs it (the extension's own command for this checkout): each plan's tree on the engine,
 * twice (cold, then warm on the same server), and once on the JS path; engine and JS must give the same answers, timing and run
 * counts aside. Exit 1 on any difference, a failed run, or an engine that did not load. Used by ./setup --verify and by CI.
 *   node tool/setup/selftest.js [--out <dir>] [--no-js] [--expect <refs>] <plan.line> ...
 *     --expect <refs>   lines of `<plan name> <sha256>`: the engine's answer must also hash to these (answers made on another machine,
 *                       hashed as printed here); CI uses it to hold Windows to the Mac's answers on plans too slow for JS there
 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const build = require(path.join(ROOT, 'engine', 'js', 'build.js'));
const { checkerCommand } = require(path.join(ROOT, 'tool', 'line-vscode', 'src', 'core', 'root.js'));

const argv = process.argv.slice(2), outAt = argv.indexOf('--out'), expectAt = argv.indexOf('--expect');
const OUT = outAt >= 0 ? path.resolve(argv[outAt + 1]) : null, NO_JS = argv.includes('--no-js');
const valueAt = new Set([outAt, expectAt].filter(at => at >= 0).map(at => at + 1));
const plans = argv.filter((value, index) => !value.startsWith('--') && !valueAt.has(index)).map(plan => path.resolve(plan));
const EXPECTED = new Map(expectAt < 0 ? [] : fs.readFileSync(argv[expectAt + 1], 'utf8').split(/\r?\n/).map(line => line.trim().split(/\s+/)).filter(parts => parts.length === 2 && !parts[0].startsWith('#')));

// what tool/checker comparisons have always ignored: the engine's one-line notices and the seconds/runs/file fields
const IGNORED_KEYS = new Set(['seconds', 'runs', 'file']);
const strip = value => {
  if (Array.isArray(value)) return value.map(strip);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !IGNORED_KEYS.has(key)).map(([key, inner]) => [key, strip(inner)]));
  return value;
};
const normalise = text => text.split(/\r?\n/).filter(line => line.trim() && !line.startsWith('(engine: ')).map(line => {
  try {
    return JSON.stringify(strip(JSON.parse(line)));
  } catch (error) {
    return line.replace(/\d+(\.\d+)? s\b|\(\d+ runs\)|runs \d+|\b\d+ runs\b|checker [\d.]+ s \+ tree [\d.]+ s/g, 'T');
  }
});
/** The answer as compared here, hashed: what --expect holds. */
const answerHash = text => crypto.createHash('sha256').update(normalise(text).join('\n')).digest('hex');
const engineNotices = text => text.split(/\r?\n/).filter(line => line.startsWith('(engine: '));
/** Where two normalised outputs part: the first differing line of each, cut short, or null when they are the same. */
const firstDifference = (left, right) => {
  const a = normalise(left), b = normalise(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if (a[index] === b[index]) continue;
    let at = 0;
    while (a[index] && b[index] && a[index][at] === b[index][at]) at += 1;
    const cut = text => (text === undefined ? '(nothing)' : `...${text.slice(Math.max(0, at - 80), at + 160)}`);
    return `line ${index + 1}: ${cut(a[index])}  vs  ${cut(b[index])}`;
  }
  return null;
};

const check = (plan, engine, temporary) => {
  const env = { ...process.env, RNB_PROVE_INTERACTIVE: '1', RNB_PROVE_NOLOCK: '1', TMPDIR: temporary, TEMP: temporary, TMP: temporary };
  delete env.RNB_ENGINE;
  if (!engine) env.RNB_ENGINE = '0';
  const { command, args } = checkerCommand(ROOT), started = Date.now();
  const result = cp.spawnSync(command, [...args, plan, '--tree', '--json', '--goals', '3'], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 512 << 20, windowsHide: true, timeout: 40 * 60e3 });
  return { seconds: (Date.now() - started) / 1000, code: result.status, stdout: result.stdout || '', stderr: `${result.stderr || ''}${result.error ? String(result.error) : ''}` };
};

const stopServers = temporary => {
  for (const file of ['rnbprove.ui.pids', 'rnbprove.pids']) {
    let pids = [];
    try {
      pids = fs.readFileSync(path.join(temporary, file), 'utf8').split(/\s+/).map(Number).filter(Boolean);
    } catch (error) {
      continue;
    }
    for (const pid of pids) {
      try {
        process.kill(pid);
      } catch (error) {
        // already gone
      }
    }
  }
};

const main = () => {
  if (!plans.length) {
    console.error('usage: node tool/setup/selftest.js [--out <dir>] [--no-js] [--expect <refs>] <plan.line> ...');
    return 2;
  }
  const engine = build.status();
  console.log(`engine: ${engine.ok ? engine.state : `${engine.state} (${engine.reason})`}; ${process.platform}-${process.arch}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1e9)} GB, Node ${process.versions.node}`);
  let failures = 0;
  if (!engine.ok) {
    console.log('FAIL the engine is not built, so every run would use the JS path');
    failures += 1;
  } else {
    try {
      const addon = require(build.BINARY);
      console.log(`engine: the addon loads (${Object.getOwnPropertyNames(addon).length} functions)`);
    } catch (error) {
      console.log(`FAIL the addon does not load: ${error.message}`);
      failures += 1;
    }
  }
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  for (const plan of plans) {
    const name = path.basename(plan, '.line');
    // a short folder on macOS: the checker's socket lives in it, and socket paths stop at 104 characters
    const temporaryRoot = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const engineTemporary = fs.mkdtempSync(path.join(temporaryRoot, 'rnbst-e-')), jsTemporary = fs.mkdtempSync(path.join(temporaryRoot, 'rnbst-j-'));
    try {
      const cold = check(plan, true, engineTemporary), warm = check(plan, true, engineTemporary);
      const js = NO_JS ? null : check(plan, false, jsTemporary);
      if (OUT) {
        fs.writeFileSync(path.join(OUT, `${name}.engine.json`), cold.stdout);
        fs.writeFileSync(path.join(OUT, `${name}.engine.err`), `${cold.stderr}\n--- warm ---\n${warm.stderr}`);
        if (js) fs.writeFileSync(path.join(OUT, `${name}.js.json`), js.stdout);
        if (js) fs.writeFileSync(path.join(OUT, `${name}.js.err`), js.stderr);
      }
      const problems = [];
      for (const [label, run] of [['engine', cold], ['engine (warm)', warm], ['JS', js]]) {
        if (run && run.code !== 0) problems.push(`${label} run exited ${run.code}: ${run.stderr.trim().split(/\r?\n/).slice(-3).join(' | ')}`);
      }
      const notices = engineNotices(cold.stdout);
      if (notices.length) problems.push(`the engine did not run this plan: ${notices[0]}`);
      const warmDifference = firstDifference(cold.stdout, warm.stdout), jsDifference = js ? firstDifference(cold.stdout, js.stdout) : null;
      if (warmDifference) problems.push(`the warm engine answer differs from the cold one: ${warmDifference}`);
      if (jsDifference) problems.push(`the engine and JS answers differ: ${jsDifference}`);
      const hash = answerHash(cold.stdout);
      if (EXPECTED.has(name) && EXPECTED.get(name) !== hash) problems.push(`the engine's answer is not the reference answer (${EXPECTED.get(name).slice(0, 12)}...)`);
      const timing = `engine ${cold.seconds.toFixed(1)} s cold, ${warm.seconds.toFixed(1)} s warm${js ? `; JS ${js.seconds.toFixed(1)} s` : ''}`;
      const reference = EXPECTED.has(name) ? `; ${EXPECTED.get(name) === hash ? 'matches' : 'differs from'} the reference` : '';
      console.log(`${problems.length ? 'FAIL' : 'SAME'} ${name}: ${timing}${reference}; answer ${hash}`);
      for (const problem of problems) console.log(`  ${problem}`);
      if (problems.length) failures += 1;
    } finally {
      stopServers(engineTemporary);
      stopServers(jsTemporary);
    }
  }
  return failures ? 1 : 0;
};

if (require.main === module) process.exitCode = main();

module.exports = { normalise, answerHash };
