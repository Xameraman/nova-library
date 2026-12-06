/* Cleanup for visitors who still have the OLD site's service worker installed. It removes the old caches and then
 * unregisters itself, so those visitors get the new site. The new site does not use a service worker. Safe to delete
 * a few months after launch. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try { for (const key of await caches.keys()) if (key.startsWith('nova-')) await caches.delete(key); } catch (e) { /* ignore */ }
    try { await self.registration.unregister(); } catch (e) { /* ignore */ }
    try { for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url); } catch (e) { /* ignore */ }
  })());
});
