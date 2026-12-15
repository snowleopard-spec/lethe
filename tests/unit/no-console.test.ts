// §5.2: no console output of document text. App code may not call console.* at all.
import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}

it('src/ contains no console.* calls and no storage APIs', () => {
  const bad: string[] = [];
  for (const f of files(path.join(__dirname, '..', '..', 'src')).filter((f) => /\.(ts|js)$/.test(f))) {
    const s = fs.readFileSync(f, 'utf8');
    if (/\bconsole\s*\.\s*\w+\s*\(/.test(s)) bad.push(`${f}: console`);
    if (/\b(localStorage|sessionStorage|indexedDB|caches\.open|serviceWorker\.register)\b/.test(s)) bad.push(`${f}: storage or service worker`);
  }
  expect(bad).toEqual([]);
});
