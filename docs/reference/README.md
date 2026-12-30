# 参考代码

这些文件都单独跑通过，**不参与构建**，由对应的任务卡拿去用。

## 开工前的试验工程

前三个文件通过了类型检查、单元测试和打包，T0 直接拿去用。

| 文件 | 内容 |
|---|---|
| `verified-skeleton.tsx` | 最小可用骨架，约 100 行：浏览器直连 New API 的模型适配器（流式、思考过程），加上 assistant-ui 自带的本机存储适配器 |
| `verified-stream-test.tsx` | 测试写法：模拟 SSE 接口，发一条消息，断言请求内容和渲染结果 |
| `verified-persist-test.tsx` | 测试写法：消息和标题写进存储，重新挂载后从列表点开能看到历史 |

骨架里为了演示做了三处简化，正式工程要换掉：

- 存储是内存 Map，正式用 `idb-keyval`。
- 密钥从 `sessionStorage` 读，正式按 `docs/PROJECT.md` §3.1。
- 模型名写死，正式从模型选择器读。

测试文件名故意不带 `.test.`，免得被当成正式测试。搬进 `src/` 时改名为 `*.test.tsx`。

试验时的版本：`@assistant-ui/react` 0.15.42、`assistant-stream` 0.3.62、React 19.3、Vite 8.4、Vitest 5.1。

## 图片中继原型

供 v0.4.0 的 BV 使用，方案见 [DEV-v0.4.0.md](../DEV-v0.4.0.md#bv-图片中继)。默认开启，能边画边传。只请求过本机的模拟接口，没有在项目镜像和真实渠道中运行。

| 文件 | 搬到 | 内容 |
|---|---|---|
| `verified-image-relay.ts` | `scripts/image-relay.ts` | 中继服务，只用 Node 自带模块 |
| `verified-image-relay-client.ts` | `src/lib/api/relay.ts` | 浏览器端的提交、取回、重连和确认删除 |
| `verified-image-relay-start.mjs` | `deploy/start.mjs` | 开启中继时的容器入口 |
| `verified-image-relay-deploy.patch` | 用 `git apply` 应用 | 启动脚本和环境变量的改动，默认开启，用 `CHAT_IMAGE_RELAY=false` 关闭 |
| `verified-image-relay-test.ts` | `scripts/image-relay.test.ts` | 21 项测试，搬过去后改导入路径 |

## Rust 后端原型

供 v0.5.0 的 CF 使用，方案见 [DEV-v0.5.0.md](../DEV-v0.5.0.md#3-cf-任务内核)。在 `verified-backend/` 目录，只请求过本机的模拟接口，没有在 Linux、镜像、HTTPS 上游和真实渠道中运行。转发、容量上限、过期清理、生成时限和日志还没有写。原型里的 `unwrap()` 和忽略的错误要换成正式处理。

| 文件 | 内容 |
|---|---|
| `src/bin/proto.rs` | 静态网页、任务接口、续取、停止、加密、合并写入、重启恢复、正常退出 |
| `migrations/0001_jobs.sql` | 两张表 |
| `Cargo.toml` | 一起编译通过的依赖版本 |
| `check.mjs` | 14 项检查，含强制结束后重启和 200 路并发，约 11 秒 |

```bash
# 复制到被忽略的目录再运行，不要在 docs/ 里编译
cp -R docs/reference/verified-backend test-results/ && cd test-results/verified-backend
cargo build --release && node check.mjs
```

## 已知问题的修复补丁

`verified-known-bugs.patch` 供 v0.4.0 的 BX 使用，含修复和回归测试，说明见 [DEV-v0.4.0.md](../DEV-v0.4.0.md#bx-修复已知问题)。用 `git apply` 应用，基于 `c0a6cfc` 的代码。应用并提交后可以删掉这个文件。
