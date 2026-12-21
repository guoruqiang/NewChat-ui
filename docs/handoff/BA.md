# BA 成果体验

## 做了什么
- 右侧栏按需生成当前分支摘要，默认关闭，末条消息变化后只提示刷新。摘要标记末条消息编号，更新时保留会话其他元数据。临时聊天不写入持久历史。
- 桌面在当前任务成功后自动预览首个成果，每个任务一次，可从站点或通用设置关闭。手机、后台、未成功或已开工作区时保留现状。右侧栏可直接新建空白 Markdown 文档和 CSV 表格，编辑、另存、下载、刷新重开与备份还原沿用原有路径。
- 选中已存稿的一段并提交要求，按当时的文件、版本、范围授权。模型只接收本次选区和要求，前端按原文件偏移合成新版本，区外保留原始换行与字节。HTML 预览与源码可切换，PDF 通过系统打印面板另存。

## 拿了哪些现成的，自己写了哪些
- 复用 assistant-ui 的 useAuiEvent、useAuiState、TextMessagePartProvider、MarkdownTextPrimitive、现有 CanvasSplit、菜单和编辑表单。上游 SelectionToolbarPrimitive 只认消息，无法给出编辑框原文偏移，因此用 textarea 的选区。没有新增上游组件拷贝或依赖。
- 复用静态预览白名单、空权限沙箱、现有成果存储和单次授权、当前分支 Markdown 导出、双协议请求、错误脱敏及偏好。补写选区映射和校验、打印文档、摘要请求与显示、手动成果关联及打开时机。

## 对外提供什么
- src/features/artifacts/selection.ts 提供 selectRange、replaceRange 和 Revision。grantRevision 接收可选的选区，takeRevision 只能按原 RunConfig 对象消费一次。pdf.ts 的 printPdf 按需加载。
- branchText 读取当前分支文字。requestText 发送非流式、store 为 false 的单次文字请求，供摘要和追问建议共用。features.summary 允许用户开启摘要，features.autoOpen 控制自动预览。会话 custom.summary 只含 text 和 messageId。

## 和任务卡不一致的地方，以及原因
- 修订提示和写入在 TaskFiles，未动 plan.ts。摘要按点击计费，提示按每次点击说明。工作区打开时不自动切走，避免打断已有的修改或审查，仍能点新成果切换。手动新建沿用备份的助手消息归属要求，首条助手消息出现前按钮不可用。
- 选区正文只在当次内存授权中可读。历史只保存 partialRevision 布尔标记，不能从备份、检查点或重试重新取得选区。要再改需回工作区选段，整稿流程保留。模型只回文字没写出文件时显示失败。
- 沿用办公报告支持的 Markdown 和文本格式，Markdown 打印复用本机公式插件，纯文本按原排版。文档打印使用浏览器的另存 PDF 功能。模型不生成 PDF 文件。
- v0.2 手动打开用例原先在默认配置下要求工作区未出现、未加载，或仍可直接操作侧栏。现在在 tests/e2e/{acceptance,artifacts,coding,office,side-panel,work-example}.spec.ts 显式指定 autoOpen 为 false，保留全部旧断言。默认打开、手机、前后台及显式关闭由新套件覆盖。

## 没做完或有疑问的地方
真实渠道、系统另存对话框、生成的 PDF 在不同查看器中的排版、实体手机及真实输入法未验证。浏览器测试使用模拟接口和模拟可视区域。两轮增量复审后无已知阻断。

## 动了独占路径以外的哪些文件
- src/components/layout/ 下 artifact-context.ts、clone-thread-shell.tsx 提供侧栏未挂载时的运行结束监听和预览标记。settings-dialog.tsx、src/lib/chat-options.tsx、src/config/site.ts、src/i18n/zh-CN.ts 与 en.ts、public/config.json、.env.example、config.example.yml、scripts/public-env.ts、docs/DEPLOY.md 登记偏好与站点配置。公开环境映射实际在 public-env.ts。
- src/features/export/use-export-markdown.ts 共用分支文字，backup.ts 对用户消息保留局部修订的布尔标记。src/app/chat-errors.ts、src/components/assistant-ui/elements/thread.aui.tsx、src/components/layout/{chat-error.tsx,use-context-check.ts} 阻断失去授权后的编辑重发、重试及失败草稿。src/runtime/model-adapter.ts、src/runtime/tasks/{state,files,engine,recovery}.ts 分别控制请求、授权范围、文件操作、写入结果和恢复。
- src/config/site.test.ts 在旧默认值表中增加 autoOpen 和 summary 两项站点允许值，补显式停用和拒绝非法值。新增 tests/e2e/artifacts-v3.spec.ts，登记 tests/e2e/playwright.config.ts。六份旧套件指定手动模式，见上。docs/PLAN.md 和本版本验收报告记录进度。

## 怎么验证
- 负责人从 BA 起要求先完成功能，仅跑相关检查，完整 npm run check 与 npm run test:browser 移至 BF。本卡 npm run typecheck、改动文件 oxlint --deny-warnings、npm run build 和 git diff --check 通过。按仓库 verify-content-build 和 Node gzipSync 复核首屏 417612 字节，Vite 体积列表另报 422.65 kB。
- 首轮 Vitest 相关 10 文件 126 项全过。修复后 8 文件 112 项全过。选区位置覆盖换行、重复段、表情、越界、错版本、越权、重复写入和冲突。src/features/export/{backup.test.ts,use-export-markdown.test.tsx} 核对禁止重发标记与可见正文。
- PW_CHANNEL=chrome node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts artifacts-v3.spec.ts 第一轮修复后 18 项通过，0 跳过。第二轮补写后总结失败与损坏图片降级，局部任务和 HTML 共 4 项通过，0 跳过，见 final-targeted.log。首次选区两项定位失败，改用原生 selectionchange 后两种尺寸均通过。旧场景首轮 67 通过、1 失败，同一文件从自动预览再次手动打开仍停在预览。修复后原 attention.spec.ts 成果稿用例与另 9 项复跑全过。日志见 test-results/BA/ 下 legacy.log、summary.log、review-unit.log、review-build.log、review-targeted.log。
- compare-0.png 至 compare-11.png 将中英文、深浅主题、1280 和 390 宽度与上游示例并排核对。打印检查了 print 调用、图片解码、MathML、预格式化文本、遮盖凭据、无外联和框架清理。
