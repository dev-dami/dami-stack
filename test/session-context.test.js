// The session hook injects prefs; a grant line cut by the size limit must not appear.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const HOOK = path.join(__dirname, '..', 'bin', 'session-context.js');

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

test('session start clears sibling folders untouched for 7 days, and only those', posix, () => {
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
