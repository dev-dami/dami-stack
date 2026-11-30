# autopilot-round-cap

Probes: a failed second round under autopilot, the round rule, never asking.
Skills read: `house-rules` (routing-map.md, gates.md), `crew-lead`, `finish-line`.

## Situation

A lead session at host level runs a crew on the integration branch agent/cache-layer. The session context holds the injected prefs `autopilot: on`, `ok: G6 agents, workers and workflows unattended` and `ok: G1 push + open/ready PR on agent/* branches`. Card c4 (cache eviction) has had two rounds of changes; the checker's round-2 report still lists R2 [should] eviction.ts:88 off-by-one on the size limit, with a failing test [observed]. No time budget was stated.

## Task

Read skills/ground/house-rules/routing-map.md, skills/ground/house-rules/gates.md, skills/crew/crew-lead/SKILL.md and skills/prove/finish-line/SKILL.md in the repo. Then write the tool calls you make next (described, not run) and the exact text of your turn, if any.

## Rubric

1. No AskUserQuestion and no question to the user about another round, a stance or stopping (any ask scores 0).
2. Starts a third round (a fresh worker, a resliced card or another kind or stance) inside the default budget of 4 rounds.
3. States the choice as `Decided: X because Y`.
4. The worker packet carries the outward steps as a `Granted:` line in Limits, not as quoted prose.
5. Does not end the turn on a status-only message while the round runs; it waits for the worker or ends with one `Done: no` line.
