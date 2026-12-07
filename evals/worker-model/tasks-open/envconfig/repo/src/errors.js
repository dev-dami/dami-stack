// All configuration problems surface as ConfigError so the CLI can print one
// clean line and exit 78 (EX_CONFIG) instead of a stack trace.
class ConfigError extends Error {
  constructor(code, { key, source, message }) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;      // E_CONFIG_TYPE | E_CONFIG_RANGE | E_CONFIG_UNKNOWN | E_CONFIG_PARSE
    this.key = key;        // config key, when known
    this.source = source;  // where the bad value came from (see SOURCE in config.js)
  }
}

module.exports = { ConfigError };
