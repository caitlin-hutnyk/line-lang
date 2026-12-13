// child_process, net: only the warm server and the machine-wide lock use them; neither runs in the browser
const no = name => () => { throw new Error(name + ' is not available in the browser'); };
module.exports = new Proxy({}, { get: (_, k) => (k === '__esModule' ? false : no(String(k))) });
