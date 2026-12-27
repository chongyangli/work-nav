/* ============================================================
   bookmark-tree.js — chrome.bookmarks.getTree() → 导入结构
   ------------------------------------------------------------
   浏览器扩展通过 chrome.bookmarks API 拿到的是一棵节点树，
   这里把它转换成与 Bookmark.parse()（书签 HTML 解析）完全相同的结构，
   页面端的导入预览 / 判重 / 分类重建逻辑就能原样复用。

   规则对齐 assets/js/bookmark.js：
     · 根容器（收藏夹栏 / 其他书签 / 移动书签）不生成分类，其子文件夹为一级分类
     · 文件夹层级最多 MAX_DEPTH 层，超出部分站点挂到第 MAX_DEPTH 层
     · 只保留 http(s) 链接；javascript: / chrome: / file: 等伪协议跳过
     · 判重键与 U.urlKey 一致（去 www、去尾斜杠、剥离 utm_* / spm / from，保留其余查询串）
     · 空文件夹也保留，便于预览时看清目录结构
     · 浏览器书签没有标签，tags 固定为空数组
   ============================================================ */
(function (global) {
  'use strict';

  /** 分类层级上限：与 assets/js/bookmark.js 保持一致 */
  const MAX_DEPTH = 6;
  const SEP = '\u0001';

  /** 需要跳过、不作为分类的根容器名称（与 assets/js/bookmark.js 保持一致） */
  const ROOT_NAMES = [
    '收藏夹栏', '收藏夹', '书签栏', '书签菜单', '书签工具栏', '书签', '其他书签', '其它书签',
    'favorites bar', 'favorites', 'bookmarks bar', 'bookmarks toolbar', 'bookmarks menu',
    'bookmarks', 'other bookmarks', 'mobile bookmarks', 'reading list',
  ];

  function isRootName(name) {
    const n = String(name || '').trim().toLowerCase();
    return ROOT_NAMES.indexOf(n) >= 0;
  }

  function cleanText(t) {
    return String(t == null ? '' : t)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isSkippable(url, name) {
    if (!url) return true;
    const u = String(url).trim();
    if (!u) return true;
    if (/^(javascript|place|about|chrome|edge|moz-extension|chrome-extension|data|file|blob):/i.test(u)) return true;
    if (u.indexOf('wyciwyg:') === 0) return true;
    if (name && /^(javascript|新建书签|new bookmark)$/i.test(String(name).trim())) return true;
    return false;
  }

  /** 与 U.normalizeUrl 一致：补协议、只允许 http/https、要求域名带点 */
  function normalizeUrl(raw) {
    if (!raw) return { ok: false, url: '' };
    let s = String(raw).trim().replace(/\s+/g, '');
    if (!s) return { ok: false, url: '' };
    if (/^(javascript|data|vbscript|file):/i.test(s)) return { ok: false, url: '' };
    if (!/^https?:\/\//i.test(s)) {
      if (/^\/\//.test(s)) s = 'https:' + s;
      else s = 'https://' + s;
    }
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, url: '' };
      if (!u.hostname || u.hostname.indexOf('.') === -1) return { ok: false, url: '' };
      return { ok: true, url: u.href };
    } catch (e) {
      return { ok: false, url: '' };
    }
  }

  /** 与 U.urlKey 一致：协议无关 + 去 www + 去尾斜杠 + 剥离追踪参数（保留其余 query / hash） */
  function urlKey(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      const path = u.pathname.replace(/\/+$/, '');
      let search = u.search;
      if (search) {
        const p = new URLSearchParams(search);
        ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'spm', 'from'].forEach((k) =>
          p.delete(k)
        );
        const rest = p.toString();
        search = rest ? '?' + rest : '';
      }
      return host + path + search + (u.hash || '');
    } catch (e) {
      return String(url || '').toLowerCase().replace(/\/+$/, '');
    }
  }

  function pathKey(path) {
    return (path || []).join(SEP);
  }

  /**
   * 把 chrome.bookmarks.getTree() 的返回值转为书签导入结构
   * @param {Array|object} tree chrome.bookmarks.getTree() 的结果
   * @returns {{ok:boolean, message?:string, categories:Array, sites:Array, stats:object}}
   */
  function fromChromeTree(tree) {
    const roots = Array.isArray(tree) ? tree : tree ? [tree] : [];
    const catRecords = []; // { name, path:[names] }
    const sites = []; // { name, url, path:[names], categoryName, parentName, icon, tags, addDate }
    const seenUrl = new Set();
    let skipped = 0;
    let maxDepth = 0;

    function pushSite(node, path) {
      const rawUrl = node.url || '';
      const name = cleanText(node.title) || rawUrl;
      if (isSkippable(rawUrl, name)) {
        skipped++;
        return;
      }
      const n = normalizeUrl(rawUrl);
      if (!n.ok) {
        skipped++;
        return;
      }
      const key = urlKey(n.url);
      if (seenUrl.has(key)) {
        skipped++;
        return;
      }
      seenUrl.add(key);

      const names = path.map((p) => p.name);
      sites.push({
        name: name.slice(0, 60),
        url: n.url,
        path: names,
        categoryName: names.length ? names[names.length - 1] : '',
        parentName: names.length > 1 ? names[names.length - 2] : '',
        icon: '',
        tags: [],
        addDate: Number(node.dateAdded) || 0,
      });
    }

    /**
     * @param {object} node 当前节点
     * @param {Array<{name:string}>} path 当前分类路径（根容器不计入）
     * @param {boolean} rootLevel 是否是浏览器根节点（其子节点为「收藏夹栏 / 其他书签 …」容器）
     */
    function walk(node, path, rootLevel) {
      const children = (node && node.children) || [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || typeof child !== 'object') continue;

        // 书签（有 url）
        if (child.url) {
          pushSite(child, path);
          continue;
        }

        // 文件夹
        const name = cleanText(child.title);
        let nextPath = path;

        // rootLevel：只跳过真正的根容器（收藏夹栏 / 其他收藏夹 / 移动收藏夹），
        // 根容器里面用户自建的「书签栏 / 收藏夹」子文件夹必须保留（与 v1.10 的 HTML 解析一致）
        if (!rootLevel && name && path.length < MAX_DEPTH) {
          // 父子同名合并成一层（与 HTML 解析保持一致）
          if (!(path.length && path[path.length - 1].name === name)) {
            catRecords.push({ name: name, path: path.map((p) => p.name).concat([name]) });
            nextPath = path.concat([{ name: name }]);
            if (nextPath.length > maxDepth) maxDepth = nextPath.length;
          }
        }
        walk(child, nextPath, false);
      }
    }

    roots.forEach((root) => walk(root, [], true));

    const stats = {
      sites: sites.length,
      categories: 0,
      topCategories: 0,
      maxDepth: maxDepth,
      skipped: skipped,
    };

    if (!sites.length) {
      return {
        ok: false,
        message: skipped
          ? '收藏夹里没有可导入的站点：' + skipped + ' 条链接被跳过（重复、非 http(s) 或格式异常）。'
          : '收藏夹里还没有任何书签。先在浏览器里收藏几个站点再试。',
        categories: [],
        sites: [],
        stats: stats,
      };
    }

    /* ---------- 整理分类：按完整路径去重，并累计站点数（与 parse 一致） ---------- */
    const catMap = new Map();
    const order = [];
    catRecords.forEach((c) => {
      const k = pathKey(c.path);
      if (catMap.has(k)) return;
      catMap.set(k, {
        name: c.name,
        icon: '',
        path: c.path,
        depth: c.path.length,
        count: 0, // 含所有子分类的站点数
        direct: 0, // 只算直属站点
        samples: [],
      });
      order.push(k);
    });

    sites.forEach((s) => {
      const names = s.path.slice();
      for (let d = names.length; d > 0; d--) {
        const k = pathKey(names.slice(0, d));
        const c = catMap.get(k);
        if (!c) continue;
        c.count++;
        if (d === names.length) {
          c.direct++;
          if (c.samples.length < 3) c.samples.push(s.name);
        }
      }
    });

    const categories = order.map((k) => catMap.get(k));
    stats.categories = categories.length;
    stats.topCategories = categories.filter((c) => c.depth === 1).length;

    return { ok: true, categories: categories, sites: sites, stats: stats };
  }

  const api = {
    MAX_DEPTH,
    SEP,
    fromChromeTree,
    isRootName,
    isSkippable,
    normalizeUrl,
    urlKey,
    pathKey,
  };

  global.WorkNavBookmarkTree = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
