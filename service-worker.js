"use strict";

const CACHE_PREFIX = "ironoo-frame-studio-";
const CACHE_VERSION = "v6";
const SHELL_CACHE = `${CACHE_PREFIX}shell-${CACHE_VERSION}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${CACHE_VERSION}`;
const MAX_RUNTIME_ITEMS = 60; // Begrenzt Speicherverbrauch auf älteren Geräten

const APP_INDEX = new URL("./index.html", self.registration.scope).href;

// Kritische App-Dateien (Sofort-Laden)
const APP_SHELL = [
  "./",
  "./index.html",
  `./style.css?v=6`,
  `./app.js?v=6`,
  "./manifest.json",
  "./assets/ironoo-logo.png",
  "./assets/ironoo-app-icon.svg",
  "./assets/ironoo-app-icon-192.png",
  "./assets/ironoo-app-icon-512.png",
  "./assets/ironoo-apple-touch-icon.png",
  "./assets/ironoo-favicon-32.png",
];

// Hilfsfunktion: Fetch mit Timeout (verhindert ewiges Laden bei schwachem WLAN)
const fetchWithTimeout = (request, timeoutMs = 4500) => {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(request, { signal: controller.signal }).finally(() => clearTimeout(id));
};

// Hilfsfunktion: Speicherlimit für Runtime-Cache einhalten (schont RAM & Speicher)
const trimCache = async (cacheName, maxItems) => {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxItems) {
    await Promise.all(keys.slice(0, keys.length - maxItems).map((key) => cache.delete(key)));
  }
};

// Hilfsfunktion: Nur saubere Antworten cachen
const putInCache = async (cacheName, key, response, trim = false) => {
  if (!response?.ok || response.type !== "basic") return;
  const cache = await caches.open(cacheName);
  await cache.put(key, response.clone());
  if (trim) await trimCache(cacheName, MAX_RUNTIME_ITEMS);
};

// Strategie 1: Network-First mit Preload & Timeout (für HTML-Navigation)
const handleNavigate = async (event) => {
  try {
    // Nutzt Navigation Preload, falls der Browser es unterstützt (spart Startzeit)
    const preloadResponse = await event.preloadResponse;
    const response = preloadResponse || (await fetchWithTimeout(event.request, 4000));
    event.waitUntil(putInCache(SHELL_CACHE, APP_INDEX, response));
    return response;
  } catch {
    return (await caches.match(APP_INDEX, { cacheName: SHELL_CACHE })) || Response.error();
  }
};

// Strategie 2: Cache-First für statische Assets mit Query-Version (?v=6) -> 0ms Latenz
const handleCacheFirst = async (request) => {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    await putInCache(SHELL_CACHE, request, response);
    return response;
  } catch {
    return Response.error();
  }
};

// Strategie 3: Stale-While-Revalidate für sonstige Dateien & Bilder
const handleStaleWhileRevalidate = async (request, event) => {
  const cached = await caches.match(request);
  const networkUpdate = fetch(request)
    .then(async (response) => {
      await putInCache(RUNTIME_CACHE, request, response, true);
      return response;
    })
    .catch(() => null);

  if (cached) {
    event.waitUntil(networkUpdate);
    return cached;
  }
  return (await networkUpdate) || Response.error();
};

// 1. INSTALL: App-Shell vorab laden
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

// 2. ACTIVATE: Alte Caches löschen & Navigation Preload aktivieren
self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE && k !== RUNTIME_CACHE)
            .map((k) => caches.delete(k))
        )
      ),
      self.registration.navigationPreload?.enable(),
      self.clients.claim(),
    ])
  );
});

// 3. FETCH: Intelligentes Routing je nach Dateityp
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;

  // HTML-Seitenaufruf
  if (request.mode === "navigate") {
    event.respondWith(handleNavigate(event));
    return;
  }

  // Versionierte Dateien (?v=...) direkt ohne Netzwerk-Wartezeit aus dem Cache
  if (url.searchParams.has("v")) {
    event.respondWith(handleCacheFirst(request));
    return;
  }

  // Alles andere (Bilder, Icons, dynamische Assets)
  event.respondWith(handleStaleWhileRevalidate(request, event));
});

// 4. MESSAGE: Erlaubt der App, ein sofortiges Update auszulösen
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

