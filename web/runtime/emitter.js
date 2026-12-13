// A small EventEmitter (the parts of node:events the runtime's own objects need).
class Emitter {
  constructor() { this._l = {}; }
  on(e, f) { (this._l[e] = this._l[e] || []).push(f); return this; }
  addListener(e, f) { return this.on(e, f); }
  prependListener(e, f) { (this._l[e] = this._l[e] || []).unshift(f); return this; }
  once(e, f) { const g = (...a) => { this.off(e, g); f(...a); }; g.f = f; return this.on(e, g); }
  off(e, f) { this._l[e] = (this._l[e] || []).filter(x => x !== f && x.f !== f); return this; }
  removeListener(e, f) { return this.off(e, f); }
  removeAllListeners(e) { if (e === undefined) this._l = {}; else delete this._l[e]; return this; }
  listeners(e) { return (this._l[e] || []).slice(); }
  listenerCount(e) { return (this._l[e] || []).length; }
  setMaxListeners() { return this; }
  emit(e, ...a) { const l = (this._l[e] || []).slice(); if (!l.length && e === 'error') throw a[0]; for (const f of l) f.apply(this, a); return l.length > 0; }
}
module.exports = { Emitter };
