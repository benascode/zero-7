# ADR-0007: Entwurf und Freigabe über Kanäle

- Status: angenommen
- Datum: 2026-11-13

## Entscheid

Vendure erhält neben dem Standardkanal einen zweiten Kanal `shop`:

- **Standardkanal** = Laden und Kasse. Er enthält alle Artikel und Varianten; `apps/pos` arbeitet über die
  Admin-API in diesem Kanal.
- **Kanal `shop`** = Onlineshop. Er enthält nur freigegebene Artikel und Varianten. `apps/shop` sendet bei jeder
  Anfrage an die Shop-API den Header `vendure-token: shop`.

Ein kurz erfasster Artikel entsteht nur im Standardkanal und ist damit ein **Entwurf**: an der Kasse verkaufbar,
im Onlineshop unsichtbar. Die **Freigabe** weist Artikel und Varianten dem Kanal `shop` zu (Berechtigung
`PublishProduct`). Das gilt auch für eine neue Variante eines bereits freigegebenen Artikels.

Beide Kanäle führen CHF, Preise inkl. MWST und dieselben Zonen. Preise werden zwischen den Kanälen synchron
gehalten (`syncPricesAcrossChannels`). Kategorien (Collections), Merkmale (Facetten) und die Lagerorte sind beiden
Kanälen zugewiesen; der Bestand gilt damit in beiden.

## Begründung

Vendure verkauft deaktivierte Artikel in keiner Bestellung (`OrderService.addItemToOrder` weist sie ab). «Entwurf =
deaktiviert» scheidet deshalb aus, weil Entwürfe an der Kasse sofort verkaufbar sein müssen (Spezifikation Phase 2,
E1).

Verworfen wurde ein Feld «freigegeben» am Artikel, auf das der Shop filtert: Jede Abfrage und der Suchindex müssten
den Filter selbst durchsetzen, und die Shop-API würde Entwürfe weiterhin ausliefern, wenn sie direkt abgefragt wird.
Mit Kanälen setzt Vendure die Trennung serverseitig durch: Shop-API, Suche und Collections zeigen nur, was dem Kanal
zugewiesen ist.

## Folgen

- Neue Merkmalswerte (z. B. eine Marke) müssen beim Anlegen auch dem Kanal `shop` zugewiesen werden.
- Rollen gelten pro Kanal: Die Freigabe läuft über einen eigenen, serverseitig geprüften Ablauf, nicht über
  allgemeine Rechte der Mitarbeitenden im Kanal `shop`.
- Eine Anfrage an die Shop-API ohne Kanal-Token landete im Standardkanal und sähe auch Entwürfe. Die API weist
  deshalb jede Anfrage an die Shop-API ab, die nicht das Token `shop` trägt (`shopChannelGuard`).
- Versand- und Zahlarten gelten pro Kanal. Dem Kanal `shop` sind noch keine zugewiesen; das gehört zur Phase
  «Shop & Website» (Kassen-Zahlarten wie Bargeld dürfen dort nicht erscheinen).
- Die Kurzerfassung läuft nur im Standardkanal; in einem anderen Kanal wird sie abgewiesen.
- Vendure weist eine neue Variante automatisch allen Kanälen ihres Artikels zu. Die Kurzerfassung verhindert das,
  damit auch die neue Variante eines freigegebenen Artikels ein Entwurf bleibt.
