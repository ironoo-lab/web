"use strict";
// Lädt das Modul wie der Browser, also ohne require. Schlägt fehl, wenn Node-Code hineingerät.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("Krypto-Modul läuft im Browser und verschlüsselt hin und zurück", async () => {
  const context = vm.createContext({ crypto, TextEncoder, btoa, atob, Uint8Array, ArrayBuffer, CryptoKey });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "security-protocol.js"), "utf8"), context);
  const protocol = context.IRSC_PROTOCOL;
  const key = new Uint8Array(32).fill(7);
  const noncePrefix = new Uint8Array(4).fill(3);
  const packet = await protocol.encode({ key, noncePrefix, type: 2, counter: 1n, payload: new Uint8Array([1, 2, 3]) });
  const message = await protocol.decode({ packet, key, noncePrefix });
  assert.deepEqual([...message.payload], [1, 2, 3]);
  await assert.rejects(protocol.decode({ packet, key, noncePrefix, lastCounter: 1n }), { code: "SEC_ERR_04" });
});
