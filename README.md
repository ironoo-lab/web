# Ironoo Frame Studio

Die Website ist eine statische Anwendung ohne Build-Schritt:

- `index.html` enthält die zugängliche Oberfläche und referenziert die Assets.
- `style.css` enthält Layout, mobile Varianten und Animationen.
- `app.js` kapselt Editorzustand, PXF2-Daten, Galerie und Geräteverbindung.
- `assets/ironoo-logo.png` ist die optimierte Laufzeitposition des Original-Logos.

Die Originaldateien bleiben unter `../logo/`. Wenn das Logo aktualisiert wird,
die ausgewählte PNG nach `assets/ironoo-logo.png` kopieren. Kopfzeile,
Startanimation und Logo-Demo verwenden diese gemeinsame Asset-Datei.

Lokal starten (aus dem Projektordner):

```powershell
python -m http.server 8765 --directory Website
```

Der Editor verwendet eine 64×64-Matrix. PXF2 hat 12.288 RGB-Bytes pro Frame
plus den 8-Byte-Header. Der Editor begrenzt Animationen auf 120 Frames.
