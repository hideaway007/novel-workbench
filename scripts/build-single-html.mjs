import fs from 'node:fs';
import path from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const rootDir = path.resolve(import.meta.dirname, '..');
const outTmpDir = path.join(rootDir, 'dist', 'standalone-tmp');
const releaseDir = path.join(rootDir, 'release');
const outFile = path.join(releaseDir, process.env.WORKBENCH_HTML_NAME || '叙事工坊-互动体验版.html');

fs.rmSync(outTmpDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

await build({
  configFile: false,
  root: rootDir,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': path.resolve(rootDir, 'src/shared'),
    },
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: outTmpDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    lib: {
      entry: path.resolve(rootDir, 'src/web/standalone-entry.tsx'),
      name: 'NarrativeWorkbench',
      formats: ['iife'],
      fileName: () => 'bundle.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
    minify: true,
  },
});

const jsFile = path.join(outTmpDir, 'bundle.js');
if (!fs.existsSync(jsFile)) {
  throw new Error('Standalone bundle.js 未生成。');
}

const cssFiles = fs.readdirSync(outTmpDir).filter((f) => f.endsWith('.css'));
const cssCode = cssFiles.map((f) => fs.readFileSync(path.join(outTmpDir, f), 'utf8')).join('\n');
const jsCode = fs.readFileSync(jsFile, 'utf8');

// 严格转义闭合标签，并用 split().join() 替换占位符避免 $& / $' 损坏压缩后的 JS
const safeCss = cssCode.replace(/<\/style/gi, '<\\/style');
const safeJs = jsCode.replace(/<\/script/gi, '<\\/script');

// 离线文件独立分发，保留应用及所包含库的许可文本。
const notices = ['LICENSE', 'vendor/THIRD_PARTY_NOTICES.md', 'vendor/denova-LICENSE', 'vendor/npm-licenses.txt']
  .map(file => fs.readFileSync(path.join(rootDir, file), 'utf8'))
  .join('\n\n')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const template = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>叙事工坊 · 互动体验版</title>
  <style>__WORKBENCH_INLINE_CSS__</style>
</head>
<body>
  <div id="root"></div>
  <pre hidden id="third-party-licenses">${notices}</pre>
  <script>__WORKBENCH_INLINE_JS__</script>
</body>
</html>`;

const html = template
  .split('__WORKBENCH_INLINE_CSS__')
  .join(safeCss)
  .split('__WORKBENCH_INLINE_JS__')
  .join(safeJs);

// 校验零外部脚本或样式依赖
if (/<script\s+[^>]*src=/i.test(html) || /<link\s+[^>]*rel=["']stylesheet["']/i.test(html)) {
  throw new Error('生成的单文件 HTML 仍包含外部资源引用，请检查构建配置！');
}

fs.writeFileSync(outFile, html, 'utf8');
fs.rmSync(outTmpDir, { recursive: true, force: true });

const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
console.info(`✅ 单文件离线互动体验版已生成：${outFile}（${sizeKb} KB，零外部依赖）`);
