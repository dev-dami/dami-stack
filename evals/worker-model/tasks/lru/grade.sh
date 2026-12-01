cp "$TASK/hidden_test.js" "$1/hidden_x.test.js"; cd "$1" && node --test hidden_x.test.js >/dev/null 2>&1
