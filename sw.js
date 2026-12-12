// Signit — service worker: התקנה, פתיחה מהירה, וקבלת קבצי PDF משיתוף (וואטסאפ, מייל).
// הסכמי הרכב (Apps Script) תמיד נטענים מהרשת.
const CACHE = 'signit-v7';
const SHELL = ['./', 'index.html', 'app/car.js', 'app/car.css', 'shared/core.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js'
];

// מעבר לדומיין: כשהכתובת הישנה מפנה לחדשה, דף קטן מהכתובת הישנה קורא את localStorage שלה
// ושולח אותו לכתובת החדשה בחלק שאחרי ה־# (לא נשלח לשרת). index.html בכתובת החדשה קולט אותו.
const OLD_HOST = 'ofirkarl.github.io', NEW_SITE = 'https://signit.ofiwan.com/';
function moveOut(url) {
  const rest = url.href.startsWith(self.registration.scope) ? url.href.slice(self.registration.scope.length) : '';
  const js = 'var t=' + JSON.stringify(NEW_SITE + rest) + ',o={},n=0;try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i),v=localStorage.getItem(k);if(k!=="sd.docs"&&v.length<300000){o[k]=v;n++}}}catch(e){}' +
    'location.replace(t+(location.hash||(n?"#mig="+encodeURIComponent(JSON.stringify(o)):"")));';
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="background:#0E1020"><script>' + js + '</script>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    for (const u of LIBS) { try { await c.add(u); } catch (err) {} }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'sd-shared').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);

  // קובץ ששותף לאפליקציה
  if (e.request.method === 'POST' && url.origin === location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith((async () => {
      try {
        const fd = await e.request.formData();
        const f = fd.get('file');
        if (f) {
          const c = await caches.open('sd-shared');
          await c.put('./shared-file', new Response(f, { headers: {
            'Content-Type': 'application/pdf', 'X-Name': encodeURIComponent(f.name || 'מסמך.pdf') } }));
        }
      } catch (err) {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (e.request.method !== 'GET') return;

  if (url.origin === location.origin) {
    e.respondWith(fetch(e.request).then(r => {
      // הכתובת הישנה מפנה לכתובת החדשה: לפני המעבר מעבירים את החיבורים (localStorage) ב־#mig=
      if (r.type === 'opaqueredirect' && e.request.mode === 'navigate' && location.hostname === OLD_HOST) return moveOut(url);
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
    return;
  }

  if (/^(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(url.hostname)) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
      const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r;
    })));
  }
});
