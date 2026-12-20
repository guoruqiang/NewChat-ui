# AG 登录弹窗与可配置的 New API 登录

## 做了什么

- 访客点击右上角「登录」、输入框右侧的「选择模型」、加号菜单，或发送问题、点击「重新登录」时，都会打开同一个「登录」弹窗，不再直接跳转。
- 弹窗排版参照 ChatGPT 的登录弹窗：标题「登录」居中，下面一行说明。上方是描边的圆角按钮，文字由 `loginLabel` 设置，开发变量为 `CHAT_LOGIN_LABEL`，默认「使用 New API 登录」。开启 OAuth 时按授权流程登录，未开启时打开 `loginUrl`。点击前先保存草稿，登录回来恢复，但不会自动发送。
- 隔着「或」，下方是 API 密钥输入框和黑色的「使用 API 密钥登录」按钮。接口地址由站点指定时不显示；开启 `allowApiBaseEdit` 后才出现地址输入框。
- 空检测：密钥或地址为空、或只有空格时拒绝提交，提示「请输入 API 密钥。」或「请填写接口根地址。」，不发出验证请求。弹窗和设置里的更换都有这个检查。
- 「设置 → 账户」的密钥表单默认收起，只显示「API 密钥」和一个「更换 API 密钥」按钮。点击后展开输入框并聚焦，点「验证并更换」提交，点「取消」收起，焦点回到按钮。OAuth 登录的用户也一样，避免误改。
- `loginUrl` 指向聊天首页时没有跳转入口，弹窗只显示密钥登录。
- 访客的「选择模型」原来是两项的下拉菜单，现在点击直接打开登录弹窗。删除了不再使用的 `ApiKeyDialogContext` 和 `useApiKeyDialog`。
- 模型分组：New API 常把渠道名（如 `newapi`）填进 `owned_by`，原来 GPT 模型会被分到「newapi」组。现在 GPT 系列一律归到 OpenAI，本机旧缓存加载时也会自动改正。用户手动编辑过厂商或手动添加的模型保持不变。

## 拿了哪些现成的，自己写了哪些

- 现成的：项目已有的 `Dialog`、`Button`、`Input`、`ApiKeyForm`，以及 `authStore.redirectToLogin` 的草稿保存、OAuth 和主页跳转。
- 自己写的：`LoginDialog` 的排版、`loginLabel` 配置项、弹窗和设置共用的 `useKeySignIn`（空检测和验证）、设置里的 `KeySetting` 收起与展开、`vendorOf`。

## 对外提供什么

- `LoginDialog`（`src/features/auth/api-key-dialog.tsx`），属性：`draft`、`onClose`。
- `ApiKeyForm` 新增可选属性 `onCancel`。传入时显示「取消」，展开时自动聚焦输入框。
- `site.loginLabel`：配置文件字段 `loginLabel`，开发变量 `CHAT_LOGIN_LABEL`。
- `vendorOf(id, ownedBy)`（`src/config/models.ts`）：GPT 系列返回 `OpenAI`，其他模型沿用 `owned_by`。
- 浏览器测试辅助函数（`tests/e2e/controls.ts`）：`signInFromDialog(page, label?)` 和 `openKeyChange(settings)`。

## 和任务卡不一致的地方，以及原因

无。

## 没做完或有疑问的地方

- 没有接真实的 New API 或 OAuth 服务验证，只用模拟接口测过。
- 弹窗说明文字「登录后即可对话，并上传文件、图片等内容。」是我拟的，可以改。

## 动了独占路径以外的哪些文件

- `tests/e2e/playwright.config.ts`：可以用 `PW_PORT` 指定预览端口，默认仍是 4187。本机 4187 端口被 `D:/myApp/Nwafu-chat` 启动的 `vite preview` 占用，这个进程不是本任务启动的，所以没有结束它。
- `tests/e2e/content.spec.ts`、`tests/e2e/settings.spec.ts`、`tests/e2e/controls.ts`、`src/app/chat-errors.test.tsx`、`src/components/layout/welcome.test.tsx`、`src/features/account/account-menu.test.tsx`：登录多了一步弹窗、设置里的密钥表单默认收起，相应更新或新增了测试。

## 怎么验证

- `npm run check`：类型检查、lint、946 项单元测试和打包全部通过。
- `PW_PORT=4197 npx playwright test --config tests/e2e/playwright.config.ts`：178 项浏览器测试全部通过。
- 截图：`test-results/ui/` 下的 `login-dialog.png`（1280 像素，按钮改名为「使用校园账号登录」）、`login-dialog-mobile.png`（390 像素，没有跳转入口）、`settings.png`（设置里收起的密钥表单）。
- 手动步骤：在 `.env` 设置 `CHAT_LOGIN_LABEL`，运行 `npm run dev`，以访客身份点「登录」，检查按钮文字和跳转；不填密钥直接点「使用 API 密钥登录」，应提示「请输入 API 密钥。」。
