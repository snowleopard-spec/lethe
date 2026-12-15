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

## Verification status (2026-12-15)

| Check | Result |
|---|---|
| `tsc -p .` (strict) | clean |
| `npm test` (Vitest: unit, all 27 fixtures in normal and Maximum mode, 11 negative tests) | 86/86 pass, ~14 s |
| `npm run e2e` (Playwright, built app under `serve.py`) | 5/5 pass: full session with 0 external requests and 0 CSP violations; deliberate `fetch('https://example.com')` blocked; no needle in localStorage, sessionStorage, IndexedDB or Cache Storage; 0 service workers; original byte-identical; failing gate shows NOT SAVED with no Download; encrypted PDF with password → unencrypted output; Maximum mode → `_redacted_max.pdf` with no text |
| `publish-local.sh` | aborts on a failing test (exit 1, nothing published); aborts on a missing CSP meta tag (nothing published); normal run publishes with dirs 755, files 644 |
| §13.2 Acrobat Reader / Preview | **owner to confirm once** |
