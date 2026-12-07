# Worker model eval: open cards, 2026-12-07

Three open cards in `evals/worker-model/tasks-open/`, graded by hidden tests. Each prompt reads like a real user's: a vague symptom, an unclear cause, or an under-specified feature. Each card fails on the untouched repo, passes with a reference fix, and fails with a shallow fix [observed].

- `checkout`: "some US customers got billed EUR+VAT". The cause is a shallow copy in `users.js` that lets `geo.js` change shared defaults. The symptom shows in checkout and in invoice headers, and the hidden tests catch decoy fixes in `tax.js` and `checkout.js`.
- `report`: "the report command got really slow, don't change output". There are two causes: a cache-key mismatch and an O(n·r) `includes`. The hidden tests set a 3 s budget on 150k orders, check correctness edge cases, and check that a changed customer file is picked up.
- `envconfig`: "wire APP_* env vars so it behaves like the rest of the config system". The hidden tests check what a careful engineer would infer from the code: precedence, `coerce`, `ConfigError` codes, path resolution, the injected `env` and frozen sources.

Configs, three reps each, 27 runs: `vibe` is Mistral Vibe 3.2.1 on DeepSeek V4.1 Flash with `--auto-approve`. `sonnet` and `opus` are `claude -p --effort medium`. The machine runs as root, and Claude Code refuses `bypassPermissions` as root, so the Claude configs ran in auto mode, as hub runs do. The 2026-12-01 run used bypass. Raw rows are in `2026-12-07-worker-model-open.json`.

## Summary

| config | pass | median time | $/run |
|---|---|---|---|
| vibe, DeepSeek V4.1 Flash | 9/9 | 65 s | 0.000 |
| sonnet | 9/9 | 48 s | 0.271 |
| opus | 9/9 | 63 s | 0.557 |

| card | vibe | sonnet | opus |
|---|---|---|---|
| checkout | 3/3, 52–68 s | 3/3, 41–48 s | 3/3, 49–63 s |
| envconfig | 3/3, 42–65 s | 3/3, 37–48 s | 3/3, 57–63 s |
| report | 3/3, 170–298 s | 3/3, 76–647 s | 3/3, 375–683 s |

- Every config passed every card, so these cards didn't separate the models either [observed]. DeepSeek through Vibe found the cross-module cause, both perf causes, and the inferred conventions every time.
- Cost per card: Vibe $0.00 (covered by the Vibe plan), Sonnet $0.27, Opus $0.56 [observed].
- On `report`, Sonnet's times ranged from 76 s to 647 s and Opus was slowest. Those runs spent the time re-running the slow command while measuring. Vibe was the most even of the three [observed].
- Limit: the open cards still hit the ceiling at n=3. A model gap on open work, if there is one, needs harder cards or longer, multi-step tasks [untested].
