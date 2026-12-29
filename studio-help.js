// Einträge für das Handbuch. Neue Codes hier ergänzen.
// E05–E12 sind Hinweise des Studios und keine bestätigten Firmware-Fehlercodes.
const STUDIO_HELP = [
  ["E01", "WLAN nicht verbunden", "Der Rahmen erreicht dein Heim-WLAN nicht.", ["WLAN"], ["Zeigt der Rahmen 192.168.4.1? Dann mit dem WLAN „Ironoo-Frame-Setup“ verbinden. So geht es auch ohne Heim-WLAN.", "Netzwerknamen und Verbindung am eigenen Router prüfen.", "Verbindung erneut versuchen."]],
  ["E02", "Kein Bild gespeichert", "Im Rahmen ist noch kein Motiv verfügbar.", ["Bild"], ["Im Studio ein Motiv öffnen.", "Das Motiv auf den Rahmen senden."]],
  ["E03", "Übertragung fehlgeschlagen", "Das Senden wurde unterbrochen.", ["WLAN", "Übertragung"], ["Verbindungsstatus am Rahmen prüfen.", "Sendevorgang erneut starten."]],
  ["E04", "Rahmen nicht gekoppelt", "Für den Rahmen fehlt eine aktive Kopplung.", ["Kopplung"], ["Oben auf „Nicht verbunden“ tippen.", "Die blaue PIN vom Rahmen eingeben.", "Eine PIN gilt zwei Minuten. Danach zeigt der Rahmen beim nächsten Versuch eine neue."]],
  ["E05", "Browserzugriff eingeschränkt", "Der Browser kann eine lokale HTTP-Anfrage blockieren, wenn die App über HTTPS läuft.", ["Browser", "HTTPS", "HTTP", "Mixed Content"], ["Aktuelles Chrome oder Edge am Computer oder auf Android verwenden.", "Bei der Frage nach Geräten im lokalen Netzwerk auf „Zulassen“ tippen.", "Safari, iPhone und iPad blockieren den Zugriff auf den Rahmen."]],
  ["E06", "Bluetooth nicht verfügbar", "Web Bluetooth ist in diesem Browser oder auf diesem Gerät möglicherweise nicht verfügbar.", ["Bluetooth", "Browser"], ["Die Gerätefunktion für Bluetooth prüfen.", "Die Verfügbarkeit in der Browser-Dokumentation nachlesen."]],
  ["E07", "Helligkeit begrenzt", "Die geschätzte Stromaufnahme überschreitet das eingestellte Softwarelimit.", ["Strom", "Helligkeit", "Hardware"], ["Helligkeit reduzieren.", "Ein weniger helles Motiv wählen.", "Die tatsächliche Stromaufnahme fachgerecht prüfen lassen."]],
  ["E08", "Bilddatei ungültig", "Format oder Dateigröße passen nicht zum Import.", ["Bild", "Datei"], ["Eine unterstützte Bilddatei auswählen.", "Dateigröße prüfen und Import erneut starten."]],
  ["E09", "Zeitüberschreitung", "Die Übertragung hat zu lange gedauert.", ["WLAN", "Übertragung"], ["Den Gerätestatus prüfen.", "Den Vorgang erneut starten."]],
  ["E10", "Galeriespeicher voll", "Der Browser kann keine weiteren Motive speichern.", ["Speicher", "Galerie"], ["Wichtige Motive exportieren.", "Nicht mehr benötigte Einträge nach Prüfung entfernen."]],
  ["E11", "Frame-Limit erreicht", "Die Animation enthält bereits die maximal zulässige Framezahl.", ["Animation", "Frame"], ["Die Framezahl prüfen.", "Bei Bedarf eine gesicherte Kopie erstellen und Frames entfernen."]],
  ["E12", "Lokaler Speicher nicht verfügbar", "Der Browser kann lokale App-Daten nicht speichern.", ["Browser", "Speicher"], ["Die Speichereinstellungen des Browsers prüfen.", "Wichtige Motive vor Änderungen exportieren."]],
];

function installStudioHelp() {
  const search = document.getElementById("helpSearch");
  const filter = document.getElementById("helpFilter");
  const results = document.getElementById("helpResults");
  const status = document.getElementById("helpCount");
  const tags = [...new Set(STUDIO_HELP.flatMap(entry => entry[3]))].sort();
  tags.forEach(tag => filter.add(new Option(tag, tag)));
  const normalize = value => value.toLocaleLowerCase("de-DE");
  function render() {
    const query = normalize(search.value.trim());
    const entries = STUDIO_HELP.filter(([code, title, cause, categories, steps]) =>
      (!filter.value || categories.includes(filter.value)) &&
      normalize([code, title, cause, ...categories, ...steps].join(" ")).includes(query));
    results.replaceChildren();
    status.textContent = entries.length + " Einträge";
    entries.forEach(([code, title, cause, , steps]) => {
      const item = document.createElement("details");
      const heading = document.createElement("summary");
      heading.textContent = code + " · " + title;
      const description = document.createElement("p");
      description.textContent = "Ursache: " + cause;
      const label = document.createElement("strong");
      label.textContent = "Schritte zur Lösung";
      const list = document.createElement("ol");
      steps.forEach(step => { const li = document.createElement("li"); li.textContent = step; list.append(li); });
      item.append(heading, description, label, list); results.append(item);
    });
  }
  search.addEventListener("input", render);
  filter.addEventListener("change", render);
  render();
}
