/**
 * Kanal des Onlineshops (ADR-0007). Der Standardkanal enthält alle Artikel (Laden und Kasse);
 * im Shop-Kanal liegen nur die freigegebenen. Der Code dient zugleich als Kanal-Token
 * (Header `vendure-token`); er ist ein öffentlicher Bezeichner, kein Geheimnis.
 */
export const SHOP_CHANNEL_CODE = 'shop';
