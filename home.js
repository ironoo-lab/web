// Notizliste für weitere Geräte und Lichtstimmungen. Notierte Geräte haben keine aktive Geräteintegration.
(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const key = "ironoo-home-directory-v1";
  const types = ["Lampe", "Steckdose", "Sensor", "Lautsprecher", "Sonstiges"];
  let devices = [], frame = null, editing = null, activeRoom = "";
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(saved)) {
      // Der Rahmen stand früher als Eintrag in der Liste. Er bleibt gespeichert, wird aber nicht mehr angezeigt.
      frame = saved.find(d => d && d.id === "frame") || null;
      devices = saved.filter(d => d && typeof d.id === "string" && d.id !== "frame" &&
        typeof d.name === "string" && typeof d.room === "string" && types.includes(d.type))
        .slice(0, 100).map(d => ({ id: d.id, name: d.name.slice(0, 60), room: d.room.slice(0, 40),
          type: d.type, brand: typeof d.brand === "string" ? d.brand.slice(0, 60) : "", favorite: Boolean(d.favorite) }));
    }
  } catch { /* Bei gesperrtem Speicher bleibt die Sitzung nutzbar. */ }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(frame ? [frame, ...devices] : devices)); }
    catch { el("homeMessage").textContent = "Änderungen gelten nur, bis du die Seite schließt."; }
  }
  function button(text, className, action) {
    const b = document.createElement("button"); b.type = "button";
    b.className = className; b.textContent = text; b.onclick = action; return b;
  }
  function render() {
    const rooms = [...new Set(devices.map(d => d.room))].sort((a, b) => a.localeCompare(b, "de"));
    if (!rooms.includes(activeRoom)) activeRoom = "";
    el("homeRoomList").replaceChildren(...rooms.map(r => new Option(r, r)));
    // Filtern lohnt sich erst ab zwei Räumen.
    el("homeRoomTabs").replaceChildren(...(rooms.length < 2 ? [] : ["", ...rooms]).map(room => {
      const chip = button(room || "Alle Räume", "chip" + (room === activeRoom ? " active" : ""), () => {
        activeRoom = room; render();
        el("homeRoomTabs").querySelector(".active").focus({ preventScroll: true });
      });
      chip.setAttribute("aria-pressed", String(room === activeRoom));
      return chip;
    }));
    const visible = devices.filter(d => !activeRoom || d.room === activeRoom)
      .sort((a, b) => b.favorite - a.favorite);
    el("homeGrid").replaceChildren(...visible.map(d => {
      const card = document.createElement("article"); card.className = "device";
      const open = button("", "device-open", () => showDialog(d));
      const title = document.createElement("strong"); title.textContent = d.name;
      const description = document.createElement("small");
      description.textContent = `${d.brand || d.type}, ${d.room}`;
      open.append(title, description);
      const favorite = button(d.favorite ? "★" : "☆", "icon-btn", () => { d.favorite = !d.favorite; save(); render(); });
      favorite.setAttribute("aria-label", (d.favorite ? "Favorit entfernen: " : "Als Favorit markieren: ") + d.name);
      favorite.setAttribute("aria-pressed", String(d.favorite));
      card.append(open, favorite);
      return card;
    }));
  }
  function showDialog(device = null) {
    editing = device;
    el("homeDialogTitle").textContent = device ? "Gerät bearbeiten" : "Gerät notieren";
    el("homeDeviceName").value = device?.name || "";
    el("homeDeviceType").value = device?.type || "Lampe";
    el("homeDeviceBrand").value = device?.brand || "";
    el("homeDeviceRoom").value = device?.room || activeRoom || "Wohnzimmer";
    el("homeRemove").hidden = !device;
    el("homeDeviceDialog").showModal();
  }
  el("homeAdd").onclick = () => showDialog();
  el("homeCancel").onclick = () => el("homeDeviceDialog").close();
  el("homeRemove").onclick = () => {
    devices = devices.filter(d => d !== editing);
    save(); render(); el("homeDeviceDialog").close();
  };
  el("homeDeviceForm").onsubmit = e => {
    e.preventDefault();
    const name = el("homeDeviceName").value.trim(), room = el("homeDeviceRoom").value.trim();
    const brand = el("homeDeviceBrand").value.trim(), type = el("homeDeviceType").value;
    if (!name || !room) return;
    if (editing) Object.assign(editing, { name, room, brand, type });
    else if (devices.length < 100) devices.push({ id: "local-" + Date.now() + "-" + Math.random().toString(36).slice(2),
      name, room, brand, type, favorite: false });
    else el("homeMessage").textContent = "Die Liste ist mit 100 Geräten voll.";
    save(); render(); el("homeDeviceDialog").close();
  };
  // Lichtstimmungen stellen den vorhandenen Helligkeitsregler des Rahmens.
  [["Abend", 55], ["Entspannt", 95], ["Hell", 210]].forEach(([name, value]) => {
    el("homeScenes").append(button(name, "chip", () => {
      const slider = el("hubBrightness"); slider.value = value;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }));
  });
  render();
})();
