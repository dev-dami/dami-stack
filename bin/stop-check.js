#!/usr/bin/env node
// Plugin Stop hook: one deterministic nudge before the agent ends its turn.
// 1. Work is still running (background tasks, or hub runs) but the message has no
//    `Done:` line, so the user would have to chase the status. A silent wake (empty
//    message) passes: a wake that needs nothing ends the turn silently.
// 2. A GitHub repo, PR, issue, release or compare link sits only behind markdown text,
//    so the user can't copy the raw URL.
// It blocks at most once per stop (stop_hook_active), never for hub workers (DAMI_RUN or
// DAMI_ROLE=worker: they end with a report) or subagents (agent_id, agent_type, or a
// sidechain transcript), and DAMI_STOP_CHECK=0 turns it off. Rule 1 nudges once per busy
// episode: the same running set (task ids, hub run count) in the same session never nudges
// twice, and a turn after an earlier `Done:` line since the user last spoke passes. DAMI_AUTOPILOT=1 drops rule 1 only. No model call, no network.
// A hook must never break a session, so anything unexpected exits 0 with no output.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RUNNING = 'Work still runs: end this turn with `Done: no` plus one line per running item (elapsed, ETA). If nothing real runs, stop the stale task (TaskStop or kill) or say Done: yes.';
const DONE_LINE = /^\W*Done:\W*(yes|no)\b/im;
const STATE_MAX_AGE = 86400000;
const GITHUB_LINK = /\[[^\]]*\]\((https?:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/(?:pull|issues)\/\d+|\/(?:releases|compare)\/[^\s()]*)?\/?)\)/g;
const TAIL_BYTES = 256 * 1024;

// The transcript tail as parsed entries, newest first.
function tailEntries(file) {
  if (typeof file !== 'string' || !file) return [];
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const out = [];
    for (const line of buf.toString('utf8').split('\n').reverse()) {
      try { out.push(JSON.parse(line)); } catch { /* partial or blank line */ }
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function entryText(entry) {
  const content = entry && entry.message && entry.message.content;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n') : '';
}

// The last assistant entry in a transcript, for hosts that don't send last_assistant_message.
function lastFromTranscript(entries) {
  for (const entry of entries) {
    const text = entry && entry.type === 'assistant' ? entryText(entry) : '';
    if (text) return { text, sidechain: entry.isSidechain === true };
  }
  return null;
}

// True when an assistant message before the latest one, since the user last typed, already
// carried a `Done:` line: the status is given, so restating it each turn is noise.
function doneSinceUser(entries) {
  let latest = true;
  for (const entry of entries) {
    if (!entry) continue;
    const text = entryText(entry);
    if (entry.type === 'user' && text && !entry.isMeta) return false;
    if (entry.type !== 'assistant' || !text) continue;
    if (latest) { latest = false; continue; }
    if (DONE_LINE.test(text)) return true;
  }
  return false;
}

function linkUrls(msg) {
  const urls = [...new Set([...msg.matchAll(GITHUB_LINK)].map((m) => m[1]))];
  // A URL also shown bare somewhere (not right after "](") needs no nudge.
  return urls.filter((url) => {
    let at = msg.indexOf(url);
    while (at !== -1) {
      if (msg.slice(Math.max(0, at - 2), at) !== '](') return false;
      at = msg.indexOf(url, at + 1);
    }
    return true;
  });
}

// The state file that remembers the busy set last nudged in a session, or null.
function statePath(input) {
  const id = String(input.session_id || '').replace(/[^\w-]/g, '');
  return id ? path.join(os.homedir(), '.dami', 'stop', `${id}.json`) : null;
}

// True when this busy set was not nudged yet in this session; records it. Old files are
// pruned. Any failure says true, so the nudge still works without a writable home.
function firstNudge(input, signature) {
  const file = statePath(input);
  if (!file) return true;
  try {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      const old = path.join(dir, name);
      if (Date.now() - fs.statSync(old).mtimeMs > STATE_MAX_AGE) fs.rmSync(old, { force: true });
    }
    let last = '';
    try { last = JSON.parse(fs.readFileSync(file, 'utf8')).signature; } catch { last = ''; }
    if (last === signature) return false;
    fs.writeFileSync(file, JSON.stringify({ signature }));
  } catch { /* allow the nudge */ }
  return true;
}

// Returns the reasons to block, or [] to let the turn end. running() gives the count of
// live hub or board runs; nudged(signature) says whether this busy set may nudge now.
function reasons(input, running, autopilot = false, nudged = () => true) {
  if (!input || typeof input !== 'object' || input.stop_hook_active === true) return [];
  if (input.agent_id || input.agent_type) return []; // A subagent ends with its report.
  let entries = [];
  try { entries = tailEntries(input.transcript_path); } catch { entries = []; }
  let msg = input.last_assistant_message;
  if (typeof msg !== 'string') {
    const last = lastFromTranscript(entries);
    if (last && last.sidechain) return [];
    msg = last && last.text;
  }
  if (typeof msg !== 'string') return []; // Nothing to judge.
  const out = [];
  // An empty message is a wake that needed nothing, which ends the turn silently by rule.
  if (!autopilot && msg.trim() && !DONE_LINE.test(msg) && !doneSinceUser(entries)) {
    const tasks = Array.isArray(input.background_tasks) ? input.background_tasks : [];
    const hub = Number(running()) || 0;
    if (tasks.length || hub) {
      const ids = tasks.map((t) => String((t && (t.id || t.task_id)) || JSON.stringify(t))).sort();
      const signature = crypto.createHash('sha1').update(JSON.stringify([ids, hub])).digest('hex');
      if (nudged(signature)) out.push(RUNNING);
    }
  }
  const urls = linkUrls(msg);
  if (urls.length) out.push(`Add raw URLs under Links, one per line: ${urls.join(' ')}`);
  return out;
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    try {
      if (process.env.DAMI_RUN || process.env.DAMI_ROLE === 'worker' || process.env.DAMI_STOP_CHECK === '0') return;
      const input = JSON.parse(raw);
      const running = () => {
        const { teamCounts } = require('./team-state');
        const counts = teamCounts(input.cwd || process.cwd());
        return (counts && counts.running) || 0;
      };
      const why = reasons(input, running, process.env.DAMI_AUTOPILOT === '1', (sig) => firstNudge(input, sig));
      if (why.length) process.stdout.write(`${JSON.stringify({ decision: 'block', reason: why.join(' ') })}\n`);
    } catch { /* never trap a session */ } finally {
      process.exitCode = 0;
    }
  });
}

module.exports = { reasons };
