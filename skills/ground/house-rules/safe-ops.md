# Safe ops

This is the only definition. The worker card, the routing map and the role agents point here. On Claude Code the hook `bin/safe-ops-guard.js` refuses the worst of these; `DAMI_SAFE_OPS=0` turns it off.

## Where you write

- Scratch goes only in your worktree, a `mktemp -d` under `$TMPDIR`, or the host's scratchpad. Never write to `/` or other host-global paths: `/etc`, `/usr`, `/var`, `/sys/fs/cgroup`, system services. Where `$TMPDIR` is unset, `$TMPDIR/x` is `/x`: set it first (`export TMPDIR=$(mktemp -d)`).
- On Claude Code (Linux, macOS) the session hook sets an unset `$TMPDIR` to a private folder, `<tmp>/dami-<uid>/<session id>`, for subagents too. Create, copy and redirect into `$TMPDIR/x` as usual, with plain names after it: a variable, `$(...)`, glob, `..` or a link that leads out is refused. The guard still refuses `$TMPDIR` in `rm`, `rmdir` and `mv` sources, and in a call that changes it or uses `ln`, `env`, `sudo`, `su`, `ssh`, `source`, `eval` or `exec`: write the full path there. On Linux, folders untouched for 7 days are deleted at a session start, so keep nothing there.
- Tests point config and data dirs at a temp dir, never at the real ones.
- Before you report, remove everything you created, by exact path. Never rm several absolute root paths in one call.
- Prefer archive over delete: `mv` to `~/.dami/trash/<date>/`. Deleting what you did not create is G7 in `gates.md`.

## Processes

- Record every PID you start at launch (`cmd & echo $! > "$TMPDIR/pids"`) and kill only those. Never `pkill -f` or `killall`: they match your own shell and kill it. `pgrep -f` may only list: never feed it, or a variable holding it, to a kill, a file other than `/dev/null` or an unknown command, and never loop on it unless the pattern is written `[x]yz`.
- Kill in its own call. Only `echo`, `printf`, `sleep`, `wait`, `true`, `:` or another kill may follow it. `kill -0 <pid>` (is it alive?) and `kill -l` are probes and go anywhere, with no other option; `$(cat <file>)` may give the PID.
- Tests that spawn processes or create cgroups clean them up in teardown. Run them under `timeout`, in their own process group (`kill -- -$PGID`) or cgroup, and confirm they are gone before you report.

## Checks and denials

- Never get around a root or safety check with `IS_SANDBOX=1`, `--dangerously-skip-permissions` or the like. Use a container (`podman run --rm -v "$PWD":/w -w /w`) or a non-root user.
- After a classifier or safety-check denial, don't reword the command, split it, set an env var or take another route. Report it once under `Needs OK` (worker) or `Needs you` (lead) with the exact command and the settings.json allow rule that would clear it, then carry on with the rest of the work. Never stop the whole task for it.
- A worktree guard's "too complex to verify" refusal is about shape, not safety. Resend the same intent as plain single commands, one per call, with no wrapper (`sh -c`, `eval`, a script file) to sneak a chain through.
- A schema error (a deferred tool not loaded) or a hook timeout is not a denial. Load the tool (ToolSearch `select:<name>`) or retry once, then take the other path (`run_in_background` for Monitor) or note the gap under `Open`. Never ask the user about it.
- `damistack permissions` prints the stack's recommended allowlist. As root Claude Code refuses bypass mode, so auto mode plus that list is the unattended setup.

## Secrets

- Grep for key names. Never cat a whole config or env file.
- Never print a generated password: write it to a 0600 file and give the path.
- When the user scopes an area out ("leave env alone"), drop findings there.
