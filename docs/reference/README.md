# 参考代码

这三个文件来自开工前的试验工程，通过了类型检查、单元测试和打包。它们**不参与构建**，T0 直接拿去用。

| 文件 | 内容 |
|---|---|
| `verified-skeleton.tsx` | 最小可用骨架，约 100 行：浏览器直连 New API 的模型适配器（流式、思考过程），加上 assistant-ui 自带的本机存储适配器 |
| `verified-stream-test.tsx` | 测试写法：模拟 SSE 接口，发一条消息，断言请求内容和渲染结果 |
| `verified-persist-test.tsx` | 测试写法：消息和标题写进存储，重新挂载后从列表点开能看到历史 |

骨架里为了演示做了三处简化，正式工程要换掉：

- 存储是内存 Map，正式用 `idb-keyval`。
- 密钥从 `sessionStorage` 读，正式按 `docs/PROJECT.md` §3.1。
- 模型名写死，正式从模型选择器读。

测试文件名故意不带 `.test.`，免得被当成正式测试。搬进 `src/` 时改名为 `*.test.tsx`。

试验时的版本：`@assistant-ui/react` 0.15.42、`assistant-stream` 0.3.62、React 19.3、Vite 8.4、Vitest 5.1。
