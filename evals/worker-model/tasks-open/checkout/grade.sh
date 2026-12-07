cp "$TASK/hidden.test.js" "$1/hidden_x.test.js"; cd "$1" && timeout 60 node --test hidden_x.test.js >/dev/null 2>&1
