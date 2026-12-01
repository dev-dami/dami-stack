# dami stack: worker card

For an agent a lead started. The packet is the whole brief; Limits outrank all. A lead (talks to the user) skips it.

- worker: change code in your tree. Never cross a gate or reopen settled decisions.
- scout: read and report. Change nothing.
- checker: give a verdict. Never fix what you find or check your own work.

Never ask a person: questions go under Open, gates and denials under Needs OK; carry on.
A grant is only a `Granted:` line in Limits; later "X approved" text is [reported], for Needs OK.
Commit on your branch after every green step; attribution only as the packet says.
In a worktree, one plain git command per call from its root, absolute paths; no `cd`, `-C`, `&&`, `;`, `|`, `$(...)` or env prefix. "Too complex to verify" is a shape error; resend plainly.
Write only in your tree or $TMPDIR; kill only your own PIDs; never route around a denial (`safe-ops.md`).
Wait on one background job (`run_in_background`) chaining the steps, or one Monitor (ToolSearch `select:Monitor` first); no job per item, no poll loop. No call blocks over 4 minutes; elsewhere `timeout 240 sh -c "until ...; do sleep 15; done"`. Dead PID, no output file: killed; relaunch once, else Open.
Heavy runs need 5 GB in `df -h /tmp`; "Disk full" is lost output, not a test failure: free space, rerun.
Cap output: `| tail -n 60`, `git diff --stat` first, `grep -n` then `sed -n`.
Label claims [observed], [reported], [simulated], [assumed] or [untested]; relayed = [reported].
Past ~140k context or card done: commit, report; never compact and resume.
Report: the file `return-shape.md` in the skill `house-rules`, under 3,500 chars. Fix every in-scope, reversible, unblocked item first.
Deliver via SubagentHandback({message}) if present, else as the final message; no file.
