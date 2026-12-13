// Builds the browser runtime: dist/checker.js (one bundle for every Web Worker of runtime/proc.js: prove_client.js, the warm server, dex.js and their worker threads) and dist/data.json (the data files it reads).
// The checker's code is used unchanged; this file only rewrites its computed requires at bundle time and swaps Node's built-ins for shims.
const esbuild = require('esbuild'), path = require('path'), fs = require('fs');
const LL = path.join(__dirname, '..'), VROOT = '/line', OUT = path.join(__dirname, 'dist');
const virt = p => VROOT + p.slice(LL.length);   // a real path inside line-lang -> its path in the browser's file system
const shim = n => path.join(__dirname, 'shims', n + '.js');
const PKMN = path.join(LL, 'tool/node_modules/@pkmn/sim/build/cjs/sim') + '/', NOENGINE = "(() => { throw new Error('the fast engine is not in the browser build'); })()";
const rewrites = [
  [/require\(ROOT \+ '\/node_modules\/@pkmn\/sim'\)/g, () => `require('@pkmn/sim')`],
  [/require\(ROOT \+ '\/node_modules\/@pkmn\/sim\/build\/cjs\/sim\/([^']+)'\)/g, (m, p) => `require(${JSON.stringify(PKMN + p)})`],
  [/require\(SIM \+ '([^']+)'\)/g, (m, p) => `require(${JSON.stringify(PKMN + p)})`],
  [/require\(BA\)/g, () => `require(${JSON.stringify(PKMN + 'battle-actions')})`],
  [/require\(path\.join\(ROOT, '\.\.', 'engine'[^)]*\)\)/g, () => NOENGINE],
  [/require\((?:require\('path'\)|path)\.join\((?:D\.)?ROOT, '(calc\/dist\/calc[^']*)'\)\)/g, (m, p) => `require(${JSON.stringify(path.join(LL, p))})`],
  [/require\(ROOT \+ '\/((?:sim|lib)\/[^']+)'\)/g, (m, p) => `require(${JSON.stringify(path.join(LL, 'tool', p))})`],
  [/\brequire\.cache\b/g, () => '__requireCache']   // the server's change watch lists the loaded files: none can change in a browser
];
const plugin = { name: 'line-browser', setup(b) {
  b.onLoad({ filter: /\.js$/ }, async a => {
    let s = await fs.promises.readFile(a.path, 'utf8');
    if (a.path.startsWith(path.join(LL, 'tool') + path.sep)) for (const [re, f] of rewrites) s = s.replace(re, f);
    let head = /\b__requireCache\b/.test(s) ? 'var __requireCache = {};\n' : '';
    if (/\b__(dirname|filename)\b/.test(s)) head += `var __dirname = ${JSON.stringify(virt(path.dirname(a.path)))}, __filename = ${JSON.stringify(virt(a.path))};\n`;
    if (head) {   // Node's per-module names, as virtual paths, after any shebang and 'use strict'
      const m = /^(#![^\n]*\n)?(\s*(?:\/\/[^\n]*\n\s*)*(['"])use strict\3;?[^\n]*\n)?/.exec(s); s = s.slice(0, m[0].length) + head + s.slice(m[0].length);
    }
    return { contents: s, loader: 'js' };
  });
} };
(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const r = await esbuild.build({
    entryPoints: [path.join(__dirname, 'runtime/proc.js')], outfile: path.join(OUT, 'checker.js'), bundle: true, format: 'iife', platform: 'neutral',
    mainFields: ['main'], conditions: ['require', 'default'], target: 'es2022', minify: process.argv.includes('--minify'), keepNames: true, sourcemap: !process.argv.includes('--minify'), metafile: true, ignoreAnnotations: true, define: { global: 'globalThis' },
    nodePaths: [path.join(LL, 'tool/node_modules')], plugins: [plugin], inject: [shim('process'), shim('buffer')], logLevel: 'warning',
    alias: { fs: shim('fs'), path: require.resolve('path-browserify'), os: shim('os'), v8: shim('v8'), vm: shim('vm'), crypto: shim('crypto'), worker_threads: shim('worker_threads'), child_process: shim('child_process'), net: shim('net'), events: require.resolve('events/') }
  });
  // the process host, for pages that start processes themselves (spike/runtime.html; the extension bundles runtime/host.js itself)
  await esbuild.build({ entryPoints: [path.join(__dirname, 'runtime/host.js')], outfile: path.join(OUT, 'host.js'), bundle: true, format: 'iife', globalName: 'NodeRuntime', platform: 'neutral', target: 'es2022', logLevel: 'warning' });
  // the Line extension for the browser workbench (ext/browser.js): the unchanged tool/line-vscode with the same shims, node: built-ins included
  const nodeShims = { fs: shim('fs'), path: require.resolve('path-browserify'), os: shim('os'), crypto: shim('crypto'), events: require.resolve('events/'), child_process: shim('child_process'), net: shim('net') };
  const checkout = {};   // what the extension looks for in a checkout (core/root.js, service.js checkerMentionsTree)
  for (const n of fs.readdirSync(path.join(LL, 'tool/checker'))) if (n.endsWith('.js')) checkout[VROOT + '/tool/checker/' + n] = n === 'tree_schema.js' ? fs.readFileSync(path.join(LL, 'tool/checker', n), 'utf8') : '';
  for (const f of ['tool/checker/prove', 'tool/dex.js', 'tools/node/bin/node']) checkout[VROOT + '/' + f] = '';
  fs.mkdirSync(path.join(OUT, 'ext'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'ext/checkout.json'), JSON.stringify(checkout));
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'ext/browser.js')], outfile: path.join(OUT, 'ext/extension.js'), bundle: true, format: 'cjs', platform: 'neutral', target: 'es2022',
    mainFields: ['browser', 'main'], conditions: ['require', 'default'], external: ['vscode'], define: { global: 'globalThis' }, inject: [shim('process'), shim('buffer')], sourcemap: 'inline', logLevel: 'warning',
    plugins: [{ name: 'node-builtins', setup(b) { b.onResolve({ filter: /^node:/ }, a => { const n = a.path.slice(5); if (!nodeShims[n]) throw new Error('no browser shim for ' + a.path); return { path: nodeShims[n] }; }); } }],
    alias: Object.assign({}, nodeShims)
  });
  // the extension's static files beside its bundle, served as they are (not through Vite, which turns CSS into a module in dev)
  for (const f of ['package.json', 'language-configuration.json', 'syntaxes/line.tmLanguage.json', 'media/infoview.js', 'media/infoview.css']) {
    const to = path.join(OUT, 'ext', f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(LL, 'tool/line-vscode', f), to);
  }
  // the files the checker reads with fs (code and JSON are in the bundle): everything under data/, the calc's trainer sets, one source file
  const files = {}, add = f => { files[virt(f)] = fs.readFileSync(f, 'utf8'); };
  const walk = d => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); fs.statSync(f).isDirectory() ? walk(f) : add(f); } };
  walk(path.join(LL, 'data')); add(path.join(LL, 'calc/dist/js/data/sets/gen8.js'));
  add(path.join(LL, 'tool/sim/rnbmod.js'));   // read as text by prove.js (which of its lines touch .hp)
  // the code folders as empty files: prove_client.js names its warm server after a hash of their listing (the code itself is in the bundle)
  for (const d of ['tool/checker', 'tool/sim', 'tool/lib']) for (const n of fs.readdirSync(path.join(LL, d))) if (n.endsWith('.js') && files[virt(path.join(LL, d, n))] == null) files[virt(path.join(LL, d, n))] = '';
  for (const f of ['tool/checker/prove', 'tool/dex.js', 'tools/node/bin/node']) if (files[VROOT + '/' + f] == null) files[VROOT + '/' + f] = '';   // what the extension looks for to find the checkout
  fs.writeFileSync(path.join(OUT, 'data.json'), JSON.stringify(files));
  const kb = f => Math.round(fs.statSync(path.join(OUT, f)).size / 1024) + ' KB';
  console.log(`built dist/checker.js (${kb('checker.js')}, ${Object.keys(r.metafile.inputs).length} modules), dist/data.json (${kb('data.json')}, ${Object.keys(files).length} files)`);
})().catch(e => { console.error(e.message); process.exit(1); });
