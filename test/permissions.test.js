// damistack permissions merges the allowlist into settings.json, keeping everything else.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const CLI = path.join(__dirname, '..', 'bin', 'damistack.js');
const WANTED = require('../docs/permissions.json').allow;

test('the allowlist grants web, gh read and curl so unattended runs can fetch', () => {
  for (const rule of ['WebFetch', 'WebSearch', 'Bash(gh issue view:*)', 'Bash(gh pr view:*)', 'Bash(gh api:*)', 'Bash(curl:*)']) assert.ok(WANTED.includes(rule), rule);
});

test('--apply merges the allowlist without duplicates, keeps other keys, and a rerun changes nothing', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-perms-'));
  try {
    const file = path.join(home, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ model: 'opus', permissions: { defaultMode: 'auto', allow: ['Bash(git:*)', 'Read'] } }));
    const cli = (...args) => spawnSync(process.execPath, [CLI, 'permissions', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' } });

    const dry = cli();
    assert.strictEqual(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /\+ Bash\(gh pr comment:\*\)/);
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).permissions.allow.length, 2);

    assert.strictEqual(cli('--apply').status, 0);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(after.model, 'opus');
    assert.strictEqual(after.permissions.defaultMode, 'auto');
    assert.ok(after.permissions.allow.includes('Read'));
    for (const rule of WANTED) assert.ok(after.permissions.allow.includes(rule), rule);
    assert.strictEqual(new Set(after.permissions.allow).size, after.permissions.allow.length);

    const before = fs.readFileSync(file, 'utf8');
    assert.match(cli('--apply').stdout, /nothing to add/);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
