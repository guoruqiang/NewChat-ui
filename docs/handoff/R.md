# R 设置与移动端

分支 `task/R-settings-mobile`，从 `main` 开始，按需加载已单独提交。R 待合并，未推送。E 到 Q 已在计划表标为完成。

## 做了什么

按项目检查器的 gzip 口径，首屏 JS 从 **448.22 kB 降至 392.52 kB**，减少 55.70 kB，约 12.4%。低于 430 kB 的目标，距 450 kB 上限还剩 57.48 kB。体积检查脚本和上限保持原样。

| 阶段 | 首屏 JS | 单元测试 | 浏览器测试 |
| --- | ---: | ---: | ---: |
| main 基线 | 448.22 kB | 见 [Q 交接](Q.md) | 见 [Q 交接](Q.md) |
| 首次提交 | 393.90 kB | 288 项通过 | 73 项通过 |
| 最终版本 | 392.52 kB | 288 项通过 | 85 项通过 |

### 入口与分类

账户菜单的「设置」进入通用，「个性化」进入助手。输入框加号里的「选择助手」和「自定义提示词」进入助手，后者直接选中自定义。「对话设置」进入对话。模型管理直接在分类内完成，列表、添加和编辑共用同一弹窗。

| 分类 | 可操作内容 |
| --- | --- |
| 通用 | 跟随系统、浅色、深色，选择后立即生效 |
| 账户 | 登录状态、OAuth 用户名、ID 和邮箱、账户余额、令牌额度、更换密钥、查看或按站点配置修改接口根地址 |
| 模型 | 默认模型、最低版本与审核和预留模型过滤、搜索、刷新、分组管理、单个模型的接口和能力 |
| 对话 | 温度、上下文条数、系统提示词、默认思考强度 |
| 助手 | 默认助手、四个内置助手和自定义提示词。与「对话」共用同一份提示词草稿 |
| 数据 | JSON 导出和追加导入、当前对话 Markdown 导出、项目与文件管理、清空本机记录和二次确认 |
| 关于 | 构建注入的 `package.json` 版本号（当前 `0.0.0`）、项目说明和本地开源许可与第三方声明 |

- 切换分类保留助手、对话和模型的未保存编辑。已保存的默认模型与左上角选择器同步。默认思考强度保存后生效，临时聊天的强度仍独立。
- 账户余额和令牌额度分别展示。模拟聊天令牌仅返回自身额度，OAuth 的 `balance:read` 返回用户余额。侧栏和设置共用登录时查询的结果，打开菜单、切换分类和提问都不轮询，原手动刷新保留。用户余额为零时显示零。令牌无限额只在账户设置显示「无额度限制」。
- 手机设置为全屏列表与详情，左上角「分类」返回列表。输入区跟随可视区域，预留底部安全区。多图在短屏上单行横滑。长模型名、项目、资料和菜单收在屏幕内。代码和表格分别横滚。触屏常显复制、编辑、会话更多操作和项目设置。
- 深色主区为 `#000000`，输入框和菜单为 `#212121`，正文为 `#ececec`，次要文字为 `#afafaf`。提升了浅色次要文字、头像字母和危险操作文字的对比度。

## 拿了哪些现成的，自己写了哪些

- 对照本机 assistant-ui 的 `chatgpt.tsx`、`clone-thread-shell.tsx` 和官方深色对话截图。沿用项目已有的 shadcn Dialog、Button、DropdownMenu、Switch、Slider、输入控件和 AlertDialog。手机采用列表与详情，不需要新增 Tabs 组件。
- 沿用密钥表单、OAuth 资料、余额查询、模型目录、偏好键、助手、历史操作、项目弹窗、JSON 备份和 Markdown 导出。提取共用的模型选择状态、账户资料行和清空或退出确认，补上设置分类导航、可视区域适配、构建版本注入和截图测试。
- 项目弹窗、资料库、设置和助手面板原本就有延迟加载。保留这些边界，模型管理、数据、关于等按分类载入，JSON 备份模块在点击导出或选定导入文件后加载。无新增依赖，未复制其他项目的代码。

## 对外提供什么

- `src/components/layout/settings-context.ts` 的 `useSettings()` 为已登录入口提供 `open({ category, customPrompt?, finalFocus })` 及共用的余额状态。访客仍走登录入口。
- `ModelManager` 和 `AssistantPicker` 是设置内容区内的面板。`useModelPreference` 让模型列表和选择器使用相同的选择、回退和记忆规则。
- `useVisualViewport()`（BJ 起改为 `src/app/visual-viewport.ts`，随页面加载）在移动端同步可见高度和顶部偏移，收起键盘后恢复 `100dvh`。版本常量 `__APP_VERSION__` 在 Vite 构建时注入，仅用于关于页。

## 和任务卡不一致的地方，以及原因

额外延后了回复和思考过程共用的 Markdown 渲染器。主分支已按需加载了多数指定面板，单靠剩下几个入口难以腾出 18 kB。首次显示回复时先展示纯文本，渲染器到达后恢复排版，脚本加载失败时仍可读原文。保留首页、外壳和消息布局，三个语音开关默认关闭。

## 没做完或有疑问的地方

- 浏览器使用本地 Chrome 和模拟接口验证，手机采用 390px 触屏、可视区域缩小和安全区模拟。未用实体手机或真实 OAuth 服务测试。
- 当前服务端代码中的余额路由缺少和令牌列表相同的跨域处理。跨域部署仍需按 [OAuth 余额跨域说明](../OAUTH-BALANCE.md) 调整预检与 GET 响应。没有修改、测试或部署服务端。无需为聊天密钥另开查询用户余额的权限。
- OAuth 访问令牌只留在本页内存中。刷新网页后，若用量接口没有附带用户金额，需要下次 OAuth 登录才能再自动读取。用量接口已附带用户余额时，沿用该字段并省去额外查询。
- Vite 仍报告大分块和 Shiki 引擎导入方式的提示。构建检查和浏览器网络断言均确认 Shiki、KaTeX、Mermaid、PDF 与 Word 解析器没有进入首屏。

## 动了独占路径以外的哪些文件

`src/lib/api/client.ts` 只把两条报错中的入口文案改为「设置 → 模型」，同步更新 `src/lib/api/responses.test.ts` 的提示断言。请求、响应处理和重试行为未变。`src/app/App.tsx` 挂载共享设置与偏好，临时聊天打开数据管理时仍操作已保存会话。`index.html` 增加移动视口参数。登录、存储、模型过滤和 Responses 协议逻辑没有改动。

## 怎么验证

在项目根目录直接运行以下两条命令。没有复制源码、读取本机开发配置或调用真实接口。两条命令退出码均为 0。

### `npm run check`

类型检查、lint、单元测试和生产构建通过。测试统计和项目体积检查输出如下。

```text
 Test Files  31 passed (31)
      Tests  288 passed (288)
[plugin verify-content-build] 首屏 JS gzip 后 392.52 kB，上限 450 kB。
```

最后六行原始输出如下。

```text
dist/assets/index-Cricbmmm.js                              1,261.69 kB │ gzip: 396.61 kB
dist/assets/mermaid-diagram.aui-XJ3Pw_4-.js                1,528.60 kB │ gzip: 471.94 kB

[INEFFECTIVE_DYNAMIC_IMPORT] node_modules/shiki/dist/engine-oniguruma.mjs is dynamically imported by node_modules/react-shiki/dist/plugins-C0Uf67_P.mjs, src/components/assistant-ui/elements/shiki-highlighter.tsx but also statically imported by node_modules/react-shiki/dist/core.mjs, dynamic import will not move module into another chunk.

✓ built in 1.06s
```

项目检查器递归统计入口和静态依赖，各文件分别用 Node 的 `gzipSync` 压缩。最终入口文件复测为 392,518 字节。Vite 文件列表中的 gzip 列与项目检查器口径有差异，基线和最终值均使用项目检查器。

### `npm run test:browser`

生产构建的体积检查同样为 392.52 kB。最后六行原始输出如下。

```text
  ok 82 [content] › tests\e2e\content.spec.ts:371:1 › 纯文本模型粘贴图片有说明，CSV 文件正常发送 (1.1s)
  ok 83 [content] › tests\e2e\content.spec.ts:388:1 › 首次加载 Markdown 失败时回复仍显示原文 (605ms)
  ok 84 [content] › tests\e2e\content.spec.ts:398:1 › 生产构建首次进入不加载解析库，按需显示四种公式、代码和图表并拦截脚本 (1.5s)
  ok 85 [content] › tests\e2e\content.spec.ts:427:1 › 手机深色模式的长公式、代码、表格和文件名不撑宽页面 (1.6s)

  85 passed (1.5m)
```

### 重点复查

1. 从账户菜单进入通用，切换主题。分别从加号打开三个入口。输入自定义提示词、修改对话条数、切到其他分类再返回，检查草稿保留、取消不生效和保存后的请求。
2. 修改默认模型和思考强度，刷新后新提问沿用所选值。从长模型列表底部编辑模型，表单回到顶部，设置内不再打开第二个模型弹窗。
3. 模拟 OAuth 只返回账户余额 ¥125.00，令牌用量只返回 ¥7.50。发消息、切换设置分类后两个接口各调用一次。另测用户余额 ¥5.00 搭配无限额令牌，侧栏仅显示前者。
4. 模拟手机可见高度降至 310px、底部安全区 24px，验证输入、加号菜单、模型选择与发送。五张图片横滑后移除一张再发送，收到四张。验证表格和代码块单独滚动，触摸可复制、编辑、重命名非当前会话。
5. 验证项目添加、资料库预览和复用、从数据页编辑项目、导入备份后继续提问，临时聊天不进入备份。检查首屏请求，确认未提前加载非首屏面板或解析大库。

### 截图

浏览器测试在本地 [test-results/R](../../test-results/R/) 生成 51 张 PNG，桌面 1280×800，手机 390×844。目录由 Git 忽略，重新运行浏览器测试即可生成。

| 设置分类 | 浅色桌面 | 浅色手机 | 深色桌面 | 深色手机 |
| --- | --- | --- | --- | --- |
| 通用 | [1280](../../test-results/R/settings-general-1280.png) | [390](../../test-results/R/settings-general-390.png) | [1280](../../test-results/R/dark-settings-general-1280.png) | [390](../../test-results/R/dark-settings-general-390.png) |
| 账户 | [1280](../../test-results/R/settings-account-1280.png) | [390](../../test-results/R/settings-account-390.png) | [1280](../../test-results/R/dark-settings-account-1280.png) | [390](../../test-results/R/dark-settings-account-390.png) |
| 模型 | [1280](../../test-results/R/settings-models-1280.png) | [390](../../test-results/R/settings-models-390.png) | [1280](../../test-results/R/dark-settings-models-1280.png) | [390](../../test-results/R/dark-settings-models-390.png) |
| 对话 | [1280](../../test-results/R/settings-chat-1280.png) | [390](../../test-results/R/settings-chat-390.png) | [1280](../../test-results/R/dark-settings-chat-1280.png) | [390](../../test-results/R/dark-settings-chat-390.png) |
| 助手 | [1280](../../test-results/R/settings-assistants-1280.png) | [390](../../test-results/R/settings-assistants-390.png) | [1280](../../test-results/R/dark-settings-assistants-1280.png) | [390](../../test-results/R/dark-settings-assistants-390.png) |
| 数据 | [1280](../../test-results/R/settings-data-1280.png) | [390](../../test-results/R/settings-data-390.png) | [1280](../../test-results/R/dark-settings-data-1280.png) | [390](../../test-results/R/dark-settings-data-390.png) |
| 关于 | [1280](../../test-results/R/settings-about-1280.png) | [390](../../test-results/R/settings-about-390.png) | [1280](../../test-results/R/dark-settings-about-1280.png) | [390](../../test-results/R/dark-settings-about-390.png) |

- 全屏分类列表有[浅色](../../test-results/R/settings-list-390.png)和[深色](../../test-results/R/dark-settings-list-390.png)。
- 深色欢迎页有[桌面](../../test-results/R/dark-home-1280.png)和[手机](../../test-results/R/dark-home-390.png)。深色对话页有[桌面](../../test-results/R/dark-chat-1280.png)和[手机](../../test-results/R/dark-chat-390.png)。
- 另有[侧栏](../../test-results/R/dark-sidebar-390.png)、[项目](../../test-results/R/dark-project-390.png)、[资料库](../../test-results/R/dark-library-390.png)、[模型编辑](../../test-results/R/dark-model-edit-390.png)与各菜单截图。
