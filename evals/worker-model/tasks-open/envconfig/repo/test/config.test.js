const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { loadConfig } = require('../src/config');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));

test('defaults', () => {
  const c = loadConfig({ argv: [], env: {}, cwd: tmp() });
  assert.equal(c.port, 3000);
  assert.equal(c.sources.port, 'default');
});

test('file then flags', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'app.config.json'), JSON.stringify({ port: 5000, logLevel: 'warn' }));
  const c = loadConfig({ argv: ['--port', '7000', '--debug'], env: {}, cwd: d });
  assert.equal(c.port, 7000);
  assert.equal(c.logLevel, 'warn');
  assert.equal(c.debug, true);
  assert.equal(c.sources.logLevel, 'file');
});

test('bad flag value', () => {
  assert.throws(() => loadConfig({ argv: ['--port', 'x'], env: {}, cwd: tmp() }), { code: 'E_CONFIG_TYPE' });
});
