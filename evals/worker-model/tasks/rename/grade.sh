cp "$TASK/hidden_test.py" "$1/hidden_test_x.py"; cd "$1" && out=$(python3 -m pytest -q hidden_test_x.py 2>&1 | tail -1) && echo "$out" | grep -q passed && ! echo "$out" | grep -q failed
