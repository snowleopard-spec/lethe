// What a result claims must match its output, also when things overlap: marks that arrive while
// a run is going, a second PDF opened while the first is loading, a new PDF after a save.
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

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
