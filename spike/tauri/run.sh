#!/bin/bash
# run.sh <name> [seconds]: run the built spike, print its [spike] lines
cd "$(dirname "$0")"
OUT=/private/tmp/claude-502/s/742991386484/scratchpad/run-$1.log
src-tauri/target/release/bundle/macos/LetheSpike.app/Contents/MacOS/lethe-spike > "$OUT" 2>&1 & P=$!
for i in $(seq 1 ${2:-280}); do kill -0 $P 2>/dev/null || break; sleep 1; done
kill $P 2>/dev/null && echo "KILLED after ${2:-280}s"
grep "\[spike\]" "$OUT" | cut -c1-700
grep -v "\[spike\]" "$OUT" | head -10
