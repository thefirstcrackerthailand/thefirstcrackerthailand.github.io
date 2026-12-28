// เก็บหน้าแอปไว้ในเครื่องให้เปิดได้เร็ว — ข้อมูลยอดขายโหลดจาก Google ทุกครั้ง ไม่ถูกเก็บในแคช
const CACHE = 'mjo-v5';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manage.js', 'staff.js', 'config.js', 'icon.svg', 'manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // network first: ได้โค้ดล่าสุดเสมอ ใช้แคชเมื่อออฟไลน์
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(cc => cc.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
});
