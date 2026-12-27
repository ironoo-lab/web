# Frame Studio

## Editor

Im Studio ein Werkzeug wählen und auf der Vorschau ziehen. Rechteck und Ellipse
gibt es als Kontur und gefüllt. Für einen Kreis bei der Ellipse gleich weit
in beide Richtungen ziehen.

Mit „Auswählen“ einen Bereich markieren. Danach „Verschieben“ wählen und den
Bereich ziehen. Kopieren und Einfügen funktionieren über die Schaltflächen
oder bei aktiver Auswahl mit Strg/Cmd+C und Strg/Cmd+V. Einfügen verwendet den
Ursprung der Auswahl. Beim Verschieben wird die ursprüngliche Fläche schwarz.

Der Verlauf füllt den Frame entlang der gezogenen Richtung mit den gewählten
Endfarben. Dithering fügt ein geordnetes 2×2-Muster zur Quantisierung hinzu.
Die Favoriten werden im lokalen Browserspeicher abgelegt.

Die Frame-Leiste unterstützt Ziehen mit der Maus. Auf Touchscreens können die
Pfeile zur Sortierung verwendet werden. Die Vorschau zeigt das eingestellte
Animationstempo.

## Erweiterungen

- Paletten stehen in `studio-tools.js` im Objekt `palettes`.
- Hilfeeinträge stehen in `studio-help.js` in `STUDIO_HELP`. Jeder Eintrag
  enthält Code, Titel, Ursache, Kategorien und Lösungsschritte.
- Die Studio-Hinweise E05–E12 sind lokale Handbucheinträge. Ihre Anzeige löst
  keine automatische Fehlererkennung in der Firmware aus.

## Veröffentlichung

Vor Veröffentlichung die Platzhalter in `legal.html` ausfüllen und die
Datenschutzangaben anhand des tatsächlichen Betriebs prüfen. Die Texte sind
eine Vorlage und benötigen gegebenenfalls rechtliche Prüfung.

Der Service Worker führt die zusätzlichen Dateien im App-Cache. Bei späteren
Änderungen die Cache-Version und gegebenenfalls die Versionsparameter der
Dateien gemeinsam aktualisieren.
