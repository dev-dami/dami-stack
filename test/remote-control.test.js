// Runs the real scripts against a stand-in claude, a throwaway HOME and a private tmux
// server, so no real Remote Control or tmux session on this machine is ever touched.
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const skip = (process.platform === 'win32' || spawnSync('tmux', ['-V']).status !== 0) && 'no tmux';
const LINK = 'https://claude.ai/code/session_stub';
const SOCKET = `dami-test-${process.pid}`;
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dami-rc-')));
const home = path.join(tmp, 'home');
const projects = path.join(home, '.claude', 'projects');
fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
fs.mkdirSync(projects, { recursive: true });
Object.assign(process.env, { HOME: home, DAMI_TMUX_SOCKET: SOCKET, DAMI_HOSTS_FILE: path.join(tmp, 'hosts.json'), DAMI_HUB_DIR: path.join(tmp, 'hub') });
delete process.env.CLAUDE_CONFIG_DIR;

const { LIB, buildScript, oldSessionName, remoteControl, sessionName } = require('../mcp/remote-control');
const { handlers } = require('../mcp/tools');

// What claude does is the repo's `mode` file. Each launch and each typed line is recorded.
const bin = (name, text) => fs.writeFileSync(path.join(home, '.local', 'bin', name), text, { mode: 0o755 });
bin('claude', `#!/bin/bash
[ "$1" = --print ] && while :; do sleep 0.2; done
echo "$*" >> launches
n=$(wc -l < launches)
up() { echo "Connected ${LINK}"; }
go() { until [ -e go ]; do sleep 0.1; done; }
stay() { while :; do sleep 0.2; done; }
listen() { while read -r line; do echo "$line" >> typed; done; stay; }
case $(cat mode) in
  exit) echo "Error: You must be logged in to use Remote Control"; exit 1 ;;
  silent) echo "see https://claude.ai/code) to begin"; stay ;;
  trust) echo "Trusting turns on hooks"; printf 'Trust %s? [y/N] ' "$PWD"; read -r line; echo "$line" >> typed; echo "Trust saved"; sleep 1; up; listen ;;
  crash) up; [ "$n" = 1 ] && { go; exit 7; }; stay ;;
  crashloop) up; [ "$n" = 1 ] && go; exit 9 ;;
  tool) up; bash -c ': shell-snapshots/snapshot-x; while :; do sleep 0.2; done' & stay ;;
  elsewhere) up; (cd "$(cat where)" && exec claude --print --sdk-url x) & stay ;;
  child) up; bash -c 'trap "" TERM; echo $$ > grandchild; while :; do sleep 0.2; done' & stay ;;
  *) up; listen ;;
esac
`);
// Offline while the file exists. Never touches the real network.
bin('curl', `#!/bin/bash\n[ -e "${home}/offline" ] && exit 6\nexit 0\n`);

const TUNE = { wait: 15, poll: 0.2, pauses: [1, 1, 1, 1] };
const HOUR = 1 / 3600;
let count = 0;
function repo(mode, name = `repo-${count += 1}`) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mode'), mode);
  const rc = (control, extra) => remoteControl(null, { control, cwd: dir, tune: TUNE, ...extra });
  return { dir, rc, read: (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n') : []) };
}
const tmux = (...args) => spawnSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8' });
const alive = (pid) => { try { return !/^\S+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return spawnSync('ps', ['-p', String(pid)]).status === 0 && process.platform !== 'linux'; } };
async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = check();
    if (last) return last;
    await new Promise((r) => { setTimeout(r, 200); });
  }
  throw new Error(`Timed out waiting for ${what}`);
}

test.after(() => {
  if (!skip) tmux('kill-server');
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

test('two long names differ, and a short one keeps its old name', () => {
  const long = 'a'.repeat(70);
  assert.notStrictEqual(sessionName(`${long}-one`), sessionName(`${long}-two`));
  assert.strictEqual(oldSessionName(`${long}-one`), oldSessionName(`${long}-two`));
  assert.ok(sessionName(`${long}-one`).length <= 60);
  assert.strictEqual(sessionName('repo-abc1234'), 'dami-rc-repo-abc1234');
  assert.strictEqual(sessionName('my.repo'), 'dami-rc-my_repo');
});

test('claude exiting at once is an error with its words and a hint, and leaves nothing', { skip }, () => {
  const { rc, read } = repo('exit');
  assert.throws(() => rc('start'), (err) => /exited with code 1/.test(err.message) && /must be logged in/.test(err.message) && /claude auth login/.test(err.message));
  assert.strictEqual(read('launches').length, 1);
  const status = rc('status');
  assert.strictEqual(status.state, 'failed');
  assert.strictEqual(status.last_exit.code, 1);
  assert.notStrictEqual(tmux('has-session', '-t', `=${status.session}`).status, 0);
});

test('alive without a session link is not running', { skip }, () => {
  const { rc } = repo('silent');
  assert.throws(() => rc('start', { tune: { ...TUNE, wait: 2 } }), /no session link within 2 s/);
  assert.strictEqual(rc('status').link_present, false);
});

test('the trust question gets one y, and the live session gets none', { skip }, async () => {
  const { rc, read } = repo('trust');
  const r = rc('start');
  assert.strictEqual(r.state, 'running');
  await new Promise((done) => { setTimeout(done, 1500); });
  assert.deepStrictEqual(read('typed'), ['y']);
  rc('stop');
});

test('a link means running, a second start reports the first, and no file holds the link', { skip }, () => {
  const { dir, rc, read } = repo('ok');
  const r = rc('start');
  assert.strictEqual(r.state, 'running');
  assert.strictEqual(r.link, LINK);
  assert.strictEqual(r.capacity, 4);
  assert.strictEqual(r.idle_limit_seconds, 86400);
  assert.match(read('launches')[0], /--capacity 4 --name repo-\d+ on /);
  const again = rc('start');
  assert.strictEqual(again.already_running, true);
  assert.strictEqual(again.link, LINK);
  assert.strictEqual(read('launches').length, 1);
  const files = fs.readdirSync(path.join(home, '.dami', 'rc'));
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(home, '.dami', 'rc', f), 'utf8'), /session_stub/);

  // restart keeps the settings it is not told to change
  const restarted = rc('restart', { capacity: 2 });
  assert.strictEqual(restarted.state, 'running');
  assert.match(read('launches')[1], /--capacity 2/);
  const kept = rc('restart');
  assert.strictEqual(kept.capacity, 2);
  assert.strictEqual(kept.already_running, undefined);
  assert.strictEqual(rc('stop').state, 'stopped');
  assert.strictEqual(rc('stop').note, 'it was not running');
  assert.ok(fs.existsSync(dir));
});

test('a crash is followed by a restart, once the network is back', { skip }, async (t) => {
  const { dir, rc, read } = repo('crash');
  const offline = path.join(home, 'offline');
  t.after(() => fs.rmSync(offline, { force: true }));
  rc('start');
  fs.writeFileSync(offline, '');
  fs.writeFileSync(path.join(dir, 'go'), '');
  const waiting = await until(() => { const s = rc('status'); return s.state === 'waiting' && s; }, 'waiting');
  assert.strictEqual(waiting.reason, 'no network');
  assert.strictEqual(waiting.link_present, false);
  assert.strictEqual(read('launches').length, 1);
  fs.rmSync(offline);
  const back = await until(() => { const s = rc('status'); return s.state === 'running' && s; }, 'running again');
  assert.strictEqual(back.restarts, 1);
  assert.strictEqual(back.last_exit.code, 7);
  rc('stop');
});

test('it gives up after 5 exits and says so', { skip }, async () => {
  const { dir, rc, read } = repo('crashloop');
  // Decimals and zero must not break the shell's whole-number arithmetic.
  rc('start', { tune: { ...TUNE, pauses: [0.2, '1.9', 0, 1] } });
  fs.writeFileSync(path.join(dir, 'go'), '');
  const s = await until(() => { const r = rc('status'); return r.state === 'gave-up' && r; }, 'give up', 40000);
  assert.match(s.reason, /exited 5 times within 10 minutes, last with code 9/);
  assert.strictEqual(read('launches').length, 5);
  assert.strictEqual(s.restarts, 4);
});

test('an idle one stops and says why', { skip }, async () => {
  const { rc } = repo('ok');
  assert.strictEqual(rc('start', { idle_hours: 3 * HOUR }).idle_limit_seconds, 3);
  const s = await until(() => { const r = rc('status'); return r.state === 'stopped' && r; }, 'idle stop');
  assert.match(s.reason, /^idle for \d+ s, the limit is 3 s$/);
});

test('a running tool, a changing worktree transcript, or idle_hours 0 keeps it up', { skip }, async (t) => {
  const tool = repo('tool');
  const chat = repo('ok');
  const never = repo('ok');
  const folder = path.join(projects, `${chat.dir.replace(/[^a-zA-Z0-9]/g, '-')}--claude-worktrees-x`);
  fs.mkdirSync(folder, { recursive: true });
  // Its own process: spawnSync blocks timers in this one.
  const touch = spawn('bash', ['-c', 'while :; do echo "{}" > "$0"; sleep 0.5; done', path.join(folder, 's.jsonl')], { stdio: 'ignore' });
  t.after(() => touch.kill());
  tool.rc('start', { idle_hours: 3 * HOUR });
  chat.rc('start', { idle_hours: 3 * HOUR });
  never.rc('start', { idle_hours: 0 });
  await new Promise((done) => { setTimeout(done, 8000); });
  const busy = tool.rc('status');
  assert.strictEqual(busy.idle_seconds, 0);
  assert.match(busy.output, /counts as active because of running process \d+ \(bash\)/);
  for (const r of [tool, chat, never]) assert.strictEqual(r.rc('stop').reason, 'stopped by request');
});

test('a session elsewhere counts as active until its transcripts are found and idle', { skip }, async () => {
  const { dir, rc } = repo('elsewhere');
  const where = path.join(tmp, 'far', 'work.tree');
  fs.mkdirSync(where, { recursive: true });
  fs.writeFileSync(path.join(dir, 'where'), where);
  rc('start', { idle_hours: 3 * HOUR });
  await new Promise((done) => { setTimeout(done, 6000); });
  const unsure = rc('status');
  assert.strictEqual(unsure.state, 'running');
  assert.strictEqual(unsure.idle_seconds, null);
  assert.match(unsure.kept_up_by, /^session process \d+, whose transcripts were not found$/);

  // Found and changing: active. Found and quiet: idle.
  const folder = path.join(projects, where.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(folder);
  const touch = spawnSync('bash', ['-c', 'for i in 1 2 3 4 5 6 7 8 9 10; do echo "{}" > "$0"; sleep 0.5; done', path.join(folder, 's.jsonl')]);
  assert.strictEqual(touch.status, 0);
  const active = rc('status');
  assert.strictEqual(active.state, 'running');
  assert.strictEqual(active.kept_up_by, undefined);
  const s = await until(() => { const r = rc('status'); return r.state === 'stopped' && r; }, 'idle stop');
  assert.match(s.reason, /^idle for/);
});

const lib = (script) => spawnSync('bash', ['-c', `${LIB}\n${script}`], { encoding: 'utf8' }).stdout.trim();

test('a server started late counts as running and is named without its arguments', { skip }, () => {
  const table = (late) => `ps() { cat <<'END'
10 1 01:00:00 /usr/bin/claude remote-control
11 10 50:00 /x/claude/versions/2.1 --print --sdk-url https://x
12 11 49:50 node /srv/early.js --key SECRET
13 11 ${late} node /srv/late.js --key SECRET
99 1 00:05 node /other.js
END
}
below 10`;
  assert.strictEqual(lib(table('10:00')), 'tool 13 node late.js\nclaude 11');
  assert.strictEqual(lib(table('49:40')), 'claude 11');
  assert.strictEqual(lib(`${table('10:00')}5 || echo unknown`), 'unknown');
});

test('settings that are not whole numbers never reach the shell arithmetic', { skip }, () => {
  const values = ['7', '0.2', '1.9', '08', '', 'soon', '-3', '1.2.3', '.', '.5'];
  const got = lib(values.map((v) => `whole '${v}' 30 1`).join('\n')).split('\n');
  assert.deepStrictEqual(got, ['7', '1', '1', '8', '30', '30', '30', '30', '30', '1']);
});

test('the generated scripts are valid bash', { skip }, () => {
  const check = (script) => { const r = spawnSync('bash', ['-n'], { input: script, encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(r.stderr, ''); };
  const base = { repoExpr: '"$HOME"/\'it\'\\\'\'s\'', session: 's', repo: 'r', title: "it's $(here)" };
  for (const control of ['start', 'status', 'stop', 'restart']) {
    const script = buildScript({ ...base, control });
    check(script);
    // To the outer script the supervisor is only text, so it needs its own check.
    const inner = script.match(/<<'DAMI_RC_END'\n([\s\S]*)\nDAMI_RC_END\n/)[1];
    assert.match(inner, /claude remote-control/);
    check(inner);
  }
  check(buildScript({ ...base, control: 'start', sha: 'abc', capacity: 2, idleSeconds: 0, oldSession: 'old', socket: 'x' }));
});

test('stop ends a grandchild that ignores TERM, and no other session', { skip }, async () => {
  const one = repo('child');
  const two = repo('ok');
  one.rc('start');
  two.rc('start');
  const pid = Number((await until(() => one.read('grandchild')[0], 'grandchild')));
  assert.ok(alive(pid));
  one.rc('stop');
  assert.ok(!alive(pid));
  assert.strictEqual(two.rc('status').state, 'running');
  two.rc('stop');
});

test('a session under the old cut name is found, but only for its own repo', { skip }, () => {
  const root = path.join(tmp, 'hosts');
  const mine = `${'b'.repeat(60)}-one`;
  const other = `${'b'.repeat(60)}-two`;
  for (const r of [mine, other]) fs.mkdirSync(path.join(root, r), { recursive: true });
  fs.writeFileSync(path.join(root, mine, 'mode'), 'ok');
  const old = oldSessionName(mine);
  assert.strictEqual(tmux('new-session', '-d', '-s', old, '-c', path.join(root, mine), 'bash', path.join(home, '.local', 'bin', 'claude')).status, 0);
  // Stands in for ssh: drops the options and the address, and runs the rest here.
  const ssh = path.join(tmp, 'ssh.js');
  fs.writeFileSync(ssh, "process.exit(require('child_process').spawnSync('bash', ['-s'], { stdio: 'inherit' }).status);");
  process.env.DAMI_SSH = ssh;
  const rc = (repoName, control) => remoteControl({ name: 'box', ssh: 'box', root }, { control, cwd: tmp, repo: repoName, tune: TUNE });
  spawnSync('sleep', ['1']);
  assert.strictEqual(rc(other, 'status').state, 'stopped');
  const status = rc(mine, 'status');
  assert.strictEqual(status.session, old);
  assert.strictEqual(status.state, 'running');
  assert.strictEqual(rc(other, 'stop').note, 'it was not running');
  assert.strictEqual(tmux('has-session', '-t', `=${old}`).status, 0);
  assert.strictEqual(rc(mine, 'stop').state, 'stopped');
  assert.notStrictEqual(tmux('has-session', '-t', `=${old}`).status, 0);
  delete process.env.DAMI_SSH;
});

test('team_host needs no host for this machine, and a host named local wins', { skip }, () => {
  const { dir } = repo('ok');
  const call = (args) => handlers.team_host({ cwd: dir }, { action: 'remote_control', ...args });
  assert.strictEqual(call({ control: 'start' }).host, 'local');
  assert.strictEqual(call({ name: 'local' }).state, 'running');
  const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'damistack.js'), 'rc', 'stop'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /stopped by request/);
  assert.throws(() => call({ control: 'begin' }), /Unknown control/);
  assert.throws(() => call({ control: 'start', capacity: 0 }), /capacity/);
  assert.throws(() => call({ name: 'nowhere' }), /No host nowhere/);

  const ssh = path.join(tmp, 'no-ssh.js');
  fs.writeFileSync(ssh, "console.error('went over ssh'); process.exit(255);");
  fs.writeFileSync(process.env.DAMI_HOSTS_FILE, JSON.stringify({ local: { ssh: 'local', root: 'dami' } }));
  process.env.DAMI_SSH = ssh;
  assert.throws(() => call({ name: 'local' }), /went over ssh/);
  delete process.env.DAMI_SSH;
  fs.rmSync(process.env.DAMI_HOSTS_FILE);
});
