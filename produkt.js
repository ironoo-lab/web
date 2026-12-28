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
        r += light * mix(0.04, 0.5, up) * 0.8;
        g += light * mix(0.95, 0.12, up) * 0.8;
        b += light * mix(0.42, 0.85, up) * 0.8;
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
      const low = Math.exp(-bar / 4);
      const wave = 0.5 + 0.5 * Math.sin(bar * 1.9 + t * 2.1) * Math.sin(bar * 0.7 - t * 1.3);
      const height = 5 + 30 * wave + 24 * beat * low;
      const h = Math.abs(63 - y);
      if (h > height) return;
      const k = h / 60;
      o[0] = mix(0.03, 0.75, k * k); o[1] = mix(0.16, 0.9, k); o[2] = 1;
      const l = 0.35 + 0.65 * (h / height);
      o[0] *= l; o[1] *= l; o[2] *= l;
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
    spillTo(...targets) {
      for (const c of targets) {
        const g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(this.source, 0, 0, c.width, c.height);
      }
    }
  }

  const fit = (canvas) => {
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    return canvas.getContext("2d");
  };
  const css = (r, g, b, a = 1) => `rgb(${clamp(r) * 255} ${clamp(g) * 255} ${clamp(b) * 255} / ${a})`;

  // ---------------------------------------------------------------- Hero
  const page = () => document.documentElement.clientWidth;
  const hero = new Matrix($("hero"), 64, 64, () =>
    page() > 960 ? Math.min(page() * 0.46, window.innerHeight - 190, 620) : Math.min(page() - 72, 520));
  let current = "aurora", fadeStart = -9;
  let from = null;

  const drawHero = (t) => {
    hero.fill(scenes[current], t);
    const k = clamp((t - fadeStart) / 0.7);
    if (from && k < 1) for (let i = 0; i < from.length; i++) hero.rgb[i] = mix(from[i], hero.rgb[i], k * k * (3 - 2 * k));
    hero.draw();
    hero.spillTo($("spillNear"), $("spillFar"));
  };

  // ------------------------------------------------- Karte: Dioden im Makro
  const drawMacro = (t) => {
    const canvas = $("macro"), ctx = fit(canvas), o = [0, 0, 0];
    const size = canvas.width / 9.5;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "#08080a"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let y = 0; y * size < canvas.height; y++) for (let x = 0; x < 10; x++) {
      const cx = (x + 0.5) * size, cy = (y + 0.5) * size, s = size * 0.36;
      scenes.aurora(24 + x, 26 + y, t, o);
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#141417";
      ctx.beginPath(); ctx.roundRect(cx - s, cy - s, s * 2, s * 2, size * 0.06); ctx.fill();
      ctx.fillStyle = "#1d1d21";
      ctx.beginPath(); ctx.arc(cx, cy, s * 0.84, 0, 7); ctx.fill();
      ctx.globalCompositeOperation = "lighter";
      // Drei Chips je Diode, ihr Licht mischt sich erst mit Abstand.
      for (let c = 0; c < 3; c++) {
        const v = Math.pow(clamp(o[c]), 0.5), col = [0, 0, 0];
        col[c] = 1; if (c === 2) col[1] = 0.22;
        const px = cx + (c - 1) * s * 0.44;
        const grad = ctx.createRadialGradient(px, cy, 0, px, cy, size * 0.62);
        grad.addColorStop(0, css(...col, v)); grad.addColorStop(0.16, css(...col, v * 0.6));
        grad.addColorStop(0.45, css(...col, v * 0.16)); grad.addColorStop(1, css(...col, 0));
        ctx.fillStyle = grad; ctx.fillRect(px - size, cy - size, size * 2, size * 2);
        ctx.fillStyle = `rgb(255 255 255 / ${v * 0.75})`;
        ctx.fillRect(px - s * 0.09, cy - s * 0.15, s * 0.18, s * 0.3);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    const shade = ctx.createLinearGradient(0, canvas.height * 0.45, 0, canvas.height);
    shade.addColorStop(0, "rgb(17 17 20 / 0)"); shade.addColorStop(1, "#111114");
    ctx.fillStyle = shade; ctx.fillRect(0, 0, canvas.width, canvas.height);
  };

  // --------------------------------------- Karte: 120 Bilder, 20 × 6 Kacheln
  const drawStrip = (t) => {
    const canvas = $("strip"), ctx = fit(canvas), step = canvas.width / 20, n = 5;
    const px = Math.max(1, Math.floor((step - 2 * dpr) / n)), play = Math.floor(t * 12.5) % 120;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let f = 0; f < 120; f++) {
      const ox = Math.floor((f % 20) * step), oy = Math.floor(Math.floor(f / 20) * step);
      const a = f / 120 * Math.PI * 4, age = (play - f + 120) % 120;
      const lit = 0.38 + 0.62 * Math.exp(-age / 3);
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const d = Math.hypot(x - 2 - 1.5 * Math.cos(a), y - 2 - 1.5 * Math.sin(a));
        const v = (0.12 + 0.88 * Math.exp(-d * d * 0.8)) * lit;
        ctx.fillStyle = css(v, v, v);
        ctx.fillRect(ox + x * px, oy + y * px, px, px);
      }
    }
  };

  // -------------------------------------------------- Karte: PIN auf der Matrix
  const FONT = [
    [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 2, 2], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
  ];
  const pin = new Matrix($("pin"), 38, 14, () => Math.min($("pin").parentElement.clientWidth - 60, 400));
  const drawPin = () => {
    const code = [4, 0, 9, 6];
    pin.fill((x, y, t, o) => {
      const gx = x - 2, slot = Math.floor(gx / 9), col = Math.floor((gx % 9) / 2), row = Math.floor((y - 2) / 2);
      const on = gx >= 0 && slot < 4 && col < 3 && row >= 0 && row < 5 && (FONT[code[slot]][row] >> (2 - col)) & 1;
      o[0] = o[1] = o[2] = on ? 0.95 : 0;
    }, 0);
    pin.draw();
  };

  // ------------------------- Karte: Streifen mit der mittleren Farbe des Motivs
  let mean = null, target = [0, 0, 0], nextSample = 0;
  const drawGovee = (t) => {
    if (t >= nextSample) {
      nextSample = t + 2.5;
      target = [0, 0, 0];
      hero.rgb.forEach((v, i) => { target[i % 3] += clamp(v) / 4096; });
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

  // ---------------------------------------------------------- Lichttest
  const sun = new Matrix($("sun"), 64, 64, () => Math.min(page() - 72, page() > 960 ? page() * 0.4 : 520, 500));
  const drawSun = (t) => {
    const k = Number($("kelvin").value), level = Number($("level").value);
    const c = kelvin(k), up = (k - 2000) / 4500, cy = mix(38, 14, up);
    const gain = Math.pow(level / 255, 1 / 2.2);
    const sky = [mix(0.30, 0.20, up), mix(0.07, 0.42, up), mix(0.10, 0.80, up)];
    sun.fill((x, y, _, o) => {
      const horizon = 44;
      let glow, base;
      if (y < horizon) {
        const d = Math.hypot(x - 31.5, y - cy);
        glow = d < 8 ? 1 : 0.75 * Math.exp(-(d - 8) / mix(11, 7, up));
        base = 0.35 + 0.65 * (y / horizon);
      } else {
        const depth = y - horizon, wave = Math.sin(y * 2.1 + t * 1.4) * 2.2 + Math.sin(y * 0.9 - t);
        const wide = mix(3.5, 7, up) + depth * 0.45;
        glow = 0.85 * clamp(1.4 - Math.abs(x - 31.5 + wave) / wide) * (y % 2 ? 1 : 0.45);
        base = 0.34 - depth * 0.012;
      }
      for (let i = 0; i < 3; i++) o[i] = clamp(sky[i] * base * (1 - glow) + c[i] * glow) * gain;
    }, t);
    sun.draw();
    sun.spillTo($("sunFar"));
  };

  // --------------------------------------------------- Schleife, nur Sichtbares
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const views = new Map([
    [$("hero"), drawHero], [$("macro"), drawMacro], [$("strip"), drawStrip],
    [$("pin"), drawPin], [$("govee"), drawGovee], [$("sun"), drawSun],
  ]);
  const visible = new Set();
  let paused = reduced.matches, time = 8, last = 0, dirty = true;

  const loop = (now) => {
    requestAnimationFrame(loop);
    const dt = Math.min((now - last) / 1000, 0.1);
    if (dt < 0.03) return; // rund 30 Bilder pro Sekunde reichen
    last = now;
    if (paused && !dirty) return;
    if (!paused) time += dt;
    dirty = false;
    for (const canvas of visible) if (canvas.id !== "pin") views.get(canvas)(time);
  };

  const observer = new IntersectionObserver((entries) => {
    for (const { target: canvas, isIntersecting } of entries) {
      if (isIntersecting) visible.add(canvas); else visible.delete(canvas);
    }
    dirty = true;
  }, { rootMargin: "120px" });
  for (const canvas of views.keys()) observer.observe(canvas);

  const showPause = () => { $("pause").textContent = paused ? "Animation abspielen" : "Animation anhalten"; };
  $("pause").addEventListener("click", () => { paused = !paused; showPause(); });
  reduced.addEventListener("change", () => { paused = reduced.matches; showPause(); });

  for (const button of document.querySelectorAll("[data-scene]")) {
    button.addEventListener("click", () => {
      from = paused ? null : hero.rgb.slice();
      fadeStart = time; current = button.dataset.scene; nextSample = 0; dirty = true;
      for (const b of document.querySelectorAll("[data-scene]")) b.setAttribute("aria-pressed", b === button);
    });
  }

  const readSliders = () => {
    $("kelvinOut").textContent = `${Number($("kelvin").value).toLocaleString("de-DE", { useGrouping: "always" })} K`;
    $("levelOut").textContent = `${$("level").value} von 255`;
    dirty = true;
  };
  $("kelvin").addEventListener("input", readSliders);
  $("level").addEventListener("input", readSliders);

  addEventListener("resize", () => { for (const m of [hero, pin, sun]) m.resize(); drawPin(); dirty = true; });

  showPause(); readSliders(); drawHero(time); drawPin(); drawSun(time);
  requestAnimationFrame(loop);
})();
