// Runs one agent to completion, detached, so a reply still arrives if the agent
// that asked has exited. Usage: node worker.js <hub dir> <run id>
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { command, threadLimits, which } = require('./agents');
const hosts = require('./hosts');
const { nextId, withState } = require('./store');
const { capture, killGroup, salvage, withoutRepoEnv } = require('./salvage');

const [dir, id] = process.argv.slice(2);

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
      return;
    }
    Object.assign(run, fields, { ended: Date.now() });
    const label = `${run.kind} run ${id} ${run.status}`;
    state.messages.push({
      id: nextId(state, 'm'), from: 'hub', to: run.from, at: Date.now(), readBy: [],
      text: `${label}:\n${[run.error, /^BLOCKED:/.test(run.reply || '') ? '' : run.reply].filter(Boolean).join('\n').slice(0, MAX_MESSAGE)}`,
    });
  });
}

// A reply that starts with BLOCKED: is the agent saying it could not do the task.
const blocked = (reply) => (/^BLOCKED:/.test(reply) ? reply.replace(/^BLOCKED:\s*/, '') : null);

// The part of a reply that is stored: its end, or its start when it is a BLOCKED reply, so a
// long one still counts as blocked. head is given when text may have lost its start.
function clip(text, head = text) {
  const start = stripAnsi(head).trim();
  return blocked(start) === null ? stripAnsi(text).trim().slice(-MAX_REPLY) : start.slice(0, MAX_REPLY);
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
  const run = withState(dir, (state) => state.runs[id]);
  const runDir = path.join(dir, 'runs', id);
  const { args, replyFile, env: kindEnv } = command(run, path.join(runDir, 'reply.txt'));
  const file = which(run.kind);
  const script = /\.(cmd|bat)$/i.test(file);
  const quote = (a) => (/\s/.test(a) ? `"${a}"` : a);

  // The asking session's identity must not leak into the new agent: a child-session marker
  // turns off its transcript, and a session id or messaging pipe would point at the wrong session.
  const env = { ...threadLimits(process.env), ...kindEnv, DAMI_AGENT: `${run.kind}-${id}`, DAMI_RUN: id };
  const inherited = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(CHILD_SESSION|SESSION_|HOST_|MESSAGING_|ENTRYPOINT|TERMINAL_MCP_TOOLS|DESKTOP_)|CLAUDE_AGENT_SDK_)/;
  Object.keys(env).filter((key) => inherited.test(key)).forEach((key) => { delete env[key]; });
  // detached makes the child lead its own process group on POSIX, so a stop or timeout can end
  // its shells and servers too. Windows uses taskkill /T instead.
  const child = spawn(script ? quote(file) : file, script ? args.map(quote) : args, {
    cwd: run.cwd, env, shell: script, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
  });
  withState(dir, (state) => { state.runs[id].pid = child.pid; });

  const out = capture(path.join(runDir, 'out.txt'));
  const err = capture(path.join(runDir, 'err.txt'));
  child.stdout.on('data', (d) => out.add(d));
  child.stderr.on('data', (d) => err.add(d));
  child.stdin.on('error', () => {});
  child.stdin.end(fs.readFileSync(path.join(runDir, 'prompt.md'), 'utf8'));

  let ending = false;
  const replyText = () => {
    let fromFile = '';
    try { if (replyFile) fromFile = fs.readFileSync(replyFile, 'utf8'); } catch { /* none, or not readable: use the output */ }
    return fromFile ? clip(fromFile) : clip(out.tail(), out.head());
  };
  // Ends the group, then saves leftover work: the group must be dead before git reads the tree.
  const endEarly = async (status, error) => {
    if (ending) return;
    ending = true;
    clearTimeout(timer);
    clearInterval(stopWatch);
    const reply = replyText();
    await killGroup(child);
    endRun(run, status, error, reply);
    process.exit(0);
  };

  const timer = setTimeout(() => endEarly('timed-out', `No reply within ${run.timeoutMinutes} minutes.`), run.timeoutMinutes * 60000);

  // The worker owns the process, so it carries out stops. A stop can arrive before anyone else knows the pid.
  const stopWatch = setInterval(() => {
    if (withState(dir, (state) => state.runs[id].status) === 'stopped') endEarly('stopped');
  }, 1000);

  const settle = () => {
    clearTimeout(timer);
    clearInterval(stopWatch);
  };

  child.on('error', (e) => {
    settle();
    finish({ status: 'failed', error: e.message });
  });
  child.on('close', (code) => {
    if (ending) return;
    // A stop only writes its status; the poll may not have seen it yet. The same path, once.
    if (withState(dir, (state) => state.runs[id].status) === 'stopped') {
      if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none left */ } }
      endEarly('stopped');
      return;
    }
    settle();
    // Nothing the agent started may outlive its run.
    if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none left */ } }
    const reply = replyText();
    const reason = code === 0 ? blocked(reply) : null;
    if (reason !== null) finish({ status: 'failed', reply, error: `BLOCKED: ${reason}` });
    else if (code === 0) finish({ status: 'done', reply });
    else finish({ status: 'failed', reply, error: `Exit ${code}: ${stripAnsi(err.tail() || out.tail()).trim().slice(-1500)}` });
  });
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

  const { args, env: kindEnv } = command({ ...run, cwd: '@CWD@' }, '@OUT@');
  const envWords = kindEnv ? ['env', ...Object.entries(kindEnv).map(([k, v]) => `${k}=${v}`)] : [];
  const arg = (a) => (a === '@OUT@' ? '"$RUNDIR/reply.txt"' : a === '@CWD@' ? '"$WT"' : hosts.q(a));
  const child = hosts.spawnScript(host, hosts.runScriptFor(host, {
    repo: run.repo, id: rid, base: baseRef, branch, write: run.mode === 'write',
    agentLine: [...envWords, run.kind, ...args].map(arg).join(' '),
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
    const reply = clip(out);
    const fields = { reply };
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
    if (code === 0 && !fields.error && blocked(reply) !== null) finish({ status: 'failed', ...fields, error: `BLOCKED: ${blocked(reply)}` });
    else if (code === 0 && !fields.error) finish({ status: 'done', ...fields });
    else if (code === 124) finish({ status: 'timed-out', ...fields, error: `No reply within ${run.timeoutMinutes} minutes.` });
    else finish({ status: 'failed', ...fields, error: fields.error || `Exit ${code}: ${stripAnsi(err).trim().slice(-1500)}` });
  });
}

try {
  const { host } = withState(dir, (state) => state.runs[id]);
  if (host) remote();
  else main();
} catch (err) {
  finish({ status: 'failed', error: err.message });
}
