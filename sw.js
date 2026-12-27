// Network first, so a new upload shows up straight away. The cache is only for offline use.
const PREFIX = 'watch-log-';
const CACHE = `${PREFIX}5.2`;
const FILES = ['./', 'src/app.css?v=5.2', 'src/app.js?v=5.2', 'src/sync.js?v=5.2', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(FILES.map(url => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  // Only this app's caches: other sites on the same github.io address keep theirs.
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request.url, { cache: 'no-cache' });
      if (response.ok) event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      // During a server outage, prefer the saved copy.
      else if (response.status >= 500) return (await cache.match(request)) || response;
      return response;
    } catch {
      return (await cache.match(request, { ignoreSearch: request.mode === 'navigate' })) || Response.error();
    }
  })());
});
