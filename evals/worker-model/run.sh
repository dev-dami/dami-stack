#!/usr/bin/env bash
# Worker-model benchmark: each task x config x rep in a fresh git repo, graded by hidden tests.
# CONFIGS may include vibe (Mistral Vibe, VIBE_MODEL or DeepSeek V4.1 Flash).
# Usage: [TASKS=dir] [RULES=file] run.sh <out_dir> [reps] [parallel]
set -u
B="$(cd "$(dirname "$0")" && pwd)"
TD="${TASKS:-$B/tasks}"; TD="$(cd "$TD" && pwd)"
OUT="${1:?out dir}"; mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"; REPS="${2:-2}"; PAR="${3:-6}"
RULES="${RULES:-$HOME/.claude/CLAUDE.md}"  # the personal rules file under test
mkdir -p "$OUT/runs"
CONFIGS="${CONFIGS:-opus sonnet opus+rules sonnet+rules}"

one() {
  task="$1" cfg="$2" rep="$3"
  id="$task.$cfg.$rep"; d="$OUT/runs/$id"; rm -rf "$d"; mkdir -p "$d"
  if [ "$task" = explore ]; then mkdir -p "$d/repo"; git -C "$(git -C "$B" rev-parse --show-toplevel)" archive HEAD | tar -x -C "$d/repo"; rm -rf "$d/repo/evals"
    find "$d/repo/skills" -name SKILL.md | wc -l > "$d/expected_skills"; else cp -r "$TD/$task/repo" "$d/repo"; fi
  (cd "$d/repo" && git init -q && git add -A && git -c user.email=b@b -c user.name=bench commit -qm init)
  model="${cfg%%+*}"; extra=()
  # As root Claude Code refuses bypassPermissions, so root runs use auto mode, as hub runs do.
  PERM=bypassPermissions; [ "$(id -u)" = 0 ] && PERM=auto
  [[ "$cfg" == *+rules ]] && extra=(--append-system-prompt-file "$RULES")
  start=$(date +%s)
  if [ "$model" = vibe ] && [[ "$cfg" == *+rules ]]; then echo "vibe+rules is not supported: Vibe can't append a rules file" >&2; return 1; fi
  if [ "$model" = vibe ]; then  # Mistral Vibe on DeepSeek V4.1 Flash, the hub's vibe kind
    (cd "$d/repo" && VIBE_INCLUDE_COMMIT_SIGNATURE=false timeout 900 vibe -p --output text --trust --auto-approve --model "${VIBE_MODEL:-deepseek-v4-1-flash-1017}" \
       --max-price 4 --output-dir "$d/vibe" < "$TD/$task/prompt.txt" > "$d/reply.txt" 2> "$d/stderr.txt")
    python3 - "$d/vibe/export.json" > "$d/result.json" <<'PY'
import json,sys
try: e=json.load(open(sys.argv[1]))
except Exception as x: e={}; print(f"no vibe export at {sys.argv[1]}: {x}", file=sys.stderr)
u=e.get("usage",{}) or {}
print(json.dumps({"total_cost_usd":e.get("cost_usd"),"is_error":e.get("outcome")!="finished",
 "usage":{"output_tokens":u.get("output_tokens"),"cache_read_input_tokens":u.get("cached_input_tokens"),"input_tokens":u.get("input_tokens")}}))
PY
  else
  (cd "$d/repo" && timeout 900 claude -p "$(cat "$TD/$task/prompt.txt")" --model "$model" --effort medium \
     --output-format json --permission-mode "$PERM" --no-session-persistence \
     --max-budget-usd 4 "${extra[@]}" > "$d/result.json" 2> "$d/stderr.txt")
  fi
  secs=$(( $(date +%s) - start ))
  if RUN="$d" TASK="$TD/$task" bash "$TD/$task/grade.sh" "$d/repo" > "$d/grade.txt" 2>&1; then pass=1; else pass=0; fi
  python3 - "$d/result.json" "$id" "$task" "$cfg" "$rep" "$pass" "$secs" >> "$OUT/results.jsonl" <<'PY'
import json,sys
p,id,task,cfg,rep,ok,secs=sys.argv[1:]
try: r=json.load(open(p))
except Exception: r={}
u=r.get("usage",{}) or {}
print(json.dumps({"id":id,"task":task,"config":cfg,"rep":int(rep),"pass":int(ok),"secs":int(secs),
 "cost":r.get("total_cost_usd"),"turns":r.get("num_turns"),"is_error":r.get("is_error"),
 "out_tokens":u.get("output_tokens"),"cache_read":u.get("cache_read_input_tokens"),
 "cache_write":u.get("cache_creation_input_tokens"),"input":u.get("input_tokens")}))
PY
  echo "$id pass=$pass ${secs}s"
}
export -f one; export B OUT RULES TD
for rep in $(seq 1 "$REPS"); do for t in $(ls "$TD"); do for c in $CONFIGS; do echo "$t $c $rep"; done; done; done \
  | xargs -P "$PAR" -L 1 bash -c 'one "$0" "$1" "$2"'
echo ALL_DONE
