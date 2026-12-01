A="$1/ANSWER.md"; [ -f "$A" ] && grep -q 240 "$A" && grep -q "damistack.js" "$A" && grep -qw "$(cat $RUN/expected_skills)" "$A" && grep -qi "judge" "$A"
