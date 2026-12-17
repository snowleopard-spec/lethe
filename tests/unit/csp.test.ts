// SPEC_B B4.3: one CSP everywhere. main.rs sets it on every response; it must equal the
// index.html meta policy plus frame-ancestors, and match tauri.conf.json.
import { test, expect } from 'vitest';
import fs from 'node:fs';

const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(fs.readFileSync('index.html', 'utf8'))![1]!;
const expected = `${meta}; frame-ancestors 'none'`;

test('main.rs CSP equals the index.html policy plus frame-ancestors', () => {
  const rs = /const CSP: &str = "([^"]+)";/.exec(fs.readFileSync('src-tauri/src/main.rs', 'utf8'));
  expect(rs?.[1]).toBe(expected);
});

test('tauri.conf.json CSP matches', () => {
  const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  expect(conf.app.security.csp).toBe(expected);
  expect(conf.app.withGlobalTauri).toBe(false);
  expect(conf.app.security.capabilities).toEqual(['main']);
});

test('the only capability grants only the log command', () => {
  const files = fs.readdirSync('src-tauri/capabilities');
  expect(files).toEqual(['main.json']);
  const cap = JSON.parse(fs.readFileSync('src-tauri/capabilities/main.json', 'utf8'));
  expect(cap.windows).toEqual(['main']);
  expect(cap.permissions).toEqual(['allow-log-append']);
});

test('entitlements are exactly the four in SPEC_B B3.1', () => {
  const keys = [...fs.readFileSync('src-tauri/Entitlements.plist', 'utf8').matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]).sort();
  expect(keys).toEqual([
    'com.apple.security.app-sandbox',
    'com.apple.security.files.downloads.read-write',
    'com.apple.security.files.user-selected.read-only',
    'com.apple.security.network.client',
  ]);
});
