#!/usr/bin/env bash
# SPEC_B B3.1 / B5 step 3: the app's permissions must be exactly these four keys, all true.
set -euo pipefail
APP="$1"
EXPECTED="com.apple.security.app-sandbox com.apple.security.files.downloads.read-write com.apple.security.files.user-selected.read-only com.apple.security.network.client"
XML=$(codesign -d --entitlements - --xml "$APP" 2>/dev/null)
GOT=$(/usr/bin/python3 -c '
import plistlib, sys
d = plistlib.loads(sys.stdin.buffer.read())
bad = [k for k, v in d.items() if v is not True]
if bad: sys.exit("not true: " + " ".join(bad))
print(" ".join(sorted(d)))' <<<"$XML")
if [ "$GOT" != "$EXPECTED" ]; then
  echo "ABORT: permissions are not exactly SPEC_B B3.1." >&2
  echo "  expected: $EXPECTED" >&2
  echo "  got:      $GOT" >&2
  exit 1
fi
echo "Permissions OK: $GOT"
