// The process host: starts each process as a Web Worker running the runtime bundle (runtime/proc.js), relays its output and exit, and
// brokers what processes do to each other: spawn (children are started here, so a detached server outlives the client that started it),
// kill, and Unix sockets (listen registers a path; connect joins the two sides with a MessageChannel).
// `files` is the host's file table ({absolute path: text}); each new process starts with a copy of it, over the shared data files.
const LAUNCHERS = { '/line/tool/checker/prove': '/line/tool/checker/prove_client.js', '/line/dex': '/line/tool/dex.js', '/line/rnb': '/line/tool/dex.js' };
const isNode = c => /(^|\/)node(\.exe)?$/.test(c);
class NodeHost {
  constructor({ bundleUrl, data, files, env, log, traceStderr }) {
    this.traceStderr = !!traceStderr; this.bundleUrl = bundleUrl; this.data = data; this.files = files || {}; this.env = env || {}; this.log = log || (() => {});
    this.procs = new Map(); this.socks = new Map(); this.conns = new Map(); this.npid = 100; this.ncid = 0;
  }
  // argv for a command line the way node would see it: node [node flags] script args, or a launcher
  argv(cmd, args) {
    if (isNode(cmd)) { let i = 0; while (i < args.length && args[i].startsWith('-')) i++; if (i >= args.length) throw Object.assign(new Error('node without a script'), { code: 'ENOENT' }); return ['node', args[i], ...args.slice(i + 1)]; }
    if (LAUNCHERS[cmd]) return ['node', LAUNCHERS[cmd], ...args];
    throw Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: 'ENOENT' });
  }
  // spawn(cmd, args, {env, cwd}, cb) -> {pid, kill(sig)}; cb('spawn', pid) / ('out', fd, text) / ('exit', code, signal) / ('error', message, code)
  spawn(cmd, args, opts, cb) {
    const argv = this.argv(cmd, args), pid = ++this.npid, w = new Worker(this.bundleUrl, { name: argv[1].split('/').pop() + ' ' + pid });
    const p = { pid, w, cb, argv, alive: true };
    this.procs.set(pid, p);
    w.onmessage = e => this.onMessage(p, e.data || {});
    w.onerror = e => { e.preventDefault(); if (p.alive) { cb('out', 2, `${argv[1]}: ${e.message || 'worker error'}\n`); this.gone(p, 1, null); } };
    w.postMessage({ t: 'init', pid, argv, env: Object.assign({}, this.env, opts.env || {}), cwd: opts.cwd || '/', files: Object.assign({}, this.data, this.files), bundle: this.bundleUrl });
    queueMicrotask(() => cb('spawn', pid));
    this.log(`spawn ${pid}: ${argv.slice(1).join(' ')}`);
    return { pid, kill: sig => this.kill(pid, sig) };
  }
  kill(pid, sig = 'SIGTERM') {
    const p = this.procs.get(pid); if (!p || !p.alive) return false;
    if (sig === 'SIGKILL') this.gone(p, null, 'SIGKILL');
    else { p.w.postMessage({ t: 'signal', sig }); p.killTimer = setTimeout(() => { if (p.alive) this.gone(p, null, sig); }, 2000); }
    return true;
  }
  gone(p, code, sig) {
    if (!p.alive) return; p.alive = false; clearTimeout(p.killTimer); p.w.terminate(); this.procs.delete(p.pid);
    for (const [path, owner] of this.socks) if (owner === p.pid) this.socks.delete(path);
    for (const [cid, [a, b]] of this.conns) if (a === p.pid || b === p.pid) { this.conns.delete(cid); const other = this.procs.get(a === p.pid ? b : a); if (other) other.w.postMessage({ t: 'peerdead', cid }); }
    this.log(`exit ${p.pid}: ${sig || code}`);
    p.cb('exit', sig ? null : code, sig);
  }
  onMessage(p, m) {
    if (!p.alive) return;
    switch (m.t) {
      case 'out': if (this.traceStderr && m.fd === 2) this.log(`[${p.pid} stderr] ${m.s.replace(/\n$/, '')}`); p.cb('out', m.fd, m.s); break;
      case 'exit': this.gone(p, m.code, null); break;
      case 'spawn': {
        const relay = (ev, ...a) => { if (p.alive) p.w.postMessage({ t: 'child', id: m.id, ev, a }); };
        try { const c = this.spawn(m.cmd, m.args, m.opts || {}, relay); (p.children || (p.children = new Map())).set(m.id, c.pid); }
        catch (e) { queueMicrotask(() => relay('error', e.message, e.code || 'ENOENT')); }
        break;
      }
      case 'kill': { const pid = m.pid != null ? m.pid : p.children && p.children.get(m.id); if (pid != null) this.kill(pid, m.sig); break; }
      case 'listen': {
        const owner = this.socks.get(m.path);
        if (owner != null && owner !== p.pid && this.procs.has(owner)) p.w.postMessage({ t: 'listening', path: m.path, err: 'EADDRINUSE' });
        else { this.socks.set(m.path, p.pid); p.w.postMessage({ t: 'listening', path: m.path }); }
        break;
      }
      case 'unlisten': if (this.socks.get(m.path) === p.pid) this.socks.delete(m.path); break;
      case 'connect': {
        const owner = this.procs.get(this.socks.get(m.path));
        if (!owner) { p.w.postMessage({ t: 'connerr', id: m.id, path: m.path, code: 'ENOENT' }); break; }
        const ch = new MessageChannel(), cid = ++this.ncid; this.conns.set(cid, [p.pid, owner.pid]);
        owner.w.postMessage({ t: 'accept', path: m.path, cid, port: ch.port2 }, [ch.port2]);
        p.w.postMessage({ t: 'conn', id: m.id, cid, port: ch.port1 }, [ch.port1]);
        break;
      }
    }
  }
  // the function shims/child_process.js calls (globalThis.__SPAWN) where the host lives in the same context
  spawner() { return (cmd, args, opts, cb) => this.spawn(cmd, args, opts || {}, cb); }
}
module.exports = { NodeHost };
