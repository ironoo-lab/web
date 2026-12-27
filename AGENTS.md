# Website

- `index.html` enthält die Oberfläche, `style.css` das bestehende Design und `studio.css` die Studio-Ergänzungen.
- `app.js` verwaltet Editorzustand, Vorschau und Galerie.
- `studio-tools.js` enthält Zusatzwerkzeuge, Paletten und Timeline-Aktionen.
- `studio-help.js` enthält das lokale Fehlerhandbuch.
- `home.js` und `home.css` enthalten Geräteübersicht, Räume, Favoriten und Szenen.
- `legal.html` und `legal.css` enthalten die Rechtstexte und deren Darstellung.
- `STUDIO_GUIDE.md` beschreibt die Bedienung und Erweiterung.
- `service-worker.js` verwaltet den Offline-Dateicache. Bei Änderungen an App-Dateien die zugehörigen Versionsverweise beachten.
- Für JavaScript-Syntax `node --check Website/<Datei>.js` vom Projektwurzelordner ausführen.
- `vendor/` enthält eingebundene Fremddateien. Nur bei einer gezielten Aktualisierung bearbeiten.
