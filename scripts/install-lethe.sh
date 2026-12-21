#!/bin/bash
# Install or update Lethe on the main account (SETUP.md, SPEC_B B7).
#
#   bash /Users/Shared/Lethe-install.sh
#
# Copies /Users/Shared/Lethe.app to ~/Applications/Lethe.app.new, checks the copy
# (signature, one executable, no nested code, exactly the five permissions), asks before
# swapping it in, then opens it. Nothing is replaced unless every check passes.
# Never run it with sudo.
#
# For testing only: LETHE_SOURCE, LETHE_INSTALL_DIR, LETHE_NO_OPEN=1, LETHE_YES=1.
set -euo pipefail

SRC="${LETHE_SOURCE:-/Users/Shared/Lethe.app}"
DIR="${LETHE_INSTALL_DIR:-$HOME/Applications}"
NEW="$DIR/Lethe.app.new"
APP="$DIR/Lethe.app"
EXPECTED="com.apple.security.app-sandbox com.apple.security.files.downloads.read-write com.apple.security.files.user-selected.read-only com.apple.security.network.client com.apple.security.temporary-exception.files.absolute-path.read-write"
# The one folder outside Downloads the app may write: the shared log folder (Save log, 2026-12-21).
PATHS_KEY="com.apple.security.temporary-exception.files.absolute-path.read-write"
LOG_DIR="/Users/Shared/Lethe-logs/"

fail() { echo; echo "STOP: $*" >&2; echo "Nothing was installed. Your current Lethe (if any) is unchanged." >&2; rm -rf "$NEW"; exit 1; }
ok() { echo "  ok    $*"; }

[ "$(id -u)" != 0 ] || { echo "Don't run this with sudo." >&2; exit 1; }
[ -d "$SRC" ] || { echo "No published app at $SRC. Run publish-local on pygolab first." >&2; exit 1; }
if pgrep -xq -U "$(id -u)" Lethe; then echo "Lethe is running. Quit it (⌘Q) and run this again." >&2; exit 1; fi

echo "1. Copy $SRC"
mkdir -p "$DIR"
rm -rf "$NEW"
ditto "$SRC" "$NEW"
ok "copied to $NEW"

echo "2. Check the copy"
codesign --verify --deep --strict "$NEW" 2>/dev/null || fail "the signature doesn't verify (damaged or modified copy)."
ok "signature verifies"

EXES=$(cd "$NEW" && find . -type f -perm +111)
[ "$EXES" = "./Contents/MacOS/Lethe" ] || fail "unexpected executable files: $EXES"
ok "one executable: Contents/MacOS/Lethe"

NESTED=$(find "$NEW" -mindepth 1 \( -name "*.app" -o -name "*.xpc" -o -name "*.dylib" -o -name "*.framework" \))
[ -z "$NESTED" ] || fail "nested code in the bundle: $NESTED"
ok "no nested apps, helpers or libraries"

ENT=$(mktemp)
codesign -d --entitlements - --xml "$NEW" >"$ENT" 2>/dev/null || fail "can't read the app's permissions."
# PlistBuddy prints "    key = true" for each permission (4-space indent: top-level keys only),
# and "    key = Array {" with one indented line per item for the folder exception.
GOT=$(/usr/libexec/PlistBuddy -c Print "$ENT" | awk -F' = ' '/^    [^ ].* = /{gsub(/^ +/,"",$1); print $1}' | sort | tr '\n' ' ' | sed 's/ $//')
NOT_TRUE=$(/usr/libexec/PlistBuddy -c Print "$ENT" | awk -F' = ' -v k="$PATHS_KEY" '/^    [^ ].* = /{key=$1; gsub(/^ +/,"",key); if (key != k && $2 != "true") print}')
FOLDER0=$(/usr/libexec/PlistBuddy -c "Print :$PATHS_KEY:0" "$ENT" 2>/dev/null || true)
FOLDER1=$(/usr/libexec/PlistBuddy -c "Print :$PATHS_KEY:1" "$ENT" 2>/dev/null || true)
rm -f "$ENT"
[ -z "$NOT_TRUE" ] || fail "a permission has an unexpected value: $NOT_TRUE"
[ "$GOT" = "$EXPECTED" ] || fail "the permissions are not the expected five.
  expected: $EXPECTED
  got:      $GOT"
[ "$FOLDER0" = "$LOG_DIR" ] && [ -z "$FOLDER1" ] || fail "the folder permission is not exactly $LOG_DIR (got: $FOLDER0 $FOLDER1)"
ok "exactly the five permissions (sandbox, network client, read picked files, Downloads, write $LOG_DIR)"

if xattr -p com.apple.quarantine "$NEW" >/dev/null 2>&1; then
  echo "  note  the copy is marked as downloaded; macOS may ask once before opening it."
fi

VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$NEW/Contents/Info.plist")
CDHASH=$(codesign -dvvv "$NEW" 2>&1 | sed -n 's/^CDHash=//p')
echo
echo "   Lethe $VERSION"
echo "   CDHash $CDHASH"
echo "   (should match the CDHash publish-local printed on pygolab)"
echo

if [ "${LETHE_YES:-}" != 1 ]; then
  read -r -p "3. Install it? [y/N] " answer
  case "$answer" in y|Y|yes) ;; *) rm -rf "$NEW"; echo "Not installed."; exit 0 ;; esac
fi
rm -rf "$APP"
mv "$NEW" "$APP"
ok "installed $APP"

if [ "${LETHE_NO_OPEN:-}" != 1 ]; then
  open "$APP"
  echo "Opened. Click ? to check the version line matches the build published on pygolab."
fi
