'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const IRSC_PROTOCOL = require('../../Website/security-protocol');

/* ============================================================
 * 1. Hardware-Konfiguration (ESP32-S3)
 * ============================================================ */
const HW_CONFIG = Object.freeze({
  PORT: Number(process.env.PIXEL_FRAME_SIM_PORT || 3000),
  HOST: '127.0.0.1',
  APP_ORIGIN: process.env.PIXEL_FRAME_SIM_ORIGIN || 'http://127.0.0.1:8765',

  BOARD_NAME: 'Waveshare ESP32-S3-RS485-WLED (N16R8)',
  LED_PIN: 16,
  MATRIX_W: 64,
  MATRIX_H: 64,
  NUM_LEDS: 4096,
  BYTES_PER_FRAME: 12288,
  LEGACY_MATRIX_W: 16,
  LEGACY_MATRIX_H: 16,
  LEGACY_BYTES_PER_FRAME: 768,
  SERPENTINE: true,

  VOLTAGE_V: 5.0,
  PSU_MAX_MA: 6000,
  SOFTWARE_LIMIT_MA: 4800,
  BASE_CURRENT_MA: 180,

  TOTAL_PSRAM_BYTES: 8388608,
  TOTAL_SRAM_BYTES: 524288,
  TOTAL_FLASH_BYTES: 16777216,
  PROGRAM_FLASH_BYTES: 1572864,

  MAX_FRAMES: 120,
  MAX_UPLOAD_BYTES: 8 + (120 * 12288),
  DISPLAY_DRIVER: 'simulated',

  CORES: 2,
  FREQ_STEPS_MHZ: [80, 160, 240],
  SLEEP_FREQ_MHZ: 40,

  AMBIENT_TEMP_C: 25,
  TEMP_WARN_C: 80,

  PWM_CHANNELS: 8,
  PWM_PINS: [4, 5, 6, 7, 15, 17, 18, 8],
  PWM_FREQ_MIN: 1,
  PWM_FREQ_MAX: 10000,
});

/* ============================================================
 * 2. Pixel-Mapping & Legacy-Migration
 * ============================================================ */
function getPixelIndex(x, y, serpentine = HW_CONFIG.SERPENTINE) {
  if (!Number.isInteger(x) || !Number.isInteger(y) ||
      x < 0 || x >= HW_CONFIG.MATRIX_W || y < 0 || y >= HW_CONFIG.MATRIX_H) {
    throw new RangeError(`Matrix-Koordinate außerhalb des Bereichs: (${x}, ${y}).`);
  }
  const rowOffset = y * HW_CONFIG.MATRIX_W;
  return rowOffset + (serpentine && (y & 1) ? HW_CONFIG.MATRIX_W - 1 - x : x);
}

function mapFrameToLeds(frame, frameOffset = 8, serpentine = HW_CONFIG.SERPENTINE) {
  if (!Buffer.isBuffer(frame) || frame.length < frameOffset + HW_CONFIG.BYTES_PER_FRAME) {
    throw new Error('PXF-Frame ist unvollständig.');
  }
  const leds = Buffer.alloc(HW_CONFIG.BYTES_PER_FRAME);
  for (let y = 0; y < HW_CONFIG.MATRIX_H; y += 1) {
    for (let x = 0; x < HW_CONFIG.MATRIX_W; x += 1) {
      const source = frameOffset + (y * HW_CONFIG.MATRIX_W + x) * 3;
      const target = getPixelIndex(x, y, serpentine) * 3;
      frame.copy(leds, target, source, source + 3);
    }
  }
  return leds;
}

function migrateLegacyPxf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return { ok: false, error: 'Legacy-PXF1-Datei ist kürzer als der 8-Byte-Header.' };
  }
  if (buffer.toString('ascii', 0, 4) !== 'PXF1') {
    return { ok: false, error: 'Legacy-Migration akzeptiert ausschließlich PXF1.' };
  }
  const frames = buffer.readUInt16LE(4);
  const delay = buffer.readUInt16LE(6);
  if (frames === 0 || frames > HW_CONFIG.MAX_FRAMES) {
    return { ok: false, error: `Ungültige Legacy-Frame-Anzahl: ${frames}.` };
  }
  const expectedSize = 8 + frames * HW_CONFIG.LEGACY_BYTES_PER_FRAME;
  if (buffer.length !== expectedSize) {
    return {
      ok: false,
      error: `Ungültige Legacy-PXF1-Größe: ${buffer.length} Byte; erwartet werden ${expectedSize} Byte.`,
    };
  }

  const migrated = Buffer.alloc(8 + frames * HW_CONFIG.BYTES_PER_FRAME);
  migrated.write('PXF2', 0, 'ascii');
  migrated.writeUInt16LE(frames, 4);
  migrated.writeUInt16LE(delay, 6);

  const xOffset = (HW_CONFIG.MATRIX_W - HW_CONFIG.LEGACY_MATRIX_W) / 2;
  const yOffset = (HW_CONFIG.MATRIX_H - HW_CONFIG.LEGACY_MATRIX_H) / 2;

  for (let frame = 0; frame < frames; frame += 1) {
    const sourceFrame = 8 + frame * HW_CONFIG.LEGACY_BYTES_PER_FRAME;
    const targetFrame = 8 + frame * HW_CONFIG.BYTES_PER_FRAME;
    for (let y = 0; y < HW_CONFIG.LEGACY_MATRIX_H; y += 1) {
      for (let x = 0; x < HW_CONFIG.LEGACY_MATRIX_W; x += 1) {
        const source = sourceFrame + (y * HW_CONFIG.LEGACY_MATRIX_W + x) * 3;
        const target = targetFrame + ((y + yOffset) * HW_CONFIG.MATRIX_W + x + xOffset) * 3;
        buffer.copy(migrated, target, source, source + 3);
      }
    }
  }
  return { ok: true, frames, delay, size: migrated.length, buffer: migrated };
}

/* ============================================================
 * 3. Simulierter Hardware-Zustand
 * ============================================================ */
const HW_STATE = {
  startTime: Date.now(),
  brightness: 96,
  safeBrightness: 96,
  frameDelayMs: 200,
  currentPxf: Buffer.alloc(0),
  currentPxfFormat: 'PXF2',
  storedPxfBytes: 0,
  lastPeakMa: HW_CONFIG.BASE_CURRENT_MA,
  limiterActive: false,
  totalUploads: 0,
  activeMode: 'ANIMATION',
  errorCode: 'E04',
  displayOn: true,
  paired: false,
  sleepMode: 'NONE',
  sleepUntil: 0,
  temperatureC: HW_CONFIG.AMBIENT_TEMP_C,
  coreLoad: [0.04, 0.04],
  freqMHz: 240,
  throttleActive: false,
  totalBoots: 1,
  totalDrawMa: HW_CONFIG.BASE_CURRENT_MA + 50,
};

/* ============================================================
 * 4. Persistente IRSC-Sitzung
 * ============================================================ */
let irscSession = null;
const SESSION_PATH = path.join(__dirname, 'irsc-session.json');

function serializeSession(session) {
  return {
    clientToDeviceKey: session.clientToDeviceKey.toString('base64'),
    deviceToClientKey: session.deviceToClientKey.toString('base64'),
    clientNoncePrefix: session.clientNoncePrefix.toString('base64'),
    deviceNoncePrefix: session.deviceNoncePrefix.toString('base64'),
    lastClientCounter: String(session.lastClientCounter),
    deviceCounter: String(session.deviceCounter),
  };
}

function persistIrscSession() {
  try {
    if (!irscSession) {
      fs.rmSync(SESSION_PATH, { force: true });
      return;
    }
    const tmp = SESSION_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(serializeSession(irscSession), null, 2));
    fs.renameSync(tmp, SESSION_PATH);
  } catch (error) {
    console.warn(`[IRSC] Sitzung konnte nicht gespeichert werden: ${error.message}`);
  }
}

function restoreIrscSession() {
  try {
    if (!fs.existsSync(SESSION_PATH)) return false;
    const raw = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8'));
    irscSession = {
      clientToDeviceKey: Buffer.from(raw.clientToDeviceKey, 'base64'),
      deviceToClientKey: Buffer.from(raw.deviceToClientKey, 'base64'),
      clientNoncePrefix: Buffer.from(raw.clientNoncePrefix, 'base64'),
      deviceNoncePrefix: Buffer.from(raw.deviceNoncePrefix, 'base64'),
      lastClientCounter: BigInt(raw.lastClientCounter || '0'),
      deviceCounter: BigInt(raw.deviceCounter || '0'),
    };
    HW_STATE.paired = true;
    HW_STATE.errorCode = HW_STATE.currentPxf.length > 0 ? '' : 'E02';
    return true;
  } catch (error) {
    console.warn(`[IRSC] Gespeicherte Sitzung ungültig, Pairing zurückgesetzt: ${error.message}`);
    irscSession = null;
    HW_STATE.paired = false;
    return false;
  }
}

/* ============================================================
 * 5. Simulierte Geräte-Identität & ECDH-P256-Pairing
 * ============================================================ */
const SIM_PAIRING = {
  deviceId: 'IR-SIM-6464-01',
  pin: process.env.PIXEL_FRAME_SIM_PIN || '1234',
  keyPair: null,
  publicKeyRaw: null,
  pairingSecret: null,
  qrPayload: '',

  async init() {
    const subtle = (globalThis.crypto || crypto.webcrypto).subtle;
    const getRandomValues = (arr) => crypto.randomFillSync(arr);

    this.keyPair = await subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
    this.publicKeyRaw = new Uint8Array(
      await subtle.exportKey('raw', this.keyPair.publicKey),
    );
    this.pairingSecret = getRandomValues(new Uint8Array(32));
    this.qrPayload = [
      'IR1',
      this.deviceId,
      IRSC_PROTOCOL.encodeBase64Url(this.publicKeyRaw),
      IRSC_PROTOCOL.encodeBase64Url(this.pairingSecret),
    ].join('|');
  },

  async deriveDeviceKeys(clientPublicKeyRaw, transcript) {
    const subtle = (globalThis.crypto || crypto.webcrypto).subtle;
    const peerKey = await subtle.importKey(
      'raw',
      clientPublicKeyRaw,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const shared = new Uint8Array(
      await subtle.deriveBits(
        { name: 'ECDH', public: peerKey },
        this.keyPair.privateKey,
        256,
      ),
    );
    const hkdfKey = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
    shared.fill(0);

    const info = IRSC_PROTOCOL.concat(
      new TextEncoder().encode('IRSC-v1-session'),
      transcript,
    );
    const material = new Uint8Array(
      await subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: this.pairingSecret, info },
        hkdfKey,
        104 * 8,
      ),
    );
    return {
      clientToDeviceKey: material.slice(0, 32),
      deviceToClientKey: material.slice(32, 64),
      clientNoncePrefix: material.slice(64, 68),
      deviceNoncePrefix: material.slice(68, 72),
    };
  },
};

/* ============================================================
 * 6. Speichersimulation (LittleFS)
 * ============================================================ */
const STORAGE_SIM = {
  webRoot: null,
  tempPath: path.join(__dirname, 'temp.pxf'),
  currentPath: path.join(__dirname, 'current.pxf'),
  backupPath: path.join(__dirname, 'current.pxf.bak'),
  nvsPath: path.join(__dirname, 'nvs.json'),

  init() {
    const candidates = [
      path.resolve(__dirname, '..', 'webapp'),
      path.resolve(__dirname, '..', 'data'),
      path.resolve(__dirname, 'webapp'),
      __dirname,
    ];
    this.webRoot = candidates.find((candidate) =>
      fs.existsSync(path.join(candidate, 'index.html')),
    );

    if (!this.webRoot) {
      this.webRoot = path.join(__dirname, 'webapp');
      fs.mkdirSync(this.webRoot, { recursive: true });
    }

    for (const [fileName, content] of Object.entries(EMBEDDED_WEB)) {
      const target = path.join(this.webRoot, fileName);
      if (!fs.existsSync(target)) fs.writeFileSync(target, content);
    }

    this._loadPersistedPxf();
  },

  _loadPersistedPxf() {
    if (!fs.existsSync(this.currentPath)) return;
    const savedPxf = fs.readFileSync(this.currentPath);
    const validation = this.validatePxf(savedPxf);

    if (validation.ok) {
      this._applyLoadedPxf(savedPxf, 'PXF2', validation.delay);
      return;
    }

    const migration = migrateLegacyPxf(savedPxf);
    if (migration.ok) {
      this._applyLoadedPxf(migration.buffer, 'PXF1', migration.delay);
      console.warn('[STORAGE] Legacy-PXF1 (16x16) mittig in 64x64 geladen.');
      return;
    }

    HW_STATE.errorCode = 'E03';
    console.warn(`[STORAGE] Gespeicherte PXF-Datei ignoriert: ${validation.error}`);
  },

  _applyLoadedPxf(buffer, format, delay) {
    HW_STATE.currentPxf = buffer;
    HW_STATE.currentPxfFormat = format;
    HW_STATE.storedPxfBytes = buffer.length;
    HW_STATE.frameDelayMs = delay;
    HW_STATE.errorCode = HW_STATE.paired ? '' : 'E04';
  },

  validatePxf(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
      return { ok: false, error: 'PXF-Paket ist kürzer als der 8-Byte-Header.' };
    }
    const magic = buffer.toString('ascii', 0, 4);
    if (magic === 'PXF1') {
      return {
        ok: false,
        error: 'PXF1 ist ein Legacy-Format mit 16x16 Pixeln; für Uploads wird PXF2 mit 64x64 Pixeln erwartet.',
      };
    }
    if (magic !== 'PXF2') {
      return { ok: false, error: `Ungültiger PXF-Header "${magic}"; erwartet wird "PXF2".` };
    }
    const frames = buffer.readUInt16LE(4);
    if (frames === 0 || frames > HW_CONFIG.MAX_FRAMES) {
      return {
        ok: false,
        error: `Ungültige Frame-Anzahl: ${frames} (max. ${HW_CONFIG.MAX_FRAMES}).`,
      };
    }
    const expectedSize = 8 + (frames * HW_CONFIG.BYTES_PER_FRAME);
    if (buffer.length !== expectedSize) {
      return {
        ok: false,
        error: `Ungültige PXF-Größe: ${buffer.length} Byte; erwartet werden ${expectedSize} Byte für ${frames} Frames.`,
      };
    }
    return { ok: true, frames, delay: buffer.readUInt16LE(6), size: buffer.length };
  },

  savePxfAtomic(buffer) {
    const validation = this.validatePxf(buffer);
    if (!validation.ok) return validation;

    let tempCreated = false;
    let oldFileMoved = false;
    try {
      fs.writeFileSync(this.tempPath, buffer);
      tempCreated = true;

      if (fs.existsSync(this.currentPath)) {
        fs.rmSync(this.backupPath, { force: true });
        fs.renameSync(this.currentPath, this.backupPath);
        oldFileMoved = true;
      }

      try {
        fs.renameSync(this.tempPath, this.currentPath);
        tempCreated = false;
      } catch (error) {
        if (oldFileMoved && !fs.existsSync(this.currentPath)) {
          fs.renameSync(this.backupPath, this.currentPath);
          oldFileMoved = false;
        }
        throw error;
      }

      if (oldFileMoved) {
        try {
          fs.rmSync(this.backupPath, { force: true });
        } catch (error) {
          console.warn(`[STORAGE] Backup-Bereinigung fehlgeschlagen: ${error.message}`);
        }
      }
      return validation;
    } catch (error) {
      if (tempCreated) fs.rmSync(this.tempPath, { force: true });
      if (oldFileMoved && !fs.existsSync(this.currentPath) && fs.existsSync(this.backupPath)) {
        try {
          fs.renameSync(this.backupPath, this.currentPath);
        } catch (restoreError) {
          return {
            ok: false,
            error: `PXF-Speicherung fehlgeschlagen (${error.message}); Wiederherstellung fehlgeschlagen (${restoreError.message}).`,
          };
        }
      }
      return { ok: false, error: `PXF-Datei konnte nicht sicher gespeichert werden: ${error.message}` };
    }
  },

  getWebFile(requestPath) {
    const publicFiles = {
      '/': 'index.html',
      '/index.html': 'index.html',
      '/style.css': 'style.css',
      '/app.js': 'app.js',
    };
    const fileName = publicFiles[requestPath];
    if (!fileName) return null;
    const filePath = path.join(this.webRoot, fileName);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
    return { filePath, fileName };
  },
};

/* ============================================================
 * 7. NVS (Non-Volatile Storage)
 * ============================================================ */
const NVS = {
  data: {},

  init() {
    try {
      if (!fs.existsSync(STORAGE_SIM.nvsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(STORAGE_SIM.nvsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.data = parsed;
      }
    } catch (error) {
      console.warn(`[NVS] Speicherdatei fehlerhaft, NVS wird leer gestartet: ${error.message}`);
      this.data = {};
    }
  },

  save() {
    const tmpPath = STORAGE_SIM.nvsPath + '.tmp';
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmpPath, STORAGE_SIM.nvsPath);
  },

  set(key, value) {
    this.data[key] = String(value);
    this.save();
  },

  get(key) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : null;
  },

  remove(key) {
    if (!Object.prototype.hasOwnProperty.call(this.data, key)) return false;
    delete this.data[key];
    this.save();
    return true;
  },

  wipe() {
    this.data = {};
    this.save();
  },
};

/* ============================================================
 * 8. Strom-, Leistungs- und Helligkeitsbegrenzer
 * ============================================================ */
const POWER_ENGINE = {
  measurePeak(buffer, brightness) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
      return { currentMa: HW_CONFIG.BASE_CURRENT_MA, frame: 1 };
    }
    const frames = buffer.readUInt16LE(4);
    let peakMa = HW_CONFIG.BASE_CURRENT_MA;
    let peakFrame = 1;

    for (let frame = 0; frame < frames; frame += 1) {
      let frameMa = HW_CONFIG.BASE_CURRENT_MA;
      const offset = 8 + (frame * HW_CONFIG.BYTES_PER_FRAME);
      let scaledChannels = 0;

      for (let channel = 0; channel < HW_CONFIG.BYTES_PER_FRAME; channel += 1) {
        scaledChannels += (buffer[offset + channel] * brightness * 20) / (255 * 255);
      }
      frameMa += Math.floor(scaledChannels);

      if (frameMa > peakMa) {
        peakMa = frameMa;
        peakFrame = frame + 1;
      }
    }
    return { currentMa: peakMa, frame: peakFrame };
  },

  evaluate(buffer, requestedBrightness = HW_STATE.brightness) {
    const raw = this.measurePeak(buffer, requestedBrightness);
    const limited = raw.currentMa > HW_CONFIG.SOFTWARE_LIMIT_MA;

    let safeBrightness = requestedBrightness;
    if (limited) {
      const availableLedCurrent = HW_CONFIG.SOFTWARE_LIMIT_MA - HW_CONFIG.BASE_CURRENT_MA;
      const requestedLedCurrent = raw.currentMa - HW_CONFIG.BASE_CURRENT_MA;
      safeBrightness = Math.max(
        4,
        Math.floor(requestedBrightness * (availableLedCurrent / requestedLedCurrent)),
      );
    }

    const final = this.measurePeak(buffer, safeBrightness);

    HW_STATE.safeBrightness = safeBrightness;
    HW_STATE.lastPeakMa = final.currentMa;
    HW_STATE.limiterActive = limited;

    return {
      rawPeakMa: raw.currentMa,
      finalMa: final.currentMa,
      peakFrame: raw.frame,
      frameCount: Buffer.isBuffer(buffer) && buffer.length >= 8 ? buffer.readUInt16LE(4) : 0,
      safeBrightness,
      limited,
      watts: (final.currentMa * HW_CONFIG.VOLTAGE_V) / 1000,
      psuLoadPct: (final.currentMa / HW_CONFIG.PSU_MAX_MA) * 100,
    };
  },
};

/* ============================================================
 * 9. Dual-Core Task-Scheduling
 * ============================================================ */
const TASK_SCHEDULER = {
  tasks: [
    { name: 'wifi_stack',     core: 0, prio: 22, state: 'RUNNING', baseLoad: 0.07 },
    { name: 'http_server',    core: 0, prio: 18, state: 'RUNNING', baseLoad: 0.03 },
    { name: 'nvs_daemon',     core: 0, prio: 8,  state: 'BLOCKED', baseLoad: 0.005 },
    { name: 'anim_renderer',  core: 1, prio: 20, state: 'RUNNING', baseLoad: 0.0 },
    { name: 'pwm_service',    core: 1, prio: 12, state: 'BLOCKED', baseLoad: 0.0 },
    { name: 'telemetry_task', core: 1, prio: 6,  state: 'BLOCKED', baseLoad: 0.01 },
  ],
  lastHttpActivity: 0,

  notifyHttp() {
    this.lastHttpActivity = Date.now();
  },

  targetLoad(core) {
    const now = Date.now();

    if (HW_STATE.sleepMode === 'DEEP') return core === 0 ? 0.01 : 0.0;
    if (HW_STATE.sleepMode === 'LIGHT') return core === 0 ? 0.03 : 0.0;

    if (core === 0) {
      const httpBurst = now - this.lastHttpActivity < 1000 ? 0.12 : 0.0;
      const wifiLoad = 0.05 + Math.min(0.1, HW_STATE.totalUploads * 0.002);
      return Math.min(
        0.95,
        0.05 + wifiLoad + httpBurst + (HW_STATE.activeMode === 'LED_TEST' ? 0.06 : 0),
      );
    }

    const fps = HW_STATE.frameDelayMs > 0 ? 1000 / HW_STATE.frameDelayMs : 0;
    const frames = HW_STATE.currentPxf.length >= 8 ? HW_STATE.currentPxf.readUInt16LE(4) : 0;

    let load = 0.06;
    if (frames > 0) load += Math.min(0.55, fps * 0.11);
    if (HW_STATE.activeMode === 'LED_TEST') load += 0.25;
    load += PWM_CONTROLLER.activeChannels() * 0.03;
    return Math.min(0.97, load);
  },
};

/* ============================================================
 * 10. PWM / LEDC-Controller
 * ============================================================ */
const PWM_CONTROLLER = {
  channels: new Map(),

  _updatePwmTask() {
    const task = TASK_SCHEDULER.tasks.find((t) => t.name === 'pwm_service');
    if (task) task.state = this.activeChannels() > 0 ? 'RUNNING' : 'BLOCKED';
  },

  setChannel(channel, pin, freqHz, duty8) {
    if (!Number.isInteger(channel) || channel < 0 || channel >= HW_CONFIG.PWM_CHANNELS) {
      throw new Error(`Ungültiger LEDC-Kanal ${channel} (0..${HW_CONFIG.PWM_CHANNELS - 1}).`);
    }
    if (!HW_CONFIG.PWM_PINS.includes(pin)) {
      throw new Error(`GPIO ${pin} ist kein PWM-fähiger Pin (${HW_CONFIG.PWM_PINS.join(', ')}).`);
    }
    for (const [ch, cfg] of this.channels) {
      if (ch !== channel && cfg.pin === pin) {
        throw new Error(`GPIO ${pin} wird bereits von LEDC-Kanal ${ch} verwendet.`);
      }
    }

    freqHz = Number(freqHz);
    duty8 = Number(duty8);
    if (!Number.isFinite(freqHz) || freqHz < HW_CONFIG.PWM_FREQ_MIN || freqHz > HW_CONFIG.PWM_FREQ_MAX) {
      throw new Error(`Frequenz außerhalb von ${HW_CONFIG.PWM_FREQ_MIN}..${HW_CONFIG.PWM_FREQ_MAX} Hz.`);
    }
    if (!Number.isFinite(duty8) || duty8 < 0 || duty8 > 255) {
      throw new Error('Duty-Cycle muss zwischen 0 und 255 (8-Bit) liegen.');
    }

    const cfg = {
      pin,
      freqHz: Math.round(freqHz),
      duty8: Math.round(duty8),
      enabled: duty8 > 0,
    };
    this.channels.set(channel, cfg);
    this._updatePwmTask();
    return cfg;
  },

  stopChannel(channel) {
    this.channels.delete(channel);
    this._updatePwmTask();
  },

  activeChannels() {
    let count = 0;
    for (const cfg of this.channels.values()) if (cfg.enabled) count += 1;
    return count;
  },

  snapshot() {
    const out = [];
    for (let ch = 0; ch < HW_CONFIG.PWM_CHANNELS; ch += 1) {
      const cfg = this.channels.get(ch);
      out.push(
        cfg
          ? { channel: ch, ...cfg }
          : { channel: ch, pin: HW_CONFIG.PWM_PINS[ch], freqHz: 0, duty8: 0, enabled: false },
      );
    }
    return out;
  },
};

/* ============================================================
 * 11. Deep-Sleep & Light-Sleep Modus
 * ============================================================ */
const SLEEP_MANAGER = {
  wakeTimer: null,

  enter(mode, durationMs) {
    if (mode !== 'LIGHT' && mode !== 'DEEP') {
      throw new Error('Modus muss LIGHT oder DEEP sein.');
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }

    HW_STATE.sleepMode = mode;
    HW_STATE.displayOn = false;
    HW_STATE.activeMode = mode === 'DEEP' ? 'DEEP_SLEEP' : 'LIGHT_SLEEP';

    for (const task of TASK_SCHEDULER.tasks) {
      if (task.name !== 'wifi_stack') task.state = 'SUSPENDED';
    }

    if (Number.isFinite(durationMs) && durationMs > 0) {
      HW_STATE.sleepUntil = Date.now() + durationMs;
      this.wakeTimer = setTimeout(() => this.wake('Timer'), durationMs);
    } else {
      HW_STATE.sleepUntil = 0;
    }

    const draw = mode === 'DEEP' ? 0.5 : 10;
    const label = mode === 'DEEP' ? 'Deep-Sleep' : 'Light-Sleep';
    console.log(`[SLEEP] ${label} aktiviert | ~${draw} mA`);
    TELEMETRY.log(`SYSTEM: ${label} eingetreten, Strom ~${draw} mA`);
  },

  wake(source) {
    if (HW_STATE.sleepMode === 'NONE') return;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }

    HW_STATE.sleepMode = 'NONE';
    HW_STATE.displayOn = true;
    HW_STATE.sleepUntil = 0;
    HW_STATE.activeMode = 'ANIMATION';

    for (const task of TASK_SCHEDULER.tasks) {
      if (['nvs_daemon', 'telemetry_task', 'pwm_service'].includes(task.name)) {
        task.state = 'BLOCKED';
      } else {
        task.state = 'RUNNING';
      }
    }
    PWM_CONTROLLER._updatePwmTask();

    const bootCount = Number(NVS.get('bootCount') || '0') + 1;
    NVS.set('bootCount', bootCount);
    HW_STATE.totalBoots = bootCount;

    console.log(`[SLEEP] Aufgewacht (Quelle: ${source}) | Boot #${bootCount}`);
    TELEMETRY.log(`SYSTEM: Wake-up (${source}), Boot #${bootCount}`);
    TELEMETRY.printFullReport(HW_STATE.currentPxf, 'AUS DEM SLEEP AUFGEWACHT');
  },

  gpioWake() {
    this.wake('GPIO-Interrupt');
  },
};

/* ============================================================
 * 12. Live-Hardware-Monitor
 * ============================================================ */
const HARDWARE_MONITOR = {
  lastTick: Date.now(),

  sramUsage() {
    const frames = HW_STATE.currentPxf.length >= 8 ? HW_STATE.currentPxf.readUInt16LE(4) : 0;
    const baseKb = 178;
    const taskKb = TASK_SCHEDULER.tasks.filter((t) => t.state !== 'SUSPENDED').length * 4;
    const animKb = frames > 0 ? 24 : 0;
    const usedBytes = Math.min(HW_CONFIG.TOTAL_SRAM_BYTES, (baseKb + taskKb + animKb) * 1024);
    return { usedBytes, totalBytes: HW_CONFIG.TOTAL_SRAM_BYTES };
  },

  psramUsage() {
    const frames = HW_STATE.currentPxf.length >= 8 ? HW_STATE.currentPxf.readUInt16LE(4) : 0;
    const usedBytes = frames * HW_CONFIG.BYTES_PER_FRAME;
    return { usedBytes, totalBytes: HW_CONFIG.TOTAL_PSRAM_BYTES };
  },

  flashUsage() {
    const pxfBytes = HW_STATE.storedPxfBytes;
    const usedBytes = HW_CONFIG.PROGRAM_FLASH_BYTES + pxfBytes;
    return {
      usedBytes,
      totalBytes: HW_CONFIG.TOTAL_FLASH_BYTES,
      programBytes: HW_CONFIG.PROGRAM_FLASH_BYTES,
      pxfBytes,
    };
  },

  tick() {
    const now = Date.now();
    const dtSec = Math.min(2, (now - this.lastTick) / 1000);
    this.lastTick = now;

    if (HW_STATE.sleepUntil > 0 && now >= HW_STATE.sleepUntil && HW_STATE.sleepMode !== 'NONE') {
      SLEEP_MANAGER.wake('Timer');
    }

    const alpha = 1 - Math.exp(-dtSec / 0.8);
    for (let core = 0; core < HW_CONFIG.CORES; core += 1) {
      const target = TASK_SCHEDULER.targetLoad(core);
      HW_STATE.coreLoad[core] += (target - HW_STATE.coreLoad[core]) * alpha;
    }

    const maxLoad = Math.max(HW_STATE.coreLoad[0], HW_STATE.coreLoad[1]);

    if (HW_STATE.sleepMode === 'DEEP') {
      HW_STATE.freqMHz = 0;
      HW_STATE.throttleActive = false;
    } else if (HW_STATE.sleepMode === 'LIGHT') {
      HW_STATE.freqMHz = HW_CONFIG.SLEEP_FREQ_MHZ;
      HW_STATE.throttleActive = false;
    } else if (HW_STATE.temperatureC > HW_CONFIG.TEMP_WARN_C) {
      HW_STATE.freqMHz = HW_CONFIG.FREQ_STEPS_MHZ[0];
      HW_STATE.throttleActive = true;
    } else {
      HW_STATE.throttleActive = false;
      const [low, mid, high] = HW_CONFIG.FREQ_STEPS_MHZ;
      HW_STATE.freqMHz = maxLoad < 0.3 ? low : maxLoad < 0.65 ? mid : high;
    }

    let targetT;
    if (HW_STATE.sleepMode === 'DEEP') {
      targetT = HW_CONFIG.AMBIENT_TEMP_C + 1;
    } else if (HW_STATE.sleepMode === 'LIGHT') {
      targetT = HW_CONFIG.AMBIENT_TEMP_C + 3;
    } else {
      targetT = HW_CONFIG.AMBIENT_TEMP_C + 12 + maxLoad * 48 + (HW_STATE.throttleActive ? -4 : 0);
    }
    const tauSec = targetT > HW_STATE.temperatureC ? 25 : 70;
    HW_STATE.temperatureC += (targetT - HW_STATE.temperatureC) * (1 - Math.exp(-dtSec / tauSec));

    let socMa;
    if (HW_STATE.sleepMode === 'DEEP') socMa = 0.5;
    else if (HW_STATE.sleepMode === 'LIGHT') socMa = 10;
    else socMa = 40 + (HW_STATE.freqMHz / 240) * 200 * maxLoad;

    const ledMa =
      HW_STATE.sleepMode === 'NONE' && HW_STATE.displayOn ? HW_STATE.lastPeakMa : 0;
    HW_STATE.totalDrawMa = socMa + ledMa;
  },

  snapshot() {
    const sram = this.sramUsage();
    const psram = this.psramUsage();
    const flash = this.flashUsage();

    return {
      sleepMode: HW_STATE.sleepMode,
      sleepUntil: HW_STATE.sleepUntil,
      temperatureC: Number(HW_STATE.temperatureC.toFixed(1)),
      tempWarning: HW_STATE.temperatureC > HW_CONFIG.TEMP_WARN_C,
      coreLoad: HW_STATE.coreLoad.map((v) => Number((v * 100).toFixed(1))),
      freqMHz: HW_STATE.freqMHz,
      throttleActive: HW_STATE.throttleActive,
      sram: { usedKb: Math.round(sram.usedBytes / 1024), totalKb: sram.totalBytes / 1024 },
      psram: { usedKb: Math.round(psram.usedBytes / 1024), totalKb: psram.totalBytes / 1024 },
      flash: {
        usedKb: Math.round(flash.usedBytes / 1024),
        totalKb: flash.totalBytes / 1024,
        programKb: Math.round(flash.programBytes / 1024),
        pxfKb: Math.round(flash.pxfBytes / 1024),
      },
      totalDrawMa: Number((HW_STATE.totalDrawMa || 0).toFixed(1)),
      tasks: TASK_SCHEDULER.tasks.map((t) => ({ ...t })),
      pwm: PWM_CONTROLLER.snapshot(),
      nvs: { ...NVS.data },
      activeMode: HW_STATE.activeMode,
    };
  },
};

/* ============================================================
 * 13. Terminal-Telemetrie
 * ============================================================ */
const SERIAL_LOG = [];
const EVENT_BUS = {
  clients: new Set(),

  addClient(response) {
    this.clients.add(response);
    response.on('close', () => this.clients.delete(response));
  },

  emit(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(frame);
      } catch {
        this.clients.delete(client);
      }
    }
  },
};

const TELEMETRY = {
  log(message) {
    const stamp = new Date().toISOString().substr(11, 8);
    SERIAL_LOG.push({ t: stamp, msg: message });
    if (SERIAL_LOG.length > 200) SERIAL_LOG.shift();
    EVENT_BUS.emit('log', { t: stamp, msg: message });
  },

  printBanner() {
    console.log('==============================================================');
    console.log('       IRONOO PIXEL FRAME | ESP32-S3 HARDWARE-SIMULATOR');
    console.log('==============================================================');
    console.log(`Board:      ${HW_CONFIG.BOARD_NAME}`);
    console.log(
      `Matrix:     ${HW_CONFIG.MATRIX_W}x${HW_CONFIG.MATRIX_H} WS2812B | GPIO ${HW_CONFIG.LED_PIN} | Serpentine: ${HW_CONFIG.SERPENTINE ? 'Ja' : 'Nein'}`,
    );
    console.log('Sicherheit: IRSC-v1 (ECDH P-256 + HKDF-SHA256 + AES-256-GCM)');
    console.log(`Device-ID:  ${SIM_PAIRING.deviceId} | Pairing-PIN: ${SIM_PAIRING.pin}`);
    console.log(
      `Netzteil:   ${HW_CONFIG.VOLTAGE_V.toFixed(1)} V / ${HW_CONFIG.PSU_MAX_MA} mA | Softwarelimit: ${HW_CONFIG.SOFTWARE_LIMIT_MA} mA`,
    );
    console.log(
      `Speicher:   Flash ${(HW_CONFIG.TOTAL_FLASH_BYTES / 1048576).toFixed(0)} MB | SRAM ${(HW_CONFIG.TOTAL_SRAM_BYTES / 1024)} KB | PSRAM ${(HW_CONFIG.TOTAL_PSRAM_BYTES / 1048576).toFixed(0)} MB`,
    );
    console.log(`Simulator:  http://${HW_CONFIG.HOST}:${HW_CONFIG.PORT}`);
    console.log(`Erlaubt:    ${HW_CONFIG.APP_ORIGIN}`);
    console.log('==============================================================\n');
  },

  printFullReport(buffer, reason) {
    const hasPxf = Buffer.isBuffer(buffer) && buffer.length >= 8;
    const frames = hasPxf ? buffer.readUInt16LE(4) : 0;
    const delay = hasPxf ? buffer.readUInt16LE(6) : HW_STATE.frameDelayMs;
    const power = POWER_ENGINE.evaluate(buffer, HW_STATE.brightness);
    const frameBytes = frames * HW_CONFIG.BYTES_PER_FRAME;
    const flashBytes = hasPxf ? HW_STATE.storedPxfBytes : 0;
    const fps = delay > 0 ? 1000 / delay : 0;
    const psramPercent = (frameBytes / HW_CONFIG.TOTAL_PSRAM_BYTES) * 100;
    const flashPercent = (flashBytes / HW_CONFIG.TOTAL_FLASH_BYTES) * 100;

    console.log(`\n+-- ${reason} ${'-'.repeat(Math.max(1, 52 - reason.length))}`);
    console.log('| HARDWARE & SPEICHER');
    const format =
      HW_STATE.currentPxfFormat === 'PXF1' ? 'PXF1 Legacy (in RAM erweitert)' : 'PXF2';
    console.log(
      `| Datei:       ${
        hasPxf
          ? `${flashBytes} Byte (${(flashBytes / 1024).toFixed(2)} KB) | ${format}, ${frames} Frame(s), ${delay} ms, ${fps.toFixed(2)} FPS`
          : 'Noch kein PXF-Bild gespeichert'
      }`,
    );
    console.log(
      `| Flash:       ${(flashBytes / 1024).toFixed(2)} / ${(HW_CONFIG.TOTAL_FLASH_BYTES / 1024).toFixed(0)} KB (${flashPercent.toFixed(4)}%)`,
    );
    console.log(
      `| PSRAM:       ${(frameBytes / 1024).toFixed(2)} / ${(HW_CONFIG.TOTAL_PSRAM_BYTES / 1024).toFixed(0)} KB (${psramPercent.toFixed(4)}%)`,
    );
    console.log('| STROM & SCHUTZ');
    console.log(
      `| Helligkeit:  ${HW_STATE.brightness}/255 angefordert -> ${power.safeBrightness}/255 effektiv`,
    );
    console.log(
      `| Stromschätzung: ${power.finalMa.toFixed(2)} mA${
        hasPxf ? ` | Frame ${power.peakFrame}` : ''
      } | ${power.watts.toFixed(2)} W`,
    );
    console.log(
      `| Netzteil:    ${power.psuLoadPct.toFixed(2)}% von ${HW_CONFIG.PSU_MAX_MA} mA (${(
        HW_CONFIG.PSU_MAX_MA - power.finalMa
      ).toFixed(2)} mA Reserve)`,
    );
    console.log(
      `| Softwarelimit: ${
        power.limited ? `AKTIV (vorher ${power.rawPeakMa.toFixed(2)} mA)` : 'INAKTIV'
      }`,
    );
    console.log('| FRAME 1 (R=Rot, G=Grün, B=Blau, #=hell, +=Farbe, .=aus)');

    if (hasPxf) this.printAsciiPreview(buffer);
    else console.log('|   (keine Vorschau vorhanden)');

    console.log('+--------------------------------------------------------------\n');
    this.log(`PXF: ${reason} | ${frames} Frames @ ${delay} ms | ${power.finalMa.toFixed(1)} mA`);
  },

  printAsciiPreview(buffer) {
    const ledFrame = mapFrameToLeds(buffer);
    for (let y = 0; y < HW_CONFIG.MATRIX_H; y += 1) {
      let row = '|   ';
      for (let x = 0; x < HW_CONFIG.MATRIX_W; x += 1) {
        const offset = getPixelIndex(x, y) * 3;
        const red = ledFrame[offset];
        const green = ledFrame[offset + 1];
        const blue = ledFrame[offset + 2];
        const luminance = red + green + blue;

        if (luminance === 0) row += '. ';
        else if (red > green + 60 && red > blue + 60) row += 'R ';
        else if (green > red + 60 && green > blue + 60) row += 'G ';
        else if (blue > red + 60 && blue > green + 60) row += 'B ';
        else if (luminance > 550) row += '# ';
        else row += '+ ';
      }
      console.log(row);
    }
  },
};

/* ============================================================
 * 14. Eingebettete Web-Fallback-Dateien
 * ============================================================ */
const EMBEDDED_WEB = {
  'index.html': `<!DOCTYPE html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Ironoo ESP32-S3 Simulator (64x64)</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header>
    <h1>Ironoo ESP32-S3 Hardware-Simulator (64&times;64)</h1>
    <div class="statusbar">
      <span class="badge ok">IRSC-v1 AKTIV</span>
      <span class="badge">PIN: 1234</span>
    </div>
  </header>
  <div class="grid">
    <section class="panel wide">
      <h2>Simulator-Hinweis</h2>
      <p class="hint">
        Die unverschl&uuml;sselte Legacy-API ist deaktiviert. Steuere diesen Simulator direkt
        &uuml;ber die Ironoo Web-App (IRSC Ende-zu-Ende-verschl&uuml;sselt).
      </p>
    </section>
  </div>
  <script src="/app.js"></script>
</body>
</html>`,
  'style.css': `*{box-sizing:border-box;margin:0;padding:0}
body{font-family:'Segoe UI',system-ui,sans-serif;background:#14161c;color:#d8dce6;padding:16px}
header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;margin-bottom:16px;gap:8px}
h1{font-size:1.25rem;color:#7dd3fc}
.statusbar{display:flex;gap:8px;flex-wrap:wrap}
.badge{background:#232733;border-radius:6px;padding:4px 10px;font-size:.8rem}
.badge.ok{background:#14532d;color:#86efac}
.grid{display:grid;gap:16px}
.panel{background:#1c1f2b;border:1px solid #2a2e3d;border-radius:10px;padding:16px}
.panel.wide{grid-column:1/-1}
.panel h2{font-size:.95rem;color:#93c5fd;margin-bottom:12px;text-transform:uppercase;letter-spacing:.05em}
.hint{font-size:.85rem;color:#9aa3b5;line-height:1.5}`,
  'app.js': `'use strict';`,
};

/* ============================================================
 * 15. HTTP-Server und IRSC-API
 * ============================================================ */
const API_SERVER = {
  setSecurityHeaders(response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  },

  isAllowedOrigin(origin) {
    if (!origin) return true;
    try {
      const url = new URL(origin);
      const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      const allowedOrigins = new Set([
        HW_CONFIG.APP_ORIGIN,
        `http://${HW_CONFIG.HOST}:${HW_CONFIG.PORT}`,
        `http://localhost:${HW_CONFIG.PORT}`,
      ]);
      return (
        isLoopback &&
        (allowedOrigins.has(url.origin) ||
          url.hostname === '127.0.0.1' ||
          url.hostname === 'localhost')
      );
    } catch {
      return false;
    }
  },

  setCorsHeaders(response, origin) {
    response.setHeader('Vary', 'Origin');
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  },

  sendJson(response, statusCode, data) {
    response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  },

  sendError(response, statusCode, message) {
    response.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(message);
  },

  setIrscSession(session) {
    irscSession = {
      clientToDeviceKey: Buffer.from(session.clientToDeviceKey),
      deviceToClientKey: Buffer.from(session.deviceToClientKey),
      clientNoncePrefix: Buffer.from(session.clientNoncePrefix),
      deviceNoncePrefix: Buffer.from(session.deviceNoncePrefix),
      lastClientCounter: BigInt(session.lastClientCounter || 0),
      deviceCounter: BigInt(session.deviceCounter || 0),
    };
    HW_STATE.paired = true;
    HW_STATE.errorCode = HW_STATE.currentPxf.length > 0 ? '' : 'E02';
    persistIrscSession();
  },

  clearIrscSession() {
    irscSession = null;
    HW_STATE.paired = false;
    HW_STATE.errorCode = 'E04';
    persistIrscSession();
  },

  async handlePair(request, response) {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      this.sendError(response, 405, 'Pairing erfordert POST.');
      return;
    }

    let body;
    try {
      const raw = await this.readBody(request, 16 * 1024);
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      this.sendError(response, 400, 'Ungültige Pairing-Anfrage.');
      return;
    }

    if (
      !body ||
      body.deviceId !== SIM_PAIRING.deviceId ||
      typeof body.clientPublicKey !== 'string' ||
      typeof body.packet !== 'string'
    ) {
      this.sendError(response, 400, 'Geräte-ID oder Pairing-Daten stimmen nicht überein.');
      return;
    }

    try {
      const clientPublicKey = IRSC_PROTOCOL.decodeBase64Url(body.clientPublicKey);
      const packet = IRSC_PROTOCOL.decodeBase64Url(body.packet);

      const transcript = new TextEncoder().encode(
        `IRSC-v1|${SIM_PAIRING.deviceId}|${body.clientPublicKey}|${IRSC_PROTOCOL.encodeBase64Url(
          SIM_PAIRING.publicKeyRaw,
        )}`,
      );
      const derived = await SIM_PAIRING.deriveDeviceKeys(clientPublicKey, transcript);

      const message = await IRSC_PROTOCOL.decode({
        packet,
        key: derived.clientToDeviceKey,
        noncePrefix: derived.clientNoncePrefix,
        lastCounter: 0n,
      });

      const command = JSON.parse(Buffer.from(message.payload).toString('utf8'));
      const valid =
        message.type === 2 && command.command === 'pair' && command.pin === SIM_PAIRING.pin;

      if (!valid) {
        this.setIrscSession({ ...derived, lastClientCounter: message.counter, deviceCounter: 0n });
        await this.sendIrscResponse(response, { error: 'SEC_ERR_01' });
        this.clearIrscSession();
        return;
      }

      this.setIrscSession({ ...derived, lastClientCounter: message.counter, deviceCounter: 0n });
      TELEMETRY.log(`IRSC: Erfolgreich gekoppelt mit ${SIM_PAIRING.deviceId}`);
      console.log(`[IRSC] Gerät erfolgreich gekoppelt (${SIM_PAIRING.deviceId})`);

      irscSession.deviceCounter += 1n;
      persistIrscSession();

      const replyPacket = await IRSC_PROTOCOL.encode({
        key: irscSession.deviceToClientKey,
        noncePrefix: irscSession.deviceNoncePrefix,
        type: 4,
        counter: irscSession.deviceCounter,
        payload: Buffer.from(JSON.stringify({ paired: true }), 'utf8'),
      });

      this.sendJson(response, 200, { packet: IRSC_PROTOCOL.encodeBase64Url(replyPacket) });
    } catch (error) {
      console.error(`[IRSC] Pairing-Fehler: ${error.message}`);
      this.sendError(response, 400, `Pairing fehlgeschlagen: ${error.message}`);
    }
  },

  async sendIrscResponse(response, payload) {
    if (!irscSession) {
      this.sendError(response, 401, 'Pairing erforderlich.');
      return;
    }

    irscSession.deviceCounter += 1n;
    persistIrscSession();

    const packet = await IRSC_PROTOCOL.encode({
      key: irscSession.deviceToClientKey,
      noncePrefix: irscSession.deviceNoncePrefix,
      type: 4,
      counter: irscSession.deviceCounter,
      payload: Buffer.from(JSON.stringify(payload), 'utf8'),
    });

    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    response.end(Buffer.from(packet));
  },

  async handleSecure(request, response) {
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST, OPTIONS');
      this.sendError(response, 405, 'IRSC erfordert POST.');
      return;
    }
    if (!irscSession) {
      this.sendError(response, 401, 'Pairing erforderlich.');
      return;
    }

    let packet;
    try {
      packet = await this.readBody(request, IRSC_PROTOCOL.MAX_PACKET_BYTES);
    } catch (error) {
      this.sendError(response, 413, error.message);
      return;
    }

    let message;
    try {
      message = await IRSC_PROTOCOL.decode({
        packet,
        key: irscSession.clientToDeviceKey,
        noncePrefix: irscSession.clientNoncePrefix,
        lastCounter: irscSession.lastClientCounter,
      });
    } catch (error) {
      if (!(error instanceof IRSC_PROTOCOL.ProtocolError)) throw error;
      console.warn(`[IRSC] Paket abgelehnt (${error.code}): ${error.message}`);
      await this.sendIrscResponse(response, { error: error.code });
      return;
    }

    irscSession.lastClientCounter = message.counter;
    persistIrscSession();

    try {
      const result = await this.processSecureMessage(message);
      await this.sendIrscResponse(response, result);
    } catch (error) {
      console.error(`[IRSC] Verarbeitung fehlgeschlagen: ${error.message}`);
      await this.sendIrscResponse(response, { error: 'SEC_ERR_03' });
    }
  },

  async processSecureMessage(message) {
    if (message.type === 1) {
      return this.handlePxfUpload(message.payload);
    }

    if (message.type === 2 || message.type === 3) {
      const command = JSON.parse(Buffer.from(message.payload).toString('utf8'));
      if (!command || typeof command !== 'object' || Array.isArray(command)) {
        return { error: 'SEC_ERR_03' };
      }
      return this.handleCommand(command, message.type);
    }

    return { error: 'SEC_ERR_03' };
  },

  handlePxfUpload(payload) {
    const pxfBuf = Buffer.from(payload);
    const saved = STORAGE_SIM.savePxfAtomic(pxfBuf);
    if (!saved.ok) {
      HW_STATE.errorCode = 'E03';
      console.warn(`[IRSC-UPLOAD] Abgelehnt: ${saved.error}`);
      return { error: 'SEC_ERR_07' };
    }

    if (HW_STATE.sleepMode !== 'NONE') {
      SLEEP_MANAGER.wake('IRSC-Upload (Interrupt)');
    }

    HW_STATE.currentPxf = pxfBuf;
    HW_STATE.currentPxfFormat = 'PXF2';
    HW_STATE.storedPxfBytes = pxfBuf.length;
    HW_STATE.frameDelayMs = saved.delay;
    HW_STATE.totalUploads += 1;
    HW_STATE.displayOn = true;
    HW_STATE.activeMode = 'ANIMATION';
    HW_STATE.errorCode = '';

    TELEMETRY.printFullReport(pxfBuf, `IRSC UPLOAD #${HW_STATE.totalUploads}`);
    return { ok: true };
  },

  handleCommand(command, messageType) {
    switch (command.command) {
      case 'status':
        return this.getStatus();

      case 'display': {
        if (typeof command.on !== 'boolean') return { error: 'SEC_ERR_03' };
        if (HW_STATE.sleepMode !== 'NONE' && command.on) {
          SLEEP_MANAGER.wake('IRSC Display-Ein');
        }
        HW_STATE.displayOn = command.on;
        TELEMETRY.log(`IRSC: Display ${HW_STATE.displayOn ? 'EIN' : 'AUS'}`);
        return { displayOn: HW_STATE.displayOn };
      }

      case 'settings': {
        const settings = this.parseSettings(
          new URL('http://localhost/'),
          Buffer.from(JSON.stringify(command.settings || {}), 'utf8'),
        );
        let brightnessChanged = false;

        if (settings.brightness !== undefined && settings.brightness !== HW_STATE.brightness) {
          HW_STATE.brightness = settings.brightness;
          brightnessChanged = true;
        }
        if (settings.delay !== undefined && settings.delay !== HW_STATE.frameDelayMs) {
          HW_STATE.frameDelayMs = settings.delay;
          console.log(
            `[TIMER] Frame-Geschwindigkeit: ${settings.delay} ms (${(
              1000 / settings.delay
            ).toFixed(2)} FPS)`,
          );
        }
        HW_STATE.activeMode = 'ANIMATION';

        if (brightnessChanged) {
          TELEMETRY.printFullReport(HW_STATE.currentPxf, 'HELLIGKEIT GEÄNDERT (IRSC)');
        }
        return this.getStatus();
      }

      case 'test':
        HW_STATE.activeMode = 'LED_TEST';
        console.log(
          `[HARDWARE-TEST] IRSC RGB-Test für ${HW_CONFIG.NUM_LEDS} LEDs | GPIO ${HW_CONFIG.LED_PIN}`,
        );
        TELEMETRY.log(`TEST: Verschlüsselter RGB-Lauf über ${HW_CONFIG.NUM_LEDS} LEDs`);
        return { ok: true };

      case 'wifi':
        if (messageType === 3) return { error: 'SEC_ERR_01' };
        return { error: 'SEC_ERR_03' };

      default:
        return { error: 'SEC_ERR_03' };
    }
  },

  readBody(request, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let settled = false;

      request.on('data', (chunk) => {
        if (settled) return;
        size += chunk.length;
        if (size > maxBytes) {
          settled = true;
          reject(new Error(`Anfrage überschreitet das Limit von ${maxBytes} Byte.`));
          request.resume();
          return;
        }
        chunks.push(chunk);
      });

      request.on('end', () => {
        if (!settled) {
          settled = true;
          resolve(Buffer.concat(chunks, size));
        }
      });

      request.on('error', (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
    });
  },

  parseSettings(url, body) {
    const settings = {};

    if (url.searchParams.has('b')) settings.brightness = url.searchParams.get('b');
    if (url.searchParams.has('s')) settings.delay = url.searchParams.get('s');

    if (body && body.length > 0) {
      let parsed;
      try {
        parsed = JSON.parse(body.toString('utf8'));
      } catch {
        throw new Error('Einstellungen enthalten kein gültiges JSON.');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Einstellungen müssen als JSON-Objekt gesendet werden.');
      }
      if (Object.prototype.hasOwnProperty.call(parsed, 'brightness')) {
        settings.brightness = parsed.brightness;
      }
      if (Object.prototype.hasOwnProperty.call(parsed, 'delay')) {
        settings.delay = parsed.delay;
      }
      if (Object.prototype.hasOwnProperty.call(parsed, 'speed')) {
        settings.delay = parsed.speed;
      }
    }

    const ranges = [
      ['brightness', 4, 255],
      ['delay', 30, 2000],
    ];
    for (const [key, min, max] of ranges) {
      if (settings[key] === undefined) continue;
      const value = Number(settings[key]);
      if (!Number.isFinite(value) || !Number.isInteger(value)) {
        throw new Error(`Ungültiger Wert für ${key}; erwartet wird eine ganze Zahl.`);
      }
      settings[key] = Math.max(min, Math.min(max, value));
    }
    return settings;
  },

  getStatus() {
    const pxf = HW_STATE.currentPxf;
    const frameCount = pxf.length >= 8 ? pxf.readUInt16LE(4) : 0;
    const psramUsedBytes = frameCount * HW_CONFIG.BYTES_PER_FRAME;

    return {
      status: 'online',
      paired: HW_STATE.paired,
      errorCode: HW_STATE.errorCode,
      displayOn: HW_STATE.displayOn,
      displayDriver: HW_CONFIG.DISPLAY_DRIVER,
      board: HW_CONFIG.BOARD_NAME,
      matrix: {
        width: HW_CONFIG.MATRIX_W,
        height: HW_CONFIG.MATRIX_H,
        leds: HW_CONFIG.NUM_LEDS,
        bytesPerFrame: HW_CONFIG.BYTES_PER_FRAME,
        serpentine: HW_CONFIG.SERPENTINE,
      },
      uptimeSec: Math.floor((Date.now() - HW_STATE.startTime) / 1000),
      brightness: HW_STATE.brightness,
      safeBrightness: HW_STATE.safeBrightness,
      frameDelayMs: HW_STATE.frameDelayMs,
      currentMa: Number(HW_STATE.lastPeakMa.toFixed(2)),
      currentIsEstimate: true,
      limiterActive: HW_STATE.limiterActive,
      totalUploads: HW_STATE.totalUploads,
      flashUsedBytes: HW_STATE.storedPxfBytes,
      psramUsedBytes,
      freeHeap: HW_CONFIG.TOTAL_PSRAM_BYTES - psramUsedBytes,
      hardware: HARDWARE_MONITOR.snapshot(),
    };
  },

  handleEvents(request, response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    response.write(`event: telemetry\ndata: ${JSON.stringify(HARDWARE_MONITOR.snapshot())}\n\n`);
    response.write(`event: status\ndata: ${JSON.stringify(this.getStatus())}\n\n`);
    response.write(`event: log-history\ndata: ${JSON.stringify(SERIAL_LOG.slice(-50))}\n\n`);
    EVENT_BUS.addClient(response);
  },

  handleRequest(request, response) {
    this.setSecurityHeaders(response);

    const origin = request.headers.origin;
    if (!this.isAllowedOrigin(origin)) {
      this.sendError(response, 403, 'Zugriff nur von lokalen Browser-Urspruengen erlaubt.');
      return;
    }
    this.setCorsHeaders(response, origin);
    TASK_SCHEDULER.notifyHttp();

    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    let url;
    try {
      url = new URL(request.url, `http://localhost:${HW_CONFIG.PORT}`);
    } catch {
      this.sendError(response, 400, 'Ungültige URL.');
      return;
    }

    // --- API-Routen ---
    if (url.pathname === '/api/pair') {
      void this.handlePair(request, response);
      return;
    }

    if (url.pathname === '/api/unpair') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST, OPTIONS');
        this.sendError(response, 405, 'Unpair erfordert POST.');
        return;
      }
      request.resume();
      this.clearIrscSession();
      TELEMETRY.log('IRSC: Pairing zurückgesetzt (Werksreset)');
      this.sendJson(response, 200, { ok: true, paired: false });
      return;
    }

    if (url.pathname === '/api/sim-pairing') {
      this.sendJson(response, 200, {
        simulator: true,
        deviceId: SIM_PAIRING.deviceId,
        pin: SIM_PAIRING.pin,
        qr: SIM_PAIRING.qrPayload,
      });
      return;
    }

    if (url.pathname === '/api/secure') {
      void this.handleSecure(request, response);
      return;
    }

    if (url.pathname === '/api/status') {
      if (request.method !== 'GET') {
        response.setHeader('Allow', 'GET, OPTIONS');
        this.sendError(response, 405, 'Status erfordert GET.');
        return;
      }
      this.sendJson(response, 200, this.getStatus());
      return;
    }

    // --- Deaktivierte Legacy-API ---
    const legacyApiPaths = new Set([
      '/api/settings', '/api/display', '/api/test', '/api/upload',
      '/api/events', '/api/sleep', '/api/wake', '/api/pwm', '/api/nvs',
    ]);
    if (legacyApiPaths.has(url.pathname)) {
      request.resume();
      this.sendError(response, 410, 'Unverschlüsselte API deaktiviert. Verwende IRSC.');
      return;
    }

    // --- Statische Dateien ---
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET, OPTIONS');
      this.sendError(response, 405, 'Methode nicht erlaubt.');
      return;
    }

    const webFile = STORAGE_SIM.getWebFile(url.pathname);
    if (!webFile) {
      this.sendError(response, 404, 'Datei nicht gefunden.');
      return;
    }

    const contentTypes = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
    };
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(webFile.fileName)],
    });

    const stream = fs.createReadStream(webFile.filePath);
    stream.on('error', (error) => {
      console.error(`[HTTP] Datei konnte nicht gelesen werden: ${error.message}`);
      if (!response.headersSent) this.sendError(response, 500, 'Datei konnte nicht gelesen werden.');
      else response.destroy(error);
    });
    stream.pipe(response);
  },

  async start() {
    await SIM_PAIRING.init();
    STORAGE_SIM.init();
    NVS.init();

    const restored = restoreIrscSession();
    HW_STATE.totalBoots = Number(NVS.get('bootCount') || '1');

    TELEMETRY.printBanner();
    TELEMETRY.log(
      `BOOT #${HW_STATE.totalBoots} – Simulator gestartet (${
        restored ? 'IRSC-Sitzung wiederhergestellt' : 'bereit zum Pairing'
      })`,
    );

    const server = http.createServer((request, response) => {
      this.handleRequest(request, response);
    });

    server.on('error', (error) => {
      console.error(`[SERVER] HTTP-Serverfehler: ${error.message}`);
      process.exitCode = 1;
    });

    server.headersTimeout = 10_000;
    server.requestTimeout = 60_000;
    server.keepAliveTimeout = 5_000;

    server.listen(HW_CONFIG.PORT, HW_CONFIG.HOST, () => {
      console.log(`[SERVER] Lauscht auf http://${HW_CONFIG.HOST}:${HW_CONFIG.PORT}`);
      console.log(
        `[PAIRING] Status:  ${restored ? 'Bereits gekoppelt (irsc-session.json)' : 'Nicht gekoppelt'}`,
      );
      console.log(`[PAIRING] PIN:     ${SIM_PAIRING.pin}`);
      console.log(`[PAIRING] QR-Code: ${SIM_PAIRING.qrPayload}\n`);

      if (HW_STATE.currentPxf.length > 0) {
        TELEMETRY.printFullReport(HW_STATE.currentPxf, 'GESPEICHERTE DATEI GELADEN');
      }
    });

    setInterval(() => {
      HARDWARE_MONITOR.tick();
      EVENT_BUS.emit('telemetry', HARDWARE_MONITOR.snapshot());
      EVENT_BUS.emit('status', this.getStatus());
    }, 500);

    setInterval(() => {
      TELEMETRY.log(
        `TELEM: T=${HW_STATE.temperatureC.toFixed(1)}C | Core0=${(
          HW_STATE.coreLoad[0] * 100
        ).toFixed(0)}% | Core1=${(HW_STATE.coreLoad[1] * 100).toFixed(0)}% | ${
          HW_STATE.freqMHz
        } MHz | ${HW_STATE.totalDrawMa.toFixed(1)} mA`,
      );
    }, 5000);
  },
};

/* ============================================================
 * 16. Start & Export
 * ============================================================ */
if (require.main === module) void API_SERVER.start();

module.exports = {
  HW_CONFIG,
  STORAGE_SIM,
  POWER_ENGINE,
  API_SERVER,
  IRSC_PROTOCOL,
  SIM_PAIRING,
  getPixelIndex,
  mapFrameToLeds,
  migrateLegacyPxf,
};