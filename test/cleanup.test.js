// All in temp repos with a temp hub folder. Nothing here touches the real ~/.dami.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dami-clean-')));
process.env.DAMI_HUB_DIR = path.join(tmp, 'hub');
const cleanup = require('../mcp/cleanup');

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

test('keep: a process has its cwd inside (Linux)', { skip: process.platform !== 'linux' }, () => {
  const t = tree(repo());
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { cwd: t, stdio: 'ignore' });
  try {
    keeps(t, /process is running inside/);
  } finally { child.kill(); }
});

test('keep: cannot check processes, unless the user ran it by hand', { skip: process.platform !== 'linux' }, () => {
  // Simulate a platform without /proc by hiding it from readdirSync.
  const t = tree(repo());
  const real = fs.readdirSync;
  fs.readdirSync = (p, ...a) => { if (p === '/proc') throw new Error('no proc'); return real(p, ...a); };
  try {
    keeps(t, /cannot check/);
    assert.strictEqual(ok(t, { manual: true }).remove, true);
  } finally { fs.readdirSync = real; }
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
  assert.strictEqual(spawnSync('git', ['-C', r, 'rev-parse', '--verify', '-q', 'b-merged']).status, 1);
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

test('the fallback never follows a symlink', () => {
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

test('a sweep that throws does not fail the ask', () => {
  const r = repo();
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\ncat >/dev/null\necho hi\n', { mode: 0o755 });
  const saved = { PATH: process.env.PATH, HOST: process.env.DAMI_HOST_CHECK };
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  process.env.DAMI_HOST_CHECK = '0';
  const real = cleanup.sweep;
  cleanup.sweep = () => { throw new Error('sweep exploded'); };
  try {
    const { handlers } = require('../mcp/tools');
    const { hubDir } = require('../mcp/store');
    const view = handlers.team_ask({ dir: hubDir(r), me: { name: 'me' }, cwd: r }, { to: 'codex', mode: 'write', isolate: true, message: 'hi' });
    assert.strictEqual(view.status, 'running');
    assert.ok(fs.existsSync(view.folder));
  } finally {
    cleanup.sweep = real;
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

test('the sweep: the ask only spawns; a detached child removes later', async () => {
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

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
