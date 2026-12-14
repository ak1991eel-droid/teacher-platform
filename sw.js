/* منصة مدرّس الحاسوب — يجعل الموقع برنامجاً يُثبَّت على الحاسبة.
   الصفحة تُجلب من الخادم دائماً أولاً (فكل تحديث يصل فوراً)، والنسخة المحفوظة تُستعمل فقط إذا انقطع الإنترنت.
   طلبات /api (البيانات والدرجات) لا تمرّ من هنا ولا تُخزَّن أبداً. */
const CACHE = 'ct-shell-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  const page = r.mode === 'navigate' || u.pathname === '/' || u.pathname === '/index.html';
  if (!page && !SHELL.includes(u.pathname)) return;
  e.respondWith(fetch(r).then(res => {
    if (res.ok) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(page ? '/' : r, cp)); }
    return res;
  }).catch(() => caches.match(page ? '/' : r).then(m => m || Response.error())));
});
