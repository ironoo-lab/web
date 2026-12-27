// Zusätzliche Werkzeuge arbeiten mit dem vorhandenen Frame- und Undo-Zustand.
function installStudioTools({ state, editor, colors, strip, meta, setColor, setTool, stop, changed }) {
  const el = (id) => document.getElementById(id);
  const viewport = el("canvasViewport");
  const overlay = document.createElement("canvas");
  overlay.width = overlay.height = 64;
  overlay.className = "studio-overlay";
  el("canvasContent").append(overlay);
  const ctx = overlay.getContext("2d");
  let mode = "", gesture = null, selection = null, clipboard = null, frameClipboard = null;
  const frame = () => state.frames[state.frameIndex];
  const render = () => { colors.renderFrame(); strip(); meta(); };
  const box = (a, b) => ({
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1,
  });
  const point = (e) => editor.coordinates(e);
  const index = (x, y) => y * 64 + x;
  const inside = (x, y) => x >= 0 && y >= 0 && x < 64 && y < 64;

  // Ganzzahlige Bresenham-Linie, einschließlich beider Endpunkte.
  function line(a, b, put) {
    let { x, y } = a;
    const dx = Math.abs(b.x - x), dy = -Math.abs(b.y - y);
    const sx = x < b.x ? 1 : -1, sy = y < b.y ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      put(x, y);
      if (x === b.x && y === b.y) break;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x += sx; }
      if (twice <= dx) { error += dx; y += sy; }
    }
  }
  function shape(a, b, tool, put) {
    if (tool === "line") return line(a, b, put);
    const r = box(a, b), filled = tool.endsWith("Fill");
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      if (tool.startsWith("rect")) {
        if (filled || x === 0 || y === 0 || x === r.w - 1 || y === r.h - 1) put(r.x + x, r.y + y);
      } else {
        if (r.w <= 2 || r.h <= 2) { put(r.x + x, r.y + y); continue; }
        const rx = r.w / 2, ry = r.h / 2;
        const d = ((x + .5 - rx) / rx) ** 2 + ((y + .5 - ry) / ry) ** 2;
        const inner = ((x + .5 - rx) / Math.max(.01, rx - 1)) ** 2 +
          ((y + .5 - ry) / Math.max(.01, ry - 1)) ** 2;
        if (d <= 1 && (filled || inner > 1)) put(r.x + x, r.y + y);
      }
    }
  }
  function clearOverlay() { ctx.clearRect(0, 0, 64, 64); }
  function outline(r) {
    ctx.strokeStyle = "#fff"; ctx.lineWidth = .35;
    ctx.setLineDash([1, 1]); ctx.strokeRect(r.x + .15, r.y + .15, r.w - .3, r.h - .3);
    ctx.setLineDash([]);
  }
  function preview() {
    clearOverlay();
    if (gesture && !["select", "move", "gradient"].includes(mode)) {
      ctx.fillStyle = state.activeColor;
      shape(gesture.a, gesture.b, mode, (x, y) => ctx.fillRect(x, y, 1, 1));
    }
    if (gesture && mode === "select") outline(box(gesture.a, gesture.b));
    else if (selection) outline(selection);
  }
  function setMode(next) {
    const keepSelection = ["select", "move"].includes(mode) && ["select", "move"].includes(next);
    mode = next; gesture = null;
    if (!keepSelection) selection = null;
    clearOverlay();
    if (selection) outline(selection);
    document.querySelectorAll("[data-studio-tool]").forEach(b => {
      b.classList.toggle("active", b.dataset.studioTool === mode);
      b.setAttribute("aria-pressed", String(b.dataset.studioTool === mode));
    });
  }
  document.querySelectorAll("[data-studio-tool]").forEach(b => b.addEventListener("click", () => {
    stop(); setTool("draw"); setMode(b.dataset.studioTool);
    document.querySelectorAll(".drawing-tools .tool-button").forEach(t => {
      if (["toolDraw", "toolEraser", "toolFill", "toolPicker"].includes(t.id)) {
        t.classList.remove("active"); t.setAttribute("aria-pressed", "false");
      }
    });
  }));
  ["toolDraw", "toolEraser", "toolFill", "toolPicker"].forEach(id =>
    el(id).addEventListener("click", () => setMode("")));
  el("btnCropMode").addEventListener("click", () => setMode(""));
  el("quickDraw").onclick = () => { el("toolDraw").click(); el("quickShape").value = ""; };
  el("quickErase").onclick = () => { el("toolEraser").click(); el("quickShape").value = ""; };
  el("quickUndo").onclick = () => el("btnUndo").click();
  el("quickColor").oninput = e => setColor(e.target.value, false);
  el("quickColor").onchange = e => setColor(e.target.value);
  el("quickShape").onchange = e => {
    const tool = [...document.querySelectorAll("[data-studio-tool]")].find(b => b.dataset.studioTool === e.target.value);
    if (tool) tool.click();
  };
  function copySelection() {
    if (!selection) return;
    clipboard = { w: selection.w, h: selection.h, pixels: [] };
    for (let y = 0; y < selection.h; y++) for (let x = 0; x < selection.w; x++)
      clipboard.pixels.push(frame()[index(selection.x + x, selection.y + y)]);
  }
  function pasteAt(x, y, data = clipboard) {
    if (!data) return;
    for (let row = 0; row < data.h; row++) for (let col = 0; col < data.w; col++)
      if (inside(x + col, y + row)) frame()[index(x + col, y + row)] = data.pixels[row * data.w + col];
  }
  el("studioCopy").onclick = copySelection;
  el("studioPaste").onclick = () => {
    if (!clipboard) return;
    editor.remember(); pasteAt(selection?.x ?? 0, selection?.y ?? 0);
    render(); preview();
  };
  document.addEventListener("keydown", e => {
    if (!(e.ctrlKey || e.metaKey) || e.target.closest("input, textarea, select, [contenteditable]")) return;
    if (!["select", "move"].includes(mode)) return;
    if (e.key.toLowerCase() === "c" && selection) { e.preventDefault(); copySelection(); }
    if (e.key.toLowerCase() === "v" && clipboard) { e.preventDefault(); el("studioPaste").click(); }
  });
  // Capture nur für Zusatzwerkzeuge. Der normale Pinsel behält seine Touch-Gesten.
  viewport.addEventListener("pointerdown", e => {
    if (!mode || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (gesture) return;
    if (mode === "move" && !selection) return;
    viewport.setPointerCapture(e.pointerId);
    gesture = { id: e.pointerId, a: point(e), b: point(e) };
    preview();
  }, true);
  viewport.addEventListener("pointermove", e => {
    if (!mode) return;
    e.stopImmediatePropagation();
    if (gesture?.id === e.pointerId) { gesture.b = point(e); preview(); }
  }, true);
  function end(e, cancel) {
    if (!mode) return;
    e.stopImmediatePropagation();
    if (!gesture || gesture.id !== e.pointerId) return;
    const { a } = gesture, b = point(e);
    gesture = null;
    if (cancel) { preview(); return; }
    if (mode === "select") selection = box(a, b);
    else if (mode === "move" && selection) {
      copySelection(); editor.remember();
      const old = { ...selection }, data = clipboard;
      const x = Math.max(0, Math.min(64 - old.w, old.x + b.x - a.x));
      const y = Math.max(0, Math.min(64 - old.h, old.y + b.y - a.y));
      for (let row = 0; row < old.h; row++) for (let col = 0; col < old.w; col++)
        frame()[index(old.x + col, old.y + row)] = "#000000";
      pasteAt(x, y, data); selection = { ...old, x, y }; render();
    } else if (mode === "gradient") {
      editor.remember();
      const start = colors.rgb(state.activeColor), finish = colors.rgb(el("gradientEnd").value);
      const dx = b.x - a.x, dy = b.y - a.y, denom = dx * dx + dy * dy || 1;
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
        let t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / denom));
        if (el("gradientDither").checked) {
          const matrix = [[0, 2], [3, 1]];
          t = Math.max(0, Math.min(1, t + (matrix[y % 2][x % 2] - 1.5) / 32));
          t = Math.round(t * 15) / 15;
        }
        frame()[index(x, y)] = colors.hex(...start.map((v, i) => v + (finish[i] - v) * t));
      }
      render();
    } else if (mode !== "move") {
      editor.remember();
      shape(a, b, mode, (x, y) => { if (inside(x, y)) frame()[index(x, y)] = state.activeColor; });
      render();
    }
    preview();
  }
  viewport.addEventListener("pointerup", e => end(e, false), true);
  viewport.addEventListener("pointercancel", e => end(e, true), true);
  viewport.addEventListener("lostpointercapture", e => end(e, true), true);
  // Auswahl gehört zum aktuellen Frame und wird beim Framewechsel verworfen.
  document.addEventListener("click", e => {
    if (e.target.closest(".frame-thumb") || e.target.closest("#btnAddFrame, #btnDuplicateFrame, #btnDeleteFrame, #btnPlay"))
      { selection = null; gesture = null; clearOverlay(); }
  }, true);

  const palettes = {
    Neon: ["#00f5ff", "#ff00a8", "#8b00ff", "#24ff00", "#ff4d00", "#fff200"],
    "Retro-Arcade": ["#191028", "#46af45", "#a1d685", "#f7e476", "#d95763", "#6dc2ca"],
    Warmweiß: ["#fff1d6", "#ffd39a", "#ffab40", "#ff7800", "#b94c00"],
    Monochrom: ["#000000", "#333333", "#666666", "#999999", "#cccccc", "#ffffff"],
  };
  let favorites = [];
  try {
    const saved = JSON.parse(localStorage.getItem("ironoo-favorite-colors") || "[]");
    if (Array.isArray(saved)) favorites = saved.filter(c => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 24);
  } catch { /* Speicher kann im privaten Modus gesperrt sein. */ }
  function swatches(list) {
    const target = el("studioSwatches"); target.replaceChildren();
    list.forEach(c => {
      const b = document.createElement("button"); b.type = "button";
      b.className = "color-dot"; b.style.setProperty("--dot-color", c);
      b.title = c; b.setAttribute("aria-label", "Farbe " + c);
      b.onclick = () => setColor(c); target.append(b);
    });
  }
  function updateFavorites() {
    try { localStorage.setItem("ironoo-favorite-colors", JSON.stringify(favorites)); }
    catch { el("paletteStatus").textContent = "Browserspeicher nicht verfügbar."; }
  }
  el("studioPalette").onchange = e => swatches(e.target.value === "Favoriten" ? favorites : palettes[e.target.value]);
  el("favoriteAdd").onclick = () => {
    if (!favorites.includes(state.activeColor) && favorites.length < 24) favorites.push(state.activeColor);
    updateFavorites(); el("studioPalette").value = "Favoriten"; swatches(favorites);
  };
  el("favoriteRemove").onclick = () => {
    favorites = favorites.filter(c => c !== state.activeColor);
    updateFavorites(); el("studioPalette").value = "Favoriten"; swatches(favorites);
  };
  swatches(palettes.Neon);

  function moveFrame(from, to) {
    if (from < 0 || to < 0 || from >= state.frames.length || to >= state.frames.length || from === to) return;
    const active = frame();
    state.frames.splice(to, 0, state.frames.splice(from, 1)[0]);
    state.frameIndex = state.frames.indexOf(active);
    editor.clearHistory(); changed(); render();
  }
  el("frameCopy").onclick = () => { frameClipboard = frame().slice(); };
  el("framePaste").onclick = () => {
    if (!frameClipboard || state.frames.length >= 120) return;
    state.frames.splice(state.frameIndex + 1, 0, frameClipboard.slice()); state.frameIndex++;
    editor.clearHistory(); changed(); render();
  };
  el("frameLeft").onclick = () => moveFrame(state.frameIndex, state.frameIndex - 1);
  el("frameRight").onclick = () => moveFrame(state.frameIndex, state.frameIndex + 1);
  let dragIndex = null;
  const timeline = el("frameStrip");
  timeline.addEventListener("dragstart", e => {
    const thumb = e.target.closest(".frame-thumb");
    if (!thumb) return;
    dragIndex = [...timeline.children].indexOf(thumb);
    e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(dragIndex));
  });
  timeline.addEventListener("dragover", e => { if (dragIndex !== null) e.preventDefault(); });
  timeline.addEventListener("drop", e => {
    e.preventDefault();
    const thumb = e.target.closest(".frame-thumb");
    if (thumb && dragIndex !== null) moveFrame(dragIndex, [...timeline.children].indexOf(thumb));
    dragIndex = null;
  });
  timeline.addEventListener("dragend", () => { dragIndex = null; });
}
