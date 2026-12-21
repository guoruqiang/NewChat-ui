# AZ 输入与运行中交互

## 做了什么
输入框可用 @ 选本轮附件、项目资料和资料库最近 50 份可用文件，/code、/search 和 /image 只修改本轮。选助手正文可引用追问，空草稿按 ↑ 调出上一问。用量环显示当前请求的估算字符数。运行中可补充或排队、编辑队列和操作任务进度。追问建议默认关闭，开启后只为新完成的成功回答请求一次，点选填入草稿。普通聊天和临时聊天沿用原模型与协议。

## 拿了哪些现成的，自己写了哪些
按 @assistant-ui/react@0.15.42 的 composer-trigger-popover.aui、directive-text.aui、directive-text、quote.aui、context-display、context-display.shared 和现有 follow-up-suggestions.aui 适配，已登记。使用 TriggerPopover、unstable_useSlashCommandAdapter、unstable_useComposerInputHistory、SelectionToolbarPrimitive、ComposerPrimitive 与 MessagePrimitive 的引用原语、defaultDirectiveFormatter、createSuggestionAdapter 和 ThreadPrimitive.Suggestion。复用资料库、提示和队列。自行接入资料选择、组合输入期间隐藏菜单、表单动作、队列编辑、消息转换、用量、设置和建议请求。没有新依赖。

## 对外提供什么
- useSendWhileRunning 读写账号偏好 send-while-running。未指定默认值，选用「补充当前任务」。回车走主动作，⌘/Ctrl+Enter 走另一项，汇总阶段只允许排队。普通聊天生成时回车仍换行。
- useContextUsage 给出 used、limit，draftMessage、contextHistory 和 quotedText 共用草稿、引用与附件转换。引用随用户消息 metadata.custom.quote 保存。listFiles 与 addLibraryFile 供资料库及 @ 共用。
- createFollowUps 接在 useTaskQueue 的建议适配器上，features.suggestions 及 CHAT_SUGGESTIONS 允许用户自行开启。最近一问一答用当前协议发送一次非流式请求，store 为 false。开关、刷新和历史切换都不会为旧回答补请求。

## 和任务卡不一致的地方，以及原因
- 上游输入原语对两种回车都走同一个无参 requestSubmit()，表单无法仅凭 formAction 区分。在原输入框接历史处理时记录修饰键，原语负责提交，点击按钮按 submitter.name 分流。没有全局键盘监听。屏蔽上游直接插队的组合键。
- 上游本地队列项只公开显示内容、移除和移动。用原发送快照在内存补足附件、引用及配置，编辑保存后移除、追加、移回原位置，不动主草稿。进度行与消息内任务共用 TaskControls。输入中保留可编辑的文件标记，已发气泡显示 @文件名 标签，模型收到可读文件名和一份实际材料。普通 :file 等文字保留。
- 已登录和临时会话共用 useTaskQueue，只接一次。上游注册适配器时也会对旧消息调用生成，且会吞掉错误，因此以 runStart 标记可请求的轮次，建议和脱敏错误按回答编号展示。/research 和 /page 分别留待 BC、BG 具备能力再启用。

## 没做完或有疑问的地方
真实渠道、实体手机及真实中文输入法未验证。Chrome 使用模拟接口、模拟输入法事件和窄屏视口。按两轮修复上限，最后一次静态复审留下以下情况供 BF 联调核对，尚未用浏览器复现。
- 慢读原件时立即开始中文组合输入可能卸载候选菜单、中止读取；同一对话里同名的多张生成图片有独立条目，但名称和来源相同。
- 排队用量只统计预检时的已知提问，尚未生成的回答长度未知。把前序短问改长时不重新检查后项，有可能漏报。限制历史条数时尚未生成的回答未占据条数，可能多算前项而误报。

## 动了独占路径以外的哪些文件
- src/components/assistant-ui/elements/ 下 attachment.aui.tsx 先记录超限错误再移除附件，修复上下文订阅调整后旧提示消失。follow-up-suggestions.aui.tsx 改为只填稿。message-parts.tsx 标记可选正文。task-activity.tsx 提供共享进度和按钮。task-controls.ts 让结束阶段的进度跟随实际运行状态。
- src/components/layout/ 下 settings-dialog.tsx 接两个偏好，use-context-check.ts 接用量和预检，library.tsx 与 src/lib/files.ts、src/features/attachments/adapter.ts 共用资料读取和添加。src/features/models/model-picker.tsx 在窄屏分行保留模型名与档位，保留输入区和发送键尺寸。
- src/features/export/backup.ts 只给用户消息增加经过校验的 quote.text 和 messageId，保留原脱敏。src/runtime/tasks/interaction.ts 只从用户补充正文识别权限，引文只作参考。
- src/lib/chat-options.tsx、src/config/site.ts、src/i18n/zh-CN.ts 与 en.ts、public/config.json、config.example.yml、.env.example、scripts/public-env.ts、docs/DEPLOY.md 接偏好、开关和词条。实际环境变量映射在 public-env.ts。THIRD_PARTY_NOTICES.md 登记来源，docs/PLAN.md 更新任务状态。
- src/config/site.test.ts 原站点默认能力表新增 suggestions 为 true，显式关闭用例的输入及预期同步新增 suggestions 为 false，用户偏好默认仍关。保留原浏览器断言。新增 elements/composer-trigger.test.tsx、tests/e2e/composer.spec.ts 并登记 playwright.config.ts，扩展 src/runtime/{convert-messages.test.ts,model-adapter.test.tsx,tasks/interaction.test.ts} 和 src/features/export/backup.test.ts。

## 怎么验证
- npm run check 通过类型、lint、54 个文件 1164 个单测和生产构建，跳过 0，首屏 JS gzip 416.18 kB。见 test-results/AZ/check.log。
- PW_CHANNEL=chrome node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts {composer,attention,documents,files,interaction,language,layout,messages,settings,tasks,unified,work-example,workspace}.spec.ts 最终 228 通过，跳过 0，4.3 分钟。其中 AZ 新增 19 项。第一批综合回归 188 通过、7 失败，涉及附件报错、手机宽度、停止后新发。修复后 208 项通过。复审扩展至 224 项有 1 项再次暴露取消后抢先发问的时序，进度延续到保存结束后，原用例和慢保存用例各重复 5 次，10 次均通过。见 targeted.log、targeted-revision1.log、repeat-cancel.log。全量浏览器测试按里程碑在 BA 运行。
- test-results/AZ/compare-0.png 至 compare-9.png 对照上游 ChatGPT，覆盖中文命令、英文档位、引用资料、队列编辑、选区、错误提示、双协议建议、窄屏键盘导航和同名资料来源。git diff --check 通过。
