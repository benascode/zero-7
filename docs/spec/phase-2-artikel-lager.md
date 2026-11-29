# Spezifikation Phase 2: Artikel & Lager

- Status: Entwurf, mit dem Entwickler am 13.11.2026 abgestimmt
- Baut auf: Phase 1 „Fundament“ (Vendure-Backend, Kassen-Prototyp mit Scanner, Rollen, Lagerorte „Laden“ und „Lager“)

## 1. Ziel

Mitarbeitende erfassen das Sortiment per Scan, buchen Wareneingänge, lagern zwischen Lager und Laden um und
führen Inventuren durch. Am Ende der Phase kennt das System jeden Artikel mit Bestand pro Lagerort und Lagerwert.

## 2. Ausgangslage

| Thema        | Stand                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------- |
| Artikeldaten | Nichts Verwertbares vorhanden; das Sortiment wird von Grund auf per Scan im Laden erfasst |
| Umfang       | 1'000 – 5'000 Varianten (jede Grösse/Farbe zählt einzeln)                                 |
| Strichcodes  | Gemischt: ein relevanter Teil der Artikel hat keinen Hersteller-Code                      |
| Geräte       | Handscanner (Tastatur-Modus), Tablet-Kamera und Smartphone                                |

## 3. Entscheide

| Nr. | Thema                 | Entscheid                                                                                                                   |
| --- | --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| E1  | Unbekannter Code      | Kurzerfassung als Entwurf direkt am Gerät. Sofort an der Kasse verkaufbar, im Onlineshop erst nach Freigabe                 |
| E2  | Lagerorte             | Getrennte Bestände für „Laden“ und „Lager“; Umlagerung per Scan                                                             |
| E3  | Wareneingang          | Scannen und Menge buchen, optional Lieferant und Lieferscheinnummer. Kein Abgleich mit Bestellungen                         |
| E4  | Inventur              | Stichtagsinventur (Jahresabschluss) und Teilinventur einzelner Bereiche im laufenden Betrieb                                |
| E5  | Etiketten             | PDF für A4-Etikettenbogen; kein Rollendrucker                                                                               |
| E6  | Einkauf               | Einkaufspreis und Lieferant pro Variante                                                                                    |
| E7  | Lagerbewertung        | Gleitender Durchschnitt des Einkaufspreises                                                                                 |
| E8  | Merkmale              | Marke, Altersgruppe, Saison, Geschlecht (zusätzlich zu Name, Preis, Kategorie, Grösse, Farbe, MWST)                         |
| E9  | Zusatzfunktionen      | Mindestbestand mit Nachbestell-Liste, Nachfüll-Liste Laden, Bestandskorrektur nur mit Grund                                 |
| E10 | Verkauf bei Bestand 0 | Erlaubt mit Hinweis; der Bestand wird negativ und erscheint auf einer Klärungsliste                                         |
| E11 | Onlinebestand         | Laden + Lager abzüglich Sicherheitsreserve (Umsetzung in Phase „Shop & Website“; das Datenmodell berücksichtigt es bereits) |
| E12 | Rechte                | Abgestuft nach Rolle, siehe Abschnitt 7                                                                                     |

## 4. Artikelmodell

Ein **Artikel** (Vendure `Product`) hat eine oder mehrere **Varianten** (`ProductVariant`), z. B. Grösse und Farbe.
Bestand, Strichcode, Preis und Einkaufspreis hängen an der Variante.

| Feld               | Ebene    | Pflicht bei Kurzerfassung | Bemerkung                                                        |
| ------------------ | -------- | ------------------------- | ---------------------------------------------------------------- |
| Name               | Artikel  | ja                        | Deutsch; weitere Sprachen bei der Freigabe für den Shop          |
| Kategorie          | Artikel  | ja                        | Baby, Kinder, Schuhe, Spielwaren, Kinderwagen & Autositze        |
| MWST-Kategorie     | Variante | ja                        | Normalsatz 8.1 % (Vorgabe), reduziert 2.6 %, steuerfrei          |
| Verkaufspreis      | Variante | ja                        | In Rappen, inkl. MWST (ADR-0004)                                 |
| Strichcode (GTIN)  | Variante | ja                        | Hersteller-Code oder eigener Code (Abschnitt 5.2); eindeutig     |
| Grösse, Farbe      | Variante | nein                      | Optionsgruppen; leer bei Artikeln ohne Varianten                 |
| Marke              | Artikel  | nein                      | Auswahl mit Neuanlage                                            |
| Altersgruppe       | Artikel  | nein                      | 0–12 Monate, 1–3, 4–7, 8–12 Jahre, ab 12 Jahren; mehrere möglich |
| Saison             | Artikel  | nein                      | z. B. „Frühling/Sommer 2027“                                     |
| Geschlecht         | Artikel  | nein                      | Mädchen, Jungen, Unisex                                          |
| Lieferant          | Variante | nein                      | Auswahl mit Neuanlage                                            |
| Einkaufspreis      | Variante | nein                      | In Rappen, exkl. MWST; gleitender Durchschnitt und letzter Preis |
| Mindestbestand     | Variante | nein                      | Gesamt über beide Lagerorte; leer = keine Überwachung            |
| Bild, Beschreibung | Artikel  | nein                      | Voraussetzung für die Freigabe im Onlineshop                     |

**Entwurf und Freigabe:** Ein kurz erfasster Artikel ist ein Entwurf: an der Kasse verkaufbar, im Onlineshop
unsichtbar. Die Filialleitung gibt ihn frei, sobald Bild und Beschreibung vorhanden sind. Technisch über zwei
Kanäle gelöst (ADR-0007).

## 5. Abläufe

Alle Abläufe laufen in der Lager-Ansicht von `apps/pos`, zuerst für das Smartphone in der Hand gebaut
(Leitbild in `weitere-anforderungen.md`), ebenso auf dem Tablet nutzbar, und funktionieren mit Handscanner,
Kamera oder manueller Eingabe. Jede Buchung hält Person, Zeit, Lagerort und Menge fest.

### 5.1 Scan-Erfassung

1. Code scannen.
2. Bekannt: Artikel mit Bestand je Lagerort anzeigen; von hier aus Wareneingang, Umlagerung oder Korrektur.
3. Unbekannt: Kurzerfassung mit den Pflichtfeldern aus Abschnitt 4. Bestehender Artikel wählbar, um eine weitere
   Variante (andere Grösse/Farbe) anzuhängen statt einen neuen Artikel anzulegen.
4. Speichern legt den Entwurf an; ein Anfangsbestand kann direkt als Wareneingang gebucht werden.

### 5.2 Eigene Strichcodes und Etiketten

- Artikel ohne Hersteller-Code erhalten einen eigenen EAN-13 aus dem für interne Zwecke reservierten Bereich
  (Präfix 2), fortlaufend nummeriert, mit gültiger Prüfziffer.
- Etiketten werden gesammelt als PDF für A4-Etikettenbogen erzeugt: Strichcode, Name, Grösse/Farbe, Preis.
- Auswahl der Etiketten: einzelne Varianten mit Stückzahl, oder „alle aus diesem Wareneingang“.

### 5.3 Wareneingang

1. Wareneingang eröffnen: Ziel-Lagerort, optional Lieferant und Lieferscheinnummer.
2. Artikel scannen, Menge eingeben, optional Einkaufspreis pro Stück.
3. Abschliessen bucht den Bestand und rechnet den gleitenden Durchschnitt neu:
   `neu = (Bestand × alter Durchschnitt + Menge × Einkaufspreis) / (Bestand + Menge)`, kaufmännisch auf Rappen gerundet.
   Ohne Einkaufspreis bleibt der Durchschnitt unverändert. Ist der Bestand vor dem Eingang null oder negativ,
   gilt der neue Einkaufspreis als Durchschnitt.
4. Ein abgeschlossener Wareneingang ist unveränderlich; Fehler werden über eine Korrektur berichtigt.

### 5.4 Umlagerung und Nachfüll-Liste

- Umlagerung: Quelle und Ziel wählen, Artikel scannen, Menge eingeben. Bucht ab und zu in einem Schritt.
- Nachfüll-Liste: Varianten, deren Bestand im Laden null oder negativ ist, im Lager aber vorhanden. Die Liste lässt
  sich als Umlagerungsauftrag abarbeiten.

### 5.5 Bestandskorrektur

Korrekturen verlangen einen Grund: Bruch/Defekt, Diebstahl/Schwund, Muster/Eigenverbrauch, Zählfehler, Sonstiges
(mit Pflichtkommentar). Sie sind nach Grund und Zeitraum auswertbar.

### 5.6 Inventur

- **Teilinventur:** Bereich wählen (Lagerort, optional Kategorie oder Marke). Die Zählung läuft im Betrieb;
  Verkäufe und Buchungen während der Zählung werden beim Abschluss verrechnet.
- **Stichtagsinventur:** Zählung aller Varianten an beiden Lagerorten; während der Zählung sind andere
  Lagerbuchungen gesperrt.
- Zählen: scannen erhöht um 1, Menge ist überschreibbar. Mehrere Personen zählen gleichzeitig an verschiedenen Geräten.
- Nicht gezählte Varianten des Bereichs erscheinen vor dem Abschluss als Liste (Bestand auf 0 setzen oder nachzählen).
- Abschluss durch die Filialleitung: Differenzliste mit Soll, Ist und Wert prüfen, dann buchen. Differenzen werden
  als Korrektur mit Grund „Inventur“ gebucht.
- Ergebnis: Inventurliste als PDF und CSV mit Menge, Durchschnitts-Einkaufspreis und Lagerwert je Variante sowie
  Total je Lagerort. Varianten ohne Einkaufspreis sind ausgewiesen.

### 5.7 Listen

- **Nachbestell-Liste:** Varianten mit Gesamtbestand unter Mindestbestand, gruppiert nach Lieferant.
- **Klärungsliste:** Varianten mit negativem Bestand (E10).
- **Entwürfe:** Artikel, die noch nicht für den Shop freigegeben sind, mit fehlenden Angaben.
- **Bestandsverlauf:** alle Buchungen einer Variante in zeitlicher Reihenfolge.

## 6. Technische Umsetzung

- Neues Vendure-Plugin `apps/api/src/plugins/zero7-inventory/`; die Lager-Ansicht entsteht in `apps/pos`.
- **Bestand:** Vendure-Lagerbestände je `StockLocation`. Negative Bestände sind zugelassen (E10).
- **Lagerjournal:** eigene, append-only Tabelle für jede Bestandsbewegung (Art, Grund, Variante, Lagerort, Menge,
  Einkaufspreis, Person, Zeit, Beleg). Nie UPDATE oder DELETE; Berichtigung nur durch Gegenbuchung.
- **Eigene Entitäten:** Lieferant, Wareneingang mit Positionen, Inventur mit Zählpositionen.
- **Merkmale:** Marke, Altersgruppe, Saison und Geschlecht als Facetten (im Shop direkt filterbar); Kategorien
  als Collections.
- **Custom Fields an der Variante:** GTIN (eindeutig), Lieferant, Durchschnitts- und letzter Einkaufspreis, Mindestbestand.
- **Schemaänderungen** ausschliesslich per Migration (ADR-0003); Beträge in Rappen (ADR-0004).
- **Berechtigungen** als eigene Vendure-Permissions, serverseitig geprüft (Abschnitt 7).
- **API-Aufrufe** aus der Kasse an die Admin-API mit Anmeldung der Mitarbeitenden; Uploads mit
  `Apollo-Require-Preflight` (CSRF-Schutz).
- **Neue Abhängigkeiten** (zu begründen, MIT/Apache): PDF-Erzeugung, Strichcode-Darstellung, Kamera-Scan als
  Rückfall für Browser ohne eingebaute Barcode-Erkennung.

## 7. Rechte

| Funktion                                | Verkauf | Lager | Filialleitung |
| --------------------------------------- | :-----: | :---: | :-----------: |
| Artikel und Bestand ansehen             |    ✓    |   ✓   |       ✓       |
| Kurzerfassung (Entwurf anlegen)         |    ✓    |   ✓   |       ✓       |
| Umlagern                                |    ✓    |   ✓   |       ✓       |
| Etiketten drucken                       |    ✓    |   ✓   |       ✓       |
| Wareneingang buchen                     |         |   ✓   |       ✓       |
| Inventur zählen                         |         |   ✓   |       ✓       |
| Bestandskorrektur                       |         |       |       ✓       |
| Inventur eröffnen und abschliessen      |         |       |       ✓       |
| Einkaufspreise und Lagerwert sehen      |         |       |       ✓       |
| Artikel für den Onlineshop freigeben    |         |       |       ✓       |
| Lieferanten und Mindestbestände pflegen |         |       |       ✓       |

Beim Wareneingang darf die Rolle Lager Einkaufspreise eingeben, bestehende aber nicht einsehen.
Mindestbestände sind für alle Mitarbeitenden sichtbar. Die Rolle Lager hat keine allgemeinen Rechte zum Anlegen
oder Ändern von Artikeln; sie erfasst über die Kurzerfassung.

## 8. Nicht Teil dieser Phase

- Bestellungen an Lieferanten und Abgleich Soll/Ist beim Wareneingang
- Etikettendruck auf Rollendruckern
- Offline-Betrieb der Scan-Erfassung
- Import aus Squarespace oder anderen Systemen
- Verkauf, Zahlungen und Kassenjournal (Phase „Ladenkasse“)
- Anzeige des Onlinebestands und Click & Collect (Phase „Shop & Website“)

## 9. Offene Punkte

1. Höhe der Sicherheitsreserve für den Onlinebestand (Vorschlag: 1 Stück je Variante).
2. Format der A4-Etikettenbogen (Vorschlag: ein gängiges Format mit 3 × 8 Etiketten; genaues Produkt festlegen).
3. Tablets und Smartphones im Laden (iPad/Android): bestimmt, ob der Kamera-Scan eine Zusatzbibliothek braucht.
4. Lagerbewertung mit dem Treuhänder bestätigen (gleitender Durchschnitt, Einkaufspreise exkl. MWST).
5. Standard-MWST-Kategorie: heute ist keine als Standard markiert; Vorschlag „Normalsatz“.
6. Anmeldung der Mitarbeitenden an Tablet und Smartphone (Benutzername/Passwort jetzt, OIDC laut ADR-0006 später).

## 10. Umsetzung in Schritten

1. **Datenmodell:** Plugin, Custom Fields, Facetten, Kategorien, Lagerjournal, Permissions, Migration.
2. **Scan-Erfassung:** Anmeldung in der Kasse, Suche per Code, Kurzerfassung, eigene Codes.
3. **Wareneingang und Bewertung:** Lieferanten, Wareneingang, gleitender Durchschnitt.
4. **Umlagerung und Korrektur:** inklusive Nachfüll-, Klärungs- und Nachbestell-Liste.
5. **Etiketten:** PDF für A4-Bogen.
6. **Inventur:** Teil- und Stichtagsinventur, Differenzen, Inventurliste.
7. **Kamera-Scan** für Tablet und Smartphone.

Jeder Schritt ist für sich lauffähig, getestet und wird einzeln ausgeliefert.
