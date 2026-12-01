const CACHE = "agrohub-shell-v10";
const FIXED_SHELL = ["/manifest.webmanifest", "/agrohub-mark.svg", "/agrohub-icon-192.png", "/agrohub-icon-512.png"];
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const response = await fetch("/");
    if (!response.ok) throw new Error("Não foi possível preparar o shell offline.");
    await cache.put("/", response.clone());
    const html = await response.clone().text();
    const assets = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css))(?:\?[^"']*)?["']/g)]
      .map(match => new URL(match[1], self.location.origin).pathname);
    await cache.addAll([...FIXED_SHELL, ...assets]);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(response => {
      if (response.ok) {
        const cachedResponse = response.clone();
        event.waitUntil(caches.open(CACHE).then(cache => cache.put("/", cachedResponse)).catch(() => undefined));
      }
      return response;
    }).catch(() => caches.match("/")));
    return;
  }
  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
    if (response.ok) {
      const cachedResponse = response.clone();
      event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, cachedResponse)).catch(() => undefined));
    }
    return response;
  })));
});
