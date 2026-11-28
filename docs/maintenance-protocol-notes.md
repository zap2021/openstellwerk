# Z21 Maintenance-Protokoll – Analysestand (statisch, aus `Z21_Maintenance.exe`)

Quelle: Delphi-Binary (PE32, SHA-256 `1091ff5d…bb3f`), nur disassembliert, **nie ausgeführt**.
Status: **Lesen an Hardware bestätigt** (z21 start, FW 1.43, vom Raspberry Pi im selben LAN, 2026-11-28, Issue #28). Schreiben ist nicht implementiert und nicht geprüft.

## Gemessen (maßgeblich, ersetzt die Annahmen weiter unten)
- Port: die Z21 lauscht auf **UDP 34472** (nicht 21106) und antwortet nur, wenn der **lokale Quellport ebenfalls 34472** ist.
- **Lesen** geht im **Klartext** (Bit 15 der Länge nicht gesetzt), ohne Handshake. Die früheren Fehlschläge mit verschlüsselten Rahmen (Ergebnis `0x1010`) lagen an der falschen Chiffre (siehe unten), nicht am Verschlüsseln selbst: Das Original-Tool sendet alle Rahmen verschlüsselt.
- Die **erwartete Länge** der Anfrage muss exakt zum Block passen (0x181: 6, 0x182: 12, 0x184: 32), sonst Antwort mit Ergebnis `0x1010` und leerem Rahmen. 0x183 antwortete mit Längen 1 bis 40 nicht; laut Original-Tool 63 Bytes (ungetestet).
- Antwort: `len(2) cmd(2) result(2) seq(2) param(4) datalen(4) daten`. IP-Block in **Netzwerk-Reihenfolge** (c0a8b2c6 = 192.168.178.198).
- Der Server braucht keine Rechte (Port über 1024); der Quellport 34472 darf lokal nicht belegt sein, parallele Abfragen laufen nacheinander.


## Wo die Funktion sitzt
- UI: `BitBtnIpOverwriteClick` (0x834b0c) → `Send(IP, Subnetz, Gateway)` (0x7a5314) → `THWSettingsThread` (Execute 0x6f2884).
- Registry-Schlüssel der Eingaben: `RegNewIpAddress/NetMask/Gateway 0..2`.
- Die Thread-Daten (`THWSettingsData`) haben vier Blöcke, je mit Aktion (1 = lesen, 2 = schreiben, 3 = löschen/Default):

| Block | Offset Aktion | Nutzdaten | Länge | Befehl lesen / schreiben / Default |
|---|---|---|---|---|
| MAC | +0x16 | +0x17 | 6 | 0x181 / 0x191 / 0x1A1 |
| **IP-Einstellungen** | +0x06 | +0x07 | 12 (IP, Maske, Gateway je ein DWORD) | **0x182 / 0x192 / 0x1A2** |
| Beschreibung | +0x20 | +0x21 | 63 | 0x183 / 0x193 / 0x1A3 |
| Control-Block | +0x62 | +0x63 | 32 | 0x184 / 0x194 / 0x1A4 |

Vor den Blöcken sendet der Thread einmal Befehl 0x201 (Nutzdaten: DWORD 3, DWORD ?, 32 × 0xFF).

## Rahmen (little endian)
```
+0  u16  Länge (Header+Daten); Bit 15 gesetzt = Nutzdaten ab +8 verschlüsselt
+2  u16  Befehl
+4  u16  Ergebniscode in Antworten (0 = ok); in Anfragen unbenutzt
+6  u16  Sequenz/Schlüssel (Zufall)
+8  u32  Parameter (0)
+12 u32  Datenlänge (Lesen: erwartete Länge)
+16      Daten
```
Antwort wie Anfrage; Daten ab +16. Timeout im Original 3000 ms, ein Versuch.

## Verschlüsselung (ab Byte 8, nur volle DWORDs)
```
s0 = ((key ^ 0x731B) & 0xFFFF) | (((key ^ 0xC57A) & 0xFFFF) << 16)      # key = Sequenzwort (+6), fest je Rahmen
verschlüsseln:  c[i] = rol32(d[i] ^ s0, 19) ^ c[i-1]        c[-1] = s0
entschlüsseln:  d[i] = ror32(c[i] ^ c[i-1], 19) ^ s0
```
**Korrigiert am 2026-11-28** (Issue #28): Die Kette läuft über das vorherige **Chiffrat**, `s0` bleibt fest. Die frühere Fassung (`s = c` und `^ s` in jedem Schritt) war falsch. Belege: Die aufgezeichnete Antwort der Z21 auf 0x201 wird damit lesbar (MAC-Adresse, Seriennummer als ASCII, IP-Block; die Werte der Z21 stehen bewusst nicht im Repo), und die 0x201-Anfrage des Tools ergibt `03000000 00000000` + 32 × 0xFF. Referenzvektoren stehen in `apps/server/src/maintenance.test.ts`. (`z21cfg-probe.py` enthält noch die alte, falsche Chiffre.)

## Offen / nicht belegt
1. **Transport.** UDP-Port 21106 ist belegt (Meldungen „Waiting for UDP 21106…“, „Keine Kommunikation auf UDP Port 21106“). Unklar: Ziel- und Quellport, und ob die Z21 per **Broadcast** antwortet (würde das VPN erklären). Anfragen mit Quellport 21106 und Zielport 21105/21106, verschlüsselt und im Klartext, blieben ohne Antwort.
2. Die vier Bytes bei +4/+5 der Anfragen sind im Original nicht initialisiert.
3. Byte-Reihenfolge von IP/Maske/Gateway in den 12 Nutzdatenbytes (Parser 0x6d2b00 nicht zu Ende gelesen). Lösbar, sobald ein Lesezugriff antwortet, weil die eigene IP bekannt ist.
4. Zweck von Befehl 0x201: aufgezeichnet (Modus 1 vor Lesen, 3 vor Schreiben; Antwort mit Geräteinfo), die genaue Bedeutung der Modi und das 8-Byte-Paket `cmd=0x0001` beim Verbinden sind offen.
5. WLAN-Einstellungen (`TZLinkWifiConfigData`: SSID, Passwort, Modus, Region, Kanal, statische IP) gehören vermutlich zum zLink-/WLAN-Modul und laufen über einen anderen Pfad.

Nächster Schritt: Lesezugriff (0x182) **im selben LAN** mit Wireshark-Mitschnitt des Originaltools daneben, danach erst Schreiben.

## IP-Adresse schreiben (Issue #28), Stand: gebaut, **nicht an Hardware getestet**
- **Ablauf des Original-Tools** (aufgezeichnet am 2026-11-28 gegen eine Attrappe, keine echte Z21 beteiligt, Issue #28): erst Handshake `0x201` (Klartext: `len=0x30`, Modus `3` bei +8, 0 bei +12, 32 × 0xFF; Modus `1` vor dem Lesen), dann `0x192` (Klartext: `len=0x1c, result=0, seq, param=0, datalen=12`, dann IP, Maske, Gateway in Netzwerk-Reihenfolge). **Beide Rahmen verschlüsselt** (ab Byte 8, Bit 15 der Länge gesetzt). Danach liest das Tool zur Kontrolle neu (0x201, 0x182, 0x181, 0x183, 0x184). Die echte Z21 beantwortet 0x201 mit Ergebnis 0 und einem 160-Byte-Block (MAC, Seriennummer, IP-Block, ...); ihre Antwort auf 0x192 kennen wir nicht.
- Der Server bildet diesen Ablauf nach (`buildHandshakeRequest(3, …)`, dann `buildWriteIpRequest`, beide verschlüsselt) und schreibt nur, wenn der Handshake mit Ergebnis 0 beantwortet wurde. **Ob die echte Z21 das akzeptiert, ist nicht geprüft.**
- Der Server sendet den Befehl nur, wenn `OPENSTELLWERK_ALLOW_IP_WRITE=1` gesetzt ist (Standard: aus), nur für Administratoren (`POST /api/network`), nur mit plausiblen Werten (gleiches Netz, Maske, keine Netz-/Broadcast-Adresse), nur nach erfolgreichem Lesen des Ist-Stands (muss zur Verbindungsadresse passen) und nur, wenn die neue IP als Bestätigung noch einmal eingetippt wurde.
- Nach dem Schreiben liest der Server unter der neuen Adresse zurück. Ein Timeout nach dem Senden ist kein Beweis für einen Fehler (die Zentrale kann die Adresse vor der Antwort wechseln).
- Erster Test an der Z21 nur mit den **unveränderten** Werten. Warnung: Eine falsche IP, Maske oder ein falsches Gateway macht die Zentrale unerreichbar; Werks-IP laut Wartungsprogramm 192.168.0.111.
