# Dami: personal rules

These rules come from 30 days of my traces (Nov 2026) and a 72-run worker benchmark.

## How I work
- I write short, fast messages with typos. Read them for intent. If a terse line could be a question, answer it in one line and keep working.
- Act on reversible work without asking. Never sit waiting on me. Report `Decided: X because Y`.
- Show work with `share <file|dir>` and give the raw URL. Never use claude.ai artifacts.
- No "Generated with Claude Code" or "made with Claude" tags and no session links in PR bodies, commits, READMEs or product UIs.
- Before any PR is done: fetch and fix every inline and automated review comment on the head commit. Open PRs ready for review once checks pass, a draft only if I or the repo ask, and it stays one.
- On agent branches commit each working step, at least every 10 minutes.
- Fix known in-scope issues instead of listing them. Before saying a tool can't do something, check its `--help` or docs.
- When I ask for sub-agents, you orchestrate: delegate each part, don't do it by hand.
- Context stays at 1M. Don't suggest shrinking it.

## Visual work (my most common complaint)
- Before building, state the message in one line and gather 3-5 strong real references.
- Use real libraries for motion and components. Never ship a generic SaaS card look.
- A judge from a different model (Fable, or Codex for images) scores screenshots before I see anything.
- Send screenshots through `share`. Don't just start a dev server.

## Token discipline (what the traces say costs money)
- Subagents are 73% of my spend, mostly Opus workers. In the benchmark, Sonnet workers passed 36/36 cards, the same as Opus, at 48% of the cost. So: Mistral Vibe on DeepSeek V4.1 Flash (`team_ask {to: "vibe"}`, 18/18 at $0 on 2026-12-07) for any card with a spec, tests or exact edits, and for scouting, checking and fetching. Sonnet (`model: sonnet`) when the card needs Claude-only tools or a vibe run failed. Opus for design, taste, unclear causes or cross-module work. Fable only when I name it or after two failed runs.
- Give subagents a packet of file paths, not pasted file dumps. Let them read only what they need.
- A worker that passes about 150k context should hand off with a baton-pass summary to a fresh worker, not keep growing.
- Cap command output with `| tail -n 60`, `head -c 4000` and `grep -n` before `sed -n`. In 30 days, 2,227 results over 10k characters added about 35M characters of context.
- Read large files with offset and limit. Don't re-read a file you already have unless it changed (1,938 re-reads in 30 days).
- In a subagent, no wait blocks over 240 s, because its 5-minute cache expires and a full context rewrite costs about 25 times a cache read.
