// Helpers for a hub run that is stopped or times out: end its whole process group, keep a
// capped copy of its output on disk, and save leftover edits from a hub-made worktree.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');

const MAX_OUTPUT_BYTES = 5 * 1024 * 1024; // Per stream. Past it the file stops growing: the first 5 MB stay.
const KEEP_CHARS = 64 * 1024; // What stays in memory for the reply, from each end.
const GRACE_MS = 5000;

// The first part of a stream goes to a file as raw bytes, up to the cap; both ends stay
// in memory, decoded so a character split across chunks survives.
function capture(file) {
  let written = 0;
  let capped = false;
  let head = '';
  let tail = '';
  const decoder = new StringDecoder('utf8');
  return {
    add(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const text = decoder.write(buf);
      if (head.length < KEEP_CHARS) head = (head + text).slice(0, KEEP_CHARS);
      tail = (tail + text).slice(-KEEP_CHARS);
      if (capped) return;
      try {
        const piece = buf.subarray(0, MAX_OUTPUT_BYTES - written);
        fs.appendFileSync(file, piece);
        written += piece.length;
        if (piece.length < buf.length) {
          capped = true;
          fs.appendFileSync(file, '\n[dami: 5 MB cap reached, later output was not saved here]\n');
        }
      } catch { capped = true; }
    },
    head: () => head,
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

const GIT_TIMEOUT_MS = 60 * 1000; // Per call. DAMI_GIT_TIMEOUT_MS overrides it.

// Nothing here may hang the run: hooks, fsmonitor and auto-gc are off, and each call is timed.
// A timeout sends SIGTERM, on which git removes its own lock files, and then ends whatever git
// had started (a filter, say), which the call's own process group makes reachable.
function git(cwd, args, { env: extraEnv, input, encoding = 'utf8' } = {}) {
  const env = {
    ...process.env, ...extraEnv,
    GIT_AUTHOR_NAME: 'dami', GIT_AUTHOR_EMAIL: 'dami@localhost',
    GIT_COMMITTER_NAME: 'dami', GIT_COMMITTER_EMAIL: 'dami@localhost',
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
  };
  const off = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'commit.gpgsign=false', 'gc.auto=0', 'maintenance.auto=false'];
  const timeout = Number(process.env.DAMI_GIT_TIMEOUT_MS) || GIT_TIMEOUT_MS;
  const posix = process.platform !== 'win32';
  const r = spawnSync('git', [...off.flatMap((c) => ['-c', c]), ...args], {
    cwd, env, input, encoding, timeout, killSignal: 'SIGTERM', detached: posix, windowsHide: true, maxBuffer: 256 * 1024 * 1024,
  });
  if (posix && r.error && r.pid > 0) { try { process.kill(-r.pid, 'SIGKILL'); } catch { /* none left */ } }
  const err = r.error && r.error.code === 'ETIMEDOUT' ? `git ${args[0]} timed out after ${timeout / 1000} s` : r.stderr || (r.error && r.error.message) || '';
  return { ok: !r.error && r.status === 0, out: (r.stdout || '').trim(), err: err.trim() };
}

// The same, for a step that must work: returns its output or throws.
function must(cwd, args, options) {
  const r = git(cwd, args, options);
  if (!r.ok) throw new Error(r.err || `git ${args[0]} failed`);
  return r.out;
}

// Puts the staged content on a new branch. An index with unmerged entries cannot be written as
// a tree, so there each stage gets a folder: stage-0 (merged), stage-1 (base), stage-2 (ours),
// stage-3 (theirs).
function keepStaged(tree, index, unmerged, head, branch, id) {
  let env = { GIT_INDEX_FILE: index };
  if (unmerged) {
    // latin1 keeps path bytes that are not UTF-8.
    const entries = must(tree, ['ls-files', '-s', '-z'], { env, encoding: 'latin1' }).split('\0').filter(Boolean);
    const input = entries.map((e) => `${e.replace(/^(\d+ \w+) (\d)\t/, '$1 0\tstage-$2/')}\0`).join('');
    env = { GIT_INDEX_FILE: `${index}-stages` };
    must(tree, ['update-index', '-z', '--index-info'], { env, input: Buffer.from(input, 'latin1') });
  }
  const written = must(tree, ['write-tree'], { env });
  const subject = `dami: staged content from ${id}${unmerged ? ' (one folder per merge stage)' : ''}`;
  const sha = must(tree, ['commit-tree', written, '-p', head, '-m', subject]);
  const ref = git(tree, ['update-ref', `refs/heads/${branch}`, sha, '']);
  if (!ref.ok) throw new Error(`${branch} already exists or cannot be created: ${ref.err}`);
}

// Save what an isolated write run left. The caller has already ended the process group.
// Everything is staged in a copy of the index, so a failure at any step leaves the tree and its
// real index as they were. On the run's own branch the leftovers become a commit there, and the
// real index then follows it. In any other state (the agent switched branch or detached HEAD)
// HEAD, the real index and every existing branch stay as they are: the work goes into a new
// branch dami/<id>-unfinished. Staged content that the files no longer hold goes to a new
// branch dami/<id>-staged first.
// Returns fields for the run record, and `note` for the error text.
function salvage(hubDir, run, id, status) {
  const tree = run.cwd && path.resolve(run.cwd);
  const isolated = run.isolated === true && !run.host && run.mode === 'write' && run.branch && run.start
    && tree && tree.startsWith(path.join(path.resolve(hubDir), 'worktrees') + path.sep);
  if (!isolated) return {};
  const fields = {};
  const notes = [];
  const short = (text) => text.split('\n')[0].slice(0, 200);
  const gitDir = git(tree, ['rev-parse', '--absolute-git-dir']).out;
  const finish = () => {
    // Left by a git that was killed outright, the agent's or ours.
    const locks = gitDir ? ['index.lock', 'HEAD.lock'].map((f) => path.join(gitDir, f)).filter((f) => fs.existsSync(f)) : [];
    if (locks.length) notes.push(`A stopped git left ${locks.join(' and ')}; delete it before using git in that folder.`);
    if (notes.length) fields.note = notes.join(' ');
    return fields;
  };
  const count = (ref) => { const r = git(tree, ['rev-list', '--count', `${run.start}..${ref}`]); return r.ok ? Number(r.out) || 0 : 0; };
  const own = count(`refs/heads/${run.branch}`);
  fields.commits = own;
  const dirty = git(tree, ['status', '--porcelain']);
  if (!gitDir || !dirty.ok) { notes.push(`Could not read the tree (git: ${short(dirty.err)}); it was left as it is.`); return finish(); }
  const symbolic = git(tree, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const current = symbolic.ok ? symbolic.out : null;
  const onOwn = current === run.branch;
  const holder = onOwn ? run.branch : `dami/${id}-unfinished`;
  const staged = `dami/${id}-staged`;
  const ownText = `${own} ${own === 1 ? 'commit is' : 'commits are'} on ${run.branch}.`;
  let unmerged = false;
  let edits = false;
  let commitsKept = false;
  let stagedKept = false;
  let problem = '';
  let indexProblem = '';

  const index = path.join(gitDir, `dami-salvage-index-${id}`);
  try {
    unmerged = Boolean(must(tree, ['ls-files', '-u']));
    const keepCommits = !current && count('HEAD') > 0;
    if (dirty.out || keepCommits) {
      const head = must(tree, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
      let sha = head;
      if (dirty.out) {
        const env = { GIT_INDEX_FILE: index };
        const real = path.join(gitDir, 'index');
        if (fs.existsSync(real)) fs.copyFileSync(real, index);
        // Both status columns set: the index may hold something that neither HEAD nor the file does.
        if (unmerged || dirty.out.split('\n').some((line) => /^[^ ?!][^ ]/.test(line))) {
          keepStaged(tree, index, unmerged, head, staged, id);
          stagedKept = true;
        }
        must(tree, ['add', '-A'], { env });
        const written = must(tree, ['write-tree'], { env });
        const changed = written !== must(tree, ['rev-parse', 'HEAD^{tree}']);
        const subject = `dami: unfinished work from ${id} (${status})`;
        if (changed && onOwn) must(tree, ['commit', '-q', '--no-verify', '-m', subject], { env });
        else if (changed) sha = must(tree, ['commit-tree', written, '-p', head, '-m', subject]);
        edits = changed;
      }
      if (onOwn && edits) {
        const reset = git(tree, ['reset', '-q']);
        if (!reset.ok) indexProblem = reset.err || 'git reset failed';
      } else if (!onOwn && (edits || keepCommits)) {
        const ref = git(tree, ['update-ref', `refs/heads/${holder}`, sha, '']);
        if (!ref.ok) throw new Error(`${holder} already exists or cannot be created: ${ref.err}`);
        commitsKept = !edits;
      }
    }
  } catch (e) {
    problem = e.message || 'git failed';
    edits = false;
  } finally {
    for (const f of [index, `${index}-stages`]) for (const end of ['', '.lock']) fs.rmSync(f + end, { force: true });
  }
  if (edits || stagedKept) fields.salvaged = true;

  const failed = `(git: ${short(problem)}); the folder was left as it is.`;
  if (onOwn) {
    if (problem) notes.push(`Could not save unfinished edits ${failed}`);
    if (edits) notes.push(`${own} ${own === 1 ? 'commit' : 'commits'} and unfinished edits are on ${holder}.`);
    else if (own) notes.push(ownText);
  } else {
    const was = `The tree was on ${current ? `branch ${current}` : 'a detached HEAD'}, not ${run.branch}`;
    if (problem) notes.push(`${was}. Could not save its work ${failed}`);
    else if (edits || commitsKept) notes.push(`${was}, so nothing was committed there. ${edits ? 'Its unfinished edits are' : 'Its commits are'} on ${holder}.`);
    else if (own || stagedKept) notes.push(`${was}.`);
    if (own) notes.push(ownText);
  }
  if (edits && unmerged) notes.push('The edits contain conflict markers.');
  if (stagedKept) notes.push(`${unmerged ? 'The unmerged index, one folder per merge stage, is' : 'Staged content that differs from the files is'} on ${staged}.`);
  if (indexProblem) notes.push(`The edits are committed, but the folder's index still shows the old state (git: ${short(indexProblem)}).`);
  return finish();
}

module.exports = { MAX_OUTPUT_BYTES, capture, killGroup, salvage };
