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
- **OS-level file limits:** the App Sandbox limits the app to files the user picks and
  to Downloads, and the main account can check this on every update. (The original
  plan to also forbid network access at OS level failed in P0: WKWebView doesn't load
  anything without network permission. Network blocking is in-app, see B3.)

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
data off the machine. They do **not** defend against a deliberately malicious build:
every network block is in the app's own code and configuration, so a build made by a
compromised `pygolab` could leave them out and still pass every check in B7. The main
account's checks confirm that the app it runs has the intended permissions and is
intact, not that its code is honest.

**P0 result (2026-12-16):** the app needs `com.apple.security.network.client`. Without
it, WKWebView never starts any navigation, not even `about:blank` (`NOTES.md`). So the
App Sandbox can't block the network, and the network protection is the in-app blocks
in layer 1. This is the same kind of protection as the `serve.py` + browser setup
(CSP, no network in the page's code), in a single app with stricter file access.

The protections, from strongest to weakest:

1. **In-app network blocks,** all in `main.rs` and `tauri.conf.json` (B4.2, B4.3):
   - **The CSP on every response.** Tauri sends the CSP header only with HTML pages, so
     worker scripts arrive with no policy, and P0 showed a `fetch()` from a worker
     reaching the internet. `main.rs` puts the same policy on every response from the
     app's own scheme. The PDF engines run in workers, so this is the block that
     matters most. P0 confirmed it stops page and worker `fetch`, `<img>` and
     `WebSocket`, and that the engines still work under it.
   - **Navigation allowlist and no new windows:** only the app's own origin loads;
     `window.open` and `target=_blank` are refused. This also closes the URL-handoff
     path (a URL handed to another app such as the browser), which the CSP doesn't
     cover.
   - **Download allowlist:** only `blob:` and `data:` downloads from the page are
     accepted, and they go to `~/Downloads` under a new name.
   - **One Tauri command only,** append-to-own-log (B4.4), and no IPC origin in the CSP.
   - **No default context menu** (B4.3), so selected text can't go to *Search with
     Google*, *Look Up* or *Share*.
2. **WebKit's process sandbox.** Page content runs in WebKit's separate, sandboxed
   WebContent process.
3. **macOS App Sandbox for files:** the app can read only files the user picks and
   write only to Downloads. It has network permission (P0), so this layer limits
   files, not network. The main account checks the permissions on every update (B7).
4. **The CSP meta tag** in `index.html`, kept as a second copy of the policy for the
   page itself (and for the browser build).

**Optional, main account:** an outbound firewall such as LuLu (free, open source) can
block all of Lethe's connections at OS level, a layer that doesn't depend on the app's
code. Not tested with Lethe yet; if used, confirm the app still loads with the rule on
(its loads are local, so it should).

### B3.1 Permissions (`src-tauri/Entitlements.plist`)

Exactly these, and nothing else:

```xml
<key>com.apple.security.app-sandbox</key>               <true/>
<key>com.apple.security.network.client</key>            <true/>
<key>com.apple.security.files.user-selected.read-only</key> <true/>
<key>com.apple.security.files.downloads.read-write</key> <true/>
```

- `network.client`: required by WKWebView to load anything, even the app's own pages
  (P0). The network blocks are in-app (B3 layer 1).
- `user-selected.read-only`: opening a PDF with ⌘O or by dropping it on the window.
- `downloads.read-write`: saving `<name>_redacted.pdf` to Downloads, which keeps the
  current behaviour and the SETUP wording.
- **Forbidden:** `com.apple.security.network.server`, any `temporary-exception` key,
  `cs.disable-library-validation` and `cs.allow-jit`.

**Confirmed (P0):** the hardened runtime needs no `cs.allow-jit` key; the app runs
and both wasm engines work without it.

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
- `app.security.csp`: the `SPEC.md` §8 policy plus `frame-ancestors 'none'`. Tauri
  sends it only with HTML and adds its own IPC origin; `main.rs` replaces it on every
  response with the fixed policy (B4.3), so there is one policy everywhere and no IPC
  origin. Record the served policy in `NOTES.md`.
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

`main.rs` holds the in-app network blocks (B3 layer 1), each a few lines:

- **CSP on every response** (`on_web_resource_request`): set the
  `Content-Security-Policy` header on every response from the app's scheme to one
  fixed policy, a constant in `main.rs` equal to the `index.html` meta policy plus
  `frame-ancestors 'none'`. A unit test checks the two stay equal.
- **Navigation** (`on_navigation`): allow only `tauri://localhost`; refuse
  everything else.
- **New windows** (`on_new_window`): always refuse.
- **Downloads** (`on_download`): accept only `blob:tauri://localhost/…` and `data:`
  URLs; set the destination to `~/Downloads/<name>`, adding ` (1)`, ` (2)` … rather
  than overwriting, and use only the file name the page gave (no path parts).
  Refuse anything else.
- **Save confirmation** (added 2026-12-18): when a download finishes (or is refused),
  `on_download` checks the file on disk and calls `window.__letheDownloadDone({ok, name,
  bytes})` in the page with `webview.eval` (no new command or permission; the name is
  escaped as a JS string). The report says "Saved to Downloads as <name>" only when the
  size on disk equals the bytes the page saved; otherwise, or after 20 s with no answer,
  it shows an error. On macOS Tauri's Finished event has no path, so the destination
  chosen at Requested is remembered by URL.

Don't add the opener or shell plugins. Keep `main.rs` small enough to review in one
sitting, under about 90 lines.

In the page, disable the default context menu (`contextmenu` → `preventDefault()`).
WKWebView's own menu offers *Search with Google*, *Look Up* and *Share*, which send the
selected text (for example a mark's text in the side panel) to another app. This is a
small change to the web code and harmless in the browser build.

### B4.4 Capabilities

**Amended 2026-12-17 (owner's request: an automatic diagnostic log).** The app has
exactly one command, `log_append` (`src-tauri/src/log.rs`): it appends lines to the
app's own log file, `~/Library/Logs/Lethe/lethe.log` inside the sandbox container. No
reading, no other paths, at most 200 lines of 2,000 characters per call, control
characters removed, rotated at 5 MB. `build.rs` declares it in the app manifest, so it
must be granted, and the one capability (`capabilities/main.json`) grants only
`allow-log-append` to the main window. No plugins, no `core:*` permissions beyond
Tauri's defaults.

The page decides what is logged (`src/log.ts`): timings, counts, page numbers, box
geometry and check results, never document text, file names, search terms or pixels;
free text goes through `scrub`, which replaces anything in quotes with its length. An
e2e test checks a full session's log for the fixture's text and file names. The
command works under the strict CSP (Tauri falls back from its `ipc:` fetch to its
message channel), so the CSP is unchanged.

Risk accepted: a page compromised by a hostile PDF could write document text into
the log, which stays on this Mac but may be copied to `/Users/Shared` by
`send-logs.sh`. That's no new way off the machine.

The main account copies the log to `/Users/Shared/Lethe-logs/` with
`/Users/Shared/Lethe-send-logs.sh`; `pygolab` summarises it with `npm run logs`.

### B4.5 Opening and saving files (resolved in P0)

- **Open:** `<input type=file>` (system open panel) and drag-and-drop with
  `dragDropEnabled: false`. The spike opened a fixture through the file input; the
  panel and dropping are checked by hand in B6.4.
- **Save:** the current blob link with `<a download>` works in the sandboxed app
  (WebKit bug 216918 did not reproduce on macOS 27). `on_download` sets the
  destination (B4.3). No `data:` fallback and no Rust command are needed. A 40 MB
  `data:` download also worked, should the blob path ever break.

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
   B3.1 exactly: four keys. Abort on any extra key, and specifically on
   `network.server`.
4. `codesign --verify --deep --strict` passes.
5. `rm -rf /Users/Shared/Lethe.app`, then `ditto` the bundle there, folders `755`,
   files `644` (executables `755`). Delete first: `ditto` merges into an existing
   folder, so files from an older build would survive and break the signature check.
6. Print the app's version (with its git commit) and CDHash
   (`codesign -dvvv <bundle> 2>&1 | grep CDHash`). The owner can compare the CDHash on
   the main account to catch an accidental mismatch, such as a half-finished copy. It
   is no defence against a malicious build, which would print its own hash. (A SHA-256
   of a `ditto -c -k` archive changes on every run, so it can't be compared.)

The old `dist/` → `/Users/Shared/lethe/` publish was removed: the main account never
installed the `serve.py` setup, so there is nothing to keep it for (B8).

As built (P3), `publish-local.sh` also: refuses to publish with uncommitted changes
(so the version's commit is meaningful; `LETHE_ALLOW_DIRTY=1` overrides), runs
`cargo test` and the B6.3 network probe every time (`LETHE_SKIP_PROBE=1` skips it,
only when nothing it covers changed), checks for unexpected executables and nested
code (as B7 does), and copies `SETUP.md` to `/Users/Shared/Lethe-SETUP.md` so the main
account has the instructions without the repo.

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

Prove the in-app network blocks (B3 layer 1) in the real built app, not only in a
browser. The app has network permission, so these blocks are all that stand between a
hostile PDF and the internet. A debug-only build flag (never in release) makes the page
try each of these at startup, against `https://example.com`. All must fail:

- `fetch()` from the page, from a worker, and from a worker started by a worker (as
  pdf.js does)
- an `<img>` with a remote `src`
- a `WebSocket` connection
- a top-level navigation (`location.href = …`) and `window.open(…)`: these test B4.3,
  the path the sandbox doesn't cover

- **Build:** a bundled, signed debug build (`npx tauri build --debug`) with exactly the
  B3.1 permissions, including `network.client`, so a missing block shows as a leak. Not `tauri dev`: that loads the page from the Vite dev server
  over the network, with no sandbox, so it proves nothing.
- **Reading the result:** the sandboxed page can't write files, and the result must not
  depend on the save path, which is itself unproven (B4.5). The probe reports by
  navigating to a marker address inside the app (for example
  `/__probe?fetch=blocked&img=blocked&…`). The B4.3 navigation handler sees every
  navigation; in debug builds only, it prints that address and exits. Run the app's
  executable from Terminal and read the line. If P0 shows this doesn't work, use a
  debug-only command instead.
- **Release check:** the probe code must not be in the release build (B5 step 1).
- **The test can see a leak:** P0 ran the same probes with the CSP hook off and saw
  page and worker `fetch` and `WebSocket` succeed. Repeat that control after Tauri or
  WebKit updates, so a probe that silently can't connect isn't mistaken for a block.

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

#    Permissions: expect exactly the four keys below, and no "network.server" key
codesign -d --entitlements - ~/Applications/Lethe.app.new

# 3. If all is well, swap it in
rm -rf ~/Applications/Lethe.app && mv ~/Applications/Lethe.app.new ~/Applications/Lethe.app
```

Expected permissions output (the layout may differ slightly; the four keys must not):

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
    [Key] com.apple.security.network.client
    [Value]
        [Bool] true
```

(This is the real output of the P1 build. If the permissions ever change, update it,
B3.1, `scripts/check-entitlements.sh` and `tests/unit/csp.test.ts` together.)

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

- **P0 spike:** a throwaway Tauri wrapper around the current `dist/`. Done
  2026-12-16 (`NOTES.md`): `network.client` is required (decision: accept it, with
  the in-app blocks in B3); JIT and saving resolved; worker CSP gap found and fixed.
  Still open, done during P1–P4: signing and updates (B3.1), B4.6 under Playwright
  WebKit, and the B7 Gatekeeper check on the main account.
- **P1 (done 2026-12-16):** the real `src-tauri/`, config, permissions and `main.rs`
  with the in-app blocks (B4.3); the context-menu change and the version stamp.
- **P2 (done 2026-12-16):** the WebKit e2e project. No WebKit fixes were needed.
- **P3 (done 2026-12-16):** the network probe (`scripts/probe-app.sh`) and the new
  `publish-local.sh`.
- **P4 (done 2026-12-16):** the new `SETUP.md` (B7 + B8), the `SPEC.md`
  cross-reference, and the `NOTES.md` entry. Left for the owner: the B7 Gatekeeper and
  update check on the main account, and the B6.4 smoke test.

## B10. Acceptance

- `Lethe.app` opens from the Dock with no server, port or launch agent.
- Its permissions are exactly B3.1. `publish-local.sh` aborts otherwise.
- The B6.3 network test fails to reach the network in the built app, which has
  network permission, and its control run shows it can see a leak.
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

## Review changes, fourth pass (2026-12-16, after P0)
- **P0 stop condition hit:** WKWebView loads nothing without `network.client`. Owner's
  decision: accept `network.client`; network blocking moves into the app.
- **B1, B3:** layers reordered; layer 1 is now the in-app blocks; the App Sandbox
  limits files only; the threat model says a tampered build could drop the blocks.
  Optional OS-level outbound firewall noted.
- **B3.1:** four permissions, with `network.client`; `cs.allow-jit` now forbidden
  outright (not needed, confirmed).
- **B4.2, B4.3:** the CSP is set on every response by `main.rs`, because Tauri sends it
  only with HTML and P0 showed a worker `fetch` leaking without it. Download allowlist
  added. `main.rs` limit raised to about 80 lines.
- **B4.5:** resolved: the blob link works.
- **B5, B6.3, B7, B9, B10:** updated for four permissions; the probe adds a nested
  worker and a control run.
