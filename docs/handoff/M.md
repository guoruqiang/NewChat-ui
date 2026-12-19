# M 消息与操作

从 `main` 开出 `task/M-messages`。L 遗留问题已单独修复。本分支待合并。

## 做了什么

### 切换会话和 lint

点击侧栏后，assistant-ui 需要先挂载目标会话。此时输入框仍向原会话写草稿，目标会话接管后又将输入框换成自己的内容。L 把欢迎和历史状态的输入框分开挂载，切换期间也会丢掉焦点。把点击、输入和回车放进同一个浏览器任务后，可以稳定复现问题。

现在欢迎页和对话页共用同一个输入框。点击后先暂存切换期间的输入，在 `threads.selectionChanged` 确认目标后写入。只有用户已提交时才继续走原表单的发送检查。原会话的草稿保留，改选其他会话时丢弃上一次待提交的操作。没有增加等待时间或自行处理回车发送。

抽屉改为在屏幕跨入桌面宽度时关闭。模型目录在内联 effect 中启动，保留原有清理逻辑。两处 lint 警告都已消除。Vite 仅在开发服务器读取本机环境文件，测试、构建和预览跳过环境文件。

### 消息和操作

- 消息区最大宽度 768px，消息间距 32px。用户气泡靠右，最大宽度 70%，圆角 22px。助手回答靠左，无气泡。
- 用户消息提供复制、编辑、取消、重新发送和版本切换。桌面悬停或键盘聚焦时显示操作，窄屏和无悬停能力的触屏常显。
- 助手消息下方提供复制、重新生成、更多和版本切换。「更多 → 导出为 Markdown」沿用账户设置中的导出逻辑，保存当前分支的完整问答，排除其他分支、思考过程和系统提示词。
- 保留可折叠的思考过程、错误分类及重试、去充值、切换模型、重新登录等操作。沿用示例的滚到底部按钮和底部提示布局。
- 输入框、编辑框和已发送消息共用附件展示。图片缩略图为 128px 正方形，可放大查看。输入、编辑时可移除。文件名、处理状态、失败与截断提示继续显示。

### 追加的账户菜单和图像入口

按补充截图调整桌面和手机账户菜单。菜单与侧栏底部使用同一头像和「我的账户」。现有接口没有姓名和套餐字段，因此用可用额度作第二行，查不到时显示服务域名。上方账户行打开额度详情，保留手动刷新与按配置显示的充值链接。未增加升级订阅。

- 「个性化」与加号里的「对话设置」共用助手、提示词和上下文配置。「个人资料」显示当前服务域名、模型、助手及本机对话数，不展示密钥和账户标识。
- 主题切换只保留在「设置」顶部，沿用原来的跟随系统、浅色、深色选项和本机偏好。「帮助」提供使用指南和键盘快捷键。「退出登录」保留二次确认。
- 「新对话」下面预留「图像」。窄条显示图标，展开侧栏和手机抽屉显示图标与文字。按钮禁用，未接图片生成接口。后续接入位置在 `thread-list.aui.tsx` 的 `ThreadListActions`。

## 拿了哪些现成的，自己写了哪些

直接采用 assistant-ui `8c72a53f` 的 `apps/docs/components/pages/examples/chatgpt.tsx` 中的消息布局、编辑框、操作按钮、错误块、分支切换、滚动按钮、附件和语音控件，来源已登记在 `THIRD_PARTY_NOTICES.md`。沿用项目的 `useExportMarkdown`、思考分组、分类错误处理、附件状态和图片预览。新增会话切换时的草稿交接、触屏与键盘显示条件、站点开关及浏览器支持检测。没有新依赖。

## 对外提供什么

`<Thread>` 与外壳的调用方式不变。`src/app/speech.ts` 的 `createSpeechAdapters(site.features)` 仅为已开启且浏览器支持的功能创建 assistant-ui 内置适配器。切换会话时停止识别及朗读。

| 站点配置 | 开发环境 | 开启后的行为 |
|---|---|---|
| `features.dictation` | `CHAT_DICTATION=true` | 空输入框显示麦克风，使用 `WebSpeechDictationAdapter` 识别普通话，先写入草稿 |
| `features.voiceMode` | `CHAT_VOICE_MODE=true` | 空输入框显示禁用的语音模式按钮，提示「暂未开放」，不注册适配器 |
| `features.readAloud` | `CHAT_READ_ALOUD=true` | 助手消息下显示朗读和停止，使用 `WebSpeechSynthesisAdapter` |

三个开关默认均为 `false`，旧配置仍可用。修改站点 `config.json` 顶层 `features` 中的布尔值并刷新页面，或逐项设置开发变量并重启开发服务器。详见[部署指南](../DEPLOY.md#可选的语音功能)。

## 和任务卡不一致的地方，以及原因

验收项已完成。与示例的差异如下。

- 官方 PNG 的深灰底、深色用户气泡和助手头像与指定的 `chatgpt.tsx` 有差异。按源码在深色主题使用黑底、浅色用户气泡和无头像的助手消息。模型入口沿用 L，账户菜单与图像入口按后续截图调整。
- 界面文案为中文。手机常显操作，桌面支持键盘聚焦。单分支的悬停操作利用消息间距显示，多分支固定操作行高度，避免后面的消息跳动。长问题编辑区限制高度，给短屏留出发送位置。
- 保留项目的思考、错误操作、Markdown 导出、文件名与图片放大。可滚动的附件列表留出 6px 边距，防止移除按钮被裁切。没有可接入的分享、点赞和点踩功能，因此省略这三个按钮。
- 语音开关关闭时保留 L 的空输入禁用发送按钮。没有实时通话后端，语音模式只提供禁用入口。未来接入位置见 `VoiceModeButton` 中的注释。

## 没做完或有疑问的地方

接口和浏览器语音均用模拟实现验证。未使用真实密钥、麦克风或系统语音服务。实际识别与朗读效果取决于浏览器、授权和操作系统。构建仍有已有的分块大小及 Shiki 混合导入提示，首屏 JS gzip 后为 440.68 kB，低于 450 kB 上限。

## 动了独占路径以外的哪些文件

根据补充要求调整了账户、侧栏和设置组件，给助手选择弹窗增加了可选的标题，方便「个性化」复用。项目书同步更新了功能范围、目录说明和第 9 节。没有修改登录、接口、存储、模型请求和附件解析逻辑，也没有变更依赖或锁文件。

## 怎么验证

直接在项目根目录运行以下命令，使用仓库内的 `.oxlintrc.json`。两条命令退出码均为 0，没有跳过的测试。

### `npm run check`

类型检查、lint、29 个测试文件中的 217 项单元测试和生产构建全部通过。末尾输出为

```text
dist/assets/index-tfzisp54.js                              1,423.63 kB │ gzip: 445.12 kB
dist/assets/mermaid-diagram.aui-DrrGpyIC.js                1,528.60 kB │ gzip: 471.93 kB

[INEFFECTIVE_DYNAMIC_IMPORT] node_modules/shiki/dist/engine-oniguruma.mjs is dynamically imported by node_modules/react-shiki/dist/plugins-C0Uf67_P.mjs, src/components/assistant-ui/elements/shiki-highlighter.tsx but also statically imported by node_modules/react-shiki/dist/core.mjs, dynamic import will not move module into another chunk.

✓ built in 1.28s
```

### `npm run test:browser`

62 项全部通过。末尾输出为

```text
  ok 59 [ui] › tests\e2e\layout.spec.ts:1044:1 › 本机模型缓存可手动获取，编辑、添加和图片开关立即生效，失败时保留列表 (3.2s)
  ok 60 [ui] › tests\e2e\layout.spec.ts:1096:1 › 手机设置允许自定义地址时需要新的 API 密钥，刷新继续使用已验证地址 (2.9s)
  ok 61 [ui] › tests\e2e\layout.spec.ts:1138:1 › 点开侧栏会话后立即输入并回车，问题只发到刚选中的会话 (764ms)
  ok 62 [ui] › tests\e2e\layout.spec.ts:1186:1 › 导出全部对话后可追加导入并继续提问，备份不含账号凭据 (1.8s)

  62 passed (57.8s)
```

额外将切换会话立即输入和备份导入后继续提问各重复 8 次，16 次全部通过。回归用例同时检查请求中的完整历史、目标问题、原草稿及快速改选时不会串到其他会话。

### 界面核对

1. 从侧栏点开历史会话，立即输入并回车。检查问题只发往选中的会话，切回原会话能看到原草稿。
2. 用鼠标、Tab 键或触屏进入编辑，切换版本后从「更多」导出，核对当前分支。打开思考过程和图片预览，检查长对话中的滚到底部按钮。
3. 打开账户菜单，检查顶部的额度详情和帮助子菜单。切换主题后刷新，核对选择仍然生效。打开「个性化」更换助手，再从加号菜单确认助手已切换。
4. 对比 L 的 1280px 欢迎页，本次追加调整只改变左侧窄条中的图像入口和头像，主区逐像素一致。参考图 `docs/design/reference-home.png` 已同步。

| 尺寸 | 浅色 | 深色 |
|---|---|---|
| 1280 × 800 | `test-results/messages-1280.png` | `test-results/messages-dark-1280.png` |
| 390 × 844 | `test-results/messages-390.png` | `test-results/messages-dark-390.png` |

账户菜单局部图为 `test-results/account-menu.png`。完整侧栏见 `test-results/account-sidebar-1280.png`、`test-results/account-sidebar-390.png` 和 `test-results/account-sidebar-dark-390.png`。

浏览器测试会生成上表中的四张截图。另存的 `test-results/messages-comparison.png` 左侧为官方 PNG，右侧为本项目深色对话页。截图保存在本机被忽略的 `test-results/`，不随 Git 提交。
