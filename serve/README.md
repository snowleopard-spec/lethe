# Serving Lethe on the main account

Lethe is a static web app. The `pygolab` account builds it and publishes it to
`/Users/Shared/lethe/` with `scripts/publish-local.sh`. The main account serves that
folder on `http://127.0.0.1:8765` with `serve.py` (Python standard library only)
and uses it as an installed app.

The port is fixed at **8765**. The installed app is tied to that exact origin.

## One-time setup (main account)

1. **Review and copy `serve.py`** to a folder the main account owns. Builds never
   overwrite this copy.

   ```sh
   mkdir -p ~/Library/Application\ Support/Lethe
   cp /path/to/lethe/serve/serve.py ~/Library/Application\ Support/Lethe/serve.py
   less ~/Library/Application\ Support/Lethe/serve.py   # read it: about 40 lines
   ```

2. **Install the launch agent** so the server starts at login and restarts if it
   stops. There is no offline cache, so the app needs the server running.

   ```sh
   sed "s/MAIN_USER/$(whoami)/" /path/to/lethe/serve/com.lethe.serve.plist \
     > ~/Library/LaunchAgents/com.lethe.serve.plist
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.lethe.serve.plist
   ```

   Check it: `curl -sI http://127.0.0.1:8765/ | head -1` should print `HTTP/1.0 200 OK`.
   The log is `/tmp/com.lethe.serve.log`.

   The agent stays down until the first publish has happened: `serve.py` refuses to
   start without `index.html`, and launchd retries every 10 seconds.

3. **Open `http://127.0.0.1:8765`** in Chrome or Edge, then install it as an app:
   menu ⋮ → *Cast, save and share* → *Install page as app* (Chrome), or
   *Apps → Install this site as an app* (Edge). In Safari, use *File → Add to Dock*.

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

```sh
launchctl bootout gui/$(id -u)/com.lethe.serve
rm ~/Library/LaunchAgents/com.lethe.serve.plist
rm -r ~/Library/Application\ Support/Lethe
```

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
