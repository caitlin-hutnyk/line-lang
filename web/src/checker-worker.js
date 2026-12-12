// Every checker Web Worker starts here, the main one (the CLI run) and each worker of its pool. The first message says which it is and
// carries argv, env and the data files; then the unchanged tool/checker/prove.js runs.
self.addEventListener('message', function boot(e) {
  const d = e.data || {}; if (d.type !== 'init') return;
  self.removeEventListener('message', boot);
  globalThis.__VFS = d.files || {}; globalThis.__ENV = d.env || {}; globalThis.__ARGV = d.argv; globalThis.__BUNDLE_URL = d.bundle;
  globalThis.__WT = { isMainThread: !!d.main, workerData: d.workerData };
  const say = type => (...a) => self.postMessage({ type, s: a.map(x => (typeof x === 'string' ? x : x instanceof Error ? x.stack : JSON.stringify(x))).join(' ') + '\n' });
  console.log = console.info = say('out'); console.error = console.warn = say('err');
  try { require('../../tool/checker/prove.js'); }
  catch (err) { self.postMessage({ type: 'err', s: (err && err.stack || String(err)) + '\n' }); self.postMessage({ type: 'exit', s: 1 }); }
});
