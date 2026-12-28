// All in temp repos with a temp hub folder. Nothing here touches the real ~/.dami.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dami-clean-')));
process.env.DAMI_HUB_DIR = path.join(tmp, 'hub');
// Before anything runs git: an inherited GIT_DIR, GIT_INDEX_FILE and the like would send the fixtures into the caller's repo.
for (const name of Object.keys(process.env)) if (/^GIT_/i.test(name) && name !== 'GIT_EXEC_PATH') delete process.env[name];
const live = require('../mcp/cleanup');

// What this machine runs and mounts must not decide the eligibility tests, so they get a quiet
// process table and a plain mount table. LIVE as options asks the real machine instead (Linux only).
const LINUX = process.platform === 'linux';
const LIVE = { procs: undefined, mounts: undefined };
const QUIET = {
  procs: { me: 1000, pids: () => [String(process.pid)], cwd: () => '/', fds: () => [], uids: () => [1000], kernel: () => false },
  mounts: () => '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw\n',
};
const cleanup = {
  ...live,
  inspect: (p, opts) => live.inspect(p, { ...QUIET, ...opts }),
  clean: (opts) => live.clean({ ...QUIET, ...opts }),
  sweepNow: (hub, opts) => live.sweepNow(hub, { ...QUIET, ...opts }),
  remove: (info, opts) => live.remove(info, { ...QUIET, ...opts }),
  deleteRebuildable: (info, opts) => live.deleteRebuildable(info, { ...QUIET, ...opts }),
};

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
let n = 0;
function repo() {
  const dir = path.join(tmp, `repo${n += 1}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.env\ndata.db\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
// A linked tree on its own branch; backdated so the 24 h rule passes unless a test wants it fresh.
function tree(r, name = `t${n += 1}`, { old = true } = {}) {
  const p = path.join(tmp, `${path.basename(r)}-${name}`);
  git(r, 'worktree', 'add', '-q', '-b', `b-${name}`, p);
  if (old) backdate(r, p);
  return p;
}
function backdate(r, p) {
  const gd = git(p, 'rev-parse', '--path-format=absolute', '--git-dir');
  const t = new Date(Date.now() - 72 * 3600000);
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) { fs.lutimesSync(f, t, t); continue; }
      if (e.isDirectory()) walk(f);
      fs.utimesSync(f, t, t);
    }
  };
  walk(p);
  for (const f of [p, path.join(p, '.git'), path.join(gd, 'HEAD'), path.join(gd, 'index'), path.join(gd, 'logs', 'HEAD')]) {
    try { fs.utimesSync(f, t, t); } catch { /* absent */ }
  }
}
const ok = (p, opts = {}) => cleanup.inspect(p, { size: false, ...opts });
const keeps = (p, re, opts) => {
  const r = ok(p, opts);
  assert.strictEqual(r.remove, false, `expected keep, got ${r.reason}`);
  assert.match(r.reason, re);
};

test('a clean, old, finished tree may go', () => {
  const r = repo();
  const t = tree(r);
  assert.strictEqual(ok(t).remove, true);
  assert.strictEqual(ok(t, { run: { status: 'done' } }).remove, true);
});

test('keep: main checkout, plain folder, missing folder', () => {
  const r = repo();
  keeps(r, /main checkout/);
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  keeps(plain, /not a git worktree/);
  keeps(path.join(tmp, 'nope'), /not a folder/);
});

test('keep: a subfolder of a worktree is not a worktree root', () => {
  const r = repo();
  const t = tree(r);
  fs.mkdirSync(path.join(t, 'sub'));
  keeps(path.join(t, 'sub'), /not a git worktree root/);
});

test('keep: run still running, or in an unknown state', () => {
  const t = tree(repo());
  keeps(t, /still running/, { run: { status: 'running', started: Date.now() } });
  keeps(t, /run is weird/, { run: { status: 'weird' } });
  for (const status of ['done', 'failed', 'timed-out', 'stopped']) assert.strictEqual(ok(t, { run: { status } }).remove, true, status);
});

test('keep: locked', () => {
  const r = repo();
  const t = tree(r);
  git(r, 'worktree', 'lock', t);
  keeps(t, /locked/);
});

test('keep: modified, staged or untracked files', () => {
  const r = repo();
  const a = tree(r);
  fs.writeFileSync(path.join(a, 'a.txt'), 'changed');
  backdate(r, a);
  keeps(a, /uncommitted/);
  const b = tree(r);
  fs.writeFileSync(path.join(b, 'new.txt'), 'x');
  git(b, 'add', 'new.txt');
  backdate(r, b);
  keeps(b, /uncommitted/);
  const c = tree(r);
  fs.writeFileSync(path.join(c, 'loose.txt'), 'x');
  backdate(r, c);
  keeps(c, /uncommitted/);
});

test('keep: an ignored .env or data file, but rebuildable folders do not count', () => {
  const r = repo();
  const a = tree(r);
  fs.writeFileSync(path.join(a, '.env'), 'SECRET=1');
  backdate(r, a);
  keeps(a, /ignored file kept: \.env/);
  const b = tree(r);
  fs.writeFileSync(path.join(b, 'data.db'), 'x');
  backdate(r, b);
  keeps(b, /ignored file kept: data\.db/);
  const c = tree(r);
  fs.mkdirSync(path.join(c, 'node_modules'));
  fs.writeFileSync(path.join(c, 'node_modules', 'x.js'), 'x');
  backdate(r, c);
  const info = ok(c);
  assert.strictEqual(info.remove, true);
  assert.deepStrictEqual(info.rebuild, ['node_modules']);
});

test('ignored next-env.d.ts and *.tsbuildinfo do not keep a tree, but .env beside them does; tracked ones are judged as before', () => {
  const r = repo();
  fs.appendFileSync(path.join(r, '.gitignore'), 'next-env.d.ts\n*.tsbuildinfo\n');
  git(r, 'commit', '-q', '-am', 'ignore');
  const a = tree(r);
  fs.writeFileSync(path.join(a, 'next-env.d.ts'), 'x');
  fs.writeFileSync(path.join(a, 'app.tsbuildinfo'), 'x');
  backdate(r, a);
  assert.strictEqual(ok(a).remove, true);
  fs.writeFileSync(path.join(a, '.env'), 'S=1');
  backdate(r, a);
  keeps(a, /ignored file kept: \.env/);
  const b = tree(r);
  fs.writeFileSync(path.join(b, 'x.tsbuildinfo.bak'), 'x');
  backdate(r, b);
  keeps(b, /uncommitted/); // Not ignored, so judged as untracked.
});

test('a running run counts as final only when runAlive says dead and its pid is dead', () => {
  const t = tree(repo());
  const past = Date.now() - 72 * 3600000;
  const dead = { status: 'running', started: past, timeoutMinutes: 15 };
  assert.strictEqual(ok(t, { run: dead }).remove, true);
  assert.strictEqual(ok(t, { run: { ...dead, pid: 2 ** 22 + 12345 } }).remove, true);
  keeps(t, /still running/, { run: { ...dead, pid: process.pid } });
  keeps(t, /still running/, { run: { status: 'running', started: Date.now(), timeoutMinutes: 15 } });
});

test('keep: merge, cherry-pick and rebase in progress', () => {
  const r = repo();
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply']) {
    const t = tree(r);
    const gd = git(t, 'rev-parse', '--path-format=absolute', '--git-dir');
    if (marker.startsWith('rebase')) fs.mkdirSync(path.join(gd, marker));
    else fs.writeFileSync(path.join(gd, marker), git(t, 'rev-parse', 'HEAD'));
    keeps(t, /in progress/);
  }
});

test('keep: detached HEAD with a commit no other ref has; allow one another ref holds', () => {
  const r = repo();
  const a = tree(r);
  git(a, 'checkout', '-q', '--detach');
  fs.writeFileSync(path.join(a, 'w.txt'), 'w');
  git(a, 'add', 'w.txt');
  git(a, 'commit', '-q', '-m', 'lonely');
  backdate(r, a);
  keeps(a, /detached HEAD/);
  const b = tree(r);
  git(b, 'checkout', '-q', '--detach');
  backdate(r, b);
  assert.strictEqual(ok(b).remove, true);
});

test('keep: a process has its cwd inside (Linux)', { skip: !LINUX }, () => {
  const t = tree(repo());
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { cwd: t, stdio: 'ignore' });
  try {
    keeps(t, /process is using/, LIVE);
  } finally { child.kill(); }
});

// Makes this process look like it runs where there is no /proc, on macOS or on Linux.
function without({ platform = process.platform, proc = false }, body) {
  const was = Object.getOwnPropertyDescriptor(process, 'platform');
  const gone = (p) => !proc && (p === '/proc' || p.startsWith('/proc/'));
  Object.defineProperty(process, 'platform', { ...was, value: platform });
  try {
    return stubFs('readdirSync', gone, fail('ENOENT'), () => stubFs('readFileSync', gone, fail('ENOENT'), body));
  } finally { Object.defineProperty(process, 'platform', was); }
}

test('keep, by hand too: no process table', () => {
  const r = repo();
  const { root, t } = soloHub(r);
  put(t, 'node_modules/x.js');
  backdate(r, t);
  const noProcs = { ...LIVE, mounts: QUIET.mounts };
  const none = (body) => stubFs('readdirSync', (p) => p === '/proc', fail('ENOENT'), body);
  none(() => {
    keeps(t, /cannot check running processes/, { ...noProcs, manual: true });
    const [row] = live.clean({ apply: true, root, ...noProcs }).rows;
    assert.match(row.info.reason, /cannot check running processes/);
    assert.strictEqual(row.result, null);
    fs.writeFileSync(path.join(t, 'a.txt'), 'edited');
    backdate(r, t);
    live.clean({ apply: true, root, ...noProcs });
  });
  assert.ok(fs.existsSync(path.join(t, 'node_modules', 'x.js')), 'slimmed without a process check');
});

test('keep: no mount table on this platform; nothing is removed or slimmed', () => {
  const r = repo();
  const { root, t } = soloHub(r);
  put(t, 'node_modules/x.js');
  backdate(r, t);
  const noMounts = { ...LIVE, procs: QUIET.procs };
  const info = ok(t);
  assert.strictEqual(info.remove, true);
  without({ platform: 'darwin', proc: true }, () => {
    keeps(t, /cannot check mounts/, noMounts);
    const [row] = live.clean({ apply: true, root, ...noMounts }).rows;
    assert.match(row.info.reason, /cannot check mounts/);
    assert.match(live.remove(info).error, /cannot check mounts/);
    assert.throws(() => live.deleteRebuildable(info), /cannot check mounts/);
  });
  assert.ok(fs.existsSync(path.join(t, 'node_modules', 'x.js')));
});

test('where there is no /proc the sweep removes nothing', () => {
  const { root, hub, t } = soloHub(repo());
  without({ platform: 'darwin' }, () => {
    assert.strictEqual(live.sweepNow(hub).removed, 0);
    assert.match(live.clean({ root }).blocked, /cannot check/);
  });
  assert.ok(fs.existsSync(t));
  assert.strictEqual(cleanup.clean({ root }).blocked, null);
});

test('keep: active within the hours window; --hours moves it', () => {
  const r = repo();
  const t = tree(r, undefined, { old: false });
  keeps(t, /active/);
  assert.strictEqual(ok(t, { hours: 0 }).remove, true);
  const old = tree(r);
  keeps(old, /active/, { hours: 200 });
});

test('keep: any error', () => {
  const t = tree(repo());
  const r = cleanup.inspect(t, { run: { get status() { throw new Error('boom'); } } });
  assert.strictEqual(r.remove, false);
  assert.match(r.reason, /error: boom/);
});

test('removes a clean tree, keeps its unmerged branch and commits', () => {
  const r = repo();
  const t = tree(r);
  fs.writeFileSync(path.join(t, 'work.txt'), 'w');
  git(t, 'add', 'work.txt');
  git(t, 'commit', '-q', '-m', 'work');
  const sha = git(t, 'rev-parse', 'HEAD');
  backdate(r, t);
  const info = ok(t);
  const res = cleanup.remove(info);
  assert.strictEqual(res.removed, true);
  assert.strictEqual(res.branchDeleted, false);
  assert.ok(!fs.existsSync(t));
  assert.strictEqual(git(r, 'rev-parse', `b-${path.basename(t).split('-').pop()}`), sha);
  assert.ok(!git(r, 'worktree', 'list').includes(t));
});

test('removes a tree with a node_modules folder', () => {
  const r = repo();
  const t = tree(r);
  fs.mkdirSync(path.join(t, 'node_modules', 'p'), { recursive: true });
  fs.writeFileSync(path.join(t, 'node_modules', 'p', 'i.js'), 'x');
  backdate(r, t);
  const res = cleanup.remove(ok(t));
  assert.strictEqual(res.removed, true, res.error);
  assert.ok(!fs.existsSync(t));
});

test('deletes a branch only when its commits are already in another branch', () => {
  const r = repo();
  const merged = tree(r, 'merged'); // Same commit as main: contained.
  const res = cleanup.remove(ok(merged));
  assert.strictEqual(res.branchDeleted, true);
  assert.strictEqual(spawnSync('git', ['-C', r, 'rev-parse', '--verify', '-q', 'b-merged'], { env: ENV }).status, 1);
});

test('a symlinked node_modules is kept and its target is never touched', () => {
  const r = repo();
  const t = tree(r);
  const outside = path.join(tmp, 'outside-deps');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
  fs.symlinkSync(outside, path.join(t, 'node_modules'));
  backdate(r, t);
  keeps(t, /ignored file kept/);
  assert.ok(fs.existsSync(path.join(outside, 'precious.txt')));
});

test('a refused removal never follows a symlink', () => {
  const r = repo();
  const t = tree(r);
  const outside = path.join(tmp, 'outside-2');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
  fs.symlinkSync(outside, path.join(t, 'node_modules'));
  // A forged verdict that lists the link as rebuildable, with git unable to remove the tree (dirty).
  fs.writeFileSync(path.join(t, 'dirty.txt'), 'x');
  const info = { remove: true, tree: t, main: r, branch: null, rebuild: ['node_modules'] };
  const res = cleanup.remove(info);
  assert.strictEqual(res.removed, false);
  assert.ok(fs.existsSync(path.join(outside, 'precious.txt')));
  assert.ok(fs.existsSync(t));
});

function hubWith(statuses) {
  const hub = path.join(process.env.DAMI_HUB_DIR, `h${n += 1}`);
  fs.mkdirSync(path.join(hub, 'worktrees'), { recursive: true });
  const runs = {};
  for (const [id, status] of Object.entries(statuses)) runs[id] = { status, started: status === 'running' ? Date.now() : 1, ended: 2 };
  fs.writeFileSync(path.join(hub, 'state.json'), JSON.stringify({ runs }));
  return hub;
}
function hubTree(r, hub, id) {
  const p = path.join(hub, 'worktrees', id);
  git(r, 'worktree', 'add', '-q', '-b', `dami/${path.basename(hub)}-${id}`, p);
  backdate(r, p);
  return p;
}

test('dry run removes nothing and lists hub trees and .claude/worktrees', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done', r2: 'running' });
  const a = hubTree(r, hub, 'r1');
  const b = hubTree(r, hub, 'r2');
  const c = path.join(r, '.claude', 'worktrees', 'old');
  fs.mkdirSync(path.dirname(c), { recursive: true });
  git(r, 'worktree', 'add', '-q', '-b', 'claude-old', c);
  backdate(r, c);
  const out = cleanup.clean({ apply: false, root: process.env.DAMI_HUB_DIR, repo: r });
  const by = Object.fromEntries(out.rows.map((x) => [x.item.tree, x]));
  assert.strictEqual(by[a].info.remove, true);
  assert.strictEqual(by[b].info.remove, false);
  assert.strictEqual(by[c].item.source, '.claude/worktrees');
  assert.ok(out.removable > 0 && out.total >= out.removable);
  for (const p of [a, b, c]) assert.ok(fs.existsSync(p), 'dry run removed ' + p);
});

test('--apply removes the removable and frees bytes', () => {
  const r = repo();
  const hub = hubWith({ r1: 'failed', r2: 'running' });
  const a = hubTree(r, hub, 'r1');
  const b = hubTree(r, hub, 'r2');
  const out = cleanup.clean({ apply: true, root: process.env.DAMI_HUB_DIR });
  assert.ok(!fs.existsSync(a));
  assert.ok(fs.existsSync(b));
  assert.ok(out.freed > 0);
});

test('the sweep removes this hub\'s finished trees, never .claude/worktrees, and runs once an hour', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done', r2: 'running' });
  const a = hubTree(r, hub, 'r1');
  const b = hubTree(r, hub, 'r2');
  const c = path.join(r, '.claude', 'worktrees', 'old');
  fs.mkdirSync(path.dirname(c), { recursive: true });
  git(r, 'worktree', 'add', '-q', '-b', 'claude-old2', c);
  backdate(r, c);
  const first = cleanup.sweepNow(hub);
  assert.strictEqual(first.removed, 1);
  assert.ok(!fs.existsSync(a));
  assert.ok(fs.existsSync(b));
  assert.ok(fs.existsSync(c), 'sweep touched .claude/worktrees');
  const calls = [];
  const stub = (...a) => { calls.push(a); return { on() {}, unref() {} }; };
  assert.strictEqual(cleanup.sweep(hub, { spawnFn: stub }).ran, true);
  assert.strictEqual(cleanup.sweep(hub, { spawnFn: stub }).ran, false, 'second sweep within the hour');
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0][1].slice(1), ['--sweep', hub]);
  assert.strictEqual(calls[0][2].detached, true);
});

test('the sweep keeps the folder of a queued or starting run, and takes it once the run is stopped', () => {
  const r = repo();
  const hub = hubWith({ r1: 'running', r2: 'running' });
  const file = path.join(hub, 'state.json');
  const trees = ['r1', 'r2'].map((id) => hubTree(r, hub, id));
  const set = (fields) => {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    ['queued', 'starting'].forEach((phase, i) => {
      // As ask stores it: no cwd, start time or pid yet.
      state.runs[`r${i + 1}`] = { kind: 'codex', cwd: null, isolate: true, status: 'running', phase, submitted: Date.now(), deadline: Date.now() + 60000, timeoutMinutes: 15, ...fields };
    });
    fs.writeFileSync(file, JSON.stringify(state));
  };
  set({});
  assert.strictEqual(cleanup.sweepNow(hub).removed, 0);
  for (const t of trees) assert.ok(fs.existsSync(t), t);
  set({ status: 'stopped' });
  assert.strictEqual(cleanup.sweepNow(hub).removed, 2);
});

test('DAMI_KEEP_TREES=1 turns the sweep off', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done' });
  const a = hubTree(r, hub, 'r1');
  const calls = [];
  const out = cleanup.sweep(hub, { env: { DAMI_KEEP_TREES: '1' }, spawnFn: (...a) => { calls.push(a); } });
  assert.strictEqual(out.ran, false);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(cleanup.sweepNow(hub, { env: { DAMI_KEEP_TREES: '1' } }).ran, false);
  assert.ok(fs.existsSync(a));
});

test('the sweep stops at its time budget and never throws', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done' });
  const a = hubTree(r, hub, 'r1');
  assert.strictEqual(cleanup.sweepNow(hub, { budgetMs: -1 }).removed, 0);
  assert.ok(fs.existsSync(a));
  assert.doesNotThrow(() => cleanup.sweepNow(path.join(tmp, 'no-such-hub')));
  assert.doesNotThrow(() => cleanup.sweep(path.join(tmp, 'no-such-hub'), { spawnFn: () => { throw new Error('no spawn'); } }));
});

for (const queue of ['1', '0']) test(`a sweep that throws does not fail the ask (DAMI_QUEUE=${queue})`, () => {
  const r = repo();
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\ncat >/dev/null\necho hi\n', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, HOST: process.env.DAMI_HOST_CHECK, QUEUE: process.env.DAMI_QUEUE };
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.DAMI_HOST_CHECK = '0';
  process.env.DAMI_QUEUE = queue;
  const real = live.sweep;
  let sweeps = 0;
  live.sweep = () => { sweeps += 1; throw new Error('sweep exploded'); };
  try {
    const { handlers } = require('../mcp/tools');
    const { hubDir } = require('../mcp/store');
    const view = handlers.team_ask({ dir: hubDir(r), me: { name: 'me' }, cwd: r }, { to: 'codex', mode: 'write', isolate: true, message: 'hi' });
    assert.strictEqual(view.status, 'running');
    assert.strictEqual(sweeps, 1);
    // A queued run makes its worktree when its turn comes.
    if (queue === '0') assert.ok(fs.existsSync(view.folder));
  } finally {
    live.sweep = real;
    if (saved.QUEUE === undefined) delete process.env.DAMI_QUEUE; else process.env.DAMI_QUEUE = saved.QUEUE;
    process.env.PATH = saved.PATH;
    if (saved.HOST === undefined) delete process.env.DAMI_HOST_CHECK; else process.env.DAMI_HOST_CHECK = saved.HOST;
  }
});

function dirty(r, name, opts) {
  const t = tree(r, name);
  fs.mkdirSync(path.join(t, 'node_modules'));
  fs.writeFileSync(path.join(t, 'node_modules', 'x.js'), 'x');
  fs.writeFileSync(path.join(t, '.env'), 'S=1');
  fs.writeFileSync(path.join(t, 'a.txt'), 'edited');
  backdate(r, t);
  return t;
}

test('slim: dry run changes nothing; --apply drops node_modules and keeps edits, .env and branch', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done' });
  const t = hubTree(r, hub, 'r1');
  fs.mkdirSync(path.join(t, 'node_modules'));
  fs.writeFileSync(path.join(t, 'node_modules', 'x.js'), 'x'.repeat(5000));
  fs.writeFileSync(path.join(t, '.env'), 'S=1');
  fs.writeFileSync(path.join(t, 'a.txt'), 'edited');
  backdate(r, t);
  const info = ok(t, { run: { status: 'done' } });
  assert.strictEqual(info.remove, false);
  assert.strictEqual(info.slim, true);
  assert.deepStrictEqual(info.rebuild, ['node_modules']);
  const dry = cleanup.clean({ apply: false, root: process.env.DAMI_HUB_DIR });
  assert.ok(dry.slimmable > 0);
  assert.ok(fs.existsSync(path.join(t, 'node_modules')), 'dry run slimmed');
  const out = cleanup.clean({ apply: true, root: process.env.DAMI_HUB_DIR });
  assert.ok(out.freed > 0);
  assert.ok(!fs.existsSync(path.join(t, 'node_modules')));
  assert.strictEqual(fs.readFileSync(path.join(t, 'a.txt'), 'utf8'), 'edited');
  assert.strictEqual(fs.readFileSync(path.join(t, '.env'), 'utf8'), 'S=1');
  assert.ok(git(r, 'branch', '--list', `dami/${path.basename(hub)}-r1`));
});

test('slim: a tracked dist stays; a symlinked node_modules stays', () => {
  const r = repo();
  fs.mkdirSync(path.join(r, 'dist'));
  fs.writeFileSync(path.join(r, 'dist', 'k.js'), 'k');
  git(r, 'add', '-f', 'dist');
  git(r, 'commit', '-q', '-m', 'dist');
  const t = tree(r);
  fs.writeFileSync(path.join(t, 'dist', 'k.js'), 'changed'); // dirty, so the tree is kept
  backdate(r, t);
  const a = ok(t);
  assert.ok(!a.slim, 'tracked dist must not be slimmed');
  const t2 = tree(r);
  const outside = path.join(tmp, 'outside-3');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(t2, 'node_modules'));
  fs.writeFileSync(path.join(t2, 'a.txt'), 'edit');
  backdate(r, t2);
  assert.ok(!ok(t2).slim);
});

test('slim: an active tree, a live run and an in-progress merge are not slimmed', () => {
  const r = repo();
  const live = dirty(r);
  assert.ok(!ok(live, { run: { status: 'running', started: Date.now() } }).slim);
  const fresh = dirty(r);
  fs.utimesSync(fresh, new Date(), new Date());
  assert.ok(!ok(fresh).slim);
  const merging = dirty(r);
  const gd = git(merging, 'rev-parse', '--path-format=absolute', '--git-dir');
  fs.writeFileSync(path.join(gd, 'MERGE_HEAD'), git(merging, 'rev-parse', 'HEAD'));
  assert.ok(!ok(merging).slim);
  const locked = dirty(r);
  git(r, 'worktree', 'lock', locked);
  assert.ok(!ok(locked).slim);
});

test('slim: the automatic sweep never slims', () => {
  const r = repo();
  const hub = hubWith({ r1: 'done' });
  const t = hubTree(r, hub, 'r1');
  fs.mkdirSync(path.join(t, 'node_modules'));
  fs.writeFileSync(path.join(t, 'a.txt'), 'edited');
  backdate(r, t);
  assert.ok(ok(t).slim);
  cleanup.sweepNow(hub);
  assert.ok(fs.existsSync(path.join(t, 'node_modules')));
  assert.ok(fs.existsSync(t));
});

test('size: du gives the whole number, the walk says partial, and slim folders are not counted twice', () => {
  const r = repo();
  const t = tree(r);
  fs.mkdirSync(path.join(t, 'node_modules'));
  for (let i = 0; i < 30; i += 1) fs.writeFileSync(path.join(t, 'node_modules', `f${i}`), 'x'.repeat(20000));
  const whole = cleanup.measure(t);
  const slim = cleanup.measure(t, ['node_modules']);
  assert.strictEqual(whole.partial, false);
  assert.ok(slim.slimBytes >= 30 * 20000);
  assert.strictEqual(slim.bytes, whole.bytes, 'the slim split must add up to the whole');
  const walked = cleanup.measure(t, ['node_modules'], { walk: true });
  assert.strictEqual(walked.partial, false);
  assert.ok(walked.slimBytes >= 30 * 20000);
  assert.ok(Math.abs(walked.bytes - slim.bytes) < 64 * 1024, `walk ${walked.bytes} vs du ${slim.bytes}`);
  const cut = cleanup.measure(t, [], { walk: true, walkMs: -1 });
  assert.strictEqual(cut.partial, true);
  assert.strictEqual(ok(t).partial === undefined || ok(t).partial === false, true);
  const info = cleanup.inspect(t, { hours: 0 });
  assert.strictEqual(info.partial, false);
  assert.ok(info.bytes >= 30 * 20000);
});

test('activity: a nested file edited just now keeps an otherwise idle dirty tree', () => {
  const r = repo();
  const t = dirty(r, 'nest');
  fs.mkdirSync(path.join(t, 'deep'));
  fs.writeFileSync(path.join(t, 'deep', 'wip.txt'), 'w');
  const old = new Date(Date.now() - 72 * 3600000);
  fs.utimesSync(path.join(t, 'deep'), old, old);
  backdate(r, t);
  assert.ok(ok(t).slim, 'with the whole tree old it can be slimmed');
  fs.utimesSync(path.join(t, 'deep', 'wip.txt'), new Date(), new Date());
  const a = ok(t);
  assert.ok(!a.slim && !a.remove);
  assert.match(a.reason, /active/);
  // a modified tracked file and an ignored data file count too
  const t2 = dirty(r, 'edit');
  fs.utimesSync(path.join(t2, 'a.txt'), new Date(), new Date());
  assert.match(ok(t2).reason, /active/);
  const t3 = dirty(r, 'envf');
  fs.utimesSync(path.join(t3, '.env'), new Date(), new Date());
  assert.match(ok(t3).reason, /active/);
});

test('activity: a file edited deep in an untracked folder keeps the tree; its rebuildable folders are not walked', () => {
  const r = repo();
  const { root, t } = soloHub(r);
  put(t, 'deep/one/two/edit.txt');
  put(t, 'deep/node_modules/x.js');
  for (let i = 0; i < 2100; i += 1) fs.writeFileSync(path.join(t, 'deep', 'node_modules', `f${i}`), '');
  backdate(r, t);
  assert.deepStrictEqual(ok(t).rebuild, ['deep/node_modules'], 'all old: it can be slimmed');
  fs.utimesSync(path.join(t, 'deep', 'one', 'two', 'edit.txt'), new Date(), new Date());
  assert.match(ok(t).reason, /^active 0\.0 h/);
  cleanup.clean({ apply: true, root });
  assert.ok(fs.existsSync(path.join(t, 'deep', 'node_modules', 'x.js')), 'slimmed while being worked in');
});

test('activity: a check that cannot finish keeps the tree unslimmed', () => {
  const r = repo();
  const t = dirty(r, 'unfinished');
  put(t, 'deep/one/two/old.txt');
  backdate(r, t);
  assert.ok(ok(t).slim);
  const stuck = (why, opts) => { const i = ok(t, opts); assert.ok(!i.slim && !i.remove); assert.match(i.reason, why); };
  stuck(/activity not fully checked/, { activityMs: -1 });
  const at = path.join(t, 'deep', 'one', 'two');
  stubFs('readdirSync', (p) => p === at, fail('EACCES'), () => stuck(/activity not fully checked/));
  stubFs('lstatSync', (p) => p === path.join(at, 'old.txt'), fail('EIO'), () => stuck(/activity not fully checked/));
  for (let i = 0; i < 2100; i += 1) fs.writeFileSync(path.join(at, `f${i}`), '');
  backdate(r, t);
  stuck(/more than 2000/);
});

test('activity: more than 2000 changed paths count as active', () => {
  const r = repo();
  const t = tree(r, 'many');
  fs.mkdirSync(path.join(t, 'm'));
  for (let i = 0; i < 2100; i += 1) fs.writeFileSync(path.join(t, 'm', `f${i}`), '');
  backdate(r, t);
  const old = new Date(Date.now() - 72 * 3600000);
  for (const f of fs.readdirSync(path.join(t, 'm'))) fs.utimesSync(path.join(t, 'm', f), old, old);
  fs.utimesSync(path.join(t, 'm'), old, old);
  assert.match(ok(t).reason, /more than 2000/);
});

test('the sweep: the ask only spawns; a detached child removes later (Linux)', { skip: !LINUX }, async (ctx) => {
  if (live.treeInUse(path.join(tmp, 'nobody')) !== 'no') return ctx.skip('a process of ours cannot be read here');
  const r = repo();
  const hub = hubWith({ r1: 'done' });
  const a = hubTree(r, hub, 'r1');
  const t0 = Date.now();
  const out = cleanup.sweep(hub);
  assert.strictEqual(out.ran, true);
  assert.ok(Date.now() - t0 < 1000, 'sweep blocked');
  const end = Date.now() + 30000;
  while (fs.existsSync(a) && Date.now() < end) await new Promise((res) => setTimeout(res, 200));
  assert.ok(!fs.existsSync(a), 'child did not remove the tree');
});

test('the sweep keeps a tree being created now, even before the hub state knows it', () => {
  const r = repo();
  const hub = hubWith({});
  const p = path.join(hub, 'worktrees', 'newborn');
  git(r, 'worktree', 'add', '-q', '-b', 'dami/newborn', p); // fresh, not backdated, no run in state
  const state = path.join(hub, 'state.json');
  const before = fs.readFileSync(state, 'utf8');
  assert.strictEqual(cleanup.sweepNow(hub).removed, 0);
  assert.ok(fs.existsSync(p), 'fresh tree was removed');
  const half = path.join(hub, 'worktrees', 'half'); // folder exists, git has not registered it yet
  fs.mkdirSync(half);
  assert.strictEqual(cleanup.sweepNow(hub).removed, 0);
  assert.ok(fs.existsSync(half));
  assert.strictEqual(fs.readFileSync(state, 'utf8'), before, 'the sweep wrote hub state');
  assert.ok(!fs.existsSync(path.join(hub, 'state.json.lock')));
});

// Data-loss guards. ignoring() makes a repo that ignores the given names and tracks the given files.
function ignoring(ignored, tracked = {}) {
  const r = repo();
  fs.appendFileSync(path.join(r, '.gitignore'), `${ignored.join('\n')}\n`);
  for (const [f, body] of Object.entries(tracked)) put(r, f, body);
  git(r, 'add', '.');
  git(r, 'commit', '-q', '-m', 'setup');
  return r;
}
function put(dir, rel, body = 'x') {
  const p = path.join(dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
}
// A one-tree hub, so clean() sees only this tree.
function soloHub(r) {
  const root = path.join(tmp, `solo${n += 1}`);
  const hub = path.join(root, 'h');
  fs.mkdirSync(path.join(hub, 'worktrees'), { recursive: true });
  fs.writeFileSync(path.join(hub, 'state.json'), JSON.stringify({ runs: { r1: { status: 'done', started: 1, ended: 2 } } }));
  return { root, hub, t: hubTree(r, hub, 'r1') };
}
// Makes one fs call fail or answer differently for the paths `match` picks.
function stubFs(name, match, answer, body) {
  const orig = fs[name];
  fs[name] = (p, ...a) => (match(String(p)) ? answer(p) : orig(p, ...a));
  try { return body(); } finally { fs[name] = orig; }
}
const fail = (code) => () => { throw Object.assign(new Error(code), { code }); };

test('keep: edits hidden by assume-unchanged or skip-worktree; an absent sparse file passes', () => {
  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    const r = repo();
    const { root, t } = soloHub(r);
    git(t, 'update-index', flag, 'a.txt');
    fs.writeFileSync(path.join(t, 'a.txt'), 'hidden edit');
    backdate(r, t);
    keeps(t, /hidden from git status: a\.txt/);
    cleanup.clean({ apply: true, root });
    assert.strictEqual(fs.readFileSync(path.join(t, 'a.txt'), 'utf8'), 'hidden edit');
  }
  const r = repo();
  const t = tree(r);
  git(t, 'update-index', '--skip-worktree', 'a.txt');
  fs.unlinkSync(path.join(t, 'a.txt'));
  backdate(r, t);
  assert.strictEqual(ok(t).remove, true);
});

test('GIT_INDEX_FILE in the environment does not hide the tree\'s own index', () => {
  const r = repo();
  const t = tree(r);
  git(t, 'update-index', '--skip-worktree', 'a.txt');
  backdate(r, t);
  process.env.GIT_INDEX_FILE = path.join(r, '.git', 'index');
  try { keeps(t, /hidden from git status/); } finally { delete process.env.GIT_INDEX_FILE; }
});

test('an inherited object store does not hide a commit only the reflog has', () => {
  const r = repo();
  const { root, t } = soloHub(r);
  const objects = path.join(tmp, `objects${n += 1}`);
  fs.cpSync(path.join(r, '.git', 'objects'), objects, { recursive: true });
  git(t, 'commit', '-q', '--allow-empty', '-m', 'lost');
  git(t, 'reset', '-q', '--hard', 'HEAD~1');
  backdate(r, t);
  process.env.GIT_OBJECT_DIRECTORY = objects;
  try {
    keeps(t, /only its reflog has/);
    cleanup.clean({ apply: true, root });
  } finally { delete process.env.GIT_OBJECT_DIRECTORY; }
  assert.ok(fs.existsSync(t));
});

test('git child processes get none of the caller\'s repo overrides', () => {
  const bad = { GIT_DIR: 'x', GIT_OBJECT_DIRECTORY: 'x', GIT_ALTERNATE_OBJECT_DIRECTORIES: 'x', GIT_SHALLOW_FILE: 'x', GIT_GRAFT_FILE: 'x', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true', GIT_REPLACE_REF_BASE: 'x', GIT_CEILING_DIRECTORIES: 'x' };
  const good = { PATH: '/bin', GIT_EXEC_PATH: '/g', GIT_CONFIG_GLOBAL: '/c' };
  assert.deepStrictEqual(live.gitEnv({ ...bad, ...good }), good);
  const known = spawnSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8', env: ENV }).stdout.trim().split('\n');
  assert.ok(known.includes('GIT_OBJECT_DIRECTORY'));
  assert.deepStrictEqual(live.gitEnv(Object.fromEntries(known.map((k) => [k, 'x']))), {});
});

// The real command, with its own home and hub folder.
const cli = (cwd, { node = [], env = {}, args = [] } = {}) => {
  const home = path.join(tmp, `home${n += 1}`);
  fs.mkdirSync(home);
  const r = spawnSync(process.execPath, [...node, path.join(__dirname, '..', 'bin', 'damistack.js'), 'clean', ...args], { cwd, encoding: 'utf8', env: { ...ENV, HOME: home, USERPROFILE: home, DAMI_HUB_DIR: path.join(home, 'hub'), ...env } });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
};

test('damistack clean from a linked worktree lists the main checkout\'s .claude/worktrees too, each tree once', () => {
  const r = repo();
  const add = (base, name) => {
    const p = path.join(base, '.claude', 'worktrees', name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    git(r, 'worktree', 'add', '-q', '-b', name, p);
    return p;
  };
  add(r, 'of-main');
  const linked = tree(r);
  add(linked, 'of-linked');
  const count = (out, name) => out.split('\n').filter((l) => l.includes(`${path.sep}${name} `)).length;
  const sub = path.join(linked, 'sub');
  fs.mkdirSync(sub);
  for (const from of [linked, sub]) {
    const out = cli(from);
    assert.strictEqual(count(out, 'of-main'), 1, out);
    assert.strictEqual(count(out, 'of-linked'), 1, out);
  }
  assert.strictEqual(count(cli(r), 'of-main'), 1);
  assert.strictEqual(count(cli(linked, { env: { GIT_DIR: path.join(tmp, 'elsewhere') } }), 'of-main'), 1, 'GIT_DIR misled it');
  assert.match(cli(tmp), /none found/);
});

test('damistack clean says plainly that it removes nothing without Linux\'s /proc', () => {
  const r = repo();
  const mac = path.join(tmp, 'mac.js');
  fs.writeFileSync(mac, "Object.defineProperty(process, 'platform', { value: 'darwin' });");
  assert.match(cli(r, { node: ['-r', mac] }), /only lists trees.*removes nothing/);
  if (LINUX) assert.doesNotMatch(cli(r), /removes nothing/);
});

test('keep: a git repo nested in a rebuildable folder; its siblings may still be slimmed', () => {
  const r = ignoring(['dist'], { 'package.json': '{}' });
  const { root, t } = soloHub(r);
  const sub = path.join(t, 'dist', 'sub');
  fs.mkdirSync(sub, { recursive: true });
  git(sub, 'init', '-q');
  git(sub, 'commit', '-q', '--allow-empty', '-m', 'unpushed');
  put(t, 'node_modules/x.js');
  backdate(r, t);
  keeps(t, /git repo in dist\/sub/);
  assert.deepStrictEqual(ok(t).rebuild, ['node_modules']);
  cleanup.clean({ apply: true, root });
  assert.ok(fs.existsSync(path.join(sub, '.git')));
  assert.ok(!fs.existsSync(path.join(t, 'node_modules')));
  for (const make of [(p) => put(p, 'node_modules/dep/.git', 'gitdir: elsewhere'), (p) => { fs.mkdirSync(path.join(p, 'node_modules')); git(p, 'init', '-q', '--bare', 'node_modules/b'); }]) {
    const t2 = tree(r);
    make(t2);
    backdate(r, t2);
    keeps(t2, /git repo in node_modules/);
    assert.ok(!ok(t2).slim);
  }
});

test('mountinfo: octal escapes are decoded, and only mounts at or under the tree match', () => {
  const text = [
    '22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '40 22 8:1 /o /w/my\\040tree/build rw - ext4 /dev/sda1 rw',
    '41 22 8:1 /o /w/t\\134x\\011y\\012z rw - ext4 /dev/sda1 rw',
    '42 22 8:1 /o /w/tree2 rw - ext4 /dev/sda1 rw',
  ].join('\n');
  assert.deepStrictEqual(cleanup.mountPoints(text), ['/', '/w/my tree/build', '/w/t\\x\ty\nz', '/w/tree2']);
  assert.strictEqual(cleanup.mountIn(text, '/w/my tree'), '/w/my tree/build');
  assert.strictEqual(cleanup.mountIn(text, '/w/tree2'), '/w/tree2');
  assert.strictEqual(cleanup.mountIn(text, '/w/tree'), null);
});

test('keep: unreadable mountinfo (Linux)', { skip: !LINUX }, () => {
  const t = tree(repo());
  for (const answer of [fail('EACCES'), () => '']) {
    stubFs('readFileSync', (p) => p === '/proc/self/mountinfo', answer, () => keeps(t, /cannot check mounts/, LIVE));
  }
});

test('a mount that appears after the verdict stops the removal and the slim', () => {
  const r = repo();
  const t = tree(r);
  put(t, 'node_modules/x.js');
  backdate(r, t);
  const info = ok(t);
  assert.strictEqual(info.remove, true);
  const mounted = { mounts: () => `40 22 8:1 /o ${path.join(t, 'node_modules').replace(/[\\ \t\n]/g, (c) => ({ '\\': '\\134', ' ': '\\040', '\t': '\\011', '\n': '\\012' })[c])} rw - ext4 /dev/sda1 rw\n` };
  const res = cleanup.remove(info, mounted);
  assert.strictEqual(res.removed, false);
  assert.match(res.error, /is mounted at node_modules/);
  assert.throws(() => cleanup.deleteRebuildable(info, mounted), /is mounted at node_modules/);
  assert.ok(fs.existsSync(path.join(t, 'node_modules', 'x.js')));
});

test('keep, unslimmed: a bind mount in a rebuildable folder (root)', (ctx) => {
  if (!LINUX || process.getuid() !== 0) return ctx.skip('needs root on Linux');
  const r = repo();
  const { root, t } = soloHub(r);
  const outside = path.join(tmp, 'mounted');
  put(outside, 'precious.txt');
  const at = path.join(t, 'node_modules');
  fs.mkdirSync(at);
  fs.writeFileSync(path.join(t, 'a.txt'), 'edited');
  backdate(r, t);
  if (spawnSync('mount', ['--bind', outside, at]).status !== 0) return ctx.skip('mount does not work here');
  try {
    keeps(t, /mounted/, LIVE);
    assert.ok(!ok(t, LIVE).slim);
    live.clean({ apply: true, root });
    assert.ok(fs.existsSync(path.join(outside, 'precious.txt')));
  } finally { spawnSync('umount', [at]); }
});

test('keep: secrets and databases in a rebuildable folder, but not in node_modules', () => {
  const r = ignoring(['dist'], { 'package.json': '{}' });
  for (const name of ['.env.local', 'server.pem', 'id.KEY', 'app.sqlite3', 'app.sqlite-wal', 'app.db', 'settings.local']) {
    const t = tree(r);
    put(t, `dist/deep/${name}`);
    backdate(r, t);
    keeps(t, new RegExp(`ignored file kept: dist/deep/${name.replace(/\./g, '\\.')}`));
    assert.ok(!ok(t).slim, name);
  }
  const t = tree(r);
  put(t, 'node_modules/pkg/cert.pem');
  put(t, 'dist/node_modules/pkg/cert.pem');
  put(t, 'dist/app.js');
  backdate(r, t);
  assert.strictEqual(ok(t).remove, true);
});

test('ambiguous folder names are build output only beside or below a tracked build manifest', () => {
  const names = ['build', 'dist', 'target', 'coverage', '.cache'];
  const bare = ignoring(names);
  for (const name of names) {
    const t = tree(bare);
    put(t, `${name}/notes.txt`);
    put(t, 'node_modules/x.js');
    backdate(bare, t);
    keeps(t, /no tracked build manifest/);
    assert.deepStrictEqual(ok(t).rebuild, ['node_modules']);
  }
  const r = ignoring(names, { 'pkg/Cargo.toml': '', 'pkg/src/a.rs': '', 'other/a.txt': '' });
  const good = tree(r);
  put(good, 'pkg/target/o');
  put(good, 'pkg/src/dist/o');
  backdate(r, good);
  assert.strictEqual(ok(good).remove, true);
  const sibling = tree(r);
  put(sibling, 'other/dist/o');
  backdate(r, sibling);
  keeps(sibling, /no tracked build manifest/);
  const loose = tree(bare);
  put(loose, 'build/o');
  put(loose, 'Makefile'); // untracked, so no evidence
  backdate(bare, loose);
  assert.ok(!ok(loose).slim);
});

test('keep: a scan of a rebuildable folder that runs out of time or cannot read', () => {
  const r = repo();
  const t = tree(r);
  put(t, 'node_modules/p/x.js');
  backdate(r, t);
  keeps(t, /not fully scanned/, { scanMs: -1 });
  stubFs('readdirSync', (p) => p === path.join(t, 'node_modules', 'p'), fail('EACCES'), () => keeps(t, /not fully scanned/));
});

test('keep: a commit only the tree\'s HEAD reflog holds, also after an amend', () => {
  const r = repo();
  const { root, t } = soloHub(r);
  git(t, 'checkout', '-q', '--detach');
  git(t, 'commit', '-q', '--allow-empty', '-m', 'lost');
  const sha = git(t, 'rev-parse', 'HEAD');
  git(t, 'reset', '-q', '--hard', 'HEAD~1');
  backdate(r, t);
  keeps(t, /only its reflog has/);
  cleanup.clean({ apply: true, root });
  assert.ok(fs.existsSync(t));
  git(r, 'branch', 'saved', sha);
  assert.strictEqual(ok(t).remove, true, 'a ref holds it now');
  const t2 = tree(r);
  git(t2, 'commit', '-q', '--allow-empty', '-m', 'one');
  git(t2, 'commit', '-q', '--amend', '--allow-empty', '-m', 'two');
  backdate(r, t2);
  keeps(t2, /only its reflog has/);
});

test('a reflog entry whose commit is gone does not keep the tree; an unreadable reflog does', () => {
  const r = repo();
  const t = tree(r);
  const log = path.join(git(t, 'rev-parse', '--path-format=absolute', '--git-dir'), 'logs', 'HEAD');
  const line = fs.readFileSync(log, 'utf8');
  fs.writeFileSync(log, line + line.replace(/^\S+ \S+/, `${'1'.repeat(40)} ${'2'.repeat(40)}`));
  backdate(r, t);
  assert.strictEqual(ok(t).remove, true);
  stubFs('readFileSync', (p) => p === log, fail('EACCES'), () => keeps(t, /reflog/));
});

test('keep: a process elsewhere has a file in the tree open (Linux)', { skip: !LINUX }, () => {
  const t = tree(repo());
  const fd = fs.openSync(path.join(t, 'a.txt'), 'r');
  try { keeps(t, /process is using/, LIVE); } finally { fs.closeSync(fd); }
  assert.doesNotMatch(ok(t, LIVE).reason, /process is using/);
});

test('keep: one of our processes whose cwd or files cannot be read; kernel threads are skipped (Linux)', { skip: !LINUX }, () => {
  const t = tree(repo());
  const own = `/proc/${process.pid}`;
  const before = ok(t, LIVE).reason;
  stubFs('readlinkSync', (p) => p === `${own}/cwd`, fail('EACCES'), () => keeps(t, /cannot check/, LIVE));
  stubFs('readdirSync', (p) => p === `${own}/fd`, fail('EACCES'), () => keeps(t, /cannot check/, LIVE));
  const kernel = (p) => { const m = /^\/proc\/(\d+)\/cwd$/.exec(p); return Boolean(m) && cleanup.notUserProcess(m[1]); };
  stubFs('readlinkSync', kernel, fail('EACCES'), () => assert.strictEqual(ok(t, LIVE).reason, before));
  assert.strictEqual(cleanup.notUserProcess(process.pid), false);
});

test('a tree may go when the only unreadable processes are other users\'; an unreadable one of ours keeps it', () => {
  const t = tree(repo());
  const table = (uid) => ({ procs: procs(1000, { 1: { uids: [0], cwd: 'EACCES' }, [process.pid]: { uids: [1000], cwd: '/' }, 7: { uids: [uid], cwd: '/', fds: 'EACCES' } }) });
  assert.strictEqual(ok(t, table(1001)).remove, true);
  keeps(t, /cannot check/, table(1000));
});

test('if git refuses, the tree and its rebuildable folders stay and git\'s reason is reported', () => {
  const r = repo();
  const t = tree(r);
  put(t, 'node_modules/x.js');
  backdate(r, t);
  const info = ok(t);
  assert.strictEqual(info.remove, true);
  fs.writeFileSync(path.join(t, 'late.txt'), 'x');
  const res = cleanup.remove(info);
  assert.strictEqual(res.removed, false);
  assert.match(res.error, /modified or untracked/);
  assert.ok(fs.existsSync(path.join(t, 'node_modules', 'x.js')));
});

test('--apply inspects again right before it acts, with the hub state of that moment', () => {
  const late = (change) => {
    const r = repo();
    const { root, hub, t } = soloHub(r);
    put(t, 'node_modules/x.js');
    backdate(r, t);
    let done = false;
    // The change lands after the first verdict, as the hub state is read for the second one.
    const orig = fs.readFileSync;
    const seen = { n: 0 };
    fs.readFileSync = (p, ...a) => {
      if (String(p).endsWith('state.json') && (seen.n += 1) === 2) { done = true; change(t, hub); }
      return orig(p, ...a);
    };
    let out;
    try { out = cleanup.clean({ apply: true, root }); } finally { fs.readFileSync = orig; }
    assert.ok(done, 'the hub state was not read again');
    assert.ok(fs.existsSync(path.join(t, 'node_modules', 'x.js')));
    assert.strictEqual(out.freed, 0);
    return out.rows[0].info.reason;
  };
  assert.match(late((t) => fs.writeFileSync(path.join(t, '.env'), 'S=1')), /active|ignored file/);
  assert.match(late((t, hub) => fs.writeFileSync(path.join(hub, 'state.json'), JSON.stringify({ runs: { r1: { status: 'running', started: Date.now() } } }))), /still running/);
});

test('removing one tree leaves the records of another whose folder is missing', () => {
  const r = repo();
  const { root } = soloHub(r);
  const away = tree(r); // e.g. on a disk that is not mounted now
  fs.renameSync(away, `${away}.moved`);
  assert.strictEqual(cleanup.clean({ apply: true, root }).rows[0].result.removed, true);
  assert.ok(git(r, 'worktree', 'list').includes(away));
});

// An injected process table: { pid: { uids, cwd, fds, kernel } }; an error code as cwd or fds makes it unreadable.
function procs(me, table) {
  const read = (v) => { if (typeof v === 'string' && /^E[A-Z]+$/.test(v)) fail(v)(); return v; };
  return {
    me,
    pids: () => Object.keys(table),
    cwd: (pid) => read(table[pid].cwd),
    fds: (pid) => read(table[pid].fds || []),
    uids: (pid) => read(table[pid].uids),
    kernel: (pid) => Boolean(table[pid].kernel),
  };
}

test('unreadable processes: another user\'s is skipped unless we are root; our own always counts', () => {
  const use = (me, table) => cleanup.treeInUse('/w/t', procs(me, { 1: { uids: [0], cwd: me ? 'EACCES' : '/' }, [process.pid]: { uids: [me], cwd: '/' }, ...table }));
  for (const code of ['EACCES', 'EPERM']) {
    assert.strictEqual(use(1000, { 7: { uids: [1001], cwd: code } }), 'no', 'other uid, cwd');
    assert.strictEqual(use(1000, { 7: { uids: [1001], cwd: '/', fds: code } }), 'no', 'other uid, fd');
    assert.strictEqual(use(1000, { 7: { uids: [1000], cwd: code } }), 'unknown', 'own uid, cwd');
    assert.strictEqual(use(1000, { 7: { uids: [1000], cwd: '/', fds: code } }), 'unknown', 'own uid, fd');
    assert.strictEqual(use(1000, { 7: { uids: [1000, 0], cwd: code } }), 'unknown', 'ours, running setuid');
    assert.strictEqual(use(0, { 7: { uids: [1001], cwd: code } }), 'unknown', 'as root');
    assert.strictEqual(use(0, { 7: { uids: [0], cwd: code, kernel: true } }), 'no', 'kernel thread');
  }
  assert.strictEqual(use(1000, { 7: { uids: [1001], cwd: 'EIO' } }), 'unknown', 'another error');
  assert.strictEqual(use(1000, { 7: { uids: 'EACCES', cwd: 'EACCES' } }), 'unknown', 'owner unknown');
  assert.strictEqual(use(1000, { 7: { uids: 'ENOENT', cwd: 'EACCES' } }), 'no', 'ended meanwhile');
  assert.strictEqual(use(1000, { 7: { uids: [1001], cwd: '/w/t/sub' } }), 'yes', 'readable and inside');
  assert.strictEqual(use(1000, { 7: { uids: [1001], cwd: 'EACCES' }, 8: { uids: [1000], cwd: '/', fds: ['/w/t/a'] } }), 'yes');
  assert.strictEqual(cleanup.treeInUse('/w/t', procs(1000, {})), 'unknown', 'an empty table proves nothing');
});

test('an unprivileged user can remove a finished tree, by hand and in the sweep (root on Linux)', (ctx) => {
  if (!LINUX || process.getuid() !== 0) return ctx.skip('needs root on Linux');
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-nobody-'));
  try {
    // An unused uid, so it owns no other process.
    const as = (...cmd) => spawnSync('setpriv', ['--reuid=64123', '--regid=64123', '--clear-groups', ...cmd], { encoding: 'utf8', cwd: box, env: { ...ENV, HOME: box, DAMI_HUB_DIR: path.join(box, 'hub') } });
    for (const d of ['mcp', 'bin']) fs.cpSync(path.join(__dirname, '..', d), path.join(box, 'code', d), { recursive: true });
    fs.chmodSync(box, 0o755);
    fs.chownSync(box, 64123, 64123);
    const code = path.join(box, 'code', 'mcp', 'cleanup.js');
    if (as(process.execPath, '-e', 'require(process.argv[1])', code).status !== 0) return ctx.skip('setpriv or node does not work as another user here');
    const made = as('sh', '-ec', `git init -q -b main r; cd r; echo a > a.txt; git add .; git commit -qm init
      for h in hand sweep; do mkdir -p ../hub/$h/worktrees; echo '{"runs":{"r1":{"status":"done","started":1,"ended":2}}}' > ../hub/$h/state.json; git worktree add -q -b $h ../hub/$h/worktrees/r1; done
      find ../hub .git -exec touch -h -d '3 days ago' {} +`);
    assert.strictEqual(made.status, 0, made.stderr);
    assert.notStrictEqual(as('readlink', '/proc/1/cwd').status, 0, 'pid 1 must be unreadable for this test to mean anything');
    const swept = as(process.execPath, '-e', 'console.log(JSON.stringify(require(process.argv[1]).sweepNow(process.argv[2])))', code, path.join(box, 'hub', 'sweep'));
    assert.match(swept.stdout, /"removed":1/, swept.stderr);
    const hand = as(process.execPath, '-e', 'console.log(JSON.stringify(require(process.argv[1]).clean({ apply: true }).rows))', code);
    assert.match(hand.stdout, /"removed":true/, hand.stderr);
    for (const h of ['hand', 'sweep']) assert.ok(!fs.existsSync(path.join(box, 'hub', h, 'worktrees', 'r1')), h);
  } finally { fs.rmSync(box, { recursive: true, force: true }); }
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
