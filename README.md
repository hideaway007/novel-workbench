# 叙事工坊 · Novel Workbench

**为中文长篇小说准备的本地写作工作台。** 在同一个地方写正文、核对人物和伏笔、比较不同版本，最后按章节交稿。

*Local-first writing studio for Chinese fiction. Plan chapters, track who knows what, compare drafts, and export your manuscript. Bring your own model for AI tools.*

[下载离线体验版](https://github.com/hideaway007/novel-workbench/releases/download/v0.2.0/novel-workbench-0.2.0-demo.html)　·　[下载 Mac 版（Apple 芯片）](https://github.com/hideaway007/novel-workbench/releases/download/v0.2.0/novel-workbench-0.2.0-macos-arm64.zip)　·　[从源码运行](#从源码运行)　·　[发行说明和校验值](https://github.com/hideaway007/novel-workbench/releases/tag/v0.2.0)

![写作台。左边是章目录，中间是《潮汐邮局》的草稿，右上角可以打开检查和版本记录。](docs/images/writing-desk.png)

## 用一分钟看看故事记忆

写到第五章，师父的另一个身份还没揭晓。作者已经知道真相，负责续写这一章的写手应该看到多少？

1. 下载离线体验版，用浏览器打开 HTML 文件。无需安装或填写 API 密钥。
2. 在书架找到内置示例《玉佩疑云》，打开 **故事记忆**，选择 **沈岳**。
3. 在 **作者全知视图** 和 **写手可见视图** 之间切换，观察未揭开的身份和作者备注。
4. 把「截至」从第五章切换到前面几章，查看当时成立的事实。点击具体属性可定位原文和历史。

![故事记忆。选定第五章和人物沈岳后，作者视图标出了尚未公开的身份。](docs/images/story-memory.png)

## 写自己的小说

| 想做什么 | 从哪里开始 |
| --- | --- |
| 把已有书稿整理成章节 | **书架 → 导入作品**，支持 DOCX、TXT 和 Markdown。先预览分章，再校正章名和正文。 |
| 从空白页开始 | 选 **直接开写**。想先梳理题材、人物和大纲时，选 **新建小说**。 |
| 推进或调整一段情节 | 在 **写作台** 选中文字，扩写或润色。用 **参考资料** 调整本次引用，再决定是否采纳候选稿。 |
| 查前文和版本 | 从 **全部工具** 打开人物词条、便笺、生成历史、批注或版本对比。 |
| 整理定稿 | 确认要记入故事的变化。到 **目录与交稿** 选择章节范围、检查字数，按需导出 Word、TXT 或 Markdown。 |

<details>
<summary>查看书架与写作工具</summary>

![书架的最近打开、章节进度和继续写作入口](docs/images/bookshelf.png)

![写作与构思、资料与记录、审阅与交稿三组工具](docs/images/writing-tools.png)

图中的《潮汐邮局》是为截图准备的演示稿。下载的体验版预置《玉佩疑云》。

</details>

## 选择版本

| 版本 | 适合谁 | 数据和模型 |
| --- | --- | --- |
| [离线 HTML](https://github.com/hideaway007/novel-workbench/releases/download/v0.2.0/novel-workbench-0.2.0-demo.html) | 先看界面和写作流程 | 示例回复，数据保存在当前浏览器。清理浏览器数据可能丢失进度。 |
| [Mac 桌面版](https://github.com/hideaway007/novel-workbench/releases/download/v0.2.0/novel-workbench-0.2.0-macos-arm64.zip) | 在 Apple 芯片 Mac 上写作 | 解压后使用「叙事工坊.app」。独立本地书库，可连接自选模型、本机登录 CLI 或桌面 Agent MCP。应用采用本机临时签名，未经 Apple 公证，macOS 可能拦截。 |
| 本机网页版 | 希望自行运行或修改源码 | Node.js 提供本地服务，书稿存入 SQLite，可连接自选模型。 |

### 从源码运行

准备 Git、Node.js 24 和 npm。首次安装需要联网。

```bash
git clone https://github.com/hideaway007/novel-workbench.git
cd novel-workbench
npm ci
npm run build
npm start
```

浏览器打开 [http://127.0.0.1:3456](http://127.0.0.1:3456)。服务运行期间保留终端，按 `Ctrl+C` 退出。

**连接模型（支持 API 与免 API 两种方式）**　进入「设置中心 → 模型服务商」，可以：
- **标准 API**：选择预设或自定义服务商（OpenAI / Anthropic / Google Gemini / DeepSeek / 通义千问 / Ollama 等），填入接口与密钥，点击顶栏模型胶囊即可随时原位一键切换。
- **本机登录 CLI（免 API 密钥）**：选择「Codex 本机登录」或「Claude Code 本机登录」，以只读无写入模式直接复用本机官方 CLI 登录态（Codex 默认以 `low` 推理档运行以兼顾速度与文风自然度，也可在模型名填写 `default:medium` 等按需调整）。
- **桌面 Agent 接力 & 标准 MCP（免 API 密钥）**：选择「桌面 Agent 接力」后，工作台请求会挂入本机接力队列，支持通过内置 MCP Server（`npm run mcp` 或 Mac 应用内解压出的独立 `mcp.js`）接入 Codex 桌面端、Antigravity / T3 Code、Claude Desktop、Cursor 自动领取与写回，也支持顶栏一键复制提示词手动回传。

**调用费用**　验证连接、规划、写作、审校和记忆整理都可能发起真实请求；空白章节默认不再自动发起细纲请求，须由作者主动点击生成。调用会将相应正文、引用或指令发给所选服务商，费用由服务商计量。项目不附带密钥或额度。绘图等扩展能力需要相应的服务支持。

### 书库与备份

- 本机网页版默认使用 `data/`。通过 `WORKBENCH_DATA_DIR` 可指定独立目录，通过 `PORT` 可改变服务端口。
- Mac 桌面版在应用用户数据目录下的 `library/` 保存书库。不同版本的书库相互独立。
- 「设置中心 → 本地数据与阅读排版」可创建备份。换机或升级前，建议再导出一份可直接阅读的书稿。
- `secrets.json`、数据库、备份和作者服务目录均属于私人数据。提交问题时请用虚构片段复现，去掉真实密钥和未公开的稿件。工作台默认监听本机回环地址，请勿直接暴露到公网。

## 开发

| 命令 | 用途 |
| --- | --- |
| `npm run start` | 启动本机网页服务（默认监听 `http://127.0.0.1:3456`） |
| `npm run mcp` | 启动标准 MCP Server（stdio JSON-RPC，供外部桌面 Agent 接入运行中的工作台） |
| `npm run dev` | 启动开发服务与 Vite，浏览器访问 `http://127.0.0.1:5173`。先退出占用 3456 端口的正式服务。 |
| `npm run typecheck` | 检查前端、服务端、桌面端与测试代码的类型 |
| `npm test` | 运行 Vitest 测试 |
| `npm run build:html` | 生成单文件离线体验版，输出到 `release/` |
| `npm run desktop:dev` | 启动 Electron 开发环境 |
| `npm run desktop:pack` | 在 Apple 芯片 Mac 上构建并临时签名，需要本机的 `codesign` |

浏览器测试使用独立临时书库和模拟模型。先运行 `npm run build` 与 `npm run build:html`，再运行 `npm run test:e2e`。macOS 默认使用 Chrome，其他平台可先用 `npx playwright install chromium` 安装浏览器。

前端位于 [src/web](src/web)，本地 API、SQLite 和写作任务位于 [src/server](src/server)，桌面外壳位于 [src/desktop](src/desktop)。[src/shared](src/shared) 放置共用的数据结构和文本处理逻辑，[prompts](prompts) 保存写作与审校提示词。

欢迎通过 [Issues](https://github.com/hideaway007/novel-workbench/issues) 描述问题或改进建议。最好附上使用版本、操作系统、最短复现步骤和期望结果。

## 许可

项目原创代码使用 [MIT License](LICENSE)。复用和改编的代码保留原有许可，详见[第三方声明](vendor/THIRD_PARTY_NOTICES.md)和[依赖许可清单](vendor/npm-licenses.txt)。
