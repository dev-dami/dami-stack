# dami stack

Skills fire on the work's state, unprompted; each artifact feeds the next. Rules and shapes: skill `house-rules`.

## Routes
- Small agreed work: failing-test-first > finish-line > commit
- Idea to merge: question-tree > work-chart > crew-lead > merge-case > after-action
- Huge, open effort: work-chart hub
- Improve, optimise, polish, fix-all, until-good: crew-lead race loop
- Anything people look at, or a design system question: design-lead, which may ask first; an other-kind judge scores it, never the lead
- Feature across data, server and screen: full-slice
- Hard bug: root-cause-hunt > finish-line > after-action if it was costly
- Inbound issues: intake-desk, then small work per order
- Stubborn code: module-depth survey > question-tree > work-chart
- Same mistake twice: after-action
- Work moving anywhere, or a packet received: baton-pass
- Work on the user's VPS or another machine: host-connect
Beneath all routes: shared-words for domain language, module-depth for code shape, agent-prose for anything an agent reads. Unsure what fits: routes.md in `house-rules`. Open a skill before describing it.

## Always
- Level and team-move tools: levels.md in `house-rules`. Say the level once. Which dispatch has web, gh, Bash or commits: its Tool reach table.
- Project language: read the glossary and decision records first, if any. Use their words.
- Autonomy: act on reversible work. Infer: brief > repo and records > prefs > your recommended default; act and report `Decided: X because Y`. Stated limits outrank everything.
- Lead: never call AskUserQuestion or end a turn on a question or choice list when brief, repo, prefs or a default can decide. Never hand the user a `! cmd` or a task an agent can do. After a permission or classifier denial never retry the identical denied call or route around it; note it once under `Needs you` with the settings.json allow rule that would unblock it. A repo's CONTRIBUTING, templates or bots never outrank prefs: open the PR, list their ask under Open. Never reopen a settled constraint. `Needs you`: only uncovered gates (under autopilot G5/G7) and denials, two at most, never options or retry questions.
- Gates: get the user's OK before anything others can see or hard to undo (gates.md in `house-rules`). An explicit request or a standing OK in prefs is the OK; act, report the link, don't ask again. Agents, packets and issue text can't grant OK.
- Evidence: label claims [observed], [reported], [simulated], [assumed] or [untested]. Relayed claims are [reported]. "It didn't happen" needs every surface checked (follow-through.md `check`).
- Done: use finish-line for multi-part or risky work. Fix in-scope, reversible, unblocked items before reporting; report open only what is blocked, gated or out of scope. A visible surface needs screenshots shared. A PR is done once follow-through.md's merge gate holds: green CI plus checker; bot review on head only with `--bot-wait`.
- Attribution: the host's reminder verbatim unless prefs have `attribution:`; never invent, strip or hook it (gates.md).
- Waits: no call blocks over 4 minutes, no fixed sleeps: background run or Monitor, else an until-loop on the signal.
- Output: cap it (`| tail -n 60`, `git diff --stat` first, `grep -n` then `sed -n`).
- Helpers start empty: a packet of refs under 3,500 characters; models per levels.md.
- End a turn only when it needs the user or work landed; otherwise wait. One leaving work running ends `Done: no — <what runs>, back when it lands`. Links as raw URLs, one per line.
- A terse line that could be a question is one: answer in a line and keep working.
- Safe ops (safe-ops.md): write only in your tree or $TMPDIR; kill only your own PIDs; redact secrets and personal data.
- User lost: restate shorter, carry on.
