import type { NextFunction, Request, Response } from 'express';
import { SHOP_CHANNEL_CODE } from './channels';

/**
 * The shop API is public and may serve the `shop` channel only (ADR-0007). Without a token a
 * request would land in the default channel and see drafts too; such requests are rejected.
 * As in Vendure itself, the token in the query wins over the header.
 */
export function shopChannelGuard(req: Request, res: Response, next: NextFunction): void {
  // Token name: Vendure's default `channelTokenKey`
  const token = req.query['vendure-token'] || req.headers['vendure-token'];
  // The channel code is a public identifier, not a secret: no timing protection needed
  // eslint-disable-next-line security/detect-possible-timing-attacks
  if (token === SHOP_CHANNEL_CODE) {
    next();
    return;
  }
  res.status(403).json({
    errors: [
      {
        message: `The shop API needs the channel token: header «vendure-token: ${SHOP_CHANNEL_CODE}»`,
      },
    ],
  });
}
