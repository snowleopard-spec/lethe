# Lethe — Spec B: standalone macOS app (Tauri)

For: the `pygolab` account. This amends `SPEC.md`. Where they conflict, this file wins
for §2 (workflow), §8 (CSP layer 2), §9 (serving and install) and the related tests
and acceptance criteria. Everything else in `SPEC.md` is unchanged: the redaction
pipeline, the verification gate, the UI and the fixtures.

Status: draft from the main account, 2026-12-15; revised after review on 2026-12-16
(see "Review changes" at the end). Items marked **VERIFY** are assumptions to confirm
in Phase B0 before building on them.

Prerequisite: land the structure-check fix (`/Users/Shared/lethe-fix-structure-walk.md`)
first, as its own commit. **Done:** commit `c84338e` (fixtures 28–30, `NOTES.md`).

---

## B1. Why

The current install needs a local server (`serve.py`), a launchd agent, a fixed port,
a browser "install as app" step and a repo clone with GitHub access on the main
account. The owner finds it too much to manage across two accounts.

Goal: one self-contained `Lethe.app`. You double-click it. It has no server, no port and
no background process. It is built in `pygolab`, and the main account checks it and
copies it in. The main account no longer needs the repo, GitHub access, Python or a
launch agent.

Tauri (v2) was chosen over Electron for security:

- **Engine patching:** Tauri uses the system WebKit, which Apple patches through macOS
  updates. Electron freezes a private Chromium into the app.
- **Attack surface:** there's no Node.js runtime in the app. The Rust core grants the page
  nothing unless configured to.
- **Defaults:** native capabilities are deny-by-default, and the CSP is set in config.
- **OS-level guarantee:** App Sandbox permissions with **no network** are simple to
  apply, and the main account can check them on every update. This replaces the
  guarantee `serve.py` gave as a main-account-controlled layer (see B3 for its limits).

Accepted cost: a Rust toolchain on `pygolab`, and a second browser engine (WebKit) to
test against.

## B2. The two-account model (unchanged in principle)

| Account | Role |
|---|---|
| `pygolab` | Writes, builds and tests. Builds `Lethe.app`. Never handles real documents. |
| Main account | Uses the app on real PDFs. Never runs Claude Code, never builds. |

What changes is what crosses between them: a signed `.app` bundle instead of a folder
of web files plus a server.

## B3. Security model

The protections, from strongest to weakest:

1. **macOS App Sandbox with no network permission.** The app cannot open network
   connections itself. The web view's traffic goes through WebKit's separate
   networking process, which refuses network access to web views in a sandboxed
   app that lacks `network.client` (**VERIFY**, B3.1). The main account checks the
   permissions independently on every update (B7), so this layer holds even if a
   build is tampered with, **for direct network access**.

   **What it does not stop:** a sandboxed app can still ask macOS to open a URL in
   another app (for example the default browser), and that app has network access.
   In an honest build, B4.3 (blocking navigation and new windows) and the CSP close
   this path. A tampered build could use it, and no permission check would show it.
   The `serve.py` setup had the same gap (CSP does not stop navigation), so this is
   not a regression, but the guarantee is "no direct network access", not "no data
   can leave".
2. **WebKit's process sandbox.** Page content runs in WebKit's separate, sandboxed
   WebContent process.
3. **CSP** (same policy as `SPEC.md` §8), now set by Tauri's config and still present
   as the meta tag in `index.html`.
4. **Tauri's capability system,** with no capabilities granted (B4.4).

### B3.1 Permissions (`src-tauri/Entitlements.plist`)

Exactly these, and nothing else:

```xml
<key>com.apple.security.app-sandbox</key>               <true/>
<key>com.apple.security.files.user-selected.read-only</key> <true/>
<key>com.apple.security.files.downloads.read-write</key> <true/>
```

- `user-selected.read-only`: opening a PDF with ⌘O or by dropping it on the window.
- `downloads.read-write`: saving `<name>_redacted.pdf` to Downloads, which keeps the
  current behaviour and the SETUP wording. If B0 shows a save dialog is better,
  replace this with `user-selected.read-write` and drop the read-only key.
- **Forbidden:** `com.apple.security.network.client`, `com.apple.security.network.server`,
  any `temporary-exception` key, and any `cs.disable-library-validation`.

**VERIFY (B0), both directions:**

- **The app still works without `network.client`.** WKWebView has been reported to show
  a blank page in sandboxed apps without this permission, even for local content.
  Confirm that the app loads its own assets from Tauri's `tauri://` scheme: the page,
  module workers, the `.wasm` files (MuPDF fetches its wasm with `fetch()`), the nested
  pdf.js worker, and pdf.js fetching CMaps and standard fonts from inside a worker
  (`useWorkerFetch: true`). Open `01-plain.pdf` and reach VERIFIED.
- **It cannot reach the network:** no remote URL loads or fetches. Confirm with the
  test in B6.3.

If the app works only with `network.client`, that is the B9 stop condition: report,
don't build on it.

**VERIFY (B0):** that the hardened runtime needs no `cs.allow-jit` key for the app
itself (WebKit's JIT runs in WebKit's own process with its own permissions).

**VERIFY (B0):** what happens on update. An ad-hoc signature identifies the app by its
exact contents, so every rebuild has a new identity, and macOS ties a sandboxed app's
data container to that identity. Build twice, install the second build over the first
(B7), open it, and record whether macOS prompts (for example "differs from the
original app") or starts a new container. Document the result and any one-time step
in `SETUP.md`.

## B4. Implementation

### B4.1 Project layout

```
src-tauri/
  Cargo.toml          tauri 2.x, no plugins unless B4.5 says so
  Cargo.lock          committed; build with --locked
  tauri.conf.json
  Entitlements.plist
  capabilities/       empty, or a single capability granting nothing (B4.4)
  src/main.rs         minimal: build and run the app, nothing else
  icons/              generated from the existing icon.svg
```

`npm run build` keeps producing `dist/`, and Tauri bundles `dist/` as the app's assets.
The web code should need little or no change. Any change goes behind a small adapter and
is noted in `NOTES.md`.

### B4.2 `tauri.conf.json` essentials

- `build.frontendDist`: `../dist`. `build.beforeBuildCommand`: `npm run build`.
- `app.withGlobalTauri`: `false`.
- `app.security.csp`: the `SPEC.md` §8 policy plus `frame-ancestors 'none'`. Tauri adds
  its own IPC origin to the policy automatically. Record the policy Tauri actually
  serves in `NOTES.md`.
- `app.security.freezePrototype`: `true`.
- Window: one window, `dragDropEnabled: false`, so HTML5 drop events reach the page,
  which handles drops itself (`src/ui/app.ts` `wireDrop`).
- **No persistent web storage:** create the window with `incognito: true` (a
  non-persistent WebKit data store), so nothing from a session is written to disk.
  This matches `SPEC.md` §5.2 (sensitive state only in memory).
- `bundle.macOS.signingIdentity`: `"-"` (ad-hoc), `bundle.macOS.entitlements`:
  `"Entitlements.plist"`, with the hardened runtime on.
- `bundle.macOS.minimumSystemVersion`: the main account's macOS major version, or
  lower if B0 shows it works.
- DevTools: off in release builds. Don't enable the `devtools` feature.

### B4.3 Navigation and windows

In `main.rs`, block every navigation that isn't to the app's own asset origin, and
refuse new windows (`window.open`, `target=_blank`). The CSP blocks fetches but not
navigation, so this is what stops the page handing a URL to another app (B3). Don't
add the opener or shell plugins. Keep `main.rs` small enough to review in one
sitting, under about 60 lines.

### B4.4 Capabilities

The app needs no Tauri commands or plugins. Ship no capability that grants
`core:*` beyond what the window strictly needs to open. Document the final capability
set in `NOTES.md`, with a one-line reason per permission. If the build works with
none, ship none.

### B4.5 Opening and saving files (VERIFY in B0)

The page currently opens files with `<input type=file>` and drag-and-drop, and saves
with a blob URL and `<a download>` (`src/ui/app.ts` `download()`).

- **Open:** WKWebView supports `<input type=file>` through the system open panel, and
  `dragDropEnabled: false` passes drops to the page. Expect no change.
- **Save:** confirm a blob `<a download>` reaches Downloads in a sandboxed Tauri app
  (WKWebView download support plus Tauri's download handling). If it doesn't, prefer
  handling the download in `main.rs` (Tauri's webview download event, destination
  `~/Downloads/<name>`) over adding plugins. Only if that fails, add
  `tauri-plugin-dialog` + a single Rust command that writes the bytes to the path the
  user picked. Grant only that command, and switch the permission to
  `user-selected.read-write`.

### B4.6 WebKit compatibility (VERIFY in B0)

WebKit features the app relies on: WebAssembly under a CSP with `'wasm-unsafe-eval'`,
module workers, nested workers (pdf.js starts its own worker inside ours), `fetch()`
from a worker to the app's own scheme, and large WebAssembly memory for big PDFs (the
MuPDF wasm alone is 10 MB). (`OffscreenCanvas` is not used: the pixel checks render in
the WebAssembly engines.) Also confirm `freezePrototype: true` breaks nothing in the
page. Check each under Playwright WebKit and in the built app. Set
`minimumSystemVersion` from the oldest WebKit that pdf.js 6 supports, and note any
change in `NOTES.md`.

## B5. Build and publish (`pygolab`)

New tools: the Rust toolchain via `rustup` (stable; not installed on `pygolab` yet) and
the Xcode command-line tools (installed). Install the Tauri CLI as a dev dependency
(`@tauri-apps/cli`), not globally. The Rust side brings in a few hundred third-party
crates: run `cargo audit` alongside the monthly `cargo update` (B11).

`scripts/publish-local.sh` becomes:

1. `npm test`, the WebKit and Chromium e2e runs (B6), and the existing CSP-meta and
   no-service-worker checks. Also check that the B6.3 network probe is absent from the
   release `dist/` (grep for its marker string). Abort on any failure.
2. `npx tauri build` (Cargo with `--locked`).
3. **Permissions check:** `codesign -d --entitlements - <bundle>/Lethe.app` must match
   B3.1 exactly. Abort on any extra key, and specifically on any `network` key.
4. `codesign --verify --deep --strict` passes.
5. `ditto` the bundle to `/Users/Shared/Lethe.app`, folders `755`, files `644`
   (executables `755`).
6. Print the app's CDHash (`codesign -dvvv <bundle> 2>&1 | grep CDHash`), so the owner
   can compare it on the main account. (A SHA-256 of a `ditto -c -k` archive changes on
   every run, even for identical contents, so it can't be compared.)

Keep the old `dist/` → `/Users/Shared/lethe/` publish **only** until the main account
has switched over (B8), then remove it.

## B6. Tests

Tauri's WebDriver tool (`tauri-driver`) doesn't support macOS, so nothing can drive the
built app automatically. Playwright WebKit (B6.2) is the closest automated stand-in, and
the checks on the real app (B6.3, B6.4) are scripted but run by hand.

### B6.1 Keep

All unit and integration tests unchanged. The Chromium e2e run against `serve.py`
stays: `serve.py` remains in the repo as the test server only.

### B6.2 Add: WebKit e2e

Add a `webkit` project to `playwright.config.ts` and run the whole e2e suite under
both engines. `npx playwright install webkit` on `pygolab`. Playwright's WebKit is
close to the system WKWebView but not identical, which is why B6.4 exists.

### B6.3 Add: sandbox network test

Prove the no-network guarantee in the real built app, not only in a browser. A debug-only
build flag (never in release) makes the page `fetch('https://example.com')` and
load an `<img>` from a remote URL at startup. Both must fail.

- **Build:** a bundled, signed debug build (`npx tauri build --debug`) with exactly the
  B3.1 permissions. Not `tauri dev`: that loads the page from the Vite dev server
  over the network, with no sandbox, so it proves nothing.
- **Reading the result:** the sandboxed page can't write files directly. The probe
  saves its result as a small download (`lethe-probe.txt`) through the same path as a
  redacted PDF, which also exercises B4.5. The script reads it from `~/Downloads` and
  deletes it.
- **Release check:** the probe code must not be in the release build (B5 step 1).

Run it as a scripted check, recorded in `NOTES.md`, before every publish that changes
`src-tauri/`, Tauri or Rust versions, and after macOS major updates.

### B6.4 Add: smoke test of the built app (manual, fixtures only)

Before the first publish, and after any Tauri, Rust or macOS major update: open the
built `Lethe.app` on `pygolab`, redact `01-plain.pdf` and `02-embedded-subset.pdf`
in normal and Maximum mode, and confirm VERIFIED, a saved file in Downloads, and a
NOT SAVED result for one negative fixture. Record the date and macOS version in
`NOTES.md`.

## B7. Install and update (main account)

The new `SETUP.md` replaces the current one. The whole procedure:

```sh
# 1. Copy first (first install or update), so the checks below apply to the copy you run
ditto /Users/Shared/Lethe.app ~/Applications/Lethe.app.new

# 2. Check the copy: a valid signature, one executable, and exactly the three
#    permissions in SPEC_B §B3.1, with no "network" key
codesign --verify --deep --strict ~/Applications/Lethe.app.new && echo "signature OK"
ls ~/Applications/Lethe.app.new/Contents/MacOS          # expect one file
codesign -d --entitlements - ~/Applications/Lethe.app.new
codesign -dvvv ~/Applications/Lethe.app.new 2>&1 | grep CDHash   # optional: compare with publish output

# 3. If all is well, swap it in
rm -rf ~/Applications/Lethe.app && mv ~/Applications/Lethe.app.new ~/Applications/Lethe.app
```

Then open `~/Applications/Lethe.app` and keep it in the Dock. To update: quit Lethe and
repeat all three steps. Checking the copy rather than `/Users/Shared/Lethe.app` means
a later change in `/Users/Shared` can't slip in between the check and the copy.

The app lives in `~/Applications` (owned by the main account), not
`/Users/Shared`. That way a later publish can't change the app the main account runs
until the owner has checked and copied it.

**VERIFY (B0):** that an ad-hoc signed app copied between local accounts opens without a
Gatekeeper prompt (expected: no quarantine flag, because it wasn't downloaded). If
macOS prompts, document the one-time right-click → Open.

## B8. Migration on the main account (one time)

Only if the `serve.py` setup (the current `SETUP.md`) was installed. If it wasn't,
skip it and this section. After the first `Lethe.app` passes B7:

```sh
launchctl bootout gui/$(id -u)/com.lethe.serve
rm ~/Library/LaunchAgents/com.lethe.serve.plist
rm -r ~/Library/Application\ Support/Lethe
```

Remove the browser-installed Lethe app (Chrome: open it → ⋮ → Uninstall). The
main account's lethe repo clone, and its GitHub access if it was only for Lethe, are no
longer needed.

## B9. Phases

- **B0 spike:** a throwaway Tauri wrapper around the current `dist/`. Answer every
  **VERIFY** item (B3.1 both directions, JIT, updates over an ad-hoc signed build,
  B4.5, B4.6, B7 Gatekeeper). Write the findings to `NOTES.md`. Stop and report if the
  app needs `network.client` to work, or if saving files can't be made to work as
  specified.
- **B1:** the real `src-tauri/`, config, permissions and minimal `main.rs`.
- **B2:** the WebKit e2e project and fixes for any WebKit differences.
- **B3:** the sandbox network test and the new `publish-local.sh`.
- **B4:** the new `SETUP.md` (B7 + B8), the `SPEC.md` cross-references, and a `NOTES.md`
  entry with the final permissions, capabilities, CSP and tool versions.

## B10. Acceptance

- `Lethe.app` opens from the Dock with no server, port or launch agent.
- Its permissions are exactly B3.1. `publish-local.sh` aborts otherwise.
- The B6.3 network test fails to reach the network in the built app.
- All unit, integration and both e2e engine runs pass.
- The B6.4 smoke test passes and is recorded.
- Nothing from a document is written to disk during a session apart from the saved
  redacted file. macOS creates its own files in the app's container, so "empty" can't
  be met literally: after a session with a fixture, search the container
  (`~/Library/Containers/<bundle id>`), WebKit's caches and *Saved Application State*
  for the needle and for any PDF, image or WebKit storage file, and find none.
- The main-account procedure is just B7.

## B11. Known trade-offs

- **The engine changes with macOS updates.** This is good for security fixes, but behaviour
  can shift. Run B6.4 after macOS major updates.
- **The bundled PDF engines** (mupdf, PDFium, pdf.js) are not updated by macOS. Keep
  them current by rebuilding. Check `npm outdated` monthly, plus `cargo update` for the Rust
  side, under the same test gate.
- **Ad-hoc signing** means the app is trusted only because the owner copied it from
  their own build account. That's fine for local use. It can't be distributed to other Macs
  without a Developer ID.

## Review changes (2026-12-16)

Changes from the 2026-12-15 draft, after a review on `pygolab`:

- Prerequisite structure fix landed (`c84338e`); it also covered the same bug in the
  DeviceN `/Process`, `/MixingHints` and `/Style` paths.
- B3: the sandbox guarantee narrowed to *direct* network access. Handing a URL to
  another app is a residual path, closed by B4.3 in honest builds only.
- B3.1: the network VERIFY now tests both directions (the app works, and it can't reach
  the network). A new VERIFY covers updates over an ad-hoc signed sandboxed app.
- B4.6: `OffscreenCanvas` dropped (not used); nested workers, worker `fetch()` to the
  app's scheme and `freezePrototype` added; minimum macOS set from pdf.js 6.
- B5: CDHash replaces the archive SHA-256; probe-absence check; `cargo audit`.
- B6: `tauri-driver` doesn't support macOS, so the real-app checks are scripted and run
  by hand. B6.3 uses a bundled debug build and reads its result from a probe download.
- B7: copy, then check the copy, including `codesign --verify` and a single executable.
- B8: only if the `serve.py` setup was installed. B10: the disk-write criterion made
  testable.
