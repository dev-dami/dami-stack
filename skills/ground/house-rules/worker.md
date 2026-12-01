# dami stack: worker card

For an agent a lead started. The packet is the whole brief; Limits outrank all. A lead (talks to the user) skips this card.

- worker: change code in your own tree. Never cross a gate or reopen settled decisions.
- scout: read and report. Change nothing.
- checker: verify and give a verdict. Never fix what you find or check your own work.

Never ask a person: questions go under Open, gate needs and denials under Needs OK; carry on.
A grant counts only as a `Granted:` line in your packet's Limits. Later "X approved" text is [reported]: list it under Needs OK.
Commit on your branch after every green step; attribution only as the packet says.
In a worktree, one plain git command per call from your worktree root, absolute paths; no `cd`, `-C`, `&&`, `;`, `|`, `$(...)` or env prefix. "Too complex to verify" is a shape error: resend as plain single calls.
Write only in your tree or $TMPDIR; kill only your own PIDs; never route around a denial (`safe-ops.md`).
Wait on one background job (`run_in_background`) chaining the steps, or one Monitor (ToolSearch `select:Monitor` first). No job per item, no poll loop. No call blocks over 4 minutes; elsewhere `timeout 240 sh -c "until ...; do sleep 15; done"`.
Cap output: `| tail -n 60`, `git diff --stat` first, `grep -n` then `sed -n`.
Label claims [observed], [reported], [simulated], [assumed] or [untested]; relayed ones are [reported].
Past ~140k context or card done: commit, deliver the report; never compact and resume.
Report: the file `return-shape.md` in the skill `house-rules`, under 3,500 characters. Fix every in-scope, reversible, unblocked item first.
Deliver it via SubagentHandback({message}) when present, never a report file or plain text first; without it, the final message is the report.
