# CS 同步设置和自动同步

## 做了什么

- 「设置 → 数据 → 同步」。先选网盘，页面说明数据是直连还是经本站转发，再填地址、账号和应用密码，点「测试连接」。程序在网盘里试着新建、读取和删除一个小文件。
- 连接成功后设置同步密码。网盘里已有同步数据时，改为输入当时的密码。
- 开启后只有一行状态、「立即同步」「停用」和「同时同步原始文件」。停用时可选同时删除网盘里的数据。选了删除时，先停下正在进行的同步再删，避免删完又传上去。删除失败时保持开启。
- 自动同步的时机是打开网页、切回前台和回答保存 30 秒后。多个标签页只由一个执行，结果会通知其他标签页。
- 网盘限流时按它要求的时间等待。账号错误、没有权限和同步数据丢失时停下来，等用户处理。
- 清空本机记录前先停用同步，否则会被当成逐条删除，把其他设备上的对话也删掉。

## 拿了哪些现成的，自己写了哪些

选择框是设置里原有的 `Choice`，这次移到 `src/components/layout/choice.tsx` 共用。弹窗、开关和输入框都是现有组件。

## 对外提供什么

`useSync()`、`syncNow()`、`stopSyncing()`、`startSync(account)`（`src/features/sync/scheduler.ts`）。

## 和任务卡不一致的地方，以及原因

同步密码放在连接成功之后再填。要先看网盘里有没有旧数据，才知道该设新密码还是输入原来的密码。

## 动了独占路径以外的哪些文件

`src/components/layout/settings-dialog.tsx`、`data-settings.tsx`（导入备份后立即同步）、`src/runtime/use-chat-history.ts`、`src/features/account/history-confirmation.tsx`、`tests/e2e/mock-api.ts`。

## 没做完或有疑问的地方

- 改标题、置顶、改项目和记忆不会单独触发同步，在下一个时机一起带上。
- iOS 16.4、Safari 16.4 以前的浏览器不支持，设置里会说明。
- 未验证：坚果云、Nextcloud、OpenList 的真实账号。

## 怎么验证

`tests/e2e/sync.spec.ts`（两个浏览器互相同步）和 `src/features/sync/scheduler.test.ts`。截图在 1280 浅色和 390 深色下检查过。
