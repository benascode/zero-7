# ADR-0003: Schemaänderungen nur über Migrationen

- Status: angenommen
- Datum: 2026-11-09

## Entscheid

`synchronize` ist überall aus. Jede Änderung an Entitäten oder Custom Fields erzeugt eine versionierte Migration
(`pnpm migration:generate`). Der Server führt ausstehende Migrationen beim Start aus.

## Begründung

Nachvollziehbar, reviewbar, kein versehentlicher Datenverlust in Produktion. Die CI prüft bei jedem Push,
dass alle Migrationen auf einer leeren Datenbank durchlaufen.
