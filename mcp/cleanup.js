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
// Names people also give to hand-made folders: build output only with a tracked manifest beside or above.
const AMBIGUOUS = ['build', 'dist', 'target', 'coverage', '.cache'];
const MANIFESTS = ['package.json', 'Cargo.toml', 'build.zig', 'pyproject.toml', 'go.mod', 'Makefile', 'CMakeLists.txt'];
const PRECIOUS = /^\.env|\.pem$|\.key$|\.sqlite|\.db$|\.local$/i;
const SCAN_MS = 30000;
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'BISECT_LOG'];
const SWEEP_EVERY_MS = 3600000;
const SWEEP_BUDGET_MS = 600000;

const keep = (reason, bytes = 0) => ({ remove: false, reason, bytes });

// The caller's GIT_DIR, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY and the like would point git at another
// tree or object store, so only the variables that describe the machine's git pass.
const GIT_ENV_KEPT = ['GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'];
function gitEnv(from = process.env) {
  return Object.fromEntries(Object.entries(from).filter(([name]) => !/^GIT_/i.test(name) || GIT_ENV_KEPT.includes(name.toUpperCase())));
}

function git(cwd, args, { timeout = 15000, input } = {}) {
  const r = spawnSync('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', windowsHide: true, timeout, input, env: gitEnv(), maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout || '', err: r.stderr || (r.error ? r.error.message : '') };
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

const within = (p, dir) => p === dir || p.startsWith(dir + path.sep);

// Kernel threads and zombies have no folder or open file to lose. Their stat file is world-readable.
function notUserProcess(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return f[0] === 'Z' || (Number(f[6]) & 0x00200000) !== 0; // PF_KTHREAD
  } catch { return false; }
}

// The live process table; tests pass their own.
const PROCS = {
  me: process.geteuid ? process.geteuid() : null,
  pids: () => fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)),
  cwd: (pid) => fs.readlinkSync(`/proc/${pid}/cwd`),
  fds: (pid) => fs.readdirSync(`/proc/${pid}/fd`).map((fd) => {
    try { return fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch (err) { if (err.code === 'ENOENT') return ''; throw err; } // Just closed.
  }),
  // From status, not the folder's owner: the kernel shows some of our own processes as root's.
  uids: (pid) => /^Uid:\s+(.*)$/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1].split(/\s+/).map(Number),
  kernel: notUserProcess,
};

// Whether a process has its cwd or an open file in the tree: 'yes', 'no', or 'unknown' when there
// is no process table (no /proc) or a process that counts can't be read. Without root, other users'
// processes are normally unreadable, so those are skipped; our own, and all of them as root, count.
function treeInUse(tree, procs = PROCS) {
  const gone = (err) => err.code === 'ENOENT' || err.code === 'ESRCH'; // The process just ended.
  const skip = (pid, err) => {
    if (gone(err) || procs.kernel(pid)) return true;
    if (procs.me === 0 || (err.code !== 'EACCES' && err.code !== 'EPERM')) return false;
    try { return !procs.uids(pid).includes(procs.me); } catch (e) { return gone(e); }
  };
  let pids;
  try { pids = procs.pids(); } catch { return 'unknown'; }
  // A table without the process we know is there can't be trusted.
  let unknown = !pids.includes(procs.me === 0 ? '1' : String(process.pid));
  for (const pid of pids) {
    try {
      if (within(procs.cwd(pid), tree) || procs.fds(pid).some((p) => within(p, tree))) return 'yes';
    } catch (err) {
      if (!skip(pid, err)) unknown = true;
    }
  }
  return unknown ? 'unknown' : 'no';
}

// Mount points in /proc/self/mountinfo text, with its \040-style escapes decoded.
function mountPoints(text) {
  return text.split('\n').map((line) => line.split(' ')[4]).filter(Boolean)
    .map((p) => p.replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8))));
}

// Why no tree at all can be cleared on this machine, or null: a table every verdict needs is missing.
function blindSpot({ procs = PROCS, mounts = readMounts } = {}) {
  if (!mountPoints(mounts()).length) return 'cannot check mounts here';
  try { procs.pids(); return null; } catch { return 'cannot check running processes here'; }
}

// The first mount at or under the tree, or null.
const mountIn = (text, tree) => mountPoints(text).find((p) => within(p, tree)) || null;

// The live mount table as mountinfo text, '' where there is none to read; tests pass their own.
function readMounts() {
  if (process.platform !== 'linux') return '';
  try { return fs.readFileSync('/proc/self/mountinfo', 'utf8'); } catch { return ''; }
}

// Why a mount forbids deleting in this tree, or null. Deleting would reach into the mounted data.
function mountBlocks(tree, mounts = readMounts) {
  const text = mounts();
  if (!mountPoints(text).length) return 'cannot check mounts here';
  const at = mountIn(text, tree);
  return at ? `a file system is mounted at ${path.relative(tree, at) || 'the tree'}` : null;
}

// Tracked files whose edits git status does not show: assume-unchanged (lowercase tag), or
// skip-worktree (S) while the file is on disk. null when git can't say.
function hiddenFiles(tree) {
  const r = git(tree, ['ls-files', '-v', '-z']);
  if (!r.ok) return null;
  return r.out.split('\0').filter((line) => {
    if (/^[a-z]/.test(line)) return true;
    if (!line.startsWith('S')) return false;
    try { fs.lstatSync(path.join(tree, line.slice(2))); return true; } catch (err) { return err.code !== 'ENOENT' && err.code !== 'ENOTDIR'; }
  }).map((line) => line.slice(2));
}

// Why the tree's own HEAD reflog, deleted with it, must stay; null when every commit in it that
// still exists is reachable from a ref. Asked from the main checkout, without the HEADs of other trees.
function reflogBlocks(gitDir, main) {
  if (fs.existsSync(path.join(gitDir, 'reftable'))) return 'cannot read its reflog';
  let text;
  try { text = fs.readFileSync(path.join(gitDir, 'logs', 'HEAD'), 'utf8'); } catch (err) {
    return err.code === 'ENOENT' ? null : 'cannot read its reflog';
  }
  const shas = new Set();
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) /.exec(line);
    if (m) for (const sha of [m[1], m[2]]) if (!/^0+$/.test(sha)) shas.add(sha);
  }
  if (!shas.size) return null;
  const r = git(main, ['rev-list', '--ignore-missing', '--single-worktree', '--max-count=1', '--stdin', '--not', '--all'], { input: `${[...shas].join('\n')}\n` });
  if (!r.ok) return 'cannot check its reflog';
  return r.out.trim() ? `a commit only its reflog has: ${r.out.trim().slice(0, 10)}` : null;
}

// True when a build manifest is tracked in the folder that holds `rel`, or above it in the tree.
function hasManifest(tree, rel) {
  const files = [];
  for (let dir = path.posix.dirname(rel); ; dir = path.posix.dirname(dir)) {
    files.push(...MANIFESTS.map((f) => path.posix.join(dir, f)));
    if (dir === '.') break;
  }
  const r = git(tree, ['--literal-pathspecs', 'ls-files', '--', ...files]);
  return r.ok && r.out.trim() !== '';
}

// Why a rebuildable folder must stay, or null: a git repo in it, or, outside node_modules,
// secrets or databases. A scan that can't finish keeps the folder.
function folderBlocks(tree, rel, deadline) {
  const stack = [{ dir: rel, deps: path.basename(rel) === 'node_modules' }];
  while (stack.length) {
    const { dir, deps } = stack.pop();
    if (Date.now() >= deadline) return `${rel} not fully scanned`;
    let entries;
    try { entries = fs.readdirSync(path.join(tree, dir), { withFileTypes: true }); } catch { return `${rel} not fully scanned`; }
    const names = new Set(entries.map((e) => e.name));
    if (names.has('.git') || (names.has('HEAD') && names.has('objects') && names.has('refs'))) return `git repo in ${dir}`;
    for (const e of entries) {
      const child = path.posix.join(dir, e.name);
      if (!deps && PRECIOUS.test(e.name)) return `ignored file kept: ${child}`;
      if (e.isDirectory()) stack.push({ dir: child, deps: deps || e.name === 'node_modules' });
    }
  }
  return null;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

const MAX_CHANGED = 2000;
const ACTIVITY_MS = 10000;

// Newest mtime of the paths git reported, folders with everything in them: git names only the
// folder, whose own mtime does not move when a file deep inside is edited. The rebuildable
// folders in `skip` are not entered. Returns { newest, why }; why is set when the look could
// not finish, which must keep the tree.
function changedTime(tree, rels, skip, deadline) {
  const unfinished = (rel) => ({ newest: 0, why: `activity not fully checked: ${rel}` });
  const skipped = new Set(skip);
  const stack = rels.map((rel) => ({ rel: rel.replace(/\/$/, ''), named: true }));
  let newest = 0;
  for (let count = 1; stack.length; count += 1) {
    const { rel, named } = stack.pop();
    if (skipped.has(rel)) continue;
    if (count > MAX_CHANGED) return { newest: 0, why: `active: more than ${MAX_CHANGED} changed paths` };
    if (Date.now() >= deadline) return unfinished(rel);
    const p = path.join(tree, rel);
    try {
      const st = fs.lstatSync(p);
      newest = Math.max(newest, st.mtimeMs);
      if (st.isDirectory()) for (const name of fs.readdirSync(p)) stack.push({ rel: `${rel}/${name}`, named: false });
    } catch (err) {
      // A path git named may be a deleted file. One that goes away during the walk is activity.
      if (!named || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) return unfinished(rel);
    }
  }
  return { newest, why: null };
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
// now, size (false skips measuring), scanMs (time limit for looking into rebuildable folders),
// activityMs (the same for changed ones), procs and mounts (tables to use instead of the live ones).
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
  let rebuild = [];
  const changed = []; // uncommitted and unmatched ignored paths, for the activity check
  let soft = null; // Why the tree itself must stay; its rebuildable folders may still go (slim).
  const lines = st.out.split('\0').filter(Boolean);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const rel = line.slice(3);
    if (/^[RC]/.test(line)) i += 1; // a rename or copy carries its old path in the next field
    if (!line.startsWith('!! ')) { soft = soft || 'uncommitted changes'; changed.push(rel); continue; }
    const base = path.basename(rel);
    if (rel.endsWith('/') && REBUILDABLE.includes(base)) {
      const dir = rel.slice(0, -1);
      if (!AMBIGUOUS.includes(base) || hasManifest(tree, dir)) rebuild.push(dir);
      else { soft = soft || `ignored folder kept: ${dir} (no tracked build manifest)`; changed.push(rel); }
    }
    else if (!rel.endsWith('/') && (base === 'next-env.d.ts' || base.endsWith('.tsbuildinfo'))) continue;
    else { soft = soft || `ignored file kept: ${rel}`; changed.push(rel); }
  }
  const hidden = hiddenFiles(tree);
  if (!hidden) return k('git ls-files failed');
  if (hidden.length) { soft = soft || `edits may be hidden from git status: ${hidden[0]}`; changed.push(...hidden); }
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

  soft = soft || reflogBlocks(gitDir, main);

  // Quiet for a while, no mount in it, nothing precious in its rebuildable folders, and, last
  // because it can change at any moment, nothing alive in it.
  const touched = changedTime(tree, changed, rebuild, Date.now() + (opts.activityMs === undefined ? ACTIVITY_MS : opts.activityMs));
  if (touched.why) return k(touched.why);
  const idle = (now - Math.max(lastSeen, touched.newest)) / 3600000;
  if (idle < hours) return k(`active ${idle.toFixed(1)} h ago`);
  const mount = mountBlocks(tree, opts.mounts);
  if (mount) return k(mount);
  const deadline = Date.now() + (opts.scanMs === undefined ? SCAN_MS : opts.scanMs);
  rebuild = rebuild.filter((rel) => {
    const why = folderBlocks(tree, rel, deadline);
    soft = soft || why;
    return !why;
  });
  const used = treeInUse(tree, opts.procs);
  if (used === 'yes') return k('a process is using it');
  if (used !== 'no') return k('cannot check running processes here');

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
      const tracked = git(tree, ['--literal-pathspecs', 'ls-files', '--', rel]);
      if (!tracked.ok || tracked.out.trim()) continue;
      dirs.push(rel);
    } catch { /* leave it */ }
  }
  const m = opts.size === false ? { bytes: 0, slimBytes: 0, partial: false } : measure(tree, dirs);
  if (!dirs.length) return { ...keep(reason, m.bytes), partial: m.partial };
  return { remove: false, slim: true, reason: `${reason}; can shed ${dirs.join(', ')}`, bytes: m.bytes, slimBytes: m.slimBytes, partial: m.partial, tree, rebuild: dirs };
}

function deleteRebuildable(info, { mounts } = {}) {
  const root = real(info.tree);
  for (const rel of info.rebuild) {
    const p = path.join(root, rel);
    const st = fs.lstatSync(p);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`${rel} is not a real folder`);
    if (!real(p).startsWith(root + path.sep)) throw new Error(`${rel} leaves the tree`);
    const mount = mountBlocks(root, mounts);
    if (mount) throw new Error(mount);
    fs.rmSync(p, { recursive: true, force: true });
  }
}

// Removes a tree inspect() cleared a moment ago. If git refuses, the tree stays.
// Returns { removed, branchDeleted, error }.
function remove(info, { mounts } = {}) {
  const out = { removed: false, branchDeleted: false, error: null };
  try {
    out.error = mountBlocks(info.tree, mounts);
    if (out.error) return out;
    const r = git(info.main, ['worktree', 'remove', info.tree], { timeout: 120000 });
    if (!r.ok) { out.error = r.err.trim().split('\n')[0] || 'git worktree remove failed'; return out; }
    out.removed = true;
    if (info.branch) {
      const others = git(info.main, ['for-each-ref', '--contains', `refs/heads/${info.branch}`, '--format=%(refname)', 'refs/heads', 'refs/remotes']);
      const merged = others.ok && others.out.split('\n').some((ref) => ref && ref !== `refs/heads/${info.branch}`);
      if (merged) out.branchDeleted = git(info.main, ['branch', '-d', info.branch]).ok;
    }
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

// The folders whose .claude/worktrees belong to the repo at cwd: the checkout cwd is in and, from a
// linked worktree, the main one. [] outside a repo.
function repoRoots(cwd = process.cwd()) {
  const roots = new Set();
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  try { if (top.ok) roots.add(real(top.out.replace(/\r?\n$/, ''))); } catch { /* gone */ }
  try {
    const dir = common.ok ? real(common.out.replace(/\r?\n$/, '')) : '';
    if (path.basename(dir) === '.git') roots.add(path.dirname(dir));
  } catch { /* gone */ }
  return [...roots];
}

// Every candidate tree: all hubs, plus .claude/worktrees of the repo folder, or folders, when given.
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
    for (const dir of [].concat(repo)) {
      for (const tree of subdirs(path.join(dir, '.claude', 'worktrees'))) {
        items.push({ tree, source: '.claude/worktrees', run: all.get(tree) || null, unreadable: false });
      }
    }
  }
  return items;
}

function judge(item, opts) {
  if (item.unreadable) return keep('hub state unreadable');
  return inspect(item.tree, { ...opts, run: item.run });
}

// Measuring one tree and removing others takes minutes, so the verdict is taken again, with the
// hub state of now, right before acting. A different verdict means keep.
function recheck(item, info, { root, repo, ...opts }) {
  const again = discover({ root, repo }).find((i) => i.tree === item.tree);
  const now = again ? judge(again, { ...opts, size: false }) : keep('gone');
  const same = now.remove === info.remove && now.slim === info.slim && String(now.rebuild) === String(info.rebuild);
  if (!same) return { ...keep(`changed during this pass: ${now.reason}`, info.bytes), partial: info.partial };
  return { ...now, bytes: info.bytes, slimBytes: info.slimBytes, partial: info.partial };
}

// For `damistack clean`. Returns rows [{ item, info, result }], totals, and `blocked`: why nothing
// can be removed on this machine, or null.
function clean({ apply = false, hours = 24, root, repo, procs, mounts } = {}) {
  const tables = { procs, mounts };
  const rows = [];
  for (const item of discover({ root, repo })) {
    let info = judge(item, { hours, ...tables });
    if (apply && (info.slim || info.remove)) info = recheck(item, info, { hours, ...tables, root, repo });
    const row = { item, info, result: null };
    if (apply && info.slim) {
      try { deleteRebuildable(info, tables); row.result = { slimmed: true, removed: false }; } catch (err) { row.result = { removed: false, error: err.message }; }
    } else if (apply && info.remove) {
      row.result = remove(info, tables);
    }
    rows.push(row);
  }
  const freed = rows.filter((r) => r.result && r.result.removed).reduce((n, r) => n + r.info.bytes, 0)
    + rows.filter((r) => r.result && r.result.slimmed).reduce((n, r) => n + r.info.slimBytes, 0);
  return {
    rows,
    total: rows.reduce((n, r) => n + r.info.bytes, 0),
    removable: rows.filter((r) => r.info.remove).reduce((n, r) => n + r.info.bytes, 0),
    slimmable: rows.filter((r) => r.info.slim).reduce((n, r) => n + r.info.slimBytes, 0),
    freed,
    blocked: blindSpot(tables),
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
function sweepNow(hub, { now = Date.now(), budgetMs = SWEEP_BUDGET_MS, env = process.env, procs, mounts } = {}) {
  const out = { ran: false, removed: 0 };
  try {
    if (env.DAMI_KEEP_TREES === '1') return out;
    out.ran = true;
    const deadline = Date.now() + budgetMs;
    for (const tree of subdirs(path.join(hub, 'worktrees'))) {
      if (Date.now() >= deadline) break;
      const { byTree, unreadable } = hubRuns(hub); // Read per tree: a run may have started since.
      if (unreadable) return out;
      const info = inspect(tree, { run: byTree.get(tree) || null, now, size: false, procs, mounts });
      if (info.remove && remove(info, { mounts }).removed) out.removed += 1;
    }
  } catch { /* never throws */ }
  return out;
}

if (require.main === module && process.argv[2] === '--sweep' && process.argv[3]) sweepNow(process.argv[3]);

module.exports = { REBUILDABLE, clean, deleteRebuildable, discover, gitEnv, inspect, measure, mountBlocks, mountIn, mountPoints, notUserProcess, remove, repoRoots, sweep, sweepNow, treeInUse };
