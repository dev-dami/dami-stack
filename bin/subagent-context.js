#!/usr/bin/env node
// Plugin SubagentStart hook: hands every Claude Code subagent the worker card and the short
// report shape as context, so its first calls are work, not reading worker.md and artifacts.md.
// A hub run (DAMI_RUN set) prints nothing: the MCP server already gives it the card.
// A hook must never break a session, so any missing file prints nothing and exits 0.
const fs = require('fs');
const path = require('path');

const RULES = path.resolve(__dirname, '..', 'skills', 'ground', 'house-rules');
const NOTE = 'Your worker card and report shape are below: no need to read worker.md, house-rules or artifacts.md.';

function context() {
  const card = fs.readFileSync(path.join(RULES, 'worker.md'), 'utf8').trim();
  const shape = fs.readFileSync(path.join(RULES, 'return-shape.md'), 'utf8').trim();
  return `${NOTE}\n\n${card}\n\n${shape}\n`;
}

if (require.main === module) {
  try {
    if (!process.env.DAMI_RUN) {
      const out = { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: context() } };
      process.stdout.write(`${JSON.stringify(out)}\n`);
    }
  } catch { /* no card, no output */ }
  process.exitCode = 0;
}

module.exports = { context };
