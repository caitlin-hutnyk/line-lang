'use strict';
/*
 * Checks the checker the way the editor runs it (the extension's own command for this checkout): each plan's report on the C++ engine, asked
 * twice (cold, then warm on the same server), and once on the JS simulator's sampler, an independent check. The odds of the two must agree within
 * their error bars. Exit 1 when they do not, on a failed run, or on an engine that did not load. Used by ./setup --verify.
 *   node tool/setup/selftest.js [--no-js] <plan.line> ...
 */
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const build = require(path.join(ROOT, 'engine', 'js', 'build.js'));
const { checkerCommand } = require(path.join(ROOT, 'tool', 'line-vscode', 'src', 'core', 'root.js'));

const argv = process.argv.slice(2), NO_JS = argv.includes('--no-js');
const plans = argv.filter(value => !value.startsWith('--')).map(plan => path.resolve(plan));
/** The JS sampler plays a few hundred fights: a difference this small is noise even where its own error bar says 0. */
const NOISE = 0.04;

const check = (plan, engine, temporary) => {
  const env = { ...process.env, RNB_PROVE_INTERACTIVE: '1', RNB_PROVE_NOLOCK: '1', TMPDIR: temporary, TEMP: temporary, TMP: temporary };
  delete env.RNB_ENGINE;
  if (!engine) env.RNB_ENGINE = '0';
  const { command, args } = checkerCommand(ROOT), started = Date.now();
  const result = cp.spawnSync(command, [...args, plan, '--json', engine ? '--pop' : '--sample'], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 512 << 20, windowsHide: true, timeout: 10 * 60e3 });
  const text = result.stdout || '', run = { seconds: (Date.now() - started) / 1000, report: null, problem: null };
  try {
    run.report = JSON.parse(text.trim().split(/\r?\n/).pop());
  } catch (error) {
    run.problem = `exit ${result.status}: ${`${text}\n${result.stderr || ''}${result.error ? String(result.error) : ''}`.trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 600)}`;
  }
  return run;
};

const percent = share => `${(100 * share).toFixed(1)}%`;
const odds = report => `win ${percent(report.win)}, a death ${percent(report.anyDeath)}`;
const differs = (left, right) => ['win', 'anyDeath'].some(key => Math.abs(left[key] - right[key]) > NOISE + 4 * Math.hypot(left.se || 0, right.se || 0));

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
    console.error('usage: node tool/setup/selftest.js [--no-js] <plan.line> ...');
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
  for (const plan of plans) {
    const name = path.basename(plan, '.line');
    // a short folder on macOS: the checker's socket lives in it, and socket paths stop at 104 characters
    const temporaryRoot = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const engineTemporary = fs.mkdtempSync(path.join(temporaryRoot, 'rnbst-e-')), jsTemporary = fs.mkdtempSync(path.join(temporaryRoot, 'rnbst-j-'));
    try {
      const cold = check(plan, true, engineTemporary), warm = check(plan, true, engineTemporary);
      const js = NO_JS ? null : check(plan, false, jsTemporary);
      const problems = [];
      for (const [label, run] of [['engine', cold], ['engine (warm)', warm], ['JS', js]]) {
        if (run && run.problem) problems.push(`${label}: ${run.problem}`);
      }
      if (cold.report && warm.report && differs(cold.report, warm.report)) problems.push(`the warm engine answer differs from the cold one: ${odds(cold.report)}  vs  ${odds(warm.report)}`);
      if (cold.report && js && js.report && differs(cold.report, js.report)) problems.push(`the engine and JS answers differ: ${odds(cold.report)}  vs  ${odds(js.report)}`);
      const timing = `engine ${cold.seconds.toFixed(1)} s cold, ${warm.seconds.toFixed(1)} s warm${js ? `; JS ${js.seconds.toFixed(1)} s` : ''}`;
      console.log(`${problems.length ? 'FAIL' : 'OK'} ${name}: ${cold.report ? `${odds(cold.report)}; ` : ''}${timing}`);
      for (const problem of problems) console.log(`  ${problem}`);
      if (problems.length) failures += 1;
    } finally {
      stopServers(engineTemporary);
      stopServers(jsTemporary);
      for (const folder of [engineTemporary, jsTemporary]) {
        try {
          fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch (error) {
          // a server still closing its files (Windows): the system's temp cleanup takes it
        }
      }
    }
  }
  return failures ? 1 : 0;
};

process.exitCode = main();
