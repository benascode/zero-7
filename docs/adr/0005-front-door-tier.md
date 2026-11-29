# ADR-0005: Front Door Standard statt Premium (vorläufig)

- Status: ersetzt durch ADR-0006
- Datum: 2026-11-09

## Kontext

Die Spezifikation verlangt eine WAF mit OWASP-Regelsatz vor dem Shop. In Azure Front Door sind die verwalteten
Regelsätze (Default Rule Set / Bot Manager) nur in der Premium-Stufe enthalten, die ein Vielfaches der Standard-Stufe
kostet.

## Entscheid (vorläufig)

Front Door **Standard** mit eigenen WAF-Regeln (Rate Limiting global und für Login). Die Anwendung schützt sich
zusätzlich selbst (CSP, Eingabevalidierung, serverseitiges RBAC, keine Kartendaten).

## Offene Frage an zero-7

Premium vor dem Go-live aktivieren? Umstellung: `sku` in `infra/modules/front-door.bicep` auf `Premium_AzureFrontDoor`
und `managedRules` ergänzen. Aktuelle Preise mit dem Azure-Preisrechner prüfen.
