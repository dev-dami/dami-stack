const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { withoutRepoEnv } = require('./repo-env');
const { nextId, withState } = require('./store');

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A checkout that hangs would hold a slot, and no stop or timeout reaches a run at this stage.
const WORKTREE_MS = 5 * 60000;

// start is the commit the asker was on; a queued run may only get its worktree after that branch has moved.
function makeWorktree(cwd, dir, id, start) {
  const tree = path.join(dir, 'worktrees', id);
  const branch = `dami/${id}`;
  const r = spawnSync('git', ['-C', cwd, 'worktree', 'add', '-b', branch, tree, ...(start ? [start] : [])], {
    timeout: Number(process.env.DAMI_WORKTREE_TIMEOUT_MS) > 0 ? Number(process.env.DAMI_WORKTREE_TIMEOUT_MS) : WORKTREE_MS, encoding: 'utf8', windowsHide: true, env: withoutRepoEnv(),
  });
  if (r.error && r.error.code === 'ETIMEDOUT') {
    // On the signal git removes the folder itself, but not the branch.
    if (start) dropWorktree(cwd, { tree, branch, start });
    throw new Error('Could not create a worktree: git took too long, perhaps on a checkout hook.');
  }
  if (r.status !== 0) throw new Error(`Could not create a worktree: ${r.stderr.trim()}`);
  return { tree, branch, start };
}

// The run fields of a worktree the hub made, whether ask or a queued worker made it. Only a run
// with isolated and start gets its leftover work saved when it is cut short.
function treeFields({ tree, branch }) {
  const head = spawnSync('git', ['-C', tree, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true, env: withoutRepoEnv() });
  return { cwd: tree, branch, ...(head.status === 0 ? { isolated: true, start: head.stdout.trim() } : {}) };
}

function headOf(cwd) {
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', windowsHide: true, env: withoutRepoEnv() });
  if (r.status !== 0) throw new Error(`Could not create a worktree: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

// Takes back a worktree nothing has run in yet. Git refuses if it holds work.
function dropWorktree(cwd, { tree, branch, start }) {
  const gone = spawnSync('git', ['-C', cwd, 'worktree', 'remove', tree], { windowsHide: true, env: withoutRepoEnv() });
  // branch -d refuses once the asker's branch no longer holds that commit; this deletes only a branch still at it.
  const drop = start && (gone.status === 0 || !fs.existsSync(tree)) ? ['update-ref', '-d', `refs/heads/${branch}`, start] : ['branch', '-d', branch];
  spawnSync('git', ['-C', cwd, ...drop], { windowsHide: true, env: withoutRepoEnv() });
}

function processStat(pid) {
  if (process.platform !== 'linux') return null;
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(')').pop().trim().split(' '); } catch { return null; }
}

function startTime(pid) {
  return processStat(pid)?.[19] || null;
}

function alive(pid, start) {
  try {
    process.kill(pid, 0);
    const stat = processStat(pid);
    // An orphan can remain a zombie until its new parent reaps it.
    return !stat || (stat[0] !== 'Z' && (!start || stat[19] === start));
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Every process a run starts inherits DAMI_RUN_REF, which names the hub and the run. A pid or
// a group id can be reused, so this is what proves a process is the run's own.
const runRef = (dir, id) => `${dir}/${id}`;

// For a worker: a run that asks for another must not have that one's worker counted as its own.
function workerEnv() {
  const { DAMI_RUN_REF, ...env } = process.env;
  return env;
}

// The process group a run left behind, or null. Linux only; elsewhere nothing can be proved.
// With pid, only that group counts; without, the worker died before it could write the pid.
function leftGroup(dir, id, pid) {
  let names;
  try { names = process.platform === 'linux' ? fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)) : []; } catch { return null; }
  const mark = `DAMI_RUN_REF=${runRef(dir, id)}`;
  const groups = [];
  for (const name of names) {
    try {
      const group = Number(processStat(name)?.[2]);
      if (pid ? group !== pid : !group) continue;
      if (fs.readFileSync(`/proc/${name}/environ`, 'utf8').split('\0').includes(mark)) groups.push({ group, leads: group === Number(name) });
    } catch { /* gone, or another user's */ }
  }
  return (groups.find((g) => g.leads) || groups[0])?.group || null;
}

// The ids of the queued runs, first come first. Runs asked for in the same
// millisecond keep the order they were stored in.
function queue(state) {
  return Object.keys(state.runs)
    .filter((id) => state.runs[id].status === 'running' && state.runs[id].phase === 'queued')
    .sort((a, b) => state.runs[a].submitted - state.runs[b].submitted);
}

function busyCap(runs, env = process.env) {
  const busy = Object.values(runs).filter((r) => r.status === 'running' && r.phase !== 'queued').length;
  const cap = Math.min(3, Number(env.DAMI_MAX_PARALLEL) > 0 ? Math.floor(Number(env.DAMI_MAX_PARALLEL)) : 3);
  return { busy, cap };
}

function probe(dir, id) {
  if (process.env.DAMI_HOST_CHECK === '0') return { start: true };
  if (process.env.DAMI_FOOTPRINT !== '0') {
    const r = spawnSync('footprint', ['admit', '--json', '--pid', String(process.pid), '--id', `${dir}/${id}`], { timeout: 500, maxBuffer: 4096, encoding: 'utf8' });
    try {
      const answer = r.status === 0 && JSON.parse(r.stdout);
      if (answer && answer.v === 1 && answer.decision === 'start') {
        // footprint knows nothing of the hub's own disk floor, and space may have gone while the run waited.
        const { admit, freeDiskGb } = require('./tools');
        try { admit(0, { freeMb: Infinity, load: 0, cpus: 1, diskGb: freeDiskGb() }); } catch { releaseLease(answer.lease); return { start: false, reason: 'disk', delay: 2000 }; }
        return { start: true, lease: answer.lease };
      }
      if (answer && answer.v === 1 && answer.decision === 'wait') return { start: false, reason: answer.reason, delay: answer.retry_ms || 2000 };
    } catch { /* use the local check */ }
  }
  try {
    require('./tools').admit(0);
    return { start: true };
  } catch (error) {
    const reason = /active/.test(error.message) ? 'capacity' : /disk/.test(error.message) ? 'disk' : 'busy';
    return { start: false, reason, delay: 2000 };
  }
}

const NEVER_STARTED = 'Run never started before its queue deadline.';

// Ends queued runs that can no longer happen. Every hub call that reads or adds runs does
// this, not only waiting workers: with all of those dead, a full queue would never clear.
// Returns the runs whose worker died with an agent or edits left behind, for recover().
function reap(state, dir, now = Date.now()) {
  const lost = [];
  for (const [id, r] of Object.entries(state.runs)) {
    if (r.host || !['running', 'stopped'].includes(r.status)) continue;
    const orphaned = r.workerPid && !alive(r.workerPid, r.workerStart);
    if (r.phase === 'executing' && orphaned) {
      const agent = (r.pid && alive(r.pid, r.agentStart)) || leftGroup(dir, id, r.pid);
      // A live agent keeps its slot until its time is up: it may still commit work.
      if (agent && r.status === 'running' && now < r.started + r.timeoutMinutes * 60000) continue;
      if (agent || r.isolated) {
        if (now - (r.recovering || 0) < 30000) continue;
        r.recovering = now;
        lost.push({ id, token: now });
        continue;
      }
    }
    if (r.status !== 'running') continue;
    if (r.phase === 'queued') {
      if (now >= r.deadline) retire(state, r, 'timed-out', NEVER_STARTED, now);
      else if (r.workerPid ? orphaned : now - r.submitted >= 30000) retire(state, r, 'failed', 'Queued worker exited before starting.', now);
    } else if (orphaned) retire(state, r, 'failed', 'Worker exited before finishing.', now);
  }
  return lost;
}

// A second worker ends what the first one left running and saves its edits. It is a process
// of its own because ending a group and saving can outlast the hub call that found the run.
// The token is the time reap asked for it: a recovery that starts so late that another was
// asked for finds a newer one and leaves.
function recover(dir, lost) {
  for (const { id, token } of lost) {
    const worker = spawn(process.execPath, [path.join(__dirname, 'worker.js'), dir, id, 'recover', String(token)], { env: workerEnv(), detached: true, stdio: 'ignore', windowsHide: true });
    worker.on('error', () => {}); // tried again by the next reap
    worker.unref();
  }
}

function waitTurn(dir, id) {
  const poll = Number(process.env.DAMI_QUEUE_POLL_MS);
  const pause = (ms) => sleep(poll > 0 ? Math.min(ms, poll) : ms);
  for (;;) {
    const result = withState(dir, (state) => {
      const run = state.runs[id];
      if (!run || run.status !== 'running' || run.phase !== 'queued') return { done: true };
      const now = Date.now();
      const lost = reap(state, dir, now);
      if (lost.length) return { lost };
      if (run.status !== 'running' || run.phase !== 'queued') return { done: true };
      const line = queue(state);
      line.forEach((other, index) => { state.runs[other].position = index + 1; });
      const { busy, cap } = busyCap(state.runs);
      return line[0] === id && busy < cap ? { ready: true } : { wait: true };
    });
    if (result.lost) { recover(dir, result.lost); continue; }
    if (result.done) return null;
    if (result.ready) {
      const admission = probe(dir, id);
      if (!admission.start) {
        withState(dir, (state) => { if (state.runs[id]?.phase === 'queued') state.runs[id].reason = admission.reason || 'starting'; });
        pause(Math.max(100, Math.min(2000, admission.delay))); continue;
      }
      let next;
      try { next = withState(dir, (state) => {
        const run = state.runs[id];
        if (!run || run.status !== 'running' || run.phase !== 'queued') return 'done';
        const { busy, cap } = busyCap(state.runs);
        if (queue(state)[0] !== id || busy >= cap) return 'wait';
        // The probe can outlast the deadline.
        if (Date.now() >= run.deadline) { retire(state, run, 'timed-out', NEVER_STARTED, Date.now()); return 'done'; }
        run.phase = 'starting';
        return 'started';
      }); } finally { if (next !== 'started') releaseLease(admission.lease); }
      if (next === 'started') return { lease: admission.lease };
      if (next === 'done') return null;
    }
    pause(2000 + Math.floor(Math.random() * 501));
  }
}

function retire(state, run, status, error, now) {
  Object.assign(run, { status, error, ended: now });
  delete run.phase;
  const id = Object.entries(state.runs).find(([, value]) => value === run)?.[0];
  if (id) state.messages.push({ id: nextId(state, 'm'), from: 'hub', to: run.from, at: now, readBy: [], text: `${run.kind} run ${id} ${status}:\n${error}` });
}

function releaseLease(lease) {
  if (lease) spawnSync('footprint', ['admit', '--json', '--release', lease], { timeout: 500, maxBuffer: 4096, encoding: 'utf8' });
}

module.exports = { alive, busyCap, dropWorktree, headOf, leftGroup, makeWorktree, probe, queue, reap, recover, releaseLease, runRef, startTime, treeFields, waitTurn, workerEnv };
