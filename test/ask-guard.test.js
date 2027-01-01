// The ask guard runs as a real hook: JSON on stdin, a permissionDecision "ask" on stdout.
// The first tests replay the calls that did damage in real traces.
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const GUARD = path.join(__dirname, '..', 'bin', 'ask-guard.js');
const SAFE = path.join(__dirname, '..', 'bin', 'safe-ops-guard.js');

// Needs no shell and no fixture, so it runs on every system.
test('tools that change something live on Vercel, or another thread, ask', () => {
  const mcp = (name) => {
    const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify({ tool_name: name, tool_input: {}, session_id: 's1', cwd: __dirname }), encoding: 'utf8', env: { ...process.env, DAMI_ASK: '' } });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout && JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
  };
  for (const t of ['request_rollback', 'request_promote', 'delete_sandbox', 'pause_project', 'replace_domain_dns_records', 'buy_domain']) assert.match(mcp(`mcp__vercel__${t}`), /vercel/i, t);
  assert.match(mcp('mcp__t3-code__t3_project_delete'), /t3/i);
  for (const t of ['mcp__vercel__get_deployment', 'mcp__vercel__list_projects', 'mcp__t3-code__t3_thread_read']) assert.strictEqual(mcp(t), '', t);
});

// The guard leaves temp folders alone, so the fixture home poses as a real one and TMPDIR points elsewhere.
const made = (dir) => { try { return fs.mkdtempSync(path.join(dir, '.dami-ask-test-')); } catch { return ''; } };
const isTemp = (dir) => [os.tmpdir(), '/tmp', '/var/tmp'].some((t) => `${dir}/`.startsWith(`${t}/`));
const base = process.platform === 'win32' ? '' : [os.homedir(), os.userInfo().homedir, path.join(__dirname, '..')].filter((d) => !isTemp(d)).reduce((got, d) => got || made(d), '');
if (!base) {
  test('the ask guard', { skip: 'needs a POSIX shell and a writable folder outside the temp folders' }, () => {});
  return;
}
const home = path.join(base, 'home');
const bin = path.join(base, 'bin');
for (const d of [home, bin, path.join(base, 'tmp')]) fs.mkdirSync(d);
// A tmux that lists the sessions in a file and runs nothing.
const ids = { theirs: 0, mine: 1 };
const sessions = (...names) => fs.writeFileSync(path.join(base, 'sessions'), names.map((s) => `$${ids[s]} 1 ${s}\n`).join(''));
sessions('theirs', 'mine');
fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh\n[ "$1" = list-sessions ] && cat "${base}/sessions"\nexit 0\n`, { mode: 0o755 });
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const env = { ...process.env, DAMI_ASK: '', DATABASE_URL: '', CLAUDE_PROJECT_DIR: '', HOME: home, TMPDIR: path.join(base, 'tmp'), PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null' };
const hook = (input, args = [], more = {}) => spawnSync(process.execPath, [GUARD, ...args], { input: JSON.stringify(input), encoding: 'utf8', env: { ...env, ...more } });
const call = (command, o = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd: o.cwd || home, session_id: o.session || 's1', tool_use_id: o.id || 't1', ...(o.agent ? { agent_id: o.agent } : {}) });
const reason = (r) => {
  assert.strictEqual(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'PreToolUse');
  assert.strictEqual(out.permissionDecision, 'ask');
  return out.permissionDecisionReason;
};
const asks = (command, o = {}) => reason(hook(call(command, o), [], o.env));
// The call as a whole: the check before it, what it really did, and the report that it ran.
let calls = 0;
const runs = (command, effect, o = {}) => {
  const input = call(command, { ...o, id: `run${calls += 1}` });
  const why = reason(hook(input));
  effect();
  assert.strictEqual(hook({ ...input, hook_event_name: 'PostToolUse' }, ['--ran']).stdout, '');
  return why;
};
const passes = (command, o) => assert.strictEqual(asks(command, o), '', command);
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', env });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
};
let n = 0;
function repo(name = `repo${n += 1}`) {
  const dir = path.join(home, 'code', name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'one');
  return dir;
}

test('incident 2026-12-08: Ctrl-C into a tmux session this one did not start', () => {
  assert.match(asks('tmux send-keys -t theirs C-c; tmux send-keys -t theirs C-c'), /tmux session "theirs"/);
  assert.match(asks('tmux kill-session -t theirs 2>/dev/null; tmux new-session -d -s theirs'), /theirs/);
  assert.match(asks('for s in $(tmux ls -F "#S"); do tmux kill-session -t "=$s"; done'), /tmux/);
  assert.match(asks('tmux kill-server'), /every tmux session/);
});

test('a tmux session this one started, a missing one and a private server pass', () => {
  const own = { session: 'own' };
  ids.fresh = 2;
  runs('tmux new-session -d -s fresh "npm run dev"', () => sessions('theirs', 'mine', 'fresh'), own);
  passes('tmux send-keys -t fresh:0.1 Enter', own);
  assert.match(asks('tmux send-keys -t fresh Enter', { session: 'other' }), /"fresh"/);
  // Started again under the same name it is still this one's; started by someone else it is not.
  ids.fresh = 3;
  runs('tmux kill-session -t fresh; tmux new-session -d -s fresh', () => sessions('theirs', 'mine', 'fresh'), own);
  passes('tmux send-keys -t fresh Enter', own);
  ids.fresh = 4;
  sessions('theirs', 'mine', 'fresh');
  assert.match(asks('tmux send-keys -t fresh Enter', own), /"fresh"/);
  sessions('theirs', 'mine');
  passes('tmux kill-session -t not-there');
  passes('tmux -L test kill-server');
  passes('tmux capture-pane -p -t theirs; tmux ls');
});

test('a tmux session is not this one\'s when its creation failed, was skipped or never reported back', () => {
  const o = { session: 'failed' };
  runs('tmux new-session -d -s theirs; true', () => {}, o);
  assert.match(asks('tmux send-keys -t theirs Enter', o), /"theirs"/);
  runs('false && tmux new-session -d -s later; true', () => {}, o);
  passes('tmux new-session -d -s later', o);
  ids.later = 5;
  sessions('theirs', 'mine', 'later');
  assert.match(asks('tmux send-keys -t later Enter', o), /"later"/);
  // Skipped, and then an older session took the name, within the same second or not.
  ids.moved = ids.theirs;
  runs('false && tmux new-session -d -s moved; tmux rename-session -t theirs moved', () => sessions('moved', 'mine'), o);
  assert.match(asks('tmux send-keys -t moved Enter', o), /"moved"/);
  sessions('theirs', 'mine');
});

test('approved tmux sessions are all named, and not asked about again', () => {
  const o = { session: 'approved' };
  const both = 'tmux send-keys -t theirs Enter; tmux send-keys -t mine Enter';
  assert.match(asks(both, o), /"theirs".*"mine"/);
  assert.match(runs(both, () => {}, o), /"theirs".*"mine"/);
  passes(both, o);
  // Leave to type into it is not leave to end it.
  assert.match(asks('tmux kill-session -t theirs', o), /ends the tmux session "theirs"/);
  assert.match(asks('tmux send-keys -t mi Enter'), /"mine"/);
});

test('incident 2026-12-11: migrations and a seed run with the live env loaded', () => {
  assert.match(asks('cd /x && set -a && . /srv/app/live.env && set +a; (pnpm db:migrate && pnpm db:seed) 2>&1 | tail -3'), /live/);
  assert.match(asks('DATABASE_URL=postgres://u:p@h/shop_live npx drizzle-kit push --force'), /live|production/);
  assert.match(asks('docker exec pg psql -U u -d shop_live -c "DELETE FROM users"'), /live|production/);
  assert.match(asks('psql -c "drop database orders"'), /orders/);
});

test('the database address is the one the command itself would see', () => {
  const live = { env: { DATABASE_URL: 'postgres://u:p@h/shop_live' } };
  assert.match(asks('pnpm db:seed', live), /live/);
  assert.match(asks('export DATABASE_URL=postgres://h/shop_live; pnpm db:seed; export DATABASE_URL=postgres://h/shop_test'), /live/);
  assert.match(asks('DATABASE_URL=postgres://h/shop_test pnpm db:migrate; pnpm db:seed', live), /live/);
  assert.match(asks('DATABASE_URL=postgres://h/shop_live sh -c "pnpm db:seed"'), /live/);
  passes('DATABASE_URL=postgres://h/shop_test pnpm db:seed', live);
  passes('export DATABASE_URL=postgres://h/shop_test; pnpm db:seed', live);
  passes('unset DATABASE_URL; pnpm db:seed', live);
  passes('DATABASE_URL=$(cat url) pnpm db:seed', live);
  passes('pnpm test', live);
  // A subshell keeps its variables to itself; a function's () is not one.
  for (const c of ['(export DATABASE_URL=postgres://h/shop_test); pnpm db:seed', '(export DATABASE_URL=postgres://h/shop_test; ls)\npnpm db:seed']) assert.match(asks(`export DATABASE_URL=postgres://h/shop_live; ${c}`), /live/, c);
  passes('(export DATABASE_URL=postgres://h/shop_test; pnpm db:seed)', live);
  assert.match(asks('run() { export DATABASE_URL=postgres://h/shop_live; pnpm db:seed; }; run'), /live/);
});

test('test databases pass, and a database made earlier is still asked about', () => {
  passes('pnpm db:migrate && pnpm db:seed');
  passes('. /srv/app/live.env; curl -s localhost');
  passes('psql -d shop_live -c "select count(*) from users"');
  passes('psql -c "DROP DATABASE IF EXISTS shop_ab12_test WITH (FORCE)"');
  // The same name on another server is another database, so having made one proves nothing.
  runs('psql -c "create database shop_w1"', () => {}, { session: 'db' });
  assert.match(asks('psql -h other -c "drop database shop_w1"', { session: 'db' }), /shop_w1/);
  // SQL from a pipe or a heredoc is read too, whatever the address.
  for (const c of ['psql -h db <<SQL\nDROP DATABASE orders;\nSQL', 'echo "drop database orders" | psql -h db', 'DB=orders; psql <<SQL\ndrop database $DB;\nSQL', 'psql -h db -e <<SQL\nDROP DATABASE orders;\nSQL']) assert.match(asks(c), /database "orders"/, c);
  passes('psql -h db <<SQL\nDROP DATABASE shop_test;\nSQL');
  passes('git commit -m "drop table users on shop_live, vercel rollback, tmux kill-server"');
});

test('incident 2026-12-11: deleting files in a live folder', () => {
  const live = path.join(home, 'app', 'live');
  fs.mkdirSync(path.join(live, '.next'), { recursive: true });
  assert.match(asks('(set -a; . ./x.env; set +a; rm -rf .next; pnpm build)', { cwd: live }), /live/);
  assert.match(asks(`cd ${live} && rm -rf .next`), /live/);
  assert.match(asks(`O=${live}; rm -rf "$O/.next"`), /live/);
  passes('rm -rf .next node_modules', { cwd: repo() });
});

test('incident 2026-12-05: production deploys, rollbacks and promotions', () => {
  for (const c of ['vercel rollback', 'npx vercel promote https://x.vercel.app', 'vercel deploy --prod --yes </dev/null', 'vc --prod', 'vercel alias set a b', 'vercel rm shop --yes', 'cd x && bunx vercel@latest deploy --target=production']) {
    assert.match(asks(c), /production/, c);
  }
  for (const c of ['vercel', 'vercel deploy', 'vercel ls --prod', 'vercel build --prod', 'vercel env pull --environment=production', 'vercel inspect x', 'vercel rollback status']) passes(c);
});

test('discarding uncommitted work asks; the same command on a clean tree passes', () => {
  const dir = repo();
  for (const c of ['git reset --hard', 'git checkout .', 'git checkout -- .', 'git restore .', 'git checkout -f main', 'git clean -fd']) passes(c, { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  for (const c of ['git reset --hard HEAD~0', 'git checkout -q -- .', 'git restore .', 'git checkout -f main']) assert.match(asks(c, { cwd: dir }), /uncommitted.*a\.txt/, c);
  assert.match(asks(`git -C ${dir} reset -q --hard`), /uncommitted/);
  passes('git clean -fd', { cwd: dir });
  passes('git checkout -- a.txt', { cwd: dir });
  passes('git stash && git reset --hard', { cwd: dir });
  passes('git commit -qam x && git reset --hard origin/main', { cwd: dir });
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
  assert.match(asks('git clean -qfd', { cwd: dir }), /new\.txt/);
  passes('git add -A && git commit -qm x && git clean -qfd', { cwd: dir });
});

test('only a save that surely kept everything lets the next command through', () => {
  const dir = repo();
  const o = { cwd: dir };
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  for (const c of ['git commit -qm x && git reset --hard', 'git add b.txt && git commit -qm x && git reset --hard', 'git commit -qam x; git reset --hard', 'git stash pop && git reset --hard', 'git stash && git stash pop && git reset --hard', 'git stash push b.txt && git reset --hard', 'git stash -k && git checkout .', 'git commit --dry-run -a && git reset --hard', 'git add -A && git commit -qm x -- b.txt && git reset --hard', 'git add -A && git commit -qm x b.txt && git reset --hard', 'git add -A && git commit -qo --amend -m x && git reset --hard', 'git add -A && git commit --onl --amend -m x && git reset --hard', 'git add -An && git commit -qm x && git reset --hard', 'git stash -qk && git reset --hard', 'git add --all --dry-run && git commit -qm x && git reset --hard', 'git commit -a --short -m x && git reset --hard', 'git commit -a --porcelain -m x && git reset --hard', 'git commit -qam x && ./gen.sh && git reset --hard', 'git commit -qam x && echo new > a.txt && git reset --hard', 'git add -A && ./gen.sh && git commit -qm x && git reset --hard', 'git stash && git apply p.diff && git checkout .']) assert.match(asks(c, o), /uncommitted/, c);
  passes('git add -A && git commit -qm x && git reset --hard origin/main', o);
  passes('git stash push -m "wip" && git reset --hard', o);
  passes('git commit -qam x >/dev/null && echo saved && git fetch -q && git reset --hard origin/main', o);
  for (const c of ['git add -A && git commit -q --amend --no-edit && git reset --hard', 'git add --all && git commit -m "-o is an option" && git reset --hard', 'git commit -a --no-verify -m x && git reset --hard', 'git stash -qu && git reset --hard && git clean -fd']) passes(c, o);
  git(dir, 'stash');
  assert.match(asks('git commit -qam x && git stash clear', o), /the only git stash/);
  const wt = path.join(home, 'code', 'saved-wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'saved', wt);
  fs.writeFileSync(path.join(wt, 'new.txt'), 'x');
  assert.match(asks(`git commit -qam x && git worktree remove --force ${wt}`, o), /new\.txt/);
  passes(`cd ${wt} && git add -A && git commit -qm x && cd ${dir} && git worktree remove --force ${wt}`, o);
});

test('an edit to a tracked file counts even under a build folder name', () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'build'));
  fs.writeFileSync(path.join(dir, 'build', 'tool.js'), '1');
  passes(`rm -rf ${dir}/build; git reset --hard`, { cwd: dir });
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'tool');
  fs.writeFileSync(path.join(dir, 'build', 'tool.js'), '2');
  assert.match(asks('git reset --hard', { cwd: dir }), /build\/tool\.js/);
});

test('a cd that fails leaves the shell where it was', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  const o = { cwd: dir };
  for (const c of ['cd /missing; git reset --hard', 'cd missing && ls\ngit reset --hard', 'cd missing || true; git checkout .']) assert.match(asks(c, o), /uncommitted/, c);
  // A mkdir can fail and a cd can be skipped, so the folder it left still counts.
  const clean = repo();
  for (const c of ['mkdir /missing/child; cd /missing/child; git reset --hard', 'mkdir -p new; cd new; git reset --hard', `false && cd ${clean}; git reset --hard`, `cd ${clean} && cd missing; cd ${dir}; git reset --hard`]) assert.match(asks(c, o), /uncommitted/, c);
  assert.match(asks(`cd missing; cd ${dir}; git reset --hard`, { cwd: clean }), /uncommitted/);
  assert.match(asks(`(cd ${clean}); git reset --hard`, o), /uncommitted/);
  // A folder can be there and still be shut; root may enter any, so this needs another user.
  const shut = path.join(base, 'shut');
  fs.mkdirSync(shut, { mode: 0o000 });
  try {
    if (process.getuid()) assert.match(asks(`cd ${shut}; git reset --hard`, o), /uncommitted/);
  } finally { fs.chmodSync(shut, 0o700); }
  for (const c of ['cd missing && git reset --hard', 'cd missing || exit 1; git reset --hard', 'mkdir -p new && cd new && git init -q && git reset --hard', `cd ${clean}; git reset --hard`, `(cd ${clean} && git reset --hard)`, `cd missing; cd ${clean}; git reset --hard`]) passes(c, o);
});

test('a worker resetting its own isolated worktree passes', () => {
  const dir = repo();
  const wt = path.join(dir, '.claude', 'worktrees', 'agent-a1');
  git(dir, 'worktree', 'add', '-q', '-b', 'w', wt);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
  passes('git reset --hard main', { cwd: wt, agent: 'a1' });
  passes('git reset --hard main', { cwd: wt, env: { CLAUDE_PROJECT_DIR: wt } });
  // Another worker's tree is not its own, however it gets there.
  const other = path.join(dir, '.claude', 'worktrees', 'agent-b2');
  git(dir, 'worktree', 'add', '-q', '-b', 'w2', other);
  for (const c of [`git -C ${wt} reset --hard main`, `cd ${wt} && git reset --hard main`]) assert.match(asks(c, { cwd: other, agent: 'b2' }), /uncommitted/, c);
  assert.match(asks('git reset --hard main', { cwd: wt }), /uncommitted/);
  assert.match(asks(`git worktree remove --force ${wt}`, { cwd: dir }), /uncommitted/);
  git(wt, 'checkout', '-q', '--', '.');
  fs.writeFileSync(path.join(wt, 'new.txt'), 'x');
  assert.match(asks(`git worktree remove --force ${wt}`, { cwd: dir }), /new\.txt/);
  fs.rmSync(path.join(wt, 'new.txt'));
  passes(`git worktree remove --force ${wt}`, { cwd: dir });
});

test('deleting a repository with work that is nowhere else asks', () => {
  const dir = repo();
  assert.match(asks(`rm -rf ${dir}`), /1 commit that is on no remote/);
  const remote = path.join(base, 'remote.git');
  git(base, 'init', '-q', '--bare', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  passes(`rm -rf ${dir}`);
  fs.writeFileSync(path.join(dir, 'b.txt'), 'x');
  assert.match(asks(`rm -rf ${dir}`), /uncommitted/);
  assert.match(asks(`rm -rf ${path.dirname(dir)}`), /uncommitted|no remote/);
  for (const c of [`rm -rf ${dir}/*`, `cd ${dir} && rm -rf * .*`, `rm -rf ${dir}/{*,.*}`]) assert.match(asks(c), /uncommitted/, c);
  passes(`rm -rf ${dir}/*.tmp ${dir}/dist/*`);
});

test('find -delete is judged by the files it would delete', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'work.md'), 'x');
  fs.mkdirSync(path.join(dir, 'notes'));
  fs.writeFileSync(path.join(dir, 'notes', 'n.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'old.tmp'), 'x');
  git(dir, 'add', 'old.tmp');
  git(dir, 'commit', '-qm', 'tmp');
  for (const c of ["-name '*' -delete", "-type f -not -path '*/.git/*' -delete", "-name '*.md' -delete", "-name 'n.txt' -delete"]) assert.match(asks(`find ${dir} ${c}`), /uncommitted/, c);
  passes(`find ${dir} -name '*.tmp' -delete`);
  // git status quotes a name like this one; find doesn't.
  fs.writeFileSync(path.join(dir, 'é.log'), 'x');
  assert.match(asks(`find ${dir} -name '*.log' -delete`), /é\.log/);
  // With -exec the list can't be made without running it, so everything under the start counts.
  assert.match(asks(`find ${dir}/notes -name '*.tmp' -delete -exec true {} +`), /uncommitted work.*notes/);
  passes(`find ${dir} -name '*.none' -delete`);
  assert.ok(fs.existsSync(path.join(dir, 'work.md')), 'looking deletes nothing');
});

test('top-level home folders and agent state ask, whoever made them', () => {
  for (const d of ['clients', '.claude/projects/-root-x', '.ssh']) fs.mkdirSync(path.join(home, d), { recursive: true });
  assert.match(asks('rm -rf ~/clients'), /clients/);
  assert.match(asks('rm -r $HOME/.claude/projects/-root-x'), /projects/);
  assert.match(asks('rm -rf ~/.ssh'), /\.ssh/);
  for (const c of ['rm -rf ~/.ssh/*', 'rm -rf ~/.claude/projects/*', 'rm -rf ~/.claude/*', 'cd ~/.ssh && rm -rf *']) assert.match(asks(c), /nowhere else/, c);
  // Having made a folder says nothing about what was moved into it since.
  runs('false && mkdir ~/spike; mv ~/clients ~/spike', () => fs.renameSync(path.join(home, 'clients'), path.join(home, 'spike')), { session: 'dirs' });
  assert.match(asks('rm -rf ~/spike', { session: 'dirs' }), /spike/);
  fs.mkdirSync(path.join(home, 'clients'));
  passes('rm -rf ~/.cache/pip ~/clients/dist');
  passes(`rm -rf ${path.join(base, 'tmp')}/x /tmp/whatever`);
});

test('rewriting or deleting the default branch asks', () => {
  const dir = repo();
  for (const c of ['git push --force origin main', 'git push -f origin HEAD:master', 'git push origin +main', 'git push --force-with-lease', 'git push origin --delete main', 'git push origin :main', 'git push --mirror', 'gh repo delete a/b --yes', 'gh release delete v1']) {
    assert.notStrictEqual(asks(c, { cwd: dir }), '', c);
  }
  const remote = path.join(base, 'default.git');
  git(base, 'init', '-q', '--bare', '-b', 'main', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'checkout', '-q', '-b', 'agent/x');
  for (const c of ['git push -f', 'git push --force-with-lease origin agent/x', 'git push origin --delete agent/old', 'git push -u origin agent/x', 'git push origin main', 'gh pr merge 3 --merge', 'git push -f origin HEAD', 'git push -f -o ci.skip origin @']) passes(c, { cwd: dir });
});

test('the default branch is found by what the remote says, and HEAD by what is checked out', () => {
  const dir = repo();
  for (const c of ['git push -f origin HEAD', 'git push -f origin @', 'git push origin +HEAD', 'git push -f origin', 'git push -f --all']) assert.match(asks(c, { cwd: dir }), /history of (?:main|every)/, c);
  for (const c of ['git push -f origin trunk', 'git push -f origin HEAD:release/stable']) assert.match(asks(c, { cwd: dir }), /may be its default/, c);
  for (const c of ['git push -f origin ${b#*:}', 'git push -f origin "HEAD:$B"', 'cd $X && git push -f']) assert.match(asks(c, { cwd: dir }), /can't be read/, c);
  passes('git push -f', { cwd: path.join(home, 'gone') });
  const remote = path.join(base, 'trunk.git');
  git(base, 'init', '-q', '--bare', '-b', 'release/stable', remote);
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'push', '-q', 'origin', 'main:release/stable', 'main:trunk', 'main:side');
  // What git noted down locally can be out of date, so the remote is asked.
  git(dir, 'remote', 'set-head', 'origin', 'trunk');
  assert.match(asks('git push -f origin HEAD:release/stable', { cwd: dir }), /release\/stable on the remote\./);
  for (const c of ['git push -f origin trunk', 'git push -f origin "$B:agent/x"', 'git checkout -q -b agent/new && git push -f -u origin HEAD']) passes(c, { cwd: dir });
  assert.match(asks('git checkout -q -b agent/new; git push -f -u origin HEAD', { cwd: dir }), /main/);
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/trunk');
  for (const c of ['git push -f origin trunk', 'git push origin --delete trunk', 'git push -f origin side:trunk']) assert.match(asks(c, { cwd: dir }), /trunk on the remote\./, c);
  passes('git push -f origin side; git push origin --delete side', { cwd: dir });
  // A switch to a branch that is there moves HEAD just as making one does.
  git(dir, 'checkout', '-q', '-b', 'agent/y');
  for (const c of ['git switch main && git push -f origin HEAD', 'git checkout -q main; git push -f', 'git switch main; git switch agent/y; git push -f origin HEAD', 'git checkout a.txt && git switch main && git push -f origin @']) assert.match(asks(c, { cwd: dir }), /main on the remote\./, c);
  git(dir, 'checkout', '-q', 'main');
  passes('git switch agent/y && git push -f origin HEAD', { cwd: dir });
  // `-` goes back to where this call came from, not to what git remembered before it.
  for (const c of ['git switch agent/y && git switch - && git push -f origin HEAD', 'git switch agent/y; git switch -; git push -f origin HEAD', 'git switch agent/y && git switch - && git switch - && git switch - && git push -f']) assert.match(asks(c, { cwd: dir }), /main on the remote\./, c);
  for (const c of ['git switch - && git push -f origin HEAD', 'git switch agent/y && git switch - && git switch - && git push -f origin HEAD']) passes(c, { cwd: dir });
  assert.match(asks('git checkout gone.txt && git push -f origin HEAD', { cwd: dir }), /main on the remote\./);
});

test('services, firewall, network and host files ask', () => {
  for (const c of ['systemctl --user stop app.service', 'sudo systemctl disable nginx', 'reboot', 'ufw enable', 'iptables -F', 'tailscale down', 'wg-quick down wg0', 'ip link set eth0 down', 'apt-get purge -y nginx', 'podman volume rm pgdata', 'docker system prune -af --volumes', 'install -m 644 p /etc/apparmor.d/p', 'sed -i s/a/b/ /etc/ssh/sshd_config', 'crontab -r']) {
    assert.notStrictEqual(asks(c), '', c);
  }
  for (const c of ['systemctl status nginx', 'systemctl list-timers', 'ufw status verbose', 'iptables -S INPUT', 'nft list ruleset', 'tailscale serve status', 'ip -br a', 'podman volume ls', 'sed -n 1,5p /etc/hosts', 'install -m 755 a ./b', 'crontab -l']) passes(c);
});

test('other ways to do the same thing are seen', () => {
  for (const c of ['tmux kill-session -a -t mine', 'vercel --cwd /x rollback', 'vercel --token $T deploy --prod', 'dotenv -e .env.production -- prisma migrate deploy', 'echo "delete from users" | psql -d shop_live', 'psql -d shop_live <<SQL\ndelete from users;\nSQL', 'ssh -p 22 vps "systemctl stop nginx"', 'docker compose -f a.yml down -v']) assert.notStrictEqual(asks(c), '', c);
  const dir = repo();
  assert.match(asks(`find ${dir} -delete`), /no remote/);
  passes(`find ${dir} -name '*.tmp' -delete; docker compose down; ssh vps "systemctl status nginx"`);
});

test('stopping a service asks whoever started it, and a restart only for a network link', () => {
  // A unit has the same name in another scope or on another host, so a start proves nothing.
  runs('systemctl start demo-app', () => {}, { session: 'svc' });
  for (const c of ['systemctl stop demo-app.service', 'systemctl --user stop demo-app', 'ssh vps "systemctl stop demo-app"']) assert.match(asks(c, { session: 'svc' }), /"demo-app"/, c);
  passes('systemctl enable --now demo-app; systemctl restart nginx');
  assert.match(asks('systemctl restart tailscaled'), /connected through/);
});

test('words that only look like paths or names pass', () => {
  passes("sed -i -e '/^<<<<<<< /d' -e '/^>>>>>>> /d' src/a.ts");
  passes('sed -i "s|^A = ROOT / \\"bin\\" / \\"wsh\\"|&|" tests/a.py');
  passes('chown -R dev:dev "/home/dev/my app"');
});

test('a for loop over plain words is judged for each word', () => {
  const o = { session: 'loop' };
  passes('for d in a_test b_test; do psql -c "drop database if exists $d with (force)"; done', o);
  assert.match(asks('for d in a_test three; do psql -c "drop database if exists $d"; done', o), /"three"/);
  assert.match(asks('for d in $(ls); do psql -c "drop database $d"; done', o), /can't be read/);
  assert.match(asks('for s in gone theirs; do tmux kill-session -t "$s"; done', o), /"theirs"/);
});

test('killing a process another session or nobody here started asks', { skip: !fs.existsSync('/proc/self/environ') }, async () => {
  const start = (id) => spawn('sleep', ['60'], { env: { ...process.env, CLAUDE_CODE_SESSION_ID: id }, stdio: 'ignore' });
  const mine = start('s1');
  const theirs = start('s2');
  try {
    await new Promise((r) => { setTimeout(r, 200); });
    passes(`kill ${mine.pid}`);
    assert.match(asks(`kill -9 ${theirs.pid}`), /sleep 60/);
    const file = path.join(base, 'pid');
    fs.writeFileSync(file, `${theirs.pid}\n`);
    assert.match(asks(`kill $(cat ${file})`), /sleep 60/);
    passes(`kill -0 ${theirs.pid}`);
    passes('kill $PID; kill 999999999');
  } finally { mine.kill(); theirs.kill(); }
});

test('shell run through sh -c, eval and substitutions is judged too', () => {
  for (const c of ['sh -c "vercel rollback"', 'eval "tmux kill-server"', 'echo "$(vercel rollback)"', 'timeout 60 bash -lc "tmux send-keys -t theirs C-c"', 'if true; then vercel rollback; fi']) assert.notStrictEqual(asks(c), '', c);
  passes("cat > notes.md <<'X'\nvercel rollback\ntmux kill-server\nX");
  passes('grep -rn "vercel rollback" docs; echo tmux kill-server');
});

test('the prompt says who should approve and what an unattended agent does', () => {
  assert.match(asks('vercel rollback'), /only if you asked for it.*[Nn]obody/s);
  // T3 Code turns these words into an automatic refusal, so the window would never open.
  assert.doesNotMatch(asks('rm -rf ~/clients'), /^Dangerous rm|dangerous removal/i);
});

test('off switch, bad input and other tools stay silent', () => {
  assert.strictEqual(hook(call('vercel rollback'), [], { DAMI_ASK: '0' }).stdout, '');
  const r = spawnSync(process.execPath, [GUARD], { input: 'not json', encoding: 'utf8', env });
  assert.deepStrictEqual([r.status, r.stdout], [0, '']);
  assert.strictEqual(hook({ tool_name: 'Read', tool_input: { file_path: '/x' } }).stdout, '');
});

test('the two guards do not disagree: what one asks about, the other does not refuse', () => {
  for (const c of ['tmux send-keys -t theirs C-c', 'vercel rollback', 'git reset --hard', 'systemctl stop nginx']) {
    assert.strictEqual(spawnSync(process.execPath, [SAFE], { input: JSON.stringify(call(c)), encoding: 'utf8', env }).status, 0, c);
  }
});
