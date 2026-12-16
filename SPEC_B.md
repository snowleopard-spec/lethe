# Lethe — Spec B: standalone macOS app (Tauri)

For: the `pygolab` account. This amends `SPEC.md`. Where they conflict, this file wins
for §2 (workflow), §8 (CSP layer 2), §9 (serving and install) and the related tests
and acceptance criteria. Everything else in `SPEC.md` is unchanged: the redaction
pipeline, the verification gate, the UI and the fixtures.

Status: draft from the main account, 2026-12-15; revised after two reviews on
2026-12-16 (see "Review changes" at the end). Items marked **VERIFY** are assumptions to
confirm in phase P0 (B9) before building on them.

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

**Threat model.** The protections below defend against *bugs*: a hostile PDF, or a flaw
in a PDF library, the page code or WebKit's content process, trying to send document
data off the machine. They do **not** defend against a deliberately malicious build. A
build made by a compromised `pygolab` can pass every check in B7 and still hand data to
another app (see layer 1). The main account's checks confirm that the app it runs has
the intended permissions and is intact, not that its code is honest.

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
  current behaviour and the SETUP wording. If P0 shows a save dialog is better,
  replace this with `user-selected.read-write` and drop the read-only key.
- **Forbidden:** `com.apple.security.network.client`, `com.apple.security.network.server`,
  any `temporary-exception` key, and any `cs.disable-library-validation`.

**VERIFY (P0), both directions:**

- **The app still works without `network.client`.** WKWebView has been reported to show
  a blank page in sandboxed apps without this permission, even for local content.
  Confirm that the app loads its own assets from Tauri's `tauri://` scheme: the page,
  module workers, the `.wasm` files (MuPDF fetches its wasm with `fetch()`), the nested
  pdf.js worker, and pdf.js fetching CMaps and standard fonts from inside a worker
  (`useWorkerFetch: true`). Open `01-plain.pdf` and reach VERIFIED.
- **It cannot reach the network:** no remote URL loads or fetches. Confirm with the
  test in B6.3.

Treat this as a live risk, not a formality: developers report WKWebView failing to
load even local content in a sandboxed app without `network.client`. If the app works
only with `network.client`, that is the B9 stop condition: report, don't build on it.
The report must give the exact failure (what loads, what doesn't, any console or system
log message) and say whether assets served from Tauri's `tauri://` scheme behave
differently from `file://` pages, because the published reports are about `file://`.

**VERIFY (P0):** that the hardened runtime needs no `cs.allow-jit` key for the app
itself (WebKit's JIT runs in WebKit's own process with its own permissions).

**VERIFY (P0): signing identity and updates.** An ad-hoc signature has no stable
identity: Apple documents that macOS can't tell that version N+1 of ad-hoc signed code
is the same app as version N. Since macOS 14 the system also records which app owns a
sandbox container and warns when a different app touches it. So with ad-hoc signing,
expect a prompt, or a fresh container, on every update.

The build starts **ad-hoc** (`signingIdentity: "-"`). In P0, build twice, install the
second build over the first (B7), and record in `NOTES.md` what macOS does: no prompt,
a prompt, or a fresh container. Lethe keeps nothing between sessions (`incognito`), so
a fresh container loses nothing; prompts are a nuisance, not a security problem.

**Deferred:** a self-signed code-signing certificate, created once in `pygolab`'s
login keychain (Keychain Access → Certificate Assistant → Create a Certificate → type
*Code Signing*), gives every build the same identity without a Developer ID. Add it
after the build only if ad-hoc updates prompt. Switching costs one update that macOS
treats as a new app; after that, updates are recognised. When added: confirm it works
with the App Sandbox and the hardened runtime, change only `signingIdentity`, document
the switch in `SETUP.md`, and keep the private key in `pygolab`'s keychain, never in
the repo.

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

- `productName`: `Lethe`. `identifier`: `com.lethe.app` (it names the sandbox container,
  `~/Library/Containers/com.lethe.app`, which B10 inspects). Don't change it later: a
  new identifier means a new container.
- `version`: set at build time to include the short git commit (for example
  `0.2.0+a368d64`), and show it in the app's help dialog, so the main account can see
  which build it is running.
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
- `bundle.macOS.signingIdentity`: `"-"` (ad-hoc). A self-signed certificate's name
  replaces it later only if the deferred step in B3.1 is taken. `bundle.macOS.entitlements`: `"Entitlements.plist"`, with the
  hardened runtime on.
- `bundle.macOS.minimumSystemVersion`: this Mac's macOS major version (27). Both
  accounts are on the same Mac, so no older system needs to work.
- DevTools: off in release builds. Don't enable the `devtools` feature.

### B4.3 Navigation and windows

In `main.rs`, block every navigation that isn't to the app's own asset origin, and
refuse new windows (`window.open`, `target=_blank`). The CSP blocks fetches but not
navigation, so this is what stops the page handing a URL to another app (B3). Don't
add the opener or shell plugins. Keep `main.rs` small enough to review in one
sitting, under about 60 lines.

In the page, disable the default context menu (`contextmenu` → `preventDefault()`).
WKWebView's own menu offers *Search with Google*, *Look Up* and *Share*, which send the
selected text (for example a mark's text in the side panel) to another app. This is a
small change to the web code and harmless in the browser build.

### B4.4 Capabilities

The app needs no Tauri commands or plugins. Ship no capability that grants
`core:*` beyond what the window strictly needs to open. Document the final capability
set in `NOTES.md`, with a one-line reason per permission. If the build works with
none, ship none.

### B4.5 Opening and saving files (VERIFY in P0)

The page currently opens files with `<input type=file>` and drag-and-drop, and saves
with a blob URL and `<a download>` (`src/ui/app.ts` `download()`).

- **Open:** WKWebView supports `<input type=file>` through the system open panel, and
  `dragDropEnabled: false` passes drops to the page. Expect no change.
- **Save:** this is the weakest assumption. WebKit has a long-standing bug where a
  `blob:` link with the `download` attribute does nothing in WKWebView (WebKit bug
  216918), although it works in Safari. Try these in order and use the first that
  works in the sandboxed app:
  1. **Blob link, as today.** If the download starts, set its destination in `main.rs`
     (Tauri's webview download event, `~/Downloads/<name>`).
  2. **`data:` URL link.** Reported to work where blob links don't, with no native
     code. Check it with a large Maximum-mode output (tens of MB), not only a small
     file.
  3. **One Rust command** that takes a file name and the bytes and writes them to
     Downloads. It keeps the B3.1 permissions and needs no dialog plugin. Grant only
     that command (B4.4), keep it small enough to review with `main.rs`, and have it
     accept a bare file name only (no path separators).

  Whichever is used, never overwrite an existing file: add ` (1)`, ` (2)` … to the
  name. If option 3 is used, note that the CSP meta tag in `index.html`
  (`connect-src 'self'`) may block Tauri's fetch-based command channel; confirm the
  command still arrives (Tauri falls back to a message channel) and record it in
  `NOTES.md`.

### B4.6 WebKit compatibility (VERIFY in P0)

WebKit features the app relies on: WebAssembly under a CSP with `'wasm-unsafe-eval'`,
module workers, nested workers (pdf.js starts its own worker inside ours), `fetch()`
from a worker to the app's own scheme, and large WebAssembly memory for big PDFs (the
MuPDF wasm alone is 10 MB). (`OffscreenCanvas` is not used: the pixel checks render in
the WebAssembly engines.) Also confirm `freezePrototype: true` breaks nothing in the
page. Check each under Playwright WebKit and in the built app, on this Mac's macOS
version only (B4.2), and note any change in `NOTES.md`.

## B5. Build and publish (`pygolab`)

New tools: the Rust toolchain via `rustup` (stable; not installed on `pygolab` yet) and
the Xcode command-line tools (installed). Install the Tauri CLI as a dev dependency
(`@tauri-apps/cli`), not globally. The Rust side brings in a few hundred third-party
crates: run `cargo audit` alongside the monthly `cargo update` (B11).

`scripts/publish-local.sh` becomes:

1. `npm test`, the WebKit and Chromium e2e runs (B6), and the existing CSP-meta and
   no-service-worker checks. Also check that the B6.3 network probe is absent from the
   release `dist/` (grep for its marker string). Abort on any failure.
2. `npx tauri build -- --locked` (the arguments after `--` go to Cargo).
3. **Permissions check:** `codesign -d --entitlements - <bundle>/Lethe.app` must match
   B3.1 exactly. Abort on any extra key, and specifically on any `network` key.
4. `codesign --verify --deep --strict` passes.
5. `rm -rf /Users/Shared/Lethe.app`, then `ditto` the bundle there, folders `755`,
   files `644` (executables `755`). Delete first: `ditto` merges into an existing
   folder, so files from an older build would survive and break the signature check.
6. Print the app's version (with its git commit) and CDHash
   (`codesign -dvvv <bundle> 2>&1 | grep CDHash`). The owner can compare the CDHash on
   the main account to catch an accidental mismatch, such as a half-finished copy. It
   is no defence against a malicious build, which would print its own hash. (A SHA-256
   of a `ditto -c -k` archive changes on every run, so it can't be compared.)

Keep the old `dist/` → `/Users/Shared/lethe/` publish **only** until the main account
has switched over (B8), then remove it.

## B6. Tests

Tauri's official WebDriver tool (`tauri-driver`) doesn't support macOS. Playwright
WebKit (B6.2) is the automated stand-in for the page, and the checks on the real app
(B6.3, B6.4) are scripted but run by hand.

Optional, later: an embedded WebDriver plugin (for example `tauri-plugin-wdio-webdriver`)
can drive the app on macOS and could automate B6.4. It runs a server inside the app, so
it belongs only in a separate test build with its own permissions. It must never be in
a release build, and it can't be used for B6.3, which must run with exactly the B3.1
permissions.

### B6.1 Keep

All unit and integration tests unchanged. The Chromium e2e run against `serve.py`
stays: `serve.py` remains in the repo as the test server only.

### B6.2 Add: WebKit e2e

Add a `webkit` project to `playwright.config.ts` and run the whole e2e suite under
both engines. `npx playwright install webkit` on `pygolab`. Playwright's WebKit is
close to the system WKWebView but not identical, which is why B6.4 exists. In
particular, Playwright handles downloads itself, so a passing download test here says
nothing about saving in the real app (B4.5).

### B6.3 Add: sandbox network test

Prove the no-network guarantee in the real built app, not only in a browser. A debug-only
build flag (never in release) makes the page try each of these at startup, against
`https://example.com`. All must fail:

- `fetch()` from the page, and `fetch()` from a worker
- an `<img>` with a remote `src`
- a `WebSocket` connection
- a top-level navigation (`location.href = …`) and `window.open(…)`: these test B4.3,
  the path the sandbox doesn't cover

- **Build:** a bundled, signed debug build (`npx tauri build --debug`) with exactly the
  B3.1 permissions. Not `tauri dev`: that loads the page from the Vite dev server
  over the network, with no sandbox, so it proves nothing.
- **Reading the result:** the sandboxed page can't write files, and the result must not
  depend on the save path, which is itself unproven (B4.5). The probe reports by
  navigating to a marker address inside the app (for example
  `/__probe?fetch=blocked&img=blocked&…`). The B4.3 navigation handler sees every
  navigation; in debug builds only, it prints that address and exits. Run the app's
  executable from Terminal and read the line. If P0 shows this doesn't work, use a
  debug-only command instead.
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
mkdir -p ~/Applications
rm -rf ~/Applications/Lethe.app.new
ditto /Users/Shared/Lethe.app ~/Applications/Lethe.app.new

# 2. Check the copy
codesign --verify --deep --strict ~/Applications/Lethe.app.new && echo "signature OK"

#    Exactly one executable in the whole bundle: expect one line, Contents/MacOS/Lethe
find ~/Applications/Lethe.app.new -type f -perm +111
#    No nested apps, helpers or libraries: expect no output
find ~/Applications/Lethe.app.new \( -name "*.app" -o -name "*.xpc" -o -name "*.dylib" -o -name "*.framework" \) -mindepth 1

#    Permissions: expect exactly the three keys below, and no "network" key
codesign -d --entitlements - ~/Applications/Lethe.app.new

# 3. If all is well, swap it in
rm -rf ~/Applications/Lethe.app && mv ~/Applications/Lethe.app.new ~/Applications/Lethe.app
```

Expected permissions output (the layout may differ slightly; the three keys must not):

```
[Dict]
    [Key] com.apple.security.app-sandbox
    [Value]
        [Bool] true
    [Key] com.apple.security.files.downloads.read-write
    [Value]
        [Bool] true
    [Key] com.apple.security.files.user-selected.read-only
    [Value]
        [Bool] true
```

(Replace this block with the real output from the first build in P1. If B4.5 ends at a
different write permission, update it and B3.1 together.)

Optional: `codesign -dvvv ~/Applications/Lethe.app.new 2>&1 | grep CDHash` should match
the hash `publish-local.sh` printed. This catches a half-finished copy, nothing more.

Then open `~/Applications/Lethe.app` and keep it in the Dock. To update: quit Lethe and
repeat all three steps. Checking the copy rather than `/Users/Shared/Lethe.app` means
a later change in `/Users/Shared` can't slip in between the check and the copy.

The app lives in `~/Applications` (owned by the main account), not
`/Users/Shared`. That way a later publish can't change the app the main account runs
until the owner has checked and copied it.

**VERIFY (P0):** that a locally signed app (ad-hoc, B3.1) copied between
local accounts opens without a Gatekeeper prompt (expected: no quarantine flag, because it wasn't downloaded). If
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

Phases are numbered P0–P4, so they can't be confused with sections B1–B11.

- **P0 spike:** a throwaway Tauri wrapper around the current `dist/`. Answer every
  **VERIFY** item (B3.1 both directions, JIT, signing identity and updates, B4.5,
  B4.6, B7 Gatekeeper). Write the findings to `NOTES.md`. Stop and report if the
  app needs `network.client` to work, or if none of the three ways of saving in B4.5
  works.
- **P1:** the real `src-tauri/`, config, permissions and minimal `main.rs`; the
  context-menu change and the version stamp.
- **P2:** the WebKit e2e project and fixes for any WebKit differences.
- **P3:** the sandbox network test and the new `publish-local.sh`.
- **P4:** the new `SETUP.md` (B7 + B8), the `SPEC.md` cross-references, and a `NOTES.md`
  entry with the final permissions, capabilities, CSP, signing identity and tool
  versions.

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
- An update installed over a previous build (B7) opens without unexpected prompts.
- The help dialog shows the build's version and git commit.
- The main-account procedure is just B7.

## B11. Known trade-offs

- **The engine changes with macOS updates.** This is good for security fixes, but behaviour
  can shift. Run B6.4 after macOS major updates.
- **The bundled PDF engines** (mupdf, PDFium, pdf.js) are not updated by macOS. Keep
  them current by rebuilding. Check `npm outdated` monthly, plus `cargo update` for the Rust
  side, under the same test gate.
- **Local signing** (ad-hoc, or later a self-signed certificate) means the app is trusted only
  because the owner copied it from their own build account. That's fine for local use.
  It can't be distributed to other Macs without a Developer ID.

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

## Review changes, second pass (2026-12-16)

After checking the riskiest claims against current sources:

- **Corrections to the first pass.** B6: embedded WebDriver plugins do support macOS
  (test-only builds). B6.3: the result no longer travels through a download. B4.6:
  the minimum macOS is this Mac's version, not derived from pdf.js.
- **B3:** threat model stated: the checks defend against bugs, not a malicious build.
- **B3.1:** the `network.client` risk is treated as live, with a required stop report.
  Signing: ad-hoc compared with a self-signed certificate, because ad-hoc code has no
  stable identity across builds.
- **B4.2:** identifier, product name and a version stamp with the git commit.
- **B4.3:** the default context menu is disabled.
- **B4.5:** new order for saving (blob link, `data:` link, one Rust command), because
  blob downloads are a known WKWebView bug; never overwrite.
- **B5 / B7:** delete before `ditto`; search the whole bundle for executables; expected
  permissions output shown; the CDHash comparison described as what it is.
- **B6.3:** more probes (worker fetch, WebSocket, navigation, `window.open`).
- **B9:** phases renamed P0–P4. **B10:** update-without-prompts and version criteria.

Sources: Apple TN3127 (code signing requirements); Apple Developer Forums threads
116359 (WKWebView and `network.client`), 741479 (container identity) and 671705 (blob
downloads); WebKit bug 216918; Tauri v2 WebDriver docs.

## Review changes, third pass (2026-12-16)
- **B3.1, B4.2, B7, B11:** signing starts ad-hoc only. P0 records how updates behave;
  the self-signed certificate is deferred until after the build and added only if
  ad-hoc updates prompt.
