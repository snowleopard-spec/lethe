# Serving Lethe on the main account

Lethe is a static web app. The `pygolab` account builds it and publishes it to
`/Users/Shared/lethe/` with `scripts/publish-local.sh`. The main account serves that
folder on `http://127.0.0.1:8765` with `serve.py` (Python standard library only)
and uses it as an installed app.

The port is fixed at **8765**. The installed app is tied to that exact origin.

## One-time setup (main account)

Follow [`SETUP.md`](../SETUP.md) at the top of the repo: a step-by-step walkthrough
(review and copy `serve.py`, install the launch agent, install the app, first run).

## Updating

In the `pygolab` account:

```sh
npm run publish-local
```

This runs the tests and the build, and aborts if either fails or if the built
`index.html` lacks the CSP meta tag. It then syncs `dist/` into
`/Users/Shared/lethe/` (directories 755, files 644). Reload the app to pick up
the new version.

## What the server does

- Binds to `127.0.0.1` only, never `0.0.0.0`.
- Sends the Content-Security-Policy header on every response (no network
  access outside the server itself, no inline scripts), plus
  `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: no-referrer`.
- Serves `.wasm`, `.mjs`, `.js`, `.webmanifest` and the font files with the
  correct types.
- Has no upload endpoint and never sees your PDFs. Everything happens in the
  browser tab and is discarded when you close the document or the tab.

## Uninstall

See the end of [`SETUP.md`](../SETUP.md).

## Known limits

These are inherent and are not bugs.

- **Box size and position are visible.** A black box shows roughly how long the
  removed text was and where it sat. The app cannot hide that.
- **Only marked content is removed.** Anything visible that you did not mark
  stays, in both modes.
- **Simple shapes under a mark stay in the file** in normal mode (straight lines
  and rectangles, such as table borders). They carry no content. Complex drawings
  are either removed or block the download.
- **Leftover font data.** A font shared between redacted and unredacted text stays
  in the file, and it can still contain letter shapes for characters that now
  appear nowhere. This reveals at most which letters the document once used, not
  the words. Maximum mode removes it.
- **Maximum mode** loses selectable text and accessibility, and produces larger
  files.
