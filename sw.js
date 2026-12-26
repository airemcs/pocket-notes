// Keeps the lock screen on the device, so the app opens without internet. The lessons are saved by app.js.
const SHELL = 'shell-28a1de48e403', FILES = ['./', 'app.js', 'app.webmanifest', 'icon-180.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || e.request.url.endsWith('/list.json')) return;
  const page = e.request.mode === 'navigate';
  e.respondWith(caches.open(SHELL).then(c => c.match(page ? './' : e.request)).then(r => r ?? fetch(e.request)));
});
