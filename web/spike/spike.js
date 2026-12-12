const $ = id => document.getElementById(id), out = $('out'), status = $('status');
$('iso').textContent = String(self.crossOriginIsolated);
let data = null;
$('go').onclick = async () => {
  out.textContent = ''; const t0 = performance.now(), say = s => { status.textContent = s; };
  say('loading data...'); if (!data) data = await (await fetch('../dist/data.json')).json();
  const ex = '../../examples/youtube/' + $('plan').value, line = await (await fetch(ex + '.line')).text(), box = await (await fetch(ex.replace(/[^/]+$/, 'box.txt'))).text();
  const files = Object.assign({}, data, { '/play/plan.line': line, '/play/box.txt': box });
  const argv = ['node', '/line/tool/checker/prove.js', '/play/plan.line', ...($('exact').checked ? ['--eps', '1e-3'] : ['--sample', '--n', $('n').value]), '--jobs', $('jobs').value, '--horizon', (/^turns:\s*(\d+)/m.exec(line) || [0, '40'])[1]];
  const bundle = new URL('../dist/checker.js', location.href).href, w = new Worker(bundle), t1 = performance.now();
  say('checking...');
  w.onmessage = e => { const d = e.data;
    if (d.type === 'out' || d.type === 'err') out.textContent += d.s;
    if (d.type === 'exit') { w.terminate(); const s = ((performance.now() - t1) / 1000).toFixed(1); say(`done in ${s} s (exit ${d.s}; data load ${((t1 - t0) / 1000).toFixed(1)} s)`); window.__done = { seconds: +s, exit: d.s, out: out.textContent }; } };
  w.onerror = e => { out.textContent += 'WORKER ERROR ' + e.message + '\n'; say('worker error'); };
  w.postMessage({ type: 'init', main: true, argv, env: { RNB_PROVE_NOLOCK: '1', L10X_NOSHARE: '1' }, files, workerData: null, bundle });
};
