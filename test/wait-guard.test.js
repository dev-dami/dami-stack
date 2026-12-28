// The Bash wait guard runs as a real hook: JSON on stdin, exit 2 to refuse.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const GUARD = path.join(__dirname, '..', 'bin', 'wait-guard.js');
const run = (toolInput, raw) => spawnSync(process.execPath, [GUARD], {
  input: raw !== undefined ? raw : JSON.stringify({ tool_name: 'Bash', tool_input: toolInput }),
  encoding: 'utf8',
});

test('a long timeout alone is only a ceiling and passes', () => {
  assert.strictEqual(run({ command: 'npm test', timeout: 600000 }).status, 0);
});

test('a long literal sleep is refused with the fix', () => {
  const r = run({ command: 'sleep 600 && cat out.log' });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /Split the wait/);
});

test('a short for-retry loop with backoff passes', () => {
  assert.strictEqual(run({ command: 'for i in 1 2 3; do git push && break; sleep 4; done' }).status, 0);
});

test('a background call passes, whatever its timeout', () => {
  assert.strictEqual(run({ command: 'until ready; do sleep 30; done', timeout: 600000, run_in_background: true }).status, 0);
});

test('a chunked wait under timeout 240 passes', () => {
  assert.strictEqual(run({ command: 'timeout 240 sh -c "until test -f done; do sleep 15; done"', timeout: 250000 }).status, 0);
});

test('a poll loop with no timeout is refused', () => {
  assert.strictEqual(run({ command: 'while ! curl -s localhost:3000; do sleep 10; done' }).status, 2);
});

test('plain commands and short sleeps pass, and bad input never blocks', () => {
  assert.strictEqual(run({ command: 'ls' }).status, 0);
  assert.strictEqual(run({ command: 'sleep 3 && curl -s localhost:3000' }).status, 0);
  assert.strictEqual(run(null, 'not json').status, 0);
  assert.strictEqual(spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: 'Read', tool_input: { timeout: 900000 } }) }).status, 0);
});

test('sleep durations count their units', () => {
  assert.strictEqual(run({ command: 'sleep 5m' }).status, 2);
  assert.strictEqual(run({ command: 'sleep 1h' }).status, 2);
  assert.match(run({ command: 'sleep 4m' }).stderr, /fixed time/);
  assert.strictEqual(run({ command: 'sleep 59' }).status, 0);
  assert.strictEqual(run({ command: 'sleep 0.5m' }).status, 0);
});

test('a blind sleep of a minute or more is refused, and the refusal shows the loop', () => {
  for (const command of ['sleep 120; tail -n 20 run.log', 'sleep 60', 'sleep 200; echo', "timeout 230 sh -c 'sleep 90; true'; gh pr checks 4", 'git push && sleep 1m 30s && gh pr checks']) {
    const r = run({ command });
    assert.strictEqual(r.status, 2, command);
    assert.match(r.stderr, /until <check>; do sleep 5; done/);
  }
});

test('the wait it suggests passes, as do a poll step of a minute and a sleep in the background', () => {
  assert.strictEqual(run({ command: 'timeout 235 sh -c "until grep -q DONE run.log; do sleep 5; done"; tail -n 20 run.log' }).status, 0);
  assert.strictEqual(run({ command: 'timeout 235 sh -c "until test -f x; do sleep 60; done"' }).status, 0);
  assert.strictEqual(run({ command: 'sleep 200; curl -s x', run_in_background: true }).status, 0);
  assert.strictEqual(run({ command: 'git commit -m "sleep 90 was too long"' }).status, 0);
});

test('Monitor arrives as Bash with no timeout_ms, so its marked command passes', () => {
  const loop = 'until grep -q "^exit" red.txt; do sleep 10; done; echo done';
  assert.match(run({ command: loop, description: 'red run' }).stderr, /": monitor;"/);
  assert.strictEqual(run({ command: `: monitor; ${loop}`, description: 'red run' }).status, 0);
  assert.strictEqual(run({ command: `echo ": monitor;"; ${loop}` }).status, 2);
});

test('a timeout bounds only the command it wraps', () => {
  assert.strictEqual(run({ command: 'timeout 10 true; sleep 300' }).status, 2);
  assert.match(run({ command: 'timeout 240 sleep 600' }).stderr, /fixed time/);
});

test('a busy poll loop with no sleep is refused', () => {
  assert.strictEqual(run({ command: 'while ! gh run view 123 --exit-status; do :; done' }).status, 2);
});

test('loops and sleeps inside data pass: heredocs, commit messages, node -e', () => {
  assert.strictEqual(run({ command: "cat > w.sh <<'EOF'\nuntil curl -s x; do sleep 5; done\nEOF\nchmod +x w.sh" }).status, 0);
  assert.strictEqual(run({ command: 'git commit -m "until we do this we are done"' }).status, 0);
  assert.strictEqual(run({ command: "node -e 'while (pgrep()) { sleep(600) }; do done'" }).status, 0);
  assert.strictEqual(run({ command: 'echo "sleep 600"' }).status, 0);
});

test('a heredoc fed to a shell is still judged', () => {
  assert.strictEqual(run({ command: "bash <<'EOF'\nuntil curl -s x; do sleep 5; done\nEOF" }).status, 2);
});

test('a timeout with a variable duration counts as capped', () => {
  assert.strictEqual(run({ command: 'timeout $T sh -c "until test -f x; do sleep 15; done"' }).status, 0);
});

test('shell under sh -c is judged, and Monitor is never judged', () => {
  assert.strictEqual(run({ command: 'until curl -s x; do sleep 5; done' }).status, 2);
  assert.strictEqual(run({ command: 'sh -c "while true; do sleep 5; done"' }).status, 2);
  assert.strictEqual(run({ command: 'bash -lc \'until curl -s x; do sleep 5; done\'' }).status, 2);
  assert.strictEqual(run({ command: 'sleep 300' }).status, 2);
  const { verdict } = require('../bin/wait-guard');
  assert.strictEqual(verdict({ tool_name: 'Monitor', tool_input: { command: 'until x; do sleep 5; done', timeout_ms: 1800000 } }), '');
});

test('the refusal points to Monitor first', () => {
  assert.match(run({ command: 'sleep 300' }).stderr, /Monitor tool/);
  assert.match(run({ command: 'sleep 300' }).stderr, /select:Monitor/);
});

test('loops that end on their own pass', () => {
  assert.strictEqual(run({ command: 'while read l; do echo $l; done < f' }).status, 0);
  assert.strictEqual(run({ command: 'while read line; do echo "$line"; sleep 1; done < list.txt' }).status, 0);
  assert.strictEqual(run({ command: 'n=0; while [ "$n" -lt 3 ]; do sleep 1; n=$((n+1)); done' }).status, 0);
});

test('a quoted or escaped << is text, so the next line is still judged', () => {
  assert.strictEqual(run({ command: "echo '<<EOF'\nsleep 300" }).status, 2);
  assert.strictEqual(run({ command: 'echo "<<EOF"\nsleep 300' }).status, 2);
  assert.strictEqual(run({ command: 'echo \\<<EOF\nsleep 300' }).status, 2);
});

test('a heredoc piped into a shell is still judged', () => {
  assert.strictEqual(run({ command: "cat <<'EOF' | bash\nuntil curl -s x; do sleep 5; done\nEOF" }).status, 2);
  assert.strictEqual(run({ command: "cat <<'EOF' | sudo sh -s\nsleep 300\nEOF" }).status, 2);
  assert.strictEqual(run({ command: "cat <<'EOF' | tee w.sh\nsleep 300\nEOF" }).status, 0);
});

test('substitutions in an unquoted heredoc run and are judged; a quoted delimiter stops them', () => {
  assert.strictEqual(run({ command: 'cat <<EOF\nhello $(sleep 300)\nEOF' }).status, 2);
  assert.strictEqual(run({ command: 'cat <<EOF\nhello `sleep 300`\nEOF' }).status, 2);
  assert.strictEqual(run({ command: "cat <<'EOF'\nhello $(sleep 300)\nEOF" }).status, 0);
  assert.strictEqual(run({ command: 'cat <<EOF\nuntil we sleep 300 do it done\nEOF' }).status, 0);
});

test('a substitution inside double quotes runs and is judged; single quotes stay data', () => {
  assert.strictEqual(run({ command: 'echo "$(sleep 300)"' }).status, 2);
  assert.strictEqual(run({ command: 'echo "x `sleep 300` y"' }).status, 2);
  assert.strictEqual(run({ command: "echo '$(sleep 300)'" }).status, 0);
  assert.strictEqual(run({ command: 'echo "$(git log -1 --format=\'sleep 600\')"' }).status, 0);
});

test('the usual commit-message heredoc inside $( ) stays data', () => {
  assert.strictEqual(run({ command: "git commit -m \"$(cat <<'EOF'\nuntil done, sleep 600; don't wait\nEOF\n)\"" }).status, 0);
  assert.strictEqual(run({ command: 'echo "a & b" & sleep 1' }).status, 0);
});

test('the refusal suggests 200 s chunks, clear of the 4 minute rule', () => {
  assert.match(run({ command: 'sleep 300' }).stderr, /timeout 200 sh -c/);
});

test('sleep counts only where it runs, and for as long as it runs', () => {
  for (const command of ['echo sleep 60', 'git grep sleep 60', 'grep -n sleep 300 a.sh', 'timeout 2 sleep 60']) {
    assert.strictEqual(run({ command }).status, 0, command);
  }
  for (const command of ['sleep "60"', 'sleep -- 60', '/bin/sleep 90', 'X=1 sleep 70', '(sleep 80; ls)', 'bash -c "sleep 70; ls"', 'echo $(sleep 70)']) {
    assert.strictEqual(run({ command }).status, 2, command);
  }
});

test('a for loop that only sleeps is a blind wait; one that checks something is a poll', () => {
  assert.strictEqual(run({ command: 'for i in 1; do sleep 60; done' }).status, 2);
  assert.strictEqual(run({ command: 'for i in 1 2 3; do sleep 60; curl -s localhost && break; done' }).status, 0);
});

test('sleep is read per command: words before it, lines, quotes, loops and an outer timeout', () => {
  for (const command of ['echo then sleep 60', 'echo env sleep 60', 'timeout 0.1 sh -c "sleep 60"', 'timeout 200 sh -c "until test -f x; do sleep 60; done"',
    'sleep 5\nsleep 5', 'git commit -m "wait \'60\' then sleep 90"']) {
    assert.strictEqual(run({ command }).status, 0, command);
  }
  for (const command of ['sleep 1\nsleep 60', 'for i in 1; do /bin/sleep 60; done', 'sleep "30" "30"', "bash -c 'sleep \"70\"'", 'timeout 100 sh -c "sleep 90"', 'sleep 60; tail -n 5 x.log', 'if true; then sleep 60; fi']) {
    assert.strictEqual(run({ command }).status, 2, command);
  }
});
