# Books of the till: CSV export

The till exports its closings as a product-neutral CSV file for any bookkeeping software
([ADR-0012](../adr/0012-books-of-the-till-as-neutral-csv.md)). zero-7 only exports; importing is
a step of the bookkeeping software.

## Download

Store management, under **Kassen → Buchhaltung**:

- **Tagesabschluss vom**: the closings and corrections of one day, with the file of that day
  (`kasse-YYYY-MM-DD.csv`).
- **Zeitraum**: the entries from one day to another, both included, at most 366 days
  (`kasse-YYYY-MM-DD_YYYY-MM-DD.csv`; a period of one day gets the name of that day).

A session whose card or TWINT refund still waits for Stripe's answer is shown as waiting and left
out of the file; for a period the page says how many closings wait. Such a session is in the
next export of its day once Stripe answered.

## Entries

- **One compound entry per closed session**: debit cash (including the counted difference), card
  and TWINT; credit revenue per VAT rate, cash rounding, the cash difference and refunds owed to
  customers. Amounts below zero (more refunded than sold) change side; lines of zero are left out,
  so a closing without sales has no lines at all. Debit and credit of every entry are equal.
- **One correcting entry per late refund failure**: a card/TWINT refund that Stripe reports failed
  after it had succeeded moves from the clearing account to refunds due.
- **VAT** as on the receipts: only receipts of a seller registered for VAT then (UID with MWST)
  carry a rate. Revenue is gross; the bookkeeping software takes the VAT out with its tax code of
  that rate.

## File format

- UTF-8 with byte order mark, separator `;`, lines end with CRLF, first line is the header.
- One line per line of an entry; the lines of one entry share date and reference.
- Cells with `;`, `"` or line breaks are quoted (`"` doubled). Cells starting with `=`, `+`, `-`,
  `@`, tab or carriage return get a leading `'` so spreadsheets do not run them as formulas.

| Column     | Content                                                                 | Example                           |
| ---------- | ----------------------------------------------------------------------- | --------------------------------- |
| `Datum`    | Swiss calendar day of the closing or correction, `YYYY-MM-DD`           | `2026-12-24`                      |
| `Referenz` | document reference: `zero7 <session id>` or `zero7 refund <receipt id>` | `zero7 0b6f…`                     |
| `Soll`     | debit account, empty on credit lines                                    | `1000`                            |
| `Haben`    | credit account, empty on debit lines                                    | `3200`                            |
| `Betrag`   | amount in CHF, two decimals with a point, never negative                | `49.94`                           |
| `MWST`     | VAT rate in percent with one decimal on revenue lines, otherwise empty  | `8.1`                             |
| `Text`     | booking text: register, day and kind of the line                        | `Kasse Zentrale Kasse 2026-12-24` |

The accounts are settings of the pos service (defaults from the Swiss SME chart of accounts,
check them with the fiduciary):

| Setting                               | Account                                                 | Default |
| ------------------------------------- | ------------------------------------------------------- | ------- |
| `BOOKKEEPING_ACCOUNT_CASH`            | cash                                                    | `1000`  |
| `BOOKKEEPING_ACCOUNT_CARD`            | clearing of card payments                               | `1090`  |
| `BOOKKEEPING_ACCOUNT_TWINT`           | clearing of TWINT payments                              | `1090`  |
| `BOOKKEEPING_ACCOUNT_REVENUE`         | revenue (per VAT rate)                                  | `3200`  |
| `BOOKKEEPING_ACCOUNT_ROUNDING`        | cash rounding                                           | `3800`  |
| `BOOKKEEPING_ACCOUNT_CASH_DIFFERENCE` | counted minus expected cash                             | `3800`  |
| `BOOKKEEPING_ACCOUNT_REFUNDS_DUE`     | card/TWINT refunds Stripe refused, owed to the customer | `2000`  |

## Import

Importing depends on the bookkeeping software; the file is not made for one product. In general:

1. Map the columns in the import of the software: date, document reference, debit account,
   credit account, amount, text.
2. Map each VAT rate of the column `MWST` to the software's tax code for sales at that rate.
3. Import a period once. The reference identifies every entry, so a period imported twice can be
   found and removed.

Software without an own import of manual entries (bexio, for example) needs an import app or the
daily totals typed in.
