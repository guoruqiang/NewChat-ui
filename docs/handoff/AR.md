# AR 本机恢复、备份和清理

## 做了什么

把长任务进度写入当前账号、会话、父消息对应的同一条助手消息。步骤和工具完成、等待答复、进入后台、冻结时保存，正文连续输出时按 350 毫秒合并更新。再次打开只读到最近成功保存的片段，需确认消耗后再继续。主动停止保留已取消状态，断网或缺少协议结束信号显示已中断。临时聊天不落盘。

恢复使用同一任务编号和新的回复分支，原分支仍能查看。先锁定任务并重读当前分支，核对账号、密钥摘要、项目、模型、协议、问题和附件。成功的同参数搜索和生图复用已有结果，状态不明的操作标为待核对，恢复后旧授权失效。备份沿用 `new-api-chat/1`，按白名单重建只读记录，忽略外来工具调用和审批，移除凭据和原账号关联。

## 拿了哪些现成的，自己写了哪些

核对 assistant-ui 示例和本机已安装历史适配器、存储编解码及 `startRun`。沿用现有 IndexedDB、历史清理通知、流式解析器和历史适配器。自行补充检查点合并写入、Web Locks 排他恢复、SHA-256 资料及调用摘要、断流类型、确认界面和备份校验。

## 对外提供什么（导出的函数、组件、怎么用）

`Checkpoint` 由 `runTask` 管理。`TaskRecovery` 仅对当前分支的末条中断或取消任务提供入口，`claimRecovery` 锁定并重读，`rememberRecovery` 与 `takeRecovery` 只在本次运行间传递恢复凭证，`readTask` 生成只读导入内容。

## 和任务卡不一致的地方，以及原因

检查点原地更新消息，沿用已有清理与原件引用机制，未额外建表。无 Web Locks 时持久历史可读，拒绝争用恢复。并行计算同批调用摘要后依序执行，避免异步摘要拖延同批等待计时。用户主动恢复会保留原始中断分支，防止覆盖旧片段。

## 没做完或有疑问的地方

实机冻结、耗尽系统存储及真实渠道断网未验证。真实卸载时最后的异步保存可能来不及完成，以已写入的检查点为准。其他标签页已更新、资料发生变化或切换密钥时需核对原分支。

## 动了独占路径以外的哪些文件

- `src/app/{App,chat-state}.tsx` 与 `src/runtime/model-adapter.ts` 传递原会话编号，衔接恢复分支，避免自动还原同一提问。
- `src/components/assistant-ui/elements/{task-activity,task-recovery,thread.aui}.tsx`、`src/components/layout/chat-error.tsx` 展示恢复、重复确认保护、密钥变化和存储提醒，关闭中断后的普通重发按钮。
- `src/lib/api/errors.ts` 增加缺少结束事件的类型，保留原分类、状态和文字。

## 怎么验证（命令、手动步骤）

- `npm run check` 通过，44 个测试文件、1054 项通过，0 跳过，首屏 JS gzip 405.28 kB。`src/runtime/tasks/recovery.test.ts` 覆盖冻结、离线、节流、存储失败、临时聊天、主动停止、换号、退出、删除、清空、已完成生图、待核对操作、分支、备份和审批。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts recovery.spec.ts` 通过 6 项。两协议断流、部分正文、刷新、双击、不同编号复用检索、等待时刷新、双标签页争用、同一 OAuth 账户换密钥。只使用模拟接口。
- `test-results/AR/resume-{1280,390}-{light,dark}.png` 和 `test-results/AR/compare-0.png` 与官方示例并排核对，确认入口在消息内，保留页面和输入框布局。


## 联调修复
### AV 联调补充

新增模拟用例先复现了引用标题、带密钥的链接和子任务分片尾段进入公开记录的问题。主任务和子任务现在对结构化引用分别校验，丢弃带敏感查询项、编码密钥和身份信息的链接，保留普通来源和查询参数。子任务只在运行栈临时拼接原始分片，写入状态和交付主任务前统一脱敏。备份对普通文本中的敏感查询值也做遮盖。涉及 `src/runtime/tasks/{state,engine,scheduler,recovery.test}.ts` 及 `src/features/export/backup.ts`，跨入 AO、AP 的引用入口是为了在呈现、存盘和回传前完成处理，普通聊天请求不变。

`src/runtime/tasks/recovery.test.ts` 两项新增用例核对主消息、嵌套消息、回答、工具输出、检查点与导出。`npm run check` 通过 47 个文件、1,078 项，跳过 0，首屏 JS gzip 406.08 kB。


## 联调修复
### 当前分支的文本导出

AV 通过真实浏览器下载复现了普通聊天 Markdown 保留旧标题、正文和链接凭据的问题。现在 `src/runtime/tasks/redact.ts` 在标题转义和写出正文、来源与附件名之前统一处理密钥、Bearer、网址身份字段和认证参数。任务状态和 JSON 备份复用同一处理，普通查询、代码标识以及发给模型的普通聊天请求保持不变。用户主动勾选的原始文件按原始字节备份。新增和修改均在 AR 路径内，跨功能的浏览器联调用例随 AV 提交。

`src/runtime/tasks/redact.test.ts` 检验编码和嵌套参数、幂等及安全标识保留。`npm run check` 通过 49 个文件、1,102 项，跳过 0，首屏 JS gzip 406.47 kB。`release.spec.ts`、`language.spec.ts` 和 `recovery.spec.ts` 的 27 项浏览器回归通过，包括修复前失败的下载检查。
