// Keeps the Assili AI app itself available offline. AI requests always go
// straight to the network and are never stored here.
const CACHE = 'assili-app-v2';
const SHELL = ['./', 'index.html', 'icons.css', 'app.css', 'app.js', 'run.html', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Network first so updates show up straight away; the cache is the offline fallback.
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && url.pathname.startsWith(new URL('./', self.registration.scope).pathname)) {
      const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy));
    }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: url.pathname.endsWith('run.html') }).then((r) => r || caches.match('index.html'))));
});
