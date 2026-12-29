'use strict';
/*
 * The engine's build, shared by ./setup, the git hooks and the checker itself. status() says whether build/rnb_engine.node still
 * matches the sources (build/rnb_engine.stamp.json holds a hash of every input, written after each build); ensure() rebuilds it when
 * it does not, so a pull that changes the engine never leaves an old binary running under new JS.
 * macOS/Linux build with make, so the Makefile stays the one description of the build. Windows compiles the Makefile's sources with a
 * pinned llvm-mingw clang (libc++, the same C++ library as macOS, so hashed containers iterate in the same order) that prepare()
 * downloads into tools/ once, with Node's headers and import library. Windows cannot overwrite a DLL a running checker has loaded,
 * so a new build is moved in after the old file is renamed aside.
 *   node engine/js/build.js [status|ensure|build]      ensure: rebuild when out of date (the default); build: always
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const ENGINE = path.resolve(__dirname, '..'), ROOT = path.resolve(ENGINE, '..'), BUILD = path.join(ENGINE, 'build');
const BINARY = path.join(BUILD, 'rnb_engine.node'), STAMP = path.join(BUILD, 'rnb_engine.stamp.json');
const LOCK = path.join(BUILD, 'build.lock'), LOG = path.join(BUILD, 'build.log'), FAILED = path.join(BUILD, 'build.failed.json');
const TOOLS = path.join(ROOT, 'tools'), PINS = path.join(ROOT, 'tool', 'setup', 'pins.txt');
const WINDOWS = process.platform === 'win32';
const STAMP_FORMAT = 1;
const GENERATED = ['data/dex.json', 'data/aidex.json'];
// what the build reads besides the Makefile's sources: the generators and what they read, the pins (the Windows compiler) and this file
const EXTRA_INPUTS = ['Makefile', 'gen/export.js', 'gen/export_ai.js', 'gen/inert_items.js', 'js/sources.js', 'js/fixture.js', 'js/build.js', '../tool/sim/rnbmod.js', '../tool/lib/data.js', '../tool/lib/mons.js',
  '../tool/lib/rom_moves.json', '../calc/dist/calc/items.js', '../tool/package-lock.json', '../tool/setup/pins.txt'];

const defaultLog = message => process.stderr.write(`engine: ${message}\n`);
const absolute = relative => path.join(ENGINE, ...relative.split('/'));

const makeVariable = (makefile, name) => {
  // a variable's value is the rest of its line (with any continuation lines); an empty one is empty, not the next line
  const match = new RegExp(`^${name}[ \\t]*[:?]?=[ \\t]*(.*)$`, 'm').exec(makefile.replace(/\\\r?\n/g, ' '));
  return match ? match[1].trim().split(/\s+/).filter(Boolean) : [];
};

/** The Makefile's description of the addon: the compiled sources, the headers and the compiler flags. */
const makefileBuild = () => {
  const makefile = fs.readFileSync(path.join(ENGINE, 'Makefile'), 'utf8');
  return {
    compiled: [...makeVariable(makefile, 'SRC'), 'src/addon.cpp', 'src/checker.cpp', ...makeVariable(makefile, 'POP'), ...makeVariable(makefile, 'AI_SRC')],
    headers: [...makeVariable(makefile, 'HDR'), ...makeVariable(makefile, 'AI_HDR')].filter(file => file !== 'src/ids.h'),   // ids.h is generated
    flags: [...makeVariable(makefile, 'CXXFLAGS'), ...makeVariable(makefile, 'AI_FLAGS')]
  };
};

const inputFiles = () => {
  const { compiled, headers } = makefileBuild();
  return [...new Set([...compiled, ...headers, ...EXTRA_INPUTS])].sort();
};

const hashFile = file => {
  const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(1 << 20), descriptor = fs.openSync(file, 'r');
  try {
    for (;;) {
      const read = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
};

/** One hash over every input's content; a file's own hash is reused while its size and mtime are unchanged. */
const digest = previous => {
  const files = {}, total = crypto.createHash('sha256'), before = previous || {};
  total.update(`format ${STAMP_FORMAT} ${process.platform} ${process.arch}\n`);
  for (const relative of inputFiles()) {
    let stats = null;
    try {
      stats = fs.statSync(absolute(relative));
    } catch (error) {
      // a missing input is part of the state too; any other failure is not "missing", so it is not hidden as one
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    const known = before[relative];
    let entry = { missing: true };
    if (stats) entry = known && known.sha && known.size === stats.size && known.mtimeMs === stats.mtimeMs ? known : { size: stats.size, mtimeMs: stats.mtimeMs, sha: hashFile(absolute(relative)) };
    files[relative] = entry;
    total.update(`${relative} ${entry.sha || 'missing'}\n`);
  }
  return { hash: total.digest('hex'), files };
};

const readStamp = () => {
  try {
    return JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  } catch (error) {
    return null;
  }
};

const writeStamp = current => {
  fs.writeFileSync(STAMP, `${JSON.stringify({ format: STAMP_FORMAT, hash: current.hash, builtAt: new Date().toISOString(), files: current.files })}\n`);
};

/**
 * Whether the built engine matches the sources: {ok, state, reason}. state is current (the stamp matches), hand-built (made with
 * make after the last stamp and newer than every input, which is how make itself judges it), missing (never built on this device)
 * or stale (an input changed since the build, or a generated data file is gone).
 */
const status = () => {
  if (!fs.existsSync(BINARY)) return { ok: false, state: 'missing', reason: 'the engine is not built on this device yet (run ./setup)' };
  const absentData = GENERATED.find(relative => !fs.existsSync(absolute(relative)));
  if (absentData) return { ok: false, state: 'stale', reason: `engine/${absentData} is missing` };
  const stamp = readStamp(), current = digest(stamp && stamp.files);
  if (stamp && stamp.hash === current.hash) return { ok: true, state: 'current', current };
  const builtAt = fs.statSync(BINARY).mtimeMs, stampedAt = stamp ? fs.statSync(STAMP).mtimeMs : 0;
  const newestInput = Math.max(0, ...Object.values(current.files).map(entry => entry.mtimeMs || 0));
  if (builtAt >= newestInput && builtAt > stampedAt) return { ok: true, state: 'hand-built', current };
  return { ok: false, state: 'stale', reason: 'the engine sources changed since this build', current };
};

const pause = milliseconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

const isRunning = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** One build at a time per checkout (setup, a hook and an editor check can all ask at once); returns the release function. */
const lock = log => {
  const deadline = Date.now() + 20 * 60e3;
  let toldWaiting = false;
  for (;;) {
    try {
      fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
      return () => {
        try {
          fs.unlinkSync(LOCK);
        } catch (error) {
          // already gone
        }
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    let holder = null, age = 0;
    try {
      age = Date.now() - fs.statSync(LOCK).mtimeMs;
      holder = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    } catch (error) {
      // half-written, or removed in between
    }
    const abandoned = holder ? !isRunning(holder.pid) || age > 30 * 60e3 : age > 10e3;
    if (abandoned) {
      try {
        fs.unlinkSync(LOCK);
      } catch (error) {
        // someone else cleared it
      }
      continue;
    }
    if (Date.now() > deadline) throw new Error('another engine build has held engine/build/build.lock for 20 minutes');
    if (!toldWaiting) {
      log('waiting for another engine build to finish...');
      toldWaiting = true;
    }
    pause(500);
  }
};

const run = (command, args, options = {}) => {
  const result = cp.spawnSync(command, args, { cwd: options.cwd || ENGINE, encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true });
  const output = `$ ${[command, ...args].join(' ')}\n${result.stdout || ''}${result.stderr || ''}\n`;
  fs.mkdirSync(BUILD, { recursive: true });
  fs.appendFileSync(LOG, output);
  if (result.error) {
    const missing = result.error.code === 'ENOENT' ? `${command} not found${options.missing ? ` (${options.missing})` : ''}` : result.error.message;
    return { ok: false, error: missing };
  }
  if (result.status !== 0) {
    return { ok: false, error: `${path.basename(command)} failed (exit ${result.status}); see engine/build/build.log`, tail: output.trim().split('\n').slice(-12).join('\n') };
  }
  return { ok: true };
};

const pins = () => {
  const table = {};
  for (const line of fs.readFileSync(PINS, 'utf8').split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] && !parts[0].startsWith('#')) table[parts[0]] = parts.slice(1);
  }
  return table;
};

/** Node's headers (and on Windows its import library node.lib) for the pinned version, kept under tools/node-dev. */
const nodeDevelopment = () => {
  const version = pins().version[0], home = path.join(TOOLS, 'node-dev', `v${version}`);
  return { version, home, include: path.join(home, 'include', 'node'), library: path.join(home, 'node.lib') };
};

const toolchain = () => {
  const [url] = pins()['llvm-mingw'];
  const home = path.join(TOOLS, 'llvm-mingw', path.basename(url, '.zip'));
  return { url, home, compiler: path.join(home, 'bin', 'clang++.exe') };
};

const bundledHeaders = () => path.join(TOOLS, 'node', 'include', 'node');   // the macOS Node tarball ships them; the Windows zip does not
const systemTar = () => (WINDOWS ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar');

const download = async (url, sha256, log) => {
  const target = path.join(TOOLS, '.download', path.basename(new URL(url).pathname));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target) && hashFile(target) === sha256) return target;
  log(`downloading ${path.basename(target)}...`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed: ${url} (HTTP ${response.status})`);
  const hash = crypto.createHash('sha256'), partial = `${target}.part`, out = fs.createWriteStream(partial);
  for await (const chunk of response.body) {
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise(resolve => out.once('drain', resolve));
  }
  await new Promise((resolve, reject) => out.end(error => (error ? reject(error) : resolve())));
  const actual = hash.digest('hex');
  if (actual !== sha256) {
    fs.unlinkSync(partial);
    throw new Error(`checksum mismatch for ${url}: expected ${sha256}, got ${actual}`);
  }
  fs.renameSync(partial, target);
  return target;
};

/** Downloads, once, what this platform's build needs and does not have: the Windows compiler, Node's headers and node.lib. */
const prepare = async (options = {}) => {
  const log = options.log || defaultLog;
  const table = pins(), development = nodeDevelopment(), base = `https://nodejs.org/dist/v${development.version}/`;
  fs.mkdirSync(BUILD, { recursive: true });
  const needHeaders = WINDOWS || !fs.existsSync(path.join(bundledHeaders(), 'node_api.h'));
  if (needHeaders && !fs.existsSync(path.join(development.include, 'node_api.h'))) {
    const [name, sha256] = table.headers;
    const archive = await download(base + name, sha256, log);
    fs.mkdirSync(development.home, { recursive: true });
    const unpacked = run(systemTar(), ['-xzf', archive, '-C', development.home, '--strip-components', '1'], { cwd: ROOT });
    if (!unpacked.ok) throw new Error(`could not unpack Node's headers: ${unpacked.error}`);
  }
  if (WINDOWS && !fs.existsSync(development.library)) {
    const [name, sha256] = table['win-x64-lib'];
    const file = await download(base + name, sha256, log);
    fs.mkdirSync(development.home, { recursive: true });
    fs.copyFileSync(file, development.library);
  }
  if (WINDOWS && !fs.existsSync(toolchain().compiler)) {
    const { url, home } = toolchain(), [, sha256] = table['llvm-mingw'];
    log('the Windows compiler (llvm-mingw, about 190 MB) is downloaded once');
    const archive = await download(url, sha256, log);
    fs.mkdirSync(path.dirname(home), { recursive: true });
    log('unpacking the compiler...');
    const unpacked = run(systemTar(), ['-xf', archive, '-C', path.dirname(home)], { cwd: ROOT });
    if (!unpacked.ok || !fs.existsSync(toolchain().compiler)) throw new Error(`could not unpack the compiler: ${unpacked.error || 'no clang++.exe in it'}`);
    fs.unlinkSync(archive);
  }
};

const buildWithMake = () => {
  const args = ['-C', ENGINE, '-B', `-j${Math.max(1, Math.min(4, require('os').cpus().length - 2))}`, 'build/rnb_engine.node', 'data/aidex.json', `NODE=${process.execPath}`];
  if (!fs.existsSync(path.join(bundledHeaders(), 'node_api.h'))) args.push(`NODE_INC=${nodeDevelopment().include}`);
  return run('make', args, { missing: 'install the Xcode command line tools: xcode-select --install' });
};

const buildWithClang = () => {
  const { compiled, flags } = makefileBuild(), development = nodeDevelopment(), { compiler } = toolchain();
  if (!fs.existsSync(compiler) || !fs.existsSync(development.library)) return { ok: false, error: 'the Windows compiler is not installed yet (run setup.cmd once)' };
  for (const generator of ['gen/export.js', 'gen/export_ai.js']) {
    const generated = run(process.execPath, [generator]);
    if (!generated.ok) return generated;
  }
  const temporary = `${BINARY}.tmp`;
  const compiledResult = run(compiler, [...flags.filter(flag => flag !== '-g'), '-shared', '-static', '-DNODE_GYP_MODULE_NAME=rnb_engine',
    '-DNAPI_EXTERN=__declspec(dllimport)', `-I${development.include}`, ...compiled, development.library, '-o', temporary]);
  if (!compiledResult.ok) return compiledResult;
  if (fs.existsSync(BINARY)) fs.renameSync(BINARY, `${BINARY}.old-${Date.now()}`);   // a loaded DLL can be renamed, not overwritten
  fs.renameSync(temporary, BINARY);
  for (const name of fs.readdirSync(BUILD)) {
    if (!name.startsWith('rnb_engine.node.old-')) continue;
    try {
      fs.unlinkSync(path.join(BUILD, name));
    } catch (error) {
      // still loaded by a running checker; a later build removes it
    }
  }
  return { ok: true };
};

/** Builds now (one build at a time); no downloads, so prepare() must have run on Windows. */
const build = (options = {}) => {
  const log = options.log || defaultLog;
  fs.mkdirSync(BUILD, { recursive: true });
  const release = lock(log);
  try {
    if (!options.force) {
      const now = status();
      if (now.ok) return { ok: true, built: false, state: now.state };   // another process built it while this one waited
    }
    const inputs = digest(), started = Date.now();
    fs.writeFileSync(LOG, `engine build ${new Date().toISOString()} (${process.platform}-${process.arch}, Node ${process.versions.node})\n`);
    log(WINDOWS ? 'building the engine (about a minute)...' : 'building the engine (about 30 s)...');
    const result = WINDOWS ? buildWithClang() : buildWithMake();
    if (!result.ok) {
      // remembered, so the checker's own loads do not retry the same sources on every run; ./setup, or a change to the sources, retries
      fs.writeFileSync(FAILED, `${JSON.stringify({ hash: inputs.hash, error: result.error, tail: result.tail || '', at: new Date().toISOString() })}\n`);
      return { ...result, built: false };
    }
    writeStamp(inputs);
    fs.rmSync(FAILED, { force: true });
    return { ok: true, built: true, seconds: Math.round((Date.now() - started) / 1000) };
  } finally {
    release();
  }
};

const readFailure = () => {
  try {
    return JSON.parse(fs.readFileSync(FAILED, 'utf8'));
  } catch (error) {
    return null;
  }
};

/**
 * Rebuilds when the build is missing or stale; records a stamp for a build made by hand with make. A build that already failed for
 * these exact sources is not tried again unless options.retryFailed (./setup does).
 */
const ensure = (options = {}) => {
  const now = status();
  if (now.ok) {
    if (now.state === 'hand-built') writeStamp(now.current);
    return { ok: true, built: false, state: now.state };
  }
  const failure = readFailure();
  if (failure && !options.retryFailed && failure.hash === (now.current || digest()).hash) {
    return { ok: false, built: false, error: `the last build of these sources failed (${failure.error}); run ./setup to try again`, tail: failure.tail };
  }
  return build(options);
};

/** For the checker's own loads of the addon: a stale build is rebuilt first; one that cannot be is refused with the reason. */
const ensureFresh = () => {
  const now = status();
  if (now.ok) return;
  const result = ensure({});
  if (!result.ok) throw new Error(`${now.reason}; rebuilding it failed: ${result.error}`);
};

module.exports = { status, ensure, ensureFresh, build, prepare, BINARY };

if (require.main === module) {
  const command = process.argv[2] || 'ensure', log = message => console.error(`engine: ${message}`);
  (async () => {
    if (command === 'status') {
      const now = status();
      console.log(now.ok ? now.state : `${now.state}: ${now.reason}`);
      process.exit(now.ok ? 0 : 1);
    }
    await prepare({ log });
    const result = command === 'build' ? build({ log, force: true }) : ensure({ log, retryFailed: true });
    if (!result.ok) {
      console.error(`engine: ${result.error}${result.tail ? `\n${result.tail}` : ''}`);
      process.exit(1);
    }
    console.log(result.built ? `engine built in ${result.seconds} s` : `engine up to date (${result.state})`);
  })().catch(error => {
    console.error(`engine: ${error.message}`);
    process.exit(1);
  });
}
