'use strict';

/*
 * Build the .vsix and install it into Cursor (or another VS Code-compatible editor). ./setup runs this for you.
 *   npm run install-editor                 -> Cursor (VS Code when there is no Cursor)
 *   npm run install-editor -- code         -> VS Code
 * Afterwards reload the editor window: Cmd/Ctrl+Shift+P, "Developer: Reload Window".
 */

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const projectRoot = path.resolve(__dirname, '..');
const WINDOWS = process.platform === 'win32';
// where the installers put each editor's command line when it is not on PATH
const EDITOR_LOCATIONS = {
  cursor: { darwin: '/Applications/Cursor.app/Contents/Resources/app/bin/cursor', win32: ['Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd'] },
  code: { darwin: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', win32: ['Programs', 'Microsoft VS Code', 'bin', 'code.cmd'] }
};

const manifest = () => JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const quoteForCmd = value => (/[\s"&|<>^()]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** Runs an editor's command line; on Windows those are .cmd files, which only start through cmd.exe. */
const runEditorCli = (command, args, options = {}) => {
  if (WINDOWS) return spawnSync([command, ...args].map(quoteForCmd).join(' '), { shell: true, windowsHide: true, encoding: 'utf8', ...options });
  return spawnSync(command, args, { encoding: 'utf8', ...options });
};

/**
 * The first editor whose command line answers: the one asked for, else Cursor, then VS Code.
 * @param {string|null} wanted  cursor, code, or a path to an editor's command line
 * @returns {{name: string, command: string}|null}
 */
const findEditor = wanted => {
  for (const name of wanted ? [wanted] : ['cursor', 'code']) {
    const known = EDITOR_LOCATIONS[name];
    const candidates = [name];
    if (known && process.platform === 'darwin') candidates.push(known.darwin);
    if (known && WINDOWS && process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, ...known.win32));
    for (const command of candidates) {
      if (runEditorCli(command, ['--version'], { timeout: 60000 }).status === 0) return { name: path.basename(name, '.cmd'), command };
    }
  }
  return null;
};

/** Builds line-vscode-<version>.vsix with vsce, through this Node (no npm, no shell). */
const packageExtension = ({ quiet = false } = {}) => {
  const { name, version } = manifest();
  const vsixPath = path.join(projectRoot, `${name}-${version}.vsix`);
  const vscePackage = path.join(projectRoot, 'node_modules', '@vscode', 'vsce');
  const { bin } = JSON.parse(fs.readFileSync(path.join(vscePackage, 'package.json'), 'utf8'));
  const vsce = path.join(vscePackage, typeof bin === 'string' ? bin : bin.vsce);
  const result = spawnSync(process.execPath, [vsce, 'package', '--no-dependencies', '--allow-missing-repository', '--skip-license', '--out', vsixPath], {
    cwd: projectRoot, stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8', windowsHide: true
  });
  if (result.status !== 0) throw new Error(`vsce package failed${quiet ? `:\n${result.stdout || ''}${result.stderr || ''}` : ''}`);
  return vsixPath;
};

const installInto = (editor, vsixPath) => {
  const result = runEditorCli(editor.command, ['--install-extension', vsixPath, '--force'], { timeout: 180000 });
  if (result.status !== 0) throw new Error(`${editor.name} --install-extension failed: ${String(result.stderr || result.stdout || result.error || '').trim().slice(0, 300)}`);
};

module.exports = { findEditor, packageExtension, installInto };

if (require.main === module) {
  const editor = findEditor(process.argv[2] || null);
  if (!editor) {
    console.error('No Cursor or VS Code command line found. Install the .vsix from the Extensions view instead (... menu, "Install from VSIX...").');
    process.exit(1);
  }
  const vsixPath = packageExtension();
  installInto(editor, vsixPath);
  console.log(`\nInstalled ${path.basename(vsixPath)} into ${editor.name}. Reload its window: Cmd/Ctrl+Shift+P, "Developer: Reload Window".`);
}
