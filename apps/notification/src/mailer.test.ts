import { describe, expect, it } from 'vitest';
import { classify, PermanentMailError } from './mailer.js';

describe('classify', () => {
  it('treats a refused recipient as permanent', () => {
    const err = classify({
      code: 'EENVELOPE',
      command: 'RCPT TO',
      responseCode: 550,
      message: '550 5.1.1 <kunde@example.com> unknown',
    });
    expect(err).toBeInstanceOf(PermanentMailError);
    expect(err.message).not.toContain('kunde@example.com');
  });

  it('keeps login, session and connection errors retryable, without server text', () => {
    for (const e of [
      { code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535, message: '535 bad login' },
      { code: 'EPROTOCOL', command: 'MAIL FROM', responseCode: 503, message: '503 <a@b.ch>' },
      // nodemailer reports a refused sender or message as EENVELOPE too.
      { code: 'EENVELOPE', command: 'MAIL FROM', responseCode: 550, message: '550 <a@b.ch>' },
      { code: 'EENVELOPE', command: 'DATA', responseCode: 554, message: '554 rejected' },
      { code: 'ECONNECTION', message: 'connect ECONNREFUSED' },
    ]) {
      const err = classify(e);
      expect(err).not.toBeInstanceOf(PermanentMailError);
      expect(err.message).not.toMatch(/@|login|ECONNREFUSED 127/);
    }
  });
});
