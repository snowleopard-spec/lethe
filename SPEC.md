# Lethe — Build Spec

> **Amended by `SPEC_B.md`** (standalone macOS app, Tauri): it replaces §2 (workflow),
> §8 (CSP layer 2: the CSP is now also set by the app on every response) and §9
> (serving and install: `Lethe.app` instead of `serve.py`), and the related tests and
> acceptance criteria. Everything else here still applies.

> Audience: an LLM coding agent (Claude Code) building this project from scratch.
> Read the whole spec before writing code. Where the spec says **MUST**, treat it as a hard requirement; where it says **SHOULD**, deviate only with a stated reason in the PR/commit message.
> If a library API named here differs in the installed version, adapt to the real API, keep the behaviour, and note the difference in `NOTES.md`.

---

## 1. Intent

Build **Lethe**, a personal, local-only PDF redaction app that runs in the browser on a Mac laptop.

The name comes from the river of forgetfulness in Greek myth: what passes through comes out with no memory of what it held. That is the product's promise. Redacted content is forgotten, not hidden.

The owner needs to remove sensitive content from PDFs (names, addresses, account numbers, signatures, parts of scans) and be **certain** the content is gone: not covered by a black box but deleted from the file's bytes. The redacted file must still open normally in Adobe Acrobat, Apple Preview and every other standard reader.

The owner will do **no manual checking**. The app itself must prove the redaction worked before it lets the file be saved. Treat the verification gate (§7) as the core of the product, not an add-on.

### 1.1 Principles

1. **Real removal, not cover-up.** Text glyphs, image pixels and vector graphics under a mark are deleted from the file.
2. **Prove it, or don't save it.** No download unless every automated check passes. One exception (§7.8): when the only failures are E2 pixel changes outside the marks, the user may look at them and `Save anyway`; never when anything marked may remain.
3. **Nothing leaves the laptop.** No network calls after the app loads. Enforced by CSP (§8), not just by good intentions.
4. **The original is never modified.** Output is always a new file.
5. **Fail closed.** Anything the app doesn't understand blocks the download, with a clear explanation.

### 1.2 Non-goals (MVP)

- OCR of scanned pages (box marks still work on scans; see §5.3).
- Batch processing of many files.
- Editing PDF content other than redaction.
- Mobile layouts beyond "doesn't break".
- Producing encrypted or password-protected output.

---

## 2. Environment and workflow

The owner uses two macOS user accounts on one laptop:

| Account | Role |
|---|---|
| `pygolab` | Sandbox where Claude Code writes, builds and tests the app. Never handles real documents. |
| Main account | Where the app is **used** on real PDFs. Never runs Claude Code. |

Flow:

1. In `pygolab`: develop, run `npm test`, run `npm run build`.
2. In `pygolab`: `npm run publish-local` copies `dist/` to `/Users/Shared/lethe/` (owned by `pygolab`, mode `755`, so the main account can read but not write).
3. In the main account: a small server (`serve/serve.py`, §9) serves `/Users/Shared/lethe/` on `http://127.0.0.1:8765` and adds the CSP header.
4. In the main account: open `http://127.0.0.1:8765` in Chrome once and install it as an app (Chrome "Install page as app", or Safari "Add to Dock"). After that it opens from the Dock. A launchd agent keeps the local server running, so there is no offline cache and **no service worker** (§8).

Design consequence: real PDFs exist only in the main account's browser memory. The build environment never sees them.

---

## 3. Tech stack

| Concern | Choice | Notes |
|---|---|---|
| Language | TypeScript (strict mode) | No `any` in app code without a comment explaining why. |
| Build | Vite | Static output in `dist/`. |
| UI | Plain TypeScript + DOM, or a light framework (Preact/Svelte) | Keep the bundle small. No UI kit pulling in remote fonts or CDNs. |
| Redaction engine | **MuPDF.js** (`mupdf` on npm, Artifex, AGPL; fine for personal use) | Rendering, text extraction, flattening, redaction, clean-up, save. |
| Verification engine 2 | **pdf.js** (`pdfjs-dist`, Mozilla) | Text extraction only. Bundle its `cmaps/` and `standard_fonts/` locally. |
| Verification engine 3 | **PDFium** compiled to WebAssembly (pick a maintained npm build; record the choice and licence in `NOTES.md`) | Text extraction, and optionally rendering for the pixel check. |
| Workers | One Web Worker per engine | Keeps the UI responsive; engines never share state. |
| Install | A web app manifest only (`name` and `short_name`: "Lethe", icons, `display: standalone`) | **No service worker** and no PWA plugin. See §8 for why. |
| Tests | Vitest (unit and integration, in Node) and Playwright (e2e) | All three engines run in Node for the test suite. |
| Fixture generation | Node scripts (MuPDF.js plus pdf-lib as a **dev-only** dependency) | pdf-lib is allowed only for building test fixtures, never at runtime. |

**No runtime dependency may make network requests.** Audit any analytics, telemetry or error-reporting packages pulled in transitively and remove them.

---

## 4. User experience

### 4.1 Layout (desktop, ≥1024 px): the "Obsidian" design

The chosen design is **Obsidian**: a calm, dark, three-pane layout. The reference mockup is the "A · Obsidian" artboard at https://claude.ai/artifact/2tNLdTSBggc92Jhy8VDVSh#artboard-Obsidian. Match its layout, spacing and colours closely. §4.3 gives the exact tokens. The link is private to the owner; if you cannot open it, this section and §4.3 are complete on their own.

| Region | Size | Contents |
|---|---|---|
| **Top bar** | 56 px high, 1 px bottom border | Left: logo mark, "Lethe", a `/` separator, the file name in muted text. Centre: segmented tool toggle (`Text` / `Box`, icon + label). Right: compact search field ("Find & mark all", 220 px), then page and zoom readout ("1 / 2 · 100%"), then an `Open` icon button. |
| **Page rail** | 88 px wide, 1 px right border | Small paper-coloured page thumbnails (52×68 px). The current page has a 2 px light outline with a 3 px offset. A coral badge shows each page's mark count. Pages without marks are dimmed to 55% opacity. |
| **Canvas** | fills the remaining width | Very dark background with a faint radial glow at the top centre. The page is rendered centred, max 600 px wide at 100% zoom, on warm off-white paper with a deep soft shadow. **The page is the only bright thing on screen.** |
| **Side panel** | 320 px wide, 1 px left border, slightly lighter than the canvas | Header "MARKS" (small caps, tracked) with a count. A flat list of marks, one row each: a coral dot (solid for text, dashed square for areas), the text, and the page ("p1") right-aligned. The selected row gets a subtle raised background. Footer, separated by a border: the Maximum-protection switch with its helper line, the primary `Redact & verify` button, and a muted "Original stays untouched" line. |

Below 1024 px wide (not a target, but it must not break), the side panel wraps below the canvas and the rail hides.

### 4.2 Flow

1. **Open.** Drag-and-drop or file picker. The file is read into memory with the File API; nothing is uploaded.
   - If the file is encrypted, prompt for the password and open it with MuPDF's authenticate. Output is saved unencrypted.
   - If the file has digital signatures, warn that they will be removed and invalidated.
2. **Flatten (automatic, on open).** In a working copy, bake annotations and form widgets into page content (§6.1). This makes text typed into forms, comments and stamps markable.
3. **Mark.**
   - *Select text:* drag across words. Selection snaps to whole words (use MuPDF structured text, word quads). Marked words show a coral underline (2 px) on a faint coral tint (§4.3).
   - *Draw box:* drag a rectangle anywhere, shown with a 1.5 px dashed coral border and a very faint coral tint.
   - *Find & mark all:* typing a term and pressing Enter marks every match on every page. Matching is case-insensitive and whitespace-tolerant.
   - *Unmarked duplicates warning:* when a text mark's string also appears elsewhere unmarked, show "Also appears N times unmarked: Mark all?" inline.
4. **Review.** The right panel lists every mark (kind, text or "Area", page). Clicking one jumps to it; × removes it. Nothing is permanent yet.
5. **Apply.** Click `Redact & save copy`. The pipeline (§6) runs, then the verification gate (§7). Show progress for each step.
6. **Report.**
   - *Pass:* a green checklist, the output file name, and an enabled `Download` button.
   - *Fail:* a red checklist naming each failure (check, engine, page, what was found), `Download` disabled, and `Back to editing`. If the only failures are E2 pixel changes (§7.8), a note says everything marked is verified gone and a secondary `Save anyway` button is offered.
7. **Download** as `<original-name>_redacted.pdf`.

### 4.3 Visual design and inspiration

**Concept.** Lethe is the river of forgetfulness: dark, still water. The interface is the dark, quiet room around the document. Everything except the page recedes, so the eye goes to the paper and to the marks. The redaction marks are the only colour.

**Inspiration**

- **Darkroom and film-grading tools:** neutral dark chrome so the content is the only light source and colours read accurately.
- **Modern pro tools** (Linear, Raycast, Figma's dark theme): near-black surfaces separated by hairline borders instead of shadows, one accent colour, small precise type, and nothing decorative.
- **Paper on a desk:** the page keeps a warm off-white tone and a real shadow, so it feels like a physical document being worked on, not a white rectangle.

**Principles**

1. **One accent, one meaning.** Coral means "this will be removed": marks, mark badges, the primary action. It is not used for anything else.
2. **Hairlines, not boxes.** Separate regions with 1 px borders in a barely lighter tone. No cards inside panels, no heavy shadows on chrome.
3. **Quiet until needed.** Secondary text is muted grey. Controls show their state through a subtle raised background, not colour.
4. **Calm motion.** 120–160 ms ease-out on hover and selection; nothing bounces. Respect `prefers-reduced-motion`.
5. **Dark only.** No light theme in the MVP.

**Colour tokens** (define as CSS custom properties; use no other colours in the UI chrome):

| Token | Value | Use |
|---|---|---|
| `--bg` | `#0E0E10` | App background, canvas |
| `--bg-glow` | `#17171B` | Centre of the canvas's radial glow |
| `--panel` | `#121214` | Side panel |
| `--raised` | `#1B1B1F` | Selected list row, inputs |
| `--control` | `#2A2A30` | Active segment in the tool toggle, switch track |
| `--border` | `#222227` | All hairline borders |
| `--text` | `#EDEDEF` | Primary text |
| `--text-2` | `#B4B4BC` | Secondary text, inactive controls |
| `--muted` | `#8A8A94` | Tertiary text, hints. Smallest colour allowed for text (≥ 4.5:1 on `--panel`) |
| `--accent` | `#FF5C4D` | Coral: marks, badges, primary button |
| `--on-accent` | `#1A0A08` | Text on the coral button (dark text, for contrast) |
| `--mark-tint` | `rgba(255,92,77,0.14)` | Fill behind marked words |
| `--area-tint` | `rgba(255,92,77,0.06)` | Fill inside area marks |
| `--ok` | `#5FD49A` | Passed checks (always with a check icon and text) |
| `--paper` | `#FAFAF7` | Page background behind the rendered PDF while loading |
| `--focus` | `#EDEDEF` | 2 px keyboard focus ring, 2 px offset |

Failed checks use `--accent` plus a cross icon and plain-language text. Never rely on colour alone.

**Typography**

- UI: **Inter**, bundled locally (no Google Fonts at runtime: CSP).
- Sizes: 15 px/600 for the app name; 13 px/400–500 for body, list rows and buttons; 12 px for hints and page labels; 13 px/600 uppercase with 0.06 em tracking for panel headers; 14 px/600 for the primary button.
- Use tabular numbers for counts and page numbers.

**Shape and spacing**

- Radii: 10 px for the primary button and the tool-toggle container; 7–8 px for inner segments, inputs and list rows; 4 px for thumbnails.
- 4 px spacing grid. Panels have 20–22 px padding; list rows are 11 px × 10 px.
- Minimum touch and click target: 32 px in the top bar, 44 px for the primary button.

**Icons:** a 1.75–2 px stroke line set (e.g. Lucide), bundled locally. I-beam for Text, dashed square for Box, magnifier for search. No emoji.

**States** (only marking is drawn in the mockup; build the others in the same language):

- **Empty state:** the canvas shows a dashed hairline drop zone: "Drop a PDF here, or press ⌘O". Nothing on it leaves the laptop.
- **Applying:** the side panel footer turns into a step list (Redacting → Cleaning → Checking text ×3 → Checking pixels → Checking structure → Checking nothing else changed). Each step shows a small spinner, then a check. Marks on the page fade to solid black as redaction completes.
- **Passed:** the panel header becomes "VERIFIED" with an `--ok` check. Each check is listed in one line with its result ("Text gone · 3/3 engines"). The primary button becomes `Download` (light button: `--text` background, `--bg` text). Below it, a secondary `Back to editing`.
- **Failed:** the panel header becomes "NOT SAVED". The list shows each failure with page, engine and what was found. Clicking a failure jumps to it on the page and outlines the region in coral. `Download` is absent, not just disabled. The primary button becomes `Back to editing`. When the result is overridable (§7.8), a notice explains that only small changes outside the marks were found, and a secondary `Save anyway` button saves the same output file.
- **Maximum mode on:** the switch thumb turns coral and slides right; the helper line shows the resolution choice (200 / 300 DPI).

### 4.4 Maximum mode

**Intent.** Normal mode keeps the PDF's internal structure and relies on (a) the strip list and allowlist knowing every place data can hide, and (b) the engines behaving correctly. Maximum mode removes both dependencies. Every page becomes a picture of what is visible, and the output PDF contains only those pictures. It is the digital equivalent of print-and-rescan. Invisible content (white text, text under images, hidden layers, content outside the visible page area, unknown PDF features) cannot survive, because it never appears in a picture. An engine bug that leaves a glyph under a black box doesn't matter, because the picture shows only black.

**UI**

- A tick-box in the right panel, above the Redact button: **"Maximum protection: pages become images"**, with the helper line "Text won't be selectable or searchable. Larger file."
- When ticked, a resolution choice appears: **200 DPI (default)** or 300 DPI.
- Off by default. The setting is not persisted between sessions.
- When on, the report shows "Maximum mode: pages saved as images", the output file size, and the output file is named `<original-name>_redacted_max.pdf`. The size is shown before the user clicks Download.

**Trade-offs** (to show in a tooltip):

- no selectable or searchable text
- larger files
- not readable by screen readers
- small text slightly softer

Maximum mode does **not** protect against visible content the user didn't mark. The redaction step and the verification gate still run in full.

---

## 5. Data model

```ts
type PageIndex = number;              // 0-based
type PdfRect = { x0: number; y0: number; x1: number; y1: number }; // PDF user space, points

type Mark =
  | { id: string; kind: 'text'; page: PageIndex; quads: PdfQuad[]; text: string }
  | { id: string; kind: 'area'; page: PageIndex; rect: PdfRect };

type SearchListEntry = {
  markId: string;
  needle: string;              // normalised (§7.2)
  source: 'marked-text' | 'text-under-area';
  markedCount: number;         // occurrences the marks remove, counted once with MuPDF (§7.1)
  before: Record<EngineId, number>; // occurrences each engine finds in the working copy
};

type EngineId = 'mupdf' | 'pdfjs' | 'pdfium';
```

### 5.1 Coordinates

- Store marks **in PDF user space** (points), never in screen pixels.
- Handle page `Rotate`, `CropBox` vs `MediaBox` offsets and `UserUnit`. Write unit tests for rotated (90/180/270) and cropped pages: a mark drawn on screen must land on the same content in PDF space.

### 5.2 Sensitive in-memory state

- The search list (§7) contains every secret the user marked. It **MUST** live only in worker or JS memory.
- **MUST NOT** be written to `localStorage`, `IndexedDB`, cache storage, the service worker, files, URLs or the console.
- Clear all document buffers, marks and search lists when a document is closed or a new one opened.
- No `console.log` of document text anywhere in production builds. Add a lint rule or build check.

### 5.3 Scanned pages

Area marks work on scans: MuPDF blanks image pixels under the rect. If a scanned page carries an invisible OCR text layer, the text under the area is removed too, and it is added to the search list as `text-under-area`.

---

## 6. Redaction pipeline (MuPDF worker)

All steps run in the MuPDF worker, in memory. Three sets of bytes exist during a session:

| Name | What it is | Used for |
|---|---|---|
| **Original** | The file exactly as opened. | Never modified, never used for checks. |
| **Working copy** | The original after decryption and flattening (§6.1). | Display, marking, and the "before" side of every gate comparison. |
| **Output** | The working copy after redaction, strip and save. | The "after" side of every gate comparison, and the download. |

### 6.1 Flatten and create the working copy (on open)

- Decrypt if needed (password from the user).
- Bake all annotations and form widgets into page content (MuPDF.js `bake()` or equivalent), so filled form values, stamps and comments become ordinary page content.
- Remove the AcroForm and annotations afterwards.
- Save the result to bytes as a full, unencrypted rewrite. These bytes are the **working copy**.
- The user marks on the working copy. All three engines read the working copy for their "before" counts (§7.1). They MUST NOT use the original: form-field text is not page text there, and an encrypted original may not open in every engine.

### 6.2 Build the search list (before applying)

For each mark:

- **Text mark:** `needle = normalise(mark.text)`.
- **Area mark:** extract the text inside the rect from the **working copy** with MuPDF. Split it into words and phrases, and add each non-trivial one (≥ 3 characters after normalisation) as a `text-under-area` entry.

Then compute `markedCount` and the per-engine `before` counts (§7.1).

### 6.3 Apply redactions

For each mark, add a Redact annotation covering the mark's quads or rect, then apply redactions with these settings:

| Content | Behaviour |
|---|---|
| Text | Remove every glyph whose bounding box **overlaps** the mark (conservative; partly covered characters go). |
| Images | Blank **only the covered pixels** (not the whole image) and re-encode the image. |
| Vector graphics | Remove paths that are **fully covered** by a mark. Do **not** remove paths that are only touched: that would delete page backgrounds, table borders and rules. Paths left partly under a mark are handled by Check B3 (§7.3). |
| Fill | Solid black box over each mark. |

**No collateral damage.** A text mark MUST remove only characters on the marked line(s). On tightly spaced text, the glyph boxes of the lines above and below can overlap a mark's quad, so shrink each text-mark quad vertically before creating the Redact annotation (start with a 15% inset top and bottom, and tune against fixture 23), while still drawing the black box at the full quad size. Check E (§7.5) enforces this.

### 6.4 Clean-up (strip)

Remove all of the following, everywhere in the document:

- Document info dictionary entries (Title, Author, Subject, Keywords, Creator, Producer, dates). Optionally set `Producer` to `Lethe`.
- XMP metadata streams: on the catalog, on pages, on images, on fonts.
- Page thumbnails (`/Thumb`), which can show the page as it was before redaction.
- Embedded JPEG APP1/EXIF/XMP segments inside image streams. Re-encode or strip the segments.
- Annotations, AcroForm, outlines and bookmarks, named destinations, links and URIs, `OpenAction`, `AA`, JavaScript, embedded files and attachments.
- Optional content (`/OCProperties`) and hidden layers, including content in layers that are switched off.
- `PieceInfo` (private application data), `StructTreeRoot`, `MarkInfo` and the tagged-structure tree, and page labels.

### 6.5 Save

- Save as a **full rewrite**, never incremental.
- Garbage-collect unused objects, compress streams, renumber objects, and generate a fresh document `ID`.
- Remove resource entries (fonts, images, form XObjects) that no content stream uses any more, so a font used only by redacted text does not stay in the file.
- Do not linearise.

### 6.6 Rasterise (Maximum mode only)

Runs after 6.5, on the redacted, stripped and saved document. Rasterising an already redacted file means that, even if rasterisation were skipped or failed, the input is still a fully redacted file.

1. For each page, render the visible area (`CropBox`, with `Rotate` applied) with MuPDF at the chosen resolution (**200 DPI by default**, 300 DPI optional):
   - no annotations (none should exist after 6.1)
   - anti-aliasing on
   - greyscale if every pixel on the page is grey (R=G=B), otherwise RGB. Decide per page.
2. Create a **brand-new, empty** PDF document with MuPDF. Do not copy anything from the source document.
3. For each rendered page:
   - Encode the pixmap losslessly (Flate). Do not use JPEG: text edges must stay crisp and nothing must carry EXIF.
   - Add a page whose `MediaBox` equals the source page's visible size in points, with `Rotate` = 0 (rotation is already baked into the pixels).
   - The page's content stream draws exactly one image XObject, scaled to fill the page. Nothing else.
4. Save as in 6.5: full rewrite, garbage-collected, fresh `ID`, no info dictionary (or `Producer` only).
5. Release the pixmaps immediately after encoding. Process page by page so memory stays bounded on long documents.

---

## 7. Verification gate

The gate runs on the saved output bytes. **The Download button is enabled only if every check passes** (the one exception, `Save anyway`, is §7.8). Each check reports pass or fail with details.

### 7.1 Check A: three-engine text search

Each engine runs in its own worker and receives its own copy of the bytes.

The check uses **counts, not positions**. Only MuPDF needs to know where text is; the other two engines only count. An "occurrence" is a substring match of the needle in an engine's normalised text (§7.2), over all pages. Each engine MUST count the same way before and after.

**Before (on the working copy).** For each search-list entry:

- `markedCount`: computed once, with MuPDF. Search for the needle; count the hits whose quads intersect any mark region. These are the occurrences redaction will destroy.
- `before[engine]`: the number of occurrences each engine finds in the working copy.
- `expectedAfter = before['mupdf'] − markedCount`. These are legitimate copies the user chose not to redact.

**An engine can verify an entry** only if `before[engine] > 0` and `before[engine] == before['mupdf']`. An engine that reads the text differently (odd font encodings) is reported as "could not verify", never as a pass.

**After (on the output).** For each entry, count `after[engine]` and **fail** if:

- any verifying engine has `after[engine] > expectedAfter`, or
- `expectedAfter == 0` and **any** engine, verifying or not, has `after[engine] > 0`.

**Coverage rule:**

- Each `marked-text` entry must be verified by **at least 2 of the 3 engines**. If fewer than 2 can, fail with "could not independently verify: <page>". The user can remove that mark and use an area mark instead, which is covered by Check B.
- `text-under-area` entries follow the same rule, but if no engine can read the text there, Check B alone covers that mark.
- The report shows, per mark, which engines verified it.

### 7.2 Normalisation (used everywhere strings are compared)

```
normalise(s) =
  NFKC(s)                         // folds ligatures, full-width forms
  → remove soft hyphens (U+00AD) and zero-width characters
  → lower-case
  → collapse all whitespace runs to a single space, trim
```

Also compare a **space-stripped** variant of both needle and haystack, because engines disagree about inserting spaces. A match in either variant counts as an occurrence.

Hyphenation across line ends: also search a variant of the haystack with `-\n` and `-` + space joins removed.

### 7.3 Check B: pixel check

A rendered black box proves nothing about what lies beneath it, so this check has three parts. All three must pass.

**B1: rendered page.**

- Render each page of the output with MuPDF at 2× scale. If PDFium rendering is available, render with it as well, and both must pass.
- For every mark (text quads and area rects), inset the region by 1 device pixel to ignore anti-aliased edges. Every pixel inside must be near-black (each RGB channel ≤ 16).

**B2: image pixels underneath.**

- For every image drawn on a page (image XObjects and inline images, including those inside form XObjects) whose placement intersects a mark, decode that image **from the output file**.
- Map the mark region into the image's own pixel grid through the inverse of its placement transform, and inset by 1 pixel.
- Every pixel in that region must be one uniform colour (tolerance 4/255 per channel). Record in `NOTES.md` which colour MuPDF blanks to.
- If the image has a soft mask, apply the same rule to the mask.

**B3: residual line art.**

- Run each output page through a MuPDF tracing device and collect every filled or stroked path whose bounding box intersects a mark region. Ignore the redaction's own black boxes.
- A remaining path is **allowed** only if it is a simple shape: an axis-aligned rectangle or a straight line (page backgrounds, table borders, underlines).
- Any other remaining path (curves, or more than four segments, such as a signature or text converted to outlines) **fails**, with the message: "A drawing on page N extends beyond your box. Enlarge the box to cover it, or use Maximum mode."

**Fail** with page and mark for any part.

### 7.4 Check C: clean-file structure

Parse the output bytes and fail on any of:

1. **Incremental save:** more than one `%%EOF` marker, or a `/Prev` key in any trailer or xref stream.
2. **Disallowed keys anywhere** in any object: `/Annots`, `/AcroForm`, `/Outlines`, `/Names`, `/Dests`, `/OpenAction`, `/AA`, `/JS`, `/JavaScript`, `/EmbeddedFiles`, `/Thumb`, `/PieceInfo`, `/Metadata`, `/StructTreeRoot`, `/MarkInfo`, `/OCProperties`, `/PageLabels`, `/URI`, `/Launch`, `/SubmitForm`, `/RichMedia`.
3. **Allowlist structural check.** Walk every object reachable from the trailer and confirm that each dictionary's keys are in the allowlist for its type:

   | Object | Allowed keys |
   |---|---|
   | Trailer | `Root`, `Size`, `ID`, `Info` (Info may contain only `Producer`) |
   | Catalog | `Type`, `Pages`, `Version` |
   | Pages node | `Type`, `Kids`, `Count`, `Parent`, plus inheritable page keys |
   | Page | `Type`, `Parent`, `MediaBox`, `CropBox`, `BleedBox`, `TrimBox`, `ArtBox`, `Rotate`, `Resources`, `Contents`, `UserUnit`, `Group` |
   | Resources | `Font`, `XObject`, `ExtGState`, `ColorSpace`, `Pattern`, `Shading`, `ProcSet`, `Properties` |
   | Font, image, form XObject, colour space and other content-level objects | Their standard keys per the PDF spec, minus anything in the disallowed list |

   Unknown keys or unreachable leftover objects → **fail**, naming the object and key. Expect to tune the content-level allowlists against real files. Every tuning change MUST come with a fixture and a test.
4. **Image metadata.** No JPEG stream contains APP1 (EXIF/XMP) or APP13 (IPTC) segments.
5. **Search in metadata.** Search every remaining string in the file (outside content streams) for every search-list needle. Fail on any hit.
6. **Unused resources.** Every font, image and form XObject in the file must be used by at least one content stream. Fail on any that is not.

### 7.5 Check E: no collateral damage

Checks A–C prove that marked content is gone. Check E proves that **nothing else** changed. It compares the working copy with the output.

**E1: text.**

- Extract characters with positions from both files with MuPDF. List every character present in the working copy and missing from the output.
- For a **text mark**, a removed character is allowed only if it sits on the same text line as a marked character and its quad intersects the mark.
- For an **area mark**, a removed character is allowed if its quad intersects the rect.
- Any other removed character fails, naming the page and the lost text. Adding this text to the report is safe: it is unmarked content.

**E2: pixels.**

- Render each page of both files at the same scale.
- Build an allowed-change mask: all mark regions plus the glyph boxes of the characters allowed by E1, grown by 2 device pixels.
- Outside the mask, the two renders must match: no region larger than 4×4 px may differ by more than 32/255 on any channel. A differing pixel counts only if one render has no matching pixel (within 32/255) within 1.5 pt in the other: content that moved by less than 1.5 pt passes (MuPDF's rewrite can nudge glyphs on unmarked lines by a fraction of a point; E1 already accepts ~1.25 pt), while removed or added content still fails. (Changed 2026-12-17.)
- A failure names the page and the changed region, and the UI highlights it.

### 7.6 Maximum-mode gate

When Maximum mode is on:

- The intermediate redacted file (§6.5) must pass **Check E** only. Checks A–C are not required of it, because the rasterised output is checked more strictly below.
- The rasterised output must pass the following:

- **Check A (text):** all three engines must extract **zero characters** of text from every page. Any extracted text at all fails, whether or not it matches a needle.
- **Check B (pixels):** B1 only. Mark regions map to image pixels through the page's scale, and must be near-black. B2 and B3 do not apply: the only image is the page itself, and no line art exists.
- **Check C (structure):** a tighter allowlist.
  - Each page's `Resources` may contain only `XObject` (and optionally `ProcSet`). No `Font`, `ExtGState`, `Pattern`, `Shading` or `Properties`.
  - Each page has exactly one image XObject. No form XObjects.
  - Image streams use Flate only, with no `SMask` and no `Metadata`.
  - Each page's content stream contains only the image-drawing operators (`q`, `cm`, `Do`, `Q`).
  - All other C rules (single `%%EOF`, disallowed keys, metadata search) still apply.
- **Check D (visual fidelity):** render each page of the normal-mode redacted file (6.5) and of the rasterised file at the same resolution, then compare them. The mean absolute per-channel difference must be ≤ 2/255, and no region larger than 4×4 px may differ by more than 32/255. This catches pages that rasterised blank, cropped, rotated wrongly or scaled wrongly.

### 7.7 Gate result

```ts
type GateResult = {
  passed: boolean;
  checks: Array<{
    id: 'A' | 'B' | 'C' | 'D' | 'E';
    name: string;
    passed: boolean;
    details: Array<{ page?: number; markId?: string; engine?: EngineId; message: string }>;
  }>;
  perMarkCoverage: Record<string, EngineId[]>; // which engines verified each mark
  mode: 'normal' | 'maximum';
};
```

The UI must make a failure actionable: say what was found, where, and by which engine.

E2 region details carry `part: 'E2'`, and the result carries `overridable?: boolean`: true when the gate did not pass and every failing check is E with only E2 region details.

### 7.8 Save anyway (added 2026-12-17)

When `overridable` is true, everything marked is verified gone (A, B, C and, in Maximum mode, D passed; E1 found no lost text); the only problem is visible change outside the marks. The report then offers a secondary `Save anyway` button, which saves the same output under the same name. The changed regions are listed and outlined on click, as for any failure. The diagnostic log records the download with `anyway: true`. Any other failure, including an E2 page-size change or a comparison error, never offers it.

---

## 8. Content-Security-Policy

Two layers:

1. **Meta tag in `index.html`** (shipped in the build):

   ```html
   <meta http-equiv="Content-Security-Policy"
     content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
   ```

2. **HTTP header** set by `serve/serve.py` (§9) with the same policy plus `frame-ancestors 'none'`. This copy is controlled from the main account, so a tampered build cannot remove it.

**No service worker.** A service worker is part of the build and can answer page requests with responses it constructs itself, without the header from `serve.py`. That would let a tampered build bypass layer 2. So:

- The app MUST NOT register a service worker, and the build MUST NOT contain one.
- `serve.py` sends `Cache-Control: no-store`, so every launch loads the files, and the header, fresh from the local server.
- An e2e test asserts that `navigator.serviceWorker.getRegistrations()` is empty after a full session.

Rules:

- No inline scripts or inline `<style>` blocks, because the policy has no `'unsafe-inline'`. If the UI framework needs inline styles, use `style-src 'self' 'unsafe-inline'` **only for styles**, and note the reason in `NOTES.md`.
- Bundle all pdf.js `cmaps/` and `standard_fonts/` locally and point pdf.js at them.
- Add a Playwright test that loads the built app, opens a fixture, applies redactions, and asserts **zero requests to any origin other than the app's own**. Also assert that a deliberate `fetch('https://example.com')` from the page is blocked.

---

## 9. Serving and install (main account)

`serve/serve.py` uses only the Python standard library and is about 40 lines:

- Serves `/Users/Shared/lethe/` on `127.0.0.1:8765`, never on `0.0.0.0`.
- Sets `Content-Type: application/wasm` for `.wasm` and correct types for `.mjs`, `.js` and `.webmanifest`.
- Adds the CSP header from §8 to every response, plus `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- Refuses to start if `index.html` is missing.

Also provide:

- `serve/com.lethe.serve.plist`: a launchd agent that starts the server at login and restarts it if it stops (`KeepAlive`). With no offline cache, the app needs the server running, so this agent is part of the standard setup.
- `serve/README.md`: one-time setup for the main account (copy `serve.py` somewhere the main account owns, load the agent, open the URL, install it as an app).

The owner copies `serve.py` into the main account **once** and reviews it. Builds never overwrite it.

`scripts/publish-local.sh` (run in `pygolab`):

- `npm test && npm run build`, aborting on any failure.
- `rsync -a --delete dist/ /Users/Shared/lethe/`, then set permissions to `755` (directories) and `644` (files).
- Confirms that `dist/index.html` contains the CSP meta tag, and aborts if not.

Keep the port fixed at `8765`: the installed app is tied to that exact origin.

---

## 10. Test suite

This is the main safety net and runs on every `npm test`. All three engines run in Node.

### 10.1 Fixtures (`tests/fixtures/`, generated by `npm run fixtures`)

Each fixture embeds a known secret (e.g. `SECRET-7Q4X`) in a specific awkward place. The test redacts it and runs the full gate. The gate MUST pass and the secret MUST be absent per all three engines and a raw-bytes search.

| # | Fixture | Secret location |
|---|---|---|
| 1 | Plain text | Standard Helvetica text |
| 2 | Embedded subset font | TrueType subset with ToUnicode |
| 3 | No ToUnicode | Font without a ToUnicode map (expect "could not verify" → test the coverage rule) |
| 4 | Text split across operators | `TJ` arrays with kerning; one glyph per `Tj` |
| 5 | Ligatures | Word containing "fi" / "fl" |
| 6 | Rotated pages | 90, 180, 270 |
| 7 | Cropped page | CropBox offset from MediaBox |
| 8 | White text | Invisible text in the same colour as the background |
| 9 | Text under an image | Text drawn, then an image drawn over it |
| 10 | Scanned page + OCR layer | Image with an invisible OCR text layer |
| 11 | Secret in an image | Pixels only; area mark; pixel check |
| 12 | Form field | Filled-in text field value (must be verified by ≥ 2 engines, which proves the "before" counts come from the working copy) |
| 13 | Comment annotation | Popup or comment contents |
| 14 | Metadata | Info Title/Author and XMP |
| 15 | Bookmark | Outline entry title |
| 16 | Attachment | Embedded file containing the secret |
| 17 | Page thumbnail | `/Thumb` showing the secret |
| 18 | JPEG with EXIF | EXIF comment containing the secret |
| 19 | Hidden layer | Optional content group switched off |
| 20 | Incremental update | An earlier revision contains the secret; the latest revision doesn't |
| 21 | Partial glyph overlap | Mark rect clipping half of a character |
| 22 | Duplicate unmarked occurrence | Secret appears twice; only one is marked (gate must pass, and output must still contain exactly one) |
| 23 | Tight line spacing | Secret in the middle of three closely spaced lines; text mark. The lines above and below must be intact (Check E) |
| 24 | Vector signature, box too small | Secret drawn as curved paths that extend past the area mark. Normal mode: gate MUST fail on B3. With the box enlarged: gate passes and the paths are gone from the file |
| 25 | Background and table rules | Full-page background rectangle and table borders running under a mark. Gate passes; background and borders are intact outside the mark (Check E) |
| 26 | Encrypted PDF | Password-protected file with the secret in page text and in a form field |
| 27 | Font used only by the secret | After redaction the font must be gone from the file (Check C, rule 6) |

**Maximum mode:** run **every** fixture above a second time with Maximum mode on. The gate (§7.6) must pass, the output must contain zero extractable text per all three engines, and a raw-bytes search must not find the secret. Fixture 24 passes in Maximum mode even with the small box: the hidden part of the drawing cannot survive, and the part outside the box is visible, unmarked content.

### 10.2 Negative tests (the gate must fail)

- Output saved incrementally (simulate) → Check C fails.
- A black rectangle drawn over text with no real redaction (simulate a broken pipeline) → Check A fails.
- Metadata left in place → Check C fails.
- Image pixels not blanked, with the black box still drawn on top → Check B2 fails (B1 alone would pass; the test asserts that).
- A complex path left partly under a mark → Check B3 fails.
- An unmarked character or an unmarked graphic removed (simulate) → Check E fails.
- "Before" counts taken from the original instead of the working copy (simulate on fixture 12) → the coverage rule fails.
- Maximum mode: output that still contains a text layer or a font → Checks A and C fail.
- Maximum mode: a page rasterised blank or with the wrong rotation → Check D fails.

### 10.3 Other tests

- Coordinate mapping (rotation, crop, zoom).
- Normalisation function (unit tests with tricky Unicode).
- CSP and no-network e2e test (§8).
- Search list never persisted: an e2e test inspects `localStorage`, `IndexedDB` and cache storage after a full session and asserts no needle strings are present.
- No service worker registered after a full session (§8).
- Output opens and renders in all three engines without errors.

---

## 11. Repository layout

```
lethe/
├── SPEC.md
├── NOTES.md                  # decisions, library versions, licence notes, API deviations
├── index.html                # includes the CSP meta tag
├── src/
│   ├── main.ts
│   ├── ui/                   # top bar, thumbnails, page view, overlay, panel, report
│   ├── model/                # Mark, SearchList, normalise()
│   ├── workers/
│   │   ├── mupdf.worker.ts   # render, extract, flatten, redact, strip, save, pixel check, structure check
│   │   ├── pdfjs.worker.ts   # text extraction
│   │   └── pdfium.worker.ts  # text extraction (+ optional render)
│   ├── pipeline/             # orchestrates §6
│   └── gate/                 # orchestrates §7, produces GateResult
├── public/
│   └── pdfjs/                # cmaps/, standard_fonts/
├── tests/
│   ├── fixtures/             # generated
│   ├── fixtures-src/         # generator scripts
│   ├── unit/
│   ├── integration/          # pipeline + gate on each fixture
│   └── e2e/                  # Playwright
├── scripts/
│   └── publish-local.sh
└── serve/
    ├── serve.py
    ├── com.lethe.serve.plist
    └── README.md
```

---

## 12. Build phases

Finish each phase with passing tests before starting the next.

**Phase 0: feasibility spike (before any app code)**

Prove the risky assumptions with throwaway scripts, and record the results in `NOTES.md`:

- All three engines load and extract text **in Node** (for the tests) and **in a Web Worker under the §8 CSP** (for the app).
- A maintained PDFium WebAssembly build exists that does this. Record which one and its licence.
- MuPDF.js exposes everything the pipeline and gate need:
  - bake/flatten
  - redaction options for text, image pixels and "fully covered" line art
  - save options (full rewrite, garbage collection)
  - a tracing device for B3
  - decoding an image from a file for B2
  - building a new document from page images for §6.6

If any item fails, **stop and report to the owner with options**. Do not silently work around it or weaken a check.

**Phase 1: viewer**

- Vite + TypeScript scaffold, CSP meta tag, MuPDF worker.
- Open a PDF, render pages, thumbnails, zoom, page navigation.

**Phase 2: area redaction, end to end**

- Draw-box tool, marks list, flatten on open, working copy (§6.1).
- Pipeline §6.3–6.5.
- Gate checks B (B1–B3), C and E, and the report UI.
- Fixtures 1, 7, 11, 14–20, 24, 25 and 27, plus the negative tests for B, C and E.

**Phase 3: text redaction and three-engine check**

- Text selection (word snapping), find & mark all, unmarked-duplicate warning.
- pdf.js and PDFium workers, "before" counts on the working copy, Check A with the coverage rule.
- The remaining fixtures and negative tests.

**Phase 4: delivery and extras**

- Web app manifest (no service worker), `publish-local.sh`, `serve.py`, launchd plist and setup README.
- No-network, no-persistence and no-service-worker e2e tests.
- Maximum mode: §4.4 UI, §6.6 rasterise, §7.6 gate (including Check D), the Maximum-mode fixture runs and the negative tests.

---

## 13. Acceptance criteria

The project is done when:

1. All fixture tests in §10.1 pass in both normal and Maximum mode, and all negative tests in §10.2 fail the gate as intended.
2. A redacted fixture opens without warnings in Adobe Acrobat Reader and macOS Preview. *(The owner confirms this once at the end; it is not a per-file check.)*
3. The Playwright no-network test shows zero external requests across a full open → mark → redact → download session.
4. No search-list strings are found in any browser storage after a session.
5. The original file is byte-identical before and after a session.
6. `publish-local.sh` aborts if tests fail or the CSP meta tag is missing.
7. `NOTES.md` records the Phase 0 results, every library version, every licence, the chosen PDFium build, and any deviation from this spec.
8. The built app contains and registers no service worker.

---

## 14. Known limits

These are inherent and are not bugs. Show them in the app's help text and in `serve/README.md`.

- **Box size and position are visible.** A black box shows roughly how long the removed text was and where it sat. The app cannot hide that.
- **Only marked content is removed.** Anything visible that the user did not mark stays, in both modes.
- **Simple shapes under a mark stay in the file** in normal mode (straight lines and rectangles, such as table borders). They carry no content. Complex drawings are either removed or block the download (B3).
- **Leftover font data.** A font shared between redacted and unredacted text stays in the file, and it can still contain letter shapes for characters that now appear nowhere. This reveals at most which letters the document once used, not the words. Maximum mode removes it.
- **Maximum mode** loses selectable text and accessibility, and produces larger files.
