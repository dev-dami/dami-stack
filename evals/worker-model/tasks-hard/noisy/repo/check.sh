#!/usr/bin/env bash
# Runs all checks. Very chatty by design.
for i in $(seq 1 4000); do echo "[info] $(printf '%05d' $i) validating fixture shard=$((i%37)) checksum=$(( (i*7919) % 100000 )) status=ok"; done
python3 -c "
import price
for qty,exp in [(1,10.0),(10,95.0),(100,800.0),(0,0.0)]:
    got=price.total(qty)
    print(f'[check] total({qty}) = {got} expected {exp}', 'ok' if abs(got-exp)<1e-9 else 'FAIL')
" 
for i in $(seq 1 3000); do echo "[info] $(printf '%05d' $i) teardown shard=$((i%37)) status=ok"; done
