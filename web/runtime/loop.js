// Node's "the process ends when nothing is left to do", for a Web Worker: every timer, socket, server, child process and worker thread
// holds a ref while it is alive (unref() lets go of it); when the count reaches zero after a task, the process exits with process.exitCode.
// The timers here replace the worker's globals (returning Node-style Timeout objects with ref / unref), installed by runtime/proc.js.
const native = { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), setInterval: globalThis.setInterval.bind(globalThis), clearInterval: globalThis.clearInterval.bind(globalThis) };
let refs = 0, pending = false, onIdle = null, started = false;
const check = () => { if (pending || !started) return; pending = true; native.setTimeout(() => { pending = false; if (refs <= 0 && onIdle) onIdle(); }, 0); };
// a handle: ref() / unref() / close(); close() and unref() both release it
const handle = () => { let held = false, closed = false; const h = {
  ref() { if (!held && !closed) { held = true; refs++; } return h; },
  unref() { if (held) { held = false; refs--; check(); } return h; },
  close() { closed = true; h.unref(); },
  hasRef: () => held }; return h.ref(); };
class Timeout {
  constructor(f, ms, args, repeat) {
    this.h = handle(); this.repeat = repeat;
    const run = () => { if (!repeat) this.h.close(); try { f(...args); } finally { check(); } };
    this.id = repeat ? native.setInterval(run, ms) : native.setTimeout(run, ms);
  }
  ref() { this.h.ref(); return this; } unref() { this.h.unref(); return this; } hasRef() { return this.h.hasRef(); }
  refresh() { return this; } close() { this.clear(); return this; }
  clear() { (this.repeat ? native.clearInterval : native.clearTimeout)(this.id); this.h.close(); }
  [Symbol.toPrimitive]() { return this.id; }
}
const clear = t => { if (t instanceof Timeout) t.clear(); else if (t != null) { native.clearTimeout(t); native.clearInterval(t); } };
const install = () => {
  globalThis.setTimeout = (f, ms, ...a) => new Timeout(f, ms || 0, a, false);
  globalThis.setInterval = (f, ms, ...a) => new Timeout(f, ms || 0, a, true);
  globalThis.clearTimeout = globalThis.clearInterval = clear;
  globalThis.setImmediate = (f, ...a) => new Timeout(f, 0, a, false); globalThis.clearImmediate = clear;
};
module.exports = { handle, install, native, check, start(f) { onIdle = f; started = true; check(); }, get refs() { return refs; } };
