import { expect, test } from '@playwright/test';
import { POS } from '../playwright.config.js';
import { signInToTill, watchCsp } from './helpers.js';

// Phone first: the stock app opens on a narrow screen.
test.use({ viewport: { width: 420, height: 900 }, permissions: ['camera'], acceptDownloads: true });

test('labels from a camera scan and a partial stocktake with list', async ({ page }) => {
  const csp = watchCsp(page);
  await signInToTill(page);
  // A failed earlier attempt (CI retry) may have left its stocktake open; it would block this one.
  const open = (await (await page.request.get(`${POS}/inventory/stocktakes`)).json()) as Array<{
    id: string;
    reference: string;
    status: string;
  }>;
  for (const s of open.filter((s) => s.status === 'open' && s.reference.startsWith('E2E '))) {
    expect((await page.request.post(`${POS}/inventory/stocktakes/${s.id}/cancel`)).ok()).toBe(true);
  }

  // Labels: the fake camera shows the label of 2900000000018 (zxing wasm or BarcodeDetector).
  await page.getByRole('button', { name: 'Etiketten' }).click();
  await page.getByRole('button', { name: 'Kamera' }).click();
  const scanned = page.getByText(/Gescannt: \d{13}/);
  await expect(scanned).toBeVisible({ timeout: 30_000 });
  const code = /\d{13}/.exec(await scanned.innerText())?.[0] ?? '';
  expect(code).toBe('2900000000018');
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.locator('nav[aria-label="Lager"]')).toContainText(/Etiketten \(\d+\)/);
  const [labels] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /PDF erstellen/ }).click(),
  ]);
  expect(labels.suggestedFilename()).toMatch(/\.pdf$/);

  // Stocktake: one category in the shop, count by code, overwrite, review, close.
  await page.getByRole('button', { name: 'Inventur' }).click();
  await page.getByRole('button', { name: 'Neue Inventur' }).click();
  await page.getByLabel('Bezeichnung').fill(`E2E Inventur ${Date.now()}`);
  const area = page.getByLabel('Bereich (Kategorie oder Marke)');
  const category = await area
    .locator('optgroup[label="Kategorie"] option')
    .first()
    .getAttribute('value');
  await area.selectOption(category ?? '');
  // The hidden register management (view Kassen) has a location field of its own.
  await page.getByLabel('Lagerort').filter({ visible: true }).selectOption('shop');
  await page.getByRole('button', { name: 'Eröffnen' }).click();
  await expect(page.getByText(/von \d+ Artikeln im Laden gezählt/)).toBeVisible();

  const counted = page.locator('section p.text-3xl');
  for (const expected of [/^\s*1\b/, /^\s*2\b/]) {
    await page.locator('#count-code').fill(code);
    await page.getByRole('button', { name: '+1' }).click();
    await expect(counted).toHaveText(expected);
  }
  await page.locator('#count-overwrite').fill('3');
  await page.getByRole('button', { name: 'Setzen' }).click();
  await expect(counted).toHaveText(/^\s*3\b/);

  await page.getByRole('button', { name: 'Differenzen prüfen und abschliessen' }).click();
  await expect(page.getByText(/Differenzen \(\d+\)/)).toBeVisible();
  await page.getByRole('button', { name: 'Inventur abschliessen und buchen' }).click();
  await expect(page.getByText('Inventurliste als PDF')).toBeVisible();
  await expect(page.locator('main')).toContainText('abgeschlossen');
  for (const [name, extension] of [
    ['Inventurliste als PDF', '.pdf'],
    ['CSV', '.csv'],
  ] as const) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name, exact: true }).click(),
    ]);
    expect(file.suggestedFilename().endsWith(extension), file.suggestedFilename()).toBe(true);
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk as Buffer);
    const content = Buffer.concat(chunks);
    if (extension === '.pdf') expect(content.subarray(0, 5).toString()).toBe('%PDF-');
    else expect(content.toString('utf8')).toMatch(/^\uFEFF"code";"artikel";[\s\S]*"2900000000018"/);
  }
  expect(csp).toEqual([]);
});
