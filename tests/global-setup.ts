// Regenerate fixtures before the suite if any are missing.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export default function setup(): void {
  const dir = path.join(__dirname, 'fixtures');
  const have = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.pdf')).length : 0;
  if (have < 30) execFileSync(process.execPath, [path.join(__dirname, 'fixtures-src', 'generate.mjs')], { stdio: 'inherit' });
}
