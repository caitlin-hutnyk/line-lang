// Every Web Worker of the runtime starts here. The first message says what it is:
//   {t: 'init'}    a process (prove_client.js, the warm server prove.js --serve, tool/dex.js ...), started by the host (runtime/host.js):
//                  it ends when nothing is left to do (runtime/loop.js), talks to the host for spawn / sockets / kill;
//   {type: 'init'} a worker_threads worker of a process (shims/worker_threads.js), which talks only to its parent.
// Both get argv, env and the files ({absolute path: text}); then the unchanged tool script runs.
const loop = require('./loop');
const SCRIPTS = {
  '/line/tool/checker/prove_client.js': () => require('../../tool/checker/prove_client.js'),
  '/line/tool/checker/prove.js': () => require('../../tool/checker/prove.js'),
  '/line/tool/dex.js': () => require('../../tool/dex.js')
};
// the browser's settings for the checker, under whatever the caller passes: no machine-wide lock (one tab, one checker), the JS path
// (the fast engine is a native addon), and no shared AI table without SharedArrayBuffer
const BROWSER_ENV = () => ({ RNB_PROVE_NOLOCK: '1', RNB_ENGINE: '0', ...(self.crossOriginIsolated ? {} : { L10X_NOSHARE: '1' }) });
const text = a => a.map(x => (typeof x === 'string' ? x : x instanceof Error ? x.stack || String(x) : (() => { try { return JSON.stringify(x); } catch (e) { return String(x); } })())).join(' ') + '\n';
const run = argv => {
  const f = SCRIPTS[argv[1]];
  if (!f) throw Object.assign(new Error(`Cannot find module '${argv[1]}'`), { code: 'MODULE_NOT_FOUND' });
  f();
};
const crashed = err => {
  if (err && err.__exit) return;
  if (process.listenerCount('uncaughtException')) { process.emit('uncaughtException', err); return; }
  process.stderr.write((err && err.stack || String(err)) + '\n'); process.exit(1);
};
self.addEventListener('message', function boot(e) {
  const d = e.data || {}; if (d.t !== 'init' && d.type !== 'init') return;
  self.removeEventListener('message', boot);
  // without cross-origin isolation (GitHub Pages) there is no SharedArrayBuffer: a plain buffer stands in. A worker then gets a copy
  // where it would share one, which the checker allows: its shared AI table is off (L10X_NOSHARE) and the work-stealing flag is a hint
  if (typeof SharedArrayBuffer === 'undefined') globalThis.SharedArrayBuffer = class SharedArrayBuffer extends ArrayBuffer {};
  globalThis.__VFS = d.files || {}; globalThis.__ENV = Object.assign({}, BROWSER_ENV(), d.env || {}); globalThis.__ARGV = d.argv; globalThis.__BUNDLE_URL = d.bundle; globalThis.__CWD = d.cwd || '/';
  loop.install();
  console.log = console.info = console.debug = (...a) => process.stdout.write(text(a)); console.error = console.warn = (...a) => process.stderr.write(text(a));
  if (d.type === 'init') {   // a worker thread
    globalThis.__PID = d.pid || 1;
    globalThis.__WT = { isMainThread: false, workerData: d.workerData };
    globalThis.__OUT = (fd, s) => self.postMessage({ type: fd === 1 ? 'out' : 'err', s });
    globalThis.__EXIT = code => { self.postMessage({ type: 'exit', s: code }); self.close(); };
    self.addEventListener('error', ev => { ev.preventDefault(); crashed(ev.error || new Error(ev.message)); });
    try { run(d.argv); } catch (err) { crashed(err); }
    return;
  }
  // a process
  globalThis.__PID = d.pid; globalThis.__WT = { isMainThread: true, workerData: null }; globalThis.__LOOP = loop;
  let gone = false;
  globalThis.__OUT = (fd, s) => { if (!gone) self.postMessage({ t: 'out', fd, s }); };
  globalThis.__EXIT = code => { if (gone) return; gone = true; self.postMessage({ t: 'exit', code }); self.close(); };
  globalThis.__SYS = (m, transfer) => self.postMessage(m, transfer || []);
  globalThis.__KILL = (pid, sig) => { self.postMessage({ t: 'kill', pid, sig }); return true; };
  const children = new Map(); let nchild = 0;
  globalThis.__SPAWN = (cmd, args, opts, cb) => { const id = ++nchild; children.set(id, cb); self.postMessage({ t: 'spawn', id, cmd, args, opts: { env: opts.env, cwd: opts.cwd, detached: opts.detached } }); return { kill: sig => self.postMessage({ t: 'kill', id, sig }) }; };
  const net = require('../shims/net.js');
  self.addEventListener('message', ev => { const m = ev.data || {};
    if (m.t === 'child') { const cb = children.get(m.id); if (cb) { if (m.ev === 'exit' || m.ev === 'error') children.delete(m.id); cb(m.ev, ...m.a); } }
    else if (m.t === 'signal') { const sig = m.sig || 'SIGTERM'; if (process.listenerCount(sig)) process.emit(sig, sig); else process.exit(sig === 'SIGKILL' ? 137 : 143); }
    else net._onHost(m); });
  self.addEventListener('error', ev => { ev.preventDefault(); crashed(ev.error || new Error(ev.message)); });
  self.addEventListener('unhandledrejection', ev => { ev.preventDefault(); crashed(ev.reason); });
  try { run(d.argv); } catch (err) { crashed(err); }
  loop.start(() => { process.emit('beforeExit', process.exitCode || 0); if (loop.refs <= 0) process.exit(); });
});
