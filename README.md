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

In der App unter **System → Geräteadresse** `http://127.0.0.1:3000`
eintragen, dann **Gerät suchen** wählen. Das verbindet die Oberfläche mit dem
lokalen Simulator; ein echter Frame oder Funkhardware ist dafür nicht nötig.
Ist Port 3000 bereits belegt, den Simulator mit
`$env:PIXEL_FRAME_SIM_PORT=3001` starten und in der App
`http://127.0.0.1:3001` eintragen.
Bei einem anderen Website-Port muss der Simulator außerdem vor dem Start mit
`$env:PIXEL_FRAME_SIM_ORIGIN='http://127.0.0.1:<Website-Port>'` auf genau
diesen lokalen App-Origin eingestellt werden.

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
