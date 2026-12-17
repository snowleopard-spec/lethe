#!/bin/bash
# Main account: copy Lethe's diagnostic log to /Users/Shared/Lethe-logs/ so the pygolab
# account can read it (npm run logs). The log holds timings, counts, page numbers, box
# sizes and check results, never document text or file names (src/log.ts).
#
#   bash /Users/Shared/Lethe-send-logs.sh           copy the log
#   bash /Users/Shared/Lethe-send-logs.sh --clear   copy it, then start a fresh log
set -euo pipefail

SRC="$HOME/Library/Containers/com.lethe.app/Data/Library/Logs/Lethe"
DEST="${LETHE_LOGS_DEST:-/Users/Shared/Lethe-logs}"   # override for testing only
STAMP=$(date +%Y%m%d-%H%M%S)

[ "$(id -u)" != 0 ] || { echo "Don't run this with sudo." >&2; exit 1; }
if ! ls "$SRC"/lethe*.log >/dev/null 2>&1; then
  echo "No Lethe log yet ($SRC). Open Lethe and use it first." >&2
  echo "(If macOS asked whether Terminal may access data from other apps, allow it and run this again.)" >&2
  exit 1
fi

mkdir -p "$DEST"
chmod 755 "$DEST"
for f in "$SRC"/lethe.1.log "$SRC"/lethe.log; do
  [ -f "$f" ] || continue
  out="$DEST/$STAMP-$(basename "$f")"
  cp "$f" "$out"
  chmod 644 "$out"
  echo "copied $(wc -l <"$out" | tr -d ' ') lines → $out"
done

if [ "${1:-}" = "--clear" ]; then
  if pgrep -xq -U "$(id -u)" Lethe; then
    echo "Lethe is running, so the log was not cleared. Quit it and run with --clear again." >&2
  else
    rm -f "$SRC"/lethe.log "$SRC"/lethe.1.log
    echo "cleared the log"
  fi
fi
