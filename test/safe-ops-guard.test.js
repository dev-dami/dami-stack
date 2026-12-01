// The Bash safe-ops guard runs as a real hook: JSON on stdin, exit 2 to refuse.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const GUARD = path.join(__dirname, '..', 'bin', 'safe-ops-guard.js');
const run = (command, env = {}) => spawnSync(process.execPath, [GUARD], {
  input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: path.join(__dirname, '..') }),
  encoding: 'utf8',
  env: { ...process.env, DAMI_SAFE_OPS: '', ...env },
});

test('kills that match the agent\'s own shell are refused with the PID fix', () => {
  const r = run('pkill -f "node cloud.mjs"');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /recorded at launch/);
  assert.strictEqual(run('kill 1 $(pgrep -f x)').status, 2);
  assert.strictEqual(run('killall node').status, 2);
});

test('getting around the root check is refused', () => {
  assert.match(run('IS_SANDBOX=1 npm run dev').stderr, /non-root user|container/);
  assert.strictEqual(run('claude --dangerously-skip-permissions -p hi').status, 2);
});

test('a kill chained to another command is refused, a lone kill passes', () => {
  assert.strictEqual(run('kill 123; pytest').status, 2);
  assert.strictEqual(run('kill 123 && npm test').status, 2);
  assert.strictEqual(run('kill 123').status, 0);
  assert.strictEqual(run('kill 123 || true').status, 0);
});

test('writes to host-global paths are refused', () => {
  assert.match(run('rm -f /webci.log && rmdir /chk').stderr, /host-global/);
  assert.strictEqual(run('mkdir -p /etc/pelican').status, 2);
  assert.strictEqual(run('rmdir /sys/fs/cgroup/test-x').status, 2);
  assert.strictEqual(run('echo hi > /chk').status, 2);
  assert.strictEqual(run('cp a.txt /usr/local/bin/a').status, 2);
  assert.strictEqual(run('npm test 2>&1 | tee /webci.log').status, 2);
});

test('rm -r on an unquoted variable or a root glob is refused', () => {
  assert.match(run('rm -rf $BUILD/out').stderr, /unquoted/);
  assert.strictEqual(run('rm -rf /*').status, 2);
});

test('work in the tree, temp, home and plain commands pass', () => {
  for (const command of [
    'rm -rf ./build',
    'rm -rf "$TMPDIR/x"',
    'mkdir -p ~/.dami/bench/x',
    'gh pr comment 1 -b hi',
    'npm test 2>&1 | tail -n 60 > /dev/null',
    'node cloud.mjs & echo $! > "$TMPDIR/pids"',
    'git commit -m "never pkill -f or rm -rf /etc"',
    'rm -rf build/*',
  ]) assert.strictEqual(run(command).status, 0, command);
});

test('bad input and DAMI_SAFE_OPS=0 never block', () => {
  assert.strictEqual(spawnSync(process.execPath, [GUARD], { input: 'not json' }).status, 0);
  assert.strictEqual(run('mkdir -p /etc/pelican', { DAMI_SAFE_OPS: '0' }).status, 0);
  assert.strictEqual(spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: 'Read', tool_input: { command: 'pkill -f x' } }) }).status, 0);
});
