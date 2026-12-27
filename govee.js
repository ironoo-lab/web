(() => {
  "use strict";
  const el = id => document.getElementById("govee" + id);
  const status = text => { el("Status").textContent = text; };
  let devices = [], device = null, scenes = [], lastColor = "", busy = false;
  const schedulesKey = "ironoo-govee-schedules-v1";
  let schedules = [];
  try {
    const saved = JSON.parse(localStorage.getItem(schedulesKey) || "[]");
    if (Array.isArray(saved)) schedules = saved.filter(s => s && typeof s.sku === "string" &&
      typeof s.device === "string" && /^\d{2}:\d{2}$/.test(s.time) && ["on", "off"].includes(s.action)).slice(0, 50);
  } catch {}
  function save() {
    try { localStorage.setItem(schedulesKey, JSON.stringify(schedules)); }
    catch { status("Zeitpläne können in diesem Browser nicht gespeichert werden."); }
  }
  async function api(route, body) {
    const response = await fetch("/api/govee/" + route, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    } : {});
    let data;
    try { data = await response.json(); } catch { throw new Error("Lokalen Ironoo-Govee-Dienst starten (siehe README)."); }
    if (!response.ok) throw new Error(data.error || "Govee-Anfrage fehlgeschlagen.");
    return data;
  }
  function cap(instance) { return device?.capabilities?.find(c => c.instance === instance); }
  async function send(capability, value, target = device) {
    if (!target || !capability) throw new Error("Funktion wird vom Gerät nicht unterstützt.");
    await api("control", { sku: target.sku, device: target.device,
      capability: { type: capability.type, instance: capability.instance, value } });
  }
  async function action(fn) {
    try { await fn(); status("Govee-Befehl übermittelt."); }
    catch (error) { status(error.message); }
  }
  function rgb(hex) { return parseInt(hex.slice(1), 16); }
  function updateControls() {
    const power = !!cap("powerSwitch"), brightness = !!cap("brightness"), color = !!cap("colorRgb");
    ["On", "Off", "Schedule"].forEach(id => { el(id).disabled = !power; });
    el("Brightness").disabled = !brightness;
    ["Color", "ApplyColor", "Pixel", "Sync"].forEach(id => { el(id).disabled = !color; });
    el("Scene").disabled = !scenes.length;
    el("ApplyScene").disabled = !scenes.length;
    if (!color) el("Sync").checked = false;
  }
  function addScenes(capabilities) {
    for (const c of capabilities || []) {
      if (!["lightScene", "diyScene", "snapshot", "presetScene"].includes(c.instance)) continue;
      for (const option of c.parameters?.options || []) {
        if (option.value !== undefined) scenes.push({ capability: c, ...option });
      }
    }
  }
  async function selectDevice() {
    device = devices[Number(el("Device").value)] || null;
    scenes = []; lastColor = ""; el("Sync").checked = false;
    el("Scene").replaceChildren(new Option("Szene wählen", ""));
    if (device) {
      addScenes(device.capabilities);
      updateControls();
      try {
        const selected = device;
        const result = await api("scenes", { sku: selected.sku, device: selected.device });
        if (selected !== device) return;
        addScenes(result.capabilities);
      } catch { /* Statische Szenen bleiben verfügbar. */ }
      scenes.forEach((s, i) => el("Scene").add(new Option(s.name || "Szene " + (i + 1), String(i))));
    }
    updateControls();
  }
  async function connect() {
    status("Govee-Geräte werden geladen …");
    try {
      const result = await api("devices");
      devices = result.devices || [];
      el("Device").replaceChildren(...devices.map((d, i) => new Option(d.deviceName + " · " + d.sku, String(i))));
      if (!devices.length) el("Device").add(new Option("Keine Govee-Leuchten gefunden", ""));
      await selectDevice();
      status(devices.length ? devices.length + " Govee-Leuchte(n) geladen." : "Keine kompatiblen Govee-Leuchten gefunden.");
      return true;
    } catch (error) { status(error.message); return false; }
  }
  el("Connect").onclick = connect;
  el("Device").onchange = selectDevice;
  el("On").onclick = () => action(() => send(cap("powerSwitch"), 1));
  el("Off").onclick = () => action(() => send(cap("powerSwitch"), 0));
  el("Brightness").oninput = () => { el("Percent").textContent = el("Brightness").value + " %"; };
  el("Brightness").onchange = () => action(() => send(cap("brightness"), Number(el("Brightness").value)));
  el("ApplyColor").onclick = () => action(() => send(cap("colorRgb"), rgb(el("Color").value)));
  el("ApplyScene").onclick = () => action(async () => {
    const scene = el("Scene").value === "" ? null : scenes[Number(el("Scene").value)];
    if (!scene) throw new Error("Bitte eine Szene wählen.");
    await send(scene.capability, scene.value);
  });
  // Der Mittelwert des aktuellen Editorbilds wird als einheitliche Streifenfarbe verwendet.
  function editorColor() {
    const canvas = document.getElementById("pixelCanvas");
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    return "#" + sum.map(v => Math.round(v / (data.length / 4)).toString(16).padStart(2, "0")).join("");
  }
  el("Pixel").onclick = () => action(async () => {
    const color = editorColor();
    el("Color").value = color;
    await send(cap("colorRgb"), rgb(color));
    lastColor = color;
  });
  setInterval(async () => {
    if (!el("Sync").checked || !device || busy || document.hidden) return;
    const color = editorColor();
    if (color === lastColor) return;
    busy = true;
    try {
      await send(cap("colorRgb"), rgb(color));
      lastColor = color; el("Color").value = color;
      status("Editor-Farbe übernommen.");
    } catch (error) { el("Sync").checked = false; status(error.message); }
    finally { busy = false; }
  }, 2500);
  function renderSchedules() {
    el("Schedules").replaceChildren();
    schedules.forEach((s, index) => {
      const li = document.createElement("li");
      li.append(document.createTextNode(s.name + " · täglich " + s.time + " · " +
        (s.action === "on" ? "Ein " : "Aus ")));
      const remove = document.createElement("button");
      remove.type = "button"; remove.textContent = "Entfernen";
      remove.onclick = () => { schedules.splice(index, 1); save(); renderSchedules(); };
      li.append(remove); el("Schedules").append(li);
    });
  }
  el("Schedule").onclick = () => {
    if (!device || !el("Time").value || schedules.length >= 50) return;
    schedules.push({ sku: device.sku, device: device.device, name: device.deviceName,
      time: el("Time").value, action: el("Action").value, last: "" });
    save(); renderSchedules(); status("Täglicher Zeitplan gespeichert.");
  };
  let checking = false;
  setInterval(async () => {
    if (checking) return;
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join("-");
    const time = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    checking = true;
    try {
      for (const s of schedules.filter(s => s.time === time && s.last !== day)) {
        const target = devices.find(d => d.sku === s.sku && d.device === s.device);
        const power = target?.capabilities?.find(c => c.instance === "powerSwitch");
        if (!power) continue;
        try {
          await send(power, s.action === "on" ? 1 : 0, target);
          s.last = day; save(); status("Zeitplan ausgeführt: " + s.name);
        } catch (error) { status(error.message); }
      }
    } finally { checking = false; }
  }, 15000);
  renderSchedules();
  updateControls();
  connect();
})();
