# Line playground

VS Code in the browser ([monaco-vscode-api](https://github.com/CodinGame/monaco-vscode-api)) with the Line extension and the checker,
as a static site: <https://caitlin-hutnyk.github.io/line-lang/> (GitHub Pages, `.github/workflows/pages.yml`). Nothing runs on a server: the checker runs in Web Workers,
on the JS simulator (the C++ engine is desktop only).

- `workbench/`: the page. The workspace is the bundled `examples/` plus your files, kept in the browser (IndexedDB); share links
  (`Line: Copy Share Link`) carry a line and its box in the URL fragment.
- `ext/browser.js`: the unchanged `tool/line-vscode` extension, bundled for the web-worker extension host.
- `runtime/` + `shims/`: enough of Node for the unchanged checker: each process (prove_client.js, the warm servers, dex.js) is a Web
  Worker; `runtime/host.js` brokers spawn, kill and Unix sockets (MessageChannels).
- `build.js`: the runtime bundle (`dist/checker.js`), its data files (`dist/data.json`), the extension bundle (`dist/ext/`).

```bash
npm ci --prefix ../tool && npm ci   # once
npm run dev                         # http://localhost:5199
npm run build                       # the site, in dist-site/
```

`serve.js` serves the repository for the test pages in `spike/` (`--no-coi` drops the isolation headers, as GitHub Pages has none).
Design notes and measurements: `SPIKE.md`.
