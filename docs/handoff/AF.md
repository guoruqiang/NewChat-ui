# AF 聊天预设优先尝试 OAuth 与 Docker 部署

## 做了什么

- 有效的 `#key={key}&url={address}` 预设可先静默授权一次。授权失败、密钥验证失败或 5 秒超时就使用原预设。默认关闭，保留旧链接、手动登录和普通 OAuth。
- 本机开发使用 `config.yml`，可填 `apiKey` 测试预设。Vite 不加载环境文件。Docker Compose 只传公开设置，容器启动时生成配置与响应头。生产用户各自在浏览器保存密钥。
- 更新两个英文示例、部署说明、忽略规则和版本号，正式标签为 `v0.1.0`。

## 拿了哪些现成的，自己写了哪些

复用已有的 PKCE、授权码交换、模型验证、登录状态、授权中提示及静态文件服务。新增隐藏授权页、回调分发、超时与换号处理、YAML 解析、公开配置校验和容器测试。开发依赖固定为 `yaml@2.9.1`。

## 对外提供什么

- 本机复制 `config.example.yml` 为 `config.yml`，按需填入 `apiBase`、`apiKey`，运行 `npm run dev` 后在本机打开控制台输出的 `/dev-login`。
- Docker Compose 参考 `.env.example`，设置 `CHAT_API_BASE`、`CHAT_OAUTH_ENABLED=true`、`CHAT_OAUTH_CLIENT_ID` 和 `CHAT_OAUTH_ON_PRESET=true`。本机对应 `apiBase`、`oauthEnabled`、`oauthClientId` 和 `oauthOnPreset`。授权服务需登记聊天站点的 `/oauth/callback`。
- 保留只读挂载 `/app/dist/config.json`。容器用普通用户提供静态文件，默认端口 3000。

## 和任务卡不一致的地方，以及原因

按负责人发布要求，最终版本只跑与本次改动相关的检查。正式标签从任务分支发布，未合并主分支。

## 没做完或有疑问的地方

未使用真实令牌或在线 New API 测试。真实授权服务禁止内嵌或浏览器阻止跨站登录态时会回退到预设登录。

## 动了独占路径以外的哪些文件

无。开发配置的切换同步到手动验收脚本、协作说明和部署文档。

## 怎么验证

- `npm run test -- scripts/dev-config.test.ts scripts/public-env.test.ts scripts/verify-build.test.ts src/config/site.test.ts src/features/auth/preset-oauth.test.ts src/features/auth/oauth.test.ts` 通过 112 项。配置脚本类型检查和改动文件的 lint 通过。
- `npm run build` 后运行 `npm run test:ui -- --grep "聊天预设|同页更换预设|启用 OAuth 后"`，9 项通过。
- 隔离目录用模拟 YAML 启动 Vite，确认本机跳转只在片段里传递密钥，公开配置不含密钥，读取 YAML 返回 403。
- 在临时 Linux 环境用隔离的模拟配置执行 `docker compose --env-file test-config.env up -d --build --wait`，容器健康。Chrome 使用模拟接口验证成功、拒绝、超时、控制台内嵌和默认同源预设登录，均能发送消息。
