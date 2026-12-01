# Worker model eval, 2026-12-01

Live headless runs (`claude -p`, effort medium, Claude Code 2.1.333), each in a fresh git repo, graded by hidden tests. Six cards, four configs, three reps: 72 runs. `+rules` appends the personal rules file (`profile/CLAUDE.md`) to the system prompt. Raw rows are in `2026-12-01-worker-model.json`.

## Summary

| config | pass | $/run |
|---|---|---|
| sonnet | 18/18 | 0.213 |
| opus | 18/18 | 0.435 |
| sonnet+rules | 18/18 | 0.216 |
| opus+rules | 18/18 | 0.433 |

- Sonnet matched Opus on every card, at about half the cost per card [observed]. This moved the worker row in `levels.md`.
- The rules file didn't change cost on single cards, within noise at n=3 [observed]. It targets long-session waste and behaviour, which these cards don't exercise [untested].
- Limit: every card had a clear spec and the pass rate hit the ceiling, so this eval can't show where Sonnet stops matching Opus on open cards.

## Per card

| task | config | pass | $/run | time | out tokens |
|---|---|---|---|---|---|
| duration | opus | 3/3 | 0.437 | 54s | 2,492 |
| duration | opus+rules | 3/3 | 0.451 | 70s | 2,602 |
| duration | sonnet | 3/3 | 0.207 | 54s | 2,122 |
| duration | sonnet+rules | 3/3 | 0.204 | 50s | 1,795 |
| explore | opus | 3/3 | 0.389 | 29s | 1,056 |
| explore | opus+rules | 3/3 | 0.405 | 29s | 1,198 |
| explore | sonnet | 3/3 | 0.203 | 26s | 1,234 |
| explore | sonnet+rules | 3/3 | 0.210 | 25s | 1,260 |
| lru | opus | 3/3 | 0.456 | 51s | 2,508 |
| lru | opus+rules | 3/3 | 0.440 | 47s | 2,306 |
| lru | sonnet | 3/3 | 0.207 | 32s | 2,213 |
| lru | sonnet+rules | 3/3 | 0.214 | 33s | 2,342 |
| noisy | opus | 3/3 | 0.376 | 130s | 863 |
| noisy | opus+rules | 3/3 | 0.382 | 130s | 791 |
| noisy | sonnet | 3/3 | 0.202 | 102s | 1,293 |
| noisy | sonnet+rules | 3/3 | 0.209 | 113s | 1,645 |
| pool | opus | 3/3 | 0.512 | 200s | 3,653 |
| pool | opus+rules | 3/3 | 0.492 | 125s | 3,462 |
| pool | sonnet | 3/3 | 0.232 | 48s | 3,745 |
| pool | sonnet+rules | 3/3 | 0.238 | 49s | 3,869 |
| rename | opus | 3/3 | 0.439 | 45s | 2,521 |
| rename | opus+rules | 3/3 | 0.429 | 49s | 2,253 |
| rename | sonnet | 3/3 | 0.228 | 36s | 2,943 |
| rename | sonnet+rules | 3/3 | 0.221 | 33s | 2,408 |
