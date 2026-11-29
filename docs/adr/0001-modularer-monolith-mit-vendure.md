# ADR-0001: Modularer Monolith mit Vendure

- Status: angenommen
- Datum: 2026-11-09

## Kontext

Ein Entwickler baut und betreibt Lager, Kasse, Shop und Website für eine Filiale. Vorgabe: nur kostenloses Open Source.

## Entscheid

Vendure 3 (MIT, NestJS, TypeScript) als Commerce-Kern. Eigene Fachlogik als Vendure-Plugins im selben Deployment
(modularer Monolith). Shop (Next.js) und Kasse (React-PWA) sind getrennte Frontends über GraphQL.

## Begründung

- Vendure bringt Varianten, Lagerorte, Kanäle, Promotions, RBAC und ein Admin-Dashboard mit.
- Ein Deployment statt Microservices: weniger Betrieb, einfachere Transaktionen, passend zur Teamgrösse.
- Durchgängig TypeScript: geteilte Typen, ein Werkzeugkasten.

## Alternativen

Medusa v2 (ähnlich geeignet, Kassenfunktionen weniger ausgereift), Saleor (Python), Eigenbau (zu viel Aufwand).
