# serve.py: the e2e test server

Lethe now ships as a standalone Mac app (`SPEC_B.md`, install steps in `SETUP.md`), so
nothing serves it on the main account any more. `serve.py` stays in the repo only as
the test server for the Playwright e2e runs (SPEC_B B6.1), because it sends the real
CSP and security headers, as the browser build would get them.

Playwright starts it itself (`playwright.config.ts`):

```sh
/usr/bin/python3 serve/serve.py --root dist --port 8766
```

Use the Mac's built-in `/usr/bin/python3`. Homebrew's Python 3.15.1 has a bug in its
HTTP server: it accepts the socket but never serves (see `PROGRESS.md`).

What it does:

- binds to `127.0.0.1` only;
- serves the given folder with the `SPEC.md` §8 CSP header and `nosniff`,
  `no-referrer` and `no-store` headers;
- serves `.wasm` as `application/wasm` and `.mjs` as JavaScript.

The launchd agent that used to run it on the main account was removed. `SETUP.md`
explains how to remove it if it was ever installed.
