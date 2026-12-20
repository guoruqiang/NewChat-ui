# New API 用户余额跨域读取说明

供维护 New API 服务的人使用。以下结论基于当时的本机服务端代码，线上版本及代理配置尚未验证。聊天项目没有改动或部署服务端。

## 登录时自动读取一次

OAuth 登录时，授权服务只需授予已有的 `balance:read` 即可读取账户余额。无需为聊天密钥增加查询用户余额的权限。侧栏、账户菜单和设置共用本页这次查询的结果。聊天、切换会话和打开菜单不会触发查询，也没有定时轮询。用户仍可按需手动刷新。

## 先区分两个额度

| 页面内容 | 数据来源 |
| --- | --- |
| 侧栏与「设置 → 账户」的账户余额 | 在聊天令牌只返回自身额度的部署上，用本页有效的 OAuth 授权请求 `oauthBase` 下的 `GET /api/v1/oauth/balance`，取 `data.quota`。若用量接口已附带用户余额 `data.user_quota.total_available`，直接复用该值。 |
| 「设置 → 账户」的令牌额度 | 取 `apiBase` 下 `GET /api/usage/token/` 的 `data.total_available`。若 `data.unlimited_quota` 为真，显示「无额度限制」。 |

两种金额独立换算。账户余额为零时显示零，读取失败时保留不可用提示。令牌额度不能代替用户余额。

## 需要改的路由

在本机 New API 的 `router/api-router.go` 中，`/api` 路由组的令牌列表已经使用 `middleware.OAuthClientCORS()`。余额接口缺少相同的跨域处理，浏览器跨域携带 `Authorization` 时会先发送预检。

1. 在已有的 `GET /v1/oauth/balance` 旁增加 **OPTIONS /v1/oauth/balance**。只挂 `middleware.OAuthClientCORS()`，预检本身不带令牌。
2. 给原有的 **GET /v1/oauth/balance** 依次挂上 `middleware.OAuthClientCORS()`、`middleware.OAuthAccessTokenAuth("balance:read")`、`controller.OAuthBalance`。跨域处理放在鉴权之前，使已登记的站点能读到 401 或 403。保留用户身份和权限检查。
3. 复用 `middleware/oauth2.go` 和 `service.IsOAuthClientOrigin` 的来源核对。登记完整的网页回调地址，如 `https://chat.example.com/oauth/callback`。反向代理应转发 OPTIONS、GET 和对应响应头，避免额外添加通配符或第二套跨域响应头。
4. 在 `router/access_token_scope_test.go` 的 `accessTokenExemptRoutes` 中补上 `OPTIONS /api/v1/oauth/balance`。参照 `TestOAuthTokensRouteCORSFollowsRegisteredRedirectOrigins`，以测试用户和模拟的授权分别验证下表。服务端维护者可在 New API 仓库运行 `go test ./router -run 'TestAccessTokenRouteRulesCoverEveryDashboardRoute|TestOAuth.*CORS'`。

| 模拟请求 | 应观察到的结果 |
| --- | --- |
| 已登记的网页源发起 OPTIONS，请求 GET 和 Authorization | 204，`Access-Control-Allow-Origin` 为该源，允许 GET 和 Authorization，保留 `Vary: Origin` |
| 未登记的源或同名后缀域发起 OPTIONS | 403，无允许来源头 |
| 已登记的源携带有效的 `balance:read` 授权发起 GET | 200，允许该源读取，`data.quota` 等于测试用户的剩余额度 |
| 已登记的源携带无效授权，或仅有 `tokens:read` | 分别为 401、403，均保留允许该源读取的响应头 |
| 未登记的源携带有效授权直接发起 GET | 不提供允许该源读取的响应头 |

## 验收与排查

- 授权客户端允许 `openid profile email balance:read tokens:read` 即可。现有配置若已包含这些权限，无需增加写权限。旧登录需退出后重新授权，换码结果需包含有效期且实际授予 `balance:read`。
- 模拟聊天令牌只返回令牌额度，让两个接口分别给出不同的测试金额。检查「设置 → 账户」和侧栏。余额预检成功后还要检查 GET 的允许来源头。若站点配置了 CSP，`connect-src` 需要覆盖聊天与授权服务的源。
- 已返回 `data.user_quota.total_available` 时不会再请求 OAuth 余额。聊天令牌用量查询遇到 429 时保留上次结果，稍后手动刷新即可。
- OAuth 访问令牌只保存在当前页面内存中。刷新网页后本页授权丢失。若用量接口只返回令牌额度，侧栏将显示「授权登录后可查看余额」，下次 OAuth 登录时再自动获取。跨域修复不会延长授权。
