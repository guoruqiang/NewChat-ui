# NewChat-ui 项目书

这份文档说明要做什么、拿什么现成的、自己写什么、各模块怎么约定。任务分工在 [PLAN.md](./PLAN.md)，协作规则在 [../AGENTS.md](../AGENTS.md)。

## 1. 项目概述

NewChat-ui 是一个独立的网页客户端，配合部署方的 New API 实例使用。它基于 assistant-ui，由 New API 控制台负责登录和令牌管理。Docker 镜像带一个用 Rust 写的轻后端，把请求转给配置的 New API，并加密暂存没取走的回答。没有后端的静态站点由浏览器直接请求。站点通过 [config.json](../public/config.json) 配置，部署说明见 [DEPLOY.md](DEPLOY.md)。

## 2. 功能范围

**起步任务做完就有的**（全部来自 assistant-ui 现成组件）

- 流式输出、停止生成、重新生成、编辑后重发、多个回答左右切换、复制
- Markdown、表格、代码块（语言名和复制按钮）、思考过程折叠
- 会话列表：新建、搜索、按日期分组、重命名、删除
- 聊天记录存在浏览器本机，刷新后还在
- 附件按钮和预览

**在此基础上要加的**

- 登录：支持 New API 主页、可选的 OAuth 授权服务器、聊天预设和手动填写密钥
- 模型切换：按厂商分组，记住上次选择，优先选择部署方配置的默认模型，否则取可用列表第一项
- 界面改成 ChatGPT 风格，中文默认、英文可选，明暗主题，适配手机
- 代码高亮、数学公式、Mermaid 流程图
- 图片上传、粘贴、拖拽，发送前压缩
- 文件：TXT、Markdown、代码、CSV、PDF、Word（docx），在浏览器里提取文字后发送
- 助手预设（论文润色、中英翻译、代码助手、概念讲解）、自定义系统提示词、温度、上下文条数
- 余额显示、可选的充值入口、退出登录
- 对话管理支持导出当前对话为 Markdown、用 JSON 备份和追加导入当前账号的全部对话、确认清空本机记录
- 出错时按界面语言说明原因，保留 HTTP 状态、脱敏后的上游原文和输入内容
- 浏览器语音输入和朗读由站点分别开启，默认关闭

已接入联网搜索和引用、思考强度、图片生成、本机计算和字数统计。具体能力取决于 New API 渠道。项目可设置专用指令、文件和会话归属。资料库支持搜索、预览和复用本机附件。临时聊天保存在当前页面内存中。

「＋ → 创建图像」在当前对话持续生效。支持多图并发、按编号连续修改、多张参考图合成、清理后保存 SVG 以及 GIF 动图。图像面板按模型能力列出参数，按账号记住选择。普通聊天保留原有图像工具，关闭工作模式后仍可指定单次生图。最终格式和可用能力由图像渠道决定。

新会话默认轻度聊天，旧设置 `auto` 也按轻度处理。模型支持工具和推理时，中及以上自动进入工作模式。Ultra 需按模型勾选，允许主动分工，其他档位须由用户明确要求分工。「＋」里的编程模式优先。关闭聊天与工作合并后可手动选择聊天、工作或编程。工作模式能分工、等待答复和交付文件。编程模式附上代码文件或文件夹时支持逐文件审查、导出副本和补丁，没有附上时直接写新代码或新建文件。接受建议只更新副本，单击「写回文件夹」并取得写入权限后才会改动本机文件。浏览器可隔离运行 JavaScript 和 Python 片段。没有项目终端、远程仓库写入、实时语音通话和外部插件。

用户可在助手回复中选段追问，指定资料、发起深度研究，把回复整理成页面，也可在成果编辑稿内选段修改。右侧栏展示分工和来源，图表与交互小工具显示在助手回复中。对话支持本机全文搜索、置顶、归档、PIN 锁定和离线 HTML 分享。设置中可管理记忆、用量和定时检查。

**不做**：知识库、插件和 MCP、多服务商配置、角色市场。云端不存储用户的记录。需要多设备同步的用户可以接上自己的网盘（WebDAV），内容在浏览器中加密后再上传，见[部署指南](DEPLOY.md#网盘同步)。

## 3. 架构

用户可以直接打开本站，也可以从 New API 控制台的聊天预设进入。浏览器从站点提供的 `config.json` 读取接口地址。配置里的 `backend` 为 `true` 时，浏览器只访问本站：持久会话的对话和全部生图走 `/backend/jobs/`，断线后可取回。临时聊天、模型列表、用量和其他请求走 `/backend/api/`，只转发不保存。静态站点和用户自填的接口地址由浏览器直连。控制台和 API 可分别部署。后端的设计见[开发文档](DEV-v0.5.0.md)。

### 3.1 登录与密钥

New API 聊天预设使用本站地址加 `#key={key}&url={address}`。控制台填入令牌和经过 URL 编码的 API 根地址。

页面启动时按以下顺序处理。

1. 读取并清除地址栏中的登录片段。兼容 `#key=…&url=…` 和 `#/?settings=…` 两种格式。
2. 从同源的 `/config.json` 读取配置。留空的 `apiBase` 表示当前源。配置无效时停止启动。
3. 校验片段中的地址与解析后的 `apiBase` 完全一致。地址不一致时提示用户，且不保存传入的令牌。
4. 有效令牌按 API 根地址保存在 localStorage。启用 OAuth 且 `oauthOnPreset` 为 `true` 时，先为有效的 `#key=…&url=…` 尝试一次静默授权。5 秒内取得并验证 OAuth 密钥后使用该密钥，失败或超时才使用原预设。无登录片段时仅读取当前服务对应的令牌。
5. 访客点击「登录」「选择模型」或发送问题时打开登录弹窗。点击第一个按钮（`loginLabel`，默认「使用 New API 登录」）会先保存草稿，再进入 OAuth 授权页或 New API 主页。主页 `loginUrl` 和授权地址 `oauthBase` 分别默认使用 `apiBase`。登录框默认只有这个按钮，开启 `keyLogin` 后才显示密钥表单。未启用 OAuth 且主页指向聊天首页时没有账号登录，始终显示密钥表单。登录成功后恢复草稿，等待用户确认发送。
6. 已登录用户从账户菜单打开「设置 → 账户」更换 API 密钥。站点开启 `allowApiBaseEdit` 时，可手动输入接口根地址和对应的 API 密钥。登录片段和 OAuth 始终使用部署配置中的 `apiBase`。手填密钥通过 `GET /v1/models` 验证后才写入浏览器。验证失败或取消时保留原会话。当前会话的接口请求返回 401 时清除对应令牌并提示重新登录。

直接访问 `/auto_login` 或 `/auto_login/` 时，页面先将地址改为 `/`，忽略链接中的查询参数和片段，再按配置恢复本地登录。仅在启用 OAuth 且用户尚未登录时自动发起一次常规授权。其余情况直接打开首页。授权取消或失败后在首页显示提示，刷新不会重试。

公共客户端采用授权码和 PKCE S256。回调页先清除地址栏参数，校验当前标签页的授权状态、有效期、客户端、授权服务器和聊天接口地址。向 `oauthBase` 申请 `openid profile email balance:read tokens:read`，换码后读取聊天密钥。浏览器向 `apiBase` 验证密钥，成功后才启用本次登录的资料与余额授权。配置见[部署指南](DEPLOY.md)。

优先使用授权服务 `/oauth2/jwks` 的公钥验证换码响应中的 ID 令牌，检查签发方、客户端和有效期。未签发 ID 令牌时，用访问令牌请求 `/oauth2/userinfo`。仅显示授权范围内的资料，缺失或无效不影响聊天。手动密钥和旧版 `#/?settings=…` 登录沿用原有流程。

静默授权使用隐藏的内嵌页和 `prompt=none`。预设密钥、授权状态及 PKCE 校验值在等待期间只留在发起页内存中。同源回调通知对应的内嵌页元素，再由发起页换码。切换账号、打开新链接或退出时，旧授权不能覆盖新的登录结果。

### 3.2 用到的接口

下表的聊天接口请求带 `Authorization: Bearer <密钥>`，目标地址由 `apiBase` 与下列路径拼接。

| 用途 | 接口 | 要点 |
|---|---|---|
| 模型列表 | `GET /v1/models` | 只返回该令牌可用的模型。每项有 `id`、`owned_by`、`supported_endpoint_types`（字符串数组）。若提供端点列表，接受 `openai`、`openai-response`、`openai-responses` 或 `responses`，过滤掉绘图、向量、重排 |
| 默认对话 | `POST /v1/responses` | `stream: true`、`store: false`。输入使用 `input` 和 `input_image`，按需传 [`instructions`](#系统说明放在哪里)、`reasoning.effort` 或工具。解析正文、摘要、引用、图像和函数调用，检查完成事件 |
| 兼容对话 | `POST /v1/chat/completions` | `stream: true`，SSE。正文在 `choices[0].delta.content`，思考过程在 `choices[0].delta.reasoning_content`。图片用 `image_url` 内容块 |
| 生成图片 | `POST /v1/images/generations` | JSON，每请求一张。按需指定 `output_format`、`svg.model` 或 GIF 的 `frame_count` 与 `frame_duration_ms` |
| 编辑图片 | `POST /v1/images/edits` | 表单。单张用 `image`，多张按主图优先顺序重复 `image[]`，框选附 PNG 遮罩。SVG 编写模型用 `svg[model]` |
| 本站后端：任务 | `PUT /backend/jobs/{编号}?kind=…`，`GET /backend/jobs/{编号}?from=字节位置`，`DELETE /backend/jobs/{编号}` | 一个编号只提交一次。提交、取回和删除都要用同一个密钥。回执丢失时只查询原编号，绝不重发。后端自己的回答带 `X-Job-State` |
| 本站后端：转发 | `/backend/api/` 加上表中的路径 | 只放行用到的几个接口，不保存，关页即断开 |
| 本站后端：状态 | `GET /backend/health` | 不带密钥。`upstream` 为 `ok` 表示已连上 New API |
| 令牌用量 | `GET /api/usage/token/` | **结尾必须带斜杠**。若响应已包含用户余额 `data.user_quota.total_available`，直接使用。令牌额度取 `data.total_available`，若 `data.unlimited_quota` 为 `true` 则显示「无额度限制」。频率限制见 §8 |

默认请求两张中间预览帧。SVG、GIF、已关闭预览或本次登录已经确认不支持流式的模型使用非流式参数。按响应类型解析 JSON 或 SSE，只有最终图可入库。流式请求收到 HTTP 400 或 422 后，预算允许时去掉两项流式参数再试一次，成功后记住该模型。上游返回图片网址时不附带 API 密钥下载。

如果聊天令牌只提供自身额度，OAuth 登录后凭 `balance:read` 向 `oauthBase` 请求一次 `GET /api/v1/oauth/balance`，取 `data.quota`，按站点设置换算。用户余额为零时显示零。侧栏、账户菜单和设置共用结果，不随发消息或打开菜单重复查询。跨域部署见[余额接口说明](OAUTH-BALANCE.md)。用量接口返回 401 时登录失效，429 时保留原值。授权余额接口返回 401 或 403 只停用本次余额授权，不影响聊天密钥和令牌额度。

错误响应格式：`{"error":{"code":"…","message":"…","type":"new_api_error"}}`。流式过程中也可能收到含 `error` 的数据块。

| 情况 | 归类 | 界面处理 |
|---|---|---|
| HTTP 401 | `auth` | 清除密钥，提示重新登录 |
| `code` 为 `insufficient_user_quota` 或 `pre_consume_token_quota_failed` | `quota` | 提示余额不足，配置充值页后给出相应入口 |
| HTTP 403，或 `code` 为 `model_not_found` | `model` | 提示该模型不可用，建议换模型 |
| HTTP 429 | `rate` | 提示请求太频繁，稍后再试 |
| `fetch` 抛出网络错误 | `network` | 提示网络中断，可重试 |
| 用户点了停止（AbortError） | 不算错误 | 保留已生成的内容 |
| 其他 | `server` | 显示接口返回的 `message` |

所有模型固定走 Responses，用户不能修改接口。请求均带 `store: false`。Chat Completions 的代码只用来取回和接着做完旧版留下的回答与任务，不再用于新请求。接口返回的用量用于本机统计，计费以 New API 控制台为准。New API 和模型服务的日志留存由部署方另行确认。

#### 系统说明放在哪里

`instructions` 只用于 OpenAI 模型的 Responses 接口，其他厂商仍用系统消息。有的上游在缺少这个字段时会塞进自己的默认说明，约 4,000 词元。

| 情况 | 发送什么 |
|---|---|
| 用户选了助手、写了系统提示词，或有记忆和项目说明 | 原文放进 `instructions`，不再作为系统消息 |
| 工作任务和子任务 | 任务说明在前，用户的提示词在后 |
| 以上都没有，轻度思考 | 不带 |
| 以上都没有，思考强度为中及以上 | 一句简短说明：「你是通用聊天助手，遵循系统消息和用户的要求。」 |
| 压缩请求和之后的提问 | 在上面内容的后面加一句，要求记住已确定的事实和用户的要求 |

### 3.3 任务、分工和恢复

- 合并时按每轮思考强度确定工作或聊天，模型不支持推理或工具时走普通聊天。显式编程和旧会话的模式存入 `custom.mode`，与 `projectId` 等原有字段共存。每次提交通过 `runConfig` 传给同一个本地模型适配器。普通聊天保留原有工具和四轮上限。工作模式、创建图像、深度研究和编程动态加载 `src/runtime/tasks/engine.ts`。两种协议均使用 `store: false`。
- 生图模式使用 `preset: "image"`，每问最多 8 张、12 次图像请求、同时在途 3 次。任务快照保存请求计数、选定参数、目标和图像模型，恢复延续原预算。图像等待由单独的 10 分钟超时管理，普通对话流仍有 120 秒空闲限制。模型根据用户意图决定是否需要出图。显式开启搜索可先检索再画。
- 以当前分支消息和附件顺序编号，排除扫描文档页。支持看图的模型只在下一轮收到新图或明确要求看的旧图的缩略图。重新生成、换比例和局部重画由本次用户操作在内存中授权，直接调用图像接口。继续修改只设置下一问的目标图。
- 一次运行内处理计划、工具、分工、等待和回答。`update_plan` 只能用实际成功的调用结果标记步骤完成。`spawn_agent` 分派独立只读分析，`send_input` 追加说明，`wait_agent` 等待结果，`close_agent` 取消单项。子任务仅能读取分配给它的资料编号，禁止递归派生和写入。主任务核对各项结果，子任务失败信息与可用结论分开返回。
- 深度研究要求每章有独立的有效检索或带来源的已完成分工，核对工具结果编号、章节和文中引用。跨轮改名、复用同一检索或只做计算不能补足缺失的章节依据。引用内容仍需用户核实。
- `request_user_input` 等待当前用户答复，重复决定无效。执行期间“补充当前任务”写入执行器的收件箱。“排队作为下一问”复用 assistant-ui 消息队列，设置 `steer: false`。暂停拦住新的派发，在途请求单独显示。停止会取消子请求并清空未执行的队列。界面文字、用户输入和协议提示分开，工具定义和失败原因保持原文。
- 限额集中在 `src/runtime/tasks/state.ts`。主任务最多 24 轮，含子任务共 60 次模型请求。同时最多 3 个子任务，累计 8 个，每个最多 8 轮。每轮最多 8 个工具调用。对话流无数据 120 秒、一次运行 30 分钟，接近上限留出汇总机会。多次请求分别计入渠道用量。
- 持久会话在 IndexedDB 同一条助手消息中保存进度。步骤变化、等待答复、后台和冻结时尝试立即保存，连续正文按 350 毫秒合并。丢失连接、刷新或缺少结束信号时显示已中断。确认恢复前通过 Web Locks 排除重复恢复，并重读会话分支、核对账号、密钥摘要、项目资料、问题、模型和协议。恢复另建回复分支，不继承旧审批。状态不明的操作待核对，已成功的同参数搜索和生图复用已有结果。
- 任务按编号保存公开的计划、工具结果和子对话。向 assistant-ui 输出累计内容，`data.task` 和带嵌套 `messages` 的 `tool-call` 分别承载任务记录和公开子对话。每轮的思考摘要作为一条事件存进任务记录，只供用户查看，不发给模型。加密推理和重放参数不进入任务快照。导入旧备份兼容 `new-api-chat/1` 格式，只恢复明确保存的会话模式，原任务变为只读。临时聊天不保存检查点。

### 3.4 压缩长对话

- 只用 OpenAI 官方的压缩，做法照 Codex。由上游把此前的对话压成一段密文，之后的请求用它代替原文。没有自己写摘要的备用方式。
- 只有走 `/v1/responses` 的 OpenAI 模型支持。其他模型不显示 `/compact`，超过上限时照旧弹出「上下文过长」。
- 三个入口：输入 `/compact`。历史加上新问题超过「上下文上限」时，在回答前自动压缩。上游拒绝过长的请求后，点「压缩后重新发送」。
- 工作任务的工具结果越积越多时，在两轮之间压缩较早的步骤。子任务不压缩。
- 「上下文上限」按字符计算。GPT-5.5 及以上默认 200,000，其他模型默认 120,000，可在「设置 → 模型」逐个修改。

**请求怎么发**

| 请求 | 内容 |
|---|---|
| 压缩 | 请求头带 `x-codex-beta-features: remote_compaction_v2` 和 `session-id`，请求体带 `prompt_cache_key` 和 `instructions`，输入末尾加 `{"type":"compaction_trigger"}`。返回一项 `compaction`，里面是密文 |
| 压缩之后的提问 | 依次是用户原话、这项 `compaction`、之后的对话和新问题，带同样的 `session-id`、`prompt_cache_key` 和 `instructions` |
| 没压缩过的对话 | 以上都不带，照常切换渠道 |

- `session-id` 和 `prompt_cache_key` 是同一个随机编号。New API 按它把会话固定在一个渠道上，默认 1 小时，每次请求续期。换了上游，密文就读不了。
- `instructions` 里要写明记住已确定的事实和用户的要求。不带时，压缩后容易漏掉前面的内容。
- 被当成普通提问，或上游返回 5xx 时，再请求一次。

**压缩什么、保留什么**

- 此前的对话全部压缩。用户说过的话连同图片另外保留，从新到旧最多 64,000 字，上限较小时最多为上限的四分之一。
- 系统提示词、记忆、项目资料和新问题不压缩。「上下文条数」只限制压缩之后的原文。
- 工作任务的计划、结果编号、用户的补充要求和状态不明的操作由任务自己保存，压缩后原样附上。限定只用附件时，项目内容、压缩结果、此前的计划和结果一起清除。
- 结果存在完成压缩的那条回答的 `metadata.custom.compact`，原消息不删除。手动压缩在对话里只留下一行说明。

**什么时候改用原文**

- 换了模型或密钥，超过 50 分钟没有活动，或编辑了压缩之前的问题。这时发送原文，超过上限就重新压缩。
- 上游说密文读不了，或固定的渠道已不可用。这次请求没有执行，页面换回原文再发一次，此后不再用这份结果。
- 自动压缩失败时按原文发送，并在回答下显示原因。能省下的不足上限的十分之一时不压缩。
- 压缩后仍放不下时才弹出「上下文过长」，选择「仍然发送」就不再压缩。排队消息的编辑用同一判断。

压缩请求只转发，不在后端暂存。这期间关掉网页，回来后点「重试」。备份不含压缩结果，导入后按需重新压缩。

代码在 `src/lib/api/compaction.ts` 和 `src/lib/api/responses.ts`（请求格式）、`src/runtime/compact.ts`（执行压缩）、`src/runtime/context.ts`（选范围、替换历史）和 `src/components/layout/use-context-check.ts`（入口）。

### 3.5 工作文件与编程副本

`list_files` 列出本轮授权，`read_file` 按编号、版本和偏移量读取。工作模式用 `write_file` 创建成果或按用户指定的基础版本修订。文件版本只追加，冲突保留两份。编程模式用 `propose_change` 对本轮完整代码附件提出建议，本轮没有代码附件和文件夹时改用 `write_file` 新建。修改写入独立副本，审查序号和基础版本同时匹配才允许决定。每个版本最多 2 MiB，原件、版本与建议合计受账号空间约束。

报告与大纲使用 Markdown，演示稿在单独一行写 `---` 分页。CSV 支持日期、数值、带引号文本和空值。浏览器先预览，再按需生成 DOCX、PPTX 或 XLSX。公式样式字段写入文本，来源为普通文字，不打包远程资源或宏。导出受限时仍可下载编辑稿。代码预览仅组合本任务副本，使用静态白名单、无权限沙箱和文档内 CSP。静态预览不会自动执行代码或测试。

用户限定资料范围后，不执行同一批中已接触被排除资料的旧代码、写入或分工参数。后续按新范围重新生成，恢复任务时沿用限定。撤销限定后可再次使用原授权资料。旧备份中的 `reviewDiff` 仅提供差异审查内容，不恢复附件和目录权限。将 `runOutput` 交给模型继续时，输出按原文处理，保留未发草稿。

仅写回用户选定的目录，遇到磁盘内容变化提示冲突。代码片段通过 `runner.html` 沙箱中的独立 Worker 运行，Python 从同源按需取 Pyodide。片段结果与项目测试分开显示，不能据此断言完整项目已经运行或通过测试。

### 3.6 本机状态与额外请求

- 追问建议、对话摘要、记忆、进度询问默认关闭。站点允许后仍需用户开启。每次主动询问进度单独发出一次请求，仅提供任务阶段、步骤状态和数量，结果仅在当前任务中展示。
- 锁定变化写入原会话元数据后通知同账号页面，复用 assistant-ui 会话列表刷新，保留当前分支和输入草稿。跨页同步已读和记忆删除，避免旧检查点清除新提醒或迟到的提取结果恢复已删记忆。
- 定时检查要求浏览器支持 Web Locks 且页面保持打开。按账号协调多个标签页，重读最新分支和锁定状态。错过的次数只记录，不自动补发。切换账号、关闭页面或浏览器冻结都会影响执行。

## 4. 技术栈

| 部分 | 选择 | 试验时的版本 |
|---|---|---|
| 构建 | Vite + React + TypeScript | Vite 8.4、React 19.3、TypeScript 7.0 |
| 样式 | Tailwind CSS v4 + shadcn | Tailwind 4.3，shadcn 风格 `base-nova` |
| 对话 | assistant-ui | `@assistant-ui/react` 0.15.42、`@assistant-ui/react-markdown` 0.14.29 |
| 本机存储 | assistant-ui 自带适配器 + `idb-keyval` | idb-keyval 6.3.0 |
| 文件解析 | pdfjs-dist、mammoth | 按需加载 |
| 压缩与静态预览 | JSZip、parse5 | 3.10.2、8.1.1，按需加载 |
| 测试 | Vitest + jsdom + Testing Library；端到端用 Playwright | Vitest 5.1 |
| 后端 | Rust、axum、tokio、sqlx（SQLite）、reqwest | 在 `server/`，需要 Rust 1.94 以上 |
| 部署 | Docker 镜像或 Nginx 静态站点 | 镜像里只有后端程序和网页，没有 Node。静态站点由浏览器直连 |

要求 Node.js `>=22.13`。依赖版本写死。

体积基线：现成对话界面加会话列表，首屏 JS 约 400 KB、CSS 约 17 KB（gzip 后）。目标是首屏 JS 不超过 450 KB（gzip 后）。

## 5. 拿什么，写什么

参考 assistant-ui 的本机只读副本（提交 `8c72a53f`，MIT 协议）。

### 5.1 直接拿

**用命令加进项目的组件**（`npx shadcn@latest add @assistant-ui/<名字>`，源码进 `src/components/assistant-ui/elements/`，之后直接改）

| 名字 | 得到什么 |
|---|---|
| `thread` | 整个对话区：欢迎页、输入框、消息、复制、重新生成、编辑、分支切换、滚到底。会连带装上 `attachment`、`reasoning`、`markdown-text` |
| `thread-list` | 会话列表：新建、搜索、按日期分组、重命名、删除 |
| `model-selector` | 模型下拉 |
| `shiki-highlighter` | 代码高亮 |
| `mermaid-diagram` | 流程图 |

**包里自带、直接调用的**

| 来自 | 名字 | 得到什么 |
|---|---|---|
| `@assistant-ui/react` | `useLocalRuntime` | 对话状态、分支、编辑、重新生成、停止 |
| `@assistant-ui/react` | `useRemoteThreadListRuntime` | 多会话 |
| `@assistant-ui/core/react` | `createLocalStorageAdapter` | 会话列表和消息的本机保存。给它一个读写函数就行 |
| `@assistant-ui/core/react` | `createSimpleTitleAdapter` | 用第一条提问当标题，不调用模型 |
| `@assistant-ui/react` | `SimpleImageAttachmentAdapter`、`SimpleTextAttachmentAdapter`、`CompositeAttachmentAdapter` | 图片和文本附件 |

**从克隆里拷文件改的**

| 文件 | 用来做什么 |
|---|---|
| `apps/docs/components/pages/examples/chatgpt.tsx` | 对话区、欢迎页和输入框的设计基准 |
| `apps/docs/components/pages/examples/clone-thread-shell.tsx` | 带侧栏的页面外壳，手机上侧栏是抽屉 |
| `apps/docs/components/pages/examples/use-attachment-src.ts` | 上面两个文件的依赖 |

克隆的 `packages/ui/src/components/react/assistant-ui/elements/` 下还有 `math-block`、`settings-panel`、`prompt-library`、`quota-banner`、`error-state`、`draft-restore` 等组件。使用前先读源码，核对 §9 的界面规范。命令加不上的就直接拷文件，注意拿不带 `.radix` 的那一份。

**文档里有示例、照着改的**

- PDF 附件适配器：`apps/docs/content/docs/guides/attachments.mdx`
- 数学公式：`apps/docs/content/docs/guides/latex.mdx`
- 模型适配器、流式、思考过程：`apps/docs/content/docs/runtimes/custom/local-runtime.mdx`

思考、搜索和任务步骤共用 `thinking.tsx`，它用官方的 `reasoning` 组件。任务界面复用 `agent-plan`、`agent-status.aui`、`task-card`、`message-queue` 和 `approval-card`。成果复用 `artifact-card`、`canvas-split`，代码审查复用 `file-tree` 和 `reviewable-diff`。许可证见[第三方许可](../public/third-party-licenses.txt)。

第三版从 `@assistant-ui/react@0.15.42` 标签复用 21 个元素文件和 `utils/duration.ts`，包括分工列表、来源、提醒、输入菜单、引用、搜索、研究、图表、小工具、定时卡和运行输出。沿用同一套会话列表、历史适配器、消息队列和草稿管理。许可证见[第三方许可](../public/third-party-licenses.txt)。

### 5.2 必须自己写

这些是本站特有的，assistant-ui 里没有。

| 内容 | 规模 |
|---|---|
| 模型适配器：浏览器直接请求 New API，解析流式响应 | 小。骨架里已有约 50 行，要补图片、系统提示词、上下文条数 |
| 登录与密钥（§3.1） | 小 |
| 模型列表、余额、错误归类（§3.2） | 小 |
| 图像工具与图片操作 | 接口声明、编号和参数校验、三路并发、用量、SVG 清理、选区画布和本地转存。复用 assistant-ui Image、按钮行及既有菜单、选择框、弹出框 |
| 后端 | `server/`：网页和公开配置、任务与续取、加密存储、转发、重启恢复 |
| 提交与取回 | `src/lib/api/backend.ts` 提交和续取。`reply-jobs.ts`、`image-jobs.ts` 管理本机的待取记录与锁。`recovery.ts` 在账号层统一取回。`reply-history.ts`、`image-history.ts` 按原消息编号合并 |
| Word 提取文字、图片压缩 | 小 |
| 账户菜单和余额查询 | 小 |
| 助手预设与对话设置 | 小 |
| 导出 Markdown、清空本机记录 | 小 |
| 界面中英文适配 | 本地词表、格式化、缺词与参数校验 |
| 任务执行与恢复 | 协议循环接线、调度预算、进度、权限和本机检查点 |
| 文件与导出 | 版本事务、下载、OOXML 生成、差异计算和预览隔离 |
| 资料与权限 | 来源限定、研究依据校验、目录冲突检测、隔离运行与结果回传 |
| 本机状态 | 账号索引、记忆、页面、用量、提醒、定时调度与跨页协调 |

### 5.3 不能拿的

官方起步模板 `templates/default` 和 `examples/` 里的工程不能整个拿来用。它们是 Next.js 等带服务端的框架，聊天请求先发到自己的服务端路由，再由服务端带着密钥去请求模型。那是一个后端。

我们用的界面组件和模板里的完全相同，区别只有一处：请求由浏览器直接发给 New API。这就是 §5.2 第一行那个模型适配器的作用。

## 6. 目录结构

```text
new-api-chat/
├─ AGENTS.md                  协作规则
├─ CLAUDE.md                  指向 AGENTS.md
├─ LICENSE                    MIT 协议
├─ public/third-party-licenses.txt  第三方代码的版权声明，随站点发布
├─ docs/
│  ├─ PROJECT.md              项目书（本文件）
│  ├─ PLAN.md                 工作计划、任务卡、状态表
│  ├─ design/                 界面参考图
│  ├─ reference/              跑通过的最小骨架和测试写法
│  └─ handoff/                每个任务完成后的交接说明
├─ src/
│  ├─ main.tsx
│  ├─ app/                    组装：App、运行时 Provider
│  ├─ config/                 site.ts、models.ts、assistants.ts
│  ├─ lib/
│  │  ├─ types.ts             共享类型
│  │  ├─ storage.ts           给自带存储适配器用的读写函数
│  │  └─ api/                 New API 客户端
│  ├─ i18n/                   双语词表、偏好和格式化
│  ├─ runtime/                模型适配器、消息格式转换
│  │  └─ tasks/               工作与编程共用执行器、分工、交互、恢复
│  ├─ features/
│  │  ├─ auth/                密钥读取、保存、登录跳转
│  │  ├─ models/              模型选择
│  │  ├─ attachments/         图片压缩、PDF 和 Word 适配器
│  │  ├─ assistants/          助手预设与对话设置
│  │  ├─ account/             账户菜单、余额、个人资料、帮助、退出
│  │  ├─ artifacts/           本机版本、工作区、office/ 导出与 code/ 审查
│  │  └─ export/              导出、备份、导入和清空
│  ├─ components/
│  │  ├─ ui/                  shadcn 基础组件
│  │  ├─ assistant-ui/        从 assistant-ui 拿来改的组件
│  │  └─ layout/              页面外壳
│  └─ styles/
├─ tests/e2e/                 端到端测试
└─ deploy/                    nginx 配置
```

`features` 之间不互相引用，要共享的东西放进 `lib` 或 `config`。

## 7. 模块约定

类型写在 `src/lib/types.ts`，由起步任务落地。要改先找负责人。

```ts
// —— 登录（features/auth）——
export interface OAuthProfile {
  sub: string;             // 授权服务返回的用户 ID
  preferred_username?: string;
  name?: string;
  email?: string;
}
export interface Session {
  apiBase: string;         // 此会话验证过的接口根地址
  apiKey: string;          // 带 sk- 前缀
  accountId: string;       // 有可信 OAuth 用户 ID 时按服务和用户隔离，否则按接口与密钥隔离
  keyId?: string;          // OAuth 模型目录使用接口与密钥的独立摘要
  profile?: OAuthProfile;  // 仅用于展示
}
export interface AuthStore {
  getSession(): Session | null;
  bootstrap(hash?: string): Promise<Session | null>;   // 应用启动时调用一次，逻辑见 §3.1
  signOut(options?: { clearLocalData?: boolean }): Promise<void>;
  redirectToLogin(draft?: string): void;  // 跳之前保存草稿
  takeDraft(): string | null;
  subscribe(listener: () => void): () => void;
}

// —— 接口（lib/api）——
export type ApiErrorKind = "auth" | "quota" | "model" | "rate" | "network" | "server";
export class ApiError extends Error {
  constructor(public kind: ApiErrorKind, message: string, public status?: number) { super(message); }
}
export interface ModelInfo {
  id: string;              // 例如 gpt-6.3-astra
  label: string;           // 例如 GPT-6.3 Astra
  vendor: string;          // 分组用，例如 OpenAI、DeepSeek
  vision: boolean;         // 能否发图片
  reasoning?: boolean;
  web?: boolean;
  images?: boolean;
  tools?: boolean;
}
export type WireContent =
  | string
  | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
export interface WireMessage { role: "system" | "user" | "assistant"; content: WireContent }
export interface ChatRequest {
  model: string;
  messages: WireMessage[];
  temperature?: number;
  /** 新请求都用 Responses，chat 只用于旧版留下的回答和任务。 */
  protocol?: "responses" | "chat";
  effort?: string;
  tool?: "web_search" | "image_generation" | "local";
  signal: AbortSignal;
}
export interface ChatDelta {   // 增量，累计由模型适配器负责
  text?: string;
  reasoning?: string;
  activity?: string;
  source?: { title: string; url: string };
  image?: string;
}
export interface Balance { account?: number; token?: number | "unlimited" }  // 换算后的金额或无限额状态
export interface ApiClient {
  listModels(): Promise<ModelInfo[]>;
  streamChat(request: ChatRequest): AsyncGenerator<ChatDelta, void>;
  getBalance(): Promise<Balance | null>;
}

// —— 对话设置（features/assistants）——
export interface ChatSettings {
  assistantId?: string;
  systemPrompt?: string;
  temperature?: number;
  contextCount?: number;   // 携带最近多少条消息，空表示全部
}
```

几处固定的对接点。起步任务在这些路径放好能用的简单版本，后面的任务直接替换文件内容，这样各条线不用互相等：

| 路径 | 导出 | 谁来完善 | 谁在用 |
|---|---|---|---|
| `src/features/auth/auth-store.ts` | `authStore: AuthStore` | A | 所有人 |
| `src/lib/api/client.ts` | `apiClient: ApiClient` | A | A、D |
| `src/features/models/model-picker.tsx` | `<ModelPicker />` | A | 放在输入框右侧 |
| `src/features/assistants/settings.ts` | `getChatSettings(): ChatSettings` | D | A 的模型适配器发请求时读 |
| `src/features/assistants/assistant-picker.tsx` | `<AssistantPicker section={section} onClose={close} />` | D、L、R | 作为「对话」和「助手」分类的内嵌面板使用 |
| `src/components/layout/settings-context.ts` | `useSettings()` | R | 账户菜单、输入框加号共用设置入口和本页额度查询 |
| `src/features/account/account-menu.tsx` | `<AccountMenu collapsed={sidebarCollapsed} />` | D、H、J、L、O、R | 已登录时固定在桌面侧栏或手机抽屉底部 |
| `src/lib/storage.ts` | `createChatStorage(accountId)` | 起步任务 | 运行时组装 |

助手、系统提示词、温度、上下文条数和默认思考强度按账号保存在 localStorage，从下一次提问生效。临时聊天有独立的思考强度选择。

`ModelInfo` 的名称和厂商由 `src/config/models.ts` 按模型 ID 补充，不采用接口返回的 `owned_by`（常为渠道名，如 `newapi`）。`gpt-` 开头归到 `OpenAI`，`gemini-` 归到 `Gemini`，`deepseek` 归到 `DeepSeek`，允许带 `厂商/` 前缀。其他系列（含 Claude，待适配 Anthropic 接口）不显示在选择器和模型管理中，仍保留在缓存里。用户手动添加或编辑过厂商的模型保留自己的设置。请求使用原始 ID。`visionModels` 为空时所有对话模型默认开启图片输入。有列表时，GPT-4o、GPT-4.1 及更高版本也默认开启。用户可在模型编辑页逐个修改图片能力。

模型目录按账号在 localStorage 中保留全部可对话模型。选择器和模型管理共用过滤设置，默认隐藏 GPT-6.0 以下的版本、`codex-auto-review` 和 `gpt-reserve` 系列。选中模型被过滤后优先选择可见的站点默认模型，其次选择第一个已启用的可见模型。已启用的模型全部被过滤时，提供一键取消过滤的入口。

本机存储：`createLocalStorageAdapter` 的 `prefix` 用 `new-api-chat:<accountId>:`，换账号看不到别人的记录。读写函数用 `idb-keyval`（存进 IndexedDB），不要用 localStorage，带图片的对话会超过它的容量上限。首次保存对话、保存文件或导入备份时调用 `navigator.storage.persist()`，请浏览器不要自动清理，每次打开页面最多申请一次。浏览器可以拒绝，拒绝后照常保存。

## 8. 安全与数据

- API 密钥只保存在浏览器 localStorage，只用于会话绑定的 `apiBase`。有后端时，请求经本站后端转给部署方配置的 New API，后端不落盘、不记日志。自定义根地址直连。切换接口地址时要求用户重新填写 API 密钥。不写进日志，不进 URL 查询参数，不上报。
- 后端只把回答加密暂存在 SQLite，密钥由用户的 API 密钥推导，不落盘。浏览器确认保存后立即删除，生成结束后最长保留 1 小时。浏览器仅在持久会话保存待取编号、归属、生成参数和必要的选区坐标，不保存提问副本、原图或遮罩。用量和取到的结果在同一事务中落库。没收到提交回执时只查原编号，不重发。取回需要本机存储、原密钥和 Web Locks。重新打开页面时自动回到最近一个还有内容待取的对话。用户已开始操作、对话已锁定或归档、提交超过 90 分钟，或其他标签页正在处理时不切换。
- 中间预览图、签名下载地址和直接操作授权不进入历史和备份。对生成或导入的 SVG 过滤脚本、事件、外部引用和动态内容，再按静态图片处理。手动触发重新生成时只读取可验证的参数和当前分支原图。
- OAuth 访问令牌仅在当前页内存中使用，只发往授权时指定的 `oauthBase`。浏览器不保存 ID 令牌或刷新令牌。展示资料暂存在 sessionStorage，刷新时校验本机账号、授权地址和客户端 ID，退出、密钥失效和手动重新登录时清除。
- 页面不加载任何第三方脚本、字体或统计。
- Markdown 不渲染原始 HTML。
- 项目目录保存在账号对应的 IndexedDB 键下，会话通过 assistant-ui 的 `custom.projectId` 关联。发送时只带本轮授权的项目指令和文件，已锁定对话排除项目资料和记忆。删除项目保留对话。导入备份时为项目分配新编号，用户核对并保存后才启用其指令和文件。
- 聊天记录只在本机，按 `accountId` 分开。OAuth 以 API 根地址、授权根地址、客户端 ID 和已验证的用户 ID 共同计算摘要。首次授权将对应密钥的旧记录各复制一次，手动登录保留原件。未验证身份时按接口和密钥隔离。退出时可选清除本机记录。
- OAuth 优先上次手选的密钥，再按纯 GPT、含 GPT、其他可用对话模型选择。模型目录和选择按密钥隔离。「设置 → 账户 → 当前密钥」切换前重新验证，成功后查询一次新额度。默认仅持久保存当前密钥，其他密钥在页面内存中，用户可选择在此设备记住全部。退出登录时清除保存的密钥。
- PIN 仅遮挡内容，不加密本机数据。备份包括锁定对话、页面和记忆，不含 PIN、用量和定时检查。资料库下载和含原件的备份会检查当前密钥，文件名和纯文本另检查疑似旧密钥、授权头和敏感参数。命中时取消导出，保留原始字节和摘要。二进制、压缩或其他编码内容由用户核对。分享生成单个离线 HTML，不在服务器创建链接。
- 当前密钥不得进入日志、全文索引、记忆、用量记录、下载内容、Worker 或沙箱。小工具和运行器只允许脚本，均不授予同源权限。来源列表不加载外站图标。
- 支持整页和控制台内嵌两种方式。跨域嵌入需要在 CSP 的 `frame-ancestors` 中显式允许控制台的源。
- 余额接口有按 IP 的频率限制（原版默认 20 分钟 20 次），校园网多人共用出口 IP 时很容易用完。只在页面加载和用户手动点击时查询，收到 429 时静默处理。
- 自动化测试一律用模拟接口。真实密钥只由负责人在本机浏览器里用。

## 9. 界面规范

界面基于 assistant-ui 官方 ChatGPT 示例，项目和侧栏参照用户提供的截图。外壳采用 `apps/docs/components/pages/examples/clone-thread-shell.tsx`，欢迎页、输入框和对话布局采用同目录的 `chatgpt.tsx`。保留示例的结构、类名、间距、圆角和字号，按需适配中英文、接入本站功能、移除没有能力支撑的按钮。

每次改动都要和 `apps/docs/public/screenshot/examples/chatgpt.png` 并排对照。该图展示深色对话页。欢迎页按源码的 `EmptyState` 核对，本站当前效果见[桌面截图](design/desktop.png)。

### 外壳与导航

- 侧栏宽 260px，桌面宽度达到 1024px 时默认展开，平板默认收为 48px 窄条。沿用 `new-api-chat:sidebar` 记住上次状态。侧栏提供新对话、图像、资料库、工具、项目和最近对话入口。
- 有会话时显示搜索框，按「今天」「昨天」「更早」分组，当前会话高亮。「更多操作」里可以移至项目、重命名、删除，删除前需要确认。
- 宽度小于 768px 时使用左侧抽屉。新建或选择会话后关闭抽屉。已登录用户在侧栏或抽屉底部打开账户菜单。入口和菜单首行优先显示 OAuth 用户名，其次为显示名，缺少资料时显示「我的账户」。第二行只显示用户余额，无法读取时显示「授权登录后可查看余额」。展开账户行可刷新余额，按站点配置显示充值链接。
- 账户菜单按补充截图分组。「个性化」进入「助手」。「个人资料」展示 OAuth 用户名、用户 ID、邮箱、服务、模型、助手和本机对话数。未绑定的邮箱显示「未提供」。「设置」默认进入「通用」。下方为「帮助」和「退出登录」。主题只在设置里切换，不显示升级订阅入口。
- 模型选择器在宽度不小于 768px 时放在输入框右侧、发送键左边，用量环在它左侧。宽度小于 768px 时两者移到顶部中间，与菜单、临时聊天按钮同一行，菜单向下展开，输入框只留加号和发送，临时聊天的退出按钮只显示图标。同一个菜单里选模型和思考强度，按钮显示去掉「GPT-」前缀的模型名，支持推理时在后面显示档位。访客点击同一位置的「选择模型」打开登录弹窗。侧栏顶部显示站点名称（`siteName`，默认 NewChat-ui），输入框下方提示「内容由 AI 生成，可能有误，请核查重要信息。」。右侧栏开关在主区右上角，和临时聊天按钮并排。侧栏在桌面宽 360px，手机全屏。访客显示「登录」。所有访客登录入口都打开同一个登录弹窗，样式参照 ChatGPT 的登录弹窗：居中标题，上方是描边的圆角按钮，文字由 `loginLabel` 配置（默认「使用 New API 登录」），开启 OAuth 时走授权，否则打开 New API 主页；隔着「或」，下方是 API 密钥输入框和「使用 API 密钥登录」。接口地址只在允许修改时显示。「设置 → 账户」的密钥表单默认收起，点「更换 API 密钥」才展开。不加品牌标识或横跨页面的顶栏。

### 设置

桌面使用一个 shadcn 弹窗，左侧分类，右侧内容独立滚动。弹窗最大宽 800px、高 592px。手机全屏显示，点左上角「分类」返回列表，选中后进入详情。加号里的「对话设置」直达「对话」，「选择助手」和「自定义提示词」直达「助手」，后者预选自定义。切换分类保留未保存的模型编辑和对话、助手草稿，关闭弹窗时丢弃草稿。

| 分类 | 内容 |
| --- | --- |
| 通用 | 主题、语言、通知、聊天与工作合并、工作、编程、子智能体、办公导出、运行代码、追问建议、摘要和进度询问等开关。停用模式后保留历史成果 |
| 账户 | 登录状态、OAuth 资料、账户余额和令牌额度、API 密钥更换、接口根地址。令牌无限额时显示「无额度限制」。不回填密钥 |
| 模型 | 默认模型、过滤规则、搜索、分组、添加、移除、编辑与刷新。每个模型的能力在本页编辑，不叠加新弹窗。默认模型和输入框右侧的选择器同步 |
| 对话 | 系统提示词、温度、上下文条数和默认思考强度。点击保存生效 |
| 助手 | 默认助手、内置助手和自定义提示词。和「对话」共用系统提示词 |
| 个性化 | 记忆开关及本机记忆管理 |
| 用量 | 当前账号本机用量估算 |
| 定时检查 | 查看计划、暂停或删除 |
| 数据 | 全部对话 JSON 备份和追加导入、当前对话 Markdown 导出、本机项目及文件管理、确认清空当前账号记录 |
| 关于 | 构建时从 `package.json` 注入版本号，提供项目说明和本地开源许可与第三方声明 |

登录弹窗、设置、模型管理、项目弹窗、资料库、对话与助手面板按需加载。点导入或导出时再加载 JSON 备份模块。回复和思考过程共用按需加载的 Markdown 渲染器，加载期间或加载失败时显示纯文本。中英文冷启动的首屏 JS 各自按文件计算 gzip 体积，上限均为 450 kB。英文首屏还计入词表及其静态依赖，共用文件只计一次。

### 移动端与主题

- 小于 768px 使用全屏设置和左侧抽屉。用浏览器实际可见区域适配软键盘，保留底部安全区 `env(safe-area-inset-bottom)`。键盘压缩高度时限制输入框和预览高度，附件单行横滑。
- 长模型名、项目和资料文件名在控件内部截断或换行，弹出菜单收在屏幕内。代码块和表格分别横向滚动，整页不横滚。触屏常显用户消息复制、编辑、会话更多操作和项目设置。
- 深色主区 `#000000`，输入框和菜单 `#212121`，侧栏 `#181818`，正文 `#ececec`，次要文字 `#afafaf`。浅色主区白色，正文 `#0d0d0d`，次要文字 `#5d5d5d`。两种主题都在 1280 和 390 像素下逐项核对。

### 欢迎页与输入框

- 欢迎页标题「我们从哪里开始？」为 24px，行高 28px，常规字重。项目内显示项目名称。内容最大宽度 768px，输入框下方不放快捷入口。搜索网页、创建图像和本机工具从输入框「+」菜单进入。
- 输入框为单层胶囊，圆角 28px，欢迎页有浅投影，内边距 8px。占位文字「输入问题」。单行起步，随内容增高。右侧按钮直径 36px，空输入时禁用，生成时原位变成停止按钮。第一条消息发出后输入框固定在对话区底部。
- 模型菜单只显示当前模型支持的思考强度，依次为轻度、中、高、极高、Ultra。默认轻度，Ultra 需在模型管理中勾选。不支持推理的模型不显示档位，不传强度。合并时由强度自动进入的工作模式不在输入框显示标签，在模型菜单选轻度即可返回聊天。旧会话手动保存的工作模式在轻度下仍显示标签，点击可退出。选择 Responses 接口时，可通过加号选择网页搜索、图像生成或本机工具。
- 只在开启创建图像后显示可点击的参数标签，显示所选值，自动项省略。支持格式、比例、清晰度、质量和新图张数。GIF 另有帧数和时长。切换模型后暂不支持的值按自动处理，保留原偏好。发送后清除单次目标缩略图。「设置 → 通用 → 生成时预览图像」默认为开启，部署方可以隐藏并停用。
- 左侧加号打开「上传图片和文件」「选择助手」「自定义提示词」「对话设置」。纯文本模型只能上传文件。附件在框内预览、移除，支持拖入和粘贴图片。短屏限制输入区高度，附件横向滚动。
- 欢迎页和对话页共用输入框。切换会话时保留旧草稿，点击后立即输入和提交的文字交给目标会话。新增业务入口收进菜单、设置弹窗或更多操作。右侧栏开关与临时聊天按钮并排。首页不放示例问题、快捷卡片、装饰图标、宣传文案或常驻工具栏。
- 界面默认简体中文，可在设置中切换英文。`src/i18n/` 以中文原文为词条标识，英文词表按需加载。语言偏好按浏览器和站点记忆，用户内容、站点自定义文字、服务端说明和发给模型的文字保持原文。字体栈为 `"Geist Variable", -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`。主区使用示例的白色和黑色背景，深色输入框为 `#212121`。支持跟随系统、浅色和深色。

### 消息与操作

- 按 `chatgpt.tsx` 排版。对话区顶部预留 64px，消息和底部输入区最大宽度 768px，相邻消息间隔 32px。主区深色配色、头像和操作顺序以源码为准。
- 用户消息靠右，气泡最大宽度为消息栏的 70%，圆角 22px，水平内边距 16px，垂直内边距 10px，行高 24px。浅色主题用 `#0d0d0d` 底和白字，深色主题用 `#ececec` 底和深色字。桌面悬停或键盘聚焦时显示复制和编辑，手机常显。编辑时可以移除附件、取消或重新发送。
- 助手消息左对齐，无气泡、无头像。下方提供复制、重新生成和更多操作。「更多 → 导出为 Markdown」与「设置 → 数据」共用导出功能，导出当前分支的完整问答，排除思考过程、系统提示词和其他分支。分支切换放在操作组右侧。没有分享、点赞和点踩。
- 思考过程平时只有一行，生成时显示「思考中」，正文出现后显示「思考过程（n 秒）」，点开可看内容，生成中也能看。普通回答和工作任务用同一个组件。取回的回答不知道实际用时，只显示「思考过程」。取回期间也显示「思考中」，不另外提示后台生成。错误块使用红色细边框和浅色底纹，保留分类提示及重试、切换模型、充值和重新登录入口。上滚后输入框上方出现「滚到底部」，框下保留「内容由 AI 生成，可能有误，请核查重要信息。」。
- 图片保留下载和复制，更多菜单里可以继续修改、重新生成、换比例和本地转存。没有生成参数的旧图片不提供直接重画。缺少必要参考图时说明原因。放大后可框选重画，宽高比误差在 1% 以内时按原尺寸恢复选区外的像素，无法对齐时保留渠道结果。SVG 框选转 PNG，GIF 只取第一帧作参考，不提供框选。
- 输入框、编辑框和已发消息共用附件预览。图片缩略图为 128px 正方形，点击可放大。文档显示扩展名和文件名，处理进度、错误和截断提示保留。仅在输入或编辑时提供移除按钮。

任务与普通回答一样只占一行，说明当前在做什么：思考、搜索、画图或计划里的步骤和完成数量，完成后显示「思考过程（n 秒）」。展开后按先后列出计划、分工、思考、工具结果和来源。「暂停任务」「请 AI 解释进度」和最后收到内容的时间只在有步骤的任务里显示，也收在展开的内容里。停止用输入框的停止按钮。确认卡、已暂停任务的继续按钮、中断后的恢复入口和未完成数量直接显示在外面。桌面端默认在当前任务成功后自动预览第一份成果，已有打开的工作区时保持原状。可在「设置 → 通用」关闭「自动打开成果」。也可手动点击成果打开工作区，桌面右侧分栏，手机全屏。关闭面板后回到原来的聊天位置和草稿。静态预览的文件自身可以有固定宽度，预览框外的界面不应横滚。

### 可选语音入口

站点 `features` 的三项开关默认关闭。开启 `dictation` 后在空输入框中显示麦克风，开启 `readAloud` 后在助手复制按钮旁显示朗读。缺少浏览器支持时隐藏相应入口。开启 `voiceMode` 后空输入框右侧改为禁用的语音模式按钮，提示「暂未开放」。配置示例见[部署指南](DEPLOY.md#可选的语音功能)。

## 10. 验证

自动化测试使用模拟的 New API 实例，覆盖登录片段校验、会话切换、流式输出、附件、模型和异常处理。`npm run check` 包含类型、lint、单元测试及生产构建，校验首屏 JS gzip 不超过 450,000 字节。调度器及启动接线单独计量，gzip 上限 2,000 字节。构建核对 Worker 和 Pyodide 静态文件，并检查搜索、记忆、图表、PDF、右侧栏、页面、离线分享、用量、定时执行、代码运行等按需模块是否误入首屏。`npm run test:browser` 覆盖两个协议、两种语言、1280/390 像素和浅深主题。截图、回归范围与结果见[第三版验收报告](handoff/ACCEPTANCE-v0.3.0.md)，历史结果见[第二版验收报告](handoff/ACCEPTANCE-v0.2.0.md)。具体实例提供的模型、图片能力、余额权限、跨域策略、手机后台和 Office 渲染由部署方在上线前核对。

## 11. 部署

见[部署指南](DEPLOY.md)。发布完整 `dist/`，包括 `widget.html`、`runner.html` 和 `pyodide/`。入口与公开配置及时更新，带哈希的资源可长期缓存。Docker 与自建静态站点均需为两个沙箱分别配置 CSP。开发服务器通过 `scripts/dev-config.ts` 读取 `config.yml`，将本机测试用的 `apiKey` 与公开设置分开。`.env` 仅供 Docker Compose 使用，容器由后端读取公开变量，变量与字段的对照表是 `server/public-env.json`。`server/tests/config-cases.json` 同时约束后端和 `scripts/public-config.ts`，保证两边规则一致。变更 API 根地址时需要重新登录，原服务的令牌与历史不会自动迁移。

## 12. 风险

| 风险 | 应对 |
|---|---|
| assistant-ui 还没到 1.0，接口可能变 | 依赖版本写死；升级单独做、单独测 |
| 余额接口频率限制按 IP 计 | 只在加载和手动点击时查 |
| 用户的令牌设了模型限制、额度上限或 IP 白名单 | 网页对话会受同样限制，错误提示要说清原因 |
| 首屏体积超标 | 高亮、公式、图表、文件解析全部按需加载；收尾任务设体积上限检查 |
| 页面关闭或后台冻结 | 定时检查不保证准时，错过不补跑 |
| 回退旧版 | 先备份。旧版不识别 PIN 锁定，可能直接显示被遮挡的内容 |
| 多个 AI 同时改同一个文件 | 每条线有独占路径，对接点固定在 §7 的表里 |
