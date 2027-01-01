# NewChat-ui

**简体中文** · [English](README.en.md)

配合 [New API](https://github.com/QuantumNous/new-api) 使用的网页对话客户端。对话保存在用户本机。镜像自带一个用 Rust 写的轻后端：提问后可以切换会话、锁屏或关掉网页，回来时回答已经在原位置，没做完的任务自动接着做。也支持纯静态部署。

![桌面界面](docs/design/desktop.png)

<details>
<summary>手机界面</summary>

<img src="docs/design/mobile.png" alt="手机界面" width="300">

</details>

## 功能

- **对话**：切换模型和思考强度，联网搜索、生成图片，上传图片、PDF、Word 和代码。
- **长对话**：接近模型上限时，自动用 OpenAI 官方的压缩方式整理此前的对话再继续。也可以输入 `/compact` 手动压缩。原消息都保留。需要使用 Responses 接口的 OpenAI 模型。
- **创建图像**　从输入框的「＋」开启，当前对话会记住选择。可连续改图、合并参考图或一次画多张。点标签可选格式、比例、清晰度、质量和张数。图片下方可继续修改、换比例、重新生成或转换格式，放大后可框选重画。
- **工作**：思考强度为「中」及以上时，可分步执行任务，生成报告、表格和演示稿，导出 DOCX、XLSX、PPTX。
- **编程**：直接写新代码，或附上代码文件逐份审查修改。Python 和 JavaScript 可在浏览器里运行。
- **整理**：项目、资料库、页面、全文搜索、置顶归档、记忆和临时聊天。
- **登录**：OAuth、New API 聊天预设。API 密钥登录默认关闭，用 `CHAT_KEY_LOGIN=true` 打开。
- **多设备同步**：接上自己的坚果云、Nextcloud、OpenList 或其他 WebDAV 网盘。内容在浏览器中加密后再上传，本站不存储。默认关闭。
- **关页不丢**：生成到一半关掉网页，后端会收完当前这一轮，一小时内回来自动补上，不会重复请求。
- 支持手机、深色模式、简体中文和英文。回答中断后保留已收到的内容。

支持图像接口的渠道可返回 PNG、JPEG、WebP、SVG 或 GIF。SVG 会先清理再保存。GIF 仅用第一帧作改图参考。普通聊天也可以直接要求生成图片。图像服务的可用格式、权限与价格由渠道决定。

## 部署

需要 Docker 和 Compose。

1. 把 [docker-compose.yml](docker-compose.yml) 和 [.env.example](.env.example) 放到同一目录，将后者改名为 `.env`。
2. 在 `.env` 里填写 New API 地址，末尾不加 `/v1`：

   ```dotenv
   CHAT_API_BASE=https://api.example.com
   ```

3. 启动后打开 `http://localhost:3000`：

   ```sh
   docker compose pull
   docker compose up -d
   ```

正式使用请通过 HTTPS 域名访问，反向代理的写法见[部署指南](docs/DEPLOY.md#后端)。OAuth、固定版本和静态部署也在那里。

从旧版升级只需再运行一次第 3 步，原来的 `docker-compose.yml` 和 `.env` 不用改。登录框默认不再显示 API 密钥输入框，需要保留时在 `.env` 加上 `CHAT_KEY_LOGIN=true`。建议照新的 Compose 文件加上数据卷，重建容器时就不会丢掉还没取回的回答。详见升级说明：[从 v0.4.0](docs/DEPLOY.md#从-v040-升级)、[从 v0.5.1](docs/DEPLOY.md#从-v051-升级)。

网站名称默认是 NewChat-ui，可以用 `CHAT_SITE_NAME=你的站名` 修改，改完再运行一次 `docker compose up -d`。

`CHAT_API_BASE` 留空或填同源路径时，请用 `API_UPSTREAM` 填写容器能访问的 New API 地址，否则由浏览器直连，关页后取不回。用户可在「设置 → 通用」关闭生图时的预览，部署方可用 `CHAT_IMAGE_PREVIEW=false` 全站停用。

> `.env` 里的 `CHAT_*` 设置会公开给浏览器，不要填写 API 密钥。

## 本地开发

需要 Node.js 22.13 或更高版本。

```sh
npm ci
cp config.example.yml config.yml   # 填写 apiBase
npm run dev
```

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动开发服务器 |
| `npm run typecheck` | 检查类型 |
| `npm run build` | 构建到 `dist/` |
| `npm run preview` | 预览构建结果 |

`main` 只包含正式版需要的文件。测试和开发文档在 `alpha` 分支，欢迎向 `alpha` 提交改动。

## 数据与隐私

- API 密钥和对话保存在用户的浏览器里，云端不存储。换设备前请在「设置 → 数据」导出备份，或用自己的网盘同步，见[网盘同步](docs/DEPLOY.md#网盘同步)。
- 使用 Docker 部署时，提问、上下文和密钥经本站后端转给你配置的 New API。后端不保存密钥和提问，也不写进日志。回答加密暂存，浏览器存好后立即删除，最长保留 1 小时。临时聊天的对话只转发不保存。详见[后端](docs/DEPLOY.md#后端)。
- 提问和附件会到达 New API 及其上游，留存规则以服务方为准。
- 「中」及以上强度、分工、深度研究和创建图像可能多次调用模型。生图模式每问最多交付 8 张、发出 12 次图像请求，同时最多 3 次。支持看图的对话模型会收到缩略图，也可能产生费用。
- 关页期间，后端只收完当前这一轮，不会把任务后面的步骤做完。重新打开页面时，如果还有回答没取完，会自动回到原对话，已锁定或归档的对话需要自己打开。临时聊天、超过 1 小时、清除了浏览器数据或换了密钥时取不回。

## 致谢

界面和对话能力基于 [assistant-ui](https://github.com/assistant-ui/assistant-ui) 与 [shadcn/ui](https://github.com/shadcn-ui/ui)，服务端配合 [New API](https://github.com/QuantumNous/new-api)，浏览器内的 Python 由 [Pyodide](https://github.com/pyodide/pyodide) 提供。感谢这些项目和所有依赖的作者。

## 许可

[MIT](LICENSE)
