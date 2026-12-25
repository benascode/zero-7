import { describe, expect, it } from 'vitest';
import { hasCentralRegister, pairingCodeFrom, pairingTime, registerKind } from './registers';

describe('registers', () => {
  it('names the kind of register', () => {
    expect(registerKind({ cashDrawer: true })).toBe('Zentrale Kasse mit Bargeld');
    expect(registerKind({ cashDrawer: false })).toBe('Mobil: TWINT und Karte');
  });

  it('shows the validity of a pairing code in Swiss time', () => {
    // 13:35 UTC is 14:35 in Zurich in winter.
    expect(pairingTime('2026-12-21T13:35:00.000Z')).toBe('14:35');
    expect(pairingTime('2026-12-21T13:35:00.000Z', 'fr-CH')).toBe('14:35');
  });

  it('takes the pairing code out of a pasted note', () => {
    expect(pairingCodeFrom(' abcd-efgh-23 ')).toBe('ABCDEFGH23');
    expect(
      pairingCodeFrom(
        'Code für «Kasse 1», gültig bis 14:35 Uhr\nABCDEFGH23\nAuf dem neuen Gerät anmelden',
      ),
    ).toBe('ABCDEFGH23');
    // Two codes or none: the text stays for the service to refuse.
    expect(pairingCodeFrom('ABCDEFGH23\nBCDEFGH234')).toBe('ABCDEFGH23\nBCDEFGH234');
    expect(pairingCodeFrom('hello')).toBe('hello');
  });

  it('knows whether the central register exists', () => {
    expect(hasCentralRegister([])).toBe(false);
    expect(hasCentralRegister([{ cashDrawer: false }, { cashDrawer: true }])).toBe(true);
  });
});
