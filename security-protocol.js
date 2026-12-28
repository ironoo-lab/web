(() => {
  "use strict";

  const HEADER_BYTES = 32;
  const TAG_BYTES = 16;
  const COUNTER_BYTES = 8;
  const MAX_PACKET_BYTES = 8 + (120 * 64 * 64 * 3) + HEADER_BYTES + COUNTER_BYTES + TAG_BYTES;
  const MAGIC = [0x49, 0x52, 0x53, 0x43];
  const cryptoApi = globalThis.crypto;

  class ProtocolError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "ProtocolError";
      this.code = code;
    }
  }

  function concat(...parts) {
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const result = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  function asBytes(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    throw new TypeError("IRSC-Daten müssen Uint8Array oder ArrayBuffer sein.");
  }

  function encodeBase64Url(bytes) {
    let binary = "";
    for (const byte of asBytes(bytes)) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function decodeBase64Url(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) {
      throw new TypeError("Ungültige Base64URL-Daten.");
    }
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  }

  function writeCounter(view, offset, counter) {
    const value = BigInt(counter);
    if (value < 1n || value > 0xffffffffffffffffn) {
      throw new RangeError("IRSC-Counter außerhalb des 64-Bit-Bereichs.");
    }
    view.setBigUint64(offset, value, true);
  }

  function nonceFor(prefix, counter) {
    const noncePrefix = asBytes(prefix);
    if (noncePrefix.length !== 4) throw new RangeError("IRSC-Nonce-Prefix muss 4 Byte lang sein.");
    const nonce = new Uint8Array(12);
    nonce.set(noncePrefix);
    writeCounter(new DataView(nonce.buffer), 4, counter);
    return nonce;
  }

  async function importAesKey(rawKey, usages) {
    const raw = asBytes(rawKey);
    if (raw.length !== 32) throw new RangeError("IRSC benötigt einen AES-256-Schlüssel.");
    return cryptoApi.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, usages);
  }

  async function deriveSession(privateKey, peerPublicKey, salt, transcript) {
    const peerKey = await cryptoApi.subtle.importKey(
      "raw",
      asBytes(peerPublicKey),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const shared = new Uint8Array(await cryptoApi.subtle.deriveBits(
      { name: "ECDH", public: peerKey },
      privateKey,
      256,
    ));
    const hkdfKey = await cryptoApi.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
    shared.fill(0);
    const info = concat(new TextEncoder().encode("IRSC-v1-session"), asBytes(transcript));
    const material = new Uint8Array(await cryptoApi.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: asBytes(salt), info },
      hkdfKey,
      104 * 8,
    ));
    return {
      clientToDevice: await importAesKey(material.slice(0, 32), ["encrypt"]),
      deviceToClient: await importAesKey(material.slice(32, 64), ["decrypt"]),
      clientNoncePrefix: material.slice(64, 68),
      deviceNoncePrefix: material.slice(68, 72),
      pairingProofKey: material.slice(72, 104),
    };
  }

  async function encode({ key, noncePrefix, type, flags = 0, counter, payload }) {
    const plainPayload = asBytes(payload);
    if (![1, 2, 3, 4].includes(type)) throw new RangeError("Ungültiger IRSC-Nachrichtentyp.");
    if (!Number.isInteger(flags) || flags < 0 || flags > 0xffff) throw new RangeError("Ungültige IRSC-Flags.");
    const counterValue = BigInt(counter);
    const plaintext = new Uint8Array(COUNTER_BYTES + plainPayload.length);
    writeCounter(new DataView(plaintext.buffer), 0, counterValue);
    plaintext.set(plainPayload, COUNTER_BYTES);

    const header = new Uint8Array(HEADER_BYTES);
    header.set(MAGIC, 0);
    header[4] = 1;
    header[5] = type;
    const headerView = new DataView(header.buffer);
    headerView.setUint16(6, flags, true);
    headerView.setUint32(8, plaintext.length, true);
    header.set(nonceFor(noncePrefix, counterValue), 12);
    writeCounter(headerView, 24, counterValue);
    const cryptoKey = typeof CryptoKey !== "undefined" && key instanceof CryptoKey
      ? key
      : await importAesKey(key, ["encrypt"]);
    const ciphertextAndTag = new Uint8Array(await cryptoApi.subtle.encrypt(
      { name: "AES-GCM", iv: header.slice(12, 24), additionalData: header, tagLength: 128 },
      cryptoKey,
      plaintext,
    ));
    return concat(header, ciphertextAndTag);
  }

  async function decode({ packet, key, noncePrefix, lastCounter = 0n }) {
    const bytes = asBytes(packet);
    if (bytes.length < HEADER_BYTES + COUNTER_BYTES + TAG_BYTES || bytes.length > MAX_PACKET_BYTES) {
      throw new ProtocolError("SEC_ERR_03", "IRSC-Paketlänge ist ungültig.");
    }
    if (MAGIC.some((value, index) => bytes[index] !== value) || bytes[4] !== 1 ||
        ![1, 2, 3, 4].includes(bytes[5])) {
      throw new ProtocolError("SEC_ERR_03", "IRSC-Header oder Version ist ungültig.");
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const flags = view.getUint16(6, true);
    const ciphertextLength = view.getUint32(8, true);
    const counter = view.getBigUint64(24, true);
    if (flags !== 0 || ciphertextLength < COUNTER_BYTES ||
        bytes.length !== HEADER_BYTES + ciphertextLength + TAG_BYTES) {
      throw new ProtocolError("SEC_ERR_03", "IRSC-Headerlänge oder Flags sind ungültig.");
    }
    if (counter <= BigInt(lastCounter)) {
      throw new ProtocolError("SEC_ERR_04", "IRSC-Replay oder veralteter Counter.");
    }
    const expectedNonce = nonceFor(noncePrefix, counter);
    if (expectedNonce.some((value, index) => bytes[12 + index] !== value)) {
      throw new ProtocolError("SEC_ERR_03", "IRSC-Nonce passt nicht zum Counter.");
    }
    const cryptoKey = typeof CryptoKey !== "undefined" && key instanceof CryptoKey
      ? key
      : await importAesKey(key, ["decrypt"]);
    let plaintext;
    try {
      plaintext = new Uint8Array(await cryptoApi.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(12, 24),
          additionalData: bytes.slice(0, HEADER_BYTES),
          tagLength: 128,
        },
        cryptoKey,
        bytes.slice(HEADER_BYTES),
      ));
    } catch {
      throw new ProtocolError("SEC_ERR_06", "IRSC-Authentifizierung fehlgeschlagen.");
    }
    if (plaintext.length < COUNTER_BYTES ||
        new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength)
          .getBigUint64(0, true) !== counter) {
      throw new ProtocolError("SEC_ERR_03", "Verschlüsselter IRSC-Counter stimmt nicht überein.");
    }
    return {
      type: bytes[5],
      flags,
      counter,
      payload: plaintext.slice(COUNTER_BYTES),
    };
  }

  const protocol = Object.freeze({
    HEADER_BYTES,
    TAG_BYTES,
    MAX_PACKET_BYTES,
    ProtocolError,
    concat,
    encodeBase64Url,
    decodeBase64Url,
    importAesKey,
    deriveSession,
    encode,
    decode,
  });

  globalThis.IRSC_PROTOCOL = protocol;
  if (typeof module !== "undefined" && module.exports) module.exports = protocol;
})();
