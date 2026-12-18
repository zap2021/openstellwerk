# Realistische Beschleunigung (Design)

## Absicht
Der Regler soll Loks optional träge und vorbildgetreu auf die Zielgeschwindigkeit bringen und wieder abbremsen. Heute geht jeder Fahrbefehl sofort an die Zentrale; die Trägheit hängt nur von den CVs des Decoders ab.

## Ziele
- Schalter pro Lok „Realistische Beschleunigung“, Standard aus, gespeichert in der Garage.
- Drei Trägheitsstufen: Rangierlok, Reisezug, schwerer Güterzug (Richtwert Reisezug: 0 → 126 in ca. 40 s, Kurve anfangs flacher).
- Gilt für Beschleunigen und Abbremsen; Ziel 0 (Stopp-Taste, Regler auf 0) bremst doppelt so schnell wie normales Verlangsamen (meine Festlegung).
- Regler zeigt Ziel und Ist getrennt.

## Nicht-Ziele
- Keine Änderung der Decoder-CVs. Keine Rampe für Fahrautomat und Kalibrierfahrt (Fahrzeiten und Messwerte müssen stimmen).

## Muss nicht passieren (Anti-Ziele)
- Eine Rampe darf Stopp, Notaus, Richtungswechsel oder Verbindungsverlust nie verzögern: sie wird dann sofort aufgehoben.

## Ansatz
Server-Rampe an zentraler Stelle `Station.drive()` (`apps/server/src/station.ts`). Der Regler (`POST /api/loco/:addr/drive`) setzt nur das Ziel; ein Takt (ca. 250 ms) führt die gesendete Fahrstufe in kleinen Schritten heran. Fahrautomat und Kalibrierung rufen einen direkten Pfad ohne Rampe auf.
Verworfen: Rampe im Browser (bricht bei geschlossenem Tab ab, mehrere Bediener) und Decoder-CVs schreiben (je Decoder verschieden, riskant).

## Entscheidungen
- Stufen und Zeiten sind meine Richtwerte und später leicht anpassbar.
- Tests zuerst (Rampe, Abbruchfälle, Persistenz).
