import type { BookkeepingAccounts, SessionEntry } from './bookkeeping.js';

/** bexio answered with a client error (wrong accounts, closed period): sending again won't help. */
export class BexioRejected extends Error {}

type Fetch = typeof fetch;

const PAGE = 2000;

/**
 * The few bexio API calls the closing of a session needs (manual compound entries,
 * accounts and sales taxes). Token: a bexio Personal Access Token or OAuth access token.
 */
export class Bexio {
  constructor(
    private readonly token: string,
    private readonly baseUrl = 'https://api.bexio.com',
    private readonly fetchImpl: Fetch = fetch,
    /** bexio tax code per VAT rate in basis points, where several taxes share a rate. */
    private readonly taxCodes: ReadonlyMap<number, string> = new Map(),
  ) {}

  /** "810=UN81,260=UR26" (BEXIO_TAX_CODES) as a map. */
  static taxCodes(setting: string | undefined): Map<number, string> {
    return new Map(
      (setting ?? '')
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [rate, code] = pair.split('=');
          return [Number(rate), code ?? ''] as const;
        }),
    );
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.token}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const message = `bexio ${method} ${path.split('?')[0]}: ${response.status} ${text.slice(0, 200)}`;
      // 429 and server errors: later. Other client errors need a fix in bexio or the config.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new BexioRejected(message);
      }
      throw new Error(message);
    }
    return JSON.parse(text) as T;
  }

  /** All pages of a list endpoint (bexio: limit at most 2000). */
  private async list<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const sep = path.includes('?') ? '&' : '?';
      const page = await this.call<T[]>('GET', `${path}${sep}limit=${PAGE}&offset=${offset}`);
      all.push(...page);
      if (page.length < PAGE) return all;
    }
  }

  /** The manual entry with this reference, if one was booked (after a lost answer). */
  async findEntry(reference: string): Promise<number | undefined> {
    const entries = await this.list<{ id: number; reference_nr: string | null }>(
      '/3.0/accounting/manual_entries',
    );
    return entries.find((e) => e.reference_nr === reference)?.id;
  }

  /** Books a compound entry; account numbers and VAT rates are resolved to bexio ids. */
  async book(entry: SessionEntry, accounts: BookkeepingAccounts): Promise<number> {
    const [accountList, taxList] = await Promise.all([
      this.list<{ id: number; account_no: string; is_active: boolean }>('/2.0/accounts'),
      this.list<{ id: number; value: number; code: string; is_active: boolean }>(
        `/3.0/taxes?scope=active&types=sales_tax&date=${entry.date}`,
      ),
    ]);
    const accountId = new Map(accountList.map((a) => [a.account_no, a.id]));
    const idOf = (no: string) => {
      const id = accountId.get(no);
      if (id === undefined) throw new BexioRejected(`account ${no} not in bexio`);
      return id;
    };
    for (const no of Object.values(accounts)) idOf(no);
    // The configured code of the rate, else the only active sales tax of that rate: with
    // several (0 %: exempt, export, abroad) the choice is the books' and must be configured.
    const taxOf = (rateBp: number) => {
      const code = this.taxCodes.get(rateBp);
      const candidates = taxList.filter(
        (t) =>
          t.is_active &&
          Math.round(t.value * 100) === rateBp &&
          (code === undefined || t.code === code),
      );
      const label = `${rateBp / 100} %${code ? ` (${code})` : ''}`;
      if (candidates.length === 0) throw new BexioRejected(`no active sales tax of ${label}`);
      if (candidates.length > 1) {
        throw new BexioRejected(
          `several sales taxes of ${label}: ${candidates.map((t) => t.code).join(', ')} (BEXIO_TAX_CODES)`,
        );
      }
      return candidates[0]!.id;
    };
    const created = await this.call<{ id: number }>('POST', '/3.0/accounting/manual_entries', {
      type: 'manual_compound_entry',
      date: entry.date,
      reference_nr: entry.reference,
      entries: entry.lines.map((l) => ({
        ...(l.side === 'debit'
          ? { debit_account_id: idOf(l.account) }
          : { credit_account_id: idOf(l.account) }),
        // Gross amount; bexio takes the VAT out with the tax code.
        ...(l.vatRateBp !== undefined && {
          tax_id: taxOf(l.vatRateBp),
          tax_account_id: idOf(l.account),
        }),
        description: l.text.slice(0, 255),
        amount: l.amountRappen / 100,
      })),
    });
    return created.id;
  }
}
