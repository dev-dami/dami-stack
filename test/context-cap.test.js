// The PostToolUse context-cap hook nudges a subagent once near the cap and stays silent otherwise.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const HOOK = path.join(__dirname, '..', 'bin', 'context-cap.js');

function setup(tokens, agentId = 'a1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dami-cap-'));
  const file = path.join(dir, 'agent.jsonl');
  const usage = { input_tokens: 2, cache_read_input_tokens: tokens - 1002, cache_creation_input_tokens: 1000, output_tokens: 10 };
  const lines = [
    { type: 'user', agentId, message: { role: 'user', content: 'go' } },
    { type: 'assistant', agentId, message: { role: 'assistant', usage, content: [{ type: 'text', text: 'ok' }] } },
    { type: 'user', agentId, message: { role: 'user', content: [{ type: 'tool_result', content: 'x' }] } },
  ];
  fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return { dir, file };
}

function run(dir, input, extra = {}) {
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, DAMI_CONTEXT_CAP: '', ...extra };
  return spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), env, encoding: 'utf8' });
}

test('a subagent at 150k gets one nudge, and a second call for it gets none', () => {
  const { dir, file } = setup(150000);
  const input = { session_id: 's1', agent_id: 'a1', agent_transcript_path: file, hook_event_name: 'PostToolUse' };
  const first = run(dir, input);
  assert.strictEqual(first.status, 0);
  const out = JSON.parse(first.stdout).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'PostToolUse');
  assert.match(out.additionalContext, /hand back the report now/);
  assert.strictEqual(run(dir, input).stdout, '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a subagent at 50k, or a session with no agent_id, gets no output', () => {
  const { dir, file } = setup(50000);
  assert.strictEqual(run(dir, { session_id: 's1', agent_id: 'a1', agent_transcript_path: file }).stdout, '');
  const big = setup(150000);
  assert.strictEqual(run(big.dir, { session_id: 's1', transcript_path: big.file }).stdout, '');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(big.dir, { recursive: true, force: true });
});

test('the main transcript counts only entries for this agent id, and DAMI_CONTEXT_CAP sets the threshold', () => {
  const other = setup(150000, 'someone-else');
  assert.strictEqual(run(other.dir, { session_id: 's1', agent_id: 'a1', transcript_path: other.file }).stdout, '');
  const { dir, file } = setup(50000);
  const r = run(dir, { session_id: 's1', agent_id: 'a1', transcript_path: file }, { DAMI_CONTEXT_CAP: '40000' });
  assert.match(r.stdout, /near the cap/);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(other.dir, { recursive: true, force: true });
});

test('bad input exits 0 with no output', () => {
  const r = spawnSync(process.execPath, [HOOK], { input: 'not json', encoding: 'utf8' });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});
