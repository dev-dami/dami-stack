# design-lead: does it help, and which agents, 28 December 2026

Three real requests from the design feedback in `2026-12-28-traces.md`, put to four agents on a copy of a portfolio site: explain the design language and its conflicts; take only the text structure of a reference page; soften a liked design whose edges feel too hard. Advice only, no edits. Each answer was scored on five criteria per request, 0 to 5, by `claude-fable-5-2`, which saw shuffled, unnamed answers and checked their claims against the repo.

## First run: one answer per cell

| Agent | Without | With the skill |
|---|---|---|
| Claude (Opus 5.6) | 3.8 | 4.8 |
| agy | 2.5 | 4.5 |
| Vibe | 2.7 | 4.2 |
| Codex | 1.8 | 2.7 |
| **All** | **2.7** | **4.0** |

11 of 12 pairs improved. The one that fell was Codex on the reference request (2.0 to 1.5): it had read the skill, but its answer named no files, nothing it left behind and nothing that stays.

## The fix, and a second run

The skill told agents to write the contract, not that advice must carry it. It now says so. Codex then answered the two requests it did worst on, three times each way, judged the same way:

| Request | Without | With the revised skill |
|---|---|---|
| Structure of a reference only | 2.5, 3, 2.5 | 4, 3.5, 4 |
| Softer edges | 1, 1, 2.5 | 4, 4, 4.5 |

Every answer with the skill beat every one without. Still missing in both: what is deliberately not taken from the reference is implied, not listed.

## Limits

- The criteria were written by the skill's author and match its aims: files named, what stays, sized to the request. The scores show agents do what the skill asks, not that the user likes the result more.
- The skill was named in the prompt. Whether agents open it unprompted is [untested].
- Advice only. No page was built and no screenshot judged.
- Claude took longer with it on 2 of 3 requests (208 s against 141, 301 s against 117), and Codex about 50 s against 34 in the second run.
- One answer per cell in the first run, one site, one judge.
