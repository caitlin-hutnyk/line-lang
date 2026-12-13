// node:net for Unix sockets between checker processes (prove_client.js and its warm server): the host (runtime/host.js) keeps the
// path -> listening process table and joins a connect to an accept with a MessageChannel; the bytes go over the MessagePort.
const { Emitter } = require('../runtime/emitter');
const loopHandle = () => (globalThis.__LOOP ? globalThis.__LOOP.handle() : { ref() {}, unref() {}, close() {}, hasRef: () => false });
const sys = (m, t) => { if (!globalThis.__SYS) throw Object.assign(new Error('sockets are not available here'), { code: 'ENOSYS' }); globalThis.__SYS(m, t); };
const R = globalThis.__NET || (globalThis.__NET = { servers: new Map(), pending: new Map(), sockets: new Map(), n: 0 });
class Socket extends Emitter {
  constructor(opts) { super(); this.allowHalfOpen = !!(opts && opts.allowHalfOpen); this.h = loopHandle(); this.readable = this.writable = false; this.destroyed = false; this.ended = this.rended = false; this.encoding = null; }
  _attach(port, cid) {
    this.port = port; this.cid = cid; R.sockets.set(cid, this); this.readable = this.writable = true;
    port.onmessage = e => { const m = e.data || {}; if (m.d != null) this.emit('data', m.d); if (m.end) this._rend(); };
    port.start && port.start();
  }
  _rend() { if (this.rended) return; this.rended = true; this.readable = false; this.emit('end'); if (!this.allowHalfOpen && !this.ended) this.end(); else if (this.ended) this._close(); }   // Node's default: the far side's end ends this side too
  _close(err) { if (this.destroyed) return; this.destroyed = true; this.readable = this.writable = false; R.sockets.delete(this.cid); try { this.port && this.port.close(); } catch (e) {} this.h.close(); if (err) this.emit('error', err); this.emit('close', !!err); }
  write(d, enc, cb) { if (typeof enc === 'function') { cb = enc; } if (!this.writable) return false; this.port.postMessage({ d: typeof d === 'string' ? d : String(d) }); if (cb) queueMicrotask(cb); return true; }
  end(d, enc, cb) { if (typeof d === 'function') { cb = d; d = null; } if (d != null) this.write(d); if (this.ended) return this; this.ended = true; this.writable = false; if (this.port) this.port.postMessage({ end: 1 }); if (cb) queueMicrotask(cb); if (this.rended) queueMicrotask(() => this._close()); return this; }
  destroy(err) { if (this.port && !this.ended) { try { this.port.postMessage({ end: 1 }); } catch (e) {} } this.ended = true; queueMicrotask(() => this._close(err)); return this; }
  setEncoding(e) { this.encoding = e; return this; } setNoDelay() { return this; } setKeepAlive() { return this; } setTimeout() { return this; }
  ref() { this.h.ref(); return this; } unref() { this.h.unref(); return this; }
  pause() { return this; } resume() { return this; } address() { return {}; }
}
class Server extends Emitter {
  constructor(onConn) { super(); if (onConn) this.on('connection', onConn); this.h = null; this.path = null; this.listening = false; }
  listen(...a) {
    const cb = typeof a[a.length - 1] === 'function' ? a.pop() : null; const p = typeof a[0] === 'object' && a[0] ? a[0].path : a[0];
    if (typeof p !== 'string') throw new Error('this runtime only listens on socket paths');
    this.path = p; this.h = loopHandle(); R.servers.set(p, this); if (cb) this.once('listening', cb); sys({ t: 'listen', path: p }); return this;
  }
  _listened(err) { if (err) { R.servers.delete(this.path); this.h.close(); this.emit('error', Object.assign(new Error(`listen ${err} ${this.path}`), { code: err })); } else { this.listening = true; this.emit('listening'); } }
  _accept(port, cid) { const s = new Socket(); s._attach(port, cid); this.emit('connection', s); }
  close(cb) { if (this.path) { sys({ t: 'unlisten', path: this.path }); R.servers.delete(this.path); } this.listening = false; if (this.h) this.h.close(); queueMicrotask(() => { this.emit('close'); if (cb) cb(); }); return this; }
  address() { return this.path; } ref() { if (this.h) this.h.ref(); return this; } unref() { if (this.h) this.h.unref(); return this; }
}
const connect = (...a) => {
  const cb = typeof a[a.length - 1] === 'function' ? a.pop() : null; const p = typeof a[0] === 'object' && a[0] ? a[0].path : a[0];
  const s = new Socket(), id = ++R.n; R.pending.set(id, s); if (cb) s.once('connect', cb);
  try { sys({ t: 'connect', id, path: p }); } catch (e) { R.pending.delete(id); queueMicrotask(() => s._close(e)); }
  return s;
};
// messages from the host (runtime/proc.js passes them here)
const onHost = m => {
  if (m.t === 'listening') { const sv = R.servers.get(m.path); if (sv) sv._listened(m.err); }
  else if (m.t === 'accept') { const sv = R.servers.get(m.path); if (sv) sv._accept(m.port, m.cid); else m.port.close(); }
  else if (m.t === 'conn') { const s = R.pending.get(m.id); R.pending.delete(m.id); if (s) { s._attach(m.port, m.cid); s.emit('connect'); s.emit('ready'); } }
  else if (m.t === 'connerr') { const s = R.pending.get(m.id); R.pending.delete(m.id); if (s) s._close(Object.assign(new Error(`connect ${m.code} ${m.path}`), { code: m.code })); }
  else if (m.t === 'peerdead') { const s = R.sockets.get(m.cid); if (s) { s._rend(); s._close(); } }
};
module.exports = { createServer: (o, f) => new Server(typeof o === 'function' ? o : f), connect, createConnection: connect, Socket, Server, isIP: () => 0, _onHost: onHost };
