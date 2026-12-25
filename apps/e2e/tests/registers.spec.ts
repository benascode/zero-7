import { expect, test, type Page } from '@playwright/test';
import { LOCAL } from '../playwright.config.js';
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

  // Closing is its own step: count the drawer (default: what should be in it), confirm a difference.
  const open = device.getByRole('heading', { name: /öffnen$/ });
  const close = device.getByRole('button', { name: 'Kasse schliessen' });
  const closing = device.getByRole('region', { name: 'Kassenabschluss' });
  const closeRegister = async (counted?: string) => {
    await close.click();
    const expected = closing.locator('div', { hasText: 'Soll in der Schublade' }).locator('dd');
    await expect(expected).toBeVisible();
    await closing
      .getByLabel('Gezähltes Bargeld (CHF)')
      .fill(counted ?? (await expected.innerText()).replace(/[^\d.]/g, ''));
    const recount = closing.getByLabel('Nachgezählt – Differenz so buchen');
    if (await recount.isVisible()) await recount.check();
    await closing.getByRole('button', { name: 'Kasse jetzt schliessen' }).click();
  };

  // A session left open by an earlier run is closed first.
  await expect(open.or(close)).toBeVisible();
  if (await close.isVisible()) {
    await closeRegister();
    await expect(open).toBeVisible();
  }
  await device.getByLabel('Wechselgeld in der Schublade (CHF)').fill('200');
  await device.getByRole('button', { name: 'Kasse öffnen' }).click();

  const scan = async () => {
    await device.getByPlaceholder('Strichcode manuell eingeben').fill(CODE);
    await device.getByRole('button', { name: 'Hinzufügen' }).click();
  };
  await scan();
  await expect(device.getByRole('status')).toContainText('hinzugefügt');
  await device.getByRole('button', { name: 'Bar', exact: true }).click();
  await device
    .getByRole('region', { name: 'Barzahlung' })
    .getByRole('button', { name: 'Passend' })
    .click();
  const paid = device.getByRole('status');
  await expect(paid).toContainText(/Beleg \S+: CHF\s\S+ bezahlt/);
  const payable = rappenOf(await paid.innerText());
  const cashNumber = /Beleg (\S+):/.exec(await paid.innerText())?.[1] ?? '';

  // --- Receipt: 80 mm view with VAT summary, sent by e-mail ------------------------------
  await device.getByRole('button', { name: `Beleg ${cashNumber} drucken oder senden` }).click();
  const receiptView = device.getByRole('dialog', { name: `Beleg ${cashNumber}` });
  const paper = receiptView.locator('.receipt-paper');
  await expect(paper).toContainText(`Beleg ${cashNumber}`);
  // The VAT summary belongs on the receipt of a VAT-registered store only: a UID with the
  // suffix MWST, TVA or IVA (STORE_UID, vatRegistered in @zero7/shared).
  const vatRegistered = /CHE-\d{3}\.\d{3}\.\d{3} (MWST|TVA|IVA)/.test(await paper.innerText());
  // The Compose stack of CI sets a registered UID: there the summary is checked, not skipped.
  if (process.env.CI && LOCAL)
    expect(vatRegistered, 'receipt without the STORE_UID of CI').toBe(true);
  if (vatRegistered) await expect(paper).toContainText('Preise inkl. MWST');
  else await expect(paper).not.toContainText('Preise inkl. MWST');
  await expect(paper).toContainText('Bezahlt (Bar)');
  // Paid exactly: the amount handed over and no change, stored with the receipt.
  await expect(paper).toContainText('Bar erhalten');
  await expect(paper).toContainText('Rückgeld');
  await receiptView.getByPlaceholder('E-Mail der Kundin oder des Kunden').fill('kunde@example.com');
  await receiptView.getByRole('button', { name: 'Senden' }).click();
  await expect(receiptView.getByRole('status')).toContainText(
    'Beleg wird an kunde@example.com gesendet',
  );
  await receiptView.getByRole('button', { name: 'Schliessen' }).click();

  // --- Discounted card sale, then cancelled -------------------------------------------
  await scan();
  await scan();
  await expect(device.getByRole('listitem').getByText('2', { exact: true })).toBeVisible();
  await device.getByRole('button', { name: 'Rabatt auf Wollfleece-Overall' }).click();
  await device.getByLabel('Rabatt', { exact: true }).fill('10');
  await device.getByRole('button', { name: 'Anwenden' }).click();
  await expect(device.getByText(/^−CHF/)).toBeVisible();
  const karte = device.getByRole('button', { name: 'Karte', exact: true });
  // A discount needs a reason before payment.
  await expect(karte).toBeDisabled();
  await device.getByLabel('Grund für den Rabatt').fill('Treuerabatt');
  await karte.click();
  await expect(paid).toContainText(/Beleg \S+: CHF\s\S+ bezahlt/);
  const cardNumber = /Beleg (\S+):/.exec(await paid.innerText())?.[1] ?? '';

  await device.getByRole('button', { name: 'Belege und Storno' }).click();
  const dialog = device.getByRole('dialog');
  const row = dialog.getByRole('listitem').filter({ hasText: cardNumber });
  await row.getByRole('button', { name: 'Stornieren' }).click();
  await dialog.getByLabel('Grund').fill('Falsch erfasst');
  await dialog.getByRole('button', { name: `Beleg ${cardNumber} stornieren` }).click();
  await expect(paid).toContainText(/Storno \S+: CHF\s\S+ zurück \(Karte\)/);

  // --- Return of the cash sale: the money leaves the drawer ---------------------------
  await device.getByRole('button', { name: 'Retoure', exact: true }).click();
  await dialog.getByLabel('Belegnummer').fill(cashNumber);
  await dialog.getByRole('button', { name: 'Suchen' }).click();
  await dialog.getByRole('button', { name: /eins mehr$/ }).click();
  await dialog.getByLabel('Grund').fill('Passt nicht');
  await dialog.getByRole('button', { name: 'Rückerstatten' }).click();
  await expect(paid).toContainText(/Retoure \S+: CHF\s\S+ zurück \(Bar\)/);
  expect(rappenOf(await paid.innerText())).toBe(payable);

  // The drawer holds the float; the sale went back: no difference.
  await closeRegister('200.00');
  await expect(device.getByText(/Letzter Abschluss: \d+ Belege/)).toBeVisible();
  await expect(device.getByText(/Differenz CHF\s*0\.00/)).toBeVisible();

  // --- Management sees the paired device ----------------------------------------------
  await manager.getByRole('button', { name: 'Kasse', exact: true }).click();
  await manager.getByRole('button', { name: 'Kassen', exact: true }).click();
  await expect(central).toContainText(/(?<!kein )Gerät gekoppelt/);

  // --- Books: today's closing is listed and downloads as CSV --------------------------
  const books = manager.getByRole('region', { name: 'Buchhaltung' });
  await expect(books.getByText('Zentrale Kasse').first()).toBeVisible();
  const [download] = await Promise.all([
    manager.waitForEvent('download'),
    books.getByRole('link', { name: 'Buchungen als CSV herunterladen' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^kasse-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await download
    .createReadStream()
    .then(async (s) => (await s.toArray()).map(String).join(''));
  // Both sales of this run were taken back: the entries themselves are covered by the
  // pos integration test.
  expect(csv).toContain('Datum;Referenz;Soll;Haben;Betrag;MWST;Text');
  // The period (default: this month up to today) downloads as one file.
  const [period] = await Promise.all([
    manager.waitForEvent('download'),
    books.getByRole('link', { name: 'Zeitraum als CSV herunterladen' }).click(),
  ]);
  expect(period.suggestedFilename()).toMatch(/^kasse-[\d_-]+\.csv$/);
  expect([...csp, ...deviceCsp]).toEqual([]);
  await Promise.all([managerContext.close(), deviceContext.close()]);
});
