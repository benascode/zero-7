import { describe, expect, it } from 'vitest';
import { ApiError, errorText, parseResponse } from './client';

function kindOf(status: number, body: Parameters<typeof parseResponse>[1]) {
  try {
    parseResponse(status, body);
    return 'ok';
  } catch (error) {
    return error instanceof ApiError ? `${error.kind}: ${error.message}` : 'other';
  }
}

describe('parseResponse', () => {
  it('liefert die Daten einer erfolgreichen Antwort', () => {
    expect(parseResponse(200, { data: { variantByGtin: null } })).toEqual({ variantByGtin: null });
  });

  it('erkennt fehlende Anmeldung oder Berechtigung', () => {
    const body = { errors: [{ message: 'x', extensions: { code: 'FORBIDDEN' } }] };
    expect(kindOf(200, body)).toMatch(/^forbidden/);
    expect(kindOf(403, undefined)).toMatch(/^forbidden/);
  });

  it('reicht fachliche Meldungen der API zur Anzeige durch', () => {
    const body = {
      errors: [{ message: 'Kategorie fehlt', extensions: { code: 'USER_INPUT_ERROR' } }],
    };
    expect(kindOf(200, body)).toBe('input: Kategorie fehlt');
  });

  it('behandelt alles andere als Serverfehler', () => {
    expect(kindOf(200, { errors: [{ message: 'boom' }] })).toBe('server: boom');
    expect(kindOf(502, undefined)).toBe('server: Fehler auf dem Server (502)');
    expect(kindOf(200, { data: null })).toMatch(/^server/);
  });
});

describe('errorText', () => {
  it('zeigt die Meldung eines API-Fehlers und sonst einen allgemeinen Text', () => {
    expect(errorText(new ApiError('Keine Verbindung zum Server', 'network'))).toBe(
      'Keine Verbindung zum Server',
    );
    expect(errorText(new TypeError('intern'))).toBe('Unerwarteter Fehler');
  });
});
