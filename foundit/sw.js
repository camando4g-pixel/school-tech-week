const VERSION = "v5";
const SHELL_CACHE = `foundit-shell-${VERSION}`;
const ASSET_CACHE = "foundit-assets-v1"; // model + wasm: immutable, kept across app updates

const SHELL = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js?v=20",
  "./device.js",
  "./config.js",
  "./vendor/supabase.js",
  "./vendor/transformers.js",
  "./labels.json?v=1",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("foundit-") && k !== SHELL_CACHE && k !== ASSET_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

const isAsset = (url) => /\/foundit\/(models|ort)\//.test(url.pathname);
const HEAVY = /\.(json|png|jpe?g|webp|svg|woff2?)$/i;

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch {
    const hit = await cache.match(request);
    if (hit) return hit;
    if (request.mode === "navigate") {
      const shell = await cache.match("./index.html");
      if (shell) return shell;
    }
    throw new Error("offline");
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, SHELL_CACHE));
    return;
  }

  if (isAsset(url)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  event.respondWith(
    HEAVY.test(url.pathname)
      ? cacheFirst(request, SHELL_CACHE)
      : networkFirst(request, SHELL_CACHE)
  );
});
