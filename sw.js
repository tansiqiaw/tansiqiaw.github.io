/*
 * Service worker للمنصة (PWA، ADR-0010 الخطوة 10). بسيط عمداً، ولا يخزّن بيانات.
 *
 *  - /assets/ المجزّأة بالهاش: cache-first (اسم الملف يتغيّر مع محتواه، فلا تبقى نسخة قديمة).
 *  - التنقّل (index.html): network-first مع الرجوع إلى النسخة المخزّنة عند انقطاع الشبكة أو بطئها.
 *  - باقي ملفات الموقع نفسه (الأيقونات، manifest): network-first مع الرجوع إلى المخزّن.
 *  - مقاطع الشرح (/guide-videos/) تمرّ مباشرة إلى الشبكة ولا تُخزَّن: ثقيلة، ويطلبها المتصفح بأجزاء (Range).
 *  - لا يلمس أي طلب لنطاق آخر: supabase.co (بيانات، مصادقة، تخزين، Edge Functions) وغيره يمرّ مباشرة
 *    إلى الشبكة ولا يدخل Cache Storage أبداً. ولا أي طلب غير GET.
 *  - skipWaiting + clients.claim + حذف الكاش القديم عند التفعيل.
 *  - لا يُخزَّن رابط التنقّل بنصّه (قد يحمل ?token_hash أو ?code للاستعادة)؛ يُخزَّن الغلاف مرة واحدة بمفتاح ثابت.
 */
const VERSION = 'v1';
const ASSET_CACHE = `minbar-assets-${VERSION}`;
const PAGE_CACHE = `minbar-pages-${VERSION}`;
const MAX_ASSETS = 120;
const NAVIGATION_TIMEOUT_MS = 8000;
const SHELL_KEY = self.registration.scope;

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([ASSET_CACHE, PAGE_CACHE]);
      for (const key of await caches.keys()) {
        if (key.startsWith('minbar-') && !keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

const isHtml = (res) => (res.headers.get('content-type') || '').includes('text/html');

async function handleNavigation(request) {
  const cache = await caches.open(PAGE_CACHE);
  const cached = await cache.match(SHELL_KEY);
  const network = fetch(request).then((res) => {
    if (res.ok && !res.redirected && isHtml(res)) void cache.put(SHELL_KEY, res.clone());
    return res;
  });
  if (!cached) return network;
  // الشبكة أولاً، وإن انقطعت أو تأخرت أكثر من المهلة نعرض النسخة المخزّنة
  return Promise.race([
    network.catch(() => cached),
    new Promise((resolve) => setTimeout(() => resolve(cached), NAVIGATION_TIMEOUT_MS)),
  ]);
}

async function handleAsset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === 'basic') {
    await cache.put(request, res.clone());
    void trim(cache, MAX_ASSETS);
  }
  return res;
}

async function handleOther(request) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok && res.type === 'basic') void cache.put(request, res.clone());
    return res;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // نطاق آخر (supabase.co وغيره): لا نتدخل إطلاقاً
  if (url.origin !== self.location.origin) return;
  // فحص النسخة الجديدة من الصفحة (cache: 'no-store') يمرّ مباشرة إلى الشبكة
  if (request.cache === 'no-store') return;
  // مقاطع الشرح: لا تُخزَّن في الهاتف ولا يُتدخَّل في طلباتها الجزئية
  if (url.pathname.includes('/guide-videos/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
  } else if (url.pathname.includes('/assets/')) {
    event.respondWith(handleAsset(request));
  } else {
    event.respondWith(handleOther(request));
  }
});
