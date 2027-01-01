# 部署 NewChat-ui

推荐用 Docker 镜像部署。镜像里有网页和一个用 Rust 写的轻后端，浏览器只访问本站，由后端把请求转给部署方指定的 New API。用户关掉网页后，后端会收完当前这一轮回答，回来时补回原位置。也支持[纯静态部署](#3-发布静态文件)，由浏览器直连 New API，关页后取不回。

## 1. 构建

使用 Node.js 22.13 或更高版本和 npm。在仓库根目录执行以下命令。

```sh
npm ci
npm run build
```

以上只构建网页。镜像另外编译后端，不需要在本机装 Rust。

构建时会检查首屏 JS 体积，超过上限会停止并给出原因。测试代码在 `alpha` 分支，运行 `npm run check` 和 `npm run test:browser`。

### 本机开发

将 [config.example.yml](../config.example.yml) 复制为项目根目录的 `config.yml`，配置后重启 `npm run dev`。省略的字段沿用 [public/config.json](../public/config.json)。`.env` 只供 Docker Compose 使用。

```yaml
apiBase: "https://api.example.com"
apiKey: ""
oauthEnabled: true
oauthClientId: "your-public-client-id"
oauthOnPreset: true
```

仅本机测试预设时填写 `apiKey`。在本机浏览器中打开 Vite 输出的 `/dev-login`，开发服务器会跳转到带有 `#key={key}&url={address}` 片段的聊天页。只测试密钥登录时可关闭 OAuth。开发服务器不会把密钥写入公开的 `/config.json`。请将 `config.yml` 留在项目根目录，Git 和 Docker 构建都已排除这个文件。

### Docker Compose

服务器只需 Docker 和 Compose。将 [docker-compose.yml](../docker-compose.yml) 保存到部署目录，任选一种配置方式。默认使用 Docker Hub 上的 `ag471782517/new-chat:latest`。镜像内置前端和默认配置，无需下载源码或准备 `public/config.json`。

1. **使用环境文件**。默认的 `env_file: .env` 会把文件里的所有变量传入容器。从 [`.env.example`](../.env.example) 新建部署专用的 `.env`，只填写公开设置。不要复用含开发密钥的旧文件。
2. **直接填写**。注释掉 `env_file`，取消下方 `environment` 块的注释，替换 API 地址。OAuth 默认关闭，开启时填入公共客户端 ID。其他可选变量见 [`.env.example`](../.env.example)。

以下是让聊天预设优先尝试 OAuth 的环境文件示例。部署时换成自己的 API 地址和公共客户端 ID。

```dotenv
CHAT_API_BASE=https://api.example.com
CHAT_OAUTH_ENABLED=true
CHAT_OAUTH_CLIENT_ID=your-public-client-id
CHAT_OAUTH_ON_PRESET=true
NEW_CHAT_PORT=3000
```

如果授权服务和 API 分开部署，另填 `CHAT_OAUTH_BASE`。先按[授权登录](#可选的-oauth-授权登录)登记回调地址。本机按默认端口启动时可登记 `http://localhost:3000/oauth/callback`。生产站点使用用户实际访问的 HTTPS 域名。

```sh
docker compose pull
docker compose up -d
docker compose ps
```

打开 [http://localhost:3000](http://localhost:3000)。`NEW_CHAT_PORT` 指定宿主机端口，容器内固定为 3000。固定版本时请使用已发布的镜像标签或摘要，并确认其中包含所需功能。若服务器安装的是 `docker-compose`，上述命令使用同名的连字符形式即可。

- **从旧模板迁移**。替换 Compose 文件，或删除原有的 `build`、`pull_policy: build` 和 `./public/config.json:/app/dist/config.json:ro` 挂载。曾通过挂载配置的站点应先把自定义设置转入部署变量。若旧 `.env` 中有 `NEW_CHAT_IMAGE=new-chat:latest`，删除这行或换成带仓库名的镜像地址。执行 `docker compose pull` 后运行 `docker compose up -d --force-recreate`。旧挂载报 `not a directory` 时也可按此方法恢复，无需删除宿主机目录。
- 只改变量后运行 `docker compose up -d`。更新镜像时先运行 `docker compose pull`。需要自行构建时，在源码目录执行 `docker build -t new-chat:local .`，再用 `NEW_CHAT_IMAGE=new-chat:local docker compose up -d --pull never` 启动。
- 容器以普通用户运行。启动时读取镜像内置的 `/app/dist/config.json`，用公开变量覆盖对应字段，生成浏览器可见的 `/config.json`。部署配置只填公开信息，包括公共客户端 ID。请勿在 `.env` 或 `config.json` 中填写 API 密钥或 OAuth 客户端密钥。
- 每位用户通过 OAuth 获取自己的聊天密钥，也可以从控制台预设进入。设置 `CHAT_KEY_LOGIN=true` 后还能在登录框手动输入密钥。密钥由用户浏览器的 `localStorage` 保存，随请求经本站后端转给配置的 New API。后端不保存密钥。
- 容器自动允许连接配置的 API 和 OAuth 源。需要额外的可信接口源时填写 `API_ORIGIN`。控制台内嵌聊天页时，填写 `CONSOLE_ORIGIN`，例如 `https://console.example.com`。这两个变量只填协议、主机和必要的端口。开启预设授权后，容器还会允许在页面内加载授权服务和同源回调。
- HTTPS 由外层反向代理提供。普通 HTTP 地址无法登录，只有本机的 `localhost` 例外。同源部署时，将 API 路径和授权服务路径交给 New API，保留 `/backend/`、`/auto_login` 和 `/oauth/callback` 给聊天容器。聊天、生图、模型列表和用量都经后端转发，New API 不需要为它们开放跨域。启用 OAuth 或允许用户自填地址时，浏览器仍会直接访问对应的服务，那里要允许跨域。

### 从 v0.4.0 升级

`docker-compose.yml`、`.env` 和挂载的配置都不用改：

```sh
docker compose pull
docker compose up -d
```

用户浏览器里的对话、设置和登录状态不受影响。升级前请等正在生成的图片取完，旧版的图片暂存在内存里，重启就会丢失。不保证能降级。

升级后有这些变化：

- 登录框默认只有账号登录，不再显示 API 密钥输入框。需要保留时在 `.env` 加上 `CHAT_KEY_LOGIN=true`。站点没有配置任何账号登录时照旧显示，已登录的用户不受影响。
- 用户不能再改模型的对话接口，全部走 `/v1/responses`。以前手动改成 `/v1/chat/completions` 的模型也会改回来，请确认这些模型的渠道支持 Responses。
- 全部聊天请求都会经过本站后端，不再只有图片。请先看[后端](#后端)里的隐私说明。
- `CHAT_IMAGE_RELAY` 已取消，留着也不影响启动，只在日志里提示一次。
- `RELAY_UPSTREAM` 仍然有效，新名称是 `API_UPSTREAM`。两个都填时用 `API_UPSTREAM`。旧名称填错时忽略并在日志提示，不影响启动。
- 后端连不上 New API 时，网站照常运行，由浏览器直连，和旧版一样。后端每分钟重试一次，连上后用户刷新页面即可使用。

建议做两件事：

1. **加上数据卷。** 照新的 [docker-compose.yml](../docker-compose.yml) 补两处 `new-chat-data`。没有数据卷也能用，只是重建容器时，还没取回的回答会丢失。
2. **调整反向代理。** 见下文。不调整也能聊天，但带图片的提问可能被代理以 413 拒绝。

### 从 v0.5.1 升级

同样只需重新拉取镜像并启动，`docker-compose.yml` 和 `.env` 不用改。升级后有这些变化：

- 用户下次打开网页时会看到一次[用户协议](#用户协议)，点「同意并继续」后不再出现。
- 「设置 → 数据」新增[网盘同步](#网盘同步)，默认关闭，由用户自己设置。不想提供时在 `.env` 加上 `CHAT_SYNC=false`。
- 为了让浏览器直接连接用户自己的网盘，网页的 `connect-src` 放宽到任意 HTTPS 地址。设置 `CHAT_SYNC=false` 或 `CHAT_SYNC_CUSTOM=false` 后恢复成原来的范围。

### 后端

后端只收和存。它不解析回答，不执行工具，不保存提问和密钥。

| 请求 | 后端怎么处理 |
|---|---|
| 普通对话、工作任务、生图和改图 | 收完整个响应并加密暂存。浏览器存好后立即删除，生成结束后最长保留 1 小时 |
| 临时聊天的对话、模型列表、用量、搜索、记忆和摘要 | 只转发，不保存，关页即断开 |
| 临时聊天里的生图 | 加密暂存到取走为止 |
| 坚果云和 `CHAT_SYNC_SERVERS` 里的网盘 | 只转发，不保存。内容已在浏览器中加密，网盘账号和应用密码不落盘、不记日志 |
| OAuth、用户自填的其他接口地址、其他网盘 | 不经过后端，由浏览器直接访问 |

加密用的密钥由用户的 API 密钥推导，不落盘。拿到数据文件也读不出内容，换一个密钥也取不到别人的回答。日志只有任务编号、接口路径、状态、大小和耗时。提问和附件仍会到达 New API 及其上游，它们的留存规则以服务方为准。

| 部署情况 | 操作 |
|---|---|
| `CHAT_API_BASE` 为完整地址 | 默认转给这个地址。容器有更近的内网地址时填 `API_UPSTREAM`，例如 `http://new-api:3000`，可带子路径 |
| `CHAT_API_BASE` 留空或以 `/` 开头 | 必须填写 `API_UPSTREAM`，否则由浏览器直连。宿主机上的 New API 要填容器能访问的地址，容器里的 `localhost` 指容器自己 |
| 确认是否接通 | 打开 `/backend/health`，`upstream` 为 `ok` 表示已连上 New API。容器日志也会写明原因 |
| 数据卷 | 挂到 `/data`，目录要允许用户 1000 写入。不可写时改用临时目录并在日志提示。数据不必备份。要删除时先停掉容器，只会丢失还没取回的回答 |
| 容量 | 单个请求或响应至多 100 MB。同时最多 400 个任务，每个密钥 32 个。名额用完时，先清掉密钥无效（401、403）的旧任务。上传停住 30 秒就放弃，不占名额。数据文件至多 2 GB，磁盘快满时拒绝新任务。正在上传的请求合计最多占容器内存的四分之一，限制在 128 MB 到 512 MB 之间 |
| 时限 | 上游 10 分钟没有新内容，或总时长超过 30 分钟就结束，保留已收到的部分并说明原因 |
| 访问控制 | 公开站点按 IP 限流。New API 的令牌启用了 IP 白名单时，核对它的 `TRUSTED_PROXIES`，确保能取得真实 IP |
| 多实例 | 数据文件不能多个容器共用。要跑多个容器时，把同一用户固定到同一个 |
| 重启 | 已收完的回答仍可取回。没收完的保留片段并说明原因，不会自动重新请求 |

反向代理要把整个站点交给容器，并为 `/backend/` 单独设置。Nginx 示例：

```nginx
http2 on;                          # 浏览器对 HTTP/1.1 站点最多同时开 6 条连接
location / {
    proxy_pass http://127.0.0.1:3000;
}
location /backend/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-For $remote_addr;
    client_max_body_size 100m;     # 默认 1 MB，带图片的提问会被拒绝
}
```

`http2 on;` 写在 `server` 里，需要 Nginx 1.25.1 或更高版本，旧版写成 `listen 443 ssl http2;`。允许 GET、POST、PUT 和 DELETE，网盘同步还要用到 MKCOL 和 PROPFIND。保留 `X-Job-State` 响应头，不要缓存 `/backend/`，也不要记录请求头和正文。一次读取最长等 25 秒，常见的 60 秒代理超时不用改。

取回还需要用户浏览器支持本机存储和 Web Locks，并使用原来的密钥。重新打开页面时，如果还有回答没取完，会自动回到那个对话。已锁定或归档的对话需要自己打开。

## 2. 配置 New API

构建时 Vite 将 [public/config.json](../public/config.json) 复制到 `dist/config.json`。发布后可直接编辑服务器上的该文件，刷新页面生效。后续发布请保留部署配置。浏览器会公开读取这份文件，**不要写入令牌或其他密钥**。

| 字段 | 留空时的行为或默认值 | 如何填写 |
| --- | --- | --- |
| `siteName` | `NewChat-ui` | 显示在侧栏顶部、浏览器标题和回答下方的提示里。Docker 变量为 `CHAT_SITE_NAME` |
| `apiBase` | 使用当前页面的源 | New API 根地址，可含路径前缀，末尾不含 `/v1`。同源服务可填以 `/` 开头的路径 |
| `allowApiBaseEdit` | `false` | 允许用户在设置中修改接口根地址，开启 `keyLogin` 后登录框也可修改。Docker 使用 `CHAT_ALLOW_API_BASE_EDIT=true` |
| `keyLogin` | `false` | 在登录框显示 API 密钥登录。没有配置账号登录时始终显示，否则无法登录。Docker 使用 `CHAT_KEY_LOGIN=true` |
| `loginUrl` | `apiBase` | 普通登录使用的 New API 主页地址，可单独指定 |
| `loginLabel` | `使用 New API 登录` | 登录弹窗第一个按钮的文字。本机在 `config.yml` 中填写 `loginLabel`，Docker 使用 `CHAT_LOGIN_LABEL` |
| `oauthEnabled` | `false` | 二开版 New API 已启用 OAuth 授权服务器时设为 `true` |
| `oauthOnPreset` | `false` | 开启 OAuth 后，收到有效的 `#key={key}&url={address}` 时先在后台尝试授权一次。Docker 变量为 `CHAT_OAUTH_ON_PRESET` |
| `oauthBase` | `apiBase` | OAuth 服务根地址，可与聊天接口、聊天网页同址，可带路径前缀 |
| `oauthClientId` | 空 | 开启 OAuth 时必填，使用公共客户端的 Client ID |
| `consoleUrl` | 隐藏充值链接 | 该实例的额度管理或充值页 |
| `appUrl` | 隐藏大文件提示中的链接 | app 下载或介绍页，Docker 变量为 `CHAT_APP_URL` |
| `maxFileMB` | `20` | 单个原件上限，Docker 变量为 `CHAT_MAX_FILE_MB` |
| `maxQuestionMB` | `50` | 一次提问中手动添加的全部附件上限，Docker 变量为 `CHAT_MAX_QUESTION_MB` |
| `maxStorageMB` | `500` | 每个账号在当前浏览器保存的原件总量，Docker 变量为 `CHAT_MAX_STORAGE_MB` |
| `defaultModel` | 选择返回的第一个可用模型 | 填写模型 ID。用户上次选中的可用模型优先 |
| `visionModels` | 空数组 | 留空时为全部对话模型开启图片输入。指定列表时为列出的 ID、GPT-4o、GPT-4.1 及更高版本默认开启。可在编辑模型时逐个修改 |
| `features.dictation` | `false` | 开启中文语音输入，Docker 变量为 `CHAT_DICTATION` |
| `features.voiceMode` | `false` | 显示禁用的语音模式按钮，Docker 变量为 `CHAT_VOICE_MODE` |
| `features.readAloud` | `false` | 开启助手回答朗读，Docker 变量为 `CHAT_READ_ALOUD` |
| `features.pages` | `true` | 允许使用本机页面编辑器，用户可在通用设置关闭。页面随 JSON 备份导出。Docker 变量为 `CHAT_PAGES` |
| `features.schedule` | `true` | 允许用户为对话设置定时检查，仅在页面打开时运行，需浏览器支持 Web Locks。退出登录暂停自动运行并保留配置。删除对话或清空本机记录时移除相应检查，定时配置不随备份导出。Docker 变量为 `CHAT_SCHEDULE` |
| `features.runCode` | `true` | 允许在浏览器中隔离运行 JavaScript、Python 片段。Docker 变量为 `CHAT_RUN_CODE` |
| `features.imagePreview` | `true` | 允许生成和编辑图片时显示中间帧。个人可在「设置 → 通用 → 生成时预览图像」关闭。全站关闭用 `CHAT_IMAGE_PREVIEW=false`，不影响取回 |
| `features.widgets` | `true` | 显示结构化图表，在隔离框架中运行回答里的交互小工具。用户可在「设置 → 通用」关闭，关闭后只显示代码。Docker 变量为 `CHAT_WIDGETS` |
| `features.autoOpen` | `true` | 桌面上当前会话的任务成功完成后，自动打开第一个成果。用户可在「设置 → 通用」关闭。Docker 变量为 `CHAT_AUTO_OPEN` |
| `features.memory` | `true` | 允许用户在「设置 → 通用」或「设置 → 个性化」开启记忆。用户默认关闭。开启后每轮成功的非临时、非锁定对话会额外调用一次模型，记忆保存到本机并随后续提问发送。Docker 变量为 `CHAT_MEMORY` |
| `features.summary` | `true` | 允许用户在「设置 → 通用」开启对话摘要。用户默认关闭，每次点击「生成摘要」或「刷新」额外调用一次当前模型。Docker 变量为 `CHAT_SUMMARY` |
| `features.statusAsk` | `true` | 允许在「设置 → 通用」开启进度询问，用户默认关闭。任务进行中每次点击「询问进度」额外请求一次模型，仅发送阶段、步骤状态和数量。Docker 变量为 `CHAT_STATUS_ASK` |
| `features.suggestions` | `true` | 允许用户在「设置 → 通用」开启追问建议。用户默认关闭，开启后每轮成功回答会额外调用一次模型。Docker 变量为 `CHAT_SUGGESTIONS` |
| `features.notify` | `true` | 允许浏览器通知，用户在通用设置中授权后才会弹出，Docker 变量为 `CHAT_NOTIFY` |
| `features.unified` | `true` | 聊天与工作合并。关闭后用加号手动切换，Docker 变量为 `CHAT_UNIFIED` |
| `features.work` | `true` | 提供工作模式，Docker 变量为 `CHAT_WORK_MODE`。关闭后全站不再显示入口和设置项 |
| `features.code` | `true` | 提供编程模式，Docker 变量为 `CHAT_CODE_MODE` |
| `features.agents` | `true` | 允许工作和编程模式分派子智能体，Docker 变量为 `CHAT_AGENTS` |
| `features.office` | `true` | 允许导出 DOCX、XLSX、PPTX，Docker 变量为 `CHAT_OFFICE_EXPORT` |
| `quotaPerUnit` | `500000` | 与实例中的单位额度一致，必须为正数 |
| `quotaDisplayType` | `USD` | 可选 `USD` 或 `CNY` |
| `usdExchangeRate` | `1` | 以人民币显示时采用的换算率 |
| `cleanupLegacyWorker` | `false` | 仅在确认需注销本站旧版 `/serviceWorker.js` 注册时开启 |
| `svgModel` | 空 | 渠道要求指定 SVG 编写模型时填写，Docker 对应 CHAT_SVG_MODEL。留空时省略 svg 参数。按第四版核对记录，JSON 转发此字段需 New API v1.0.0-rc.49 或以上。图像请求的代理超时应至少为 10 分钟。 |
| `imageModel` | `gpt-image-2.6-flare` | 图像生成和编辑共用的模型 ID，Docker 可用 `CHAT_IMAGE_MODEL` 覆盖 |
| `pdfModels` | `[]` | 预留的 PDF 直读模型 ID 数组。当前隐藏直读开关。Docker 变量 `CHAT_PDF_MODELS` 用英文逗号分隔 |
| `maxPdfMB` | `10` | 单份 PDF 直读的大小上限，正数，单位 MB。Docker 变量为 `CHAT_MAX_PDF_MB` |
| `maxPdfPages` | `50` | 单份 PDF 直读的页数上限，正整数。Docker 变量为 `CHAT_MAX_PDF_PAGES` |
| `maxScanPages` | `10` | 无文字层的 PDF 从首页起转为图片的页数上限，正整数。Docker 变量为 `CHAT_MAX_SCAN_PAGES` |
| `maxDocumentChars` | `400000` | 每个文件提取文字的上限（字符数），超过才截取，正整数。Docker 变量为 `CHAT_MAX_DOCUMENT_CHARS` |

上表的 `features` 是站点许可。静态站点修改发布目录的 `config.json`，Docker 用对应公开环境变量覆盖，本机开发配置参照 [config.example.yml](../config.example.yml)。设为 `false` 后用户不能自行启用。站点允许追问建议、对话摘要、记忆或进度询问时，用户仍需分别开启，额外调用会消耗额度。

地址字段接受 HTTPS 完整地址或本站绝对路径。本机调试还可使用回环地址的 HTTP 服务。不要包含用户名、密码、查询串或片段。配置加载或校验失败时，页面停止登录并提示检查配置。

### 图像渠道与参数

普通聊天保留原来的图像工具。启用工作模式后，「＋ → 创建图像」会持续用于当前对话。使用支持函数调用的对话模型，并给当前令牌开放图像模型的生成和编辑路径。账户可在「设置 → 模型」覆盖图像模型，清空后恢复站点配置。用户停用图像生成时，生成和编辑都会停用。

| 场景 | 渠道和代理要求 |
|---|---|
| 生成、改图与合成 | 每次生成发一份 JSON。改图发 multipart，单张文件字段为 `image`，多张按顺序重复 `image[]`，主图在前，最多 16 张。框选附带 `mask`。SVG 与 GIF 参考图先在浏览器转成 PNG，动图只取第一帧 |
| SVG | 请求 `output_format=svg`。仅在渠道要求时设置 `svgModel`，生成请求发送 `svg.model`，改图表单发送 `svg[model]`。根据项目的版本核对记录，New API v1.0.0-rc.40 到 rc.53 可转发 `output_format`，JSON 中的 `svg` 从 rc.49 起支持。部署时另核对所用分支的表单透传、上游授权及实际返回格式 |
| GIF | 请求 `output_format=gif`，另传 `frame_count` 和 `frame_duration_ms`，默认为 9 帧、每帧 200 毫秒。支持配置 2 至 16 帧和 20 至 2000 毫秒，步进 10 毫秒。渠道须开放相应权限。高分辨率与高帧数组合可能超过上游像素限制 |
| 中间预览 | 一般图片默认发送 `stream=true` 和 `partial_images=2`。接受 JSON 或 SSE，只有最终图入库。SVG 和 GIF 不使用流式参数。代理应及时转发事件，避免响应缓冲。流式请求被 HTTP 400 或 422 拒绝时，在预算内去掉这两个字段再试一次，成功后本次登录内对此模型停用预览 |
| 请求和费用 | 生图模式每问最多 8 张、12 次图像请求，同时最多 3 次。重试计入请求数。支持看图的模型会接收缩略图。用量统计按请求和模型分别记录，预览、SVG、GIF 和额外调用的实际价格以服务方为准 |

[OpenAI 图像指南](https://developers.openai.com/api/docs/guides/image-generation)说明了两类接口的参数。模型别名和 New API 分组并不能保证渠道支持。New API 的前置代理须允许图像接口等待 10 分钟。网络中断或超时后，先查看原对话和上游计费状态，再决定是否重画。

### 本机文件与备份

上传和存储上限都填写正数，1 MB 按 1,048,576 字节计算。单个文件和单次提问按压缩或提取前的大小检查，同一文件重复添加也计入当次合计。项目文件单独添加，受单文件和账号上限约束。账号空间同时统计经 SHA-256 去重的原件、成果各版本和代码修改建议。对话文字、处理后的图片和浏览器其他数据也会占用实际磁盘空间。降低上限不会主动删除已有文件。

普通对话添加附件后保存原件，项目文件随项目保存。临时聊天不保存原件。每份文档的文字提取上限由 `maxDocumentChars` 指定，仓库配置为 400,000 个字符。浏览器允许时，首次写入会申请持久保存。用户清除站点数据、浏览器回收空间或更换设备，都可能使原件不可用。

当前 Responses 和 Chat Completions 均保留站点初值与已有的模型偏好，有文字层的 PDF 发送提取的文字。后续若接入整份文件传输，启用直读且支持图片的模型会收到整份 PDF，包括未出现在正文中的图片和页面。临时聊天、项目常驻资料、没有原件或超过直读上限的文字文档只发提取的文字。整次请求中，含历史消息的 PDF 原件按 Base64 编码后的字节数合计，超过 `maxQuestionMB` 时优先保留最近的原件。上线前请确认渠道接受文件输入和相应的请求体积，再填写 `pdfModels`。

整份没有文字层的对话附件优先直读。不能直读但支持图片时，浏览器将前若干页转成每页长边 1600 像素的图片，压缩后发送，可能增加用量。每份扫描件按原件和压缩页总大小中较大的一项计入提问上限。扫描页会作为处理后的图片进入对话备份。请保留构建输出中的 PDF 工作线程、字符映射和 `.wasm` 文件。部分黑白扫描件和 JPEG 2000 图片需要浏览器允许 PDF 工作线程执行 WebAssembly，使用严格 CSP 的站点需单独验证。

从「设置 → 数据」点击资料库可查看已用空间、下载和删除原件。删除原件会保留对话和项目里已有的文字、处理后的图片。删除最后一个引用它的对话或项目时，原件随之清理。清空本机记录会清空当前账号的原件。

导出全部对话包含对话分支、项目、处理后的附件、任务的公开记录、成果版本及审查决定。导入将任务重建为可读记录，审批不会生效，工具不会运行。勾选「包含原始文件」可将对话和项目引用的原件一并放入 JSON，原件按 Base64 编码，体积约增加三分之一。导入仍兼容旧版备份，按本站单文件和账号上限校验原件，追加时与已有原件去重。浏览器处理整份 JSON 需要足够的内存，建议为重要文献另存一份原件。

### 可选的语音功能

在站点 `config.json` 的顶层设置 `features`。下面的示例启用输入和朗读，保留语音模式的默认值。

```json
{
  "features": {
    "dictation": true,
    "voiceMode": false,
    "readAloud": true
  }
}
```

三个字段都使用 JSON 布尔值，省略的字段按 `false` 处理。工作、编程、子智能体和办公导出四项默认开启，用法相同，省略时按 `true` 处理。静态站点保存后刷新页面。开发时在 `config.yml` 中修改 `features` 下的同名字段并重启开发服务器。Docker 中可逐项设置 `CHAT_DICTATION=true`、`CHAT_VOICE_MODE=true` 或 `CHAT_READ_ALOUD=true`。留空的变量沿用站点配置，显式填写 `false` 可关闭某一项。

- 空输入框中的麦克风使用浏览器的语音识别，下一次听写跟随界面语言使用普通话或美式英语。按需授权麦克风，停止后可修改草稿并手动发送。
- 助手消息下的喇叭调用浏览器的语音合成，点击停止可结束朗读。浏览器不支持对应能力时隐藏该按钮。关闭功能时不注册对应的适配器。
- 识别与朗读由浏览器提供。语音数据的处理方式取决于浏览器和系统使用的服务，启用前请确认符合站点的数据处理要求。
- 语音模式还没有实时通话后端。将 `voiceMode` 设为 `true` 只会显示禁用按钮和「暂未开放」提示。

### 登录与更换密钥

访客点击右上角「登录」、输入框右侧的「选择模型」或发送问题时，先打开登录弹窗。弹窗第一个按钮的文字由 `loginLabel` 设置，默认「使用 New API 登录」。开启 OAuth 时，这个按钮进入授权页。未开启时打开 `loginUrl`，留空时使用 `apiBase` 并保留路径前缀。未开启 OAuth 且登录地址指向聊天首页时，弹窗只保留密钥表单。

默认只有这个按钮。站点开启 `keyLogin`（Docker 为 `CHAT_KEY_LOGIN=true`）后，按钮下方隔着「或」显示 API 密钥登录：输入以 `sk-` 开头的密钥，点击「使用 API 密钥登录」。接口地址由站点指定时弹窗不显示地址，开启 `allowApiBaseEdit` 后才出现地址输入框。密钥或地址为空时拒绝提交并提示。浏览器向接口请求模型列表，验证通过后在本机保存密钥。已登录用户在侧栏底部的账户菜单中打开「设置 → 账户」，点击「更换 API 密钥」展开输入框，输入新密钥后点击「验证并更换」，点「取消」收起。输入框默认收起，避免 OAuth 用户误改。更换后，对话和模型偏好随密钥切换，换回原密钥可以继续查看原记录。「退出登录」会清除本机保存的当前密钥。

### 自定义接口和本机设置

开发时在 `config.yml` 设置 `allowApiBaseEdit: true` 后重启开发服务器。Docker 使用 `CHAT_ALLOW_API_BASE_EDIT=true`。静态部署把 `config.json` 的 `allowApiBaseEdit` 设为 `true`。默认关闭，关闭后只显示站点指定的接口地址，并忽略已保存的自定义登录。

打开「设置 → 账户」，填写可信的接口根地址和对应的 API 密钥，点击「验证并更换」。根地址应为完整的 HTTPS 地址，本机开发可使用 HTTP 回环地址。末尾不要加 `/v1`。旧 API 密钥不会自动发送到新地址，验证失败时原会话仍可用。「恢复默认」会填入站点地址，验证通过才切换。聊天预设和 OAuth 登录始终使用部署配置里的 `apiBase`。若部署设置了 CSP，请将可信接口的源加入 `connect-src` 并确认接口允许跨域访问。自定义接口沿用站点的额度换算参数，隐藏原站充值链接。

- **对话接口**固定为 `POST /v1/responses`，用户不能修改。请确认反向代理支持该路径、流式输出和跨域请求，渠道也支持 Responses。
- **模型能力**可逐个设置。思考强度依次为轻度、中、高、极高和 Ultra，旧值 `auto` 按默认轻度处理。Ultra 需要逐模型勾选。模型具备相应能力时，请求携带 `reasoning.effort` 并请求摘要。本机按请求使用的文本或图像模型分别统计用量。接口未返回用量时只记请求次数，计费以 New API 控制台为准。模型可自动调用网页搜索、图像生成与编辑、本机工具，也可从加号菜单指定本次必用的工具。实际支持的档位、摘要和工具由渠道决定。搜索、生图和多轮工具调用可能额外计费。本机工具只处理计算和字数统计，结果会回传给模型。
- **压缩长对话**用 OpenAI 官方的压缩，只支持 OpenAI 模型，渠道的上游也要支持。New API 需要保留默认的「渠道亲和性」规则 `codex cli trace`，它负责传递压缩声明，并让同一对话固定使用一个渠道。关掉它或上游不支持时，压缩会失败并显示原因，普通聊天不受影响。
- **图像接口**　有后端且使用站点配置的地址时经后端转发，其余情况由浏览器直接访问 `apiBase` 下的生成、编辑路径。详见[图像渠道与参数](#图像渠道与参数)。
- **图片保存**优先读取 `data[0].b64_json`。若渠道只返回 HTTPS 地址，浏览器会单独下载，不携带密钥。请让图片服务器允许本站跨域读取，并把可信的图片来源加入 CSP 的 `connect-src` 和 `img-src`。下载失败时只在本次登录的当前页面预览，刷新后仅保留未保存提示。
- **数据留存**由部署方核对 New API 和上游的日志与存储设置。前端请求携带 `store: false`，每次从本机组装上下文。临时聊天只在页面内存中使用，关闭后不进入本机历史或备份。本轮获准使用的项目指令和文件正文会占用上下文和额度，锁定对话不附带项目资料和记忆。删除项目会保留原对话。
- **模型列表**按接口和 API 密钥隔离保存在 `localStorage`。首次获取或验证 API 密钥后保存，刷新页面优先使用本机列表。「设置 → 模型」显示本机列表和默认模型。「刷新模型列表」重新请求接口。可按厂商或单个模型添加与移除，修改名称和图片能力，或点加号手动输入模型 ID。列表为空或请求失败时请检查 API 密钥和分组。取回空列表或请求失败不会覆盖原缓存，401 仍会结束当前登录。
- **模型过滤**在「设置 → 模型」中调整。GPT 最低版本默认为 6.0，旧版保存的默认值 5.6 会自动升级为 6.0，可选列表中的其他版本或「不限」。关闭「隐藏审核和预留模型」可显示 `codex-auto-review`、`gpt-reserve` 及其变体。规则也适用于已缓存和重新获取的模型，修改后立即生效，不影响逐个添加、移除和编辑的结果。
- 在**设置 → 数据**中可以把当前对话导出为 Markdown，或把当前账号的项目和对话导出为 JSON。备份含项目指令、分支、思考摘要、处理后的图片和提取的文档正文，请妥善保管。导入本站 JSON 备份会追加项目和对话，重复导入会产生副本。请先核对并保存导入的项目，再使用其中的指令和文件。清空本机对话记录需再次确认。确认后会删除当前账号在此浏览器中的全部对话、页面、定时检查、项目、附件、记忆和用量记录，保留模型和偏好。

### 网盘同步

对话、文件和项目只保存在用户的浏览器里，云端不存储。需要在多台设备间同步的用户，可以在「设置 → 数据 → 同步」接上自己的网盘。同步默认关闭，不设置就不会发出任何同步请求。

**会同步**　对话和全部分支、标题、置顶、归档、图片、处理后的附件、成果、项目、页面和记忆。原始文件默认不同步，用户可以打开。
**不会同步**　API 密钥、登录信息、网盘账号、同步密码、临时聊天、PIN、用量、定时检查和界面偏好。

内容先在浏览器中压缩并加密，再上传到网盘的 `NewChat-ui` 文件夹。加密用的主密钥由用户自己设的同步密码保护，同步密码不保存在任何地方。忘记后无法找回，网盘里的数据也打不开，本机记录不受影响。这时可以在网盘里删掉 `NewChat-ui` 文件夹，再重新设置。

同步的时机是打开网页、切回网页、回答保存 30 秒后，以及点「立即同步」。两台设备在同一个对话里各问了一句时，两句都保留，显示为两个版本。一个网盘只放一份同步数据，两个账号接上同一个网盘时，它们的记录会合在一起。

| 变量 | 默认 | 含义 |
|---|---|---|
| `CHAT_SYNC` | `true` | 是否提供同步 |
| `CHAT_SYNC_CUSTOM` | `true` | 允许浏览器直接连接用户填写的网盘地址。打开后 `connect-src` 放宽到任意 HTTPS 地址 |
| `CHAT_SYNC_SERVERS` | 空 | 允许经本站转发的其他网盘，写成 `名称=地址`，多个用逗号隔开。只在网盘不能设置跨域时需要，例如单位网盘 |

没有后端的静态站点在 `config.json` 里设置 `sync` 和 `syncCustom`，不能转发，所以没有坚果云这一项。

下面是各网盘的设置步骤，用户照着做即可。

#### 坚果云

1. 登录坚果云网页版，打开「账户信息 → 安全选项 → 第三方应用管理」，添加应用并生成密码。
2. 在本站选「坚果云」，网盘账号填坚果云的登录邮箱，应用密码填刚才生成的密码。

坚果云不允许网页直接连接，数据经本站转发，只转发加密后的内容，不保存。官方说明免费版每 30 分钟最多 600 次请求，单个文件不超过 500 MB。第三方资料称免费版每月上传 1 GB、下载 3 GB，以坚果云的说明为准。

#### Nextcloud

1. 管理员安装 [WebAppPassword](https://github.com/digital-blueprint/webapppassword) 插件，在它的设置里把本站地址加入允许的来源，例如 `https://chat.example.com`。Nextcloud 自身不能设置跨域。
2. 用户在 Nextcloud 的「设置 → 安全」里新建应用密码。
3. 在本站选「Nextcloud」，地址填 `https://网盘域名/remote.php/dav/files/用户名/`，再填账号和应用密码。

#### OpenList

1. 管理员在 OpenList 的 `config.json` 里把 `cors` 改成下面这样，再重启。默认的 `"*"` 按浏览器标准不包含 `Authorization`，要逐个列出。

   ```json
   "cors": {
     "allow_origins": ["https://chat.example.com"],
     "allow_methods": ["GET", "PUT", "DELETE", "MKCOL", "PROPFIND", "OPTIONS"],
     "allow_headers": ["Authorization", "Content-Type", "Depth"]
   }
   ```

2. 给用户打开「WebDAV 读取」和「WebDAV 管理」，以及创建目录、上传和删除的权限。
3. 把所用存储的「WebDAV 策略」设为「本地代理」。用 302 重定向时，下载会转到别的网站，网页读不到内容。
4. 在本站选「OpenList」，地址填 `https://域名/dav/`，可以在后面加上要存放的目录，再填账号和密码。

#### 其他 WebDAV

要求网盘使用 HTTPS，支持 GET、PUT、DELETE、MKCOL 和 PROPFIND，并允许本站跨域。请求头要允许 `Authorization`、`Content-Type` 和 `Depth`，预检请求不能要求登录。Nginx 可以这样加：

```nginx
add_header Access-Control-Allow-Origin "https://chat.example.com" always;
add_header Access-Control-Allow-Methods "GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS" always;
add_header Access-Control-Allow-Headers "Authorization, Content-Type, Depth" always;
add_header Access-Control-Expose-Headers "ETag, Retry-After" always;
if ($request_method = OPTIONS) { return 204; }
```

网盘不方便设置跨域时，部署方可以把它加进 `CHAT_SYNC_SERVERS`，改由本站转发。

### 用户协议

随项目提供一份通用模板，只说明数据保存、同步、AI 内容、合法使用和免责等边界。用户首次使用时确认一次，在「设置 → 关于」里随时可以查看。

有自己的协议时，用 `CHAT_TERMS_URL` 填写链接，页面会改为打开这个链接。更换链接后，用户会再确认一次。

### 可选的 OAuth 授权登录

仅适用于提供以下授权服务器接口的 New API。Docker Compose 使用以下公开变量。本机开发见[本机开发](#本机开发)，静态部署使用上表中的配置字段。

```dotenv
CHAT_API_BASE=https://api.example.com
CHAT_LOGIN_URL=
CHAT_OAUTH_ENABLED=true
CHAT_OAUTH_BASE=
CHAT_OAUTH_CLIENT_ID=your-public-client-id
```

设置 `CHAT_API_BASE` 后，`CHAT_LOGIN_URL` 和 `CHAT_OAUTH_BASE` 各自默认使用它，单独填写只影响对应地址。显式留空也会覆盖 `public/config.json` 中对应的旧地址。三个地址变量都未设置时，沿用文件配置。

1. 在 New API 的「OAuth 授权服务器」启用公共客户端和 PKCE，允许 `openid profile email balance:read tokens:read`。客户端密钥留空。无需申请 `offline_access`、`usage:read` 或 `tokens:write`。旧版只申请了读取令牌的权限，升级后请退出并重新授权一次。
2. 在「重定向 URI」中为每个聊天站点单独添加一行。填写完整的聊天页源加 `/oauth/callback`，例如 `http://localhost:5173/oauth/callback` 或 `https://chat.example.com/oauth/callback`。协议、主机名、端口和路径必须与浏览器实际访问地址一致。保留其他客户端的回调地址。
3. 聊天站点需让 `/auto_login` 和 `/oauth/callback` 都回退到 `index.html`。`oauthBase` 提供授权页 `/oauth2/auth`、换码接口 `POST /oauth2/token` 以及下表的查询接口。聊天页向 `apiBase` 请求模型列表，验证密钥后登录。没有可用密钥时，先在控制台创建令牌。
4. OAuth 登录后自动读取一次余额。聊天令牌仅提供自身额度时，用户余额通过 `balance:read` 获取，无需给聊天密钥额外授权。打开菜单、发送消息和切换会话不重复查询。设 `CHAT_OAUTH_ENABLED=false` 可恢复普通登录。

在门户或控制台添加登录链接时，将下方域名替换为聊天站点域名。链接无需携带密钥或参数，OAuth 客户端仍只登记 `/oauth/callback` 作为本站回调路径。

```html
<a href="https://chat.example.com/auto_login">打开聊天</a>
```

启用 OAuth 后，访客点击链接会直接进入授权流程，授权服务仍可能要求登录或确认。用户取消授权后回到首页，刷新不会重试。未启用 OAuth 时链接直接打开首页 `/`，不会跳转到 `loginUrl`。已有登录的用户会保留当前账号。此入口与 `CHAT_OAUTH_ON_PRESET` 无关。

| 读取内容 | 授权服务接口 | 所需权限 |
|---|---|---|
| 聊天密钥 | `GET /api/v1/oauth/tokens` | `tokens:read` |
| 用户 ID、用户名和已绑定邮箱 | 换码返回的 ID 令牌，通过 `GET /oauth2/jwks` 获取公钥验签。未返回 ID 令牌时使用 `GET /oauth2/userinfo` | `openid profile email`。读取公钥无需凭据 |
| 用户余额 | `GET /api/v1/oauth/balance`，仅在聊天接口未提供用户余额且本页授权仍有效时调用 | `balance:read` |

跨域部署时，授权服务需允许聊天站点的源访问这些接口。带 `Authorization` 的请求要允许 `OPTIONS` 预检，并在 `Access-Control-Allow-Headers` 中明确列出 `Authorization`。若能登录却查不到用户余额，请单独检查 `/api/v1/oauth/balance` 的跨域配置。路由、预检和测试步骤见[OAuth 余额跨域读取说明](OAUTH-BALANCE.md)。若缺少个人资料，请检查公钥接口和 New API 的服务地址，签发方需与授权根地址、其源或配置的聊天接口根地址一致。

侧栏账户行展示用户名和用户余额。「个人资料」展示用户名、用户 ID 和邮箱，未绑定的邮箱显示「未提供」。资料仅在当前标签页暂存，退出或改用手填密钥后清除。OAuth 访问令牌只在当前页面内存中使用，刷新后失效。模型、对话和 `GET /api/usage/token/` 仍由 `apiBase` 提供，令牌额度只在「设置 → 账户」显示，和账户余额分列。刷新页面后若用量接口未附带账户金额，账户行显示「授权登录后可查看余额」，下次 OAuth 登录时自动获取。

#### OAuth 多密钥选择

聊天页先验证上次手选的密钥。未选过或已不可用时，每批最多用三把密钥查询 `GET /v1/models`。按可对话的模型 ID 判断，优先只有 GPT 系列的列表，其次是包含 GPT 的混合列表，最后是其他非空列表。同级按授权服务返回顺序选择。遇到纯 GPT 列表后不再发起下一批。校验失败或没有对话模型的密钥会跳过。

在「设置 → 账户 → 当前密钥」查看尾号、模型类型和数量。切换会重新验证，成功后更新模型和额度，失败时保留当前会话。默认只保存当前密钥，其余留在页面内存。刷新后可重新授权获取。私人设备可开启「在此设备记住全部密钥」，将本次授权返回的密钥保存在浏览器的 `localStorage` 中。关闭时删除多存的密钥。退出登录、当前密钥失效或改用手动登录后清除已保存的授权密钥。手选偏好只记录密钥摘要。

同一接口、授权服务、客户端和已验证用户 ID 共享本机对话、项目和附件。首次识别旧密钥时，将其旧目录复制到 OAuth 账号一次，原记录保留给手动登录。清空 OAuth 记录不会删除手动登录的原件，也不会在下次登录时重新复制。迁移期间可能需要额外的本机空间。未取得用户 ID 时仍按密钥隔离。

### 聊天预设

把本站公开访问地址填入 New API 的聊天预设，在地址末尾追加以下片段。保留花括号中的占位符。

```text
#key={key}&url={address}
```

控制台应将 `{key}` 替换为完整令牌，将 `{address}` 替换为 URL 编码后的 New API 根地址。解码后的地址必须与部署配置中的 `apiBase` 完全一致，包括路径前缀，末尾不加斜杠。客户端只用片段中的地址核对配置。令牌不进入查询参数。

从控制台的聊天预设打开本站即可登录。未登录时用户输入的问题会在跳转前保存在当前标签页，回到同一站点后恢复，等待用户确认发送。

如需优先使用已有的 OAuth 登录态，启用 OAuth 后在 Docker Compose 设置 `CHAT_OAUTH_ON_PRESET=true`，本机开发设置 `oauthOnPreset: true`，静态站点设置 `"oauthOnPreset": true`。仅开启这个开关、没有启用 OAuth 时，仍直接使用预设。旧版 `#/?settings=…` 链接和手动填写密钥的流程保持原样。

网页先移除片段并校验地址，再通过隐藏的内嵌页发起一次 `prompt=none` 授权。整个尝试最多等待 5 秒。授权成功时使用同一套多密钥选择和记录共享规则。原预设密钥只在当前页内存中等待，不会传给授权服务。

需要重新登录或确认授权、浏览器限制跨站登录态、授权页禁止内嵌、换码或密钥验证失败、超时等情况都会自动使用原预设。普通刷新不会再次尝试。授权服务器需要允许聊天站点嵌入授权页。若聊天页本身在控制台中，还要允许外层控制台的源。需交互授权时仍可通过「登录」手动完成。

## 3. 发布静态文件

1. 将 `dist/` 的全部内容发布到站点根目录，包括 `index.html`、`config.json`、`widget.html`、`runner.html`、`assets/` 和 `pyodide/`。保留 PDF 工作线程、字符映射和公式字体的文件名与目录结构。
2. 使用 HTTPS。若聊天页和 New API 同源，请确保服务器将接口请求交给已有的 New API 服务，避免这些请求落到静态页面的 SPA 回退规则。跨域时，由 New API 允许聊天页的源、`GET`、`POST`、预检请求，以及 `Authorization`、`Content-Type`、`session-id` 和 `x-codex-beta-features` 请求头，后两个用于压缩长对话。
3. 使用 [Nginx 模板](../deploy/nginx.conf) 时，将 `<CHAT_HOST>`、`<CERTIFICATE>`、`<PRIVATE_KEY>` 和 `<WEB_ROOT>` 分别换成站点主机名、证书链路径、私钥路径和发布目录。将模板放在 `http` 块中。若已有站点配置，可合入对应的响应头和静态资源规则。
4. 模板的 CSP 只允许同源嵌入。`connect-src` 里的 `https:` 供用户直接连接自己的网盘，同时也放行了跨域的聊天 API 和授权服务器。不提供[网盘同步](#网盘同步)时，在 `config.json` 里关闭 `syncCustom` 并去掉这个 `https:`，改为逐个加上聊天 API 和授权服务器的源。开启预设授权时，在 `frame-src 'self'` 后加上授权服务器的源。控制台需要嵌入聊天页时，在主页面、`/widget.html` 和 `/runner.html` 三处 `frame-ancestors 'self'` 后都加上控制台的源。只填写协议、主机和必要的端口。保留 `worker-src 'self'` 供 PDF 解析使用。两个沙箱入口的策略见下文，不能套用主页面的响应头。
5. 检查配置并重载 Nginx。后续发布请保留上一版文件，回退时一并恢复静态资源、站点配置和控制台预设。

```sh
sudo nginx -t && sudo nginx -s reload
```

### 同站文件与缓存

- 构建从 npm 安装的 Pyodide 314.0.8 复制 `pyodide.mjs`、`pyodide.asm.mjs`、`pyodide.asm.wasm`、`python_stdlib.zip` 和 `pyodide-lock.json` 至 `/pyodide/`，合计 13,530,536 字节（未压缩）。仅运行 Python 时按需从本站加载。这五个文件与页面一起发布，不接入外站脚本或 CDN。确认 `.mjs` 返回 JavaScript 类型，`.wasm` 返回 `application/wasm`。
- 静态模板和容器对首页、公开配置、两个沙箱入口、`/pyodide/` 和 `/serviceWorker.js` 使用 `no-store`。带哈希的 `/assets/` 可缓存一年。更新时保留仍被旧页面引用的资源。缺失脚本和静态文件必须返回 404，不能回落到首页。

## 4. 验收

| 场景 | 检查项 |
| --- | --- |
| 静态资源 | 首页和配置文件不缓存。带哈希的静态资源长缓存，站点图标缓存一天，缺失资源返回 404。`.mjs` 为 JavaScript，`.bcmap` 为二进制 |
| 登录 | 从聊天预设进入后登录片段消失。刷新后仍可使用。若配置了登录入口，检查草稿恢复和过期后重新登录 |
| 对话与账户 | 切换模型、检查流式回答、上传图片和文档，核对余额换算。确认未设置充值页时没有充值链接 |
| 后端 | `/backend/health` 的 `upstream` 为 `ok`。浏览器的聊天请求都发往 `/backend/`，没有直接访问 New API。生成到一半时关掉网页，稍后重开，回答完整且只有一份，New API 只记一次用量 |
| 图片 | 测试生成、合成、选区编辑、SVG 和 GIF、关闭预览、关页后取回和停止，再核对用量和代理日志策略 |
| 语音 | 默认没有语音入口。启用后在支持的浏览器上检查听写草稿和朗读停止，语音模式始终不可用 |
| 同步 | 在两个浏览器里接上同一个网盘，各发一条消息后互相能看到。网盘的 `NewChat-ui` 文件夹里只有无法阅读的文件。停用后本机记录还在 |
| 记录 | 重载后可以打开历史。手动换密钥或 API 地址后记录隔离。同一已验证 OAuth 账号切换密钥仍可阅读旧记录，恢复任务需用原密钥。退出时可清除本机记录 |
| 界面 | 在桌面和手机测试主题、侧栏、输入法和附件预览。启用嵌入时，再从控制台内检查一次 |
| 工作与编程 | 两种协议分别检查工具兼容性、分工、暂停与停止、真实渠道额度变化、断流后确认恢复，以及只接受一个文件的下载结果 |
| 本机功能 | 核对多标签页锁定、搜索、记忆、页面导出、定时检查、离线文件及代码隔离。选择可丢弃的测试目录核实冲突文件不会覆盖 |
| 文件 | 打开导出的文件，核对打印分页、表格日期与空值、图片和演示稿字体 |

## 5. 任务运行条件

工作和编程共用已有的对话接口。发布静态目录或单个聊天容器即可。多步任务由浏览器执行。有后端时，关页后后端会收完当前这一轮，用户回来后任务自动接着做，不会在关页期间把后面的步骤做完。部分渠道不支持自定义工具调用，出现报错时请保留 HTTP 状态和脱敏原因，核对所选模型、渠道及接口。合并时轻度为普通聊天，支持推理和工具的模型从中档起进入工作，Ultra 允许主动分工。明确选择的编程模式优先。关闭「聊天与工作合并」可恢复手动切换，不自动切换密钥或协议。每个子任务独立请求模型，计入同一密钥用量。

保持 HTTPS 和原有响应头。确认浏览器支持 IndexedDB 和 Web Locks。持久化不可用时请保留当前页并下载重要成果。缺少 Web Locks 时仍可查看记录，但无法排他恢复。没有后端时，页面冻结、断网或关闭可能丢失最后尚未写入的内容，恢复需要用户确认并可能再次消耗额度。有后端时，有待核对的操作、等待授权或用户已在做别的事，也要由用户点击继续。临时聊天关闭后无法恢复。

定时检查只在页面开着、登录可用且支持 Web Locks 时执行。多页按账号协调，错过的检查只计数，不补发。锁定对话排除在自动执行之外。定时运行会消耗额度，关闭页面或切到后台时不能保证准时执行。

主页面保留 `script-src 'self' 'wasm-unsafe-eval'`、`worker-src 'self'` 和 `frame-src 'self'`，不必开放普通 `'unsafe-eval'` 或内联脚本。静态 Nginx 和 Docker 均为 `/widget.html` 和 `/runner.html` 设置独立 CSP。两页使用 `default-src 'none'`、`connect-src 'none'`、`frame-src 'none'` 和 `sandbox allow-scripts`，都不授予 `allow-same-origin`。启用控制台嵌入时，Docker 根据 `CONSOLE_ORIGIN` 设置允许的父页面。

交互小工具通过 `/widget.html` 展示。中继页和内部小工具均使用无同源权限的 `sandbox="allow-scripts"`。小工具使用 `default-src 'none'` 限制预取等资源请求，只允许内联脚本、样式和 data 图片。中继页与内层文档通过 `X-DNS-Prefetch-Control: off` 请求关闭 DNS 预解析，内层还在运行模型代码前禁用当前窗口的 `RTCPeerConnection` 和 `webkitRTCPeerConnection`。

运行器使用 `/runner.html`，另设 `script-src 'unsafe-inline' data: 'wasm-unsafe-eval'` 和 `worker-src data:`。代码片段在独立 Worker 内执行，默认时限 30 秒，标准输出和错误输出各限 64 KiB。代码预览不会自动运行片段，片段成功也不代表项目测试通过。

Chrome 模拟检查覆盖父页面、存储、fetch、图片、预取、框架导航和上述两个 WebRTC 入口。DNS 预解析检查限于响应头和文档策略，未做网络抓包。浏览器对预解析控制的支持有差异。对不可信的回答，可在站点关闭 `features.widgets`。

静态预览使用空 `sandbox` 和 `srcDoc`。静态站点和容器均至少允许 `frame-src 'self'`。预览自身禁止脚本、外部网络、弹窗、提交表单和读取宿主页面。无需为代码预览增加可访问的源。英文词表、任务、工作区、Office 生成器和 HTML 解析器按需加载，漏发对应资源会导致功能打开失败。

## 6. 停用、备份与回退

v0.5.0 不保证能降级到 v0.4.0。确实要换回旧镜像时，先让用户打开页面，取回正在生成的回答和图片，旧版读不到后端里的内容。可设置 `CHAT_IMAGE_PREVIEW=false` 关闭生图时的中间帧。更早的版本不认识完整的图像参数与格式，请保留升级后的备份和重要图片原件。

1. **先保存工作。** 通知在线用户等待任务结束或主动停止。下载重要的文件与原稿，在「设置 → 数据」导出全部对话。需要原件时勾选「包含原始文件」。备份含已锁定对话、文件、页面和记忆，不含 PIN、用量和定时检查，请妥善保管。资料库下载和含原件的备份会检查文件名和原件内容。若发现当前密钥，或在文件名、纯文本中发现疑似旧密钥、授权头或敏感参数，会停止导出并保留原件。可取消勾选原件再备份。二进制、压缩或其他编码内容需自行核对。临时聊天先手动下载文件。
2. **优先在当前版本停用。** 关闭合并可恢复手动切换。按上表停用第三版新增功能时，保留原有工作、编程、子智能体和办公导出开关即可继续使用相应功能。在「设置 → 通用」可分别关闭工作模式、编程模式、子智能体和办公文件导出。开关保存在浏览器中，对后续使用生效。确认加号菜单中已无停用模式，发送普通问题只有原对话请求，历史成果可打开、复制和下载。这是用户端操作，只影响当前浏览器。需要全站关停时，把站点配置的 `features.work`、`features.code`、`features.agents` 或 `features.office` 设为 `false`，Docker 中对应设置 `CHAT_WORK_MODE=false` 等变量后重启容器。关闭后入口和设置项均不再显示，已保存的成果仍可打开和下载。
3. **静态站点回退。** 发布前保留上一版完整静态目录、相应公开配置和 Nginx 配置。回退时切回上一版完整目录，恢复原 `config.json`、站点响应头与控制台预设。执行 `nginx -t` 后重载。保留仍有旧页面引用的哈希资源，避免新旧入口与文件不配套。核对首页、配置、OAuth 回调、缺失资源 404 和普通流式问答。
4. **Docker 回退。** 更新前记录正在运行的镜像摘要、端口、回调与公开配置。保留可用旧镜像。将 `NEW_CHAT_IMAGE` 改回已验证的固定版本或镜像摘要并恢复对应公开设置。使用已有镜像时执行 `docker compose up -d --pull never --force-recreate new-chat`，用 `docker compose ps` 核对健康状态、`/config.json` 和普通聊天。只写 `latest` 不能保证取到原镜像。
5. **保留浏览器数据。** 回退期间不要清空站点数据。使用原浏览器存储、同源站点、原 API 和原账号时，普通对话仍可读取。v0.2 不识别 v0.3 的 PIN 锁定、记忆、页面和定时设置。PIN 只遮挡内容，回退后已锁定对话可能直接可见。避免在旧版覆盖新记录。旧版可能显示选区修订或文件夹任务的恢复入口，这两类任务不能在旧版继续执行。需要这些数据时在支持它们的版本重开或追加导入备份。导入只恢复备份中明确保存的会话模式。v0.2 导出的旧格式没有模式字段，无法据此恢复工作或编程模式。导入不会恢复执行权限，重复导入会产生多份记录。旧版缓存清理脚本不会迁移历史数据。

发布前由负责人在目标站点与容器各演练一次回退，并用实际设备模拟退到后台、断网和刷新。自动化测试使用模拟接口和模拟目录授权。真实渠道、目标容器、实体设备和实际目录写回须另行核验。
