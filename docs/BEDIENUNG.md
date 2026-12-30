# Bedienung

[Zurück zur Übersicht](../README.md)

## Gestaltung

Die Oberfläche ist einem Stelltisch nachempfunden: ein dunkles Pult trägt die Tischfelder mit den Inhalten. Zustände leuchten wie am Gleisbildstellwerk: **gelb** = gestellt oder gewählt, gelb blinkend = wird gestellt, **rot** = belegt oder Störung, **grün** nur für Signal „Fahrt“ und Gleisspannung. Gewählte Tasten sind dunkel mit gelbem Leuchtstreifen, die Fahrstufe erscheint als Leuchtband.

Im Menü rechts in der Kopfzeile stehen Kamera, Darstellung, „Handy verbinden“, „Problem melden“, Profil und Abmelden. **Nachtschaltung** schaltet dort die dunklen Felder (Standard) aus und ein; ohne sie sind die Felder hell. Die Wahl bleibt je Browser gespeichert.

**Glasdesign** im selben Menü (Standard: ein): durchscheinende Felder über einer unscharfen Bahnlandschaft, bei Tag und Nacht; gewählte Tasten sind darin ganz gelb. Ausgeschaltet erscheint das klassische Pult, auch als sparsamere Wahl für ältere Tablets. Verlangt das Betriebssystem weniger Transparenz, sind die Felder deckend. Die Regeln stehen in `apps/web/src/glass.css`.

Schrift ist Barlow (SIL Open Font License), sie wird mit der App ausgeliefert und braucht kein Internet. Auf schmalen Bildschirmen bleibt der Nothalt am unteren Rand stehen. Farben und Maße stehen als Variablen am Anfang von `apps/web/src/styles.css`.

## Fahrstraßen anlegen

Unter **Verwaltung → Anlage → Fahrstraßen** tippst du im Gleisbild den Startblock und danach den Zielblock an. Das Programm sucht den Weg und trägt Weichenlagen, Blöcke dazwischen, Startsignal und Namen ein.

- **Mehrere Wege:** Der kürzeste ist vorgewählt. Eine Weiche im Plan oder „Anderer Zweig“ in der Liste wechselt den Weg.
- **Mehrere Ziele auf einmal** legt von einem Start aus mehrere Fahrstraßen an, auf Wunsch jeweils mit Gegenrichtung.
- **Kein Weg:** Der Editor zeigt, wo das Gleis endet, oder sagt, dass der Zug unterwegs umkehren müsste.
- **Sicherung:** Sie ist vorgewählt, wenn alle Blöcke auf dem Weg einen Melder haben. Sonst entsteht eine einfache Fahrstraße, die nur die Weichen stellt; Zielfahrt, Fahrplan und Fahrautomat brauchen gesicherte.
- **Auf der Anlage testen** stellt die Weichen des Wegs und zeigt, ob jede die richtige Lage meldet.
- **Einzelheiten:** Startsignal ändern oder Weichen und Blöcke von Hand festlegen.

Jede Fahrstraße wird einzeln gespeichert. In der Demo ist das Speichern gesperrt.

## Von – Nach: einen Weg im Betrieb stellen

Im Stellwerk (auch in „Fahren + Stellwerk“) stellt **Von – Nach** einen Weg, ohne dass es dafür eine Fahrstraße geben muss: Startblock und Zielblock antippen, den angezeigten Weg prüfen, **Stellen**. Führen mehrere Wege zum Ziel, wechselt „Anderer Weg“ oder das Antippen einer Weiche. Gespeichert wird nichts.

- **Alle Blöcke haben Melder:** Der Weg läuft durch die Sicherung wie jede gesicherte Fahrstraße: Prüfung auf frei, Verriegelung, Signal zuletzt, Auflösung nach der Fahrt.
- **Mindestens ein Block ohne Melder:** Es werden nur die Weichen gestellt, **ohne Verriegelung**. Meldet ein Block auf dem Weg belegt oder hält eine gesicherte Fahrstraße einen Teil davon, wird der Weg abgelehnt. Ob er sonst frei ist, prüfst du selbst.
- **Anzeige:** Der gestellte Weg ist im Gleisbild gelb hinterlegt. „Verstellt“ heißt, dass eine seiner Weichen inzwischen anders liegt. „Aufheben“ nimmt ihn aus der Anzeige, die Weichen bleiben stehen. Ein neuer Weg über dieselben Gleise ersetzt ihn.
- **Weichen ohne Adresse** nennt die Auswahl; sie sind von Hand zu stellen.

REST: `POST /api/live-routes` mit `from`, `to` (Block-Kennungen) und wahlweise `way`; `POST /api/live-routes/:id/clear`.

## Gesicherte Fahrstraßen und Anzeige

Im Gleisbild-Editor fasst du Gleisfelder zu **Blöcken** zusammen; ein Block gilt als belegt, sobald einer seiner Melder belegt meldet. Eine Fahrstraße mit Start- oder Ziel-Block ist **gesichert**. Blöcke dazwischen übernimmt der Editor aus dem gefundenen Weg; legst du eine Fahrstraße von Hand fest, trägst du sie selbst ein, sonst werden sie weder geprüft noch verriegelt. Schritte einer Fahrstraße müssen schaltbare Felder sein (Weiche, Signal):

- Sie wird nur eingestellt, wenn alle ihre Blöcke sicher frei sind. Einzige Ausnahme ist der Startblock: Er darf belegt sein, denn dort steht der Zug, für den die Fahrstraße ist. Ein Melder, der noch nichts gemeldet hat, zählt nicht als frei.
- Weichen werden zuerst gestellt, das Startsignal erst, wenn alle Lagen zurückgemeldet sind. Sie bleiben verriegelt: Handschaltung (auch über den Weichen-Tab, die Signal-Seite und „Testen“ im Editor) und ungesicherte Fahrstraßen auf diese Adressen werden abgelehnt. Halt-Befehle der Sicherung überholen andere Schaltaufträge in der Warteschlange.
- Fährt der Zug ein (ein anderer Block als der schon belegte Startblock meldet besetzt), geht das Signal auf Halt. Die Fahrstraße löst sich auf, sobald der Zug angekommen ist: Der Zielblock wurde erreicht und alle anderen Blöcke sind wieder frei; im Zielblock darf der Zug stehen bleiben. Eine kurze Lücke zwischen zwei Meldern löst nichts aus. Erreicht der Zug das Ziel nie, bleibt sie bis zur Notauflösung verriegelt.
- Wird eine verriegelte Weiche verstellt, fällt ein Block aus oder melden die Weichen nicht rechtzeitig (15 s), geht die Fahrstraße in **Störung**: Signal auf Halt, Verriegelung bleibt, bis du sie quittierst. Eine Fahrstraße mit Zug darin löst nur die Notauflösung.
- Bei getrennter Verbindung friert die Sicherung ein und löst nichts auf.
- Gleisbild-Änderungen sind nur ohne angeforderte Fahrstraßen möglich.

Die Sicherung braucht Belegtmelder. Ohne sie lassen sich Fahrstraßen nicht einstellen (im Simulator über `sim.extras.setRmBus` testen). Auflösung gibt es bisher nur für die ganze Fahrstraße, nicht blockweise; Flankenschutz-Weichen lassen sich über die JSON-Datei (`flank`) eintragen, noch nicht im Editor.

**Züge im Gleisbild:** In „Stellwerk“, „Fahren + Stellwerk“ und auf der Anzeige nennt ein Schild am Block den Zug, der dort steht (Zugnummer, sonst Name). ↔ heißt: Die Lok fährt. Ein gestrichelter Rand mit „?“ heißt: Der Standort ist unsicher, oder der Block meldet frei. Voraussetzung ist ein Standort des Zugs (siehe „Fahrplan und Abfahrtstafel“). Das Schild zoomt mit und nimmt keine Klicks an.

**Anzeige für einen zweiten Bildschirm:** `http://<adresse>:3001/#/anzeige` zeigt die Fahrplanuhr (siehe unten), eingestellte Fahrstraßen und das Gleisbild live, ohne Bedienelemente. Die Seite braucht dieselbe Anmeldung wie die Bedienung (Sitzung bleibt 30 Tage).

## Fahrplan und Abfahrtstafel

- **Züge** (Verwaltung → Anlage → Züge): Name, Nummer (z. B. „RE 1“) und Lokadresse. Den **Standort** (Block) setzt du von Hand; nach einem Neustart oder wenn die Automatik den Zug nicht sicher verfolgen kann, gilt er als **unsicher** und wird so angezeigt, bis du ihn bestätigst oder neu setzt. Ein Zug mit unsicherem Standort startet keine Fahrplanfahrt.
- **Fahrten** (Verwaltung → Anlage → Fahrplan): ein Zug fährt auf einer gesicherten Fahrstraße zu einer Abfahrtszeit, mit Haltezeit und Zieltext. Mit **Takt** wiederholt sich die Fahrt alle N Minuten bis zu einer Endzeit.
- **Bildfahrplan** (Bedienen → Fahrplan und Verwaltung → Anlage → Fahrplan): waagerecht die Zeit, senkrecht die Blöcke, jede Linie ein Zug, im Fenster von 2, 6 oder 24 Stunden. Rot sind **mögliche Konflikte**: zwei Züge gleichzeitig in einem Block, oder ein Zug startet, wo er laut Fahrplan nicht steht. Wie lange eine Fahrt dauert, trägst du freiwillig als „Fahrzeit“ ein; ohne Angabe nimmt das Bild 2 Minuten an und strichelt die Linie. Die Automatik richtet sich nicht nach der Fahrzeit, und gemeinsam benutzte Weichen prüft das Bild nicht. „Blöcke ordnen“ ändert die Reihenfolge je Browser. In der Verwaltung öffnet ein Klick auf eine Linie die Fahrt.
- **Fahrplanuhr** (Bedienen → Fahrplan): eigene Modellzeit, unabhängig von der Z21-Uhr. Start/Stopp, Faktor (1 bis 120) und „Uhr stellen“. Sie läuft nur bei bestehender Verbindung.
- **Automatik (Stufe 1):** Zur Abfahrtszeit fordert der Server die gesicherte Fahrstraße an und stellt Weichen und Signal. Die Lok fährst du am Fahrregler, oder der Server fährt sie (Stufe 2, siehe unten). Lehnt die Sicherung die Fahrstraße ab (z. B. Block belegt), wartet die Abfahrt und versucht es erneut; ist die **Verspätungsgrenze** (Minuten, Standard 5) überschritten, geht sie in Störung. Erreicht der Zug den Zielblock, steht er dort als „mitgeführt“.
- **Abfahrtstafel:** `#/anzeige` zeigt die nächsten Abfahrten mit Fahrplanuhr statt Z21-Uhr.
- **Nach einem Neustart:** Fahrplanuhr gestoppt, alle Standorte unsicher, und die Signale gesicherter Fahrstraßen gehen bei jedem Verbinden auf Halt, solange keine Fahrstraße eingestellt ist.
- **Datensicherung:** enthält Züge (ohne Standort) und den Fahrplan (Fahrten, Verspätungsgrenze).
- **Demo-Modus:** zeigt ein Beispiel mit Zügen und Fahrplan, die Uhr startet bei 05:58 mit Faktor 20. **Deine eigenen Daten bleiben unberührt:** Gleisbild, Züge, Fahrplan, Loks, Messwerte und Erfolge sind in der Demo nur im Arbeitsspeicher ausgetauscht, ihre Dateien werden so lange nicht geschrieben. Nach dem Beenden, einem Neustart oder Stromausfall ist alles wie vorher. Deshalb lassen sich diese Daten in der Demo auch nicht ändern, sichern oder wiederherstellen. Beim Start wählst du:
  - **Bahnhof mit Zufahrt** (`docs/beispiel-gleisbild.json`, Fahrplan `docs/beispiel-fahrplan.json`): zwei Züge pendeln zwischen Zufahrt und zwei Bahnhofsgleisen; die Loks fährst du selbst.
  - **Rundkurs** (`docs/beispiel-rundkurs.json`, Fahrplan `docs/beispiel-rundkurs-fahrplan.json`): ein Oval mit zweigleisigem Bahnhof, fünf Blöcken (Gleis 1, Gleis 2, Strecke West, Nord, Ost) und sechs Fahrstraßen im Uhrzeigersinn. Ein Güterzug und eine Regionalbahn umrunden den Kurs im 20-Minuten-Takt, der Server fährt die Loks (Automatik Stufe 2) und hält sie in jedem Block.
  - **Mein Gleisbild:** deine eigene Anlage mit deinen Zügen an der simulierten Zentrale.
- **Automatik (Stufe 2), Lok fährt selbst:** Bei einer Fahrt stellst du unter „Lok fahren“ ein, ob der Server die Lok vorwärts oder rückwärts fährt. Er fährt erst an, wenn die Sicherung die Fahrstraße gestellt hat, bremst beim Einfahren in den Zielblock auf Kriechfahrt und hält dort an. Ein Pendelzug sind zwei Fahrten im Takt mit entgegengesetzter Richtung.

## Problem melden

Im Menü der Kopfzeile öffnet „Problem melden“ einen Dialog: Fehler oder Wunsch, Titel, Beschreibung, auf Wunsch der eigene Name als Absender. Die Vorschau zeigt genau den Text, der gesendet wird; es wird nichts automatisch erfasst. **Am einfachsten:** „Text kopieren“ und als [Issue auf GitHub](https://github.com/zap2021/openstellwerk/issues) einstellen. „Senden“ braucht eine Forgejo-Instanz und ein Token des Betreibers (siehe [Betrieb](BETRIEB.md#version-und-update)) und legt das Issue dort an (Token `OPENSTELLWERK_FEEDBACK_TOKEN`, höchstens eine Meldung je 20 s und Person; Label `bug` oder `enhancement`, wenn es existiert). Ohne Token oder ohne Schreibrecht erklärt der Dialog das, und „Text kopieren“ bleibt möglich.

## Sicherung bei Störungen

- **Gleisspannung aus:** Es werden keine Fahrstraßen gestellt und keine aufgelöst, denn manche Melder melden ohne Spannung „frei“. Jede Lok wird auf Fahrstufe 0 gesetzt, auch wenn ein Handregler ihr in dieser Zeit eine andere gibt.
- **Flackernde Melder:** Eine Fahrstraße löst sich erst auf, wenn der Zielblock 1,5 Sekunden lang ohne Unterbrechung belegt war und die übrigen Blöcke ebenso lange frei sind.
- **Gleiche Adresse auf mehreren Feldern:** Verriegelt wird die Adresse, nicht nur das Feld. Zwei Fahrstraßen, die dieselbe Weiche in verschiedener Lage brauchen, schließen sich aus.
- **Verlorener Halt:** Meldet die Zentrale eine Lok nach einem Halt weiter als fahrend, wiederholt der Server ihn bis zu fünfmal.
- **Neustart der Z21:** Der Server merkt das nach spätestens 20 Sekunden und fordert Meldungen und Melderzustände neu an.

## Unterbrochene Verbindung

Hört die Oberfläche 5 Sekunden nichts vom Server, sperrt sie die Bedienung, zeigt „Server offline“ und verbindet sich neu; der Nothalt bleibt bedienbar und wird mehrmals versucht. Fahrbefehle, die nach einer Funklücke verspätet ankommen (älter als 3 Sekunden) oder von einem neueren Befehl derselben Seite überholt wurden, führt der Server nicht mehr aus. Ein Halt gilt immer. Skripte an der REST-Schnittstelle sind davon nicht betroffen.

## Realistische Beschleunigung

Unter **Fahren → Einstellungen** (Feld „Beschleunigung“) stellst du je Lok ein, wie träge sie anfährt und bremst: **Sofort** (Standard, wie bisher), **Rangierlok** (ca. 15 s), **Reisezug** (ca. 40 s) oder **Schwerer Güterzug** (ca. 70 s) von Stillstand bis Höchstgeschwindigkeit. Der Server führt die Fahrstufe dann in kleinen Schritten an die Zielgeschwindigkeit heran, beim Anfahren wie beim Abbremsen. Der Stopp-Knopf bremst ebenfalls entlang der Rampe, doppelt so schnell wie normales Langsamerwerden; ein zweiter Druck, während die Lok schon auf 0 bremst, hält sie sofort an. Das Fahrpult zeigt die tatsächliche Geschwindigkeit groß und darunter „Ziel N“, solange die Lok noch rollt. Sofort wirken dagegen Lok-Nothalt, Notaus, Gleisspannung aus, Richtungswechsel in Fahrt und Verbindungsverlust; dasselbe gilt, wenn ein Handregler oder eine andere App die Lok anhält oder umsteuert. Fahrautomat, Zielfahrt und Einmessen fahren weiter ohne Rampe. Auch Befehle vom Fahrpult wirken sofort, solange der Server diese Lok gerade selbst fährt. Die Einstellung gehört zur Lok, steht in der Garage und ist Teil der Datensicherung.

## Selbst fahren: Fahrautomat, Zielfahrt, Einmessen

**Fahrautomat.** Er fährt eine Lok über eine gesicherte Fahrstraße und stellt selbst nichts: Weichen, Signale und Verriegelung bleiben Sache der Sicherung.

- Fahrdaten je Zug (Verwaltung → Anlage → Züge): Fahrstufe (Standard 40), Kriechzeit im Zielblock (Standard 1,5 s) und optional ein Halteweg in cm. Im Zielblock fährt die Lok mit einem Drittel der Fahrstufe (mindestens Stufe 8) weiter und hält dann.
- Störung oder Auflösung der Fahrstraße unterwegs: Die Lok hält sofort. Erreicht sie das Ziel nicht in 5 Minuten, hält sie ebenfalls.
- Meldet ein Block der Fahrstraße nichts mehr (Melder ausgefallen, Verbindung zum Melder weg), hält die Lok sofort, auch beim Auslaufen im Zielblock. Ein solcher Halt zählt wie eine Störung: Der Zug wird nicht von selbst wieder losgeschickt.
- Hältst du die Lok am Fahrregler an, wechselst die Richtung oder löst den Lok-Nothalt aus, lässt der Automat die Lok los und fährt nicht wieder an. Änderst du nur die Geschwindigkeit, hält er trotzdem im Ziel.
- Bei ausgeschalteter Gleisspannung, Nothalt oder Kurzschluss enden alle Aufträge. Beim Einschalten fährt nichts von selbst los, auch keine Fahrplanabfahrt, die in dieser Zeit fällig war.
- Beim Trennen, beim Wechsel der Zentrale und beim Beenden oder Neustart des Servers hält jede Lok an, die der Server gefahren hat. Stürzt der Rechner ab oder fällt sein Strom aus, geht das nicht: Dann hilft der Nothalt an der Zentrale.
- Gehalten wird mit Fahrstufe 0, also mit der Bremsverzögerung des Decoders (CV 4). Wie weit die Lok im Zielblock kommt, hängt davon ab; taste dich mit der Kriechzeit heran.

**Zielfahrt** (Bedienen → Fahrplan). Zug und Zielblock wählen: Der Server sucht die kürzeste Kette gesicherter Fahrstraßen vom Standort des Zugs zum Ziel und stellt sie Abschnitt für Abschnitt. Wahlweise fährst du selbst, oder der Server fährt die Lok vorwärts bzw. rückwärts. Ist ein Abschnitt nicht frei, wartet die Fahrt und fordert ihn alle 2 s neu an, höchstens 5 Minuten. Zwischen zwei Abschnitten hält die Lok kurz, bis die nächste Fahrstraße steht; steht sie rechtzeitig, fährt die Lok durch. Hältst du die Lok unterwegs an oder fällt die Gleisspannung weg, fährt der Server sie auf dieser Zielfahrt nicht mehr; er stellt aber die weiteren Fahrstraßen, damit du den Zug von Hand ans Ziel bringen kannst. Müsste der Zug unterwegs umkehren (der nächste Abschnitt führt über dieselbe Weiche zurück), lehnt der Server das Fahren ab; mach daraus zwei Zielfahrten oder fahre selbst. Der Standort des Zugs muss bekannt und bestätigt sein. Bis die Lok steht, lassen sich Gleisbild und Kamerazonen nicht ändern. REST: `GET/POST /api/journeys`, `POST /api/journeys/:id/cancel`.

**Einmessen** (Verwaltung → Programmieren → Einmessen). Misst die Geschwindigkeit einer Lok je Fahrstufe über zwei Blöcke mit Meldern: Zeit vom Belegen des Startblocks bis zum Belegen des Zielblocks über eine Strecke, die du in cm angibst. Die Lok steht vor dem Startblock, beide Blöcke sind frei; nach jeder Messung fährt sie selbst zurück vor die Messstrecke. Jede Phase hat eine Zeitgrenze von 90 s, bei jedem Fehler und bei „Abbrechen“ hält die Lok. Stopp, Nothalt, ausgeschaltete Gleisspannung und jeder Eingriff am Fahrregler beenden die Messreihe. Solange sie läuft, lassen sich Gleisbild und Kamerazonen nicht ändern. Aus den Messpunkten entsteht eine Kennlinie (Fahrstufe → cm/s, mit dem Maßstab in km/h umgerechnet). Sie zeigt am Fahrpult die Geschwindigkeit in km/h und rechnet den Halteweg eines Zugs in die passende Kriechzeit um. Gespeichert in `calibration.json`, Teil der Datensicherung.

**Mit echter Hardware noch nicht erprobt.** Fahrautomat, Zielfahrt und Einmessen sind mit Tests und im Demo-Modus geprüft, nicht an einer echten Anlage. Beginne mit niedriger Fahrstufe und bleib beim ersten Versuch am Nothalt. Die Messfahrt beim Einmessen prüft keine Fahrstraße: Sorge selbst für freie Strecke und richtig gestellte Weichen.

## Lok-Bilder

Unter **Bedienen → Fahren** lässt sich zu jeder Lok ein kleines Bild hinzufügen („Bild hinzufügen“ im Kopf des Fahrpults, auf dem Handy auch direkt mit der Kamera). Der Browser verkleinert das Foto auf höchstens 256 Pixel Kantenlänge und lädt es als JPEG hoch; der Server nimmt nur echte JPEG-Dateien bis 200 KB an. Das Bild erscheint in der Lokliste und im Fahrpult. Gespeichert wird es als Datei im Datenordner (`loco-images/<adresse>.jpg`); im Zustand, den der Server an die Browser schickt, steht nur eine Versionsnummer. Wird eine Lok aus der Liste entfernt, verschwindet auch ihr Bild.

**Funktionssymbole.** Die Funktionstasten unter „Fahren“ zeigen ein Piktogramm statt des Namens; der Name erscheint beim Überfahren der Taste (Hover) und als Beschriftung für Screenreader, die F-Nummer steht klein in der Ecke. Für die Namen aus den Funktionsvorlagen und gängige Bezeichnungen (Licht, Horn, Pfeife, Kuppeln, Lüfter, Bremse, Sanden …) wird das Symbol automatisch aus dem Namen gewählt. Unter **Fahren → Einstellungen → Funktionen beschriften** lässt es sich je Funktion ändern („Auto“ = Vorschlag aus dem Namen, „Kein“ = keine Symbolanzeige). Die Wahl gehört zur Lok, steht in `garage.json` (`functionIcons`) und ist Teil der Datensicherung; eine übernommene Vorlage setzt die eigene Auswahl zurück.

**Fahren + Stellwerk.** Ist ein Gleisbild vorhanden, gibt es unter „Bedienen“ den Reiter „Fahren + Stellwerk“: ab 1100 Pixel Breite stehen Lok und Stellwerk nebeneinander, darüber die Loks als Leiste (entfernen kannst du eine Lok nur unter „Fahren“), auf schmaleren Bildschirmen schaltet „Lok | Stellwerk“ zwischen beiden um (die Wahl merkt sich der Browser).

**Kamera zuschalten.** Die Kamera steht nicht mehr standardmäßig neben den Bedienfeldern. Unter „Bedienen“ blendet „Kamera“ im Menü der Kopfzeile sie ein und aus; die Einstellung merkt sich der Browser je Gerät, Standard ist aus. Der Schalter erscheint, wenn eine Kamera eingerichtet ist oder die Demo läuft, für Administratoren immer (Einrichtung unter Verwaltung → Anlage → Kameras einrichten).

## CV-Werte einer Lok sichern

Unter **Fahren → Einstellungen → CV-Werte** (Admin) liest OpenStellwerk die Einstellungen eines Decoders aus und sichert sie, etwa bevor du etwas änderst. Nach einem Reset oder Fehlgriff zeigt der Vergleich, was abweicht, und spielt die ausgewählten Werte zurück.

- **Lesen** geht auf dem Programmiergleis oder per RailCom auf dem Hauptgleis. „Wichtige CVs“ sind 1–8, 17–19 und 27–29, weitere gibst du als Bereiche an. CV 257–512 gehen nicht, weil ihr Inhalt von der Seitenwahl (CV 31/32) abhängt.
- **Zurückspielen** geht nur auf dem Programmiergleis, denn nur dort bestätigt der Decoder jeden Wert. Vorher vergleicht der Server Hersteller (CV 8) und Adresse und schreibt nichts, wenn eines nicht passt. Mit dem Häkchen für die Adresse gilt auch die Werksadresse 3 als passend: Nach einem Reset lassen sich zwei Loks mit Decodern desselben Herstellers nicht unterscheiden, stell dann nur die richtige auf das Gleis.
- **Die Adresse** (CV 1, 17, 18, 19, 29) wird nur mit eigenem Häkchen geschrieben, zuletzt und mit CV 29 am Ende. CV 19 und 29 werden dabei immer mitgeschrieben, weil manche Decoder sie mit der Adresse verstellen; abgewählt behalten sie den Wert aus dem Decoder. Nie geschrieben werden Version und Hersteller (7, 8), Decodersperre (15, 16) und Seitenwahl (31, 32).
- **Programmiergleis:** Die übrige Anlage hat dabei keinen Strom. Der Vorgang startet nicht, solange etwas fährt oder Fahrstraßen angefordert sind, und schaltet die Gleisspannung danach nicht von selbst ein. Der Nothalt bricht ihn ab.
- Die Werte liegen in `cv-profiles.json`, sind Teil der Datensicherung und bleiben erhalten, wenn du die Lok aus der Liste entfernst.

**Mit echter Hardware noch nicht erprobt.** Geprüft ist die Funktion mit Tests und am Simulator. Nimm für den ersten Versuch eine unkritische Lok.

## Automatik je Lok

Unter **Bedienen → Fahren** hat jede Lok drei Untermenüs: **Fahren** (Fahrpult und Funktionen), **Automatik** und **Einstellungen** (Name, Bild, Beschriftung der Funktionen, Format in der Zentrale, Binärzustand, Lok aus der Zentrale entfernen). Ein Automatismus besteht aus **Auslöser → Bedingungen → Aktionen** (nach dem Muster von Home Assistant):

- **Auslöser:** Lok fährt an, hält an, beschleunigt, bremst, Richtung wechselt, Lok-Nothalt, Funktion wird ein-/ausgeschaltet.
- **Bedingungen** (alle müssen zutreffen): Richtung, fährt/steht, Funktion ein/aus.
- **Aktionen:** Funktion F0–F28 ein-, ausschalten oder umschalten, optional mit Verzögerung und (beim Einschalten) mit Dauer.

Die Funktionsbezeichnungen der Lok erscheinen in den Auswahlfeldern. Gespeichert wird in `automations.json` im Datenordner. Beschleunigen und Bremsen lösen höchstens alle 3 s aus, alle anderen Auslöser höchstens alle 0,5 s je Automatismus. Eine Funktion, die ein Automatismus eben selbst geschaltet hat, löst 1,5 s lang keinen weiteren aus (Schutz vor Schleifen). Offene Verzögerungen verfallen, wenn die Verbindung getrennt wird. REST: `GET/PUT /api/locos/:addr/automations`.

## Regeln der Anlage (Rückmelder lösen etwas aus)

Unter **Verwaltung → Anlage → Regeln** (Admin) legst du Regeln nach dem Muster **Auslöser → Bedingungen → Aktionen** an, unabhängig von einer Lok:

- **Auslöser:** Ein Block wird belegt oder frei, auf Wunsch erst, wenn das eine einstellbare Zeit so bleibt (gegen flackernde Melder). Oder ein **Taster**: Die Regel wird zum Ablauf (Makro) und erscheint mit ihrem Namen als Knopf oben in der Bedienung, auch für Benutzer ohne Admin-Rolle.
- **Bedingungen** (alle müssen zutreffen): anderer Block belegt/frei, Weiche oder Signal in bestimmter Lage, Fahrstraße angefordert oder nicht.
- **Aktionen** (optional verzögert): Weiche oder Signal stellen, Fahrstraße anfordern oder auflösen, die Lok im auslösenden Block anhalten.

Alle Stellbefehle laufen über die Sicherung: Ein von einer Fahrstraße verriegeltes Feld wird nicht umgestellt, eine abgelehnte Fahrstraße bleibt abgelehnt. „Lok anhalten“ wirkt nur, wenn der Block eine Lok kennt (Melder mit Lokerkennung über LocoNet/CAN oder ein Zug mit Standort im Block); sonst passiert nichts. Unter jeder Regel steht, wann sie zuletzt ausgelöst hat und was dabei herauskam, z. B. „Fahrstraße abgelehnt: …“.

Das erste Lesen der Melder nach dem Verbinden löst nichts aus, ein ausgefallener Melder gilt weder als belegt noch als frei, und jede Regel löst höchstens alle 2 s aus. Verweist eine Regel auf einen Block, ein Feld oder eine Fahrstraße, die es im Gleisbild nicht mehr gibt, läuft sie nicht und wird markiert. Gespeichert in `layout-rules.json` im Datenordner, Teil der Datensicherung. REST: `GET/PUT /api/layout-rules`.

## Verlauf

Unter **Verwaltung → Diagnose → Verlauf** steht, was die Anlage und der Server getan haben: Verbindung, Ende jeder Fahrstraße, Zielfahrten, Fahrautomat, Regeln und Abläufe, Ausfall und Rückkehr von Lichtgeräten, MQTT-Broker und Kamera-Software, beendete oder gestörte Fahrplanfahrten, Messreihen und Updates, jeweils mit Zeit und Ergebnis; „nur Probleme“ filtert auf das, was nicht gelungen ist. Der Server behält die letzten 500 Einträge (`history.json` im Datenordner, nicht Teil der Datensicherung). REST: `GET /api/history`, `DELETE /api/history` (Admin).

## Fahrregler und Nothalt

**Bedienung mit dem Finger:** Der Fahrregler folgt nur waagerechtem Ziehen, und zwar um den Weg des Fingers. Antippen oder senkrechtes Rollen über ihm verstellt die Lok nicht. Mit der Maus springt er weiterhin an die angeklickte Stelle. Der Nothalt meldet direkt an der Taste, ob er gesendet, von der Zentrale gemeldet oder unbestätigt ist; ohne Verbindung zur Zentrale steht dort der Hinweis, an der Zentrale oder am Handregler anzuhalten.

## Nutzung

Unter **Verwaltung → Diagnose → Nutzung** lässt sich zählen, welche Bedienelemente wie oft benutzt werden, getrennt nach Handy, Tablet und PC. Die Zählung ist ab Werk aus. Die Seite zeigt den Anteil von Fahren, Stellwerk und Übrigem, die Wechsel zwischen Lok und Stellwerk, was erst nach Rollen erreicht wurde und was vermutlich ein Fehlgriff war (innerhalb von drei Sekunden zurückgenommen).

Gespeichert werden nur Tagessummen, ohne Benutzer, Uhrzeit, Loknamen oder Eingaben. Sie bleiben auf dem Server (`usage.json` im Datenordner, nicht Teil der Datensicherung), werden höchstens alle fünf Minuten geschrieben und verfallen nach 90 Tagen. In der Demo wird nicht gezählt. REST: `GET`, `PUT` (`{"enabled": true}`) und `DELETE /api/usage` (Admin), `POST /api/usage` (Meldung der Oberfläche).
