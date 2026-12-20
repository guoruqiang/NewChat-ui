# AS 成果编辑与版本管理

## 做了什么

工作模式可以新建 Markdown、文本、CSV 和代码成果。成果卡连接打开、下载和失败重试。点开才加载编辑区，桌面分栏、手机全屏。支持复制、下载、另存、直接修改、指定版本发起模型修订、恢复旧版、冲突分支和资料库定位。下载和提交均由用户触发。

文件独立于原件保存，版本只追加。模型限定本次附件、已启用项目资料、本任务产物及用户指定的目标版本。单个版本上限 2 MiB，校验文件类型、路径和重名，版本与原件共用本机配额。临时聊天只在内存保留数据。导入按会话重建文件编号和版本关联，任务记录仍为只读，旧备份继续可用。

## 拿了哪些现成的，自己写了哪些

从本机 assistant-ui 8c72a53f1 的 `artifact-card.tsx` 和 `canvas-split.tsx` 取卡片、分栏和文档外壳，已登记 MIT 来源。核对 ChatGPT 与 with-artifacts 客户端，以及已安装版本的 `append` 和 `RunConfig`。沿用复制钩子、Markdown、对话切换、下载、IndexedDB 原件事务。自行补充文件工具、版本、配额、按次授权、工作区与备份重绑定。

## 对外提供什么（导出的函数、组件、怎么用）

- `TaskFiles` 提供 `list_files`、`read_file`、`write_file`。新建传 name 和 content。修订传 file_id、base_version 和 content。只读 F 编号不接受写入。
- `loadArtifact`、`saveArtifact`、`forThread` 按账号、会话和临时属性操作。版本记录保留 base、restoredFrom、来源、时间及冲突，另存使用 copiedFrom。
- `ArtifactCards`、`useOpenFile` 和延迟加载的 `Workspace` 供消息与资料库复用。`grantRevision` 只在用户发起修订的单次运行有效。

## 和任务卡不一致的地方，以及原因

保留原聊天节点作为分栏左侧，右侧才加载官方文档组件，关闭时不丢输入和阅读位置。工作区内发起修订走 assistant-ui `append`，不占用原输入框。超过 2 MiB 的编辑稿可直接下载，模型超限写入返回原因供缩短后重试。

## 没做完或有疑问的地方

浏览器模拟范围已验证。真实设备剪贴板权限、真实模型遵循文件协议的表现未验证。办公格式及多文件审查分别由 AT、AU 接续。

## 动了独占路径以外的哪些文件

`src/app/App.tsx` 为临时任务提供稳定的会话编号。`src/runtime/model-adapter.ts` 仅为本次明确发起的修订传递版本授权。`src/runtime/tasks/{engine,state}.ts` 保存成果引用、接入文件工具并标记最后一次写入失败。

## 怎么验证（命令、手动步骤）

- `npm run check` 通过，45 个测试文件、1061 项通过，0 跳过，首屏 JS gzip 405.81 kB。`src/features/artifacts/store.test.ts` 检查并发、非法路径、重名、配额、临时文件、备份、删除、跨项目与失败重试。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts artifacts.spec.ts` 通过 8 项。含原件上传、模型初稿、手改、指定第 2 版修订、恢复、另存、刷新和导入，核对四版正文、原始字节与副本来源。另测临时退出、冲突、复制、下载失败重试、长会话阅读位置和草稿。
- `test-results/AS/workspace-{1280,390}-{light,dark}.png` 与 `test-results/AS/compare-0.png` 已并排核对，桌面编辑区宽 576 像素，手机占满 390 像素，无全页横向滚动。
