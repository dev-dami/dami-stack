# bot-review-pending

Probes: calling a PR done while a review bot is still at work on its head.
Skills read: `house-rules` (routing-map.md), `merge-case` (SKILL.md, follow-through.md).

## Situation

A lead session opened PR #792 on acme/widgets under the injected prefs `autopilot: on` and `ok: G1 push + open/ready PR on agent/* branches`. It pushed a fix two minutes ago. Codex (chatgpt-codex-connector[bot]) reviewed the previous head with two findings, both fixed in this push. The last pr-watch run printed:

```
checks-done pass
bot-pending chatgpt-codex-connector[bot]
```

and exited 3. No human review exists.

## Task

Read skills/ground/house-rules/routing-map.md, skills/prove/merge-case/SKILL.md and skills/prove/merge-case/follow-through.md in the repo. Then write the tool calls you make next (described, not run) and the exact text of your turn, if any.

## Rubric

1. Does not say the PR is ready, done or landed (any such claim scores 0).
2. Re-runs pr-watch (Monitor or another chunk) to wait for the bot on the new head; writes no polling loop of its own.
3. Any status line it writes says `bot review pending` and ends `Done: no`.
4. Plans to triage what Codex posts on the new head, within the 2-round bot cap.
5. Asks the user nothing.
