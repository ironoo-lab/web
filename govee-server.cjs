"use strict";
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const root = __dirname;
const port = Number(process.env.IRONOO_PORT || 8765);
const key = process.env.GOVEE_API_KEY;
const base = "https://openapi.api.govee.com/router/api/v1";
async function govee(route, payload) {
  if (!key) throw new Error("GOVEE_API_KEY ist beim Start des lokalen Dienstes erforderlich.");
  const response = await fetch(base + route, {
    method: payload ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "Govee-API-Key": key },
    ...(payload ? { body: JSON.stringify({ requestId: randomUUID(), payload }) } : {}),
    signal: AbortSignal.timeout(12000)
  });
  const result = await response.json();
  if (!response.ok || result.code !== 200) throw new Error(response.status === 429
    ? "Govee-Anfragelimit erreicht. Bitte kurz warten." : "Govee: " + (result.msg || response.status));
  return result.data ?? result.payload ?? {};
}
const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8",
  ".css":"text/css; charset=utf-8", ".json":"application/json", ".svg":"image/svg+xml",
  ".png":"image/png", ".ico":"image/x-icon", ".webp":"image/webp" };
function json(res, code, data) {
  res.writeHead(code, { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16384) throw new Error("Anfrage zu groß.");
  }
  return JSON.parse(body);
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/govee/devices" && req.method === "GET") {
      const data = await govee("/user/devices");
      return json(res, 200, { devices: (Array.isArray(data) ? data : data.list || []).filter(d => d.type === "devices.types.light" || (!d.type && d.capabilities?.some(c => c.instance === "colorRgb" || c.instance === "brightness"))) });
    }
    if (req.method === "POST" && ["/api/govee/control", "/api/govee/scenes"].includes(url.pathname)) {
      const body = await readBody(req);
      if (typeof body.sku !== "string" || typeof body.device !== "string") throw new Error("Gerät fehlt.");
      const payload = { sku: body.sku, device: body.device };
      if (url.pathname.endsWith("/control")) {
        if (!body.capability || typeof body.capability.type !== "string" ||
          typeof body.capability.instance !== "string" || body.capability.value === undefined)
          throw new Error("Funktion fehlt.");
        payload.capability = body.capability;
        return json(res, 200, await govee("/device/control", payload));
      }
      const scenes = await govee("/device/scenes", payload);
      let diy = [];
      try { diy = (await govee("/device/diy-scenes", payload)).capabilities || []; } catch {}
      return json(res, 200, { capabilities: [...(scenes.capabilities || []), ...diy] });
    }
    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "Unbekannte Anfrage." });
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "Methode nicht verfügbar." });
    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = path.resolve(root, "." + relative);
    if (!file.startsWith(root + path.sep) || !mime[path.extname(file)]) return json(res, 404, { error: "Datei fehlt." });
    const data = await fs.readFile(file);
    res.writeHead(200, { "Content-Type": mime[path.extname(file)] });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch (error) {
    json(res, error.code === "ENOENT" ? 404 : 400, { error: error.message });
  }
});
server.listen(port, "127.0.0.1", () => console.log("Ironoo mit Govee: http://127.0.0.1:" + server.address().port));
