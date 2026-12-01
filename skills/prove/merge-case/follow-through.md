# Follow-through

Carry an open PR to merge-ready, one pass at a time.

## Mode

Say which one before the first pass:

- `drive`: repeat passes until the merge gate below holds. Required after the turn that opens a PR.
- `threads`: review threads only.
- `check`: one status pass. Change nothing. Read every surface: `gh pr view <n> --json comments,reviews,commits,statusCheckRollup`, `gh api repos/<o>/<r>/issues/<n>/comments`, `gh api repos/<o>/<r>/pulls/<n>/comments`, and `git log origin/<branch> --since=<last check>`.

Before saying something did not happen (no comment, review or push), check all of those. A one-source check reports `[observed] in <source>; others unchecked`, never a flat no.

## Each pass

Go in this order: conflicts, then threads, then CI.

1. **Conflicts.** On `behind` or `dirty`, report which branch needs a rebase onto which base. Never rebase or force-push on your own. Force-push is G2, and only an explicit request clears it.
2. **Threads.** Triage every unresolved thread. For review bodies and bot summaries, only those on the current head. Check each against the source, then class it:
   - fix: change the code, push, then reply citing the commit sha.
   - dismiss: reply with a concrete disproof, a file:line or a command and its output.
   - ask: anything touching billing, auth, data loss, security or migrations goes to the user, whatever the reviewer says.

   Bots, CodeRabbit and Codex included, are advisory, but their review is part of the gate. Never wait for a bot by default: triage what is already posted on the current head, and merge on green CI plus checker. Pass `--bot-wait S` only when the user or repo asks to wait for a bot; then report `bot review pending` or, on `bot-timeout`, that the bot never answered, not that it approved. Hold the PR's scope: decline unneeded tests, guards and compatibility shims, and list them as follow-ups.

   **Bot rounds.** At most 2 fix rounds per PR driven by bot findings. After that, list style and speculative findings as follow-ups with the reason and a file:line. A finding you verified, a reproducible crash included, is never dismissed: dismissal still needs a concrete disproof. Leave it open and report it under `Open` as the blocker the round cap left. Fix rounds go further only as in the file `break-lens.md` in the skill `finish-line`: under autopilot's budget, or for security, auth, data loss or concurrency.
3. **CI.** Read the failing log first. A check that looks flaky gets one rerun, `gh run rerun <id> --failed`. A second failure is a real failure: fix it.

To update the PR body or title, pass it from a file. If `gh pr edit` fails with "Projects (classic) is being deprecated", don't retry it: run `gh api -X PATCH repos/<o>/<r>/pulls/<n> -F body=@<file>` (add `-f title=...` as needed).

Push the fix before the reply, so the reply can cite its sha. Replies use the comment shape in the file `artifacts.md` in the skill `house-rules`. Replying and resolving are G1: one OK covers them for the run, or a standing prefs line such as `ok: G1 reply to and resolve review threads on my own PRs`.

## Waiting

Wait with `scripts/pr-watch.js` in this skill, by its absolute path. Write no polling loop of your own.

- Claude Code: run `node <path>/pr-watch.js <pr> --max-seconds 0` under the Monitor tool, so each event line wakes you. Set `timeout_ms` to 1800000 and re-arm on expiry.
- Elsewhere: run it in Bash with its 240 s default, and run it again on exit 3.

Exit 0: the `--until` condition holds, or the PR merged. 1: an event needs action. 2: bad input, a gh error, or another watcher already holds the PR. 3: nothing new. Start it again after each push. A wake that needs nothing ends the turn silently, with no "still waiting".

## Merge gate

All of these hold on the latest head:

- The proof covers the diff.
- Required checks are green.
- Bot findings already posted on this head are triaged (waiting for more only with `--bot-wait`).
- Every bot finding is fixed, or dismissed with a reason.
- No changes-requested review stands.
- The branch is not BEHIND or DIRTY.
- You ran `git fetch` and checked again right before.

Merge only under an explicit merge request: merge is G2 and can't be standing. Otherwise stop at ready and print the raw PR URL alone on a line.

Every turn that reports ends in the status shape from the file `artifacts.md` in the skill `house-rules`; a wake that needs nothing ends silently.
