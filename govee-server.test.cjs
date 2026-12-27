"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("Govee-Dienst verarbeitet Geräte, Szenen und Steuerung", async () => {
  let handler;
  const fakeHttp = { createServer(fn) {
    handler = fn;
    return { listen() {}, address() { return { port: 8765 }; } };
  } };
  const sandbox = {
    require(name) { return name === "node:http" ? fakeHttp : require(name); },
    __dirname, process: { env: { GOVEE_API_KEY: "test" } },
    console, URL, AbortSignal,
    fetch: async (url, options) => {
      let data;
      if (url.endsWith("/user/devices")) data = [{ sku: "H123", device: "demo",
        deviceName: "Streifen", type: "devices.types.light", capabilities: [] }];
      else if (url.endsWith("/device/scenes")) data = { capabilities: [
        { type: "devices.capabilities.dynamic_scene", instance: "lightScene",
          parameters: { options: [{ name: "Sunrise", value: { id: 1 } }] } }] };
      else if (url.endsWith("/device/diy-scenes")) data = { capabilities: [] };
      else if (url.endsWith("/device/control")) {
        assert.equal(JSON.parse(options.body).payload.capability.value, 1);
        data = {};
      } else throw Error("Unbekannte Anfrage");
      return { ok: true, json: async () => ({ code: 200, data }) };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "govee-server.cjs"), "utf8"), sandbox);
  async function request(route, body) {
    const req = { url: "/api/govee/" + route, method: body ? "POST" : "GET",
      async *[Symbol.asyncIterator]() { if (body) yield JSON.stringify(body); } };
    let code, result;
    await handler(req, { writeHead(n) { code = n; }, end(text) { result = JSON.parse(text); } });
    return { code, result };
  }
  assert.equal((await request("devices")).result.devices[0].device, "demo");
  const scenes = await request("scenes", { sku: "H123", device: "demo" });
  assert.equal(scenes.result.capabilities[0].parameters.options[0].name, "Sunrise");
  const control = await request("control", { sku: "H123", device: "demo",
    capability: { type: "devices.capabilities.on_off", instance: "powerSwitch", value: 1 } });
  assert.equal(control.code, 200);
});
