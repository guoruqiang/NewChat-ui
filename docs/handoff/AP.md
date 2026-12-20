# AP 子智能体分工与汇总

## 做了什么
接入 spawn_agent、send_input、wait_agent、close_agent。每项只读分析都有独立请求、资料清单、搜索编号、超时和取消信号。按任务固定密钥、模型、思考强度和工具权限，子任务只接收点名授权的附件和已启用的项目资料，禁止递归与写入。分工、设置都提示额外消耗，可独立停用。

## 拿了哪些现成的，自己写了哪些
核对官方 task-card、agent-status、multi-agent 示例和已装 core 的 thread-tasks、ToolCallTiming、ThreadMessage 定义。沿用 AO 请求、解析器与 Driver。自行实现浏览器调度器、编号授权、可见子对话和汇总。

## 对外提供什么
`Scheduler` 管理任务队列与停止，`taskMaterials` 产生限本次使用的 F 编号。`taskCallPart` 把公开子消息挂到对应 spawn_agent 的 messages，主任务使用 wait_agent 取结果。没有取回结果即答复时，自动收齐未交付的结果后再汇总一次。失败、取消只交回状态和原因。单次等待默认 30 秒、最多 60 秒，到时提供已完成项和其余状态。

## 和任务卡不一致的地方，以及原因
默认参数不变。任务执行期间不会因用户切换设置更换已固定权限。额度说明显示在选中模式时和通用设置中。

## 没做完或有疑问的地方
真实渠道调用和计费未验证。分工详情面板和交互由 AQ 继续。

## 动了独占路径以外的哪些文件
`src/lib/chat-options.tsx`、`src/components/layout/settings-dialog.tsx`、`src/components/assistant-ui/elements/chat-tools.tsx` 接入分工开关和额度提示。`task-activity.tsx` 增加四个工具的显示名称。

## 怎么验证
- `npm run check` 通过。42 个文件、1,035 项测试，跳过 0，首屏 JS gzip 404.19 kB。
- `src/runtime/tasks/scheduler.test.ts` 10 项。两个协议均令两路模型请求保持在途后反序完成。验证 3 路并行、累计 8 个、子任务 8 轮、共享 60 次且保留汇总、独立搜索与引用、补充、超时、停止、去重、越权、禁止递归和迟到结果。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts tasks.spec.ts` 9 项通过。`test-results/AP/mode-*.png`、`settings-*.png` 及 `compare-{0,1}.png` 已与示例并排核对。
