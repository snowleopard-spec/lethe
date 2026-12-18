# Lethe — build notes

Decisions, library versions, licences, Phase 0 results and every deviation from `SPEC.md`.

## Phase 0: feasibility spike (2026-12-15)

Spike scripts live in `spike/` (throwaway; not part of the build). All items passed, so the build went ahead.

| Item | Node | Web Worker under §8 CSP | Notes |
|---|---|---|---|
| MuPDF.js loads, renders, extracts text | ✅ | ✅ | Module worker; wasm via `new URL(..., import.meta.url)`. |
| pdf.js extracts text | ✅ (legacy build) | ✅ | Inside our worker, pdf.js must get an explicit nested `Worker` as its `port`. Without it pdf.js falls back to a "fake worker" that installs its own `onmessage` on our worker's global and hijacks the channel. |
| PDFium (WebAssembly) extracts text and renders | ✅ | ✅ | `@hyzyla/pdfium` (see below). |
| No external requests, no CSP violations | n/a | ✅ | Checked with Playwright against `serve/serve.py` (header) plus the meta tag. |
| MuPDF bake/flatten | ✅ | | `PDFDocument.bake(annots, widgets)`; a filled form value becomes page text. |
| Redaction options | ✅ | | `applyRedactions(blackBoxes, REDACT_IMAGE_PIXELS, REDACT_LINE_ART_REMOVE_IF_COVERED, REDACT_TEXT_REMOVE)`. |
| Save options | ✅ | | `saveToBuffer("garbage=4,compress,...")`: full rewrite. |
| Tracing device (B3) | ✅ | | `new mupdf.Device({ fillPath, strokePath, ... })` + `Path.walk()`. |
| Decode an image from a file (B2) | ✅ | | A custom device's `fillImage(image, ctm)` gives the decoded `Image` and its placement; `Image.toPixmap()`. |
| New document from page images (§6.6) | ✅ | | `new PDFDocument()`, `addImage(new Image(pixmap))`, `addPage`, `insertPage`. Images are written with `/FlateDecode`. |

Worker gotcha: a module worker with top-level `await` (MuPDF loads its wasm that way) drops messages that arrive before its `onmessage` is set. Every worker therefore posts a ready message first, and the client waits for it (`src/workers/rpc.ts`).

### MuPDF behaviour found during the spike (relied on by the design)

- **Glyph overlap:** `REDACT_TEXT_REMOVE` removes a glyph whose box only partly overlaps the redaction area (as §6.3 requires).
- **Image blanking colour:** covered pixels of an RGB image are set to **white (255,255,255)**, not black. Check B2 therefore tests for *uniform* colour, as the spec says, not for a particular colour.
- **Switched-off layers:** MuPDF text extraction already skips content in an OFF optional-content group, but the content stays in the file. pdf.js and PDFium may read it.
- **`sanitize` save option:** keeps hidden-layer content, keeps `ActualText` strings and does not prune unused resources. So Lethe rewrites content streams itself (`src/pdf/content.ts`), see "Deviations".

## Libraries

| Package | Version | Licence | Use |
|---|---|---|---|
| `mupdf` (MuPDF.js, Artifex) | 1.28.6 | AGPL-3.0 (personal use) | Redaction engine, rendering, checks B–E |
| `pdfjs-dist` (Mozilla) | 6.5.438 | Apache-2.0 | Verification engine 2 (text) |
| `@hyzyla/pdfium` | 3.0.1 | MIT (wrapper); PDFium itself BSD-3-Clause / Apache-2.0 | Verification engine 3 (text + rendering for B1) |
| `pdf-lib` (dev only) | 1.17.1 | MIT | Fixture generation only |
| `@pdf-lib/fontkit` (dev only) | 1.1.1 | MIT | Embedding TrueType fonts in fixtures |
| `@fontsource/inter` | 5.3.2 | OFL-1.1 | Inter 400/500/600 woff2, copied into `public/fonts/` (self-hosted; no font CDN) |
| `vite` (dev) | 8.4.4 | MIT | Build |
| `vitest` (dev) | 5.1.2 | MIT | Unit and integration tests |
| `@playwright/test` (dev) | 1.66.0 | Apache-2.0 | e2e tests (Chromium headless shell) |
| `typescript` (dev) | 7.0.2 | Apache-2.0 | Strict type checking (`tsc -p .`) |
| Icons | n/a | ISC (Lucide) | Hand-copied Lucide-style SVG paths in `src/ui/dom.ts`; no icon package |

Runtime: Node 24.14, npm 11.9. pdf.js `cmaps/` and `standard_fonts/` are copied from `pdfjs-dist` into `public/pdfjs/`.

### PDFium build choice

`@hyzyla/pdfium` (github.com/hyzyla/pdfium): maintained (last publish 2026-12-03), MIT, ships `pdfium.wasm` as a separate file loadable with `wasmUrl` (browser) or `wasmBinary` (Node), high-level `page.getText()` and `page.render()`. The alternative `@embedpdf/pdfium` (MIT, 2.15.1) was also tested; it exposes raw `FPDF*` calls only, so it needs more glue for the same result. It is not used. Do not import `@hyzyla/pdfium/browser/cdn`: that variant loads the wasm from a CDN.

## MuPDF.js quirks found while building (all handled in code)

- `PDFObject.isStream()` is true only on the **indirect reference**, not on the resolved dictionary. Iterate references (`allObjects`) and test them.
- The shared `PDFObject.Null` crashes on `resolve()`, `get()` and `forEach()`. `src/engines/mupdf/util.ts` patches those prototype methods once to be null-safe.
- After the first object edit, `getTrailer()` returns a fresh copy: an old trailer handle silently loses edits (for example, deleting `/Info`). Always re-fetch the trailer before editing it.
- Calling `needsPassword()` **after** `authenticatePassword()` resets decryption, and streams then read back empty. Lethe checks `needsPassword()` once, before authenticating, and reads "encrypted" from the trailer's `/Encrypt`.
- The `decrypt` save option is deprecated; `encrypt=none` is used.
- A brand-new `PDFDocument` puts `/Info` (with a Producer) into the catalog. The Maximum-mode writer strips the catalog to an allowlist.
- Fill paths are implicitly closed (`m l l l f` with no `h`). B3 closes fills before classifying them, otherwise MuPDF's own black box looked like an open polyline.
- "Fully covered" line art (`LINE_ART_REMOVE_IF_COVERED`) uses stroke bounds including miter expansion, so a box must clear a stroke by its miter, not just its width.
- Glyph boxes used for text redaction come from the font bbox (taller than the visible glyph). That is why text marks use a narrowed removal band (below).
- pdf.js 6.x: no `isEvalSupported` option (the build contains no `eval`); `loadingTask.destroy()` frees a document. Inside a worker, `useWorkerFetch: true` is needed, or the font/CMap loader touches `document` and fails.
- pdf.js's TypeScript types declare `new PDFWorker({ port })` with `port?: null`; `PDFWorker.create({ port })` is typed correctly and used instead.

## Deviations from SPEC.md

1. **Hidden layers are removed at flatten time (§6.1), not at the clean-up stage (§6.4).** Content in OFF optional-content groups (page content, Form XObjects, tiling patterns) is dropped while rewriting content streams, and `BDC /OC …` becomes `BMC` (`DP` becomes `MP`). Doing it first means every later check runs on what is visible. The panel shows a notice when anything was removed.
2. **Text-mark removal band is adaptive, not a fixed 15 % inset.** The spec's fixed inset either missed tight lines or clipped neighbours in dense text (fixture 23). For each text mark, the vertical band is fitted to the centres of the marked characters with a minimum of 20 % of the line height and a 3 % margin (`adaptiveRemoval`, `src/model/regions.ts`). Without char data it falls back to the spec's 15 % inset.
3. **Two-pass redaction.** Pass 1 removes text using the narrowed removal geometry only. Pass 2 uses the full box: image pixels, covered line art and the black boxes, with text untouched. This keeps text removal tight while images and drawings are judged against the visible box.
4. **B3 "simple path" is a bit wider.** A path made of several subpaths still counts as simple if every subpath is an axis-aligned rectangle or a straight line (for example, a table grid drawn as one path).
5. **Text-under-area needles with U+FFFD are skipped.** Words that the engines can only decode as replacement characters (fixture 03, a font without a ToUnicode map) are not added to the search list, because they would match unrelated unmapped text. The pixel and structure checks still cover them.
6. **Text-under-area coverage rule.** For words found under a box (not typed by the user), 0 engines able to read them is OK, because there is no text to leak. If exactly 1 engine reads them and it still finds them afterwards, the gate fails. The per-mark "verifying engine" rule of §7 A applies unchanged to text marks.
7. **Check C strips catalog, Pages and page dictionaries by allowlist** (keep only known-safe keys) rather than by denylist, and applies a denylist everywhere for `Metadata`, `PieceInfo`, `OC`, `StructParent(s)`, `AF`, `LastModified`, `Annots`, `AA` and `Thumb`.
8. **JPEG cleaning** removes `COM`, `APP1`, `APP3–APP13` and `APP15` segments (EXIF, XMP, IPTC/Photoshop, comments). It keeps `APP0` (JFIF), `APP2` (ICC profile) and `APP14` (Adobe colour transform), which are needed to decode correctly. Check C fails on any remaining `APP1`/`APP13`.
9. **CSP in development.** `npm run dev` strips the CSP meta tag (Vite's hot reload injects inline styles). The production build and `serve.py` always carry it, and the e2e tests run against the build under `serve.py`.
10. **Workers are terminated per document.** Opening another PDF terminates all three workers and starts new ones, so no state of the previous document survives in engine memory.
11. **Fixture 24 (vector signature) test box.** The test's "box fully covering" case uses a box about 30 pt wider than the curve on each side, because of the miter rule above. The small-box case fails the gate with the B3 message as intended.

## Check C walk: data keys and typed sub-dictionaries (2026-12-16)

Found on the main account with a real PDF (normal mode failed with `object N: unreachable leftover object`; Maximum mode passed). Diagnosis and fix brief: `/Users/Shared/lethe-fix-structure-walk.md`.

- **Bug:** the rule-3 walk only followed keys with a child rule. An allowed key without one (font `/Widths`, CID `/W`, stream `/Length`, …) whose value was an **indirect** object never marked that object reached, so a legitimate, in-use object was reported as a leftover. MuPDF's own `addFont()` writes `/W` indirectly, and Word, pdfTeX and print-to-PDF often write `/Widths` that way.
- **Fix:** an allowed key with no child rule is walked as plain data (`Walker.visitData`). Indirect objects inside it are reached, but a dictionary or stream found there fails (`dictionary or stream under a data key`), so nothing can hide under a data key.
- **Same bug, one level down:** the old `skip-dict` targets (`/Style`, DeviceN `/Process`, `/MixingHints`) only marked the top object, so an indirect `/Process /ColorSpace` (common in print PDFs) also showed as a leftover. These are now typed kinds with their own allowlists: `fontstyle` (`Panose`), `devicenprocess` (`ColorSpace`, `Components`), `mixinghints` (`Solidities`, `PrintingOrder`, `DotGain`). `/Solidities` is a name-keyed dictionary of numbers (`datadict` rule); `/DotGain` maps colorants to functions. An indirect `/Producer` in `/Info` is now reached too, and `/DecodeParms` has a rule on `lookup`, `jbig2globals` and `halftone` streams.
- **Tests:** fixtures 28 (simple font, indirect `/Widths`), 29 (CID font as `addFont()` writes it) and 30 (DeviceN with indirect `/Process` parts), in both modes. `tests/unit/structure.test.ts` has 6 positive cases and 4 that must still fail: a genuine orphan, a dictionary under `/Widths`, a stream nested in an array under a data key, and an unknown key in `/Process`. All 11 new normal-mode cases fail with the old walk and pass with the fix.
- **Side finding (not changed):** for fixture 29's font, MuPDF's generated ToUnicode maps the hyphen glyph to U+00AD, which normalisation drops (§6.2), so *Find* for `SECRET-7Q4X` finds nothing in that font. This fails visibly ("No matches"), not silently. Real producers normally map the hyphen to U+002D, so the fixture keeps the secret in Helvetica.

## Verification status (2026-12-15)

| Check | Result |
|---|---|
| `tsc -p .` (strict) | clean |
| `npm test` (Vitest: unit, all 30 fixtures in normal and Maximum mode, 11 negative tests, structure-walk tests) | 102/102 pass (2026-12-16) |
| `npm run e2e` (Playwright, built app under `serve.py`) | 5/5 pass: full session with 0 external requests and 0 CSP violations; deliberate `fetch('https://example.com')` blocked; no needle in localStorage, sessionStorage, IndexedDB or Cache Storage; 0 service workers; original byte-identical; failing gate shows NOT SAVED with no Download; encrypted PDF with password → unencrypted output; Maximum mode → `_redacted_max.pdf` with no text |
| `publish-local.sh` | aborts on a failing test (exit 1, nothing published); aborts on a missing CSP meta tag (nothing published); normal run publishes with dirs 755, files 644 |
| §13.2 Acrobat Reader / Preview | **owner to confirm once** |

## Spec B, P0 spike (2026-12-16): stopped at the B3.1 stop condition

Spike: `spike/tauri/` (throwaway). Tauri 2.13.1 (tauri-cli 2.13.1, wry 0.58.2), Rust
1.100.1, macOS 27.0.1, ad-hoc signed, hardened runtime, `incognito: true`. The spike
wraps the current `dist/` plus a self-driving script (`driver.js`) that runs the B6.3
network probes, opens `01-plain.pdf`, marks `SECRET-7Q4X`, redacts, saves (blob link,
`data:` link, a 40 MB `data:` link), then tries `window.open`, a `target=_blank`
link and a top-level navigation. It reports through navigations that `main.rs` prints.
It was run from Terminal (`Contents/MacOS/lethe-spike`), so the sandbox was active
(HOME = `~/Library/Containers/com.lethe.spike/Data`).

**Result: the app does not work without `com.apple.security.network.client`.**

| Build | Permissions | What happened |
|---|---|---|
| A | B3.1 exactly, CSP on | Window opens; the web view never starts a navigation. No navigation, page-load or script event in 280 s. |
| B | B3.1 exactly, no CSP | Same as A. |
| B, start page `about:blank` | B3.1 exactly | Same: not even `about:blank` starts loading. |
| Control | B3.1 + `network.client` | Everything works (below). |

- The failure is not specific to Tauri's `tauri://` scheme or to `file://`: with no
  network permission, WKWebView never begins *any* navigation, so the scheme question in
  B3.1 doesn't arise. No error reaches the app; the system log couldn't be read from
  this shell (`log show`: "Operation not permitted"), so there is no WebKit message to
  quote. The likely cause is that every WKWebView load goes through WebKit's Networking
  process, which a sandboxed app without `network.client` can't use.
- Control build (with `network.client`), for reference:
  - all assets, module workers, the nested pdf.js worker, both wasm engines and
    worker fetches load from `tauri://localhost`; `01-plain.pdf` reaches **Verified**
    in about 0.4 s; `freezePrototype: true` broke nothing;
  - saving: the **blob link works** (WebKit bug 216918 did not reproduce), and so do a
    `data:` link and a 40 MB `data:` link; `on_download` puts them in `~/Downloads`
    (the container's `Downloads` is a link to the real one); the saved file has no
    needle;
  - network probes: page `fetch` and worker `fetch` **LOADED**, `WebSocket` **OPEN**
    (no CSP in that build), so the probe detects a leak when one is possible;
  - `window.open`, the `target=_blank` link and `location.href` to example.com were
    all blocked by `on_new_window` / `on_navigation`.
- Not reached, because of the stop: JIT check in a working no-network build, the B7
  Gatekeeper and update checks on the main account, B4.6 under Playwright WebKit.

### P0 follow-up: network permission accepted; worker CSP gap (2026-12-16)

Owner's decision: accept `network.client` and block the network in the app (SPEC_B B3).
A further run, with `network.client` **and** the real CSP (Tauri config + meta tag):

- page `fetch`, `<img>` and `WebSocket` were blocked, **but `fetch()` from a worker
  reached example.com.** Cause: Tauri adds the `Content-Security-Policy` header only to
  HTML responses (`tauri-2.13.1/src/protocol/tauri.rs`, `asset.csp_header`), and a
  worker takes its policy from its own script's response, so worker scripts ran with
  no CSP. The PDF engines run in workers, so this was a real leak path.
- **Fix:** `on_web_resource_request` in `main.rs` sets one fixed policy (the meta policy
  plus `frame-ancestors 'none'`) on every response. Re-run: page `fetch`, worker
  `fetch`, `<img>` and `WebSocket` all blocked; `01-plain.pdf` still reaches Verified
  (all four workers and both wasm files load under the policy); blob and `data:`
  downloads still work; `window.open`, `target=_blank` and `location.href` still
  blocked.

## Spec B as built (P1–P4, 2026-12-16)

**Versions:** Tauri 2.13.1, tauri-build 2.8.1, tauri-cli 2.13.1, wry 0.58.2, Rust
1.100.1 (stable, rustup minimal profile), Playwright 1.66 with WebKit 27.2, macOS
27.0.1. `src-tauri/Cargo.lock` is committed; builds use `--locked`.

**Permissions** (`src-tauri/Entitlements.plist`, checked by
`scripts/check-entitlements.sh` on every publish and by `tests/unit/csp.test.ts`):
`app-sandbox`, `network.client`, `files.user-selected.read-only`,
`files.downloads.read-write`. Hardened runtime on, no `cs.*` exceptions.

**Capabilities:** none (`app.security.capabilities: []`, no `capabilities/` folder).
The app has no Tauri commands and no plugins, so the page can't call into Rust at all.

**CSP served on every response** (set by `main.rs`, replacing Tauri's HTML-only header,
which would also have added Tauri's IPC origin):

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

**Signing:** ad-hoc (`signingIdentity: "-"`). The spike ran six differently signed
builds against one container on `pygolab` with no stall, so no blocking prompt appeared
there; the main-account update check (SETUP.md) is still open.

**`main.rs`** (79 lines): CSP on every response, navigation only to
`tauri://localhost`, new windows refused, downloads only from `blob:tauri://localhost/`
and `data:`, saved to `~/Downloads/<name>` with ` (n)` instead of overwriting.
`incognito: true`, `disable_drag_drop_handler()`. Debug builds only: the `/__probe`
report handler and the `LETHE_PROBE_NO_CSP` switch for the control run. Unit tests in
`src-tauri/src/tests.rs`.

Departures from SPEC_B, and choices it left open:

- **Version stamp:** the commit is shown in the help dialog (`0.2.0+<sha>`, plus
  `.dirty` for uncommitted builds) through a Vite `define`. The bundle's
  `CFBundleShortVersionString` / `CFBundleVersion` stay plain `0.2.0` (from
  `package.json`), because macOS expects numeric versions there.
- **Executable name:** `mainBinaryName: "Lethe"`, so the bundle's one executable is
  `Contents/MacOS/Lethe` as B7 expects (Tauri's default would be `lethe`).
- **The probe is web code built only in Vite's `probe` mode** (`npm run build:probe`);
  `import.meta.env.MODE` is a build-time constant, so the release build has none of it.
  `publish-local.sh` greps the release `dist/` for it.
- **The window is created in `main.rs`,** not in `tauri.conf.json` (`app.windows: []`),
  because the navigation, new-window, download and response hooks are builder methods.
- **No WebKit-specific fixes** were needed: all e2e tests passed under WebKit first time.
- **No document traces on disk:** after the spike's full sessions, its container
  (`~/Library/Containers/com.lethe.spike`) held no needle, PDF, image or web storage,
  and there was no *Saved Application State* entry (B10).
- **Homebrew Python 3.15.1's HTTP server hangs** (the socket stays in CLOSED state,
  never listening); the e2e server now runs on `/usr/bin/python3` (3.9.6).

## Feedback round 1 (2026-12-17)

From the main account's first use (`/Users/Shared/Lethe-Feedback.md`):

- **Drag highlight and lost selections:** the text tool waited for the page's words
  from the MuPDF worker (queued behind page rendering) before tracking the drag, so
  there was no highlight until release, and a quick drag could be lost entirely
  (reproduced in WebKit). Now the drag is tracked from `pointerdown`; words are
  prefetched after each page render; late words are resolved against the recorded
  positions. A new text mark that overlaps existing text marks replaces them (it used
  to be ignored silently); overlapping a box mark shows a message.
- **Side panel growing:** a flex item's minimum width followed long unbroken text
  (quoted text in a failure message). Fixed width 320 px and `overflow-wrap: anywhere`.
- **Automatic diagnostic log:** `src/log.ts` → the `log_append` command →
  `~/Library/Containers/com.lethe.app/Data/Library/Logs/Lethe/lethe.log`. Events:
  start, read-file, workers-start, open/opened, render, words, words-late, find, mark,
  apply, mark-geometry, step (per gate step, ms), gate, gate-detail (check, page,
  engine, region, scrubbed message), layout (text-line boxes near failure regions),
  download, back-to-editing, errors. Transport: `send-logs.sh` (main account) →
  `/Users/Shared/Lethe-logs/` → `npm run logs` (pygolab).
- **Not yet addressed, waiting for logs:** slowness (likely suspects: check E renders
  every page twice at 2×, including pages without marks; the three engines load one
  after another; workers restart on every open) and over-removal of neighbouring text
  (the screenshot's check E failure).

## Feedback round 2: first log (2026-12-17)

The first log from the main account (`/Users/Shared/Lethe-logs/20261217-212242-lethe.log`,
one 1-page A4 document, three runs, all NOT SAVED by check E) showed every failure on the
line of one mark: the 20 characters right after the mark (x 403–535, mark ending at 401)
"removed", plus five glyph-sized pixel changes along the same line.

**Cause: two MuPDF 1.28.6 redaction bugs ("TJ shift").** Reproduced with synthetic PDFs
and MuPDF alone. When glyphs are removed from inside a `TJ` array, MuPDF writes a spacing
number in their place that is wrong: (1) short by the width of the last removed glyph
when more glyphs follow in the same string (e.g. −5725 instead of −6225 after removing
"John Q Public"), and (2) multiplied by the square of the horizontal scaling (`Tz`)
(0.81× at 90 %). The rest of the line moves left, so check E sees it as removed and
changed. `Tj` text, and marks covering whole `TJ` elements without `Tz`, are correct.
Most PDF producers write kerned text as `TJ`, which is why this hit real documents.
mupdf 1.28.6 is the newest release.

**Workaround** (`src/pdf/tj.ts`, called from `applyRegions` on each marked page before
text removal): every `TJ` in the page content and the form XObjects it uses is rewritten
as one `Tj` per character code, with each spacing number as its own `[n] TJ`. Renders
identically; MuPDF removes `Tj` glyphs correctly, including with `Tc`, `Tw`, `Tz` and
following `T*` lines (checked). Code length per font: 1 byte for simple fonts, 2 for
`Identity-H/V` Type0 fonts; other CMaps are left alone (the gate still checks them).
Fixtures 31 (kerned TJ), 32 (TJ + `Tz`/`Tc`/`Tw`), 33 (two-byte font in TJ), in both
modes; negative tests show 31 and 32 fail check E without the workaround.

**MuPDF side effect found on the way:** calling `resolve()` on an image XObject
reference while walking the page's resources changed the result of the later image
redaction (the negative test "image pixels not blanked" stopped failing). The walk now
reads through the reference (`ref.get('Subtype')`) and never resolves images.

**Highlight still not following the cursor** (owner, same day): the round-1 fix tracked
the drag from the first movement, but the selection still snapped to whole words and
only moved while the pointer was over a word. The text tool now selects characters
(`MupdfEngine.charsOn`), picks the nearest text line (vertical distance first) and the
character under the pointer, or the line's first/last character beyond its ends. The
preview is drawn as the mark will be. A mark is the selected characters with spaces
trimmed, one quad per line.

**First-run delay:** the first Redact & verify took 2.3 s but its steps only 0.2 s; the
rest was building the "before" counts, where pdf.js and PDFium extract the working copy's
text (pdf.js starts cold). Their page texts are now cached per document, warmed in the
background right after opening, and the three engines are asked in parallel.

## Feedback round 3: second log (2026-12-17)

Owner: "the cursor issue persists", "still having issues when I try to redact text",
"I don't like having to click Back to continue redacting". Log
`/Users/Shared/Lethe-logs/20261217-221619-lethe.log`, build `0.2.0+6503482`.

**TJ fix confirmed:** check E passed on every run (it failed on every run before).

**New failure, check B1 on PDFium only:** each multi-line mark near the right or bottom of
the A4 page failed with ~24 non-black pixels (one pixel row or column, e.g. "23 of 14582").
**Cause: the PDFium binding floors the page size in points before scaling** (595.276 ×
841.89 → 595 × 841, so a 2× bitmap is 1190 × 1682 instead of 1190.55 × 1683.78) and
squashes the page into it. B1 assumed exactly 2 px per point, so near the far edges its
1-pixel inset landed on the black box's anti-aliased edge. The redaction was right; the
measurement was off. Fix: PDFium's B1 uses the real scale per axis (bitmap size ÷
`getOriginalSize()`, swapped for rotated pages); `Raster` gained optional `sx`/`sy`.
Fixture 34 (exact-A4 page, secret near the bottom right) fails without the fix.

**"The highlight does not track the cursor":** the tracking was right (the round-2 e2e
test passed) but the drag highlight was `rgba(237,237,239,0.16)` on a `#FAFAF7` page,
i.e. invisible: you saw nothing until release. Now `rgba(255,92,77,0.32)`. New e2e test
compares a screenshot pixel before and during a drag (fails with the old colour).

**No more "Back to editing":** the page stays editable on a result (passed or failed).
Any change to the marks discards the result (and its output, so a stale file can never be
downloaded) and returns to the marks list. The result panel keeps an optional "Edit
marks" button for removing marks from the list. Deviates from SPEC.md §5 (lines 111,
173–174), at the owner's request.

## Feedback round 4: no marked text in the side panel (2026-12-17)

Owner: the side panel repeated the redacted text verbatim; not wanted. Marks are now
labelled "Text · N characters[, M lines]" or "Box", with the page; the Verified report's
per-mark coverage uses the same label, and so does the remove button's accessible name.
The text is still kept in memory (Find's "Mark all?" uses it) but never shown. Deviates
from SPEC.md §5, which listed marks by their text. New e2e test: the panel never contains
the secret, before or after redaction. (One unrelated WebKit run timed out waiting for a
download in the full-session test; it passed alone and on a full rerun.)

## Spec C: library facts relied on (2026-12-18)

- **MuPDF `/ID` across saves:** a save keeps the first element of the trailer's `/ID` and
  writes a new second element every time. `cleanStage` sets a fresh random `/ID` before its
  first save and relies on the first element surviving the prune saves (checked in a scratch
  test; both elements still differ from the original's).
- **No copy needed before opening:** `new mupdf.PDFDocument(bytes)` copies `bytes` into a
  MuPDF `Buffer` (`Document.openDocument`), and `@hyzyla/pdfium`'s `loadDocument` copies into
  its own heap (`malloc` + `HEAPU8.set`). pdf.js is the exception: it transfers the buffer to
  its worker, so `PdfjsEngine` still passes `bytes.slice()`.
- **`Buffer.asUint8Array()`** is a view into MuPDF's heap: valid only until the next MuPDF
  allocation or the buffer's `destroy()`. `withStream` uses it inside a callback and frees it.
- **Worker calls copy their arguments** (structured clone, no transfer list in `connect()`);
  `local()` copies `Uint8Array` arguments to match in Node.
- **pointermove is per frame already** in Chromium and WebKit: an extra
  `requestAnimationFrame` throttle only delayed the drag highlight by a frame and broke two
  e2e tests that read it right after a move (dropped from C6).
