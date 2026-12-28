// Helpers for a hub run that is stopped or times out: end its whole process group, keep a
// capped copy of its output on disk, and save leftover edits from a hub-made worktree.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { gitEnv } = require('./cleanup');
const { withoutRepoEnv } = require('./repo-env');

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
    // The whole stream, for output that must be parsed: from memory when it fits there, else the file.
    all: () => {
      if (head.length < KEEP_CHARS) return head;
      try { return fs.readFileSync(file, 'utf8'); } catch { return tail; }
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

// Only a positive whole number counts: spawnSync throws on the likes of 1.5, -1 and Infinity.
function gitTimeout(value = process.env.DAMI_GIT_TIMEOUT_MS) {
  const ms = Number(value);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : GIT_TIMEOUT_MS;
}

// Nothing here may hang the run: hooks, fsmonitor and auto-gc are off, and each call is timed.
// A timeout sends SIGTERM, on which git removes its own lock files, and then ends whatever git
// had started (a filter, say), which the call's own process group makes reachable.
function git(cwd, args, { env: extraEnv, input, encoding = 'utf8' } = {}) {
  const env = {
    ...gitEnv(), ...extraEnv,
    GIT_AUTHOR_NAME: 'dami', GIT_AUTHOR_EMAIL: 'dami@localhost',
    GIT_COMMITTER_NAME: 'dami', GIT_COMMITTER_EMAIL: 'dami@localhost',
    GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
  };
  const off = ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'commit.gpgsign=false', 'gc.auto=0', 'maintenance.auto=false'];
  const timeout = gitTimeout();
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

// Creates a branch at sha under the first free name of base, base-2, base-3 and so on, and
// returns that name. The empty old value makes git refuse a name that exists after all.
function newBranch(tree, base, sha) {
  // Lists the branch itself and any branch below it, which blocks the name just the same.
  const taken = (name) => Boolean(must(tree, ['for-each-ref', '--count=1', '--format=x', `refs/heads/${name}`]));
  for (let n = 1; n <= 100; n += 1) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (taken(name)) continue;
    const ref = git(tree, ['update-ref', `refs/heads/${name}`, sha, '']);
    if (ref.ok) return name;
    if (!taken(name)) throw new Error(`${name} cannot be created: ${ref.err}`);
  }
  throw new Error(`${base} and its next 99 names already exist`);
}

// The copy keeps the index's time, in whole seconds: git compares it with file times to know
// which entries it must read again, so a newer copy would hide an edit made in that second.
function copyIndex(from, to) {
  const { mtimeMs } = fs.statSync(from);
  fs.copyFileSync(from, to);
  fs.utimesSync(to, Math.floor(mtimeMs / 1000), Math.floor(mtimeMs / 1000));
}

// Paths from a latin1 git call, which keeps bytes that are not UTF-8.
const pathText = (p) => Buffer.from(p, 'latin1').toString('utf8');

// Edited files that git status and git add pass over because they are flagged assume-unchanged
// (lower-case tag) or skip-worktree (S). The flags are cleared only in a scratch index. A
// skip-worktree file that is absent is a sparse checkout's normal state, not an edit.
function hiddenEdits(tree, real, scratch) {
  const flagged = must(tree, ['ls-files', '-v', '-z'], { encoding: 'latin1' }).split('\0').filter((e) => /^[a-zS] /.test(e));
  const onDisk = (p) => { try { fs.lstatSync(Buffer.concat([Buffer.from(tree + path.sep), Buffer.from(p, 'latin1')])); return true; } catch { return false; } };
  const paths = new Set(flagged.filter((e) => !/^s/i.test(e) || onDisk(e.slice(2))).map((e) => e.slice(2)));
  if (!paths.size) return [];
  copyIndex(real, scratch);
  const env = { GIT_INDEX_FILE: scratch };
  const input = Buffer.from([...paths].map((p) => `${p}\0`).join(''), 'latin1');
  for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) must(tree, ['update-index', flag, '-z', '--stdin'], { env, input });
  const changed = must(tree, ['diff', '--name-only', '-z', '--no-ext-diff', '--no-relative', '--ignore-submodules=dirty'], { env, encoding: 'latin1' });
  return changed.split('\0').filter((p) => paths.has(p)).map(pathText);
}

// Submodules with new commits, edits or untracked files inside, whatever the ignore settings say.
function dirtySubmodules(tree) {
  const out = must(tree, ['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=no', '--ignore-submodules=none'], { encoding: 'latin1' });
  return out.split('\0').map((e) => /^(?:1 \S+ S(?!\.\.\.)\S+ (?:\S+ ){5}|u \S+ S(?!\.\.\.)\S+ (?:\S+ ){7})([^]+)$/.exec(e)).filter(Boolean).map((m) => pathText(m[1]));
}

// Submodules and nested repos that the saved tree records as no more than a commit id.
function savedLinks(tree, head, written) {
  const parts = must(tree, ['diff-tree', '-r', '-z', '--raw', '--no-renames', head, written], { encoding: 'latin1' }).split('\0');
  return parts.filter((_, i) => i % 2 && /^:\d+ 160000 /.test(parts[i - 1])).map(pathText);
}

function nameSome(names) {
  const shown = names.slice(0, 5).map((n) => n.replace(/[\x00-\x1f\x7f]/g, '?')).join(', ');
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

// Puts the staged content on a new branch and returns its name. An index with unmerged entries cannot be written as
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
  return newBranch(tree, branch, sha);
}

// The branch HEAD names (null when detached) and the commit it is at ('' when there is none).
function headState(tree) {
  const name = git(tree, ['symbolic-ref', '-q', 'HEAD']);
  return { current: name.ok ? name.out.replace(/^refs\/heads\//, '') : null, head: git(tree, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']).out };
}

// Save what an isolated write run left. The caller has already ended the process group.
// Everything is staged in a copy of the index, so a failure at any step leaves the tree and its
// real index as they were. On the run's own branch the leftovers become a commit there, and the
// real index then follows it. Someone may check out another branch meanwhile, so nothing is
// committed through HEAD: the branch is moved by name, from the commit the edits were read on.
// A merge the agent had begun gets its parents in that commit; its state files stay.
// In any other state (the agent switched branch or detached HEAD, or the branch can't be moved)
// HEAD, the real index and every existing branch stay as they are: the work goes into a new
// branch dami/<id>-unfinished. Staged content that the files no longer hold goes to a new
// branch dami/<id>-staged first. A name that is taken gets -2, -3 and so on. Edits that git
// passes over (flagged files, content inside submodules) stay in the folder and the note names them.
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
  const dirty = git(tree, ['status', '--porcelain', '--untracked-files=normal']);
  if (!gitDir || !dirty.ok) { notes.push(`Could not read the tree (git: ${short(dirty.err)}); it was left as it is.`); return finish(); }
  let at = headState(tree);
  let holder = `dami/${id}-unfinished`;
  let staged = `dami/${id}-staged`;
  const ownText = `${own} ${own === 1 ? 'commit is' : 'commits are'} on ${run.branch}.`;
  let unmerged = false;
  let edits = false;
  let commitsKept = false;
  let stagedKept = false;
  let stages = false;
  let onBranch = false;
  let refused = '';
  let movedOn = false;
  let merging = false;
  let pending = null; // a merge, cherry-pick or revert the agent left unfinished, with the git command that drops it
  let problem = '';
  let indexProblem = '';

  const index = path.join(gitDir, `dami-salvage-index-${id}`);
  const real = path.join(gitDir, 'index');
  const inner = new Set();
  const left = [];
  try {
    const hidden = hiddenEdits(tree, real, `${index}-flags`);
    if (hidden.length) left.push(`Edits to ${hidden.length} ${hidden.length === 1 ? 'file' : 'files'} flagged assume-unchanged or skip-worktree were not saved and are left in that folder: ${nameSome(hidden)}.`);
  } catch (e) { left.push(`Could not check for edits to files flagged assume-unchanged or skip-worktree (git: ${short(e.message)}); any are left in that folder.`); }
  try {
    dirtySubmodules(tree).forEach((p) => inner.add(p));
  } catch (e) { left.push(`Could not check for work inside submodules (git: ${short(e.message)}); any is left in that folder.`); }

  // The files as a tree, or null when nothing is dirty.
  const snapshot = () => {
    unmerged = Boolean(must(tree, ['ls-files', '-u']));
    const now = must(tree, ['status', '--porcelain', '--untracked-files=normal']);
    if (!now) return null;
    if (!at.head) throw new Error('HEAD has no commit yet');
    const env = { GIT_INDEX_FILE: index };
    fs.rmSync(index, { force: true });
    if (fs.existsSync(real)) copyIndex(real, index);
    // Both status columns set: the index may hold something that neither HEAD nor the file does.
    if (!stagedKept && (unmerged || now.split('\n').some((line) => /^[^ ?!][^ ]/.test(line)))) {
      staged = keepStaged(tree, index, unmerged, at.head, staged, id);
      stagedKept = true;
      stages = unmerged;
    }
    // In a sparse checkout a plain add refuses files outside the sparse paths. With --sparse it
    // takes them, and still leaves entries whose files are absent by design alone.
    const sparse = git(tree, ['config', '--type=bool', 'core.sparseCheckout']).out === 'true';
    must(tree, ['add', '-A', ...(sparse ? ['--sparse'] : [])], { env });
    return must(tree, ['write-tree'], { env });
  };

  try {
    // A checkout while the files were read may have mixed two branches, so read them again.
    let written;
    for (let tries = 1; ; tries += 1) {
      written = snapshot();
      const now = headState(tree);
      const same = now.current === at.current && now.head === at.head;
      at = now;
      if (same) break;
      if (tries === 3) throw new Error('the folder kept changing branch');
    }
    const { current, head } = at;
    const subject = `dami: unfinished work from ${id} (${status})`;
    if (written && written !== must(tree, ['rev-parse', `${head}^{tree}`])) {
      savedLinks(tree, head, written).forEach((p) => inner.add(p));
      const mergeHead = path.join(gitDir, 'MERGE_HEAD');
      merging = current === run.branch && fs.existsSync(mergeHead);
      if (current === run.branch) {
        pending = [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']].find(([f]) => fs.existsSync(path.join(gitDir, f)))?.[1] || null;
      }
      const others = merging ? fs.readFileSync(mergeHead, 'utf8').split('\n').filter(Boolean) : [];
      const sha = must(tree, ['commit-tree', written, ...[head, ...others].flatMap((p) => ['-p', p]), '-m', subject]);
      if (current === run.branch) {
        const ref = git(tree, ['update-ref', '--no-deref', '-m', subject, `refs/heads/${run.branch}`, sha, head]);
        onBranch = ref.ok;
        if (!ref.ok) refused = ref.err || 'git update-ref failed';
      }
      if (!onBranch) holder = newBranch(tree, holder, sha);
      edits = true;
      if (onBranch) {
        const now = headState(tree);
        movedOn = now.current !== run.branch || now.head !== sha;
        if (!movedOn) {
          // With a path, git reset changes the index alone. Without one it also writes the commit
          // it read back through HEAD, which by then may name another branch.
          const reset = git(tree, ['reset', '-q', '--', '.']);
          if (!reset.ok) indexProblem = reset.err || 'git reset failed';
        }
      }
    } else if (!current && head && count(head) > 0) {
      holder = newBranch(tree, holder, head);
      commitsKept = true;
    }
  } catch (e) {
    problem = e.message || 'git failed';
  } finally {
    for (const f of [index, `${index}-stages`, `${index}-flags`]) {
      for (const end of ['', '.lock']) { try { fs.rmSync(f + end, { force: true }); } catch { left.push(`Could not delete ${f + end}.`); } }
    }
  }
  if (edits || stagedKept) fields.salvaged = true;

  const failed = `(git: ${short(problem)}); the folder was left as it is.`;
  const { current } = at;
  if (current === run.branch) {
    if (problem) notes.push(`Could not save unfinished edits ${failed}`);
    if (edits && onBranch) notes.push(`${own} ${own === 1 ? 'commit' : 'commits'} and unfinished edits are on ${run.branch}.`);
    else if (edits) notes.push(`${run.branch} could not be moved (git: ${short(refused)}), so the unfinished edits are on ${holder}.`);
    if (own && !onBranch) notes.push(ownText);
  } else {
    const was = `The tree was on ${current ? `branch ${current}` : 'a detached HEAD'}, not ${run.branch}`;
    if (problem) notes.push(`${was}. Could not save its work ${failed}`);
    else if (edits || commitsKept) notes.push(`${was}, so nothing was committed there. ${edits ? 'Its unfinished edits are' : 'Its commits are'} on ${holder}.`);
    else if (own || stagedKept) notes.push(`${was}.`);
    if (own) notes.push(ownText);
  }
  if (edits && unmerged) notes.push('The edits contain conflict markers.');
  if (stagedKept) notes.push(`${stages ? 'The unmerged index, one folder per merge stage, is' : 'Staged content that differs from the files is'} on ${staged}.`);
  if (indexProblem) notes.push(`The edits are committed, but the folder's index still shows the old state (git: ${short(indexProblem)}).`);
  if (movedOn) notes.push('Another branch or commit was checked out in that folder meanwhile, so its index was left alone.');
  if (onBranch && pending && !movedOn) {
    notes.push(merging
      ? 'That commit concludes the merge the agent had begun; git still shows it as in progress in that folder until `git merge --quit`.'
      : `That commit holds the ${pending} the agent had begun; git still shows it as in progress in that folder until \`git ${pending} --quit\`.`);
  }
  notes.push(...left);
  if (inner.size) notes.push(`Work inside a submodule or nested repo is not saved, at most the id of its commit; it was left in that folder: ${nameSome([...inner])}.`);
  return finish();
}

module.exports = { MAX_OUTPUT_BYTES, capture, killGroup, salvage, withoutRepoEnv };
