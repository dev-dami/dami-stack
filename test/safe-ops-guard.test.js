// The Bash safe-ops guard runs as a real hook: JSON on stdin, exit 2 to refuse.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const GUARD = path.join(__dirname, '..', 'bin', 'safe-ops-guard.js');
const run = (command, env = {}) => spawnSync(process.execPath, [GUARD], {
  input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: path.join(__dirname, '..') }),
  encoding: 'utf8',
  env: { ...process.env, DAMI_SAFE_OPS: '', TMPDIR: os.tmpdir(), ...env },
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

test('a kill followed by harmless commands passes', () => {
  for (const command of ['kill $PID; echo done', 'kill $!; echo ok', 'kill 1; sleep 1; kill -9 1', 'kill 1 && printf ok', 'kill 1; wait', 'kill 1; true']) {
    assert.strictEqual(run(command).status, 0, command);
  }
  assert.strictEqual(run('kill 1; echo ok; rm -rf ./build').status, 2);
});

test('a kill chained to another command is refused, a lone kill passes', () => {
  assert.strictEqual(run('kill 123; pytest').status, 2);
  assert.strictEqual(run('kill 123 && npm test').status, 2);
  assert.strictEqual(run('kill 123').status, 0);
  assert.strictEqual(run('kill 123 || true').status, 0);
});

test('a kill may end a chain: the recorded-PID pattern passes', () => {
  assert.strictEqual(run('sleep 5 && kill $!').status, 0);
  assert.strictEqual(run('node server.js & sleep 2; kill $PID').status, 0);
  assert.strictEqual(run('sleep 5 && kill $! && npm test').status, 2);
});

test('writes to host-global paths are refused', () => {
  assert.match(run('rm -f /webci.log && rmdir /chk').stderr, /host-global/);
  assert.strictEqual(run('mkdir -p /etc/pelican').status, 2);
  assert.strictEqual(run('rmdir /sys/fs/cgroup/test-x').status, 2);
  assert.strictEqual(run('echo hi > /chk').status, 2);
  assert.strictEqual(run('cp a.txt /usr/local/bin/a').status, 2);
  assert.strictEqual(run('npm test 2>&1 | tee /webci.log').status, 2);
});

test('rm -r on an unset variable at the path root or a root glob is refused', () => {
  const env = { BUILD: undefined };
  assert.match(run('rm -rf $BUILD/', env).stderr, /unquoted/);
  for (const command of ['rm -rf $BUILD', 'rm -rf ${BUILD}/', 'rm -rf $BUILD/*', 'rm -rf /*', 'rm -rf *', 'rm -rf ~/*', 'rm -rf $HOME/*', `rm -rf ${require('node:os').homedir()}/*`, 'rm -rf /etc/*.conf', 'rm -rf $HOME', 'rm -rf ~']) {
    assert.strictEqual(run(command, env).status, 2, command);
  }
});

test('rm -r on resolvable variables and globs inside home, temp or the tree passes', () => {
  const home = require('node:os').homedir();
  for (const command of [
    'rm -rf $TMPDIR/x', 'rm -rf $HOME/x', 'rm -rf $PWD/build', 'rm -rf ~/x', 'rm -rf $(mktemp -d)',
    'rm -rf `mktemp -d`', 'dir=$(mktemp -d); rm -rf $dir', 'for dir in a b; do rm -rf $dir; done',
    `rm -rf ${home}/a/*`, `rm -rf ${home}/*/node_modules`, 'rm -rf *.o', 'rm -rf /tmp/x*',
  ]) assert.strictEqual(run(command, { BUILD: undefined }).status, 0, command);
});

test('an unset variable expands to nothing, as in the shell', () => {
  const env = { BUILD: undefined, DAMI_UNSET: undefined };
  assert.strictEqual(run('rm -rf $BUILD/out', env).status, 2);
  assert.strictEqual(run('mkdir -p "${DAMI_UNSET}/etc/x"', env).status, 2);
  assert.strictEqual(run('rm -rf "$TMPDIR"/$BUILD', env).status, 2);
  const unsetTmp = run('mkdir -p "$TMPDIR/etc/x"', { TMPDIR: undefined });
  assert.strictEqual(unsetTmp.status, 2);
  assert.match(unsetTmp.stderr, /TMPDIR is unset here/);
  assert.strictEqual(run('mkdir -p "$TMPDIR/etc/x"').status, 0);
  assert.strictEqual(run('d=$(mktemp -d); mkdir -p $d/x', env).status, 0);
});

test('each expansion keeps its own quoting: an unquoted one still splits', () => {
  const env = { BUILD: 'x /etc/example' };
  assert.strictEqual(run('rm -rf "$TMPDIR"/$BUILD', env).status, 2);
  assert.strictEqual(run('rm -rf "$TMPDIR/$BUILD"', env).status, 0);
  assert.strictEqual(run('rm --recursive $BUILD', { BUILD: '/tmp/a /etc/example' }).status, 2);
  assert.strictEqual(run('rm --recursive $BUILD', { BUILD: undefined }).status, 2);
});

test('wrappers, absolute paths and shell -c are seen through', () => {
  for (const command of [
    'env -i mkdir -p /etc/x', 'env -u FOO PATH=/bin mkdir -p /etc/x', 'sudo -u root mkdir -p /etc/x',
    'nice -n 5 touch /etc/x', 'timeout -k 5 10 rm -f /etc/x', '/bin/mkdir -p /etc/x', '/usr/bin/env mkdir /etc/x',
    "sh -c 'mkdir -p /etc/x'", 'bash -lc "rm -f /etc/x"', "eval 'mkdir -p /etc/x'", 'echo $(mkdir -p /etc/x)',
    'echo "$(touch /etc/x)"', "sh -c 'pkill -f node'",
  ]) assert.strictEqual(run(command).status, 2, command);
  assert.strictEqual(run('env -i FOO=1 node -e 1').status, 0);
  assert.strictEqual(run("bash -c 'mkdir -p ./build && echo ok'").status, 0);
});

test('a single & splits commands', () => {
  assert.strictEqual(run('kill 123 & mkdir -p /etc/x').status, 2);
  assert.strictEqual(run('sleep 1 & mkdir -p /etc/x').status, 2);
  assert.strictEqual(run('npm test 2>&1 | tail -n 5').status, 0);
  assert.strictEqual(run('npm test &> out.log').status, 0);
});

test('mv removes its sources; cp and mv destinations come from -t too', () => {
  assert.strictEqual(run('mv /etc/app.conf ./app.conf').status, 2);
  assert.strictEqual(run('cp /etc/hosts ./hosts').status, 0);
  assert.strictEqual(run('cp -t /etc ./sample').status, 2);
  assert.strictEqual(run('cp --target-directory=/etc ./sample').status, 2);
  assert.strictEqual(run('mv -t /etc ./sample').status, 2);
  assert.strictEqual(run('cp -t ./out /etc/hosts').status, 0);
  assert.strictEqual(run('mv ./a ./b').status, 0);
});

test('unquoted heredoc substitutions and heredocs piped to a shell are judged', () => {
  assert.strictEqual(run('cat <<EOF\n$(pkill -f node)\nEOF').status, 2);
  assert.strictEqual(run("cat <<'EOF' | bash\npkill -f node\nEOF").status, 2);
  assert.strictEqual(run("echo '<<EOF'\nmkdir -p /etc/x").status, 2);
  assert.strictEqual(run("cat > notes.md <<'EOF'\npkill -f node; mkdir -p /etc/x\nEOF").status, 0);
  assert.strictEqual(run("git commit -m \"$(cat <<'EOF'\nnever pkill -f; rm -rf /etc\nEOF\n)\"").status, 0);
});

test('/var/tmp is a temp location', () => {
  assert.strictEqual(run('echo hi | tee /var/tmp/x').status, 0);
  assert.strictEqual(run('mkdir -p /var/lib/x').status, 2);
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
    'rm -rf ./build/*',
    'rm -rf $TMPDIR/x',
    'mkdir -p ~/x',
    'sleep 1 && kill $!',
    'git commit -m "pkill -f x"',
    `echo hi > ${os.homedir()}/foo`,
    'git commit -m "kill 1; mkdir -p /etc/x"',
  ]) assert.strictEqual(run(command).status, 0, command);
});

test('bad input and DAMI_SAFE_OPS=0 never block', () => {
  assert.strictEqual(spawnSync(process.execPath, [GUARD], { input: 'not json' }).status, 0);
  assert.strictEqual(run('mkdir -p /etc/pelican', { DAMI_SAFE_OPS: '0' }).status, 0);
  assert.strictEqual(spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: 'Read', tool_input: { command: 'pkill -f x' } }) }).status, 0);
});
