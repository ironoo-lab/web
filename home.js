// Lokale Übersicht. Vorgemerkte Geräte haben keine aktive Geräteintegration.
(() => {
  "use strict";
  const el = id => document.getElementById(id);
  const key = "ironoo-home-directory-v1";
  const frame = { id: "frame", name: "Ironoo Pixel Frame", type: "Bilderrahmen", room: "Wohnzimmer", favorite: true };
  const types = ["Lampe", "Steckdose", "Sensor", "Lautsprecher", "Sonstiges"];
  let devices = [frame], editing = null;
  // Die Kopfzeile folgt der vorhandenen Seitennavigation.
  function updateHeading() {
    const main = el("appMain");
    const names = { devices: "Geräte", studio: "Studio", gallery: "Galerie", system: "System" };
    el("workspaceTitle").textContent = main.dataset.homeDetail === "frame" && main.dataset.activePage === "devices"
      ? "Pixel Frame" : names[main.dataset.activePage] || "Geräte";
  }
  new MutationObserver(updateHeading).observe(el("appMain"), {
    attributes: true, attributeFilter: ["data-active-page", "data-home-detail"],
  });
  updateHeading();
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(saved)) {
      const savedFrame = saved.find(d => d && d.id === "frame");
      if (savedFrame) {
        frame.favorite = Boolean(savedFrame.favorite);
        if (typeof savedFrame.room === "string" && savedFrame.room.trim()) frame.room = savedFrame.room.trim().slice(0, 40);
      }
      devices.push(...saved.filter(d => d && typeof d.id === "string" && d.id !== "frame" &&
        typeof d.name === "string" && typeof d.room === "string" && types.includes(d.type))
        .slice(0, 100).map(d => ({ id: d.id, name: d.name.slice(0, 60), room: d.room.slice(0, 40),
          type: d.type, brand: typeof d.brand === "string" ? d.brand.slice(0, 60) : "", favorite: Boolean(d.favorite) })));
    }
  } catch { /* Bei gesperrtem Speicher bleibt die Sitzung nutzbar. */ }
  function save() {
    try { localStorage.setItem(key, JSON.stringify(devices)); }
    catch { el("homeMessage").textContent = "Änderungen konnten nur für diese Sitzung übernommen werden."; }
  }
  function openFrame() {
    el("appMain").dataset.homeDetail = "frame";
    el("appMain").scrollTop = 0;
    el("homeBack").focus({ preventScroll: true });
  }
  function closeFrame() {
    delete el("appMain").dataset.homeDetail;
    el("appMain").scrollTop = 0;
    el("homeGrid").querySelector("[data-frame-open]")?.focus({ preventScroll: true });
  }
  document.addEventListener("ironoo:open-frame", openFrame);
  el("homeBack").onclick = closeFrame;
  document.querySelectorAll('[data-page-tab="devices"]').forEach(tab => tab.addEventListener("click", closeFrame));
  function button(text, className, action) {
    const b = document.createElement("button"); b.type = "button";
    b.className = className; b.textContent = text; b.onclick = action; return b;
  }
  function art(type) {
    const art = document.createElement("div"); art.className = "home-art";
    art.setAttribute("aria-hidden", "true");
    if (type === "Bilderrahmen") {
      const matrix = document.createElement("div"); matrix.className = "home-matrix hero-pixels";
      art.append(matrix);
    } else {
      const symbol = document.createElement("span");
      symbol.textContent = ({ Lampe: "☼", Steckdose: "⏻", Sensor: "◉", Lautsprecher: "♫", Sonstiges: "◇" })[type] || "◇";
      art.append(symbol);
    }
    return art;
  }
  function updateFrameStatus() {
    const status = el("hubStatus");
    const label = status.classList.contains("error") ? "Fehler" :
      status.classList.contains("online") ? "Verbunden" :
      status.classList.contains("searching") ? "Suche läuft" : "Offline";
    document.querySelectorAll("[data-frame-status]").forEach(tag => {
      tag.textContent = label;
      tag.classList.toggle("is-online", label === "Verbunden");
    });
  }
  new MutationObserver(updateFrameStatus).observe(el("hubStatus"), { attributes: true, attributeFilter: ["class"] });
  function render() {
    const room = el("homeRoom").value;
    const rooms = [...new Set(devices.map(d => d.room))].sort((a, b) => a.localeCompare(b, "de"));
    el("homeRooms").textContent = rooms.length;
    el("homeCount").textContent = devices.length;
    el("homeFavorites").textContent = devices.filter(d => d.favorite).length;
    el("homeRoom").replaceChildren(new Option("Alle Räume", ""), ...rooms.map(r => new Option(r, r)));
    if (rooms.includes(room)) el("homeRoom").value = room;
    const tabs = el("homeRoomTabs");
    tabs.replaceChildren();
    ["", ...rooms].forEach(value => {
      const tab = button(value || "Alle Räume", "home-room-tab", () => {
        el("homeRoom").value = value;
        render();
        [...tabs.children].find(child => child.dataset.room === value)?.focus({ preventScroll: true });
      });
      tab.dataset.room = value;
      tab.setAttribute("aria-pressed", String(el("homeRoom").value === value));
      tabs.append(tab);
    });
    el("homeRoomList").replaceChildren(...rooms.map(r => new Option(r, r)));
    el("homeFrameRoom").value = frame.room;
    const grid = el("homeGrid"); grid.replaceChildren();
    const visible = devices.filter(d => (!el("homeRoom").value || d.room === el("homeRoom").value) &&
      (!el("homeOnlyFavorites").checked || d.favorite));
    el("homeEmpty").hidden = visible.length > 0;
    visible.forEach(d => {
      const card = document.createElement("article"); card.className = "home-device";
      const open = button("", "home-device-open", () => d.id === "frame" ? openFrame() : showDialog(d));
      if (d.id === "frame") open.dataset.frameOpen = "";
      open.append(art(d.type));
      const tag = document.createElement("span");
      tag.className = "home-device-tag";
      if (d.id === "frame") tag.dataset.frameStatus = "";
      else tag.textContent = "Vorgemerkt";
      open.append(tag);
      const title = document.createElement("strong"); title.textContent = d.name;
      const description = document.createElement("small");
      description.textContent = [d.room, d.brand || d.type].join(" · ");
      const state = document.createElement("span"); state.className = "home-device-state";
      state.textContent = d.id === "frame" ? "Einstellungen öffnen →" : "Vorgemerkt · bearbeiten →";
      open.append(title, description, state);
      const favorite = button(d.favorite ? "★" : "☆", "home-favorite", () => {
        d.favorite = !d.favorite; save(); render();
      });
      favorite.setAttribute("aria-label", (d.favorite ? "Favorit entfernen: " : "Als Favorit markieren: ") + d.name);
      favorite.setAttribute("aria-pressed", String(d.favorite));
      card.append(open, favorite); grid.append(card);
    });
    updateFrameStatus();
  }
  function showDialog(device = null) {
    editing = device;
    el("homeDialogTitle").textContent = device ? "Eintrag bearbeiten" : "Gerät vormerken";
    el("homeDeviceName").value = device?.name || "";
    el("homeDeviceType").value = device?.type || "Lampe";
    el("homeDeviceBrand").value = device?.brand || "";
    el("homeDeviceRoom").value = device?.room || el("homeRoom").value || "Wohnzimmer";
    el("homeRemove").hidden = !device;
    el("homeDeviceDialog").showModal();
  }
  el("homeAdd").onclick = () => showDialog();
  el("homeCancel").onclick = () => el("homeDeviceDialog").close();
  el("homeFrameRoom").onchange = e => {
    frame.room = e.target.value.trim() || frame.room;
    save(); render();
  };
  el("homeRemove").onclick = () => {
    if (!editing) return;
    devices = devices.filter(d => d !== editing);
    editing = null; save(); render(); el("homeDeviceDialog").close();
  };
  el("homeDeviceForm").onsubmit = e => {
    e.preventDefault();
    const name = el("homeDeviceName").value.trim(), room = el("homeDeviceRoom").value.trim();
    const brand = el("homeDeviceBrand").value.trim();
    if (!name || !room) return;
    if (editing) Object.assign(editing, { name, room, brand, type: el("homeDeviceType").value });
    else if (devices.length < 101) devices.push({ id: "local-" + Date.now() + "-" + Math.random().toString(36).slice(2),
      name, room, brand, type: el("homeDeviceType").value, favorite: false });
    else { el("homeMessage").textContent = "Die lokale Liste ist voll."; return; }
    save(); render(); el("homeDeviceDialog").close();
  };
  el("homeRoom").onchange = render;
  el("homeOnlyFavorites").onchange = render;
  // Szenen verwenden den vorhandenen Helligkeitsregler des Bilderrahmens.
  const scenes = [
    { name: "Abend", value: 55, icon: "☾" },
    { name: "Entspannen", value: 95, icon: "◌" },
    { name: "Hell", value: 210, icon: "☼" },
  ];
  scenes.forEach(scene => {
    const b = button("", "home-scene", () => {
      const slider = el("hubBrightness"); slider.value = scene.value;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      el("homeMessage").textContent = "Szene „" + scene.name + "“ am Helligkeitsregler eingestellt.";
    });
    const icon = document.createElement("span"); icon.textContent = scene.icon; icon.setAttribute("aria-hidden", "true");
    const name = document.createElement("strong"); name.textContent = scene.name;
    const value = document.createElement("small"); value.textContent = Math.round(scene.value / 255 * 100) + " % Helligkeit";
    b.append(icon, name, value); el("homeScenes").append(b);
  });
  render();
})();
