import { describe, expect, it } from 'vitest';
import {
  accountLink,
  accountMail,
  accountMailInput,
  accountMailJob,
  escapeHtml,
  localeOf,
} from './account-mail';
import { classify, PermanentMailError } from './mailer';

const urls = { shopUrl: 'https://shop.example.com/', apiUrl: 'https://api.example.com' };

describe('account mails', () => {
  it('links to the shop in the language of the request, German without prefix', () => {
    expect(accountLink('verify-account', 'a b', 'de', urls)).toBe(
      'https://shop.example.com/konto/verifizieren?token=a%20b',
    );
    expect(accountLink('reset-password', 't', 'fr', urls)).toBe(
      'https://shop.example.com/fr/konto/passwort-zuruecksetzen?token=t',
    );
    expect(accountLink('admin-invite', 't', 'it', urls)).toBe(
      'https://api.example.com/dashboard/accept-invite?token=t',
    );
  });

  it('falls back to German for unknown languages', () => {
    expect(localeOf('en')).toBe('en');
    expect(localeOf('es')).toBe('de');
    expect(localeOf(undefined)).toBe('de');
  });

  it('renders text and escaped HTML with the token link', () => {
    const mail = accountMail(
      { kind: 'confirm-email-change', to: 'neu@example.com', token: '"><x', languageCode: 'en' },
      urls,
    );
    expect(mail.to).toBe('neu@example.com');
    expect(mail.subject).toBe('Please confirm your new e-mail address');
    expect(mail.text).toContain(
      'https://shop.example.com/en/konto/email-bestaetigen?token=%22%3E%3Cx',
    );
    expect(mail.html).toContain(
      'href="https://shop.example.com/en/konto/email-bestaetigen?token=%22%3E%3Cx"',
    );
    expect(mail.html).not.toContain('"><x');
  });

  it('tells how long an invite works', () => {
    const mail = accountMail(
      {
        kind: 'admin-invite',
        to: 'a@example.com',
        token: 't',
        languageCode: 'de',
        expiresAt: new Date('2026-12-29T11:00:00Z'),
      },
      urls,
    );
    expect(mail.text).toContain('Der Link gilt bis 29. Dezember 2026');
  });

  it('escapes HTML', () => {
    expect(escapeHtml(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  });
});

describe('mail errors', () => {
  it('treats only a refused recipient as permanent and keeps no server text', () => {
    const refused = classify({
      responseCode: 550,
      code: 'EENVELOPE',
      command: 'RCPT TO',
      response: '550 a@b.ch unknown',
    });
    expect(refused).toBeInstanceOf(PermanentMailError);
    expect(refused.message).not.toContain('a@b.ch');
    const login = classify({ responseCode: 535, code: 'EAUTH', command: 'AUTH PLAIN' });
    expect(login).not.toBeInstanceOf(PermanentMailError);
    expect(login.message).toBe('mail not sent (EAUTH SMTP 535)');
    // A refused sender or message is a setting to fix, not a lost recipient.
    for (const command of ['MAIL FROM', 'DATA']) {
      expect(classify({ responseCode: 550, code: 'EENVELOPE', command })).not.toBeInstanceOf(
        PermanentMailError,
      );
    }
  });
});

describe('queued account mails', () => {
  it('keep the token only in the field the Admin API redacts', async () => {
    // Vendure's own redaction of job data in Admin API responses (job list).
    const { redactJobData } = (await import('@vendure/core/dist/job-queue/redact-job-data.js')) as {
      redactJobData: (v: unknown) => unknown;
    };
    for (const kind of [
      'verify-account',
      'reset-password',
      'confirm-email-change',
      'admin-reset-password',
      'admin-invite',
    ] as const) {
      const job = accountMailJob({
        kind,
        to: 'a@example.com',
        token: 'secret-token-123',
        languageCode: 'fr',
        expiresAt: new Date('2026-12-29T11:00:00Z'),
      });
      expect(JSON.stringify(redactJobData(job))).not.toContain('secret-token-123');
      expect(accountMailInput(job)).toMatchObject({
        kind,
        token: 'secret-token-123',
        languageCode: 'fr',
      });
    }
  });
});
