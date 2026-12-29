(() => {
  "use strict";

  // Zentrale Konstanten für Matrix, Speicherformate und Galerie.
  const CONFIG = {
    width: 64,
    height: 64,
    galleryKey: "pixel-frame-gallery-v1",
    defaultColor: "#000000",
    frameLimit: 120,
    powerLimitMa: 4800,
    maxGalleryItems: 100,
    maxGalleryImportBytes: 10 * 1024 * 1024,
    deviceKey: "ironoo-frame-device-url",
  };
  const BLE_CONFIG = {
    service: "8d6f0001-4b6a-4f4e-9e2d-1a9f6b000001",
    upload: "8d6f0002-4b6a-4f4e-9e2d-1a9f6b000001",
    control: "8d6f0003-4b6a-4f4e-9e2d-1a9f6b000001",
    status: "8d6f0004-4b6a-4f4e-9e2d-1a9f6b000001",
  };
  const BASE_CURRENT_MA = 180;
  const THEME_KEY = "ironoo-theme";
  const PIXEL_COUNT = CONFIG.width * CONFIG.height;
  // Miniaturen bleiben bis zur nächsten Bearbeitung desselben Frames erhalten.
  const thumbnailCache = new WeakMap();
  const canvas = document.getElementById("pixelCanvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const deviceCanvas = document.getElementById("devicePreviewCanvas");
  const deviceContext = deviceCanvas.getContext("2d");
  const canvasViewport = document.getElementById("canvasViewport");
  const canvasContent = document.getElementById("canvasContent");
  const gridCanvas = document.getElementById("gridCanvas");
  const gridContext = gridCanvas.getContext("2d");
  const onionCanvas = document.getElementById("onionCanvas");
  const onionContext = onionCanvas.getContext("2d");
  const glowCanvas = document.getElementById("glowCanvas");
  const glowContext = glowCanvas.getContext("2d");
  const ambientContext = document.getElementById("ambientCanvas").getContext("2d", { willReadFrequently: true });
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
    onionSkin: false,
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
    sourceImageBackground: "#ffffff",
    sourceEnhancement: { contrast: 100, sharpness: 0, mode: "pixel" },
    pendingImage: null,
    uploadMode: "pixel",
    touchPointers: new Map(),
    touchGesture: null,
    strokeSnapshot: null,
    canvasZoom: 1,
    canvasPanX: 0,
    canvasPanY: 0,
    powerOn: true,
    deviceErrorCode: "",
    gallery: [],
    toastTimer: 0,
    imageUpdateFrame: 0,
    settingsTimer: 0,
    glowUpdateFrame: 0,
    hubBrightnessTimer: 0,
    transferBusy: false,
    revision: 0,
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

  function markLocalChanges() {
    STATE.revision += 1;
    const status = $("transferStatus");
    if (status.dataset.state !== "success" && status.dataset.state !== "error") return;
    status.textContent = "Geändert, noch nicht gesendet";
    status.dataset.state = "";
    const button = $("btnUploadFrame");
    button.classList.remove("is-success");
    button.querySelector(".icon").innerHTML = '<path d="M7 17 17 7M7 7h10v10"/>';
    button.querySelector("span").textContent = "Auf Rahmen senden";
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
      deviceContext.putImageData(image, index % CONFIG.width, Math.floor(index / CONFIG.width));
      UI_RENDER.onionPixel(index);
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
      deviceContext.putImageData(image, 0, 0);
      UI_RENDER.onion();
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
    // Das Motiv beleuchtet die Wand hinter dem Rahmen; dunkle Pixel bleiben durchsichtig.
    renderAmbient() {
      ambientContext.clearRect(0, 0, 16, 16);
      ambientContext.drawImage(canvas, 0, 0, 16, 16);
      const image = ambientContext.getImageData(0, 0, 16, 16);
      for (let i = 0; i < image.data.length; i += 4) {
        const peak = Math.max(image.data[i], image.data[i + 1], image.data[i + 2]);
        for (let c = 0; c < 3; c += 1) image.data[i + c] = peak ? image.data[i + c] / peak * 255 : 0;
        image.data[i + 3] = peak;
      }
      ambientContext.putImageData(image, 0, 0);
    },
    renderGlow(colors = STATE.frames[STATE.frameIndex]) {
      this.renderAmbient();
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
    readImage(image, background, zoom = Number($("zoomSlider").value) / 100, cropX = Number($("cropX").value), cropY = Number($("cropY").value)) {
      const cropSize = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
      const sourceWidth = cropSize;
      const sourceHeight = cropSize;
      const maxX = image.naturalWidth - sourceWidth;
      const maxY = image.naturalHeight - sourceHeight;
      const sourceX = maxX / 2 + (cropX / 100) * maxX / 2;
      const sourceY = maxY / 2 + (cropY / 100) * maxY / 2;
      const tiny = document.createElement("canvas");
      tiny.width = CONFIG.width;
      tiny.height = CONFIG.height;
      const tinyContext = tiny.getContext("2d", { willReadFrequently: true });
      tinyContext.imageSmoothingEnabled = true;
      tinyContext.imageSmoothingQuality = "high";
      tinyContext.fillStyle = background;
      tinyContext.fillRect(0, 0, CONFIG.width, CONFIG.height);
      tinyContext.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, CONFIG.width, CONFIG.height);
      return tinyContext.getImageData(0, 0, CONFIG.width, CONFIG.height).data;
    },
    adjustPixels(data, enhancements = STATE.sourceEnhancement) {
      const brightness = Number($("brightnessSlider").value) / 140;
      const contrast = (Number($("contrastSlider").value) / 100) * (enhancements.contrast / 100);
      const sharpness = enhancements.sharpness / 100;
      const colors = [];

      for (let index = 0; index < data.length; index += 4) {
        const pixel = index / 4;
        const x = pixel % CONFIG.width;
        const y = Math.floor(pixel / CONFIG.width);
        const neighbors = [];
        if (x > 0) neighbors.push(pixel - 1);
        if (x < CONFIG.width - 1) neighbors.push(pixel + 1);
        if (y > 0) neighbors.push(pixel - CONFIG.width);
        if (y < CONFIG.height - 1) neighbors.push(pixel + CONFIG.width);
        let [red, green, blue] = [0, 1, 2].map((channel) => {
          const center = data[index + channel];
          const average = neighbors.reduce((sum, neighbor) => sum + data[neighbor * 4 + channel], 0) / neighbors.length;
          let adjusted = center + (center - average) * sharpness * 1.2;
          if (enhancements.mode === "soft") adjusted = adjusted * 0.84 + average * 0.16;
          return adjusted;
        });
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
      return colors;
    },
    process() {
      const image = STATE.sourceImage;
      if (!image) return;
      const data = this.readImage(image, STATE.sourceImageBackground);
      const colors = this.adjustPixels(data);
      markLocalChanges();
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
      markLocalChanges();
      thumbnailCache.delete(STATE.frames[STATE.frameIndex]);
      STATE.undo.push(STATE.frames[STATE.frameIndex].slice());
      if (STATE.undo.length > 15) STATE.undo.shift();
      STATE.redo = [];
      this.syncHistory();
    },
    undo() {
      const previous = STATE.undo.pop();
      if (!previous) return;
      markLocalChanges();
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
      markLocalChanges();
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
        ? `${CONFIG.powerLimitMa.toLocaleString("de-DE")} mA (Softwarelimit überschritten)`
        : `${worstFrame.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mA geschätzt / ${CONFIG.powerLimitMa.toLocaleString("de-DE")} mA`;
      output.classList.toggle("warning", worstFrame >= CONFIG.powerLimitMa * 0.8 && worstFrame <= CONFIG.powerLimitMa);
      output.classList.toggle("overload", limited);
      output.title = limited
        ? "Die geschätzte Aufnahme liegt über dem eingestellten Softwarelimit."
        : "Stromschätzung aus den RGB-Werten; kein Messwert und keine elektrische Schutzmaßnahme.";
    },
  };

  // PXF2: 4 Byte Magic, uint16 Framezahl, uint16 Delay und 12288 RGB-Bytes je Frame.
  const PXF_PROTOCOL = {
    encode(frames = STATE.frames) {
      const frameCount = Math.min(frames.length, CONFIG.frameLimit);
      const delay = Math.max(1, Math.min(65535, Number($("speedSlider").value)));
      const buffer = new ArrayBuffer(8 + frameCount * PIXEL_COUNT * 3);
      const bytes = new Uint8Array(buffer);
      bytes.set([0x50, 0x58, 0x46, 0x32], 0);
      const view = new DataView(buffer);
      view.setUint16(4, frameCount, true);
      view.setUint16(6, delay, true);
      let offset = 8;
      for (const frame of frames.slice(0, frameCount)) {
        for (const hex of frame) {
          const [red, green, blue] = COLOR_ENGINE.rgb(hex);
          bytes[offset++] = red; bytes[offset++] = green; bytes[offset++] = blue;
        }
      }
      return new Blob([buffer], { type: "application/octet-stream" });
    },
  };

  // Galerie bleibt lokal nutzbar und akzeptiert zusätzlich gespeicherte Animationen.
  function loadGalleryItem(item, thumb) {
    markLocalChanges();
    stopAnimation();
    STATE.sourceImage = null;
    $("cropControl").classList.add("hidden");
    STATE.frames = (item.frames || [item.pixels]).map((frame) => frame.slice());
    STATE.frameIndex = 0;
    EDITOR_TOOLS.clearHistory();
    renderFrameStrip();
    COLOR_ENGINE.renderFrame();
    updateMetaInfo();
    navigateTo("studio", true, thumb);
    showMessage(`„${item.name}“ geöffnet.`);
  }

  const GALLERY_MGR = {
    isFrame(pixels) {
      return Array.isArray(pixels) && [PIXEL_COUNT, 1024, 256].includes(pixels.length) &&
        pixels.every((color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color));
    },
    isItem(item) {
      return item && typeof item.name === "string" && item.name.length <= 80 &&
        (this.isFrame(item.pixels) || (Array.isArray(item.frames) && item.frames.length > 0 &&
          item.frames.length <= CONFIG.frameLimit && item.frames.every((frame) => this.isFrame(frame))));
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
        empty.textContent = "Noch leer. Tippe im Studio auf „Speichern“, dann liegt dein Motiv hier.";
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
        thumb.addEventListener("click", () => loadGalleryItem(item, thumb));
        const name = document.createElement("span");
        name.textContent = item.name;
        const actions = document.createElement("div");
        actions.className = "gallery-item-actions";
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "gallery-edit";
        edit.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6 4 4M4 20l4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z"/></svg>Bearbeiten';
        edit.addEventListener("click", () => loadGalleryItem(item, thumb));
        const send = document.createElement("button");
        send.type = "button";
        send.className = "gallery-send";
        send.setAttribute("aria-label", `${item.name} an den Rahmen senden`);
        send.title = "Auf Rahmen senden";
        send.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';
        send.addEventListener("click", (event) => {
          event.stopPropagation();
          sendFrames(item.frames || [item.pixels], send);
        });
        const remove = document.createElement("button");
        remove.className = "gallery-delete"; remove.type = "button";
        remove.setAttribute("aria-label", `${item.name} aus der Galerie löschen`);
        remove.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>';
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          STATE.gallery.splice(index, 1);
          if (this.save()) showMessage("Motiv aus der Galerie entfernt.", true);
        });
        actions.append(edit, send);
        slot.append(thumb, name, actions, remove);
        grid.appendChild(slot);
      });
    },
  };

  const SECURE_STORE = {
    db: null,
    async open() {
      if (this.db) return this.db;
      this.db = await new Promise((resolve, reject) => {
        const request = indexedDB.open("ironoo-secure-sessions", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("sessions", { keyPath: "address" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Sicherer Browserspeicher konnte nicht geöffnet werden."));
      });
      return this.db;
    },
    async get(address) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const request = db.transaction("sessions", "readonly").objectStore("sessions").get(address);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("Geräteschlüssel konnte nicht gelesen werden."));
      });
    },
    async put(session) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("sessions", "readwrite");
        transaction.objectStore("sessions").put(session);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("Geräteschlüssel konnte nicht gespeichert werden."));
        transaction.onabort = () => reject(transaction.error || new Error("Speichern des Geräteschlüssels wurde abgebrochen."));
      });
    },
    async nextCounter(address) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("sessions", "readwrite");
        const store = transaction.objectStore("sessions");
        const request = store.get(address);
        let next;
        request.onsuccess = () => {
          if (!request.result) {
            transaction.abort();
            reject(new Error("Kein verschlüsselter Geräteschlüssel gespeichert."));
            return;
          }
          next = BigInt(request.result.sendCounter || "0") + 1n;
          if (next > 0xffffffffffffffffn) {
            transaction.abort();
            reject(new Error("IRSC-Counter ist ausgeschöpft. Gerät erneut koppeln."));
            return;
          }
          request.result.sendCounter = String(next);
          store.put(request.result);
        };
        transaction.oncomplete = () => resolve(next);
        transaction.onerror = () => reject(transaction.error || new Error("IRSC-Counter konnte nicht gespeichert werden."));
        transaction.onabort = () => reject(transaction.error || new Error("IRSC-Counter-Transaktion wurde abgebrochen."));
      });
    },
    // Verschieben statt kopieren: Zwei Einträge mit demselben Schlüssel würden Nonces doppelt verwenden.
    async move(from, to) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("sessions", "readwrite");
        const store = transaction.objectStore("sessions");
        const request = store.get(from);
        request.onsuccess = () => {
          if (!request.result) return;
          store.put({ ...request.result, address: to });
          store.delete(from);
        };
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error("Geräteschlüssel konnte nicht übernommen werden."));
      });
    },
    async setResponseCounter(address, counter) {
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction("sessions", "readwrite");
        const store = transaction.objectStore("sessions");
        const request = store.get(address);
        request.onsuccess = () => {
          if (!request.result) {
            transaction.abort();
            reject(new Error("Verschlüsselter Geräteschlüssel ist nicht mehr verfügbar."));
            return;
          }
          request.result.responseCounter = String(counter);
          store.put(request.result);
        };
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error || new Error("IRSC-Antwort-Counter konnte nicht gespeichert werden."));
        transaction.onabort = () => reject(transaction.error || new Error("IRSC-Antwort-Counter-Transaktion wurde abgebrochen."));
      });
    },
  };

  const SECURE_ERROR_HELP = {
    SEC_ERR_01: "Die PIN stimmt nicht. Schau nochmal auf den Rahmen.",
    SEC_ERR_02: "Die sichere Sitzung ist ungültig. Gerät neu koppeln.",
    SEC_ERR_03: "Sicheres Paket ungültig. App und Firmware-Version prüfen.",
    SEC_ERR_04: "Wiederholung erkannt. Verbindung neu aufbauen.",
    SEC_ERR_05: "Nicht genug Gerätespeicher. Animation verkleinern.",
    SEC_ERR_06: "Authentifizierung fehlgeschlagen. Sitzung und Verbindung prüfen.",
    SEC_ERR_07: "Bildformat oder Frame-Anzahl ist ungültig. Motiv erneut exportieren.",
    SEC_ERR_08: "Sicheres Speichern fehlgeschlagen. Das alte Bild bleibt erhalten.",
    SEC_ERR_09: "Pairing abgelaufen oder gesperrt. Gerät neu starten und erneut koppeln.",
    SEC_ERR_10: "Sicherer Gerätespeicher ist nicht verfügbar.",
  };

  const SETUP_ADDRESS = "http://192.168.4.1";
  const HOME_ADDRESS = "http://ironoo-frame.local";

  // Chrome und Edge fragen vor dem ersten Zugriff aufs Heimnetz. Andere Browser kennen die Berechtigung nicht.
  async function localNetworkPermission() {
    for (const name of ["local-network", "local-network-access"]) {
      try { return (await navigator.permissions.query({ name })).state; } catch { /* Name unbekannt */ }
    }
    return "unsupported";
  }

  // Kommuniziert ausschließlich mit IRSC-Paketen; die Browser-CryptoKeys bleiben nicht exportierbar.
  const FRAME_API = {
    base: "",
    discoveryId: 0,
    session: null,
    pairingIdentity: null,
    secureQueue: Promise.resolve(),
    bleDevice: null,
    bleUpload: null,
    bleControl: null,
    bleStatus: null,
    cancelDiscovery() {
      this.discoveryId += 1;
    },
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
      const { timeoutMs = 2500, ...requestOptions } = options;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(url, { ...requestOptions, cache: "no-store", signal: controller.signal });
      } finally {
        window.clearTimeout(timer);
      }
    },
    async parseResponseError(response) {
      const detail = (await response.text()).trim();
      try {
        const parsed = JSON.parse(detail);
        return parsed.error || parsed.message || detail;
      } catch {
        return detail;
      }
    },
    async loadSession(address) {
      this.session = await SECURE_STORE.get(address);
      return this.session;
    },
    async connect(base = $("deviceAddress").value, discoveryId = null) {
      const normalized = this.normalizeAddress(base);
      // Solange der Browser nach der Freigabe fragt, darf die Anfrage nicht ablaufen.
      const timeoutMs = await localNetworkPermission() === "prompt" ? 60000 : 2500;
      const response = await this.probe(`${normalized}/api/status`, { timeoutMs });
      if (!response.ok) throw new Error(`Gerät antwortet mit HTTP ${response.status}.`);
      if (!(response.headers.get("content-type") || "").includes("application/json")) {
        throw new Error("Unter dieser Adresse wurde kein Ironoo-Frame gefunden.");
      }
      let status = await response.json();
      if (discoveryId !== null && discoveryId !== this.discoveryId) return status;
      this.base = normalized;
      localStorage.setItem(CONFIG.deviceKey, normalized);
      $("deviceAddress").value = normalized;
      await this.loadSession(normalized);
      if (status.paired && !this.session) {
        const error = new Error("Gerät ist bereits an einen anderen Browserspeicher gebunden. Ohne den ursprünglichen Schlüssel ist ein Werksreset nötig.");
        error.status = 401;
        throw error;
      }
      if (status.paired) status = await this.sendSecure(2, { command: "status" });
      STATE.deviceErrorCode = status.errorCode || (status.paired ? "" : "E04");
      if (Number.isFinite(Number(status.brightness))) {
        $("hubBrightness").value = String(status.brightness);
        updateHubBrightnessLabel();
      }
      if (typeof status.displayOn === "boolean") STATE.powerOn = status.displayOn;
      $("deviceState").textContent = !status.paired ? "Gefunden, aber noch nicht gekoppelt."
        : { "": "Verbunden und verschlüsselt.", E01: "Verbunden, aber ohne WLAN.", E02: "Verbunden. Schick dein erstes Motiv." }[STATE.deviceErrorCode]
          ?? `Verbunden. Der Rahmen meldet ${STATE.deviceErrorCode}, siehe Hilfe.`;
      this.setConnectionState(true);
      return status;
    },
    parsePairingQr(value) {
      // Neu: Link mit #IR1.…, ältere Firmware: IR1|…
      const data = value.slice(value.indexOf("#") + 1);
      const parts = data.split(data.includes("|") ? "|" : ".");
      if (parts.length !== 4 || parts[0] !== "IR1" || !/^[\w:.-]{6,32}$/.test(parts[1])) {
        throw new Error("QR-Code gehört nicht zu einem Ironoo-Gerät.");
      }
      const publicKey = IRSC_PROTOCOL.decodeBase64Url(parts[2]);
      const pairingSecret = IRSC_PROTOCOL.decodeBase64Url(parts[3]);
      if (publicKey.length !== 65 || publicKey[0] !== 4 || pairingSecret.length !== 32) {
        throw new Error("QR-Code enthält keine gültige Geräteidentität.");
      }
      return { deviceId: parts[1], publicKey, pairingSecret };
    },
    async pair() {
      const code = $("pairingCode").value.trim();
      if (!/^\d{4}$/.test(code)) throw new Error("Der Kopplungs-PIN muss genau 4 Ziffern haben.");
      const normalized = this.normalizeAddress($("deviceAddress").value);
      this.base = normalized;
      const identity = this.pairingIdentity;
      if (!identity) throw new Error("Scanne zuerst den QR-Code.");
      const keyPair = await crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true,
        ["deriveBits"],
      );
      const clientPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
      const devicePublicKey = identity.publicKey;
      const transcript = new TextEncoder().encode(
        `IRSC-v1|${identity.deviceId}|${IRSC_PROTOCOL.encodeBase64Url(clientPublicKey)}|${IRSC_PROTOCOL.encodeBase64Url(devicePublicKey)}`,
      );
      const keys = await IRSC_PROTOCOL.deriveSession(
        keyPair.privateKey,
        devicePublicKey,
        identity.pairingSecret,
        transcript,
      );
      const packet = await IRSC_PROTOCOL.encode({
        key: keys.clientToDevice,
        noncePrefix: keys.clientNoncePrefix,
        type: 2,
        counter: 1n,
        payload: new TextEncoder().encode(JSON.stringify({ command: "pair", pin: code })),
      });
      const response = await this.probe(`${normalized}/api/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: identity.deviceId,
          clientPublicKey: IRSC_PROTOCOL.encodeBase64Url(clientPublicKey),
          packet: IRSC_PROTOCOL.encodeBase64Url(packet),
        }),
        timeoutMs: 10000,
      });
      if (!response.ok) throw new Error(await this.parseResponseError(response) || `Kopplung fehlgeschlagen (HTTP ${response.status}).`);
      const encryptedReply = IRSC_PROTOCOL.decodeBase64Url((await response.json()).packet || "");
      const reply = await IRSC_PROTOCOL.decode({
        packet: encryptedReply,
        key: keys.deviceToClient,
        noncePrefix: keys.deviceNoncePrefix,
        lastCounter: 0n,
      });
      const pairingResult = JSON.parse(new TextDecoder().decode(reply.payload));
      if (pairingResult.error) throw new Error(SECURE_ERROR_HELP[pairingResult.error] || pairingResult.error);
      if (reply.type !== 4 || pairingResult.paired !== true) throw new Error("Gerät hat das sichere Pairing nicht bestätigt.");
      await SECURE_STORE.put({
        address: normalized,
        clientToDevice: keys.clientToDevice,
        deviceToClient: keys.deviceToClient,
        clientNoncePrefix: keys.clientNoncePrefix,
        deviceNoncePrefix: keys.deviceNoncePrefix,
        sendCounter: "1",
        responseCounter: String(reply.counter),
      });
      this.session = await SECURE_STORE.get(normalized);
      identity.pairingSecret.fill(0);
      this.pairingIdentity = null;
      $("deviceAddress").value = normalized;
      $("pairingCode").value = "";
      return this.connect(normalized);
    },
    setConnectionState(online) {
      const secureReady = Boolean(online && this.session);
      const problem = secureReady && !["", "E02"].includes(STATE.deviceErrorCode);
      document.documentElement.dataset.frame = secureReady ? "ready" : "offline";
      const chip = $("hubStatus");
      chip.className = `status-chip ${problem ? "error" : secureReady ? "online" : "offline"}`;
      chip.querySelector("span").textContent = problem ? `Fehler ${STATE.deviceErrorCode}`
        : secureReady ? "Verbunden" : online ? "Nicht gekoppelt" : "Nicht verbunden";
      $("hubDeviceState").textContent = secureReady
        ? $("deviceState").textContent
        : "Verbinde deinen Rahmen, dann steuerst du ihn hier.";
      const powerButton = $("btnHubPower");
      powerButton.disabled = !secureReady || !this.base;
      $("hubBrightness").disabled = !secureReady || !this.base;
      powerButton.setAttribute("aria-pressed", String(STATE.powerOn));
      powerButton.querySelector("span").textContent = STATE.powerOn ? "Ausschalten" : "Einschalten";
      document.documentElement.dataset.power = !secureReady || STATE.powerOn ? "on" : "off";
    },
    async checkConnection() {
      const discoveryId = ++this.discoveryId;
      this.boundElsewhere = false;
      $("hubStatus").classList.add("searching");
      $("hubStatus").querySelector("span").textContent = "Suche …";
      const saved = localStorage.getItem(CONFIG.deviceKey);
      const candidates = [...new Set([
        $("deviceAddress").value.trim(),
        saved,
        HOME_ADDRESS,
        SETUP_ADDRESS,
      ].filter(Boolean))];
      for (const candidate of candidates) {
        if (discoveryId !== this.discoveryId) return false;
        try {
          const status = await this.connect(candidate, discoveryId);
          return discoveryId === this.discoveryId ? status : false;
        } catch (error) {
          if (discoveryId !== this.discoveryId) return false;
          if (error.status === 401) this.boundElsewhere = true;
        }
      }
      if (discoveryId !== this.discoveryId) return false;
      this.setConnectionState(false);
      $("deviceState").textContent = this.boundElsewhere
        ? "Gefunden, aber mit einem anderen Browser gekoppelt."
        : "Rahmen nicht gefunden.";
      return false;
    },
    async exchangeBle(packet, messageType) {
      if (!this.bleUpload || !this.bleControl || !this.bleStatus) {
        throw new Error("Bluetooth ist nicht sicher verbunden.");
      }
      let abortResponseWait;
      const responsePromise = new Promise((resolve, reject) => {
        const cleanup = () => {
          window.clearTimeout(timeout);
          this.bleStatus.removeEventListener("characteristicvaluechanged", onStatus);
        };
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error("Keine IRSC-Bestätigung vom Bilderrahmen erhalten."));
        }, messageType === 3 ? 30000 : 15000);
        const onStatus = (event) => {
          cleanup();
          const value = event.target.value;
          resolve(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
        };
        abortResponseWait = () => {
          cleanup();
          reject(new Error("Bluetooth-Übertragung fehlgeschlagen."));
        };
        this.bleStatus.addEventListener("characteristicvaluechanged", onStatus);
      });
      try {
        if (messageType === 1) {
          for (let offset = 0; offset < packet.length; offset += 180) {
            await this.bleUpload.writeValue(packet.slice(offset, offset + 180));
          }
        } else {
          await this.bleControl.writeValue(packet);
        }
      } catch (error) {
        abortResponseWait();
        await responsePromise.catch(() => {});
        throw error;
      }
      return responsePromise;
    },
    async sendSecure(type, value) {
      const operation = this.secureQueue.then(() => this.performSecure(type, value));
      this.secureQueue = operation.catch(() => {});
      return operation;
    },
    async performSecure(type, value) {
      const address = this.base || this.normalizeAddress($("deviceAddress").value);
      const session = await SECURE_STORE.get(address);
      if (!session) throw new Error("Dieses Gerät ist in diesem Browser noch nicht sicher gekoppelt.");
      this.session = session;
      const counter = await SECURE_STORE.nextCounter(address);
      const payload = value instanceof Uint8Array ? value : new TextEncoder().encode(JSON.stringify(value));
      const packet = await IRSC_PROTOCOL.encode({
        key: session.clientToDevice,
        noncePrefix: session.clientNoncePrefix,
        type,
        counter,
        payload,
      });
      let encryptedReply;
      if (this.bleUpload && this.bleControl) {
        encryptedReply = await this.exchangeBle(packet, type);
      } else {
        let response;
        // Als Datei-Upload: Der Webserver des ESP32 schneidet rohe Binärdaten am ersten Nullbyte ab.
        const body = new FormData();
        body.append("packet", new Blob([packet]));
        try {
          response = await this.probe(`${address}/api/secure`, {
            method: "POST",
            body,
            timeoutMs: 30000,
          });
        } catch (error) {
          throw new Error(`Keine Verbindung zum Bilderrahmen: ${error.message}`);
        }
        if (!response.ok) throw new Error(await this.parseResponseError(response) || `Gerät antwortet mit HTTP ${response.status}.`);
        encryptedReply = new Uint8Array(await response.arrayBuffer());
      }
      const latestSession = await SECURE_STORE.get(address);
      const reply = await IRSC_PROTOCOL.decode({
        packet: encryptedReply,
        key: latestSession.deviceToClient,
        noncePrefix: latestSession.deviceNoncePrefix,
        lastCounter: BigInt(latestSession.responseCounter || "0"),
      });
      await SECURE_STORE.setResponseCounter(address, reply.counter);
      const result = JSON.parse(new TextDecoder().decode(reply.payload));
      if (result.error) {
        const error = new Error(SECURE_ERROR_HELP[result.error] || "Sichere Geräteanfrage fehlgeschlagen.");
        error.code = result.error;
        throw error;
      }
      return result;
    },
    async setPower(enabled) {
      if (!this.base || !this.session) throw new Error("Verbinde zuerst deinen Rahmen.");
      const result = await this.sendSecure(2, { command: "display", on: enabled });
      STATE.powerOn = result.displayOn === true;
      this.setConnectionState(true);
      showMessage(enabled ? "Bilderrahmen eingeschaltet." : "Bilderrahmen in den Ruhemodus versetzt.", true);
    },
    async setBrightness(value) {
      if (!this.base || !this.session) throw new Error("Verbinde zuerst deinen Rahmen.");
      await this.sendSecure(2, { command: "settings", settings: { brightness: Number(value) } });
    },
    async upload(frames = STATE.frames) {
      $("transferStatus").textContent = "Wird gesendet …";
      $("transferStatus").dataset.state = "sending";
      await this.sendSecure(2, {
        command: "settings",
        settings: {
          brightness: Number($("hubBrightness").value),
          delay: Number($("speedSlider").value),
        },
      });
      await this.sendSecure(1, new Uint8Array(await PXF_PROTOCOL.encode(frames).arrayBuffer()));
      STATE.deviceErrorCode = "";
      $("transferStatus").textContent = "Auf dem Rahmen";
      $("transferStatus").dataset.state = "success";
      this.setConnectionState(true);
      showMessage("Dein Motiv ist auf dem Rahmen.", true);
    },
    async test() {
      await this.sendSecure(2, { command: "test" });
      showMessage("LED-Test gestartet.", true);
    },
    async scanWifi() {
      const candidates = [...new Set([
        $("deviceAddress").value.trim(),
        localStorage.getItem(CONFIG.deviceKey),
        SETUP_ADDRESS,
      ].filter(Boolean))];
      let lastError;
      for (const candidate of candidates) {
        const base = this.normalizeAddress(candidate);
        for (const endpoint of ["/wifi-scan", "/api/wifi-scan"]) {
          try {
            const response = await this.probe(`${base}${endpoint}`);
            if (!response.ok) throw new Error(`WLAN-Suche antwortet mit HTTP ${response.status}.`);
            const data = await response.json();
            if (data.error) throw new Error(data.error);
            $("wifiNetworks").replaceChildren(...(data.networks || []).map((network) => new Option("", network.ssid)));
            return;
          } catch (error) {
            lastError = error;
          }
        }
      }
      throw lastError || new Error("Kein erreichbares Setup-Portal gefunden.");
    },
    async provisionWifi(ssid, password) {
      if (!ssid || ssid.length > 32 || password.length > 63 ||
          (password.length > 0 && password.length < 8)) {
        throw new Error("SSID oder WLAN-Passwort hat eine ungültige Länge.");
      }
      if (!this.bleUpload) throw new Error("Bluetooth ist nicht verbunden.");
      await this.sendSecure(3, { command: "wifi", ssid, password });
      $("wifiPassword").value = "";
      // Nach dem Neustart ist der Rahmen im Heimnetz unter seinem Namen erreichbar, nicht mehr unter der Setup-Adresse.
      if (this.deviceUrl() === SETUP_ADDRESS) {
        await SECURE_STORE.move(SETUP_ADDRESS, HOME_ADDRESS);
        this.base = HOME_ADDRESS;
        $("deviceAddress").value = HOME_ADDRESS;
        localStorage.setItem(CONFIG.deviceKey, HOME_ADDRESS);
      }
    },
    async connectBluetooth() {
      if (!navigator.bluetooth) throw new Error("Dieser Browser kann kein Bluetooth. Nutze Chrome oder Edge am Computer oder auf Android.");
      if (!this.session) await this.loadSession(this.normalizeAddress($("deviceAddress").value));
      if (!this.session) throw new Error("Kopple den Rahmen zuerst über „Rahmen verbinden“.");
      const device = await navigator.bluetooth.requestDevice({
        filters: [{ namePrefix: "Ironoo" }],
        optionalServices: [BLE_CONFIG.service],
      });
      const server = await device.gatt.connect();
      device.addEventListener("gattserverdisconnected", () => {
        this.bleUpload = null;
        this.bleControl = null;
        this.bleStatus = null;
        $("deviceState").textContent = "Bluetooth getrennt";
        this.setConnectionState(false);
      }, { once: true });
      try {
        const service = await server.getPrimaryService(BLE_CONFIG.service);
        this.bleUpload = await service.getCharacteristic(BLE_CONFIG.upload);
        this.bleControl = await service.getCharacteristic(BLE_CONFIG.control);
        this.bleStatus = await service.getCharacteristic(BLE_CONFIG.status);
        await this.bleStatus.startNotifications();
      } catch (error) {
        if (server.connected) server.disconnect();
        this.bleUpload = null;
        this.bleControl = null;
        this.bleStatus = null;
        throw error;
      }
      this.bleDevice = device;
      this.base = this.base || this.normalizeAddress($("deviceAddress").value);
      $("deviceState").textContent = "Über Bluetooth verbunden und verschlüsselt.";
      STATE.deviceErrorCode = "";
      this.setConnectionState(true);
    },
  };

  // Aktualisiert Status, Miniaturleiste und CSS-Overlays gezielt statt die ganze Oberfläche neu zu bauen.
  const UI_RENDER = {
    meta() {
      $("metaInfo").textContent = `64 × 64 Pixel · ${STATE.frames.length} Bild${STATE.frames.length === 1 ? "" : "er"} · ${(PIXEL_COUNT * 3).toLocaleString("de-DE")} Bytes/Frame`;
      $("frameCount").textContent = String(STATE.frames.length);
    },
    strip() {
      const strip = $("frameStrip");
      strip.replaceChildren();
      STATE.frames.forEach((frame, index) => {
        const button = document.createElement("button");
        button.type = "button"; button.draggable = true; button.className = `frame-thumb${index === STATE.frameIndex ? " active" : ""}`;
        button.setAttribute("aria-label", `Frame ${index + 1} auswählen`);
        let thumb = thumbnailCache.get(frame);
        if (!thumb) {
          thumb = document.createElement("canvas");
          thumb.width = CONFIG.width; thumb.height = CONFIG.height;
          const thumbContext = thumb.getContext("2d");
          const image = thumbContext.createImageData(CONFIG.width, CONFIG.height);
          frame.forEach((hex, pixelIndex) => {
            const [red, green, blue] = COLOR_ENGINE.rgb(hex);
            image.data.set([red, green, blue, 255], pixelIndex * 4);
          });
          thumbContext.putImageData(image, 0, 0);
          thumbnailCache.set(frame, thumb);
        }
        const number = document.createElement("span");
        number.textContent = String(index + 1);
        button.append(thumb, number);
        button.addEventListener("click", () => {
          markLocalChanges();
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
    onion() {
      const image = onionContext.createImageData(CONFIG.width, CONFIG.height);
      if (STATE.onionSkin && !STATE.playing && STATE.frameIndex > 0) {
        const current = STATE.frames[STATE.frameIndex];
        const previous = STATE.frames[STATE.frameIndex - 1];
        previous.forEach((color, index) => {
          if (current[index] === CONFIG.defaultColor && color !== CONFIG.defaultColor) {
            const [red, green, blue] = COLOR_ENGINE.rgb(color);
            image.data.set([red, green, blue, 58], index * 4);
          }
        });
      }
      onionContext.putImageData(image, 0, 0);
    },
    onionPixel(index) {
      const image = onionContext.createImageData(1, 1);
      if (STATE.onionSkin && !STATE.playing && STATE.frameIndex > 0) {
        const current = STATE.frames[STATE.frameIndex][index];
        const previous = STATE.frames[STATE.frameIndex - 1][index];
        if (current === CONFIG.defaultColor && previous !== CONFIG.defaultColor) {
          const [red, green, blue] = COLOR_ENGINE.rgb(previous);
          image.data.set([red, green, blue, 58]);
        }
      }
      onionContext.putImageData(image, index % CONFIG.width, Math.floor(index / CONFIG.width));
    },
    presets() {
      document.querySelectorAll("[data-template]").forEach((button) => {
        const thumb = button.querySelector("canvas");
        const image = thumb.getContext("2d").createImageData(CONFIG.width, CONFIG.height);
        makeTemplate(button.dataset.template).forEach((hex, index) => {
          const [red, green, blue] = COLOR_ENGINE.rgb(hex);
          image.data.set([red, green, blue, 255], index * 4);
        });
        thumb.getContext("2d").putImageData(image, 0, 0);
      });
    },
  };

  function updateMetaInfo() { UI_RENDER.meta(); }
  function renderFrameStrip() { UI_RENDER.strip(); }

  // Eingebaute 64x64 Pixel-Art-Motive werden aus einem 32x32-Pixelraster aufgebaut.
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
        const smile = Math.round((phase === 3 ? 21 : 22) - 0.045 * (x - 16) ** 2);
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
    } else if (name === "lightning") {
      const rows = [
        [5, 18, 22], [6, 16, 22], [7, 14, 21], [8, 12, 21],
        [9, 10, 20], [10, 8, 20], [11, 6, 19], [12, 4, 19],
        [13, 3, 18], [14, 2, 17], [15, 1, 16], [16, 0, 15],
        [17, 8, 15], [18, 8, 15], [19, 8, 14], [20, 7, 14],
        [21, 7, 13], [22, 7, 12], [23, 6, 12], [24, 6, 11],
        [25, 6, 10], [26, 5, 9],
      ];
      rows.forEach(([y, left, right]) => {
        for (let x = left; x <= right; x += 1) put(x, y, phase === 2 ? "#fff08a" : "#ffcf45");
      });
      put(18 + (phase % 2), 8, "#fff08a");
    } else if (name === "controller") {
      rect(5, 10, 22, 13, "#8deaff");
      rect(7, 9, 18, 15, "#1c2a3c");
      rect(11, 13, 2, 7, "#e6f4ff"); rect(8, 16, 8, 2, "#e6f4ff");
      put(21, 14, "#ff5473"); put(24, 17, "#ffbf3f");
      put(20, 19, "#32d6a0"); put(24, 12, "#b58aff");
      put(5, 12, "#8deaff"); put(26, 12, "#8deaff");
    } else if (name === "star") {
      const points = [[16, 2], [19, 11], [29, 11], [21, 17], [24, 28],
        [16, 22], [8, 28], [11, 17], [3, 11], [13, 11]];
      const inside = (x, y) => {
        let hit = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
            const [xi, yi] = points[i];
            const [xj, yj] = points[j];
            if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
        }
        return hit;
      };
      for (let y = 2; y < 30; y += 1) {
        for (let x = 2; x < 30; x += 1) {
            if (inside(x + 0.5, y + 0.5)) put(x, y, (x + y + phase) % 7 === 0 ? "#fff1a8" : "#ffd34f");
        }
      }
    }
    return frame;
  }

  function loadTemplate(name, vibrate = true) {
    if (!["heart", "pacman", "rainbow", "smiley", "fire", "lightning", "controller", "star"].includes(name)) return;
    markLocalChanges();
    stopAnimation();
    STATE.sourceImage = null;
    $("cropControl").classList.add("hidden");
    STATE.frames = Array.from({ length: 4 }, (_, phase) => makeTemplate(name, phase));
    STATE.frameIndex = 0;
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
      const thumbs = [...$("frameStrip").children];
      thumbs.forEach((thumb, index) => thumb.classList.toggle("active", index === STATE.frameIndex));
    }
    STATE.animationFrame = requestAnimationFrame(animationLoop);
  }
  function stopAnimation() {
    STATE.playing = false;
    cancelAnimationFrame(STATE.animationFrame);
    STATE.lastFrameTime = 0;
    UI_RENDER.onion();
    $("btnPlay").innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 12 7-12 7V5Z"/></svg>Abspielen';
    $("btnPlay").setAttribute("aria-pressed", "false");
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

  // Der Rahmen (oder das angetippte Galeriebild) gleitet beim Seitenwechsel an seinen neuen Platz.
  function navigateTo(page, animate = true, source = null) {
    if (animate && page === $("appMain").dataset.activePage) return;
    const changePage = () => {
      if (source) source.style.viewTransitionName = "";
      document.querySelectorAll("[data-page]").forEach((panel) => { panel.hidden = panel.dataset.page !== page; });
      document.querySelectorAll("[data-page-tab]").forEach((tab) => {
        const active = tab.dataset.pageTab === page;
        tab.classList.toggle("active", active);
        if (active) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      });
      $("appMain").dataset.activePage = page;
      window.scrollTo(0, 0);
    };
    if (animate) haptic(8);
    if (!animate || !document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      changePage();
      return;
    }
    if (source) source.style.viewTransitionName = "frame";
    document.startViewTransition(changePage).ready.catch(() => {});
  }

  document.querySelectorAll("[data-page-tab]").forEach((tab) => {
    tab.addEventListener("click", () => navigateTo(tab.dataset.pageTab));
  });
  document.querySelectorAll("[data-open-studio]").forEach((button) => {
    button.addEventListener("click", () => navigateTo("studio"));
  });

  const systemThemeQuery = window.matchMedia("(prefers-color-scheme: light)");
  function setTheme(preference, persist = true) {
    if (!["dark", "light", "system"].includes(preference)) preference = "dark";
    const light = preference === "light" || (preference === "system" && systemThemeQuery.matches);
    document.documentElement.dataset.theme = light ? "light" : "dark";
    $("themePreference").value = preference;
    document.querySelector('meta[name="theme-color"]').content = light ? "#f5f5f7" : "#000000";
    document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content = light ? "default" : "black-translucent";
    if (persist) localStorage.setItem(THEME_KEY, preference);
  }
  $("themePreference").addEventListener("change", () => setTheme($("themePreference").value));
  const onSystemThemeChange = () => {
    if ((localStorage.getItem(THEME_KEY) || "system") === "system") setTheme("system", false);
  };
  if (systemThemeQuery.addEventListener) systemThemeQuery.addEventListener("change", onSystemThemeChange);
  else systemThemeQuery.addListener(onSystemThemeChange);
  setTheme(localStorage.getItem(THEME_KEY) || "system", false);

  function updateSecurityInfo() {
    const status = $("securityContextState");
    const help = $("securityContextHelp");
    const isHttps = location.protocol === "https:";
    const isLocalPreview = window.isSecureContext && location.protocol === "http:";
    status.dataset.state = isHttps ? "secure" : isLocalPreview ? "local" : "insecure";
    status.textContent = isHttps ? "Website über HTTPS verschlüsselt" : isLocalPreview ? "Lokale Vorschau (localhost)" : "Website-Verbindung nicht verschlüsselt";
    help.textContent = isHttps
      ? "Zum Rahmen läuft die Verbindung über HTTP im Heimnetz. Die Inhalte sind trotzdem verschlüsselt."
      : isLocalPreview
        ? "localhost wird für Entwicklung als sicherer Kontext behandelt. Eine veröffentlichte Website sollte immer HTTPS verwenden."
        : "Öffne die Website nur über HTTPS und sende keine vertraulichen Daten über eine unverschlüsselte Verbindung.";
  }
  updateSecurityInfo();

  let installPromptEvent = null;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPromptEvent = event;
    $("btnInstallApp").hidden = false;
    $("installHelp").textContent = "Installiere Ironoo für den schnellen Vollbild-Start.";
  });
  $("btnInstallApp").addEventListener("click", async () => {
    if (!installPromptEvent) return;
    installPromptEvent.prompt();
    await installPromptEvent.userChoice;
    installPromptEvent = null;
    $("btnInstallApp").hidden = true;
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./service-worker.js").catch((error) => {
      console.error("Service Worker konnte nicht registriert werden:", error);
    });
  }
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches) {
    $("installHelp").textContent = "iOS: Teilen öffnen und „Zum Home-Bildschirm“ wählen.";
  }

  function updateHubBrightnessLabel() {
    const value = Number($("hubBrightness").value);
    $("hubBrightnessLabel").textContent = `${Math.round(value / 255 * 100)} %`;
    updateRangeFill($("hubBrightness"));
  }

  $("hubBrightness").addEventListener("input", () => {
    updateHubBrightnessLabel();
    window.clearTimeout(STATE.hubBrightnessTimer);
    if (!FRAME_API.base) return;
    STATE.hubBrightnessTimer = window.setTimeout(async () => {
      try {
        await FRAME_API.setBrightness(Number($("hubBrightness").value));
      } catch (error) {
        console.error("Helligkeit konnte nicht übertragen werden:", error);
        showMessage(`Helligkeit nicht geändert: ${error.message}`);
      }
    }, 140);
  });
  $("btnHubPower").addEventListener("click", async () => {
    const button = $("btnHubPower");
    button.disabled = true;
    try {
      await FRAME_API.setPower(!STATE.powerOn);
    } catch (error) {
      console.error("Rahmen-Schaltung fehlgeschlagen:", error);
      showMessage(`Rahmen nicht geschaltet: ${error.message}`);
    } finally {
      button.disabled = !FRAME_API.base;
    }
  });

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

  function applyCanvasTransform() {
    const zoom = STATE.canvasZoom;
    const maxPanX = (canvasViewport.clientWidth * (zoom - 1)) / 2;
    const maxPanY = (canvasViewport.clientHeight * (zoom - 1)) / 2;
    STATE.canvasPanX = Math.max(-maxPanX, Math.min(maxPanX, STATE.canvasPanX));
    STATE.canvasPanY = Math.max(-maxPanY, Math.min(maxPanY, STATE.canvasPanY));
    canvasContent.style.transform = `translate(${STATE.canvasPanX}px, ${STATE.canvasPanY}px) scale(${zoom})`;
    canvasViewport.dataset.zoom = `${Math.round(zoom * 100)}%`;
  }

  function cancelCanvasAction(restore = false) {
    if (restore && STATE.strokeSnapshot) {
      STATE.frames[STATE.frameIndex] = STATE.strokeSnapshot.frame;
      STATE.undo = STATE.strokeSnapshot.undo;
      STATE.redo = STATE.strokeSnapshot.redo;
      EDITOR_TOOLS.syncHistory();
      COLOR_ENGINE.renderFrame();
      renderFrameStrip();
      updateMetaInfo();
    }
    if (restore && STATE.cropSnapshot) {
      $("cropX").value = STATE.cropSnapshot.x;
      $("cropY").value = STATE.cropSnapshot.y;
      updateCropLabels();
      IMAGE_PROC.schedule();
    }
    STATE.strokeSnapshot = null;
    STATE.cropSnapshot = null;
    STATE.drawing = false;
    STATE.cropDragging = false;
    STATE.pointerPosition = null;
    STATE.lastDrawPoint = null;
  }

  function beginCanvasAction(event) {
    const { x, y } = EDITOR_TOOLS.coordinates(event);
    if (STATE.cropMode && STATE.sourceImage) {
      STATE.cropDragging = true;
      STATE.pointerPosition = { x: event.clientX, y: event.clientY };
      STATE.cropSnapshot = { x: $("cropX").value, y: $("cropY").value };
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
    STATE.strokeSnapshot = {
      frame: STATE.frames[STATE.frameIndex].slice(),
      undo: STATE.undo.slice(),
      redo: STATE.redo.slice(),
    };
    EDITOR_TOOLS.remember();
    STATE.drawing = true;
    STATE.lastDrawPoint = { x, y };
    EDITOR_TOOLS.stroke(x, y);
  }

  function beginTouchGesture() {
    cancelCanvasAction(true);
    const points = [...STATE.touchPointers.entries()].slice(0, 2);
    if (points.length < 2) return;
    const [firstId, first] = points[0];
    const [secondId, second] = points[1];
    const center = {
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
    };
    STATE.touchGesture = {
      pointerIds: [firstId, secondId],
      startDistance: Math.max(1, Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)),
      startCenter: center,
      startZoom: STATE.canvasZoom,
      startPanX: STATE.canvasPanX,
      startPanY: STATE.canvasPanY,
      startedAt: Math.min(first.startedAt, second.startedAt),
      maxPointers: STATE.touchPointers.size,
      maxTravel: 0,
    };
  }

  function updateTouchGesture(event) {
    const point = STATE.touchPointers.get(event.pointerId);
    if (!point) return;
    point.clientX = event.clientX;
    point.clientY = event.clientY;
    const travel = Math.hypot(point.clientX - point.startX, point.clientY - point.startY);
    if (STATE.touchGesture) {
      STATE.touchGesture.maxTravel = Math.max(STATE.touchGesture.maxTravel, travel);
      if (STATE.touchPointers.size >= 2) {
        const [first, second] = STATE.touchGesture.pointerIds.map((id) => STATE.touchPointers.get(id));
        if (!first || !second) return;
        const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
        const centerX = (first.clientX + second.clientX) / 2;
        const centerY = (first.clientY + second.clientY) / 2;
        STATE.canvasZoom = Math.max(1, Math.min(3, STATE.touchGesture.startZoom * distance / STATE.touchGesture.startDistance));
        STATE.canvasPanX = STATE.touchGesture.startPanX + centerX - STATE.touchGesture.startCenter.x;
        STATE.canvasPanY = STATE.touchGesture.startPanY + centerY - STATE.touchGesture.startCenter.y;
        applyCanvasTransform();
      }
      return;
    }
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
  }

  function finishPointer(event, canceled = false) {
    const wasTouch = STATE.touchPointers.has(event.pointerId);
    if (wasTouch) STATE.touchPointers.delete(event.pointerId);
    if (canceled) {
      STATE.touchPointers.clear();
      STATE.touchGesture = null;
      cancelCanvasAction(true);
      return;
    }
    if (STATE.touchGesture) {
      if (STATE.touchPointers.size === 0) {
        const gesture = STATE.touchGesture;
        const duration = performance.now() - gesture.startedAt;
        if (gesture.maxTravel < 12 && duration < 360) {
          if (gesture.maxPointers === 2) EDITOR_TOOLS.undo();
          else if (gesture.maxPointers === 3) EDITOR_TOOLS.redo();
          if (gesture.maxPointers === 2 || gesture.maxPointers === 3) haptic(12);
        }
        STATE.touchGesture = null;
      }
      return;
    }
    if (wasTouch || event.pointerType !== "touch") {
      cancelCanvasAction(false);
      renderFrameStrip();
      updateMetaInfo();
    }
  }

  // Browser können mehrere Stift-/Mauspositionen in einem Ereignis liefern.
  function paintSamples(event) {
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) {
      const { x, y } = EDITOR_TOOLS.coordinates(sample);
      EDITOR_TOOLS.stroke(x, y);
    }
  }

  // Ein Finger malt; ab zwei aktiven Fingern wird die Arbeitsfläche navigiert.
  canvasViewport.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    if (event.pointerType === "mouse" && event.button !== 0) return;
    canvasViewport.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      const now = performance.now();
      STATE.touchPointers.set(event.pointerId, {
        clientX: event.clientX,
        clientY: event.clientY,
        startX: event.clientX,
        startY: event.clientY,
        startedAt: now,
      });
      if (STATE.touchPointers.size >= 2) {
        if (!STATE.touchGesture) beginTouchGesture();
        else STATE.touchGesture.maxPointers = Math.max(STATE.touchGesture.maxPointers, STATE.touchPointers.size);
        return;
      }
    }
    if (!STATE.touchGesture) beginCanvasAction(event);
  });
  canvasViewport.addEventListener("pointermove", (event) => {
    if (STATE.touchPointers.has(event.pointerId)) {
      updateTouchGesture(event);
      if (!STATE.touchGesture && STATE.drawing) paintSamples(event);
      return;
    }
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
      paintSamples(event);
    }
  });
  canvasViewport.addEventListener("pointerup", (event) => finishPointer(event));
  canvasViewport.addEventListener("pointercancel", (event) => finishPointer(event, true));
  canvasViewport.addEventListener("lostpointercapture", (event) => {
    if (STATE.touchPointers.has(event.pointerId) || STATE.drawing || STATE.cropDragging) finishPointer(event, true);
  });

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
  $("btnOnionSkin").addEventListener("click", (event) => {
    STATE.onionSkin = !STATE.onionSkin;
    event.currentTarget.classList.toggle("active", STATE.onionSkin);
    event.currentTarget.setAttribute("aria-pressed", String(STATE.onionSkin));
    event.currentTarget.setAttribute("aria-label", STATE.onionSkin ? "Onion Skinning deaktivieren" : "Onion Skinning aktivieren");
    UI_RENDER.onion();
    haptic();
  });
  $("btnCanvasReset").addEventListener("click", () => {
    STATE.canvasZoom = 1;
    STATE.canvasPanX = 0;
    STATE.canvasPanY = 0;
    applyCanvasTransform();
    haptic();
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

  function useSourceImage(
    image,
    message,
    vibrate,
    background = "#ffffff",
    enhancement = { contrast: 100, sharpness: 0, mode: "pixel" },
  ) {
    STATE.sourceImage = image;
    STATE.sourceImageBackground = background;
    STATE.sourceEnhancement = enhancement;
    $("zoomSlider").value = "100"; $("cropX").value = "0"; $("cropY").value = "0";
    ["zoomSlider", "cropX", "cropY"].forEach((id) => updateRangeFill($(id)));
    document.querySelectorAll("[data-template]").forEach((button) => button.classList.remove("active"));
    $("cropControl").classList.remove("hidden");
    updateCropLabels(); IMAGE_PROC.process();
    if (message) showMessage(message, vibrate);
  }

  function renderUploadPreview() {
    if (!STATE.pendingImage) return;
    const original = $("uploadOriginal");
    const originalContext = original.getContext("2d");
    const source = STATE.pendingImage;
    const size = Math.min(source.naturalWidth, source.naturalHeight);
    originalContext.fillStyle = "#ffffff";
    originalContext.fillRect(0, 0, original.width, original.height);
    originalContext.drawImage(source, (source.naturalWidth - size) / 2,
      (source.naturalHeight - size) / 2, size, size, 0, 0, original.width, original.height);
    const contrast = Number($("uploadContrast").value);
    const sharpness = Number($("uploadSharpness").value);
    const colors = IMAGE_PROC.adjustPixels(
      IMAGE_PROC.readImage(STATE.pendingImage, "#ffffff", 1, 0, 0),
      { contrast, sharpness, mode: STATE.uploadMode },
    );
    const preview = $("uploadPreview");
    const previewContext = preview.getContext("2d");
    const image = previewContext.createImageData(CONFIG.width, CONFIG.height);
    colors.forEach((hex, index) => {
      const [red, green, blue] = COLOR_ENGINE.rgb(hex);
      image.data.set([red, green, blue, 255], index * 4);
    });
    previewContext.putImageData(image, 0, 0);
    preview.dataset.mode = STATE.uploadMode;
    $("uploadContrastLabel").textContent = `${contrast} %`;
    $("uploadSharpnessLabel").textContent = `${sharpness} %`;
  }

  function closeUploadDialog() {
    STATE.pendingImage = null;
    $("mediaInput").value = "";
    $("uploadDialog").close();
  }
  $("btnCancelUpload").addEventListener("click", closeUploadDialog);
  $("btnCloseUpload").addEventListener("click", closeUploadDialog);
  $("uploadDialog").addEventListener("close", () => {
    STATE.pendingImage = null;
    $("mediaInput").value = "";
  });
  document.querySelectorAll("[data-upload-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      STATE.uploadMode = button.dataset.uploadMode;
      document.querySelectorAll("[data-upload-mode]").forEach((modeButton) => {
        const active = modeButton === button;
        modeButton.classList.toggle("active", active);
        modeButton.setAttribute("aria-pressed", String(active));
      });
      renderUploadPreview();
      haptic();
    });
  });
  ["uploadContrast", "uploadSharpness"].forEach((id) => {
    $(id).addEventListener("input", renderUploadPreview);
  });
  $("btnApplyUpload").addEventListener("click", () => {
    if (!STATE.pendingImage) return;
    const image = STATE.pendingImage;
    const enhancement = {
      contrast: Number($("uploadContrast").value),
      sharpness: Number($("uploadSharpness").value),
      mode: STATE.uploadMode,
    };
    $("uploadDialog").close();
    STATE.pendingImage = null;
    useSourceImage(image, "Bild wurde mit deinen Smart-Upload-Einstellungen übernommen.", true, "#ffffff", enhancement);
  });

  function runBootSequence() {
    const token = ++STATE.bootToken;
    if (STATE.bootAnimationFrame) cancelAnimationFrame(STATE.bootAnimationFrame);
    window.clearTimeout(STATE.bootTimer);
    STATE.bootComplete = false;
    const overlay = $("bootOverlay");
    const bootCanvas = $("bootCanvas");
    const bootContext = bootCanvas.getContext("2d");
    const logo = $("ironooLogoArtwork");
    overlay.classList.remove("hidden", "booting-out");
    bootContext.clearRect(0, 0, bootCanvas.width, bootCanvas.height);

    if (!logo.complete || !logo.naturalWidth) {
      if (logo.complete) {
        overlay.classList.add("hidden");
        STATE.bootComplete = true;
        return;
      }
      logo.addEventListener("load", () => {
        if (token === STATE.bootToken) runBootSequence();
      }, { once: true });
      logo.addEventListener("error", () => {
        if (token !== STATE.bootToken) return;
        overlay.classList.add("hidden");
        STATE.bootComplete = true;
      }, { once: true });
      return;
    }

    bootContext.imageSmoothingEnabled = true;
    bootContext.imageSmoothingQuality = "high";
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const revealDuration = reducedMotion ? 180 : 900;
    const holdDuration = reducedMotion ? 120 : 250;
    const fadeDuration = reducedMotion ? 40 : 580;
    let startTime = 0;

    const drawFrame = (timestamp) => {
      if (token !== STATE.bootToken) return;
      if (!startTime) startTime = timestamp;
      const elapsed = timestamp - startTime;
      const progress = Math.min(1, elapsed / revealDuration);
      const eased = 1 - (1 - progress) ** 3;
      const logoSize = 34 + 30 * eased;
      bootContext.fillStyle = "#000000";
      bootContext.fillRect(0, 0, CONFIG.width, CONFIG.height);
      bootContext.globalAlpha = 0.25 + 0.75 * eased;
      bootContext.drawImage(
        logo,
        (CONFIG.width - logoSize) / 2,
        (CONFIG.height - logoSize) / 2,
        logoSize,
        logoSize,
      );
      bootContext.globalAlpha = 1;

      if (progress > 0.08 && progress < 0.96) {
        const scanY = 8 + ((progress - 0.08) / 0.88) * (CONFIG.height - 16);
        const scan = bootContext.createLinearGradient(0, 0, CONFIG.width, 0);
        scan.addColorStop(0, "rgba(0,216,255,0)");
        scan.addColorStop(0.5, "rgba(132,238,255,.7)");
        scan.addColorStop(1, "rgba(0,216,255,0)");
        bootContext.fillStyle = scan;
        bootContext.fillRect(0, scanY, CONFIG.width, 1);
      }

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
    const image = $("ironooLogoArtwork");
    const load = () => {
      useSourceImage(image, showToast ? "Originales Ironoo-Logo als 64 × 64 LED-Motiv geladen." : "", true, "#000000");
    };
    const fail = () => {
      console.error("Ironoo-Logo konnte nicht als Bild geladen werden.");
      if (showToast) showMessage("Die Ironoo-Logo-Demo konnte nicht geladen werden.");
    };
    if (image.complete) {
      if (image.naturalWidth) load();
      else fail();
      return;
    }
    image.addEventListener("load", load, { once: true });
    image.addEventListener("error", fail, { once: true });
  }

  $("btnLogoDemo").addEventListener("click", () => loadLogoDemo());

  // Upload erst nach der interaktiven Vorschau auf die Zeichenfläche übernehmen.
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
      STATE.pendingImage = image;
      STATE.uploadMode = "pixel";
      $("uploadContrast").value = "100";
      $("uploadSharpness").value = "20";
      updateRangeFill($("uploadContrast"));
      updateRangeFill($("uploadSharpness"));
      document.querySelectorAll("[data-upload-mode]").forEach((button) => {
        const active = button.dataset.uploadMode === "pixel";
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
      renderUploadPreview();
      $("uploadDialog").showModal();
      $("mediaInput").value = "";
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
    renderUploadPreview();
    haptic();
  }));
  $("brightnessSlider").addEventListener("input", () => {
    $("brightnessLabel").value = `${$("brightnessSlider").value} / 255`;
    $("brightnessLabel").textContent = $("brightnessLabel").value;
    POWER_CALC.schedule();
    IMAGE_PROC.schedule();
    renderUploadPreview();
  });
  $("contrastSlider").addEventListener("input", () => {
    $("contrastLabel").value = `${$("contrastSlider").value} %`;
    $("contrastLabel").textContent = $("contrastLabel").value;
    IMAGE_PROC.schedule();
    renderUploadPreview();
  });
  $("glowSlider").addEventListener("input", () => {
    STATE.glowIntensity = Number($("glowSlider").value);
    $("glowLabel").value = `${STATE.glowIntensity} %`;
    $("glowLabel").textContent = $("glowLabel").value;
    $("frameBezel").style.setProperty("--glow-strength", String(STATE.glowIntensity / 100));
    COLOR_ENGINE.renderGlow();
  });
  $("speedSlider").addEventListener("input", () => {
    const milliseconds = Number($("speedSlider").value);
    $("speedLabel").value = `${(1000 / milliseconds).toFixed(1)} FPS · ${milliseconds} ms`;
    $("speedLabel").textContent = $("speedLabel").value;
    markLocalChanges();
  });

  // Frame-Leiste verwaltet Einzelbilder; vorhandene Frames bleiben unabhängig editierbar.
  $("btnAddFrame").addEventListener("click", () => {
    if (STATE.frames.length >= CONFIG.frameLimit) return showMessage("Maximale PXF-Framezahl erreicht.");
    markLocalChanges();
    STATE.frames.splice(STATE.frameIndex + 1, 0, Array(PIXEL_COUNT).fill(CONFIG.defaultColor));
    STATE.frameIndex += 1; EDITOR_TOOLS.clearHistory();
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
  });
  $("btnDuplicateFrame").addEventListener("click", () => {
    if (STATE.frames.length >= CONFIG.frameLimit) return showMessage("Maximale PXF-Framezahl erreicht.");
    markLocalChanges();
    STATE.frames.splice(STATE.frameIndex + 1, 0, STATE.frames[STATE.frameIndex].slice());
    STATE.frameIndex += 1; EDITOR_TOOLS.clearHistory();
    UI_RENDER.strip(); UI_RENDER.meta(); COLOR_ENGINE.renderFrame();
    showMessage("Frame kopiert.");
  });
  $("btnDeleteFrame").addEventListener("click", () => {
    markLocalChanges();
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
      event.currentTarget.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM15 5h3v14h-3z"/></svg>Pause';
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
  async function sendFrames(frames = STATE.frames, sourceButton = null) {
    if (STATE.transferBusy) return;
    if (document.documentElement.dataset.frame !== "ready") {
      PAIRING.open(() => sendFrames(frames, sourceButton));
      return;
    }
    STATE.transferBusy = true;
    const revision = STATE.revision;
    const snapshot = frames.map((frame) => frame.slice());
    const button = $("btnUploadFrame");
    button.disabled = true;
    const label = button.querySelector("span");
    button.classList.remove("is-success");
    button.classList.add("is-sending");
    button.querySelector(".icon").innerHTML = '<path d="M7 17 17 7M7 7h10v10"/>';
    label.textContent = "Übertrage …";
    if (sourceButton) {
      sourceButton.disabled = true;
      sourceButton.classList.remove("is-success");
      sourceButton.classList.add("is-sending");
      sourceButton.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';
    }
    try {
      await FRAME_API.upload(snapshot);
      if (STATE.revision === revision) {
        button.classList.add("is-success");
        button.querySelector(".icon").innerHTML = '<path d="m5 12 4 4L19 6"/>';
        label.textContent = "Gesendet";
      } else {
        $("transferStatus").textContent = "Gesendet. Neue Änderungen fehlen noch.";
        $("transferStatus").dataset.state = "";
      }
      if (sourceButton) {
        sourceButton.classList.remove("is-sending");
        sourceButton.classList.add("is-success");
        sourceButton.title = "Gesendet";
        sourceButton.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
      }
    }
    catch (error) {
      $("transferStatus").textContent = error.message;
      $("transferStatus").dataset.state = "error";
      if (sourceButton) {
        sourceButton.classList.remove("is-sending");
        sourceButton.title = "Erneut versuchen";
        sourceButton.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M7 7h10v10"/></svg>';
      }
      button.querySelector(".icon").innerHTML = '<path d="M7 17 17 7M7 7h10v10"/>';
      FRAME_API.setConnectionState(Boolean(error.status));
      console.error("Übertragung fehlgeschlagen:", error);
      showMessage(`Übertragung fehlgeschlagen: ${error.message}`);
    } finally {
      button.disabled = false;
      button.classList.remove("is-sending");
      if (!button.classList.contains("is-success")) label.textContent = "Auf Rahmen senden";
      if (sourceButton) sourceButton.disabled = false;
      STATE.transferBusy = false;
    }
  }
  $("btnUploadFrame").addEventListener("click", () => sendFrames());
  $("deviceAddress").value = localStorage.getItem(CONFIG.deviceKey) || HOME_ADDRESS;

  // Kopplungs-Assistent: suchen, QR scannen, PIN eingeben. Jeder Schritt startet den nächsten selbst.
  const PAIRING = {
    dialog: $("pairDialog"),
    run: 0, // Jeder neue Schritt macht noch laufende ältere ungültig.
    afterwards: null,
    stream: null,
    async open(afterwards = null) {
      this.afterwards = afterwards;
      if (!this.dialog.open) this.dialog.showModal();
      await this.find();
    },
    show(step) {
      this.stopCamera();
      this.dialog.dataset.step = step;
      this.dialog.querySelectorAll("[data-pair-step]").forEach((section) => { section.hidden = section.dataset.pairStep !== step; });
      const position = Math.max(0, ["find", "scan", "pin", "wifi", "done"].indexOf(step));
      this.dialog.querySelectorAll("[data-progress]").forEach((item, index) => {
        item.classList.toggle("complete", index < position);
        if (index === position) item.setAttribute("aria-current", "step");
        else item.removeAttribute("aria-current");
      });
      this.dialog.querySelector(`[data-pair-step="${step}"] h3`).focus({ preventScroll: true });
      return ++this.run;
    },
    async find() {
      const run = this.show("find");
      const permission = await localNetworkPermission();
      $("pairAllowHint").hidden = permission !== "prompt";
      const status = await FRAME_API.checkConnection();
      if (run !== this.run) return;
      if (status) {
        if (status.paired) this.finish(status);
        else if (FRAME_API.pairingIdentity) this.askPin();
        else this.scan();
        return;
      }
      if (FRAME_API.boundElsewhere) { this.show("bound"); return; }
      const denied = await localNetworkPermission() === "denied";
      const blocked = permission === "unsupported" && location.protocol === "https:";
      $("pairMissingReason").hidden = !denied && !blocked;
      $("pairChecklist").hidden = denied || blocked;
      $("pairMissingReason").textContent = denied
        ? "Dein Browser blockiert den Zugriff aufs lokale Netzwerk. Tippe links neben der Adresszeile auf das Symbol, erlaube „Lokales Netzwerk“ und suche nochmal."
        : "Dieser Browser lässt Webseiten nicht auf Geräte im Heimnetz zugreifen. Öffne Ironoo in einem aktuellen Chrome oder Edge am Computer oder auf Android.";
      this.missing("Kein Rahmen gefunden");
    },
    missing(title) {
      this.show("missing");
      this.dialog.querySelector('[data-pair-step="missing"] h3').textContent = title;
    },
    async scan() {
      const run = this.show("scan");
      const status = $("pairQrStatus");
      const video = $("pairQrVideo");
      status.textContent = "Kamera startet …";
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (run !== this.run) { stream.getTracks().forEach((track) => track.stop()); return; }
        this.stream = stream;
        video.srcObject = stream;
        await video.play();
      } catch (error) {
        if (run !== this.run) return;
        console.error("Kamera nicht verfügbar:", error);
        status.textContent = "Keine Kamera verfügbar oder nicht erlaubt. Fotografiere den QR-Code und wähle das Foto hier aus.";
        return;
      }
      status.textContent = "Der Rahmen zeigt den QR-Code im Wechsel mit der PIN.";
      const look = () => {
        if (run !== this.run) return;
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && this.read(video, video.videoWidth, video.videoHeight)) return;
        window.requestAnimationFrame(look);
      };
      look();
    },
    // Liest einen QR-Code aus Kamera- oder Fotobild und geht bei Erfolg zur PIN weiter.
    read(source, width, height) {
      const scale = Math.min(1, 1200 / Math.max(width, height));
      const image = document.createElement("canvas");
      image.width = Math.round(width * scale);
      image.height = Math.round(height * scale);
      const imageContext = image.getContext("2d", { willReadFrequently: true });
      imageContext.drawImage(source, 0, 0, image.width, image.height);
      const pixels = imageContext.getImageData(0, 0, image.width, image.height);
      const result = window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });
      if (!result) return false;
      try {
        FRAME_API.pairingIdentity = FRAME_API.parsePairingQr(result.data);
      } catch (error) {
        $("pairQrStatus").textContent = error.message;
        return false;
      }
      haptic(18);
      this.askPin();
      return true;
    },
    stopCamera() {
      if (this.stream) this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
      $("pairQrVideo").srcObject = null;
    },
    askPin() {
      this.show("pin");
      $("pairingCode").value = "";
      $("pairPinStatus").textContent = "";
      $("pairingCode").focus();
    },
    async submitPin() {
      const input = $("pairingCode");
      const run = ++this.run;
      input.disabled = true;
      $("pairPinStatus").textContent = "Wird gekoppelt …";
      try {
        const status = await FRAME_API.pair();
        if (run === this.run) this.finish(status);
      } catch (error) {
        console.error("Kopplung fehlgeschlagen:", error);
        if (run !== this.run) return;
        // Schlüssel ist gespeichert, nur die Statusabfrage danach schlug fehl.
        if (!FRAME_API.pairingIdentity) { this.find(); return; }
        input.disabled = false;
        input.value = "";
        input.focus();
        input.classList.remove("shake");
        void input.offsetWidth; // Startet die Animation auch beim zweiten Fehler neu.
        input.classList.add("shake");
        $("pairPinStatus").textContent = error instanceof SyntaxError || error.name === "ProtocolError"
          ? "Das hat nicht gepasst. Prüfe die PIN oder scanne den QR-Code neu." : error.message;
      } finally {
        input.disabled = false;
      }
    },
    finish(status) {
      if (status.network === "setup") { this.wifi(); return; }
      const run = this.show("done");
      this.drawCheck();
      haptic(18);
      $("pairDoneText").textContent = this.afterwards ? "Dein Motiv wird jetzt gesendet." : "Dein Rahmen ist startklar.";
      $("btnPairDone").hidden = Boolean(this.afterwards);
      if (!this.afterwards) return;
      window.setTimeout(() => {
        if (run !== this.run) return;
        const next = this.afterwards;
        this.dialog.close();
        next();
      }, 1100);
    },
    // Häkchen aus LED-Punkten, das in Schreibrichtung aufleuchtet.
    drawCheck() {
      const lit = [27, 37, 47, 57, 49, 41, 33, 25, 17];
      $("pixelCheck").replaceChildren(...Array.from({ length: 63 }, (_, index) => {
        const dot = document.createElement("i");
        const order = lit.indexOf(index);
        if (order >= 0) { dot.className = "on"; dot.style.setProperty("--n", order); }
        return dot;
      }));
    },
    wifi() {
      this.show("wifi");
      $("wifiStatus").textContent = navigator.bluetooth ? "" : "Dieser Browser kann kein Bluetooth. Nutze dafür Chrome oder Edge am Computer oder auf Android.";
      FRAME_API.scanWifi().catch(() => {}); // Nur Vorschläge, der Name lässt sich auch tippen.
    },
    async submitWifi() {
      const button = $("btnProvisionWifi");
      const run = this.run;
      button.disabled = true;
      try {
        if (!FRAME_API.bleUpload) await FRAME_API.connectBluetooth();
        $("wifiStatus").textContent = "Rahmen verbindet sich, das dauert bis zu 15 Sekunden …";
        await FRAME_API.provisionWifi($("wifiSsid").value.trim(), $("wifiPassword").value);
        if (run !== this.run) return;
        $("pairMissingReason").textContent = "WLAN gespeichert, der Rahmen startet neu. Verbinde dieses Gerät mit demselben WLAN und tippe dann auf „Nochmal suchen“.";
        $("pairMissingReason").hidden = false;
        $("pairChecklist").hidden = true;
        this.missing("Fast fertig");
      } catch (error) {
        $("wifiStatus").textContent = error.code === "SEC_ERR_01" ? "Der Rahmen kam nicht ins WLAN. Prüfe Name und Passwort."
          : error.name === "NotFoundError" ? "Kein Rahmen ausgewählt." : error.message;
      } finally {
        button.disabled = false;
      }
    },
  };

  PAIRING.dialog.addEventListener("close", () => {
    PAIRING.run += 1;
    PAIRING.afterwards = null;
    PAIRING.stopCamera();
    FRAME_API.pairingIdentity = null;
    $("wifiPassword").value = "";
  });
  ["btnAddDevice", "hubStatus", "btnFindDevice"].forEach((id) => $(id).addEventListener("click", () => PAIRING.open()));
  $("btnClosePair").addEventListener("click", () => PAIRING.dialog.close());
  $("btnPairDone").addEventListener("click", () => { PAIRING.dialog.close(); navigateTo("studio"); });
  $("btnRescan").addEventListener("click", () => PAIRING.scan());
  document.querySelectorAll("#btnPairRetry, [data-pair-retry]").forEach((button) => button.addEventListener("click", () => PAIRING.find()));
  $("addressForm").addEventListener("submit", (event) => { event.preventDefault(); PAIRING.find(); });
  $("pairingCode").addEventListener("input", (event) => {
    event.target.value = event.target.value.replace(/\D/g, "").slice(0, 4);
    if (event.target.value.length === 4) PAIRING.submitPin();
  });
  $("pairQrPhoto").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      const photo = await createImageBitmap(file);
      if (PAIRING.dialog.dataset.step !== "scan" || !PAIRING.dialog.open) return;
      $("pairQrStatus").textContent = "Auf dem Foto ist kein QR-Code zu erkennen. Geh näher ran und versuch es nochmal.";
      PAIRING.read(photo, photo.width, photo.height);
    } catch {
      $("pairQrStatus").textContent = "Das Foto konnte nicht geöffnet werden.";
    }
  });
  $("btnChangeWifi").addEventListener("click", () => {
    PAIRING.dialog.showModal();
    PAIRING.wifi();
  });
  $("wifiForm").addEventListener("submit", (event) => { event.preventDefault(); PAIRING.submitWifi(); });

  // Der QR-Code vom Rahmen öffnet diese Seite mit den Kopplungsdaten hinter dem #.
  function openPairingLink() {
    if (!location.hash.startsWith("#IR1.")) return;
    const link = location.hash;
    history.replaceState(history.state, "", location.pathname + location.search); // Geheimnis nicht im Verlauf lassen.
    try {
      const identity = FRAME_API.parsePairingQr(link);
      FRAME_API.pairingIdentity = identity;
      PAIRING.open();
    } catch (error) {
      showMessage(error.message);
    }
  }
  window.addEventListener("hashchange", openPairingLink);

  $("btnConnectBle").addEventListener("click", async () => {
    FRAME_API.cancelDiscovery();
    try {
      await FRAME_API.connectBluetooth();
      showMessage("Über Bluetooth verbunden.", true);
    } catch (error) {
      console.error("Bluetooth-Verbindung fehlgeschlagen:", error);
      if (error.name !== "NotFoundError") showMessage(error.message);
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
      if (file.size > CONFIG.maxGalleryImportBytes) {
        throw new Error("Die Galerie-Datei ist größer als 10 MB.");
      }
      const parsed = JSON.parse(await file.text());
      const items = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(items) || items.length > CONFIG.maxGalleryItems ||
          STATE.gallery.length + items.length > CONFIG.maxGalleryItems ||
          !items.every((item) => GALLERY_MGR.isItem(item))) {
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
    if (event.target.closest("input, textarea, select, [contenteditable]")) return;
    if (!(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) EDITOR_TOOLS.redo();
      else EDITOR_TOOLS.undo();
    } else if (event.key.toLowerCase() === "y") {
      event.preventDefault(); EDITOR_TOOLS.redo();
    }
  });

  installStudioTools({
    state: STATE, editor: EDITOR_TOOLS, colors: COLOR_ENGINE,
    strip: () => UI_RENDER.strip(), meta: () => UI_RENDER.meta(),
    setColor: setActiveColor, setTool, stop: stopAnimation, changed: markLocalChanges,
  });
  installStudioHelp();
  UI_RENDER.grid();
  UI_RENDER.presets();
  UI_RENDER.strip();
  UI_RENDER.meta();
  COLOR_ENGINE.renderFrame();
  GALLERY_MGR.load();
  // Ohne bekannten Rahmen nicht ungefragt im Heimnetz suchen, sonst erscheint sofort eine Browser-Abfrage.
  if (localStorage.getItem(CONFIG.deviceKey)) FRAME_API.checkConnection();
  $("brightnessLabel").textContent = `${$("brightnessSlider").value} / 255`;
  $("contrastLabel").textContent = `${$("contrastSlider").value} %`;
  $("speedLabel").textContent = `${(1000 / Number($("speedSlider").value)).toFixed(1)} FPS · ${$("speedSlider").value} ms`;
  $("glowLabel").textContent = `${STATE.glowIntensity} %`;
  updateHubBrightnessLabel();
  $("frameBezel").style.setProperty("--glow-strength", String(STATE.glowIntensity / 100));
  setActiveColor(STATE.activeColor, false);
  $("frameBezel").classList.add("glow");
  navigateTo("devices", false);

  // Das Ironoo-Logo dient nach der Einschaltanimation als direkt editierbares Startmotiv.
  loadLogoDemo(false);
  runBootSequence();
  openPairingLink();
})();
