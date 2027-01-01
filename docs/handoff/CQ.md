# CQ 后端转发网盘请求

## 做了什么

- 新增 `/backend/dav/{服务编号}/{路径}`。编号对应的地址写在程序（坚果云）和 `CHAT_SYNC_SERVERS` 里，请求里没有可以填网址的地方。
- 只放行 GET、PUT、DELETE、MKCOL、PROPFIND，只能访问 `NewChat-ui/`。路径只允许字母、数字、`/`、`-` 和 `.`，编码后的写法、`..` 和查询参数都拒绝。不跟随重定向。
- 请求头只转发网盘账号、内容类型和版本条件，响应头只带回 `ETag` 和 `Retry-After`。响应一律按二进制附件返回，去掉 `WWW-Authenticate`，浏览器不会弹出自带的登录框。
- 同时最多转发 32 个请求，每个网盘账号 6 个。请求体占用现有的内存上限。账号错误延迟 1 秒再回答，防止借本站猜密码。
- 增加 `CHAT_SYNC`、`CHAT_SYNC_CUSTOM`、`CHAT_SYNC_SERVERS`。前两项都开启时 `connect-src` 放宽到任意 HTTPS 地址。

## 对外提供什么

公开配置里的 `syncServers: [{ id, name }]`，只有编号和名称，没有地址。编号由地址算出，部署方改了地址，用户保存的设置就失效，账号不会发到别的网盘。

## 动了独占路径以外的哪些文件

`deploy/nginx.conf`（`connect-src`）、`public/config.json`、`.env.example`、`config.example.yml`。

## 没做完或有疑问的地方

未验证：真实的坚果云和单位网盘。测试用的是模拟网盘。

## 怎么验证

`npm run check:server`。新用例在 `server/tests/suite/dav.rs`、`config.rs`、`site.rs` 和 `process.rs`，其中一条检查日志、数据库和磁盘里都没有网盘账号和内容。
