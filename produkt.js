"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const clamp = (v) => Math.max(0, Math.min(1, v));
  const mix = (a, b, k) => a + (b - a) * k;

  // Näherung der Schwarzkörperfarbe, Ergebnis 0..1
  const kelvin = (k) => {
    const t = k / 100;
    return [
      1,
      clamp((99.47 * Math.log(t) - 161.12) / 255),
      t <= 19 ? 0 : clamp((138.52 * Math.log(t - 10) - 305.04) / 255),
    ];
  };

  // Eine Szene liefert pro Pixel (x, y) zur Zeit t die Farbe 0..1 in o.
  const WHITE = kelvin(4000);
  const scenes = {
    white(x, y, t, o) {
      const l = 1 - 0.32 * Math.hypot((x - 31.5) / 45, (y - 31.5) / 45);
      for (let i = 0; i < 3; i++) o[i] = WHITE[i] * l;
    },
    aurora(x, y, t, o) {
      const ridge = 53 + 4 * Math.sin(x * 0.16) + 2.5 * Math.sin(x * 0.37 + 1);
      if (y > ridge) { o[0] = 0.004; o[1] = 0.012; o[2] = 0.02; return; }
      let r = 0.01, g = 0.02, b = 0.07;
      for (let i = 0; i < 3; i++) {
        const base = 40 - i * 9 + 6 * Math.sin(x * 0.075 + t * 0.32 + i * 2.1) + 3 * Math.sin(x * 0.19 - t * 0.47 + i);
        const h = base - y;
        if (h < -3) continue;
        const ray = 0.62 + 0.38 * Math.sin(x * 0.55 + 2 * Math.sin(x * 0.13 + t * 0.4) + t * 0.6 + i * 1.7);
        const light = (h < 0 ? 1 + h / 3 : Math.exp(-h / (13 + i * 3))) * ray;
        const up = clamp(h / 26);
        r += light * mix(0.22, 0.05, up) * 0.85;
        g += light * mix(0.9, 0.25, up) * 0.85;
        b += light * mix(0.92, 0.8, up) * 0.85;
      }
      if (y < 34 && Math.abs(Math.sin(x * 12.99 + y * 78.23) * 43758.5) % 1 > 0.993) { r += 0.45; g += 0.45; b += 0.5; }
      o[0] = r; o[1] = g; o[2] = b;
    },
    amber(x, y, t, o) {
      const f = Math.sin(x * 0.085 + t * 0.25) + Math.sin(y * 0.11 - t * 0.21) + Math.sin((x + y) * 0.06 + t * 0.17) + Math.sin(Math.hypot(x - 40, y - 22) * 0.14 - t * 0.4);
      const line = Math.pow(0.5 + 0.5 * Math.cos(f * 7), 5);
      const l = 0.05 + 0.12 * (f + 4) / 8 + line * 0.9;
      o[0] = l; o[1] = l * (0.36 + 0.24 * line); o[2] = l * l * 0.06;
    },
    pulse(x, y, t, o) {
      const bar = x >> 2;
      o[0] = o[1] = o[2] = 0;
      if (x % 4 === 3) return;
      // 112 Schläge pro Minute, unter der Flacker-Grenze von 3 Hz
      const beat = Math.pow(1 - ((t * 112 / 60) % 1), 2);
      const wave = 0.5 + 0.5 * Math.sin(bar * 1.9 + t * 2.1) * Math.sin(bar * 0.7 - t * 1.3);
      const height = 5 + 30 * wave + 24 * beat * Math.exp(-bar / 4);
      const h = 63 - y;
      if (h > height) return;
      const k = clamp(h / 46), l = 0.45 + 0.55 * (h / height);
      o[0] = mix(0.03, 0.4, k) * l; o[1] = mix(0.24, 0.92, k) * l; o[2] = mix(0.78, 0.95, k) * l;
    },
    // Silberner Mond über blauem Wasser
    moon(x, y, t, o) {
      const horizon = 42;
      let glow, base;
      if (y < horizon) {
        const d = Math.hypot(x - 31.5, y - 19);
        const crater = Math.hypot(x - 28, y - 16) < 2.4 || Math.hypot(x - 35, y - 22) < 3.2 ? 0.76 : 1;
        glow = d < 9.5 ? crater : 0.5 * Math.exp(-(d - 9.5) / 6);
        base = 0.3 + 0.7 * Math.pow(y / horizon, 1.6);
      } else {
        const depth = y - horizon, wave = Math.sin(y * 2.1 + t * 1.4) * 2.2 + Math.sin(y * 0.9 - t);
        glow = 0.85 * clamp(1.4 - Math.abs(x - 31.5 + wave) / (5 + depth * 0.5)) * (y % 2 ? 1 : 0.4);
        base = 0.42 - depth * 0.012;
      }
      o[0] = mix(0.07 * base, 0.88, glow); o[1] = mix(0.42 * base, 0.95, glow); o[2] = mix(0.86 * base, 1, glow);
    },
  };

  /** LED-Matrix: Pixelwerte -> runde Dioden plus Streulicht in der Frontscheibe. */
  class Matrix {
    constructor(canvas, w, h, cssWidth) {
      Object.assign(this, { canvas, w, h, cssWidth });
      this.ctx = canvas.getContext("2d");
      this.source = document.createElement("canvas");
      this.source.width = w; this.source.height = h;
      this.sctx = this.source.getContext("2d");
      this.image = this.sctx.createImageData(w, h);
      this.rgb = new Float32Array(w * h * 3);
      this.resize();
    }
    resize() {
      // Ganze Gerätepixel pro Diode, sonst entsteht Moiré.
      const cell = Math.max(3, Math.floor(this.cssWidth() * dpr / this.w));
      if (cell === this.cell) return;
      this.cell = cell;
      this.canvas.width = this.w * cell; this.canvas.height = this.h * cell;
      this.canvas.style.width = `${this.w * cell / dpr}px`;
      this.canvas.style.height = `${this.h * cell / dpr}px`;
      const tile = (stops) => {
        const c = document.createElement("canvas");
        c.width = c.height = cell;
        const g = c.getContext("2d");
        const m = cell / 2, grad = g.createRadialGradient(m, m, 0, m, m, m * 1.05);
        for (const [at, color] of stops) grad.addColorStop(at, color);
        g.fillStyle = grad; g.fillRect(0, 0, cell, cell);
        return this.ctx.createPattern(c, "repeat");
      };
      this.lens = tile([[0, "#fff"], [0.52, "#f0f0f0"], [0.74, "#6a6a6a"], [1, "#0c0c0c"]]);
      this.off = tile([[0, "#111113"], [0.6, "#0b0b0d"], [0.8, "#030304"], [1, "#020203"]]);
    }
    fill(scene, t) {
      const o = [0, 0, 0];
      for (let y = 0, i = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
        scene(x, y, t, o);
        this.rgb[i++] = o[0]; this.rgb[i++] = o[1]; this.rgb[i++] = o[2];
      }
    }
    draw() {
      const { ctx, canvas, image, rgb } = this;
      for (let i = 0, p = 0; i < rgb.length; p++) {
        image.data[p++] = rgb[i++] * 255; image.data[p++] = rgb[i++] * 255; image.data[p++] = rgb[i++] * 255;
        image.data[p] = 255;
      }
      this.sctx.putImageData(image, 0, 0);
      const { width: W, height: H } = canvas;
      ctx.globalCompositeOperation = "source-over";
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.source, 0, 0, W, H);
      ctx.globalCompositeOperation = "multiply";
      ctx.fillStyle = this.lens; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = this.off; ctx.fillRect(0, 0, W, H);
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.2;
      ctx.drawImage(this.source, 0, 0, W, H);
      ctx.globalAlpha = 1;
    }
    spillTo(target) {
      const g = target.getContext("2d", { willReadFrequently: true });
      const { width: w, height: h } = target;
      g.clearRect(0, 0, w, h);
      g.imageSmoothingQuality = "high";
      g.drawImage(this.source, 0, 0, w, h);
      // Dunkle Pixel werfen kein Licht: Helligkeit wird zur Deckkraft.
      const px = g.getImageData(0, 0, w, h), d = px.data;
      for (let i = 0; i < d.length; i += 4) {
        const peak = Math.max(d[i], d[i + 1], d[i + 2], 1);
        for (let c = 0; c < 3; c++) d[i + c] *= 255 / peak;
        d[i + 3] = peak;
      }
      g.putImageData(px, 0, 0);
    }
  }

  const fit = (canvas) => {
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return canvas.getContext("2d");
  };
  const css = (r, g, b, a = 1) => `rgb(${clamp(r) * 255} ${clamp(g) * 255} ${clamp(b) * 255} / ${a})`;

  const page = () => document.documentElement.clientWidth;
  const sceneSize = () => Math.min(page() - 72, window.innerHeight * 0.62, 560);

  // Logo auf 64 × 64 verkleinert, Transparenz wird zu Schwarz
  const logo = new Image();
  let logoRgb = null;
  const readLogo = () => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.fillRect(0, 0, 64, 64);
    g.drawImage(logo, 130, 130, 340, 340, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data;
    logoRgb = Float32Array.from({ length: 4096 * 3 }, (_, i) => d[Math.floor(i / 3) * 4 + i % 3] / 255);
    start = time; dirty = true;
  };

  // ---------------------------------------------------------------- Auftakt
  const hero = new Matrix($("hero"), 64, 64, sceneSize);
  let start = 0;
  const drawHero = (t) => {
    if (!logoRgb) return hero.draw();
    // Zeilenweiser Aufbau wie beim Start der Firmware, danach wandert ein Lichtreflex
    const rows = paused ? 64 : (t - start) / 0.022;
    const sweep = ((t - start - 1.4) * 34) % 210 - 30;
    hero.fill((x, y, _, o) => {
      const i = (y * 64 + x) * 3, edge = y > rows ? 0 : 1 + 1.6 * Math.exp(-(rows - y) / 3);
      const l = edge * (0.92 + 0.5 * Math.exp(-(((x + y - sweep) / 9) ** 2)));
      for (let c = 0; c < 3; c++) o[c] = logoRgb[i + c] * l;
    }, t);
    hero.draw();
    hero.spillTo($("heroSpill"));
  };

  // ----------------------------------------------------------- Kamerafahrt
  const LENS = 256;
  const tile = (paint) => {
    const c = document.createElement("canvas");
    c.width = c.height = LENS;
    const g = c.getContext("2d");
    g.fillRect(0, 0, LENS, LENS);
    g.globalCompositeOperation = "lighter";
    paint((x, y, radius, stops) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, radius);
      for (const [at, color] of stops) grad.addColorStop(at, color);
      g.fillStyle = grad; g.fillRect(0, 0, LENS, LENS);
    });
    return c;
  };
  // Nah: drei Chips je LED. Fern: eine runde, gemischte Diode.
  const chips = tile((spot) => {
    ["255 0 0", "0 255 0", "0 0 255"].forEach((rgb, i) => spot(80 + i * 48, 128, 118,
      [[0, `rgb(${rgb})`], [0.16, `rgb(${rgb})`], [0.24, `rgb(${rgb} / .5)`], [0.6, `rgb(${rgb} / .12)`], [1, `rgb(${rgb} / 0)`]]));
  });
  const round = tile((spot) => spot(128, 128, 134, [[0, "#fff"], [0.52, "#f0f0f0"], [0.74, "#6a6a6a"], [1, "#0c0c0c"]]));
  const small = document.createElement("canvas");
  const film = document.createElement("canvas");
  film.width = film.height = 64;
  const filmCtx = film.getContext("2d"), filmImage = filmCtx.createImageData(64, 64), filmRgb = [0, 0, 0];

  const drawZoom = (t) => {
    const box = $("zoom").getBoundingClientRect(), canvas = $("zoomCanvas"), ctx = fit(canvas);
    const W = canvas.width, H = canvas.height, run = box.height - window.innerHeight;
    const p = run > 1 ? clamp(-box.top / run / 0.82) : 1;
    const ease = p * p * (3 - 2 * p);
    for (let y = 0, i = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      scenes.moon(x, y, t, filmRgb);
      for (let c = 0; c < 3; c++) filmImage.data[i++] = filmRgb[c] * 255;
      filmImage.data[i++] = 255;
    }
    filmCtx.putImageData(filmImage, 0, 0);

    const endCell = Math.min(W * 0.84, H * 0.64) / 64, startCell = Math.max(W, H) / 7;
    const cell = startCell * Math.pow(endCell / startCell, ease), size = cell * 64;
    // Startpunkt am Mondrand, Ziel ist die Bildmitte
    const fx = mix(39.5, 32, ease), fy = mix(24.5, 32, ease);
    const x0 = W / 2 - fx * cell, y0 = H * mix(0.46, 0.43, ease) - fy * cell;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, W, H);
    const pad = 11 * dpr;
    ctx.fillStyle = "#7f8b97"; ctx.beginPath(); ctx.roundRect(x0 - pad - 2 * dpr, y0 - pad - 2 * dpr, size + 2 * pad + 4 * dpr, size + 2 * pad + 4 * dpr, 14 * dpr); ctx.fill();
    ctx.fillStyle = "#0a0a0b"; ctx.beginPath(); ctx.roundRect(x0 - pad, y0 - pad, size + 2 * pad, size + 2 * pad, 12 * dpr); ctx.fill();
    ctx.save();
    ctx.beginPath(); ctx.rect(x0, y0, size, size); ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(film, x0, y0, size, size);
    ctx.globalCompositeOperation = "multiply";
    const mask = (image, alpha) => {
      if (alpha <= 0) return;
      let source = image;
      // Vorverkleinern, sonst flimmert das Raster bei kleinen Zellen
      if (cell < 64) {
        small.width = small.height = Math.max(4, Math.round(cell * 2));
        const g = small.getContext("2d");
        g.imageSmoothingQuality = "high"; g.drawImage(image, 0, 0, small.width, small.height);
        source = small;
      }
      const pattern = ctx.createPattern(source, "repeat"), k = cell / source.width;
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, x0, y0]));
      ctx.globalAlpha = alpha; ctx.fillStyle = pattern;
      ctx.fillRect(Math.max(0, x0), Math.max(0, y0), Math.min(W, size), Math.min(H, size));
    };
    const near = clamp((cell / dpr - 22) / 40);
    mask(chips, near); mask(round, 1 - near);
    ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = 0.2; ctx.imageSmoothingEnabled = true;
    ctx.drawImage(film, x0, y0, size, size);
    ctx.restore();

    const spill = $("zoomSpill"), wide = size / dpr * 1.7;
    Matrix.prototype.spillTo.call({ source: film }, spill);
    Object.assign(spill.style, {
      width: `${wide}px`, height: `${wide}px`, opacity: clamp((ease - 0.75) * 4) * 0.7,
      left: `${(x0 + size / 2) / dpr - wide / 2}px`, top: `${(y0 + size / 2) / dpr - wide / 2}px`,
    });
    document.querySelector(".caption.near").style.opacity = clamp(1 - (p - 0.3) * 6);
    document.querySelector(".caption.away").style.opacity = clamp((p - 0.86) * 8);
  };

  // ------------------------------------------------------------ Lichtszenen
  const scene = new Matrix($("scene"), 64, 64, sceneSize);
  let current = "aurora", fadeStart = -9, from = null;
  const mood = new Float32Array(4096 * 3); // Szene ohne Dimmung, für den Streifen
  const drawScene = (t) => {
    scene.fill(scenes[current], t);
    const k = clamp((t - fadeStart) / 0.7), gain = Math.pow($("level").value / 255, 1 / 2.2);
    for (let i = 0; i < mood.length; i++) {
      mood[i] = from && k < 1 ? mix(from[i], scene.rgb[i], k * k * (3 - 2 * k)) : scene.rgb[i];
      scene.rgb[i] = clamp(mood[i]) * gain;
    }
    scene.draw();
    scene.spillTo($("sceneSpill"));
  };

  // --------------------------- Karte: links das Bild, rechts die 64 × 64 Pixel
  const drawSplit = () => {
    const canvas = $("split"), ctx = fit(canvas), W = canvas.width, H = canvas.height;
    if (!logoRgb) return;
    const half = Math.round(W / 2), cell = Math.floor(H * 0.98 / 64), size = cell * 64;
    const x0 = half - size / 2, y0 = Math.round((H - size) / 2);
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(logo, 130, 130, 340, 340, x0, y0, size, size);
    ctx.fillStyle = "#050506"; ctx.fillRect(half, 0, W - half, H);
    for (let y = Math.floor(-y0 / cell); y < 64 - Math.floor(-y0 / cell); y++) for (let x = 32; x0 + x * cell < W; x++) {
      const i = (y * 64 + x) * 3, on = x < 64 && y >= 0 && y < 64;
      const c = on ? [0, 1, 2].map((k) => Math.max(logoRgb[i + k], 0.055)) : [0.055, 0.055, 0.06];
      ctx.fillStyle = css(...c);
      ctx.beginPath(); ctx.arc(x0 + (x + 0.5) * cell, y0 + (y + 0.5) * cell, cell * 0.4, 0, 7); ctx.fill();
    }
  };

  // --------------------------------------- Karte: 120 Bilder, 20 × 6 Kacheln
  const drawStrip = (t) => {
    const canvas = $("strip"), ctx = fit(canvas), step = canvas.width / 20, n = 5;
    const px = Math.max(1, Math.floor((step - 2 * dpr) / n)), play = Math.floor(t * 12.5) % 120;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let f = 0; f < 120; f++) {
      const ox = Math.floor((f % 20) * step), oy = Math.floor(Math.floor(f / 20) * step);
      const a = f / 120 * Math.PI * 4, age = (play - f + 120) % 120;
      const lit = Math.exp(-age / 4);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const d = Math.hypot(x - 2 - 1.5 * Math.cos(a), y - 2 - 1.5 * Math.sin(a));
        const v = Math.exp(-d * d * 0.8);
        // Grundfläche Hellgrau, Punkt in Logofarben: kräftig beim aktuellen Bild
        ctx.fillStyle = css(mix(0.93, mix(0.62, 0.07, lit), v), mix(0.94, mix(0.74, 0.35, lit), v), mix(0.96, mix(0.86, 0.72, lit), v));
        ctx.fillRect(ox + x * px, oy + y * px, px, px);
      }
    }
  };

  // -------------------------------------------------- Karte: 4096 auf der Matrix
  const FONT = [
    [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 2, 2], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
  ];
  const pin = new Matrix($("pin"), 38, 14, () => Math.min(page() - 128, 340));
  const drawPin = () => {
    const code = [4, 0, 9, 6];
    pin.fill((x, y, t, o) => {
      const gx = x - 2, slot = Math.floor(gx / 9), col = Math.floor((gx % 9) / 2), row = Math.floor((y - 2) / 2);
      const on = gx >= 0 && slot < 4 && col < 3 && row >= 0 && row < 5 && (FONT[code[slot]][row] >> (2 - col)) & 1;
      o[0] = on ? 0.36 : 0; o[1] = on ? 0.87 : 0; o[2] = on ? 0.9 : 0;
    }, 0);
    pin.draw();
  };

  // ------------------------- Karte: Streifen mit der mittleren Farbe des Motivs
  let mean = null, target = [0, 0, 0], nextSample = 0;
  const drawGovee = (t) => {
    if (t >= nextSample) {
      nextSample = t + 2.5;
      target = [0, 0, 0];
      mood.forEach((v, i) => { target[i % 3] += clamp(v) / 4096; });
      mean ??= target;
    }
    mean = mean.map((v, i) => mix(v, target[i], reduced.matches ? 1 : 0.05));
    const canvas = $("govee"), ctx = fit(canvas), W = canvas.width, H = canvas.height;
    const peak = Math.max(...mean, 0.01), c = mean.map((v) => v / peak);
    const y = H - 20 * dpr, count = Math.floor(W / (26 * dpr)), gap = W / count;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#1a1a1e"; ctx.fillRect(0, y - 6 * dpr, W, 12 * dpr);
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < count; i++) {
      const x = (i + 0.5) * gap;
      const cone = ctx.createRadialGradient(x, y, 0, x, y, H * 0.86);
      cone.addColorStop(0, css(...c, 0.2)); cone.addColorStop(0.25, css(...c, 0.07)); cone.addColorStop(1, css(...c, 0));
      ctx.fillStyle = cone; ctx.fillRect(x - H, 0, H * 2, H);
      ctx.fillStyle = css(mix(c[0], 1, 0.55), mix(c[1], 1, 0.55), mix(c[2], 1, 0.55));
      ctx.fillRect(x - 3 * dpr, y - 3 * dpr, 6 * dpr, 6 * dpr);
    }
  };

  // --------------------------------------------------- Schleife, nur Sichtbares
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const views = new Map([
    [$("hero"), drawHero], [$("zoomCanvas"), drawZoom], [$("scene"), drawScene], [$("split"), drawSplit],
    [$("strip"), drawStrip], [$("pin"), drawPin], [$("govee"), drawGovee],
  ]);
  const still = new Set(["pin", "split"]); // ändern sich nur bei neuer Größe
  const visible = new Set();
  let paused = reduced.matches, time = 8, last = 0, dirty = true, scrolled = false;

  const loop = (now) => {
    requestAnimationFrame(loop);
    if (scrolled && visible.has($("zoomCanvas"))) drawZoom(time);
    scrolled = false;
    const dt = Math.min((now - last) / 1000, 0.1);
    if (dt < 0.03) return; // rund 30 Bilder pro Sekunde reichen
    last = now;
    if (paused && !dirty) return;
    if (!paused) time += dt;
    dirty = false;
    for (const canvas of visible) if (!still.has(canvas.id)) views.get(canvas)(time);
  };

  const observer = new IntersectionObserver((entries) => {
    for (const { target: canvas, isIntersecting } of entries) {
      if (!isIntersecting) { visible.delete(canvas); continue; }
      visible.add(canvas);
      if (still.has(canvas.id)) views.get(canvas)(time);
    }
    dirty = true;
  }, { rootMargin: "120px" });
  for (const canvas of views.keys()) observer.observe(canvas);

  const showPause = () => { $("pause").textContent = paused ? "Animation abspielen" : "Animation anhalten"; };
  $("pause").addEventListener("click", () => { paused = !paused; dirty = true; showPause(); });
  reduced.addEventListener("change", () => { paused = reduced.matches; showPause(); });

  for (const button of document.querySelectorAll("[data-scene]")) {
    button.addEventListener("click", () => {
      from = paused ? null : mood.slice();
      fadeStart = time; current = button.dataset.scene; nextSample = 0; dirty = true;
      for (const b of document.querySelectorAll("[data-scene]")) b.setAttribute("aria-pressed", b === button);
    });
  }

  $("level").addEventListener("input", () => {
    const level = $("level");
    $("levelOut").textContent = `${level.value} von 255`;
    level.style.setProperty("--at", `${(level.value - 4) / 251 * 100}%`);
    dirty = true;
  });
  addEventListener("scroll", () => { scrolled = true; }, { passive: true });
  addEventListener("resize", () => {
    for (const m of [hero, scene, pin]) m.resize();
    drawPin(); drawSplit(); dirty = true;
  });

  showPause(); drawScene(time); drawPin();
  logo.addEventListener("load", () => { readLogo(); drawSplit(); });
  logo.src = "assets/ironoo-logo.png";
  requestAnimationFrame(loop);
})();
