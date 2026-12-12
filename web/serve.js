// Local static server for the playground: the line-lang folder, with the headers that turn on cross-origin isolation
// (SharedArrayBuffer, which the checker's pool uses). usage: node web/serve.js [port]
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), PORT = +process.argv[2] || 8765;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.map': 'application/json', '.line': 'text/plain', '.txt': 'text/plain', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
http.createServer((q, r) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname), f = path.join(ROOT, u.endsWith('/') ? u + 'index.html' : u);
  if (!f.startsWith(ROOT)) { r.writeHead(403); return r.end(); }
  fs.readFile(f, (e, b) => {
    if (e) { r.writeHead(404); return r.end('not found'); }
    r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' });
    r.end(b);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`playground: http://localhost:${PORT}/web/spike/`));
