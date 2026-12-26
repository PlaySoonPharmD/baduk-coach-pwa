const SHELL_CACHE = 'baduk-coach-shell-v5';
const DATA_CACHE = 'baduk-coach-data-v5';

const PRECACHE_URLS = ['./', './index.html', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE && k !== 'baduk-coach-models-v2')
          .map((k) => caches.delete(k)),
      ),
    ).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never intercept GitHub API calls (sync traffic must stay fresh) or large ONNX weights (cached in baduk-coach-models-v2 by worker)
  if (url.hostname === 'api.github.com' || url.pathname.includes('/models/')) return;

  // Network-first with cache fallback for HTML navigations so new deployments never serve stale hashed JS bundles
  const isNavOrHtml =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html');

  if (isNavOrHtml) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && url.origin === self.location.origin) {
            const clone = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => caches.match(req).then((c) => c || caches.match('./index.html'))),
    );
    return;
  }

  // Network-first with cache fallback for daily packs and profile.json so updates arrive promptly
  if (url.pathname.includes('/data/')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const clone = res.clone();
            caches.open(DATA_CACHE).then((c) => c.put(req, clone));
          }
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }

  // Cache-first ONLY for immutable static assets (guard against caching SPA HTML fallback as JS/CSS)
  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        const ct = res.headers.get('content-type') || '';
        const isHtmlFallbackForAsset = url.pathname.includes('/assets/') && ct.includes('text/html');
        if (res.ok && url.origin === self.location.origin && !isHtmlFallbackForAsset) {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, clone));
        }
        return res;
      });
    }),
  );
});
