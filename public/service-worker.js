/**
 * Service worker for Mighty Men of David.
 *
 * The game itself is multiplayer and cannot be played offline — this exists to
 * (a) make the app installable and (b) make an installed launch fast: the shell
 * paints from disk instead of waiting on the network.
 *
 * Freshness matters more than offline here. The client talks a message protocol
 * to the GameRoom Durable Object, so a stale index.html / ws-transport.js could
 * be talking to a newer server. Those are therefore **network-first** (cache is
 * only the fallback when the network is down or slow). Only content that never
 * changes under a given URL — hash-named fonts, icons, the pinned QR library —
 * is served cache-first.
 *
 * Bump CACHE_VERSION when the precache list changes, to evict the old cache.
 */
const CACHE_VERSION = 'v1';
const CACHE_NAME = `mmod-shell-${CACHE_VERSION}`;

// How long a network-first request waits before falling back to the cache.
// Long enough for a slow phone radio, short enough not to feel hung.
const NETWORK_TIMEOUT_MS = 4000;

// The shell needed to paint the home screen. Fonts are the `latin` subsets only
// — latin-ext and vietnamese are runtime-cached if a player's name needs them.
const PRECACHE_URLS = [
  '/',
  '/ws-transport.js',
  '/manifest.webmanifest',
  '/vendor/qrcode.min.js',
  '/fonts/fonts.css',
  '/fonts/cinzel-7gt79mT7.woff2',
  '/fonts/crimsontext-fajhRK_Y.woff2',
  '/fonts/crimsontext-oRJfbwhT.woff2',
  '/fonts/crimsontext-sCxGDNNQ.woff2',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/favicon-32.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // Individually, so one 404 can't fail the whole install.
      .then((cache) => Promise.all(
        PRECACHE_URLS.map((url) => cache.add(url).catch(() => {}))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('mmod-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/** Cache a response only if it's one we can actually replay later. */
function isCacheable(response) {
  return response && response.status === 200 && response.type === 'basic';
}

/**
 * Network first, falling back to the cache when the network is down or too slow.
 * A successful response refreshes the cache on its way through.
 */
async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE_NAME);
  let timer;
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('network timeout')), NETWORK_TIMEOUT_MS);
      })
    ]);
    if (isCacheable(response)) cache.put(request, response.clone());
    return response;
  } catch (err) {
    // `ignoreSearch` so /?join=ABCD still matches the cached '/'.
    const cached = await cache.match(request, { ignoreSearch: true }) ||
                   (fallbackUrl ? await cache.match(fallbackUrl) : undefined);
    if (cached) return cached;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Cache first for content that never changes under a given URL. */
async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) {
    const cache = await caches.open(CACHE_NAME);
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;   // CDNs, analytics, etc.
  if (url.pathname.startsWith('/api/')) return;      // game traffic is never cached

  // Navigations: always try the live page so the client can't drift from the
  // server's protocol; fall back to the cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/'));
    return;
  }

  // Immutable by URL — hash-named fonts, pinned vendor script, icons.
  if (/^\/(fonts|icons|vendor)\//.test(url.pathname)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  // Everything else we serve (ws-transport.js, the manifest): network-first.
  event.respondWith(networkFirst(request));
});
