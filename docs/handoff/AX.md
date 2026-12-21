# AX 右侧栏

## 做了什么
主区右上角按需打开右侧栏。当前分支按计划、子智能体、输出内容、来源和更改排列，无内容分区隐藏。桌面 360px，手机全屏。每个会话首次有子任务时桌面展开一次。打开成果切换到工作区，关闭恢复面板，保留原输入框和消息内进度。

## 拿了哪些现成的，自己写了哪些
从 @assistant-ui/react@0.15.42 的 subagent-list.tsx、sources.tsx 取行布局和状态样式，未加载图标网站。复用 AgentPlan、ArtifactCards、thread.tasks、ReadonlyThreadProvider、NestedMessage、sourceLink 和 code/diff。自行汇总数据、处理会话切换、单项停止和面板定位。无新依赖。

## 对外提供什么（导出的函数、组件、怎么用）
useThreadSummary(scope) 提供当前分支汇总。SidePanelContext 接收可选任务编号，打开面板并滚到对应分工。new-api-chat:side-panel 记录桌面手动展开偏好，自动展开次数只留在内存。

## 和任务卡不一致的地方，以及原因
消息里的代码文件只有引用。更改行数在打开面板时按本会话当前分支的文件编号读取已有审查副本计算，不新建存储。附件名放在来源分区。子任务在两组内按创建时间倒序，同一时间按产生顺序逆序。

## 没做完或有疑问的地方
真实渠道及手机实机未验证。首次用例发现折叠时仍挂载全部子对话，已改为仅展开时挂载并复测。

## 动了独占路径以外的哪些文件
THIRD_PARTY_NOTICES.md 登记 MIT 样式，src/i18n 两份词表同步，tests/e2e/side-panel.spec.ts 和 playwright.config.ts 注册浏览器验收。按流程更新 docs/PLAN.md。

## 怎么验证（命令、手动步骤）
- npm run check 通过，52 个文件，1,148 项，跳过 0，首屏 JS gzip 406.95 kB。
- PW_CHANNEL=chrome 下以 tests/e2e/playwright.config.ts 跑 side-panel.spec.ts 和 interaction.spec.ts，共 16 项通过。两路阻塞、反序完成和停止、草稿、临时聊天、切换会话、工作区返回、代码行数和折叠进度均通过。
- test-results/AX/compare-0.png 并排核对桌面浅色的执行中和完成状态、桌面与手机深色的成果和来源。页面无横向越界。
