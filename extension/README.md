# 工作导航 · 书签助手（浏览器扩展）

配合「工作导航」主页面使用的 Chrome / Edge 扩展（Manifest V3）：**直读当前浏览器收藏夹**，按原目录层级发送到工作导航页面，直接进入导入预览，省去「导出书签 HTML → 选择文件」两步。

> 不装扩展也能用：主页面支持导入/导出标准书签 HTML 文件。扩展只是把这一步变短。

## 安装（加载已解压的扩展）

1. 打开 `chrome://extensions`（Edge 为 `edge://extensions`），打开右上角「开发者模式」；
2. 点「加载已解压的扩展程序」，选择本目录（仓库里的 `extension/`）；
3. 把「书签助手」固定到工具栏，方便随时点开。

升级/改动文件后，在扩展管理页点该扩展卡片上的刷新按钮即可重新加载。

## 使用

1. 打开工作导航页面：默认是 GitHub Pages 在线版 `https://chongyangli.github.io/work-nav/`，也可以是自己部署的地址或本地服务（如 `http://127.0.0.1:8899/`）；
2. 点扩展图标：弹窗会读取当前浏览器收藏夹，显示「可导入站点 / 文件夹 / 已跳过」以及一级文件夹概览；
3. 点「在工作导航中预览并导入」：
   - 如果已经打开了工作导航页面，直接切过去并弹出导入预览；
   - 如果还没打开，会自动新开标签页再送入预览；
4. 在页面的导入向导里逐站勾选、选择「智能合并 / 仅新增 / 全量覆盖」，确认导入。

弹窗里也能改目标地址：「目标地址」→ 填 `http(s)://` 地址 → 保存地址。填其它域名时浏览器会弹窗申请该站点的访问权限，允许后即可使用。

## 权限说明

| 权限 | 用途 |
| --- | --- |
| `bookmarks` | 读取本机收藏夹（`chrome.bookmarks.getTree()`），用于生成导入数据；只读，不会修改或删除收藏夹 |
| `scripting` | 在用户已打开 / 自动打开的工作导航页面里调用 `window.WorkNav.receiveBookmarkImport()`，把数据送入导入预览 |
| `storage` | 在扩展本地保存你填写的「目标地址」，不保存书签数据 |
| `host_permissions`（默认站点） | 仅覆盖 `https://chongyangli.github.io/*`、`http://localhost/*`、`http://127.0.0.1/*`，用于访问工作导航页面 |
| `optional_host_permissions` | 只有你在「目标地址」里保存其它域名并点击「允许」后才会生效，对应你填写的地址 |

- 扩展没有后台 Service Worker、没有定时任务、不发起任何网络请求，也没有统计埋点；书签内容只在扩展弹窗 → 当前浏览器里的工作导航页面之间传递，不离开本机。
- 工作导航页面本身仍然把数据存在该站点的 `localStorage` / `IndexedDB`，扩展不落库、不保存书签数据。

## 转换规则（与页面端书签 HTML 解析一致）

| 项 | 规则 |
| --- | --- |
| 根容器 | 「收藏夹栏 / 其他书签 / 移动书签」等浏览器根容器不生成分类，其子文件夹为一级分类 |
| 目录层级 | 完整保留文件夹层级，最多 6 层；更深的站点挂到第 6 层 |
| 链接 | 只保留 `http(s)`；`javascript:` / `chrome:` / `file:` 等跳过 |
| 判重 | 与页面一致的 `urlKey`：去 `www`、去尾斜杠、剥离 `utm_*` / `spm` / `from` 追踪参数，**保留其余查询串**（`?app=hr`、`?viewPanel=2` 不会被误判重复） |
| 空文件夹 | 保留在预览树中（0 个站点），导入时不会为空文件夹单独建分类 |
| 标签 | 浏览器收藏夹没有标签，导入后 `tags` 为空 |

## 常见问题

**点发送提示「没有找到工作导航的导入入口」？**
页面版本需为 v1.5 及以上（`window.WorkNav.receiveBookmarkImport` 才存在），或当前标签打开的其实不是工作导航。刷新页面 / 确认目标地址后重试。

**能用 `file://` 本地文件页吗？**
不能。Chrome 扩展无法向 `file://` 页面注入脚本（除非手动打开「允许访问文件网址」，且不同浏览器行为不一致）。请把工作导航放到 `http://` / `https://` 上：在线版，或在本目录上一级执行 `python -m http.server 8899` 后把目标地址设为 `http://127.0.0.1:8899/`。
便携版单文件（`portable/工作导航-便携版.html`）同样是 `file://`，无法作为扩展目标；便携版继续用「导出书签 HTML」导入即可。

**支持 Firefox / Safari 吗？**
当前按 Chromium MV3 实现并验证于 Chrome / Edge；Firefox 与 Safari 未适配（Firefox 的 `scripting` 在主世界注入与 MV3 细节存在差异）。

**会不会把我的收藏夹传到网上？**
不会。扩展代码里没有任何 `fetch` / `XMLHttpRequest` / 远程脚本；`host_permissions` 只用于访问你指定的工作导航页面。

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | MV3 清单：权限、图标、弹窗入口 |
| `bookmark-tree.js` | 纯函数模块：`chrome.bookmarks.getTree()` → `{ categories, sites, stats }`（Node 可直接 require 做单测） |
| `popup.html / popup.css / popup.js` | 弹窗界面、发送流程、目标地址设置 |
| `icons/` | `icon.svg` 源文件与 16 / 48 / 128 PNG（由无头 Chrome 渲染） |
| `../assets/js/bookmark.js` | 页面端书签 HTML 解析 / 导出；两边规则需保持同步（`MAX_DEPTH`、根容器名称、`urlKey`） |

## 开发自测提示

- 无头 Chrome 已移除官方版的 `--load-extension` 支持；自动化测试可用 `--enable-unsafe-extension-debugging` 启动后通过 CDP `Extensions.loadUnpacked` 加载本目录（注意：被加载目录里不能含有以下划线开头的测试文件名）。
- 手工验证：加载扩展 → 在浏览器里新建几个多层文件夹和书签（放一条重复 / 一条 `javascript:` 书签）→ 点扩展图标核对「已跳过」→ 发送 → 页面预览的目录层级与勾选状态。
