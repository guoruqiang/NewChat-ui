# CI 取回、合并与图文统一调度

## 做了什么

- 关掉网页、断网或刷新后，回来时把回答补回原问题下。没打开的会话也会补。
- 正在看的会话显示为生成中，每半秒更新一次，可以停止。
- 写进历史、计入用量、删除待取记录在同一个事务里完成，重复取回不会多出一份回答或多计一次用量。
- 图片和文字用同一个调度入口，先后到达都不会互相覆盖。
- 后端受理后，本机存档从每 0.3 秒一次放慢到每 5 秒一次。

## 拿了哪些现成的，自己写了哪些

- 现成的：取回的内容仍交给原来的协议解析器，配一个遇到工具就停下的 `TaskDriver`。界面更新用 assistant-ui 的 `thread.import`，因此不会触发记忆、追问和定时检查。
- 自己写的：`src/lib/recovery.ts`、`reply-history.ts`、`merge-history.ts`、`src/app/use-collected.ts`、`src/runtime/reply-content.ts`。

## 对外提供什么

- `startRecovery(session, onPending)`：登录后调用一次，返回停止函数。
- `pendingThreads(session)`：还有内容待取的会话，最近的在前。
- `unfinishedIn(session, threadId)`：定时检查用它判断要不要顺延。
- `mergeMessage(account, target, change)`：在一个事务里修改一条回答。
- `useCollected(thread, temporary)`：把取回的内容显示到已打开的会话。

## 和任务卡不一致的地方，以及原因

- 界面刷新间隔是 0.5 秒，不是 2 秒，更接近在线生成时的样子。只更新界面，不写本机，没有额外开销。
- 显示取回内容没有复用 `ReplyDraft`。它会写本机，而取回途中没有必要写。
- 取回到 401 时先写进历史，再让登录失效。否则重新登录后会再次取到同一个 401，又被登出。

## 没做完或有疑问的地方

普通聊天在离开期间如果模型要求调用工具，后端不会执行，回来后保留已有内容并请用户点「重试」。只有工作任务会自动接着做。

## 动了独占路径以外的哪些文件

`src/lib/lazy.ts`、`src/components/layout/crash.tsx`：按需加载的模块在断网或站点升级后取不到时，不再整页白屏。

## 怎么验证

`npx vitest run src/lib/recovery.test.ts src/app/recover.test.tsx`，以及 `tests/e2e/backend.spec.ts`。
