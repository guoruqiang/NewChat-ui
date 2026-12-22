# BH 生成中断后保留回答、旧版浏览器兼容

## 做了什么

**一、生成中切后台或断网，回答不再丢失**

assistant-ui 要等一轮结束才写历史，生成中的内容只在内存里。手机切后台后，页面被系统冻结或回收，重新打开时只剩提问。

现在普通对话在生成过程中，把这条回答单独写入本机：

- **单独存放**：存在 `new-api-chat:<账号>:reply-draft:<会话>` 键下。写入时只发出一个 `put`，不读会话记录，发出后立即调用 `transaction.commit()`（浏览器不支持时自动提交）。切后台的事件里当场发出写入，页面冻结前完成的把握比先读后写大得多。
- **写入频率**：
  - 前台：最多每 0.3 秒写一次，连续收到的内容合并成一次写入。
  - 后台：每收到一段立即写入，不依赖可能被推迟或暂停的定时器。
  - 页面隐藏、关闭或冻结（`visibilitychange`、`pagehide`、`freeze`）时立即写入。
- **读取时合并**：`storage.getItem` 读会话时，如果记录里还没有这条回答，就按存档补上；当前分支指向提问时，同时切到这条回答。搜索索引、备份导出、资料库原先直接读会话记录，现在都改用 `readMessages`，与运行时看到的一致。
- **清理**：运行时写入同一编号、且不带存档标记的最终结果后，删除存档。删除前在同一事务里核对编号，不会误删下一条回答的存档。删除会话或清空记录时也一并删除。
- **存档的状态**：记为 `incomplete / error`，错误分类为 `network`，说明为「回复未完成，已保留收到的内容。」（已有中英词条）。页面被回收后重新打开，能看到已收到的内容、错误条和「重试」。
- **存档的元数据**：
  - 带 `mode`、`effort`、`requiredTools`、`preset`，与 `withChatErrors` 出错时写入的字段一致，重试仍沿用原提问的必用工具。
  - 另带 `replyDraft: true` 标记，表示「这条还是存档」。备份只保留白名单内的字段，这个标记不会进备份。
- **不写入的情况**：「生成中」「搜索中」这两类临时状态不写入；临时聊天不写入。
- **写入失败**：触发 `historyErrors`，输入框下方显示「本机记录保存失败」，后续写入照常进行。

**二、iOS 16.4 和 Safari 17.3 以下的兼容问题**

`URL.canParse`（Safari 17、Chrome 120 起才有）和 `AbortSignal.any`（Safari 17.4 起才有）在旧系统上不存在。Vite 默认构建目标是 Safari 16.4，只转换语法，不补缺失的接口。缺少它们时会出现以下问题：

- 联网搜索的来源、自带搜索的引用和来源显示失败（截图里的 `URL.canParse is not a function`）。
- 返回图片链接的生图失败。
- 任务模式的来源处理失败，导入带来源的备份失败。
- 任务模式、OAuth 登录、切换密钥和代码运行失败。

新增 `src/lib/compat.ts`。4 处 `URL.canParse` 换成 `parseUrl`，9 处 `AbortSignal.any` 换成 `anySignal`。`.oxlintrc.json` 新增 `no-restricted-properties` 规则，禁止在源码里再用这两个接口；测试文件需要模拟它们，所以不受此规则限制。

## 拿了哪些现成的，自己写了哪些

- 现成的：`Checkpoint` 的单写队列、事件监听和 `onHistoryRemoval` 的写法，以及 `saveProgress` 补消息、切分支的规则。
- 自己写的：`ReplyDraft`、存档的读写合并（`src/lib/storage.ts`、`src/lib/reply-drafts.ts`），以及 `parseUrl`、`anySignal`。

## 对外提供什么

- `src/lib/compat.ts`
  - `parseUrl(value)`：返回 `URL`；无法解析时返回 `undefined`。
  - `anySignal(signals)`：浏览器支持时直接用原生 `AbortSignal.any`，否则手动合并，任一信号中止时随之中止并沿用原因。
- `src/runtime/reply-draft.ts`
  - `new ReplyDraft({ account, threadId, parentId, messageId }, delay = 300)`
  - `update(content, custom)` 记下最新的累计内容，并按前台或后台安排写入。
  - `close()` 停止存档并等待最后一次写完。存档留在本机，由运行时写入最终结果时清理。
- `src/lib/storage.ts`
  - `readMessages(account, threadIds)`：批量读取会话记录并合并存档。凡是直接读 `messages:` 键的地方都应改用它。
  - `saveReplyDraft`、`replyDraftKey`、`ReplyDraftRecord`。
- `src/lib/reply-drafts.ts`
  - `withReplyDraft(raw, draft)`：合并规则。
  - `settleReplyDraft`：清理存档。
  - 只在本机存在存档时才加载，不进首屏。
- 测试辅助 `src/test/legacy.ts` 的 `legacyBrowser()`：模拟缺少这两个接口的浏览器。

## 和任务卡不一致的地方，以及原因

- **第一版有两个局限**：
  - 最多每秒才写一次，且要先读会话再写，iOS 上切后台时可能来不及。
  - 绕开了 adapter 的写入队列，偶尔会被覆盖一次。

  第二版因此改成单独存放、不读直接写、后台逐段写入，`saveProgress` 恢复原样。
- **合并和清理逻辑单独放在 `reply-drafts.ts`，按需加载**：英文首屏 JS 的上限是 450 kB。合并逻辑直接写在 `storage.ts` 里会超出 22 字节，单独拆出后为 449885 字节，只剩 115 字节余量。下一个往首屏加代码的任务很可能要先处理体积。
- **页面级的临时聊天测试改在适配器层做**：放进 `App` 跑时，环境销毁后才加载懒加载模块，会报 EnvironmentTeardownError。现在测的是：不传 `projectId` 时不写入存档。

## 没做完或有疑问的地方

- **未验证**：真机和真实密钥都没有测过。
- **纯前端补不上的部分**：
  - 页面被冻结后服务器才发出的内容，浏览器收不到。
  - 系统直接强杀进程时，最后一次提交能否完成，系统不保证。
- **运行时写会话时可能把存档一起写进去**：运行时写会话前会先通过 `getItem` 读到合并后的记录，存档可能因此被写进会话记录。带 `replyDraft` 标记的那条仍以存档为准，后续存档会覆盖它，最终结果写入后标记消失、存档删除。这样做是因为 adapter 的读写流程是 assistant-ui 内部的，没法跳过合并。
- **存档写入不触发 `messageChanges`**：命令面板的搜索索引要等这一轮写入会话后才更新。
- **OAuth 迁移旧账号目录时带上存档**：`src/features/auth/oauth-history.ts` 的迁移范围里加了 `reply-draft:`，否则从旧目录迁过来时，未合并的存档会留在旧目录里。
- **没做「断开后接着生成」**：这次只保证回答不丢。
- **其他较新的接口没逐一核对**：我按记忆抽查了 `structuredClone`、`findLast`、`toSpliced`/`with`、正则后行断言和 `AbortSignal.timeout`，它们都在 iOS 16.4 的支持范围内，但没有逐一查 MDN 数据核对。

## 动了独占路径以外的哪些文件

- **共享的存储层 `src/lib/storage.ts`**：读会话时合并存档，写入最终结果后清理存档，删除会话时一并删除存档，并新增 `readMessages`。
- **改用 `readMessages` 读会话记录**：`src/features/search/index.ts`、`src/features/export/backup.ts`、`src/lib/files.ts`。
- **OAuth 迁移范围**：`src/features/auth/oauth-history.ts` 加了 `reply-draft:`。
- **只替换了接口调用，没改逻辑**：`src/features/auth/auth-store.ts`、`src/features/auth/oauth-keys.ts`、`src/features/auth/oauth-profile.ts`、`src/features/runner/run.ts`、`src/runtime/tasks/driver.ts`、`src/runtime/tasks/engine.ts`、`src/runtime/tasks/scheduler.ts`、`src/runtime/tasks/state.ts`、`src/lib/api/search.ts`、`src/lib/api/images.ts`。
- **测试**：新增 `src/test/legacy.ts`；在 `src/lib/api/images.test.ts` 和 `src/features/export/backup.test.ts` 各加了一个旧浏览器用例。

## 怎么验证

- `npm run check` 通过：73 个测试文件、1382 个测试，无跳过。首屏 427056 字节，英文首屏 449885 字节。
- 新增测试：
  - `src/runtime/reply-draft.test.ts`：
    - 三种页面事件触发立即写入，会话记录本身不被改写，读取时能补上这条回答。
    - 前台合并写入，后台每段立即写入，关闭后不再写入。
    - 存档被写进会话后仍以最新存档为准，最终结果写入后存档被删除。
    - 存档不覆盖已写入的最终结果；父消息不存在时不补；用户在其他分支时不切换分支。
    - 搜索、备份、资料库读取时能看到存档；备份里没有存档标记。
    - 删除会话或清空记录时删除存档，之后不再写回。
    - 写入失败时提示，之后的写入照常进行。
    - 临时聊天不写存档。
  - `src/app/reply-draft.test.tsx`：
    - 模拟页面回收后重新打开，能看到已收到的内容和「重试」。
    - 存档后正常完成，只有一条完整回答，存档已删除。
    - 连接中途断开时保留内容，且不重复。
  - `src/lib/compat.test.ts`：模拟旧浏览器时链接解析、来源筛选和信号合并正常；浏览器支持时直接用原生接口。
- 反向核对：关掉存档合并、去掉存档写入、换回 `URL.canParse` 后，对应测试都会失败。
- 手机手动验证（**未验证**）：
  1. 在 iOS 上发一个回答很长的问题，生成到一半切到别的应用几分钟，或者开飞行模式，再切回来。应能看到已生成的部分和「重试」。
  2. 在 iOS 16 上开启联网搜索提问，并让它生成图片。不应再出现 `URL.canParse is not a function`。
