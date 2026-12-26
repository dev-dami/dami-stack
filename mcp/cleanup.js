// Removes finished worktrees without ever losing work. inspect() says whether one tree may go
// and why not; any doubt or error means keep. Removal never forces, and the branch stays
// unless its commits already sit in another branch or remote ref.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { runAlive } = require('../bin/team-state');

const FINAL = ['done', 'failed', 'timed-out', 'stopped'];
const REBUILDABLE = ['node_modules', 'target', 'dist', 'build', '.next', '.zig-cache', 'zig-out', '.turbo', '.cache', 'coverage', '__pycache__', '.venv'];
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];
const SWEEP_EVERY_MS = 3600000;
const SWEEP_BUDGET_MS = 600000;

const keep = (reason, bytes = 0) => ({ remove: false, reason, bytes });

function git(cwd, args, timeout = 15000) {
  const r = spawnSync('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || '' };
}

const real = (p) => fs.realpathSync(p);

const DU_TIMEOUT_MS = 60000;
const WALK_MS = 10000;

// Bytes on disk, links not followed, one walk. `dirs` (relative folders in the tree) are
// counted first and reported apart; the rest of the tree is counted without them. With du
// (60 s limit) the number is whole; the walk stops at its deadline and says partial.
// Returns { bytes, slimBytes, partial }.
function measure(tree, dirs = [], { walk = process.env.DAMI_SIZE_WALK === '1', walkMs = WALK_MS } = {}) {
  if (!walk) {
    const paths = [...dirs.map((d) => path.join(tree, d)), tree];
    const r = spawnSync('du', ['-skx', '--', ...paths], { encoding: 'utf8', windowsHide: true, timeout: DU_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
    if (!r.error && r.signal === null) {
      const kb = new Map();
      for (const line of (r.stdout || '').split('\n')) {
        const m = /^(\d+)\t(.*)$/.exec(line);
        if (m) kb.set(m[2], Number(m[1]));
      }
      if (kb.has(tree)) {
        const slimBytes = dirs.reduce((n, d) => n + (kb.get(path.join(tree, d)) || 0) * 1024, 0);
        return { bytes: slimBytes + kb.get(tree) * 1024, slimBytes, partial: false };
      }
    }
  }
  const deadline = Date.now() + walkMs;
  const skip = new Set();
  let partial = false;
  const walkOne = (root, skipSet) => {
    let total = 0;
    const stack = [root];
    while (stack.length) {
      if (Date.now() >= deadline) { partial = true; break; }
      const p = stack.pop();
      if (skipSet && skipSet.has(p)) continue;
      let st;
      try { st = fs.lstatSync(p); } catch { continue; }
      total += st.blocks ? st.blocks * 512 : st.size;
      if (st.isDirectory()) {
        try { for (const name of fs.readdirSync(p)) stack.push(path.join(p, name)); } catch { /* unreadable */ }
      }
    }
    return total;
  };
  let slimBytes = 0;
  for (const d of dirs) { const p = path.join(tree, d); skip.add(p); slimBytes += walkOne(p, null); }
  return { bytes: slimBytes + walkOne(tree, skip), slimBytes, partial };
}

// True/false on Linux; null where /proc can't be read, so the caller keeps the tree.
function cwdInside(tree) {
  let pids;
  try { pids = fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)); } catch { return null; }
  for (const pid of pids) {
    let dir;
    try { dir = fs.readlinkSync(`/proc/${pid}/cwd`); } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ESRCH') continue; // The process just ended.
      return null;
    }
    if (dir === tree || dir.startsWith(tree + path.sep)) return true;
  }
  return false;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

const MAX_CHANGED = 2000;

// Newest mtime of the paths git reported (a folder: itself and its direct children).
// null when there are too many to look at, which the caller treats as active.
function changedTime(tree, rels) {
  let newest = 0;
  let count = 0;
  const look = (p) => {
    count += 1;
    try { newest = Math.max(newest, fs.lstatSync(p).mtimeMs); return true; } catch { return false; }
  };
  for (const rel of rels) {
    if (count > MAX_CHANGED) return null;
    const p = path.join(tree, rel);
    if (!look(p) || !rel.endsWith('/')) continue;
    let names = [];
    try { names = fs.readdirSync(p); } catch { /* unreadable */ }
    for (const name of names) {
      if (count > MAX_CHANGED) return null;
      look(path.join(p, name));
    }
  }
  return count > MAX_CHANGED ? null : newest;
}

function lastActivity(gitDir, tree, run) {
  const times = [];
  for (const p of [tree, path.join(tree, '.git'), path.join(gitDir, 'HEAD'), path.join(gitDir, 'index'), path.join(gitDir, 'logs', 'HEAD')]) {
    try { times.push(fs.statSync(p).mtimeMs); } catch { /* absent */ }
  }
  if (run) times.push(Number(run.ended) || 0, Number(run.started) || 0);
  return Math.max(...times, 0);
}

// Returns { remove, reason, bytes, ... }. opts: run (hub run for this tree, or null), hours,
// now, manual (the user ran the command by hand, so an unverifiable cwd check is waived),
// size (false skips measuring).
function inspect(treePath, opts = {}) {
  try {
    return inspectTree(treePath, opts);
  } catch (err) {
    return keep(`error: ${err.message}`);
  }
}

function inspectTree(treePath, opts) {
  const now = opts.now || Date.now();
  const hours = opts.hours === undefined ? 24 : opts.hours;
  let tree;
  try { tree = real(treePath); } catch { return keep('not a folder'); }
  const k = (reason) => { const m = opts.size === false ? { bytes: 0, partial: false } : measure(tree); return { ...keep(reason, m.bytes), partial: m.partial }; };

  const top = git(tree, ['rev-parse', '--show-toplevel']);
  if (!top.ok || real(top.out.trim()) !== tree) return k('not a git worktree root');
  const dirs = git(tree, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']);
  const [gitDir, common] = dirs.out.trim().split(/\r?\n/);
  if (!dirs.ok || !gitDir || !common) return k('git dirs unreadable');
  if (real(gitDir) === real(common)) return k('main checkout');
  if (!fs.lstatSync(path.join(tree, '.git')).isFile()) return k('main checkout');
  const main = path.dirname(real(common));

  // Registered, and not locked.
  const list = git(main, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return k('worktree list failed');
  let entry = null;
  for (const block of list.out.split(/\r?\n\r?\n/)) {
    const first = block.split(/\r?\n/)[0] || '';
    if (first.startsWith('worktree ')) {
      let p = first.slice(9);
      try { p = real(p); } catch { /* missing */ }
      if (p === tree) entry = block;
    }
  }
  if (!entry) return k('not a registered worktree');
  if (/^locked/m.test(entry)) return k('locked');

  // Read before git status, which refreshes the index and would make every tree look busy.
  const lastSeen = lastActivity(gitDir, tree, opts.run);

  // Its hub run.
  if (opts.run) {
    if (opts.run.status === 'running' && (runAlive(opts.run, now) || pidAlive(opts.run.pid))) return k('run still running');
    if (opts.run.status !== 'running' && !FINAL.includes(opts.run.status)) return k(`run is ${opts.run.status}`);
  }

  // Work in it.
  const st = git(tree, ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal']);
  if (!st.ok) return k('git status failed');
  const rebuild = [];
  const changed = []; // uncommitted and unmatched ignored paths, for the activity check
  let soft = null; // Why the tree itself must stay; its rebuildable folders may still go (slim).
  const lines = st.out.split('\0').filter(Boolean);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const rel = line.slice(3);
    if (/^[RC]/.test(line)) i += 1; // a rename or copy carries its old path in the next field
    if (!line.startsWith('!! ')) { soft = soft || 'uncommitted changes'; changed.push(rel); continue; }
    const base = path.basename(rel);
    if (rel.endsWith('/') && REBUILDABLE.includes(base)) rebuild.push(rel.replace(/\/$/, ''));
    else if (!rel.endsWith('/') && (base === 'next-env.d.ts' || base.endsWith('.tsbuildinfo'))) continue;
    else { soft = soft || `ignored file kept: ${rel}`; changed.push(rel); }
  }
  for (const f of IN_PROGRESS) {
    if (fs.existsSync(path.join(gitDir, f))) return k(`${f.replace(/_HEAD$/, '').toLowerCase()} in progress`);
  }
  const sym = git(tree, ['symbolic-ref', '-q', 'HEAD']);
  let branch = null;
  if (sym.ok) branch = sym.out.trim().replace(/^refs\/heads\//, '');
  else {
    const refs = git(tree, ['for-each-ref', '--contains', 'HEAD', '--count=1', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']);
    if (!refs.ok) return k('git refs failed');
    if (!refs.out.trim()) soft = soft || 'detached HEAD with commits no branch has';
  }

  // Nothing alive in it, and quiet for a while.
  const inside = cwdInside(tree);
  if (inside === true) return k('a process is running inside');
  if (inside === null && !opts.manual) return k('cannot check running processes here');
  const touched = changedTime(tree, changed);
  if (touched === null) return k(`active: more than ${MAX_CHANGED} changed paths`);
  const idle = (now - Math.max(lastSeen, touched)) / 3600000;
  if (idle < hours) return k(`active ${idle.toFixed(1)} h ago`);

  if (soft) return slimVerdict(tree, soft, rebuild, opts);
  const m = opts.size === false ? { bytes: 0, partial: false } : measure(tree);
  return { remove: true, reason: `finished and clean, idle ${idle.toFixed(0)} h`, bytes: m.bytes, partial: m.partial, tree, main, branch, rebuild };
}

// A tree kept for its work can still shed rebuildable folders that hold no tracked file.
function slimVerdict(tree, reason, rebuild, opts) {
  const dirs = [];
  for (const rel of rebuild) {
    try {
      const p = path.join(tree, rel);
      const st = fs.lstatSync(p);
      if (!st.isDirectory() || st.isSymbolicLink() || !real(p).startsWith(tree + path.sep)) continue;
      const tracked = git(tree, ['ls-files', '--', rel]);
      if (!tracked.ok || tracked.out.trim()) continue;
      dirs.push(rel);
    } catch { /* leave it */ }
  }
  const m = opts.size === false ? { bytes: 0, slimBytes: 0, partial: false } : measure(tree, dirs);
  if (!dirs.length) return { ...keep(reason, m.bytes), partial: m.partial };
  return { remove: false, slim: true, reason: `${reason}; can shed ${dirs.join(', ')}`, bytes: m.bytes, slimBytes: m.slimBytes, partial: m.partial, tree, rebuild: dirs };
}

function deleteRebuildable(info) {
  const root = real(info.tree);
  for (const rel of info.rebuild) {
    const p = path.join(root, rel);
    const st = fs.lstatSync(p);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${rel} is not a real folder`);
    if (!real(p).startsWith(root + path.sep)) throw new Error(`${rel} leaves the tree`);
    fs.rmSync(p, { recursive: true, force: true });
  }
}

// Removes a tree inspect() cleared. Returns { removed, branchDeleted, error }.
function remove(info) {
  const out = { removed: false, branchDeleted: false, error: null };
  try {
    let r = git(info.main, ['worktree', 'remove', info.tree], 120000);
    if (!r.ok && info.rebuild.length) {
      deleteRebuildable(info);
      r = git(info.main, ['worktree', 'remove', info.tree], 120000);
    }
    if (!r.ok) { out.error = r.err.trim().split('\n')[0]; return out; }
    out.removed = true;
    if (info.branch) {
      const others = git(info.main, ['for-each-ref', '--contains', `refs/heads/${info.branch}`, '--format=%(refname)', 'refs/heads', 'refs/remotes']);
      const merged = others.ok && others.out.split('\n').some((ref) => ref && ref !== `refs/heads/${info.branch}`);
      if (merged) out.branchDeleted = git(info.main, ['branch', '-d', info.branch]).ok;
    }
    git(info.main, ['worktree', 'prune']);
  } catch (err) {
    out.error = err.message;
  }
  return out;
}

function hubRoot() {
  return process.env.DAMI_HUB_DIR || path.join(os.homedir(), '.dami', 'hub');
}

// Runs by tree folder, for one hub folder. unreadable is true when state.json exists but can't be read.
function hubRuns(hub) {
  const byTree = new Map();
  try {
    const state = JSON.parse(fs.readFileSync(path.join(hub, 'state.json'), 'utf8'));
    for (const [id, run] of Object.entries(state.runs || {})) {
      byTree.set(path.join(hub, 'worktrees', id), run);
      if (run && run.cwd) byTree.set(path.resolve(run.cwd), run);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') return { byTree, unreadable: true };
  }
  return { byTree, unreadable: false };
}

function subdirs(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch { return []; }
}

// Every candidate tree: all hubs, plus the repo's own .claude/worktrees when given.
function discover({ root = hubRoot(), repo = null } = {}) {
  const items = [];
  for (const hub of subdirs(root)) {
    const { byTree, unreadable } = hubRuns(hub);
    for (const tree of subdirs(path.join(hub, 'worktrees'))) {
      items.push({ tree, source: `hub ${path.basename(hub)}`, run: byTree.get(tree) || null, unreadable });
    }
  }
  if (repo) {
    const all = new Map();
    for (const hub of subdirs(root)) for (const [k, v] of hubRuns(hub).byTree) all.set(k, v);
    for (const tree of subdirs(path.join(repo, '.claude', 'worktrees'))) {
      items.push({ tree, source: '.claude/worktrees', run: all.get(tree) || null, unreadable: false });
    }
  }
  return items;
}

function judge(item, opts) {
  if (item.unreadable) return keep('hub state unreadable');
  return inspect(item.tree, { ...opts, run: item.run });
}

// For `damistack clean`. Returns rows [{ item, info, result }] and totals.
function clean({ apply = false, hours = 24, root, repo, manual = true } = {}) {
  const rows = [];
  const mains = new Set();
  for (const item of discover({ root, repo })) {
    const info = judge(item, { hours, manual });
    const row = { item, info, result: null };
    if (apply && info.slim) {
      try { deleteRebuildable(info); row.result = { slimmed: true, removed: false }; } catch (err) { row.result = { removed: false, error: err.message }; }
    } else if (apply && info.remove) {
      row.result = remove(info);
      if (info.main) mains.add(info.main);
    }
    rows.push(row);
  }
  for (const m of mains) git(m, ['worktree', 'prune']);
  const freed = rows.filter((r) => r.result && r.result.removed).reduce((n, r) => n + r.info.bytes, 0)
    + rows.filter((r) => r.result && r.result.slimmed).reduce((n, r) => n + r.info.slimBytes, 0);
  return {
    rows,
    total: rows.reduce((n, r) => n + r.info.bytes, 0),
    removable: rows.filter((r) => r.info.remove).reduce((n, r) => n + r.info.bytes, 0),
    slimmable: rows.filter((r) => r.info.slim).reduce((n, r) => n + r.info.slimBytes, 0),
    freed,
    partial: rows.some((r) => r.info.partial),
  };
}

// The hub's automatic pass. The ask only pays for the stamp check and a spawn; the work runs
// in a detached node process that reads hub state without taking the hub lock. Never throws.
function sweep(hub, { now = Date.now(), env = process.env, spawnFn = spawn } = {}) {
  const out = { ran: false, removed: 0 };
  try {
    if (env.DAMI_KEEP_TREES === '1') return out;
    const stamp = path.join(hub, '.sweep');
    try { if (now - fs.statSync(stamp).mtimeMs < SWEEP_EVERY_MS) return out; } catch { /* never swept */ }
    fs.writeFileSync(stamp, String(now));
    out.ran = true;
    const child = spawnFn(process.execPath, [__filename, '--sweep', hub], { detached: true, stdio: 'ignore', windowsHide: true, env });
    if (child && child.on) child.on('error', () => {});
    if (child && child.unref) child.unref();
  } catch { /* a sweep never fails an ask */ }
  return out;
}

// What the background process runs: this hub's own finished trees. A tree with no hub run yet
// (just being created) is still judged by its age, so a fresh one stays.
function sweepNow(hub, { now = Date.now(), budgetMs = SWEEP_BUDGET_MS, env = process.env } = {}) {
  const out = { ran: false, removed: 0 };
  try {
    if (env.DAMI_KEEP_TREES === '1') return out;
    out.ran = true;
    const deadline = Date.now() + budgetMs;
    const { byTree, unreadable } = hubRuns(hub);
    if (unreadable) return out;
    for (const tree of subdirs(path.join(hub, 'worktrees'))) {
      if (Date.now() >= deadline) break;
      const info = inspect(tree, { run: byTree.get(tree) || null, now, size: false, manual: false });
      if (info.remove && remove(info).removed) out.removed += 1;
    }
  } catch { /* never throws */ }
  return out;
}

if (require.main === module && process.argv[2] === '--sweep' && process.argv[3]) sweepNow(process.argv[3]);

module.exports = { REBUILDABLE, clean, discover, inspect, measure, remove, sweep, sweepNow };
