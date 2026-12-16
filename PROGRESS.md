# Lethe — build progress log

The running log of the build. It's meant to let a new session (or a person) pick up at
any point: read **Current state** and **Next steps** first, then the log as needed.
Details of decisions and library quirks are in `NOTES.md`; the specs are `SPEC.md`
(the redaction app) and `SPEC_B.md` (the standalone macOS app).

Update this file at the end of every working session: move finished items into the
log, record problems and how they were solved, and rewrite **Next steps**.

---

## Current state (2026-12-16)

- **Lethe v1 (browser app, `SPEC.md`): complete.** 102/102 unit and integration tests,
  5/5 Chromium e2e tests. Published to `/Users/Shared/lethe/` with
  `npm run publish-local`. The main-account `serve.py` setup (`SETUP.md`) was written
  but has **not** been installed, and Spec B replaces it.
- **Spec B (standalone Tauri app): P0 spike done, P1 not started.** The P0 decision
  is to accept network permission (`network.client`) and block the network in the
  app's own code (SPEC_B B3).
- **Git:** `main` on `git@github.com:snowleopard-spec/lethe.git` (private). Last pushed
  commit `20b4df3`. **Not yet committed:** the P0 results (`NOTES.md`), the fourth-pass
  `SPEC_B.md` edits, `@tauri-apps/cli` in `package.json`, `.gitignore` additions,
  `spike/tauri/` and this file.

## Next steps

1. Commit the uncommitted work above (on request only).
2. **P1:** create the real `src-tauri/` (SPEC_B B4): `tauri.conf.json`, the four
   permissions, `main.rs` with the in-app blocks (CSP on every response, navigation
   allowlist, no new windows, download allowlist), no capabilities, the
   context-menu change and the version stamp in the help dialog. `spike/tauri/` is
   the starting point for `main.rs`.
3. **P2:** the WebKit project in Playwright (WebKit is already installed) and any
   fixes for WebKit differences (SPEC_B B4.6, B6.2).
4. **P3:** the B6.3 network probe as a debug-only build, with its control run, and the
   new `publish-local.sh` (SPEC_B B5).
5. **P4:** the new `SETUP.md` (SPEC_B B7, B8), `SPEC.md` cross-references, final
   `NOTES.md` entry.
6. **Needs the owner:** the B7 Gatekeeper and update check on the main account, and
   the B6.4 smoke test of the built app.
7. **Deferred:** a self-signed code-signing certificate, only if ad-hoc updates bring
   up prompts (SPEC_B B3.1). An optional outbound firewall rule (for example LuLu) on
   the main account (SPEC_B B3).

## Environment on `pygolab`

| Tool | Version | Notes |
|---|---|---|
| macOS | 27.0.1 | Both accounts on the same Mac |
| Node / npm | 24.14 | |
| Rust (rustup, minimal profile) | 1.100.1 | `~/.cargo`; `. ~/.cargo/env` in an already open shell |
| Tauri / tauri-cli | 2.13.1 / 2.13.1 | CLI is a dev dependency; wry 0.58.2 |
| Playwright | 1.66 | Chromium and WebKit 27.2 installed |
| Xcode command-line tools | installed | |
| `gh` | not logged in | Git over SSH works as `snowleopard-spec` |

Useful commands: `npm test` (unit + integration), `npm run e2e`, `npm run build`,
`npm run publish-local`, and in `spike/tauri/`: `./prep.sh <csp|nocsp|control|cspnet>`,
`npx tauri build`, `./run.sh <name> [seconds]`.

---

## Log

### 1. Lethe v1, the browser app (`SPEC.md`), commit `ffd76d0`

Step by step:

1. Feasibility spike in `spike/` (throwaway): MuPDF.js, pdf.js and PDFium as
   WebAssembly in the browser.
2. Project set-up: Vite, strict TypeScript, Vitest, Playwright.
3. Engines, each in its own Web Worker: MuPDF.js redacts; pdf.js and PDFium verify.
4. The redaction pipeline: text marks, box marks, hidden layers removed when the PDF is
   opened, a two-pass redaction (marked text first, then images and drawings), the
   structure clean-up, and Maximum mode (pages saved as images).
5. The verification gate, checks A–E. Download only appears when every check passes.
6. Test fixtures: 27 generated PDFs (`tests/fixtures-src/generate.mjs`), integration
   tests in normal and Maximum mode, and 11 negative cases that must fail the gate.
7. The UI (`src/ui/`): open, find and mark, box tool, redact and verify, result panel,
   help, password prompt for encrypted PDFs.
8. Security: CSP meta tag, no service worker, no network in the code, no persistent
   storage.
9. Delivery: `serve/serve.py` (local server sending the CSP header), launchd plist,
   `scripts/publish-local.sh` (tests → build → CSP and service-worker checks → copy to
   `/Users/Shared/lethe/` with read-only permissions).
10. Chromium e2e tests (5) against the production build.

Problems and how they were solved:

- **Help overlay blocked every click.** Its `display: flex` overrode the `hidden`
  attribute. Fixed with a global `[hidden] { display: none !important; }`.
- **pdf.js couldn't load its standard fonts inside its worker** (`document` is
  undefined there). Fixed with `useWorkerFetch: true` and `PDFWorker.create({ port })`.
- **The fixed 15% inset for removing marked text** either missed text on tight lines or
  took text from neighbouring lines. Replaced with a band that adjusts to each line.
- **Hidden layers** are removed when the PDF is opened rather than in the later
  clean-up, so what you see is what gets checked.
- Several test-harness fixes: ESM `__dirname` in Playwright, an ambiguous "Open"
  button selector (`exact: true`), and the deliberate example.com CSP check moved after
  the assertion that the app itself trips no CSP rule.

All 11 departures from the spec are listed in `NOTES.md`.

### 2. Repo and publishing, commits `ffd76d0`, `eef98b3`

- Private GitHub repo `snowleopard-spec/lethe` created by the owner; pushed over SSH.
  The spike's copied pdf.js files (22 MB) are kept out of git.
- `npm run publish-local` run for real: 204 files to `/Users/Shared/lethe/`, folders
  755, files 644.
- `serve.py` tested under the Mac's built-in Python 3.9.
- `SETUP.md` written for the main account (clone, review and copy `serve.py`, launch
  agent, install as an app, first redaction). Now superseded by Spec B; never run.

### 3. Structure-check fix, commit `c84338e`

From the owner's brief `/Users/Shared/lethe-fix-structure-walk.md`.

- **Problem:** check C treated an indirect object under an allowed key that had no rule
  of its own (`/Widths`, `/W`, `/Length`, …) as unreachable, so valid PDFs failed. The
  same bug hit DeviceN `/Process` and `/MixingHints` and font `/Style`.
- **Fix:** keys without a rule are walked as plain data (anything they point to counts
  as reached; a dictionary or stream hidden there fails). DeviceN and Style
  sub-dictionaries got their own rules.
- Tests: fixtures 28–30 and `tests/unit/structure.test.ts` (6 positive, 4 negative).
  With the old code all 11 new normal-mode cases fail; with the fix they pass.
  102/102 tests, 5/5 e2e. Republished.
- Side finding, not changed: MuPDF's generated test font reads the hyphen back as a
  soft hyphen, so Find for `SECRET-7Q4X` in that font returns no match (shown as no
  match, never silently missed). Recorded in `NOTES.md`.

### 4. Spec B reviews, commits `a368d64`, `20b4df3`

- First review: network guarantee narrowed to "no *direct* network access", two-way
  network check, copy-then-check on the main account, CDHash instead of an archive
  hash, and more.
- Second review, with web research: blob downloads are a known WKWebView bug (so a
  fallback order was planned), ad-hoc signatures have no stable identity across
  builds, embedded WebDriver plugins do work on macOS, phases renamed P0–P4, more
  network probes, app identifier `com.lethe.app`, version stamp in the help dialog.
- Signing decision: start ad-hoc; the self-signed certificate is deferred until after
  the build and added only if updates bring up prompts.

### 5. Spec B P0 spike (uncommitted)

Set-up: Rust 1.100.1 via rustup; `@tauri-apps/cli` 2.13.1 as a dev dependency;
Playwright WebKit. Spike in `spike/tauri/`: a Tauri wrapper around a copy of `dist/`
plus `driver.js`, which drives a whole session by itself (network probes → open
`01-plain.pdf` → mark → redact → save three ways → navigation probes) and reports by
navigating to marker addresses that `main.rs` prints. `prep.sh` builds variants with
and without the CSP and network permission; `run.sh` runs the sandboxed app from
Terminal and prints the report.

Results:

- **Without `network.client` nothing loads.** The window opens but WKWebView never
  starts any navigation, not even `about:blank`. Not specific to Tauri's `tauri://`
  scheme. This was the spec's stop condition.
  - **Resolution:** the owner accepted `network.client`; network blocking moves into
    the app (SPEC_B B3, fourth pass).
- **Worker CSP gap.** With network permission and the CSP, page `fetch`, `<img>` and
  `WebSocket` were blocked, but a `fetch()` from a worker reached example.com. Tauri
  sends the CSP header only with HTML, and workers take their policy from their own
  script's response.
  - **Resolution:** `on_web_resource_request` in `main.rs` puts the CSP on every
    response. Re-run: every probe blocked, redaction still Verified. Written into
    SPEC_B B3 and B4.3, and B6.3 now probes a nested worker too.
- **Saving works with the existing blob link** (the feared WebKit bug didn't
  reproduce); `data:` links up to 40 MB also work. `on_download` sends files to
  `~/Downloads` without overwriting.
- `window.open`, `target=_blank` and `location.href` to outside addresses are blocked
  by `on_new_window` and `on_navigation`.
- The hardened runtime needs no `cs.allow-jit`.
- The probes can see a leak: in a build without the CSP, page and worker `fetch` and a
  `WebSocket` got through.

Problems in the tooling, and fixes:

- **`log` in zsh is a built-in,** so `log show` failed; use `/usr/bin/log`. Even then
  the system log can't be read from Claude Code's shell ("Operation not permitted"),
  and `screencapture` can't capture the screen. Workaround: the page reports progress
  by navigating to `/__log?…` addresses that `main.rs` prints, and `on_page_load`
  logs page events.
- **No `timeout` command on macOS:** `run.sh` uses a background process and a polling
  loop.
- **`cargo` not on the PATH** in shells opened before the install: `. ~/.cargo/env`.
- **Tauri rejects `data:` start URLs** without an extra feature; tested with
  `about:blank` instead.
- Test downloads written to `~/Downloads` were deleted after each run.

Still open from P0, to be done during P1–P4: signing and update behaviour, B4.6 under
Playwright WebKit, and the main-account Gatekeeper check.
