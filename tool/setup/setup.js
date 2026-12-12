'use strict';
/*
 * Setup for the Line checker on this device (macOS or Windows), run through ./setup (macOS, Git Bash) or setup.cmd (Windows), which
 * first put the pinned Node into tools/node. Every step skips work that is already done, so it is safe to re-run. It also installs
 * git hooks, so that after this first run every git pull redoes whatever the pull changed (tool/setup/after-pull.sh).
 *   node tool/setup/setup.js             the checker's packages, the fast engine, the Cursor/VS Code extension, the git hooks
 *     --after-pull                       the hooks' mode: only what changed, quiet otherwise, never fails the git command
 *     --editor <cursor|code>             the editor to install the extension into (default: Cursor, else VS Code)
 *     --no-editor                        build the extension but install it nowhere (CI)
 *     --verify                           then run a sample plan with and without the engine and compare (tool/setup/selftest.js)
 *     --normalize-eol                    rewrite CRLF checkouts as the repository holds them (automatic on Windows; for tests elsewhere)
 */
const fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
// package install scripts (the extension's @vscode/vsce-sign runs `node ./src/postinstall.js`) look node up on PATH: on a machine with no
// Node of its own that has to find the Node running this script (tools/node), so its folder goes first on PATH for every child process
process.env.PATH = path.dirname(process.execPath) + path.delimiter + (process.env.PATH || '');
const TOOL = path.join(ROOT, 'tool'), EXTENSION = path.join(TOOL, 'line-vscode'), TOOLS = path.join(ROOT, 'tools');
const EXTENSION_RECORD = path.join(TOOLS, '.line-extension.json');
const SAMPLE_PLAN = path.join(ROOT, 'tool', 'checker', 'plans', 'brawly2.line');
const HOOK_MARK = 'rnb-line-setup';
// what the extension package holds (.vscodeignore leaves out the rest): a pull that changes any of it reinstalls the extension
const EXTENSION_PARTS = ['package.json', 'language-configuration.json', 'media', 'src', 'syntaxes'];
const WINDOWS = process.platform === 'win32';

const argv = process.argv.slice(2);
const AFTER_PULL = argv.includes('--after-pull'), NO_EDITOR = argv.includes('--no-editor'), VERIFY = argv.includes('--verify');
const NORMALIZE_EOL = argv.includes('--normalize-eol');
const editorAt = argv.indexOf('--editor');
const EDITOR = editorAt >= 0 ? argv[editorAt + 1] : null;

const say = message => console.log(`setup: ${message}`);
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return null;
  }
};

/** npm as shipped with the Node running this script, started through that Node, so no shell or PATH lookup is involved. */
const npmCli = () => {
  const home = path.dirname(process.execPath);
  const candidates = [path.join(home, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(home, 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  return candidates.find(candidate => fs.existsSync(candidate)) || null;
};

/** Whether node_modules already holds exactly the lockfile's packages (an install made by hand, before setup existed). */
const installedMatchesLock = folder => {
  const wanted = readJson(path.join(folder, 'package-lock.json')), installed = readJson(path.join(folder, 'node_modules', '.package-lock.json'));
  if (!wanted || !installed || !wanted.packages || !installed.packages) return false;
  return Object.entries(wanted.packages).filter(([key]) => key).every(([key, entry]) => {
    const present = installed.packages[key];
    if (!present) return Boolean(entry.optional);   // a platform's optional package may be absent
    return present.version === entry.version;
  });
};

/** `npm ci` in a package folder when its lockfile changed since the last install, or nothing is installed yet. */
const installPackages = (folder, label) => {
  const marker = path.join(folder, 'node_modules', '.rnb-setup-lock'), wanted = sha256(path.join(folder, 'package-lock.json'));
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === wanted) return false;
  if (!fs.existsSync(marker) && installedMatchesLock(folder)) {
    fs.writeFileSync(marker, `${wanted}\n`);
    return false;
  }
  say(`installing the ${label} packages (npm ci)...`);
  const cli = npmCli(), npmArgs = ['ci', '--no-audit', '--no-fund', '--loglevel=error'];
  const result = cli
    ? cp.spawnSync(process.execPath, [cli, ...npmArgs], { cwd: folder, stdio: 'inherit', windowsHide: true })
    : cp.spawnSync('npm', npmArgs, { cwd: folder, stdio: 'inherit', shell: WINDOWS, windowsHide: true });
  if (result.status !== 0) throw new Error(`npm ci failed in ${path.relative(ROOT, folder)}`);
  fs.writeFileSync(marker, `${wanted}\n`);
  return true;
};

const buildEngine = async () => {
  const build = require(path.join(ROOT, 'engine', 'js', 'build.js'));
  const before = build.status();
  if (before.ok) {
    build.ensure({});   // records a stamp for a build made by hand
    if (!AFTER_PULL) say(`fast engine: up to date`);
    return;
  }
  if (AFTER_PULL && before.state === 'missing') return;   // never set up on this device: ./setup does the first build
  await build.prepare({ log: message => say(`fast engine: ${message}`) });
  const result = build.ensure({ log: message => say(`fast engine: ${message}`), retryFailed: !AFTER_PULL });
  if (!result.ok) {   // the engine only makes checks faster: the checker runs on JS without it, with the same answers
    say(`fast engine: NOT built (${result.error})${result.tail ? `\n${result.tail}` : ''}`);
    say('fast engine: the checker still works without it (slower, same answers). macOS: install the compiler with `xcode-select --install`, then run ./setup again');
    return;
  }
  say(result.built ? `fast engine: built in ${result.seconds} s` : 'fast engine: up to date');
};

/**
 * Git for Windows checks files out with CRLF line endings by default (core.autocrlf), but the checker reads its data files as the
 * repository holds them, and some readers split lines on \n alone. So setup turns that conversion off for this repo, once, and
 * rewrites the files it had converted back to the repository's bytes: from then on Windows reads exactly what macOS reads.
 */
const normaliseLineEndings = () => {
  if (!WINDOWS && !NORMALIZE_EOL) return;
  if (git(['rev-parse', '--git-dir']).status !== 0) return;
  const setting = git(['config', '--get', 'core.autocrlf']).stdout.trim();
  if (setting === 'false' && !NORMALIZE_EOL) return;   // done on an earlier run
  if (setting !== 'false') git(['config', 'core.autocrlf', 'false']);
  const big = { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true };
  const format = git(['rev-parse', '--show-object-format']).stdout.trim(), objectFormat = /^sha(1|256)$/.test(format) ? format : 'sha1';
  const indexIds = new Map();
  for (const entry of (cp.spawnSync('git', ['ls-files', '-s', '-z'], big).stdout || '').split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab >= 0) indexIds.set(entry.slice(tab + 1), entry.slice(0, tab).split(' ')[1]);
  }
  const unchanged = [];
  let rewritten = 0;
  for (const entry of (cp.spawnSync('git', ['ls-files', '--eol', '-z'], big).stdout || '').split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const prefix = entry.slice(0, tab), [inIndex, inWorktree] = prefix.trim().split(/\s+/);
    if (inIndex !== 'i/lf' || inWorktree !== 'w/crlf') continue;   // the repository holds LF and this checkout has CRLF
    if (prefix.includes('eol=crlf')) continue;   // CRLF on purpose (.gitattributes: setup.cmd, the .ps1 scripts)
    const relative = entry.slice(tab + 1), file = path.join(ROOT, relative);
    const content = Buffer.from(fs.readFileSync(file).toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
    fs.writeFileSync(file, content);
    rewritten += 1;
    const blobId = crypto.createHash(objectFormat).update(`blob ${content.length}\0`).update(content).digest('hex');
    if (blobId === indexIds.get(relative)) unchanged.push(relative);
  }
  // git takes a file whose size changed for a changed file without reading it, so the files that now hold exactly the repository's
  // content get their index entries refreshed; a file with real local edits stays modified, as it is
  if (unchanged.length) cp.spawnSync('git', ['update-index', '-z', '--stdin'], { ...big, input: `${unchanged.join('\0')}\0` });
  say(`line endings: ${rewritten} files rewritten with the repository's LF endings (${rewritten - unchanged.length} of them with local edits); this checkout no longer converts them`);
};

/** One hash over the files the extension package holds, so a pull that changes the extension reinstalls it, version bump or not. */
const extensionFilesHash = () => {
  const hash = crypto.createHash('sha256');
  const add = relative => {
    const file = path.join(EXTENSION, ...relative.split('/'));
    let stats;
    try {
      stats = fs.statSync(file);
    } catch (error) {
      return;
    }
    if (stats.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) add(`${relative}/${name}`);
      return;
    }
    hash.update(`${relative}\0`).update(fs.readFileSync(file)).update('\0');
  };
  EXTENSION_PARTS.forEach(add);
  return hash.digest('hex');
};

const installExtension = () => {
  const { version } = readJson(path.join(EXTENSION, 'package.json'));
  const record = readJson(EXTENSION_RECORD), files = extensionFilesHash();
  if (AFTER_PULL && (!record || (record.version === version && record.files === files))) return;   // not installed by setup here, or nothing new
  installPackages(EXTENSION, 'editor extension');
  const install = require(path.join(EXTENSION, 'scripts', 'install.js'));
  const vsix = install.packageExtension({ quiet: true });
  if (NO_EDITOR) {
    say(`editor extension ${version}: built ${path.relative(ROOT, vsix)} (not installed: --no-editor)`);
    return;
  }
  const editor = install.findEditor(EDITOR || (record && record.editor));
  if (!editor) {
    say(`editor extension ${version}: no Cursor or VS Code command line found; install ${path.relative(ROOT, vsix)} from the Extensions view (... menu, "Install from VSIX...")`);
    return;
  }
  install.installInto(editor, vsix);
  fs.mkdirSync(TOOLS, { recursive: true });
  fs.writeFileSync(EXTENSION_RECORD, `${JSON.stringify({ version, files, editor: editor.name })}\n`);
  say(`editor extension ${version}: installed into ${editor.name}; reload its window (Ctrl/Cmd+Shift+P, "Developer: Reload Window")`);
};

const git = args => cp.spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });

const installHooks = () => {
  const commonDirectory = git(['rev-parse', '--git-common-dir']);
  if (commonDirectory.status !== 0) {
    say('git hooks: not a git checkout, skipped');
    return;
  }
  if (fs.existsSync(path.join(ROOT, '.git')) && fs.statSync(path.join(ROOT, '.git')).isFile()) {
    say('git hooks: this is a linked worktree; run ./setup in the main checkout to install them');
    return;
  }
  const configured = git(['config', '--get', 'core.hooksPath']).stdout.trim();
  const hooks = configured ? path.resolve(ROOT, configured) : path.resolve(ROOT, commonDirectory.stdout.trim(), 'hooks');
  fs.mkdirSync(hooks, { recursive: true });
  for (const name of ['post-merge', 'post-checkout', 'post-rewrite']) {
    const file = path.join(hooks, name);
    if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(HOOK_MARK)) {
      say(`git hooks: ${name} already exists and is not setup's; left as it is`);
      continue;
    }
    const body = ['#!/bin/sh', `# ${HOOK_MARK}: keeps the Line checker current after git pulls (installed by ./setup; see tool/setup/after-pull.sh)`,
      `ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" && [ -f "$ROOT/tool/setup/after-pull.sh" ] && sh "$ROOT/tool/setup/after-pull.sh" ${name} "$@"`, 'exit 0', ''].join('\n');
    fs.writeFileSync(file, body);
    fs.chmodSync(file, 0o755);
  }
  say('git hooks: a git pull now updates the engine, packages and extension by itself');
};

const verify = () => {
  const result = cp.spawnSync(process.execPath, [path.join(__dirname, 'selftest.js'), SAMPLE_PLAN], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error('the check with and without the engine did not match (see above)');
};

const main = async () => {
  if (!AFTER_PULL) say(`Node ${process.versions.node} (${process.execPath.startsWith(ROOT) ? path.relative(ROOT, process.execPath) : process.execPath})`);
  if (!AFTER_PULL) normaliseLineEndings();
  installPackages(TOOL, 'checker');
  try { await buildEngine(); } catch (error) { say(`fast engine: NOT built (${error.message}); the checker still works without it (slower, same answers)`); }
  installExtension();
  if (!AFTER_PULL) installHooks();
  if (VERIFY) verify();
  if (!AFTER_PULL) say('done: open a .line file in VS Code (or Cursor) and save it to run the checker; or run tool/checker/prove <file.line>');
};

main().catch(error => {
  console.error(`setup: ${error.message}`);
  process.exit(AFTER_PULL ? 0 : 1);
});
