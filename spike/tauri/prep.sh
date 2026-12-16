#!/bin/bash
# prep.sh <variant>: csp | nocsp | control  — builds web/ from ../../dist and writes config + entitlements
set -euo pipefail
cd "$(dirname "$0")"
V=$1
rm -rf web && cp -R ../../dist web
cp driver.js probe-worker.js web/
cp ../../tests/fixtures/01-plain.pdf web/fixture.pdf
python3 - "$V" <<'PY'
import sys, json, re
v = sys.argv[1]
html = open('web/index.html').read()
CSP = re.search(r'content="(default-src[^"]*)"', html).group(1)
if v not in ('csp', 'cspnet'):
    html = re.sub(r'\s*<meta http-equiv="Content-Security-Policy"[^>]*>', '', html)
html = html.replace('</head>', '  <script src="/driver.js"></script>\n</head>')
open('web/index.html', 'w').write(html)
ent = {'app-sandbox': True, 'files.user-selected.read-only': True, 'files.downloads.read-write': True}
if v in ('control', 'cspnet'): ent['network.client'] = True
plist = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n' + ''.join(f'  <key>com.apple.security.{k}</key><true/>\n' for k in ent) + '</dict></plist>\n'
open('src-tauri/Entitlements.plist', 'w').write(plist)
conf = {
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "LetheSpike", "version": "0.0.1", "identifier": "com.lethe.spike",
  "build": {"frontendDist": "../web"},
  "app": {"withGlobalTauri": False, "windows": [],
          "security": {"csp": (CSP + "; frame-ancestors 'none'") if v in ('csp', 'cspnet') else None, "freezePrototype": True, "capabilities": []}},
  "bundle": {"active": True, "targets": ["app"], "icon": ["icons/icon.icns", "icons/icon.png"],
             "macOS": {"signingIdentity": "-", "entitlements": "Entitlements.plist", "hardenedRuntime": True, "minimumSystemVersion": "27.0"}}
}
json.dump(conf, open('src-tauri/tauri.conf.json', 'w'), indent=2)
PY
echo "prepared $V"
