# Ironoo Frame Studio

Die Website ist eine statische Anwendung ohne Build-Schritt:

- `index.html` enthält die zugängliche Oberfläche und referenziert die Assets.
- `style.css` enthält Layout, mobile Varianten und Animationen.
- `app.js` kapselt Editorzustand, PXF2-Daten, Galerie und Geräteverbindung.
- `assets/ironoo-logo.png` ist die optimierte Laufzeitposition des Original-Logos.
- Separate PNG-App-Icons ergänzen SVG-Fallbacks für iOS, Desktop und PWA.

Die Originaldateien bleiben unter `../logo/`. Wenn das Logo aktualisiert wird,
die ausgewählte PNG nach `assets/ironoo-logo.png` kopieren. Kopfzeile,
Startanimation und Logo-Demo verwenden diese gemeinsame Asset-Datei.

Lokal starten (aus dem Projektordner):

```powershell
python -m http.server 8765 --directory Website
```

Der Editor verwendet eine 64×64-Matrix. PXF2 hat 12.288 RGB-Bytes pro Frame
plus den 8-Byte-Header. Der Editor begrenzt Animationen auf 120 Frames.

## App und lokale Simulation

Die Oberfläche kann als PWA installiert werden. Für den Service Worker ist
HTTPS erforderlich; `localhost` funktioniert für die lokale Entwicklung.
Galerie und Motive bleiben lokal im Browser. Zum Testen ohne Hardware die
Website und den Simulator in getrennten Terminals starten:

```powershell
python -m http.server 8765 --directory Website
node Firmware/esp32-sim/esp32-simulator.js
node --test Firmware/esp32-sim/esp32-simulator.test.js
```

In der App **Rahmen verbinden** öffnen, unter **Adresse selbst eingeben**
`http://127.0.0.1:3000` eintragen, dann **Suchen** wählen. Das verbindet die Oberfläche mit dem
lokalen Simulator; ein echter Frame oder Funkhardware ist dafür nicht nötig.
Ist Port 3000 bereits belegt, den Simulator mit
`$env:PIXEL_FRAME_SIM_PORT=3001` starten und in der App
`http://127.0.0.1:3001` eintragen.
Bei einem anderen Website-Port muss der Simulator außerdem vor dem Start mit
`$env:PIXEL_FRAME_SIM_ORIGIN='http://127.0.0.1:<Website-Port>'` auf genau
diesen lokalen App-Origin eingestellt werden.

## Kopplung

**Rahmen verbinden** führt durch drei Schritte: Finden, QR-Code scannen, PIN
eingeben. Ohne Kamera geht auch ein Foto des QR-Codes. Wer im Studio auf
**Auf Rahmen senden** tippt, ohne verbunden zu sein, landet im selben Ablauf;
das Motiv wird danach von selbst gesendet.

Die veröffentlichte Seite läuft über HTTPS, der Rahmen über HTTP im Heimnetz.
Das erlauben nur aktuelle Versionen von Chrome und Edge (Computer, Android),
nachdem der Zugriff aufs lokale Netzwerk zugelassen wurde. Safari sowie iPhone
und iPad blockieren ihn.

`security-protocol.js` muss ohne Node laufen. Prüfen mit:

```powershell
node --test Website/security-protocol.test.cjs
```

## Sicherheit und Datenschutz

Die Website setzt eine Content-Security-Policy, lädt keine Drittanbieter-Skripte
und begrenzt Galerie-Importe auf 10 MB, 100 Motive und maximal 120 Frames pro
Animation. Galerie und Einstellungen verbleiben im Browser. Die Geräteverbindung
verlangt QR-Code und 4-stelligen PIN vom Display. Web Crypto und P-256-ECDH
leiten richtungsgetrennte AES-256-GCM-Schlüssel ab; die Sitzungsschlüssel
werden als nicht exportierbare CryptoKeys in IndexedDB des Browsers gespeichert.
Bilder, Steuerbefehle und WLAN-Zugangsdaten werden als IRSC-Pakete übertragen.
WLAN-Zugangsdaten sind ausschließlich über die verschlüsselte BLE-Verbindung
zulässig. Der QR-Decoder ist lokal als `vendor/jsQR.js` eingebunden.

Die Firmware gibt CORS nur für `https://ironoo-lab.github.io`, lokale
Entwicklungsadressen und den Setup-Ursprung frei. Der Simulator erlaubt nur
seinen eigenen lokalen Origin und den konfigurierten App-Origin; andere lokale
Ports werden abgewiesen. Der Web-Pfad `/web/` gehört nicht zum Origin.
GitHub Pages kann keine eigenen HTTP-Sicherheitsheader
liefern. HTTP zum ESP32 bleibt zwar auf Transportebene unverschlüsselt, aber
IRSC-Inhalte werden Ende-zu-Ende authentifiziert und verschlüsselt. Ein
öffentlicher `GET /api/status` enthält nur Statusdaten; Klartext-Steuer-APIs
werden abgewiesen. Die Firmware wurde noch nicht mit der Arduino-Toolchain
gebaut oder auf Hardware geprüft. Sitzungsschlüssel liegen derzeit in NVS;
ESP32-Secure-Boot, Flash- und NVS-Verschlüsselung bleiben notwendige
Produktionsmaßnahmen.

## Govee LED-Streifen

Voraussetzung ist Node.js 20 oder neuer und ein Govee-Gerät mit Unterstützung
für die Govee Developer API. Den API-Key in der Govee Home App beantragen.
Die verfügbaren Funktionen werden beim Laden anhand der Gerätefunktionen
angezeigt.

Aus dem Projektordner in PowerShell starten

```powershell
$env:GOVEE_API_KEY = Read-Host "Govee API-Key"
node Website/govee-server.cjs
```

Danach http://127.0.0.1:8765 öffnen und unter **Geräte** auf
**Govee-Geräte laden** klicken. Über `IRONOO_PORT` lässt sich der lokale Port
ändern. Der Schlüssel bleibt im gestarteten Dienst und wird nicht in der
Website gespeichert. Die statisch veröffentlichte Website allein enthält
keinen laufenden Govee-Dienst.

Ein/Aus, Helligkeit, Farbe und verfügbare Govee-Szenen lassen sich bedienen.
Die Editor-Synchronisierung überträgt die mittlere RGB-Farbe des aktuellen
Editorbilds ungefähr alle 2,5 Sekunden als einheitliche Streifenfarbe.
Einzelne Pixel werden dabei nicht räumlich abgebildet. Tägliche Zeitpläne
für Ein/Aus laufen bei geöffneter Website und erreichbarem Dienst. Browser
können Hintergrund-Tabs verzögern.

Govee-Dokumentation
[Geräte](https://developer.govee.com/reference/get-you-devices),
[Steuerung](https://developer.govee.com/reference/control-you-devices),
[Szenen](https://developer.govee.com/reference/get-light-scene).
