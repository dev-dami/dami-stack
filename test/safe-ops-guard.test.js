// The Bash safe-ops guard runs as a real hook: JSON on stdin, exit 2 to refuse.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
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

const each = (status, commands, env) => { for (const command of commands) assert.strictEqual(run(command, env).status, status, command); };

test('pgrep -f that only lists passes', () => each(0, [
  'pgrep -af "cycle.sh|Xvfb" | head', 'tail -n 5 log; pgrep -f "run_all.py" | head', 'pgrep -f x', 'pgrep -af x 2>/dev/null',
  'pgrep -af x | grep -v grep | wc -l', 'pgrep -f x | xargs -r ps -o pid,etime -p', "pgrep -af x | awk '{print $1}'",
  'ps -o pid,etime -p "$(pgrep -f x | head -1)"', 'P=$(pgrep -f x); echo "$P"', 'npm test; pgrep -af node',
  "timeout 10 sh -c 'pgrep -af x | head'", 'for p in $(pgrep -f x); do ps -p $p; done', 'pgrep -f x; kill -0 123',
  'ls skills; pgrep -af x',
]));

test('pgrep -f whose output reaches a kill, or might, is refused', () => each(2, [
  'kill $(pgrep -f x)', 'kill `pgrep -f x`', 'pgrep -f x | xargs kill', 'P=$(pgrep -f x); kill $P', 'pgrep -f x > pids; kill $(cat pids)',
  'pgrep -f x | xargs -r /bin/kill -9', 'pgrep -f x | while read p; do kill $p; done', 'for p in $(pgrep -f x); do kill -9 $p; done',
  'pgrep -f x | xargs -I{} sh -c "kill {}"', "sh -c 'kill $(pgrep -f x)'", "eval 'pgrep -f x' | xargs kill",
  "P=$(pgrep -f x); python3 -c 'import os; os.kill(int(\"1\"), 9)'", 'P=$(pgrep -f x); k"il"l $P', 'kill -0 $(pgrep -f x) && kill $(pgrep -f x)',
  // The consumer is unknown, so it might kill.
  'pgrep -f x | ./stop.sh', 'pgrep -f x | xargs ./stop.sh', 'P=$(pgrep -f x); ./stop.sh $P', './stop.sh $(pgrep -f x)',
  'pgrep -f x > pids; ./stop.sh', 'pgrep -f x | head -1 > pids; ./stop.sh', 'pgrep -f x | tee pids; ./stop.sh', 'pgrep -f x |& ./stop.sh',
  '{ pgrep -f x; } | ./stop.sh', '(pgrep -f x; echo) | ./stop.sh', 'if true; then pgrep -f x; fi > pids; ./stop.sh',
  "sh -c 'pgrep -f x' | ./stop.sh", "sh -c 'pgrep -f x > pids'; ./stop.sh", "eval 'pgrep -f x' | ./stop.sh",
  'P=$(pgrep -f x); echo $(./stop.sh $P)', './stop.sh < <(pgrep -f x)', 'pgrep -f x > >(./stop.sh)', 'f() { pgrep -f x; }; f | ./stop.sh',
  "bash <<'EOF' | ./stop.sh\npgrep -f x\nEOF", "pgrep -f x | awk '{system(\"./stop.sh \" $1)}'", 'exec > pids; pgrep -f x; ./stop.sh',
]));

test('pkill -f and killall stay refused', () => each(2, ['pkill -f x', 'pkill -9 -f "[x]yz"', 'killall node', 'pgrep -f x; pkill -f x', "sh -c 'killall node'"]));

test('a pgrep -f wait loop gets its own message, about the loop', () => {
  for (const command of [
    "timeout 230 sh -c 'while pgrep -f X; do sleep 5; done'", 'while pgrep -f "run_all.py" >/dev/null; do sleep 5; done', 'until ! pgrep -f x; do sleep 5; done',
    'while [ -n "$(pgrep -f x)" ]; do sleep 5; done', 'for i in $(seq 20); do pgrep -f x || break; sleep 5; done', 'while true; do pgrep -f x || break; sleep 5; done',
    'while true; do echo done; pgrep -f x || break; done',
    // Bracketed, yet something in the call still matches the pattern.
    'tail run_all.log; while pgrep -f "[r]un_all"; do sleep 5; done', 'while pgrep -f "[r]un|foo"; do sleep 5; done', 'while pgrep -f "[c]laude"; do sleep 5; done',
    'while pgrep -f "$P"; do sleep 5; done', 'while pgrep -f "[x]yz" || pgrep -f abc; do sleep 5; done',
  ]) {
    const r = run(command);
    assert.strictEqual(r.status, 2, command);
    assert.match(r.stderr, /never ends.*kill -0 <pid>.*\[x\]yz/s, command);
  }
  assert.doesNotMatch(run('while pgrep -f x; do kill 5; done').stderr, /never ends/);
});

test('a loop on a bracketed pattern that cannot match itself passes', () => {
  each(0, [
    "timeout 200 sh -c 'while pgrep -f \"[r]un_all.py\" >/dev/null; do sleep 5; done'", 'while pgrep -f [x]yz; do sleep 5; done',
    'while [ -n "$(pgrep -f \'[x]yz\')" ]; do sleep 5; done',
  ]);
  each(2, ['while pgrep -f "[x]yz"; do sleep 5; done; kill $(pgrep -f "[x]yz")', 'while pgrep -f "[x]yz" > pids; do ./stop.sh; done']);
});

test('kill -0 and kill -l are probes; a real kill beside them is judged as before', () => {
  each(0, ['kill -0 123 && npm test', 'kill -0 $PID 2>/dev/null; tail -n 5 log', 'kill -l | head', 'kill 1; kill -0 1', 'kill -0 1 && kill 1; echo ok']);
  each(2, ['kill -0 1 && kill 1; npm test', 'kill 1; kill -0 1 && npm test', 'kill -9 1; npm test', 'kill -s 0 1; npm test', 'kill -01 1; npm test']);
});

test('a probe holds only PID words; another option or a kill inside makes it a kill', () => {
  each(0, [
    'kill -0 $PID 2>/dev/null && echo up; tail log', 'kill -0 $(cat $S/x.pid) && echo alive; ls', 'kill -0 "$(cat "$S/x.pid")" && ls', 'kill -0 $! "${P}" 12; ls',
    '(kill -0 $PID) && ls', 'kill -l 9; ls', 'kill -l TERM; ls', 'pgrep -af x; kill -0 $P 2>/dev/null && echo up', "pgrep -af x; sh -c 'kill -0 1'",
  ]);
  each(2, [
    'kill -0 -n 9 $$; ls', 'kill -0 -s KILL 1; ls', 'kill -0 -9 1; ls', 'kill -0 -- -1; ls', 'kill -0 1 2>/dev/null -9 1; ls', 'kill -l -s KILL 1; ls', 'kill -l 9 1; ls',
    'kill -0 $(kill -9 1); ls', 'kill -0 $(cat $(kill -9 1)); ls', 'kill -0 `kill -9 1`; ls', 'kill -0 "1 -9"; ls', 'kill -0\\ 1; ls',
    'pgrep -f x; kill -0 -n 9 1', 'pgrep -f x; kill -0 1 >/dev/null -9 1', 'pgrep -f x; kill -0 1 &>/dev/null -9 1', 'pgrep -f x; kill -0 1"" -9 1',
  ]);
});

test('pgrep -f output, or a variable holding it, never goes to a real file', () => {
  each(0, ['pgrep -af "a|b" | head', 'pgrep -f x | wc -l', 'pgrep -f x >/dev/null 2>&1 && echo up', 'pgrep -f x >&2', 'P=$(pgrep -f x 2>/dev/null); echo "$P" >&2', 'npm test > log; pgrep -af x']);
  each(2, [
    'pgrep -f x > p.txt', 'pgrep -f x >> p.txt', 'pgrep -f x >& p.txt', 'pgrep -f x &> p.txt', 'pgrep -f x >| p.txt', 'pgrep -f x | head -1 > p.txt', '{ pgrep -f x; } > p.txt',
    'if true; then pgrep -f x; fi > p.txt', 'echo $(pgrep -f x) > p.txt', 'P=$(pgrep -f x); echo $P > p.txt', 'P=$(pgrep -f x); echo $(echo $P > p.txt)',
    'for p in $(pgrep -f x); do echo $p; done > p.txt', 'P=$(pgrep -f x); echo $P | tee p.txt',
  ]);
});

test('printf -v captures pgrep -f output like P=$(...); printing it stays allowed', () => {
  each(2, [
    'printf -v P \'%s\' "$(pgrep -f x)"; ./stop.sh $P', 'printf -vP %s "$(pgrep -f x)"; ./stop.sh $P', 'printf "-v" P %s "$(pgrep -f x)"; ./stop.sh $P', "printf $'-v' P %s $(pgrep -f x); ./stop.sh $P",
    'printf >/dev/null -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'printf 2> /dev/null -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'printf </dev/null -v P %s "$(pgrep -f x)"; ./stop.sh $P',
    '>/dev/null printf -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'command printf -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'O=-v; printf $O P %s "$(pgrep -f x)"; ./stop.sh $P',
    'builtin printf -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'env printf -v P %s "$(pgrep -f x)"; ./stop.sh $P', 'printf $F P %s "$(pgrep -f x)"; ./stop.sh $P', 'printf -vP %s "$(pgrep -f x)"; ./stop.sh $P',
    'printf -v P \'%s\' "$(pgrep -f x)"; printf \'%s\' "$P" > pids', 'printf >/dev/null -v P %s "$(pgrep -f x)"; echo $P > pids',
  ]);
  each(0, [
    'printf \'%s\\n\' "$(pgrep -f x)"', "printf $'%s\\n' \"$(pgrep -f x)\"; npm test", 'printf \'%s\\n\' "$(pgrep -f x)"; npm test', 'printf -- \'%s\\n\' "$(pgrep -f x)"; npm test', 'printf "$(pgrep -f x)"; npm test',
    'printf -v P %s "$(pgrep -f x)"; echo "$P"', 'printf -v P %s hi; ./go.sh $P',
    'printf \'%s\\n\' -v "$(pgrep -f node)"; npm test', 'printf \'%s\\n\' -vP "$(pgrep -f node)"; npm test', 'printf >/dev/null \'%s\\n\' -v "$(pgrep -f node)"; npm test',
    'printf -- -v "$(pgrep -f node)"; npm test', 'printf </dev/null \'%s\\n\' -v "$(pgrep -f node)"; npm test',
  ]);
});

test('awk beside pgrep -f takes only -F and -v and a program that is readable here', () => {
  each(0, [
    "pgrep -af x | awk '{print $1}'", "pgrep -af x | awk -F: '{print $1}'", "pgrep -af x | awk -F '|' '{print $1}'", "pgrep -af x | awk -v me=$$ '$1 != me {print $1}'",
    'pgrep -af x | awk "{print \\$1}"',
  ]);
  each(2, [
    'awk -f a.awk', 'awk -fa.awk', 'awk --file=a.awk', 'awk --file a.awk', 'awk -E a.awk', 'awk --exec a.awk', "awk '@include \"a\"'", "awk '@load \"a\"'", "awk -i a '{print}'", "awk -e '{print}'",
    'awk -F: "-f" a.awk', "awk '{sys''tem(\"id\")}'", "awk '{sys\\\ntem(\"id\")}'", 'awk "$P"', 'awk "$(cat a.awk)"', 'awk $P',
  ].map((awk) => `pgrep -f x | ${awk}`));
});

// The session's own temp folder, as session-context.js leaves it after exporting it (the sticky
// bit), under a fake temp root.
const exported = (dir) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o1700); };
const posix = { skip: !process.getuid };
const SID = '0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab';
function withSession(fn, prepare = exported) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dami-guard-')));
  const dir = path.join(root, `dami-${process.getuid()}`, SID);
  prepare(dir, root);
  const env = { ...process.env, DAMI_SAFE_OPS: '', TMP: root };
  delete env.TMPDIR;
  const go = (command, call = {}, extra = {}) => spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: 'Bash', session_id: SID, tool_input: { command }, cwd: path.join(__dirname, '..'), ...call }), encoding: 'utf8', env: { ...env, ...extra },
  });
  try { fn(go, dir); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('with TMPDIR unset, writes to $TMPDIR pass when the session folder is ours', posix, () => withSession((go) => {
  for (const command of [
    'mkdir -p $TMPDIR/x', 'mkdir -p "${TMPDIR}/x" && touch "$TMPDIR/x/y"', 'cp a.txt $TMPDIR/', 'cp -t "$TMPDIR" a.txt', 'mv ./a "$TMPDIR/a"',
    'npm test 2>&1 | tee $TMPDIR/log', 'npm test > "$TMPDIR/log" 2>&1', 'node a.mjs & echo $! > "$TMPDIR/pids"', "sh -c 'echo hi > $TMPDIR/x'",
    "cat > $TMPDIR/n.md <<'EOF'\nsudo env unset TMPDIR=\nEOF", 'cp .env.example $TMPDIR/x',
  ]) assert.strictEqual(go(command).status, 0, `${command}: ${go(command).stderr}`);
}));

test('a $TMPDIR write holds no other expansion and stays in the session folder', posix, () => withSession((go, dir) => {
  for (const command of [
    'mkdir -p $TMPDIR/shots', "cat > $TMPDIR/e.py <<'E'\nprint(1)\nE", 'cmd > $TMPDIR/d.log 2>&1 & echo $! > $TMPDIR/d.pid', '(echo hi > $TMPDIR/x)', 'echo hi > $TMPDIR/$$.log', 'mkdir -p $TMPDIR/{a,b.c}/d',
  ]) assert.strictEqual(go(command).status, 0, `${command}: ${go(command).stderr}`);
  for (const command of [
    'echo hi > $TMPDIR/$(echo ../../..)/x', 'echo hi > "$TMPDIR/$(echo ../../..)/x"', 'echo hi > $TMPDIR/`echo ../../..`/x', 'echo hi > $TMPDIR/${X:-../../..}/x', 'echo hi > ${TMPDIR}/${X}/x',
    'echo hi > $TMPDIR/$DAMI_UNSET/x', 'X=../../..; echo hi > $TMPDIR/$X/x', 'read -r a X; touch $TMPDIR/$X/x', "echo hi > $TMPDIR/$'\\x2e\\x2e'/x",
    'echo hi > $TMPDIR/../x', 'touch $TMPDIR/..', 'mkdir $TMPDIR-x', 'mkdir $TMPDIR/{../../..,a}/x', 'mkdir $TMPDIR/{.,}{.,}/x', 'touch $TMPDIR/*/x', 'cp a $TMPDIR/$(echo ..)/x',
    '(touch $TMPDIR/../y)', '(cp a $TMPDIR/..)', '((touch $TMPDIR/../y))', '( touch $TMPDIR/../y )',
  ]) assert.strictEqual(go(command).status, 2, command);
  assert.ok(go('echo hi > $TMPDIR/$(date).log').stderr.includes(dir), 'the refusal names the folder');
}));

test('a $TMPDIR write through a link, or beside ln, is refused', posix, () => withSession((go, dir) => {
  fs.symlinkSync('/', path.join(dir, 'root'));
  fs.symlinkSync('/dami-no-such-file', path.join(dir, 'dangling'));
  fs.mkdirSync(path.join(dir, 'real'));
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'near'));
  for (const command of ['echo hi > $TMPDIR/real/x', 'echo hi > $TMPDIR/near/a/b']) assert.strictEqual(go(command).status, 0, command);
  for (const command of [
    'echo hi > $TMPDIR/root/x', 'mkdir -p "$TMPDIR/root/a/b"', 'mkdir $TMPDIR/{real,root}/x', 'echo hi > $TMPDIR/dangling', '(echo hi > $TMPDIR/dangling)', 'echo hi > $TMPDIR/root/../x',
    'ln -s / $TMPDIR/l; echo hi > $TMPDIR/l/x', '/bin/ln -s / $TMPDIR/l && touch $TMPDIR/l/x', "sh -c 'l\"n\" -s / $TMPDIR/l'; touch $TMPDIR/l/x",
  ]) assert.strictEqual(go(command).status, 2, command);
}));

test('only an unquoted ) closes a subshell; a quoted one belongs to the file name', posix, () => withSession((go, dir) => {
  fs.symlinkSync('/dami-no-such-file', path.join(dir, 'note)'));
  fs.symlinkSync('/', path.join(dir, 'root)'));
  for (const command of [
    'echo hi > "$TMPDIR/note)"', "echo hi > $TMPDIR/'note)'", 'echo hi > $TMPDIR/note\\)', '(echo hi > "$TMPDIR/note)")', '(echo hi > $TMPDIR/note\\))', 'touch "$TMPDIR/root)"', 'echo hi > "$TMPDIR/note)"""',
  ]) assert.strictEqual(go(command).status, 2, command);
  for (const command of ['(echo hi > $TMPDIR/x)', '((echo hi > $TMPDIR/x))', '(echo hi > "$TMPDIR/x")', '(echo hi > "$TMPDIR/note")', 'echo hi > "$TMPDIR/plain)"']) {
    assert.strictEqual(go(command).status, 0, `${command}: ${go(command).stderr}`);
  }
}));

test('rm, rmdir and mv sources on $TMPDIR stay refused while TMPDIR is unset', posix, () => withSession((go, dir) => {
  for (const command of ['rm -rf $TMPDIR/x', 'rm -rf "$TMPDIR/x"', 'rm -f $TMPDIR/x', 'rm -rf $TMPDIR', 'rm -rf $TMPDIR/*', 'rmdir $TMPDIR/x', 'mkdir $TMPDIR/x; rm -rf $TMPDIR/x', 'mv $TMPDIR/x ./x', "sh -c 'rm -r $TMPDIR/x'"]) {
    assert.strictEqual(go(command).status, 2, command);
  }
  assert.ok(go('rm -rf "$TMPDIR/x"').stderr.includes(dir), 'the refusal names the folder to write out');
  assert.strictEqual(go(`rm -rf ${dir}/x`).status, 0);
  assert.strictEqual(go('rm -rf $TMPDIR/x', {}, { TMPDIR: dir }).status, 0);
}));

test('$TMPDIR stays refused when the call may change it or runs as someone else', posix, () => withSession((go) => {
  for (const command of [
    'TMPDIR= ; mkdir $TMPDIR/x', 'TMPDIR=""; mkdir $TMPDIR/x', 'export TMPDIR=; mkdir $TMPDIR/x', 'unset TMPDIR; mkdir $TMPDIR/x', 'unset -v "TMP"DIR; mkdir $TMPDIR/x',
    'unset ${!TMP*}; mkdir $TMPDIR/x', 'printf -v TMPDIR %s ""; mkdir $TMPDIR/x', 'declare -n r=TMPDIR; r=; mkdir $TMPDIR/x', '. ./e.sh; mkdir $TMPDIR/x', 'source e.sh && mkdir $TMPDIR/x',
    'eval "$X"; mkdir $TMPDIR/x', "env -i sh -c 'mkdir $TMPDIR/x'", '/usr/bin/env mkdir $TMPDIR/x', "exec -c sh -c 'mkdir $TMPDIR/x'",
    'sudo mkdir $TMPDIR/x', 's"u"do mkdir $TMPDIR/x', 'doas touch $TMPDIR/x', 'echo hi | sudo tee $TMPDIR/x', 'su -c id > $TMPDIR/x', 'ssh h ls > $TMPDIR/x',
    'mkdir $TMPDIR/../../../../../../etc/x',
  ]) assert.strictEqual(go(command).status, 2, command);
  for (const command of ['TMPDIR= ; mkdir $TMPDIR/x', 'unset TMPDIR; mkdir $TMPDIR/x']) assert.strictEqual(run(command).status, 2, `TMPDIR set: ${command}`);
  assert.strictEqual(go('export TMPDIR=$(mktemp -d); mkdir $TMPDIR/x').status, 0);
}));

test('$TMPDIR stays refused when the session folder is missing, never exported, a symlink, open or not ours', posix, () => {
  const refused = (prepare, name) => withSession((go) => assert.strictEqual(go('mkdir $TMPDIR/x').status, 2, name), prepare);
  const make = exported;
  refused(() => {}, 'missing');
  refused((dir) => { make(dir); fs.chmodSync(dir, 0o700); }, 'never exported');
  refused((dir, root) => { make(path.join(root, 'o')); make(path.dirname(dir)); fs.symlinkSync(path.join(root, 'o'), dir); }, 'symlink');
  refused((dir, root) => { make(path.join(root, 'o', SID)); fs.symlinkSync(path.join(root, 'o'), path.dirname(dir)); }, 'parent symlink');
  refused((dir) => { make(dir); fs.chmodSync(dir, 0o1740); }, 'group-readable');
  refused((dir) => { make(dir); fs.chmodSync(path.dirname(dir), 0o770); }, 'parent open');
  refused((dir) => { make(path.dirname(dir)); fs.writeFileSync(dir, ''); fs.chmodSync(dir, 0o1700); }, 'a file');
  if (process.getuid() === 0) refused((dir) => { make(dir); fs.chownSync(dir, 12345, 12345); }, 'not ours');
  withSession((go) => {
    for (const id of [undefined, '..', `../dami-${process.getuid()}/${SID}`]) assert.strictEqual(go('mkdir $TMPDIR/x', { session_id: id }).status, 2, String(id));
  });
});
