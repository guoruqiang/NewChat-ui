# C 内容

进度为待合并。分支 `lane/ui`，接在 B 之后。已与功能线做本机只读联调，未合并分支。

## 做了什么

- Markdown 支持带复制按钮的代码高亮、`$…$`、`$$…$$`、`\(…\)`、`\[…\]` 和 Mermaid 图表。保留代码缩进，支持图表全屏、缩放和拖动。图表加载或绘制失败时可读源码。思考过程也用同一套 Markdown 渲染。
- Markdown 跳过原始 HTML，KaTeX 关闭受信任命令。图表仅作为图片显示，去掉远端字体导入。消息里的外站图片需要用户点击才加载。长公式和代码在各自区域内滚动。
- 支持选择、粘贴和拖拽图片，发送前等比例缩至长边最多 2048 像素，不放大小图。优先用 WebP，已达尺寸要求的 PNG、JPEG 或 WebP 若重编码后更大则保留原图。可以预览、移除、在历史消息中查看和编辑重发。
- 文本模型仍可添加文档，选择器排除图片。粘贴或拖入图片时给出中文说明。先添加图片再换到文本模型会保留草稿，禁用按钮及回车发送，切回或移除图片即可继续。
- 在浏览器提取 TXT、Markdown、代码、CSV、PDF 和 Word（.docx）正文。文本按 UTF-8、带字节序标记的 UTF-16 或兼容 GBK 的 GB18030 读取。PDF 使用本站的工作线程及按需加载的字符映射。空 PDF 提示扫描件改传图片。失败的附件可以单独移除。
- 每个文件正文上限为 60,000 个 Unicode 码点。超限时在发送前给出文件名和说明，正文末尾也标记截断。历史适配器只保存处理后的文字或图片及附件信息，不写入原始 File 对象。

## 拿了哪些现成的，自己写了哪些

- 从 assistant-ui 注册表安装并修改 `shiki-highlighter`、`mermaid-diagram`。保留原有高亮器、流式结束后上色、图表渲染和缩放。注册表的图表组件使用 `beautiful-mermaid`。
- 参考克隆的 `guides/latex.mdx`、`guides/attachments.mdx`。已查看 `math-block`，它接收单个公式，正文需要处理行内公式和代码围栏，因此用 `MarkdownTextPrimitive`、内置的分隔符及金额预处理、remark-math 与 rehype-katex。补充了同一行双美元符号的独立公式显示。
- 复用 `CompositeAttachmentAdapter`、`SimpleImageAttachmentAdapter` 和 `SimpleTextAttachmentAdapter`，以及原生的拖放、粘贴、预览、移除和输入法处理。原生选择器会缓存首次选好模型之前的格式列表，故沿用其 `useComposerAddAttachment`、`openComposerFilePicker` 及会话校验，打开时按当前模型给出可选类型。自己实现了压缩、提取文字、截断、取消、错误提示及模型限制。
- 补充 assistant-ui 来源及文件解析、图表、高亮和公式依赖的版权说明，包括 D 交接中列出的两处参考。没有引入外部运行时脚本或字体。

## 对外提供什么

- `src/features/attachments/adapter.ts` 导出 `createAttachmentAdapter(modelName)`，参数是返回当前模型名的函数。`App` 已接进 `useLocalRuntime`。返回的用户消息在 `attachments[].content` 中保存 `text` 或 `image` 内容块，交给 A 的 `convertMessages` 合并。
- `src/features/attachments/models.ts` 在 A 的配置存在时调用 `getModelInfo(id).vision`。独立界面分支没有该文件，仅为 `site.defaultModel` 开放图片。合入 A 后无需手动切换。
- `npm run test:browser` 构建生产包，检查每个入口及其所有静态依赖的模块清单，再用 Chrome 运行界面和内容测试。可在构建后单跑 `npm run test:ui`、`npm run test:content`。检测到 A 的转换模块后，内容测试会额外断言 API 模拟请求中的图片及文件正文。

## 和任务卡不一致的地方，以及原因

沿用用户指定的分支和目录，未改状态表。任务卡未给出文档上限，选用每份 6 万字符，定义在 `src/features/attachments/limits.ts`。提前在选择附件时处理，便于发送前发现无法读取或截断的情况。

## 没做完或有疑问的地方

- 仅运行 `lane/ui` 时使用 T0 的登录、模型选择与文本请求实现。要验证完整发送附件、按模型表判定图片支持、账户和助手，请使用合入 A、D 后的版本。功能线文件及共享类型未在本卡修改。
- 没有调用线上服务。真实令牌、真实模型的图片能力、跨域控制台 iframe、手机实机、非 Chrome 浏览器和生产站点资源配置未验证。上线时需连同 `assets` 目录部署 PDF 的 `.mjs` 工作线程、`.bcmap` 映射和 KaTeX 字体。
- 扫描件不做 OCR。动图压缩为静态帧。图表限注册表组件支持的 Mermaid 语法，超过 30,000 字符或 500 行时显示源码。Word 只取文字，不还原版式。6 万字符是文件上限，实际可用上下文由模型决定。
- Vite 会提示部分未压缩文件超过 500 KB，以及 Shiki 的 Oniguruma 引擎已被延迟加载的 react-shiki 模块引用。已验证入口静态依赖不含 KaTeX、Shiki、react-shiki、beautiful-mermaid、pdfjs-dist 或 mammoth。

## 动了独占路径以外的哪些文件

按界面线分工修改 `package.json`、`package-lock.json`、`THIRD_PARTY_NOTICES.md` 和 `src/app/`，用于固定依赖、登记来源、接入附件及验收构建。修改了同属界面线 B 的 `src/components/assistant-ui/elements/thread.aui.tsx`，挂接附件选择按钮、发送限制及编辑时的附件列表。其余为 C 的独占路径和本交接说明。

## 怎么验证

1. 本机使用 Node 24.11.1、npm 11.11.1。`pdfjs-dist` 当前版本要求 Node 至少 22.13。已从锁文件执行 `npm ci`。`npm run check` 通过类型检查、lint、9 个测试文件共 44 项单测和生产构建，未跳过。Vite 报告界面分支首屏 JS gzip 为 425.85 KB。
2. `npm run test:browser` 通过模块清单检查、9 项界面和 8 项内容测试。Windows 默认使用本机 Chrome。测试用临时浏览器上下文和模拟接口，文件样本在本机生成。覆盖实际多页 PDF、缺少内嵌字符表的中文 PDF、空 PDF、中文 Word、损坏 Word、代码、CSV、截断、图片缩放与历史恢复、模型切换、长内容、四种公式、图表、代码高亮和脚本拦截。密码保护与取消解析用模拟 PDF 任务验证。另将内容用例指向本机开发服务器，适配开发环境模块文件名后 8 项全部通过。
3. 额外从 Git 只读载入功能线代码和测试进行联调，未切换、合并或写入对方工作目录。临时加载器单独使用无缓存测试环境，两线共 21 个文件、135 项单测及 17 项浏览器测试通过。联合构建首屏 JS gzip 为 436.81 KB。模拟请求确认包含中文文档、代码及 `image_url`，从历史中移除图片并编辑重发后请求不再含图。临时联调工具不随代码提交，合并后直接用上述两个 npm 命令复验。
4. 手动联调时按 `docs/handoff/T0.md` 仅在本机浏览器登录。选支持图片的模型，拖入大图、粘贴小图并预览。切换到纯文本模型检查提示，切回后发送并刷新查看历史。用空 PDF、长文档和普通 docx 检查提示及提取。让模型输出四种公式、代码和流程图，检查复制、放大及手机深色显示。真实调用会计费。
