// The Stop hook nudges once for a missing status shape while work runs, and for GitHub
// links hidden behind markdown text. It stays silent otherwise.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const HOOK = path.join(__dirname, '..', 'bin', 'stop-check.js');
const PR = 'https://github.com/o/r/pull/3';

// Runs in an empty temp dir with an empty hub, so no real team state leaks in.
function check(input, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-stop-'));
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, DAMI_HUB_DIR: path.join(tmp, 'hub'), DAMI_RUN: '', DAMI_STOP_CHECK: '', DAMI_AUTOPILOT: '', ...extra };
  const body = typeof input === 'string' ? input : JSON.stringify({ cwd: tmp, ...input });
  const r = spawnSync(process.execPath, [HOOK], { cwd: tmp, env, input: body, encoding: 'utf8' });
  fs.rmSync(tmp, { recursive: true, force: true });
  assert.strictEqual(r.status, 0);
  return r.stdout;
}

test('running work without a Done: line is blocked', () => {
  const out = JSON.parse(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }));
  assert.strictEqual(out.decision, 'block');
  assert.ok(out.reason.includes('Done:'));
});

test('running work with a Done: no line passes', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'Done: no\n## Running  tests' }), '');
});

test('a silent wake while work runs passes', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: '' }), '');
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: '  \n' }), '');
});

test('a bold Done: line passes', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: '**Done:** no\n## Running  tests' }), '');
});

test('a second stop in a row passes', () => {
  assert.strictEqual(check({ stop_hook_active: true, background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }), '');
});

test('a GitHub link behind markdown text is blocked with the raw URL', () => {
  const out = JSON.parse(check({ last_assistant_message: `Opened [PR #3](${PR})` }));
  assert.strictEqual(out.decision, 'block');
  assert.ok(out.reason.includes(PR));
  assert.ok(!out.reason.includes('Done:'));
});

test('the same link also shown bare passes', () => {
  assert.strictEqual(check({ last_assistant_message: `Opened [PR #3](${PR})\n\n## Links\n${PR}` }), '');
});

test('a subagent stop passes, even with work running', () => {
  assert.strictEqual(check({ agent_id: 'a1', background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }), '');
  assert.strictEqual(check({ agent_type: 'worker', background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }), '');
});

test('a sidechain transcript passes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-side-'));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'All set.' }] } })}\n`);
  assert.strictEqual(check({ transcript_path: file, background_tasks: [{ id: 'b1' }] }), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the one-line Done: no passes', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'C landed.\nDone: no — 2 workers, back when they land' }), '');
});

test('DAMI_AUTOPILOT=1 skips the Done rule but keeps the link rule', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }, { DAMI_AUTOPILOT: '1' }), '');
  assert.ok(check({ last_assistant_message: `Opened [PR #3](${PR})` }, { DAMI_AUTOPILOT: '1' }).includes(PR));
});

// A bench board's claims count as running work only while the board is fresh.
function boardCheck(ageMs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-board-'));
  const git = (args) => spawnSync('git', args, { cwd: tmp, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git(['init', '-q']);
  git(['commit', '-q', '--allow-empty', '-m', 'root']);
  const id = git(['rev-list', '--max-parents=0', 'HEAD']).stdout.trim().slice(0, 7);
  const bench = path.join(tmp, '.dami', 'bench', id);
  fs.mkdirSync(bench, { recursive: true });
  const board = path.join(bench, 'board.md');
  fs.writeFileSync(board, '- c1 slice [claimed codex-1]\n');
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(board, when, when);
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, DAMI_HUB_DIR: path.join(tmp, 'hub'), DAMI_RUN: '', DAMI_STOP_CHECK: '', DAMI_AUTOPILOT: '' };
  const r = spawnSync(process.execPath, [HOOK], { cwd: tmp, env, input: JSON.stringify({ cwd: tmp, last_assistant_message: 'All set.' }), encoding: 'utf8' });
  fs.rmSync(tmp, { recursive: true, force: true });
  return r.stdout;
}

test('a fresh claimed board counts as running, a 3-hour-old one does not', () => {
  assert.ok(boardCheck(60000).includes('Done:'));
  assert.strictEqual(boardCheck(3 * 3600000), '');
});

// Several stops in one session share a HOME, so the hook's memory carries between them.
function session(id = 's1') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-sess-'));
  const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, DAMI_HUB_DIR: path.join(tmp, 'hub'), DAMI_RUN: '', DAMI_STOP_CHECK: '', DAMI_AUTOPILOT: '', DAMI_ROLE: '' };
  const stop = (input) => spawnSync(process.execPath, [HOOK], { cwd: tmp, env, input: JSON.stringify({ cwd: tmp, session_id: id, ...input }), encoding: 'utf8' }).stdout;
  return { stop, tmp, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('the same running set nudges once per session, a new task nudges again', () => {
  const s = session();
  assert.strictEqual(JSON.parse(s.stop({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' })).decision, 'block');
  assert.strictEqual(s.stop({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'Still going.' }), '');
  assert.strictEqual(JSON.parse(s.stop({ background_tasks: [{ id: 'b1' }, { id: 'b2' }], last_assistant_message: 'More.' })).decision, 'block');
  s.done();
});

test('DAMI_ROLE=worker passes', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }, { DAMI_ROLE: 'worker' }), '');
});

test('the running reason is self-contained', () => {
  const out = JSON.parse(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: 'All set.' }));
  assert.ok(out.reason.includes('Done: no'));
  assert.ok(!out.reason.includes('artifacts.md'));
});

test('an earlier Done: line since the user last spoke passes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-tx-'));
  const file = path.join(tmp, 't.jsonl');
  const line = (role, text) => JSON.stringify({ type: role, message: { role, content: [{ type: 'text', text }] } });
  fs.writeFileSync(file, `${line('user', 'go')}\n${line('assistant', 'Done: no — tests run')}\n${line('assistant', 'Tests half way.')}\n`);
  assert.strictEqual(check({ transcript_path: file, background_tasks: [{ id: 'b1' }], last_assistant_message: 'Tests half way.' }), '');
  fs.writeFileSync(file, `${line('assistant', 'Done: no — tests run')}\n${line('user', 'and now?')}\n${line('assistant', 'Tests half way.')}\n`);
  assert.ok(check({ transcript_path: file, background_tasks: [{ id: 'b1' }], last_assistant_message: 'Tests half way.' }).includes('block'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('empty stdin passes', () => {
  assert.strictEqual(check(''), '');
});

test('hub workers pass', () => {
  assert.strictEqual(check({ background_tasks: [{ id: 'b1' }], last_assistant_message: `All set [PR](${PR})` }, { DAMI_RUN: '1' }), '');
});

test('DAMI_STOP_CHECK=0 turns it off', () => {
  assert.strictEqual(check({ last_assistant_message: `Opened [PR #3](${PR})` }, { DAMI_STOP_CHECK: '0' }), '');
});

test('without last_assistant_message it reads the transcript tail', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-tx-'));
  const file = path.join(tmp, 't.jsonl');
  const line = (role, text) => JSON.stringify({ type: role, message: { role, content: [{ type: 'text', text }] } });
  fs.writeFileSync(file, `${line('user', 'go')}\n${line('assistant', `Opened [PR #3](${PR})`)}\n`);
  const out = JSON.parse(check({ transcript_path: file }));
  assert.ok(out.reason.includes(PR));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('links to files or other hosts pass', () => {
  assert.strictEqual(check({ last_assistant_message: 'See [x](https://github.com/o/r/blob/main/x.js) and [d](https://example.com/a)' }), '');
});

// A repo with one commit and a hub state holding the given runs, as the hook would read it.
function hubRepo(runs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-stop-hub-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const git = (...args) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' }).stdout.trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  const hub = path.join(tmp, 'hub');
  const team = path.join(hub, git('rev-list', '--max-parents=0', 'HEAD').slice(0, 7));
  fs.mkdirSync(team, { recursive: true });
  fs.writeFileSync(path.join(team, 'state.json'), JSON.stringify({ runs }));
  const stop = (msg) => {
    const r = spawnSync(process.execPath, [HOOK], {
      cwd: repo, env: { ...process.env, HOME: tmp, DAMI_HUB_DIR: hub, DAMI_RUN: '', DAMI_STOP_CHECK: '' }, input: JSON.stringify({ cwd: repo, last_assistant_message: msg }), encoding: 'utf8',
    });
    return r.stdout;
  };
  return { stop, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('a ghost hub run, dead pid or long past its timeout, does not block', () => {
  const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;
  const ghosts = hubRepo({
    r1: { status: 'running', pid: deadPid, started: Date.now() - 3 * 3600000, timeoutMinutes: 15 },
    r2: { status: 'running', pid: deadPid, started: Date.now() - 60000, timeoutMinutes: 15 },
    r3: { status: 'running', pid: process.pid, started: Date.now() - 3 * 3600000, timeoutMinutes: 15 },
  });
  assert.strictEqual(ghosts.stop('All set.'), '');
  ghosts.done();

  const live = hubRepo({ r1: { status: 'running', pid: process.pid, started: Date.now() - 60000, timeoutMinutes: 15 } });
  assert.strictEqual(JSON.parse(live.stop('All set.')).decision, 'block');
  live.done();
});
