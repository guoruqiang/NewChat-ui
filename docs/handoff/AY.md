# AY 任务提醒

## 做了什么
给持久对话接入运行、待答、完成与失败事件。侧栏与手机抽屉的铃铛按四组显示，支持逐个打开和全部标为已读。标题只计算未读或待答的对话，每个对话计一次。系统通知仅在已授权、开关允许且页面隐藏时出现，正文只取脱敏后的会话标题。拒绝后仍能看到站内提醒。临时对话不上报。

## 拿了哪些现成的，自己写了哪些
参考指定标签的 background-inbox.tsx 取分组和行样式，复用 assistant-ui 的后台会话、threadListItem.isRunning、useAuiState、threads.switchToThread、本项目的切换准备、偏好、DropdownMenu、Choice、onHistoryRemoval 和 redactCredentials。自行实现状态与未读保存、页面可见性、系统通知和菜单接线。没有新依赖。

## 对外提供什么（导出的函数、组件、怎么用）
src/features/attention/store.ts 用 report(account, threadId, state) 上报。markRead(account, threadId) 清单项，省略编号清全部。useAttention 读取一项，useAttentionList 读取当前账号的事件，useInbox 按会话列表汇总。站点 features.notify 或 CHAT_NOTIFY 控制系统通知入口，用户在「设置 → 通用」主动开启。

## 和任务卡不一致的地方，以及原因
main.tsx 保留初始站名。订阅需要账号和对话运行时，挂在 ChatState，退出时恢复标题。公开环境变量的映射在 scripts/public-env.ts，原 public-config.ts 已合并全部 features。未读记录在 new-api-chat:<account>:unread 内按编号保留 done 或 failed，兼容接手时的旧编号数组，避免刷新后将失败误列为已完成。运行状态、标题、正文均不在此键。切换时保护临时聊天，正在操作或有草稿、附件、在编提问或成果时先选中持久会话，用户退出临时界面后显示。

## 没做完或有疑问的地方
已验证两个标签页依次写入和读取，未做跨标签实时同步。第二轮复审发现，乙页读完后甲页已打开的铃铛和标题可能仍保留未读，切回对应对话或刷新后更新。两个标签同时停在同一历史对话时，旧快照是否误清另一页的未读仍待确认。流式成功测试先等完整正文，再核对最终写入原因，若恰好读到检查点可能有时序差异，联调时继续核对。真实渠道、系统级通知权限与展示、真机后台冻结、真实读屏软件未验证。站点未接入推送，页面关闭时不会运行。

## 动了独占路径以外的哪些文件
- src/app/App.tsx、src/app/chat-state.tsx 把切换上下文、当前账号、临时状态和标题放在同一持久运行时。src/runtime/model-adapter.ts、src/runtime/tasks/engine.ts 按施工图从普通流和任务阶段上报。
- src/components/layout/clone-thread-shell.tsx 是桌面和手机的铃铛位置。src/components/assistant-ui/elements/markdown-text.tsx 修复状态变更提前渲染错误时，已流出的正文仍在等待动画的问题。保留 chat-errors.test.tsx 的同步可见断言。
- src/lib/chat-options.tsx、src/config/site.ts 和 site.test.ts、src/i18n 中英文词表、public/config.json、config.example.yml、.env.example、scripts/public-env.ts、docs/DEPLOY.md 同步 notify。原站点默认开关清单增加 notify 为 true，仍须浏览器授权。
- THIRD_PARTY_NOTICES.md 登记上游组件。tests/e2e/attention.spec.ts 和 playwright.config.ts 接入验证，docs/PLAN.md 和 ACCEPTANCE-v0.3.0.md 记录本卡及第一阶段。
- 里程碑发现 AW 让发送键在 390 宽被挤到约 31px。thread.aui.tsx 的 primaryAction 禁止缩小，layout.spec.ts 仍要求 36px。tools.spec.ts 从菜单复选项 0 个改为恰有 1 项「编程」且默认未选，switch 数仍是 0。AX 自动展开后，work-example.spec.ts 从全页 2 张成果改为消息区精确 2 张，右侧栏桌面 2 张、手机 0 张，核验后关闭桌面右栏继续原编辑和下载。

## 怎么验证（命令、手动步骤）
- npm run check 通过，53 个文件，1,154 项测试，0 跳过。首屏 JS gzip 408.82 kB，入口独立复算 408,819 字节。inbox 分包 0.93 kB。
- PW_CHANNEL=chrome 定向 attention.spec.ts 18 项通过，另复核手机布局、自动搜索、双协议工作示例 7 项通过。覆盖后台继续收到新分片、原分支持久化、拒绝权限、通知异常、点击回跳、队列、清除、刷新和编辑保护。
- npm run test:browser 首轮 289 项通过、5 项失败。修复后 303 项通过，第二轮补充 3 项后 306 项全部通过，0 跳过，用时 6.1 分钟。详见 test-results/AY/{check,targeted,regression,browser,browser-final,milestone}.log。
- test-results/AY/compare-0.png、compare-1.png 和 compare-2.png 将官方截图与 1280、390 深色四组菜单和浅色完成、拒绝授权、长站名和手机输入框并排核对。
