# AO 工作模式与任务执行

## 做了什么
加号菜单可选工作，选中状态可退回聊天。模式保存在会话元数据，重开恢复，新建默认聊天。设置有独立开关。工作任务懒加载，固定账号、密钥摘要、会话分支、模型、强度、资料和工具范围。完成步骤必须引用成功的调用。整批预检、重复编号去重、请求与输出预算、超时和末轮汇总分别覆盖。用事件记录进度，只展示公开内容。

## 拿了哪些现成的，自己写了哪些
核对只读克隆 8c72a53f1、ChatGPT 示例和已安装 core 0.3.43 的运行时类型。改用官方 agent-plan 和 run-activity 的布局，登记 MIT 来源。复用原请求、两种流解析器、工具授权、搜索回退、图片和错误归类。新增 Task、Driver、步骤核对、快照及设置接线。

## 对外提供什么
`runTask(input)` 返回单次运行的累计消息，`data:task` 为可序列化的 TaskState，每个工具另有带结果的 tool-call。`Driver` 接管任务的轮次和工具调用，普通聊天不传 task。`featureEnabled` 和 `useFeature` 读写功能开关。

## 和任务卡不一致的地方，以及原因
维持计划预算，另外限制主子任务合计模型正文、推理与参数为 4 MiB，每个智能体累计流字节上限 32 MiB，一轮最多 8 个调用。达到 90% 输出、95% 时间或最后一个请求时只允许汇总。保留协议循环，通过可选驱动接入，避免复制解析器。按用户要求直接在 alpha 提交。

## 没做完或有疑问的地方
实际渠道未验证。子任务、用户确认和检查点依次由 AP、AQ、AR 接入。任务记录的 JSON 备份兼容在 AR 完成。

## 动了独占路径以外的哪些文件
`src/lib/api/sse.ts` 提供可选字节回调重置无数据计时。`src/components/layout/use-context-check.ts` 发送时透传模式。`settings-dialog.tsx` 提供回退入口。`thread-switch.ts` 移动项目时保留其余元数据。`tests/e2e/playwright.config.ts` 登记用例。

## 怎么验证
- `npm run check` 通过。41 个文件、1,025 项测试，跳过 0，首屏 JS gzip 403.96 kB。
- `src/runtime/tasks/engine.test.ts` 22 项覆盖双协议计划、计算、更新、汇总、错误、断流、去重、预算及普通聊天请求体和四轮上限。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts tasks.spec.ts` 5 项通过。`test-results/AO/plan-*.png` 和 `compare-0.png` 已与官方示例并排核对，桌面与手机浅深色无横向溢出。


## 联调修复
第一步首次全量浏览器回归中，原 `layout.spec.ts:616` 确认原有命令列表时发现多出普通命令“工作”。使用项目已有的 DropdownMenuRadioGroup 表达聊天与工作的互斥，工具继续原样多选，保留旧测试及其断言。新增勾选与键盘切回测试，`tasks.spec.ts` 和旧菜单相关用例合计 13 项通过。`npm run check` 通过 1,042 项，跳过 0，首屏 JS gzip 404.94 kB。`test-results/AO/menu-*.png` 与 `compare-{0,1}.png` 已并排核对。
