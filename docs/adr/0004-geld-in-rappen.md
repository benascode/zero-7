# ADR-0004: Geldbeträge als Ganzzahl in Rappen

- Status: angenommen
- Datum: 2026-11-09

## Entscheid

Alle Beträge sind Ganzzahlen in Rappen (wie Vendure intern). Umrechnung, Formatierung, MWST und 5-Rappen-Rundung
liegen zentral in `@zero7/shared` und sind getestet. Preise verstehen sich inkl. MWST.

## Begründung

Gleitkommazahlen erzeugen Rundungsfehler (0.1 + 0.2). Die Bargeldrundung auf 5 Rappen gilt nur an der Kasse für
Barzahlungen, nie auf Belegpositionen oder Kartenzahlungen.
