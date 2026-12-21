# BG 页面、离线分享与定时检查

## 做了什么
- 桌面侧栏和手机抽屉的资料库下方可打开页面列表，在主区新建、改名、删除。支持七种块、斜杠菜单、按钮和拖放排序、表格单元格、代码高亮、图片上传和粘贴。助手回答的更多菜单可把指定回答追加到页面，/page 取最近回答。选区改写只传要求和选中文字，结果只替换原范围。
- 页面可下载 Markdown、DOCX，或用系统打印另存 PDF。对话的当前分支、成果所选版本和页面可单独下载 HTML。内容包括标题、站名、时间、正文、嵌入的本机图片、公式和高亮代码。无脚本、外部资源、思考过程、系统提示、其他分支和凭据。
- 对话更多菜单可按分钟间隔或每天的本地时间设置提问，设置里可查看下次运行、暂停、恢复、立即运行和删除。只在本站页面开着时运行，结果写入原会话并沿用铃铛提醒。关页后重开只记错过的次数。保留普通退出时的数据，退出后不再发起自动请求。锁定对话不显示定时提问，不自动解锁。

## 拿了哪些现成的，自己写了哪些
- 先核实了本机标签 @assistant-ui/react@0.15.42 的 packages/core/src/runtime/api/thread-list-runtime.ts、react/runtimes/remote-thread-list-client/RemoteThreadListRuntimeThreads.ts、react/client/RemoteThreadList.ts 和 runtimes/local/local-thread-runtime-core.ts，与 node_modules/@assistant-ui/core/dist 的运行时类型。沿用 useRemoteThreadListRuntime、getById、switchToThread、append、createChatStorage、任务引擎、账号偏好与提醒。取同标签非 .radix 的 schedule-card.tsx 的下次时间与开关，去掉无数据支撑的历史，已登记 THIRD_PARTY_NOTICES.md。
- 沿用现有输入菜单、图片压缩、getFileDataURL、GFM、Shiki、MarkdownTextPrimitive、TextMessagePartProvider、KaTeX、打印、officeFile、selection 和 requestText。上游 shared-conversation.tsx 面向在线纯文字会话，文档编辑示例依赖 Lexical。本卡自己写必要的块编辑、存储和转换，单文件静态渲染、定时检查调度和接线。
- 使用已有 Markdown 依赖并明确写入根依赖。unified 11.0.5（MIT，安装文件共 145932 字节）运行解析流程，remark-parse 11.0.0（MIT，19481 字节）解析块边界。两者均已锁定，package-lock.json 只补根声明，没有新增副本。体积按 node_modules 各包文件字节求和，不代表首屏增加量。

## 对外提供什么
- pages/store 的 Page、Block、readPages、usePages，pages/blocks 的 toBlocks、toMarkdown，pages/rewrite 的 rewrite。使用账号下的 IndexedDB pages 键。备份兼容旧版，导入生成新页面编号并重连来源。
- share/offline 的 offline 生成静态 HTML，downloadOffline 使用脱敏文件名下载。readBranch 对非当前会话按已保存 headId 追溯祖先。
- schedule/runner 在现有持久运行时启动，账号下 localStorage schedules 保存定时项。每分钟检查，仅到期或点击立即运行时加载 run，Web Locks 使用 schedule:<id>，按锁内最新记录判断能否执行，目标忙时顺延。runConfig.custom.scheduled 标记该轮，保存的模型和强度只应用到这一轮。pages 和 schedule 均提供站点与个人开关。已有标签使用账号锁标识存活，用会话锁标识运行，复用 history.load 与 thread.import 读取其他标签已完成的历史。定时设置和运行时间要求持久保存成功，失败时显示提示并停止本次提交。

## 和任务卡不一致的地方，以及原因
- 已挂载非主会话能直接 append。刚刷新后从未打开的会话拿到空运行时，公开接口没有单独的静默挂载。按施工图切换到目标运行时，以 unarchive:false 保留归档状态，再回到原会话，之后对非主会话执行 append。不会另建第二套运行时。初次挂载时可能短暂切换当前项。
- 浏览器离线验证用 context.setOffline(true) 与新上下文 javaScriptEnabled:false。外站图片和链接不向外请求，仅保留安全文本或占位，公式样式不带外部字体。DOCX 沿用现有生成器，WebP 在内存里转为 PNG。
- tests/e2e/composer.spec.ts 增加 /page，默认由 4 项到 5 项，禁用编程时由 3 项到 4 项。settings.spec.ts 从九个分类增为十个并核对定时检查说明。site.test.ts 同步增加两个开关的默认值、停用和非法输入断言。

## 没做完或有疑问的地方
会话锁能让定时任务在已运行会话中顺延。另一标签在定时请求开始后手工发问仍按 v0.2 原有手工流程发送，未增加手工发送限制。这个并发方向未验证。点击系统通知退出页面未单独实测，已验证查看页面时提示未读，返回对话后清除。真实模型、真实后台浏览器节流和页面冻结、实体手机、桌面 Office、打印生成的实际 PDF 未验证。测试使用模拟接口、浏览器时钟和模拟隐藏状态。

- 第二轮复审后保留四个并发或写入失败的边界，静态复核成立，实际触发未验证。run.ts 读取元数据后至挂载结束之间另一标签锁定或移出项目时，旧快照仍可能覆盖刚发生的变更。已打开工作任务中间存档的旧标签接手时，末条编号相同但内容已更新，可能继续用中间状态。向页面追加回答或新建页面失败后，未落库副本仍在界面，重试可能重复追加。两个标签同时重开而首个标签累计错过次数写入失败时，另一个标签仍可能补发。留 BF 联调。

## 动了独占路径以外的哪些文件
- src/app/App.tsx 与 src/runtime/model-adapter.ts 接常驻运行时、定时模型。src/features/auth/auth-store.ts 共用当前登录核对，避免其他标签退出后再发自动请求。
- src/components/assistant-ui/elements/{composer-trigger.tsx,thread.aui.tsx,thread-switch.ts,shiki-highlighter.tsx} 负责命令、回答菜单、顶部提示、切换和复用高亮。src/components/layout/{command-palette.tsx,settings-context.ts,data-settings.tsx}、src/features/account/history-confirmation.tsx 接入设置分类、仅页面备份与清除提示。
- src/features/artifacts/{selection.ts,workspace.tsx}、src/runtime/tasks/files.ts、src/features/export/use-export-markdown.ts 复用选区提示、成果菜单、分支读取。src/lib/storage.ts 公开原有 storage，读取历史时沿用扫描件还原。src/app/chat-state.tsx 接页面遮挡与未读判断。src/lib/chat-options.tsx、src/config/site.ts、src/i18n/{zh-CN,en}.ts、public/config.json、.env.example、config.example.yml、scripts/public-env.ts、docs/DEPLOY.md 同步偏好、开关和两种语言。
- package.json、package-lock.json、THIRD_PARTY_NOTICES.md 登记复用的依赖和组件。src/features/export/backup.test.ts、src/config/site.test.ts、tests/e2e/{attention,composer,pages,schedule,settings,share}.spec.ts、tests/e2e/{controls,playwright.config}.ts 补充验收与注册，attention 等待最终落库，详见验证。docs/PLAN.md 和 docs/handoff/ACCEPTANCE-v0.3.0.md 记录进度和里程碑。

## 怎么验证
- 先运行 src/features/schedule/runtime.test.tsx。使用真实 assistant-ui 及本项目存储和模拟模型，冷启动取从未显示的会话，初始 isMounted 为 false，挂载后切回前台，再向后台追加。原先两条回答分支均保留，父编号和 headId 正确，原三条消息变五条，仅一次模型请求，前台空白会话原草稿未改动。见 test-results/BG/runtime.log、mount.log。
- 按负责人更新只跑专项，全量 npm run check 与 npm run test:browser 统一留 BF。首批 Chrome 页面 3 项、离线 2 项、定时 5 项通过。定时初次请求体比对漏掉原有普通聊天工具，随后按同会话轻度初次请求的完整字段比对，并单独核对保存的模型、强度和新增消息。
- 首次整组专项为 npm run typecheck、触及文件 oxlint、npm run build、17 文件 179 项 Vitest、Chrome 的 pages.spec.ts、share.spec.ts 和 schedule.spec.ts 共 12 项，全部通过，无跳过。忙时测试曾两次响应同一路由，修正夹具后通过。见 test-results/BG/{types,lint,build,unit,targeted,busy}.log。首屏 JS gzip 424837 字节，runner.ts 源码 gzip 1826 字节。启动和未到时打开设置均不下载执行模块。
- 联动回归最初 15/16，390 像素的空会话列表意外显示了标题搜索。在原有入口保留 BB 的全文搜索按钮，仅隐藏此时无用的标题输入框，旧验收断言未改。再测 17/17 通过，无跳过，见 integration-first.log 与 integration.log。桌面、390 像素、两种语言和明暗配色与官方示例并排核对见 test-results/BG/compare-0.png 至 compare-10.png。
- 第一轮复核修正跨标签顺延和跨轮争锁、存储失败时扣费、锁定后旧标签读正文、页面被成果预览抢走、并发编辑覆盖、改写取消、坏图写入、表格翻译、键盘和读屏状态。旧备份无 headId 时随上游取末条。离线导出排除扫描文档页，解析 Markdown 后再次对文字和属性脱敏，使用导出开始时的密钥核对。
- 新增场景初跑 2/4。长请求的输入、历史、次数和草稿均正确，界面断言误包含「复制」「编辑」，改取第一个子项又取到附件容器，最终改为逐条精确匹配正文。损坏记录路径原先漏掉「仅在本页面打开时运行」，改为说明与错误同时显示。见 fix-cross.log、fix-cross-retry.log。修正后 Chrome 全部 17 项 BG 专项通过，Vitest 18 个文件 188 项全部通过，类型、lint 和构建通过，无跳过。见 fix-{types,lint,unit,build,targeted}.log。首屏 gzip 425346 字节，Rolldown 转译压缩后的调度器 gzip 1506 字节，含 App 中历史与锁接线测得 1682 字节，执行模块另包。
- 回归加测 17/18，失败为 tests/e2e/attention.spec.ts:87。src/runtime/tasks/checkpoint.ts 的中间落库为 stop，标签版 local-thread-runtime-core.ts:1674 结束后最终落库为 unknown。原先 waitForSavedReply 后立即读取，有时读到中间值。改成 expect.poll 等待存储结果，所有字段仍按原对象精确比对，超时不变，不接受 stop 代替 unknown。该用例修复后连跑 2 次通过。见 fix-integration.log、fix-attention.log、fix-attention-retry.log。
- 第二轮按现有 updateCustom 同步已保存的整份会话信息，只在本机运行时缺少最新消息时导入历史。双页测试先修正「移出项目」后原列表的定位，随后复现请求中没有旧资料但刷新后回到旧项目的情况，原因是最后消息时间带旧元数据一起写回。修复后核对请求体不含旧资料，回答沿用手动选中的分支，刷新后项目归属和置顶仍正确。另测启动计数写入失败停表、同一账号切密钥、连续写入失败后恢复和合法日期上限。
- 最后定向 Vitest 7 文件 46 项，Chrome 7 项和补充断言后 2 项复跑通过，无跳过。类型、影响路径 lint、构建及 git diff --check 均通过。见 final-{types,lint,unit,targeted,custom,build,size}.log。首屏 JS gzip 425390 字节，调度器转译压缩后 gzip 1528 字节，与 App 历史及锁接线一起测得 1708 字节，执行包 gzip 1.00 kB。
