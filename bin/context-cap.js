#!/usr/bin/env node
// Plugin PostToolUse hook: tells a subagent near the context cap to commit and hand back,
// instead of running on into a compaction that resumes it with a stale task.
// It acts only inside a subagent (agent_id set), reads the newest usage entry for that agent
// from the transcript tail, and nudges once per agent_id when input + cache tokens reach
// DAMI_CONTEXT_CAP (default 140000). It never blocks. A hook must never break a session,
// so anything unexpected exits 0 with no output.
const fs = require('fs');
const os = require('os');
const path = require('path');

const CAP = 140000;
const MESSAGE = 'Context is near the cap: stop, commit, and hand back the report now. Do not compact.';
const TAIL_BYTES = 256 * 1024;
const STATE_MAX_AGE = 86400000;

// The transcript tail as parsed entries, newest first.
function tailEntries(file) {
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

// Transcript files to try, each with whether its entries all belong to this agent.
// Claude Code keeps a subagent's turns in <session>/subagents/agent-<id>.jsonl.
function candidates(input) {
  const id = String(input.agent_id).replace(/[^\w-]/g, '');
  const out = [];
  if (typeof input.agent_transcript_path === 'string' && input.agent_transcript_path) out.push([input.agent_transcript_path, true]);
  if (typeof input.transcript_path === 'string' && input.transcript_path) {
    const main = input.transcript_path;
    out.push([path.join(main.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.jsonl`), true]);
    out.push([main, false]);
  }
  return out;
}

// Context tokens in this agent's newest usage entry, or 0.
function contextTokens(input) {
  for (const [file, own] of candidates(input)) {
    let entries;
    try { entries = tailEntries(file); } catch { continue; }
    for (const entry of entries) {
      const usage = entry && entry.message && entry.message.usage;
      if (!usage) continue;
      if (entry.agentId ? entry.agentId !== input.agent_id : !own) continue;
      return (Number(usage.input_tokens) || 0) + (Number(usage.cache_read_input_tokens) || 0) + (Number(usage.cache_creation_input_tokens) || 0);
    }
  }
  return 0;
}

// True the first time an agent id is nudged; records it. Old files are pruned.
function firstNudge(input) {
  const id = `${String(input.session_id || '').replace(/[^\w-]/g, '')}-${String(input.agent_id).replace(/[^\w-]/g, '')}`;
  const dir = path.join(os.homedir(), '.dami', 'cap');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    const old = path.join(dir, name);
    try { if (Date.now() - fs.statSync(old).mtimeMs > STATE_MAX_AGE) fs.rmSync(old, { force: true }); } catch { /* raced */ }
  }
  const file = path.join(dir, id);
  if (fs.existsSync(file)) return false;
  fs.writeFileSync(file, '');
  return true;
}

// The hook output for this input, or '' for none.
function nudge(input, cap = CAP) {
  if (!input || typeof input !== 'object' || !input.agent_id) return '';
  if (contextTokens(input) < cap) return '';
  if (!firstNudge(input)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: MESSAGE } });
}

if (require.main === module) {
  let raw = '';
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    try {
      const cap = Number(process.env.DAMI_CONTEXT_CAP) || CAP;
      const out = nudge(JSON.parse(raw), cap);
      if (out) process.stdout.write(`${out}\n`);
    } catch { /* never trap a session */ } finally {
      process.exitCode = 0;
    }
  });
}

module.exports = { nudge, contextTokens };
