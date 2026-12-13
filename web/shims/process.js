// The global process for code running in the browser (a checker process, a worker thread, or the extension host). argv / env / pid come
// from the worker's init (runtime/proc.js); stdout / stderr / exit go through globalThis.__OUT / __EXIT, which runtime/proc.js sets
// (elsewhere output goes to the console and exit does nothing).
import { Emitter } from '../runtime/emitter.js';
const heap = () => { const m = typeof performance !== 'undefined' && performance.memory; return m ? m.usedJSHeapSize : 0; };
const hrtime = prev => { const t = performance.now(), s = Math.floor(t / 1000), ns = Math.floor((t % 1000) * 1e6); if (!prev) return [s, ns]; let ds = s - prev[0], dn = ns - prev[1]; if (dn < 0) { ds--; dn += 1e9; } return [ds, dn]; };
hrtime.bigint = () => BigInt(Math.floor(performance.now() * 1e6));
const out = fd => s => { s = typeof s === 'string' ? s : String(s); if (globalThis.__OUT) globalThis.__OUT(fd, s); else (fd === 1 ? console.log : console.error)(s.replace(/\n$/, '')); return true; };
const stream = (fd, w) => Object.assign(new Emitter(), { write: (s, enc, cb) => { w(s); if (typeof enc === 'function') enc(); else if (cb) cb(); return true; }, end() {}, fd, isTTY: false, columns: 120 });
class Process extends Emitter {
  constructor() {
    super();
    this.stdout = stream(1, out(1)); this.stderr = stream(2, out(2));
    this.stdin = Object.assign(new Emitter(), { setEncoding() {}, resume() {}, pause() {}, isTTY: false, fd: 0 });
    this.exitCode = undefined; this.exiting = false;
    this.platform = 'linux'; this.version = 'v22.20.0'; this.versions = { node: '22.20.0', v8: '12.4' }; this.arch = 'x64'; this.execPath = '/usr/local/bin/node';
    this.release = { name: 'node' }; this.execArgv = []; this.title = 'node'; this.config = { variables: {} };
  }
  get argv() { return globalThis.__ARGV || ['node', '/line/tool/checker/prove.js']; }
  get env() { return globalThis.__ENV || (globalThis.__ENV = {}); }
  set env(v) { globalThis.__ENV = v; }
  get pid() { return globalThis.__PID || 1; }
  get ppid() { return 0; }
  exit(code) {
    if (this.exiting) return; this.exiting = true;
    code = code == null ? (this.exitCode == null ? 0 : +this.exitCode) : +code; this.exitCode = code;
    try { this.emit('exit', code); } catch (e) {}
    if (globalThis.__EXIT) globalThis.__EXIT(code);
  }
  kill(pid, sig) { if (pid === this.pid) { this.emit(sig || 'SIGTERM'); if (!this.listenerCount(sig || 'SIGTERM')) this.exit(143); return true; } if (globalThis.__KILL) return globalThis.__KILL(pid, sig); throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); }
  memoryUsage() { return { rss: heap(), heapUsed: heap(), heapTotal: heap(), external: 0, arrayBuffers: 0 }; }
  cpuUsage() { const t = Math.floor(performance.now() * 1000); return { user: t, system: 0 }; }
  resourceUsage() { return { maxRSS: heap() / 1024 }; }
  cwd() { return globalThis.__CWD || '/'; }
  chdir(d) { globalThis.__CWD = d; }
  nextTick(f, ...a) { queueMicrotask(() => f(...a)); }
  uptime() { return performance.now() / 1000; }
  emitWarning() {}
  umask() { return 0o22; }
  getuid() { return 501; } getgid() { return 20; }
  binding() { throw new Error('process.binding is not available'); }
}
Process.prototype.hrtime = hrtime;
export const process = new Process();
