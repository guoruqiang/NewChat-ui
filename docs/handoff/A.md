# A 接入

进度为待合并。分支 `lane/logic`。先实现逻辑和测试，再接入工程骨架。

## 做了什么

- 新旧登录链接均校验完整 API 地址，移除登录片段。当前版本使用 API 根地址和令牌的组合计算账号指纹。三个端点收到 401 都注销对应会话，迟到的旧请求不会注销新账号。
- 浏览器直连配置的 API，禁止跟随重定向。拆包、跨字节中文、思考增量、结束标记、流中错误、取消读取均有测试。保留服务端错误详情并隐藏其中的令牌。余额只在调用时查询，按站点参数换算，429 静默返回空值。
- 对话模型按端点筛选，排除已知绘图、向量、重排类型。支持按厂商分组搜索、按账号记住手动选择。失效时依次回退到站点默认和列表第一项。空列表或失败可重试。
- 适配器读取本轮设置与模型名，转换正文和附件，累积思考与回答。上下文计入当前提问，系统提示词独立置顶。切换至不支持图片的模型时，若发送历史仍含图片，会提示换模型。

## 拿了哪些现成的，自己写了哪些

- 沿用 T0 的启动、存储、模型上下文、测试工具与参考骨架。改动已登记的 assistant-ui 注册表文件 `src/components/assistant-ui/elements/model-selector.aui.tsx`、`model-selector.shared.tsx`、`model-selector.tsx`，沿用分组、搜索和选择行为。
- `src/features/models/model-picker.tsx` 参考克隆的 `apps/docs/components/pages/docs/samples/model-selector/provider-groups-and-availability.tsx`。适配器与 `src/runtime/convert-messages.ts` 参考 `apps/docs/content/docs/runtimes/custom/local-runtime.mdx`、`guides/attachments.mdx`、`packages/core/src/react/runtimes/assistant-transport/useAssistantTransportRuntime.ts` 的写法改造。请界面线统一核对 MIT 登记。未拷入新的整份组件。
- 登录、端点封装、流解码、模型表、错误归类、消息转换和测试由功能线实现。实测 LocalRuntime 将附件保存在 `attachments`，正文在 `content`，需要合并发送。

## 对外提供什么

- 第 7 节的 `authStore`、`apiClient`、`ModelPicker` 和 T0 的 `modelAdapter` 均保留原路径和导出。
- B/E 在未登录页放 `@/features/auth/auth-notice` 的 `<AuthNotice />`，用于地址错误和 401 提示。未登录发送时调用 `authStore.redirectToLogin(输入文字)`。登录后在 `AssistantRuntimeProvider` 内放一次 `@/features/auth/restore-draft` 的 `<RestoreDraft />`，或在会话准备好后用 `authStore.takeDraft()` 读取一次，恢复到空输入框，不自动发送。T0 占位页没有挂这两个组件。
- B/C 保持一个 `<ModelPicker />` 挂载。用 `useAuiState(s => s.modelContext.modelName)` 读取当前模型，无值时禁用发送。用 `@/config/models` 的 `getModelInfo(id).vision` 控制图片。适配器抛出原始 `ApiError`，B 的 `withChatErrors` 捕获 `kind`、`message` 后按类别提供充值和重试等操作。B 已有 `ChatState` 调用 `takeDraft()` 时无需再挂 `RestoreDraft`。

## 和任务卡不一致的地方，以及原因

按本次分工未修改状态表、共享类型与依赖，未另开分支。未登录页、输入框和错误操作按钮的实际布局留给界面线。

## 没做完或有疑问的地方

线上登录、真实令牌支持的模型与图片能力、实际计费和 iframe 未验证。图片能力和余额换算由部署配置决定，账户额度需令牌有查询权限。多标签同时写历史未验证。

## 动了独占路径以外的哪些文件

仅本交接说明和获指定的 `model-selector*` 文件。工程骨架来自基础版本。

## 怎么验证

- 合入骨架后执行 `npm ci`、`npm run check`，初次 54 项全部通过。A 完成时再次执行 `npm run check`，类型检查、lint、13 个测试文件共 81 项及构建通过，无跳过。再按 B 的异常处理接法调整并测试，复查时连同在写的 D 共 89 项通过。Vite 提示未压缩包超过 500 KB。
- 自动化全部模拟。可单跑 `npm run test -- src/features/auth src/lib/api src/features/models src/runtime src/app/stream.test.tsx`，覆盖两种登录、拒绝异常链接、草稿、401、切换后的真实请求体、附件和上下文、流中报错及取消。
- 联调时按 T0 的方法启动页面。用控制台登录，检查地址栏片段消失、草稿原样恢复。切换可用模型后刷新确认偏好保留。确认不同账号的记录互不显示。真实接口仅由负责人在本机验收。
