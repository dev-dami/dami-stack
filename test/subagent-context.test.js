// The SubagentStart hook hands Claude subagents the worker card and report shape, and stays silent in hub runs.
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const HOOK = path.join(__dirname, '..', 'bin', 'subagent-context.js');
const run = (extra) => spawnSync(process.execPath, [HOOK], { input: '{"agent_id":"a1","agent_type":"dami:worker"}', env: { ...process.env, ...extra }, encoding: 'utf8' });

test('a subagent gets the card, the delivery rule and the report shape as additionalContext', () => {
  const r = run({ DAMI_RUN: '' });
  assert.strictEqual(r.status, 0);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'SubagentStart');
  assert.ok(out.additionalContext.includes('# dami stack: worker card'));
  assert.ok(out.additionalContext.includes('SubagentHandback'));
  assert.ok(out.additionalContext.includes('dami: report'));
  assert.ok(out.additionalContext.includes('no need to read worker.md'));
});

test('a hub run prints nothing', () => {
  const r = run({ DAMI_RUN: 'r-1' });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});
