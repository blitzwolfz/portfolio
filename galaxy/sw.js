// Offline Service Worker scoped strictly to /galaxy/
// Network-first for HTML/CSS/JS (so reloads always get fresh code online, with offline fallback),
// cache-first for immutable binary assets (model weights, tokenizer, wasm, icons).
const CACHE_NAME = 'galaxy-v13';
const NETWORK_TIMEOUT_MS = 3000;

const PRECACHE_URLS = [
  './',
  './index.html',
  './galaxy.css',
  './manifest.webmanifest',
  './js/main.js',
  './js/wasm-engine.js',
  './js/galaxy-layout.js',
  './js/webgpu-renderer.js',
  './js/shaders.js',
  './js/camera.js',
  './js/interactions.js',
  './js/quality.js',
  './assets/galaxy_engine.wasm',
  './assets/stories260K.bin',
  './assets/tok512.bin',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './assets/og-preview.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(PRECACHE_URLS.map((u) => new Request(u, { cache: 'reload' })))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('galaxy-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL('./', self.registration.scope).pathname;
  if (!url.pathname.startsWith(scopePath)) return;

  const isCodeOrDoc =
    req.mode === 'navigate' ||
    url.pathname === scopePath ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.css') ||
    url.pathname.endsWith('.js');

  if (isCodeOrDoc) {
    event.respondWith(
      (() => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), NETWORK_TIMEOUT_MS) : null;
        return fetch(req, ctrl ? { signal: ctrl.signal, cache: 'no-cache' } : { cache: 'no-cache' })
          .then((fresh) => {
            if (timer) clearTimeout(timer);
            if (fresh && fresh.ok && fresh.type === 'basic') {
              const copy = fresh.clone();
              caches.open(CACHE_NAME).then((c) => c.put(req, copy));
            }
            return fresh;
          })
          .catch(() => {
            if (timer) clearTimeout(timer);
            return caches.match(req).then(
              (cached) =>
                cached ||
                (req.mode === 'navigate'
                  ? caches.match('./index.html')
                  : new Response('Offline', { status: 503 }))
            );
          });
      })()
    );
    return;
  }

  // Immutable binary assets: cache-first for instant offline startup
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.ok && resp.type === 'basic') {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return resp;
      });
    })
  );
});
