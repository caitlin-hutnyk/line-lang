// vm.runInContext for the data files evaluated as scripts (the calc's trainer sets, data/rbdex/*.js): every free name the script reads
// or assigns resolves to the context object (a Proxy that claims every name), falling back to the real globals for reads
module.exports = {
  createContext: ctx => ctx,
  runInContext(src, ctx) {
    const scope = new Proxy(ctx, {
      has: (t, k) => k !== Symbol.unscopables,
      get: (t, k) => (k in t ? t[k] : globalThis[k]),
      set: (t, k, v) => { t[k] = v; return true; }
    });
    return new Function('__scope', 'with (__scope) {\n' + src + '\n}')(scope);
  },
  runInThisContext: src => (0, eval)(src)
};
