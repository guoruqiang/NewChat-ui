# CK 取回提示、入口整合与可选请求优化

## 做了什么

**CK-1 提示。** 等了 3 秒还没有正文时显示「已在后台生成，可以关闭网页」，有正文后消失。取回时显示「正在取回原回答」。写不进本机时说明原因，腾出空间后点「重试」即可存好，不重新请求。登录、密钥设置里写明后端怎么处理内容。任务进行中显示最后收到内容的时间，不请求模型。

**CK-2 入口。**

| 入口 | 现在 |
|---|---|
| 侧栏「图像」 | 打开本机图片列表，不改模式、草稿和必用工具，也不发请求。创建图像在列表里和「＋」里 |
| 深度研究 | 菜单里标明已包含联网，不重复显示搜索徽标，退出后恢复原来的选择 |
| 个性化 | 助手、自定义提示词、记忆都在这里。记忆只有一个开关，可选仅手动管理 |
| 编程、工作、研究、生图 | 能不能用由同一个判断决定，菜单说明原因，已在用的模式总能退出 |

**CK-3 可选请求。** 追问建议没有开启时，可以在回答的更多操作里只要一次。同一账号只有一个标签页给定时检查计时，关闭后由其他标签接手。

## 拿了哪些现成的，自己写了哪些

- 现成的：全部沿用已有的菜单、资料库弹窗和设置页，没有新增界面组件。
- 自己写的：`taskIssue`、`autoMemory`、`useMemoryMode`（在 `chat-options.tsx`），`src/lib/follow-ups.ts`。

## 对外提供什么

- `taskIssue(model)`：返回不能使用任务能力的原因，没有问题时返回空。
- `showAccepted`、`showReply`、`stopCollecting`（在 `image-progress.ts`）：取回状态的读写。

## 和任务卡不一致的地方，以及原因

- 后端拒绝、后端没有连上、过期这几种情况直接显示后端或上游的原文和状态码，不另加固定文案。
- 切到前台的标签会直接接管计时，不等原来的标签关闭。后台标签可能被系统冻结，只等它关闭的话定时检查会停住。

## 没做完或有疑问的地方

- 计时锁的重试写法在 Safari 里会卡死页面，由 CL 用模拟器测出并修复，见 [CL](CL.md)。
- 批量提取记忆仍留待以后评估。

## 动了独占路径以外的哪些文件

`src/components/layout/clone-thread-shell.tsx`、`src/features/attention/bell.tsx`、`src/features/pages/editor.tsx`、`src/features/artifacts/workspace.tsx`：只改成 `lazyPart` 加载。

## 怎么验证

`npx playwright test --config tests/e2e/playwright.config.ts tests/e2e/entries.spec.ts`，`npx vitest run src/features/schedule/runner.test.ts`。
