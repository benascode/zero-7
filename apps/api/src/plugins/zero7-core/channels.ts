/**
 * Channel of the online shop (ADR-0007). The default channel holds all products (store and
 * till); the shop channel holds only the released ones. The code doubles as channel token
 * (header `vendure-token`); it is a public identifier, not a secret.
 */
export const SHOP_CHANNEL_CODE = 'shop';
