import type { NextFunction, Request, Response } from 'express';
import { SHOP_CHANNEL_CODE } from './channels';

/**
 * Die Shop-API ist öffentlich und darf nur den Kanal `shop` ausliefern (ADR-0007). Ohne Token
 * landet eine Anfrage im Standardkanal und sähe auch Entwürfe; solche Anfragen werden abgewiesen.
 * Wie Vendure selbst hat das Token in der Query Vorrang vor dem Header.
 */
export function shopChannelGuard(req: Request, res: Response, next: NextFunction): void {
  // Name des Tokens: Vendure-Standard `channelTokenKey`
  const token = req.query['vendure-token'] || req.headers['vendure-token'];
  // Der Kanal-Code ist ein öffentlicher Bezeichner, kein Geheimnis: kein Schutz vor Timing nötig
  // eslint-disable-next-line security/detect-possible-timing-attacks
  if (token === SHOP_CHANNEL_CODE) {
    next();
    return;
  }
  res.status(403).json({
    errors: [
      { message: `Shop-API nur mit Kanal-Token: Header «vendure-token: ${SHOP_CHANNEL_CODE}»` },
    ],
  });
}
