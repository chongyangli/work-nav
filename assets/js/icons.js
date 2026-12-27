/* ============================================================
   icons.js — 站点图标：候选源、加载回退、按域名缓存
   ------------------------------------------------------------
   候选顺序：
     1. 站点自定义图标（site.icon，http(s) 或 data:）
     2. 本机图标缓存（含书签 HTML 带入的 base64 图标）
     3. 站点自身 /favicon.ico、/apple-touch-icon.png
     4. 公共图标服务（仅公网域名）：favicon.cccyun.cc → DuckDuckGo → Google
   结果按域名写入 localStorage（worknav:iconcache:v1）：
     成功缓存 30 天，失败冷却 24 小时，避免反复请求。
   ============================================================ */
(function (global) {
  'use strict';

  const CACHE_KEY = 'worknav:iconcache:v1';
  const CACHE_MAX = 500;
  const TTL_OK = 30 * 24 * 60 * 60 * 1000;
  const TTL_FAIL = 24 * 60 * 60 * 1000;
  const DATA_URL_MAX = 12000;
  const LOAD_TIMEOUT = 6000;

  let cache = null;
  let writeTimer = 0;

  /* ============================================================
     缓存读写（localStorage，按域名索引）
     ============================================================ */

  function readCache() {
    if (cache) return cache;
    cache = Object.create(null);
    try {
      const raw = JSON.parse(global.localStorage.getItem(CACHE_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        Object.keys(raw).forEach(function (host) {
          const e = raw[host];
          if (e && typeof e.url === 'string' && Number.isFinite(e.ts)) {
            cache[host] = { url: e.url, ts: e.ts };
          }
        });
      }
    } catch (e) {
      /* 损坏或不可用：当作空缓存 */
    }
    return cache;
  }

  function flushCache() {
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = 0;
    }
    if (!cache) return;
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      keys.sort(function (a, b) {
        return cache[a].ts - cache[b].ts;
      });
      keys.slice(0, keys.length - CACHE_MAX).forEach(function (k) {
        delete cache[k];
      });
    }
    try {
      global.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch (e) {
      // 容量不足：丢掉最旧的一半再试一次
      const rest = Object.keys(cache).sort(function (a, b) {
        return cache[a].ts - cache[b].ts;
      });
      rest.slice(0, Math.ceil(rest.length / 2)).forEach(function (k) {
        delete cache[k];
      });
      try {
        global.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
      } catch (e2) {
        /* 忽略：缓存写不进去不影响显示 */
      }
    }
  }

  function writeCache() {
    if (writeTimer) return;
    writeTimer = setTimeout(function () {
      writeTimer = 0;
      flushCache();
    }, 300);
  }

  function getEntry(host) {
    if (!host) return null;
    return readCache()[host] || null;
  }

  function isFresh(entry, now) {
    if (!entry) return false;
    if (entry.url && entry.url.indexOf('data:') === 0) return true; // 内置图标不会过期
    const ttl = entry.url ? TTL_OK : TTL_FAIL;
    return now - entry.ts < ttl;
  }

  function putEntry(host, url) {
    if (!host) return;
    readCache()[host] = { url: url || '', ts: Date.now() };
    writeCache();
  }

  function touchEntry(host) {
    const c = readCache();
    if (c[host]) {
      c[host].ts = Date.now();
      writeCache();
    }
  }

  /** 写入一个书签文件自带的内置图标（data:image/...），返回是否成功 */
  function seed(host, dataUrl) {
    if (!host || typeof dataUrl !== 'string') return false;
    if (!/^data:image\//i.test(dataUrl) || dataUrl.length > DATA_URL_MAX) return false;
    readCache()[host] = { url: dataUrl, ts: Date.now() };
    writeCache();
    return true;
  }

  function seedFromUrl(url, dataUrl) {
    const u = parseHttp(url);
    if (!u) return false;
    return seed(u.host.toLowerCase(), dataUrl);
  }

  function clearCache() {
    cache = Object.create(null);
    if (writeTimer) {
      clearTimeout(writeTimer);
      writeTimer = 0;
    }
    try {
      global.localStorage.removeItem(CACHE_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  function cacheStats() {
    const c = readCache();
    const hosts = Object.keys(c);
    let ok = 0;
    let data = 0;
    let fail = 0;
    hosts.forEach(function (h) {
      const e = c[h];
      if (!e.url) fail++;
      else if (e.url.indexOf('data:') === 0) data++;
      else ok++;
    });
    return { total: hosts.length, ok: ok, data: data, fail: fail };
  }

  function describeCache() {
    const s = cacheStats();
    if (!s.total) return '本机还没有缓存任何图标';
    const parts = [];
    const got = s.ok + s.data;
    if (got) parts.push('已缓存 ' + got + ' 个域名的图标');
    if (s.data) parts.push('其中 ' + s.data + ' 个来自书签自带图标');
    if (s.fail) parts.push(s.fail + ' 个暂未找到');
    return parts.join('，');
  }

  /* ============================================================
     URL / 域名判断
     ============================================================ */

  function parseHttp(url) {
    try {
      const u = new URL(String(url || ''));
      return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch (e) {
      return null;
    }
  }

  function hostKey(url) {
    const u = parseHttp(url);
    return u ? u.host.toLowerCase() : '';
  }

  /** 内网 / 本机地址：不请求公共图标服务（它们只会返回通用占位图） */
  function isPrivateHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (!h) return true;
    if (h === 'localhost') return true;
    if (/\.(local|lan|internal|intranet|corp|home|localhost)$/.test(h)) return true;
    if (h.indexOf('.') < 0) return true; // 单标签主机名（内网机器名）
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true; // IPv4
    if (h.charAt(0) === '[' || h.indexOf(':') >= 0) return true; // IPv6
    return false;
  }

  /* ============================================================
     候选图标源
     ============================================================ */

  function customIcon(val) {
    const v = String(val || '').trim();
    if (!v) return '';
    if (/^(https?:|data:)/i.test(v)) return v;
    return '';
  }

  /**
   * 生成候选列表（顺序即回退顺序）
   * @param {{url:string, icon?:string}} site
   * @param {{auto?:boolean, ignoreCache?:boolean}} opts
   */
  function candidates(site, opts) {
    opts = opts || {};
    const list = [];
    const seen = Object.create(null);
    function add(url, auto, kind) {
      if (!url || seen[url]) return;
      seen[url] = 1;
      list.push({ url: url, auto: !!auto, kind: kind || 'auto' });
    }

    const custom = customIcon(site.icon);
    if (custom) add(custom, false, 'custom');

    const u = parseHttp(site.url);
    const host = u ? u.host.toLowerCase() : '';
    const entry = host && !opts.ignoreCache ? getEntry(host) : null;

    // 书签文件带入的 base64 图标：纯本地，不联网也显示
    if (entry && entry.url && entry.url.indexOf('data:') === 0) add(entry.url, true, 'cache');

    const settings = global.Store.getSettings();
    const allow = opts.auto === false ? false : !!settings.behavior.allowFaviconFetch;
    if (!u) return list;

    // 上次成功解析出的地址优先（通常是更快、更稳的那个源）
    // cacheOnly：仅使用缓存（预览时不想额外探测），不发起新的候选探测
    if (entry && entry.url && entry.url.indexOf('data:') !== 0 && (allow || opts.cacheOnly)) {
      add(entry.url, true, 'cache');
    }
    if (!allow) return list;

    // 上次失败仍在冷却期：不再重试整套候选，直接首字母兜底
    if (entry && !entry.url && isFresh(entry, Date.now()) && !opts.ignoreCache) return list;

    add(u.origin + '/favicon.ico', true, 'origin');
    add(u.origin + '/apple-touch-icon.png', true, 'origin');

    if (!isPrivateHost(u.hostname)) {
      const h = u.hostname.toLowerCase();
      // favicon.cccyun.cc：国内可达、速度快，不存在的域名返回 403（不会用占位图冒充）
      add('https://favicon.cccyun.cc/' + encodeURIComponent(h), true, 'service');
      add('https://icons.duckduckgo.com/ip3/' + encodeURIComponent(h) + '.ico', true, 'service');
      add('https://www.google.com/s2/favicons?sz=64&domain=' + encodeURIComponent(h), true, 'service');
    }
    return list;
  }

  /* ============================================================
     图标构建
     ============================================================ */

  function firstLetter(name) {
    const s = String(name || '').trim();
    if (!s) return '?';
    const ch = s[0];
    if (/[\u4e00-\u9fa5]/.test(ch)) return ch;
    if (/[a-zA-Z]/.test(ch)) return ch.toUpperCase();
    if (/[0-9]/.test(ch)) return ch;
    return '?';
  }

  /**
   * 生成图标元素：自定义 / 缓存 → favicon → 图标服务 → 首字母色块兜底
   * @param {{name?:string, url?:string, icon?:string}} site
   * @param {number} [size] 预留
   * @param {{auto?:boolean, timeout?:number}} [opts]
   */
  function buildIcon(site, size, opts) {
    opts = opts || {};
    const box = global.U.el('div', { class: 'card-icon' });
    const letter = firstLetter(site.name);
    const bg = global.U.hashColor(site.name || site.url);
    const list = candidates(site, opts);
    const u = parseHttp(site.url);
    const host = u ? u.host.toLowerCase() : '';
    const settings = global.Store.getSettings();
    const allowFetch = opts.auto === false ? false : !!settings.behavior.allowFaviconFetch;
    const timeout = opts.timeout || LOAD_TIMEOUT;

    let idx = 0;
    let timer = 0;
    let settled = false;

    function fallback() {
      box.style.background = bg;
      box.textContent = letter;
    }

    if (!list.length) {
      fallback();
      return box;
    }

    const img = global.U.el('img', {
      alt: '',
      loading: 'lazy',
      decoding: 'async',
      referrerpolicy: 'no-referrer',
    });

    function clearTimer() {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
    }

    function next() {
      if (settled) return;
      clearTimer();
      if (idx >= list.length) {
        settled = true;
        if (host && allowFetch) putEntry(host, ''); // 失败冷却 24 小时
        fallback();
        return;
      }
      const item = list[idx];
      img.src = item.url;
      if (/^https?:/i.test(item.url)) {
        timer = setTimeout(function () {
          timer = 0;
          fail();
        }, timeout);
      }
    }

    function fail() {
      if (settled) return;
      clearTimer();
      idx++;
      next();
    }

    function ok() {
      if (settled) return;
      settled = true;
      clearTimer();
      box.style.background = 'transparent';
      if (host && allowFetch) {
        const item = list[idx];
        if (item && item.auto) {
          if (item.kind === 'cache') touchEntry(host);
          else putEntry(host, item.url);
        }
      }
    }

    img.addEventListener('error', fail);
    img.addEventListener('load', function () {
      if (!img.naturalWidth) {
        fail();
        return;
      }
      ok();
    });

    next();
    box.appendChild(img);
    void size;
    return box;
  }

  /* ============================================================
     批量获取（设置面板里手动触发）
     ============================================================ */

  function probe(url, timeout) {
    return new Promise(function (resolve) {
      let done = false;
      const img = new Image();
      const t = setTimeout(function () {
        if (done) return;
        done = true;
        img.onload = img.onerror = null;
        resolve(false);
      }, timeout || LOAD_TIMEOUT);
      img.referrerPolicy = 'no-referrer';
      img.onload = function () {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(img.naturalWidth > 0);
      };
      img.onerror = function () {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(false);
      };
      img.src = url;
    });
  }

  /**
   * 为所有缺少图标的站点批量抓取图标（忽略失败冷却，强制重试）
   * @param {(p:{done:number,total:number,ok:number})=>void} [onProgress]
   */
  async function fetchMissing(onProgress) {
    const sites = typeof global.Store.getSites === 'function' ? global.Store.getSites() : [];
    const now = Date.now();
    const targets = [];
    const seen = Object.create(null);
    const MAX_TARGETS = 300;

    sites.forEach(function (site) {
      if (targets.length >= MAX_TARGETS) return;
      if (customIcon(site.icon)) return;
      const u = parseHttp(site.url);
      if (!u) return;
      const host = u.host.toLowerCase();
      if (seen[host]) return;
      seen[host] = 1;
      const entry = getEntry(host);
      if (entry && entry.url && isFresh(entry, now)) return; // 已有可用图标
      const list = candidates({ url: site.url, icon: '' }, { ignoreCache: true });
      if (list.length) {
        targets.push({
          host: host,
          urls: list.map(function (x) {
            return x.url;
          }),
        });
      }
    });

    const total = targets.length;
    if (!total) {
      if (onProgress) onProgress({ done: 0, total: 0, ok: 0 });
      return { total: 0, ok: 0 };
    }

    let cursor = 0;
    let done = 0;
    let okCount = 0;

    async function worker() {
      while (cursor < targets.length) {
        const t = targets[cursor++];
        let found = '';
        for (let i = 0; i < t.urls.length; i++) {
          const good = await probe(t.urls[i], LOAD_TIMEOUT);
          if (good) {
            found = t.urls[i];
            break;
          }
        }
        putEntry(t.host, found);
        if (found) okCount++;
        done++;
        if (onProgress) onProgress({ done: done, total: total, ok: okCount });
      }
    }

    const workers = [];
    for (let i = 0; i < Math.min(4, total); i++) workers.push(worker());
    await Promise.all(workers);
    flushCache();
    return { total: total, ok: okCount };
  }

  if (typeof global.addEventListener === 'function') {
    global.addEventListener('pagehide', function () {
      if (writeTimer) flushCache();
    });
  }

  global.Icons = {
    CACHE_KEY: CACHE_KEY,
    DATA_URL_MAX: DATA_URL_MAX,
    buildIcon: buildIcon,
    candidates: candidates,
    firstLetter: firstLetter,
    fetchMissing: fetchMissing,
    clearCache: clearCache,
    cacheStats: cacheStats,
    describeCache: describeCache,
    seed: seed,
    seedFromUrl: seedFromUrl,
    hostKey: hostKey,
    isPrivateHost: isPrivateHost,
    flushCache: flushCache,
  };
})(window);
