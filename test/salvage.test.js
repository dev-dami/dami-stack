// A hub run that times out or is stopped must keep its work and leave no processes behind.
// The stand-in agent starts a grandchild, edits files and commits once, then hangs.
const assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const test = require('node:test');
const { withoutRepoEnv } = require('../mcp/repo-env');

const SERVER = path.join(__dirname, '..', 'bin', 'dami-mcp.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-salvage-'));
const fakeAgent = path.join(tmp, 'fake-agent.js');
const fakeCli = path.join(tmp, process.platform === 'win32' ? 'fake-agent.cmd' : 'fake-agent');
fs.writeFileSync(fakeAgent, `
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  if (input.includes('please block long')) {
    const text = 'BLOCKED: no shell here ' + 'x'.repeat(70000);
    if (input.includes('long-file')) fs.writeFileSync(process.argv.find((a) => a.endsWith('reply.txt')), text);
    else process.stdout.write(text);
    return;
  }
  const envfile = (input.match(/envfile=(\\S+)/) || [])[1];
  if (envfile) { fs.writeFileSync(envfile, JSON.stringify(process.env)); return; }
  if (input.includes('please block')) { console.log('BLOCKED: no shell here'); return; }
  const pidfile = (input.match(/pidfile=(\\S+)/) || [])[1];
  const g = (...a) => execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=a@b', ...a], { stdio: 'ignore' });
  if (input.includes('please edit')) {
    fs.writeFileSync('step.txt', 'one');
    g('add', 'step.txt'); g('commit', '-m', 'step one');
    fs.writeFileSync('wip.txt', 'unfinished');
    fs.writeFileSync('junk.log', 'ignored');
  }
  const base = (input.match(/base=(\\S+)/) || [])[1];
  const sh = (...a) => execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=a@b', ...a], { encoding: 'utf8' }).trim();
  if (input.includes('to-main')) sh('checkout', '-q', '--ignore-other-worktrees', base);
  if (input.includes('detach')) sh('checkout', '-q', '--detach');
  if (input.includes('own-commit')) { fs.writeFileSync('two.txt', '2'); sh('add', 'two.txt'); sh('commit', '-qm', 'two'); fs.rmSync('wip.txt', { force: true }); }
  if (input.includes('conflict')) {
    const cur = sh('branch', '--show-current');
    sh('checkout', '-qb', 'other', 'HEAD~1'); fs.writeFileSync('c.txt', 'y'); sh('add', 'c.txt'); sh('commit', '-qm', 'y');
    sh('checkout', '-q', cur); fs.writeFileSync('c.txt', 'x'); sh('add', 'c.txt'); sh('commit', '-qm', 'x');
    try { sh('merge', 'other'); } catch {}
  }
  if (pidfile) fs.writeFileSync(pidfile, String(spawn('sleep', ['300'], { stdio: 'ignore' }).pid));
  console.log('started \\x1b[31mwork\\x1b[0m');
  const stopfile = (input.match(/stopfile=(\\S+)/) || [])[1];
  if (stopfile) { setInterval(() => { if (fs.existsSync(stopfile)) process.exit(0); }, 10); return; }
  setTimeout(() => {}, 300000);
});`);
fs.writeFileSync(fakeCli, process.platform === 'win32' ? `@node "${fakeAgent}" %*\r\n` : `#!/bin/sh\nexec node "${fakeAgent}" "$@"\n`);
if (process.platform !== 'win32') fs.chmodSync(fakeCli, 0o755);

function repo(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore', env: withoutRepoEnv() });
  g('init', '-q'); fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\n'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  g('add', '-A'); g('commit', '-qm', 'init');
  return dir;
}
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', env: withoutRepoEnv() }).trim();

function connect(cwd, extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, DAMI_HUB_DIR: path.join(tmp, 'hub'), DAMI_HUB_CWD: cwd, DAMI_AGENT: '', DAMI_CLI_CODEX: fakeCli, DAMI_HOSTS_FILE: path.join(tmp, 'hosts.json'), DAMI_HOST_CHECK: '0', ...extraEnv },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); waiting.get(m.id)(m); });
  let id = 0;
  const request = (method, params) => new Promise((resolve) => { id += 1; waiting.set(id, resolve); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const call = async (name, args = {}) => {
    const { result } = await request('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text.split('\n')[0]);
  };
  return { call, ready: request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'x' } }), close: () => child.stdin.end() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, seconds = 40) {
  for (let i = 0; i < seconds * 4; i += 1) { const v = await fn(); if (v) return v; await sleep(250); }
  throw new Error('timed out waiting');
}
const runFile = (id, name) => {
  const root = path.join(tmp, 'hub');
  const team = fs.readdirSync(root).find((d) => fs.existsSync(path.join(root, d, 'runs', id)));
  return path.join(root, team || '', 'runs', id, name);
};
const dead = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };
const finished = (hub, id) => until(async () => { const r = await hub.call('team_run', { id }); return r.status !== 'running' && r; });

test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 }));

test('a timed-out isolated write run: group dead, work committed on its branch, error names the branch', async () => {
  const cwd = repo('t1');
  const hub = connect(cwd); await hub.ready;
  const pidfile = path.join(tmp, 'pid1');
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 0.05, message: `please edit pidfile=${pidfile}` });
  const run = await finished(hub, r.id);
  hub.close();
  assert.strictEqual(run.status, 'timed-out');
  assert.match(run.error, new RegExp(`^No reply within 0\\.05 minutes\\. 1 commit and unfinished edits are on ${run.branch}\\.`));
  assert.strictEqual(run.commits, 1);
  assert.strictEqual(run.salvaged, true);
  assert.ok(dead(Number(fs.readFileSync(pidfile, 'utf8'))), 'grandchild must be dead');
  assert.strictEqual(git(cwd, 'log', '-1', '--format=%s|%an <%ae>', run.branch), `dami: unfinished work from ${r.id} (timed-out)|dami <dami@localhost>`);
  assert.deepStrictEqual(git(cwd, 'show', '--name-only', '--format=', run.branch).split('\n'), ['wip.txt']);
  assert.match(run.reply, /started work/);
  assert.doesNotMatch(run.reply, /\x1b/);
  assert.match(fs.readFileSync(runFile(r.id, 'out.txt'), 'utf8'), /started/);
});

test('a stopped run streams output to disk, kills its group, keeps status stopped and saves its work', async () => {
  const cwd = repo('t2');
  const hub = connect(cwd); await hub.ready;
  const pidfile = path.join(tmp, 'pid2');
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 10, message: `please edit pidfile=${pidfile}` });
  await until(() => fs.existsSync(runFile(r.id, 'out.txt')) && /started/.test(fs.readFileSync(runFile(r.id, 'out.txt'), 'utf8')) && fs.existsSync(pidfile));
  await hub.call('team_run', { id: r.id, stop: true });
  const run = await until(async () => { const v = await hub.call('team_run', { id: r.id }); return v.salvaged && v; });
  hub.close();
  assert.strictEqual(run.status, 'stopped');
  assert.strictEqual(run.commits, 1);
  assert.match(run.error, new RegExp(`on ${run.branch}\\.`));
  assert.ok(dead(Number(fs.readFileSync(pidfile, 'utf8'))), 'grandchild must be dead');
  assert.match(git(cwd, 'log', '-1', '--format=%s', run.branch), /\(stopped\)$/);
});

test('a stop that lands as the agent exits still saves its work, once', async () => {
  const cwd = repo('t2b');
  const hub = connect(cwd); await hub.ready;
  const stopfile = path.join(tmp, 'stopfile2b');
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 10, message: `please edit stopfile=${stopfile}` });
  await until(() => fs.existsSync(runFile(r.id, 'out.txt')) && /started/.test(fs.readFileSync(runFile(r.id, 'out.txt'), 'utf8')));
  await hub.call('team_run', { id: r.id, stop: true });
  fs.writeFileSync(stopfile, '');
  const run = await until(async () => { const v = await hub.call('team_run', { id: r.id }); return v.salvaged && v; }, 10).finally(() => hub.close());
  assert.strictEqual(run.status, 'stopped');
  assert.strictEqual(run.commits, 1);
  assert.match(run.error, new RegExp(`on ${run.branch}\\.`));
  assert.match(git(cwd, 'log', '-1', '--format=%s', run.branch), /\(stopped\)$/);
  assert.strictEqual(git(cwd, 'rev-list', '--count', `HEAD..${run.branch}`), '2', 'the agent\'s commit and one save, not two saves');
});

test('a non-isolated run in the user\'s own folder is never committed', async () => {
  const cwd = repo('t3');
  const hub = connect(cwd); await hub.ready;
  const pidfile = path.join(tmp, 'pid3');
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', timeout_minutes: 0.05, message: `please edit pidfile=${pidfile}` });
  const run = await finished(hub, r.id);
  hub.close();
  assert.strictEqual(run.status, 'timed-out');
  assert.ok(!run.salvaged);
  assert.match(git(cwd, 'status', '--porcelain'), /wip\.txt/);
  assert.strictEqual(git(cwd, 'log', '-1', '--format=%s'), 'step one');
  await until(() => fs.existsSync(pidfile) && dead(Number(fs.readFileSync(pidfile, 'utf8'))));
});

test('output files stop growing at the 5 MB cap and say so', () => {
  const { capture, MAX_OUTPUT_BYTES } = require('../mcp/salvage');
  const file = path.join(tmp, 'cap.txt');
  const c = capture(file);
  const chunk = 'x'.repeat(1024 * 1024);
  for (let i = 0; i < 6; i += 1) c.add(chunk);
  c.add('LAST');
  const size = fs.statSync(file).size;
  assert.ok(size >= MAX_OUTPUT_BYTES && size < MAX_OUTPUT_BYTES + 200, `size ${size}`);
  assert.match(fs.readFileSync(file, 'utf8').slice(-100), /5 MB cap reached/);
  assert.ok(c.tail().endsWith('LAST'), 'the in-memory tail keeps the end');
  fs.rmSync(file);
});

test('askPrompt states the real budget, commit advice only for write runs, and the BLOCKED rule', () => {
  const { askPrompt } = require('../mcp/tools');
  const write = askPrompt({ name: 'lead' }, { mode: 'write', kind: 'claude', cwd: '/w', timeoutMinutes: 30 }, 'hi');
  assert.match(write, /You have 30 minutes, then you are stopped\. In write mode on your own branch, commit working steps at least every 10 minutes, and leave time to report\./);
  const read = askPrompt({ name: 'lead' }, { mode: 'read', kind: 'claude', cwd: '/w', timeoutMinutes: 12 }, 'hi');
  assert.match(read, /You have 12 minutes, then you are stopped\./);
  assert.doesNotMatch(read, /commit/);
  assert.match(read, /start your reply with BLOCKED: and the reason/);
  const vibe = askPrompt({ name: 'lead' }, { mode: 'read', kind: 'vibe', cwd: '/w', timeoutMinutes: 5 }, 'hi');
  assert.match(vibe, /only read_file, grep, web_fetch and web_search/);
  assert.doesNotMatch(read, /only read_file/);
});

test('a reply that starts with BLOCKED: finishes as failed with the reason', async () => {
  const hub = connect(repo('t5')); await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', message: 'please block' });
  const run = await finished(hub, r.id);
  hub.close();
  assert.strictEqual(run.status, 'failed');
  assert.match(run.error, /no shell here/);
});

// Runs the agent with a message, waits for the timeout and returns the run and the repo.
async function timedOut(name, message, before) {
  const cwd = repo(name);
  const base = git(cwd, 'branch', '--show-current');
  if (before) before(cwd);
  const hub = connect(cwd); await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 0.05, message: `${message} base=${base}` });
  const run = await finished(hub, r.id);
  hub.close();
  return { cwd, base, run, id: r.id };
}

test('an agent that left its branch for the user\'s branch: that branch and HEAD are untouched, work goes to a new branch', async () => {
  const { cwd, base, run, id } = await timedOut('t6', 'please edit to-main');
  assert.strictEqual(git(cwd, 'rev-parse', base), git(cwd, 'rev-parse', 'HEAD'));
  assert.strictEqual(git(cwd, 'log', '-1', '--format=%s', base), 'init');
  assert.strictEqual(run.salvaged, true);
  assert.match(run.error, new RegExp(`was on branch ${base}, not ${run.branch}`));
  assert.match(run.error, new RegExp(`on dami/${id}-unfinished`));
  assert.match(git(cwd, 'log', '-1', '--format=%s', `dami/${id}-unfinished`), /unfinished work/);
  const wt = run.folder;
  assert.strictEqual(git(wt, 'symbolic-ref', '--short', 'HEAD'), base, 'tree left on the branch the agent chose');
  assert.match(git(wt, 'status', '--porcelain'), /wip\.txt/, 'tree untouched');
});

test('a detached tree with edits gets a new branch; without edits its own commits stay reachable', async () => {
  const a = await timedOut('t7', 'please edit detach');
  assert.match(a.run.error, /detached HEAD, not/);
  assert.match(git(a.cwd, 'log', '-1', '--format=%s', `dami/${a.id}-unfinished`), /unfinished work/);
  assert.strictEqual(a.run.salvaged, true);
  const b = await timedOut('t8', 'please edit detach own-commit');
  assert.ok(!b.run.salvaged);
  assert.strictEqual(git(b.cwd, 'log', '-1', '--format=%s', `dami/${b.id}-unfinished`), 'two');
  assert.match(b.run.error, new RegExp(`Its commits are on dami/${b.id}-unfinished`));
});

test('an existing -unfinished branch is not overwritten: the work goes to the next free name', async () => {
  const { cwd, run, id } = await timedOut('t9', 'please edit detach', (dir) => {
    git(dir, 'branch', 'dami/r1-unfinished');
    git(dir, 'branch', 'dami/r1-unfinished-2/nested');
  });
  assert.strictEqual(id, 'r1');
  assert.strictEqual(git(cwd, 'log', '-1', '--format=%s', 'dami/r1-unfinished'), 'init');
  assert.strictEqual(git(cwd, 'show', 'dami/r1-unfinished-3:wip.txt'), 'unfinished');
  assert.match(run.error, /edits are on dami\/r1-unfinished-3\./);
  assert.strictEqual(run.salvaged, true);
});

test('a tree mid-merge is saved and the note warns about conflict markers', async () => {
  const { cwd, run } = await timedOut('t10', 'please edit conflict');
  assert.strictEqual(run.salvaged, true);
  assert.match(run.error, /conflict markers/);
  assert.match(git(cwd, 'show', `${run.branch}:c.txt`), /<<<<<<<|>>>>>>>/);
});

test('multi-byte output split across chunks is written raw and decoded whole', () => {
  const { capture } = require('../mcp/salvage');
  const file = path.join(tmp, 'mb.txt');
  const c = capture(file);
  const bytes = Buffer.from('a\u{1F600}b');
  c.add(bytes.subarray(0, 3)); c.add(bytes.subarray(3));
  assert.ok(fs.readFileSync(file).equals(bytes));
  assert.strictEqual(c.tail(), 'a\u{1F600}b');
});

test('a BLOCKED finish states its reason once in the hub message', async () => {
  const cwd = repo('t11');
  const hub = connect(cwd); await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', message: 'please block' });
  await finished(hub, r.id);
  hub.close();
  const root = path.join(tmp, 'hub');
  const msgs = fs.readdirSync(root).flatMap((d) => { try { return JSON.parse(fs.readFileSync(path.join(root, d, 'state.json'), 'utf8')).messages; } catch { return []; } });
  const msg = msgs.find((m) => m.from === 'hub' && /BLOCKED/.test(m.text)).text;
  assert.strictEqual(msg.split('no shell here').length - 1, 1, msg);
});

// Calls salvage on a worktree laid out as the hub does it, without running an agent.
function leftover(name, prepare) {
  const { salvage } = require('../mcp/salvage');
  const cwd = repo(name);
  const hubDir = path.join(tmp, `${name}-hub`);
  const tree = path.join(hubDir, 'worktrees', 'r1');
  git(cwd, 'worktree', 'add', '-q', '-b', 'dami/r1', tree);
  const g = (...a) => git(tree, '-c', 'user.name=agent', '-c', 'user.email=a@b', ...a);
  const write = (file, text) => fs.writeFileSync(path.join(tree, file), text);
  const start = git(tree, 'rev-parse', 'HEAD');
  prepare({ cwd, tree, g, write });
  const run = { cwd: tree, isolated: true, mode: 'write', branch: 'dami/r1', start };
  return { cwd, tree, start, lock: path.join(git(tree, 'rev-parse', '--absolute-git-dir'), 'index.lock'), save: () => salvage(hubDir, run, 'r1', 'timed-out') };
}
const posixOnly = { skip: process.platform === 'win32' && 'POSIX shell and signals' };

test('no hook runs during a salvage', posixOnly, () => {
  const { cwd, start, save } = leftover('h1', ({ cwd: main, write }) => {
    for (const hook of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction', 'post-index-change']) {
      fs.writeFileSync(path.join(main, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> "${path.join(tmp, 'hooks-ran')}"\n`, { mode: 0o755 });
    }
    write('wip.txt', 'w');
  });
  fs.rmSync(path.join(tmp, 'hooks-ran'), { force: true });
  assert.strictEqual(save().salvaged, true);
  assert.notStrictEqual(git(cwd, 'rev-parse', 'dami/r1'), start);
  assert.ok(!fs.existsSync(path.join(tmp, 'hooks-ran')), 'a hook ran');
});

test('a git filter that never returns: the run still finishes, the tree is as it was, nothing is left behind', posixOnly, async () => {
  const cwd = repo('h2');
  const pidfile = path.join(tmp, 'filter-pid');
  fs.writeFileSync(path.join(cwd, '.gitattributes'), 'wip.txt filter=stuck\n');
  git(cwd, 'add', '-A'); git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'attributes');
  git(cwd, 'config', 'filter.stuck.clean', `echo $$ > "${pidfile}"; exec sleep 60`);
  process.env.DAMI_GIT_TIMEOUT_MS = '1500';
  const hub = connect(cwd);
  delete process.env.DAMI_GIT_TIMEOUT_MS;
  await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 0.05, message: 'please edit' });
  const run = await finished(hub, r.id).finally(() => hub.close());
  assert.strictEqual(run.status, 'timed-out');
  assert.match(run.error, /Could not save unfinished edits \(git: git add timed out after 1\.5 s\); the folder was left as it is\. 1 commit is on/);
  assert.ok(!run.salvaged);
  assert.strictEqual(git(run.folder, 'status', '--porcelain'), '?? wip.txt');
  const gitDir = git(run.folder, 'rev-parse', '--absolute-git-dir');
  assert.deepStrictEqual(fs.readdirSync(gitDir).filter((f) => /lock|salvage/.test(f)), []);
  await until(() => dead(Number(fs.readFileSync(pidfile, 'utf8'))), 5);
});

test('a lock file left by a killed git is named, and the edits are saved all the same', () => {
  const { cwd, tree, lock, save } = leftover('h3', ({ write }) => write('wip.txt', 'w'));
  fs.writeFileSync(lock, '');
  const saved = save();
  assert.strictEqual(git(cwd, 'show', 'dami/r1:wip.txt'), 'w');
  assert.ok(saved.note.includes(`A stopped git left ${lock}`), saved.note);
  assert.match(saved.note, /index still shows the old state/);
  assert.ok(fs.existsSync(lock) && fs.existsSync(path.join(tree, 'wip.txt')));
});

test('a git timeout that is no positive whole number is ignored, and the run finishes', async () => {
  await Promise.all(['1.5', '-1', 'Infinity'].map(async (value, i) => {
    const cwd = repo(`v${i}`);
    const hub = connect(cwd, { DAMI_GIT_TIMEOUT_MS: value }); await hub.ready;
    const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 0.05, message: 'please edit' });
    const run = await finished(hub, r.id).finally(() => hub.close());
    assert.strictEqual(run.status, 'timed-out', value);
    assert.strictEqual(git(cwd, 'show', `${run.branch}:wip.txt`), 'unfinished', value);
  }));
});

test('a save that throws still ends the run, with the reason', async () => {
  const preload = path.join(tmp, 'throwing-salvage.js');
  const target = JSON.stringify(path.join(__dirname, '..', 'mcp', 'salvage.js'));
  fs.writeFileSync(preload, `require(${target}).salvage = () => { throw new Error('boom in the save'); };`);
  const hub = connect(repo('v9'), { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` }); await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 0.05, message: 'please edit' });
  const run = await finished(hub, r.id).finally(() => hub.close());
  assert.strictEqual(run.status, 'timed-out');
  assert.match(run.error, /^No reply within 0\.05 minutes\. Could not save .*boom in the save/);
});

// Runs save with a git on PATH that, right before the first call of a verb, checks out the main
// repo's branch in the tree, as a person might. Returns the note, the branch and its index then.
function checkoutAt(verbs, name, force = '') {
  const left = leftover(name, ({ g, write }) => {
    write('step.txt', 'one'); g('add', '-A'); g('commit', '-qm', 'step one');
    write('a.txt', 'edited'); write('wip.txt', 'w');
  });
  const base = git(left.cwd, 'branch', '--show-current');
  const bin = path.join(tmp, `${name}-bin`);
  const seen = path.join(bin, 'index');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
for a in "$@"; do
  case "$a" in ${verbs})
    if [ ! -e "${seen}" ]; then
      (unset GIT_INDEX_FILE; "${real}" -C "${left.tree}" checkout -q ${force} --ignore-other-worktrees "${base}") || exit 9
      cp "$("${real}" -C "${left.tree}" rev-parse --absolute-git-dir)/index" "${seen}"
    fi ;;
  esac
done
exec "${real}" "$@"
`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  let saved;
  try { saved = left.save(); } finally { process.env.PATH = PATH; }
  const index = fs.readFileSync(path.join(path.dirname(left.lock), 'index'), 'hex');
  assert.strictEqual(git(left.cwd, 'rev-parse', base), left.start, `${verbs}: the checked-out branch moved`);
  assert.ok(fs.existsSync(seen), `${verbs}: never called`);
  assert.strictEqual(git(left.tree, 'symbolic-ref', '--short', 'HEAD'), base);
  assert.ok(!fs.existsSync(left.lock));
  return { ...left, base, saved, index, indexThen: fs.readFileSync(seen, 'hex') };
}

test('another branch checked out while the files are read: it stays put, the edits go to a new branch', posixOnly, () => {
  const { cwd, base, saved, index, indexThen } = checkoutAt('write-tree', 'c1');
  assert.ok(saved.note.includes(`was on branch ${base}, not dami/r1`), saved.note);
  assert.match(saved.note, /edits are on dami\/r1-unfinished\. 1 commit is on dami\/r1\./);
  assert.deepStrictEqual(['a.txt', 'wip.txt'].map((f) => git(cwd, 'show', `dami/r1-unfinished:${f}`)), ['edited', 'w']);
  assert.strictEqual(git(cwd, 'log', '-1', '--format=%s', 'dami/r1'), 'step one');
  assert.strictEqual(index, indexThen, 'the index was changed');
});

test('another branch checked out while the edits are committed: they are still on the run\'s branch', posixOnly, () => {
  for (const [verbs, name] of [['commit|commit-tree', 'c2'], ['update-ref', 'c3']]) {
    const { cwd, saved, index, indexThen } = checkoutAt(verbs, name);
    assert.match(saved.note, /^1 commit and unfinished edits are on dami\/r1\..*its index was left alone\./);
    assert.deepStrictEqual(git(cwd, 'show', '--name-only', '--format=', 'dami/r1').split('\n'), ['a.txt', 'wip.txt']);
    assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'edited');
    assert.strictEqual(index, indexThen, 'the index was changed');
  }
  // Git refuses a plain checkout here: the index is behind the new commit.
  const { cwd, tree } = checkoutAt('reset', 'c4', '--force');
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'edited');
  assert.strictEqual(git(tree, 'diff', '--cached', '--name-only'), '', 'the index matches the branch now checked out');
});

test('if the run\'s branch cannot be moved, the edits go to a new branch and the note says so', () => {
  const { cwd, start, tree, save } = leftover('c5', ({ cwd: main, write }) => {
    fs.writeFileSync(path.join(main, '.git', 'refs', 'heads', 'dami', 'r1.lock'), '');
    write('wip.txt', 'w');
  });
  const saved = save();
  assert.match(saved.note, /^dami\/r1 could not be moved \(git: .*\), so the unfinished edits are on dami\/r1-unfinished\./);
  assert.strictEqual(git(cwd, 'show', 'dami/r1-unfinished:wip.txt'), 'w');
  assert.strictEqual(git(cwd, 'rev-parse', 'dami/r1'), start);
  assert.strictEqual(git(tree, 'status', '--porcelain'), '?? wip.txt');
});

test('a split index is saved and follows the commit', () => {
  const { cwd, tree, save } = leftover('c6', ({ g, write }) => {
    g('update-index', '--split-index');
    write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later'); write('wip.txt', 'w');
  });
  save();
  assert.deepStrictEqual(['dami/r1:a.txt', 'dami/r1:wip.txt', 'dami/r1-staged:a.txt'].map((p) => git(cwd, 'show', p)), ['later', 'w', 'staged']);
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
});

test('staged content that differs from the files is kept on its own branch', () => {
  const a = leftover('s1', ({ g, write }) => { write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later'); });
  const both = a.save();
  assert.strictEqual(git(a.cwd, 'show', 'dami/r1:a.txt'), 'later');
  assert.strictEqual(git(a.cwd, 'show', 'dami/r1-staged:a.txt'), 'staged');
  assert.match(both.note, /on dami\/r1-staged\./);
  assert.strictEqual(git(a.tree, 'status', '--porcelain'), '');

  const b = leftover('s2', ({ g, write }) => { write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'a'); });
  const restored = b.save();
  assert.strictEqual(git(b.cwd, 'show', 'dami/r1-staged:a.txt'), 'staged');
  assert.strictEqual(git(b.cwd, 'rev-parse', 'dami/r1'), b.start, 'no empty commit');
  assert.strictEqual(restored.salvaged, true);
  assert.match(restored.note, /on dami\/r1-staged\./);
  assert.doesNotMatch(restored.note, /Could not/);

  const c = leftover('s3', ({ g, write }) => { g('checkout', '-q', '--detach'); write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later'); });
  c.save();
  assert.strictEqual(git(c.cwd, 'show', 'dami/r1-staged:a.txt'), 'staged');
  assert.strictEqual(git(c.cwd, 'show', 'dami/r1-unfinished:a.txt'), 'later');
  assert.strictEqual(git(c.tree, 'show', ':a.txt'), 'staged', 'the real index is untouched');

  const d = leftover('s4', ({ g, write }) => { write('a.txt', 'staged'); g('add', 'a.txt'); });
  assert.doesNotMatch(d.save().note, /-staged/, 'plain staged edits need no second branch');
});

test('an unmerged index keeps every stage', () => {
  const { cwd, tree, save } = leftover('s5', ({ g, write }) => {
    g('checkout', '-qb', 'other'); write('a.txt', 'theirs'); g('commit', '-qam', 'theirs');
    g('checkout', '-q', 'dami/r1'); write('a.txt', 'ours'); g('commit', '-qam', 'ours');
    try { g('merge', 'other'); } catch { /* conflict */ }
    write('a.txt', 'half resolved');
    write('n.txt', 'staged'); g('add', 'n.txt'); write('n.txt', 'later');
  });
  const saved = save();
  const at = (p) => git(cwd, 'show', `dami/r1-staged:${p}`);
  assert.deepStrictEqual(['stage-1/a.txt', 'stage-2/a.txt', 'stage-3/a.txt', 'stage-0/n.txt'].map(at), ['a', 'ours', 'theirs', 'staged']);
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'half resolved');
  assert.match(saved.note, /one folder per merge stage, is on dami\/r1-staged\./);
  // The commit has both parents. The merge state stays, and concluding it by hand undoes nothing.
  assert.strictEqual(git(cwd, 'rev-parse', 'dami/r1^2'), git(cwd, 'rev-parse', 'other'));
  assert.match(saved.note, /until `git merge --quit`/);
  git(tree, 'merge', '--quit');
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'half resolved');
});

for (const [verb, begin] of [['cherry-pick', (g) => g('cherry-pick', 'other')], ['revert', (g) => g('revert', '--no-edit', 'dami/r1~1')]]) {
  test(`a save in the middle of a ${verb} names the command that drops it`, () => {
    const { tree, save } = leftover(`s-${verb}`, ({ g, write }) => {
      g('checkout', '-qb', 'other'); write('a.txt', 'theirs'); g('commit', '-qam', 'theirs');
      g('checkout', '-q', 'dami/r1'); write('a.txt', 'ours'); g('commit', '-qam', 'ours'); write('a.txt', 'later'); g('commit', '-qam', 'later');
      try { begin(g); } catch { /* conflict */ }
    });
    const saved = save();
    assert.strictEqual(saved.salvaged, true);
    assert.ok(saved.note.includes(`until \`git ${verb} --quit\``), saved.note);
    assert.doesNotMatch(saved.note, /git merge --quit/);
    git(tree, verb, '--quit');
    assert.strictEqual(git(tree, 'status', '--porcelain'), '');
  });
}

test('if the staged content cannot be kept, the real index is not replaced', () => {
  const { cwd, tree, start, save } = leftover('s6', ({ cwd: main, g, write }) => {
    fs.writeFileSync(path.join(main, '.git', 'refs', 'heads', 'dami', 'r1-staged.lock'), '');
    write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later');
  });
  const saved = save();
  assert.match(saved.note, /Could not save unfinished edits \(git: dami\/r1-staged cannot be created/);
  assert.strictEqual(git(tree, 'show', ':a.txt'), 'staged');
  assert.strictEqual(git(cwd, 'rev-parse', 'dami/r1'), start);
});

test('an existing -staged branch is not overwritten and does not stop the save', () => {
  const { cwd, start, save } = leftover('s7', ({ cwd: main, g, write }) => {
    git(main, 'branch', 'dami/r1-staged');
    write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later');
  });
  const saved = save();
  assert.strictEqual(git(cwd, 'rev-parse', 'dami/r1-staged'), start);
  assert.strictEqual(git(cwd, 'show', 'dami/r1-staged-2:a.txt'), 'staged');
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'later');
  assert.match(saved.note, /is on dami\/r1-staged-2\./);
  assert.doesNotMatch(saved.note, /Could not/);
});

// Runs fn with variables that point git at another repo, as a hub started from a git hook has.
function pointedAt(other, fn) {
  const vars = {
    GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_COMMON_DIR: path.join(other, '.git'),
    GIT_INDEX_FILE: path.join(other, '.git', 'index'), GIT_OBJECT_DIRECTORY: path.join(other, '.git', 'objects'),
  };
  Object.assign(process.env, vars);
  try { return fn(); } finally { for (const name of Object.keys(vars)) delete process.env[name]; }
}
const refs = (cwd) => git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)');

test('a caller\'s GIT_DIR and the like do not send the save to another repo', () => {
  const other = repo('e1-other');
  const before = [refs(other), fs.readFileSync(path.join(other, '.git', 'index'), 'hex')];
  const { cwd, tree, save } = leftover('e1', ({ g, write }) => { write('a.txt', 'staged'); g('add', 'a.txt'); write('a.txt', 'later'); });
  const saved = pointedAt(other, save);
  assert.deepStrictEqual([refs(other), fs.readFileSync(path.join(other, '.git', 'index'), 'hex')], before);
  assert.strictEqual(saved.salvaged, true);
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'later');
  assert.strictEqual(git(cwd, 'show', 'dami/r1-staged:a.txt'), 'staged');
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
});

test('a caller\'s GIT_DIR reaches neither the new worktree nor the agent, which keeps its other git settings', async () => {
  const other = repo('e2-other');
  const cwd = repo('e2');
  const before = refs(other);
  const envfile = path.join(tmp, 'agent-env.json');
  process.env.GIT_SSH_COMMAND = 'ssh -v';
  const hub = pointedAt(other, () => connect(cwd));
  delete process.env.GIT_SSH_COMMAND;
  await hub.ready;
  const r = await hub.call('team_ask', { to: 'codex', mode: 'write', isolate: true, timeout_minutes: 1, message: `envfile=${envfile}` });
  const run = await finished(hub, r.id).finally(() => hub.close());
  assert.strictEqual(run.status, 'done', run.error);
  assert.strictEqual(refs(other), before);
  assert.strictEqual(git(cwd, 'rev-parse', run.branch), git(cwd, 'rev-parse', 'HEAD'));
  const env = JSON.parse(fs.readFileSync(envfile, 'utf8'));
  assert.deepStrictEqual(Object.keys(env).filter((k) => /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY)$/.test(k)), []);
  assert.strictEqual(env.GIT_SSH_COMMAND, 'ssh -v');
});

test('edits hidden by assume-unchanged or skip-worktree are named, not claimed, and keep their flags', () => {
  const names = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6 é'];
  const flagged = (tree) => git(tree, 'ls-files', '-v').split('\n').filter((l) => !l.startsWith('H'));
  const a = leftover('f1', ({ tree, g, write }) => {
    [...names, 'same', 'gone', 'absent'].forEach((n) => write(n, 'old'));
    g('add', '-A'); g('commit', '-qm', 'files');
    g('update-index', '--assume-unchanged', 'f1', 'f2', 'f3', 'same', 'gone');
    g('update-index', '--skip-worktree', 'f4', 'f5', 'f6 é', 'absent');
    names.forEach((n) => write(n, 'new')); write('same', 'old'); write('wip.txt', 'w');
    fs.rmSync(path.join(tree, 'gone')); fs.rmSync(path.join(tree, 'absent'));
  });
  const flags = flagged(a.tree);
  const saved = a.save();
  assert.strictEqual(git(a.cwd, 'show', 'dami/r1:wip.txt'), 'w');
  assert.match(saved.note, /7 files flagged assume-unchanged or skip-worktree .*not saved.*: f1, f2, f3, f4, f5 and 2 more\./);
  assert.doesNotMatch(saved.note, /same|absent/);
  assert.deepStrictEqual(flagged(a.tree), flags);
  assert.strictEqual(fs.readFileSync(path.join(a.tree, 'f1'), 'utf8'), 'new');

  const b = leftover('f2', ({ g, write }) => { g('update-index', '--skip-worktree', 'a.txt'); write('a.txt', 'new'); });
  const only = b.save();
  assert.ok(!only.salvaged);
  assert.match(only.note, /1 file flagged .*not saved.*: a\.txt\./);
  assert.doesNotMatch(only.note, /unfinished edits are/);

  const c = leftover('f3', ({ g, write }) => { g('update-index', '--assume-unchanged', 'a.txt'); write('wip.txt', 'w'); });
  assert.doesNotMatch(c.save().note, /assume-unchanged/, 'an unedited flagged file is not mentioned');
});

test('an edit of the same size, made in the same second as the staging, is saved', async () => {
  const { cwd, tree, save } = leftover('q1', ({ tree: t, g, write }) => {
    const at = new Date(Math.floor(Date.now() / 1000) * 1000);
    const file = path.join(t, 'a.txt');
    g('config', 'core.trustctime', 'false');
    write('a.txt', 'one!'); fs.utimesSync(file, at, at); g('add', 'a.txt');
    write('a.txt', 'two!'); fs.utimesSync(file, at, at);
    fs.utimesSync(path.join(git(t, 'rev-parse', '--absolute-git-dir'), 'index'), at, at);
  });
  await sleep(1100); // The copy of the index gets a later second.
  save();
  assert.strictEqual(git(cwd, 'show', 'dami/r1:a.txt'), 'two!');
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
});

test('a sparse checkout is saved, and the files it leaves out are not recorded as deleted', () => {
  const { cwd, tree, save } = leftover('sp', ({ tree: t, g, write }) => {
    for (const d of ['in', 'out']) { fs.mkdirSync(path.join(t, d)); write(`${d}/x`, 'old'); write(`${d}/y`, 'old'); }
    g('add', '-A'); g('commit', '-qm', 'dirs');
    g('sparse-checkout', 'set', 'in');
    fs.mkdirSync(path.join(t, 'out'), { recursive: true });
    write('in/x', 'new'); write('out/n', 'new'); write('out/x', 'new');
  });
  const saved = save();
  assert.strictEqual(saved.salvaged, true, saved.note);
  assert.deepStrictEqual(git(cwd, 'show', '--name-status', '--format=', 'dami/r1').split('\n'), ['M\tin/x', 'A\tout/n', 'M\tout/x']);
  assert.strictEqual(git(cwd, 'show', 'dami/r1:out/y'), 'old');
  assert.ok(!fs.existsSync(path.join(tree, 'out', 'y')));
  assert.strictEqual(git(tree, 'status', '--porcelain'), '');
});

test('content inside a submodule or a nested repo is named as left in the folder', () => {
  const lib = repo('lib');
  const withSub = ({ tree, g }) => {
    g('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, 'sub'); g('commit', '-qm', 'sub');
    return path.join(tree, 'sub');
  };
  const a = leftover('m1', (t) => { fs.writeFileSync(path.join(withSub(t), 'a.txt'), 'inner'); t.write('wip.txt', 'w'); });
  const saved = a.save();
  assert.strictEqual(git(a.cwd, 'show', 'dami/r1:wip.txt'), 'w');
  assert.match(saved.note, /submodule.* not saved.*left in that folder: sub\./);
  assert.strictEqual(fs.readFileSync(path.join(a.tree, 'sub', 'a.txt'), 'utf8'), 'inner');

  const b = leftover('m2', (t) => { fs.writeFileSync(path.join(withSub(t), 'new.txt'), 'n'); t.g('config', 'submodule.sub.ignore', 'all'); });
  const only = b.save();
  assert.ok(!only.salvaged);
  assert.match(only.note, /left in that folder: sub\./);

  const c = leftover('m3', (t) => { git(t.cwd, 'clone', '-q', lib, path.join(t.tree, 'deep', 'nested')); });
  assert.match(c.save().note, /left in that folder: deep\/nested\./);

  const d = leftover('m4', (t) => { withSub(t); t.write('wip.txt', 'w'); });
  assert.doesNotMatch(d.save().note, /submodule/, 'a clean submodule is not mentioned');
});

test('a BLOCKED reply longer than the stored part still finishes as failed', async (t) => {
  const hub = connect(repo('b1')); await hub.ready;
  t.after(() => hub.close());
  for (const message of ['please block long-stdout', 'please block long-file']) {
    const r = await hub.call('team_ask', { to: 'codex', message });
    const run = await finished(hub, r.id);
    assert.strictEqual(run.status, 'failed', message);
    assert.match(run.error, /^BLOCKED: no shell here/, message);
    assert.ok(run.reply.length <= 20000, message);
  }
});

test('an agy run ends like any other kind: its group dies, and BLOCKED, errors and long replies are read from its JSON', posixOnly, async () => {
  const cwd = repo('agy');
  const js = path.join(tmp, 'fake-agy.js');
  const pidfile = path.join(tmp, 'agy-pid');
  fs.writeFileSync(js, `
const { spawn } = require('child_process');
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; }).on('end', () => {
  const left = spawn('sleep', ['300'], { stdio: 'ignore' });
  left.unref();
  fs.writeFileSync(${JSON.stringify(pidfile)}, String(left.pid));
  const result = input.includes('case-blocked') ? { status: 'SUCCESS', response: 'BLOCKED: no shell here' }
    : input.includes('case-error') ? { status: 'ERROR', response: 'half done', error: 'quota' }
      : { status: 'SUCCESS', response: 'x'.repeat(200000) + 'the end' };
  process.stdout.write(JSON.stringify(result));
});`);
  const cli = path.join(tmp, 'fake-agy');
  fs.writeFileSync(cli, `#!/bin/sh\nexec node "${js}" "$@"\n`, { mode: 0o755 });
  const hub = connect(cwd, { DAMI_CLI_AGY: cli }); await hub.ready;
  const end = async (message) => {
    const r = await hub.call('team_ask', { to: 'agy', timeout_minutes: 1, message });
    const run = await finished(hub, r.id);
    assert.ok(await until(() => dead(Number(fs.readFileSync(pidfile, 'utf8'))), 5), `grandchild of ${message} must be dead`);
    return run;
  };
  try {
    const no = await end('case-blocked');
    assert.deepStrictEqual([no.status, no.error, no.reply], ['failed', 'BLOCKED: no shell here', 'BLOCKED: no shell here']);
    const bad = await end('case-error');
    assert.deepStrictEqual([bad.status, bad.error, bad.reply], ['failed', 'agy ended ERROR: quota', 'half done']);
    const long = await end('case-long');
    assert.strictEqual(long.status, 'done', long.error);
    assert.strictEqual(long.reply.length, 20000);
    assert.match(long.reply, /xthe end$/);
  } finally { hub.close(); }
});

test('a long BLOCKED reply from a remote host finishes as failed', posixOnly, async () => {
  const home = path.join(tmp, 'remote-home');
  fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '#!/bin/sh\ncat > /dev/null\nprintf "BLOCKED: no shell here "\nhead -c 70000 /dev/zero | tr "\\\\0" x\n', { mode: 0o755 });
  const ssh = path.join(tmp, 'fake-ssh.js');
  fs.writeFileSync(ssh, `
const args = process.argv.slice(2);
let i = 0;
while (args[i] && args[i].startsWith('-')) i += args[i] === '-T' ? 1 : 2;
const r = require('child_process').spawnSync('/bin/bash', ['-c', args.slice(i + 1).join(' ')], {
  stdio: 'inherit', cwd: ${JSON.stringify(home)}, env: { ...process.env, HOME: ${JSON.stringify(home)}, PATH: '/usr/bin:/bin' },
});
process.exit(r.status === null ? 1 : r.status);`);
  process.env.DAMI_SSH = ssh;
  const hub = connect(repo('b2'));
  delete process.env.DAMI_SSH;
  await hub.ready;
  const added = await hub.call('team_host', { action: 'add', name: 'box', ssh: 'box' });
  assert.ok(!added.error, added.error);
  const r = await hub.call('team_ask', { to: 'claude', host: 'box', message: 'look around' });
  const run = await finished(hub, r.id).finally(() => hub.close());
  assert.strictEqual(run.status, 'failed');
  assert.match(run.error, /^BLOCKED: no shell here/);
});
