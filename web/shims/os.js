const cores = () => (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
module.exports = {
  tmpdir: () => '/tmp', homedir: () => '/home', platform: () => 'browser', EOL: '\n', hostname: () => 'browser',
  cpus: () => Array.from({ length: cores() }, () => ({ model: 'browser', speed: 0 })), availableParallelism: cores,
  totalmem: () => 8e9, freemem: () => 4e9, setPriority: () => {}, getPriority: () => 0, loadavg: () => [0, 0, 0]
};
