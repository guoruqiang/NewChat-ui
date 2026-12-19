# D 周边

进度为待合并。分支 `lane/logic`，接在 A 之后，未合并到 main。

## 做了什么

- 账户菜单在登录后加载时查一次余额。点击余额刷新，菜单反复打开和严格模式重复挂载不会重复查询。按接口实际返回值显示账户余额、令牌额度或两者。429 时不弹错，已有金额保留。
- 提供可选的控制台充值入口、主题切换、导出、清空和退出。
- 清空需要确认，生成中禁用清空。退出时默认保留记录，可勾选删除当前账号在此浏览器里的对话与附件。清理会先通过 assistant-ui 删除运行时里的会话，再由 T0 的 `clearChatStorage` 清理本账号剩余记录。保留模型、助手和主题偏好。
- 论文润色、中英翻译、代码助手、概念讲解四个预设，可编辑为自定义提示词。可设温度 0 至 2、上下文条数或恢复默认。设置面板按需加载。
- 导出当前对话可见分支为 UTF-8 Markdown，标题之下按用户、助手分节。保留 Markdown 正文和附件名，不导出系统词、思考、其他分支、附件全文和图片数据。空对话禁用导出。

## 拿了哪些现成的，自己写了哪些

- 沿用 T0 安装的 shadcn 下拉菜单、确认框、对话框、按钮、滑块、开关和输入控件。通过 assistant-ui 的 `useAui`、`useAuiState`、`getCopyText()` 和会话删除操作读取或管理当前分支。
- 请界面线在 `THIRD_PARTY_NOTICES.md` 核对两处 assistant-ui MIT 来源。克隆中的 `packages/ui/src/components/react/assistant-ui/elements/settings-panel.tsx` 改为 `src/features/assistants/settings-panel.tsx` 的选项、温度与提示词布局。克隆中的 `packages/react/src/primitives/actionBar/ActionBarExportMarkdown.tsx` 下载部分改入 `src/features/export/use-export-markdown.ts`。
- 看过 `prompt-library` 和 `quota-banner`。前者用于搜索插入文本，后者依赖用量上限和重置时间。本站需要选择系统提示词和显示实际可查的余额，采用上述基础组件组合。自行实现提示词、设置读写、余额刷新和整段对话格式。
- 主题与 B 的 `src/components/layout/theme.ts` 使用相同的 `new-api-chat:theme` 键、`new-api-chat:theme-change` 事件和根节点样式。B 的文件未进入基础版本，此分支保留可独立运行的实现。合并后 E 可将两处收为同一份主题逻辑。

## 对外提供什么

- 第 7 节路径下的 `<AccountMenu />`、`<AssistantPicker />` 和 `getChatSettings(): ChatSettings`。两个组件放在已登录的 `AssistantRuntimeProvider` 内，B 的现有位置已经可用。设置按账号存于 `new-api-chat:<accountId>:settings`，同账号所有对话从下一条起使用新设置。默认不传温度，留空表示携带全部上下文。
- `useExportMarkdown()` 返回 `canExport`、`exportMarkdown`。账户菜单经 `@/runtime/use-chat-history` 组合导出与清理操作。没有新增共享类型或依赖。

## 和任务卡不一致的地方，以及原因

菜单和设置使用指定目录，沿用指定分支，未改任务状态表。设置在同一账号内全局生效，按账号分别保存以免自定义提示词串到其他账号。清空只清聊天记录，不删除偏好。

## 没做完或有疑问的地方

未请求线上。真实额度、控制台跨域 iframe、手机实机和多标签并发写入由部署方核对。余额按站点配置显示。

## 动了独占路径以外的哪些文件

本交接说明和 `src/runtime/use-chat-history.ts`。后者在本次功能线独占范围内，负责组合各功能与运行时，避免 features 之间直接依赖。未改包清单、锁文件、共享类型、界面线目录或版权清单。

## 怎么验证

- 功能线执行 `npm run check`。清除测试缓存后类型检查、lint、16 个文件共 97 项测试和构建全部通过，无跳过。首屏 JS gzip 446.04 KB，设置面板另载 8.70 KB。Vite 对未压缩文件大于 500 KB 有提示。单测可用 `npm run test -- src/features/account src/features/assistants src/features/export`。
- 额外只读载入 B 的代码做本机构建，未合分支。用模拟接口验证 18 项登录、会话、界面错误及账户测试。Chrome 在 390 像素宽度实测主题、刷新余额、预设发送、下载并核对 Markdown 内容、清空、切换模型及 401 恢复问题。另在 1280、768、390 像素的本机同源 iframe 中验证自定义提示词、温度 0、上下文 1 条、连续两轮请求、清空并退出，无页面脚本错误。脚本只用于本次联调，未加入 E 的测试目录。
- 手动复核时运行 `npm run dev`，按 T0 说明从本机登录。选内置助手并编辑提示词，保存后刷新，确认仍能读回。发两轮问题后从账户菜单导出并核对文件。点击余额刷新，核对账户与令牌额度。用专门的测试账号验证清空取消、确认和退出两种选项，避免删除需要保留的记录。
