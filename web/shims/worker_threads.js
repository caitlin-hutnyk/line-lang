// worker_threads over Web Workers. Every worker runs the same bundle (src/checker-worker.js): the first message is an init with argv, env,
// the data files and workerData; after that {type: 'msg'} messages are the worker_threads messages, and {type: 'out' | 'err' | 'exit'}
// carry a worker's stdout, stderr and exit up to its parent.
class Emitter {
  constructor() { this._l = {}; }
  on(e, f) { (this._l[e] = this._l[e] || []).push(f); return this; }
  once(e, f) { const g = (...a) => { this.off(e, g); f(...a); }; return this.on(e, g); }
  off(e, f) { this._l[e] = (this._l[e] || []).filter(x => x !== f); return this; }
  removeListener(e, f) { return this.off(e, f); }
  emit(e, ...a) { for (const f of (this._l[e] || []).slice()) f(...a); }
}
const st = () => globalThis.__WT || { isMainThread: true, workerData: null };
class Worker extends Emitter {
  constructor(file, opts = {}) {
    super();
    this.w = new globalThis.Worker(globalThis.__BUNDLE_URL);
    this.w.onmessage = e => { const d = e.data || {};
      if (d.type === 'msg') this.emit('message', d.m);
      else if (d.type === 'out') process.stdout.write(d.s); else if (d.type === 'err') process.stderr.write(d.s);
      else if (d.type === 'exit') { this.w.terminate(); this.emit('exit', +d.s || 0); } };
    this.w.onerror = e => { e.preventDefault && e.preventDefault(); this.emit('error', new Error(e.message || 'worker error')); };
    this.w.postMessage({ type: 'init', main: false, argv: ['node', file, ...(opts.argv || [])], env: globalThis.__ENV, files: globalThis.__VFS, workerData: opts.workerData === undefined ? null : opts.workerData, bundle: globalThis.__BUNDLE_URL });
  }
  postMessage(m, transfer) { this.w.postMessage({ type: 'msg', m }, transfer || []); }
  terminate() { this.w.terminate(); setTimeout(() => this.emit('exit', 1), 0); return Promise.resolve(1); }
  ref() { return this; } unref() { return this; }
}
// in a pool worker: messages from the parent arrive here; ones that come before anyone listens wait in a queue
let parentPort = null;
if (!st().isMainThread) {
  const port = new Emitter(), queue = [];
  self.addEventListener('message', e => { const d = e.data || {}; if (d.type !== 'msg') return; if ((port._l.message || []).length) port.emit('message', d.m); else queue.push(d.m); });
  const on = port.on.bind(port); port.on = (e, f) => { on(e, f); if (e === 'message') while (queue.length) port.emit('message', queue.shift()); return port; };
  port.postMessage = (m, transfer) => self.postMessage({ type: 'msg', m }, transfer || []);
  port.unref = port.ref = () => port; port.close = () => {};
  parentPort = port;
}
module.exports = { Worker, get isMainThread() { return st().isMainThread; }, get workerData() { return st().workerData; }, parentPort, threadId: 0 };
