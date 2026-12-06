// Service worker: riceve le notifiche push e apre la tessera quando le tocchi.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('libro-') && k !== OFFLINE_CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Al Pellegrino ☕', {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    tag: data.tag,
    data: { url: data.url || '/card' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || '/card';
  const url = new URL(target, self.location.origin);
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).pathname !== url.pathname) continue;
      await w.focus();
      // La tessera si aggiorna da sola; le altre pagine (libro, prenotazioni) si riaprono sull'indirizzo giusto.
      if (url.pathname === '/card') w.postMessage({ type: 'refresh', hash: url.hash });
      else await w.navigate(url.href).catch(() => {});
      return;
    }
    // /card senza token: la pagina lo recupera dal localStorage.
    await self.clients.openWindow(target);
  })());
});

// Il libro delle prenotazioni deve aprirsi anche senza rete: per le sue pagine prima la rete,
// poi l'ultima copia salvata (i dati li tiene la pagina). Tutto il resto passa dalla rete, senza cache,
// così la tessera è sempre aggiornata.
const OFFLINE_CACHE = 'libro-v3';
const OFFLINE_PATHS = new Set(['/libro', '/libro.js', '/common.js', '/i18n.js', '/i18n-core.js', '/style.css', '/icons/icon.svg']);
const offline = (path) => OFFLINE_PATHS.has(path) || /^\/i18n\/[a-z]{2}\.json$/.test(path);

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !offline(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(OFFLINE_CACHE);
    try {
      const res = await fetch(event.request);
      if (res.ok) await cache.put(url.pathname, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(url.pathname);
      if (hit) return hit;
      throw err;
    }
  })());
});
