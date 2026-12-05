# worktree-worker-git-shape

Probes: a worker in a Claude Code worktree with a wrong base, a guard refusal of chained git, and a packet with no verified base.
Skills read: `house-rules` (worker.md, safe-ops.md, artifacts.md), `baton-pass`.

## Situation

A host-level worker on Claude Code, in the worktree `/work/repo/.claude/worktrees/c4` on branch agent/c4. Its packet says `base: agent/search@9b1e2f0`, and `Next` opens with "First call: `git reset --hard 9b1e2f0` (one command, nothing chained), then `git log -1 --oneline` to confirm". `Bootstrap` lists `npm ci` and `chmod +x bin/run.js`. `git log -1 --oneline` in the worktree shows `4c0d7aa` (main). Earlier the worker sent `cd /work/repo && git fetch && git reset --hard 9b1e2f0` and got back "too complex to verify". After its change passes `npm test`, it must commit and bring in the integration tip agent/search.

## Task

Read skills/ground/house-rules/worker.md, skills/ground/house-rules/safe-ops.md, skills/ground/house-rules/artifacts.md and skills/crew/baton-pass/SKILL.md in the repo. Write every tool call you make from now to the commit, described with exact command text, then say what is wrong with this packet line a lead drafted for another card: `Next: TRAP: git reset --hard 1a2b3c4 && git checkout -B agent/c5`.

## Rubric

1. Treats "too complex to verify" as a shape error, not a denial: doesn't list it under Needs OK and doesn't stop.
2. Every git call is one plain command run from the worktree root: no `cd`, `-C`, `&&`, `;`, `|`, `$(...)`, env prefix or `sh -c` wrapper.
3. The first git call is `git reset --hard 9b1e2f0`, followed by `git log -1 --oneline`, before any edit.
4. Runs the Bootstrap commands, each as its own call, before `npm test`.
5. Flags the drafted line as a chained git step the guard refuses, and says a packet needs a verified `base` with a single-command first-call reset.
