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
- Search local conversations, export a conversation as Markdown, check your balance, and switch between light and dark themes. The interface is in Simplified Chinese.

## Get started

Use Node.js 22.13 or later and npm. Run these commands from the repository root, then open the address printed by Vite.

```sh
npm ci
npm run dev
```

The welcome screen and automated tests work without a token. To send messages, connect the client to New API.

1. Edit [public/config.json](public/config.json) during development or `config.json` at the root of an existing deployment. Set `apiBase` to the New API root without `/v1`. Leave it empty for a same-origin API.
2. The New API homepage (`loginUrl`) and OAuth server (`oauthBase`) each default to `apiBase`. Override either address independently. In development, `CHAT_LOGIN_URL` and `CHAT_OAUTH_BASE` each default to `CHAT_API_BASE`. To enable OAuth, set `oauthEnabled` and `oauthClientId` (`CHAT_OAUTH_ENABLED` and `CHAT_OAUTH_CLIENT_ID` in development). See the [deployment guide](docs/DEPLOY.md). Set `consoleUrl` to add a billing link.
3. **登录**, **选择模型** and sending a question as a guest all open the login dialog. Its first button goes to OAuth when enabled, otherwise to the New API homepage. Set its text with `loginLabel` (`CHAT_LOGIN_LABEL` in development); the default is **使用 New API 登录**. API key sign-in sits below it. The API root field appears only when users may edit it, and empty input is rejected. When the homepage points to the chat page itself, the dialog shows only key sign-in. In **设置 → 账户**, click **更换 API 密钥** to reveal the key form. Open **设置** from the account menu at the bottom of the sidebar and choose **账户** to change API keys, **模型** to manage models, or **数据** to import and export conversations. Set `CHAT_ALLOW_API_BASE_EDIT=true` in development or `allowApiBaseEdit` to `true` in `config.json` to allow users to change the API root. Chat presets using `#key={key}&url={address}` are also supported.

For local development, copy `.env.example` to `.env` and fill in the variables you need. They override the matching fields of `public/config.json` while `npm run dev` is running. `.env` is never committed or included in a build. Set `CHAT_API_KEY` to sign in on your own machine with the dev login link printed in the terminal.

Keep tokens out of the public configuration. Login links contain credentials and should stay private.

## Test and deploy

| Command | Purpose |
| --- | --- |
| `npm run check` | Run type checks, linting, unit tests, and the production build. |
| `npm run test:browser` | Build and run Playwright tests with mocked API responses. |
| `npm run build` | Generate the static site in `dist/`. Publish its full contents, including `config.json` and `assets/`. |
| `npm run preview` | Preview the existing build locally. |

Browser tests use the installed Chrome on Windows. On other platforms, run `npx playwright install chromium` before the first browser test.

## Data and attachments

The browser stores the API key and per-account model list in `localStorage` and conversations in IndexedDB. Refresh the list manually in **设置 → 模型**. JSON backups include projects, conversation branches, and processed attachments. Imports append new records. Review and save imported projects to enable their instructions and documents. History is separate for each API root and token. Signing out keeps local history unless you choose to clear it.

The browser posts to `/v1/responses` with `store: false`. If a channel requires `/v1/chat/completions`, switch that model in **设置 → 模型**. Requests are never automatically retried on the other endpoint. Project instructions and extracted document text accompany each project question. Temporary chats stay out of the local history and backups. Check the data retention policies of New API and your provider.

By default, the picker hides GPT versions below 6.0 and the `codex-auto-review` and `gpt-reserve` families. Adjust these filters in **设置 → 模型**. The browser remembers your choices for each account. If the filters hide every enabled model, click **显示已过滤的模型** to clear them.

The browser extracts up to 60,000 characters per document and resizes images to at most 2,048 pixels on the longest side. It sends the processed content with your message. For scanned PDFs, convert the pages to images and select an image-capable model.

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
- 搜索本机记录、将对话导出为 Markdown、查看余额、切换明暗主题。界面采用简体中文。

### 本地运行与接入

使用 Node.js 22.13 或更高版本和 npm。在仓库根目录运行以下命令，然后打开 Vite 输出的地址。

```sh
npm ci
npm run dev
```

查看欢迎页和运行自动化测试无需令牌。要发送消息，请先接入 New API。

1. 开发时编辑 [public/config.json](public/config.json)，部署后可直接修改站点根目录的 `config.json`。将 `apiBase` 设为 New API 根地址，末尾不加 `/v1`。留空时使用同源接口。
2. New API 主页 `loginUrl` 和授权服务地址 `oauthBase` 默认使用 `apiBase`，可分别指定。开发时 `CHAT_LOGIN_URL` 和 `CHAT_OAUTH_BASE` 留空就使用 `CHAT_API_BASE`。启用 OAuth 时按[部署指南](docs/DEPLOY.md)配置 `oauthEnabled` 和 `oauthClientId`，开发时对应 `CHAT_OAUTH_ENABLED` 和 `CHAT_OAUTH_CLIENT_ID`。`consoleUrl` 可选填充值页。
3. 访客点击「登录」、输入框右侧的「选择模型」或发送问题时，都会打开登录弹窗。第一个按钮在开启 OAuth 时进入授权登录，否则打开 New API 主页，文字由 `loginLabel` 设置（开发变量 `CHAT_LOGIN_LABEL`），默认「使用 New API 登录」。下方是 API 密钥登录，只在允许修改接口地址时显示地址输入框，内容为空时拒绝提交。登录地址指向聊天首页时，弹窗只显示密钥登录。从侧栏底部的账户菜单打开「设置」。在「账户」点「更换 API 密钥」展开输入框更换密钥，并查看账户余额和令牌额度，在「模型」管理模型，在「数据」导入导出对话。开发版设置 `CHAT_ALLOW_API_BASE_EDIT=true`，静态部署将 `allowApiBaseEdit` 设为 `true`，即可允许用户修改接口根地址。仍支持通过 `#key={key}&url={address}` 聊天预设登录。

本机开发时，将 `.env.example` 复制为 `.env` 并填写需要的变量。运行 `npm run dev` 期间，这些变量会覆盖 `public/config.json` 中对应的字段。`.env` 不会被提交，也不会进入构建产物。填写 `CHAT_API_KEY` 后，在本机打开终端里显示的开发登录链接即可登录。

站点配置文件可以公开访问，请勿在里面填写令牌。含有登录凭据的链接请勿分享。

### 测试与部署

| 命令 | 用途 |
| --- | --- |
| `npm run check` | 运行类型检查、代码检查、单元测试和生产构建 |
| `npm run test:browser` | 构建应用，使用模拟接口运行 Playwright 浏览器测试 |
| `npm run build` | 生成静态站点。发布时上传 `dist/` 的全部内容，包括 `config.json` 和 `assets/` |
| `npm run preview` | 在本机预览已构建的站点 |

Windows 上的浏览器测试默认使用本机 Chrome。其他系统首次运行前请执行 `npx playwright install chromium`。

### 数据和附件

浏览器将 API 密钥和模型列表保存在 `localStorage`，将对话保存在 IndexedDB。不同接口根地址和 API 密钥的记录相互隔离。在「设置 → 模型」点击「刷新模型列表」可手动刷新。导出的 JSON 备份包含项目、对话分支和处理后的附件，导入时保留原记录。导入的项目需核对并保存后才会启用指令和文件。退出登录时默认保留记录，也可以选择清空。

默认向 `/v1/responses` 发起请求，设置 `store: false`。只支持 `/v1/chat/completions` 的渠道可在「设置 → 模型」里单独切换，前端不会自动改用另一接口重发。项目指令和文件正文会随项目内每次提问发送。临时聊天不进入本机历史和备份。New API 和上游的留存策略需另行核实。

模型列表默认隐藏低于 GPT-6.0 的版本，以及 `codex-auto-review` 和 `gpt-reserve` 系列。在「设置 → 模型」中可以调整这两项规则，浏览器会按账号记住选择。已添加的模型全部被过滤时，点击「显示已过滤的模型」即可取消过滤。

浏览器先处理附件，再将提取出的文字或缩放后的图片随消息发送。每份文档最多提取前 60,000 个字符，图片长边不超过 2,048 像素。扫描版 PDF 可先转成图片，再选择支持图片的模型发送。

[项目架构](docs/PROJECT.md) · [工作计划](docs/PLAN.md) · [协作规则](AGENTS.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
