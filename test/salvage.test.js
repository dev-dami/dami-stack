// A hub run that times out or is stopped must keep its work and leave no processes behind.
// The stand-in agent starts a grandchild, edits files and commits once, then hangs.
const assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const test = require('node:test');

const SERVER = path.join(__dirname, '..', 'bin', 'dami-mcp.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-salvage-'));
const fakeAgent = path.join(tmp, 'fake-agent.js');
const fakeCli = path.join(tmp, 'fake-agent');
fs.writeFileSync(fakeAgent, `
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  if (input.includes('please block')) { console.log('BLOCKED: no shell here'); return; }
  const pidfile = (input.match(/pidfile=(\\S+)/) || [])[1];
  const g = (...a) => execFileSync('git', ['-c', 'user.name=agent', '-c', 'user.email=a@b', ...a], { stdio: 'ignore' });
  if (input.includes('please edit')) {
    fs.writeFileSync('step.txt', 'one');
    g('add', 'step.txt'); g('commit', '-m', 'step one');
    fs.writeFileSync('wip.txt', 'unfinished');
    fs.writeFileSync('junk.log', 'ignored');
  }
  if (pidfile) fs.writeFileSync(pidfile, String(spawn('sleep', ['300'], { stdio: 'ignore' }).pid));
  console.log('started \\x1b[31mwork\\x1b[0m');
  setTimeout(() => {}, 300000);
});`);
fs.writeFileSync(fakeCli, `#!/bin/sh\nexec node "${fakeAgent}" "$@"\n`);
fs.chmodSync(fakeCli, 0o755);

function repo(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' });
  g('init', '-q'); fs.writeFileSync(path.join(dir, '.gitignore'), '*.log\n'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  g('add', '-A'); g('commit', '-qm', 'init');
  return dir;
}
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();

function connect(cwd) {
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, DAMI_HUB_DIR: path.join(tmp, 'hub'), DAMI_HUB_CWD: cwd, DAMI_AGENT: '', DAMI_CLI_CODEX: fakeCli, DAMI_HOSTS_FILE: path.join(tmp, 'hosts.json'), DAMI_HOST_CHECK: '0' },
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
  assert.match(run.error, new RegExp(`^No reply within 0\\.05 minutes\\. 2 commits and unfinished edits are on ${run.branch}\\.`));
  assert.strictEqual(run.commits, 2);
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
  assert.strictEqual(run.commits, 2);
  assert.match(run.error, new RegExp(`on ${run.branch}\\.`));
  assert.ok(dead(Number(fs.readFileSync(pidfile, 'utf8'))), 'grandchild must be dead');
  assert.match(git(cwd, 'log', '-1', '--format=%s', run.branch), /\(stopped\)$/);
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
