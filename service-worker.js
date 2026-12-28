"use strict";

/**
 * Ironoo Frame Studio – Service Worker
 * Verbesserte Version: robusteres Precaching, Größen-/Alterslimits,
 * Timeouts überall, korrektes Navigation-Caching.
 *
 * WICHTIG: CACHE_VERSION bei jedem Deployment hochzählen (v9 → v10 …),
 * damit Besucher garantiert die neue Version bekommen.
 */
const CACHE_PREFIX = "ironoo-frame-studio-";
const CACHE_VERSION = "v26";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${CACHE_VERSION}`;

// Limits für den Runtime-Cache (schont Speicher & Quota)
const MAX_RUNTIME_ITEMS = 60; // max. Anzahl Einträge
const MAX_RUNTIME_BYTES = 20 * 1024 * 1024; // max. 20 MB gesamt
const MAX_ENTRY_BYTES = 3 * 1024 * 1024; // einzelne Dateien > 3 MB nicht cachen
const MAX_ENTRY_AGE_MS = 30 * 24 * 60 * 60 * 1000; // Runtime-Eintrige nach 30 Tagen verwerfen

const NAVIGATION_TIMEOUT_MS = 4000;
const ASSET_TIMEOUT_MS = 6000;

const APP_INDEX = new URL("./index.html", self.registration.scope).href;

// Kritische App-Dateien (Sofort-Laden)
const APP_SHELL = [
  "./",
  "./index.html",
  "./style.css?v=10",
  "./vendor/jsQR.js",
  "./security-protocol.js?v=2",
  "./studio-tools.js?v=2",
  "./studio-help.js?v=2",
  "./app.js?v=15",
  "./home.js?v=6",
  "./govee.js?v=1",
  "./polish.js?v=4",
  "./produkt.html",
  "./produkt.css?v=2",
  "./produkt.js?v=2",
  "./legal.html",
  "./legal.css",
  "./manifest.json",
  "./assets/ironoo-logo.png",
  "./assets/ironoo-app-icon.svg",
  "./assets/ironoo-app-icon-192.png",
  "./assets/ironoo-app-icon-512.png",
  "./assets/ironoo-apple-touch-icon.png",
  "./assets/ironoo-favicon-32.png",
];

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

// Fetch mit Timeout (verhindert ewiges Warten bei schwachem WLAN)
const fetchWithTimeout = (request, timeoutMs) => {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() =>
    clearTimeout(id)
  );
};

// Prüft, ob eine Antwort überhaupt sinnvoll zu cachen ist
const isCacheable = (response) => {
  if (!response || !response.ok || response.type !== "basic") return false;
  // Dateien mit bekannter Größe > Limit überspringen
  const length = response.headers.get("content-length");
  if (length && Number(length) > MAX_ENTRY_BYTES) return false;
  return true;
};

// Speicherlimit einhalten: erst nach Größe, dann nach Anzahl kappen
const trimCache = async (cacheName) => {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();

  // 1) Nach Anzahl kappen (älteste zuerst löschen)
  if (keys.length > MAX_RUNTIME_ITEMS) {
    await Promise.all(
      keys
        .slice(0, keys.length - MAX_RUNTIME_ITEMS)
        .map((key) => cache.delete(key))
    );
    return;
  }

  // 2) Nach Gesamtgröße kappen
  let total = 0;
  const entries = [];
  for (const key of keys) {
    const response = await cache.match(key);
    if (!response) continue;
    const size = Number(response.headers.get("content-length")) || 0;
    total += size;
    entries.push({ key, size });
  }
  if (total <= MAX_RUNTIME_BYTES) return;
  for (const { key, size } of entries) {
    if (total <= MAX_RUNTIME_BYTES) break;
    await cache.delete(key);
    total -= size;
  }
};

// Alte Runtime-Einträge löschen (verhindert ewig wachsenden Cache)
const pruneExpiredEntries = async () => {
  const cache = await caches.open(RUNTIME_CACHE);
  const now = Date.now();
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    const cachedAt = Number(
      response?.headers.get("sw-cached-at") || 0
    );
    if (!cachedAt || now - cachedAt > MAX_ENTRY_AGE_MS) {
      await cache.delete(request);
    }
  }
};

// Antwort mit Zeitstempel versehen, damit das Alter prüfbar ist
const putInCache = async (cacheName, key, response, { trim = false } = {}) => {
  if (!isCacheable(response)) return;
  const headers = new Headers(response.headers);
  headers.set("sw-cached-at", String(Date.now()));
  // Kopie cachen: das Original geht noch an die Seite.
  const stamped = new Response(response.clone().body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  const cache = await caches.open(cacheName);
  await cache.put(key, stamped);
  if (trim) await trimCache(cacheName);
};

// ---------------------------------------------------------------------------
// Strategien
// ---------------------------------------------------------------------------

// Strategie 1: Network-First mit Preload & Timeout (HTML-Navigation)
const handleNavigate = async (event) => {
  try {
    const preloadResponse = await event.preloadResponse;
    const response =
      preloadResponse ||
      (await fetchWithTimeout(event.request, NAVIGATION_TIMEOUT_MS));
    // Unter der echten URL cachen, nicht pauschal als APP_INDEX
    event.waitUntil(putInCache(SHELL_CACHE, event.request, response));
    return response;
  } catch {
    const fallback =
      (await caches.match(event.request, { cacheName: SHELL_CACHE })) ||
      (await caches.match(APP_INDEX, { cacheName: SHELL_CACHE }));
    if (fallback) return fallback;
    // Letzte Rettung: jede gecachte HTML-Seite
    const shell = await caches.open(SHELL_CACHE);
    for (const req of await shell.keys()) {
      if (req.mode === "navigate" || req.url.endsWith(".html") || req.url.endsWith("/")) {
        const match = await shell.match(req);
        if (match) return match;
      }
    }
    return Response.error();
  }
};

// Strategie 2: Cache-First für versionierte Assets (?v=6) -> 0ms Latenz
const handleCacheFirst = async (request) => {
  const cached = await caches.match(request);
  if (cached) return cached;
  try {
    const response = await fetchWithTimeout(request, ASSET_TIMEOUT_MS);
    await putInCache(SHELL_CACHE, request, response);
    return response;
  } catch {
    return Response.error();
  }
};

// Strategie 3: Stale-While-Revalidate für Bilder & sonstige Dateien
const handleStaleWhileRevalidate = async (request, event) => {
  const cached = await caches.match(request);
  const networkUpdate = fetchWithTimeout(request, ASSET_TIMEOUT_MS)
    .then(async (response) => {
      await putInCache(RUNTIME_CACHE, request, response, { trim: true });
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkUpdate);
    return cached;
  }
  return (await networkUpdate) || Response.error();
};

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

// INSTALL: App-Shell vorab laden — ein fehlender Pfad killt nicht alles
self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // Jede Datei einzeln laden; Fehler einzeln loggen, aber installieren
      await Promise.all(
        APP_SHELL.map(async (path) => {
          try {
            await cache.add(new URL(path, self.registration.scope).href);
          } catch (err) {
            console.warn(`[SW] Precache fehlgeschlagen: ${path}`, err);
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

// ACTIVATE: alte Caches löschen, Runtime-Cache aufräumen, Preload aktivieren
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter(
            (k) =>
              k.startsWith(CACHE_PREFIX) &&
              k !== SHELL_CACHE &&
              k !== RUNTIME_CACHE
          )
          .map((k) => caches.delete(k))
      );
      try {
        await pruneExpiredEntries();
      } catch (err) {
        console.warn("[SW] Aufräumen fehlgeschlagen", err);
      }
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }
      await self.clients.claim();
    })()
  );
});

// ---------------------------------------------------------------------------
// FETCH: Routing je nach Dateityp
// ---------------------------------------------------------------------------

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin")
    return;

  // HTML-Seitenaufruf
  if (request.mode === "navigate") {
    event.respondWith(handleNavigate(event));
    return;
  }

  // Versionierte Dateien (?v=...) direkt aus dem Cache
  if (url.searchParams.has("v")) {
    event.respondWith(handleCacheFirst(request));
    return;
  }

  // Alles andere (Bilder, Icons, dynamische Assets)
  event.respondWith(handleStaleWhileRevalidate(request, event));
});

// MESSAGE: Erlaubt der App, ein sofortiges Update auszulösen
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});
