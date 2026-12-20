# AU 编程模式与修改审查

## 做了什么

「＋ → 编程」沿用会话模式、额度提示、计划和分工，设置中有独立开关。仅本轮完整代码附件可被主任务按 F 编号提交修改建议。子智能体只读。每个任务建立一组本机副本，按文件选取、接受、放弃、撤销。版本和审查序号共同检查，遇到其他页面已更新的内容要求重开核对。支持当前文件下载、只打包已接受修改、下载全部副本。刷新、备份和导入均保留选择。

静态预览先在单独的语法树里提取静态元素、排版样式、本组相对路径 CSS 和内嵌 PNG、JPEG、WebP，不载入外部依赖。二次构造 HTML 文档，使用空 sandbox 的 srcDoc、禁止引用来源和文档内的 CSP。原始 HTML 不挂入主页面，控件只供查看，导航及脚本不生效。保持两份部署策略原样。

## 拿了哪些现成的，自己写了哪些

核对本地官方 ChatGPT 示例、elements 和已安装版本。文件树、按行差异和审查操作改自 `file-tree`、`code-diff`、`reviewable-diff`，已登记 MIT 来源。复用 AS 分栏、版本目录和下载，AT 的 JSZip 及 AP 的只读调度。自写授权、事务校验、按文件决定、差异计算与分页、静态预览和打包。差异先去共同首尾，中段超过一百万个比较单元时整段显示替换，每页最多 400 行。

## 对外提供什么（导出的函数、组件、怎么用）

`propose_change(file_id, base_version, content)` 仅对本轮的 F 编号、基础版本 1 有效，每文件至多一条建议。`groupFiles`、`decide`、`chosenText`、`bundle` 供审查、预览和下载共用。工作区收到带 `group` 的成果时按需载入 `Review`，进入预览才载入 `staticDocument`。

## 和任务卡不一致的地方，以及原因

初版以脱离文档的 template 分析 HTML，在两套 CSP 下浏览器仍报告对原文事件属性的检查。改用锁文件内已有的 parse5 8.1.1（MIT）作为固定直接依赖，在 JS 语法树中筛选。两项部署模拟均无 CSP 错误。含传递依赖 entities 9.0.0（BSD-2-Clause）及预览逻辑的独立分包 gzip 45.41 kB，首屏不下载。两份许可已登记。此变更没有增加锁文件中的包版本。

## 没做完或有疑问的地方

代码和测试均未在产品中执行，界面明确标注。`code-runner` 和 `terminal-block` 仅提供展示，继续隐藏。后续接入须先验证独立隔离环境、文件与网络权限、执行超时、内存上限、强制终止、按需加载，以及真实输出、退出码和取消状态的来源。未接入本地终端或 Git。预览只还原静态布局，不支持外链、脚本、字体下载或未分配的相对路径图片。真实手机和真实模型未验证。

## 动了独占路径以外的哪些文件

- `package.json`、`package-lock.json`、`THIRD_PARTY_NOTICES.md` 记录解析器和复用组件。未改应用版本。
- `src/app/App.tsx`、`src/lib/chat-options.tsx`、`src/lib/types.ts`、`src/components/layout/settings-dialog.tsx` 接入模式、队列和独立开关。`src/components/assistant-ui/elements/task-activity.tsx` 补充未运行说明。
- `src/runtime/model-adapter.ts` 限制任务可用附件，普通聊天保持原路径。`src/lib/files.ts` 将审查正文留在文件记录内。`src/features/export/backup.ts` 和 `task-record.ts` 支持副本组、审查状态和导入重绑定。
- `src/i18n/{zh-CN,en}.ts` 为新增界面配对词条。`tests/e2e/coding.spec.ts` 和 `playwright.config.ts` 覆盖并注册端到端验收。

## 怎么验证（命令、手动步骤）

- `npm run check` 通过，47 个文件、1,076 项通过，跳过 0，首屏 JS gzip 406.08 kB。`src/features/artifacts/code/changes.test.ts` 覆盖截断、重名、权限、越界、过期基础版本、旧页决定、拒绝授权、分页与静态内容过滤。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts coding.spec.ts` 8 项通过。两协议各两组检查并行阅读、只接受 CSS、撤销再接受、横向溢出消失、ZIP 内容、刷新及原件字节。模拟两种部署的 CSP，确认无脚本、外部请求、弹窗和父页面读取。另测关停后读回、备份重开及长差异与预览延迟加载。
- 截图 `test-results/AU/{html,accepted,preview,restored}-{1280,390}-{light,dark}.png`，与官方截图并排核对 `compare-{0,1,2,3}.png`。压缩包位于 `test-results/AU/files/`。
