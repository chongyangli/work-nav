/* ============================================================
   store.js — 状态管理（单一数据源 + 订阅刷新）
   ============================================================ */
(function (global) {
  'use strict';

  const state = {
    data: null,
    ui: {
      keyword: '',
      rawKeyword: '',
      activeCategory: 'all', // all | pinned | uncategorized | <categoryId>
      sidebarOpen: false,
      selectMode: false,
      selected: new Set(),
      collapsed: Object.create(null),
      activeCardIndex: -1,
    },
    runtime: {
      thumbUrls: {}, // imageId -> ObjectURL（背景层用）
      warnings: [],
    },
  };

  const listeners = { change: new Set(), ui: new Set() };

  /* ---------- 订阅 ---------- */
  function onChange(fn) {
    listeners.change.add(fn);
    return () => listeners.change.delete(fn);
  }
  function onUi(fn) {
    listeners.ui.add(fn);
    return () => listeners.ui.delete(fn);
  }
  function emitChange(reason) {
    listeners.change.forEach((fn) => {
      try {
        fn(state, reason);
      } catch (e) {
        console.error('[worknav] change 监听器出错', e);
      }
    });
  }
  function emitUi(reason) {
    listeners.ui.forEach((fn) => {
      try {
        fn(state, reason);
      } catch (e) {
        console.error('[worknav] ui 监听器出错', e);
      }
    });
  }

  /* ---------- 持久化 ---------- */
  let persistTimer = null;
  let lastPersistError = null;

  function persistNow() {
    const data = state.data;
    if (!data) return { ok: true };
    data.exportedAt = data.exportedAt; // 不更新导出时间
    const res = global.Storage.save(data);
    if (!res.ok) {
      lastPersistError = res.message;
      console.error('[worknav]', res.message);
    } else {
      lastPersistError = null;
    }
    return res;
  }

  const persistDebounced = U.debounce(() => {
    const res = persistNow();
    if (!res.ok) {
      emitUi('persist-error');
    }
  }, 400);

  function persist() {
    persistDebounced();
  }

  function getLastPersistError() {
    return lastPersistError;
  }

  /* ---------- 初始化 ---------- */
  function init() {
    // 只读快照：数据由导出时注入，覆盖本地数据且不落盘
    const injected = global.__NAV_SNAPSHOT__;
    if (injected && typeof injected === 'object') {
      const norm = global.Storage.normalize(injected);
      state.data = norm.data;
      state.runtime.warnings = norm.issues || [];
      global.Storage.setReadOnly(true);
      return { data: state.data, issues: norm.issues || [], firstRun: false, readOnly: true };
    }
    const res = global.Storage.load();
    state.data = res.data;
    state.runtime.warnings = res.issues || [];
    return res;
  }

  function isReadOnly() {
    return global.Storage.isReadOnly();
  }

  /* ---------- 变更提交 ---------- */
  /**
   * 一次性写操作：先快照、再改动、再持久化、再通知
   * @param {Function} mutator 直接修改 state.data 的函数
   */
  function commit(mutator, reason, opts) {
    opts = opts || {};
    if (isReadOnly()) return undefined; // 只读快照：静默忽略写操作
    if (!opts.noSnapshot) global.Storage.snapshot();
    const ret = mutator(state.data);
    persist();
    emitChange(reason || 'commit');
    return ret;
  }

  /* ============================================================
     查询
     ============================================================ */

  function getData() {
    return state.data;
  }
  function getSettings() {
    return state.data.settings;
  }
  function getCategories() {
    return state.data.categories;
  }
  function getSites() {
    return state.data.sites;
  }

  function getCategory(id) {
    return state.data.categories.find((c) => c.id === id) || null;
  }

  function getSite(id) {
    return state.data.sites.find((s) => s.id === id) || null;
  }

  /** 一级分类 */
  function topCategories() {
    return state.data.categories
      .filter((c) => !c.parentId)
      .sort((a, b) => a.order - b.order);
  }

  /** 某分类下的子分类 */
  function childCategories(parentId) {
    return state.data.categories
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.order - b.order);
  }

  /** 某分类下的全部子孙分类 id（不含自身，带环保护） */
  function descendantIds(catId) {
    const out = [];
    const seen = new Set([catId]);
    let queue = [catId];
    while (queue.length) {
      const cur = queue.shift();
      state.data.categories.forEach((c) => {
        if (c.parentId === cur && !seen.has(c.id)) {
          seen.add(c.id);
          out.push(c.id);
          queue.push(c.id);
        }
      });
    }
    return out;
  }

  /** 从根到该分类的名称路径，例如 ['开发', '前端', '框架'] */
  function categoryPath(catId) {
    const names = [];
    const seen = new Set();
    let cur = getCategory(catId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      names.unshift(cur.name);
      cur = cur.parentId ? getCategory(cur.parentId) : null;
    }
    return names;
  }

  /** 分类深度（一级 = 1） */
  function categoryDepth(catId) {
    return categoryPath(catId).length || 0;
  }

  /** 该分类子树相对自身还有多少层（叶子 = 0） */
  function maxSubDepth(catId) {
    const kids = childCategories(catId);
    if (!kids.length) return 0;
    return 1 + kids.reduce((m, k) => Math.max(m, maxSubDepth(k.id)), 0);
  }

  /** 分类下的站点（includeChildren 时含所有层级子孙） */
  function sitesOfCategory(catId, includeChildren) {
    const ids = new Set([catId]);
    if (includeChildren !== false) {
      descendantIds(catId).forEach((id) => ids.add(id));
    }
    return state.data.sites
      .filter((s) => ids.has(s.categoryId))
      .sort(siteSorter);
  }

  function uncategorizedSites() {
    const catIds = new Set(state.data.categories.map((c) => c.id));
    return state.data.sites
      .filter((s) => !s.categoryId || !catIds.has(s.categoryId))
      .sort(siteSorter);
  }

  function pinnedSites() {
    return state.data.sites.filter((s) => s.pinned).sort(siteSorter);
  }

  /** 排序：置顶优先 → 按当前排序模式 */
  function siteSorter(a, b) {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const mode = (state.data.settings.layout && state.data.settings.layout.sortMode) || 'manual';
    if (mode === 'name') return a.name.localeCompare(b.name, 'zh-CN');
    if (mode === 'clicks') {
      const d = (b.clickCount || 0) - (a.clickCount || 0);
      return d !== 0 ? d : a.name.localeCompare(b.name, 'zh-CN');
    }
    if (mode === 'recent') {
      const d = (b.lastClickAt || 0) - (a.lastClickAt || 0);
      if (d !== 0) return d;
      const c = (b.createdAt || 0) - (a.createdAt || 0);
      return c !== 0 ? c : a.name.localeCompare(b.name, 'zh-CN');
    }
    if (a.order !== b.order) return a.order - b.order;
    return a.name.localeCompare(b.name, 'zh-CN');
  }

  /** 分类树（支持任意层级） */
  function categoryTree() {
    function build(cat) {
      return {
        cat: cat,
        children: childCategories(cat.id).map(build),
      };
    }
    return topCategories().map(build);
  }

  /** 扁平化的分类树，按显示顺序排列（父在前、子在后），带 depth */
  function flatCategoryTree() {
    const out = [];
    function walk(nodes, depth) {
      nodes.forEach((n) => {
        out.push({ cat: n.cat, depth: depth });
        if (n.children.length) walk(n.children, depth + 1);
      });
    }
    walk(categoryTree(), 1);
    return out;
  }

  /* ============================================================
     分类操作
     ============================================================ */

  function addCategory(name, parentId, icon) {
    name = String(name || '').trim();
    if (!name) return { ok: false, message: '分类名不能为空' };
    const dup = state.data.categories.find(
      (c) => c.name === name && (c.parentId || null) === (parentId || null)
    );
    if (dup) return { ok: false, message: '同级下已有同名分类', category: dup };

    const siblings = state.data.categories.filter((c) => (c.parentId || null) === (parentId || null));
    const maxOrder = siblings.reduce((m, c) => Math.max(m, c.order), 0);

    const cat = {
      id: U.uid('cat'),
      name: name.slice(0, 40),
      parentId: parentId || null,
      icon: icon || '',
      order: maxOrder + 100,
      collapsed: false,
      createdAt: Date.now(),
    };
    commit((d) => d.categories.push(cat), 'category:add');
    return { ok: true, category: cat };
  }

  function updateCategory(id, patch) {
    const cat = getCategory(id);
    if (!cat) return { ok: false, message: '分类不存在' };
    commit((d) => {
      const c = d.categories.find((x) => x.id === id);
      if (!c) return;
      if (patch.name !== undefined) {
        const nm = String(patch.name).trim();
        if (nm) {
          const dup = d.categories.find(
            (x) => x.id !== id && x.name === nm && (x.parentId || null) === (c.parentId || null)
          );
          if (!dup) c.name = nm.slice(0, 40);
        }
      }
      if (patch.icon !== undefined) c.icon = String(patch.icon).slice(0, 8);
      if (patch.collapsed !== undefined) c.collapsed = !!patch.collapsed;
      if (patch.order !== undefined) c.order = patch.order;
      if (patch.parentId !== undefined) {
        const pid = patch.parentId || null;
        if (pid && pid !== id) {
          // 不能挂到自己或自己的子孙下面，否则成环
          const banned = new Set(descendantIds(id));
          banned.add(id);
          if (!banned.has(pid)) {
            // 也不能超过层级上限
            const pDepth = categoryDepth(pid);
            const subDepth = maxSubDepth(id);
            if (pDepth > 0 && pDepth + 1 + subDepth <= global.Storage.MAX_CATEGORY_DEPTH) c.parentId = pid;
          }
        } else if (!pid) {
          c.parentId = null;
        }
      }
    }, 'category:update');
    return { ok: true };
  }

  /**
   * 删除分类
   * @param {string} id
   * @param {'move-to-uncategorized'|'delete-all'} strategy
   */
  function deleteCategory(id, strategy) {
    const cat = getCategory(id);
    if (!cat) return { ok: false, message: '分类不存在' };
    const descendants = descendantIds(id);
    const allIds = new Set([id].concat(descendants));
    const affected = state.data.sites.filter((s) => allIds.has(s.categoryId)).length;

    commit((d) => {
      if (strategy === 'delete-all') {
        d.sites = d.sites.filter((s) => !allIds.has(s.categoryId));
      } else {
        d.sites.forEach((s) => {
          if (allIds.has(s.categoryId)) s.categoryId = '';
        });
      }
      d.categories = d.categories.filter((c) => !allIds.has(c.id));
    }, 'category:delete');

    return { ok: true, affected: affected, children: descendants.length };
  }

  function reorderCategory(id, newOrder) {
    return updateCategory(id, { order: newOrder });
  }

  /* ============================================================
     站点操作
     ============================================================ */

  function addSite(input, opts) {
    opts = opts || {};
    const n = U.normalizeUrl(input.url);
    if (!n.ok) return { ok: false, message: n.reason };

    const key = U.urlKey(n.url);
    const existing = state.data.sites.find((s) => U.urlKey(s.url) === key);
    if (existing && !opts.allowDuplicate) {
      return { ok: false, duplicate: true, existing: existing, message: '已存在相同网址：' + existing.name };
    }

    const catId = input.categoryId && getCategory(input.categoryId) ? input.categoryId : '';
    const siblings = state.data.sites.filter((s) => s.categoryId === catId);
    const maxOrder = siblings.reduce((m, s) => Math.max(m, s.order), 0);

    const site = {
      id: U.uid('s'),
      name: String(input.name || '').trim().slice(0, 60) || U.getHost(n.url) || '未命名',
      url: n.url,
      categoryId: catId,
      description: String(input.description || '').slice(0, 120),
      icon: String(input.icon || ''),
      tags: parseTags(input.tags),
      pinned: !!input.pinned,
      openIn: ['default', 'new', 'self'].indexOf(input.openIn) >= 0 ? input.openIn : 'default',
      order: maxOrder + 100,
      source: opts.source || 'manual',
      createdAt: Date.now(),
      clickCount: 0,
    };

    commit((d) => d.sites.push(site), 'site:add');
    return { ok: true, site: site };
  }

  function updateSite(id, patch) {
    const site = getSite(id);
    if (!site) return { ok: false, message: '站点不存在' };

    if (patch.url !== undefined) {
      const n = U.normalizeUrl(patch.url);
      if (!n.ok) return { ok: false, message: n.reason };
      patch.url = n.url;
    }

    commit((d) => {
      const s = d.sites.find((x) => x.id === id);
      if (!s) return;
      if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 60) || s.name;
      if (patch.url !== undefined) s.url = patch.url;
      if (patch.description !== undefined) s.description = String(patch.description).slice(0, 120);
      if (patch.icon !== undefined) s.icon = String(patch.icon);
      if (patch.tags !== undefined) s.tags = parseTags(patch.tags);
      if (patch.pinned !== undefined) s.pinned = !!patch.pinned;
      if (patch.openIn !== undefined && ['default', 'new', 'self'].indexOf(patch.openIn) >= 0) {
        s.openIn = patch.openIn;
      }
      if (patch.categoryId !== undefined) {
        s.categoryId = patch.categoryId && d.categories.some((c) => c.id === patch.categoryId)
          ? patch.categoryId
          : '';
      }
      if (patch.order !== undefined) s.order = patch.order;
    }, 'site:update');
    return { ok: true };
  }

  function deleteSite(id) {
    const site = getSite(id);
    if (!site) return { ok: false, message: '站点不存在' };
    commit((d) => {
      d.sites = d.sites.filter((s) => s.id !== id);
      d.trash = (d.trash || []).filter((t) => t.site.id !== id);
      d.trash.unshift({ site: JSON.parse(JSON.stringify(site)), at: Date.now() });
      if (d.trash.length > global.Storage.TRASH_LIMIT) {
        d.trash = d.trash.slice(0, global.Storage.TRASH_LIMIT);
      }
    }, 'site:delete');
    return { ok: true, site: site };
  }

  function batchDelete(ids) {
    const set = new Set(ids || []);
    const removed = state.data.sites.filter((s) => set.has(s.id));
    if (!removed.length) return { ok: false, count: 0 };
    commit((d) => {
      d.sites = d.sites.filter((s) => !set.has(s.id));
      d.trash = (d.trash || []).filter((t) => !set.has(t.site.id));
      removed.forEach((s) => d.trash.unshift({ site: JSON.parse(JSON.stringify(s)), at: Date.now() }));
      if (d.trash.length > global.Storage.TRASH_LIMIT) {
        d.trash = d.trash.slice(0, global.Storage.TRASH_LIMIT);
      }
    }, 'site:batch-delete');
    return { ok: true, count: removed.length, sites: removed };
  }

  function batchMove(ids, categoryId) {
    const set = new Set(ids || []);
    const catId = categoryId && getCategory(categoryId) ? categoryId : '';
    let n = 0;
    commit((d) => {
      d.sites.forEach((s) => {
        if (set.has(s.id) && s.categoryId !== catId) {
          s.categoryId = catId;
          n++;
        }
      });
    }, 'site:batch-move');
    return { ok: true, count: n };
  }

  function batchPin(ids, pinned) {
    const set = new Set(ids || []);
    let n = 0;
    commit((d) => {
      d.sites.forEach((s) => {
        if (set.has(s.id) && s.pinned !== !!pinned) {
          s.pinned = !!pinned;
          n++;
        }
      });
    }, 'site:batch-pin');
    return { ok: true, count: n };
  }

  /** 撤销删除 */
  function restoreSite(site) {
    if (!site) return { ok: false };
    commit((d) => {
      if (!d.sites.some((s) => s.id === site.id)) d.sites.push(site);
      d.trash = (d.trash || []).filter((t) => t.site.id !== site.id);
    }, 'site:restore');
    return { ok: true };
  }

  function togglePin(id) {
    const site = getSite(id);
    if (!site) return { ok: false };
    commit((d) => {
      const s = d.sites.find((x) => x.id === id);
      if (s) s.pinned = !s.pinned;
    }, 'site:pin');
    return { ok: true, pinned: !site.pinned };
  }

  function recordClick(id) {
    const site = getSite(id);
    if (!site) return;
    site.clickCount = (site.clickCount || 0) + 1;
    site.lastClickAt = Date.now();
    persist();
  }

  /* ============================================================
     拖拽排序
     ============================================================ */

  /**
   * 把 dragId 插到 targetId 之前/之后，重排同组 order
   * @returns {{ok:boolean, message?:string}}
   */
  function reorderSite(dragId, targetId, before) {
    if (dragId === targetId) return { ok: false };
    const mode = (state.data.settings.layout && state.data.settings.layout.sortMode) || 'manual';
    if (mode !== 'manual') return { ok: false, message: '请先在「设置 → 布局」把排序模式切换为「手动排序」' };

    const drag = getSite(dragId);
    const target = getSite(targetId);
    if (!drag || !target) return { ok: false };
    if (drag.categoryId !== target.categoryId) {
      return { ok: false, message: '只能在同一分类内拖拽排序' };
    }

    commit((d) => {
      const group = d.sites
        .filter((s) => s.categoryId === drag.categoryId)
        .sort((a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.order - b.order));
      const from = group.findIndex((s) => s.id === dragId);
      if (from < 0) return;
      const removed = group.splice(from, 1)[0];
      let to = group.findIndex((s) => s.id === targetId);
      if (to < 0) to = group.length;
      if (!before) to += 1;
      group.splice(to, 0, removed);
      group.forEach((s, i) => {
        s.order = (i + 1) * 100;
      });
    }, 'site:reorder');
    return { ok: true };
  }

  function reorderCategory(dragId, targetId, before) {
    if (dragId === targetId) return { ok: false };
    const drag = getCategory(dragId);
    const target = getCategory(targetId);
    if (!drag || !target) return { ok: false };
    if ((drag.parentId || null) !== (target.parentId || null)) {
      return { ok: false, message: '只能在同一层级内拖拽排序' };
    }
    commit((d) => {
      const group = d.categories
        .filter((c) => (c.parentId || null) === (drag.parentId || null))
        .sort((a, b) => a.order - b.order);
      const from = group.findIndex((c) => c.id === dragId);
      if (from < 0) return;
      const removed = group.splice(from, 1)[0];
      let to = group.findIndex((c) => c.id === targetId);
      if (to < 0) to = group.length;
      if (!before) to += 1;
      group.splice(to, 0, removed);
      group.forEach((c, i) => {
        c.order = (i + 1) * 100;
      });
    }, 'category:reorder');
    return { ok: true };
  }

  /* ============================================================
     回收站
     ============================================================ */

  function getTrash() {
    return (state.data.trash || []).slice();
  }

  function restoreFromTrash(siteId) {
    const list = state.data.trash || [];
    const idx = list.findIndex((t) => t.site.id === siteId);
    if (idx < 0) return { ok: false, message: '回收站里没有这条记录' };
    const item = list[idx];
    commit((d) => {
      d.trash = d.trash.filter((t) => t.site.id !== siteId);
      if (!d.sites.some((s) => s.id === item.site.id)) {
        // 分类可能已被删除，落回未分类
        if (item.site.categoryId && !d.categories.some((c) => c.id === item.site.categoryId)) {
          item.site.categoryId = '';
        }
        d.sites.push(item.site);
      }
    }, 'trash:restore');
    return { ok: true, site: item.site };
  }

  function removeTrashItem(siteId) {
    commit((d) => {
      d.trash = (d.trash || []).filter((t) => t.site.id !== siteId);
    }, 'trash:remove');
    return { ok: true };
  }

  function emptyTrash() {
    commit((d) => {
      d.trash = [];
    }, 'trash:empty');
    return { ok: true };
  }

  function setSortMode(mode) {
    if (['manual', 'name', 'clicks', 'recent'].indexOf(mode) < 0) return { ok: false };
    updateSettings(
      { layout: Object.assign({}, state.data.settings.layout, { sortMode: mode }) },
      'settings:sort-mode'
    );
    return { ok: true };
  }

  function parseTags(v) {
    if (Array.isArray(v)) return v.map((t) => String(t).trim().slice(0, 20)).filter(Boolean).slice(0, 12);
    return String(v || '')
      .split(/[,，\s]+/)
      .map((t) => t.trim().slice(0, 20))
      .filter(Boolean)
      .slice(0, 12);
  }

  /* ============================================================
     批量导入
     ============================================================ */

  /**
   * 批量写入（导入收藏夹 / JSON 恢复共用）
   * @param {object} payload { categories: [{name, parentName, path}], sites: [{name,url,path,categoryName,parentName,...}] }
   * @param {object} opts { mode: 'merge'|'newonly'|'replace' }
   */
  function bulkImport(payload, opts) {
    opts = opts || {};
    const mode = opts.mode || 'merge';
    const result = {
      addedSites: 0,
      skippedSites: 0,
      addedCategories: 0,
      reusedCategories: 0,
      failedSites: 0,
      total: 0,
    };

    const MAX_DEPTH = (global.Storage && global.Storage.MAX_CATEGORY_DEPTH) || 6;

    /** 取出一条记录的分类路径名称数组（兼容 path / parentName+categoryName 两种写法） */
    function pathNamesOf(obj) {
      if (!obj) return [];
      if (Array.isArray(obj.path) && obj.path.length) {
        return obj.path
          .map((x) => String(x == null ? '' : x).trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, MAX_DEPTH);
      }
      const arr = [];
      if (obj.parentName) arr.push(String(obj.parentName).trim().slice(0, 40));
      if (obj.categoryName) arr.push(String(obj.categoryName).trim().slice(0, 40));
      return arr.filter(Boolean).slice(0, MAX_DEPTH);
    }

    commit((d) => {
      if (mode === 'replace') {
        d.categories = [];
        d.sites = [];
      }

      // 已有分类 (parentId|name) → id 映射（同名视为同一分类）
      const catByName = new Map();
      d.categories.forEach((c) => {
        const key = (c.parentId || '') + '|' + c.name;
        catByName.set(key, c.id);
      });

      // 已有 URL 集合
      const urlSet = new Set(d.sites.map((s) => U.urlKey(s.url)));

      let catOrder = d.categories.reduce((m, c) => Math.max(m, c.order), 0);

      /**
       * 逐层确保分类存在，返回最深一级的分类 id
       * @param {Array<string>} names 形如 ['开发', '前端', '框架']
       */
      function ensureCategory(names, icon) {
        let parentId = null;
        for (let i = 0; i < names.length; i++) {
          const name = names[i];
          const key = (parentId || '') + '|' + name;
          const hit = catByName.get(key);
          if (hit) {
            parentId = hit;
            if (i === names.length - 1) result.reusedCategories++;
            continue;
          }
          catOrder += 100;
          const cat = {
            id: U.uid('cat'),
            name: name,
            parentId: parentId,
            icon: i === names.length - 1 ? icon || '' : '',
            order: catOrder,
            collapsed: false,
            createdAt: Date.now(),
          };
          d.categories.push(cat);
          catByName.set(key, cat.id);
          parentId = cat.id;
          result.addedCategories++;
        }
        return parentId;
      }

      // 1. 先建分类（空文件夹也能建出来）
      (payload.categories || []).forEach((pc) => {
        const names = pathNamesOf(pc);
        if (!names.length) return;
        ensureCategory(names, pc.icon);
      });

      // 2. 再建站点
      let siteOrder = d.sites.reduce((m, s) => Math.max(m, s.order), 0);

      (payload.sites || []).forEach((ps) => {
        result.total++;
        const n = U.normalizeUrl(ps.url);
        if (!n.ok) {
          result.failedSites++;
          return;
        }
        const ukey = U.urlKey(n.url);
        if (urlSet.has(ukey)) {
          result.skippedSites++;
          return;
        }

        // 定位分类：按完整路径逐层创建 / 复用
        const names = pathNamesOf(ps);
        const catId = names.length ? ensureCategory(names, '') : '';

        siteOrder += 100;
        d.sites.push({
          id: U.uid('s'),
          name: String(ps.name || '').trim().slice(0, 60) || U.getHost(n.url),
          url: n.url,
          categoryId: catId || '',
          description: String(ps.description || '').slice(0, 120),
          icon: String(ps.icon || ''),
          tags: Array.isArray(ps.tags) ? ps.tags.slice(0, 12) : [],
          pinned: false,
          openIn: 'default',
          order: siteOrder,
          source: ps.source || 'bookmark',
          createdAt: Number(ps.createdAt) || Date.now(),
          clickCount: 0,
        });
        urlSet.add(ukey);
        result.addedSites++;
      });
    }, 'bulk:import', { noSnapshot: !!opts.noSnapshot });

    return result;
  }

  /* ============================================================
     JSON 增量合并（v1.6）
     ------------------------------------------------------------
     与「覆盖导入」相对：保留当前数据，把备份里多出来的内容补进来。
       · 分类按「完整路径」匹配，同名但不同层级的分类不会混在一起
       · 站点按 U.urlKey 匹配（与书签导入同一套判重规则）
       · 已有站点默认只补本地为空的字段；可选「以备份为准」覆盖展示信息
       · 访问次数取较大值、创建时间取较早值、置顶/排序保持本地不变
         → 同一份备份反复导入，结果不变（幂等），不会重复计数
       · 外观与偏好设置、回收站不参与合并
     ============================================================ */

  const MERGE_SEP = '\u0001';

  function normalizeIncomingData(incoming) {
    let raw = incoming;
    // 兼容直接传 Storage.normalize() 的返回值 / Storage.load() 的返回值
    if (
      raw &&
      raw.data &&
      typeof raw.data === 'object' &&
      !Array.isArray(raw.sites) &&
      !Array.isArray(raw.categories)
    ) {
      raw = raw.data;
    }
    return global.Storage.normalize(raw).data;
  }

  /**
   * 把 incoming（已规范化）合并进 work，直接修改 work.categories / work.sites
   * @param {object} work 被修改的数据对象
   * @param {object} incoming Storage.normalize().data 形态的备份数据
   * @param {object} opts { overwriteExisting: boolean }
   */
  function mergeInto(work, incoming, opts) {
    const overwrite = !!(opts && opts.overwriteExisting);
    const MAX_DEPTH = (global.Storage && global.Storage.MAX_CATEGORY_DEPTH) || 6;
    const now = Date.now();
    const catList = work.categories;
    const siteList = work.sites;

    const result = {
      incomingSites: incoming.sites.length,
      incomingCategories: incoming.categories.length,
      addedSites: 0,
      updatedSites: 0,
      unchangedSites: 0,
      duplicateSites: 0,
      failedSites: 0,
      addedCategories: 0,
      updatedCategories: 0,
      matchedCategories: 0,
      totalSitesAfter: 0,
      totalCategoriesAfter: 0,
    };

    /* ---------- 分类：路径 → 本地 id ---------- */
    const localById = new Map(catList.map((c) => [c.id, c]));

    /** 沿 parentId 向上取路径名数组（带环保护，最长 MAX_DEPTH 层） */
    function pathOf(cat, byId) {
      const names = [];
      const seen = new Set();
      let cur = cat;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        const n = String(cur.name || '').trim();
        if (n) names.unshift(n);
        cur = cur.parentId ? byId.get(cur.parentId) : null;
      }
      return names.slice(-MAX_DEPTH);
    }

    const localByPath = new Map();
    catList.forEach((c) => {
      const p = pathOf(c, localById);
      if (p.length) localByPath.set(p.join(MERGE_SEP), c.id);
    });

    let catOrder = catList.reduce((m, c) => Math.max(m, Number(c.order) || 0), 0);

    const incomingById = new Map(incoming.categories.map((c) => [c.id, c]));
    const incomingPathById = new Map();
    incoming.categories.forEach((c) => {
      const p = pathOf(c, incomingById);
      if (p.length) incomingPathById.set(c.id, p);
    });

    // 浅层优先：保证父分类先于子分类处理
    const incomingCats = incoming.categories
      .filter((c) => incomingPathById.has(c.id))
      .sort((a, b) => incomingPathById.get(a.id).length - incomingPathById.get(b.id).length);

    const incomingCatLocalId = new Map(); // 备份里的分类 id → 本地分类 id

    incomingCats.forEach((ic) => {
      const names = incomingPathById.get(ic.id);
      const key = names.join(MERGE_SEP);
      const hitId = localByPath.get(key);

      if (hitId) {
        result.matchedCategories++;
        incomingCatLocalId.set(ic.id, hitId);
        // 本地分类没有图标时用备份补上；开启覆盖时以备份为准
        const local = localById.get(hitId);
        if (local && ic.icon && local.icon !== ic.icon && (!local.icon || overwrite)) {
          local.icon = ic.icon;
          result.updatedCategories++;
        }
        return;
      }

      const parentId =
        names.length > 1 ? localByPath.get(names.slice(0, -1).join(MERGE_SEP)) || null : null;
      catOrder += 100;
      const cat = {
        id: U.uid('cat'),
        name: names[names.length - 1].slice(0, 40),
        parentId: parentId,
        icon: String(ic.icon || ''),
        order: catOrder,
        collapsed: false,
        createdAt: Number(ic.createdAt) || now,
      };
      catList.push(cat);
      localById.set(cat.id, cat);
      localByPath.set(key, cat.id);
      incomingCatLocalId.set(ic.id, cat.id);
      result.addedCategories++;
    });

    /* ---------- 站点：urlKey → 本地记录 ---------- */
    const siteByKey = new Map();
    siteList.forEach((s) => {
      const k = U.urlKey(s.url);
      if (k && !siteByKey.has(k)) siteByKey.set(k, s);
    });
    let siteOrder = siteList.reduce((m, s) => Math.max(m, Number(s.order) || 0), 0);

    /** 已有站点合并字段；返回是否有改动 */
    function mergeExistingSite(existing, inc, targetCatId) {
      let changed = false;
      // 数组按内容比较：否则 tags 换了引用但内容相同也会被算作「有更新」
      const same = (a, b) => {
        if (a === b) return true;
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
        return true;
      };
      const set = (k, v) => {
        if (same(existing[k], v)) return;
        existing[k] = v;
        changed = true;
      };

      // 1. 本地缺失的字段用备份补上
      if (!existing.description && inc.description) set('description', inc.description);
      if (!existing.icon && inc.icon) set('icon', inc.icon);
      if ((!existing.tags || !existing.tags.length) && inc.tags && inc.tags.length) {
        set('tags', inc.tags.slice(0, 12));
      }
      const catValid = existing.categoryId && localById.has(existing.categoryId);
      if (!catValid && targetCatId) set('categoryId', targetCatId);

      // 2. 可选：以备份内容覆盖展示信息（备份为空时不擦掉本地内容）
      if (overwrite) {
        if (inc.name) set('name', inc.name);
        if (inc.description) set('description', inc.description);
        if (inc.icon) set('icon', inc.icon);
        if (inc.tags && inc.tags.length) set('tags', inc.tags.slice(0, 12));
        if (targetCatId) set('categoryId', targetCatId);
      }

      // 3. 统计字段幂等合成：取较大值 / 较早时间，重复导入不会翻倍
      const incClicks = Number(inc.clickCount) || 0;
      if (incClicks > (Number(existing.clickCount) || 0)) set('clickCount', incClicks);
      const incLast = Number(inc.lastClickAt) || 0;
      if (incLast > (Number(existing.lastClickAt) || 0)) set('lastClickAt', incLast);
      const incCreated = Number(inc.createdAt) || 0;
      if (incCreated && (!existing.createdAt || incCreated < existing.createdAt)) {
        set('createdAt', incCreated);
      }
      return changed;
    }

    const seenIncoming = new Set();

    incoming.sites.forEach((inc) => {
      const key = U.urlKey(inc.url);
      if (!key) {
        result.failedSites++;
        return;
      }
      // 备份内部重复（同一地址出现多次）只取第一条
      if (seenIncoming.has(key)) {
        result.duplicateSites++;
        return;
      }
      seenIncoming.add(key);

      const targetCatId = (inc.categoryId && incomingCatLocalId.get(inc.categoryId)) || '';

      const existing = siteByKey.get(key);
      if (existing) {
        if (mergeExistingSite(existing, inc, targetCatId)) result.updatedSites++;
        else result.unchangedSites++;
        return;
      }

      siteOrder += 100;
      const site = {
        id: U.uid('s'),
        name: String(inc.name || '').trim().slice(0, 60) || U.getHost(inc.url) || '未命名',
        url: inc.url,
        categoryId: targetCatId,
        description: String(inc.description || '').slice(0, 120),
        icon: String(inc.icon || ''),
        tags: Array.isArray(inc.tags) ? inc.tags.slice(0, 12) : [],
        // 新站点保留备份里的置顶 / 访问次数 / 打开方式等状态
        pinned: !!inc.pinned,
        openIn: ['default', 'new', 'self'].indexOf(inc.openIn) >= 0 ? inc.openIn : 'default',
        order: siteOrder,
        source: ['manual', 'bookmark', 'json'].indexOf(inc.source) >= 0 ? inc.source : 'json',
        createdAt: Number(inc.createdAt) || now,
        lastClickAt: Number(inc.lastClickAt) || 0,
        clickCount: Number(inc.clickCount) || 0,
      };
      siteList.push(site);
      siteByKey.set(key, site);
      result.addedSites++;
    });

    result.totalSitesAfter = siteList.length;
    result.totalCategoriesAfter = catList.length;
    return result;
  }

  /**
   * 预览增量合并结果（不改动真实数据，供导入弹窗展示）
   */
  function previewMerge(incoming, opts) {
    const inc = normalizeIncomingData(incoming);
    const work = JSON.parse(JSON.stringify(state.data));
    return mergeInto(work, inc, opts || {});
  }

  /**
   * 增量合并导入：保留当前数据，把备份里多出来的分类和站点补进来
   * @returns {{ok:boolean, message?:string} & ReturnType<typeof mergeInto>}
   */
  function mergeImport(incoming, opts) {
    opts = opts || {};
    if (isReadOnly()) return { ok: false, message: '当前页面是只读快照，不能导入数据' };
    const inc = normalizeIncomingData(incoming);
    const res = commit((d) => mergeInto(d, inc, opts), 'data:merge', { noSnapshot: !!opts.noSnapshot });
    return Object.assign({ ok: true }, res);
  }

  /* ============================================================
     设置
     ============================================================ */

  function updateSettings(patch, reason) {
    commit((d) => {
      d.settings = global.Storage.mergeSettings(Object.assign({}, d.settings, patch));
    }, reason || 'settings:update');
    return { ok: true };
  }

  /**
   * 「未分类」是虚拟分组，不在 categories 里，
   * 因此它的显示名存进 settings.layout.uncategorizedName
   */
  function uncategorizedName() {
    const layout = (state.data.settings && state.data.settings.layout) || {};
    const name = typeof layout.uncategorizedName === 'string' ? layout.uncategorizedName.trim() : '';
    return name || '未分类';
  }

  function setUncategorizedName(name) {
    const v = String(name == null ? '' : name).trim().slice(0, 20);
    if (!v) return { ok: false, message: '名称不能为空' };
    updateSettings(
      { layout: Object.assign({}, state.data.settings.layout, { uncategorizedName: v }) },
      'settings:uncategorized-name'
    );
    return { ok: true, name: v };
  }

  /**
   * 桌面端折叠侧边栏（窄屏走抽屉，不受此设置影响）
   * 注意：updateSettings 对 layout 是整体替换后再补默认值，
   * 所以 layout 必须传完整对象，否则 columns / cardSize 等会被重置
   */
  function sidebarCollapsed() {
    const layout = (state.data.settings && state.data.settings.layout) || {};
    return !!layout.sidebarCollapsed;
  }

  function setSidebarCollapsed(v) {
    const layout = Object.assign({}, state.data.settings.layout, { sidebarCollapsed: !!v });
    updateSettings({ layout: layout }, 'settings:sidebar');
    return { ok: true, collapsed: !!v };
  }

  function updateBackground(patch) {
    commit((d) => {
      d.settings.background = Object.assign({}, d.settings.background, patch);
    }, 'settings:background');
    return { ok: true };
  }

  function replaceAll(newData, reason) {
    commit((d) => {
      const normalized = global.Storage.normalize(newData).data;
      d.categories = normalized.categories;
      d.sites = normalized.sites;
      d.settings = normalized.settings;
      d.version = normalized.version;
    }, reason || 'data:replace');
    return { ok: true };
  }

  function clearAllData() {
    commit((d) => {
      d.categories = [];
      d.sites = [];
    }, 'data:clear');
    return { ok: true };
  }

  /* ============================================================
     UI 状态
     ============================================================ */

  function setUi(patch, reason) {
    Object.assign(state.ui, patch);
    emitUi(reason || 'ui');
  }

  function setKeyword(kw) {
    setUi({ rawKeyword: kw, keyword: String(kw || '').trim() }, 'ui:keyword');
  }

  function setActiveCategory(id) {
    setUi({ activeCategory: id || 'all', sidebarOpen: false }, 'ui:category');
  }

  function toggleSidebar(force) {
    const next = force === undefined ? !state.ui.sidebarOpen : !!force;
    setUi({ sidebarOpen: next }, 'ui:sidebar');
  }

  /* ---------- 统计 ---------- */
  function stats() {
    const sites = state.data.sites;
    const cats = state.data.categories;
    const clicks = sites.reduce((m, s) => m + (s.clickCount || 0), 0);
    return {
      sites: sites.length,
      categories: cats.length,
      pinned: sites.filter((s) => s.pinned).length,
      uncategorized: uncategorizedSites().length,
      clicks: clicks,
      trash: (state.data.trash || []).length,
      tags: countTags(),
      bytes: global.Storage.usedBytes(),
      bySource: sites.reduce((acc, s) => {
        acc[s.source] = (acc[s.source] || 0) + 1;
        return acc;
      }, {}),
    };
  }

  function countTags() {
    const map = Object.create(null);
    state.data.sites.forEach((s) => {
      (s.tags || []).forEach((t) => {
        map[t] = (map[t] || 0) + 1;
      });
    });
    return Object.keys(map)
      .map((name) => ({ name: name, count: map[name] }))
      .sort((a, b) => b.count - a.count);
  }

  function topSites(n) {
    return state.data.sites
      .filter((s) => (s.clickCount || 0) > 0)
      .sort((a, b) => (b.clickCount || 0) - (a.clickCount || 0))
      .slice(0, n || 10);
  }

  /* ---------- 导出 ---------- */
  function exportData() {
    const d = state.data;
    return {
      version: global.Storage.SCHEMA_VERSION,
      exportedAt: U.nowIso(),
      generator: 'work-nav',
      settings: d.settings,
      categories: d.categories,
      sites: d.sites,
    };
  }

  global.Store = {
    state,
    init,
    isReadOnly,
    onChange,
    onUi,
    persist,
    persistNow,
    getLastPersistError,
    commit,
    // 查询
    getData,
    getSettings,
    getCategories,
    getSites,
    getCategory,
    getSite,
    topCategories,
    childCategories,
    descendantIds,
    categoryPath,
    categoryDepth,
    flatCategoryTree,
    sitesOfCategory,
    uncategorizedSites,
    uncategorizedName,
    setUncategorizedName,
    sidebarCollapsed,
    setSidebarCollapsed,
    pinnedSites,
    siteSorter,
    categoryTree,
    // 分类
    addCategory,
    updateCategory,
    deleteCategory,
    reorderCategory,
    // 站点
    addSite,
    updateSite,
    deleteSite,
    restoreSite,
    togglePin,
    recordClick,
    parseTags,
    // 排序 / 批量
    reorderSite,
    reorderCategory,
    batchDelete,
    batchMove,
    batchPin,
    setSortMode,
    // 回收站
    getTrash,
    restoreFromTrash,
    removeTrashItem,
    emptyTrash,
    // 批量
    bulkImport,
    mergeImport,
    previewMerge,
    // 设置
    updateSettings,
    updateBackground,
    replaceAll,
    clearAllData,
    // UI
    setUi,
    setKeyword,
    setActiveCategory,
    toggleSidebar,
    // 其他
    stats,
    topSites,
    countTags,
    exportData,
  };
})(window);
