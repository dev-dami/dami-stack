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
// The guard leaves temp folders alone, so the fixture home poses as a real one and TMPDIR points elsewhere.
const base = fs.mkdtempSync(path.join(os.homedir(), '.dami-ask-test-'));
const home = path.join(base, 'home');
const bin = path.join(base, 'bin');
for (const d of [home, bin, path.join(base, 'tmp')]) fs.mkdirSync(d);
// A tmux that knows two sessions and runs nothing.
fs.writeFileSync(path.join(bin, 'tmux'), '#!/bin/sh\n[ "$1" = list-sessions ] && printf "theirs\\nmine\\n"\nexit 0\n', { mode: 0o755 });
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const env = { ...process.env, DAMI_ASK: '', HOME: home, TMPDIR: path.join(base, 'tmp'), PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null' };
const hook = (input, args = [], more = {}) => spawnSync(process.execPath, [GUARD, ...args], { input: JSON.stringify(input), encoding: 'utf8', env: { ...env, ...more } });
const call = (command, o = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd: o.cwd || home, session_id: o.session || 's1' });
const reason = (r) => {
  assert.strictEqual(r.status, 0, r.stderr);
  if (!r.stdout) return '';
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'PreToolUse');
  assert.strictEqual(out.permissionDecision, 'ask');
  return out.permissionDecisionReason;
};
const asks = (command, o) => reason(hook(call(command, o)));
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
  passes('tmux new-session -d -s mine "npm run dev"', { session: 'own' });
  passes('tmux send-keys -t mine:0.1 Enter', { session: 'own' });
  assert.match(asks('tmux send-keys -t mine Enter', { session: 'other' }), /"mine"/);
  passes('tmux kill-session -t not-there');
  passes('tmux -L test kill-server');
  passes('tmux capture-pane -p -t theirs; tmux ls');
});

test('an approved tmux session is not asked about again', () => {
  const o = { session: 'approved' };
  assert.match(asks('tmux send-keys -t theirs Enter', o), /theirs/);
  assert.match(asks('tmux send-keys -t theirs Enter', o), /theirs/);
  assert.strictEqual(hook({ ...call('tmux send-keys -t theirs Enter', o), hook_event_name: 'PostToolUse' }, ['--ran']).stdout, '');
  passes('tmux send-keys -t theirs Enter', o);
});

test('incident 2026-12-11: migrations and a seed run with the live env loaded', () => {
  assert.match(asks('cd /x && set -a && . /srv/app/live.env && set +a; (pnpm db:migrate && pnpm db:seed) 2>&1 | tail -3'), /live/);
  assert.match(asks('DATABASE_URL=postgres://u:p@h/shop_live npx drizzle-kit push --force'), /live|production/);
  assert.match(asks('docker exec pg psql -U u -d shop_live -c "DELETE FROM users"'), /live|production/);
  assert.match(asks('psql -c "drop database orders"'), /orders/);
});

test('test databases, and ones this session made, pass', () => {
  passes('pnpm db:migrate && pnpm db:seed');
  passes('. /srv/app/live.env; curl -s localhost');
  passes('psql -d shop_live -c "select count(*) from users"');
  passes('psql -c "DROP DATABASE IF EXISTS shop_ab12_test WITH (FORCE)"');
  passes('psql -c "create database shop_w1"', { session: 'db' });
  passes('psql -c "drop database shop_w1"', { session: 'db' });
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
  const mcp = (name) => reason(hook({ tool_name: name, tool_input: {}, session_id: 's1', cwd: home }));
  for (const t of ['request_rollback', 'request_promote', 'delete_sandbox', 'pause_project', 'replace_domain_dns_records', 'buy_domain']) assert.match(mcp(`mcp__vercel__${t}`), /vercel/i, t);
  assert.match(mcp('mcp__t3-code__t3_project_delete'), /t3/i);
  for (const t of ['mcp__vercel__get_deployment', 'mcp__vercel__list_projects', 'mcp__t3-code__t3_thread_read']) assert.strictEqual(mcp(t), '', t);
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
});

test('a worker resetting its own isolated worktree passes', () => {
  const dir = repo();
  const wt = path.join(dir, '.claude', 'worktrees', 'agent-a1');
  git(dir, 'worktree', 'add', '-q', '-b', 'w', wt);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'two\n');
  passes('git reset --hard main', { cwd: wt });
  assert.match(asks(`git worktree remove --force ${wt}`, { cwd: dir }), /uncommitted/);
  git(wt, 'checkout', '-q', '--', '.');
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
});

test('top-level home folders and agent state ask unless this session made them', () => {
  for (const d of ['clients', '.claude/projects/-root-x', '.ssh']) fs.mkdirSync(path.join(home, d), { recursive: true });
  assert.match(asks('rm -rf ~/clients'), /clients/);
  assert.match(asks('rm -r $HOME/.claude/projects/-root-x'), /projects/);
  assert.match(asks('rm -rf ~/.ssh'), /\.ssh/);
  passes('mkdir -p ~/spike && cd ~/spike', { session: 'dirs' });
  fs.mkdirSync(path.join(home, 'spike'));
  passes('rm -rf ~/spike', { session: 'dirs' });
  passes('rm -rf ~/.cache/pip ~/clients/dist');
  passes(`rm -rf ${path.join(base, 'tmp')}/x /tmp/whatever`);
});

test('rewriting or deleting the default branch asks', () => {
  const dir = repo();
  for (const c of ['git push --force origin main', 'git push -f origin HEAD:master', 'git push origin +main', 'git push --force-with-lease', 'git push origin --delete main', 'git push origin :main', 'git push --mirror', 'gh repo delete a/b --yes', 'gh release delete v1']) {
    assert.notStrictEqual(asks(c, { cwd: dir }), '', c);
  }
  git(dir, 'checkout', '-q', '-b', 'agent/x');
  for (const c of ['git push -f', 'git push --force-with-lease origin agent/x', 'git push origin --delete agent/old', 'git push -u origin agent/x', 'git push origin main', 'gh pr merge 3 --merge']) passes(c, { cwd: dir });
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

test('a service this session started may be stopped, and a restart asks only for a network link', () => {
  const o = { session: 'svc' };
  passes('systemctl start demo-app', o);
  passes('systemctl stop demo-app.service', o);
  passes('systemctl restart nginx');
  assert.match(asks('systemctl restart tailscaled'), /connected through/);
});

test('words that only look like paths or names pass', () => {
  passes("sed -i -e '/^<<<<<<< /d' -e '/^>>>>>>> /d' src/a.ts");
  passes('sed -i "s|^A = ROOT / \\"bin\\" / \\"wsh\\"|&|" tests/a.py');
  passes('chown -R dev:dev "/home/dev/my app"');
});

test('a for loop over plain words is judged for each word', () => {
  const o = { session: 'loop' };
  passes('for d in one two; do psql -c "create database $d"; done', o);
  passes('for d in one two; do psql -c "drop database if exists $d with (force)"; done', o);
  assert.match(asks('for d in one three; do psql -c "drop database if exists $d"; done', o), /"three"/);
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
