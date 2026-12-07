const fs = require('fs');
const path = require('path');
const { ConfigError } = require('./errors');

// The config file is APP_CONFIG if set, else ./app.config.json in cwd. A missing
// default file is fine; a missing APP_CONFIG file is an error.
function readConfigFile({ env, cwd }) {
  const explicit = env.APP_CONFIG;
  const file = explicit ? path.resolve(cwd, explicit) : path.join(cwd, 'app.config.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT' && !explicit) return { file: null, values: {} };
    throw new ConfigError('E_CONFIG_PARSE', { source: 'file', message: `cannot read ${file}: ${e.code}` });
  }
  let values;
  try {
    values = JSON.parse(text);
  } catch (e) {
    throw new ConfigError('E_CONFIG_PARSE', { source: 'file', message: `${file}: ${e.message}` });
  }
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw new ConfigError('E_CONFIG_PARSE', { source: 'file', message: `${file}: top level must be an object` });
  return { file, values };
}

module.exports = { readConfigFile };
