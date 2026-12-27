/* ============================================================
   sw.js — 离线缓存（Service Worker）
   策略：
     · 安装时预缓存应用外壳（HTML / CSS / JS / 图标 / manifest）
     · 页面导航：联网优先，保证在线时总能拿到新版本；断网回退缓存的首页
     · 同源静态资源：缓存优先 + 后台刷新（stale-while-revalidate）
     · 跨域请求（图标服务、背景图链接）一律不拦截、不缓存
   注意：修改了预缓存列表或需要强制刷新缓存时，必须同步提升 VERSION。
   ============================================================ */
const VERSION = '1.11.0';
const CACHE = 'work-nav-' + VERSION;

const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/favicon.svg',
  './assets/css/base.css',
  './assets/css/layout.css',
  './assets/css/components.css',
  './assets/js/utils.js',
  './assets/js/storage.js',
  './assets/js/store.js',
  './assets/js/pinyin.js',
  './assets/js/background.js',
  './assets/js/bookmark.js',
  './assets/js/icons.js',
  './assets/js/render.js',
  './assets/js/app.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        // 逐个 add，单项失败不拖垮整次安装
        Promise.all(PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => null)))
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.indexOf('work-nav-') === 0 && key !== CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 页面导航：联网优先 → 断网回退缓存首页
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const isShell = /\/$/.test(url.pathname) || /\/index\.html$/.test(url.pathname);
          if (res && res.ok && isShell) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          }
          return res;
        })
        .catch(() =>
          caches.match('./index.html').then((cached) => cached || caches.match('./'))
        )
    );
    return;
  }

  // 同源静态资源：缓存优先，后台拉新写回缓存
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
