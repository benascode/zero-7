import { expect, test, type Page } from '@playwright/test';
import { signInToTill, watchCsp } from './helpers.js';

const TABLET = { width: 1024, height: 768 };
const CODE = '2900000000018'; // sample stock: Wollfleece-Overall 62

/** Parses an amount like "CHF 119.00" or "CHF 1’234.50" into Rappen. */
const rappenOf = (text: string): number => {
  const match = /CHF\s*([\d’'.,\s]+)/.exec(text);
  if (!match?.[1]) throw new Error(`no CHF amount in "${text}"`);
  return Math.round(Number(match[1].replace(/[’'\s]/g, '').replace(',', '.')) * 100);
};

async function openManagement(page: Page) {
  await signInToTill(page);
  await page.getByRole('button', { name: 'Kassen', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kassen', level: 1 })).toBeVisible();
}

test('store management creates registers and pairs a device that sells', async ({ browser }) => {
  // --- Store management (tablet) ------------------------------------------------------
  const managerContext = await browser.newContext({ viewport: TABLET });
  const manager = await managerContext.newPage();
  const csp = watchCsp(manager);
  await openManagement(manager);
  const list = manager.getByRole('list');
  const central = list.getByRole('listitem').filter({ hasText: 'Zentrale Kasse mit Bargeld' });
  // Scoped: the hidden till view has a loading text of its own.
  await expect(manager.getByText('Lädt …').filter({ visible: true })).toHaveCount(0);
  if ((await central.count()) === 0) {
    await manager.getByLabel('Name').fill('Zentrale Kasse');
    await manager.getByLabel('Zentrale Kasse mit Bargeld').check();
    await manager.getByRole('button', { name: 'Kasse anlegen' }).click();
    await expect(central).toHaveCount(1);
  }
  // Only one central register: the option is locked once it exists.
  await expect(manager.getByLabel('Zentrale Kasse mit Bargeld')).toBeDisabled();

  const mobileName = `Mobile Kasse E2E ${Date.now()}`;
  await manager.getByLabel('Name').fill(mobileName);
  await manager.getByRole('button', { name: 'Kasse anlegen' }).click();
  const mobile = list.getByRole('listitem').filter({ hasText: mobileName });
  await expect(mobile).toContainText('Mobil: TWINT und Karte');
  await expect(mobile).toContainText('kein Gerät gekoppelt');

  await central.getByRole('button', { name: 'Koppel-Code' }).click();
  const pairing = manager.locator('section[aria-live="polite"]');
  await expect(pairing).toContainText(/gültig bis \d{2}:\d{2} Uhr/);
  const code = (await pairing.locator('p.font-mono').innerText()).trim();
  expect(code).toMatch(/^[A-Z0-9-]{6,20}$/);

  // --- New device: pair with the code, open, sell, close ------------------------------
  const deviceContext = await browser.newContext({ viewport: TABLET });
  const device = await deviceContext.newPage();
  const deviceCsp = watchCsp(device);
  await signInToTill(device);
  await expect(device.getByRole('heading', { name: 'Gerät als Kasse koppeln' })).toBeVisible();
  await device.getByPlaceholder(/Code/).fill(code);
  await device.getByRole('button', { name: 'Koppeln' }).click();

  // A session left open by an earlier run is closed first.
  const open = device.getByRole('heading', { name: /öffnen$/ });
  const close = device.getByRole('button', { name: 'Kasse schliessen' });
  await expect(open.or(close)).toBeVisible();
  if (await close.isVisible()) {
    await close.click();
    await expect(open).toBeVisible();
  }
  await device.getByLabel('Wechselgeld in der Schublade (CHF)').fill('200');
  await device.getByRole('button', { name: 'Kasse öffnen' }).click();

  await device.getByPlaceholder('Strichcode manuell eingeben').fill(CODE);
  await device.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(device.getByRole('status')).toContainText('hinzugefügt');
  await device.getByRole('button', { name: 'Bar', exact: true }).click();
  const paid = device.getByRole('status');
  await expect(paid).toContainText(/Beleg \S+: CHF\s\S+ bezahlt/);
  const payable = rappenOf(await paid.innerText());

  // The drawer holds the float plus the sale: no difference.
  await device.getByPlaceholder('Gezählt CHF').fill(((20_000 + payable) / 100).toFixed(2));
  await close.click();
  await expect(device.getByText(/Letzter Abschluss: \d+ Belege/)).toBeVisible();
  await expect(device.getByText(/Differenz CHF\s*0\.00/)).toBeVisible();

  // --- Management sees the paired device ----------------------------------------------
  await manager.getByRole('button', { name: 'Kasse', exact: true }).click();
  await manager.getByRole('button', { name: 'Kassen', exact: true }).click();
  await expect(central).toContainText(/(?<!kein )Gerät gekoppelt/);
  expect([...csp, ...deviceCsp]).toEqual([]);
  await Promise.all([managerContext.close(), deviceContext.close()]);
});
