# W 文献原件直读

分支 `task/T-files-storage`，沿用 T 的工作目录。当前版本可以识别扫描件并管理资料。**两个协议尚未接入 PDF 原件，`nativeFilesWired = false`。** 即使用户打开「直接读取 PDF」，有文字层的 PDF 仍按之前的方式发送文字。请在完成下文的协议接入和模拟测试后再启用直读。

## 做了什么

- 「设置 → 模型 → 编辑模型」增加独立的 PDF 开关。初值取 `model.pdf ?? site.pdfModels.has(id)`，默认关闭。手动保存后按账号保留布尔值。直读也要求模型具有图片能力。项目常驻资料只发文字。临时聊天、缺少原件的备份和已删除原件的文档不发送 PDF。
- 新增 `pdfModels`、`maxPdfMB`、`maxPdfPages`、`maxScanPages`，默认分别为 `[]`、10、50、10。开发变量和部署说明见 [DEPLOY.md](../DEPLOY.md)。单件直读按原件字节和页数检查，恰好达到上限仍可直读。旧版 T 有原件但无页数，首次准备该次请求时用 PDF.js 取页数。
- 单次提问沿用上传合计上限 `maxQuestionMB`，默认 50 MB。扫描件按原件大小和压缩页合计大小中较大者计入，并行多选在提交时再次核对。另用同一上限控制**整轮原件**，每份按 `4 × ceil(原件字节数 / 3)` 计算，包含上下文中的 PDF，每次引用均计入。先给新消息分配额度，放不下的旧文献改用正文。同一原件在一次请求内只编码一次。这个上限不包含其他消息、JSON 包装或工具参数，反向代理仍有可能返回 413。
- 完全没有文字层的 PDF 优先直读。不能直读且支持图片时按页顺序渲染，长边 1600 像素，经已有 `compressImage` 压缩。发送前显示「这是扫描件，将按图片识别前 N 页」，一组页面前附一次文件名。无视觉能力时保留原提示。仅扫描空白页时不发送。普通文字附件继续使用 assistant-ui 的文件名包装。
- 原有的「添加到对话」可复用原件和处理结果。资料库按「全部 / 上传 / 生成」筛选，整份扫描件只列一次。提供保存生成图的函数供 V 接入。
- 附件和项目文件保留可选 `info`。其中 `pages` 是总页数，`scanned` 标明是否整份没有文字层，`scanPages` 是已转图片的页数，`scanBytes` 记录压缩后大小，`reason` 是超出直读上限的原因，`percent` 为截取比例。旧数据没有这些字段时照常打开。
- 每个文档最多保留 60,000 个 Unicode 码点。PDF 按保留正文所读到的页数除以总页数，显示「已截取前 30%（前 12/40 页）」，最后一页可能只保留部分文字。Word 按保留码点数除以提取全文码点数。纯文本按保留前缀所占原始字节除以文件字节数，排除为判断截断而多读的字节，处理 UTF-8、带 BOM 的 UTF-16 和 GB18030。百分比向下保留两位小数。
- 原件仍是 IndexedDB 的 `keyval-store/keyval` 中 `new-api-chat:<accountId>:file:<fileId>` 下的 Blob。PDF Base64 仅在发请求时临时组装。消息中只保存引用、说明和提取的文字。压缩的扫描页另存于同账号的 `scans:<remoteId>`，按附件编号分组存 Blob，与对话同事务写入、删除。读取历史时恢复图片块，默认备份也含这些处理后的页图。原始 PDF 仍须勾选「包含原始文件」。

## 拿了哪些现成的，自己写了哪些

沿用 assistant-ui 的组合附件适配器、文字包装、`getFileDataURL`、消息和会话适配器，以及 T 的文件目录、SHA-256 去重、资料库和备份。PDF.js 工作线程、字符映射、CCITT/JBIG2 和 JPEG 2000 解码资源从本站按需加载。新增扫描件渲染、容量复核、文档说明、异步文件转换、回退判断和来源筛选。没有复制外部组件、添加依赖或修改构建上限。

## 对外提供什么

### 1. 模型适配器与类型

`src/runtime/convert-messages.ts` 保留原同步函数。新增异步函数的返回类型为 `PreparedMessage[]`，其内容为 `WireContent<true>`。目前只有测试传 `wired: true`。接入时需要同时完成以下改动。

1. 在 `src/lib/types.ts` 将 `WireMessage.content` 从 `WireContent` 改为 `WireContent<true>`，或将 `WireContent` 的泛型默认值调为 `true`。W 暂时把默认值保留为 `false`，以兼容现有 Responses 的非文字分支。
2. 在 `src/runtime/model-adapter.ts` 将 `convertMessages` 的导入换成 `prepareMessages`，将 `const history = convertMessages(messages, settings)` 换为下面两行，保留后面的项目文字插入、图片检查和搜索上下文生成。

```ts
const history = await prepareMessages(messages, settings, { model, signal: abortSignal })
if (abortSignal.aborted || session !== getSession()) return
```

3. 两个协议都支持下述转换并接好回退后，才将 `nativeFilesWired` 改为 `true`。调用方使用默认开关。不要把 `PreparedMessage` 写回历史，也不要把它发到搜索接口。

### 2. 协议层只取发送字段

内部文件块是 `{ type: "file", file: { filename, file_data }, fallback: string }`。其中 `file_data` 已包含 `data:application/pdf;base64,` 前缀。`fallback` 仅供本机重发，原件请求不得同时包含提取文字。

在 `src/lib/api/responses.ts` 的 `baseBody` 中，把文件分支放在原图片分支前。

```ts
part.type === "text" ? { type: "input_text", text: part.text } :
part.type === "file" ? { type: "input_file", filename: part.file.filename, file_data: part.file.file_data } :
  { type: "input_image", image_url: part.image_url.url }
```

在 `src/lib/api/chat-completions.ts` 的 `streamChatCompletions` 中，将 `const messages: object[] = [...options.messages]` 换成显式映射。保留后面每轮追加工具结果的逻辑。

```ts
const messages: object[] = options.messages.map(({ role, content }) => ({
  role,
  content: typeof content === "string" ? content : content.map(part =>
    part.type === "file" ? { type: "file", file: part.file } : part),
}))
```

### 3. 首轮重发一次

建议在 `src/lib/api/client.ts` 的 `streamChat` 内抽出分派两个协议的生成器 `run(request)`。两协议只在首轮对话 POST 被 HTTP 拒绝时允许重试。可在传给协议的 `post` 包装里记录首次成功收到响应，进入 SSE/JSON 解析后即禁止重发。不要捕获搜索、工具执行、续答和流中途错误来重放。

从 `@/runtime/convert-messages` 导入 `hasFiles`、`withoutFiles`、`pdfFallback`、`disablePdf`。下面的 `firstPostRejected` 仅指第一次对话 POST 在返回 Response 之前抛出的 HTTP 错误。沿用原有会话、取消及异常处理。

```ts
try {
  yield* run(options)
} catch (error) {
  const decision = pdfFallback(error, hasFiles(options.messages), !firstPostRejected)
  if (!decision.retry || signal.aborted || session !== authStore.getSession()) throw error
  const messages = withoutFiles(options.messages)
  yield* run({ ...options, messages })
  if (signal.aborted || session !== authStore.getSession()) return
  if (decision.disable) disablePdf(options.model, session)
  yield { activity: decision.notice }
}
```

- `pdfFallback(error, sentFiles, streaming = false)` 是纯函数。400、415 返回允许重发和成功后关开关的决定，文案为「该模型不支持直接读取 PDF，已改用提取的文字」。413 重发成功后保留开关，文案为「请求体积过大，已改用提取的文字」。无文件、已开始输出、登录、余额、模型权限和其余错误均不回退。第二次失败应交给原错误处理，不能递归重试。
- `withoutFiles` 将每个文件块还原为一个 `text` 块，保留其余图片、文字、系统指令和项目资料。整份扫描件没有可提取的正文，文本备用只说明缺少可读页面。要让被拒绝的扫描件改走图片，负责人可在适配器保留原始消息的地方，给请求层传入一个按需重建消息的回调。回调调用 `prepareMessages(messages, settings, { model, signal: abortSignal, forceImages: true })` 并按原顺序补回项目内容。只重试一次，提示中应区分扫描页和普通正文。
- 合并后需补两种协议的请求体、重发成功和失败、流中断不重放、工具续答、切换账号、取消与扫描件回退的模拟测试。把 `documents.spec.ts` 中验证「接入前只发文字」的用例改为验证正式协议，保留禁用直读时的文字断言。

### 4. V 生成图入口

```ts
const { saveGeneratedImage } = await import("@/lib/files")
const fileId = await saveGeneratedImage(blob, filename, remoteId, session.accountId)
```

第四个参数可省略，默认取当前账号。传入 PNG、JPEG 或 WebP Blob 和已初始化的持久对话 `remoteId`，临时聊天不要调用。按账号去重、检查单件和本机容量，目录的 `origin` 为 `generated`，同内容曾上传也只计一份。使用 `threads` 和 `generatedThreads` 保留生成结果的所属对话，删除后按剩余引用清理。旧目录无 `origin` 按 `upload` 展示。带原件备份保留 `origin` 和关联会话的备份序号，导入后重建新编号。

资料库仍会扫描助手消息里的图片。V 接入时请把返回的 `fileId` 附在对应的助手 image 内容块上，资料库现有 `preview` 会按该编号合并原件和消息预览。没有编号的旧图片继续单列。后续还应让备份的 `parts` 校验并保留助手图片的可选编号，在导入时按原件映射重建，否则恢复后预览可能重复。不要按文件名去重。

## 和任务卡不一致的地方，以及原因

按补充说明执行。沿用既有分支和「添加到对话」按钮。当前协议、模型适配器和 V 的实际生图调用均留给合并后接入。未开启直读时扫描件已能通过现有图片通道发送。

## 没做完或有疑问的地方

- 未访问真实渠道，未验证其 PDF 支持、代理请求体上限或真实 HTTP 回退。当前单元测试覆盖异步文件转换和决策，浏览器只验证已接入的文字、扫描页图片和交互。
- 尚未逐页识别混合 PDF。只要文档能提取文字，按文字文档处理，非直读场景中不为其中的纯图片页单独补图。未实测实体手机、其他浏览器、超大扫描集或各类复杂编码。已测试普通图片与 CCITT 黑白扫描样本，未验证 JPEG 2000、JBIG2 和生产 CSP 对 WebAssembly 的限制。
- 生成图入口和来源筛选已验证，未与 V 的实际调用联调。生成图备份单测中模拟了读取 Blob，原因是测试环境的 IndexedDB 克隆会丢失 jsdom Blob 原型。上传原件实际读写、备份和恢复由 Chrome 套件验证。

## 动了独占路径以外的哪些文件

- 按任务要求追加 `src/lib/types.ts`、站点和开发配置、部署文档、Playwright 的 UI 测试列表。依补充说明将 `tests/e2e/content.spec.ts` 的空 PDF 场景改为先选不支持图片的模型。
- 经负责人确认，仅在 `tests/e2e/tools.spec.ts` 修正 U 移除首页快捷入口后失效的定位，改走「+」菜单，手机侧栏按站点名查找。合并 V 时注意同文件冲突。未改工具逻辑和接口模拟公共文件。

## 待负责人同步

- `PLAN.md` 补 W 完成状态、独占范围及后续任务，包括两种协议接入、失败重发、V 的生成图编号与混合 PDF 页级识别。
- `PROJECT.md` 补模型能力初值、原件直读条件和传输范围、预算、扫描件和截取比例规则、IndexedDB 扫描页与生成来源字段、备份兼容、协议映射和重试边界。接入前保留有文字层的 PDF 只发文字的说明。
- 部署时检查 PDF.js 解码资源是否完整，核对 `THIRD_PARTY_NOTICES.md` 是否需补充现有 pdfjs-dist 自带的 JBIG2 和 OpenJPEG 解码资源说明。

## 怎么验证

- 在本目录运行 `npm run check`，含类型、lint、329 个单元测试和生产构建。首屏 JS gzip 为 395.03 kB，原上限为 450 kB。
- 在本目录运行 `npm run test:browser`，Chrome 使用本机预览与模拟接口，118 条全部通过。已将桌面和手机截图与 assistant-ui 的 ChatGPT 示例并排检查。
- 手动复验可在两个对话接口下分别开启「直接读取 PDF」，选择两份不同文件名的短文献和一份超过页数上限的文献。当前版本的请求只含每份各自的正文，刷新后仍可见超限原因。切到支持图片的模型，添加无文字层的 PDF，核对识别页数，发送后在资料库点「添加到对话」再次使用。
