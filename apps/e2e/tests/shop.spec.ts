import { expect, test } from '@playwright/test';
import { SHOP } from '../playwright.config.js';
import { watchCsp } from './helpers.js';

test('catalogue, search, cart and demo checkout', async ({ page, browser, context }) => {
  const csp = watchCsp(page);
  await page.goto(`${SHOP}/sortiment`);
  await expect(page.locator('main a[href*="/produkt/"]').first()).toBeVisible();
  // Every card shows a photo or, without one, the drawing of its article type.
  const cards = page.locator('main a[href*="/produkt/"]');
  const pictured = page.locator('main a[href*="/produkt/"]:has(img, svg)');
  expect(await pictured.count()).toBe(await cards.count());

  await page.goto(`${SHOP}/suche?q=Overall`);
  const hit = page.locator('main a[href*="/produkt/"]').first();
  await expect(hit).toBeVisible();
  await hit.click();
  await page.waitForURL(/\/produkt\//);
  await expect(page.locator('main')).toContainText('CHF');

  await page.getByRole('button', { name: 'In den Warenkorb' }).click();
  await expect(page.getByText('Im Warenkorb.')).toBeVisible();
  await expect(page.locator('header')).toContainText(/Warenkorb\s*\(1\)/);

  await page.goto(`${SHOP}/warenkorb`);
  await page.getByRole('button', { name: /eins mehr/ }).click();
  await expect(page.locator('main')).toContainText(/2 ×|nicht mehr genug verfügbar/);

  await page.getByRole('link', { name: 'Zur Kasse' }).click();
  await page.waitForURL(/\/kasse$/);
  await page.getByLabel('Vorname').fill('Erika');
  await page.getByLabel('Nachname').fill('Muster');
  await page.getByLabel('E-Mail').fill('erika@example.com');
  await page.getByRole('button', { name: 'Weiter zur Zahlung' }).click();
  await expect(page.getByRole('heading', { name: 'Zahlung' })).toBeVisible();
  // Without Stripe keys the shop offers the demo payment only.
  await expect(page.locator('main')).toContainText('Demo-Bestellung');
  await expect(page.locator('main')).not.toContainText('Jetzt bezahlen');

  await page.getByRole('button', { name: 'Demo-Bestellung abschliessen' }).click();
  await page.waitForURL(/\/bestellung\//, { timeout: 30_000 });
  await expect(page.locator('main')).toContainText('Bestellnummer');
  await expect(page.locator('header')).not.toContainText(/Warenkorb\s*\(/);
  const order = new URL(page.url()).pathname;

  // Another session must not see the order.
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  const foreign = await other.goto(`${SHOP}${order}`);
  expect(foreign?.status()).toBe(404);
  await expect(other.locator('body')).not.toContainText(/Bestellnummer|erika@example/);
  await otherContext.close();

  const session = (await context.cookies()).find((c) => c.name === 'zero7_session');
  expect(session?.httpOnly && session.secure).toBe(true);
  expect(csp).toEqual([]);
});

test('account sign-in error is translated', async ({ page }) => {
  await page.goto(`${SHOP}/konto`);
  const form = page.locator('form', { has: page.getByRole('heading', { name: 'Anmelden' }) });
  await form.getByLabel('E-Mail').fill('nobody@example.com');
  await form.getByLabel('Passwort').fill('wrong-password-123');
  await form.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByText('E-Mail oder Passwort ist falsch.')).toBeVisible();
});

for (const [path, content] of [
  ['/impressum', /Example Store[\s\S]*shop@example\.com/],
  ['/datenschutz', /Stripe[\s\S]*EDÖB/],
  ['/agb', /7 Tage/],
  ['/kontakt', /Uraniastrasse 35/],
  ['/jobs', /Spontanbewerbungen/],
  ['/fr/datenschutz', /Politique de confidentialité/],
  ['/en/click-collect', /Uraniastrasse/],
] as const) {
  test(`page ${path}`, async ({ page }) => {
    const response = await page.goto(`${SHOP}${path}`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('main')).toContainText(content);
  });
}
