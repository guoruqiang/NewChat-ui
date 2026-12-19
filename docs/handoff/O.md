# O OAuth 个人资料与额度展示

从 `task/N-login-defaults` 开出 `task/O-oauth-profile`，依赖 N 的登录与授权地址配置。待合并。

## 做了什么

- OAuth 登录后，侧栏、手机抽屉和账户菜单首行显示用户名，下面显示用户余额。只有显示名时使用显示名，没有资料时保留「我的账户」。进入「个人资料」查看用户名、用户 ID 和邮箱。未提供邮箱时保留该行并标明「未提供」。
- 账户子菜单保留刷新余额和充值入口。令牌额度移到「设置」的更换密钥表单上方，可单独查看金额、无限额状态并手动刷新。打开账户菜单和设置共用一次查询。无法读取用户余额时显示「暂时无法查看余额」。
- 同一标签页刷新后可恢复与登录密钥、授权服务和客户端匹配的资料。切换密钥、手动重新登录、退出或密钥失效时清除。使用同一把密钥手动登录也会重新查询余额。
- 将浏览器测试的账户菜单定位限定为「账户菜单」，避免关闭动画中的其他菜单干扰断言。

## 拿了哪些现成的，自己写了哪些

沿用项目的授权码和 PKCE、密钥验证、会话隔离、余额换算、账户菜单与设置弹窗。根据本机 New API 的接口格式实现资料读取、验签、标签页缓存和可选的 OAuth 余额查询。验签使用浏览器 Web Crypto，测试临时生成模拟签名。没有新增依赖或复制服务端代码。

## 对外提供什么

- `Session.profile` 只用于展示，`sub` 对应服务端用户 ID，`preferred_username` 为用户名，`name` 为显示名，`email` 为已绑定邮箱。对话和模型继续按本机 `accountId` 隔离。
- 授权范围为 `openid profile email balance:read tokens:read`。换码响应含 ID 令牌时，从授权服务的 `/oauth2/jwks` 读取公钥，验签并核对签发方、客户端和时间。无 ID 令牌时请求 `/oauth2/userinfo`。无效资料不会阻止已验证的聊天密钥登录。
- `apiClient.getBalance()` 仍返回 `{ account?, token? }` 或 `null`。先读 `/api/usage/token/` 的 `data.user_quota.total_available`。缺少用户余额或用量接口暂时不可用时，在当前页授权有效的前提下读取 `/api/v1/oauth/balance` 的 `data.quota`。聊天密钥 401 仍会退出，429 沿用原值。授权余额接口 401 或 403 只停用本页余额授权。
- `TokenQuota` 和账户行复用 `useBalance`。手动刷新会更新本次查询可取得的两种金额。两处均保留零值。

## 和任务卡不一致的地方，以及原因

验收项已覆盖。账户入口和设置的内容按用户补充截图与 New API 数据调整。保留原有服务、模型、助手和本机对话数，未增加升级订阅或重复的主题菜单。

## 没做完或有疑问的地方

仅验证模拟接口。没有使用真实密钥或接触线上服务。旧版用户需要退出后重新授权一次。OAuth 访问令牌仅在本页内存中使用。刷新后若要继续查询用户余额，请为实际聊天令牌开启「允许查询用户额度」，并确认允许这把密钥的持有人读取账户额度。

本机 New API 的 `/api/v1/oauth/tokens` 单独配置了跨域预检，`/api/v1/oauth/balance` 没有同样的路由配置。若跨域且依赖后者，应检查授权服务或反向代理是否允许聊天站点的 GET、OPTIONS 和 Authorization 请求头。详见[部署指南](../DEPLOY.md#可选的-oauth-授权登录)。

## 动了独占路径以外的哪些文件

没有。任务卡中的额度换算与会话类型分别对应 `src/lib/api/client.ts` 和 `src/lib/types.ts`。模拟签发工具在 `src/test/oauth.ts`，仅供测试使用。未更改依赖、聊天存储或服务端。

## 怎么验证

在项目根目录直接运行两条命令，接口全部模拟。类型检查和 lint 通过，30 个文件中的 251 项单元测试全部通过。首屏 JS gzip 后 442.18 kB，低于 450 kB 上限。打包仍有既有的分块大小和 Shiki 导入提示。

### `npm run check`

```text
- Using dynamic import() to code-split the application
- Use build.rolldownOptions.output.codeSplitting to improve chunking: https://rolldown.rs/reference/OutputOptions.codeSplitting
- Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
[INEFFECTIVE_DYNAMIC_IMPORT] node_modules/shiki/dist/engine-oniguruma.mjs is dynamically imported by node_modules/react-shiki/dist/plugins-C0Uf67_P.mjs, src/components/assistant-ui/elements/shiki-highlighter.tsx but also statically imported by node_modules/react-shiki/dist/core.mjs, dynamic import will not move module into another chunk.

✓ built in 1.07s
```

### `npm run test:browser`

65 项全部通过，无跳过。

```text
  ok 62 [ui] › tests\e2e\layout.spec.ts:1193:1 › 本机模型缓存可手动获取，编辑、添加和图片开关立即生效，失败时保留列表 (3.3s)
  ok 63 [ui] › tests\e2e\layout.spec.ts:1245:1 › 手机设置允许自定义地址时需要新的 API 密钥，刷新继续使用已验证地址 (3.0s)
  ok 64 [ui] › tests\e2e\layout.spec.ts:1287:1 › 点开侧栏会话后立即输入并回车，问题只发到刚选中的会话 (812ms)
  ok 65 [ui] › tests\e2e\layout.spec.ts:1335:1 › 导出全部对话后可追加导入并继续提问，备份不含账号凭据 (1.9s)

  65 passed (1.2m)
```

### 界面核对

1. 使用模拟授权登录，展开侧栏或手机抽屉。用户名为 `linqing`，用户余额为 ¥125.00。个人资料另列用户 ID 和邮箱。打开设置，令牌额度为 ¥7.50，打开菜单和设置没有额外查询。
2. 在深色 320px 窄屏下模拟长用户名、长邮箱、零余额和无限额令牌。菜单截断长用户名，个人资料完整换行，用户余额显示 ¥0.00。
3. 使用同一密钥重新手动登录，确认 OAuth 资料和旧余额均已清除。测试还覆盖未绑定邮箱、授权过期、切换账号、签名校验失败、授权服务变更与退出登录。
4. 和官方截图及补充账户菜单截图并排核对。1280px 欢迎页与 `docs/design/reference-home.png` 逐像素一致。

浏览器测试在本机 `test-results/` 生成截图，均使用模拟数据，未提交到仓库。

| 尺寸 | 账户菜单 | 个人资料 | 令牌额度 |
|---|---|---|---|
| 1280 × 800 | `oauth-account-1280.png` | `oauth-profile-1280.png` | `oauth-settings-1280.png` |
| 390 × 844 | `oauth-account-390.png` | `oauth-profile-390.png` | `oauth-settings-390.png` |

另存的 `test-results/oauth-mobile.png` 并排展示三张手机截图。
