import { describe, expect, it } from 'vitest';
import { fillLegal } from './legal';

describe('legal texts', () => {
  it('fills the operator placeholders', () => {
    expect(
      fillLegal([{ h: 'Verantwortlich: {operator}', p: ['Mail an {email} oder {email}'] }], {
        name: 'Muster GmbH',
        email: 'shop@example.ch',
      }),
    ).toEqual([
      { h: 'Verantwortlich: Muster GmbH', p: ['Mail an shop@example.ch oder shop@example.ch'] },
    ]);
  });
});
