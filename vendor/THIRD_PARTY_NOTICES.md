# Third-Party Notices（第三方开源许可与来源声明）

本项目（叙事工坊）在以下模块复用或移植了经过许可核对的开源代码：

## 1. zenstory-ai/oh-story

- **仓库地址**：https://github.com/zenstory-ai/oh-story
- **固定提交号**：`4d2b582a268c607fb14488c83f463d175da93b36`
- **许可证**：MIT License
- **使用方式**：原样复制 `skills/story-long-write/scripts/` 下的 `check-ai-patterns.js`、`ai-patterns-long.js`、`ai-patterns-short.js`、`style-whitelist.js`、`check-degeneration.js` 至 `vendor/oh-story/`，以独立 Node 子进程调用。
- **许可证全文**：见 [oh-story/LICENSE](./oh-story/LICENSE)。

```text
MIT License

Copyright (c) 2025-2026 oh-story-claudecode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 2. voocel/ainovel-cli

- **仓库地址**：https://github.com/voocel/ainovel-cli
- **固定提交号**：`25bd75ccf9a413c86d8ee853a6406ff7914d7b51`
- **许可证**：Apache License 2.0
- **使用方式**：
  - 将 `internal/stylestat/stylestat.go` 的文风统计逻辑移植为 TypeScript：`src/server/checks/stylestat.ts`（已修改为适配本项目 TS/SQLite 结构）。
  - 将 `internal/rules/snapshot.go` 中 `SystemDefaults` 默认禁用短语与疲劳词表移植为 TypeScript：`src/server/checks/rules-words.ts`（已修改）。
- **许可证全文**：见 [Apache License 2.0](./denova-LICENSE)，该文件同时适用于本节和下一节。

## 3. alfredxw/denova

- **仓库地址**：https://github.com/alfredxw/denova
- **固定提交号**：`ef43570ddfaa0d91d24fe9d0c48cf57cfee14e6b`
- **许可证**：Apache License 2.0
- **使用方式**：
  - 复用 `web/src/components/Editor/inline-edit/inlineEditDiff.ts`（中文词级差异，依赖 `diff@8.0.4`）至 `src/web/editor/inlineEditDiff.ts`（已修改，增加文件头说明）。
  - 将 `editorInlineEditDecorations.ts` 改为 `src/web/editor/editorHighlights.ts`，适配纯正文及段落和搜索高亮。
- **许可证全文**：见 [denova-LICENSE](./denova-LICENSE)。

## 4. npm 与桌面运行时

- [生产依赖和随附许可](./npm-licenses.txt) 对应本次发布的 `package-lock.json`。第三方包保留各自许可。
- Mac 应用在 `Contents/Resources/licenses` 中附上 Electron 及 Chromium 许可。单文件体验版的许可随 HTML 内嵌。
