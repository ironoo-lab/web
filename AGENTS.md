# Website

- `index.html` enthält die Oberfläche, `style.css` das gesamte Design (Farben als Variablen am Anfang).
- `home.js` enthält die Geräteliste und die Lichtstimmungen.
- `app.js` enthält auch den Kopplungs-Assistenten (`PAIRING`) und den Seitenwechsel (`navigateTo`).
- `security-protocol.js` ist das Krypto-Modul für den Browser. Nicht mit dem Simulator überschreiben, Test: `security-protocol.test.cjs`.
- `app.js` verwaltet Editorzustand, Vorschau und Galerie.
- `studio-tools.js` enthält Zusatzwerkzeuge, Paletten und Timeline-Aktionen.
- `studio-help.js` enthält das lokale Fehlerhandbuch.
- `produkt.html`, `produkt.css` und `produkt.js` bilden die eigenständige Produktseite. Dort nur Werte nennen, die in Firmware oder Platinen-Unterlagen belegt sind.
- `legal.html` und `legal.css` enthalten die Rechtstexte und deren Darstellung.
- `STUDIO_GUIDE.md` beschreibt die Bedienung und Erweiterung.
- `service-worker.js` verwaltet den Offline-Dateicache. Bei Änderungen an App-Dateien die zugehörigen Versionsverweise beachten.
- Für JavaScript-Syntax `node --check Website/<Datei>.js` vom Projektwurzelordner ausführen.
- `vendor/` enthält eingebundene Fremddateien. Nur bei einer gezielten Aktualisierung bearbeiten.
