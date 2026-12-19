# G GitHub Actions 与 Docker 镜像

## 做了什么

- [检查与构建](../../.github/workflows/ci.yml) 在推送到 `main`、创建、重新打开或更新 PR 时运行。按锁文件安装依赖，执行类型检查、代码检查、单元测试和生产构建，然后用 Chromium 测试构建产物。
- [发布 Docker 镜像](../../.github/workflows/publish-docker.yml) 将指定版本和 `latest` 推送到 Docker Hub 的 `<DOCKERHUB_USERNAME>/new-chat`。目标版本根目录没有 `Dockerfile` 时，工作流在摘要中说明原因，跳过登录、构建和推送。
- [Dockerfile](../../Dockerfile) 用 Node.js 构建静态文件，再用 `serve` 提供 HTTP 服务。[Compose 配置](../../docker-compose.yml) 默认从本地源码构建，宿主机和容器都使用 3000 端口。

## 拿了哪些现成的，自己写了哪些

复用项目的 `npm run check` 和 Playwright 配置，直接测试同一次构建。CI 只在安装时将锁文件中的 npm 镜像地址换为官方源。按给出的发布示例添加标签检查、文件检查和发布摘要。两个工作流都只申请仓库内容读取权限。

[容器启动配置](../../deploy/serve-config.mjs) 为 `serve` 生成缓存、安全响应头和页面回退规则。HTTPS 由外层代理处理。容器单独安装 `serve@14.2.8`，项目的 npm 依赖保持原样。

## 对外提供什么

在仓库根目录运行 `docker compose up -d` 后，访问 `http://localhost:3000`。Compose 默认在本机构建 `new-chat:latest`，可通过 `NEW_CHAT_IMAGE` 指定其他镜像名。Compose 把 `public/config.json` 只读挂载到 `/app/dist/config.json`。接入 New API 时按[部署指南](../DEPLOY.md)设置 `apiBase`。

- 同源部署时，外层代理应把 API 路径转发给 New API，静态页面请求转发给容器。
- 跨域部署时，用环境变量 `API_ORIGIN` 指定允许连接的接口源，例如 `https://api.example.com`。如需跨域嵌入，用 `CONSOLE_ORIGIN` 指定控制台源。这两项只影响 CSP，取值只含协议、主机和必要的端口。变更环境变量后重新运行 `docker compose up -d`。

发布镜像前，在 GitHub Actions 仓库机密中配置 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN`，令牌需能向目标仓库推送镜像。日常检查无需这些机密。

- 推送 Git 标签（例如 `v1.0.0-nw`）时自动发布，排除包含 `-alpha` 的标签。删除标签不会触发构建。
- 手动运行「发布 Docker 镜像」时，输入已有 Git 标签。手动发布旧版本或 alpha 版本也会更新 `latest`。镜像的 revision 标签记录实际检出的提交。

## 和任务卡不一致的地方，以及原因

无。

## 没做完或有疑问的地方

按用户要求，本次追加 Docker 配置后未运行检查、构建或测试。容器启动、端口映射、配置挂载和跨域设置均未验证。未在 GitHub 托管环境运行，未连接 Docker Hub 或实际推送镜像。

## 动了独占路径以外的哪些文件

无。

## 怎么验证

以下结果来自添加 Dockerfile 之前的工作流版本。

- `actionlint .github/workflows/ci.yml .github/workflows/publish-docker.yml` 通过。按 Linux x64 参数离线试运行 `npm ci --dry-run` 通过。
- Windows 上使用 Node.js 24.11.1 执行 `npm run check`，164 项单元测试和生产构建通过，首屏 JS gzip 后为 432.99 kB。已有的大文件和 Shiki 重复导入提示仍在。
- `npx playwright test --config tests/e2e/playwright.config.ts` 在本机 Chrome 上通过 33 项测试，全部使用模拟接口。两套测试均无跳过。
- 本地读取 YAML 核对触发条件，用 Bash 运行工作流中的脚本。12 个合法及非法镜像标签样例通过。分别模拟根目录有、无 `Dockerfile` 的情况，核对步骤输出和摘要。
