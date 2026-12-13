// worker_threads over Web Workers. Every worker runs the same bundle (runtime/proc.js): the first message is an init with argv, env,
// the data files and workerData; after that {type: 'msg'} messages are the worker_threads messages, and {type: 'out' | 'err' | 'exit'}
// carry a worker's stdout, stderr and exit up to its parent.
const { Emitter } = require('../runtime/emitter');
const loopHandle = () => (globalThis.__LOOP ? globalThis.__LOOP.handle() : { ref() {}, unref() {}, close() {} });
const st = () => globalThis.__WT || { isMainThread: true, workerData: null };
class Worker extends Emitter {
  constructor(file, opts = {}) {
    super();
    this.h = loopHandle(); this.on('exit', () => this.h.close());
    this.w = new globalThis.Worker(globalThis.__BUNDLE_URL);
    this.w.onmessage = e => { const d = e.data || {};
      if (d.type === 'msg') this.emit('message', d.m);
      else if (d.type === 'out') process.stdout.write(d.s); else if (d.type === 'err') process.stderr.write(d.s);
      else if (d.type === 'exit') { this.w.terminate(); this.emit('exit', +d.s || 0); } };
    this.w.onerror = e => { e.preventDefault && e.preventDefault(); this.emit('error', new Error(e.message || 'worker error')); };
    this.w.postMessage({ type: 'init', pid: globalThis.__PID, argv: ['node', file, ...(opts.argv || [])], env: globalThis.__ENV, files: globalThis.__VFS, workerData: opts.workerData === undefined ? null : opts.workerData, bundle: globalThis.__BUNDLE_URL });
  }
  postMessage(m, transfer) { this.w.postMessage({ type: 'msg', m }, transfer || []); }
  terminate() { this.w.terminate(); queueMicrotask(() => this.emit('exit', 1)); return Promise.resolve(1); }
  ref() { this.h.ref(); return this; } unref() { this.h.unref(); return this; }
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
