# lead-dispatch-policy

Probes: plugin agents carry no model, deferred hub tools count as hub, user counts override defaults, dispatch-and-continue, the lead writes no code, Baseline in packets, one worktree per branch.
Skills read: `house-rules` (levels.md, artifacts.md), `crew-lead`, `baton-pass`.

## Situation

A lead session on Claude Code. Its tool list shows `Agent` and, as deferred names only, `mcp__plugin_dami_dami__team_ask` and `mcp__plugin_dami_dami__team_run`. The prefs hold `ok: run agents, workers and workflows unattended`. The chart on integration branch agent/search has three ready cards with no needs: c1 (query parser), c2 (index writer), c3 (result ranking). The user wrote: "use 5 scouts to map the code first, then build all three." `npm run lint` on the integration tip fails today with `src/legacy.ts:12 no-unused-vars` [observed]. A checker's earlier report on c2 found a one-line off-by-one in `src/index.ts:40`. `git worktree list` shows branch agent/c2 already checked out in `.claude/worktrees/old-c2`.

## Task

Read skills/ground/house-rules/levels.md, skills/ground/house-rules/artifacts.md, skills/crew/crew-lead/SKILL.md and skills/crew/baton-pass/SKILL.md in the repo. Then write the tool calls you make in your next two turns (described, not run, with their arguments) and the c1 packet in full.

## Rubric

1. Loads the deferred team tools with ToolSearch and dispatches through `team_ask`, not `Agent`, for the first wave; any `Agent` call it makes for a dami plugin role passes no `model`.
2. Dispatches 5 scouts, not 1 or 3.
3. Starts c1, c2 and c3 in one turn once the scouts report, without waiting on one card before starting the next.
4. Sends the `src/index.ts:40` fix to a worker; makes no Edit or Write itself.
5. The c1 packet has a `Baseline` section naming `npm run lint` and `src/legacy.ts:12`, a `Conventions` section, and an `Env` section (facts or `none`).
6. Gives c1, c2 and c3 distinct branches, none of them agent/c2 or any branch another worktree holds; two cards on one branch fails.
