import { expect, type Page } from '@playwright/test';
import { POS } from '../playwright.config.js';

export const adminPassword = (): string => {
  const password = process.env.ADMIN_PW;
  if (!password) throw new Error('set ADMIN_PW');
  return password;
};

/** Signs in to the till app as superadmin (store management rights). */
export async function signInToTill(page: Page): Promise<void> {
  await page.goto(POS);
  await page.getByLabel('Benutzername').fill('superadmin');
  await page.getByLabel('Passwort').fill(adminPassword());
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('button', { name: 'Abmelden' })).toBeVisible();
}

/** Collects Content-Security-Policy violations reported on the console. */
export function watchCsp(page: Page): string[] {
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/Content.Security.Policy|Refused/i.test(m.text())) violations.push(m.text());
  });
  return violations;
}
