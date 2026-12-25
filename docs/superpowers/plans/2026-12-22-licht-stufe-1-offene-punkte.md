# Licht Stufe 1: offene Punkte (Stand 23.12.2026)

Keiner dieser Punkte ist kritisch oder als wichtig eingestuft. Behobenes und Entfallenes steht hier nicht.

## Braucht Hardware (Task 11, seit 0.14.0 veröffentlicht, noch nicht geprüft)
- WLED am echten ESP: Meldet er nach dem Einrichten stabil ein eingefrorenes Segment? Sonst richtet der Server alle 10 s neu ein und das Licht wird kurz dunkel. Außerdem Helligkeit und Gamma bei einzelnen LEDs, Verhalten nach Stromausfall; eigener Test für `frz:false`.
- Lampen an echter Z21 mit echtem Decoder. Meldet die Zentrale Nothalt und „Spannung aus“ gleichzeitig? Dann gälten Lampen fälschlich als sicher an.
- 3D-Plan auf echtem Tablet: Bildrate, Safari/iPad, Rückkehr aus dem Hintergrund.
- Antwortet jede WLED-Version auf Farbbefehle mit `{"success":true}`? Alles andere gilt als abgelehnt.

## Licht und Lampen
- Direkt gegebene Zubehörbefehle und Signale im Gleisbild dürfen weiterhin Adresse 2044 benutzen; mit dem Wert 0 ist das der Nothalt aller erweiterten Zubehördecoder.
- Wechsel von „Spannung aus“ direkt zu Nothalt sendet Lampen nicht neu; beim nächsten Einschalten stimmt es wieder.
- Eine noch wartende Z21-Lampe gilt schon als an (bei sehr vielen Lampen spürbar).
- „Alles aus“ und der Hausschalter können in langsamem Netz von einem wartenden Raumbefehl überholt werden.
- Verspätete Lichtbefehle nach einer Funklücke werden noch ausgeführt.
- Eine eigene Lichtfarbe lässt sich über die Schnittstelle nicht zurücksetzen (vor Stufe 2 klären).
- Ein ungültiger Eintrag in `lighting-state.json` verwirft alle Lichtzustände (Original wird aufgehoben).
- „LED suchen“: LED kann weiß bleiben, wenn das Gerät währenddessen entfernt wird; wartet, solange jemand einen Regler zieht; Meldung „undefined LEDs“ bei unbekannter Länge über 1199; Länge wird nur einmal gelesen.
- Gerät, das sofort nach dem Anlegen woanders gelöscht wird: Speichern meldet 404.

## Ansicht
- Tafel lässt sich ohne Serververbindung nicht schließen; kurzer Moment mit leerer Liste ohne Text; Screenreader liest den Zustand doppelt.
- Ziehen und zurück zum Startpunkt gilt als Antippen. Zeichenaufwand wächst mit der Zahl der Häuser.

## Editor
- Gelände- und Gleispunkte nicht nachträglich verschiebbar; Auswahl nicht per Tastatur.
- Wechsel von Werkzeug oder Ebene verwirft gesetzte Punkte ohne Frage.
- Gelände mit Start + Höhe über 300 cm lässt sich nicht speichern.
- Bahnsteiglampen verlieren beim Verschieben ihre Höhe.
- Nach „Weiter bearbeiten“ und Rückgängig wird der neue Stand nicht geladen; veraltet und ungültig zugleich meldet zuerst den Fehler.
- Unlesbare LED-Eingabe allein zählt nicht als ungespeichert.
- Nach bestätigtem Verlassen kommt der eigene Entwurf beim Neuladen wieder.
- Ids dürfen nur Buchstaben, Ziffern, `_` und `-` enthalten; Pläne mit anderen (nur von Hand bearbeitete Dateien) werden abgelehnt.

## Tests
- Keine automatischen Tests für 3D-Steuerung, Geräteseite, Standardseite und Wiederverbinden; Lücken bei `board.d`, `scenery.rev` in der Sicherung; schwaches try/catch in `scenery.test.ts`; 50-ms-Messung in `wled.test.ts`.
