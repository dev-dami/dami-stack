// A GIT_DIR inherited by the hub must not point its own git calls at another repo.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { withoutRepoEnv } = require('../mcp/repo-env');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-repoenv-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function makeRepo(name, text) {
  const repo = path.join(tmp, name);
  fs.mkdirSync(repo);
  const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: withoutRepoEnv() });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, 'f.txt'), text);
  git('add', '-A');
  git('commit', '-q', '-m', text);
  return { repo, git, head: git('rev-parse', 'HEAD').stdout.trim(), root: git('rev-list', '--max-parents=0', 'HEAD').stdout.trim() };
}

function withEnv(vars, fn) {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('teamId follows the folder it is given, not an inherited GIT_DIR', () => {
  const a = makeRepo('a', 'alpha');
  const b = makeRepo('b', 'beta');
  assert.notStrictEqual(a.root, b.root);
  const { teamId } = require('../mcp/store');
  assert.strictEqual(withEnv({ GIT_DIR: path.join(b.repo, '.git') }, () => teamId(a.repo)), a.root.slice(0, 7));
});

test('pushing a folder to a host sends that folder, not the repo GIT_DIR names', { skip: process.platform === 'win32' && 'needs bash' }, () => {
  const a = makeRepo('pa', 'alpha');
  const b = makeRepo('pb', 'beta');
  const remoteHome = path.join(tmp, 'remote-home');
  fs.mkdirSync(remoteHome);
  const fakeSsh = path.join(tmp, 'fake-ssh.js');
  fs.writeFileSync(fakeSsh, `
const { spawnSync } = require('child_process');
const { withoutRepoEnv } = require(${JSON.stringify(path.join(__dirname, '..', 'mcp', 'repo-env'))});
const args = process.argv.slice(2);
let i = 0;
while (args[i] && args[i].startsWith('-')) i += args[i] === '-T' ? 1 : 2;
const r = spawnSync('/bin/bash', ['-c', args.slice(i + 1).join(' ')], {
  stdio: 'inherit', cwd: ${JSON.stringify(remoteHome)}, env: { ...withoutRepoEnv(), HOME: ${JSON.stringify(remoteHome)} },
});
process.exit(r.status === null ? 1 : r.status);`);
  const hosts = require('../mcp/hosts');
  const sent = withEnv({ DAMI_SSH: fakeSsh, GIT_DIR: path.join(b.repo, '.git') }, () => hosts.pushUp({ name: 'box', ssh: 'box', root: 'dami' }, a.repo, 'pa-repo', 'run-1'));
  assert.strictEqual(sent, a.head);
  const remote = spawnSync('git', ['-C', path.join(remoteHome, 'dami', 'pa-repo'), 'rev-parse', 'refs/heads/run-1'], { encoding: 'utf8', env: withoutRepoEnv() });
  assert.strictEqual(remote.stdout.trim(), a.head);
});
