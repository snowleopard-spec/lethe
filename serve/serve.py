#!/usr/bin/env python3
"""Lethe local server: serves the built app on 127.0.0.1 only, with the CSP header.

Standard library only. Review once, then keep your own copy (builds never overwrite it).
Usage: python3 serve.py [--root DIR] [--port N]   (defaults: /Users/Shared/lethe, 8765)
"""
import argparse, http.server, os, sys

CSP = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; "
       "img-src 'self' blob: data:; style-src 'self'; font-src 'self'; connect-src 'self'; "
       "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")

class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".wasm": "application/wasm", ".mjs": "text/javascript", ".js": "text/javascript",
                      ".webmanifest": "application/manifest+json", ".bcmap": "application/octet-stream",
                      ".pfb": "application/octet-stream", ".ttf": "font/ttf", ".woff2": "font/woff2"}

    def end_headers(self):
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def log_message(self, *args):  # keep the terminal quiet
        pass

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="/Users/Shared/lethe")
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    if not os.path.isfile(os.path.join(a.root, "index.html")):
        sys.exit(f"lethe: {a.root}/index.html is missing; refusing to start")
    handler = lambda *h: Handler(*h, directory=a.root)
    with http.server.ThreadingHTTPServer(("127.0.0.1", a.port), handler) as srv:
        print(f"Lethe on http://127.0.0.1:{a.port}", flush=True)
        srv.serve_forever()

if __name__ == "__main__":
    main()
