(() => {
  "use strict";

  // Zentrale Konstanten für Matrix, Speicherformate und Galerie.
  const CONFIG = {
    width: 64,
    height: 64,
    galleryKey: "pixel-frame-gallery-v1",
    defaultColor: "#000000",
    frameLimit: 120,
    powerLimitMa: 7500,
    deviceKey: "ironoo-frame-device-url",
    api: { upload: "/api/upload", settings: "/api/settings", test: "/api/test" },
  };
  const BLE_CONFIG = {
    service: "8d6f0001-4b6a-4f4e-9e2d-1a9f6b000001",
    upload: "8d6f0002-4b6a-4f4e-9e2d-1a9f6b000001",
    control: "8d6f0003-4b6a-4f4e-9e2d-1a9f6b000001",
    status: "8d6f0004-4b6a-4f4e-9e2d-1a9f6b000001",
  };
  // 64×64 1-Bit-Matrix aus dem Original-Logo, proportional auf die Matrix eingepasst.
  const IRONOO_BOOT_BITMAP = [
    "00000FFFFFF00000", "00000FFFFFF80000", "00001FFFFFF80000", "00001FFFFFF80000",
    "00001FFFFFF80000", "00001FFFFFF80000", "00001FFFFFF80000", "00001FFFFFFC0000",
    "000FFFFFFFFFF000", "001FFFFFFFFFF800", "001FFFF8001FFC00", "001FFFF8000FFC00",
    "001FFFF8000FFC00", "001FFFF0000FFC00", "001FFFF8000FFC00", "001FFFF8000FFC00",
    "000FFFFFE00FFC00", "0001FFFFF00FFC00", "0000000FF80FFC00", "0000000FF80FFC00",
    "0000000FF80FFC00", "0000000FF80FFC00", "0003800FF80FFC00", "001FF00FD80FFC00",
    "001FF80F180FF800", "001FF80E18000000", "001FF80C38000000", "001FF80C78000000",
    "001FF80C78000000", "001FF80CF8000000", "001FF808F8000000", "001FF80FF8000000",
    "001FF807FE3FC000", "001FF8001FFFF800", "001FF8000FFFF800", "001FF8000FFFFC00",
    "001FF8000FFFFC00", "001FF8000FFFFC00", "001FF8000FFFFC00", "001FFC000FFFF800",
    "000FFFFFFFFFF800", "00003FFFFFFC0000", "00001FFFFFF80000", "00001FFFFFF80000",
    "00001FFFFFF80000", "00001FFFFFF80000", "00001FFFFFF80000", "00000FFFFFF80000",
    "00000FFFFFF80000", "0000007FFFE00000", "0000000000000000", "0000000000000000",
    "0000000000000000", "0000000000000000", "0000000000000000", "0000000000000000",
    "33FE3FC7063FC3FC", "33BF3FE7867FE7DC", "33837067C660660C", "338770666660660C",
    "33FE70667660660C", "339C70663E60660C", "338E3FE61E7FE7FC", "33871FC60E3FC3F8",
  ];
  const BASE_CURRENT_MA = 180;
  const PIXEL_COUNT = CONFIG.width * CONFIG.height;
  const canvas = document.getElementById("pixelCanvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const gridCanvas = document.getElementById("gridCanvas");
  const gridContext = gridCanvas.getContext("2d");
  const glowCanvas = document.getElementById("glowCanvas");
  const glowContext = glowCanvas.getContext("2d");
  const $ = (id) => document.getElementById(id);

  // Laufender Editorzustand: jeder Animationsframe enthält genau 4096 Hexfarben.
  const STATE = {
    frames: [Array(PIXEL_COUNT).fill(CONFIG.defaultColor)],
    frameIndex: 0,
    activeColor: "#00d8ff",
    recentColors: [],
    filter: "orig",
    tool: "draw",
    symmetry: false,
    glowIntensity: 82,
    grid: false,
    drawing: false,
    cropDragging: false,
    cropMode: false,
    pointerPosition: null,
    lastDrawPoint: null,
    undo: [],
    redo: [],
    playing: false,
    animationFrame: 0,
    lastFrameTime: 0,
    sourceImage: null,
    gallery: [],
    toastTimer: 0,
    imageUpdateFrame: 0,
    settingsTimer: 0,
    glowUpdateFrame: 0,
    bootAnimationFrame: 0,
    bootTimer: 0,
    bootToken: 0,
    bootComplete: false,
  };

  // Kleine, zugängliche Statusmeldung mit optionaler Geräte-Vibration.
  function showMessage(message, vibrate = false) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    window.clearTimeout(STATE.toastTimer);
    STATE.toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 2800);
    if (vibrate && navigator.vibrate) navigator.vibrate(18);
  }

  // Zeichnet nur die betroffenen Pixel; Vollbild-Rendering bleibt Bulk-Änderungen vorbehalten.
  const COLOR_ENGINE = {
    rgb(hex) {
      return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
    },
    hex(red, green, blue) {
      return `#${[red, green, blue].map((value) =>
        Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0"),
      ).join("")}`;
    },
    renderPixel(index, color) {
      const [red, green, blue] = this.rgb(color);
      const image = context.createImageData(1, 1);
      image.data.set([red, green, blue, 255]);
      context.putImageData(image, index % CONFIG.width, Math.floor(index / CONFIG.width));
      this.scheduleGlow();
    },
    renderFrame(colors = STATE.frames[STATE.frameIndex]) {
      const image = context.createImageData(CONFIG.width, CONFIG.height);
      colors.forEach((hex, index) => {
        const [red, green, blue] = this.rgb(hex);
        const offset = index * 4;
        image.data[offset] = red;
        image.data[offset + 1] = green;
        image.data[offset + 2] = blue;
        image.data[offset + 3] = 255;
      });
      context.putImageData(image, 0, 0);
      this.renderGlow(colors);
      POWER_CALC.update();
    },
    scheduleGlow() {
      if (STATE.glowUpdateFrame) return;
      STATE.glowUpdateFrame = requestAnimationFrame(() => {
        STATE.glowUpdateFrame = 0;
        this.renderGlow();
      });
    },
    renderGlow(colors = STATE.frames[STATE.frameIndex]) {
      const scale = 4;
      const inset = (glowCanvas.width - CONFIG.width * scale) / 2;
      glowContext.clearRect(0, 0, glowCanvas.width, glowCanvas.height);
      glowContext.shadowBlur = 12;
      glowContext.globalAlpha = STATE.glowIntensity / 100;
      colors.forEach((hex, index) => {
        const [red, green, blue] = this.rgb(hex);
        if (red + green + blue < 42) return;
        glowContext.fillStyle = hex;
        glowContext.shadowColor = hex;
        glowContext.fillRect(
          inset + (index % CONFIG.width) * scale + 1,
          inset + Math.floor(index / CONFIG.width) * scale + 1,
          2,
          2,
        );
      });
      glowContext.globalAlpha = 1;
    },
  };

  // Bildverarbeitung mit quadratischem Ausschnitt, Kontrast, Helligkeit und LED-Gamma.
  const IMAGE_PROC = {
    schedule() {
      if (!STATE.sourceImage || STATE.imageUpdateFrame) return;
      STATE.imageUpdateFrame = requestAnimationFrame(() => {
        STATE.imageUpdateFrame = 0;
        this.process();
      });
    },
    process() {
      const image = STATE.sourceImage;
      if (!image) return;
      const zoom = Number($("zoomSlider").value) / 100;
      const cropSize = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
      const sourceWidth = cropSize;
      const sourceHeight = cropSize;
      const maxX = image.naturalWidth - sourceWidth;
      const maxY = image.naturalHeight - sourceHeight;
      const sourceX = maxX / 2 + (Number($("cropX").value) / 100) * maxX / 2;
      const sourceY = maxY / 2 + (Number($("cropY").value) / 100) * maxY / 2;
      const tiny = document.createElement("canvas");
      tiny.width = CONFIG.width;
      tiny.height = CONFIG.height;
      const tinyContext = tiny.getContext("2d", { willReadFrequently: true });
      tinyContext.imageSmoothingEnabled = true;
      tinyContext.imageSmoothingQuality = "high";
      tinyContext.fillStyle = "#ffffff";
      tinyContext.fillRect(0, 0, CONFIG.width, CONFIG.height);
      tinyContext.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, CONFIG.width, CONFIG.height);

      const data = tinyContext.getImageData(0, 0, CONFIG.width, CONFIG.height).data;
      const brightness = Number($("brightnessSlider").value) / 140;
      const contrast = Number($("contrastSlider").value) / 100;
      const colors = [];
      for (let index = 0; index < data.length; index += 4) {
        let [red, green, blue] = [data[index], data[index + 1], data[index + 2]];
        if (STATE.filter === "bw") {
          const gray = red * 0.299 + green * 0.587 + blue * 0.114;
          red = gray; green = gray; blue = gray;
        } else if (STATE.filter === "boost") {
          const average = (red + green + blue) / 3;
          red = average + (red - average) * 1.45;
          green = average + (green - average) * 1.45;
          blue = average + (blue - average) * 1.45;
        }
        colors.push(COLOR_ENGINE.hex(...[red, green, blue].map((channel) => {
          const adjusted = ((channel - 128) * contrast + 128) * brightness;
          return 255 * Math.pow(Math.max(0, Math.min(255, adjusted)) / 255, 1 / 2.2);
        })));
      }
      STATE.frames[STATE.frameIndex] = colors;
      COLOR_ENGINE.renderFrame(colors);
      renderFrameStrip();
      updateMetaInfo();
    },
  };

  // Stellt Undo bereit und kapselt Zeichnen, Füllen sowie Symmetrie-Werkzeuge.
  const EDITOR_TOOLS = {
    syncHistory() {
      $("btnUndo").disabled = STATE.undo.length === 0;
      $("btnRedo").disabled = STATE.redo.length === 0;
    },
    clearHistory() {
      STATE.undo = [];
      STATE.redo = [];
      this.syncHistory();
    },
    remember() {
      STATE.undo.push(STATE.frames[STATE.frameIndex].slice());
      if (STATE.undo.length > 15) STATE.undo.shift();
      STATE.redo = [];
      this.syncHistory();
    },
    undo() {
      const previous = STATE.undo.pop();
      if (!previous) return;
      STATE.redo.push(STATE.frames[STATE.frameIndex].slice());
      if (STATE.redo.length > 15) STATE.redo.shift();
      STATE.frames[STATE.frameIndex] = previous;
      COLOR_ENGINE.renderFrame(previous);
      renderFrameStrip();
      this.syncHistory();
      updateMetaInfo();
    },
    redo() {
      const next = STATE.redo.pop();
      if (!next) return;
      STATE.undo.push(STATE.frames[STATE.frameIndex].slice());
      if (STATE.undo.length > 15) STATE.undo.shift();
      STATE.frames[STATE.frameIndex] = next;
      COLOR_ENGINE.renderFrame(next);
      renderFrameStrip();
      this.syncHistory();
      updateMetaInfo();
    },
    coordinates(event) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(CONFIG.width - 1, Math.floor((event.clientX - rect.left) / rect.width * CONFIG.width))),
        y: Math.max(0, Math.min(CONFIG.height - 1, Math.floor((event.clientY - rect.top) / rect.height * CONFIG.height))),
      };
    },
    paint(x, y, color = STATE.tool === "eraser" ? CONFIG.defaultColor : STATE.activeColor, updatePower = true) {
      const points = [[x, y]];
      if (STATE.symmetry) points.push([CONFIG.width - 1 - x, y]);
      points.forEach(([column, row]) => {
        const index = row * CONFIG.width + column;
        if (STATE.frames[STATE.frameIndex][index] === color) return;
        STATE.frames[STATE.frameIndex][index] = color;
        COLOR_ENGINE.renderPixel(index, color);
      });
      if (updatePower) POWER_CALC.schedule();
    },
    stroke(x, y) {
      const start = STATE.lastDrawPoint || { x, y };
      let column = start.x;
      let row = start.y;
      const dx = Math.abs(x - column);
      const sx = column < x ? 1 : -1;
      const dy = -Math.abs(y - row);
      const sy = row < y ? 1 : -1;
      let error = dx + dy;
      while (true) {
        this.paint(column, row);
        if (column === x && row === y) break;
        const doubledError = 2 * error;
        if (doubledError >= dy) { error += dy; column += sx; }
        if (doubledError <= dx) { error += dx; row += sy; }
      }
      STATE.lastDrawPoint = { x, y };
    },
    fill(x, y) {
      const colors = STATE.frames[STATE.frameIndex];
      const start = y * CONFIG.width + x;
      const target = colors[start];
      if (target === STATE.activeColor) return;
      this.remember();
      const stack = [[x, y]];
      const visited = new Uint8Array(PIXEL_COUNT);
      while (stack.length) {
        const [column, row] = stack.pop();
        if (column < 0 || column >= CONFIG.width || row < 0 || row >= CONFIG.height) continue;
        const index = row * CONFIG.width + column;
        if (visited[index] || colors[index] !== target) continue;
        visited[index] = 1;
        this.paint(column, row, STATE.activeColor, false);
        stack.push([column + 1, row], [column - 1, row], [column, row + 1], [column, row - 1]);
      }
      POWER_CALC.schedule();
      renderFrameStrip();
      updateMetaInfo();
    },
  };

  // Spitzenstrom-Schätzung mit derselben Kanalformel und Basislast wie der Simulator.
  const POWER_CALC = {
    frame: 0,
    schedule() {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.update();
      });
    },
    update() {
      const brightness = Number($("brightnessSlider").value);
      const worstFrame = Math.max(...STATE.frames.map((frame) => Math.floor(frame.reduce((sum, hex) => {
        const [red, green, blue] = COLOR_ENGINE.rgb(hex);
        const channelMa = (channel) => (channel * brightness * 20) / (255 * 255);
        return sum + channelMa(red) + channelMa(green) + channelMa(blue);
      }, BASE_CURRENT_MA))));
      const output = $("powerEstimate");
      const limited = worstFrame > CONFIG.powerLimitMa;
      output.textContent = limited
        ? "7.500 mA (Softwarelimit aktiv)"
        : `${worstFrame.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mA geschätzt / 7.500 mA`;
      output.classList.toggle("warning", worstFrame >= CONFIG.powerLimitMa * 0.8 && worstFrame <= CONFIG.powerLimitMa);
      output.classList.toggle("overload", limited);
      output.title = limited
        ? "Die geschätzte Aufnahme liegt über dem Softwarelimit von 7,5 A."
        : "Stromschätzung aus den RGB-Werten; kein Messwert und keine elektrische Schutzmaßnahme.";
    },
  };

  // PXF2: 4 Byte Magic, uint16 Framezahl, uint16 Delay und 12288 RGB-Bytes je Frame.
  const PXF_PROTOCOL = {
    encode() {
      const frameCount = Math.min(STATE.frames.length, CONFIG.frameLimit);
      const delay = Math.max(1, Math.min(65535, Number($("speedSlider").value)));
      const buffer = new ArrayBuffer(8 + frameCount * PIXEL_COUNT * 3);
      const bytes = new Uint8Array(buffer);
      bytes.set([0x50, 0x58, 0x46, 0x32], 0);
      const view = new DataView(buffer);
      view.setUint16(4, frameCount, true);
      view.setUint16(6, delay, true);
      let offset = 8;
      for (const frame of STATE.frames.slice(0, frameCount)) {
        for (const hex of frame) {
          const [red, green, blue] = COLOR_ENGINE.rgb(hex);
          bytes[offset++] = red; bytes[offset++] = green; bytes[offset++] = blue;
        }
      }
      return new Blob([buffer], { type: "application/octet-stream" });
    },
  };

  // Galerie bleibt lokal nutzbar und akzeptiert zusätzlich gespeicherte Animationen.
  const GALLERY_MGR = {
    isFrame(pixels) {
      return Array.isArray(pixels) && [PIXEL_COUNT, 1024, 256].includes(pixels.length) &&
        pixels.every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
    },
    isItem(item) {
      return item && typeof item.name === "string" &&
        (this.isFrame(item.pixels) || (Array.isArray(item.frames) && item.frames.length > 0 &&
          item.frames.every((frame) => this.isFrame(frame))));
    },
    normalizeFrame(frame) {
      if (frame.length === PIXEL_COUNT) return frame.slice();
      const expanded = Array(PIXEL_COUNT).fill(CONFIG.defaultColor);
      const sourceSize = Math.sqrt(frame.length);
      const offsetX = Math.floor((CONFIG.width - sourceSize) / 2);
      const offsetY = Math.floor((CONFIG.height - sourceSize) / 2);
      frame.forEach((color, index) => {
        const x = index % sourceSize;
        const y = Math.floor(index / sourceSize);
        expanded[(y + offsetY) * CONFIG.width + x + offsetX] = color;
      });
      return expanded;
    },
    normalizeItem(item) {
      return {
        ...item,
        pixels: item.pixels ? this.normalizeFrame(item.pixels) : undefined,
        frames: item.frames ? item.frames.map((frame) => this.normalizeFrame(frame)) : undefined,
      };
    },
    load() {
      try {
        const stored = localStorage.getItem(CONFIG.galleryKey);
        const parsed = stored ? JSON.parse(stored) : [];
        if (!Array.isArray(parsed)) throw new Error("Galeriedaten haben ein ungültiges Format.");
        STATE.gallery = parsed.filter((item) => this.isItem(item)).map((item) => this.normalizeItem(item));
      } catch (error) {
        console.error("Galerie konnte nicht geladen werden:", error);
        showMessage("Die gespeicherte Galerie konnte nicht gelesen werden.");
        STATE.gallery = [];
      }
      this.render();
    },
    save() {
      try {
        localStorage.setItem(CONFIG.galleryKey, JSON.stringify(STATE.gallery));
        this.render();
        return true;
      } catch (error) {
        console.error("Galerie konnte nicht gespeichert werden:", error);
        showMessage("Galerie-Speicher ist nicht verfügbar oder voll.");
        return false;
      }
    },
    render() {
      const grid = $("galleryGrid");
      grid.replaceChildren();
      $("galleryCount").textContent = String(STATE.gallery.length);
      if (!STATE.gallery.length) {
        const empty = document.createElement("p");
        empty.className = "empty-gallery";
        empty.textContent = "Deine gespeicherten Motive erscheinen hier.";
        grid.appendChild(empty);
        return;
      }
      STATE.gallery.forEach((item, index) => {
        const slot = document.createElement("div");
        slot.className = "gallery-item";
        const thumb = document.createElement("canvas");
        thumb.width = CONFIG.width; thumb.height = CONFIG.height;
        const thumbContext = thumb.getContext("2d");
        const image = thumbContext.createImageData(CONFIG.width, CONFIG.height);
        const colors = item.frames ? item.frames[0] : item.pixels;
        colors.forEach((hex, pixelIndex) => {
          const [red, green, blue] = COLOR_ENGINE.rgb(hex);
          image.data.set([red, green, blue, 255], pixelIndex * 4);
        });
        thumbContext.putImageData(image, 0, 0);
        thumb.addEventListener("click", () => {
          STATE.sourceImage = null;
          $("cropControl").classList.add("hidden");
          STATE.frames = (item.frames || [item.pixels]).map((frame) => frame.slice());
          STATE.frameIndex = 0; EDITOR_TOOLS.clearHistory();
          renderFrameStrip(); COLOR_ENGINE.renderFrame(); updateMetaInfo();
          showMessage(`„${item.name}“ geöffnet.`);
        });
        const name = document.createElement("span");
        name.textContent = item.name;
        const remove = document.createElement("button");
        remove.className = "gallery-delete"; remove.type = "button";
        remove.setAttribute("aria-label", `${item.name} aus der Galerie löschen`);
        remove.textContent = "×";
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          STATE.gallery.splice(index, 1);
          if (this.save()) showMessage("Motiv aus der Galerie entfernt.", true);
        });
        slot.append(thumb, name, remove);
        grid.appendChild(slot);
      });
    },
  };

  // Kommuniziert über lokales WLAN oder Web Bluetooth mit dem Bilderrahmen.
  const FRAME_API = {
    base: "",
    bleDevice: null,
    bleUpload: null,
    bleControl: null,
    bleStatus: null,
    normalizeAddress(address) {
      const input = address.trim();
      const url = new URL(/^https?:\/\//i.test(input) ? input : `http://${input}`);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("Bitte eine HTTP- oder HTTPS-Geräteadresse eingeben.");
      return url.origin;
    },
    deviceUrl() {
      return this.base || $("deviceAddress").value.trim().replace(/\/+$/, "");
    },
    endpoint(path) {
      return `${this.deviceUrl()}${path}`;
    },
    async probe(url, options = {}) {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 2500);
      try {
        return await fetch(url, { ...options, signal: controller.signal });
      } finally {
        window.clearTimeout(timer);
      }
    },
    async connect(base = $("deviceAddress").value) {
      const normalized = this.normalizeAddress(base);
      const response = await this.probe(`${normalized}/api/settings`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Gerät antwortet mit HTTP ${response.status}.`);
      if (!(response.headers.get("content-type") || "").includes("application/json")) {
        throw new Error("Unter dieser Adresse wurde kein Ironoo-Frame gefunden.");
      }
      const status = await response.json();
      this.base = normalized;
      localStorage.setItem(CONFIG.deviceKey, normalized);
      $("deviceAddress").value = normalized;
      $("deviceState").textContent = status.errorCode
        ? `${status.errorCode} · ${status.errorCode === "E01" ? "WLAN einrichten" : status.errorCode === "E02" ? "Noch kein Bild gespeichert" : "Übertragung prüfen"}`
        : "WLAN verbunden";
      this.setConnectionState(true);
      return status;
    },
    setConnectionState(online) {
      const badge = $("connectionBadge");
      badge.textContent = online ? "Verbunden" : "Nicht verbunden";
      badge.classList.toggle("online", online);
      badge.classList.toggle("offline", !online);
    },
    async checkConnection() {
      const saved = localStorage.getItem(CONFIG.deviceKey);
      const candidates = [...new Set([
        $("deviceAddress").value.trim(),
        saved,
        "http://ironoo-frame.local",
        "http://192.168.4.1",
      ].filter(Boolean))];
      for (const candidate of candidates) {
        try {
          await this.connect(candidate);
          $("deviceState").textContent = candidate.includes("192.168.4.1")
            ? "Setup-Hotspot erreichbar"
            : "WLAN verbunden";
          return true;
        } catch {
          // A failed candidate is expected while looking for an offline device.
        }
      }
      this.setConnectionState(false);
      $("deviceState").textContent = "Nicht gefunden · WLAN oder Bluetooth verbinden";
      return false;
    },
    async post(path, body, contentType) {
      let response;
      try {
        response = await fetch(this.endpoint(path), {
          method: "POST",
          headers: contentType ? { "Content-Type": contentType } : undefined,
          body,
        });
      } catch (error) {
        throw new Error(`Keine Verbindung zum Bilderrahmen: ${error.message}`);
      }
      if (!response.ok) {
        const detail = (await response.text()).trim();
        const error = new Error(
          detail
            ? `HTTP ${response.status}: ${detail}`
            : `Bilderrahmen antwortet mit HTTP ${response.status}.`,
        );
        error.status = response.status;
        throw error;
      }
      return response;
    },
    async upload() {
      if (this.bleUpload && this.bleControl) {
        const bytes = new Uint8Array(await PXF_PROTOCOL.encode().arrayBuffer());
        const sendChunks = async (chunkSize) => {
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            await this.bleUpload.writeValue(bytes.slice(offset, offset + chunkSize));
          }
        };
        try {
          await sendChunks(180);
        } catch (error) {
          try {
            await this.bleControl.writeValue(new TextEncoder().encode("ABORT"));
            await sendChunks(20);
          } catch {
            throw error;
          }
        }
        await this.bleControl.writeValue(new TextEncoder().encode("COMMIT"));
        const status = new TextDecoder().decode(await this.bleStatus.readValue());
        if (status !== "SAVED") throw new Error(`Bluetooth-Übertragung fehlgeschlagen (${status || "keine Bestätigung"}).`);
        showMessage("Motiv per Bluetooth an den Bilderrahmen gesendet.", true);
        return;
      }
      const settings = {
        brightness: Number($("brightnessSlider").value),
        delay: Number($("speedSlider").value),
        frameCount: STATE.frames.length,
      };
      await this.post(CONFIG.api.settings, JSON.stringify(settings), "application/json");
      this.setConnectionState(true);
      await this.post(CONFIG.api.upload, PXF_PROTOCOL.encode(), "application/octet-stream");
      this.setConnectionState(true);
      showMessage("Auf Bilderrahmen gespeichert!", true);
    },
    async test() {
      await this.post(CONFIG.api.test, JSON.stringify({ duration: 750 }), "application/json");
      showMessage("LED-Test an den Bilderrahmen gesendet.", true);
    },
    async scanWifi() {
      const candidates = [...new Set([
        $("deviceAddress").value.trim(),
        localStorage.getItem(CONFIG.deviceKey),
        "http://192.168.4.1",
      ].filter(Boolean))];
      let lastError;
      for (const candidate of candidates) {
        const base = this.normalizeAddress(candidate);
        for (const endpoint of ["/wifi-scan", "/api/wifi-scan"]) {
          try {
            const response = await this.probe(`${base}${endpoint}`, { cache: "no-store" });
            if (!response.ok) throw new Error(`WLAN-Suche antwortet mit HTTP ${response.status}.`);
            const data = await response.json();
            if (data.error) throw new Error(data.error);
            const list = $("wifiNetworks");
            list.replaceChildren(new Option("WLAN auswählen …", ""));
            for (const network of data.networks || []) {
              list.add(new Option(`${network.ssid} (${network.rssi} dBm)${network.open ? " · offen" : ""}`, network.ssid));
            }
            list.hidden = false;
            if (!(data.networks || []).length) showMessage("Keine WLAN-Netze gefunden. Prüfe, ob du mit Ironoo-Frame-Setup verbunden bist.");
            return;
          } catch (error) {
            lastError = error;
          }
        }
      }
      throw lastError || new Error("Kein erreichbares Setup-Portal gefunden.");
    },
    async connectBluetooth() {
      if (!navigator.bluetooth) throw new Error("Web Bluetooth ist in diesem Browser nicht verfügbar. Nutze WLAN oder Chrome auf Android/Desktop.");
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: "Ironoo" }],
        optionalServices: [BLE_CONFIG.service],
      });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE_CONFIG.service);
      this.bleUpload = await service.getCharacteristic(BLE_CONFIG.upload);
      this.bleControl = await service.getCharacteristic(BLE_CONFIG.control);
      this.bleStatus = await service.getCharacteristic(BLE_CONFIG.status);
      this.bleDevice = device;
      device.addEventListener("gattserverdisconnected", () => {
        this.bleUpload = null;
        this.bleControl = null;
        this.bleStatus = null;
        $("deviceState").textContent = "Bluetooth getrennt";
        this.setConnectionState(false);
      }, { once: true });
      $("deviceState").textContent = `Bluetooth verbunden${device.name ? ` · ${device.name}` : ""}`;
      this.setConnectionState(true);
    },
  };

  // Aktualisiert Status, Miniaturleiste und CSS-Overlays gezielt statt die ganze Oberfläche neu zu bauen.
  const UI_RENDER = {
    meta() {
      $("metaInfo").textContent = `64 × 64 Pixel · ${STATE.frames.length} Frame${STATE.frames.length === 1 ? "" : "s"} · ${(PIXEL_COUNT * 3).toLocaleString("de-DE")} Bytes/Frame`;
      $("frameCount").textContent = String(STATE.frames.length);
    },
    strip() {
      const strip = $("frameStrip");
      strip.replaceChildren();
      STATE.frames.forEach((frame, index) => {
        const button = document.createElement("button");
        button.type = "button"; button.className = `frame-thumb${index === STATE.frameIndex ? " active" : ""}`;
        button.setAttribute("aria-label", `Frame ${index + 1} auswählen`);
        const thumb = document.createElement("canvas");
        thumb.width = CONFIG.width; thumb.height = CONFIG.height;
        const thumbContext = thumb.getContext("2d");
        const image = thumbContext.createImageData(CONFIG.width, CONFIG.height);
        frame.forEach((hex, pixelIndex) => {
          const [red, green, blue] = COLOR_ENGINE.rgb(hex);
          image.data.set([red, green, blue, 255], pixelIndex * 4);
        });
        thumbContext.putImageData(image, 0, 0);
        const number = document.createElement("span");
        number.textContent = String(index + 1);
        button.append(thumb, number);
        button.addEventListener("click", () => {
          STATE.frameIndex = index; EDITOR_TOOLS.clearHistory();
          COLOR_ENGINE.renderFrame(); this.strip();
          this.meta();
        });
        strip.appendChild(button);
      });
    },
    grid() {
      gridContext.clearRect(0, 0, CONFIG.width, CONFIG.height);
      if (!STATE.grid) return;
      gridContext.strokeStyle = "rgba(255,255,255,.48)";
      gridContext.lineWidth = 0.045;
      gridContext.beginPath();
      for (let i = 1; i < CONFIG.width; i += 1) {
        gridContext.moveTo(i, 0); gridContext.lineTo(i, CONFIG.height);
        gridContext.moveTo(0, i); gridContext.lineTo(CONFIG.width, i);
      }
      gridContext.stroke();
    },
  };

  function updateMetaInfo() { UI_RENDER.meta(); }
  function renderFrameStrip() { UI_RENDER.strip(); }

  // Fünf eingebaute Pixel-Art-Vorlagen mit vollflächigen, animierten Motiven.
  function makeTemplate(name, phase = 0) {
    const frame = Array(PIXEL_COUNT).fill("#080b12");
    const put = (x, y, color) => {
      if (x < 0 || x >= 32 || y < 0 || y >= 32) return;
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          frame[(y * 2 + dy) * CONFIG.width + x * 2 + dx] = color;
        }
      }
    };
    const rect = (x, y, width, height, color) => {
      for (let row = y; row < y + height; row += 1) for (let col = x; col < x + width; col += 1) put(col, row, color);
    };
    if (name === "heart") {
      const pulse = [0.92, 1, 1.08, 0.96][phase];
      for (let y = 2; y < 30; y += 1) {
        for (let x = 2; x < 30; x += 1) {
          const hx = (x - 15.5) / (10.8 * pulse);
          const hy = (15 - y) / (10.8 * pulse);
          if ((hx * hx + hy * hy - 1) ** 3 - hx * hx * hy ** 3 <= 0) {
            put(x, y, y < 14 ? "#ff7189" : (phase === 2 ? "#ff5473" : "#ff304f"));
          }
        }
      }
    } else if (name === "pacman") {
      const mouth = [0.72, 0.36, 0.08, 0.36][phase];
      for (let y = 3; y < 29; y += 1) {
        for (let x = 3; x < 29; x += 1) {
          const dx = x - 15.5;
          const dy = y - 16;
          if (dx * dx + dy * dy <= 13 * 13 &&
              !(dx > 0 && Math.abs(Math.atan2(dy, dx)) < mouth)) put(x, y, "#ffbf3f");
        }
      }
      put(17, 10, "#18202a");
      for (let dot = 0; dot < 4; dot += 1) {
        const x = 27 - ((phase * 2 + dot * 5) % 12);
        put(x, 15, "#ffffff"); put(x, 16, "#ffffff");
      }
    } else if (name === "rainbow") {
      const bands = ["#ff304f", "#ff8c42", "#ffdf4f", "#32d6a0", "#438cff", "#b58aff"];
      for (let x = 1; x < 31; x += 1) {
        const distance = Math.abs(x - 15.5) / 14.5;
        const wave = Math.round(Math.sin(x * 0.55 + phase * Math.PI / 2) * 1.5);
        const arch = 2 + Math.round(20 * distance * distance) + wave;
        bands.forEach((color, band) => put(x, arch + band, color));
        if (phase === 1 || phase === 3) {
          const sparkleX = (phase * 7 + 4) % 28 + 2;
          put(sparkleX, 26, "#ffffff");
        }
      }
    } else if (name === "smiley") {
      for (let y = 2; y < 30; y += 1) {
        for (let x = 2; x < 30; x += 1) {
          if ((x - 15.5) ** 2 + (y - 15.5) ** 2 <= 13.5 ** 2) put(x, y, "#ffbf3f");
        }
      }
      if (phase === 2) {
        rect(9, 11, 4, 1, "#18202a"); rect(20, 11, 4, 1, "#18202a");
      } else {
        rect(10, 9, 2, 4, "#18202a"); rect(21, 9, 2, 4, "#18202a");
      }
      for (let x = 10; x <= 22; x += 1) {
        const smile = Math.round((phase === 3 ? 19 : 20) + 0.045 * (x - 16) ** 2);
        if (phase === 1 || phase === 3) {
          if (smile < 24) put(x, smile, "#18202a");
        } else {
          put(x, smile, "#18202a");
          if (smile < 24) put(x, smile + 1, "#18202a");
        }
      }
    } else if (name === "fire") {
      rect(5, 28, 22, 2, "#9a5429"); rect(7, 27, 18, 1, "#c77b36");
      for (let x = 3; x < 29; x += 1) {
        const wave = Math.sin(x * 0.72 + phase * Math.PI / 2);
        const peak = 6 + Math.round((wave + 1) * 4);
        for (let y = peak; y < 28; y += 1) {
          const depth = (y - peak) / (28 - peak);
          const innerEdge = Math.abs(x - 16) < 3 + Math.sin(y * 0.65 + phase) * 2;
          put(x, y, depth < 0.22 && innerEdge ? "#fff08a" :
            (depth < 0.52 ? "#ffbf3f" : "#ff5b32"));
        }
      }
    }
    return frame;
  }

  function loadTemplate(name, vibrate = true) {
    const templates = {
      heart: Array.from({ length: 4 }, (_, phase) => makeTemplate("heart", phase)),
      pacman: Array.from({ length: 4 }, (_, phase) => makeTemplate("pacman", phase)),
      rainbow: Array.from({ length: 4 }, (_, phase) => makeTemplate("rainbow", phase)),
      smiley: Array.from({ length: 4 }, (_, phase) => makeTemplate("smiley", phase)),
      fire: Array.from({ length: 4 }, (_, phase) => makeTemplate("fire", phase)),
    };
    if (!templates[name]) return;
    stopAnimation();
    STATE.sourceImage = null;
    $("cropControl").classList.add("hidden");
    STATE.frames = templates[name]; STATE.frameIndex = 0;
    EDITOR_TOOLS.clearHistory();
    document.querySelectorAll("[data-template]").forEach((button) => {
      button.classList.toggle("active", button.dataset.template === name);
    });
    $("mediaInput").value = "";
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
    showMessage("Pixel-Art-Vorlage geladen.", vibrate);
  }

  // Animation läuft mit requestAnimationFrame und rendert nur beim Framewechsel neu.
  function animationLoop(timestamp) {
    if (!STATE.playing) return;
    if (!STATE.lastFrameTime) STATE.lastFrameTime = timestamp;
    if (timestamp - STATE.lastFrameTime >= Number($("speedSlider").value)) {
      STATE.frameIndex = (STATE.frameIndex + 1) % STATE.frames.length;
      STATE.lastFrameTime = timestamp;
      COLOR_ENGINE.renderFrame();
      UI_RENDER.strip();
    }
    STATE.animationFrame = requestAnimationFrame(animationLoop);
  }
  function stopAnimation() {
    STATE.playing = false;
    cancelAnimationFrame(STATE.animationFrame);
    $("btnPlay").textContent = "▶ Vorschau abspielen";
    $("btnPlay").setAttribute("aria-pressed", "false");
    STATE.lastFrameTime = 0;
  }

  function downloadFile(name, blob) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function haptic(duration = 5) {
    if (navigator.vibrate) navigator.vibrate(duration);
  }

  function renderRecentColors() {
    const container = $("recentColors");
    container.replaceChildren();
    $("recentColorBlock").classList.toggle("hidden", STATE.recentColors.length === 0);
    STATE.recentColors.forEach((color) => {
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.className = "recent-color";
      swatch.dataset.color = color;
      swatch.style.setProperty("--dot-color", color);
      swatch.classList.toggle("active", color === STATE.activeColor);
      swatch.setAttribute("aria-label", `Zuletzt verwendet: ${color}`);
      swatch.title = color;
      container.appendChild(swatch);
    });
  }

  function setActiveColor(color, remember = true) {
    STATE.activeColor = color.toLowerCase();
    $("customColor").value = STATE.activeColor;
    $("activeColorLabel").textContent = STATE.activeColor.toUpperCase();
    document.querySelectorAll("[data-color]").forEach((swatch) => {
      swatch.classList.toggle("selected", swatch.dataset.color === STATE.activeColor);
      swatch.classList.toggle("active", swatch.dataset.color === STATE.activeColor && swatch.classList.contains("recent-color"));
    });
    if (remember) {
      STATE.recentColors = [STATE.activeColor, ...STATE.recentColors.filter((recent) => recent !== STATE.activeColor)].slice(0, 6);
      renderRecentColors();
    }
  }

  // Farbwahl: Schnellpalette, zuletzt verwendete Farben und Farbrad teilen denselben Zustand.
  ["paletteBar", "recentColors"].forEach((id) => $(id).addEventListener("click", (event) => {
    const swatch = event.target.closest("[data-color]");
    if (!swatch) return;
    setActiveColor(swatch.dataset.color);
    haptic();
  }));
  $("customColor").addEventListener("input", (event) => setActiveColor(event.target.value, false));
  $("customColor").addEventListener("change", (event) => {
    setActiveColor(event.target.value);
    haptic(8);
  });

  function updateRangeFill(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const progress = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty("--range-progress", `${Math.max(0, Math.min(100, progress))}%`);
  }
  document.querySelectorAll('input[type="range"]').forEach((input) => {
    updateRangeFill(input);
    input.addEventListener("input", () => updateRangeFill(input));
    input.addEventListener("change", () => haptic(5));
  });

  // Zeichen- und Bildausschnitt-Gesten unterscheiden sich über den expliziten Modus.
  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const { x, y } = EDITOR_TOOLS.coordinates(event);
    if (STATE.cropMode && STATE.sourceImage) {
      STATE.cropDragging = true; STATE.pointerPosition = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (STATE.tool === "picker") {
      setActiveColor(STATE.frames[STATE.frameIndex][y * CONFIG.width + x]);
      haptic();
      setTool("draw");
      return;
    }
    if (STATE.tool === "fill") {
      EDITOR_TOOLS.fill(x, y);
      return;
    }
    EDITOR_TOOLS.remember();
    STATE.drawing = true;
    STATE.lastDrawPoint = { x, y };
    canvas.setPointerCapture(event.pointerId);
    EDITOR_TOOLS.stroke(x, y);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (STATE.cropDragging && STATE.pointerPosition) {
      const rect = canvas.getBoundingClientRect();
      const dx = event.clientX - STATE.pointerPosition.x;
      const dy = event.clientY - STATE.pointerPosition.y;
      const zoom = Number($("zoomSlider").value) / 100;
      const cropSize = Math.min(STATE.sourceImage.naturalWidth, STATE.sourceImage.naturalHeight) / zoom;
      const cropSpanX = STATE.sourceImage.naturalWidth - cropSize;
      const cropSpanY = STATE.sourceImage.naturalHeight - cropSize;
      if (cropSpanX > 0) {
        $("cropX").value = String(Math.max(-100, Math.min(100,
          Number($("cropX").value) - dx / rect.width * cropSize * 200 / cropSpanX)));
      }
      if (cropSpanY > 0) {
        $("cropY").value = String(Math.max(-100, Math.min(100,
          Number($("cropY").value) - dy / rect.height * cropSize * 200 / cropSpanY)));
      }
      STATE.pointerPosition = { x: event.clientX, y: event.clientY };
      updateCropLabels(); IMAGE_PROC.schedule();
      return;
    }
    if (STATE.drawing) {
      const { x, y } = EDITOR_TOOLS.coordinates(event);
      EDITOR_TOOLS.stroke(x, y);
    }
  });
  const endPointer = () => {
    STATE.drawing = false; STATE.cropDragging = false; STATE.pointerPosition = null; STATE.lastDrawPoint = null;
    renderFrameStrip(); updateMetaInfo();
  };
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);
  canvas.addEventListener("lostpointercapture", endPointer);

  function setTool(tool) {
    STATE.tool = tool;
    [["draw", "toolDraw"], ["eraser", "toolEraser"], ["fill", "toolFill"], ["picker", "toolPicker"]].forEach(([name, id]) => {
      $(id).classList.toggle("active", name === tool);
      $(id).setAttribute("aria-pressed", String(name === tool));
    });
    haptic();
  }
  $("toolDraw").addEventListener("click", () => setTool("draw"));
  $("toolEraser").addEventListener("click", () => setTool("eraser"));
  $("toolFill").addEventListener("click", () => setTool("fill"));
  $("toolPicker").addEventListener("click", () => setTool("picker"));
  $("btnUndo").addEventListener("click", () => { EDITOR_TOOLS.undo(); haptic(); });
  $("btnRedo").addEventListener("click", () => { EDITOR_TOOLS.redo(); haptic(); });
  $("btnSymmetry").addEventListener("click", (event) => {
    STATE.symmetry = !STATE.symmetry;
    event.currentTarget.classList.toggle("active", STATE.symmetry);
    event.currentTarget.setAttribute("aria-pressed", String(STATE.symmetry));
    haptic();
  });
  $("btnGrid").addEventListener("click", (event) => {
    STATE.grid = !STATE.grid;
    event.currentTarget.classList.toggle("active", STATE.grid);
    event.currentTarget.setAttribute("aria-pressed", String(STATE.grid));
    UI_RENDER.grid();
    haptic();
  });
  $("btnCropMode").addEventListener("click", (event) => {
    STATE.cropMode = !STATE.cropMode;
    event.currentTarget.classList.toggle("active", STATE.cropMode);
    event.currentTarget.setAttribute("aria-pressed", String(STATE.cropMode));
    canvas.style.cursor = STATE.cropMode ? "move" : "crosshair";
    haptic();
    if (STATE.cropMode && !STATE.sourceImage) showMessage("Zum Ziehen zuerst ein Foto laden.");
  });
  $("btnGlow").addEventListener("click", (event) => {
    const enabled = event.currentTarget.getAttribute("aria-pressed") !== "true";
    event.currentTarget.setAttribute("aria-pressed", String(enabled));
    event.currentTarget.classList.toggle("active", enabled);
    $("frameBezel").classList.toggle("glow", enabled);
    haptic();
  });
  document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => {
    document.querySelectorAll("[data-view]").forEach((item) => item.classList.toggle("active", item === button));
    $("frameBezel").classList.toggle("pixel-mode", button.dataset.view === "pixel");
    haptic();
  }));

  function useSourceImage(image, message, vibrate) {
    STATE.sourceImage = image;
    $("zoomSlider").value = "100"; $("cropX").value = "0"; $("cropY").value = "0";
    ["zoomSlider", "cropX", "cropY"].forEach((id) => updateRangeFill($(id)));
    document.querySelectorAll("[data-template]").forEach((button) => button.classList.remove("active"));
    $("cropControl").classList.remove("hidden");
    updateCropLabels(); IMAGE_PROC.process();
    if (message) showMessage(message, vibrate);
  }

  function runBootSequence() {
    const token = ++STATE.bootToken;
    if (STATE.bootAnimationFrame) cancelAnimationFrame(STATE.bootAnimationFrame);
    window.clearTimeout(STATE.bootTimer);
    STATE.bootComplete = false;
    const overlay = $("bootOverlay");
    const bootCanvas = $("bootCanvas");
    const bootContext = bootCanvas.getContext("2d");
    overlay.classList.remove("hidden", "booting-out");
    bootContext.clearRect(0, 0, bootCanvas.width, bootCanvas.height);
    bootContext.imageSmoothingEnabled = false;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const revealDuration = reducedMotion ? 1 : 920;
    const holdDuration = reducedMotion ? 180 : 1100;
    const fadeDuration = reducedMotion ? 40 : 580;
    let startTime = 0;

    const drawBitmap = (visibleRows) => {
      bootContext.fillStyle = "#000000";
      bootContext.fillRect(0, 0, CONFIG.width, CONFIG.height);
      bootContext.fillStyle = "#FFFFFF";
      for (let y = 0; y < visibleRows; y += 1) {
        const row = IRONOO_BOOT_BITMAP[y];
        for (let nibble = 0; nibble < row.length; nibble += 1) {
          const value = parseInt(row[nibble], 16);
          for (let bit = 0; bit < 4; bit += 1) {
            if (value & (1 << (3 - bit))) bootContext.fillRect(nibble * 4 + bit, y, 1, 1);
          }
        }
      }
    };

    const drawFrame = (timestamp) => {
      if (token !== STATE.bootToken) return;
      if (!startTime) startTime = timestamp;
      const elapsed = timestamp - startTime;
      const visibleRows = Math.min(CONFIG.height, Math.ceil((elapsed / revealDuration) * CONFIG.height));
      drawBitmap(visibleRows);
      if (elapsed < revealDuration + holdDuration) {
        STATE.bootAnimationFrame = requestAnimationFrame(drawFrame);
        return;
      }
      STATE.bootAnimationFrame = 0;
      overlay.classList.add("booting-out");
      STATE.bootTimer = window.setTimeout(() => {
        if (token !== STATE.bootToken) return;
        overlay.classList.add("hidden");
        STATE.bootComplete = true;
      }, fadeDuration);
    };
    STATE.bootAnimationFrame = requestAnimationFrame(drawFrame);
  }

  function loadLogoDemo(showToast = true) {
    const artwork = $("ironooLogoArtwork");
    const source = new XMLSerializer().serializeToString(artwork);
    const objectUrl = URL.createObjectURL(new Blob([source], { type: "image/svg+xml" }));
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      useSourceImage(image, showToast ? "Ironoo Logo als 64 × 64 LED-Motiv geladen." : "", true);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      console.error("Ironoo-Logo konnte nicht als Bild geladen werden.");
      showMessage("Die Ironoo-Logo-Demo konnte nicht geladen werden.");
    };
    image.src = objectUrl;
  }

  $("btnLogoDemo").addEventListener("click", () => loadLogoDemo());

  // Bilddatei laden und Regleränderungen pro Animationsframe bündeln.
  $("mediaInput").addEventListener("change", () => {
    const file = $("mediaInput").files && $("mediaInput").files[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      showMessage("Bitte eine Bilddatei auswählen.");
      $("mediaInput").value = ""; return;
    }
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      useSourceImage(image, "Bild wurde in den 64 × 64-Frame geladen.", true);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      showMessage("Die Bilddatei konnte nicht geladen werden.");
    };
    image.src = objectUrl;
  });
  function updateCropLabels() {
    $("zoomLabel").value = `${$("zoomSlider").value} %`;
    $("zoomLabel").textContent = $("zoomLabel").value;
    $("cropXLabel").value = $("cropX").value; $("cropXLabel").textContent = $("cropX").value;
    $("cropYLabel").value = $("cropY").value; $("cropYLabel").textContent = $("cropY").value;
  }
  ["zoomSlider", "cropX", "cropY"].forEach((id) => $(id).addEventListener("input", () => {
    updateCropLabels(); IMAGE_PROC.schedule();
  }));
  document.querySelectorAll("[data-filter]").forEach((button) => button.addEventListener("click", () => {
    STATE.filter = button.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((filter) => filter.classList.toggle("active", filter === button));
    IMAGE_PROC.schedule();
    haptic();
  }));
  $("brightnessSlider").addEventListener("input", () => {
    $("brightnessLabel").value = `${$("brightnessSlider").value} / 255`;
    $("brightnessLabel").textContent = $("brightnessLabel").value;
    POWER_CALC.schedule();
    IMAGE_PROC.schedule();
  });
  $("contrastSlider").addEventListener("input", () => {
    $("contrastLabel").value = `${$("contrastSlider").value} %`;
    $("contrastLabel").textContent = $("contrastLabel").value;
    IMAGE_PROC.schedule();
  });
  $("glowSlider").addEventListener("input", () => {
    STATE.glowIntensity = Number($("glowSlider").value);
    $("glowLabel").value = `${STATE.glowIntensity} %`;
    $("glowLabel").textContent = $("glowLabel").value;
    $("frameBezel").style.setProperty("--glow-strength", String(STATE.glowIntensity / 100));
    COLOR_ENGINE.renderGlow();
  });
  $("speedSlider").addEventListener("input", () => {
    $("speedLabel").value = `${$("speedSlider").value} ms`;
    $("speedLabel").textContent = $("speedLabel").value;
  });

  // Frame-Leiste verwaltet Einzelbilder; vorhandene Frames bleiben unabhängig editierbar.
  $("btnAddFrame").addEventListener("click", () => {
    if (STATE.frames.length >= CONFIG.frameLimit) return showMessage("Maximale PXF-Framezahl erreicht.");
    STATE.frames.splice(STATE.frameIndex + 1, 0, Array(PIXEL_COUNT).fill(CONFIG.defaultColor));
    STATE.frameIndex += 1; EDITOR_TOOLS.clearHistory();
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
  });
  $("btnDuplicateFrame").addEventListener("click", () => {
    if (STATE.frames.length >= CONFIG.frameLimit) return showMessage("Maximale PXF-Framezahl erreicht.");
    STATE.frames.splice(STATE.frameIndex + 1, 0, STATE.frames[STATE.frameIndex].slice());
    STATE.frameIndex += 1; EDITOR_TOOLS.clearHistory();
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
    showMessage("Frame kopiert.");
  });
  $("btnDeleteFrame").addEventListener("click", () => {
    if (STATE.frames.length === 1) {
      STATE.frames[0] = Array(PIXEL_COUNT).fill(CONFIG.defaultColor);
      EDITOR_TOOLS.clearHistory();
    } else {
      STATE.frames.splice(STATE.frameIndex, 1);
      STATE.frameIndex = Math.min(STATE.frameIndex, STATE.frames.length - 1);
    }
    EDITOR_TOOLS.clearHistory();
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
  });
  $("btnPlay").addEventListener("click", (event) => {
    if (STATE.playing) stopAnimation();
    else {
      if (STATE.frames.length < 2) return showMessage("Für eine Animation mindestens zwei Frames anlegen.");
      STATE.playing = true; STATE.lastFrameTime = 0;
      event.currentTarget.textContent = "Ⅱ Vorschau pausieren";
      event.currentTarget.setAttribute("aria-pressed", "true");
      STATE.animationFrame = requestAnimationFrame(animationLoop);
    }
  });
  document.querySelectorAll("[data-template]").forEach((button) => {
    button.addEventListener("click", () => {
      loadTemplate(button.dataset.template);
      haptic(8);
    });
  });
  const controlTabs = [...document.querySelectorAll("[data-control-tab]")];
  function activateControlTab(selected) {
    controlTabs.forEach((tab) => {
      const active = tab === selected;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      panel.hidden = !active;
      panel.classList.toggle("active", active);
    });
    haptic();
  }
  controlTabs.forEach((tab, index) => {
    tab.tabIndex = index === 0 ? 0 : -1;
    tab.addEventListener("click", () => activateControlTab(tab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const offset = event.key === "ArrowRight" ? 1 : -1;
      const next = controlTabs[(index + offset + controlTabs.length) % controlTabs.length];
      next.focus();
      activateControlTab(next);
    });
  });

  // Drehung und Spiegelung werden auf den aktiven Frame angewendet und sind rückgängig machbar.
  $("btnRotate").addEventListener("click", () => {
    EDITOR_TOOLS.remember();
    STATE.sourceImage = null;
    $("cropControl").classList.add("hidden");
    const original = STATE.frames[STATE.frameIndex];
    const rotated = Array(PIXEL_COUNT);
    for (let y = 0; y < CONFIG.height; y += 1) {
      for (let x = 0; x < CONFIG.width; x += 1) {
        rotated[x * CONFIG.width + (CONFIG.width - 1 - y)] = original[y * CONFIG.width + x];
      }
    }
    STATE.frames[STATE.frameIndex] = rotated;
    COLOR_ENGINE.renderFrame(); UI_RENDER.strip(); UI_RENDER.meta();
  });
  $("btnFlip").addEventListener("click", () => {
    EDITOR_TOOLS.remember();
    STATE.sourceImage = null;
    $("cropControl").classList.add("hidden");
    const original = STATE.frames[STATE.frameIndex];
    STATE.frames[STATE.frameIndex] = original.map((_, index) =>
      original[Math.floor(index / CONFIG.width) * CONFIG.width + (CONFIG.width - 1 - index % CONFIG.width)]);
    COLOR_ENGINE.renderFrame(); UI_RENDER.strip(); UI_RENDER.meta();
  });

  $("btnSaveGallery").addEventListener("click", () => {
    STATE.gallery.unshift({
      name: `Motiv ${new Date().toLocaleString("de-DE")}`,
      pixels: STATE.frames[STATE.frameIndex].slice(),
      frames: STATE.frames.map((frame) => frame.slice()),
    });
    if (GALLERY_MGR.save()) showMessage("In Galerie abgelegt.", true);
  });
  $("btnClearCanvas").addEventListener("click", () => {
    EDITOR_TOOLS.remember();
    STATE.sourceImage = null; $("mediaInput").value = ""; $("cropControl").classList.add("hidden");
    STATE.frames[STATE.frameIndex] = Array(PIXEL_COUNT).fill(CONFIG.defaultColor);
    COLOR_ENGINE.renderFrame(); UI_RENDER.strip(); UI_RENDER.meta();
    showMessage("Aktueller Frame wurde geleert.");
  });
  $("btnLedTest").addEventListener("click", async () => {
    try { await FRAME_API.test(); }
    catch (error) { console.error("LED-Test fehlgeschlagen:", error); showMessage(`LED-Test nicht möglich: ${error.message}`); }
  });
  $("btnDownloadPxf").addEventListener("click", () => {
    downloadFile("pixel-frame.pxf", PXF_PROTOCOL.encode());
    showMessage("PXF2-Datei wurde heruntergeladen.", true);
  });
  $("btnUploadFrame").addEventListener("click", async () => {
    const button = $("btnUploadFrame");
    button.disabled = true;
    try { await FRAME_API.upload(); }
    catch (error) {
      FRAME_API.setConnectionState(Boolean(error.status));
      console.error("Übertragung fehlgeschlagen:", error);
      showMessage(`Übertragung fehlgeschlagen: ${error.message}`);
    } finally { button.disabled = false; }
  });
  $("deviceAddress").value = localStorage.getItem(CONFIG.deviceKey) || "http://ironoo-frame.local";
  $("btnConnectDevice").addEventListener("click", async () => {
    try {
      await FRAME_API.connect();
      showMessage("Bilderrahmen verbunden.", true);
    } catch (error) {
      $("deviceState").textContent = error.message;
      FRAME_API.setConnectionState(false);
      showMessage(`Verbindung fehlgeschlagen: ${error.message}`);
    }
  });
  $("btnFindDevice").addEventListener("click", async () => {
    $("deviceState").textContent = "Suche nach ironoo-frame.local …";
    if (await FRAME_API.checkConnection()) showMessage("Bilderrahmen gefunden.", true);
    else showMessage("Nicht gefunden. Gerät im gleichen WLAN verbinden oder Setup-Hotspot öffnen.");
  });
  $("btnScanWifi").addEventListener("click", async () => {
    try {
      await FRAME_API.scanWifi();
    } catch (error) {
      console.error("WLAN-Suche fehlgeschlagen:", error);
      showMessage(`WLAN-Suche nicht möglich: ${error.message}`);
    }
  });
  $("wifiNetworks").addEventListener("change", (event) => {
    if (event.target.value) showMessage(`„${event.target.value}“ im Setup-Portal auswählen und das Passwort eingeben.`);
  });
  $("btnConnectBle").addEventListener("click", async () => {
    try {
      await FRAME_API.connectBluetooth();
      showMessage("Bluetooth-Verbindung hergestellt.", true);
    } catch (error) {
      console.error("Bluetooth-Verbindung fehlgeschlagen:", error);
      showMessage(`Bluetooth nicht verfügbar: ${error.message}`);
    }
  });
  $("btnExportGal").addEventListener("click", () => {
    downloadFile("pixel-frame-galerie.json", new Blob(
      [JSON.stringify({ version: 2, items: STATE.gallery }, null, 2)], { type: "application/json" },
    ));
  });
  $("importGalInput").addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const items = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(items) || !items.every((item) => GALLERY_MGR.isItem(item))) {
        throw new Error("Die Datei enthält keine unterstützten Pixel-Frame-Motive.");
      }
      STATE.gallery = items.map((item) => GALLERY_MGR.normalizeItem(item)).concat(STATE.gallery);
      if (GALLERY_MGR.save()) showMessage(`${items.length} Motiv(e) importiert.`, true);
    } catch (error) {
      console.error("Galerie-Import fehlgeschlagen:", error);
      showMessage(error instanceof SyntaxError ? "Die JSON-Datei ist ungültig." : error.message);
    } finally { event.target.value = ""; }
  });

  // Strg/Cmd+Z und Strg/Cmd+Y stellen den aktiven Frame wieder her.
  document.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) EDITOR_TOOLS.redo();
      else EDITOR_TOOLS.undo();
    } else if (event.key.toLowerCase() === "y") {
      event.preventDefault(); EDITOR_TOOLS.redo();
    }
  });

  UI_RENDER.grid();
  UI_RENDER.strip();
  UI_RENDER.meta();
  COLOR_ENGINE.renderFrame();
  GALLERY_MGR.load();
  FRAME_API.checkConnection();
  $("brightnessLabel").textContent = `${$("brightnessSlider").value} / 255`;
  $("contrastLabel").textContent = `${$("contrastSlider").value} %`;
  $("speedLabel").textContent = `${$("speedSlider").value} ms`;
  $("glowLabel").textContent = `${STATE.glowIntensity} %`;
  $("frameBezel").style.setProperty("--glow-strength", String(STATE.glowIntensity / 100));
  setActiveColor(STATE.activeColor, false);
  $("frameBezel").classList.add("glow");

  // Das Ironoo-Logo dient nach der Einschaltanimation als direkt editierbares Startmotiv.
  loadLogoDemo(false);
  runBootSequence();
})();
