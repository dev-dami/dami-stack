// damistack link after a plugin update: links and hub entries of the old version move to this one.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const STACK = path.resolve(__dirname, '..');
const HUB = path.join(STACK, 'bin', 'dami-mcp.js');

test('link moves old links and entries to this version, and leaves what is not ours', { skip: process.platform === 'win32' }, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-link-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const cache = path.join(home, 'cache', 'dami-stack', 'dami');
  put(path.join(cache, '1.0.0', '.claude-plugin', 'plugin.json'), '{"name":"dami"}');
  const old = path.join(cache, '1.0.0', 'skills', 'ground', 'house-rules');
  fs.mkdirSync(old, { recursive: true });
  const gone = path.join(cache, '0.9.0', 'skills', 'craft', 'design-lead');
  const theirs = path.join(home, 'mine', 'skills', 'x', 'work-chart');
  fs.mkdirSync(theirs, { recursive: true });
  const links = path.join(home, '.agents', 'skills');
  fs.mkdirSync(links, { recursive: true });
  fs.symlinkSync(old, path.join(links, 'house-rules'));
  fs.symlinkSync(gone, path.join(links, 'design-lead'));
  fs.symlinkSync(theirs, path.join(links, 'work-chart'));

  const stale = path.join(cache, '1.0.0', 'bin', 'dami-mcp.js');
  const other = '/work/custom/bin/dami-mcp.js'; // someone's own server that happens to share the file name
  const codex = put(path.join(home, '.codex', 'config.toml'), `model = "x"\n[mcp_servers.dami]\ncommand = "node"\nargs = ["${stale}"] # was ${other}\nenv = { A = "1" }\n[mcp_servers.custom]\nargs = ["${other}"]\n`);
  const open = put(path.join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ theme: 'x', mcp: { dami: { command: ['node', stale] }, custom: { command: ['node', other] } } }));
  const agy = put(path.join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { dami: { args: [stale] }, other: { args: [other] } } }));
  const bin = path.join(home, 'bin');
  for (const name of ['codex', 'agy']) fs.chmodSync(put(path.join(bin, name), '#!/bin/sh\nexit 0\n'), 0o755);

  const env = { HOME: home, PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), DAMI_CLI_AGY: path.join(bin, 'agy') };
  const link = () => spawnSync(process.execPath, [path.join(STACK, 'bin', 'damistack.js'), 'link'], { env, encoding: 'utf8' });
  const r = link();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.realpathSync(path.join(links, 'house-rules')), fs.realpathSync(path.join(STACK, 'skills', 'ground', 'house-rules')));
  assert.strictEqual(fs.realpathSync(path.join(links, 'design-lead')), fs.realpathSync(path.join(STACK, 'skills', 'craft', 'design-lead')));
  assert.strictEqual(fs.realpathSync(path.join(links, 'work-chart')), fs.realpathSync(theirs));
  for (const file of [codex, open, agy]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.includes(JSON.stringify(HUB)), file);
    assert.ok(!text.includes('1.0.0'), file);
    assert.ok(text.includes(JSON.stringify(other)), file);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  }
  assert.match(fs.readFileSync(codex, 'utf8'), /model = "x"[\s\S]*env = \{ A = "1" \}/);
  assert.ok(fs.readFileSync(codex, 'utf8').includes(`# was ${other}`));
  // A Windows path, as TOML writes it.
  fs.writeFileSync(codex, fs.readFileSync(codex, 'utf8').replace(JSON.stringify(HUB), JSON.stringify('C:\\cache\\dami\\1.0.0\\bin\\dami-mcp.js')));
  assert.match(link().stdout, /Codex.*re-registered/);
  assert.ok(fs.readFileSync(codex, 'utf8').includes(JSON.stringify(HUB)));
  assert.match(link().stdout, /Codex.*already registered/);
});
