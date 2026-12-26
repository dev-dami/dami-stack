// Helpers for a hub run that is stopped or times out: end its whole process group, keep a
// capped copy of its output on disk, and save leftover edits from a hub-made worktree.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');

const MAX_OUTPUT_BYTES = 5 * 1024 * 1024; // Per stream. Past it the file stops growing: the first 5 MB stay.
const TAIL_BYTES = 64 * 1024; // What stays in memory for the reply.
const GRACE_MS = 5000;

// The first part of a stream goes to a file as raw bytes, up to the cap; the last part stays
// in memory, decoded so a character split across chunks survives.
function capture(file) {
  let written = 0;
  let capped = false;
  let tail = '';
  const decoder = new StringDecoder('utf8');
  return {
    add(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      tail = (tail + decoder.write(buf)).slice(-TAIL_BYTES);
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

function git(cwd, args, extraEnv) {
  const env = {
    ...process.env, ...extraEnv,
    GIT_AUTHOR_NAME: 'dami', GIT_AUTHOR_EMAIL: 'dami@localhost',
    GIT_COMMITTER_NAME: 'dami', GIT_COMMITTER_EMAIL: 'dami@localhost',
  };
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || r.error && r.error.message || '').trim() };
}

// Save what an isolated write run left. The caller has already ended the process group.
// On the run's own branch the leftovers become a commit there. In any other state (the agent
// switched branch or detached HEAD) HEAD, the real index and every existing branch stay as
// they are: the work goes into a new branch dami/<id>-unfinished through a temporary index.
// Returns fields for the run record, and `note` for the error text.
function salvage(hubDir, run, id, status) {
  const tree = run.cwd && path.resolve(run.cwd);
  const isolated = run.isolated === true && !run.host && run.mode === 'write' && run.branch && run.start
    && tree && tree.startsWith(path.join(path.resolve(hubDir), 'worktrees') + path.sep);
  if (!isolated) return {};
  const fields = {};
  const subject = `dami: unfinished work from ${id} (${status})`;
  const count = (ref) => { const r = git(tree, ['rev-list', '--count', `${run.start}..${ref}`]); return r.ok ? Number(r.out) || 0 : 0; };
  const own = count(`refs/heads/${run.branch}`);
  fields.commits = own;
  const dirty = git(tree, ['status', '--porcelain']);
  if (!dirty.ok) { fields.note = `Could not read the tree (git: ${dirty.err.split('\n')[0].slice(0, 200)}); it was left as it is.`; return fields; }
  const head = git(tree, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const current = head.ok ? head.out : null;
  const conflicts = git(tree, ['ls-files', '-u']).out ? ' The edits contain conflict markers.' : '';
  const plural = (n, one, many) => (n === 1 ? one : many);
  let problem = '';
  let holder = run.branch;

  if (current === run.branch) {
    if (dirty.out) {
      const added = git(tree, ['add', '-A']);
      const done = added.ok && git(tree, ['commit', '-q', '--no-verify', '-m', subject]);
      if (!added.ok || !done.ok) {
        problem = (added.ok ? done.err : added.err) || 'git failed';
        if (added.ok) git(tree, ['reset', '-q']);
      } else fields.salvaged = true;
    }
  } else {
    holder = `dami/${id}-unfinished`;
    const headSha = git(tree, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
    const keepCommits = !current && headSha.ok && count('HEAD') > 0;
    if (dirty.out || keepCommits) {
      let sha = headSha.out;
      const gitDir = git(tree, ['rev-parse', '--absolute-git-dir']).out;
      const index = path.join(gitDir, `dami-salvage-index-${id}`);
      try {
        if (!headSha.ok) throw new Error('no HEAD commit');
        if (dirty.out) {
          const env = { GIT_INDEX_FILE: index };
          const steps = [['read-tree', 'HEAD'], ['add', '-A']].map((a) => git(tree, a, env));
          const bad = steps.find((r) => !r.ok);
          if (bad) throw new Error(bad.err);
          const written = git(tree, ['write-tree'], env);
          const made = written.ok && git(tree, ['commit-tree', written.out, '-p', 'HEAD', '-m', subject], env);
          if (!written.ok || !made.ok) throw new Error((written.ok ? made.err : written.err) || 'commit-tree failed');
          sha = made.out;
          fields.salvaged = true;
        }
        const ref = git(tree, ['update-ref', `refs/heads/${holder}`, sha, '0000000000000000000000000000000000000000']);
        if (!ref.ok) throw new Error(`${holder} already exists or cannot be created`);
      } catch (e) {
        problem = e.message || 'git failed';
        delete fields.salvaged;
      } finally { fs.rmSync(index, { force: true }); }
    } else holder = null;
    const was = current ? `branch ${current}` : 'a detached HEAD';
    if (problem) fields.note = `The tree was on ${was}, not ${run.branch}. Could not save its work (git: ${problem.split('\n')[0].slice(0, 200)}); the folder was left as it is.`;
    else if (holder) fields.note = `The tree was on ${was}, not ${run.branch}, so nothing was committed there. ${fields.salvaged ? 'Its unfinished edits are' : 'Its commits are'} on ${holder}.${conflicts && fields.salvaged ? conflicts : ''}${own ? ` ${own} ${plural(own, 'commit is', 'commits are')} on ${run.branch}.` : ''}`;
    else if (own) fields.note = `The tree was on ${was}, not ${run.branch}. ${own} ${plural(own, 'commit is', 'commits are')} on ${run.branch}.`;
    return fields;
  }

  if (problem) fields.note = `Could not save unfinished edits (git: ${problem.split('\n')[0].slice(0, 200)}); the folder was left as it is.${own ? ` ${own} ${plural(own, 'commit is', 'commits are')} on ${holder}.` : ''}`;
  else if (fields.salvaged) fields.note = `${own} ${plural(own, 'commit', 'commits')} and unfinished edits are on ${holder}.${conflicts}`;
  else if (own) fields.note = `${own} ${plural(own, 'commit is', 'commits are')} on ${holder}.`;
  return fields;
}

module.exports = { MAX_OUTPUT_BYTES, capture, killGroup, salvage };
