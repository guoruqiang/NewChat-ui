# BF 第三版联调与发布验收

## 做了什么

- 同步版本文件至 0.3.0。更新 README、项目书、部署与回退指南、第三方声明，核对浏览器实际加载的脚本和本地 Pyodide 资源。构建检查覆盖英文词表、惰性模块与定时调度器接线。
- 增加 8 组界面矩阵、双协议全关回归、隐私与导出验证。按旧版构建和新版构建对同一浏览器存储做工作、编程恢复及成果往返。完整结果见[第三版验收报告](ACCEPTANCE-v0.3.0.md)。
- 补齐 D3 的进度询问。修复切换资料范围、恢复与审查、研究检索依据、图片计量、资料和队列、跨页提醒、PIN、记忆、定时模型和页面保存问题。凭据检查扩展至旧记录链接、原件、代码和办公文件。

## 拿了哪些现成的，自己写了哪些

- 本轮没有新拷贝组件和新增依赖。按只读标签 `@assistant-ui/react@0.15.42` 复核 ChatGPT 示例、CloneThreadShell、官方截图、21 个元素和耗时工具。沿用当前会话运行时、原有存储和标题适配器、菜单、弹窗、消息内进度和右侧栏。上游代码见 [第三方声明](../../THIRD_PARTY_NOTICES.md)。
- 复用现有 `useFeature`、`requestText`、`redactCredentials`、任务检查点、Web Locks、同账号存储及通知逻辑。复用 `tests/e2e/` 的 mock-api、task-fixtures、artifact-fixtures、controls 和 `src/test/` 夹具。自行编写联调修复、用例、按模块核对加载成本的构建检查、对照图册与独立验证。

## 对外提供什么

- `features.statusAsk` 允许站点提供入口，容器对应 `CHAT_STATUS_ASK`，个人偏好默认关闭。开启后运行中按一次「询问进度」只调用一次模型，会消耗额度。只发送状态摘要，不轮询、不写入会话。
- `npm run check` 执行类型、lint、单测和构建。`npm run test:browser` 覆盖原有与新用例。新增 `tests/e2e/acceptance-v3.spec.ts` 已登记。完整证据在本工作区 `test-results/v03/` 和 `test-results/BF/`。
- 版本只在本地 alpha 准备。没有推送、合并、打标签、切换克隆、创建工作树、上传制品或更改部署方式。

## 和任务卡不一致的地方，以及原因

- 依负责人更新的要求，BA 起先跑专项，BF 统一做完整验证。早期里程碑数据按当时实际运行记录保留。
- BF 原路径以发布文档和验收为主。联调中能复现的问题按所属功能最小改动，下面逐项列出范围。D3 写明了默认关闭的进度询问，原开关表尚未接线，本卡补齐。
- 轻度在 Chat Completions 多一个 BB 要求的用量字段。v0.2 文件备份原本没保存模式，不能从对话正文推断权限。选区和目录任务用已有授权摘要区分，回退后即使旧版显示按钮也无法继续。普通工作或编程任务签名保持兼容。

### 旧测试的有意变化

- `tools.spec.ts` 原来要求菜单里只有一个未选中的「编程」。BC 已加入「深度研究 分工检索」，现在严格检查两个名称、总数和初始状态。仍要求 switch 数为 0，联网请求与来源断言保留。
- `composer.spec.ts` 原来刚调用滚动就选字。实际浏览器事件显示后到的 scroll 会关闭选区工具栏。现在等这次滚动的 scrollend，保留视口顶部约 4 px 与小于 12 px 的检查，增加内容可见区域相对顶部 4 px 的点击和内容核对。原来两种慢读状态增加中文选字这一种。
- `side-panel.spec.ts` 原来两处重复点击关闭。保留按钮关闭，另一处改为按 Escape 并验证焦点回开关。矩阵另测点击关闭后立刻回到输入框发送。
- `features/runner/task.test.ts` 原来要求收窄授权同一批的下一次请求就有 stdout。那一批参数来自旧权限，现在核对旧调用失败且第二次请求不含旧输出。新范围发出的独立调用在第三次请求仍要含 stdout 和真实结果，同样排除旧资料。
- `features/schedule/runner.test.ts` 原来依次检查会话打开锁和具体计划锁。两个序列现在都在开头加启动锁 `:start`，保留原有顺序，覆盖同时重开且首次写入失败。
- `public-env.test.ts` 和 `site.test.ts` 原有完整功能字典加入站点许可 `statusAsk`，同时检查允许、禁用和错误类型。个人开关仍默认关。`visual.spec.ts` 原有沙箱凭据断言增加带引号的字段。`unified.spec.ts` 明确原样例是含模式的备份，另测没有模式的旧版格式。
- `organize.spec.ts` 的 IndexedDB 读取移至 `mock-api.ts` 供备份、迁移和存储断言共用。矩阵复用中英文控件定位，旧中文默认值保留。
- `runtime/tasks/interaction.test.ts` 保留恢复前两次请求中对文件内容及旧稿不可见的检查，继续验证解除、再次限定后的请求和旧检查点。恢复序列共 5 次，新加旧检查点 2 次。两个协议都验证，另补原项目约定的正向断言。提醒测试保留成功完成场景，并增加相同中断阶段、消息编号相同的另一种终态。
- `folder.spec.ts` 的模拟目录句柄移到 `artifact-fixtures.ts` 供矩阵复用。构建检查夹具补充第三版模块和英文词表依赖，保留缺少模块及意外首屏打包的失败检查。搜索原用例与断言保留，见验收报告中的时序问题。

## 没做完或有疑问的地方

已按本卡两轮修复上限停止代码修改。以下问题已单独复现，建议暂缓发布。复现步骤、操作建议及每项日志见[验收报告](ACCEPTANCE-v0.3.0.md)。

- v0.3 内刷新保持运行结果续问只读，回退 v0.2 再确认恢复会提供文件读写工具。未调用这些工具。回退后避免恢复该类任务。
- Markdown 打印页能还原字符实体形式的模拟凭据。文件名触发脱敏时，编程副本失去扩展名，取消原件后仍可导致整份备份无法导入。
- 旧标签移除 PIN 可能遗漏后来锁定的会话或覆盖后来添加的置顶。存储失败与并发新建重叠、或继续编辑另一页已删的未保存页面时，输入可能丢失。消息无法落库时另页可能误清未读。
- 工作任务的图片 URL 下载无进度时可能等到任务总时限。限定只采用附件后断流恢复，相同生图参数换调用编号可能再次请求并计费。
- 500 会话搜索提示存在时序误报。构建单测两处正例的依赖图不一致，另用完整依赖图和实际首页核对通过。启用记忆后额外加载 545 B，英文只余 424 B。混合页面全部块的内容与顺序已单独验证，常规导入测试未覆盖完整比对。
- 实际渠道收费与兼容性、实体手机和输入法、后台与系统通知、真实授权目录写回、Office 桌面软件、系统打印、DNS 抓包及目标环境回退未验证。

## 动了独占路径以外的哪些文件

按流程由总控更新 `docs/PLAN.md` 并编写本交接。验收报告、浏览器用例与夹具、构建脚本 `scripts/verify-build.ts`、版本文件、README、项目书、部署指南和第三方声明属于 BF。其余变更如下。

| 独占范围外的目录 | 文件 | 原因 |
|---|---|---|
| 仓库根目录 | `.env.example`、`config.example.yml` | 补公开的进度询问选项和版本示例 |
| `public/` | `config.json` | 增加站点的进度询问许可 |
| `scripts/` | `public-env.test.ts`、`public-env.ts`、`verify-build.test.ts`、`verify-release.test.ts` | 公开环境映射、构建预算和发布清单测试 |
| `src/app/` | `App.tsx`、`chat-state.tsx` | 本轮模型与协议绑定，锁定、可见状态和提醒同步 |
| `src/components/assistant-ui/elements/` | `agent-status.aui.tsx`、`code-runner.tsx`、`composer-trigger.test.tsx`、`composer-trigger.tsx`、`markdown-text.tsx`、`message-parts.tsx`、`message-queue.tsx`、`task-activity.tsx`、`thread-list.aui.tsx`、`thread.aui.tsx` | 旧链接和来源保护、运行结果续问、输入法、队列、进度询问、持久化锁定和消息布局 |
| `src/components/layout/` | `clone-thread-shell.tsx`、`data-settings.tsx`、`library.tsx`、`settings-dialog.tsx`、`use-context-check.ts` | 延迟加载登录弹窗、焦点和顶栏遮挡、数据及资料库下载提示、通用开关和发送前预检 |
| `src/components/layout/side-panel/` | `index.tsx`、`use-thread-summary.ts` | 来源地址过滤和分工错误翻译 |
| `src/config/` | `site.test.ts`、`site.ts` | 站点开关解析与类型校验 |
| `src/features/artifacts/` | `cards.tsx`、`download.ts`、`workspace.tsx` | 敏感下载阻止与错误提示，保留原稿 |
| `src/features/artifacts/code/` | `changes.test.ts`、`changes.ts`、`review.tsx` | 代码和 ZIP 原件检查与审查区下载失败提示 |
| `src/features/artifacts/office/` | `content.ts`、`generate.ts`、`office.test.ts`、`package.ts` | 表格逐字段脱敏，处理格式化后拼接的敏感内容 |
| `src/features/attention/` | `inbox.tsx`、`store.ts` | 按终态清除未读，归档跳转和多标签同步 |
| `src/features/export/` | `backup.test.ts`、`backup.ts`、`file-options.ts`、`use-export-markdown.test.tsx`、`use-export-markdown.ts` | 校验原件、凭据和运行输出，避免旧记录在导出时泄漏 |
| `src/features/lock/` | `index.ts`、`pin.tsx` | PIN 批量解锁等候持久化、失败提示及跨标签更新 |
| `src/features/memory/` | `store.ts` | 跨标签提取与删除时避免旧记忆复现 |
| `src/features/pages/` | `index.tsx`、`store.test.ts`、`store.ts` | 保存失败保留草稿且不重复新建或追加 |
| `src/features/runner/` | `result.ts`、`run.ts`、`task.test.ts` | 运行参数、输出和同批权限收窄 |
| `src/features/schedule/` | `run.ts`、`runner.test.ts`、`runner.ts` | 启动去重和挂载时重新核对账号、项目、历史与模型 |
| `src/features/search/` | `index.test.ts`、`index.ts` | 对运行输出保留原文并排除凭据 |
| `src/features/share/` | `offline.ts` | 离线文件在深色主题下保持文字与背景对比度 |
| `src/i18n/` | `en.ts`、`index.test.ts`、`zh-CN.ts` | 中英成对的错误、任务状态、下载和设置词条 |
| `src/lib/api/` | `client.ts`、`images.ts`、`responses.ts`、`search.ts`、`tools.ts` | 图像用量按请求落库、来源校验和 Responses 自带搜索证据 |
| `src/lib/` | `chat-options.test.ts`、`chat-options.tsx`、`storage.ts` | 旧模式、开关、标题和跨页通知 |
| `src/runtime/` | `context.ts`、`model-adapter.ts`、`quoted-text.ts` | 引用转文本、导入的只读审查、模型选择和来源过滤 |
| `src/runtime/tasks/` | `driver.ts`、`engine.test.ts`、`engine.ts`、`files.ts`、`interaction.test.ts`、`interaction.ts`、`plan.test.ts`、`plan.ts`、`recovery.test.ts`、`recovery.ts`、`redact.test.ts`、`redact.ts`、`state.ts` | 收窄和恢复权限、保留限定后新稿、多章检索依据、回退约束、凭据识别及相应验证 |

## 怎么验证

1. 在项目根目录使用已锁定的依赖和 Node 25.8.1 执行 `npm run check`。最后一次类型检查、lint、70 个文件内 1,366 项单测及构建全部通过，跳过 0。日志为 `test-results/v03/r2-check.log`。
2. 选择本机 Chrome，执行 `PW_CHANNEL=chrome npm run test:browser`。最终 530/530 通过，失败 0，跳过 0，用时 13.6 分钟，见 `test-results/v03/final-browser.log`。前几次完整结果依次为 511/514、525/525 和 529/530。最后一项搜索提示失败单独连续复跑 5 次通过，保留原断言，详情见验收报告。
3. 打开[本机图册](../../test-results/BF/index.html)或 `test-results/BF/compare-0.png` 至 `compare-8.png`。参考图取自只读上游标签。检查 21 个场景、8 组语言尺寸主题组合，另复核进度、失败和窄屏顶栏。最后图册在断网且禁用脚本时验证了全部 168 张矩阵截图。
4. 两个协议下分别关闭第三版开关，验证普通聊天、工作中断再恢复、编程审查、导入备份和下载。使用相同站点与存储对照 v0.2 源码构建及本版，见 `test-results/v03/final-rollback.log` 及各项 `limit-*.log`。全部测试使用模拟通道。
