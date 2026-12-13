// node:child_process over the runtime's process host: globalThis.__SPAWN(cmd, args, opts, cb) starts a process (a Web Worker running
// runtime/proc.js) and reports cb('spawn', pid) / cb('out', fd, text) / cb('exit', code, signal) / cb('error', message, code).
// In a checker process __SPAWN asks the host over postMessage (runtime/proc.js); in the extension host it is the host itself (runtime/host.js).
const { Emitter } = require('../runtime/emitter');
const { Readable } = require('../runtime/stream');
const loopHandle = () => (globalThis.__LOOP ? globalThis.__LOOP.handle() : { ref() {}, unref() {}, close() {}, hasRef: () => false });
class ChildProcess extends Emitter {
  constructor() {
    super();
    this.stdout = new Readable(); this.stderr = new Readable();
    this.stdin = Object.assign(new Emitter(), { write: () => true, end() {}, destroy() {} });
    this.stdio = [this.stdin, this.stdout, this.stderr];
    this.pid = undefined; this.exitCode = null; this.signalCode = null; this.killed = false; this.h = loopHandle();
  }
  _ev(ev, a) {
    if (ev === 'spawn') { this.pid = a[0]; this.emit('spawn'); }
    else if (ev === 'out') (a[0] === 1 ? this.stdout : this.stderr).emit('data', a[1]);
    else if (ev === 'exit') {
      const code = a[1] ? null : a[0], sig = a[1] || null; this.exitCode = code; this.signalCode = sig; this.h.close();
      this.emit('exit', code, sig); this.stdout.emit('end'); this.stderr.emit('end'); this.stdout.emit('close'); this.stderr.emit('close'); this.emit('close', code, sig);
    } else if (ev === 'error') { this.h.close(); this.emit('error', Object.assign(new Error(a[0]), { code: a[1] })); this.emit('close', -2, null); }
  }
  kill(sig = 'SIGTERM') { if (this.exitCode !== null || this.signalCode !== null) return false; this.killed = true; if (this._kill) this._kill(sig); return true; }
  ref() { this.h.ref(); return this; }
  unref() { this.h.unref(); return this; }
  disconnect() {}
}
const spawn = (cmd, args, opts) => {
  if (!Array.isArray(args)) { opts = args; args = []; } opts = opts || {};
  const c = new ChildProcess();
  if (!globalThis.__SPAWN) { queueMicrotask(() => c._ev('error', [`spawn ${cmd} ENOENT`, 'ENOENT'])); return c; }
  try { c._kill = globalThis.__SPAWN(cmd, args.map(String), { env: opts.env, cwd: opts.cwd, detached: !!opts.detached }, (ev, ...a) => c._ev(ev, a)).kill; }
  catch (e) { queueMicrotask(() => c._ev('error', [e.message, e.code || 'ENOENT'])); }
  return c;
};
const execFile = (cmd, args, opts, cb) => {
  if (typeof args === 'function') { cb = args; args = []; opts = {}; } else if (typeof opts === 'function') { cb = opts; if (!Array.isArray(args)) { opts = args; args = []; } else opts = {}; }
  args = args || []; opts = opts || {};
  const c = spawn(cmd, args, opts); let stdout = '', stderr = '', done = false, timer = null;
  const finish = (err) => { if (done) return; done = true; if (timer) clearTimeout(timer); if (cb) cb(err, stdout, stderr); };
  c.stdout.on('data', d => { stdout += d; }); c.stderr.on('data', d => { stderr += d; });
  c.on('error', e => finish(e));
  c.on('close', (code, sig) => finish(code === 0 ? null : Object.assign(new Error(`Command failed: ${cmd} ${args.join(' ')}\n${stderr}`), { code, signal: sig, killed: c.killed })));
  if (opts.timeout) timer = setTimeout(() => c.kill(opts.killSignal || 'SIGTERM'), opts.timeout);
  return c;
};
const exec = (command, opts, cb) => execFile('/bin/sh', ['-c', command], opts, cb);
const noSync = name => () => { throw Object.assign(new Error(`child_process.${name} is not available in the browser`), { code: 'ENOSYS' }); };
module.exports = { spawn, execFile, exec, fork: noSync('fork'), spawnSync: noSync('spawnSync'), execFileSync: noSync('execFileSync'), execSync: noSync('execSync'), ChildProcess };
