import { describe, expect, it } from 'vitest';
import { deviceToken } from './pos.controller.js';
import { normalisePairingCode } from './pos.service.js';

describe('device binding', () => {
  it('reads the device token from the cookie header only', () => {
    expect(deviceToken('a=1; zero7_pos_device=abc-_DEF; b=2')).toBe('abc-_DEF');
    expect(deviceToken(['a=1', 'zero7_pos_device=x=y'])).toBe('x=y');
    expect(deviceToken('zero7_pos_device=')).toBeUndefined();
    expect(deviceToken(undefined)).toBeUndefined();
    expect(deviceToken('xzero7_pos_device=abc')).toBeUndefined();
  });

  it('accepts pairing codes typed in lower case or with separators', () => {
    expect(normalisePairingCode(' abcd-efgh 23 ')).toBe('ABCDEFGH23');
  });
});
