// A read-mostly file system for the browser: the data files the checker reads, preloaded into globalThis.__VFS ({absolute path: text})
// by the worker that starts it. Writes land in memory; anything not there is ENOENT, exactly as on disk.
// the warm server's disk cache (<socket>.cache*): a browser tab keeps its cache in memory only, so those writes are dropped
const DROP = /\.sock\.cache/;
const files = () => globalThis.__VFS || (globalThis.__VFS = {});
const norm = p => String(p).replace(/\/+/g, '/').replace(/\/\.(?=\/|$)/g, '');
const enoent = p => Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: 'ENOENT', errno: -2, path: p });
const isDir = p => { const d = norm(p).replace(/\/$/, '') + '/'; return Object.keys(files()).some(f => f.startsWith(d)); };
const MT = globalThis.__VFS_MTIME || (globalThis.__VFS_MTIME = {});   // a write moves a file's mtime (the extension's caches key on it)
const stat = p => { const f = files()[norm(p)]; if (f != null) { const m = MT[norm(p)] || 0; return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, size: f.length, mtimeMs: m, mtime: new Date(m) }; }
  if (isDir(p)) return { isFile: () => false, isDirectory: () => true, size: 0, mtimeMs: 0, mtime: new Date(0) }; throw enoent(p); };
const fs = {
  readFileSync(p, enc) { const f = files()[norm(p)]; if (f == null) throw enoent(p); return f; },
  existsSync: p => files()[norm(p)] != null || isDir(p),
  statSync: stat, lstatSync: stat,
  realpathSync: p => norm(p),
  readdirSync(p, opts) { const d = norm(p).replace(/\/$/, '') + '/'; const names = new Map(); for (const f of Object.keys(files())) if (f.startsWith(d)) { const rest = f.slice(d.length).split('/'); if (!names.has(rest[0]) || rest.length > 1) names.set(rest[0], rest.length > 1); } if (!names.size) throw enoent(p);
    return opts && opts.withFileTypes ? [...names].map(([name, dir]) => ({ name, isFile: () => !dir, isDirectory: () => dir, isSymbolicLink: () => false })) : [...names.keys()]; },
  writeFileSync(p, data) { if (DROP.test(p)) return; files()[norm(p)] = String(data); MT[norm(p)] = Date.now(); },
  appendFileSync(p, data) { if (DROP.test(p)) return; const k = norm(p); files()[k] = (files()[k] || '') + String(data); MT[k] = Date.now(); },
  mkdirSync() {}, unlinkSync(p) { delete files()[norm(p)]; }, rmSync(p) { delete files()[norm(p)]; },
  renameSync(a, b) { const k = norm(a); files()[norm(b)] = files()[k]; delete files()[k]; },
  openSync() { throw new Error('fs.openSync is not available in the browser'); }, closeSync() {},
  watch: () => ({ close() {} }), watchFile() {}, unwatchFile() {}
};
fs.promises = {
  readFile: async (p, e) => fs.readFileSync(p, e), writeFile: async (p, d) => fs.writeFileSync(p, d), appendFile: async (p, d) => fs.appendFileSync(p, d),
  readdir: async (p, o) => fs.readdirSync(p, o), stat: async p => fs.statSync(p), unlink: async p => fs.unlinkSync(p), rename: async (a, b) => fs.renameSync(a, b), mkdir: async () => {}
};
fs.realpathSync.native = fs.realpathSync;
module.exports = fs;
