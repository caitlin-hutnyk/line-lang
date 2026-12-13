# Browser checker spike (2026-12-12)

**Result: the unchanged checker (`tool/checker/prove.js` and everything it loads) runs in a browser Web Worker, as fast as Node,
with results identical to Node's to the last digit.** No change to the checker's code: `build.js` bundles it with esbuild, rewrites its
computed requires at bundle time, and swaps Node's built-ins for small shims (`shims/`).

## Measurements (Chrome in the desktop app's browser pane, Apple Silicon; Node 22 on the same machine)

| Run | Browser | Node | Same result? |
|---|---|---|---|
| Brawly, sampled, 100 fights, 1 job, 60 turns | 10.3 s, 4265 turns | 11.4 s, 4265 turns | yes: win 77.3%, unplanned death 96.0% |
| Roxanne, exhaustive, eps 1e-3, 4 jobs | 37.5 s, 142370 runs | 49.4 s, 142533 runs | yes: every case row and the summary match |

(Run counts differ slightly with 4 jobs: the pool's scheduling; the numbers do not.) The Node runs had the editor's warm servers on
the machine too, so the browser being faster here isn't a claim; "as fast" is.

Download: `checker.js` 2.1 MB gzip (12.6 MB minified), `data.json` 0.9 MB gzip (5.7 MB). Cached after the first visit; trimming
@pkmn's unused generations later should cut the bundle a lot.

## How it works

- One bundle (`dist/checker.js`) for every worker. The page starts the main worker with an init message: argv, env, the data files,
  the bundle URL. The checker's pool (`worker_threads`) becomes nested Web Workers running the same bundle (`shims/worker_threads.js`).
- `fs`: the files it reads are preloaded (`dist/data.json`: everything under `data/`, the calc's trainer sets, and `tool/sim/rnbmod.js`,
  which `prove.js` reads as text). The user's line and box are added as `/play/plan.line` and `/play/box.txt`.
- `crypto`: exact md5 / sha1 in JS (md5 seeds the rolls: an approximation would change every number). Checked against Node.
- `vm.runInContext` (trainer sets, RBDex files): a `with (Proxy)` evaluator. `process`, `os`, `v8`: small stand-ins.
- Paths are virtual (`/line/...`): no machine paths in the bundle.
- `SharedArrayBuffer` / `Atomics` (the exhaustive pool) need cross-origin isolation. `serve.js` sends the COOP/COEP headers locally;
  GitHub Pages can't set headers, so the playground needs the coi-serviceworker trick there (a service worker that adds them).

## Found along the way

- A bare `prove.js x.line` (no client) runs the full exhaustive check at eps 1e-6 with no budget: Brawly ran 28 minutes and held the
  machine-wide checker lock (`lock.js`), so every other check, the editor's included, queued behind it. The editor's Check is the warm
  server's `out(plan, opts)`: eps 1e-3, a 30 s budget, then sampling when over budget.
- The CLI's exhaustive run ends by its event loop going quiet, not `process.exit`: in a worker there's no "done" signal. The playground
  should call the server-side entry (`out(plan, opts, write)`) as a function instead of emulating the CLI. That means pulling `out`
  and its pool out of the `if (SERVE)` block, the one real refactor this needs.
- `global` (Node's name for globalThis) is used by the AI code: `define: {global: 'globalThis'}`.

## Next steps for the playground

1. Expose the checker as a function (`check(planText, boxText, opts, write)`), the same request the editor sends, with its budget and
   the sampled fallback; the warm caches stay in the worker between checks.
2. Page: Monaco + the TextMate grammar, completion and the infoview from `tool/line-vscode/src/core` (already free of VS Code).
3. Box: paste or upload a Showdown export; kept in the browser (localStorage / IndexedDB).
4. Share links: the line (and the box, or a reference to it) compressed into the URL fragment, so nothing is sent to a server.
5. GitHub Pages: a workflow that builds `web/` and publishes it, with coi-serviceworker for the pool.

## Workbench spike (monaco-vscode-api 41, Vite 8)

- VS Code's workbench renders in the page (explorer, editor tabs, minimap, panels, status bar, command palette, Problems/Output).
- A local extension runs in the web-worker extension host (ExtensionHostKind.LocalWebWorker, `browser` entry, registerFileUrl):
  our real grammar colours .line files; completion provider, status bar item, webview view with scripts and two-way messages all work.
- All of that with NO COOP/COEP headers and NO alternate domain (iframeAlternateDomain / webviewIframeAlternateDomains unset):
  i.e. as GitHub Pages serves it.

## Node runtime (web/runtime): the unchanged client + warm servers in workers

- runtime/host.js (process host: spawn / kill / Unix sockets as MessageChannels), runtime/proc.js (process worker entry, natural exit via
  runtime/loop.js refs), shims child_process / net / process / v8 (structured-clone-exact serialize for aishare.js) / buffer.
- prove_client.js run as a process on SmallAnt's Brawly: starts prove.js --serve, gets RESAMPLE, starts the --sample server, prints the
  report: byte-identical to Node's prove_client.js on the same file (sha256 of everything but the timing line), exit 0.
  Cold: browser 70.1 s vs Node 63 s (crossOriginIsolated page, 4 jobs).
- Without COOP/COEP (serve.js --no-coi, as GitHub Pages): SharedArrayBuffer polyfilled as a plain-buffer subclass, L10X_NOSHARE=1 set by
  the runtime: report again byte-identical, 56.2 s cold. Warm re-check: "0 turns played, 17609 reused" (the exact server still spends its
  30 s budget before RESAMPLE, as in Node).
- Memory: renderer peaks ~4.2 GB on this plan vs ~2.6 GB for the two Node servers. One tab crash seen (COI mode, 3rd run). To do: minify
  (code per worker 23 -> 12.6 MB), a heap figure for the servers' memory guard (workers have no performance.memory, so it never retires).

## The real extension in the workbench (web/ext)

- tool/line-vscode/src/extension.js bundled unchanged (ext/browser.js: file table with the checkout layout + a workspace mirror kept
  current by a watcher; the process host as child_process). Code lenses, Problems, status bar, infoview (styled, CSP nonce OK) all as on
  desktop. Brawly: 58-70 s per cold check on the JS path; the desktop editor takes ~28 s with the native engine (a WASM engine is the lever).
- Fixed on the way: crypto.randomBytes returns a Buffer (the infoview's CSP nonce), fs.readdirSync withFileTypes (the tree check), the
  extension's static files served raw from dist/ext (Vite dev turns CSS into a JS module).
