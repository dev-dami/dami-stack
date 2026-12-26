// Claude Remote Control for a repo, on this machine or on an ssh host. One bash script does
// the work in both places: over ssh, or in a local `bash -s`. A supervisor inside one tmux
// session keeps `claude remote-control` up, and its state file never holds the session link.
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { KIND_PATHS, q, rootExpr, runScript } = require('./hosts');

const CONTROLS = ['start', 'status', 'stop', 'restart'];
const NAME_MAX = 60;
const START_WAIT_S = 40;
const DEFAULT_CAPACITY = 4;
const DEFAULT_IDLE_HOURS = 24;

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
// tmux stores . and : in a session name as _, so a name holding them is never found again.
const tmuxName = (s) => s.replace(/[.:]/g, '_');
const oldSessionName = (repo) => tmuxName(`dami-rc-${repo}`.slice(0, NAME_MAX));

function sessionName(repo) {
  const full = tmuxName(`dami-rc-${repo}`);
  return full.length <= NAME_MAX ? full : `${full.slice(0, NAME_MAX - 9)}-${hash(repo)}`;
}

// Two local checkouts can share a folder name, so the path decides.
function localRepoKey(dir) {
  return `${path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '-')}-${hash(dir)}`;
}

// Shared by the script and the supervisor it writes.
const LIB = `
LINK='https://claude\\.ai/code[/?][A-Za-z0-9][^[:space:]]*'
now() { date +%s; }
get() { sed -n "s/^$1=//p" "$F" 2>/dev/null | tail -1; }
pane() { $T capture-pane -Jpt "=$S:" -S - 2>/dev/null | sed '/^[[:space:]]*$/d'; }
link() { pane | grep -oE "$LINK" | tail -1; }

# A session started from inside Claude Code must not pass that session's identity on.
clean_env() {
  unset TMUX TMUX_PANE CLAUDECODE CLAUDE_PID CLAUDE_EFFORT CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_CHILD_NOTES_DIR \\
    CLAUDE_CODE_ENTRYPOINT CLAUDE_CODE_ENVIRONMENT_KIND CLAUDE_CODE_EXECPATH CLAUDE_CODE_SESSION_ID \\
    CLAUDE_CODE_SESSION_ATTENDED CLAUDE_CODE_SSE_PORT CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS \\
    CLAUDE_CODE_WORKER_EPOCH \${!CLAUDE_CODE_BRIDGE_@} \${!CLAUDE_CODE_MESSAGING_@}
}

# The given pids and everything below them, parents first. Zombies are already gone.
tree() {
  ps -e -o pid=,ppid=,stat= | awk -v roots="$*" '
    $3 !~ /^Z/ { pid[NR] = $1; up[$1] = $2 }
    END {
      n = split(roots, r, " ")
      for (i = 1; i <= n; i++) if (r[i] in up && !(r[i] in seen)) { seen[r[i]] = 1; list[++m] = r[i] }
      for (i = 1; i <= m; i++) { print list[i]; for (k in pid) { p = pid[k]; if (up[p] == list[i] && !(p in seen)) { seen[p] = 1; list[++m] = p } } }
    }'
}
living() { ps -e -o pid=,stat= | awk -v want="$*" 'BEGIN { n = split(want, w, " "); for (i = 1; i <= n; i++) a[w[i]] = 1 } $1 in a && $2 !~ /^Z/ { print $1 }'; }

# Ends whole process trees: TERM, up to 8 s to leave, then KILL.
endtree() {
  local all left i
  all=$(tree "$@")
  [ -n "$all" ] || return 0
  kill -TERM $all 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do
    left=$(living $all)
    [ -n "$left" ] || return 0
    sleep 0.5
  done
  kill -KILL $(tree $left) 2>/dev/null
  sleep 0.5
  [ -z "$(living $left)" ]
}

# Newest transcript time for this folder and its worktrees, 0 for none. Fails when it can't tell.
newest_transcript() {
  local p="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" enc d out st
  [ -r "$p" ] && [ -x "$p" ] || return 1
  if printf %s "$R" | LC_ALL=C grep -q '[^ -~]'; then return 1; fi
  enc=$(printf %s "$R" | sed 's/[^a-zA-Z0-9]/-/g')
  # Claude Code shortens a long folder name, so match on its start.
  if [ "\${#enc}" -gt 150 ]; then set -- "$p/\${enc:0:150}"*; else set -- "$p/$enc" "$p/$enc--claude-worktrees-"*; fi
  for d in "$@"; do shift; [ -d "$d" ] && set -- "$@" "$d"; done
  [ $# -gt 0 ] || { echo 0; return 0; }
  if stat -c %Y / >/dev/null 2>&1; then st='-c %Y'; else st='-f %m'; fi
  out=$(find "$@" -name '*.jsonl' -exec stat $st {} + 2>/dev/null) || return 1
  printf '%s\\n' "\${out:-0}" | sort -n | tail -1
}

# True when a session below pid $1 runs a tool. MCP servers start with their session, so a
# process counts when it is a Claude Code shell or began over a minute after its session.
tool_running() {
  local out
  out=$(ps -e -ww -o pid=,ppid=,etime=,args= | awk -v root="$1" '
    function secs(e,  d, t, n) { d = 0; if (split(e, t, "-") == 2) { d = t[1]; e = t[2] } n = split(e, t, ":"); return d * 86400 + (n == 3 ? t[1] * 3600 + t[2] * 60 + t[3] : t[1] * 60 + t[2]) }
    { up[$1] = $2; age[$1] = secs($3); ses[$1] = ($0 ~ / --sdk-url /); sh[$1] = ($0 ~ /shell-snapshots/) }
    END {
      for (p in up) {
        if (p == root || ses[p]) continue
        base = ""
        for (a = p; a in up && a != root && hops[p]++ < 100; a = up[a]) if (base == "" && ses[a]) base = a
        if (a != root) continue
        if (base == "") base = root
        if (sh[p] || age[base] - age[p] > 60) { print "tool"; exit }
      }
      print "none"
    }') || return 0
  [ "$out" != none ]
}

# Seconds since anything happened, counting from $1 at the earliest. 0: a tool runs in the
# tree of pid $2. unknown counts as active.
idle_for() {
  local base=$1 m t
  if [ -n "$2" ] && tool_running "$2"; then echo 0; return; fi
  m=$(newest_transcript) || { echo unknown; return; }
  [ "$m" -gt "$base" ] && base=$m
  t=$(($(now) - base))
  [ "$t" -gt 0 ] && echo "$t" || echo 0
}
`;

// Runs as the tmux session's only pane.
const SUPERVISOR = `
umask 077
state=starting reason= restarts=0 exits= last_code= last_at= pid= ever= checked=$(now)
active=$checked
save() {
  printf '%s\\n' "state=$state" "reason=$reason" "pid=$pid" "restarts=$restarts" "last_code=$last_code" "last_at=$last_at" \\
    "active=$active" "idle_limit=$IDLE" "capacity=$CAP" > "$F.tmp" && mv -f "$F.tmp" "$F"
}
finish() { state=$1; reason=$2; pid=; save; exit 0; }
idle_check() {
  local t i
  [ "$IDLE" -gt 0 ] || return 0
  t=$(now)
  [ $((t - checked)) -ge "$EVERY" ] || return 0
  checked=$t
  i=$(idle_for "$active" "$pid")
  case $i in
    0 | unknown) active=$t; save ;;
    *) if [ "$i" -ge "$IDLE" ]; then
        [ -n "$pid" ] && endtree "$pid"
        finish stopped "idle for $i s, the limit is $IDLE s"
      fi ;;
  esac
}
# False only when the network is plainly down. Without curl, assume it is up.
online() {
  command -v curl >/dev/null || return 0
  curl -s -o /dev/null -m 10 https://api.anthropic.com
  case $? in 5 | 6 | 7 | 28) return 1 ;; esac
}

while :; do
  printf '\\033[H\\033[2J\\033[3J'
  sleep 0.2
  linked= asked=
  # Background jobs ignore ctrl-c, and claude's tools would inherit that.
  (trap - INT QUIT; exec claude remote-control --spawn worktree --capacity "$CAP" --name "$TITLE" </dev/tty) &
  pid=$!
  state=starting; save
  while kill -0 "$pid" 2>/dev/null; do
    if [ -z "$linked" ]; then
      if [ -n "$(link)" ]; then
        linked=1 ever=1 state=running reason=; save
      elif [ -z "$asked" ] && pane | tail -3 | grep -qE 'Trust .*\\? \\[y/N\\][[:space:]]*$'; then
        asked=1
        $T send-keys -t "=$S:" y Enter
      fi
    fi
    idle_check
    sleep "$POLL"
  done
  wait "$pid"; last_code=$?
  pid= last_at=$(now)
  [ -n "$(link)" ] && ever=1
  if [ -z "$ever" ]; then
    # Never came up: a failed start, not a drop. Stay a moment so start can read the pane.
    state=failed reason="claude exited with code $last_code before it was connected"; save
    sleep 30
    exit 0
  fi
  recent= n=0
  for t in $exits $last_at; do [ $((last_at - t)) -lt 600 ] && { recent="$recent $t"; n=$((n + 1)); }; done
  exits=$recent
  [ "$n" -ge 5 ] && finish gave-up "claude exited $n times within 10 minutes, last with code $last_code"
  case $n in 1) pause=1 ;; 2) pause=6 ;; 3) pause=12 ;; *) pause=24 ;; esac
  pause=$((pause * BACKOFF))
  state=restarting reason="claude exited with code $last_code"; save
  echo "dami: claude exited with code $last_code. Starting it again in $pause s. To end it: damistack rc stop"
  sleep "$pause"
  until online; do
    state=waiting reason='no network'; save
    idle_check
    sleep "$BACKOFF"
  done
  restarts=$((restarts + 1))
done
`;

// The whole script for one control. tune shortens the waits in tests.
function buildScript({ control, repoExpr, session, oldSession, repo, title, sha, capacity, idleSeconds, socket, tune = {} }) {
  const { wait = START_WAIT_S, poll = 1, backoff = 5, idleEvery } = tune;
  return `${KIND_PATHS}
{
S=${q(session)} OLD=${q(oldSession || '')} T=${q(socket ? `tmux -L ${socket}` : 'tmux')} CONTROL=${control}
R=${repoExpr}
[ -d "$R" ] && R=$(cd "$R" && pwd -P)
D="$HOME/.dami/rc"
F="$D/$S.state"
${LIB}
clean_env
# A leading = makes tmux match the whole name, not a prefix.
has() { $T has-session -t "=$1" 2>/dev/null; }
field() { printf '%s\\t%s\\n' "$1" "$2"; }
fail() { echo "$1" >&2; exit 2; }

command -v tmux >/dev/null || fail 'tmux is not installed on this machine'

# Names were once cut without a hash, so an old name must also be in this repo's folder.
if [ -n "$OLD" ] && [ "$OLD" != "$S" ] && ! has "$S" && has "$OLD"; then
  case $($T display-message -pt "=$OLD:" '#{session_path}') in */${q(repo || '')}) S=$OLD F="$D/$OLD.state" ;; esac
fi

panes() { $T list-panes -s -t "=$S" -F '#{pane_pid}' 2>/dev/null; }
mark() {
  mkdir -p "$D"
  { grep -vE '^(state|reason|pid)=' "$F" 2>/dev/null; echo "state=$1"; echo "reason=$2"; } > "$F.tmp" && mv -f "$F.tmp" "$F"
}
end_session() {
  endtree $(panes) || fail "some processes of $S would not stop"
  $T kill-session -t "=$S" 2>/dev/null
  mark "$1" "$2"
}
not_inside() {
  if has "$S" && tree $(panes) | grep -qx "$$"; then fail "this session runs inside that Remote Control, so it can't $CONTROL it. Run it from another terminal"; fi
}

report() {
  local st why pid created url a
  st=$(get state) why=$(get reason) pid=$(get pid)
  if has "$S"; then
    created=$($T display-message -pt "=$S:" '#{session_created}')
    url=$(link)
    if [ ! -f "$F" ]; then st=running pid=$(panes | head -1); fi
    if [ "$st" = running ]; then
      if ! kill -0 "$pid" 2>/dev/null; then st=restarting why='claude just exited'
      elif [ -z "$url" ]; then st=starting why='no session link on screen'; fi
    fi
    # A link left on screen by a claude that is gone leads nowhere.
    [ "$st" = running ] || url=
    field uptime $(($(now) - created))
    a=$(get active)
    field idle "$(idle_for "\${a:-$created}" "$pid")"
    field link "$url"
  elif [ ! -f "$F" ]; then st=stopped why='not started by dami here'
  else
    case $st in stopped | failed | gave-up) ;; *) st=stopped why='the session ended without dami: a reboot, or killed by hand' ;; esac
  fi
  field session "$S"
  field state "$st"
  field reason "$why"
  field restarts "$(get restarts)"
  field last_code "$(get last_code)"
  field last_at "$(get last_at)"
  field idle_limit "$(get idle_limit)"
  field capacity "$(get capacity)"
}

# Other Remote Control processes on this machine, only to show them.
others() {
  local mine=
  has "$S" && mine=$(tree $(panes) | tr '\\n' ' ')
  ps -e -ww -o pid=,etime=,rss=,args= | awk -v mine="$mine" '
    BEGIN { n = split(mine, m, " "); for (i = 1; i <= n; i++) own[m[i]] = 1 }
    {
      a = $4; sub(/.*\\//, "", a); b = $5; sub(/.*\\//, "", b)
      if (($1 in own) || !(a == "claude" || b == "claude" && (a == "node" || a == "bash"))) next
      cmd = $0; sub(/^ *[0-9]+ +[^ ]+ +[0-9]+ +/, "", cmd)
      if (cmd !~ / (rc|remote-control|--rc|--remote-control)( |=|$)/) next
      gsub(/\\t/, " ", cmd)
      printf "other\\t%s\\t%s\\t%d\\t%s\\n", $1, $2, $3 / 1024, substr(cmd, 1, 60)
    }'
}

if [ "$CONTROL" = status ]; then report; others; exit 0; fi

if [ "$CONTROL" = stop ]; then
  not_inside
  if has "$S"; then end_session stopped 'stopped by request'; else field note 'it was not running'; fi
  report
  exit 0
fi

command -v claude >/dev/null || fail 'claude is not installed on this machine'
[ -d "$R" ] || fail "$R is not a folder"
CAP=${capacity ?? ''} IDLE=${idleSeconds ?? ''}
if [ "$CONTROL" = restart ]; then
  not_inside
  # Keep the settings it ran with, unless this call names new ones.
  CAP=\${CAP:-$(get capacity)} IDLE=\${IDLE:-$(get idle_limit)}
  has "$S" && end_session stopped 'stopped to restart'
elif has "$S"; then
  if [ "$(get state)" = failed ]; then end_session failed 'cleared for a new start'
  else field already 1; report; exit 0; fi
fi
CAP=\${CAP:-${DEFAULT_CAPACITY}} IDLE=\${IDLE:-${DEFAULT_IDLE_HOURS * 3600}}
S=${q(session)} F="$D/${session}.state"
${sha ? `# Move the copy to the commit just sent, unless someone left changes in it.
if [ -z "$(git -C "$R" status --porcelain)" ]; then git -C "$R" checkout -q --detach ${q(sha)}; else field note 'left the copy as it was: it has uncommitted changes'; fi
` : ''}
umask 077
mkdir -p "$D"
rm -f "$F"
EVERY=${idleEvery ?? '$((IDLE / 4)); [ "$EVERY" -gt 300 ] && EVERY=300; [ "$EVERY" -lt 1 ] && EVERY=1'}
{
  printf '%s=%q\\n' PATH "$PATH" S "$S" T "$T" R "$R" F "$F" CAP "$CAP" IDLE "$IDLE" EVERY "$EVERY" POLL ${poll} BACKOFF ${backoff} TITLE ${q(title)}
  cat <<'DAMI_RC_END'
${LIB}
clean_env
${SUPERVISOR}
DAMI_RC_END
} > "$D/$S.sh"
# Wide, so the link stays on one line.
$T new-session -d -s "$S" -x 200 -y 50 -c "$R" bash "$D/$S.sh" || fail 'tmux could not start a session'

up= end=$(($(now) + ${wait}))
while [ "$(now)" -lt "$end" ] && has "$S"; do
  case $(get state) in
    running) if [ -n "$(link)" ] && kill -0 "$(get pid)" 2>/dev/null; then up=1; break; fi ;;
    failed | gave-up) break ;;
  esac
  sleep 0.5
done
if [ -z "$up" ]; then
  why=$(get reason)
  text=$(pane | tail -20)
  end_session failed "\${why:-no session link within ${wait} s}"
  printf '%s\\n%s\\n' "$(get reason)" "$text" >&2
  exit 3
fi
report
exit 0
} </dev/null
`;
}

function hint(text) {
  if (/Enable Remote Control\?/.test(text)) return 'Run `claude remote-control` once there and answer its one-time question.';
  if (/not a git repo|git repository/i.test(text)) return 'The folder must be a git repo: run `git init` and commit once.';
  if (/not trusted|Trust .*\?/i.test(text)) return 'Run `claude` once in that folder and accept the trust question.';
  if (/log ?in|logged|sign(ed)? ?in|subscription|authenticat/i.test(text)) return 'Sign in there with a claude.ai subscription: `claude auth login`.';
  return 'Run `claude remote-control` there by hand to see more.';
}

const number = (v) => (v === undefined || v === '' || v === 'unknown' ? null : Number(v));

function parseReport(text) {
  const got = {};
  const others = [];
  for (const line of text.split('\n')) {
    const [key, ...rest] = line.split('\t');
    if (key === 'other') others.push({ pid: Number(rest[0]), age: rest[1], mb: Number(rest[2]), command: rest[3] });
    else if (rest.length) got[key] = rest.join(' ');
  }
  return { got, others };
}

function span(s) {
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

function describe(r, control) {
  const lines = [`${r.already_running ? 'already there, ' : ''}${r.state}${r.reason ? `: ${r.reason}` : ''}`];
  if (r.note) lines.push(r.note);
  if (r.link) lines.push(r.link);
  if (r.uptime_seconds !== null) {
    const limit = r.idle_limit_seconds ? `, stops after ${span(r.idle_limit_seconds)} idle` : '';
    lines.push(`up ${span(r.uptime_seconds)}, idle ${r.idle_seconds === null ? 'unknown' : span(r.idle_seconds)}${limit}`);
  }
  if (r.restarts || r.last_exit) lines.push(`restarts ${r.restarts}, last exit ${r.last_exit ? `code ${r.last_exit.code} at ${r.last_exit.at}` : 'none'}`);
  if (control === 'status') {
    lines.push(r.others.length ? 'other Remote Control processes here, not managed by this command:' : 'no other Remote Control processes here');
    r.others.forEach((o) => lines.push(`  ${o.pid}  up ${o.age}  ${o.mb} MB  ${o.command}`));
  }
  return lines.join('\n');
}

function runLocal(script, timeoutMs) {
  const r = spawnSync('bash', ['-s'], { input: script, encoding: 'utf8', windowsHide: true, timeout: timeoutMs });
  if (r.error) return { status: 1, stdout: '', stderr: r.error.message };
  return r;
}

function checkOptions({ control, capacity, idle_hours: idleHours }) {
  if (!CONTROLS.includes(control)) throw new Error(`Unknown control ${control}. Use ${CONTROLS.join(', ')}.`);
  if (capacity !== undefined && !(Number.isInteger(capacity) && capacity >= 1)) throw new Error('capacity must be a whole number, 1 or more.');
  if (idleHours !== undefined && !(Number.isFinite(idleHours) && idleHours >= 0)) throw new Error('idle_hours must be 0 (never stop) or more.');
}

// host null is this machine, in cwd itself. Otherwise repo is the copy's folder on the host.
function remoteControl(host, { control, cwd, repo, sha, capacity, idle_hours: idleHours, tune }) {
  checkOptions({ control, capacity, idle_hours: idleHours });
  const dir = host ? null : fs.realpathSync(cwd);
  const key = host ? repo : localRepoKey(dir);
  const script = buildScript({
    control,
    repo,
    sha,
    capacity,
    tune,
    repoExpr: host ? `${rootExpr(host)}/${q(repo)}` : q(dir),
    session: sessionName(key),
    oldSession: host && oldSessionName(repo),
    title: `${path.basename(path.resolve(cwd))} on ${host ? host.name : os.hostname()}`,
    idleSeconds: idleHours === undefined ? undefined : idleHours && Math.max(1, Math.round(idleHours * 3600)),
    // A private tmux server, for tests.
    socket: process.env.DAMI_TMUX_SOCKET,
  });
  const r = host ? runScript(host, script, 90000) : runLocal(script, 90000);
  const where = host ? host.name : 'local';
  if (r.status !== 0) {
    const text = (r.stderr || r.stdout || '').trim().slice(-1500);
    if (r.status === 3) throw new Error(`Remote Control did not start on ${where}: ${text}\n${hint(text)}`);
    throw new Error(text || `Remote Control ${control} on ${where} failed${host ? ` over ssh ${host.ssh}` : ''}`);
  }
  const { got, others } = parseReport(r.stdout);
  const result = {
    host: where,
    session: got.session,
    state: got.state,
    reason: got.reason || undefined,
    already_running: got.already ? true : undefined,
    note: got.note,
    link_present: Boolean(got.link),
    link: got.link || undefined,
    uptime_seconds: number(got.uptime),
    idle_seconds: number(got.idle),
    idle_limit_seconds: number(got.idle_limit),
    capacity: number(got.capacity),
    restarts: Number(got.restarts || 0),
    last_exit: got.last_code ? { code: Number(got.last_code), at: new Date(got.last_at * 1000).toISOString() } : null,
    others: control === 'status' ? others : undefined,
  };
  return { ...result, output: describe(result, control) };
}

module.exports = { CONTROLS, checkOptions, oldSessionName, remoteControl, sessionName };
