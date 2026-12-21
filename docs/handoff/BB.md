# BB 整理与个性化

## 做了什么
- 会话和项目支持按置顶时间排序。归档会话可在折叠分区查看和恢复。侧栏保留标题筛选，⌘/Ctrl+K 打开全文搜索，手机可点抽屉中的搜索图标，输入 > 或按 ⌘/Ctrl+Shift+P 查找命令。
- 「设置 → 数据」可设 4 至 8 位本机 PIN。锁定会话不进索引、提醒或资料库，不带项目资料、不读写记忆。打开时验证 PIN，连续 5 次输错冷却 30 秒。运行中不能新加锁，以免旧轮次继续携带资料。立即锁定、刷新或页面隐藏 5 分钟会重新遮住内容。只防翻看，IndexedDB 和备份仍含明文。
- 记忆由站点允许，用户默认关闭。通用和个性化共用一个偏好。成功的一问一答完成后按需提取，用户可编辑、删除或清空。备份保留置顶、归档、锁定、记忆和来源映射，排除 PIN、用量和凭据。
- 两种协议记录各次模型请求的输入、输出和推理 token，缺用量只计请求次数。用量按日、模型、会话汇总近 7 天或 30 天，保留 90 天。临时聊天只记匿名计数，不保存正文和会话号。以 New API 控制台为准。

## 拿了哪些现成的，自己写了哪些
- 复用 assistant-ui 的 Archive、Unarchive、archivedThreadIds、ItemByIndex 和 switchToThread 的 unarchive 参数。会话菜单、检索、高亮、命令面板和记忆提示取自 @assistant-ui/react@0.15.42 下非 .radix 版 thread-list.aui.tsx、thread-search.tsx、conversation-search.tsx、command-palette.tsx、memory-chips.tsx，已登记 THIRD_PARTY_NOTICES.md。
- 沿用原有会话和项目存储、useFeature、requestText、visibleText、quotedText、脱敏与设置入口。自行实现排序、空闲分批内存倒排索引、命令接线、PIN 与本页解锁、记忆读写和提取、用量累计、备份字段校验。未增加依赖。

## 对外提供什么
- features/search 的 createIndex 与 readBatch 用于命令面板。features/lock 提供 setPin、unlock、useUnlocked、lockNow 和 watchLock。记忆的读取、编辑和 extract 按账号隔离。
- ChatDelta.usage 接收模型计量，ChatRequest.threadId 和 TextRequest.threadId 携带原会话号。features/usage/store.ts 的 parseUsage、recordUsage 和 readUsage 处理本机记录。项目 pinned、会话 custom.pinned 和 custom.locked 可选，写回保留已有字段。

## 和任务卡不一致的地方，以及原因
- 兼容 Chat Completions 流式请求从 v0.2 原体增加 stream_options.include_usage 为 true。src/runtime/tasks/engine.test.ts 和 tests/e2e/{unified,workspace}.spec.ts 相应增加此字段，仍精确核对旧字段和 Responses。临时任务测试原要求没有任何 put，现在只允许一次严格的匿名用量写入，threadId 为空且不写检查点。120 秒中断和分工等待用例仅模拟请求计时器，等正常子任务完成后再推进虚拟时间，避免冻结 fake-indexeddb 的事务调度，时限和取消断言保留。
- tests/e2e/settings.spec.ts 和 controls.ts 由 7 类扩为 9 类，检查个性化和用量内容。src/config/site.test.ts 默认值表加 memory 为 true，代表站点允许用户打开，并测站点停用和非法值。原账户菜单直达助手的入口保留。
- 备份内的记忆来源存会话序号，原会话已删时用 -1，导入重建本机编号。参考项目导入时的保护，外部记忆标记为待确认，在个性化页编辑并保存后才参与上下文和提取。导入总量超过 100 条时拒绝整批，保留原有内容。备份版本不变。用量先按施工图提供表格，BC 接入 SVG。

## 没做完或有疑问的地方
真实渠道计费、真机读屏和实体键盘输入法未验证。专项结果基于模拟接口。第二轮增量审查发现跨标签页风险，未验证。同账号两页同时提取同一条新偏好，一页先落库再删除，另一页的迟到响应可能恢复它。memoryChanges 只在本页传播，本页并发编辑、删除和清空已有测试，跨页场景留到 BF。

## 动了独占路径以外的哪些文件
- src/app/{App,chat-state}.tsx、src/components/assistant-ui/elements/{composer-trigger,message-queue,task-recovery,thread.aui}.tsx、src/components/layout/{clone-thread-shell.tsx,context-confirm.tsx,library.tsx,project-dialog.tsx,side-panel/index.tsx,use-context-check.ts} 接运行时、快捷键、锁定隔离、项目保存和用量。src/features/attention/store.ts 过滤锁定项，src/features/account/history-confirmation.tsx 补清空提示。
- src/lib/{api/client.ts,api/tools.ts,chat-options.tsx,memories.ts,storage.ts,types.ts,files.ts} 和 src/runtime/{context.ts,model-adapter.ts,tasks/driver.ts,tasks/engine.ts,tasks/recovery.ts,tasks/scheduler.ts} 处理协议计量、原会话归属、记忆与项目上下文、索引更新和恢复限制。
- src/config/site.ts、public/config.json、.env.example、config.example.yml、scripts/public-env.ts、docs/DEPLOY.md、src/i18n/{zh-CN,en}.ts 登记站点允许项和双语文字。公开环境映射实际在 public-env.ts。THIRD_PARTY_NOTICES.md 登记引用。
- src/features/export/backup.test.ts、src/runtime/tasks/{engine,recovery,scheduler}.test.ts、src/config/site.test.ts 和上面列出的浏览器套件覆盖备份、协议和配置变化。tests/e2e/organize.spec.ts 新增专项，并在 playwright.config.ts 登记。docs/PLAN.md 记录进度。

## 怎么验证
- 按负责人最新要求，本卡只跑专项，完整 npm run check 和 npm run test:browser 留到 BF。首次 npm run typecheck、npm run build 和 14 个文件 210 项 Vitest 通过。初次浏览器排查修正了锁定和手机英文定位。PW_CHANNEL=chrome node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts organize.spec.ts unified.spec.ts workspace.spec.ts settings.spec.ts 共 33 项通过，无跳过。日志在 test-results/BB/。
- 审查中修复了删除记忆后迟到响应重写、导入覆盖、外来记忆直接注入、上下文漏计、等待用户答复时漏记用量、触屏入口和焦点。修复期间有两个用例找不到已更新提示，改为用运行时和界面共享的 metadata 对象关联。另一次调度器预期失败状态却收到取消，模型响应结束后先停止网络计时再等待用量写入，原断言通过。
- 第一轮修复后相关 15 个文件 634 项 Vitest 全过，调度器 10 项另连跑 3 次全过。Chrome 的 organize.spec.ts 10 项和队列编辑 2 项通过，均无跳过。类型、改动文件 oxlint --deny-warnings、构建和 git diff --check 通过。见 test-results/BB/{types,lint,unit,build,targeted,scheduler-1,scheduler-2,scheduler-3}.log。unit、build、targeted、types 日志已由最后一轮覆盖。
- 第二轮只清除网络空闲计时，保留任务中断时的模型待核对状态。并发提取不再恢复已删或被编辑的记忆，记忆和项目读取报错分别显示，重开 PIN 弹窗读秒按剩余时间。node_modules/.bin/vitest run src/features/{lock,memory,usage} src/lib/api/{client,responses,tools}.test.ts src/runtime/tasks/{engine,scheduler,recovery,interaction}.test.ts src/i18n 共 11 个文件 587 项通过，Chrome 筛选 organize.spec.ts 双协议、预检、锁定、等待、仅记忆备份和临时场景 7 项全部通过，均无跳过。npm run typecheck、npm run build 和 git diff --check 通过。
- 上游示例与两种语言、宽窄屏、深浅主题的并排核对见 compare-0.png 至 compare-7.png。最后构建首屏 gzip 421646 字节，记忆校验读写分包。构建保留大块和 Shiki 导入警告。
