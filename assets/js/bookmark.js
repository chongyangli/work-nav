/* ============================================================
   bookmark.js — 浏览器书签 HTML 解析
   格式：Netscape Bookmark File Format
     <DL><p>
       <DT><H3>文件夹名</H3>
       <DL><p>
         <DT><A HREF="..." ICON="...">站点名</A>
       </DL>
     </DL>
   注意：真实文件里 <DT>/<DD> 是隐式闭合的，浏览器解析后 DOM 树会被重排，
        因此必须按 DL 的 children 逐层递归，不能直接 querySelectorAll('a')。

   分层规则：完整保留书签文件夹的目录层级（最多 MAX_DEPTH 层），
            浏览器自带的根容器（收藏夹栏 / 其他书签 …）不计入层级。
   反向能力：toHtml() 把分类树还原成同格式书签文件，可与浏览器双向互通。
   ============================================================ */
(function (global) {
  'use strict';

  /** 分类层级上限：超过这一层的文件夹不再新建分类，站点挂到该层 */
  const MAX_DEPTH = 6;

  /** 需要跳过、不作为分类的根节点名称（与浏览器导出文件的根容器命名一致） */
  const ROOT_NAMES = [
    '收藏夹栏', '收藏夹', '书签栏', '书签菜单', '书签工具栏', '书签', '其他书签', '其它书签',
    '其他收藏夹', '其它收藏夹', '移动设备书签', '移动收藏夹', '移动书签',
    'favorites bar', 'favorites', 'bookmarks bar', 'bookmarks toolbar', 'bookmarks menu',
    'bookmarks', 'other bookmarks', 'other favorites', 'mobile bookmarks', 'mobile favorites', 'reading list',
  ];

  /** 路径分隔符：用不可见字符，避免和文件夹名里的普通字符冲突 */
  const SEP = '\u0001';

  function isRootName(name) {
    const n = String(name || '').trim().toLowerCase();
    return ROOT_NAMES.indexOf(n) >= 0;
  }

  /** 判断是否是需要过滤掉的链接 */
  function isSkippable(url, name) {
    if (!url) return true;
    const u = String(url).trim();
    if (!u) return true;
    // 伪协议 / 内部链接
    if (/^(javascript|place|about|chrome|edge|moz-extension|chrome-extension|data|file|blob):/i.test(u)) return true;
    if (u.indexOf('wyciwyg:') === 0) return true;
    // 常见内部占位
    if (name && /^(javascript|新建书签|new bookmark)$/i.test(String(name).trim())) return true;
    return false;
  }

  /** 把分类路径数组转成唯一 key */
  function pathKey(path) {
    return (path || []).join(SEP);
  }

  /** 清理文本：去控制字符、折叠空白 */
  function cleanText(t) {
    return String(t || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** 收尾：分类按完整路径去重、累计站点数，并生成统一的返回结构 */
  function finalizeResult(catRecords, sites, skipped, maxDepth, format) {
    if (!sites.length) {
      return {
        ok: false,
        format: format,
        message: skipped
          ? '没有解析到可导入的书签：' + skipped + ' 条链接被跳过（重复、非 http(s) 或格式异常）。'
          : format === 'browser-json'
            ? '这个收藏夹里没有任何书签。先在浏览器里收藏几个站点再试。'
            : '没有解析到任何有效书签。可能原因：文件是空书签，或导出的是 Safari 的 plist 格式（暂不支持）。',
      };
    }

    const catMap = new Map(); // pathKey -> category
    const order = [];
    catRecords.forEach((c) => {
      const k = pathKey(c.path);
      if (catMap.has(k)) return;
      catMap.set(k, {
        name: c.name,
        icon: c.icon || '',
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
      // 自底向上累加每一层的计数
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
    const topCategories = categories.filter((c) => c.depth === 1).length;

    return {
      ok: true,
      format: format,
      categories: categories,
      sites: sites,
      stats: {
        sites: sites.length,
        categories: categories.length,
        topCategories: topCategories,
        maxDepth: maxDepth,
        skipped: skipped,
      },
    };
  }

  /** Chrome / Edge 收藏夹文件里 date_added 是 1601 纪元的微秒；个别工具给的是毫秒 */
  function chromeDateToMs(raw) {
    const n = Number(raw);
    if (!isFinite(n) || n <= 0) return 0;
    if (n > 1e14) return Math.max(0, Math.round(n / 1000) - 11644473600000);
    if (n > 1e11) return Math.round(n);
    return 0;
  }

  /**
   * 解析书签 HTML（Netscape Bookmark File Format）
   * @param {string} html 文件文本内容
   */
  function parseHtml(html) {
    const doc = new DOMParser().parseFromString(String(html), 'text/html');

    // 校验是不是书签文件
    const firstDl = doc.querySelector('dl');
    if (!firstDl) {
      return {
        ok: false,
        message:
          '没有在文件中找到书签结构。请选择浏览器导出的书签 HTML，或 Chrome / Edge 的 Bookmarks 收藏夹文件（JSON）；不要选浏览器主页或其它网页。',
      };
    }

    // 浏览器导出文件在最外层包了根容器（收藏夹栏 / 书签栏 / 其他书签 …），
    // 工具栏根通常带 PERSONAL_TOOLBAR_FOLDER="true"。只有这种文件才跳过顶层根容器；
    // 自己导出的书签 HTML（Bookmark.toHtml）没有根容器包装，顶层分类恰好叫「书签栏」也不会被误吞。
    // 注意：只跳过最外层的根容器，收藏夹栏里面用户自己建的「书签栏 / 收藏夹」子文件夹要保留。
    const docHasRootMarker = !!doc.querySelector('h3[personal_toolbar_folder]');

    const catRecords = []; // { name, path:[names], icon }
    const sites = []; // { name, url, path:[names], categoryName, parentName, icon, tags, addDate }
    // 判重只看 U.urlKey：协议无关、去尾斜杠、去 www、剥离 utm_*/spm 追踪参数。
    // 注意不能把查询串整个丢掉——Grafana 面板 ?viewPanel=、Jira 过滤器 ?jql=、
    // 门户 ?app= 这类页面只靠 query 区分，按裸路径判重会把它们全部误杀。
    const seenUrl = new Set();
    let skipped = 0;
    let maxDepth = 0;

    /* ---------- 递归遍历 ---------- */
    /**
     * @param {Element} dl 当前层的 <DL>
     * @param {Array<{name:string, icon:string}>} path 当前分类路径
     * @param {boolean} topLevel 是否是文件最外层的 <DL>（只有这一层的根容器才跳过）
     */
    function walk(dl, path, topLevel) {
      if (!dl || !dl.children) return;

      // 收集本层的 DT（因为隐式闭合，DT 可能被重排，这里以 DL 的直接子元素为准）
      const items = Array.from(dl.children);

      for (let i = 0; i < items.length; i++) {
        const node = items[i];
        const tag = node.tagName ? node.tagName.toUpperCase() : '';

        if (tag === 'DT') {
          // 一个 DT 里可能同时包含 H3 / A / 嵌套 DL
          const h3 = node.querySelector(':scope > h3');
          const a = node.querySelector(':scope > a');
          const subDl = node.querySelector(':scope > dl');

          if (h3) {
            const name = cleanText(h3.textContent);
            const nextPath = handleFolder(name, path, h3, topLevel);
            if (subDl) walk(subDl, nextPath, false);
          } else if (a) {
            pushSite(a, path);
          }

          // 有些导出文件把嵌套 DL 放在 DT 的同级，而不是内部
          if (!h3 && !a && subDl) walk(subDl, path, false);
        } else if (tag === 'H3') {
          // 结构被完全打平的兜底
          const name = cleanText(node.textContent);
          const nextPath = handleFolder(name, path, node, topLevel);
          const nextDl = nextSiblingDl(node);
          if (nextDl) walk(nextDl, nextPath, false);
        } else if (tag === 'A') {
          pushSite(node, path);
        } else if (tag === 'DL') {
          walk(node, path, false);
        } else if (tag === 'P') {
          // 空的 <p> 占位，忽略
          continue;
        }
      }
    }

    /** 处理一个文件夹节点，返回新的路径 */
    function handleFolder(name, path, element, topLevel) {
      if (!name) return path;

      // 根容器：不作为分类，其子文件夹提升为一级。
      // 工具栏根由属性识别；其余根容器只在文件确实带根容器标记、且位于最外层时才按名称跳过。
      const toolbar = (element.getAttribute('personal_toolbar_folder') || '').trim().toLowerCase();
      if (toolbar === 'true' || toolbar === '1') return path;
      if (topLevel && docHasRootMarker && isRootName(name)) return path;

      // 达到层级上限：不再新建分类，站点挂到当前最深一层
      if (path.length >= MAX_DEPTH) return path;

      // 父子同名（少见，但有的导出工具会这样）：合并成一层
      if (path.length && path[path.length - 1].name === name) return path;

      const record = {
        name: name,
        icon: getFolderIcon(element),
      };
      catRecords.push({
        name: name,
        icon: record.icon,
        // 分类的完整路径：父路径 + 自己
        path: path.map((p) => p.name).concat([name]),
      });
      const nextPath = path.concat([record]);
      if (nextPath.length > maxDepth) maxDepth = nextPath.length;
      return nextPath;
    }

    function nextSiblingDl(node) {
      let sib = node.nextElementSibling;
      while (sib) {
        const t = sib.tagName ? sib.tagName.toUpperCase() : '';
        if (t === 'DL') return sib;
        if (t === 'H3' || t === 'A') return null;
        sib = sib.nextElementSibling;
      }
      return null;
    }

    function pushSite(aEl, path) {
      const rawUrl = aEl.getAttribute('href') || aEl.getAttribute('HREF') || '';
      const name = cleanText(aEl.textContent) || rawUrl;
      if (isSkippable(rawUrl, name)) {
        skipped++;
        return;
      }
      const n = U.normalizeUrl(rawUrl);
      if (!n.ok) {
        skipped++;
        return;
      }
      const key = U.urlKey(n.url); // 已剥离 utm_* / spm 等追踪参数，保留其余 query
      if (seenUrl.has(key)) {
        skipped++;
        return;
      }
      seenUrl.add(key);

      const addDate = Number(aEl.getAttribute('add_date') || aEl.getAttribute('ADD_DATE') || 0);
      let icon = aEl.getAttribute('icon') || aEl.getAttribute('ICON') || '';
      // Edge / Firefox 导出的 ICON 属性自带 base64 图标：保留下来，导入时存进本机图标缓存
      if (/^data:/i.test(icon)) {
        if (!/^data:image\//i.test(icon) || icon.length > 12000) icon = '';
      } else if (icon.length > 2000) {
        icon = '';
      }

      const names = path.map((p) => p.name);

      sites.push({
        name: name.slice(0, 60),
        url: n.url,
        path: names,
        categoryName: names.length ? names[names.length - 1] : '',
        parentName: names.length > 1 ? names[names.length - 2] : '',
        icon: icon,
        tags: parseTagsAttr(aEl),
        addDate: addDate ? addDate * 1000 : 0,
      });
    }

    /** 解析 TAGS 属性（Firefox 导出格式：TAGS="内网,常用"），供往返导出保留标签 */
    function parseTagsAttr(aEl) {
      const raw = aEl.getAttribute('tags') || aEl.getAttribute('TAGS') || '';
      if (!raw) return [];
      const out = [];
      String(raw)
        .split(/[,，]/)
        .forEach((t) => {
          const v = cleanText(t).slice(0, 20);
          if (v && out.indexOf(v) < 0 && out.length < 12) out.push(v);
        });
      return out;
    }

    /** 从 H3 的 ICON 属性取文件夹图标 */
    function getFolderIcon(element) {
      const ic = element.getAttribute('icon') || element.getAttribute('ICON') || '';
      if (!ic) return '';
      if (/^data:/i.test(ic)) return '';
      // 只保留 emoji / 短字符
      return ic.length <= 4 ? ic : '';
    }

    /* ---------- 执行 ---------- */
    try {
      walk(firstDl, [], true);
    } catch (e) {
      console.error('[worknav] 书签解析异常', e);
      return { ok: false, message: '解析出错：' + (e.message || '未知错误') };
    }

    return finalizeResult(catRecords, sites, skipped, maxDepth, 'html');
  }

  /**
   * 解析 Chrome / Edge 正在使用的收藏夹文件（Bookmarks，JSON，无扩展名）
   * 结构：{ roots: { bookmark_bar: { children: [...] }, other: {...}, synced: {...} } }
   * 节点：文件夹 { type:'folder', name, children: [] } / 书签 { type:'url', name, url }
   * @param {object} data JSON.parse 后的对象
   */
  function parseBrowserJson(data) {
    const roots = data && data.roots;
    if (!roots || typeof roots !== 'object') {
      return {
        ok: false,
        message:
          '这个 JSON 不是 Chrome / Edge 的收藏夹文件（缺少 roots 结构）。请选择浏览器导出的书签 HTML，或 Bookmarks 收藏夹文件。',
      };
    }

    const catRecords = [];
    const sites = [];
    const seenUrl = new Set();
    let skipped = 0;
    let maxDepth = 0;

    function pushSite(node, path) {
      const rawUrl = node.url || '';
      const name = cleanText(node.name || node.title) || rawUrl;
      if (isSkippable(rawUrl, name)) {
        skipped++;
        return;
      }
      const n = U.normalizeUrl(rawUrl);
      if (!n.ok) {
        skipped++;
        return;
      }
      const key = U.urlKey(n.url);
      if (seenUrl.has(key)) {
        skipped++;
        return;
      }
      seenUrl.add(key);

      const names = path.map((p) => p.name);
      const dateRaw = node.date_added != null ? node.date_added : node.dateAdded;
      sites.push({
        name: name.slice(0, 60),
        url: n.url,
        path: names,
        categoryName: names.length ? names[names.length - 1] : '',
        parentName: names.length > 1 ? names[names.length - 2] : '',
        icon: '',
        tags: [],
        addDate: chromeDateToMs(dateRaw),
      });
    }

    function walkNode(node, path) {
      if (!node || typeof node !== 'object') return;
      // 书签节点：有 url 就是链接
      if (typeof node.url === 'string' && node.url) {
        pushSite(node, path);
        return;
      }
      const children = Array.isArray(node.children) ? node.children : null;
      if (!children && node.type !== 'folder') return;

      let nextPath = path;
      const name = cleanText(node.name || node.title);
      if (name && path.length < MAX_DEPTH && !(path.length && path[path.length - 1].name === name)) {
        catRecords.push({
          name: name,
          icon: '',
          path: path.map((p) => p.name).concat([name]),
        });
        nextPath = path.concat([{ name: name }]);
        if (nextPath.length > maxDepth) maxDepth = nextPath.length;
      }
      (children || []).forEach((child) => walkNode(child, nextPath));
    }

    // 根容器本身不计入层级：bookmark_bar（收藏夹栏）/ other（其他收藏夹）/ synced（移动收藏夹）
    const preferred = ['bookmark_bar', 'other', 'synced', 'mobile'];
    const keys = Object.keys(roots);
    const ordered = preferred.filter((k) => keys.indexOf(k) >= 0).concat(keys.filter((k) => preferred.indexOf(k) < 0));
    ordered.forEach((k) => {
      const root = roots[k];
      if (!root || typeof root !== 'object') return;
      const children = Array.isArray(root.children) ? root.children : [];
      children.forEach((child) => walkNode(child, []));
    });

    return finalizeResult(catRecords, sites, skipped, maxDepth, 'browser-json');
  }

  /**
   * 解析书签文件：自动识别 Netscape 书签 HTML 与 Chrome / Edge 的 Bookmarks（JSON）
   * @param {string} text 文件文本内容
   * @returns {{ok:boolean, format?:string, message?:string, categories:Array, sites:Array, stats:object}}
   */
  function parse(text) {
    const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
    const body = raw.trim();
    if (!body) {
      return { ok: false, message: '文件内容为空' };
    }

    // Chrome / Edge 的 Bookmarks 文件（以及其它 JSON 书签导出）以 { 开头
    if (body.charAt(0) === '{' || body.charAt(0) === '[') {
      let data = null;
      try {
        data = JSON.parse(body);
      } catch (e) {
        return { ok: false, message: 'JSON 解析失败，文件可能已损坏：' + (e.message || '未知错误') };
      }
      if (data && !Array.isArray(data) && data.roots && typeof data.roots === 'object') {
        return parseBrowserJson(data);
      }
      return {
        ok: false,
        message:
          '这个 JSON 不是 Chrome / Edge 的收藏夹文件（缺少 roots 收藏夹结构）。请改选书签 HTML，或浏览器收藏夹目录下的 Bookmarks 文件。',
      };
    }

    return parseHtml(raw);
  }

  /**
   * 兼容旧调用：按分类 key 过滤站点
   * @param {object} parsed parse() 的结果
   * @param {Array<string>} selectedKeys 形如 'a\u0001b'
   */
  function filterSelection(parsed, selectedKeys) {
    const sel = new Set(selectedKeys || []);
    return parsed.sites.filter((s) => {
      const names = s.path || [];
      if (!names.length) return sel.has('');
      // 勾选父分类时，子分类下的站点一并导入
      for (let d = 1; d <= names.length; d++) {
        if (sel.has(pathKey(names.slice(0, d)))) return true;
      }
      return false;
    });
  }

  /* ============================================================
     反向导出：数据 → Netscape 书签 HTML
     与 parse() 互为逆操作：分类树还原为嵌套文件夹，标签写入 TAGS，
     产出的文件可以导入 Chrome / Edge / Firefox，也能再次被本工具导入。
     ============================================================ */

  function escapeText(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/[\r\n\t]+/g, ' ');
  }

  function toSec(ms, fallback) {
    const n = Math.floor(Number(ms) / 1000);
    return n > 0 ? n : fallback;
  }

  /**
   * 把当前数据渲染成 Netscape Bookmark File
   * @param {{categories: Array, sites: Array}} data
   * @returns {string} 书签 HTML 文本
   */
  function toHtml(data) {
    const cats = (data && data.categories) || [];
    const allSites = (data && data.sites) || [];
    const catById = new Map();
    cats.forEach((c) => catById.set(c.id, c));

    const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);

    // 分类按 parentId 分组；父级丢失或成环时降级为一级，保证不丢数据
    const childrenOf = new Map();
    cats.forEach((c) => {
      const pid = c.parentId && c.parentId !== c.id && catById.has(c.parentId) ? c.parentId : '';
      if (!childrenOf.has(pid)) childrenOf.set(pid, []);
      childrenOf.get(pid).push(c);
    });
    childrenOf.forEach((list) => list.sort(byOrder));

    // 站点按 categoryId 分组；归属分类不存在时落到根层（与「未分类」一致）
    const sitesOf = new Map();
    allSites.forEach((s) => {
      const cid = s.categoryId && catById.has(s.categoryId) ? s.categoryId : '';
      if (!sitesOf.has(cid)) sitesOf.set(cid, []);
      sitesOf.get(cid).push(s);
    });
    sitesOf.forEach((list) => list.sort(byOrder));

    const nowSec = Math.floor(Date.now() / 1000);
    const lines = [];
    lines.push('<!DOCTYPE NETSCAPE-Bookmark-file-1>');
    lines.push('<!-- This is an automatically generated file. Generated by work-nav. -->');
    lines.push('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">');
    lines.push('<TITLE>Bookmarks</TITLE>');
    lines.push('<H1>Bookmarks</H1>');
    lines.push('<DL><p>');

    const emitted = new Set();

    function emitSite(site, depth) {
      const pad = '    '.repeat(depth);
      let attrs = ' HREF="' + escapeText(site.url) + '"';
      attrs += ' ADD_DATE="' + toSec(site.createdAt, nowSec) + '"';
      if (Array.isArray(site.tags) && site.tags.length) {
        attrs += ' TAGS="' + escapeText(site.tags.join(',')) + '"';
      }
      lines.push(pad + '<DT><A' + attrs + '>' + escapeText(site.name || site.url) + '</A>');
    }

    function emitCategory(cat, depth) {
      if (emitted.has(cat.id) || depth > MAX_DEPTH) return;
      emitted.add(cat.id);
      const pad = '    '.repeat(depth);
      const addDate = toSec(cat.createdAt, nowSec);
      lines.push(
        pad + '<DT><H3 ADD_DATE="' + addDate + '" LAST_MODIFIED="' + nowSec + '">' + escapeText(cat.name) + '</H3>'
      );
      lines.push(pad + '<DL><p>');
      (sitesOf.get(cat.id) || []).forEach((s) => emitSite(s, depth + 1));
      (childrenOf.get(cat.id) || []).forEach((child) => emitCategory(child, depth + 1));
      lines.push(pad + '</DL><p>');
    }

    // 根层：未分类站点 + 一级分类（书签栏根容器不计层，重新导入时层级一致）
    (sitesOf.get('') || []).forEach((s) => emitSite(s, 1));
    (childrenOf.get('') || []).forEach((c) => emitCategory(c, 1));

    // 兜底：父子关系成环等异常数据没有从根层到达时，降级挂到根层，避免静默丢分类
    cats.forEach((c) => {
      if (!emitted.has(c.id)) emitCategory(c, 1);
    });

    lines.push('</DL><p>');
    lines.push('');
    return lines.join('\n');
  }

  global.Bookmark = {
    MAX_DEPTH,
    SEP,
    parse,
    parseBrowserJson,
    toHtml,
    filterSelection,
    isRootName,
    pathKey,
  };
})(window);
