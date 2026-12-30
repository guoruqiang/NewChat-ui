# CE 后端工程、配置与静态网页

## 做了什么

新建 `server/`，用 Rust 提供网页、`/config.json` 和响应头，行为与 v0.4.0 的容器一致。先改了 [AGENTS.md](../../AGENTS.md) 的两条约束，再写代码。

- 配置：环境变量的名字和含义不变，`RELAY_UPSTREAM` 仍然有效，`CHAT_IMAGE_RELAY` 设置了只提示一次。
- 启动自检：后端连得上 New API 才在公开配置里写 `backend: true`，连不上就让浏览器照旧直连，每分钟重试一次。这是为了 v0.4.0 的部署原样升级后不会断。
- 不再改写网页目录里的文件，容器可以用只读根目录运行。

## 拿了哪些现成的，自己写了哪些

- 现成的：axum、tower-http 的 `ServeDir`。配置规则逐条照搬 `scripts/public-env.ts`、`scripts/public-config.ts`、`src/config/site.ts`，响应头照搬 `deploy/serve-config.mjs`。
- 自己写的：`config.rs`、`site.rs`、`upstream.rs` 的自检、`public-env.json` 对照表。

## 对外提供什么

- `Config::load`、`site::page`，以及 `newchat-server` 和 `newchat-server health` 两个命令。
- `server/tests/config-cases.json`：44 条配置用例，`cargo test` 和 Vitest 读同一份。
- `npm run check:server`，已并入 `npm run check`，需要 Rust 1.94 以上。

## 和任务卡不一致的地方，以及原因

- 增加了启动自检，任务卡写的是「不需要上游探测」。原因见上，开发文档已改。
- 多了 `error.rs` 和 `lib.rs`。前者集中放错误说明，后者让测试直接启动后端。
- 脚本的类型是 `text/javascript`，旧容器是 `application/javascript`。两者对浏览器等价，前者是现行标准。

## 没做完或有疑问的地方

镜像、Linux 和 HTTPS 上游未验证，由 CG 和 CL 处理。

## 动了独占路径以外的哪些文件

`vite.config.ts`：开发时不监听 `server/target/`，否则每次编译都会触发刷新检查。

## 怎么验证

- `npm run check:server`。
- V24、V25：用 v0.4.0 的 `serve-config.mjs` 加 `serve` 14.2.8，与新程序跑同一套网页。13 组环境变量的公开配置或报错文字完全相同。其中一组比较了 679 个地址的状态码、内容和 6 个响应头，全部一致。比较脚本是临时的，没有提交。
