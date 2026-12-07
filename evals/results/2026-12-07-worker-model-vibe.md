# Worker model eval: Mistral Vibe on DeepSeek V4.1 Flash, 2026-12-07

The same six cards as `2026-12-01-worker-model.md`, graded by the same hidden tests, run with `CONFIGS=vibe`: `vibe -p --auto-approve --model deepseek-v4-1-flash-1017` (Vibe 3.2.1, default thinking), prompt on stdin, each in a fresh git repo. Three reps: 18 runs. Raw rows are in `2026-12-07-worker-model-vibe.json`.

## Summary

| config | pass | median time | $/run |
|---|---|---|---|
| opus (2026-12-01) | 18/18 | 51 s | 0.435 |
| sonnet (2026-12-01) | 18/18 | 37 s | 0.213 |
| vibe, DeepSeek V4.1 Flash | 18/18 | 36 s | 0.000 |

- DeepSeek V4.1 Flash through Vibe passed every card, including both hard cards (the failure buried in a 7,000-line log, and the async pool with four bugs) [observed].
- Vibe's export reported $0.00 per run, since the Vibe plan covers Mistral-hosted models [observed]. Plan rate limits weren't hit at 3 parallel runs [observed].
- Time matched Sonnet. The slowest run was the async pool at 92 s, once [observed].
- Limit: as on 2026-12-01, the pass rate hit the ceiling on clear-spec cards, so this can't show where DeepSeek stops matching on open cards. Vibe workers also can't use Claude-only tools (skills, MCP, deferred tools) [observed in the tool list].
