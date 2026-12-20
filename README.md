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

1. Copy [config.example.yml](config.example.yml) to `config.yml` for local development. For a deployed static site, edit `config.json` at its root. Set `apiBase` to the New API root without `/v1`. Leave it empty for a same-origin API.
2. The New API homepage (`loginUrl`) and OAuth server (`oauthBase`) each default to `apiBase`. Override either address independently. To enable OAuth, set `oauthEnabled` and `oauthClientId`. See the [deployment guide](docs/DEPLOY.md). Set `consoleUrl` to add a billing link.
3. Click **登录** or **选择模型** to open the sign-in dialog. Guests also see it when they try to send a message. The first button opens OAuth when enabled or the New API homepage otherwise. Customize **使用 New API 登录** with `loginLabel` or `CHAT_LOGIN_LABEL` in Docker. When OAuth is off and the homepage points back to the chat page, only API key sign-in appears.
4. Enter an API key in the dialog or use a `#key={key}&url={address}` chat preset. Enable `allowApiBaseEdit` to let users change the API root. To replace a key later, open **设置 → 账户 → 更换 API 密钥** from the sidebar account menu. **模型** manages models and **数据** handles conversation import and export.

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
| `npm run build` | Generate the static site in `dist/`. Publish its full contents, including `config.json` and `assets/`. |
| `npm run preview` | Preview the existing build locally. |

Browser tests use the installed Chrome on Windows. On other platforms, run `npx playwright install chromium` before the first browser test.

## Data and attachments

OAuth sign-in prefers your last manual choice, then a key with only GPT chat models, then a mixed list with GPT, then any other usable key. Switch keys in **设置 → 账户 → 当前密钥**. Switching refreshes models and quota. Only the active key is saved by default. Enable **在此设备记住全部密钥** on a private device to keep all keys across reloads. Signing out removes the saved keys.

The browser stores keys and per-key model lists in `localStorage` and conversations in IndexedDB. Verified OAuth users share history across their keys on the same service. Manual sign-in and sessions without a verified user ID keep history separate per key. Refresh models in **设置 → 模型**. JSON backups include projects, conversation branches, and processed attachments. Imports append new records. Review and save imported projects to enable their instructions and documents. Signing out keeps local history unless you choose to clear it.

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
| `npm run build` | 生成静态站点。发布时上传 `dist/` 的全部内容，包括 `config.json` 和 `assets/` |
| `npm run preview` | 在本机预览已构建的站点 |

Windows 上的浏览器测试默认使用本机 Chrome。其他系统首次运行前请执行 `npx playwright install chromium`。

### 数据和附件

OAuth 登录优先使用上次手选的密钥。首次登录或手选密钥不可用时，依次优先选只有 GPT 对话模型、含 GPT 的混合列表、其他可用模型。在「设置 → 账户 → 当前密钥」切换后，模型列表和额度会自动刷新。默认只保存当前密钥。私人设备可打开「在此设备记住全部密钥」，刷新后仍可切换。退出登录会移除保存的密钥。

浏览器将 API 密钥和各密钥的模型列表保存在 `localStorage`，将对话保存在 IndexedDB。同一服务下通过 OAuth 确认身份的用户可在不同密钥间共享记录。手动登录或未取得用户 ID 时，记录按接口地址和密钥隔离。在「设置 → 模型」点击「刷新模型列表」可手动刷新。导出的 JSON 备份包含项目、对话分支和处理后的附件，导入时保留原记录。导入的项目需核对并保存后才会启用指令和文件。退出登录时默认保留记录，也可以选择清空。

默认向 `/v1/responses` 发起请求，设置 `store: false`。只支持 `/v1/chat/completions` 的渠道可在「设置 → 模型」里单独切换，前端不会自动改用另一接口重发。项目指令和文件正文会随项目内每次提问发送。临时聊天不进入本机历史和备份。New API 和上游的留存策略需另行核实。

模型列表默认隐藏低于 GPT-6.0 的版本，以及 `codex-auto-review` 和 `gpt-reserve` 系列。在「设置 → 模型」中可以调整这两项规则，浏览器会按账号记住选择。已添加的模型全部被过滤时，点击「显示已过滤的模型」即可取消过滤。

浏览器先处理附件，再将提取出的文字或缩放后的图片随消息发送。每份文档最多提取前 60,000 个字符，图片长边不超过 2,048 像素。扫描版 PDF 可先转成图片，再选择支持图片的模型发送。

[项目架构](docs/PROJECT.md) · [工作计划](docs/PLAN.md) · [协作规则](AGENTS.md) · [第三方声明](THIRD_PARTY_NOTICES.md)
