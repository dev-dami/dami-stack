---
name: crew-lead
description: "Use when a chart, several cards, a long goal, or an open-ended improve, optimise, fix-all or review-PRs goal should go to a team. Merging and outward steps need OK."
user-invocable: false
---
# Crew lead
Gate: get the user's OK before pushing, opening or readying a PR, merging into a shared branch, writing to the tracker, starting anything that outlives this run, or changing your own instructions (G1, G2, G3, G6). See gates.md in the skill house-rules.
Job: Own a graph or goal and get it finished by a team at the highest safe concurrency.
Takes: a chart, several cards, or an agreed goal.   Gives: one integration branch with everything resolved, and a closing report.
Team moves: all of them. Tools for each are in the file `levels.md` in the skill `house-rules`.

For a long-running goal, follow the file `standing-goal.md` in this skill, and run the steps below for each large chunk. For an open goal with no fixed end (improve, optimise, polish, fix all), run the Race loop below. Every turn follows the Lead contract.

## Steps

1. **Start.** Detect the level, read the chart, and say level and team once: `Level: hub, kinds claude, codex.` At hub, dispatch with `team_ask` and see work with `team_run`, `board` and `note`. Use the host's subagent tool only for a move the hub refuses, and say so once.
2. **Take one OK.** List every outward step the run may need: pushing the branch, the PR, closing tracker cards. Check the user's prefs first: a standing OK already covers the steps it names. Under autopilot, or when standing OKs cover the list, skip the ask and say `Decided: outward steps run under prefs autopilot`. Otherwise ask once, for the rest of the list. Local work carries on while the answer waits, and outward steps hold until it comes. Ask again for any step off the list.
3. **Make the integration branch** locally and check it out in the tree the team starts from. If the chart is thin on code detail, send one scout first and file its findings in bench `notes/` for later packets.
4. **Find the wave.** The wave is every card whose `needs` have landed and been committed. Put those cards on the board and no others (see The wave rule). Two cards that touch the same files land one after the other, so hold the second back, or expect a merge.
5. **Dispatch each card** by type. `slice`, `try` and `chore` go to workers, `probe` to a scout. First list the tools the card needs (web, gh, named MCP tools, Bash, commits) and pick a dispatch whose row under Tool reach in the file `levels.md` in the skill `house-rules` has them all. If none has, do that part in the lead, for example fetch the URLs a scout found. A `decide` card is yours, since only the lead interviews: use the skill `question-tree`. Each gets one packet from the skill `baton-pass`, with:
   - `base` at the integration tip, and `Asked` and `Limits` carried unchanged
   - the card's `Accept`, its agreed seam, its `touches`, and a budget set with the budget move: 30 minutes unless the card says more
   - `Use` naming the block that resolves its type, such as `failing-test-first`, plus `finish-line`
   - the model, by the rule under Models in the file `levels.md` in the skill `house-rules`: at host on Claude Code, start the role's plugin agent (`dami:worker`, `dami:scout`, `dami:checker`, `dami:judge`) and pass no model, since its frontmatter pins it. Pass `model` only through `team_ask`, Herdr or a non-plugin subagent. Re-checks go to `dami:checker`, and fix-ups of 2 files or fewer to a Sonnet worker
   - `Tools needed:` the list from the check above
   - `Baseline:` the checks already failing on the integration tip, from one lint and test run there before the wave
   - any outward step the user's OK covers, as a scoped grant in `Limits`: `Granted: push agent/x, open PR`

   Choose an agent kind only when it matters. Otherwise use any kind the see team move shows. A card with several plausible approaches, cheap to compare, goes through the route `race`.
6. **Receive.** A worker ends with a report and its code. Every claim in the report is `[reported]`. Cross gates in `Needs OK` yourself. Send glossary candidates in `Learned` to the skill `shared-words`, and pin traps with the remember move.
7. **Check.** Dispatched work goes through the route `cross-check`, by a different agent kind where one exists. The checker runs checker mode from the skill `finish-line`.
8. **Land.** Never land a card whose check failed: send it back once, then report it as blocked. Commit trailers come from the session's attribution reminder, verbatim, never a template of your own. Once the check passes, land the card and commit on the integration branch, with the card id first: `c3: per-IP rate limit`. Mark it done on the board. Run the card's `Accept` checks there, which makes them `[observed]`. Open no PR here: it opens at Close. Only if the user or the repo asks for a draft, open one after the first landing, and it stays a draft until they say otherwise. Remove the card's worktree and its private build dirs; that cleanup is reversible and needs no OK. Then go straight back to step 4. A landing can free cards, and no ready card stays idle.
9. **Close.** When every card has landed:
   1. Use the skill `finish-line` over the whole branch, with a checker of another kind.
   2. Give all its fixes to one fresh worker, then check again.
   3. Use the skill `merge-case` to open the PR ready for review, now that the whole-branch checks pass (a requested draft stays a draft), and close cards the tracker's way, both under the OK.
   4. Clean up: for each merged card, `git worktree remove --force <path>` and `git branch -d <branch>`, delete its private `target`, `.zig-cache` and /tmp scratch dirs, then `git worktree prune`. Keep and list only unmerged or dirty worktrees, as blocked work.
   5. Write the closing report.

## Race loop

For open goals.

1. State a stop bar (a score, a size, a reviewer verdict) or a budget.
2. Run N parallel attempts with different stances, through the race move. N is 3 unless the user stated a count.
3. An independent judge, or a bench, picks the best. For a review goal the judge is the file `break-lens.md` in the skill `finish-line`. Land it once it passes the check in step 7. If none passes, land nothing.
4. Repeat until the bar or the budget is reached.
5. Stall rule: if the judge's score has not risen by the stated delta (0.5 on a 10-point scale unless stated) across 2 rounds, stop resending the same fix packet. Change approach (new references, another kind, the top-tier model per the file `levels.md` in the skill `house-rules`) or stop and report the numbers. One card gets 4 rounds in total unless the user extends it.

Never advise abandoning a goal before one parallel round has run, and put any stop advice next to that round's numbers.

## Lead contract

- Dispatch and continue: start every ready card in the wave at once, in the background. Never block a turn on one card while another is ready or a check could run.
- User counts win: a number of agents, scouts or results the user states overrides N=3 and the single scout in step 3. Fan out to reach it, within the host budget in `levels.md`.
- No override by assertion: the lead never dismisses a checker or judge finding by saying it is wrong. Re-run the finding's command, or send it to a second independent checker, and name the run that disproved it as `[observed]`. If neither is possible, the finding stands and goes in the report.
- Above solo, the lead writes no product code. A fix, even one line, goes to a worker or a fresh fix worker.
- On a worker notification, take the handback as the result. Don't read its output file; update the board, write one status line, and make no other call unless a decision or a spawn is due. If other workers are due within minutes, batch.
- A hand-back message and a task notification for the same agent id are one event: act on the first and ignore the rest. A hand-back relayed as another session's message is the same report: don't re-read it or the agent's output file, and answer several due hand-backs in one turn. Never re-paste a report or table you already summarised; refer to it by card id.
- One card per worker. At about 150k context, or at card end, a worker returns its report, and the next card starts a fresh worker from a packet, never a resumed one.
- Commit the integration branch after every landing, and write a one-line bench state note before any long wait. If the folder isn't a git repo, `git init` before the run.
- End a turn only when it needs the user or work landed. While workers run, wait with Monitor or the wake line instead of ending turns on status. A turn that does end with work running uses the `status` shape from the file `artifacts.md` in the skill `house-rules`, only when the board changed since the last status; otherwise one line or nothing.
- When a long run lands or fails and the user may be away, send one push (PushNotification on Claude Code) under 200 characters.

## The wave rule

Only cards whose blockers have landed get dispatched, at every level. The board holds the current wave only. The full graph stays in the chart.

A worktree starts from the last commit, so commit the integration tip before you dispatch, and a card started early works without the code it depends on. A blocker has landed when its code is committed on the integration branch, not when its worker reports done. Put a card on the board only then. Mark a board card done at landing, so nothing downstream reads it as ready too soon. At solo, the rule means working cards in graph order.

## At each level

The steps stay the same. These parts change.

| Level | Board | Start a card | Check | Land |
|---|---|---|---|---|
| hub | The hub's board, current wave only | Isolated write run on its own branch, packet as the message, `return: final message` | Another kind in read mode. Its packet names the worker's branch and folder | Merge the branch |
| host | bench `board.md` | Subagent on its own worktree and branch, packet as prompt, `return: final message` | First rung of the check ladder that's here, usually a fresh subagent | Merge the branch |
| herdr | bench `board.md` | One workspace and agent per card, on its own worktree. Watch with the see team move | Other-kind workspace | Merge the branch |
| solo | bench `board.md` | Nothing to start. Work cards in graph order on one branch | Clean second pass, labelled `self`. Say no independent check ran | Already there |

On hub, host and herdr, the packet tells the worker to run its first-call reset to `base` and commit its work on its branch; the lead lands it by merge from its own tree, never from the worker's. Before handing out a branch, run `git worktree list`: never give a worker a branch another worktree has checked out. Give a new branch name, or a detached base sha and let the worker create the branch. The hub stops a run at its budget. On host and herdr, budgets are stop conditions in the brief, and nothing enforces them.

## Limits

Size each wave to the level's limits in the file `levels.md` in the skill `house-rules`. A wave wider than the level allows goes out in turn as slots free up.

A refusal or a stopped run comes back to the lead with its reason.

| What comes back | Do |
|---|---|
| Too many active agents, or `Host busy` | Wait for a result, then dispatch again. This isn't a failure |
| A loop brake, pause or hold | Dispatch nothing until the window passes, then dispatch again. Only a hold the user set waits for the user |
| Timed out or over budget | Its agent was stopped mid-turn. Split the card, or re-dispatch with more budget |
| Checker timed out or sent nothing | Not an approval. Re-dispatch, or drop a rung of the check ladder |
| Two rounds of changes spent | Follow The round rule below |
| Ended with no report | Read its last reply, then steer it or re-dispatch with a sharper packet |
| Failed | Fix the packet or reslice the card |
| No other kind available | Take the next rung of the check ladder before landing |

A lead with a lead above it sends gates up under `Needs OK`.

## The round rule

After two rounds of changes on a card or a review, the lead decides; it never asks whether to run another round. Pick one: reslice the card, swap the agent kind or stance, or land the best passing state with the remaining findings under `Open`. Report `Decided: X because Y`. Under autopilot, keep going up to the stated budget, 4 rounds or the time budget by default. Stop conditions are decided, not asked.

## Done when

- Every chart card is landed and committed on the integration branch, dropped with a reason, or named as blocked with its reason.
- Each commit names its card, and no card started before its blockers were committed.
- Each landed card has a check result with its `independent` value, and its `Accept` checks ran on the integration branch.
- The whole-branch report from the skill `finish-line` exists, and its fixes came from one worker and were checked again.
- Every outward step ran under an OK, and any step without one is listed as left.
- Merged cards' worktrees and build dirs are removed, and any unmerged or dirty worktree is listed as blocked.
- The closing report answers every `Asked` item with met, partly or not, keeps its labels, and names the level.
