import type { ManagedRegister } from './api/pos';

/** How a register takes payments, as the store manager reads it. */
export function registerKind(register: Pick<ManagedRegister, 'cashDrawer'>): string {
  return register.cashDrawer ? 'Zentrale Kasse mit Bargeld' : 'Mobil: TWINT und Karte';
}

/** The validity of a pairing code as a local time, e.g. "bis 14:35 Uhr". */
export function pairingValidity(expiresAt: string, locale = 'de-CH'): string {
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Zurich',
  }).format(new Date(expiresAt));
  return `gültig bis ${time} Uhr`;
}

/** Only one central register (cash drawer) per store: the service refuses a second one. */
export function hasCentralRegister(registers: ReadonlyArray<Pick<ManagedRegister, 'cashDrawer'>>) {
  return registers.some((r) => r.cashDrawer);
}
