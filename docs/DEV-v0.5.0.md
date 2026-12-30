# NewChat-ui v0.5.0 开发详细文档

配套[第五版计划](PLAN-v0.5.0.md) · [任务登记](PLAN.md#3-状态表) · [已验证的原型](reference/README.md#rust-后端原型)

**文档状态**　已实现，正文已按最终代码修正。基线是 `alpha@98649eb`（v0.4.0）。标 ✅ 的结论在开工前用原型实测过，其余结果见[验收报告](handoff/ACCEPTANCE-v0.5.0.md)。

**目录**　[1 总体设计](#1-总体设计) · [2 后端工程](#2-ce-后端工程配置与静态网页) · [3 任务内核](#3-cf-任务内核) · [4 镜像与部署](#4-cg-镜像与部署) · [5 浏览器接入](#5-ch-浏览器接入) · [6 取回与合并](#6-ci-取回与合并) · [7 工作模式](#7-cj-工作模式) · [8 界面](#8-ck-进度入口和可选请求) · [手机适配](#ck-4-手机上的四个问题) · [9 以后的扩展](#9-以后的扩展) · [任务分工](#任务分工) · [验收矩阵](#验收矩阵)

## 1. 总体设计

**一句话**　容器里只有一个 Rust 程序。它提供网页，替浏览器守住与 New API 的连接，把回答加密存进 SQLite。浏览器随时可以接着取，存好后通知后端删除。

```text
浏览器                                后端                             New API
先在本机记下编号和已有内容
      ───── PUT 一次 ────────────▶ 收齐并登记，回 202 ───── POST 一次 ──▶
      ───── GET ?from=已收字节 ──▶ 边收边写，每次最多 25 秒 ◀── 连续输出 ──
      ◀──── 取到 done 为止 ──────  每 50 毫秒合并写入 SQLite
页面关闭                            继续收完，保留 1 小时
重新打开，从头取一遍，写进原消息
      ───── DELETE ─────────────▶ 删除内容
```

### 五条规则

后面所有细节都从这五条推出来。实现时遇到没写到的情况，按这五条判断。

1. **一次模型请求对应一个编号，只提交一次。** 提交后不管出什么错，都只按原编号查询，绝不重发。
2. **后端只管收和存，不理解内容。** 不解析协议，不执行工具，不知道会话、分支和用户。
3. **浏览器按已收到的字节数接着取。** 连接为什么断都一样处理，直到后端明确回答 `done`。
4. **本机事务写完才删后端。** 删除请求丢了也没关系，1 小时后自动过期。
5. **取回只读。** 不发模型请求、不执行工具。要接着做任务，走现有的恢复入口。

### 每个请求走哪里

| 请求 | 有后端 | 没有后端，或用户自填的 API 地址 |
|---|---|---|
| 持久会话的 `/v1/responses`、`/v1/chat/completions`，含主任务和子任务 | **任务** `/backend/jobs/`，加密暂存，可取回 | 直连 |
| 生图、改图（包括临时聊天） | **任务** `/backend/jobs/` | 直连 |
| 临时聊天的对话 | **转发** `/backend/api/`，不保存 | 直连 |
| 模型列表、用量、`/v1/alpha/search`、记忆提取、追问建议、摘要、进度解释 | **转发** `/backend/api/`，不保存 | 直连 |
| OAuth 授权、换码、用户资料、授权余额 | 直连授权服务器 | 直连授权服务器 |

判断只有一处：`site.backend && session.apiBase === site.apiBase`。三种走法共用同一套请求和报错代码，区别只是地址前缀和要不要登记编号。

### 删掉什么

| 删除 | 由什么取代 |
|---|---|
| `scripts/image-relay.ts` 及测试 | `server/` |
| `deploy/start.mjs`、`deploy/serve-config.mjs`、`scripts/public-env.ts` 及测试 | `server/src/config.rs`、`server/src/site.rs` |
| 镜像里的 Node 和 `serve` | 同上 |
| `src/lib/api/relay.ts` 及测试 | `src/lib/api/backend.ts` |
| `CHAT_IMAGE_RELAY`、`imageRelay` | 公开配置里的 `backend`，由后端自动写入 |
| 浏览器提交前的 `HEAD /relay/ready` 探测 | 公开配置里的 `backend`。能不能连上 New API 由后端启动时自己检查 |
| 后端拒绝后退回直连 | 直接显示原因 |

`scripts/public-config.ts` 和 `scripts/dev-config.ts` 保留，本机开发和打包仍在用。

### 不做什么

- 不在后端跑多步任务，不做账号和云端历史。这两项是[以后的版本](#9-以后的扩展)。
- 不增加数据库容器、消息队列和管理后台。

## 2. CE 后端工程、配置与静态网页

**这张卡的目标是「换语言，不换行为」。** 完成时 `cargo run` 能打开现有网页，每个响应头和公开配置都与 v0.4.0 的容器一致，还没有任何新功能。

### 目录

```text
server/
  Cargo.toml  Cargo.lock
  public-env.json         环境变量和公开配置字段的对照表
  migrations/0001_jobs.sql
  src/
    main.rs               启动、监听信号、health 子命令
    lib.rs                组装和关闭，测试也从这里启动
    error.rs              后端自己的错误说明
    config.rs             读环境变量，合并并检查 config.json
    site.rs               网页文件、响应头、内容安全策略
    api.rs                路由、鉴权、错误格式、转发
    jobs.rs               任务状态、续取、停止、重启恢复
    store.rs              SQLite、合并写入、加密
    upstream.rs           访问 New API，所有对外请求只从这里发出
  tests/                  用真实 HTTP 和模拟上游做集成测试
```

模块只允许单向依赖：`main → api → jobs → store`，`upstream` 被 `api` 和 `jobs` 使用。SQL 只写在 `store.rs`。

### 依赖

版本全部写死，提交 `Cargo.lock`。以下组合已一起编译并运行 ✅。

| 库 | 版本 | 用途 |
|---|---|---|
| axum | 0.8.9 | HTTP 路由和流式响应 |
| tokio、tokio-util | 1.55.1、0.7.20 | 异步运行、计时、取消 |
| tower-http | 0.7.1 | 静态文件 |
| reqwest | 0.13.6，只开 `rustls` 和 `stream` | 请求 New API |
| sqlx | 0.9.1，只开 `sqlite`、`migrate`、`macros`、`runtime-tokio` | 数据库和迁移，自带 SQLite |
| aes-gcm、hkdf、sha2 | 0.11.1、0.13.0、0.11.3 | 加密和密钥推导 |
| uuid、futures-util | 1.30.0、0.3.34 | 编号、流 |
| serde、serde_json | 1.0.230、1.0.157 | 配置和错误格式 |
| tracing、tracing-subscriber | 0.1.45、0.3.24 | 日志。原型没有用到，CE 验证 |

- **最低 Rust 版本 1.94**，sqlx 0.9.1 要求。写进 `rust-version`。
- **选 sqlx 而不是 rusqlite。** 自带数据库迁移，异步接口能直接用，以后换 PostgreSQL 不必换库。
- **加密通信用默认的 `aws-lc-rs`。** `ring` 已被 rustls 标为弃用 ✅。
- **许可证。** Linux 目标的 202 个依赖都是 MIT、Apache、BSD、ISC、Zlib、Unicode 等宽松许可，没有 AGPL ✅。CL 把清单写进 `public/third-party-licenses.txt`。
- **不要在 `Cargo.toml` 里开 `strip`。** 新版 macOS 会拒绝加载被处理过的编译期宏库，报 `mis-aligned LINKEDIT` ✅。显式写 `strip = "none"`，只在镜像构建时用环境变量打开。

### 配置

环境变量的名字和含义不变，部署方的 `.env` 可以直接沿用。

1. 读取 `/app/dist/config.json`。这个挂载位置保留。
2. 按 `public-env.json` 读取 `CHAT_*`，与文件合并。规则与 v0.4.0 的 `scripts/public-env.ts`、现在的 [public-config.ts](../scripts/public-config.ts) 相同，包括「改了 `apiBase` 就重置 `loginUrl` 和 `oauthBase`」。
3. 拒绝任何层级的密钥字段和形似密钥的值。
4. 检查地址格式，算出内容安全策略。
5. 去掉手填的 `imageRelay` 和 `backend`，按下文「启动自检」的结果写入 `backend`，在内存里生成 `/config.json`。**不再写任何网页目录里的文件**，容器可以用只读根目录运行。

报错只写变量名，不写值。配置无效时程序退出，不带着错误配置运行。

| 变量 | 默认 | 说明 |
|---|---|---|
| `API_UPSTREAM` | `CHAT_API_BASE` | 后端访问 New API 的地址，可填内网地址，支持子路径。旧名 `RELAY_UPSTREAM` 仍然有效 |
| `API_ORIGIN`、`CONSOLE_ORIGIN` | 空 | 不变，用于内容安全策略 |
| `DATA_DIR` | `/data` | 数据库位置 |
| `PORT` | `3000` | 监听端口 |
| `LOG` | `info` | 日志级别 |
| `CHAT_IMAGE_RELAY` | — | 不再使用。设置了就在日志里提示一次 |

**没有上游地址时。** `apiBase` 是同源路径又没有填 `API_UPSTREAM`，后端不知道 New API 在哪里。此时照常提供网页，公开配置写 `backend: false`，浏览器直连，日志说明怎么开启。这样 v0.4.0 的同源部署升级后不会打不开。

**启动自检。** v0.4.0 的 `CHAT_API_BASE` 只要求浏览器能访问，容器不一定能访问，例如 `http://localhost:3000`。所以后端启动后不带密钥请求一次 `{上游}/v1/models`：

- 回答是 JSON（通常是 401），说明连上了，公开配置写 `backend: true`。
- 连不上，或者回答的是网页，先写 `backend: false`，浏览器照旧直连，日志说明怎么填 `API_UPSTREAM`。之后每分钟重试，连上后自动启用，不再改回。
- `/config.json` 等第一次检查有结果再回答，最多 5 秒。

**两种语言共用一份判断标准。** 地址检查在 Rust 和 [site.ts](../src/config/site.ts) 里各有一份。用 `server/tests/config-cases.json` 列出输入和应有结果，`cargo test` 和 Vitest 读同一个文件，任何一边改了规则另一边就会失败。

### 静态网页

响应头照搬 v0.4.0 的 `deploy/serve-config.mjs`，由 V25 逐项比对。

| 路径 | 规则 |
|---|---|
| 全部 | `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、内容安全策略 |
| `/assets/**` | 缓存一年，`immutable`。只对成功的响应生效 |
| 四个站点图标 | 缓存一天 |
| 其他，包括 `/config.json` | `no-store` |
| `/widget.html`、`/runner.html` | 各自的沙箱策略和 `X-DNS-Prefetch-Control: off` |
| `*.bcmap` | `application/octet-stream` |
| 不含点号的路径 | 返回 `index.html`，例如 `/oauth/callback` |
| 不存在的文件 | 404，不能把网页当成脚本返回 |

内容安全策略与 v0.4.0 相同，仍包含 `apiBase`。有些渠道返回图片网址，浏览器要能从那里下载。

**压缩。** 镜像构建时为文字类文件生成 `.br` 和 `.gz`，`ServeDir` 直接返回，运行时不耗 CPU。`/backend/` 下的响应一律不压缩，避免把流式输出攒成一批。

## 3. CF 任务内核

原型见 [proto.rs](reference/verified-backend/src/bin/proto.rs)，约 350 行，覆盖提交、续取、停止、存储、加密、重启恢复和退出。转发、容量上限、过期清理、生成时限和日志还没有写。

### 接口

所有请求带原来的 `Authorization`。编号存在但密钥不同时，回答与编号不存在一样。

| 请求 | 返回 |
|---|---|
| `PUT /backend/jobs/{编号}?kind=…` | `202` 已受理。同号重复提交只回 `202`，不再请求上游。用 `PUT` 是因为编号由浏览器生成，重复发送结果相同 |
| `GET /backend/jobs/{编号}?from=N` | 从第 N 字节起的原始内容。只读，不续期 |
| `DELETE /backend/jobs/{编号}` | `204`。中断上游并删除内容。停止和确认保存用同一个接口 |
| `GET`、`POST` `/backend/api/{路径}` | 转发，见下文 |
| `GET /backend/health` | `{"status":"ok","version":"0.5.0","upstream":"ok"}`，数据库不可用时返回 `503`。`upstream` 是启动自检的结果：`ok`、`unreachable`、`unset` |

`kind` 是固定的四个值，对应唯一的上游路径，请求里没有任何能拼接地址的内容：

| `kind` | 上游路径 |
|---|---|
| `responses` | `/v1/responses` |
| `chat` | `/v1/chat/completions` |
| `image` | `/v1/images/generations` |
| `edit` | `/v1/images/edits` |

`GET` 用响应头 `X-Job-State` 说明状态：

| 状态 | 含义 | 浏览器怎么做 |
|---|---|---|
| `pending`（202） | 25 秒内没有新内容 | 立即再取 |
| `partial`（200） | 正文是新内容，可能还有 | 边收边交给解析器，读完从新位置再取 |
| `done`（200） | 正文是剩余内容，已经结束 | 读完即结束 |
| `none`（404） | 没有这个编号、已删除、已过期或密钥不符 | 停止，保留本机内容 |

上游的状态码和类型放在 `X-Job-Status`、`X-Job-Type`。正文是上游的原始字节，不改写、不编码。

**每次查询最多 25 秒，是整个协议的关键。** 有了它就不需要心跳、终止帧、轮询回退和代理适配：

- 短于常见代理的 60 秒超时。
- 带 `X-Accel-Buffering: no`，Nginx 会直接放行。遇到其他会缓冲的代理，最坏也只是每 25 秒出一批字，不会卡死。
- 浏览器不信任「连接结束」这件事，只认 `done`。断线、代理截断、正常收尾走同一段代码。

实测 50 段共 2 次 GET，上游 1 次请求。从五个不同位置断线（包括汉字中间）再续取，内容逐字节一致 ✅。

### 错误

后端自己产生的错误用 New API 的格式，浏览器现有的报错代码不用改就能显示原因：

```json
{ "error": { "code": "storage_full", "type": "backend_error", "message": "后端磁盘空间不足，暂时不能接收新请求。" } }
```

| 时机 | 状态码和 `code` | 是否可能计费 |
|---|---|---|
| 请求格式错误、缺少密钥 | 400 `bad_request` | 否 |
| 请求超过 100 MB | 413 `too_large` | 否 |
| 正在重启、任务已满 | 503 `busy` | 否 |
| 磁盘已满、数据库写不进去 | 507 `storage_full` | 否 |
| 没有连上 New API | 502 `upstream_unreachable`，说明请求没有发出 | 否 |
| 连上之后中断 | 502 `upstream_interrupted` | 可能，写明 |
| 上游 10 分钟没有数据，或总时长超过 30 分钟 | 504 `upstream_timeout` | 可能，写明 |
| 后端重启打断 | 502 `restarted` | 可能，写明 |

- 前四种由 `PUT` 直接返回，没有受理。后四种发生在受理之后，由 `GET` 作为任务结果返回。
- **已经交出一部分事件时**，状态码不能再改，在末尾补一条 `data: {"error":…}` 事件。现有解析器会保留文字并显示这条说明 ✅。
- **后端自己从不返回 401。** 浏览器收到 401 会清除密钥，只有 New API 才能判断密钥是否有效。

### 任务状态

```text
登记 ──▶ 请求上游 ──▶ 接收中 ──▶ 已结束 ──▶ 删除
  │          │           │           └─ 1 小时后自动删除
  └──────────┴───────────┴─ DELETE：立即中断上游并删除
```

每个任务在内存里有一份 `Job`：

| 字段 | 用途 |
|---|---|
| `uuid`、`owner`、`salt` | 编号、密钥摘要、随机盐 |
| `ready` | 已收到、可以交给浏览器的字节数 |
| `stored` | 已提交到 SQLite 的字节数 |
| `tail` | 已收到但还没提交的几段，提交后立即释放 |
| `status`、`kind`、`note`、`ended` | 上游状态码、类型、末尾的错误说明、是否结束 |
| `beat` | `tokio::sync::watch`，有变化就唤醒等待的读取者 |
| `stop` | `CancellationToken`，停止时中断上游 |

**读取。** 在同一把锁里取出 `stored` 和 `tail`。位置小于 `stored` 的从 SQLite 读，其余从 `tail` 读。所以刚收到的字不用等落盘就能交给浏览器，而内存里只留最近几十毫秒的内容。后端崩溃时这几十毫秒会丢，浏览器收到的可能比数据库里多，此时先补一个空行结束半个事件，再给出完整的错误说明。

**事件边界。** 收到就写入，同时用 `whole` 标出到哪里为止是完整的事件（以空行结束），浏览器只能取到这个位置。上游中途断开时，浏览器不会拿到半个事件。普通 JSON 要全部收完才能取，大图也不会在内存里攒成一份。

**分块。** 每块最多 256 KB。加密、写入和读取都按块进行，大图不会长时间占住一个线程。

### 存储

```sql
CREATE TABLE jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, uuid BLOB NOT NULL UNIQUE, owner BLOB NOT NULL, salt BLOB NOT NULL,
  status INTEGER, type TEXT, size INTEGER, note TEXT, created INTEGER NOT NULL, ended INTEGER
) STRICT;
CREATE TABLE chunks(
  job INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, start INTEGER NOT NULL,
  whole INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(job, start)
) STRICT;
```

- **一个写入者。** 所有写入经过一个 `mpsc` 队列，由一个后台任务执行，50 毫秒内的合并为一次提交。登记和删除立即提交，提交成功后才回答浏览器。写入量与并发数无关，也不会出现 `database is locked`。
- **编号不重用。** 用 `AUTOINCREMENT`。删除没成功时，新任务不会读到旧任务的内容。
- **写不进去时。** 停止写入这个任务并说明原因，已提交的部分仍可取，后面收到的内容不会错位拼接。没删成的内容记在内存里，每分钟再删一次。
- **读写分开。** 读取用另外 4 个连接。WAL 模式下读写互不阻塞。
- **标准配置。** `WAL`、`synchronous=NORMAL`、`foreign_keys=ON`、`auto_vacuum=INCREMENTAL`。断电不会损坏数据库，最多丢最后 50 毫秒。
- **迁移。** 用 `sqlx::migrate!` 把 `migrations/` 编进程序，启动时自动执行。已发布的迁移文件不再修改，只新增。
- **清理。** 每分钟删除过期任务，再用 `incremental_vacuum` 把空间还给磁盘。
- **不存什么。** 提问、附件、请求体和 API 密钥只在转发时经过内存。

### 加密

| 项目 | 做法 |
|---|---|
| 算法 | AES-256-GCM，逐块加密 |
| 密钥 | `HKDF-SHA256(输入 = 用户的 API 密钥, 盐 = 每个任务的随机盐, 信息 = 任务编号)` |
| 随机数 | 块的起始位置。同一任务内不会重复，每个任务的密钥又不同，因此不会重用 |
| 归属 | 只存密钥的 SHA-256 摘要，用来核对，不能用来解密 |

密钥不写入数据库。拿到数据文件的人没有用户的 API 密钥，读不出内容，因此不需要另外发取回凭证。实测数据库文件中搜不到正文、提问和密钥 ✅。测试时要搜完整词句，只搜单个汉字会在密文里碰巧命中。

### 访问 New API

所有对外请求只从 `upstream.rs` 发出，客户端固定为：

| 设置 | 原因 |
|---|---|
| 不跟随重定向 | 密钥不会被带到别处 |
| 不自动重试、不复用空闲连接 | 复用的连接可能刚好被对方关闭，分不清请求有没有送达 |
| 不读取系统代理变量 | 密钥不会意外经过代理 |
| 连接 10 秒、无数据 10 分钟、总时长 30 分钟 | 连接超时可以确定没有发出，其余按可能已计费处理 |

只转发 `Authorization`、`Content-Type`、`Accept`，并把来源 IP 追加到 `X-Forwarded-For`。否则在 New API 看来全站用户是同一个 IP。

### 转发

`/backend/api/{路径}` 给不需要取回的请求用。只放行以下组合，其他一律 404：

| 方法 | 路径 |
|---|---|
| `GET` | `/v1/models`、`/api/usage/token/` |
| `POST` | `/v1/alpha/search`、`/v1/responses`、`/v1/chat/completions` |

收到什么就转什么，状态码和正文原样返回，流式内容边收边写，不写数据库。浏览器断开时立即中断上游。连不上 New API 时返回 502 和 `upstream_unreachable`。

### 重启、升级和退出

| 情况 | 处理 |
|---|---|
| 收到停止信号 | 不再接收新任务，最多等 8 秒让在途任务收完，其余保留已收到的部分并记为 `restarted`，提交后退出。Docker 默认给 10 秒 |
| 突然崩溃 | 下次启动时发现没有结束时间的任务，保留已提交的部分并补一条说明 ✅ |
| 升级镜像 | 数据卷保留，没取走的仍可取 |

任何情况都不会重新请求上游。原型实测强制结束后，已完成的内容完整，未完成的保留片段，上游请求次数不变 ✅。有长连接时正常退出只要 10 毫秒 ✅，前提是每个循环都监听关闭通知。漏掉任何一处都会一直等到超时，原型第一版就漏了。

### 容量

| 限制 | 值 | 超出时 |
|---|---|---|
| 单个请求或单个结果 | 100 MB | 413，或保留已收到的部分并说明 |
| 同一密钥的任务数 | 32，含等待取走的 | 503 |
| 全站任务数 | 400 | 503 |
| 内存：上传中、接收缓冲和未提交的内容 | 512 MB 与容器内存四分之一中较小的 | 503 |
| 磁盘：全部暂存内容 | 2 GB。放不下一个最大的结果时就不再受理 | 507 |

容器内存取 cgroup 和系统总内存中较小的。图片和对话合并计算。满了就拒绝新任务，不清退别人还没取的回答。例外是上游已判定密钥无效（401、403）的任务，名额用完时先清掉它们，否则随意编造密钥就能占满名额。

上传超过 30 秒没有新数据就放弃，回 400，说明请求没有发出。

### 日志

每个任务结束时写一行：编号前 8 位、`kind`、状态码、字节数、耗时、结果。不写密钥、密钥摘要、IP、提问、回答和上游报错原文。

### 实测数据

原型在本机（Apple 芯片的 Mac）上的结果，模拟上游，不含网络延迟 ✅：

| 项目 | 结果 |
|---|---|
| 空载内存 | 7.8 MB |
| 程序大小 | 7.7 MB（未去符号） |
| 12 MB 图片，提交后完整取回 | 25 毫秒 |
| 200 路同时输出，合计每秒约 5400 段 | 内容全部一致，内存 24 MB |
| 同上，从提交到收到首段 | 中位数 2 毫秒，最慢的 1% 为 19 毫秒 |
| 同上，CPU | 约占一个核心的三分之一 |

以上是原型的数据，正式版的结果和没有验证的项目见[验收报告](handoff/ACCEPTANCE-v0.5.0.md)。

## 4. CG 镜像与部署

### 镜像

分三步构建，最后一步只留程序和网页。

```dockerfile
# 1. 网页，与现在相同，另外生成 .br 和 .gz
FROM node:24.24.0-bookworm-slim AS web
# npm ci && npm run build && node scripts/precompress.mjs dist

# 2. 后端
FROM rust:1.94-alpine AS server          # 标签待核对，发布时写死完整版本
WORKDIR /app/server
RUN apk add --no-cache build-base cmake perl
COPY server/ ./
RUN CARGO_PROFILE_RELEASE_STRIP=symbols cargo build --release --locked

# 3. 运行
FROM alpine:3                            # 标签待核对，发布时写死完整版本
RUN apk add --no-cache ca-certificates && mkdir -p /data && chown 1000:1000 /data
WORKDIR /app
COPY --from=web /app/dist/ ./web/
COPY --from=web /app/dist/config.json ./dist/config.json
COPY --from=server /app/server/target/release/newchat-server /usr/local/bin/
USER 1000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 CMD ["newchat-server", "health"]
CMD ["newchat-server"]
```

- 运行用户仍是编号 1000，与现在 `node` 用户相同，已有的挂载权限不受影响。
- `/app/dist/config.json` 的位置不变，挂载了自定义配置的部署方不用改。
- `newchat-server health` 请求本机的健康接口，镜像里不需要 `curl`。
- 需要 `ca-certificates`，HTTPS 上游用系统证书。自签证书用 `SSL_CERT_FILE` 指定。
- 本机没有 Docker。推送 `alpha` 时由 GitHub Actions 构建镜像并[检查运行和升级](../scripts/check-image.mjs)，不发布 ✅。

### Compose

只多一个数据卷，没有新增服务和端口：

```yaml
services:
  new-chat:
    # 其余不变
    volumes:
      - new-chat-data:/data
volumes:
  new-chat-data:
```

没有挂数据卷时照常运行，只是删除容器后，还没取走的回答会丢失。`.env.example` 删去中继开关，加上 `API_UPSTREAM` 和说明。

### 反向代理

CL 写进 [DEPLOY.md](DEPLOY.md)。

```nginx
http2 on;                                  # 浏览器对 HTTP/1.1 站点最多开 6 条连接
location /backend/ {
  proxy_pass http://127.0.0.1:3000;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_set_header X-Forwarded-For $remote_addr;
  client_max_body_size 100m;               # 默认 1m，带图片的对话会被代理拒绝
}
```

代理直接拒绝时（常见的是 413），浏览器显示「反向代理限制了请求大小」和状态码，不再悄悄改走直连。

### 本机开发

| 命令 | 作用 | 需要 Rust |
|---|---|---|
| `npm run dev` | 只开网页，浏览器直连，与现在相同 | 否 |
| `npm run dev:full` | 同时启动后端，Vite 把 `/backend` 转过去。上游地址取自 `config.yml` 的 `apiBase`，由 [dev-config.ts](../scripts/dev-config.ts) 读取并传给后端，密钥不传 | 是 |
| `npm run check` | 现有四项，加上 `cargo fmt --check`、`cargo clippy -D warnings`、`cargo test` | 是 |

- `cargo` 的编译结果放在 `server/target/`，加进 `.gitignore`。
- 国内下载依赖很慢时，在本机 `~/.cargo/config.toml` 配置镜像源，仓库里不写死。实测官方源每秒十几 KB，国内镜像 25 秒下完全部依赖 ✅。
- [sync-main.mjs](../scripts/sync-main.mjs) 的排除清单加上 `server/tests/`。

## 5. CH 浏览器接入

### 接入点

1. [http.ts](../src/lib/api/http.ts) 的 `requestWithKey` 按[第 1 节](#每个请求走哪里)的判断选择前缀，有后端时用 `/backend/api`。模型列表、用量、搜索、记忆、追问、摘要都经过这个函数，一处改完。
2. [client.ts](../src/lib/api/client.ts) 的 `post(path)`：有 `threadId` 和 `reply` 的两个对话路径改为调用 `trackReply` 的 `send`，返回与直连相同的 `Response`。协议解析、工具、用量和错误处理都不用知道后端的存在。
3. 生图的 `imagePost` 和 `relay` 两条路合成一条：有后端时始终走任务。

`ChatRequest.imageReply` 改名为 `reply`，图文共用，并加上可选的 `agentId`、`prepare` 和 `accepted`。

### 传输

新文件 [backend.ts](../src/lib/api/backend.ts) 取代 `relay.ts`，图片和对话共用：

| 函数 | 作用 |
|---|---|
| `submitJob` | `PUT`。受理返回 `true`，明确没有受理就抛出后端给的原因，结果不明返回 `false` 由调用方改为查询 |
| `collectJob` | 反复 `GET`，返回一个流式 `Response`，状态码和类型与上游一致 |
| `requestJob` | 前两步连起来，在线提问和生图用它。已受理时回调 `accepted`，没读完时回调 `failed(gone)`，`gone` 区分「后端已没有」和「一直连不上，以后还能取」 |
| `dropJob` | `DELETE`，`keepalive`，失败不影响界面。断网时等联网后补发一次 |

从旧文件沿用的部分：40 秒没有数据就换新连接、退避重试、回到前台和恢复网络时立即重试、连续断线 1 小时才放弃。改动三处：

- **收到一段就交给解析器并推进位置。** 旧做法等一次查询读完才交出，断线时整段重取。
- **重试间隔放进 `timing`。** 测试里调小，修掉[遗留问题](#遗留问题)里偶尔超时的用例。
- **回答进行到一半时断网（`patient`），下一轮等联网后再提交。** 第一问断网仍立即报错。此时请求还没有发出，等待不会造成重复付费。

**连接数。** 主任务、3 个子任务、3 张图和后台取回可能同时占用 7 条以上连接。HTTP/1.1 下浏览器每个站点只有 6 条，占满后停止和提交都会排队。用 `performance.getEntriesByType("navigation")[0].nextHopProtocol` 判断，不是 `h2` 或 `h3` 时，本页同时进行的读取最多 4 个，前台优先。每次读取最多 25 秒，排队的一定能轮到。

### 提交一轮对话

新文件 [reply-jobs.ts](../src/lib/reply-jobs.ts) 的 `trackReply` 跟踪一次回答的各轮请求，返回 `send`、`settle`、`close`，按需加载。每一轮：

1. 等 `reply.prepare()`。普通聊天返回这一轮之前已累计的内容，工作任务等检查点落库。
2. 写入本机待取记录。同一条回答的上一轮记录在同一事务里被替换，随后删除上一轮的后端内容。
3. 持有 `nwafu:reply:<消息>:<main 或子任务编号>` 锁，提交并读取。锁按回答而不是按轮次命名，一直保持到整条回答结束，两轮之间其他标签页也不会插进来。
4. 受理后调用 `reply.accepted()`，界面显示可以关页，存档放慢。

**第 2 步写不进去时照常提交。** 本次回答仍能看完，只是关页后取不回，由现有的「本机记录保存失败」提示用户。浏览器没有 Web Locks 时也一样：能聊天、能断线续传，但不写待取记录。

### 不重复付费

| 情况 | 动作 |
|---|---|
| 后端明确回答没有受理（400、413、503、507） | 删掉本机记录，显示原因。由用户决定是否重发 |
| 代理回的 413，没有后端的响应头 | 同上，说明是反向代理的限制 |
| 其他任何提交错误，包括 502、504、超时和网页内容 | 只查原编号 |
| 确定已受理，读取时却收到 403、404 或网页 | 当作代理临时故障，继续查原编号 |
| 查询结果为 `none` | 报错「无法取回回答，渠道可能已计费」，保留已有内容 |
| 任务结果为 `upstream_unreachable` | 显示「后端没有连上 New API，请求没有发出」。管理员按提示检查 `API_UPSTREAM` |

[responses.ts](../src/lib/api/responses.ts) 的搜索回退要排除「可能已计费」的错误，沿用 [tools.ts](../src/lib/api/tools.ts) 的判断。直连的回退行为和测试不变。

### 任务计时

手机切后台时计时器被冻结，回来后 120 秒的无数据计时会立刻触发，把还在正常生成的任务停掉。请求被后端受理后，[Driver](../src/runtime/tasks/driver.ts) 不再启动这个计时，由后端判断上游是否中断。直连不变。

一次任务最多 30 分钟。手机锁屏超过这个时间，回来时计时会立刻到期。到期时正在生成的一轮留在后端，照常取回合并，已是最终答复就算完成。没做完的显示「从已保存步骤继续」，由用户决定，不自动接着做，否则 30 分钟的上限就没有意义。

### 截断说明

[chat-completions.ts](../src/lib/api/chat-completions.ts) 收到 `length` 或 `content_filter` 时，有没有后端都统一处理。普通聊天保留文字并加一条说明「回答达到长度上限，可能不完整」或「回答被渠道的内容过滤截断」。工作任务沿用现有的中断流程，错误说明改成同样的文字。

### 旧数据

v0.4.0 留在浏览器里的图片待取记录键名不变。升级会重启容器，那些图片已经取不到，按现有流程显示过期说明。

## 6. CI 取回与合并

### 本机记录

键为 `new-api-chat:<账号>:reply-job:<会话>:<消息>:<main 或子任务编号>`。一条回答同时最多一条主记录。

| 字段 | 用途 |
|---|---|
| `id`、`created` | 编号和提交时间 |
| `threadId`、`parentId`、`messageId`、`agentId` | 接回哪条消息、哪个子任务 |
| `task` | 工作模式的一轮。内容以检查点为准，不带 `before` |
| `keyId`、`model`、`protocol`、`search`、`custom` | 核对密钥，按原协议解析，还原重试所需的选项 |
| `before` | 这一轮之前的内容（思考、正文、图片、来源）。只用于普通聊天 |
| `settled` | 这一轮已完整读完并计过用量 |

新键不在[账号迁移](../src/features/auth/oauth-history.ts)的范围内，备份只读会话，两处都不会带上。`before` 直接保存开始前的内容，因此不需要比较文字前缀或计算边界。

### 只读回放

**两个协议解析器都不拆。** 把取回的 `Response` 交给原来的 `streamResponses` 或 `streamChatCompletions`，配一个不做任何事的 `TaskDriver`：

```ts
class NeedsTools extends Error {}

const replay = (search: boolean): TaskDriver => ({
  rounds: 2, final: false, lenient: true,
  before: async () => search ? { tools: [{ type: "web_search" }] } : {},
  execute: async () => { throw new NeedsTools() },   // 遇到工具调用就停下，不执行
  review: async () => false, hostedSearch: () => false,
  received() {}, clearIdleTimer() {},
})
```

`post` 第一次返回取回的响应，第二次直接抛错。`enabledTools` 和 `requiredTools` 传空数组。`lenient` 是给 `TaskDriver` 新增的可选字段，普通聊天传 `true`，让缺少 `finish_reason` 的渠道与在线时一样算正常结束。工作任务不传。之前几轮已画好图片时传 `drawn`，最后一轮没有文字也和在线时一样算完成。

12 种响应已实测，请求次数都是 1 ✅：

| 响应 | 结果 |
|---|---|
| 两个协议正常结束，含末尾用量和搜索引用 | 正文、用量、来源齐全 |
| 两个协议要求调用工具 | 抛出 `NeedsTools`，之前的正文保留 |
| `length`、`content_filter` | 保留文字并报错。说明文字按上文修改 |
| 只有 `[DONE]`、直接结束 | 不加 `lenient` 时报「未完整返回」 |
| 流内错误、HTTP 429 | 显示原因 |

解析器是单独下载的文件，**先下载好再读取后端**。断网或站点刚升级时下载不到，就不动后端的内容，以后再取。

[model-adapter.ts](../src/runtime/model-adapter.ts) 里累计思考、正文、图片和来源的那段循环体抽成一个小函数，在线和回放共用，保证两边内容一致。

### 合并

从 [image-history.ts](../src/lib/image-history.ts) 的 `mergeImage` 抽出公共部分，放在 [merge-history.ts](../src/lib/merge-history.ts)，文字的合并在 [reply-history.ts](../src/lib/reply-history.ts)：在一个事务里读会话和存档、修改一条消息、写回、删除待取记录。图片和文字各传一个修改函数。

文字的合并在这个事务里一次做完：

1. 待取记录已不存在，说明会话已删除或别处已处理，放弃。
2. 消息已是完成状态，说明在线时已写入，只删记录。
3. 否则内容换成 `before` 加本轮结果，保留消息里已合并的图片和图片失败的原因。没取完就停止或出错时，本机存档更长就用存档。写入完成、出错或「还有步骤没完成」的状态。
4. `settled` 为假时计入用量。
5. 删除待取记录和同编号存档。只有当前位置仍是原提问时，才移到这条回答。

事务提交后再发 `DELETE`。重复合并的结果相同，因此刷新、多个标签页、确认丢失都不需要单独处理。

**图文先后。** 图片合并现在会把同一条回答的存档标成完成并删除。改为先看这条回答有没有待取的文字记录，有就只放图片，不动状态和存档。

### 在线结束

一轮完整读完时，在同一事务里计入用量并把记录标成 `settled`。最终消息写入历史后，与 `settleImages` 在同一处删除已 `settled` 的记录并发 `DELETE`。没读完就结束的记录留着，由取回补上。用户点停止时立即删记录并发 `DELETE`。

**一个容易写错的地方。** 任务结束时会触发中止信号，与用户点停止走同一个事件。每轮读完后要先移除监听，否则会误删还没合并的内容。

### 调度

把取回从单个会话挪到账号层，没打开的会话也能取回。图片用同一个入口。全部逻辑在 [recovery.ts](../src/lib/recovery.ts)，按需加载。

- 登录就绪、恢复网络、回到前台、某条记录的锁释放时，扫描全部图文记录。
- 用 Web Locks 逐条占用，占不到就跳过。同时最多取 2 条，已经取到本机的先合并。
- 正在看的会话每 0.5 秒显示一次已取到的内容，这条回答显示为生成中，可以停止。[use-collected.ts](../src/app/use-collected.ts) 负责显示，只替换这一条，不写入本机。其他会话只在完成时合并。
- 另一个标签页正在处理的，本页只等待。对方释放锁后重读历史，没做完就接手。在本页点停止时，按对方当前的一轮处理。
- 合并写不进本机时，会话立即退出生成中的状态并提示，记录和后端的内容都保留，下次再合并。
- 取回途中断网或关页，记录保留，等恢复网络、回到前台后再试，不原地重复。
- 取回的结果是 401 时，先写进历史，再让登录失效。否则重新登录后会再取到同一个 401。
- 合并后发一个只带会话编号的事件。对应会话已挂载、空闲且没有切换分支时重读历史。有新提问或草稿时不打断。
- [自动返回](../src/app/chat-state.tsx)的条件不变，`pendingThreads` 加上文字记录，只算 90 分钟内、没有被其他标签页占用的。锁定和归档的会话等用户打开后再取。
- 取回用 `thread.import` 更新界面，不经过运行时，因此不会触发记忆、追问和定时检查。

### 存档放慢

后端已受理时，那里有完整内容，本机存档只用于过期后的兜底。`ReplyDraft` 从 300 毫秒改为 5 秒，隐藏时也不再逐段写入。[Checkpoint](../src/runtime/tasks/checkpoint.ts) 的正文定时从 350 毫秒改为 5 秒，工具、审批、预算和子任务变化仍立即写入。不新增存档格式。

## 7. CJ 工作模式

中高强度的回答会自动进入工作模式，这是最常用的路径，不能只做普通聊天。

### 接回结果

引擎和子任务调度各传自己的 `reply`，子任务带 `agentId`。`prepare` 等检查点写完，所以上一轮的工具结果一定已在本机。

| 取回的结果 | 写入检查点 |
|---|---|
| 主任务给出正文，且原有完成条件都满足 | 更新正文和来源，标为完成 |
| 主任务给出正文，仍有步骤、子任务或研究报告没完成 | 更新正文，保持中断 |
| 主任务要求调用工具 | 更新正文，保持中断 |
| 子任务给出结论 | 写入该子任务的结论和来源，标为完成。恢复时不用重做 |
| 出错或过期 | 保留已有内容，显示原因 |

完成条件从 [engine.ts](../src/runtime/tasks/engine.ts) 的 `run()` 末尾抽成函数共用，不另写一套。取回后从 `uncertain` 去掉 `model`，其他待核对项保留。

### 回来后自动接着做

现在中断的任务要用户点「从已保存步骤继续」并确认，因为中断的那次请求可能白付了钱。有了后端，那次请求的结果已经拿回，接着做就是原任务本来的下一步，不必再问。

同时满足以下条件时，[task-recovery.tsx](../src/components/assistant-ui/elements/task-recovery.tsx) 自动调用现有的恢复流程：

- 这条回答的待取记录都已合并，`uncertain` 为空。没有取回失败，也不是用户主动停止。
- 任务不在等用户回答，也不涉及只读、局部修订和本地文件夹授权（现有 `resumable` 的限制）。
- 会话正开着且可见，这条是最后一条回答，输入框为空，用户没有开始别的操作。
- 账号、密钥、模型、项目与原任务一致（现有 `matches` 的判断）。
- 是本页刚取回的结果，并且还没有为它自动恢复过。这个标记只在内存里，用一次就作废，刷新后不会凭旧状态自动运行。

`uncertain` 里没有副作用的调用（等待子任务、更新计划、计算、读文件等）不必核对，取回后一并去掉。取回时占用任务的共享锁，其他标签页正在恢复同一任务就不动检查点。

不满足时显示原来的按钮。没打开的会话标为等待处理。次数仍受原任务的总上限约束，时间重新计。

取回期间这条回答没有在本页运行，停止和发送与普通回答相同。等着接着做的任务会推迟同一会话的定时检查，最多十分钟。

恢复时模型要重新决定下一步，比没有中断多一次请求。

## 8. CK 进度、入口和可选请求

### CK-1 取回状态和隐私提示

用现有的消息内状态、错误区和更多操作，中英文同时交付。不新增首页卡片、顶栏或常驻开关。状态沿用 [image-progress.ts](../src/lib/image-progress.ts) 的做法，不写进消息。

| 条件 | 中文文案 | 操作 |
|---|---|---|
| 已受理，还没有文字 | 已在后台生成，可以关闭网页。 | 停止 |
| 已受理的工作任务 | 本轮已在后台生成。关闭网页后，回来会接着做。 | 查看进度、停止 |
| 断线或重新打开 | 正在取回原回答。 | 停止 |
| 临时聊天或直连 | 不提示，与现在一致 | 停止 |
| 后端没有连上 New API | 后端没有连上 New API，请求没有发出。请联系管理员检查 API_UPSTREAM。 | 重试 |
| 后端正在重启或已满 | 显示后端给出的原因和状态码 | 重试 |
| 写本机失败 | 回答还没存到本机。请清理存储空间后重试。 | 重试 |
| 过期或无法确认 | 无法取回完整回答。已保留收到的内容，渠道可能已计费。 | 重新生成 |

- 有上游说明时，显示状态码和脱敏原文，不用上表的固定文案。
- 登录、密钥设置和站点说明写明：提问、上下文和密钥会经本站后端转发给 New API，后端不保存密钥和提问。回答加密暂存，存到本机后删除，最长保留 1 小时。临时聊天只转发不保存。自填地址直连。
- 取回完成后按现有规则发一次完成提醒，不自动打开成果、不解锁、不跳走。
- 界面改动与 `apps/docs/public/screenshot/examples/chatgpt.png` 并排核对。

**进度默认不请求模型。** [任务活动](../src/components/assistant-ui/elements/task-activity.tsx)先显示已完成步骤、当前步骤、待审批项和最后收到内容的时间，不猜百分比。`statusAsk` 开启时保留「请 AI 解释进度」，点击前说明可能计费。

### CK-2 合并重复入口

以现有菜单、资料库和设置弹窗实现。保留 assistant-ui 结构、快捷命令、键盘焦点与旧配置读取。共用选择函数和能力判断，旧入口仍可到达原有功能。

| 位置 | 当前行为 | 本版交互与兼容要求 |
|---|---|---|
| [侧栏图像](../src/components/assistant-ui/elements/thread-list.aui.tsx)、[资料库](../src/components/layout/library.tsx) | 侧栏点“图像”直接切换生图，可能清掉当前编程或研究选择。输入框和工具菜单也能创建 | 侧栏打开本机图片，默认生成图，可切上传图。打开不改模式、输入、附件，不发请求。“＋”保留创建，`/image`、工具菜单和图片列表的创建操作复用选择逻辑。看历史不依赖当前模型能否生图 |
| [联网与深度研究](../src/components/assistant-ui/elements/chat-tools.tsx) | 研究已要求联网，用户还可以重复选中搜索 | 保留单独搜索与深度研究。研究期间在原菜单标明已包含联网，避免出现两个相同要求或重复徽标。退出研究恢复先前的手动选择，期间若权限变化按最新能力复核 |
| [账户菜单](../src/features/account/account-menu.tsx)、[设置](../src/components/layout/settings-dialog.tsx) | “个性化”实际打开助手。通用和个性化各有一个记忆开关 | 账户菜单与设置均进入同一个“个性化”，可直达助手、自定义提示词和记忆管理。只在此保留一个记忆开关。兼容旧 `assistants`、`customPrompt` 的直达和返回焦点，复用原表单，切换分类保留未保存文字。关闭记忆仍可查看、删除旧项，导入内容照旧待确认 |
| [模型管理](../src/features/models/model-manager.tsx)、[聊天选项](../src/lib/chat-options.tsx)、[快捷命令](../src/components/assistant-ui/elements/composer-trigger.tsx) | “本机工具调用”还会影响编程和工作模式。模型 `tools=false` 时，`/code` 和“＋编程”可用性不一致 | 模型能力文案改成“工具调用”，说明影响范围。按站点开关、模型能力、用户许可和当前模式统一计算可用性。菜单、斜杠、发送与重试调用同一判断，提供不可用原因，保留退出旧模式的路径 |

**图片筛选。** 复用 [listFiles](../src/lib/files.ts)。`generated` 也包含文档成果，必须检查真实图片数据。保留没有原件的旧消息图片，排除扫描页、非图片成果、锁定会话和临时聊天。后台合入新图时刷新已打开的列表，手机抽屉收起后弹窗仍可用。选择旧图沿用[附件校验](../src/features/attachments/adapter.ts)，重画或局部修改仍校验原分支、元数据和格式。不能凭跨会话图片编号取得编辑权限。不新增图库表或上传历史图片。

**选择范围。** 区分站点和用户允许的工具、模型能调用的工具、这一问指定必用的工具。保留“＋编程”的会话级选择和 `/code` 的单次选择，保留中高强度自动工作与关闭统一模式后的手动选择。工作模式关闭时仍可按原能力单次生图。既有模式失效时允许退出，不能悄悄改变旧问题的要求后再发送。

### CK-3 减少可选调用与多页重复检查

[应用运行结束处理](../src/app/App.tsx)、[追问生成](../src/runtime/model-adapter.ts)和[记忆提取](../src/features/memory/store.ts)在两个选项同时开启且满足条件时，一轮可能再发两次非流式模型请求。`summary`、`statusAsk`、`memory`、`suggestions` 当前默认关闭。保留默认值和用户已经选择的自动行为，旧配置不静默改义。

| 触发 | 处理 | 验证方式 |
|---|---|---|
| 用户查看进度、取回、切分支、刷新 | 只读已有结果。给完成事件区分正常生成与历史重放，拦住自动摘要、追问、记忆和解释 | 上述动作新增模型请求均为 0 |
| 用户需要追问建议或摘要 | 保留已选择的自动追问，增加按需获取的方式。摘要保留手动触发。提示可能计费，复用原非流式请求 | 同一回答同一动作进行中防重复点击，过时响应不能写入新分支 |
| 用户已启用记忆 | 保留现有自动提取，提供仅手动管理的选择。按账号、消息与版本去重。换号、锁定、删除和临时聊天沿用隐私限制 | 只有满足原条件的正常完成事件可以自动提取。批量提取跨消息内容留待另行评估 |
| 定时检查到期 | [runner.ts](../src/features/schedule/runner.ts)已有存活锁，但每页都会启动分钟计时器。改为同一账号仅持锁页计时，退出后交接。保留[逐项和会话锁](../src/features/schedule/run.ts) | 其他页接手时重读最新时间，区分首次打开与接班。无页面时不调度，重开沿用错过次数规则，不自动补发 |

定时检查在挂载会话前和派发前复核本机待取状态、身份、锁定及分支。仍有未结清生成、原回答尚未合并或正在等待用户决策时顺延。已持久化、仅剩确认待发的结果不阻塞新消息。计时与后台取回都不需要服务器存储用户密钥或定时计划。

**只有一页计时的做法。** 先占到 `schedule-open:<账号>:timer` 锁的标签计时。后台标签可能被系统冻结，所以切到前台的标签用 `steal` 直接接管，被接管的标签重新排队。**只有收到 `AbortError`（被接管）时才重新排队。** Safari 在页面刷新或关闭时会让锁请求立刻报错，若一律重试就是死循环，整个标签页会卡住。

### CK-4 手机上的四个问题

计划里没有这一节。用 iPhone 模拟器实测时发现，都已修复并加了用例。

| 问题 | 原因 | 处理 |
|---|---|---|
| Safari 刷新页面时标签页卡死 | 本版 CK-3 引入。见上一段 | [runner.ts](../src/features/schedule/runner.ts) 只在被接管时重新排队 |
| 任务自动接着做时弹出键盘，挡住半个屏幕 | assistant-ui 在开始生成时让输入框获得焦点 | [keyboard.ts](../src/lib/keyboard.ts) 的 `hideKeyboard`，用户没在输入时收起。桌面不变 |
| 还没收到内容时点停止，最多等 25 秒才生效 | v0.4.0 就有。Safari 会把 `AbortSignal.any` 合并出的信号当垃圾回收，请求收不到中断 | [compat.ts](../src/lib/compat.ts) 的 `anySignal` 一律用自己写的合并，lint 禁止直接用原生的 |
| 切后台一段时间再回来，回答已收完并存好，屏幕却停在一半，刷新才显示 | v0.4.0 就有。iOS 会回收系统的网络进程，页面里已有的 `MessageChannel` 从此收不到消息，React 靠它安排渲染 | [render-channel.ts](../src/app/render-channel.ts) 在 React 之前加载，提供一个 200 毫秒没有回应就重建通道的 `setImmediate`。React 记下后立即从 `window` 移除，其他库不受影响 |

## 9. 以后的扩展

本节只说明方向和 v0.5.0 要守住的边界，不是任务。每个版本单独立项、单独审核。

### 现在就要守住的边界

| 边界 | 以后靠它做什么 |
|---|---|
| 接口都在 `/backend/` 下 | 不与 New API 的 `/v1`、`/api` 冲突，同域名部署也能继续加接口 |
| 鉴权集中在 `api.rs` 的一个函数，返回 `owner` | v0.6.0 换成登录会话，任务内核不用改 |
| `jobs.owner` 是不透明的字节 | 可以从密钥摘要换成用户编号 |
| SQL 只在 `store.rs`，结构变化只走迁移 | 加表不影响现有数据，以后可换 PostgreSQL |
| 对外请求只在 `upstream.rs` 发出 | 服务器端任务直接复用同一套安全设置 |
| `jobs.rs` 不知道请求来自浏览器 | 服务器端任务也可以登记任务，页面照常续取 |

不预先建空的模块、空表和开关。用到时再加。

### v0.6.0 账号、云端记录和同步

- **登录。** 沿用现有的 New API OAuth，换码移到后端，浏览器只拿 `HttpOnly` 的会话 Cookie。手动填写密钥的用户保持本机模式。
- **数据。** 新增 `users`、`sessions`、`threads`、`messages`、`files` 五张表。会话格式沿用现在的备份格式，导入导出代码可以复用。
- **同步。** 浏览器仍以本机为先，联网后按会话版本号上传和拉取，冲突时保留两份。离线可用。
- **开工前要定的事。** 是否默认开启、怎么征得同意、服务器上的内容怎么加密、怎么彻底删除、备份怎么做。

### v0.7.0 服务器端任务

- **执行器。** 在后端运行现在 [engine.ts](../src/runtime/tasks/engine.ts) 的循环：调用模型、搜索、生图、分派子任务。每一轮模型请求仍登记成一个任务。
- **留在浏览器的工具。** 本地文件夹、网页预览和需要用户授权的操作只能在浏览器做。遇到时任务暂停，等用户回来。
- **保管密钥。** 执行期间后端要持有用户的 API 密钥，只能用服务器主密钥加密保存，到期删除，并单独征得同意。这与 v0.5.0「密钥不落盘」的承诺不同，所以不能悄悄加进来。
- **定时检查。** 改由后端计时，不再要求网页开着。

## 任务分工

按 CE 至 CL 串行交付，CK 分三步提交，共用一行状态和一份交接说明。每卡含对应单测、总表自己的状态行和 `docs/handoff/<任务号>.md`。

| 卡 | 独占路径 | 交给下一卡 |
|---|---|---|
| CE | `AGENTS.md` 的约束、`server/` 的 `Cargo.*`、`public-env.json`、`src/{main,config,site,api}.rs`、`tests/{config,site}.rs`、`tests/config-cases.json`、`src/config/site.test.ts`、`package.json` 的自查命令、`.gitignore` | 能提供现有网页的后端 |
| CF | `server/migrations/`、`server/src/{api,jobs,store,upstream}.rs`、`server/tests/{jobs,forward}.rs` | 完整的后端接口 |
| CG | `Dockerfile`、`.dockerignore`、`docker-compose.yml`、`.env.example`、`.github/workflows/`、`deploy/*.mjs`、`scripts/{public-env,precompress,dev-config,sync-main}.*`、`src/config/site.ts`、`package.json` 的 `dev:full` | 测试镜像、本机联调命令 |
| CH | `src/lib/api/{backend,relay,http,client,responses,chat-completions,tools,images}.ts`、`src/lib/types.ts`、`src/lib/reply-jobs.ts` 的提交部分、`src/lib/image-jobs.ts`、`src/runtime/tasks/driver.ts`、`src/test/backend.ts`、`scripts/image-relay.ts`，以及 `imageReply` 改名涉及的调用处 | 在线续取，旧中继已删除 |
| CI | `src/lib/{reply-jobs,image-jobs,image-history,reply-drafts,storage}.ts`、`src/runtime/{model-adapter,reply-draft}.ts`、`src/app/{App,chat-state}.tsx`、`src/features/usage/store.ts` | 普通聊天的取回、图文统一调度 |
| CJ | `src/runtime/tasks/{engine,scheduler,checkpoint,recovery,state}.ts`、`src/components/assistant-ui/elements/task-recovery.tsx`、`src/lib/reply-jobs.ts` 的任务合并 | 任务取回和自动接续 |
| CK-1 | `src/components/assistant-ui/elements/` 的消息与任务提示、`src/lib/image-progress.ts`、`src/components/layout/chat-error.tsx`、`src/app/chat-errors.ts`、`src/features/auth/{api-key-dialog,oauth-key-picker,auth-notice}.tsx`、`src/features/attention/`、`src/i18n/` | 状态、隐私说明和提醒 |
| CK-2 | `src/components/assistant-ui/elements/{thread-list.aui,chat-tools,composer-trigger}.tsx`、`src/components/layout/{library.tsx,settings-context.ts,settings-dialog.tsx}`、`src/features/account/{account-menu,account-details}.tsx`、`src/features/models/model-manager.tsx`、`src/lib/{files.ts,chat-options.tsx}`、`src/runtime/model-adapter.ts` 的能力复核、`src/i18n/` | 图片筛选、研究与联网、个性化、能力判断 |
| CK-3 | `src/features/{schedule,memory}/`、`src/app/App.tsx` 的完成事件、`src/runtime/model-adapter.ts` 的可选请求、`src/components/assistant-ui/elements/follow-ups.tsx`、`src/lib/chat-options.tsx`、`src/components/layout/settings-dialog.tsx`、`src/i18n/` | 按需追问、记忆偏好、单页计时 |
| CL | `tests/e2e/`、`docs/DEPLOY.md`、`docs/PROJECT.md`、中英文 README、`deploy/nginx.conf`、`public/third-party-licenses.txt`、版本文件、`docs/handoff/ACCEPTANCE-v0.5.0.md`，以及[遗留问题](#遗留问题)涉及的文件 | 验收证据、启用和回退说明 |

### 协作规则改为

CE 先改 [AGENTS.md](../AGENTS.md)，再写代码。

> - **只有一个轻后端**，用 Rust 写，放在 `server/`。它提供网页，把请求转给部署配置中指定的 New API。对话和生图的回答加密暂存在 SQLite，浏览器确认保存后立即删除，生成完成后最长保留 1 小时。其他请求只转发，不保存。后端不解析内容，不执行工具，不存提问、密钥、账号和历史。没有后端的静态站点由浏览器直连。
> - **密钥只发往配置里的 `apiBase`**。不写日志，不进 URL 查询参数，不提交到仓库。有后端时，密钥经本站后端转给部署方配置的 New API，不落盘、不记日志。

「自查」一条补充：改了 `server/` 的任务需要 Rust 1.94 以上。

### 怎么测试

| 层 | 工具 | 说明 |
|---|---|---|
| 后端单元测试 | `cargo test` | 配置、响应头、加密、事件边界 |
| 后端集成测试 | `cargo test` | 启动真实的后端和模拟上游，走真实 HTTP。时限可由测试调小，不靠长时间等待。强制结束和停止信号用编译好的程序测 |
| 前后端契约 | Vitest | `src/test/backend.ts` 启动编译好的后端，浏览器代码连它。取代现在直接引用 TypeScript 中继的写法 |
| 浏览器 | Playwright | 同一个后端程序提供网页，与镜像一致。用 `node:sqlite` 打开临时数据库核对是否清空，不为测试增加接口 |

## 验收矩阵

全部使用本机模拟 New API。用可控的分段、断点、假时钟和请求计数，不靠长时间等待。新的浏览器用例登记到 [Playwright 清单](../tests/e2e/playwright.config.ts)。

| 编号 | 怎么做 | 必须看到 |
|---|---|---|
| V01 | 两种协议各做一次普通聊天和一次工作任务，首字前关闭最后一个页面，上游完成后重开 | 问题和回答各一条，正文、来源、用量与不断线一致，上游各一次 |
| V02 | 在首段、中文字符中间、事件中间和末尾用量处断网 | 无乱码、缺字、重字 |
| V03 | A、B 同时生成，去 C 输入草稿，关页后反序完成，重开 | A、B 都已入库，C 的草稿和当前页面不受影响 |
| V04 | 两个标签页同时取回，一页持锁后关闭。另测无 Web Locks | 只合并一次、只计一次用量，锁释放后可接手。无锁时能正常聊天，关页后不取回 |
| V05 | 提交时回执丢失、代理回 502 和网页。另测代理回 413、后端回 413、503、507 | 前者上游只有一次请求。后者上游没有请求，原因和状态码可见 |
| V06 | 合并前刷新、事务中止、空间不足、`DELETE` 丢失、过期 | 不丢取回机会，重试后只有一条回答和一次用量。过期后读不到 |
| V07 | 换密钥、换账号、退出再登录 | 错误身份读不到也删不掉。原身份在期限内可取 |
| V08 | 冻结、卸载、点停止、断网时点停止、删除会话、清空、PIN 锁定、归档 | 离开不取消，停止只影响当前回答。删除后不复活，锁定和归档不自动打开 |
| V09 | JSON、空结果、流内错误、直接结束、截断的工具调用、401、403、429、5xx、含模拟密钥的错误、`length`、`content_filter` | 片段保留，原因可见且脱敏。截断不显示成正常完成 |
| V10 | 任务在工具调用后关页、等待授权时关页、子任务并行时关页、预算用完后关页 | 取回期间没有工具执行和模型请求。子任务结论不用重做 |
| V11 | 逐条满足和破坏自动接续的条件 | 满足时只自动恢复一次并做完。任一条不满足时只显示按钮 |
| V12 | 图片先到、文字先到、两者同时到。另测没打开的会话 | 图、文、工具记录各一份，一次完成提醒 |
| V13 | 强制结束后端时留下进行中、已完成、已过期的任务，再启动。另测磁盘写满、达到各项上限、正常停止 | 已完成可取，进行中的保留片段并说明原因，过期不可读，不重新请求上游 |
| V14 | 检查数据库文件、日志、公开配置、备份和静态下载，访问未放行的路径，上游重定向 | 没有明文正文、密钥和提问，不转发到别处 |
| V15 | 有后端、没有上游地址、容器连不上上游再恢复、纯静态、自填地址、临时聊天 | 每种情况的请求去向与[第 1 节](#每个请求走哪里)的表一致。直连的请求与 v0.4.0 逐字节一致 |
| V16 | 每 100 毫秒一段共 50 段。另测断线一次、静默 60 秒、代理缓冲、慢读 | 正常不超过 2 次 GET，断线一次不超过 3 次。静默和缓冲时最终内容一致，慢读不拖慢入库 |
| V17 | 约 1 MiB 的会话，4 秒内追加 10 次正文。另测工具和审批变化 | 整个会话的写入从 10 次降到不超过 1 次，工具和审批仍立即写入 |
| V18 | 2、16、64、200 路并发，对比直连与经过后端 | 本机模拟下首字中位数比直连多不超过 50 毫秒，200 路时内容全部一致，内存不超过 100 MB |
| V19 | HTTP/1.1 下主任务、3 个子任务、3 张图同时进行，再点停止 | 停止在 1 秒内送达，每一路最终都完成 |
| V20 | 独立搜索不可用，内置搜索的提交回执丢失 | 只查原编号，不改成无搜索重问。直连的回退测试不变 |
| V21 | 切换模型能力、站点开关和用户许可，比较「＋」、`/code`、`/image`、研究与联网、发送及重试 | 不可用原因一致，已有模式能退出。研究退出后恢复原来的联网选择 |
| V22 | 侧栏看历史图、无原件旧图、扫描页、锁定与跨分支图片。切换个性化、助手和提示词 | 查看不发请求、不改草稿。记忆只有一处开关，旧入口和未保存文字保留 |
| V23 | 打开进度、取回、按需追问、启用旧自动偏好。三页同时到达定时检查时间，再逐个关闭 | 查看和取回不增加模型请求。同账号只有一个计时器，接班不重复 |
| V24 | 把 v0.4.0 的配置用例全部交给 Rust 版：每个环境变量、文件与变量合并、无效值、密钥字段 | 生成的公开配置与 v0.4.0 一致，只多一个 `backend`。报错不含配置值 |
| V25 | 对网页里的每个文件和一组不存在的路径，比较 v0.4.0 容器与新后端的状态码、类型和响应头 | 除压缩方式和 `Date`、`ETag` 外完全一致，不一致的逐条说明 |
| V26 | 经过转发读取模型列表和用量、搜索、临时聊天，中途关页，上游返回 401 和 429 | 内容和状态码原样返回，关页后上游立即断开，数据库没有新增内容 |
| V27 | 用 GitHub Actions 构建测试镜像并启动，跑健康检查、一次模拟对话、删除并重建容器 | 数据卷里的回答仍可取，运行用户不是 root，镜像里没有 Node。记录镜像大小 |
| V28 | v0.4.0 的 `docker-compose.yml`、`.env` 和挂载配置一字不改，只换镜像。覆盖完整地址、同源地址、只有浏览器能访问的地址、`RELAY_UPSTREAM`、中继开关为真和为假、有无数据卷 | 都能正常打开、登录和聊天，浏览器里的会话、设置和登录状态不丢 |

### 遗留问题

以下来自历次交接说明，CL 已逐条处理。

| 问题 | 出处 | 结果 |
|---|---|---|
| 模拟器切后台时出现过一次「本机记录保存失败」 | [CA](handoff/CA.md) | **没有再出现。** 在模拟器里强行结束系统的网络进程（IndexedDB 就在其中），再回到前台提问，保存正常，`idb-keyval` 会自动重新打开数据库。最可能的原因就是这个进程被系统回收的瞬间正好在写。没有另加错误名称和操作名 |
| 关闭成果后偶尔没有回到原阅读位置 | [CA](handoff/CA.md) | **不是产品问题。** 用例在文字还在逐段显示时就量了位置。改为等显示完再量，重复 36 次全部通过 |
| 两个标签页同时改同一会话的元数据 | [BG](handoff/BG.md) | 已由 `mergeCustom` 的三方合并处理，有用例 |
| 旧标签接手任务 | [BG](handoff/BG.md) | `claimRecovery` 接手前重读存档，有用例 |
| 追加写入失败后重试 | [BG](handoff/BG.md) | 已有用例覆盖，见 `pages.spec.ts` |
| 错过次数写入失败 | [BG](handoff/BG.md) | 提示并停表，恢复后不补发，见 `runner.test.ts` |
| 另一标签在定时请求开始后手工发问会并发 | [BG](handoff/BG.md) | 新增用例，两边的问答都保留 |
| `relay.test.ts` 的「连接失效时自动换新连接」偶尔超过 5 秒 | [CB](handoff/CB.md) | 文件已换成 `backend.test.ts`，重试间隔在测试里调小，没有放宽时限 |

### CL 交付检查

- 每卡 `npm run check` 通过。CL 另跑 `npm run test:browser`，不跳过。中英文首屏各不超过 450,000 字节，调度器不超过 2,000 字节，取回逻辑按需加载。
- 浏览器关闭测试必须真的关闭页面，不能只派发 `visibilitychange`。
- 输出一张「不断线」与「关页后重开」的逐项对照表，附上游请求数和数据库终态。
- 仓库里搜不到仍在使用的 `relay`、`中继` 代码和配置，历史文档除外。
- 镜像、反向代理、HTTPS 上游、真实渠道、实体手机分别列出结果，没验证的写「未验证」。真实密钥由负责人自行核对。
- 升级说明写清：全部聊天请求都会经过本站后端、中继开关已取消、怎么填 `API_UPSTREAM`、怎么挂数据卷、不保证降级。
