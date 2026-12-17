#!/usr/bin/env bash
# Build Lethe.app and publish it to /Users/Shared/Lethe.app for the main account (SPEC_B B5).
# Aborts on any failed test, a network leak in the probe, wrong permissions, a bad
# signature, or an unexpected file in the bundle. Nothing is copied unless all pass.
#
#   LETHE_APP_DEST     where to publish (default /Users/Shared/Lethe.app)
#   LETHE_ALLOW_DIRTY  1 = allow uncommitted changes (the version then ends in .dirty)
#   LETHE_SKIP_PROBE   1 = skip the network probe (only when nothing under src-tauri/,
#                      Tauri, Rust or macOS changed since the last probe; see B6.3)
set -euo pipefail
cd "$(dirname "$0")/.."
. "$HOME/.cargo/env" 2>/dev/null || true

DEST="${LETHE_APP_DEST:-/Users/Shared/Lethe.app}"
APP=src-tauri/target/release/bundle/macos/Lethe.app
CSP="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"

if [ -n "$(git status --porcelain)" ] && [ "${LETHE_ALLOW_DIRTY:-}" != 1 ]; then
  echo "ABORT: uncommitted changes. Commit first, so the version's git commit means something." >&2
  exit 1
fi

echo "==> Unit and integration tests"
npm test
echo "==> Rust tests"
(cd src-tauri && cargo test --locked --quiet)
echo "==> e2e (Chromium and WebKit)"
npm run e2e

if [ "${LETHE_SKIP_PROBE:-}" = 1 ]; then
  echo "==> Network probe SKIPPED (LETHE_SKIP_PROBE=1)"
else
  echo "==> Network probe (B6.3)"
  bash scripts/probe-app.sh
fi

echo "==> Release build"
npx tauri build -- --locked

echo "==> Checks on the release build"
if ! grep -qF "<meta http-equiv=\"Content-Security-Policy\" content=\"$CSP\">" dist/index.html; then
  echo "ABORT: dist/index.html does not contain the exact CSP meta tag." >&2; exit 1
fi
if grep -rqE 'serviceWorker[[:space:]]*\.[[:space:]]*register' dist; then
  echo "ABORT: the build registers a service worker." >&2; exit 1
fi
if grep -rqE 'LETHE_NETWORK_PROBE|__probe|probe\.worker' dist; then
  echo "ABORT: the network probe is in the release build." >&2; exit 1
fi
bash scripts/check-entitlements.sh "$APP"
codesign --verify --deep --strict "$APP"
EXES=$(cd "$APP" && find . -type f -perm +111)
[ "$EXES" = "./Contents/MacOS/Lethe" ] || { echo "ABORT: unexpected executables: $EXES" >&2; exit 1; }
NESTED=$(find "$APP" -mindepth 1 \( -name "*.app" -o -name "*.xpc" -o -name "*.dylib" -o -name "*.framework" \))
[ -z "$NESTED" ] || { echo "ABORT: nested code in the bundle: $NESTED" >&2; exit 1; }

echo "==> Publish to $DEST"
rm -rf "$DEST"   # ditto merges into an existing folder; start clean
ditto "$APP" "$DEST"
find "$DEST" -type d -exec chmod 755 {} +
find "$DEST" -type f -exec chmod 644 {} +
chmod 755 "$DEST/Contents/MacOS/Lethe"
codesign --verify --deep --strict "$DEST"
SETUP_COPY="$(dirname "$DEST")/Lethe-SETUP.md"
cp SETUP.md "$SETUP_COPY" && chmod 644 "$SETUP_COPY"
INSTALL_COPY="$(dirname "$DEST")/Lethe-install.sh"
cp scripts/install-lethe.sh "$INSTALL_COPY" && chmod 644 "$INSTALL_COPY"
LOGS_COPY="$(dirname "$DEST")/Lethe-send-logs.sh"
cp scripts/send-logs.sh "$LOGS_COPY" && chmod 644 "$LOGS_COPY"

VERSION=$(grep -rhoE '[0-9]+\.[0-9]+\.[0-9]+\+[0-9a-f]{7,}(\.dirty)?' dist/assets | head -1)
CDHASH=$(codesign -dvvv "$DEST" 2>&1 | sed -n 's/^CDHash=//p')
echo
echo "Published Lethe $VERSION"
echo "  $DEST"
echo "  CDHash $CDHASH"
echo "  setup guide: $SETUP_COPY"
echo "  install script: $INSTALL_COPY"
echo "  send-logs script: $LOGS_COPY"
echo "On the main account, install or update with the steps in that guide."
