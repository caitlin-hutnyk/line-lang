const $ = id => document.getElementById(id), out = $('out'), log = $('log'), status = $('status');
$('iso').textContent = String(self.crossOriginIsolated);
let host = null;
const check = async () => {
  out.textContent = ''; const say = s => { status.textContent = s; }, t0 = performance.now();
  if (!host) { say('loading data...'); const data = await (await fetch('../dist/data.json')).json();
    host = new NodeRuntime.NodeHost({ bundleUrl: new URL('../dist/checker.js', location.href).href, data, log: s => { log.textContent += s + '\n'; }, traceStderr: true }); }
  const ex = '../../examples/youtube/' + $('plan').value;
  host.files['/workspace/plan.line'] = await (await fetch(ex + '.line')).text(); host.files['/workspace/box.txt'] = await (await fetch(ex.replace(/[^/]+$/, 'box.txt'))).text();
  say('checking...'); const t1 = performance.now();
  await new Promise(res => host.spawn('/line/tools/node/bin/node', ['/line/tool/checker/prove_client.js', '/workspace/plan.line'], { env: { RNB_PROVE_INTERACTIVE: '1' }, cwd: '/line' }, (ev, ...a) => {
    if (ev === 'out') out.textContent += a[1];
    if (ev === 'exit' || ev === 'error') { const s = ((performance.now() - t1) / 1000).toFixed(1); say(`done in ${s} s (${ev} ${a[0]}${a[1] ? ' ' + a[1] : ''})`); window.__done = { s: +s, text: out.textContent, ev, code: a[0] }; res(); }
  }));
};
$('go').onclick = check; $('again').onclick = check;
// memory samples every 3 s into localStorage (survives a tab crash): per-worker bytes from measureUserAgentSpecificMemory
const memlog = [];
const sample = async () => { try { if (!performance.measureUserAgentSpecificMemory) return; const m = await performance.measureUserAgentSpecificMemory();
  const per = {}; for (const b of m.breakdown) for (const a of b.attribution) { const k = (a.scope || '') + ' ' + (a.url || '').split('/').pop(); per[k] = (per[k] || 0) + b.bytes; }
  memlog.push({ t: Math.round(performance.now() / 1000), total: Math.round(m.bytes / 1e6), per: Object.fromEntries(Object.entries(per).map(([k, v]) => [k, Math.round(v / 1e6)])), log: log.textContent.split('\n').slice(-3).join(' | ') });
  localStorage.setItem('memlog', JSON.stringify(memlog.slice(-40))); } catch (e) { localStorage.setItem('memerr', String(e)); } };
setInterval(sample, 3000);
