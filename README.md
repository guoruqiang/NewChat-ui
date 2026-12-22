# New API Chat

**English** · [简体中文](#简体中文)

A standalone web chat client for **New API**. It runs in the browser and connects directly to your New API instance. Deploy the static files on your own host and configure the connection without rebuilding.

![Chat home screen](docs/design/reference-home.png)

## Features

- Switch models, adjust reasoning effort, view available summaries, edit prompts, and compare regenerated replies.
- Search the web with citations, generate images, or let the model use a browser calculator and character counter. Availability depends on the selected New API channel.
- Organize chats into local projects with shared instructions and documents, reuse attachments from the library, or open a temporary chat.
- Use presets for writing, translation, coding, and explanations, or set your own system prompt, temperature, and context length.
- View Markdown, syntax-highlighted code, math, and Mermaid diagrams. Attach images, PDF, DOCX, text, Markdown, CSV, or source files.
- Search local conversations, export a conversation as Markdown, check your balance, and switch between light and dark themes. The first visit uses Simplified Chinese. Choose **设置 → 通用 → 语言 → English** to switch. The site remembers your choice in this browser. Changing languages leaves model instructions, answers, and filenames intact.

## Chat, work, and code

New chats start at **Light**. On models with reasoning and tools, **Medium**, **High**, **Extra High**, and **Ultra** start a work task. Enable Ultra per model in **Settings → Models**. Only Ultra can delegate on its own in combined mode. Choose **Code** explicitly from **+**. To restore the three manual modes, turn off **Combine chat and work** in **Settings → General**. Stop a running response before switching. If a channel rejects tools, review its error and return to Chat.

- **Work** can split a task across up to three concurrent read-only subagents. Expand progress to inspect their findings, pause, add instructions, or stop an assignment. **Update this task** applies to the current run. **Queue as next question** waits for it to finish.
- Use **@** to add material. Select text in a reply to quote it in a follow-up question. Select a passage in an editable file draft to request a partial revision. Check the side panel for assignments and the bell for finished work. **+ → Deep research** prepares a report with numbered sources. Review the citations yourself.
- Open a generated file to edit, copy, download, request a revision of a selected version, or restore an earlier one. Preview reports, tables, and slide outlines before exporting DOCX, XLSX, or PPTX locally. Each file version and generated Office file is limited to 2 MiB. Keep the Markdown or CSV draft if export fails.
- **Code** reviews the source files you attach to that request. Accept or discard changes per file and undo decisions. Check HTML and CSS in a static preview with scripts and external resources disabled. Download the accepted files or all copies as a ZIP. Accepting a change updates the copy. To update the originals, click **Write to folder** and grant write access if prompted. Files with conflicts are skipped. You can run a JavaScript or Python snippet in an isolated browser worker. Python loads Pyodide from this site. The app cannot run a project terminal or test suite.

Tasks can make multiple billable model requests. Keep this tab open. If interrupted, reopen the chat, review the last saved step, and confirm before resuming. Resuming can use more credits. Temporary chats keep files and progress only in memory. Backups restore task history for reading and preserve file versions and review decisions. They cannot resume a task or grant approval.

Follow-up suggestions, conversation summaries, memory, and progress questions are off by default. Enabling these features can consume extra credits. Asking about progress sends one extra request. Saved files remain readable when you disable work, code, subagents, or Office export in **Settings → General**.

### Local tools

- Press **Ctrl/⌘+K** to search and **Ctrl/⌘+Shift+P** for commands. Pin or archive chats. A PIN hides locked chats on this device without encrypting them.
- Collect replies into a page, type `/` to insert blocks, then export Markdown, DOCX, or PDF. Charts and sandboxed widgets appear in replies. To share a conversation, export an offline HTML file and review its contents before sending it.
- **Settings → Scheduled checks** runs only while the site is open in a supported browser. Missed checks are counted without replay. The **Usage** view estimates local activity. Check the New API console for billing.

See the [deployment and rollback guide](docs/DEPLOY.md) and [v0.3.0 acceptance report](docs/handoff/ACCEPTANCE-v0.3.0.md) for the mocked test scope.

## Get started

Use Node.js 22.13 or later and npm. Run these commands from the repository root, then open the address printed by Vite.

```sh
npm ci
npm run dev
```

The welcome screen and automated tests work without a token. To send messages, connect the client to New API.

1. Copy [config.example.yml](config.example.yml) to `config.yml` for local development. For a deployed static site, edit `config.json` at its root. Set `apiBase` to the New API root without `/v1`. Leave it empty for a same-origin API.
2. The New API homepage (`loginUrl`) and OAuth server (`oauthBase`) each default to `apiBase`. Override either address independently. To enable OAuth, set `oauthEnabled` and `oauthClientId`. See the [deployment guide](docs/DEPLOY.md). Set `consoleUrl` to add a billing link.
3. Click **Log in** or **Select model** to open the sign-in dialog. Guests also see it when they try to send a message. The first button opens OAuth when enabled or the New API homepage otherwise. Customize **Log in with New API** with `loginLabel` or `CHAT_LOGIN_LABEL` in Docker. When OAuth is off and the homepage points back to the chat page, only API key sign-in appears.
4. Enter an API key in the dialog or use a `#key={key}&url={address}` chat preset. Enable `allowApiBaseEdit` to let users change the API root. To replace a key later, open **Settings → Account → Change API key** from the sidebar account menu. **Models** manages models and **Data** handles conversation import and export.

To test a preset locally, set `apiBase` and the optional `apiKey` in `config.yml`, restart `npm run dev` and open the printed `/dev-login` link on the same machine. With OAuth configured, set `oauthOnPreset: true` to try it first. The key is excluded from `/config.json`. Git and Docker exclude `config.yml`. Only Docker Compose uses `.env`.

To link directly to sign-in, use `https://chat.example.com/auto_login` with your chat domain. Guests start OAuth automatically when enabled. If OAuth is disabled or the user is already signed in, the link opens `/`. Keep the OAuth callback at `/oauth/callback`.

Each user signs in through OAuth, a chat preset, or the API key dialog. The browser stores their key locally. Keep credentials out of deployment settings and keep preset links private.

## Docker Compose

Put [docker-compose.yml](docker-compose.yml) and a deployment-only `.env` based on [`.env.example`](.env.example) in the same directory. Set `CHAT_API_BASE` and keep credentials out of both files. To configure the API and OAuth inline, comment out `env_file` and uncomment the `environment` block instead.

Run `docker compose pull` and `docker compose up -d`, then open [http://localhost:3000](http://localhost:3000). The image includes the site and its default configuration. If upgrading from an older template, replace `NEW_CHAT_IMAGE=new-chat:latest` with `NEW_CHAT_IMAGE=ag471782517/new-chat:latest` and remove the old build and volume settings. Reapply settings with `docker compose up -d`.

With OAuth enabled and the public client ID configured, set `CHAT_OAUTH_ON_PRESET=true` to try silent sign-in once for a valid `#key={key}&url={address}` link. If it fails or takes longer than five seconds, the original preset key is used. The switch defaults to `false`. See the [deployment guide](docs/DEPLOY.md#docker-compose) for callback registration, ports and allowed origins.

## Test and deploy

| Command | Purpose |
| --- | --- |
| `npm run check` | Run type checks, linting, unit tests, and the production build. |
| `npm run test:browser` | Build and run Playwright tests with mocked API responses. |
| `npm run build` | Generate the static site in `dist/`. Publish its full contents, including `config.json`, `assets/`, `widget.html`, `runner.html`, and `pyodide/`. |
| `npm run preview` | Preview the existing build locally. |

Browser tests use the installed Chrome on Windows. On other platforms, run `npx playwright install chromium` before the first browser test.

## Data and attachments

OAuth sign-in prefers your last manual choice, then a key with only GPT chat models, then a mixed list with GPT, then any other usable key. Switch keys in **Settings → Account → Current key**. Switching refreshes models and quota. Only the active key is saved by default. Enable **Remember all keys on this device** on a private device to keep all keys across reloads. Signing out removes the saved keys.

The browser stores keys and per-key model lists in `localStorage` and conversations in IndexedDB. Verified OAuth users share history across their keys on the same service. Manual sign-in and sessions without a verified user ID keep history separate per key. Refresh models in **Settings → Models**. JSON backups include projects, branches, processed attachments, locked chats, pages, and memories. PINs, scheduled checks, and usage records stay out. Library downloads and backups with originals stop if a file or its name contains the current key. File names and plain text are also checked for common credential patterns, including older keys, bearer tokens, and sensitive parameters. Inspect binary, compressed, or encoded content yourself. Imports append new records and restore only the chat modes explicitly saved in the backup. Review and save imported projects to enable their instructions and documents. Signing out keeps local history unless you choose to clear it.

The browser posts to `/v1/responses` with `store: false`. If a channel requires `/v1/chat/completions`, switch that model in **Settings → Models**. Requests are never automatically retried on the other endpoint. Review which project instructions and documents are in scope before sending. Locked chats exclude project context and memory. Temporary chats stay out of the local history and backups. Check the data retention policies of New API and your provider.

By default, the picker hides GPT versions below 6.0 and the `codex-auto-review` and `gpt-reserve` families. Adjust these filters in **Settings → Models**. The browser remembers your choices for each account. If the filters hide every enabled model, click **Show filtered models** to clear them.

The shipped configuration extracts up to 400,000 characters per document (`maxDocumentChars`). Images are resized to at most 2,048 pixels on the longest side. An image-capable model can receive rendered pages from scanned PDFs within the configured limits. Processed attachments accompany your message.

[Architecture](docs/PROJECT.md) · [Work plan](docs/PLAN.md) · [Contributing](AGENTS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

---

## 简体中文

[English](#new-api-chat) · **简体中文**

New API Chat 是配合 **New API** 使用的独立网页对话客户端。浏览器直接请求你配置的 New API 服务。站点只需部署静态文件，更改连接配置后无需重新构建。

### 主要功能

- 切换模型、调整思考强度、查看流式回答和模型提供的思考摘要、编辑提问，在重新生成的多个回答之间切换。
- 按需选择联网搜索、图像生成或本机工具（计算器、字数统计）。可用性取决于所选模型和 New API 渠道。
- 按项目管理对话、指令和文件，从资料库复用附件，或打开临时聊天。
- 使用论文润色、中英翻译、代码助手和概念讲解预设，也可以自定义系统提示词、温度和上下文条数。
- 查看 Markdown、代码高亮、数学公式和 Mermaid 图表，添加图片、PDF、DOCX、文本、Markdown、CSV 和代码文件。
- 搜索本机记录、将对话导出为 Markdown、查看余额、切换明暗主题。首次打开使用简体中文，可在「设置 → 通用 → 语言」选择 English。本站在当前浏览器记住选择。切换语言保留提示词、回答和文件名原文。

### 聊天、工作和编程

新对话默认用「轻度」聊天。模型支持推理和工具时，选择「中」「高」「极高」或 Ultra 会进入工作流程。Ultra 须在「设置 → 模型」里为相应模型勾选。合并模式下，只有 Ultra 可以主动分派子智能体。编程需从「＋」明确选择。在「设置 → 通用」关闭「聊天与工作合并」，即可恢复手动切换三种模式。切换前先停止当前回复。若渠道拒绝工具调用，可查看接口说明，切回聊天。

- **工作**可以同时分派最多 3 项只读分析。展开进度可查看各项结果，暂停、补充要求或单独停止。「补充当前任务」影响后续步骤，「排队作为下一问」会等本轮结束。
- 用 **@** 添加资料，选中助手回复的一段即可引用追问。在成果编辑稿中选中文字可请求局部修改。右侧栏可查看分工，铃铛可查看已完成的任务。从「＋」选择「深度研究」可生成带编号来源的报告，请逐一核对引用。
- 点开成果可编辑、复制、下载、指定版本让模型修订，也可恢复旧版。报告、表格、演示大纲可先预览，再由浏览器导出 DOCX、XLSX、PPTX。单个文件版本与导出的办公文件各限 2 MiB，导出失败时可先下载 Markdown 或 CSV 编辑稿。
- **编程**按本轮选中的代码文件提出建议。逐个文件接受、放弃或撤销决定，在禁用脚本和外部资源的静态预览中核对 HTML 和 CSS。可打包已接受的文件，或下载全部副本。接受建议只更新副本。要改动原文件，请点击「写回文件夹」，按浏览器提示授予写入权限。有冲突的文件会跳过。可在浏览器的隔离环境中运行 JavaScript 或 Python 片段，Python 按需从本站加载 Pyodide。应用无法打开项目终端或运行整套项目测试。

任务可多次调用模型并额外消耗额度。执行期间请保持页面打开。中断后重开会话，核对已保存步骤，确认后再继续，恢复可能再次消耗额度。临时聊天的进度和文件只留在内存。备份恢复后可阅读任务记录，查看文件版本和审查决定。原任务不会继续执行，旧审批失效。

追问建议、对话摘要、记忆、进度询问都默认关闭，开启后可能额外消耗额度。每次主动询问进度会多调用一次模型。在「设置 → 通用」停用工作模式、编程模式、子智能体或办公文件导出后，仍可打开已保存的成果。

#### 本机工具

- 按 **Ctrl/⌘+K** 搜索，按 **Ctrl/⌘+Shift+P** 打开命令菜单。对话可置顶或归档。PIN 锁定只防旁人翻看，不加密内容。
- 将回复收进页面，用 `/` 插入内容块，再导出 Markdown、DOCX 或 PDF。图表和沙箱中的交互小工具直接显示在助手回复中。分享对话会导出离线 HTML 文件，发送前请核对内容。
- 「设置 → 定时检查」仅在支持的浏览器开着本站页面时执行，错过的检查只计数、不补跑。「用量」显示本机估算，计费以 New API 控制台为准。

备份与回退步骤见[部署指南](docs/DEPLOY.md)，模拟接口测试范围见[第三版验收报告](docs/handoff/ACCEPTANCE-v0.3.0.md)。

### 本地运行与接入

使用 Node.js 22.13 或更高版本和 npm。在仓库根目录运行以下命令，然后打开 Vite 输出的地址。

```sh
npm ci
npm run dev
```

查看欢迎页和运行自动化测试无需令牌。要发送消息，请先接入 New API。

1. 本机开发时将 [config.example.yml](config.example.yml) 复制为 `config.yml` 并编辑，部署后可直接修改站点根目录的 `config.json`。将 `apiBase` 设为 New API 根地址，末尾不加 `/v1`。留空时使用同源接口。
2. New API 主页 `loginUrl` 和授权服务地址 `oauthBase` 默认使用 `apiBase`，可分别指定。启用 OAuth 时按[部署指南](docs/DEPLOY.md)配置 `oauthEnabled` 和 `oauthClientId`。`consoleUrl` 可选填充值页。
3. 访客点击「登录」「选择模型」或发送问题时，都会打开登录弹窗。上方的「使用 New API 登录」在启用 OAuth 后进入授权页，否则打开 New API 主页。可用 `loginLabel` 修改按钮文字，Docker 对应 `CHAT_LOGIN_LABEL`。未启用 OAuth 且主页指向聊天首页时，弹窗只显示密钥登录。
4. 可以在弹窗里填写 API 密钥，也可以通过 `#key={key}&url={address}` 聊天预设登录。将 `allowApiBaseEdit` 设为 `true` 可允许修改接口根地址。登录后从侧栏账户菜单打开「设置 → 账户」，点击「更换 API 密钥」展开输入框。也可在「账户」查看余额和令牌额度，在「模型」管理模型，在「数据」导入导出对话。

本机测试预设登录时，在 `config.yml` 填写 `apiBase` 和可选的 `apiKey`，重启 `npm run dev`，用本机浏览器打开终端输出的 `/dev-login` 链接。已配置 OAuth 时可加上 `oauthOnPreset: true` 优先尝试授权。密钥不会写入 `/config.json`。Git 和 Docker 构建均排除 `config.yml`。`.env` 仅供 Docker Compose 使用。

在其他页面添加登录链接时，将 `https://chat.example.com/auto_login` 中的域名换成自己的聊天站点域名。启用 OAuth 后，访客打开链接会自动发起授权。未启用 OAuth 或用户已登录时，链接直接打开首页 `/`。授权回调地址仍为 `/oauth/callback`。

每位用户通过 OAuth、聊天预设或手动输入 API 密钥登录，密钥保存在自己的浏览器中。部署配置中请勿填写密钥。含有登录凭据的链接请勿分享。

### Docker Compose

服务器上只需将 [docker-compose.yml](docker-compose.yml) 和参考 [`.env.example`](.env.example) 新建的 `.env` 放在同一目录，填写 `CHAT_API_BASE`。也可以注释掉 `env_file`，取消下方 `environment` 块的注释，直接填写 API 和 OAuth 设置。两种写法都只填公开信息。

依次运行 `docker compose pull` 和 `docker compose up -d`，打开 [http://localhost:3000](http://localhost:3000)。镜像已包含前端和默认配置。沿用旧模板时，请将 `NEW_CHAT_IMAGE=new-chat:latest` 更新为 `NEW_CHAT_IMAGE=ag471782517/new-chat:latest`，并移除原来的构建和挂载设置。只改配置时运行 `docker compose up -d`。

启用 OAuth 并填写公共客户端 ID 后，设置 `CHAT_OAUTH_ON_PRESET=true`，即可在有效的 `#key={key}&url={address}` 链接进入时先尝试一次静默授权。授权失败或 5 秒内未完成就使用原预设密钥。默认关闭。回调地址、端口和跨域设置见[部署指南](docs/DEPLOY.md#docker-compose)。

### 测试与部署

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 运行类型检查、代码检查、单元测试和生产构建 |
| `npm run test:browser` | 构建应用，使用模拟接口运行 Playwright 浏览器测试 |
| `npm run build` | 生成静态站点。发布时上传 `dist/` 的全部内容，包括 `config.json`、`assets/`、`widget.html`、`runner.html` 和 `pyodide/` |
| `npm run preview` | 在本机预览已构建的站点 |

Windows 上的浏览器测试默认使用本机 Chrome。其他系统首次运行前请执行 `npx playwright install chromium`。

### 数据和附件

OAuth 登录优先使用上次手选的密钥。首次登录或手选密钥不可用时，依次优先选只有 GPT 对话模型、含 GPT 的混合列表、其他可用模型。在「设置 → 账户 → 当前密钥」切换后，模型列表和额度会自动刷新。默认只保存当前密钥。私人设备可打开「在此设备记住全部密钥」，刷新后仍可切换。退出登录会移除保存的密钥。

浏览器将 API 密钥和各密钥的模型列表保存在 `localStorage`，将对话保存在 IndexedDB。同一服务下通过 OAuth 确认身份的用户可在不同密钥间共享记录。手动登录或未取得用户 ID 时，记录按接口地址和密钥隔离。在「设置 → 模型」点击「刷新模型列表」可手动刷新。JSON 备份包含项目、对话分支、处理后的附件、已锁定对话、页面和记忆，不含 PIN、定时检查和用量记录。资料库下载和含原件的备份会检查当前密钥，文件名和纯文本还会检查疑似旧密钥、授权头和敏感参数。命中时取消导出，二进制、压缩或编码内容需自行核对。导入时保留原记录，只恢复备份中明确保存的对话模式。导入的项目需核对并保存后才会启用指令和文件。退出登录时默认保留记录，也可以选择清空。

默认向 `/v1/responses` 发起请求，设置 `store: false`。只支持 `/v1/chat/completions` 的渠道可在「设置 → 模型」里单独切换，前端不会自动改用另一接口重发。发送前请核对允许使用的项目指令和文件。已锁定对话不附带项目资料和记忆。临时聊天不进入本机历史和备份。New API 和上游的留存策略需另行核实。

模型列表默认隐藏低于 GPT-6.0 的版本，以及 `codex-auto-review` 和 `gpt-reserve` 系列。在「设置 → 模型」中可以调整这两项规则，浏览器会按账号记住选择。已添加的模型全部被过滤时，点击「显示已过滤的模型」即可取消过滤。

浏览器先处理附件，再将提取出的文字或缩放后的图片随消息发送。随仓库提供的配置每份文档最多提取前 400,000 个字符（`maxDocumentChars`），图片长边不超过 2,048 像素。使用支持图片的模型时，可按站点上限将扫描版 PDF 的页面转成图片发送。

[项目架构](docs/PROJECT.md) · [工作计划](docs/PLAN.md) · [协作规则](AGENTS.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
