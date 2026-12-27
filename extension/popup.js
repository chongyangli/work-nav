/* ============================================================
   popup.js — 书签助手弹窗
   ------------------------------------------------------------
   流程：
     1. chrome.bookmarks.getTree() 读取当前浏览器收藏夹
     2. bookmark-tree.js 转成与页面端 Bookmark.parse() 相同的导入结构
     3. 弹窗展示统计与一级文件夹概览
     4. 点击发送 → 找到 / 打开工作导航页面 → chrome.scripting.executeScript
        在页面主世界（MAIN world）调用 window.WorkNav.receiveBookmarkImport()
        → 页面直接进入「导入预览」步骤（复用现有勾选 / 合并 / 覆盖流程）
   ============================================================ */
(function () {
  'use strict';

  const WT = window.WorkNavBookmarkTree;

  const DEFAULT_APP_URL = 'https://chongyangli.github.io/work-nav/';
  const STORAGE_KEY = 'appUrl';
  const MAX_FOLDER_ROWS = 8;

  const $ = (sel) => document.querySelector(sel);

  let appUrl = DEFAULT_APP_URL;
  let payload = null;
  let busy = false;

  /* ---------- 小工具 ---------- */

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }

  function normalizeAppUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) return '';
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      // 目录型地址补尾斜杠，避免页面相对路径解析到上一级
      if (!/\/$/.test(u.pathname) && !/\.[a-z0-9]+$/i.test(u.pathname)) u.pathname += '/';
      return u.href;
    } catch (e) {
      return '';
    }
  }

  /**
   * 目标地址对应的 host 权限匹配模式。
   * 注意：Chrome 的 match pattern 不支持端口号（http://127.0.0.1/* 本身就能匹配任意端口），
   * 直接把 origin（含 :port）拼进去会得到非法模式，tabs.query / permissions.request 都会失败。
   */
  function originPattern(url) {
    try {
      const u = new URL(url);
      return u.protocol + '//' + u.hostname + '/*';
    } catch (e) {
      return '';
    }
  }

  function isBuiltinOrigin(url) {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && u.hostname === 'chongyangli.github.io') return true;
      if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return true;
      return false;
    } catch (e) {
      return false;
    }
  }

  /** 页面所在目录前缀，用于在同一域名下区分不同项目页 */
  function appDirPrefix(url) {
    try {
      const u = new URL(url);
      if (/\/$/.test(u.pathname)) return u.origin + u.pathname;
      if (/\.html?$/i.test(u.pathname)) return u.origin + u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1);
      return u.origin + u.pathname + '/';
    } catch (e) {
      return url;
    }
  }

  async function loadStoredUrl() {
    try {
      const res = await chrome.storage.local.get({ [STORAGE_KEY]: DEFAULT_APP_URL });
      return normalizeAppUrl(res && res[STORAGE_KEY]) || DEFAULT_APP_URL;
    } catch (e) {
      return DEFAULT_APP_URL;
    }
  }

  async function saveStoredUrl(url) {
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: url });
    } catch (e) {
      /* 存不上也不影响当前会话使用 */
    }
  }

  function setMsg(text, kind) {
    const box = $('#msgBox');
    if (!box) return;
    if (!text) {
      box.hidden = true;
      box.textContent = '';
      box.className = 'msg';
      return;
    }
    box.hidden = false;
    box.textContent = text;
    box.className = 'msg' + (kind === 'ok' ? ' is-ok' : kind === 'err' ? ' is-err' : ' is-info');
  }

  function setBusy(on) {
    busy = !!on;
    const btn = $('#btnSend');
    btn.disabled = on || !(payload && payload.ok);
    btn.textContent = on ? '正在发送…' : '在工作导航中预览并导入';
    $('#btnRefresh').disabled = on;
    $('#btnOpen').disabled = on;
  }

  /* ---------- 渲染 ---------- */

  function renderTarget() {
    let label = appUrl;
    try {
      const u = new URL(appUrl);
      label = u.host + u.pathname;
    } catch (e) {
      /* 保底显示原串 */
    }
    setText('targetLabel', label);
    const input = $('#appUrlInput');
    if (input && document.activeElement !== input) input.value = appUrl;
  }

  function makeEl(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function render() {
    const stats = (payload && payload.stats) || null;
    setText('statSites', stats ? String(stats.sites) : '–');
    setText('statCats', stats ? String(stats.categories) : '–');
    setText('statSkipped', stats ? String(stats.skipped) : '–');

    const errBox = $('#errBox');
    const foldersWrap = $('#foldersWrap');
    const list = $('#folderList');
    list.textContent = '';

    if (!payload || !payload.ok) {
      errBox.hidden = false;
      errBox.textContent = (payload && payload.message) || '读取收藏夹失败';
      foldersWrap.hidden = true;
      setBusy(false);
      return;
    }

    errBox.hidden = true;
    foldersWrap.hidden = false;

    const cats = payload.categories.filter((c) => c.depth === 1);
    const uncat = payload.sites.filter((s) => !s.path || !s.path.length).length;

    // 每个一级文件夹下有多少个子目录（含更深层级）
    const subCount = new Map();
    payload.categories.forEach((c) => {
      if (c.depth > 1 && c.path && c.path.length) {
        const top = c.path[0];
        subCount.set(top, (subCount.get(top) || 0) + 1);
      }
    });

    const rows = cats.map((c) => ({
      name: c.name,
      icon: '📁',
      count: c.count,
      sub: subCount.get(c.name) || 0,
    }));
    if (uncat) rows.push({ name: '未分类', icon: '📥', count: uncat, sub: 0 });

    rows.slice(0, MAX_FOLDER_ROWS).forEach((r) => {
      const li = makeEl('li');
      li.appendChild(makeEl('span', 'fico', r.icon));
      const nm = makeEl('span', 'fname', r.name);
      nm.title = r.name;
      li.appendChild(nm);
      li.appendChild(makeEl('span', 'fcount', r.count + ' 个站点' + (r.sub ? ' · ' + r.sub + ' 子目录' : '')));
      list.appendChild(li);
    });
    if (rows.length > MAX_FOLDER_ROWS) {
      const li = makeEl('li', 'more', '还有 ' + (rows.length - MAX_FOLDER_ROWS) + ' 个文件夹未列出');
      list.appendChild(li);
    }

    setText('foldersMeta', '共 ' + stats.categories + ' 个文件夹 · 最深 ' + stats.maxDepth + ' 层');

    const skipNote = $('#skipNote');
    if (stats.skipped > 0) {
      skipNote.hidden = false;
      skipNote.textContent =
        '已跳过 ' + stats.skipped + ' 条：重复链接、非 http(s) 链接或格式异常，与页面端导入判重规则一致。';
    } else {
      skipNote.hidden = true;
    }

    setBusy(busy);
  }

  /* ---------- 读取收藏夹 ---------- */

  async function readBookmarks() {
    setMsg('');
    try {
      const tree = await chrome.bookmarks.getTree();
      payload = WT.fromChromeTree(tree);
    } catch (e) {
      payload = {
        ok: false,
        message: '读取收藏夹失败：' + ((e && e.message) || '未知错误'),
        stats: { sites: 0, categories: 0, maxDepth: 0, skipped: 0 },
      };
    }
    render();
  }

  /* ---------- 发送到工作导航页面 ---------- */

  async function findOrOpenAppTab(url, pattern) {
    let existing = [];
    try {
      existing = await chrome.tabs.query({ url: pattern });
    } catch (e) {
      existing = [];
    }
    const dir = appDirPrefix(url);
    existing = existing.filter((t) => typeof t.url === 'string' && t.url.indexOf(dir) === 0);
    if (existing.length) {
      existing.sort((a, b) => Number(!!b.active) - Number(!!a.active) || (b.lastAccessed || 0) - (a.lastAccessed || 0));
      return existing[0];
    }
    const created = await chrome.tabs.create({ url: url, active: true });
    await waitTabComplete(created.id, 12000);
    return { id: created.id, windowId: created.windowId };
  }

  async function waitTabComplete(tabId, timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const t = await chrome.tabs.get(tabId);
        if (t && t.status === 'complete') return t;
      } catch (e) {
        /* 标签页可能还在创建 */
      }
      await sleep(200);
    }
    return null;
  }

  async function focusTab(tab) {
    try {
      await chrome.tabs.update(tab.id, { active: true });
    } catch (e) {
      /* ignore */
    }
    try {
      if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 在页面主世界运行的函数（会被序列化后注入，不能引用外部作用域）
   * 等待页面初始化完成（appReady），再调用页面暴露的导入入口。
   */
  async function pageReceive(payload, meta) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 50; i++) {
      const w = window.WorkNav;
      if (w && typeof w.receiveBookmarkImport === 'function') {
        const r = w.receiveBookmarkImport(payload, meta);
        if (r && r.pending) {
          await sleep(250);
          continue;
        }
        return r || { ok: false, message: '页面没有返回结果' };
      }
      await sleep(250);
    }
    return {
      ok: false,
      message:
        '页面里没有找到工作导航的导入入口。请确认地址指向工作导航页面（v1.5 及以上），刷新页面后重试。',
    };
  }

  async function injectPayload(tabId, data, meta) {
    let lastErr = null;
    for (let i = 0; i < 6; i++) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tabId },
          world: 'MAIN',
          func: pageReceive,
          args: [data, meta],
        });
        const r = results && results[0] && results[0].result;
        if (r && r.pending) {
          await sleep(300);
          continue;
        }
        return r || { ok: false, message: '页面没有返回结果' };
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || e || '');
        // 页面可能还在导航 / 加载，稍等重试；权限类错误直接抛出
        if (/Frame|No tab|navigate|document|Cannot access/i.test(msg) && i < 5) {
          await sleep(350);
          continue;
        }
        break;
      }
    }
    throw lastErr || new Error('无法连接目标页面');
  }

  function friendlyError(e) {
    const msg = String((e && e.message) || e || '未知错误');
    if (/Cannot access|permission|extensions gallery|chrome:\/\//i.test(msg)) {
      return '没有权限访问目标页面：请在「目标地址」重新保存并允许访问。file:// 本地文件页无法接收，请改用本地服务（如 http://127.0.0.1:8899/）或在线版。';
    }
    return msg;
  }

  async function sendToApp() {
    if (busy || !payload || !payload.ok) return;

    const url = appUrl;
    const pattern = originPattern(url);
    if (!pattern) {
      setMsg('目标地址无效，请点击「目标地址」重新设置。', 'err');
      return;
    }

    setBusy(true);
    setMsg('正在连接工作导航…', 'info');

    try {
      if (!isBuiltinOrigin(url)) {
        const granted = await chrome.permissions.request({ origins: [pattern] });
        if (!granted) {
          throw new Error('未授权访问 ' + pattern + '。请在「目标地址」里保存地址并点击「允许」，否则扩展无法把数据写进页面。');
        }
      }

      const tab = await findOrOpenAppTab(url, pattern);
      await focusTab(tab);
      const res = await injectPayload(tab.id, payload, { label: '浏览器收藏夹（扩展）' });
      if (!res || !res.ok) throw new Error((res && res.message) || '页面没有响应');

      setMsg(
        '已发送 ' + res.sites + ' 个站点，工作导航已打开导入预览，请切到该页面确认并导入。',
        'ok'
      );
      setTimeout(() => window.close(), 1400);
    } catch (e) {
      setMsg(friendlyError(e), 'err');
    } finally {
      setBusy(false);
    }
  }

  /* ---------- 设置：目标地址 ---------- */

  function settingsHint(text) {
    const el = $('#settingsHint');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
  }

  async function saveUrlFromInput() {
    const raw = $('#appUrlInput').value.trim();
    if (/^file:/i.test(raw)) {
      settingsHint('file:// 本地文件页无法被扩展写入。请把工作导航放到 http(s) 上（本地服务或 GitHub Pages）。');
      return;
    }
    const url = normalizeAppUrl(raw);
    if (!url) {
      settingsHint('请填写以 http:// 或 https:// 开头的完整地址。');
      return;
    }
    const pattern = originPattern(url);
    if (!isBuiltinOrigin(url)) {
      try {
        const granted = await chrome.permissions.request({ origins: [pattern] });
        if (!granted) {
          settingsHint('没有获得访问 ' + pattern + ' 的授权，扩展无法向该地址发送数据。');
          return;
        }
      } catch (e) {
        settingsHint('申请访问权限失败：' + ((e && e.message) || '未知错误'));
        return;
      }
    }
    appUrl = url;
    await saveStoredUrl(url);
    renderTarget();
    settingsHint('');
    $('#settingsBox').hidden = true;
    setMsg('目标地址已保存：' + url, 'ok');
  }

  async function resetUrl() {
    appUrl = DEFAULT_APP_URL;
    await saveStoredUrl(appUrl);
    renderTarget();
    settingsHint('');
    setMsg('已恢复默认目标地址', 'ok');
  }

  /* ---------- 事件绑定 ---------- */

  function bindEvents() {
    $('#btnRefresh').addEventListener('click', () => {
      if (busy) return;
      readBookmarks();
    });

    $('#btnSend').addEventListener('click', sendToApp);

    $('#btnOpen').addEventListener('click', () => {
      chrome.tabs.create({ url: appUrl, active: true });
      window.close();
    });

    $('#btnSettings').addEventListener('click', () => {
      const box = $('#settingsBox');
      const willShow = box.hidden;
      box.hidden = !willShow;
      settingsHint('');
      if (willShow) {
        const input = $('#appUrlInput');
        input.value = appUrl;
        input.focus();
        input.select();
      }
    });

    $('#btnSaveUrl').addEventListener('click', saveUrlFromInput);
    $('#btnResetUrl').addEventListener('click', resetUrl);

    $('#appUrlInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveUrlFromInput();
      }
    });
  }

  async function init() {
    setText('verLine', 'v' + chrome.runtime.getManifest().version + ' · 直读浏览器收藏夹');
    appUrl = await loadStoredUrl();
    renderTarget();
    bindEvents();
    setBusy(false);
    await readBookmarks();

    // 弹窗打开期间收藏夹发生变化时自动刷新（防抖）
    let timer = null;
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!busy) readBookmarks();
      }, 400);
    };
    ['onCreated', 'onRemoved', 'onChanged', 'onMoved', 'onChildrenReordered', 'onImportEnded'].forEach((name) => {
      try {
        if (chrome.bookmarks[name] && chrome.bookmarks[name].addListener) {
          chrome.bookmarks[name].addListener(onChange);
        }
      } catch (e) {
        /* ignore */
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
