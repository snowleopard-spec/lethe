#!/usr/bin/env bash
# Build Lethe and publish it to /Users/Shared/lethe for the main account's serve.py (SPEC §9).
# Aborts on any test failure, build failure, or a missing CSP meta tag.
set -euo pipefail

cd "$(dirname "$0")/.."
DEST="${LETHE_DEST:-/Users/Shared/lethe}"
CSP="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"

echo "==> Tests"
npm test

echo "==> Build"
npm run build

echo "==> CSP meta tag"
if ! grep -qF "<meta http-equiv=\"Content-Security-Policy\" content=\"$CSP\">" dist/index.html; then
  echo "ABORT: dist/index.html does not contain the exact CSP meta tag." >&2
  exit 1
fi
if grep -rqE 'serviceWorker[[:space:]]*\.[[:space:]]*register' dist; then
  echo "ABORT: the build registers a service worker." >&2
  exit 1
fi

echo "==> Publish to $DEST"
mkdir -p "$DEST"
rsync -a --delete dist/ "$DEST/"
find "$DEST" -type d -exec chmod 755 {} +
find "$DEST" -type f -exec chmod 644 {} +
echo "Published $(find "$DEST" -type f | wc -l | tr -d ' ') files. Reload the Lethe app (port 8765) to pick up the new version."
