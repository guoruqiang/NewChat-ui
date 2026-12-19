# S 工具自动调用与联网搜索

分支 `task/S-tools-search`，基于 `main`，待合并。已在项目根目录通过模拟测试。真实渠道尚未验证。

## 做了什么

- 默认将当前模型允许的联网搜索、计算器和字数统计一起交给模型。模型可以直接回答，也可以在同一轮请求多个函数。自动模式省略 `tool_choice`。
- 「设置 → 模型 → 工具」提供四个总开关，联网搜索、计算器、字数统计、图像生成默认全部开启。开关在本机按账号保存，修改后下次提问生效。可用范围还受单个模型的能力和协议限制。关闭两种本机函数后，「本机工具」入口消失。
- 输入框加号中「本次必用」支持多选。首页、侧栏原有工具入口也能指定本次要用的工具。点输入框里的标签可以取消，发送后自动清空。选中本机工具时，模型必须使用至少一个已启用的本机函数。
- 图片沿用 Responses 的手动生成。总开关开启时该入口可用，普通提问不会自动发起绘图。兼容接口仍不提供图像生成。
- 浏览器通过当前会话直接向 `apiBase + "/v1/alpha/search"` 发起 POST，沿用已有授权、取消、会话校验和 401 失效处理。旧内置搜索工具和对应事件路径已移除。密钥只进入所选 New API 服务的授权头，浏览器不会携带密钥直接访问来源站点。
- 搜索中显示「正在搜索：关键词」。完成后在回答下方显示去重的来源标签。只接受无用户名、密码的 HTTP/HTTPS 网址，在新标签页打开。提供方没有返回有效链接时不编造来源。
- 搜索失败时显示「联网搜索不可用」，将简短说明和可用的 HTTP 状态码交给模型，跳过本次剩余的搜索并继续回答。原始报错正文不会作为工具结果回传。401 结束登录并恢复草稿，用户停止生成时不再发起续答。
- 每次提问最多四轮对话请求，每轮最多八个函数调用。第四轮还请求工具时会在执行前停止。超量、未授权、编号冲突或明确未完成的调用都会给出中文说明。

## 拿了哪些现成的，自己写了哪些

沿用 assistant-ui 的 `runConfig`、`composer.send`、消息数据块、来源块和分组渲染，复用本项目的加号菜单、设置开关、请求鉴权、流式解析、图像生成、计算器和字数统计。两种对话接口的函数声明、流式参数拼接、搜索请求、失败续答和次数限制由本项目实现。没有新增后端、依赖或第三方脚本。

### Codex 源码依据

参考 OpenAI 的 [openai/codex](https://github.com/openai/codex) 主分支，许可为 [Apache-2.0](https://github.com/openai/codex/blob/main/LICENSE)。按下表的协议和行为编写 TypeScript，中文工具说明根据英文说明改写。供负责人登记到 `THIRD_PARTY_NOTICES.md`。

| 依据 | 本项目用法 |
| --- | --- |
| [请求与响应结构](https://raw.githubusercontent.com/openai/codex/main/codex-rs/codex-api/src/search.rs)、[搜索端点及用例](https://raw.githubusercontent.com/openai/codex/main/codex-rs/codex-api/src/endpoint/search.rs) | 相对端点 `alpha/search`，请求 `id`、`model`、`commands`、`settings`、可选 `input`。读取 `output` 字符串及可选 `results` 数组，不向模型转发 `encrypted_output`。 |
| [工具实现](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/src/tool.rs)、[参数生成](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/src/schema.rs) | 使用 `web` 命名空间下的 `run` 函数，`strict: false`。搜索模型取 `call.model.clone()`，对应当前对话请求中的原始模型 ID。只开放 `search_query[{q,recency?,domains?}]`、`open[{ref_id,lineno?}]`、`find[{ref_id,pattern}]`，允许 `response_length` 取 `short`、`medium`、`long`。 |
| [搜索说明](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/web_run_description.md) | 用中文提示什么时候搜索和如何标出处，优先权威原文，紧邻结论给出 Markdown 链接，隐藏内部引用编号。单次最多四个查询词条。 |
| [会话与搜索模式](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/src/extension.rs)、[近期上下文](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/src/history.rs) | 同一会话复用编号。实时搜索使用 `settings.external_web_access: true`。只附最近两个用户回合的可见文字，遵循用户设置的上下文条数。 |
| [工具返回项](https://raw.githubusercontent.com/openai/codex/main/codex-rs/ext/web-search/src/output.rs)、[函数调用数据结构](https://raw.githubusercontent.com/openai/codex/main/codex-rs/protocol/src/models.rs) | 保留调用编号及命名空间，用原始 `output` 续答。Responses 的工具返回项为 `function_call_output`。 |

## 对外提供什么

- `src/lib/chat-options.tsx` 中的 `useToolPreferences()` 负责四项总开关，`toolOptions(model)` 将开关与模型能力合并。按账号存储在 `new-api-chat:<accountId>:tools`，只写入关闭的工具名。浏览器禁止写入时仅在本页生效。加号、输入框和其他已有入口使用 `useTools()`。
- `ChatRequest` 追加 `enabledTools`、`requiredTools`、`searchId` 和 `searchInput`。`ChatDelta.searching` 传递临时搜索关键词，空字符串清除进度。来源与工具摘要继续使用 `source` 和 `activity`。内部的 `web_search` 仅为界面和能力标识。
- `src/lib/api/tools.ts` 中的 `createToolRun` 管理本次提问。`search.ts` 声明参数、校验命令、生成搜索请求并整理来源。`responses.ts` 与 `chat-completions.ts` 适配各自的流式格式和续答格式。三个模块随对话按需加载。
- 手动必用时按搜索、本机工具、图像的次序分别满足要求。Responses 暂时只声明指定组，函数调用使用 `tool_choice: "required"`。兼容接口指定搜索时按名字选择 `web_run`。满足要求后恢复自动选择。

## 和任务卡不一致的地方，以及原因

按负责人后续决定，四个总开关统一放在「设置 → 模型 → 工具」。加号里只保留本次必用的工具入口及原有附件、助手和对话设置。搜索模型在 Codex 中有明确来源，无需新增站点配置。

## 没做完或有疑问的地方

- 所有自动化验证均使用模拟接口。尚未用真实密钥确认部署渠道的搜索权限、跨域预检、函数命名空间透传、强制调用、计费及上游实际返回的来源格式。
- Responses 使用 [命名空间声明](https://developers.openai.com/api/docs/guides/function-calling/#defining-namespaces)。[Chat Completions 函数名](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/) 不接受点号，本项目将同一个逻辑函数映射成 `web_run`。这是客户端适配。收到扁平的 `web.run` 或 `web_run` 也由同一执行器处理。
- 使用本地会话编号代替 Codex 会话编号，缺省时回退到首条消息编号。不给搜索接口额外附加系统指令、项目文件、附件、图片和思考内容。助手文字按末尾 2,000 个字符截取，近似 Codex 的令牌预算。省略可选的 `reasoning` 和 `max_output_tokens`，后者在 Codex 中来自其自身的令牌预算策略。
- `results` 的元素在源码中为任意 JSON，示例给出了 `url`。客户端尝试读取 `title`，缺少标题时显示域名。没有可用结构化来源时尝试提取 `output` 中的 HTTP/HTTPS 链接。这部分兼容逻辑需用实际响应确认。返回正文不会被改成来源列表。

## 动了独占路径以外的哪些文件

负责人已批准同步 `tests/e2e/workspace.spec.ts` 的旧断言和 `src/features/models/model-manager.tsx` 的模型能力入口。四个开关也按后续要求放在该模型设置组件中。`src/lib/types.ts` 只追加字段，`tests/e2e/playwright.config.ts` 只向 ui 的 testMatch 追加 `tools.spec.ts`。未改设置弹窗容器、T 的文件、共享文档、包清单或锁文件。

## 怎么验证

在项目根目录直接运行两条命令。模拟覆盖自动直答、搜索与多轮续答、搜索与本机函数同轮调用、来源安全、手动多选、按账号保存开关、渠道异常、401、取消和次数上限。对照官方截图检查了桌面和手机菜单、进度、来源、设置。项目检查器测得首屏 JS gzip **392.98 kB**，R 记录为 392.52 kB，增加 0.46 kB，上限保持 450 kB。

`npm run check` 通过。构建仍提示大分块和 Shiki 的重复导入方式。

```text
 Test Files  32 passed (32)
      Tests  302 passed (302)
[plugin verify-content-build] 首屏 JS gzip 后 392.98 kB，上限 450 kB。
[INEFFECTIVE_DYNAMIC_IMPORT] node_modules/shiki/dist/engine-oniguruma.mjs is dynamically imported by node_modules/react-shiki/dist/plugins-C0Uf67_P.mjs, src/components/assistant-ui/elements/shiki-highlighter.tsx but also statically imported by node_modules/react-shiki/dist/core.mjs, dynamic import will not move module into another chunk.

✓ built in 1.35s
```

`npm run test:browser` 通过。

```text
  ok 97 [content] › tests\e2e\content.spec.ts:398:1 › 生产构建首次进入不加载解析库，按需显示四种公式、代码和图表并拦截脚本 (1.5s)
  ok 98 [content] › tests\e2e\content.spec.ts:427:1 › 手机深色模式的长公式、代码、表格和文件名不撑宽页面 (1.7s)

  98 passed (1.6m)
```

本机截图保存在 `test-results/S/`，文件名为 `settings-1280.png`、`settings-390.png`、`menu-1280.png`、`menu-390.png`、`searching-1280.png`、`searching-390.png`、`search-1280.png`、`search-390.png` 和 `unavailable.png`。截图由浏览器测试生成，未加入 Git。

## 负责人用真实密钥验证

在已登录的站点打开开发者工具的「网络」，筛选 Fetch/XHR，检查请求路径和载荷。以下只在负责人自己的环境手动操作。无需分享密钥或带授权头的网络记录。

1. 不点工具，问「把‘请在明天上午九点前提交报告’翻译成英语，只给译文。」一般只看到一次 `POST /v1/responses`，载荷含 `model`、`input`、`stream: true`、`store: false` 和搜索、计算器、字数统计的工具声明，省略 `tool_choice`。模型可直接作答。
2. 选择「搜索网页」，问「请查 W3C 官网最近一条新闻，给出标题、发布日期和原文链接。」第一轮 `POST /v1/responses` 应只声明 `web` 下的 `run`，携带 `tool_choice: "required"`。收到函数调用后应有 `POST /v1/alpha/search`，再有 `POST /v1/responses`。续答的 `input` 含同一个 `call_id` 的 `function_call` 与 `function_call_output`，后者的 `output` 与搜索接口返回的正文相同。回答下方应有来源链接。
3. 切换到支持函数调用的兼容模型，不手动指定工具，问「请联网打开 https://www.w3.org/ ，在页面中查找‘Standards’，列出找到的栏目及链接。」应先看到 `POST /v1/chat/completions`，载荷的 `tools[].function.name` 中有 `web_run`。随后看 `POST /v1/alpha/search` 的 `commands.open` 或 `commands.find`。模型可以合并或拆分命令。续答仍走 `/v1/chat/completions`，`messages` 里有助手的 `tool_calls` 和带同一 `tool_call_id` 的 `role: "tool"` 消息。

第二问搜索请求示意，模型名随当前会话变化，关键词由模型生成。

```json
{
  "id": "当前会话编号",
  "model": "当前对话模型 ID",
  "commands": {
    "search_query": [{ "q": "W3C 新闻", "domains": ["w3.org"] }]
  },
  "settings": { "external_web_access": true },
  "input": [
    { "type": "message", "role": "user", "content": [{ "type": "input_text", "text": "本次提问正文" }] }
  ]
}
```

如第一个请求就失败，先核对该渠道是否支持所选接口的函数声明。若已出现搜索请求但返回非 401 的错误，页面应提示「联网搜索不可用」，随后仍有一次模型续答。

## 负责人需同步的文档

- `docs/PLAN.md` 将已合并的 R 标为完成，增加「S 工具自动调用与联网搜索」任务卡和状态行 `| S | 工具自动调用与联网搜索 | Q R | Codex | 待合并 |`。写明双接口、三种搜索命令、四个设置开关、单次多选、四轮八次上限、失败后续答及上述验收结果。合并后更新状态。
- `docs/PROJECT.md` 在 §2、§3.2 补充双接口自动函数调用、`POST /v1/alpha/search` 与失败续答。在 §7 同步追加的请求和增量字段。在 §8 说明按账号保存在本机的工具开关、搜索上下文范围和来源网址校验。在 §9 更新「设置 → 模型 → 工具」、加号本次必用、搜索进度与来源。在 §10、§12 记录模拟验收与真实渠道限制。
- `README.md` 可补充两种接口的工具选择方法及搜索对渠道支持的要求。`THIRD_PARTY_NOTICES.md` 请登记上面的 Codex 源码及 Apache-2.0 许可，注明工具说明已中文改写。
