// heap sizes for the checker's memory guard: the browser gives only rough figures (performance.memory, Chrome only)
const heap = () => { const m = typeof performance !== 'undefined' && performance.memory; return m ? m.usedJSHeapSize : 0; };
module.exports = {
  getHeapStatistics: () => ({ used_heap_size: heap(), total_heap_size: heap(), heap_size_limit: 4e9, external_memory: 0 }),
  serialize: () => { throw new Error('v8.serialize is not available in the browser'); },
  deserialize: () => { throw new Error('v8.deserialize is not available in the browser'); },
  setFlagsFromString: () => {}
};
