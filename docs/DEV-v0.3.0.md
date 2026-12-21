# v0.3.0 开发详细文档

本文给出 [第三版计划](PLAN-v0.3.0.md) 各任务卡的实现方案：改哪些文件、拿哪些现成的、数据怎么存、怎么接线、测什么。动手前先读 [AGENTS.md](../AGENTS.md)、[PROJECT.md](PROJECT.md) 和 v0.2 的交接说明 [AO](handoff/AO.md)、[AP](handoff/AP.md)、[AQ](handoff/AQ.md)、[AR](handoff/AR.md)、[AS](handoff/AS.md)、[AU](handoff/AU.md)。

文中路径以仓库根目录为起点。`<aui>` 指本机只读克隆 `../assistant-ui`。拷贝一律取标签 `@assistant-ui/react@0.15.42` 下的版本：`git -C ../assistant-ui show @assistant-ui/react@0.15.42:<路径>`，不切换克隆的分支。`elements/` 指 `packages/ui/src/components/react/assistant-ui/elements/`，本文引用的组件在该标签下均已核对存在。

## 0. 通用约定

### 0.1 写法

- **先拿现成的**。顺序同 `AGENTS.md`：克隆里的组件 → ChatGPT 示例 → 包导出 → 文档。拷贝时拿不带 `.radix` 的那份，登记到 `THIRD_PARTY_NOTICES.md`。
- **改最少的代码**。在现有模块上扩展，不新建平行的一套。能用一个函数解决的不建类，能用已有存储键的不建新库。
- **只在边界校验**。只校验来自用户、文件、网络、模型和 IndexedDB 的数据。内部函数之间相信类型，不重复检查、不加兜底分支、不写「以防万一」的 `try/catch`。捕获错误时必须有明确的处理（显示给用户、标记状态、回退到已定义的旧路径），否则让它抛出。
- **不加没要求的东西**。不加配置项、抽象层、重试、缓存、日志，除非本文写了。
- **接口报错原样可见**。沿用 `src/lib/api/errors.ts` 的分类和脱敏。
- **新词条同时写中英文**。在 `src/i18n/zh-CN.ts` 与 `en.ts` 成对添加，中文作键。
- **按需加载**。首屏 JS gzip ≤ 450 kB。新面板、搜索索引、记忆、Pyodide、图表、PDF 导出全部 `lazy` 或动态 `import()`。英文词表、任务执行器、工作区和导出器继续不进首屏。

### 0.2 偏好与开关

开关统一走 `src/lib/chat-options.tsx` 已有的 `preference` / `savePreference` / `useFeature`，按账号存在 localStorage。

把 `Feature` 类型扩展为：

```ts
type Feature = "code" | "work" | "agents" | "office"            // v0.2，默认开
  | "unified" | "notify" | "autoOpen"                           // v0.3，默认开（notify 仍需浏览器授权）
  | "suggestions" | "summary" | "memory" | "statusAsk"          // v0.3，默认关，D3
  | "runCode" | "widgets" | "pages" | "schedule"                // v0.3，默认开，站点可关
```

默认值的语义：站点 `features.<name>` 为总开关；用户偏好覆盖。默认关的项，偏好存 `"on"` 表示开启；默认开的项沿用 v0.2 的 `"off"` 表示关闭。在 `useFeature` 中按一张 `defaults` 表区分，不要为两种语义各写一套函数。

`src/config/site.ts` 的 `parseFeatures` 增加以上键。默认关的项站点默认值为 `true`（表示允许用户开启），用户偏好默认关。`public/config.json`、`config.example.yml`、`.env.example`、`scripts/public-config.ts`、`docs/DEPLOY.md` 同步。

「设置 → 通用」按已有 `Choice` 组件逐项添加。会额外调用模型的四项下方加一句说明「开启后每轮会多调用一次模型，消耗额度。」。

### 0.3 测试

- 单元测试与被测文件同目录，`*.test.ts(x)`。浏览器测试放 `tests/e2e/`，新文件要加进 `tests/e2e/playwright.config.ts` 的 `ui` 项目 `testMatch`。
- 一律用 `tests/e2e/mock-api.ts` 与 `src/test/` 下的模拟接口。复用 `task-fixtures.ts`、`artifact-fixtures.ts`、`controls.ts`。
- 每个验收项至少一个测试。测试断言真实行为（请求体、请求次数、存储内容、可见文字），不断言实现细节。
- 截图放 `test-results/<卡号>/`，与 `<aui>/apps/docs/public/screenshot/examples/chatgpt.png` 并排核对。

---

## AW 聊天与工作合并

**独占路径**　`src/lib/chat-options.tsx`、`src/config/models.ts`、`src/features/models/model-manager.tsx`、`src/components/assistant-ui/elements/{chat-tools,composer-menu,model-selector}.tsx`、`src/components/layout/use-context-check.ts`、`src/runtime/tasks/plan.ts`（分工提示）、`src/app/App.tsx` 中的 `useTaskQueue`、`src/config/site.ts`、设置通用页、`AGENTS.md` 界面原则第 3 条、`docs/PROJECT.md` §2 §3.3 §9。

### 现状

- 模式存在会话元数据 `custom.mode`（`"work" | "code"`），由 `useTaskMode().choose` 写入（`src/lib/chat-options.tsx:169`）。
- 发送前 `use-context-check.ts:77-80` 把 `selected` 写进 `runConfig.custom.mode`，模型适配器据此进入 `runTask`（`src/runtime/model-adapter.ts:75,100`）。
- 消息队列只在任务模式开启（`src/app/App.tsx:35`）。

### 方案

0. **思考强度档位**。负责人定为五档，名称参照官方 ChatGPT（Light、Medium、High、Extra High、Ultra），不设官方的 Instant 和 Max，也取消 v0.2 的「自动」。
   - `src/lib/chat-options.tsx` 的 `efforts` 改为 `low`（轻度）、`medium`（中）、`high`（高）、`xhigh`（极高）、`ultra`（Ultra），默认 `low`。英文用 Light、Medium、High、Extra High、Ultra。
   - `src/config/models.ts` 的 `levels` 加入 `ultra`。模型未在模型管理页设置档位时默认开放 `low` 至 `xhigh`，`ultra` 需要在模型管理页勾选，避免向不支持的渠道发送。
   - 读取旧偏好时把 `"auto"` 当作 `"low"`，只在读取处转换一次，不迁移存储。
   - 模型不支持推理（`reasoning === false`）时不显示档位、不传 `effort`，按普通聊天运行。
   - 输入框按钮文字沿用 v0.2：去掉「GPT-」前缀的模型名，后面跟档位名。

1. **决定每一问的运行方式**。在 `chat-options.tsx` 新增：

   ```ts
   // 返回本轮实际模式。显式编程优先；合并开启时按思考强度判断；关闭时沿用会话模式。
   export function runMode(threadMode: unknown, effort: string): TaskMode | undefined
   ```

   规则：`taskMode(threadMode) === "code"` → `"code"`；合并关闭 → `taskMode(threadMode)`；`effort` ∈ `{medium, high, xhigh, ultra}` 且 `featureEnabled("work")` → `"work"`；否则 `undefined`。

   **主动分工**。`runConfig.custom` 带上 `effort`。`plan.ts` 的工作提示中，`ultra` 时写「可以在有利时主动分派独立子任务」，其他档位写「只有用户明确要求时才分派子任务」。子智能体开关关闭时两者都不声明分工工具（沿用 v0.2）。

2. **发送时使用**。`use-context-check.ts` 中把 `const selected = taskMode(mode)` 改为 `runMode(mode, effort)`。`effort` 从 `Options` 上下文取（`useEffort()`）；模型不支持推理时按 `low` 判断。

   合并模式下不写会话的 `custom.mode`，只把本轮模式放进 `runConfig.custom.mode`。这样重新生成与编辑沿用该消息原来的模式（`use-context-check.ts:73` 已从 `reload.metadata.custom` 取）。

3. **不自动升档**。前端不猜测是否需要更高强度，档位完全由用户选择。

4. **模型不支持工具时**（`selected.tools === false`），合并模式下中强度也走普通聊天，不报错。显式编程模式维持 v0.2 的报错。

5. **队列**。v0.2 只在会话模式为工作或编程时启用 `unstable_enableMessageQueue`（`App.tsx:35`）。合并后会话没有固定模式，改为：当前会话最后一条助手消息带未结束的 `data.task` 时启用。普通聊天运行中仍按 v0.2 行为：发送键是停止键，排队和补充入口只在任务运行时出现（`thread.aui.tsx:151`）。先核实该选项在运行中切换是否会重建运行时；会重建的话改为合并开启时始终启用，并在 `use-context-check.ts` 的 `queue` 分支只放行任务运行（现有 `if (queue && !selected) return` 改为判断运行中的任务）。用测试证明普通聊天运行中按回车不会排队或打断。

6. **菜单**。`ModeItems` 在合并开启时只显示「编程」一个可勾选项，关闭时保持 v0.2 的三项单选。`ComposerMode` 在合并开启且本轮将走工作时显示「工作 · 中」这类标签，点击把档位切回轻度。

7. **规则文字**。`AGENTS.md` 第 3 条改为：「新增的业务入口放进已有的菜单、设置弹窗和更多操作里。例外：右侧栏开关放在主区右上角，与临时聊天按钮并排。首页只保留标题和输入框。」`docs/PROJECT.md` §2 的模式说明、§3.3 第一条与 §9 输入框一节同步改写。

### 测试

- `chat-options.test.ts`：`runMode` 的真值表（编程优先、合并关、五档强度、工作开关关闭）；`"auto"` 读作轻度。
- `plan.test.ts`：Ultra 的提示允许主动分工，其他档位不允许。
- `tests/e2e/unified.spec.ts`（新增）：两种协议各一组。轻度只发一次普通请求，请求体与 `engine.test.ts` 中 v0.2「低」的普通聊天快照一致；模型管理页未勾选时菜单不显示 Ultra，勾选后请求带 `ultra`；中强度进入任务（出现 `run-activity`）；点「工作 · 中」标签后档位回到轻度，下一问只发一次普通请求；不支持推理的模型不显示档位且按普通聊天运行；关闭合并后重跑 `tasks.spec.ts` 中的模式切换用例；导入带 `custom.mode: "work"` 的旧备份仍按工作运行。

---

## AX 右侧栏

**独占路径**　新增 `src/components/layout/side-panel/`；修改 `src/components/layout/clone-thread-shell.tsx`、`src/components/layout/artifact-context.ts`、`src/components/assistant-ui/elements/{agent-status.aui,task-activity}.tsx`。

### 拿什么

| 用途 | 来源 |
|---|---|
| 子智能体行 | `elements/subagent-list.tsx`（行样式、状态图标）。行内容换成我们的 `Agent` 数据 |
| 只读子对话 | 已有 `agent-status.aui.tsx` 的 `NestedMessage` + `ReadonlyThreadProvider`，直接复用 |
| 来源列表 | `elements/sources.tsx`（列表与折叠）。不启用 favicon（它请求 DuckDuckGo，违反无第三方规则） |
| 计划 | 已有 `agent-plan.tsx` |
| 成果 | 已有 `src/features/artifacts/cards.tsx` 的 `ArtifactCards` |
| 更改 | 已有 `src/features/artifacts/code/` 的审查数据，只做汇总行 |

### 数据来源

右侧栏只读当前主会话的消息，不另建存储：

```ts
// src/components/layout/side-panel/use-thread-summary.ts
export function useThreadSummary(): {
  tasks: TaskState[]                 // 每条助手消息中 name === "task" 的 data 部分，按时间
  agents: { active: Agent[]; done: Agent[] }   // 汇总所有任务的 agents，最新在前
  sources: { url: string; title: string; messageId: string }[]  // 消息中 type === "source" 的部分去重 + 任务 agents[].sources
  attachments: { id: string; name: string; messageId: string }[] // 用户消息附件
  artifacts: ArtifactRef[]           // tasks[].artifacts 去重
  changes: { files: number; additions: number; deletions: number } | undefined // 编程任务汇总
}
```

用 `useAuiState(s => s.thread.messages)` 读取，`useMemo` 派生。`TaskState` 已在 `src/runtime/tasks/state.ts` 定义，`data.task` 由 `engine.ts:89` 输出。

进行中：`phase` 为 `waiting | running | input | paused`；其余为已完成。

### 界面

- `clone-thread-shell.tsx`：在 `<main>` 右上角临时聊天按钮左侧加「右侧栏」按钮（`PanelRightIcon`），对话有消息后出现，访客不显示。状态存 `new-api-chat:side-panel`（与 `new-api-chat:sidebar` 同样处理）。
- 面板与成果工作区共用 `<main>` 右侧的位置：打开成果时显示 `Workspace`，关闭成果后若面板原本开着则回到面板。桌面 `md:w-[360px]`，手机 `fixed inset-0`，与 `workspace.tsx:40` 的写法一致。
- 分区顺序：计划（最近一个未结束任务的 `steps`）、子智能体、输出内容、来源、更改。空分区不显示。
- 子智能体分区标题「子智能体」，下面「进行中 · N」「已完成 · N」两组。点击一行在面板内展开只读子对话。进行中的行有「停止」，调用 `activeTask(task.id, getSession())?.scheduler.close(agent.id)`（与 `agent-status.aui.tsx` 相同）。
- 首次出现子智能体时，桌面自动展开一次：每个会话只触发一次，记在内存 `Set<threadId>` 里，不持久化。
- 消息内折叠进度保留。`task-activity.tsx` 中的分工卡片保留，增加一个「在右侧栏查看」链接打开面板并滚到该任务。

### 测试

- `use-thread-summary.test.ts`：给定消息，正确分组、去重、排序。
- `tests/e2e/side-panel.spec.ts`：用 `task-fixtures.ts` 阻塞两路子任务，面板显示 2 个进行中；放行一路后 1/1；停止另一路后为 0 进行中；切换会话面板内容随之变化；打开成果再关闭回到面板；390 宽全屏打开关闭后草稿不变；临时聊天中可用。

---

## AY 任务提醒

**独占路径**　新增 `src/features/attention/`；修改 `src/components/assistant-ui/elements/thread-list.aui.tsx` 的列表项状态、`src/main.tsx` 的标题设置、设置通用页。

### 状态从哪来

已有：`threadListItem.isRunning`（`thread-list.aui.tsx:412`）。需要补「待你回复」「失败」「未读」。

在模型适配器的任务路径上报事件，不在界面轮询：

```ts
// src/features/attention/store.ts
type Attention = "running" | "input" | "failed" | "done"
export function report(account: string, threadId: string, state: Attention): void
export function markRead(account: string, threadId: string): void
export function useAttention(threadId?: string): { state?: Attention; unread: boolean }
export function useAttentionList(): { threadId: string; state: Attention; unread: boolean }[]
```

- 存在内存 `Map` + `useSyncExternalStore`。未读集合额外存 localStorage 键 `new-api-chat:<account>:unread`，刷新后保留。
- 上报点：`runTask` 的状态变化回调（`engine.ts` 中 `changed`）根据 `state.phase` 上报 `running | input | failed | done`。普通聊天在 `model-adapter.ts` 的流开始和结束上报 `running` / `done`。
- 当前正在看的会话收到 `done` 不记未读。主会话切换时 `markRead`。

### 界面

- 列表项：运行中沿用转圈；`input` 显示小圆点 + 读屏文字「待你回复」；`failed` 红点；未读加粗标题。
- 铃铛：侧栏顶部搜索按钮旁。弹出列表用 `elements/background-inbox.tsx` 的样式改写，分组「待你回复」「运行中」「已完成」「失败」，「全部标为已读」。点击切换会话（走 `thread-switch.ts` 已有的切换函数）。
- 标题：`src/main.tsx:44` 的 `document.title = site.name` 改为订阅：有 `input` 或未读时显示 `(N) 站点名`。
- 浏览器通知：`notify` 开启时，在设置里首次开启时调用 `Notification.requestPermission()`。`document.visibilityState === "hidden"` 且状态变为 `input | done | failed` 时 `new Notification(标题, { body: 会话名, tag: threadId })`，点击 `window.focus()` 并切换会话。被拒绝后设置里显示「浏览器已拒绝通知」，不再请求。

### 测试

- `store.test.ts`：上报、未读、当前会话不记未读、持久化。
- `tests/e2e/attention.spec.ts`：任务进行中切到新对话，原任务继续流式输出并在完成后写入历史（v0.2 缺这条，`documents.spec.ts:172` 只测了普通聊天）；等待答复时铃铛出现「待你回复」；完成后未读，打开后清除；标题数字正确。通知用 `page.addInitScript` 替换 `window.Notification` 记录调用，断言隐藏时调用、前台时不调用、拒绝后不再请求。

---

## AZ 输入与运行中交互

**独占路径**　`src/components/assistant-ui/elements/{thread.aui,message-queue,composer-menu}.tsx`、新增 `elements/{composer-trigger,quote,context-usage,follow-ups}.tsx`、`src/runtime/model-adapter.ts`（引用与建议）、`src/runtime/context.ts`（引用注入）、`src/app/App.tsx`（建议适配器）。

### 拿什么（均已在 0.15.42 中导出，已核对）

| 功能 | 包导出 | 组件参考 |
|---|---|---|
| `@` 和 `/` | `ComposerPrimitive.TriggerPopover`、`unstable_useSlashCommandAdapter` | `elements/composer-trigger-popover.aui.tsx`、`directive-text.aui.tsx` |
| 选中引用 | `SelectionToolbarPrimitive`、`ComposerPrimitive.Quote/QuoteText/QuoteDismiss`、`MessagePrimitive.Quote` | `elements/quote.aui.tsx`（不用 `quote-reply.tsx`，它只是静态演示） |
| ↑ 历史 | `unstable_useComposerInputHistory` | — |
| 追问建议 | `createSuggestionAdapter`、`ThreadPrimitive.Suggestion` | 已拷入的 `follow-up-suggestions.aui.tsx`，目前未接 |
| 用量 | — | `elements/context-display.tsx` 的非 `.aui` 版本，数据自己给 |

### 方案

1. **`@` 引用**。触发字符 `@`，候选为：当前输入框附件、当前项目资料、资料库最近 50 个文件（`src/components/layout/library.tsx` 已有读取函数）。选中资料库文件时调用已有的 `aui.composer.addAttachment(libraryFile(...))`（`library.tsx:202`），在文本中插入 directive 显示为标签。不新增引用机制。

2. **`/` 命令**。用 `unstable_useSlashCommandAdapter` 注册：`/code`（切换编程）、`/research`（深度研究，BC 实现后启用）、`/search`、`/image`（复用 `useTools().choose`）、`/page`（BG 实现后启用，把本轮回答插入页面）。命令只改 `runConfig.custom`，不直接发送。

3. **IME**。沿用 assistant-ui 输入框的组合输入处理，不自己监听 `keydown`。测试中用 `page.keyboard.insertText` 和 composition 事件验证选字时不弹出。

4. **选中引用**。助手消息上挂 `SelectionToolbarPrimitive`，按钮「引用并追问」。引用存在 `message.metadata.custom.quote`（assistant-ui 的约定）。`src/runtime/context.ts` 组装历史时，如果用户消息带引用，在该消息文本前加 `> 引用内容\n\n`。只支持一段引用。

5. **↑ 历史**。在 `thread.aui.tsx` 的输入框调用 `unstable_useComposerInputHistory()`，输入框为空时生效。

6. **上下文用量**。`use-context-check.ts` 已用 `contextCharacters` 估算字符数并与 `defaultContextLimit` 比较。抽出为 `useContextUsage(): { used: number; limit: number }`，在输入框右侧（模型选择器左边）显示 `context-display` 的环形样式，悬停显示「约 N / M 字符」。不调接口、不统计 token。

7. **运行中发送**。
   - 默认行为设置：「设置 → 通用 → 运行中发送」选「补充当前任务」或「排队作为下一问」，存偏好 `send-while-running`。`message-queue.tsx` 中两个按钮保留，默认项按钮使用主样式，并把回车绑定到默认项；`⌘/Ctrl+Enter` 走另一项。绑定方式用表单 `submit` 与按钮 `formAction`，不监听全局键盘。
   - 编辑队列项：队列项点击后进入编辑，保存时用 `controls.remove()` 后按原位置重新入队。若运行时队列接口不支持指定位置，则移除后依次重新入队后续项，保持顺序。
   - 进度行：任务运行时在输入框上方显示「当前步骤 · 完成数」以及暂停 / 继续 / 停止，复用 `task-activity.tsx` 中已有的按钮逻辑（抽成 `TaskControls` 组件两处共用）。

8. **追问建议**（`suggestions` 开关，默认关）。`App.tsx` 两处 `useLocalRuntime` 的 `adapters` 加 `suggestion: createSuggestionAdapter(...)`，仅在开关开启时传入。生成函数发一次非流式请求：最近一问一答 + 固定提示「给出 3 个简短的后续问题，每行一个」，模型用当前模型，`store: false`。解析为最多 3 条。在 `thread.aui.tsx` 最后一条助手消息下渲染 `ThreadFollowupSuggestions`。

### 测试

- 单测：`/` 命令修改 `runConfig`；引用注入到请求文本；用量随附件和上下文条数变化。
- `tests/e2e/composer.spec.ts`：`@` 选资料库文件后请求含该附件；选字时 `@` 不弹出；引用追问的请求含引用文字且已发消息显示引用；↑ 恢复上一问；补充/排队默认值切换后回车行为改变；编辑队列项后按新内容发送；建议关闭时每轮请求数不变，开启后多 1 次且点击建议直接填入输入框。

---

## BA 成果体验

**独占路径**　`src/features/artifacts/`（`workspace.tsx`、`cards.tsx`、新增 `selection.ts`、`pdf.ts`）、`src/components/layout/side-panel/` 的摘要与输出分区、`src/runtime/tasks/plan.ts` 中修订提示。

### 方案

1. **对话摘要**（`summary` 开关，默认关）。右侧栏顶部「摘要」分区，按钮「生成摘要」/「刷新」。请求：当前分支可见文字（复用 `export/use-export-markdown.ts` 的分支提取）+ 提示「用 5 条以内要点总结目标、已完成、待办」，非流式，`store: false`。结果存在会话元数据 `custom.summary = { text, messageId }`（写入时保留其他字段，见 v0.2 计划「接线前提 6」）。最后消息变化后显示「有新内容，可刷新」，不自动重新生成。

2. **自动打开**（`autoOpen` 开关，默认开）。任务结束且 `state.artifacts.length > 0`、桌面宽度、当前会话就是该任务的会话时，调用 `ArtifactContext` 的打开函数打开第一个成果。每个任务只触发一次（按 `task.id` 记在内存）。

3. **局部修改**。`workspace.tsx` 的 `Editor` 是纯文本编辑稿。选中文本后显示浮动按钮「要求修改这里」，弹出输入框。提交时使用 v0.2 已有的「对指定版本提出修改」路径（`grantRevision` + `takeRevision`），额外在 `runConfig.custom.revision` 中带 `{ start, end, text }`。`plan.ts` 的修订提示改为：只输出替换该区间的新文本。写回时由前端把新文本替换到区间内，生成新版本，保证区间外逐字节不变。这一步不让模型重写整个文件。

4. **HTML 预览与源码**。HTML 成果在工作区头部加「预览 / 源码」切换。预览复用 `src/features/artifacts/code/preview.ts` 的沙箱框架与 CSP。

5. **导出 PDF**。Markdown 和报告成果在下载菜单加「PDF」。实现：用已有 Markdown 渲染结果放进隐藏的同源 `iframe`（只含本地样式和字体），调用 `contentWindow.print()`，用户在系统对话框中选择「存储为 PDF」。不引入 PDF 库。

6. **新建输出**。右侧栏「输出内容」标题右侧「＋」，选择「文档」或「表格」，调用 `saveArtifact` 创建空白 Markdown 或 CSV 成果并打开工作区。成果归属当前会话，与模型生成的成果同等对待。

### 测试

- `selection.test.ts`：区间替换后区间外字节不变；区间越界拒绝。
- `tests/e2e/artifacts-v3.spec.ts`：选中段落修改后新版本只变该段；任务完成后自动打开、关闭开关后不打开；HTML 切换源码；PDF 导出调用 `print` 且框架内无外部请求；新建表格编辑保存后刷新仍在；摘要关闭时无额外请求，开启点击后多 1 次。

---

## BB 整理与个性化

**独占路径**　`src/components/assistant-ui/elements/thread-list.aui.tsx`、新增 `src/features/search/`、`src/features/memory/`、`src/features/lock/`、`src/features/usage/`、`src/components/layout/command-palette.tsx`、`src/lib/projects.ts`（置顶字段）、`src/lib/api/{responses,chat-completions}.ts`（读取 `usage`）、`src/features/export/backup.ts`、设置弹窗新增「个性化」「用量」分类。

### 方案

1. **归档**。assistant-ui 运行时已支持 `archive` / `unarchive` 与 `archivedThreadIds`（`use-chat-history.ts:20` 已读取）。照 `<aui>` 中 `thread-list.aui.tsx` 的做法：更多菜单加「归档」，列表底部「已归档 (N)」折叠分组，项内「取消归档」。

2. **置顶**。对话置顶存在会话元数据 `custom.pinned: number`（置顶时间），列表分组前加「已置顶」组，按时间倒序。项目在 `Project` 上加可选 `pinned?: number`，项目列表同样排序。写元数据时保留其他字段。

3. **全文搜索**。
   - `src/features/search/index.ts`：按需加载。为当前账号建倒排索引，键为会话 ID，值为标题 + 各消息可见文字（不含思考过程和附件正文）。中文按字二元组切分，英文按词小写。索引存内存，首次打开搜索时用 `requestIdleCallback` 分批读取 IndexedDB 构建，构建中显示「正在建立索引」。会话更新时只重建该会话。
   - 打开方式：侧栏搜索框保留标题筛选；⌘/Ctrl+K 打开搜索弹窗（参考 `elements/thread-search.tsx` 的样式与键盘操作），结果显示标题和命中片段，回车切换会话。
   - 不持久化索引，不加分词库。

4. **命令面板**。⌘/Ctrl+Shift+P 或搜索弹窗输入 `>` 时切换为命令（参考 `elements/command-palette.tsx`）：新对话、临时聊天、打开设置各分类、切换主题、切换语言、打开右侧栏、打开资料库、归档当前对话。快捷键注册在 `clone-thread-shell.tsx` 一处，用 `keydown` 监听且只处理带修饰键的组合，跳过 `event.isComposing`。

5. **记忆**（`memory` 开关，默认关）。
   - 存储：IndexedDB 键 `new-api-chat:<account>:memories`，值 `{ id, text, created, source: threadId }[]`，上限 100 条。
   - 提取：每轮普通聊天或任务结束后，开关开启且非临时聊天时，发一次非流式请求：最近一问一答 + 已有记忆 + 提示「只提取用户明确表达、以后仍有用的偏好或事实，输出 JSON 数组，没有就输出 []」。只接受字符串数组，每条 ≤ 200 字。
   - 注入：`src/runtime/context.ts` 组装系统提示时，开关开启则追加「关于用户：\n- …」。项目会话同样注入。
   - 界面：「设置 → 个性化」列出记忆，可编辑、删除、全部清空，开关在此处。新增记忆时在该轮回答下方显示「已更新记忆」（参考 `elements/memory-chips.tsx`），点击打开设置。
   - 备份：`backup.ts` 导出与导入记忆、置顶、归档。备份版本号不变时新增字段为可选，导入旧备份不报错。

6. **锁定对话**。参考官方 Projects 文档的 Lock chat。
   - PIN：「设置 → 数据 → 锁定对话」设置 4 至 8 位数字 PIN。存 localStorage `new-api-chat:<account>:lock` 为 `{ salt, hash }`，用 `crypto.subtle` 的 PBKDF2（SHA-256，10 万次）计算。忘记 PIN 只能「清除 PIN 并解锁全部对话」，需二次确认。
   - 锁定：会话元数据 `custom.locked = true`。侧栏把锁定会话移到底部「已锁定」分组，标题显示为「已锁定的对话」。打开时弹出 PIN 输入，验证成功后本页解锁该分组，直到「立即锁定」、页面隐藏超过 5 分钟或刷新。
   - 隔离：锁定会话不进全文搜索索引，不提取记忆，发送时不注入项目资料和记忆（在 `context.ts` 和 `memory` 注入处判断 `custom.locked`）。
   - 这是防旁人翻看，不加密 IndexedDB 中的数据。设置页写明这一点。
   - 冷却：连续 5 次错误后 30 秒内不能再输入，计数存内存。

7. **用量统计**。
   - 记录：`responses.ts` 解析 `response.completed` 的 `response.usage`（`input_tokens`、`output_tokens`、`output_tokens_details.reasoning_tokens`）；`chat-completions.ts` 请求时加 `stream_options: { include_usage: true }`，解析最后一块的 `usage`（`prompt_tokens`、`completion_tokens`）。通过 `ChatDelta` 新增的 `usage` 字段上报。
   - 存储：`src/features/usage/store.ts` 以 IndexedDB 键 `new-api-chat:<account>:usage` 存按日汇总 `{ day, model, threadId, requests, input, output, reasoning }[]`，保留 90 天。每次请求结束累加一次。任务引擎、子智能体、追问建议、摘要、记忆提取都经过同一请求层，自然计入。
   - 界面：「设置 → 用量」显示近 7 天和 30 天的请求数与 token，按模型、按会话排序，柱状图复用 BC 的 SVG 图表组件（BC 在 BB 之后，先用表格，BC 完成后替换为图表）。页首说明「本机记录，仅含本浏览器发出的请求，以 New API 控制台为准」。可「清空用量记录」。
   - 不写入备份。
   - `stream_options` 会改变 Chat Completions 普通请求体。同步更新 AW 的请求体快照，在交接说明中写明这一处有意的变化。

### 测试

- `search/index.test.ts`：中英混合命中、更新单个会话、删除会话后不再命中。
- `lock/*.test.ts`：PIN 校验、错误冷却、锁定会话被排除出搜索与注入。
- `usage/*.test.ts`：两种协议解析 `usage`，按日和模型累加，缺少 `usage` 时只计次数。
- `memory/*.test.ts`：模型输出非法 JSON 时不写入并在界面显示一次提示；关闭开关后请求体不含记忆。
- `tests/e2e/organize.spec.ts`：置顶、归档、取消归档、锁定刷新后保持；锁定对话需 PIN 打开、搜索不到、请求体不含项目资料；用量页与模拟接口的 `usage` 一致；500 个模拟会话首次搜索期间输入框可输入；⌘K 回车切换会话；命令面板切换主题；记忆提取、注入、删除后不再注入；备份往返后置顶、归档、记忆一致。

---

## BC 研究、可视化与图像

**独占路径**　`src/runtime/tasks/plan.ts`（研究提示）、新增 `src/features/research/`、`src/components/assistant-ui/elements/markdown-text.tsx`（`chart`、`html-widget` 代码块）、新增 `elements/{chart-block,widget-block}.tsx`、`src/lib/api/images.ts`（遮罩）、图片查看器。

### 方案

1. **深度研究**。「＋ → 深度研究」和 `/research` 设置 `runConfig.custom.preset = "research"`，强制本轮按工作运行并要求联网。`plan.ts` 中按 `preset` 追加研究提示：先列章节计划，各章节分派子智能体检索，最后写成带编号引用的报告并用 `write_file` 保存为 Markdown 成果。进度沿用计划步骤显示，右侧栏「来源」自然汇总。参考 `elements/research-report.tsx` 的章节状态样式，在 `task-activity.tsx` 中当 `preset === "research"` 时用章节视图替代步骤列表。不新增工具，不新增执行器。

2. **结构化图表**。Markdown 中语言为 `chart` 的代码块，内容为 JSON：`{ type: "bar"|"line"|"pie"|"scatter", title?, x: string[]|number[], series: { name, data: number[] }[] }`。用 SVG 自己绘制（不引入图表库），按需加载。JSON 不合法或字段不符时照常显示代码块并在顶部注明「图表数据格式错误」。系统提示中简要说明该格式（只在工作模式和 `widgets` 开启时附加）。

3. **交互小工具**（`widgets` 开关）。语言为 `html-widget` 的代码块渲染为 `<iframe sandbox="allow-scripts" srcdoc=…>`，不带 `allow-same-origin`，`srcdoc` 内加 CSP `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:`，从而无网络、无存储、无父页面访问。高度通过 `postMessage` 上报，父页面只接受数字。工具栏「重新运行」「查看源码」。部署 CSP 的 `frame-src` 需允许 `srcdoc`（即 `'self'`），`deploy/serve-config.mjs` 在预设授权关闭时当前为 `'none'`，改为 `'self'`，并在 DEPLOY.md 说明。

4. **框选局部重画**。图片查看器（`elements/image.tsx` 的放大视图）加「编辑区域」：在 `canvas` 上拖出矩形，生成同尺寸 PNG 遮罩（选区透明、其余不透明，按 OpenAI 公开格式），输入描述后发起一轮请求，`runConfig.custom.imageEdit = { imageId, mask }`。`images.ts` 的 `editBody` 在有遮罩时追加 `body.append("mask", blob, "mask.png")`。原图保留，新图作为新回答。

### 测试

- 图表：合法数据渲染 SVG，非法数据显示原文。
- `tests/e2e/visual.spec.ts`：小工具内脚本尝试 `fetch`、`localStorage`、`parent.document` 均失败（在小工具里把结果 `postMessage` 回来断言）；研究预设走任务并产出报告成果，右侧栏有来源；遮罩编辑请求是 `multipart` 且含 `mask` 字段。

---

## BG 页面、离线分享与定时检查

**独占路径**　新增 `src/features/pages/`、`src/features/share/`、`src/features/schedule/`；修改 `clone-thread-shell.tsx`（侧栏「页面」入口）、`thread-list.aui.tsx` 的更多菜单、设置弹窗新增「定时检查」分类、`src/features/export/backup.ts`。

### 页面

参考官方 Space / Pages 的单人部分，不做协作和署名。

- **数据**。IndexedDB 键 `new-api-chat:<account>:pages`，值 `{ id, title, updated, blocks: Block[] }[]`。`Block` 为 `{ id, type: "heading" | "paragraph" | "list" | "table" | "code" | "image" | "quote", text?, level?, items?, rows?, language?, image?, source?: { threadId, messageId } }`。
- **编辑器**。不引入富文本编辑库。每个块是一个 `contentEditable` 或 `textarea`，块之间用按钮和拖拽柄排序（原生拖放）。空块输入 `/` 弹出块类型菜单（复用 AZ 的弹出菜单样式）。表格块编辑单元格文本，代码块用已有 Shiki 高亮只读显示、点击编辑。图片块接受粘贴和上传，走已有的图片压缩。
- **插入对话内容**。助手消息更多菜单「添加到页面」，选择页面后把回答按 Markdown 解析为块追加，记录 `source`。`/page` 命令同样效果。
- **请模型改写**。选中文字后浮动按钮「请模型改写」，输入要求，发一次非流式请求（当前模型、`store: false`，只带选中文字与要求），结果替换选区。与 BA 的局部修改共用提示模板。
- **导出**。Markdown 直接拼接；DOCX 复用 `src/features/artifacts/office/word.ts`；PDF 复用 BA 的打印导出。
- **入口**。侧栏在「资料库」下方加「页面」，打开主区的页面视图（与对话视图同级，不是弹窗）。手机在抽屉中同样位置。

### 离线分享文件

- `src/features/share/offline.ts`：输入为对话当前分支、成果某一版本或页面，输出一个 HTML 字符串，下载为 `<标题>.html`。
- 内容：标题、导出时间、站点名；正文用已有 Markdown 渲染结果的 HTML（`renderToStaticMarkup`）；代码高亮保留为内联样式；数学公式保留 KaTeX 渲染后的 HTML 与其 CSS（内联）；图片转为 data URL。
- 文件头写 CSP：`default-src 'none'; style-src 'unsafe-inline'; img-src data:`。不含任何 `<script>`。
- 不含思考过程、系统提示、其他分支和凭据，导出前用 `redact.ts` 检查。
- 入口：对话「更多 → 导出离线文件」、成果工作区下载菜单、页面导出菜单。

### 定时检查

参考官方 Scheduled tasks 中「在对话内」的形式，只在页面开着时运行。

- **数据**。localStorage `new-api-chat:<account>:schedules`，值 `{ id, threadId, prompt, every?: number /* 分钟，≥ 15 */, at?: string /* "HH:MM" 每日 */, effort, model, paused, lastRun?, missed }[]`。
- **先核实**。在克隆源码中确认能否对未显示的会话追加消息并运行（`useRemoteThreadListRuntime` 的会话项接口）。不能时停下来告诉负责人，不要自己另建一套运行时。
- **调度**。`src/features/schedule/runner.ts` 在应用启动后运行，单个 `setInterval` 每分钟检查一次到期项。用 Web Locks（`navigator.locks.request("schedule:<id>", { ifAvailable: true })`）保证多个标签页只运行一次。到期时：如果目标会话正在运行则顺延到下一分钟；否则切换到目标会话的运行时并以保存的模型、强度和提问 `append` 一条用户消息，`runConfig.custom.scheduled = id`。回答结束经 AY 的提醒上报。
- **错过**。启动时对每项计算 `lastRun` 至今错过的次数记入 `missed`，不补跑，在管理页和对话顶部显示「页面关闭期间错过 N 次」。
- **界面**。对话「更多 → 定时检查」打开设置弹层：提问（默认最近一条用户提问）、间隔或每日时间、暂停、立即运行、删除。「设置 → 定时检查」列出全部，显示下次运行时间。页首说明「仅在本页面打开时运行」。
- 运行中关闭页面按 v0.2 的中断处理。

### 测试

- `pages/*.test.ts`：Markdown 转块、块转 Markdown 往返；改写只替换选区。
- `share/offline.test.ts`：输出不含 `<script`、外部 URL、思考过程、凭据；图片为 data URL。
- `schedule/runner.test.ts`：用假定时器验证到期判断、每日时间点、暂停、错过计数、Web Locks 只运行一次。
- `tests/e2e/pages.spec.ts`：新建页面、`/` 插入表格、从回答添加到页面、改写选区、刷新后一致、导出 DOCX。
- `tests/e2e/share.spec.ts`：导出离线 HTML，用 `page.setOfflineMode(true)` 和 `javaScriptEnabled: false` 打开，标题、正文、图片、公式可见。
- `tests/e2e/schedule.spec.ts`：用 `page.clock` 快进，到期后新回答写入原会话并出现提醒；两个标签页只发一次请求；暂停后不发请求。

---

## BD 本地文件夹与补丁

**独占路径**　`src/features/artifacts/code/`、新增 `src/features/workspace-folder/`、编程模式入口。

### 方案

1. **打开文件夹**。编程模式下「＋」菜单显示「打开文件夹」。
   - 支持 `window.showDirectoryPicker` 时以读写模式打开，保存 `FileSystemDirectoryHandle` 到 IndexedDB（同一账号、同一会话），下次需用户点击后 `requestPermission`。
   - 不支持时用 `<input type="file" webkitdirectory>`，只读，界面注明「此浏览器只能读取，修改请下载」。
   - 过滤：根目录 `.gitignore` 的简单规则（`*`、`**`、目录后缀 `/`、`!` 取反）加固定忽略 `.git/`、`node_modules/`、`dist/`；单文件 ≤ 1 MiB、总量 ≤ 20 MiB、最多 2000 个文件，超出部分列出但不读取。
   - 文件进入现有编程副本组（`src/features/artifacts/code/` 的数据结构），路径用相对路径，沿用 v0.2 的目录穿越检查。
   - 根目录 `AGENTS.md` 存在时，作为本轮编程任务的附加指令，界面显示「已读取 AGENTS.md」。

2. **写回**。已接受的修改显示「写回文件夹」。写回前对每个文件重新读取内容，与打开时的内容比较；不同则该文件标为冲突，不写，提示用户。相同则 `createWritable()` 写入。写回结果逐个显示。

3. **导出补丁**。「下载补丁」生成统一 diff：每个已接受文件一段 `--- a/路径` / `+++ b/路径` 与 `@@` 块，复用 `code/diff.ts` 的行差异，上下文 3 行。文件名 `changes.patch`。

4. **审查改动**。编程模式下 `/review` 或「＋ → 审查改动」：用户粘贴或上传 `.patch`/`.diff`，作为附件发起编程任务，提示要求按「文件:行 — 问题 — 建议」列出，结果显示为普通回答。不新增工具。

### 测试

- `patch.test.ts`：新增、删除、修改、末尾无换行四种情况生成的补丁，用 `diff` 包以外的方式校验：在测试中用 Node 按补丁逐块应用回原文，结果与修改后文本一致。
- `gitignore.test.ts`：常见规则。
- `tests/e2e/folder.spec.ts`：用 `page.addInitScript` 模拟 `showDirectoryPicker` 返回内存中的句柄，覆盖读取、`AGENTS.md`、写回成功、写回前外部修改导致冲突；不支持时隐藏写回；补丁下载内容正确。

---

## BE 浏览器内运行代码

**独占路径**　新增 `src/features/runner/`、`public/pyodide/`（构建复制）、`elements/{code-runner,terminal-block}` 接入、`src/runtime/tasks/` 新增 `run_code` 工具、`deploy/` 的 CSP、`scripts/verify-build.ts`。

### 第一步：可行性验证（写入交接说明后再继续）

1. 固定 `pyodide` 版本，加入 `dependencies`，用构建脚本把其发行文件复制到 `dist/pyodide/`（不进 `src` 打包，不走 CDN）。
2. 测量：下载体积、首次加载到可运行时间、空闲内存、`print(1)` 用时，桌面 Chrome 与手机模拟各一次。
3. 验证 CSP：`script-src 'self' 'wasm-unsafe-eval'`、`worker-src 'self'` 下 Worker 能加载。
4. 验证终止：死循环时 `worker.terminate()` 后重新创建可用。
5. 结论写进 `docs/handoff/BE.md`。若不可行，停止本卡剩余部分，保留验证记录，不留入口。

### 第二步：实现

1. **执行器**。`src/features/runner/worker.ts`（模块 Worker）：
   - Python：加载 Pyodide，`setStdout`/`setStderr` 收集输出，运行代码，返回 `{ stdout, stderr, exitCode, ms }`。禁用网络：运行前在 Python 中替换 `pyodide.http` 与 `js.fetch` 为抛错函数。
   - JavaScript：在 Worker 中用 `new Function` 运行。Worker 本身不能访问 DOM 和页面存储；运行前把 `fetch`、`XMLHttpRequest`、`WebSocket`、`importScripts` 设为抛错。
   - 页面侧 `run(language, code, { timeoutMs = 30000 })`：超时 `terminate()` 并新建 Worker，返回 `exitCode: null, reason: "timeout"`。输出各限 64 KiB，超出截断并注明。
2. **界面**。Markdown 中 `python`、`js`/`javascript` 代码块在 `runCode` 开启时显示「运行」。结果用 `elements/terminal-block.tsx` 展示，带退出状态、用时和「交给模型继续」（把输出作为下一问附带的文本发送）。编程模式成果中的 `.py`、`.js` 文件同样可运行，只运行该单文件。
3. **工具**。工作和编程模式在 `runCode` 开启时声明 `run_code({ language, code })`，结果原样回传（截断规则同上）。`task-activity.tsx` 中该调用显示为终端块。v0.2 的「代码和测试均未运行」提示改为按实际是否运行显示。
4. **CSP**。`deploy/nginx.conf` 与 `deploy/serve-config.mjs` 的 `script-src` 加 `'wasm-unsafe-eval'`。`scripts/verify-build.ts` 把 `pyodide` 加入不得进入首屏的库列表。

### 测试

- `runner/*.test.ts`：输出截断、超时结果结构。
- `tests/e2e/runner.spec.ts`：Python `print` 输出正确；`while True: pass` 超时后页面可继续运行下一段；`fetch` 失败；JS 访问 `localStorage` 报错；关闭开关后页面没有请求 `pyodide/` 资源；工作模式 `run_code` 的结果进入下一轮请求。

---

## BF 第三版联调与发布验收

**独占路径**　`tests/e2e/`、`scripts/verify-build.ts`、`README.md`、`docs/PROJECT.md`、`docs/DEPLOY.md`、`THIRD_PARTY_NOTICES.md`、`docs/handoff/ACCEPTANCE-v0.3.0.md`、版本发布文件。

- 按 v0.2 的 [验收报告](handoff/ACCEPTANCE-v0.2.0.md) 结构写 v0.3 报告：每卡验收项、证据文件、命令输出摘要、截图、未通过项、待负责人核对项。
- 界面矩阵：简体中文与英文 × 1280 与 390 × 浅色与深色。场景：首页、强度菜单、合并模式中强度任务运行、Ultra 主动分工、右侧栏（子智能体进行中与已完成）、铃铛、`@` 菜单、引用追问、局部修改、搜索弹窗、锁定对话、记忆设置、用量页、研究报告、小工具、页面编辑器、离线文件、定时检查管理、文件夹写回、运行 Python。
- 隐私：密钥只发往 `apiBase`；Worker、沙箱框架、记忆、搜索索引、备份、导出、日志均不含凭据（沿用 `redact.ts` 的检查方式加用例）。
- 体积：首屏 ≤ 450 kB；Pyodide、搜索、记忆、图表、PDF、右侧栏、页面编辑器、离线导出、用量页均不在首屏。定时检查的调度器进入首屏，须保持在 2 kB gzip 以内，到期时再加载执行部分。
- 部署：静态与 Docker 两种方式，CSP 变化写进 DEPLOY.md，并说明回退到 v0.2 只需替换静态文件、旧数据可读。
