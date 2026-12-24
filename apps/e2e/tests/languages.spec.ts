import { expect, test } from '@playwright/test';
import { POS } from '../playwright.config.js';
import { adminPassword, watchCsp } from './helpers.js';

test('the till follows the browser language and keeps a chosen one', async ({ browser }) => {
  // A French browser gets the French till without choosing anything.
  const frenchContext = await browser.newContext({ locale: 'fr-CH' });
  const french = await frenchContext.newPage();
  await french.goto(POS);
  await expect(french.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(french.locator('html')).toHaveAttribute('lang', 'fr');
  await frenchContext.close();

  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  const csp = watchCsp(page);
  await page.goto(POS);
  await expect(page.getByRole('heading', { name: 'Anmeldung' })).toBeVisible();

  // Chosen on the sign-in page, the language stays after signing in and reloading.
  await page.getByLabel('Sprache').selectOption('it');
  await page.getByLabel('Nome utente').fill('superadmin');
  await page.getByLabel('Password').fill(adminPassword());
  await page.getByRole('button', { name: 'Accedi' }).click();
  // The header wraps on a narrow phone: every control stays on screen.
  await expect(page.getByRole('button', { name: 'Esci' })).toBeInViewport({ ratio: 1 });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Cassa', exact: true })).toBeVisible();

  // Switching inside the app translates the open view at once.
  await page.getByLabel('Lingua').selectOption('en');
  await page.getByRole('button', { name: 'Storage', exact: true }).click();
  await expect(page.getByPlaceholder('Scan or type a barcode')).toBeVisible();
  await page.getByPlaceholder('Scan or type a barcode').fill('1234');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('Invalid code 1234: wrong length or check digit')).toBeVisible();

  await page.getByLabel('Language').selectOption('de');
  await expect(page.getByRole('button', { name: 'Abmelden' })).toBeVisible();
  expect(csp).toEqual([]);
  await context.close();
});
