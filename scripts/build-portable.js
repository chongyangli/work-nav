#!/usr/bin/env node
/* ============================================================
   把多文件版本打包成单文件便携版（零依赖，Node 16+）
     node scripts/build-portable.js
   产物：
     <repo>/portable/工作导航-便携版.html
   若仓库根目录的上一级已存在 portable/（nav-src 本地工作区布局），
   会顺手覆盖那一份，保证两处产物一致。
   ============================================================ */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'portable');
const OUT = path.join(OUT_DIR, '工作导航-便携版.html');
const LEGACY_OUT = path.resolve(ROOT, '..', 'portable', '工作导航-便携版.html');

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

/* 1) 样式：按 index.html 中的顺序合并为单个 <style> */
const cssNames = [];
html = html.replace(/<link href="assets\/css\/([\w-]+)\.css" rel="stylesheet">\n?/g, (m, name) => {
  cssNames.push(name);
  return '';
});
const css = cssNames
  .map((name) => `/* ===== ${name}.css ===== */\n` + fs.readFileSync(path.join(ROOT, 'assets', 'css', name + '.css'), 'utf8').trim())
  .join('\n\n');
html = html.replace(/<\/head>/, () => `<style>\n${css}\n</style>\n</head>`);

/* 2) 脚本：按 index.html 中的顺序合并为单个 <script>（转义内部的 </script>） */
const jsNames = [];
html = html.replace(/<script defer src="assets\/js\/([\w-]+)\.js"><\/script>\n?/g, (m, name) => {
  jsNames.push(name);
  return '';
});
const js = jsNames
  .map((name) => `/* ===== ${name}.js ===== */\n` + fs.readFileSync(path.join(ROOT, 'assets', 'js', name + '.js'), 'utf8').trim())
  .join('\n\n')
  .replace(/<\/script>/gi, '<\\/script>');
html = html.replace(/<\/body>/, () => `<script>\n${js}\n</script>\n</body>`);

/* 3) 单文件里不再引用外部图标与 manifest（同时避免注册 Service Worker） */
html = html.replace(/\s*<link[^>]*href="assets\/favicon\.svg"[^>]*>/g, '');
html = html.replace(/\s*<link[^>]*href="manifest\.webmanifest"[^>]*>/g, '');
html = html.replace(/<title[^>]*>[\s\S]*?<\/title>/, '<title>工作导航 · 便携版</title>');

/* 4) 校验：不应残留任何 assets/ 引用 */
const left = html.match(/(?:src|href)="assets\//g) || [];

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT, html, 'utf8');

const legacyDir = path.dirname(LEGACY_OUT);
let legacyWritten = false;
if (legacyDir !== OUT_DIR && fs.existsSync(OUT_DIR) && fs.existsSync(legacyDir) && fs.existsSync(LEGACY_OUT)) {
  fs.writeFileSync(LEGACY_OUT, html, 'utf8');
  legacyWritten = true;
}

console.log('输出:', OUT);
console.log('字节:', Buffer.byteLength(html, 'utf8'));
console.log('样式数:', cssNames.length, '脚本数:', jsNames.length);
console.log('残留外链:', left.length);
console.log('标题:', (html.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1]);
if (legacyWritten) console.log('已同步:', LEGACY_OUT);
if (left.length) {
  console.error('存在未内联的外部资源引用，构建失败');
  process.exit(1);
}
