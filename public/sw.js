// Service worker: riceve le notifiche push e apre la tessera quando le tocchi.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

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
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).pathname.startsWith('/card')) {
        await w.focus();
        w.postMessage({ type: 'refresh', hash: new URL(target, self.location.origin).hash });
        return;
      }
    }
    // /card senza token: la pagina lo recupera dal localStorage.
    await self.clients.openWindow(target);
  })());
});

// Rete normale: niente cache, così la tessera è sempre aggiornata.
self.addEventListener('fetch', () => {});
