const { ConfigError } = require('./errors');
const { SCHEMA, camel } = require('./schema');

// --port 8080, --port=8080, --debug, --no-debug. Returns { key: rawString|boolean }.
function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new ConfigError('E_CONFIG_UNKNOWN', { source: 'flag', message: `unexpected argument ${a}` });
    let name = a.slice(2), value;
    const eq = name.indexOf('=');
    if (eq >= 0) { value = name.slice(eq + 1); name = name.slice(0, eq); }
    let key = camel(name);
    if (!SCHEMA[key] && name.startsWith('no-') && SCHEMA[camel(name.slice(3))]?.type === 'bool' && value === undefined) {
      out[camel(name.slice(3))] = false;
      continue;
    }
    const spec = SCHEMA[key];
    if (!spec) throw new ConfigError('E_CONFIG_UNKNOWN', { key, source: 'flag', message: `unknown flag --${name}` });
    if (value === undefined) {
      if (spec.type === 'bool') { out[key] = true; continue; }
      value = argv[++i];
      if (value === undefined) throw new ConfigError('E_CONFIG_TYPE', { key, source: 'flag', message: `--${name} needs a value` });
    }
    out[key] = value;
  }
  return out;
}

module.exports = { parseFlags };
