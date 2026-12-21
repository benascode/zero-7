# Specification phase 2: products & stock

- Status: draft, agreed with the developer on 2026-11-13
- Builds on: phase 1 "foundation" (Vendure back end, till prototype with scanner, roles, stock locations "Laden"
  (store) and "Lager" (stock room))

> **Update 2026-12-15 (ADR-0008):** stock movements, goods receipts, transfers, stocktakes, valuation and the reorder
> list live in the inventory service (`apps/inventory`) with its own database. Products, variants, barcodes and
> quick capture stay in the commerce core (`apps/api`, plugin `zero7-inventory`). Section 6 describes the original
> plan inside Vendure; the rules of sections 3–5 and 7 apply unchanged.

## 1. Goal

Staff capture the range by scanning, book goods receipts, transfer stock between stock room and store and run
stocktakes. At the end of the phase the system knows every product with its stock per location and its stock value.

## 2. Starting point

| Topic        | State                                                                       |
| ------------ | --------------------------------------------------------------------------- |
| Product data | Nothing usable; the range is captured from scratch by scanning in the store |
| Size         | 1,000 – 5,000 variants (every size/colour counts separately)                |
| Barcodes     | Mixed: a relevant share of products has no manufacturer code                |
| Devices      | Hand scanner (keyboard mode), tablet camera and smartphone                  |

## 3. Decisions

| No. | Topic              | Decision                                                                                                              |
| --- | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| E1  | Unknown code       | Quick capture as a draft on the device. Sellable at the till at once, in the online shop only after release           |
| E2  | Stock locations    | Separate stock for "Laden" and "Lager"; transfer by scanning                                                          |
| E3  | Goods receipt      | Scan and book a quantity, optionally supplier and delivery note number. No matching against purchase orders           |
| E4  | Stocktake          | Full stocktake on a key date (year end) and partial stocktake of single areas during opening hours                    |
| E5  | Labels             | PDF for A4 label sheets; no roll printer                                                                              |
| E6  | Purchasing         | Purchase price and supplier per variant                                                                               |
| E7  | Stock valuation    | Moving average of the purchase price                                                                                  |
| E8  | Attributes         | Brand, age group, season, gender (in addition to name, price, category, size, colour, VAT)                            |
| E9  | Extras             | Minimum stock with a reorder list, store refill list, stock corrections only with a reason                            |
| E10 | Selling at stock 0 | Allowed with a notice; stock goes negative and shows up on a review list                                              |
| E11 | Online stock       | Store + stock room minus a safety reserve (implemented in the shop & website phase; the data model already allows it) |
| E12 | Permissions        | Graded by role, see section 7                                                                                         |

## 4. Product model

A **product** (Vendure `Product`) has one or more **variants** (`ProductVariant`), e.g. size and colour. Stock,
barcode, price and purchase price belong to the variant.

| Field              | Level   | Required for quick capture | Note                                                          |
| ------------------ | ------- | -------------------------- | ------------------------------------------------------------- |
| Name               | Product | yes                        | German; other languages on release for the shop               |
| Category           | Product | yes                        | Baby, children, shoes, toys, prams & car seats                |
| VAT category       | Variant | yes                        | Standard rate 8.1 % (default), reduced 2.6 %, exempt          |
| Sales price        | Variant | yes                        | In Rappen, including VAT (ADR-0004)                           |
| Barcode (GTIN)     | Variant | yes                        | Manufacturer code or own code (section 5.2); unique           |
| Size, colour       | Variant | no                         | Option groups; empty for products without variants            |
| Brand              | Product | no                         | Pick or create                                                |
| Age group          | Product | no                         | 0–12 months, 1–3, 4–7, 8–12 years, 12+ years; several allowed |
| Season             | Product | no                         | e.g. "spring/summer 2027"                                     |
| Gender             | Product | no                         | Girls, boys, unisex                                           |
| Supplier           | Variant | no                         | Pick or create                                                |
| Purchase price     | Variant | no                         | In Rappen, excluding VAT; moving average and last price       |
| Minimum stock      | Variant | no                         | Total over both locations; empty = not monitored              |
| Image, description | Product | no                         | Required for release in the online shop                       |

**Draft and release:** a product created by quick capture is a draft: sellable at the till, invisible in the online
shop. The store manager releases it once image and description exist. Implemented with two channels (ADR-0007).

## 5. Flows

All flows run in the stock view of `apps/pos-app`, built first for a phone in the hand (guideline in
`further-requirements.md`), also usable on a tablet, and work with a hand scanner, the camera or manual input. Every
entry records person, time, location and quantity.

### 5.1 Scan capture

1. Scan a code.
2. Known: show the product with stock per location; from here start a goods receipt, transfer or correction.
3. Unknown: quick capture with the required fields of section 4. An existing product can be chosen to add another
   variant (other size/colour) instead of creating a new product.
4. Saving creates the draft; an opening stock can be booked right away as a goods receipt.

### 5.2 Own barcodes and labels

- Products without a manufacturer code get an own EAN-13 from the in-store range (prefix 2), numbered
  consecutively, with a valid check digit.
- Labels are created in batches as a PDF for A4 label sheets: barcode, name, size/colour, price.
- Label selection: single variants with a quantity, or "all from this goods receipt".

### 5.3 Goods receipt

1. Open a goods receipt: target location, optionally supplier and delivery note number.
2. Scan products, enter the quantity, optionally the purchase price per piece.
3. Closing books the stock and recalculates the moving average:
   `new = (stock × old average + quantity × purchase price) / (stock + quantity)`, rounded half up to Rappen.
   Without a purchase price the average stays unchanged. If stock before the receipt is zero or negative, the new
   purchase price becomes the average.
4. A closed goods receipt cannot be changed; mistakes are fixed with a correction.

### 5.4 Transfer and refill list

- Transfer: pick source and target, scan products, enter the quantity. Books out and in in one step.
- Refill list: variants whose store stock is zero or negative but that are available in the stock room. The list can
  be worked off as a transfer order.

### 5.5 Stock correction

Corrections need a reason: breakage/defect, theft/shrinkage, sample/own use, counting error, other (comment
required). They can be evaluated by reason and period.

### 5.6 Stocktake

- **Partial stocktake:** pick an area (location, optionally category or brand). Counting runs during opening hours;
  sales and bookings during the count are netted on closing.
- **Full stocktake:** count of all variants at both locations; other stock bookings are blocked during the count.
- Counting: a scan adds 1, the quantity can be overwritten. Several people count at the same time on different
  devices.
- Variants of the area that were not counted are listed before closing (set stock to 0 or count again).
- Closing by the store manager: check the difference list with expected, counted and value, then book. Differences
  are booked as corrections with the reason "stocktake".
- Result: stocktake list as PDF and CSV with quantity, average purchase price and stock value per variant and totals
  per location. Variants without a purchase price are marked.

### 5.7 Lists

- **Reorder list:** variants whose total stock is below the minimum stock, grouped by supplier.
- **Review list:** variants with negative stock (E10).
- **Drafts:** products not yet released for the shop, with missing details.
- **Stock history:** all entries of a variant in chronological order.

## 6. Technical implementation (original plan)

- New Vendure plugin `apps/api/src/plugins/zero7-inventory/`; the stock view lives in `apps/pos-app`.
- **Stock:** Vendure stock levels per `StockLocation`. Negative stock is allowed (E10).
- **Stock journal:** own append-only table for every stock movement (kind, reason, variant, location, quantity,
  purchase price, person, time, reference). Never UPDATE or DELETE; corrections only by a reversing entry.
- **Own entities:** supplier, goods receipt with lines, stocktake with count lines.
- **Attributes:** brand, age group, season and gender as facets (filterable in the shop); categories as
  collections.
- **Custom fields on the variant:** GTIN (unique), supplier, average and last purchase price, minimum stock.
- **Schema changes** only through migrations (ADR-0003); amounts in Rappen (ADR-0004).
- **Permissions** as own Vendure permissions, checked on the server (section 7).
- **API calls** from the till to the admin API with staff sign-in; uploads with `Apollo-Require-Preflight`
  (CSRF protection).
- **New dependencies** (with a reason, MIT/Apache): PDF generation, barcode rendering, camera scanning as a fallback
  for browsers without built-in barcode detection.

## 7. Permissions

| Function                             | Sales (Verkauf) | Stock (Lager) | Store manager (Filialleitung) |
| ------------------------------------ | :-------------: | :-----------: | :---------------------------: |
| View products and stock              |        ✓        |       ✓       |               ✓               |
| Quick capture (create a draft)       |        ✓        |       ✓       |               ✓               |
| Transfer                             |        ✓        |       ✓       |               ✓               |
| Print labels                         |        ✓        |       ✓       |               ✓               |
| Book goods receipts                  |                 |       ✓       |               ✓               |
| Count in a stocktake                 |                 |       ✓       |               ✓               |
| Stock correction                     |                 |               |               ✓               |
| Open and close a stocktake           |                 |               |               ✓               |
| See purchase prices and stock value  |                 |               |               ✓               |
| Release products for the online shop |                 |               |               ✓               |
| Maintain suppliers and minimum stock |                 |               |               ✓               |

In a goods receipt the stock role may enter purchase prices but not see existing ones. Minimum stock is visible to
all staff. The stock role has no general permission to create or change products; it captures through quick capture.

## 8. Not part of this phase

- Purchase orders to suppliers and matching expected/received quantities on goods receipt
- Label printing on roll printers
- Offline operation of scan capture
- Import from Squarespace or other systems
- Sales, payments and cash journal (point-of-sale phase)
- Showing online stock and click & collect (shop & website phase)

## 9. Open points

1. Size of the safety reserve for online stock (proposal: 1 piece per variant).
2. Format of the A4 label sheets: built for the common format with 3 × 8 labels of 70 × 37 mm without margins
   (e.g. Herma 4453); the first free label of a partly used sheet can be chosen.
3. Tablets and phones in the store: camera scanning uses the browser's BarcodeDetector where it reads retail codes
   (Chrome on Android) and otherwise ZXing as WebAssembly (`barcode-detector`, MIT), loaded only when the camera is
   opened and served by the till itself.
4. Confirm stock valuation with the accountant (moving average, purchase prices excluding VAT).
5. Default VAT category: none is marked as default today; proposal "Normalsatz" (standard rate).
6. Staff sign-in on tablet and phone (user name/password now, OIDC later as per ADR-0006).

## 10. Implementation steps

1. **Data model:** plugin, custom fields, facets, categories, stock journal, permissions, migration.
2. **Scan capture:** sign-in in the till, lookup by code, quick capture, own codes.
3. **Goods receipt and valuation:** suppliers, goods receipt, moving average.
4. **Transfer and correction:** including refill, review and reorder lists.
5. **Labels:** PDF for A4 sheets.
6. **Stocktake:** partial and full stocktake, differences, stocktake list.
7. **Camera scanning** for tablet and phone.

Every step runs on its own, is tested and is delivered separately.
