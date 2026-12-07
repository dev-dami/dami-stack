const path = require('path');
const { SCHEMA } = require('./schema');
const { coerce } = require('./coerce');
const { readConfigFile } = require('./file');
const { parseFlags } = require('./flags');
const { ConfigError } = require('./errors');

const SOURCE = { DEFAULT: 'default', FILE: 'file', FLAG: 'flag' };

// Builds the effective config. Later layers win: defaults < config file < flags.
// Returns a frozen object of settings plus a non-enumerable `sources` map saying
// which layer each setting came from.
function loadConfig({ argv = process.argv.slice(2), env = process.env, cwd = process.cwd() } = {}) {
  const values = {};
  const sources = {};

  for (const [key, spec] of Object.entries(SCHEMA)) {
    values[key] = coerce(key, spec, spec.default, { source: SOURCE.DEFAULT, base: cwd });
    sources[key] = SOURCE.DEFAULT;
  }

  const { file, values: fromFile } = readConfigFile({ env, cwd });
  for (const [key, raw] of Object.entries(fromFile)) {
    const spec = SCHEMA[key];
    if (!spec) throw new ConfigError('E_CONFIG_UNKNOWN', { key, source: SOURCE.FILE, message: `unknown key "${key}" in ${file}` });
    values[key] = coerce(key, spec, raw, { source: SOURCE.FILE, base: path.dirname(file) });
    sources[key] = SOURCE.FILE;
  }

  for (const [key, raw] of Object.entries(parseFlags(argv))) {
    values[key] = coerce(key, SCHEMA[key], raw, { source: SOURCE.FLAG, base: cwd });
    sources[key] = SOURCE.FLAG;
  }

  Object.defineProperty(values, 'sources', { value: Object.freeze(sources), enumerable: false });
  return Object.freeze(values);
}

module.exports = { loadConfig, SOURCE };
