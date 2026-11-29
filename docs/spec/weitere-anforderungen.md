# Weitere Anforderungen (spätere Phasen)

Anforderungen, die nicht zu Phase 2 „Artikel & Lager“ gehören. Sie werden hier gesammelt und beim Start der
jeweiligen Phase zu einer eigenen Spezifikation ausgearbeitet.

## Leitbild: Apple-Store-Konzept

- Aufgenommen: 13.11.2026
- Der Laden funktioniert grundsätzlich wie ein Apple Store: Die Mitarbeitenden sind mit mobilen Geräten bei der
  Kundschaft, beraten, erfassen und kassieren dort, wo das Gespräch stattfindet. Es gibt keine Warteschlange an
  einer Kassentheke; die zentrale Kasse ist die Ausnahme für Bargeld.
- Beratung auf Termin gehört dazu (A1), ebenso das Kassieren überall im Laden (A2).

Das Leitbild gilt für alle Phasen: Jede Funktion für Mitarbeitende muss auf dem Smartphone in der Hand
gut bedienbar sein, nicht nur am Tablet oder PC.

Noch zu klären:

1. Empfang: Werden Kundinnen und Kunden mit Termin beim Eintreten begrüsst und einer Person zugewiesen (Check-in)?
2. Sollen Mitarbeitende am Gerät Kundendaten und frühere Käufe sehen, um zu beraten?
3. Beleg standardmässig per E-Mail statt auf Papier?

## A1 – Beratungstermine online buchen (Phase „Shop & Website“)

- Aufgenommen: 13.11.2026
- Kundinnen und Kunden können auf der Website einen Beratungstermin im Laden buchen.

Noch zu klären:

1. Beratungsthemen und Dauer (z. B. Kinderwagen, Autositze, Erstausstattung).
2. Verfügbarkeit: feste Zeitfenster innerhalb der Öffnungszeiten oder Kalender einzelner Mitarbeitender?
3. Wie viele Termine gleichzeitig möglich sind.
4. Bestätigung, Erinnerung, Absage und Verschieben (E-Mail; mit oder ohne Kundenkonto).
5. Wer Termine im Laden sieht und verwaltet (Dashboard, Kasse).
6. Kostenlos oder mit Gebühr bzw. Anzahlung.

## A2 – Kassieren überall im Laden, Bargeld nur an der zentralen Kasse (Phase „Ladenkasse“)

- Aufgenommen: 13.11.2026
- Verkäuferinnen und Verkäufer können überall im Laden kassieren (mobiles Gerät).
- Ausnahme: Barzahlung ist nur an der zentralen Kasse möglich.

Folgen für die Umsetzung:

- Die Kasse muss auf Smartphone und Tablet vollständig bedienbar sein, nicht nur am festen Kassenplatz.
- Jedes Gerät ist als Kassenplatz registriert. Nur der zentrale Kassenplatz bietet „Bar“ an und führt die
  Kassenschublade; die 5-Rappen-Rundung gibt es deshalb nur dort (ADR-0004).
- Ein mobil begonnener Verkauf muss an die zentrale Kasse übergeben werden können, wenn die Kundschaft bar zahlen will.
- Die Regel wird serverseitig geprüft, nicht nur in der Oberfläche ausgeblendet.

Noch zu klären:

1. Kartenzahlung mobil: ein Terminal pro Gerät, wenige gemeinsame Terminals oder Bezahlen direkt am Smartphone?
2. TWINT mobil: QR-Code auf dem Gerät der Mitarbeitenden?
3. Gutscheine: überall einlösbar oder nur an der zentralen Kasse?
4. Belege mobil: per E-Mail, QR-Code oder Ausdruck an einem zentralen Drucker?
5. Retouren mit Bargeld-Rückgabe: nur an der zentralen Kasse?
