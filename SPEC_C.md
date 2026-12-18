# Lethe — Spec C: speed and memory

For: the LLM (or person) implementing these changes in `lethe/`. Written 2026-12-18
against commit `40e6fea` (build `0.2.0+16af901`). This amends nothing in `SPEC.md` or
`SPEC_B.md`: the redaction pipeline, the verification gate and the security model stay
exactly as they are. Spec C only makes the same work cheaper.

Read first: `PROGRESS.md` (current state), `NOTES.md` (library quirks), `SPEC.md` §5.2,
§6 and §7.

---

## C0. Rules for every change in this spec

1. **The gate must not get weaker.** Every check must return the same pass/fail result
   and the same `GateDetail` list (same messages, same order within a check) as before,
   for every input. A change that would alter a threshold, skip a page, lower a render
   scale or drop a check is out of scope: stop and ask the owner.
2. **Same output bytes** from the pipeline for the same input, except the random `/ID`,
   unless an item says otherwise (only C5.3 may change them, and it says how to check).
3. **Privacy rules are unchanged** (`SPEC.md` §5.2, `src/log.ts` header): new log lines
   carry numbers only (timings, counts, sizes, page numbers). No document text, file
   names or search terms, in logs or anywhere outside worker and JS memory.
4. **One item, one commit**, in the order of C9. After each: `npm run typecheck`,
   `npm test`, `cargo test` in `src-tauri`, `npm run e2e` (128, 5 and 28 tests at the
   last full run, `PROGRESS.md` log §15). All must pass before the next item.
5. **Where an item says "differential test"**: keep a copy of the old function inside
   the test file as the reference, and assert the new function returns deep-equal
   results on the fixtures plus generated inputs. These tests stay in the suite.
6. **Update `PROGRESS.md` in the same commit** as each item (step log entry with what
   was done, problems hit, before/after timings; rewrite Current state and Next steps).
7. Do not publish (`npm run publish-local`) as part of this spec. The owner decides
   when.

## C1. What was measured

Sources: the six owner logs in `/Users/Shared/Lethe-logs/` (22 Redact & verify runs),
and a Node benchmark on a generated 35-page text PDF (about 4,200 characters a page).

**Where a run's time goes (owner logs, milliseconds):**

| Document | search-list | redact + clean | text ×3 | pixels | structure | unchanged (E) | total |
|---|---|---|---|---|---|---|---|
| 35 pages, 0.7 MB, 3 marks | 221 | 76 | 331 | 60 | 43 | 1,510 | 2,438 |
| 19 pages, 1.0 MB, 5 marks | 151 | 61 | 109 | 154 | 25 | 912 | 1,537 |
| 17 pages, 184.5 MB, 2 marks | 101 | 3,789 | 8,359 | 175 | 13,317 | 11,257 | 39,088 |

**How it scales with marks (Node benchmark, 35 pages, marks that share one text, as
Find & mark all produces):**

| Marks | `searchList` (worker) | `unmarkedDuplicates` (worker, after every mark change) | "before" counts (UI thread) | Check A counting (UI thread) |
|---|---|---|---|---|
| 3 | 161 ms | 157 ms | 291 ms | 471 ms |
| 20 | 1,033 ms | 1,039 ms | 1,888 ms | 2,811 ms |
| 60 | 2,988 ms | 2,862 ms | 5,247 ms | 7,897 ms |

**Check E, per page (Node benchmark, A4 at 2×, two identical renders):**
`bigDiffRegions` 24 ms; `renderPage` about 1 ms on a text page; `pageChars` 0.2 ms.
Check E on 35 unchanged pages: 1,764 ms. A plain byte comparison of the same two
renders: 7 ms.

**Check C, raw scan:** `bytesToLatin1` on 40 MB takes 884 ms, so about 4 s on the
184 MB file before the regular expression runs, and it builds a string as long as the
file.

Conclusions the items below act on:

- Text counting is repeated per mark and per engine: every count normalises every page
  again. Cost grows with marks × pages and a large share runs on the UI thread, which
  freezes. (C2)
- Check E spends its time in one JavaScript pixel loop over pages that did not change.
  (C3)
- On very large files, Check C's raw scan and whole-file copies dominate. (C4, C5)
- The page bitmap is re-rendered on every mark change, although it has not changed.
  (C6)

## C2. Normalise each page once; count each needle once

**Problem.** `MupdfEngine.searchList` and `unmarkedDuplicates`
(`src/engines/mupdf/engine.ts`) call `markedAndTotal` once per mark. Each call runs
`mappedFromChars` on every page, then `haystackVariants` on every page (in
`countInPages`), then again for marked pages (in `matchSources`). The UI thread does
the same through `countInTexts` in `buildSearchList` (`src/pipeline/run.ts`) and
`checkA` (`src/gate/gate.ts`): per search-list entry, per engine, every page is
normalised again. Marks with the same text repeat all of it.

**Change.**

1. `src/model/normalise.ts`: add a prepared form that holds the four haystack variants
   of each page, built once.

   ```ts
   export type PreparedPage = Mapped[];            // haystackVariants(page), index-aligned
   export function preparePage(m: Mapped): PreparedPage;
   export function prepareTexts(pages: string[]): PreparedPage[];   // normaliseMapped + preparePage
   export function countPrepared(pages: PreparedPage[], needle: string): CountResult;
   export function matchSourcesPrepared(page: PreparedPage, needle: string, variant: number): number[][];
   ```

   `countInPages`, `countInTexts` and `matchSources` stay, as thin wrappers over these,
   so existing callers and tests keep working.
2. `MupdfEngine`: a per-key cache `prepared: Map<string, PreparedPage[]>` (all pages of
   a key), filled on first use from `this.chars(key, p)`, and cleared in `drop(key)`
   and `clear()` together with `charCache`. `findAll`, `markedAndTotal` use it.
3. `markedAndTotal(key, needle, regions)` depends only on the needle and the full
   region list, not on the mark. In `searchList` and `unmarkedDuplicates`, compute it
   once per distinct needle (a `Map<string, { total, marked }>` local to the call) and
   reuse the result for every mark with that needle. Entries are still emitted per
   mark, in the same order, with the same values.
4. In `markedAndTotal`, index regions by page once (a `Map<number, MarkRegion[]>`)
   instead of `regions.filter` per page.
5. `buildSearchList`: `prepareTexts(pj)` and `prepareTexts(pf)` once each; count each
   distinct needle once per engine; fill every entry from that.
6. `checkA`: prepare each engine's `after` texts once at the top; keep a
   `Map<needle, number>` per engine. The loop over entries, the pushed details and
   their order do not change.
7. `checkStructure` rule 5 (`src/engines/mupdf/structure.ts`): prepare the strings
   once, then count each needle with `countPrepared`.
8. Optional, only after 1–7 are in and measured: an ASCII fast path inside
   `normaliseMapped`. A code unit below 0x80 whose neighbours on both sides are also
   below 0x80 (or the string's ends) is its own grapheme cluster and NFKC leaves it
   unchanged, so it can skip `Intl.Segmenter` and `normalize`; every other stretch
   (each non-ASCII run plus the one ASCII unit on each side of it) goes through the
   existing path. Needs a differential test on generated strings that mix ASCII,
   combining marks, CR LF, soft hyphens, zero-width characters and ligatures.

**Tests.**

- Differential test (rule C0.5) for `countPrepared` vs the old `countInPages`, and
  `matchSourcesPrepared` vs the old `matchSources`, over the text of all fixtures and
  a needle list that covers all four variants (plain, hyphen-joined, spaces stripped).
- An integration test: on the 35-page generated document below, `searchList` with 60
  same-text marks returns the same entries as with the old code path (reference kept in
  the test), and `searchList` with 60 marks takes less than 3× its time with 3 marks.
- Generated document for these tests (add to `tests/fixtures-src/generate.mjs` or build
  it in the test): 35 A4 pages, 60 lines a page of
  `Line <l> of page <p>: the quick brown fox jumps over the lazy dog again.`,
  Helvetica 10 pt.

**Expected.** At 60 same-text marks on 35 pages: search list about 3 s → under 0.2 s;
UI-thread counting about 13 s → under 0.3 s; each mark change about 2.9 s → under
0.2 s of worker time.

## C3. Check E: skip identical pixels quickly; reuse extracted text

**Problem.** `bigDiffRegions` (`src/gate/pixels.ts`) visits every pixel through a
closure and a channel loop, allocates a `width × height` array and scans it again,
even when the two renders are byte-identical. `checkE`
(`src/engines/mupdf/checks.ts`) also re-extracts the characters of both documents for
every page with `pageChars`, although `MupdfEngine` already holds them in `charCache`
(`working` from marking, `output` from Check A's `pageTexts`).

**Change.**

1. `bigDiffRegions`: when both rasters have the same `width`, `height` and `n`,
   compare row by row first (bytes of row `y` in `a` against the same row in `b`; use
   32-bit views over the aligned part, bytes for the remainder). Only rows that differ
   go through the existing per-pixel logic, unchanged. If no pixel is flagged, return
   `[]` without the flood-fill scan. This is exact: a pixel can only be flagged if it
   differs, and a differing pixel is in a differing row. `matchNear` still reads
   neighbouring rows as it does now. When the layouts differ (Check D compares RGB
   with grey), keep the current loop.
2. In the per-pixel logic, read channels directly instead of through the `px` closure,
   and compute row offsets once per row. No change of result.
3. `meanAbsDiff`: same row-equality skip (an identical row adds 0), and hoist the
   `n < 3` tests out of the inner loop.
4. `checkE` takes the characters from the caller: add two parameters
   `beforeChars: (page: number) => Char[]` and `afterChars: (page: number) => Char[]`;
   `MupdfEngine.checkE` passes `(p) => this.chars(beforeKey, p)` and
   `(p) => this.chars(afterKey, p)`.
5. Replace the two `byPage` helpers (`redact.ts`, `checks.ts`) that rebuild an array
   per element (`[...(m.get(k) ?? []), r]`) with one shared helper that pushes.

**Not allowed** (rule C0.1): skipping pages without marks, rendering below 2×, or
sampling pixels. Clean-up touches every page, so every page stays checked.

**Tests.** Differential test for `bigDiffRegions` and `meanAbsDiff`: random rasters
(RGB/RGB, RGB/grey, sizes not divisible by 4) with zero, one and many injected
differences, with and without a mask, `shift` 0 and 3: results deep-equal the old
functions. The existing `tests/unit/pixels.test.ts` and all negative tests pass
unchanged.

**Expected.** About 24 ms → about 2–3 ms per unchanged page; the 35-page run's
`unchanged` step about 1.5 s → about 0.3 s. Not known until measured: how much of the
11 s on the 184 MB file this removes, since those pages are large images and their
render time was not benchmarked. Log it (C8) before and after.

## C4. Check C: scan the raw bytes without building a string

**Problem.** `rawStructure` (`src/engines/mupdf/structure.ts`) converts the whole
output to a string (`bytesToLatin1`), runs a replace that produces a second string,
then two more regular expressions. On the 184 MB file the `structure` step took
13.3 s.

**Change.** Rewrite `rawStructure` as one pass over the `Uint8Array`, with the same
meaning as today's code:

- At a position where the bytes are `stream`, then an optional `\r`, then `\n`: find
  the next `endstream` after that newline. If there is one, jump to just after it
  (the body is skipped, as the replace does now). If there is none, move on one byte.
  Note that today's expression also matches the `stream` at the end of `endstream`
  when a newline follows; the scanner must behave the same, which the differential
  test pins.
- Outside skipped bodies, count `%%EOF`, and detect `/Prev` followed by a byte that is
  not `[A-Za-z0-9_]` (or by the end of the file).
- Same two failure messages, same conditions (`eofs !== 1`; any `/Prev`).

Also in `checkStructure`:

- `new mupdf.PDFDocument(bytes.slice())` → `new mupdf.PDFDocument(bytes)`. MuPDF
  copies the data into its own heap (`node_modules/mupdf/dist/mupdf.js`, `Buffer`
  constructor), so the extra JavaScript copy is never used.
- Rule 4 reads every JPEG's raw stream and never frees the buffer: use the helper of
  C5.2.

**Tests.** Differential test of the new scanner against the old string version, on
every fixture's output, on `tests/fixtures/20-incremental.pdf` as it is (two `%%EOF`,
a `/Prev`), and on hand-made byte arrays: `%%EOF` and `/Prev` inside a stream body
(must be ignored), `stream` with no `endstream`, `endstream\n` followed by more
objects, `/PrevX` (not a match), `/Prev` as the last bytes.

**Expected.** The raw scan on 184 MB: several seconds → well under 1 s, and two
file-sized strings fewer in the MuPDF worker. The rest of the 13.3 s is not broken
down in the logs; C8 adds that.

## C5. Stop copying whole files that are never used

Each of these holds or copies the entire PDF. They matter for the large-file limit
(the "about 250 MB" notice) as much as for time.

**C5.1 Copies to remove.** All verified by reading the code and the libraries.

| Where | Now | Change | Why it is safe |
|---|---|---|---|
| `src/ui/app.ts`, type `Doc` | `original: Uint8Array` kept for the whole session | delete the field | never read after open (`grep -rn '\.original' src`) |
| `src/pipeline/run.ts`: `openDocument`, `redactAndVerify`; `src/ui/app.ts`: `restartMupdf` | `x.slice()` on every byte argument to a worker call (6 places) | pass `x` | `connect()` in `src/workers/rpc.ts` posts arguments without a transfer list, so the worker already gets its own copy (`SPEC.md` §7.1 still holds) |
| `src/workers/remote.ts`, `local()` | passes arguments by reference | copy `Uint8Array` arguments (`.slice()`) before the call | keeps "own copy per engine" true in the Node tests once `run.ts` no longer copies |
| `src/engines/mupdf/util.ts` `openPdf`; `flatten.ts` `inspectOriginal` | `new mupdf.PDFDocument(bytes.slice())` | `new mupdf.PDFDocument(bytes)` | MuPDF copies into its heap; the JS array is not kept |
| `src/engines/pdfium.ts` `open` | `loadDocument(bytes.slice())` | `loadDocument(bytes)` | `@hyzyla/pdfium` copies into its heap (`loadDocument`: `malloc` + `HEAPU8.set`) |
| `src/ui/app.ts` `download` | `new Blob([r.output.slice().buffer])` | `new Blob([r.output])` | `Blob` copies its parts |
| `src/ui/app.ts` `renderPage`, `renderThumbs` | `new ImageData(new Uint8ClampedArray(r.rgba), …)` | `new ImageData(r.rgba, …)` | `r.rgba` arrives as its own `Uint8ClampedArray` |

Keep: `bytes.slice()` in `src/engines/pdfjs.ts` (pdf.js transfers the buffer to its
worker and empties it); the `.slice()` in `MupdfEngine.flatten`, `clean` and
`rasterise` (the reply is transferred, the engine keeps its own); `.slice()` on pixmap
and buffer views (the view dies when the heap grows or the object is freed).

**C5.2 Free MuPDF stream buffers.** `readStream()` and `readRawStream()` return a
`Buffer` inside MuPDF's 2 GB heap; nothing destroys them, so they wait for garbage
collection. `strip` reads every JPEG raw, which on the 184 MB file is most of the file
a second time. Add to `src/engines/mupdf/util.ts`:

```ts
/** Run `fn` on a stream's bytes (a view valid only inside `fn`), then free the buffer. */
export function withStream<T>(o: mupdf.PDFObject, raw: boolean, fn: (bytes: Uint8Array) => T): T;
/** A copy of a stream's bytes; the MuPDF buffer is freed. */
export function streamBytes(o: mupdf.PDFObject, raw = false): Uint8Array;
```

Use them at every `readStream()` / `readRawStream()` call: `flatten.ts`
(`readPageContents`, `flatten`), `redact.ts` (`splitPageTextRuns`, `strip`, `owners`),
`structure.ts` (rule 4, `unusedResources`). In `strip`, check the JPEG header inside
`withStream` and copy only when a segment must be removed (`stripJpegMetadata` already
returns its input when nothing changes). Inside `fn`, make no MuPDF call that can
allocate.

**C5.3 One save fewer in clean-up.** `cleanStage` and `pruneAll` (`redact.ts`) now
do: open → strip → save → open → **save again unchanged** → open → prune → (save →
open → prune)… → open → fresh ID → save. That is three full saves and three opens when
nothing is pruned. New order:

1. open → strip → `freshId` → save.
2. Up to 4 times: open the saved bytes → `pruneResources`; if it removed nothing, stop;
   otherwise save and repeat.

One save and one open when nothing is pruned, two saves when something is. The `/ID`
set in step 1 survives later saves. `faults.skipStrip` still returns the first save
without pruning.

Check for this item: every fixture's output must have the same page count, the same
per-page text from all three engines, pixel-identical renders at 2×, and pass Check C,
compared with the old code (write this as a temporary script or test; it need not stay).
If Check C reports an unreachable object on any fixture, the dropped save was doing
garbage collection that matters: restore one extra save, note it in `NOTES.md`, and
keep the rest.

**Tests.** The whole existing suite. Add a unit test that `local()` hands the engine a
different `Uint8Array` than the caller's.

**Expected.** With a file of size S open: S less on the UI thread for the whole
session (`original`); up to 2 S less during open and during each run (argument
copies); S less inside the MuPDF worker at each open; the `clean` step on the 184 MB
file (2.5 s) roughly halved. These are estimates from the code: confirm with the
193 MB and 386 MB procedure in `PROGRESS.md` log §12, and see whether the 386 MB case
now passes.

## C6. Do not redraw what did not change

**Problem.** `App.render()` (`src/ui/app.ts`) calls `renderCanvasArea()`, which calls
`renderPage()`, which asks the MuPDF worker to render the page again. `render()` runs
on every mark added, removed or selected, on Escape, and on each phase change. The
bitmap only depends on the document, the page and the scale. A render takes 24 ms
(median) and 0.14–1.1 s on the 184 MB document's pages (owner logs), and it delays
the character and duplicate requests queued behind it.

**Change.**

1. `renderPage()`: keep the key `(doc, page, k × dpr rounded to 2 decimals)` of the
   bitmap on the canvas and of the request in flight. If the key is unchanged, update
   size, `viewBox` and overlay only and return. Reset the key in `closeDocument()`. A MuPDF worker restart does not
   need a reset: the working copy is the same.
2. Resize: debounce the `resize` listener by 100 ms.
3. Drag: redraw the overlay at most once per animation frame during `pointermove`
   (store the latest position; `requestAnimationFrame` draws it). `pointerup` still
   resolves the final position synchronously, as now.
4. `findAndMark`: `overlapsExisting` recomputes every mark's page quads for every hit.
   Build the page-space quads of existing marks once per call, grouped by page, and add
   each accepted hit's quads to that index.
5. `markPageQuads` results may be cached per mark id (marks are immutable once made);
   drop the cache entry in `removeMark` and clear it in `closeDocument`.

**Tests.** e2e: after opening a fixture and adding two marks, the log holds exactly one
`render` event for that page (the log test in `tests/e2e/session.spec.ts` already
reads events). Existing drag and highlight tests pass unchanged, in Chromium and
WebKit.

**Expected.** No worker render on mark changes; on image-heavy pages each mark feels
0.1–1 s faster.

## C7. Run the three engines side by side in the gate

**Problem.** `runGate` (`src/gate/gate.ts`) awaits one worker at a time: MuPDF text,
then pdf.js text, then PDFium text, then MuPDF pixels, then PDFium pixels, and so on.
The engines live in three workers; two are idle at any moment.

**Change.** Start three chains together and await them all:

- MuPDF: `pageTexts('output')` → `checkB` → `checkC` → `checkE` → (`checkD`).
- pdf.js: `pageTexts('output')`.
- PDFium: `pageTexts('output')` → `checkB1`.

Build `checks` from the results exactly as now (same order A, B, C, D, E; B's details
still `[...b.b1, ...b1p, ...b.b2, ...b.b3]`). Each call keeps its own `guarded`
wrapper, so an engine that fails still fails closed. Step events may now overlap:
emit `pixels` active when the first of its two parts starts and done/failed when both
have ended. The UI already draws each step from its own state.

Do not add more workers of the same engine (a second MuPDF worker would double the
largest memory user).

**Tests.** Existing integration, negative and e2e tests. Add one unit test with fake
engines that records call order and proves the pdf.js and PDFium calls start before
the MuPDF chain ends, and that a throwing engine still produces the same failure
detail as before.

**Expected (from the owner logs).** 35 pages: about 0.25 s of 2.4 s. 184 MB file:
about 4.9 s of 39 s.

## C8. Timing lines for what the logs cannot explain yet

Numbers only (rule C0.3). Add:

- `timing` `regions` and `timing` `load-output` in `redactAndVerify` (around
  `engines.mupdf.regions` and the two `load('output')` calls). In three of four small
  sessions the first run lost about 0.8 s between `clean` ending and `text-mupdf`
  starting (for example 241 ms → 1,010 ms in `20261218-000018-lethe.log`); nothing
  logged covers that gap. Do not guess at a fix before this line shows where it goes.
- `dup` with `marks` and `ms` in `App.refreshDuplicates`.
- Check E and Check C return a small `stats` object of millisecond totals from the
  worker (E: `chars`, `render`, `diff`; C: `raw`, `walk`, `jpeg`, `resources`), logged
  as `timing` lines by the caller.
- Teach `scripts/read-logs.mjs` to print the new lines.

Add the new event names to the list checked in `tests/e2e/session.spec.ts`.

## C9. Order, and what each step should show

| # | Item | Commit must show |
|---|---|---|
| 1 | C8 timing lines | new events in the e2e log test |
| 2 | C2 counting | differential tests; 60-mark scaling test |
| 3 | C3 Check E | differential tests; `unchanged` step time before/after on the 35-page document |
| 4 | C6 redraws | one `render` per page view in the log test |
| 5 | C4 raw scan | differential test |
| 6 | C5.1, C5.2 copies and buffers | suite green; large-file procedure from `PROGRESS.md` §12 |
| 7 | C5.3 clean-up saves | fixture comparison described in C5.3 |
| 8 | C7 parallel gate | call-order unit test |

Items 2–4 are what an ordinary document feels. Items 5–7 are for very large files.

## C10. Small clean-ups (one commit, last)

Confirm each with `grep` before deleting; skip any that turns out to be used.

- Unused: `MupdfEngine.opensCleanly`, `MupdfEngine.inspect` and `inspectOriginal`,
  `dictKeys` (`util.ts`), `IDENTITY`, `concat`, `unionRect`, `growRect`
  (`geometry.ts`), the `rectsIntersect` re-export at the end of `checks.ts`.
- `rewriteOwner` (`flatten.ts`): the `doc` parameter is unused (`void doc`).
- `renderRail` (`app.ts`): `void info`; count marks per page once, not with a filter
  per page.
- `Raster` is declared in both `util.ts` and `gate/pixels.ts`: keep the one in
  `pixels.ts` and import it.
- `MupdfEngine.pageCount`: inline `this.open(key).countPages()`.

Leave alone: the two key lists that look duplicated, `PAGE_KEEP` / `CATALOG_KEEP` in
`redact.ts` and `ALLOW` in `structure.ts`. The pipeline and the gate are meant to be
independent.

## C11. Looked at and left out

- **Skipping Check E on pages without marks, or a lower render scale.** Would be the
  largest saving on large files, but it weakens the gate (rule C0.1). Owner's decision,
  not part of this spec.
- **Keeping workers alive between documents.** `SPEC.md` §5.2 wants buffers cleared on
  close, and ending the workers is how that is guaranteed. A spare set started ahead
  of time would keep the guarantee and save about 0.15–0.4 s per open; small, so only
  if the owner asks.
- **Keeping the edited document open between `applyMarks` and `clean`.** Saves one save
  and one open per run, but ties two worker calls together and holds more in MuPDF's
  heap at its tightest moment.
- **Caching Check E's renders of the working copy between runs.** About 6 MB a page.
- **Rust and bundle settings.** The Rust side is not on any slow path, and the 20 MB
  bundle is almost all the two engines' WebAssembly.

## C12. Acceptance

- All suites pass: the existing unit/integration, Rust and e2e tests plus the new ones,
  and the network probe (`npm run app:probe`).
- On the 35-page generated document with 60 same-text marks, one Redact & verify in
  the built app takes under 2 s (from the `gate` log line), and marking stays
  responsive (`dup` under 200 ms).
- On the 35-page owner-style run (3–6 marks), the `unchanged` step is under 500 ms.
- The 193 MB procedure (`PROGRESS.md` §12) passes twice in a row, with a lower total
  than the 39 s logged on 2026-12-17; record the new figure.
- No gate result differs from before on any fixture or negative test.
- `PROGRESS.md` and `NOTES.md` are up to date; nothing published.
