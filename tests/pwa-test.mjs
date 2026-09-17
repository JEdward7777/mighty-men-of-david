// Verifies the installable-app (PWA) plumbing. A browser only offers to install
// when the manifest, its icons, and a service worker all actually load — and
// every one of those is a path string that nothing else in the app references,
// so a rename breaks installability silently. This suite checks them against
// the real server, then drives the service worker's own fetch handler in a
// shim to prove its caching strategy: game traffic is never cached, the client
// shell is network-first (a stale client must not talk to a newer Durable
// Object), and fonts/icons are cache-first.
import fs from 'fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const BASE = 'http://localhost:8799';
const ROOT = decodeURIComponent(new URL('..', import.meta.url).pathname).replace(/\/$/, '');

let pass = 0, fail = 0;
const check = (n, c) => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n)); };

const head = async (url) => {
  const res = await fetch(BASE + url);
  return { ok: res.ok, status: res.status, type: res.headers.get('content-type') || '' };
};

// ---- The manifest ---------------------------------------------------------
console.log('\n[manifest]');
const manifestRes = await fetch(`${BASE}/manifest.webmanifest`);
check('/manifest.webmanifest is served', manifestRes.ok);
check('served as a manifest, not as a download',
  (manifestRes.headers.get('content-type') || '').includes('manifest+json'));

let manifest = {};
try {
  manifest = await manifestRes.json();
  check('manifest is valid JSON', true);
} catch (e) {
  check('manifest is valid JSON', false);
}

// The fields Chromium actually requires before it will fire beforeinstallprompt.
check('has a name', typeof manifest.name === 'string' && manifest.name.length > 0);
check('has a short_name that fits under a home screen icon',
  typeof manifest.short_name === 'string' && manifest.short_name.length <= 12);
check('start_url is the app root', manifest.start_url === '/');
check('scope covers the whole app', manifest.scope === '/');
check('display is standalone (opens without browser chrome)', manifest.display === 'standalone');
check('declares a background_color for the splash screen', /^#[0-9a-f]{6}$/i.test(manifest.background_color || ''));
check('declares a theme_color', /^#[0-9a-f]{6}$/i.test(manifest.theme_color || ''));

const icons = manifest.icons || [];
const pngIcons = icons.filter((i) => i.type === 'image/png');
check('has a 192x192 PNG icon (Chromium\'s install minimum)',
  pngIcons.some((i) => i.sizes === '192x192'));
check('has a 512x512 PNG icon (splash screen)',
  pngIcons.some((i) => i.sizes === '512x512'));
check('has a maskable icon (so Android doesn\'t letterbox it)',
  icons.some((i) => (i.purpose || '').split(/\s+/).includes('maskable')));

// Every asset the manifest names must really be there — this is the check that
// catches a renamed or moved icon.
console.log('\n[manifest assets resolve]');
for (const icon of icons) {
  const r = await head(icon.src);
  check(`icon ${icon.src} -> 200 ${icon.type}`, r.ok && r.type.includes(icon.type.split('/')[1]));
}
for (const shot of manifest.screenshots || []) {
  const r = await head(shot.src);
  check(`screenshot ${shot.src} -> 200`, r.ok);
  check(`screenshot ${shot.src} declares a form_factor`, !!shot.form_factor);
}

// The install dialog's screenshots are copies of the README's — the manifest
// can only name files under public/. Nothing keeps them in step by itself, so
// assert it here: update the README's screenshots and this fails until the
// served copies are updated too, rather than the install dialog quietly
// advertising an old version of the game.
console.log('\n[screenshots match the README copies]');
for (const shot of manifest.screenshots || []) {
  const name = shot.src.split('/').pop();
  const served = `${ROOT}/public/screenshots/${name}`;
  const readme = `${ROOT}/docs/screenshots/${name}`;
  const bothExist = fs.existsSync(served) && fs.existsSync(readme);
  check(`${name} is byte-identical to docs/screenshots/${name}`,
    bothExist && fs.readFileSync(served).equals(fs.readFileSync(readme)));
}

// ---- The page opts in -----------------------------------------------------
console.log('\n[index.html]');
const html = fs.readFileSync(`${ROOT}/public/index.html`, 'utf8');
const doc = new JSDOM(html).window.document;

check('links the manifest', doc.querySelector('link[rel="manifest"]')?.getAttribute('href') === '/manifest.webmanifest');
check('declares a theme-color meta', !!doc.querySelector('meta[name="theme-color"]'));
check('declares an apple-touch-icon (iOS ignores the manifest icons)',
  !!doc.querySelector('link[rel="apple-touch-icon"]'));
check('apple-touch-icon resolves',
  (await head(doc.querySelector('link[rel="apple-touch-icon"]').getAttribute('href'))).ok);
check('sets apple-mobile-web-app-capable', !!doc.querySelector('meta[name="apple-mobile-web-app-capable"]'));
check('registers the service worker', /serviceWorker\.register\(['"]\/service-worker\.js['"]\)/.test(html));

check('no Google Fonts CDN link (fonts are served from this origin)',
  !/fonts\.(googleapis|gstatic)\.com/.test(html));
check('no CDN script tags (everything the shell needs is same-origin)',
  !/<script[^>]+src="https?:\/\//.test(html));
check('font stylesheet resolves', (await head('/fonts/fonts.css')).ok);

// The install card must live on the home screen and start hidden, so it can
// never cover the game for someone who already installed or said "Not now".
console.log('\n[install card]');
const card = doc.getElementById('install-card');
check('install card exists', !!card);
check('install card starts hidden', !!card && card.classList.contains('hidden'));
check('install card is on the home screen', !!card && card.closest('#screen-home') !== null);
check('has an Install button', !!doc.getElementById('btn-install'));
check('has a dismiss button', !!doc.getElementById('btn-install-dismiss'));
check('carries iOS Add-to-Home-Screen instructions', !!doc.getElementById('install-ios-hint'));

// The install offer must never be able to break the game. It is wired up early
// in DOMContentLoaded, so anything it throws takes the rest of the wiring with
// it — which is exactly what happened when `matchMedia` (absent in jsdom and in
// some embedded webviews) was called unguarded. Load the real page in a browser
// that has no matchMedia and prove initialization still finished.
console.log('\n[install setup cannot break startup]');
{
  const wsTransport = fs.readFileSync(`${ROOT}/public/ws-transport.js`, 'utf8');
  const tabHtml = html
    .replace('<script src="/ws-transport.js"></script>', `<script>${wsTransport}</script>`)
    .replace(/<script src="\/vendor\/[^"]*"><\/script>/, '');

  const scriptErrors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => scriptErrors.push(e.message || String(e)));

  const dom = new JSDOM(tabHtml, {
    runScripts: 'dangerously', url: `${BASE}/`, virtualConsole,
    beforeParse(w) {
      w.fetch = (u, o) => fetch(u.startsWith('http') ? u : BASE + u, o);
      w.alert = () => {};
      delete w.matchMedia;              // jsdom has none anyway; be explicit
    }
  });
  const w = dom.window;
  await new Promise((r) => setTimeout(r, 50));

  check(`startup throws nothing without matchMedia (${scriptErrors.join('; ') || 'clean'})`,
    scriptErrors.length === 0);
  // A listener wired *after* the install setup still works => init got past it.
  w.document.getElementById('info-fab').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  check('listeners registered after the install setup are still wired',
    !w.document.getElementById('info-overlay').classList.contains('hidden'));
  check('the install card stays hidden when the browser never offers an install',
    w.document.getElementById('install-card').classList.contains('hidden'));
  w.close();
}

// ---- The service worker ---------------------------------------------------
console.log('\n[service worker]');
const swRes = await fetch(`${BASE}/service-worker.js`);
check('/service-worker.js is served', swRes.ok);
check('served as JavaScript (a wrong type makes registration fail)',
  (swRes.headers.get('content-type') || '').includes('javascript'));
const swSource = await swRes.text();

// Served from the root, so its scope is the whole app. A worker under a
// subdirectory could only control that subdirectory.
check('lives at the root, so its scope is the whole app', !swSource.includes('Service-Worker-Allowed'));

// A minimal ServiceWorkerGlobalScope: enough to install the real worker source
// and dispatch events at it. `fetch` is pointed at the live dev server, so the
// precache list is verified against what the server actually serves.
function makeScope({ offline = false } = {}) {
  const store = new Map();          // cacheName -> Map(url -> response)
  const netLog = [];

  const makeResponse = (url, body, status = 200) => ({
    url, status, ok: status === 200, type: 'basic', body,
    clone() { return makeResponse(url, body, status); }
  });

  const netFetch = async (request) => {
    const url = typeof request === 'string' ? request : request.url;
    netLog.push(url);
    if (offline) throw new TypeError('Failed to fetch');
    const res = await fetch(url.startsWith('http') ? url : BASE + url);
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    return makeResponse(url, await res.text());
  };

  const cacheFor = (name) => {
    if (!store.has(name)) store.set(name, new Map());
    const entries = store.get(name);
    return {
      async add(url) {
        entries.set(new URL(url, BASE).pathname, await netFetch(url));
      },
      async put(request, response) {
        entries.set(new URL(request.url || request, BASE).pathname, response);
      },
      async match(request, opts = {}) {
        const u = new URL((request.url || request), BASE);
        return entries.get(u.pathname) ||
          (opts.ignoreSearch ? entries.get(u.pathname) : undefined);
      }
    };
  };

  const caches = {
    open: async (name) => cacheFor(name),
    keys: async () => [...store.keys()],
    delete: async (name) => store.delete(name),
    match: async (request) => {
      for (const name of store.keys()) {
        const hit = await cacheFor(name).match(request);
        if (hit) return hit;
      }
      return undefined;
    }
  };

  const handlers = {};
  const self = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    location: { origin: BASE }
  };

  // eslint-disable-next-line no-new-func
  new Function('self', 'caches', 'fetch', swSource)(self, caches, netFetch);
  return { handlers, caches, store, netLog, makeResponse };
}

function fireEvent(handler, event) {
  let waited = null, responded = null;
  handler({
    ...event,
    waitUntil: (p) => { waited = p; },
    respondWith: (p) => { responded = p; }
  });
  return { waited, responded };
}

// install: the shell is precached, and every URL in the list really exists.
const scope = makeScope();
const installed = fireEvent(scope.handlers.install, {});
check('install registers a waitUntil', !!installed.waited);
await installed.waited;

const cacheNames = await scope.caches.keys();
check('creates exactly one versioned cache', cacheNames.length === 1 && /^mmod-shell-/.test(cacheNames[0]));

const precacheList = [...swSource.matchAll(/^\s*'(\/[^']*)'/gm)].map((m) => m[1]);
const cached = scope.store.get(cacheNames[0]);
check(`precache list is non-trivial (${precacheList.length} urls)`, precacheList.length >= 8);
for (const url of precacheList) {
  check(`precached ${url} (exists on the server)`, cached.has(url === '/' ? '/' : url));
}
check('precaches the app shell', cached.has('/') && cached.has('/ws-transport.js'));
check('precaches the QR library the lobby needs', cached.has('/vendor/qrcode.min.js'));

// activate: old versions are evicted, unrelated caches are left alone.
console.log('\n[service worker: activate]');
scope.store.set('mmod-shell-v0-old', new Map());
scope.store.set('some-other-app-cache', new Map());
const activated = fireEvent(scope.handlers.activate, {});
await activated.waited;
const after = await scope.caches.keys();
check('evicts the previous version of its own cache', !after.includes('mmod-shell-v0-old'));
check('leaves caches it does not own alone', after.includes('some-other-app-cache'));
check('keeps the current cache', after.includes(cacheNames[0]));

// fetch routing.
console.log('\n[service worker: fetch routing]');
const req = (url, extra = {}) => ({ url: url.startsWith('http') ? url : BASE + url, method: 'GET', mode: 'no-cors', ...extra });
const route = (request) => fireEvent(scope.handlers.fetch, { request }).responded;

check('game WebSocket/API traffic is never intercepted',
  route(req('/api/ws?code=ABCD')) === null);
check('POST /api/create is never intercepted',
  route(req('/api/create', { method: 'POST' })) === null);
check('non-GET requests are never intercepted',
  route(req('/', { method: 'POST' })) === null);
check('cross-origin requests are left to the browser',
  route(req('https://example.com/thing.js')) === null);
const navRoute = route(req('/', { mode: 'navigate' }));
const fontRoute = route(req('/fonts/fonts.css'));
check('navigations are handled', navRoute !== null);
check('fonts are handled', fontRoute !== null);
// Settle both before measuring network traffic below — an in-flight request
// from these would otherwise land in the middle of the next section's count.
await Promise.all([navRoute, fontRoute]);

// Cache-first: a second request for an immutable asset must not touch the net.
console.log('\n[service worker: caching strategy]');
scope.netLog.length = 0;
await route(req('/fonts/cinzel-7gt79mT7.woff2'));
const firstFetches = scope.netLog.length;
scope.netLog.length = 0;
await route(req('/fonts/cinzel-7gt79mT7.woff2'));
check('fonts are cache-first (precached, so no network at all)',
  firstFetches === 0 && scope.netLog.length === 0);

// Network-first: the client shell must come from the network when it can, so a
// cached client can never end up talking a stale protocol to the DO.
scope.netLog.length = 0;
const shell = await route(req('/ws-transport.js'));
check('the client shell is network-first (hits the network even when cached)',
  scope.netLog.includes(`${BASE}/ws-transport.js`) && shell.status === 200);

scope.netLog.length = 0;
const nav = await route(req('/', { mode: 'navigate' }));
check('navigation goes to the network first', scope.netLog.length === 1 && nav.status === 200);

// Offline: same worker source, same precached shell, but the network is gone.
const offlineScope = makeScope({ offline: true });
await fireEvent(offlineScope.handlers.install, {}).waited;
// Seed its cache from the online run, since its own precache could not fetch.
offlineScope.store.set(cacheNames[0], new Map(cached));
const offlineRoute = (request) => fireEvent(offlineScope.handlers.fetch, { request }).responded;

const offlineNav = await offlineRoute(req('/', { mode: 'navigate' }));
check('offline, a navigation falls back to the cached shell',
  !!offlineNav && offlineNav.status === 200);

const offlineJoin = await offlineRoute(req('/?join=ABCD', { mode: 'navigate' }));
check('offline, /?join=CODE still resolves to the cached shell (ignoreSearch)',
  !!offlineJoin && offlineJoin.status === 200);

let apiHandled = offlineRoute(req('/api/ws?code=ABCD'));
check('offline, game traffic is still not intercepted (it must fail loudly)',
  apiHandled === null);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
