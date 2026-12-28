// The session hook injects prefs; a grant line cut by the size limit must not appear.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const HOOK = path.join(__dirname, '..', 'bin', 'session-context.js');
const GUARD = path.join(__dirname, '..', 'bin', 'safe-ops-guard.js');
const SESSION_TMP = path.join(__dirname, '..', 'bin', 'session-tmp.js');

test('prefs past the limit keep whole lines only', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-prefs-'));
  fs.mkdirSync(path.join(home, '.dami'));
  const first = `taste: ${'x'.repeat(1450)}`;
  const grant = 'ok: G1 push on agent/* branches; except agent/release-*';
  fs.writeFileSync(path.join(home, '.dami', 'prefs.md'), `${first}\n${grant}\n`);
  const env = { ...process.env, HOME: home, USERPROFILE: home, DAMI_RUN: '' };
  const out = spawnSync(process.execPath, [HOOK], { env, encoding: 'utf8' }).stdout;
  assert.ok(out.includes(first));
  assert.ok(!out.includes('ok: G1'));
  fs.rmSync(home, { recursive: true, force: true });
});

test('the injected map tells the lead never to ask or retry a denied call', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-map-'));
  const env = { ...process.env, HOME: home, USERPROFILE: home, DAMI_RUN: '' };
  const out = spawnSync(process.execPath, [HOOK], { env, encoding: 'utf8' }).stdout;
  assert.ok(out.includes('never call AskUserQuestion'));
  assert.ok(out.includes('never retry the identical denied call'));
  fs.rmSync(home, { recursive: true, force: true });
});

test('an attribution: line in prefs, and the map rules on attribution, bot review and visuals, reach the lead', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-attr-'));
  fs.mkdirSync(path.join(home, '.dami'));
  fs.writeFileSync(path.join(home, '.dami', 'prefs.md'), 'autopilot: on\nattribution: none\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, DAMI_RUN: '' };
  const out = spawnSync(process.execPath, [HOOK], { env, encoding: 'utf8' }).stdout;
  assert.match(out, /^attribution: none$/m);
  assert.ok(out.includes("the host's reminder verbatim unless prefs have `attribution:`"));
  assert.ok(out.includes('bot review on head only with `--bot-wait`'));
  assert.ok(out.includes('the lead never self-grades a visual'));
  fs.rmSync(home, { recursive: true, force: true });
});

const CHECKPOINT = path.join(__dirname, '..', 'bin', 'checkpoint.js');
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

function run(cwd, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-home-'));
  const env = { ...process.env, ...GIT_ENV, HOME: home, USERPROFILE: home, DAMI_RUN: '', ...extra };
  const out = spawnSync(process.execPath, [HOOK], { cwd, env, encoding: 'utf8' }).stdout;
  fs.rmSync(home, { recursive: true, force: true });
  return out;
}

function git(cwd, args, env = {}) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, ...env } });
  assert.strictEqual(r.status, 0, r.stderr);
}

// A repo whose HEAD commit is an hour old, so a checkpoint made now is newer.
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-ctx-'));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, ['add', '-A']);
  const old = new Date(Date.now() - 3600 * 1000).toISOString();
  git(dir, ['commit', '-q', '-m', 'init'], { GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old });
  return dir;
}

test('the Machine line shows without DAMI_RUN and not with it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-ctx-'));
  assert.ok(run(dir).includes(`Machine: ${os.hostname()}`));
  assert.strictEqual(run(dir, { DAMI_RUN: 'r1' }), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the restore line shows only for a clean tree and a checkpoint on HEAD', () => {
  const dir = repo();
  assert.ok(!run(dir).includes('WIP checkpoint'), 'no ref, no line');

  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  spawnSync(process.execPath, [CHECKPOINT], { cwd: dir, input: '{}', env: { ...process.env, ...GIT_ENV } });
  assert.ok(!run(dir).includes('WIP checkpoint'), 'dirty tree, no line');

  git(dir, ['checkout', '--', 'a.txt']);
  const out = run(dir);
  assert.ok(out.includes('WIP checkpoint '), 'clean tree and newer ref');
  assert.ok(out.includes('git restore --source=refs/dami/wip/main --worktree -- .'));
  assert.ok(!out.includes('stash'));

  fs.writeFileSync(path.join(dir, 'b.txt'), 'later\n');
  git(dir, ['add', '-A']);
  const later = new Date(Date.now() + 3600 * 1000).toISOString();
  git(dir, ['commit', '-q', '-m', 'later'], { GIT_COMMITTER_DATE: later, GIT_AUTHOR_DATE: later });
  assert.ok(!run(dir).includes('WIP checkpoint'), 'HEAD newer than the ref, no line');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('no restore line once HEAD moves to another commit, even one with an older date', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'wip\n');
  spawnSync(process.execPath, [CHECKPOINT], { cwd: dir, input: '{}', env: { ...process.env, ...GIT_ENV } });
  git(dir, ['checkout', '--', 'a.txt']);
  assert.ok(run(dir).includes('WIP checkpoint '), 'checkpoint on HEAD, clean tree');

  // A teammate's commit pulled in later, with a committer date older than the checkpoint.
  fs.writeFileSync(path.join(dir, 'a.txt'), 'theirs\n');
  fs.writeFileSync(path.join(dir, 'g.txt'), 'new\n');
  git(dir, ['add', '-A']);
  const older = new Date(Date.now() - 1800 * 1000).toISOString();
  git(dir, ['commit', '-q', '-m', 'theirs'], { GIT_COMMITTER_DATE: older, GIT_AUTHOR_DATE: older });
  assert.ok(!run(dir).includes('WIP checkpoint'), 'checkpoint parent is not HEAD, no line');
  fs.rmSync(dir, { recursive: true, force: true });
});

// A fake temp root: with TMPDIR unset, os.tmpdir() reads TMP.
const posix = { skip: !process.getuid };
const SID = '0b1c2d3e-aaaa-4bbb-8ccc-1234567890ab';
function tempRoot() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dami-st-')));
  const parent = path.join(root, `dami-${process.getuid()}`);
  const envFile = path.join(root, 'env.sh');
  const start = (id = SID, extra = {}) => {
    const env = { ...process.env, HOME: root, DAMI_RUN: '', TMP: root, CLAUDE_ENV_FILE: envFile, ...extra };
    if (!('TMPDIR' in extra)) delete env.TMPDIR;
    const r = spawnSync(process.execPath, [HOOK], { cwd: root, env, input: JSON.stringify({ session_id: id }), encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(extra.DAMI_RUN || r.stdout.includes('Machine: '), 'the context still prints');
    return fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
  };
  return { root, parent, dir: path.join(parent, SID), envFile, start, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('session start makes a private temp folder and exports it once', posix, () => {
  const t = tempRoot();
  const line = `export TMPDIR="\${TMPDIR:-${t.dir}}"\n`;
  fs.writeFileSync(t.envFile, 'export A=1'); // Another hook's line, with no newline.
  assert.strictEqual(t.start(), `export A=1\n${line}`);
  for (const dir of [t.parent, t.dir]) assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
  fs.writeFileSync(path.join(t.dir, 'keep'), '');
  assert.strictEqual(t.start(), `export A=1\n${line}`, 'a resume adds nothing');
  assert.ok(fs.existsSync(path.join(t.dir, 'keep')));
  const sh = (env) => spawnSync('bash', ['-c', `. "${t.envFile}"; printf %s "$TMPDIR"`], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).stdout;
  assert.strictEqual(sh({}), t.dir);
  assert.strictEqual(sh({ TMPDIR: '/tmp/own' }), '/tmp/own');
  t.done();
});

test('no temp folder when TMPDIR is set, the env file is missing or the session id is not plain', posix, () => {
  const t = tempRoot();
  t.start(SID, { TMPDIR: t.root });
  t.start(SID, { CLAUDE_ENV_FILE: '' });
  for (const id of ['../x', '..', 'a/b', '$(id)', '', null, 7]) t.start(id);
  assert.ok(!fs.existsSync(t.parent));
  assert.ok(!fs.existsSync(t.envFile));
  t.done();
});

test('a temp folder that is a symlink, open to others or someone else\'s is refused', posix, () => {
  for (const which of ['parent', 'dir']) {
    for (const how of ['symlink', 'open', 'owner']) {
      if (how === 'owner' && process.getuid() !== 0) continue;
      const t = tempRoot();
      if (which === 'dir') fs.mkdirSync(t.parent, { mode: 0o700 });
      const other = path.join(t.root, 'other');
      fs.mkdirSync(other, { mode: 0o700 });
      if (how === 'symlink') fs.symlinkSync(other, t[which]);
      else fs.mkdirSync(t[which], { mode: 0o700 });
      if (how === 'open') fs.chmodSync(t[which], 0o750);
      if (how === 'owner') fs.chownSync(t[which], 12345, 12345);
      assert.strictEqual(t.start(), '', `${which} ${how}`);
      assert.deepStrictEqual(fs.readdirSync(other), []);
      t.done();
    }
  }
});

test('a failed export leaves no temp folder for the guard to trust', posix, () => {
  const t = tempRoot();
  t.start(SID, { CLAUDE_ENV_FILE: t.root }); // A folder: the append fails.
  assert.ok(!fs.existsSync(t.dir));
  t.done();
});

test('the guard trusts a reused folder only after a successful export, and its files stay', posix, () => {
  const t = tempRoot();
  const env = { ...process.env, DAMI_SAFE_OPS: '', TMP: t.root };
  delete env.TMPDIR;
  const guard = () => spawnSync(process.execPath, [GUARD], { env, input: JSON.stringify({ tool_name: 'Bash', session_id: SID, tool_input: { command: 'mkdir "$TMPDIR/x"' }, cwd: t.root }), encoding: 'utf8' }).status;
  t.start();
  assert.strictEqual(guard(), 0, 'exported');
  fs.writeFileSync(path.join(t.dir, 'keep'), 'mine');
  for (const [name, CLAUDE_ENV_FILE] of [['the append fails', t.root], ['no env file', '']]) {
    t.start(SID, { CLAUDE_ENV_FILE });
    assert.strictEqual(guard(), 2, name);
    assert.strictEqual(fs.readFileSync(path.join(t.dir, 'keep'), 'utf8'), 'mine');
    t.start();
    assert.strictEqual(guard(), 0, `a retry after: ${name}`);
  }
  t.done();
});

// A stale folder with a file in a subfolder, beside the session's own, under a fake temp root.
const OLD = new Date(Date.now() - 8 * 86400 * 1000);
function staleRoot() {
  const t = tempRoot();
  const stale = path.join(t.parent, 'stale');
  fs.mkdirSync(path.join(stale, 'sub'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(t.dir, { mode: 0o700 });
  fs.chmodSync(t.parent, 0o700);
  fs.writeFileSync(path.join(stale, 'sub', 'f'), '');
  for (const p of [path.join(stale, 'sub', 'f'), path.join(stale, 'sub'), stale]) fs.utimesSync(p, OLD, OLD);
  return { ...t, stale };
}

test('the sweep skips a folder with a mount at or under it, and every folder without a mount table', posix, () => {
  const { sweep } = require(SESSION_TMP);
  const row = (p) => `36 35 8:1 / ${p} rw - ext4 /dev/sda1 rw\n`;
  const t = staleRoot();
  const kept = (mounts, name, own = t.dir) => { sweep(own, () => mounts); assert.ok(fs.existsSync(path.join(t.stale, 'sub', 'f')), name); };
  kept('', 'no mount table');
  kept(row('/') + row(t.stale), 'mounted at the folder');
  kept(row('/') + row(path.join(t.stale, 'sub')), 'mounted under it');
  const link = path.join(t.root, 'link');
  fs.symlinkSync(t.root, link);
  kept(row(path.join(t.stale, 'sub')), 'a temp root behind a link', path.join(link, path.relative(t.root, t.dir)));
  let reads = 0;
  sweep(t.dir, () => { reads += 1; return reads === 1 ? row('/') : row(path.join(t.stale, 'sub')); });
  assert.ok(fs.existsSync(path.join(t.stale, 'sub', 'f')), 'mounted while it was listed');
  sweep(t.dir, () => row('/') + row(`${t.stale}-other`));
  assert.ok(!fs.existsSync(t.stale), 'a mount elsewhere does not matter');
  t.done();
});

const canMount = process.platform === 'linux' && process.getuid() === 0 && spawnSync('unshare', ['-m', 'true']).status === 0;
test('the sweep never deletes through a real bind mount of the same file system', { skip: !canMount }, () => {
  const t = staleRoot();
  const source = path.join(t.root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'f'), 'mine');
  for (const p of [path.join(source, 'f'), source]) fs.utimesSync(p, OLD, OLD);
  // The mount lives only in this namespace, which ends with the command.
  const r = spawnSync('unshare', ['-m', 'sh', '-c', 'mount --make-rprivate / && mount --bind "$1" "$2" && exec "$3" -e "require(process.argv[1]).sweep(process.argv[2])" "$4" "$5"',
    'sh', source, path.join(t.stale, 'sub'), process.execPath, SESSION_TMP, t.dir], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(path.join(source, 'f'), 'utf8'), 'mine');
  t.done();
});

// Without a mount table, as on macOS, the sweep clears nothing.
test('session start clears sibling folders untouched for 7 days, and only those', { skip: process.platform !== 'linux' }, () => {
  const t = tempRoot();
  const old = new Date(Date.now() - 8 * 86400 * 1000);
  const age = (...files) => files.forEach((f) => fs.lutimesSync(f, old, old));
  const outside = path.join(t.root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'f'), '');
  fs.mkdirSync(t.parent, { mode: 0o700 });
  const at = (...p) => path.join(t.parent, ...p);
  for (const name of ['stale', 'live', 'fresh', 'not plain', SID]) {
    fs.mkdirSync(at(name, 'sub'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(at(name, 'sub', 'f'), '');
  }
  fs.symlinkSync(outside, at('stale', 'link'));
  fs.symlinkSync(outside, at('linked'));
  age(path.join(outside, 'f'), outside, at('stale', 'link'), at('linked'));
  for (const name of ['stale', 'not plain', SID]) age(at(name, 'sub', 'f'), at(name, 'sub'), at(name));
  age(at('live', 'sub'), at('live')); // Its file is new.
  t.start();
  assert.deepStrictEqual(fs.readdirSync(t.parent).sort(), [SID, 'fresh', 'linked', 'live', 'not plain'].sort());
  assert.ok(fs.existsSync(path.join(outside, 'f')));
  assert.ok(fs.existsSync(path.join(t.dir, 'sub', 'f')), 'its own folder stays, however old');
  assert.ok(Date.now() - fs.statSync(t.dir).mtimeMs < 60000, 'a resume counts as use');
  t.done();
});
