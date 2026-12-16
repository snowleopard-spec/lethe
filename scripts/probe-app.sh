#!/usr/bin/env bash
# SPEC_B B6.3: prove the in-app network blocks in the real, sandboxed, signed app.
# Builds a debug Lethe.app whose page tries to reach the internet in every way it can
# (page, worker and nested-worker fetch, <img>, WebSocket, window.open, target=_blank,
# top-level navigation) and reports by navigating to /__probe?…, which the debug build
# prints. Every attempt must fail. Then a control run with the CSP header switched off
# (debug builds only) must show the worker fetches getting through, proving the probe
# can see a leak. Leaves a normal (non-probe) dist/ behind.
set -euo pipefail
cd "$(dirname "$0")/.."
. "$HOME/.cargo/env" 2>/dev/null || true

APP=src-tauri/target/debug/bundle/macos/Lethe.app
LOG_DIR="${TMPDIR:-/tmp}/lethe-probe"; mkdir -p "$LOG_DIR"
trap 'npm run build >/dev/null 2>&1 || echo "WARNING: could not rebuild the normal dist/" >&2' EXIT

echo "==> Debug build with the probe"
npx tauri build --debug --config '{"build":{"beforeBuildCommand":"npm run build:probe"}}' -- --locked >"$LOG_DIR/build.log" 2>&1 \
  || { tail -30 "$LOG_DIR/build.log"; echo "ABORT: debug build failed" >&2; exit 1; }
grep -rq LETHE_NETWORK_PROBE dist || { echo "ABORT: probe code missing from the probe dist/" >&2; exit 1; }

echo "==> Permissions of the debug build (must be the release four)"
bash scripts/check-entitlements.sh "$APP"

run() { # run <name> [env...]: prints the probe query string
  local out="$LOG_DIR/$1.log"; shift
  env "$@" "$APP/Contents/MacOS/Lethe" >"$out" 2>&1 & local pid=$!
  for _ in $(seq 1 150); do grep -q '^LETHE_PROBE ' "$out" && break; kill -0 $pid 2>/dev/null || break; sleep 1; done
  kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true
  grep -m1 '^LETHE_PROBE ' "$out" | cut -d' ' -f2- || { echo "ABORT: no probe report (see $out)" >&2; exit 1; }
}

echo "==> Probe run (all must be blocked)"
REPORT=$(run probe)
echo "==> Control run (CSP header off; worker fetches must get through)"
CONTROL=$(run control LETHE_PROBE_NO_CSP=1)

/usr/bin/python3 - "$REPORT" "$CONTROL" <<'PY'
import sys, urllib.parse as u
r = dict(u.parse_qsl(sys.argv[1])); c = dict(u.parse_qsl(sys.argv[2]))
blocked = lambda v: v.startswith('blocked') or v.startswith('inner-error')
checks = {k: blocked(r.get(k, '')) for k in ['fetch', 'workerFetch', 'nestedWorkerFetch', 'img', 'ws']}
checks['windowOpen'] = r.get('windowOpen') == 'null'
checks['navigation'] = r.get('navigation') == 'stayed'
for k, ok in checks.items(): print(f"  {'ok  ' if ok else 'FAIL'} {k:18} {r.get(k)}")
control_ok = c.get('workerFetch') == 'LOADED' and c.get('nestedWorkerFetch') == 'LOADED'
print(f"  {'ok  ' if control_ok else 'FAIL'} control: workerFetch={c.get('workerFetch')} nestedWorkerFetch={c.get('nestedWorkerFetch')}")
if not all(checks.values()): sys.exit("ABORT: the app reached the network")
if not control_ok: sys.exit("ABORT: control run saw no leak; the probe can't be trusted (offline?)")
print("Network probe passed.")
PY
