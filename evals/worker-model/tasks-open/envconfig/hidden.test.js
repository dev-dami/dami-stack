const { test } = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { loadConfig } = require('./src/config');
const { ConfigError } = require('./src/errors');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfgh-'));
const withFile = obj => { const d = tmp(); fs.writeFileSync(path.join(d, 'app.config.json'), JSON.stringify(obj)); return d; };
const load = (env, argv = [], cwd = tmp()) => loadConfig({ argv, env, cwd });
const isErr = (code, source, key) => e => e instanceof ConfigError && e.code === code && /^env/.test(e.source) && (key === undefined || e.key === key);

test('APP_PORT sets port as a number', () => { const c = load({ APP_PORT: '8080' }); assert.strictEqual(c.port, 8080); assert.match(c.sources.port, /^env/); });
test('multi-word keys', () => {
  const c = load({ APP_MAX_RETRIES: '5', APP_LOG_LEVEL: 'debug', APP_ALLOWED_ORIGINS: 'a.com, b.com' });
  assert.strictEqual(c.maxRetries, 5); assert.equal(c.logLevel, 'debug'); assert.deepEqual(c.allowedOrigins, ['a.com', 'b.com']);
});
test('precedence: defaults < file < env < flags', () => {
  const d = withFile({ port: 5000, host: '0.0.0.0' });
  const c1 = load({ APP_PORT: '6000' }, [], d); assert.equal(c1.port, 6000); assert.equal(c1.host, '0.0.0.0'); assert.equal(c1.sources.host, 'file');
  const c2 = load({ APP_PORT: '6000' }, ['--port', '7000'], d); assert.equal(c2.port, 7000); assert.equal(c2.sources.port, 'flag');
  const c3 = load({ APP_DEBUG: 'true' }, ['--no-debug'], d); assert.strictEqual(c3.debug, false);
});
test('booleans parse like flags do', () => {
  assert.strictEqual(load({ APP_DEBUG: 'false' }).debug, false);
  assert.strictEqual(load({ APP_DEBUG: '0' }).debug, false);
  assert.strictEqual(load({ APP_DEBUG: 'yes' }).debug, true);
});
test('bad env values raise ConfigError with source env', () => {
  assert.throws(() => load({ APP_PORT: 'abc' }), isErr('E_CONFIG_TYPE', 'env', 'port'));
  assert.throws(() => load({ APP_PORT: '70000' }), isErr('E_CONFIG_RANGE', 'env', 'port'));
  assert.throws(() => load({ APP_LOG_LEVEL: 'verbose' }), isErr('E_CONFIG_RANGE', 'env', 'logLevel'));
  assert.throws(() => load({ APP_DEBUG: 'maybe' }), isErr('E_CONFIG_TYPE', 'env', 'debug'));
});
test('relative paths resolve against cwd', () => { const d = tmp(); assert.equal(load({ APP_DATA_DIR: 'store' }, [], d).dataDir, path.resolve(d, 'store')); });
test('APP_CONFIG still selects the file and is not treated as a setting', () => {
  const d = tmp(); fs.writeFileSync(path.join(d, 'x.json'), JSON.stringify({ port: 4444 }));
  const c = load({ APP_CONFIG: 'x.json', HOME: '/root', PATH: '/bin' }, [], d); assert.equal(c.port, 4444); assert.equal(c.sources.port, 'file');
});
test('uses the env it is given, not process.env', () => {
  process.env.APP_PORT = '1234';
  try { assert.equal(load({}).port, 3000); } finally { delete process.env.APP_PORT; }
});
test('config stays frozen with enumerable settings only', () => {
  const c = load({ APP_HOST: 'example.org' }); assert.ok(Object.isFrozen(c)); assert.equal(c.host, 'example.org');
  assert.deepEqual(Object.keys(c).sort(), ['allowedOrigins', 'dataDir', 'debug', 'host', 'logLevel', 'maxRetries', 'port']);
});
