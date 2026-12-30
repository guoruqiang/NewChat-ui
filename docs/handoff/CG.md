# CG 镜像、数据卷与发布流程

## 做了什么

- 镜像改成三步构建：Node 打包网页并预先压缩，Rust 编译后端，最后只把程序、网页和系统证书放进 Alpine。运行镜像里没有 Node，运行用户仍是编号 1000。
- `docker-compose.yml` 只多一个数据卷 `new-chat-data`。旧文件不改也能启动。
- `.env.example` 去掉中继开关，加上 `API_UPSTREAM`。
- 删除 `deploy/serve-config.mjs`、`deploy/start.mjs`、`scripts/public-env.ts`。
- 新增 `npm run dev:full`，同时启动网页和后端。后端只拿到 `config.yml` 里的 `apiBase`，拿不到密钥。
- 新增 GitHub Actions「检查镜像」，推送到 `alpha` 时构建镜像并运行 `scripts/check-image.mjs`，不推送镜像。

## 拿了哪些现成的，自己写了哪些

- 现成的：官方 Node、Rust、Alpine 镜像，`ServeDir` 的预压缩支持，Docker 官方的构建动作。
- 自己写的：`precompress.mjs`、`check-image.mjs`、`dev-full.ts`。

## 对外提供什么

- `node scripts/check-image.mjs 镜像名`：在有 Docker 的机器上检查升级。先用 v0.4.0 的 Compose 文件和 `.env` 启动旧镜像，只换镜像升级，再换新 Compose 文件、重建容器、生成中重启。核对回答不丢、上游不重复请求、日志没有密钥、能访问 HTTPS 上游，并输出内存和镜像大小。
- `npm run dev:full`。

## 和任务卡不一致的地方，以及原因

- 检查镜像由推送触发，不是手动触发。GitHub 只对默认分支上的工作流显示手动按钮，而 `main` 不放开发用的文件。

## 没做完或有疑问的地方

本机没有 Docker，镜像在本机没有构建过。结果以 GitHub Actions 为准，见[验收报告](ACCEPTANCE-v0.5.0.md)。

## 动了独占路径以外的哪些文件

无。

## 怎么验证

`scripts/deploy.test.ts` 核对 Compose、`.env.example`、`Dockerfile` 和 `.dockerignore`。推送 `alpha` 后看「检查镜像」的结果。
