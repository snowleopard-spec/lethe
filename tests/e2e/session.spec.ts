// §8, §10.3, §13: full sessions in the built app under the real CSP header.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as mupdf from 'mupdf';

const FIX = path.resolve('tests/fixtures');
const SECRET = 'SECRET-7Q4X';
const ORIGIN = 'http://127.0.0.1:8766';
const sha = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function watchNetwork(page: Page): string[] {
  const external: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.startsWith(ORIGIN + '/') || u.startsWith('blob:' + ORIGIN) || u.startsWith('data:')) return;
    external.push(u);
  });
  return external;
}

async function open(page: Page, file: string) {
  await page.goto('/');
  await page.setInputFiles('input[type=file]', path.join(FIX, file));
}

async function findAndMark(page: Page, term: string) {
  await page.waitForSelector('.page canvas.render');
  await page.fill('input[type=search]', term);
  await page.press('input[type=search]', 'Enter');
  await expect(page.locator('.mark-row').first()).toBeVisible();
}

async function redact(page: Page) {
  await page.getByRole('button', { name: 'Redact & verify' }).click();
  await page.waitForSelector('.panel-head h2.ok, .panel-head h2.bad', { timeout: 150_000 });
}

function textOf(bytes: Uint8Array): string {
  const d = new mupdf.PDFDocument(bytes);
  let s = '';
  for (let i = 0; i < d.countPages(); i++) s += d.loadPage(i).toStructuredText('').asText();
  return s;
}

test('full session: open → mark → redact → download, with no network, storage or service worker', async ({ page }) => {
  const file = path.join(FIX, '22-duplicate.pdf');
  const before = sha(file);
  const external = watchNetwork(page);
  const cspViolations: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspViolations.push(m.text()); });

  await open(page, '22-duplicate.pdf');
  await findAndMark(page, SECRET);
  await expect(page.locator('.mark-row')).toHaveCount(2);
  // Draw a box too.
  await page.getByRole('button', { name: 'Box' }).click();
  const box = (await page.locator('.page').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.35, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.mark-row')).toHaveCount(3);

  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('22-duplicate_redacted.pdf');
  const out = new Uint8Array(fs.readFileSync((await download.path())!));
  expect(textOf(out)).not.toContain(SECRET);
  expect(Buffer.from(out).includes(Buffer.from(SECRET))).toBe(false);

  expect(cspViolations).toEqual([]); // the app itself never trips the CSP
  expect(external).toEqual([]);

  // §8: a deliberate request to another origin is blocked.
  const res = await page.evaluate(() => fetch('https://example.com').then(() => 'loaded', (e) => 'blocked: ' + String(e)));
  expect(res).toMatch(/^blocked/);

  // §10.3 / §13: no needle in any browser storage; no service worker.
  const storage = await page.evaluate(async () => {
    const dbs = indexedDB.databases ? await indexedDB.databases() : [];
    const cacheKeys = await caches.keys();
    const regs = await navigator.serviceWorker.getRegistrations();
    return {
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
      dbs: dbs.map((d) => d.name),
      cacheKeys,
      sw: regs.length,
    };
  });
  expect(storage.sw).toBe(0);
  expect(storage.dbs).toEqual([]);
  expect(storage.cacheKeys).toEqual([]);
  for (const v of [storage.local, storage.session]) expect(v.toLowerCase()).not.toContain('secret-7q4x');

  expect(cspViolations.some((v) => v.includes('example.com'))).toBe(true);
  expect(external).toEqual([]);
  expect(sha(file)).toBe(before); // original byte-identical
});

test('a failing gate shows NOT SAVED and no Download button', async ({ page }) => {
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  await page.mouse.move(b.x + 80 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + 140 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await expect(page.getByText('extends beyond your box')).toBeVisible();
  // No "Edit marks": the marks and the mode switch stay under the result (owner, 2026-12-19).
  await expect(page.getByRole('button', { name: 'Edit marks' })).toHaveCount(0);
  await expect(page.locator('.panel .mark-row')).toHaveCount(1);
  await page.getByRole('switch', { name: 'Maximum protection' }).click(); // as the B3 message suggests
  await expect(page.getByRole('switch', { name: 'Maximum protection' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: 'Redact & verify' })).toBeEnabled();
  await expect(page.locator('.panel-head h2')).toHaveText(/Marks/i);
});

test('under a passed result: per-mark coverage, and removing a mark continues editing', async ({ page }) => {
  await open(page, '22-duplicate.pdf');
  await findAndMark(page, SECRET);
  await expect(page.locator('.mark-row')).toHaveCount(2);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  await expect(page.locator('.panel .mark-row').first()).toContainText(/Verified by .*MuPDF/);
  await page.getByRole('button', { name: /^Remove mark/ }).first().click({ force: true });
  await expect(page.locator('.panel-head h2')).toHaveText(/Marks/i);
  await expect(page.locator('.mark-row')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
});

test('Redact the rest: a mark that cannot be verified is left out only after confirming, and named in the result', async ({ page }) => {
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await findAndMark(page, 'the landlord');
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  // A box cutting through the signature drawing: Check B3 fails on it (as in the test above).
  await page.mouse.move(b.x + 80 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + 140 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.mark-row')).toHaveCount(2);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  await page.getByRole('button', { name: 'Redact the rest…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Leave marks unredacted' });
  await expect(confirm).toContainText('Leave unverified mark unredacted');
  await expect(confirm).toContainText('Box');
  // Cancel keeps the failed result as it was.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redact the rest…' }).click();
  await page.getByRole('button', { name: 'Leave it unredacted, redact the rest' }).click();
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i, { timeout: 60_000 });
  await expect(page.locator('.notice.warn')).toContainText('Left unredacted:');
  await expect(page.locator('.notice.warn')).toContainText('page 1');
  await expect(page.locator('.panel .mark-row')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();
});

test('Redact the rest is not offered when a failure names no mark', async ({ page }) => {
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  await page.mouse.move(b.x + 80 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + 140 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  // The only mark failed: nothing would remain to redact.
  await expect(page.getByRole('button', { name: 'Redact the rest…' })).toHaveCount(0);
});

test('Accept redaction is always offered on a failed result: one click, then one Download; the preview stays redacted', async ({ page }) => {
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  // A box cutting through the signature drawing: B3 fails, nothing else is offered (owner, 2026-12-19).
  await page.mouse.move(b.x + 80 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + 140 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  // The failed result shows the redacted view (marks black, as in the output).
  await expect(page.locator('.page')).toHaveClass(/\bdone\b/);
  await expect(page.locator('.page .mk-area').first()).toHaveCSS('fill', 'rgb(0, 0, 0)');
  let downloads = 0;
  page.on('download', () => { downloads++; });
  const accept = page.getByRole('button', { name: 'Accept redaction' });
  // Coral outline (owner, 2026-12-19): the accent, not the plain hairline border.
  await expect(accept).toHaveCSS('border-top-color', 'rgb(255, 92, 77)');
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await accept.click();
  // Accepting saves nothing yet: the result gets the normal Download; no confirmation step.
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('.panel-head h2')).toHaveText(/Accepted · not verified/i);
  await expect(page.locator('.notice.warn')).toHaveText('Redaction accepted without passing every check');
  await expect(accept).toHaveCount(0); // no loop back
  await expect(page.locator('.page')).toHaveClass(/\bdone\b/);
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('24-vector-signature_redacted.pdf');
  expect(fs.statSync((await download.path())!).size).toBeGreaterThan(0);
  expect(downloads).toBe(1);
});

/** A box through the signature drawing of fixture 24 (Check B3 fails on it), x in user space. */
async function signatureBox(page: Page, x0: number, x1: number): Promise<void> {
  await page.getByRole('group', { name: 'Tool' }).getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  await page.mouse.move(b.x + x0 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + x1 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
}

test('an accepted failure is not asked about again in the same document; a new one is', async ({ page }) => {
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await signatureBox(page, 80, 140);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  await page.getByRole('button', { name: 'Accept redaction' }).click();
  await expect(page.locator('.panel-head h2')).toHaveText(/Accepted/i);
  // Another section, which passes on its own: the same failure stays accepted.
  await findAndMark(page, 'the landlord');
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Accepted · not verified/i);
  await expect(page.getByRole('button', { name: 'Accept redaction' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();
  // A new failure (a second box through the signature) must be accepted again.
  await signatureBox(page, 150, 210);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Not saved/i);
  await expect(page.getByRole('button', { name: 'Accept redaction' })).toBeVisible();
  // Opening the document again forgets what was accepted.
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await signatureBox(page, 80, 140);
  await redact(page);
  await expect(page.getByRole('button', { name: 'Accept redaction' })).toBeVisible();
});

test('Save log (Lethe.app): writes pending lines, then saves the log; not shown in a browser', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __calls: string[] }).__calls = [];
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { lines?: string[] }) => {
        const w = window as unknown as { __calls: string[] };
        if (cmd === 'log_append') w.__calls.push(...(args.lines ?? []).map((l) => `append:${JSON.parse(l).ev}`));
        if (cmd === 'log_export') { w.__calls.push('export'); return '20261221-112433Z-lethe.log'; }
      },
    };
  });
  await open(page, '01-plain.pdf');
  await page.getByRole('button', { name: 'Save log' }).click();
  await expect(page.locator('.readout')).toHaveText('Log saved');
  const calls: string[] = await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);
  expect(calls.indexOf('append:log-save')).toBeGreaterThan(-1);
  expect(calls.indexOf('export')).toBeGreaterThan(calls.indexOf('append:log-save'));
  expect(calls.filter((c) => c === 'export')).toHaveLength(1);
});

test('no Save log button in a plain browser', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await expect(page.getByRole('button', { name: 'Save log' })).toHaveCount(0);
});

test('encrypted PDF: password prompt, then redaction to an unencrypted copy', async ({ page }) => {
  await open(page, '26-encrypted.pdf');
  await page.getByLabel('Password').fill('wrong');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByText('That password did not open the file.')).toBeVisible();
  await page.getByLabel('Password').fill('lethe-test');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await findAndMark(page, SECRET);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  const out = new Uint8Array(fs.readFileSync((await download.path())!));
  const d = new mupdf.PDFDocument(out);
  expect(d.needsPassword()).toBe(false);
  expect(textOf(out)).not.toContain(SECRET);
});

test('Maximum mode: image-only output named _redacted_max.pdf, size shown before download', async ({ page }) => {
  const external = watchNetwork(page);
  await open(page, '01-plain.pdf');
  await findAndMark(page, SECRET);
  await page.getByRole('switch', { name: 'Maximum protection' }).click();
  await expect(page.getByRole('button', { name: '300 DPI' })).toBeVisible();
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  await expect(page.getByText('Maximum mode: pages saved as images')).toBeVisible();
  await expect(page.locator('.out-file .num')).toHaveText(/KB|MB/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  expect(download.suggestedFilename()).toBe('01-plain_redacted_max.pdf');
  const out = new Uint8Array(fs.readFileSync((await download.path())!));
  expect(textOf(out).trim()).toBe('');
  expect(external).toEqual([]);
});

test('the build contains no service worker and the CSP meta tag', async () => {
  const dist = path.resolve('dist');
  const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
  expect(html).toContain('http-equiv="Content-Security-Policy"');
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // no inline scripts
  expect(html).not.toMatch(/<style/);
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(dist).filter((x) => /\.(m?js|html)$/.test(x))) {
    const s = fs.readFileSync(f, 'utf8');
    expect(s, f).not.toMatch(/serviceWorker\s*\.\s*register/);
  }
  expect(walk(dist).some((f) => /(^|\/)(sw|service-worker)\.js$/.test(f))).toBe(false);
});

test('SPEC_B B4.2/B4.3: help shows the version with its git commit; no default context menu', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Open a PDF (⌘O)' })).toHaveCSS('color', 'rgb(255, 92, 77)');
  await page.getByRole('button', { name: 'Help' }).click();
  await expect(page.locator('.help .version')).toHaveText(/^Version \d+\.\d+\.\d+\+[0-9a-f]{7,}(\.dirty)?$/);
  // The help is the Terminal commands (owner, 2026-12-21).
  await expect(page.locator('.help code')).toContainText(['bash /Users/Shared/Lethe-install.sh', 'bash /Users/Shared/Lethe-send-logs.sh --clear']);
  await page.getByRole('button', { name: 'Close' }).click();
  const prevented = await page.evaluate(() => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(true);
});

// ---- Feedback fixes (2026-12-17) ----

/** Line centres of 01-plain.pdf as fractions of page height (lines at y≈67, 97, 127, 157 pt of 792). */
const LINE = { title: 67 / 792, ordinary: 97 / 792, secret: 127 / 792, after: 157 / 792 };

async function dragText(page: Page, fy: number, fx0 = 0.13, fx1 = 0.42) {
  const b = (await page.locator('.page').boundingBox())!;
  await page.mouse.move(b.x + b.width * fx0, b.y + b.height * fy);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * fx1, b.y + b.height * fy, { steps: 6 });
  return async () => page.mouse.up();
}

test('a text drag right after opening shows a live highlight and makes a mark', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  const up = await dragText(page, LINE.ordinary);
  await expect(page.locator('.sel-preview').first()).toBeVisible(); // feedback before release
  await up();
  await expect(page.locator('.mark-row')).toHaveCount(1);
});

test('the highlight follows the pointer: to the character, past the line end, and down to the next line', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.waitForTimeout(300); // characters prefetched
  const b = (await page.locator('.page').boundingBox())!;
  const at = (fx: number, fy: number) => [b.x + b.width * fx, b.y + b.height * fy] as const;
  const right = async () => Math.max(...(await page.locator('.sel-preview').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))));
  await page.mouse.move(...at(0.125, LINE.ordinary));
  await page.mouse.down();
  for (const fx of [0.2, 0.26, 0.31]) {
    await page.mouse.move(...at(fx, LINE.ordinary), { steps: 3 });
    expect(Math.abs((await right()) - at(fx, 0)[0]), `edge at ${fx}`).toBeLessThan(10); // within a character
  }
  await page.mouse.move(...at(0.8, LINE.ordinary), { steps: 3 }); // beyond the end of the line
  const lineEnd = await right();
  expect(lineEnd).toBeGreaterThan(at(0.4, 0)[0]);
  expect(lineEnd).toBeLessThan(at(0.6, 0)[0]);
  await page.mouse.move(...at(0.2, LINE.secret + 0.004), { steps: 3 }); // down onto the next line
  await expect(page.locator('.sel-preview')).toHaveCount(2);
  await page.mouse.up();
  await expect(page.locator('.mark-row')).toHaveCount(1);
});

test('after a result, marking more text continues editing without a button; re-selecting replaces a mark', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await (await dragText(page, LINE.ordinary))();
  await expect(page.locator('.mark-row')).toHaveCount(1);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  await expect(page.getByRole('button', { name: 'Back to editing' })).toHaveCount(0);
  await (await dragText(page, LINE.after))(); // straight on the page
  await expect(page.locator('.mark-row')).toHaveCount(2); // result discarded, back to the list
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Redact & verify' })).toBeEnabled();
  // Re-select part of the first line: replaces that mark instead of being ignored.
  await (await dragText(page, LINE.ordinary, 0.13, 0.25))();
  await expect(page.locator('.mark-row')).toHaveCount(2);
});

test('the side panel never repeats the marked text', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.fill('input[type=search]', SECRET);
  await page.press('input[type=search]', 'Enter');
  await expect(page.locator('.mark-row')).toHaveCount(1);
  await expect(page.locator('.mark-row')).toContainText('Text · 11 characters');
  await expect(page.locator('.panel')).not.toContainText(SECRET);
  await redact(page);
  await expect(page.locator('.panel-head h2')).toHaveText(/Verified/i);
  await expect(page.locator('.panel')).not.toContainText(SECRET);
});

test('the drag highlight is clearly visible on the page', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.waitForTimeout(300);
  const b = (await page.locator('.page').boundingBox())!;
  const y = b.y + b.height * LINE.ordinary;
  // A blank spot on the line's row, right of the text, before and during a drag that covers it.
  const spot = { x: b.x + b.width * 0.36, y };
  const pixel = async () => {
    const png = await page.screenshot({ clip: { x: spot.x - 1, y: spot.y - 1, width: 2, height: 2 } });
    return png;
  };
  const before = await pixel();
  await page.mouse.move(b.x + b.width * 0.125, y);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.42, y, { steps: 4 });
  const during = await pixel();
  await page.mouse.up();
  const rgb = async (png: Buffer) => page.evaluate(async (data) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
    return [...g.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, png.toString('base64'));
  const [a, d] = [await rgb(before), await rgb(during)];
  const diff = Math.max(...a.map((v, i) => Math.abs(v - d[i])));
  expect(diff, `page ${a} vs highlight ${d}`).toBeGreaterThan(40);
});

test('the side panel keeps its width with long unbroken text', async ({ page }) => {
  await open(page, '01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.evaluate(() => {
    const p = document.createElement('p');
    p.textContent = 'X'.repeat(400);
    document.querySelector('.panel-scroll')!.append(p);
  });
  const w = (await page.locator('.panel').boundingBox())!.width;
  expect(w).toBeLessThanOrEqual(321);
});

test('the diagnostic log has timings and gate details but no document text or file name', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __lines: string[] }).__lines = [];
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { lines: string[] }) => { if (cmd === 'log_append') (window as unknown as { __lines: string[] }).__lines.push(...args.lines); },
    };
  });
  // A failing session (text under a box over the signature) and a passing one.
  await open(page, '24-vector-signature.pdf');
  await page.waitForSelector('.page canvas.render');
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  const k = b.width / 612;
  await page.mouse.move(b.x + 80 * k, b.y + (792 - 505) * k);
  await page.mouse.down();
  await page.mouse.move(b.x + 140 * k, b.y + (792 - 475) * k, { steps: 4 });
  await page.mouse.up();
  await redact(page);
  await page.setInputFiles('input[type=file]', path.join(FIX, '01-plain.pdf'));
  await findAndMark(page, SECRET);
  await redact(page);
  await page.getByRole('button', { name: 'Download' }).click();
  await page.waitForTimeout(1200); // log batches flush after 500 ms
  const lines: string[] = await page.evaluate(() => (window as unknown as { __lines: string[] }).__lines);
  const all = lines.join('\n');
  const events = new Set(lines.map((l) => JSON.parse(l).ev));
  for (const ev of ['start', 'workers-start', 'open', 'opened', 'render', 'chars', 'find', 'apply', 'mark-geometry', 'step', 'gate', 'gate-detail', 'download', 'dup', 'timing', 'mem']) expect(events, ev).toContain(ev);
  // SPEC_C C8: where a run's time goes, numbers only.
  const timings = new Set(lines.map((l) => JSON.parse(l)).filter((l) => l.ev === 'timing').map((l) => l.what));
  for (const what of ['search-list', 'regions', 'load-output', 'E.chars', 'E.render', 'E.diff', 'C.raw', 'C.walk', 'C.jpeg', 'C.resources', 'E.same', 'E.pages-rendered']) expect(timings, what).toContain(what);
  expect(all).not.toContain(SECRET);
  expect(all).not.toContain('SECRET');
  expect(all).not.toMatch(/01-plain|24-vector|\.pdf/);
  for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
  if (process.env.LETHE_LOG_OUT) fs.appendFileSync(process.env.LETHE_LOG_OUT, lines.join('\n') + '\n');
});

test('marking does not re-render the page: one render per page view (SPEC_C C6)', async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as { __lines: string[] }).__lines = [];
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { lines: string[] }) => { if (cmd === 'log_append') (window as unknown as { __lines: string[] }).__lines.push(...args.lines); },
    };
  });
  await open(page, '22-duplicate.pdf');
  await findAndMark(page, SECRET); // two marks
  await expect(page.locator('.mark-row')).toHaveCount(2);
  // A box mark, a selection and Escape: none of them changes the page bitmap.
  await page.getByRole('button', { name: 'Box' }).click();
  const b = (await page.locator('.page').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.35, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.mark-row')).toHaveCount(3);
  await page.locator('.mark-main').first().click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800); // log batches flush after 500 ms
  const renders = async () => (await page.evaluate(() => (window as unknown as { __lines: string[] }).__lines))
    .map((l) => JSON.parse(l)).filter((l) => l.ev === 'render');
  const r = await renders();
  expect(r.filter((l) => l.page === 0 && !l.stale).length, JSON.stringify(r)).toBe(1);
});

test('Lethe.app confirms the save: saved, wrong size, and no answer', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    (window as unknown as { __lines: string[] }).__lines = [];
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { lines: string[] }) => { if (cmd === 'log_append') (window as unknown as { __lines: string[] }).__lines.push(...args.lines); },
    };
  });
  await open(page, '01-plain.pdf');
  await findAndMark(page, SECRET);
  await redact(page);
  const done = (r: { ok: boolean; name: string | null; bytes: number | null }) =>
    page.evaluate((x) => (window as unknown as { __letheDownloadDone: (r: unknown) => void }).__letheDownloadDone(x), r);
  const save = async () => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
    await expect(page.locator('.notice', { hasText: 'Saving…' })).toBeVisible();
    // The button itself shows the save (owner, 2026-12-21): disabled while saving.
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    return fs.statSync((await d.path())!).size;
  };

  // 1. Saved: the handler reports the right size → confirmed with the name.
  const size = await save();
  await done({ ok: true, name: '01-plain_redacted (1).pdf', bytes: size });
  await expect(page.locator('.notice.ok')).toContainText('Saved to Downloads as 01-plain_redacted (1).pdf');
  await expect(page.getByRole('button', { name: 'Saved · download again' })).toBeEnabled();

  // 2. Wrong size on disk → an error, never "Saved".
  await save();
  await done({ ok: true, name: '01-plain_redacted (2).pdf', bytes: 10 });
  await expect(page.locator('.notice.bad')).toContainText('wrong size');
  await expect(page.locator('.notice.ok')).toHaveCount(0);

  // 3. No answer from the handler → after 20 s, say it couldn't be confirmed.
  await save();
  await page.clock.fastForward(21_000);
  await expect(page.locator('.notice.bad')).toContainText('could not confirm');

  await page.clock.fastForward(1_000); // flush the log
  const lines: string[] = await page.evaluate(() => (window as unknown as { __lines: string[] }).__lines);
  const dd = lines.map((l) => JSON.parse(l)).filter((l) => l.ev === 'download-done');
  expect(dd.map((l) => [l.ok, l.sizeOk ?? null, l.suffix ?? null, l.why ?? null])).toEqual([[true, true, 1, null], [true, false, 2, null], [false, null, null, 'timeout']]);
  expect(lines.join('\n')).not.toMatch(/01-plain|\.pdf/);
});

test('content outside the visible page area is announced on opening; an ordinary PDF has no notice', async ({ page }) => {
  const d = new mupdf.PDFDocument();
  const F1 = d.addSimpleFont(new mupdf.Font('Helvetica'));
  for (let i = 0; i < 2; i++) {
    const p = d.addPage([0, 0, 612, 792], 0, { Font: { F1 } }, 'BT /F1 12 Tf 72 700 Td (visible) Tj ET BT /F1 12 Tf 72 50 Td (cropped away) Tj ET');
    p.put('CropBox', [0, 100, 612, 792]);
    d.insertPage(-1, p);
  }
  await page.goto('/');
  await page.setInputFiles('input[type=file]', { name: 'cropped.pdf', mimeType: 'application/pdf', buffer: Buffer.from(d.saveToBuffer('compress').asUint8Array()) });
  await expect(page.locator('.notice')).toHaveText('Content outside the visible area on 2 pages stays in the file. Maximum mode removes it.');
  await page.setInputFiles('input[type=file]', path.join(FIX, '01-plain.pdf'));
  await expect(page.locator('.file-name')).toHaveText('01-plain.pdf');
  await page.waitForSelector('.page canvas.render');
  await expect(page.locator('.notice')).toHaveCount(0);
});
