// the global process for the checker in a Web Worker: argv / env come from the worker's init message (src/checker-worker.js);
// stdout / stderr / exit go to whoever started this worker (the page, or the parent worker of a pool worker)
const post = (type, s) => self.postMessage({ type, s: String(s) });
const heap = () => { const m = typeof performance !== 'undefined' && performance.memory; return m ? m.usedJSHeapSize : 0; };
const hrtime = prev => { const t = performance.now(), s = Math.floor(t / 1000), ns = Math.floor((t % 1000) * 1e6); if (!prev) return [s, ns]; let ds = s - prev[0], dn = ns - prev[1]; if (dn < 0) { ds--; dn += 1e9; } return [ds, dn]; };
hrtime.bigint = () => BigInt(Math.floor(performance.now() * 1e6));
export const process = {
  get argv() { return globalThis.__ARGV || ['node', '/line/tool/checker/prove.js']; },
  get env() { return globalThis.__ENV || (globalThis.__ENV = {}); },
  stdout: { write: s => { post('out', s); return true; }, isTTY: false, columns: 120 },
  stderr: { write: s => { post('err', s); return true; }, isTTY: false },
  exit: code => { post('exit', code == null ? 0 : code); globalThis.__EXITED = true; },
  memoryUsage: () => ({ rss: heap(), heapUsed: heap(), heapTotal: heap(), external: 0, arrayBuffers: 0 }),
  hrtime, cwd: () => '/', chdir: () => {}, nextTick: (f, ...a) => queueMicrotask(() => f(...a)), uptime: () => performance.now() / 1000,
  on: () => process, once: () => process, off: () => process, removeListener: () => process, emitWarning: () => {},
  platform: 'browser', pid: 1, ppid: 0, version: 'v22.0.0', versions: { node: '22.0.0' }, arch: 'wasm', execPath: '/node', exitCode: 0, release: { name: 'node' }
};
