# NewChat-ui

**简体中文** · [English](README.en.md)

配合 [New API](https://github.com/QuantumNous/new-api) 使用的网页对话客户端。对话保存在用户本机。浏览器直连 New API，Docker 默认启用本站图片中继，让刷新或短暂断网后的用户能取回生成的图片。也支持纯静态部署。

![桌面界面](docs/design/desktop.png)

<details>
<summary>手机界面</summary>

<img src="docs/design/mobile.png" alt="手机界面" width="300">

</details>

## 功能

- **对话**：切换模型和思考强度，联网搜索、生成图片，上传图片、PDF、Word 和代码。
- **工作**：思考强度为「中」及以上时，可分步执行任务，生成报告、表格和演示稿，导出 DOCX、XLSX、PPTX。
- **编程**：直接写新代码，或附上代码文件逐份审查修改。Python 和 JavaScript 可在浏览器里运行。
- **整理**：项目、资料库、页面、全文搜索、置顶归档、记忆和临时聊天。
- **登录**：OAuth、New API 聊天预设或 API 密钥。
- 支持手机、深色模式、简体中文和英文。回答中断后保留已收到的内容。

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

正式使用请通过 HTTPS 域名访问，并让 New API 允许这个域名跨域请求。OAuth、固定版本、静态部署和回退见[部署指南](docs/DEPLOY.md)。

网站名称默认是 NewChat-ui，可以用 `CHAT_SITE_NAME=你的站名` 修改，改完再运行一次 `docker compose up -d`。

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

- API 密钥和对话保存在用户的浏览器里，换设备前请在「设置 → 数据」导出备份。
- Docker 图片中继只转发生图和改图。密钥、提示词和参考图经过本站服务器，服务端不写日志或磁盘。图片在内存里暂存，浏览器确认保存后删除，生成后最长保留 1 小时。设置 `CHAT_IMAGE_RELAY=false` 可关闭。详见[图片中继](docs/DEPLOY.md#图片中继)。
- 提问和附件会发送给你配置的 New API 及其上游，留存规则以服务方为准。
- 「中」及以上强度、分工和深度研究会多次调用模型，消耗更多额度。

## 致谢

界面和对话能力基于 [assistant-ui](https://github.com/assistant-ui/assistant-ui) 与 [shadcn/ui](https://github.com/shadcn-ui/ui)，服务端配合 [New API](https://github.com/QuantumNous/new-api)，浏览器内的 Python 由 [Pyodide](https://github.com/pyodide/pyodide) 提供。感谢这些项目和所有依赖的作者。

## 许可

[MIT](LICENSE)
