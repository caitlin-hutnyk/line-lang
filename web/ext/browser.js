// The Line extension in the browser: the unchanged tool/line-vscode extension, bundled with the runtime's shims (web/build.js).
// Before it activates, this entry
//   - fills the file table the shims read (globalThis.__VFS) with the checkout's layout under /line (what the extension looks for) and a
//     copy of the workspace, kept current by a file watcher (the extension reads box files with fs, synchronously);
//   - starts the process host (runtime/host.js), which runs the checker's processes as Web Workers, and points child_process at it.
// web.json (registered by the page) says where the runtime bundle and its data files are served.
const vscode = require('vscode');
const { NodeHost } = require('../runtime/host');
// the web extension host has no setImmediate, which the extension uses
if (typeof globalThis.setImmediate !== 'function') { globalThis.setImmediate = (f, ...a) => setTimeout(f, 0, ...a); globalThis.clearImmediate = t => clearTimeout(t); }
const VFS = globalThis.__VFS || (globalThis.__VFS = {});
Object.assign(VFS, require('./checkout.json'));   // the checkout's layout: tool/checker/*.js, tool/checker/prove, tools/node/bin/node ...
const decoder = new TextDecoder();
const mirror = async uri => {   // one file or folder of the workspace into the file table (text files up to 8 MB)
  let st; try { st = await vscode.workspace.fs.stat(uri); } catch (e) { return; }
  if (st.type & vscode.FileType.Directory) { for (const [name] of await vscode.workspace.fs.readDirectory(uri)) await mirror(vscode.Uri.joinPath(uri, name)); return; }
  if (st.size > 8 << 20) return;
  try { VFS[uri.path] = decoder.decode(await vscode.workspace.fs.readFile(uri)); (globalThis.__VFS_MTIME || (globalThis.__VFS_MTIME = {}))[uri.path] = st.mtime || Date.now(); } catch (e) {}
};
const forget = uri => { const p = uri.path, d = p.replace(/\/$/, '') + '/'; for (const k of Object.keys(VFS)) if (k === p || k.startsWith(d)) delete VFS[k]; };
exports.activate = async context => {
  const web = JSON.parse(decoder.decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(context.extensionUri, 'web.json'))));
  const log = vscode.window.createOutputChannel('Line Runtime');
  const data = await (await fetch(web.data)).json();
  const host = new NodeHost({ bundleUrl: web.bundle, data, files: VFS, log: s => log.appendLine(s), traceStderr: true });
  globalThis.__SPAWN = host.spawner();
  for (const f of vscode.workspace.workspaceFolders || []) await mirror(f.uri);
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  watcher.onDidCreate(mirror); watcher.onDidChange(mirror); watcher.onDidDelete(forget);
  context.subscriptions.push(watcher, log);
  return require('../../tool/line-vscode/src/extension.js').activate(context);
};
exports.deactivate = () => require('../../tool/line-vscode/src/extension.js').deactivate?.();
