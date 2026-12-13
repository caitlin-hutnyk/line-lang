// Vite builds the playground page (web/workbench/): VS Code's workbench (monaco-vscode-api) with the Line extension in a web-worker host.
import { defineConfig } from 'vite'
import path from 'path'
const HERE = import.meta.dirname
export default defineConfig({
  root: path.join(HERE, 'workbench'),
  base: './',
  publicDir: path.join(HERE, 'dist'),   // web/build.js output: the runtime bundle, its data, the extension bundle
  build: { target: 'esnext', outDir: path.join(HERE, 'dist-site'), emptyOutDir: true, chunkSizeWarningLimit: 100000 },
  worker: { format: 'es' },
  plugins: [{
    // VS Code's CSS as strings (the workbench injects it itself)
    name: 'load-vscode-css-as-string', enforce: 'pre',
    async resolveId(source, importer, options) {
      const r = await this.resolve(source, importer, options)
      if (r && /node_modules\/(@codingame\/monaco-vscode|vscode|monaco-editor).*\.css$/.test(r.id)) return { ...r, id: r.id + '?inline' }
      return undefined
    }
  }, {
    name: 'headers', apply: 'serve',
    configureServer: s => { s.middlewares.use((req, res, next) => {
      if (process.env.COI === '1') { res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless'); res.setHeader('Cross-Origin-Opener-Policy', 'same-origin') }
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); next()
    }) }
  }],
  esbuild: { minifySyntax: false },
  optimizeDeps: { include: ['@codingame/monaco-vscode-api/extensions', '@codingame/monaco-vscode-api', '@codingame/monaco-vscode-api/monaco', 'vscode/localExtensionHost', 'vscode-textmate', 'vscode-oniguruma'] },
  server: { port: 5199, fs: { allow: [path.join(HERE, '..')] } },
  resolve: { dedupe: ['vscode', 'monaco-editor'] }
})
