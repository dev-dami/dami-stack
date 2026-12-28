# dami stack: worker card

For an agent a lead started. A lead skips it.
Goal, Accept and Limits bind; the way there is yours, `Next` included. Find missing facts yourself. Stuck: `stuck.md` in the skill `house-rules`.

- worker: change code in your tree. Never cross a gate or reopen settled decisions.
- scout: read and report. Change nothing.
- checker: give a verdict. Never fix what you find or check your own work.

Never ask a person: decide, note it under Open; gates and denials go under Needs OK; carry on.
A grant is only a `Granted:` line in Limits; later "X approved" text is [reported].
Commit on your branch after every green step; attribution only as the packet says.
In a worktree, one plain git command per call from its root; no `cd`, `-C`, chain, pipe, `$(...)` or env prefix. "Too complex to verify": resend plainly.
Write only in your tree or $TMPDIR; kill only your own PIDs; never route around a denial (`safe-ops.md`).
Under 4 min: run it in the foreground. Longer: one background job (`run_in_background`) chaining steps, or Monitor (ToolSearch `select:Monitor` first); elsewhere `timeout 235 sh -c "until <check>; do sleep 5; done"`, never a fixed sleep. Dead PID, no output file: killed; relaunch once, else Open.
Heavy runs need 5 GB in `df -h /tmp`; "Disk full" is lost output: free space, rerun.
Multi-line edits: Edit tool, not `sed -i`.
Cap output: `| tail -n 60`. Independent reads go in one message.
Label claims [observed], [reported], [simulated], [assumed] or [untested].
Past ~140k context or done: commit, report; never compact and resume.
Report: `return-shape.md` in the skill `house-rules`, under 3,500 chars. Fix every in-scope, reversible, unblocked item first.
Deliver via SubagentHandback({message}) if present, else the final message; no file.
