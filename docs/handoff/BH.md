# BH 生成中断后保留回答、旧版浏览器兼容

## 做了什么

**一、生成中切后台或断网，回答不再丢失**

assistant-ui 要等一轮结束才写历史，生成中的内容只在内存里。手机切后台后，页面被系统冻结或回收，重新打开时只剩提问。

现在普通对话在生成过程中写入本机，做法和任务模式的 `Checkpoint` 相同：

- 收到内容后最多 1 秒写一次，连续收到的内容合并成一次写入。页面隐藏、关闭或冻结（`visibilitychange`、`pagehide`、`freeze`）时立即写入。
- 存档状态记为 `incomplete / error`，错误分类为 `network`，说明为「回复未完成，已保留收到的内容。」（已有中英词条）。页面被回收后重新打开，能看到已收到的内容、错误条和「重试」。
- 存档还带上 `mode`、`effort`、`requiredTools`、`preset`，与 `withChatErrors` 出错时写入的字段一致。重试仍沿用原提问的必用工具。
- 正常结束、出错和手动停止时，运行时用同一个消息编号覆盖存档，不会多出一条。适配器的 `finally` 先等最后一次存档写完，运行时才写最终结果，旧存档不会盖掉完整回答。
- 「生成中」「搜索中」这两类临时状态不写入。临时聊天不写入。会话删除或清空后不再写回。
- 写入失败时触发 `historyErrors`，输入框下方显示「本机记录保存失败」，后续写入照常进行。

**二、iOS 16.4 和 Safari 17.3 以下的兼容问题**

`URL.canParse`（Safari 17、Chrome 120 起才有）和 `AbortSignal.any`（Safari 17.4 起才有）在旧系统上不存在。Vite 默认构建目标是 Safari 16.4，只转换语法，不补缺失的接口。缺少它们时：

- 联网搜索的来源、自带搜索的引用和来源显示失败（截图里的 `URL.canParse is not a function`）。
- 返回图片链接的生图失败。
- 任务模式的来源、导入带来源的备份失败。
- 任务模式、OAuth 登录、切换密钥、代码运行失败。

新增 `src/lib/compat.ts`。4 处 `URL.canParse` 换成 `parseUrl`，9 处 `AbortSignal.any` 换成 `anySignal`。`.oxlintrc.json` 新增 `no-restricted-properties` 规则，禁止在源码里再用这两个接口；测试文件需要模拟它们，所以不受此规则限制。

## 拿了哪些现成的，自己写了哪些

- 现成的：`saveProgress`（一个事务内读改写，只替换这条回答，提问还没写入时返回 false），以及 `Checkpoint` 的单写队列、事件监听和 `onHistoryRemoval` 的写法。
- 自己写的：`ReplyDraft`（结构照抄 `Checkpoint`，去掉任务状态），以及 `parseUrl` 和 `anySignal`。

## 对外提供什么

- `src/lib/compat.ts`
  - `parseUrl(value)`：返回 `URL`；无法解析时返回 `undefined`。
  - `anySignal(signals)`：浏览器支持时直接用原生 `AbortSignal.any`，否则手动合并，任一信号中止时随之中止并沿用原因。
- `src/runtime/reply-draft.ts`
  - `new ReplyDraft({ account, threadId, parentId, messageId }, delay = 1000)`
  - `update(content, custom)` 记下最新的累计内容并安排写入。
  - `close()` 停止存档并等待最后一次写完。
- `saveProgress` 的参数放宽为只需 `account`、`threadId`、`parentId`、`messageId`，`resumedFrom` 可选。任务检查点的调用不变。
- 测试辅助 `src/test/legacy.ts` 的 `legacyBrowser()`：模拟缺少这两个接口的浏览器。

## 和任务卡不一致的地方，以及原因

- 方案里 `reply-draft.ts` 静态导入 `saveProgress`。这样做英文首屏 JS 会超出 450 kB 的上限（449031 → 454606 字节），所以改成创建存档时就开始动态加载 `tasks/recovery`。此时请求刚发出、网络在线，之后断网不影响写入。改完后英文首屏为 449674 字节。
- 页面级的临时聊天测试放进 `App` 跑时，会在环境销毁后才加载懒加载模块，报 EnvironmentTeardownError。所以改在适配器层测试：不传 `projectId` 时不写入。

## 没做完或有疑问的地方

- **未验证**：真机和真实密钥都没有测过。iOS 切后台时留给页面的时间很短，「立即写入」只能尽力而为，最近约 1 秒内收到的内容可能来不及写入。
- 存档和任务检查点一样，绕开了 adapter 的写入队列。adapter 写入同一会话时恰好与存档交错的话，这一次存档可能被覆盖，下一次写入（不超过 1 秒）会补回来。adapter 写入的数据不会被存档覆盖。
- 本机存档不触发 `messageChanges`，命令面板的搜索索引要等这一轮结束后才更新。
- 这次只保证回答不丢，没有做「断开后接着生成」。
- 我按记忆抽查了其他较新的接口（`structuredClone`、`findLast`、`toSpliced`/`with`、正则后行断言、`AbortSignal.timeout`），它们都在 iOS 16.4 的支持范围内，但没有逐一查 MDN 数据核对。

## 动了独占路径以外的哪些文件

- 只替换了接口调用，没改逻辑：`src/features/auth/auth-store.ts`、`src/features/auth/oauth-keys.ts`、`src/features/auth/oauth-profile.ts`、`src/features/runner/run.ts`、`src/runtime/tasks/driver.ts`、`src/runtime/tasks/engine.ts`、`src/runtime/tasks/scheduler.ts`、`src/runtime/tasks/state.ts`、`src/lib/api/search.ts`、`src/lib/api/images.ts`、`src/features/export/backup.ts`。
- 新增测试辅助 `src/test/legacy.ts`。在 `src/lib/api/images.test.ts` 和 `src/features/export/backup.test.ts` 各加了一个旧浏览器用例。

## 怎么验证

- `npm run check` 通过：73 个测试文件、1379 个测试，无跳过；首屏 426845 字节，英文首屏 449674 字节。
- 新增测试：
  - `src/runtime/reply-draft.test.ts`：三种页面事件、合并写入、关闭后不再写入、提问未写入时重试、删除会话后不写回、存储失败时提示、临时聊天不写入。
  - `src/app/reply-draft.test.tsx`：模拟页面回收后重新打开，能看到已收到的内容和「重试」；存档后正常完成只有一条完整回答；连接中途断开时保留内容，且不重复。
  - `src/lib/compat.test.ts`：模拟旧浏览器时链接解析、来源筛选和信号合并正常；浏览器支持时直接用原生接口。
- 反向核对：去掉存档或恢复 `URL.canParse` 后，对应测试都会失败。
- 手机手动验证（**未验证**）：
  1. 在 iOS 上发一个回答很长的问题，生成到一半切到别的应用几分钟，或者开飞行模式，再切回来。应能看到已生成的部分和「重试」。
  2. 在 iOS 16 上开启联网搜索提问，并让它生成图片。不应再出现 `URL.canParse is not a function`。
