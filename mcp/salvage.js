// Helpers for a hub run that is stopped or times out: end its whole process group, keep a
// capped copy of its output on disk, and save leftover edits from a hub-made worktree.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_OUTPUT_BYTES = 5 * 1024 * 1024; // Per stream. Past it the file stops growing: the first 5 MB stay.
const TAIL_BYTES = 64 * 1024; // What stays in memory for the reply.
const GRACE_MS = 5000;

// The first part of a stream goes to a file, up to the cap; the last part stays in memory.
function capture(file) {
  let written = 0;
  let capped = false;
  let tail = '';
  return {
    add(chunk) {
      const text = String(chunk);
      tail = (tail + text).slice(-TAIL_BYTES);
      if (capped) return;
      const room = MAX_OUTPUT_BYTES - written;
      const piece = Buffer.byteLength(text) <= room ? text : Buffer.from(text).subarray(0, room).toString();
      try {
        fs.appendFileSync(file, piece);
        written += Buffer.byteLength(piece);
        if (piece.length < text.length) {
          capped = true;
          fs.appendFileSync(file, '\n[dami: 5 MB cap reached, later output was not saved here]\n');
        }
      } catch { capped = true; }
    },
    tail: () => tail,
  };
}

const alive = (pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The child was started with detached: true, so it leads a group of its own and -pid names
// only that group. Never call this for a child that was not started that way.
async function killGroup(child, { graceMs = GRACE_MS } = {}) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  const send = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
  send('SIGTERM');
  const until = Date.now() + graceMs;
  while (alive(child.pid) && Date.now() < until) await sleep(100);
  if (alive(child.pid)) send('SIGKILL');
}

function git(cwd, args) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'dami', GIT_AUTHOR_EMAIL: 'dami@localhost',
    GIT_COMMITTER_NAME: 'dami', GIT_COMMITTER_EMAIL: 'dami@localhost',
  };
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.error && r.error.message || '').trim() };
}

// Commit leftover edits of an isolated write run on its own branch. The caller has already
// ended the process group. Returns fields for the run record, and `note` for the error text.
function salvage(hubDir, run, id, status) {
  const tree = run.cwd && path.resolve(run.cwd);
  const isolated = run.isolated === true && !run.host && run.mode === 'write' && run.branch && run.start
    && tree && tree.startsWith(path.join(path.resolve(hubDir), 'worktrees') + path.sep);
  if (!isolated) return {};
  const fields = {};
  let problem = '';
  const dirty = git(tree, ['status', '--porcelain']);
  if (!dirty.ok) problem = dirty.err;
  else if (dirty.out) {
    const added = git(tree, ['add', '-A']);
    const done = added.ok && git(tree, ['commit', '-q', '--no-verify', '-m', `dami: unfinished work from ${id} (${status})`]);
    if (!added.ok || !done.ok) {
      problem = (added.ok ? done.err : added.err) || 'git failed';
      if (added.ok) git(tree, ['reset', '-q']);
    } else fields.salvaged = true;
  }
  const ahead = git(tree, ['rev-list', '--count', `${run.start}..HEAD`]);
  if (ahead.ok) fields.commits = Number(ahead.out) || 0;
  const n = fields.commits || 0;
  const where = `on ${run.branch}`;
  if (problem) fields.note = `Could not save unfinished edits (git: ${problem.split('\n')[0].slice(0, 200)}); the folder was left as it is.${n ? ` ${n} commit${n === 1 ? ' is' : 's are'} ${where}.` : ''}`;
  else if (fields.salvaged) fields.note = `${n} commit${n === 1 ? '' : 's'} and unfinished edits ${n === 1 ? 'is' : 'are'} ${where}.`;
  else if (n) fields.note = `${n} commit${n === 1 ? ' is' : 's are'} ${where}.`;
  return fields;
}

module.exports = { MAX_OUTPUT_BYTES, capture, killGroup, salvage };
