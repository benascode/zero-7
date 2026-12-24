# ADR-0007: Draft and release through channels

- Status: accepted
- Date: 2026-11-13

## Decision

Next to the default channel, Vendure gets a second channel `shop`:

- **Default channel** = store and till. It holds all products and variants; `apps/pos-app` works in this channel
  through the admin API.
- **Channel `shop`** = online shop. It holds released products and variants only. `apps/shop` sends the header
  `vendure-token: shop` with every request to the shop API.

A product created by quick capture exists in the default channel only and is therefore a **draft**: it can be sold
at the till but is invisible in the online shop. **Release** assigns products and variants to the channel `shop`
(permission `PublishProduct`). This also applies to a new variant of a product that is already released.

Both channels use CHF, prices including VAT and the same zones. Prices are kept in sync across channels
(`syncPricesAcrossChannels`). Categories (collections), attributes (facets) and stock locations are assigned to both
channels, so stock counts in both.

## Rationale

Vendure does not sell disabled products in any order (`OrderService.addItemToOrder` rejects them). "Draft =
disabled" is therefore out, because drafts must be sellable at the till at once (specification phase 2, E1).

A "released" field on the product that the shop filters on was rejected: every query and the search index would
have to enforce the filter themselves, and the shop API would still serve drafts when queried directly. With
channels Vendure enforces the separation on the server: shop API, search and collections show only what is assigned
to the channel.

## Consequences

- New attribute values (e.g. a brand) must also be assigned to the channel `shop` when created.
- Roles apply per channel: release runs through its own flow checked on the server, not through general staff
  permissions in the channel `shop`.
- A request to the shop API without a channel token would land in the default channel and see drafts too. The API
  therefore rejects every shop API request that does not carry the token `shop` (`shopChannelGuard`).
- Shipping and payment methods apply per channel. None are assigned to the channel `shop` yet; that belongs to the
  shop & website phase (till payment methods such as cash must not appear there).
- Quick capture runs in the default channel only; in any other channel it is rejected.
- Vendure assigns a new variant to all channels of its product. Quick capture prevents that, so a new variant of a
  released product stays a draft too.
