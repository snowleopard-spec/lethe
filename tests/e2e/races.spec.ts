// What a result claims must match its output, also when things overlap: marks that arrive while
// a run is going, a second PDF opened while the first is loading, a new PDF after a save.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';

const FIX = path.resolve('tests/fixtures');
const SECRET = 'SECRET-7Q4X';

async function open(page: Page, file: string) {
  await page.setInputFiles('input[type=file]', path.join(FIX, file));
  await page.waitForSelector('.page canvas.render');
  await expect(page.locator('.file-name')).toHaveText(file);
}
async function find(page: Page, term: string) {
  await page.fill('input[type=search]', term);
  await page.press('input[type=search]', 'Enter');
  await expect(page.locator('.mark-row').first()).toBeVisible();
}
const heading = (page: Page) => page.locator('.panel-head h2');

test('marks found while a run is going are never shown as redacted by it', async ({ page }) => {
  await page.goto('/');
  await open(page, '22-duplicate.pdf');
  await find(page, 'ordinary line');
  await expect(page.locator('.mark-row')).toHaveCount(1);
  // Search for the secret and start the run before the search has answered.
  await page.evaluate((term) => {
    const input = document.querySelector<HTMLInputElement>('input[type=search]')!;
    input.value = term;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Redact & verify')!.click();
  }, SECRET);
  await expect(page.locator('.mark-row')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Redact & verify' })).toBeEnabled({ timeout: 60_000 });
  await expect(heading(page)).toHaveText(/Marks/i); // back to editing, not "Verified"
  await expect(page.getByRole('button', { name: 'Download' })).toHaveCount(0);
  // The next run covers all three.
  await page.getByRole('button', { name: 'Redact & verify' }).click();
  await expect(heading(page)).toHaveText(/Verified/i, { timeout: 60_000 });
  await expect(page.locator('.mark-row')).toHaveCount(3);
});

test('a PDF opened while another is still loading: the last one opens, without an error', async ({ page }) => {
  // The first has many pages, so it is still being prepared when the second is dropped.
  const big = new mupdf.PDFDocument();
  const font = big.addSimpleFont(new mupdf.Font('Helvetica'));
  const text = Array.from({ length: 40 }, (_, i) => `BT /F1 10 Tf 72 ${750 - i * 17} Td (Line ${i} of a long document with ordinary words on it.) Tj ET`).join('\n');
  for (let i = 0; i < 400; i++) big.insertPage(-1, big.addPage([0, 0, 612, 792], 0, { Font: { F1: font } }, text));
  const first = Buffer.from(big.saveToBuffer('compress').asUint8Array()).toString('base64');
  const second = fs.readFileSync(path.join(FIX, '01-plain.pdf')).toString('base64');
  for (const delay of [20, 400]) { // while the engines start; while the first PDF is prepared
    await page.goto('/');
    const errors = await page.evaluate(async ({ files, delay }) => {
      const seen: string[] = [];
      new MutationObserver(() => { const t = document.querySelector('.error-text')?.textContent; if (t) seen.push(t); }).observe(document.body, { childList: true, subtree: true });
      for (const f of files) {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: 'application/pdf' }));
        window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, delay));
      }
      await new Promise((r) => setTimeout(r, 4000));
      return seen;
    }, { files: [{ name: 'big.pdf', data: first }, { name: '01-plain.pdf', data: second }], delay });
    expect(errors, `delay ${delay}`).toEqual([]);
    await expect(page.locator('.file-name')).toHaveText('01-plain.pdf');
    await expect(page.locator('.thumb')).toHaveCount(1);
  }
});

test('a new PDF after a save does not inherit "Saved"', async ({ page }) => {
  await page.addInitScript(() => { (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke: async () => null }; });
  await page.goto('/');
  await open(page, '01-plain.pdf');
  await find(page, SECRET);
  await page.getByRole('button', { name: 'Redact & verify' }).click();
  await expect(heading(page)).toHaveText(/Verified/i, { timeout: 60_000 });
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  const bytes = fs.statSync((await d.path())!).size;
  await page.evaluate((n) => (window as unknown as { __letheDownloadDone: (r: unknown) => void }).__letheDownloadDone({ ok: true, name: '01-plain_redacted.pdf', bytes: n }), bytes);
  await expect(page.locator('.notice.ok')).toBeVisible();
  await open(page, '22-duplicate.pdf');
  await find(page, SECRET);
  await page.getByRole('button', { name: 'Redact & verify' }).click();
  await expect(heading(page)).toHaveText(/Verified/i, { timeout: 60_000 });
  await expect(page.locator('.notice.ok')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
});
