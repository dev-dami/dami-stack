// Runs one agent to completion, detached, so a reply still arrives if the agent
// that asked has exited. Usage: node worker.js <hub dir> <run id>
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { command, threadLimits, which } = require('./agents');
const hosts = require('./hosts');
const { nextId, withState } = require('./store');
const { capture, killGroup, salvage, withoutRepoEnv } = require('./salvage');
const { alive, dropWorktree, leftGroup, makeWorktree, releaseLease, runRef, startTime, treeFields, waitTurn } = require('./queue');

const [dir, id, job, token] = process.argv.slice(2);

// A GIT_DIR and the like, inherited from the hub's caller, would point the agent's git and the
// git calls for remote runs at another repo.
const kept = withoutRepoEnv();
Object.keys(process.env).filter((name) => !(name in kept)).forEach((name) => { delete process.env[name]; });

const MAX_REPLY = 20000;
const MAX_MESSAGE = 3500;
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');

function finish(fields) {
  withState(dir, (state) => {
    const run = state.runs[id];
    if (run.status === 'stopped') {
      // A stop keeps its status but still records what was saved from the run's branch.
      for (const key of ['commits', 'salvaged', 'error']) if (fields[key] !== undefined && fields[key] !== '') run[key] = fields[key];
      delete run.phase; // tells reap that nothing is left to recover
      return;
    }
    // A failed spawn can emit both error and close.
    if (run.status !== 'running') return;
    Object.assign(run, fields, { ended: Date.now() });
    delete run.phase;
    const label = `${run.kind} run ${id} ${run.status}`;
    state.messages.push({
      id: nextId(state, 'm'), from: 'hub', to: run.from, at: Date.now(), readBy: [],
      text: `${label}:\n${[run.error, /^BLOCKED:/.test(run.reply || '') ? '' : run.reply].filter(Boolean).join('\n').slice(0, MAX_MESSAGE)}`,
    });
  }, 30000);
}

// A reply that starts with BLOCKED: is the agent saying it could not do the task.
const blocked = (reply) => (/^BLOCKED:/.test(reply) ? reply.replace(/^BLOCKED:\s*/, '') : null);

// The part of a reply that is stored: its end, or its start when it is a BLOCKED reply, so a
// long one still counts as blocked. head is given when text may have lost its start.
function clip(text, head = text) {
  const start = stripAnsi(head).trim();
  return blocked(start) === null ? stripAnsi(text).trim().slice(-MAX_REPLY) : start.slice(0, MAX_REPLY);
}

// The output comes from another program: a shape its parser does not expect is a failed run,
// never a worker that dies and leaves the run marked running.
function parsed(kind, parse, read) {
  try { return parse && parse(read()); } catch (e) { return { error: `${kind} gave a reply the hub could not read (${e.message}).` }; }
}

// How a run that exited 0 ended. A kind whose CLI can exit 0 without an answer parses its own
// output, and may fail the run; the BLOCKED rule holds for every kind.
function outcome(text, answer) {
  const reply = answer ? clip(answer.reply || '') : text;
  const reason = blocked(reply);
  const error = [reason === null ? '' : `BLOCKED: ${reason}`, answer && answer.error].filter(Boolean).join(' ');
  return error ? { status: 'failed', reply, error } : { status: 'done', reply };
}

// After the process group is dead: save what an isolated write run left, then record the end,
// whatever went wrong in the saving. Without a record the run would stay "running" for good.
function endRun(run, status, error, reply) {
  let saved;
  try { saved = salvage(dir, run, id, status); } catch (e) { saved = { note: `Could not save what the run left in its folder (${e.message}).` }; }
  const note = saved.note;
  delete saved.note;
  finish({ status, ...saved, ...(reply ? { reply } : {}), error: [error, note].filter(Boolean).join(' ') });
}

function main() {
  let run = withState(dir, (state) => {
    const r = state.runs[id];
    if (r && r.phase === 'queued') {
      r.workerPid = process.pid;
      const st = startTime(process.pid);
      if (st) r.workerStart = st;
    }
    return r;
  });
  if (run.status !== 'running') return;
  let lease;
  let leaseTimer;
  let leaseReleased = false;
  let child;
  let unused = () => {}; // takes back a worktree made for an agent that never ran
  const release = () => {
    if (leaseReleased) return;
    leaseReleased = true;
    clearTimeout(leaseTimer);
    releaseLease(lease);
  };
  // Nothing the agent started may outlive its run.
  const killRest = () => {
    if (process.platform === 'win32' || !child || !child.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none left */ }
  };
  try {
    if (run.phase === 'queued') {
      const turn = waitTurn(dir, id);
      if (!turn) return;
      lease = turn.lease;
      const origin = run.originalCwd || process.cwd();
      const made = run.isolate ? makeWorktree(origin, dir, id, run.base) : null;
      if (made) unused = () => dropWorktree(origin, made);
      const extra = made ? treeFields(made) : {};
      run = withState(dir, (state) => {
        const r = state.runs[id];
        if (!r || r.status !== 'running') return null;
        return Object.assign(r, extra, { phase: 'executing', started: Date.now() });
      });
      if (!run) { // stopped in the meantime
        release();
        unused();
        return;
      }
    }
    const runDir = path.join(dir, 'runs', id);
    const { args, replyFile, env: kindEnv, parse } = command(run, path.join(runDir, 'reply.txt'));
    const file = which(run.kind);
    if (!file) throw new Error(`${run.kind} is not installed here.`);
    const script = /\.(cmd|bat)$/i.test(file);
    const quote = (a) => (/\s/.test(a) ? `"${a}"` : a);
    const prompt = fs.readFileSync(path.join(runDir, 'prompt.md'), 'utf8');

    // The asking session's identity must not leak into the new agent: a child-session marker
    // turns off its transcript, and a session id or messaging pipe would point at the wrong session.
    const env = { ...threadLimits(process.env), ...kindEnv, DAMI_AGENT: `${run.kind}-${id}`, DAMI_RUN: id, DAMI_RUN_REF: runRef(dir, id) };
    const inherited = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(CHILD_SESSION|SESSION_|HOST_|MESSAGING_|ENTRYPOINT|TERMINAL_MCP_TOOLS|DESKTOP_)|CLAUDE_AGENT_SDK_)/;
    Object.keys(env).filter((key) => inherited.test(key)).forEach((key) => { delete env[key]; });
    if (run.phase === 'executing') { // came from the queue, and may be stopped since its turn
      const live = withState(dir, (state) => state.runs[id]?.status === 'running');
      if (!live) { release(); unused(); finish({}); return; }
    }
    // detached makes the child lead its own process group on POSIX, so a stop or timeout can end
    // its shells and servers too. Windows uses taskkill /T instead.
    child = spawn(script ? quote(file) : file, script ? args.map(quote) : args, {
      cwd: run.cwd, env, shell: script, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    if (child.pid) unused = () => {}; // from here on it may hold the agent's work
    const agentStart = run.phase === 'executing' && child.pid && startTime(child.pid);
    withState(dir, (state) => {
      state.runs[id].pid = child.pid;
      if (agentStart) state.runs[id].agentStart = agentStart;
    });

    const out = capture(path.join(runDir, 'out.txt'));
    const err = capture(path.join(runDir, 'err.txt'));
    child.stdout.on('data', (d) => out.add(d));
    child.stderr.on('data', (d) => err.add(d));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);

    let ending = false;
    const replyText = () => {
      let fromFile = '';
      try { if (replyFile) fromFile = fs.readFileSync(replyFile, 'utf8'); } catch { /* none, or not readable: use the output */ }
      return fromFile ? clip(fromFile) : clip(out.tail(), out.head());
    };
    const readReply = () => parsed(run.kind, parse, out.all);
    const settle = () => {
      clearTimeout(timer);
      clearInterval(stopWatch);
    };
    // Ends the group, then saves leftover work: the group must be dead before git reads the tree.
    const endEarly = async (status, error) => {
      if (ending) return;
      ending = true;
      settle();
      await killGroup(child);
      const answer = readReply();
      const reply = answer && answer.reply ? clip(answer.reply) : replyText();
      release();
      endRun(run, status, error, reply);
      process.exit(0);
    };
    const stopped = (waitMs) => {
      // A hub lock held for long must not end the worker: the next poll, or finish, sees the stop.
      try { return withState(dir, (state) => state.runs[id].status, waitMs) === 'stopped'; } catch { return false; }
    };

    const timer = setTimeout(() => endEarly('timed-out', `No reply within ${run.timeoutMinutes} minutes.`), run.timeoutMinutes * 60000);

    // The worker owns the process, so it carries out stops. A stop can arrive before anyone else knows the pid.
    const stopWatch = setInterval(() => { if (stopped()) endEarly('stopped'); }, 1000);

    child.on('error', (e) => {
      ending = true; // a close may follow, and there is nothing to save
      settle();
      release();
      unused();
      finish({ status: 'failed', error: e.message });
    });
    child.on('close', (code) => {
      if (ending) return;
      // A stop only writes its status; the poll may not have seen it yet. The same path, once.
      if (stopped(30000)) {
        killRest();
        endEarly('stopped');
        return;
      }
      ending = true;
      settle();
      killRest();
      release();
      if (code === 0) finish(outcome(replyText(), readReply()));
      else finish({ status: 'failed', reply: replyText(), error: `Exit ${code}: ${stripAnsi(err.tail() || out.tail()).trim().slice(-1500)}` });
    });
    if (lease) {
      child.once('spawn', () => { leaseTimer = setTimeout(release, 2000); leaseTimer.unref(); });
    }
  } catch (err) {
    killRest();
    release();
    unused();
    throw err;
  }
}

// For a run whose worker died: ends the agent it left behind, saves its edits and records the end.
async function recoverRun() {
  const run = withState(dir, (state) => {
    const r = state.runs[id];
    if (!r || r.phase !== 'executing' || String(r.recovering) !== token) return null;
    r.workerPid = process.pid;
    r.workerStart = startTime(process.pid) || undefined;
    return r;
  });
  if (!run) return;
  const late = Date.now() >= run.started + run.timeoutMinutes * 60000;
  const status = run.status === 'stopped' ? 'stopped' : late ? 'timed-out' : 'failed';
  let error = status === 'timed-out' ? `No reply within ${run.timeoutMinutes} minutes.` : 'Its worker exited before it finished.';
  const mine = run.pid && run.agentStart && alive(run.pid, run.agentStart) ? run.pid : leftGroup(dir, id, run.pid);
  const unsure = run.pid ? !run.agentStart && alive(run.pid) : process.platform !== 'linux';
  if (!mine && unsure) {
    // Without a start time the pid may be another program by now, and a live agent's tree is not safe to save.
    finish({ status, error: `${error} ${run.pid ? `Process ${run.pid}` : 'A process'} may still be its agent; end it by hand. Its folder is ${run.cwd}, and nothing in it was saved.` });
    return;
  }
  if (mine) await killGroup({ pid: mine });
  let reply = '';
  try { reply = clip(fs.readFileSync(path.join(dir, 'runs', id, 'reply.txt'), 'utf8')); } catch { /* it wrote none */ }
  endRun(run, status, error, reply);
}

// The same run on another machine: send the code up, run there on a worktree, bring the
// branch back in write mode. The reply is the remote script's stdout.
function remote() {
  const run = withState(dir, (state) => state.runs[id]);
  const host = hosts.getHost(run.host);
  const runDir = path.join(dir, 'runs', id);
  const rid = run.remoteId;
  const baseRef = `dami/${rid}-base`;
  const branch = `dami/${rid}`;
  const sha = hosts.pushUp(host, run.localCwd, run.repo, baseRef);
  withState(dir, (state) => { state.runs[id].sent = sha; });

  const { args, env: kindEnv, remoteEnv, parse } = command({ ...run, cwd: '@CWD@' }, '@OUT@');
  const envWords = kindEnv && !remoteEnv ? ['env', ...Object.entries(kindEnv).map(([k, v]) => `${k}=${v}`)] : [];
  const arg = (a) => (a === '@OUT@' ? '"$RUNDIR/reply.txt"' : a === '@CWD@' ? '"$WT"' : a.split('@CWD@').map(hosts.q).join('"$WT"'));
  const child = hosts.spawnScript(host, hosts.runScriptFor(host, {
    repo: run.repo, id: rid, base: baseRef, branch, write: run.mode === 'write',
    agentLine: [...(remoteEnv ? ['env', remoteEnv] : []), ...[...envWords, run.kind, ...args].map(arg)].join(' '),
    prompt: fs.readFileSync(path.join(runDir, 'prompt.md'), 'utf8'),
    timeoutMinutes: run.timeoutMinutes,
  }));
  withState(dir, (state) => { state.runs[id].pid = child.pid; });

  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });

  const cleanup = (keepBranch) => hosts.cleanupRemote(host, { repo: run.repo, id: rid, baseRef, branch: keepBranch ? null : branch });
  const stopAll = () => {
    hosts.stopRemote(host, rid);
    child.kill();
    cleanup(false);
  };
  const timer = setTimeout(() => {
    stopAll();
    finish({ status: 'timed-out', error: `No reply within ${run.timeoutMinutes} minutes.` });
    process.exit(0);
  }, (run.timeoutMinutes + 2) * 60000);
  const stopWatch = setInterval(() => {
    if (withState(dir, (state) => state.runs[id].status) === 'stopped') {
      stopAll();
      process.exit(0);
    }
  }, 1000);

  child.on('error', (e) => {
    clearTimeout(timer);
    clearInterval(stopWatch);
    finish({ status: 'failed', error: e.message });
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    clearInterval(stopWatch);
    const ended = code === 0 ? outcome(clip(out), parsed(run.kind, parse, () => out)) : { reply: clip(out) };
    const fields = { reply: ended.reply, ...(ended.error ? { error: ended.error } : {}) };
    if (code === 0 && run.mode === 'write') {
      try {
        hosts.fetchBack(host, run.localCwd, run.repo, branch, run.branch);
        const ahead = spawnSync('git', ['-C', run.localCwd, 'rev-list', '--count', `${sha}..${run.branch}`], { encoding: 'utf8', windowsHide: true });
        fields.commits = Number((ahead.stdout || '0').trim()) || 0;
        if (!fields.commits) {
          spawnSync('git', ['-C', run.localCwd, 'branch', '-D', run.branch], { windowsHide: true });
          fields.branch = null;
        }
      } catch (e) {
        fields.error = e.message;
      }
    }
    cleanup(false);
    if (code === 0 && !fields.error) finish({ status: 'done', ...fields });
    else if (code === 124) finish({ status: 'timed-out', ...fields, error: `No reply within ${run.timeoutMinutes} minutes.` });
    else finish({ status: 'failed', ...fields, error: fields.error || `Exit ${code}: ${stripAnsi(err).trim().slice(-1500)}` });
  });
}

try {
  const { host } = withState(dir, (state) => state.runs[id]);
  if (host) remote();
  else if (job === 'recover') recoverRun().catch((err) => finish({ status: 'failed', error: err.message }));
  else main();
} catch (err) {
  finish({ status: 'failed', error: err.message });
}
