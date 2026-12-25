import { extractPairingCode } from '@zero7/shared';
import type { ManagedRegister } from './api/pos';
import type { MessageKey } from './translate';

/** How a register takes payments, as the store manager reads it (a text to translate). */
export function registerKind(register: Pick<ManagedRegister, 'cashDrawer'>): MessageKey {
  return register.cashDrawer ? 'Zentrale Kasse mit Bargeld' : 'Mobil: TWINT und Karte';
}

/** The end of a pairing code's validity as Swiss local time, e.g. "14:35". */
export function pairingTime(expiresAt: string, tag = 'de-CH'): string {
  return new Intl.DateTimeFormat(tag, {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Zurich',
  }).format(new Date(expiresAt));
}

/** The pairing code in a pasted text (as the pos service reads it), else the text as typed. */
export function pairingCodeFrom(text: string): string {
  return extractPairingCode(text) ?? text.trim();
}

/** Only one central register (cash drawer) per store: the service refuses a second one. */
export function hasCentralRegister(registers: ReadonlyArray<Pick<ManagedRegister, 'cashDrawer'>>) {
  return registers.some((r) => r.cashDrawer);
}
