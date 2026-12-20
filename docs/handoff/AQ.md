# AQ 任务进度与执行中交互

## 做了什么
默认收起活动，显示当前步骤与完成数量。展开可查看分工、只读子对话、来源、工具结果和补充要求。在途请求和暂停状态分开显示。用户可暂停、继续、停止单项或全部、回答或拒绝。运行中输入可显式补充或排队，可提前或移除，停止时清空主队列。补充指令传给主任务和现有、后续分工。常见中英文禁止联网指令和明确拒绝会在工具层拦截。

## 拿了哪些现成的，自己写了哪些
核对 ChatGPT 示例、已装 core 0.3.43 和 react 0.15.42 的队列派发、取消、thread.tasks、ReadonlyThreadProvider。改用官方 agent-status.aui、task-card、task-card.aui、subagent-list、job-progress、message-queue、approval-card 和 receipt-focus 的分组、只读消息、卡片与交互，来源见第三方登记。执行器收件箱、暂停屏障、范围拒绝和会话绑定自行实现。

## 对外提供什么
运行中用 `activeTask(id, session)` 查找当前任务。`interaction.supplement`、`pause`、`resume`、`answer` 只控制这次运行。`request_user_input` 支持问题、选项、自由输入和操作范围，决定只能消费一次。主队列使用 `composer.send({ steer: false })`，提前操作只动 queue 通道。

## 和任务卡不一致的地方，以及原因
队列只给已选择模式的会话启用。分工总览与详情合并到活动折叠区，避免重复列表。默认只呈现真实完成数与状态。输入框运行中要求显式选补充或排队，回车保留换行，防止意外打断。附件排入下一问，补充限 4,000 字符。

## 没做完或有疑问的地方
真实手机、渠道未验证。自然语言的其他约束仍需模型遵循，明确权限和已识别的禁止联网由执行器执行。刷新恢复在 AR 处理。

## 动了独占路径以外的哪些文件
无。浏览器配置增加对应测试，第三方声明登记上述来源。

## 怎么验证
- `npm run check` 通过。43 个文件、1,042 项测试、0 跳过，首屏 JS gzip 404.77 kB。
- `src/runtime/tasks/interaction.test.ts` 覆盖两协议拒绝后同批搜索拦截、重复确认、停止、暂停与补充。`tests/e2e/interaction.spec.ts` 分批 10 项通过，覆盖两协议完整流程、队列顺序和移除、停止清空、切换会话、重复重试、键盘、手机和等待时切换英文。首次联调发现消息区绑定编辑器队列，已改为清空主输入框队列并按实际请求逐条断言。
- `test-results/AQ/running-*.png`、`approval-*.png`、`compare-{0,1}.png` 已与官方截图并排核对。


## 联调修复
### AV 补充验证

联调中用两种协议复现了「只采用附件」后仍重发已启用项目资料、重复调用旧读取和等待编号能取回旧结果的问题。新限制生效时重建本轮请求，保留当前问题、选中附件、助手设置和用户要求。取消越界分工、移除旧目录与结果、拦截重复编号，恢复时重新套用限制。确认卡的文字和选项也会更新范围。收窄前已经发出的请求无法撤回。

涉及 `src/runtime/tasks/{interaction,driver,engine,scheduler}.ts`、`interaction.test.ts`，其中 AO 的请求回放和 AP 的分工汇总是阻断旧资料的两个入口。`agent-plan.tsx`、`task-activity.tsx` 和中英词表统一英文单步计数。双语进度截图与示例对照见 `test-results/AV/{zh-CN,en}/compare-5.png`。

`npm run check` 通过 48 个文件、1,101 项，跳过 0，首屏 JS gzip 406.08 kB。这次包含工作区内 AV 追加的 19 项构建验证。浏览器专项 `acceptance.spec.ts interaction.spec.ts work-example.spec.ts` 共 22 项通过。AV 的矩阵和构建检查随 AV 单独提交。
