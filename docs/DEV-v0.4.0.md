# v0.4.0 开发详细文档

实际接线、验证结果及与设计稿的差异见[验收报告](handoff/ACCEPTANCE-v0.4.0.md)。

本文给出[第四版计划](PLAN-v0.4.0.md)各任务卡的实现方案：改哪些文件、数据怎么存、怎么接线、测什么。动手前先读 [AGENTS.md](../AGENTS.md)、[PROJECT.md](PROJECT.md) §3 和 [BC 的交接说明](handoff/BC.md)。

行号以 `4c532b8`（v0.3.3）为准，改动后以函数名为准。写法、开关和测试约定沿用 [DEV-v0.3.0.md §0](DEV-v0.3.0.md#0-通用约定)，浏览器测试的新文件要加进 `tests/e2e/playwright.config.ts` 的 `ui` 项目。

标 ✅ 的代码已从本文提取运行，并通过严格类型检查。用到画布的在 Chrome 中运行，其余在 Node 25.8 和 jsdom 中运行。其余是接线示意，未运行。

## 0. 全局设计

### 0.1 三条路径

| 路径 | 什么时候走 | 入口 |
|---|---|---|
| 普通聊天 | 没有勾选 | `streamChat` → `createToolRun`，最多 4 轮 |
| 生图 Agent | 勾选「创建图像」 | `runTask`，`preset: "image"`，最多 24 轮 |
| 直发 | 点图片下方的按钮 | `client.ts` 中的 `options.imageTask` 分支，不请求对话模型 |

三条路径最后都调用 `requestImage`。格式、清理、超时和用量只在这里处理一次。图片中继默认开启，也只在这一处接入，见 [BV](#bv-图片中继)。

### 0.2 新增文件

| 文件 | 内容 |
|---|---|
| `src/lib/image-data.ts` | 图片地址的正则、生图工具名、图片参数的读写 |
| `src/lib/image-options.ts` | 模型能力、比例与尺寸表、参数合并 |
| `src/lib/svg.ts` | SVG 清理 |
| `src/lib/image-canvas.ts` | 用画布转成 PNG / JPEG / WebP，可限制边长。框选重画后还原选区外的画面 |
| `src/runtime/image-refs.ts` | 给当前分支的图片编号 |
| `src/components/assistant-ui/elements/image-options.tsx` | 参数面板，按需加载 |
| `src/i18n/en-more.ts` | 首屏用不到的英文词条 |
| `src/lib/api/relay.ts`、`src/lib/image-jobs.ts` | 中继的浏览器端，未完成图片的本机记录 |
| `scripts/image-relay.ts`、`deploy/start.mjs` | 中继服务和容器入口 |

### 0.3 共用类型

放在 `src/lib/types.ts`：

```ts
export type Preset = "research" | "image"
export type ImageFormat = "png" | "jpeg" | "webp" | "svg" | "gif"
/** 用户在面板里选定的值。没有的字段表示自动。 */
export type ImageOptions = {
  format?: ImageFormat; ratio?: string; resolution?: string; quality?: string; count?: number
}
/** 随图片保存，供改图、重新生成和重试使用。refs 是本分支的图片编号。 */
export type ImageMeta = {
  prompt: string; model: string; format?: ImageFormat; size?: string; quality?: string; background?: string; refs?: string[]
}
```

`ImageMeta` 存在图片消息块的 `providerMetadata.newchat` 中。已确认 `fromThreadMessageLike` 和本机历史读取都会保留它。备份会丢掉它，要在 BP 里加白名单。`prompt` 写入前经过 `clean()` 脱敏。

### 0.4 接口事实

来自 OpenAI 官方 SDK 类型定义和 New API 源码：

| 项目 | 规则 |
|---|---|
| `output_format` | `png`、`webp`、`jpeg`、`gif`、`svg`，默认 `png` |
| `svg` | `{ model, reasoning? }`。账号可选编写模型时必须带 `svg.model`，不可选时必须省略整个对象 |
| SVG 限制 | `n` 必须为 1，不支持流式、中间图和 `output_compression` |
| SVG 用量 | 单独放在 `svg_usage`，带 `model` |
| GIF 限制 | `frame_count` 为 2 到 16，默认 9。`frame_duration_ms` 默认 200，取整到 10。不支持流式、中间图、遮罩和压缩率 |
| 尺寸 | 宽高为 16 的倍数，最长 3840，宽高比 1:3 到 3:1，总像素 655360 到 8294400 |
| 质量 | `low`、`medium`、`high`。2.5 和 2.6 另有 `xhigh`、`max` |
| 参考图 | 最多 16 张，PNG / WebP / JPEG，每张小于 50 MB |
| 表单里的 `svg` | 展开为 `svg[model]` |
| New API 转发 | `output_format` 在检查过的 rc.40 至 rc.53 中都会转发。JSON 请求里的 `svg` 从 `v1.0.0-rc.49` 起转发。`main` 分支的改图表单原样转发所有文字字段，接受 `image` 和 `image[]` |

---

## BX 修复已知问题

**独占路径**　补丁涉及的 22 个文件，以 `git apply --stat docs/reference/verified-known-bugs.patch` 列出的为准。

### 怎么用

在 `alpha` 上直接应用，之后按正常流程自查和写交接说明：

```sh
git apply --check docs/reference/verified-known-bugs.patch
git apply docs/reference/verified-known-bugs.patch
npm run check
```

补丁基于 `c0a6cfc` 的代码 ✅。排在 BP 之前，否则 BP、BQ 改过同一处后要手动合并。

### 每一项的原因和改法

| 问题 | 原因 | 改法 |
|---|---|---|
| 备份导不回来 | 文件名整段命中密钥规则，扩展名也被隐藏，导入时认不出类型 | `redact.ts` 新增 `redactName`，保留扩展名。隐藏后重名的加序号。只用于有已知扩展名的名称，其他仍整段隐藏 |
| 旧标签页覆盖置顶、锁定、项目 | `updateCustom` 会写回整个元数据，旧标签页手里是旧值 | `createChatStorage` 记住本页持有的值，写入时只改本页动过的字段。所有调用处都不用改 |
| 清除 PIN 漏掉别处新锁的对话 | 只处理本页已知的会话 | 先 `threads.reload()` 再解锁 |
| 恢复后重复生图 | `driver.ts` 不复用限定范围之前的调用 | 生图和改图允许复用。参数由限定后的模型重新写出，结果只有编号，不会带回已撤回的资料 |
| 打印露出密钥 | 只在解析前脱敏，字符实体在解析时才还原 | 把 `offline.ts` 的做法提成 `src/runtime/redact-tree.ts`，打印也在解析后再脱敏一次 |
| 页面编辑器丢输入 | 写入期间的手稿不算「未保存」，被其他操作的结果盖掉 | `usePages` 改为按最新视图合并。他页删除时保留正在写的文字并提示 |
| 误清未读 | 新回答没写进本机时，存储和旧标签页都是旧内容，比较结果相同 | 未读另存回答编号 `unread-answers`，看到这条回答才清除。原来的键不变，旧版能读 |
| 选中的文字消失 | 首次回答出现后才加载 Markdown 渲染器，加载完替换了整段文字 | 提问后就开始加载 |
| 回退 v0.2 后续问多出工具 | 运行结果的续问和普通提问算出同一个范围摘要 | `scopeOf` 加入 `runOutput` 和 `reviewDiff`，旧版核对不上就拒绝恢复 |

### 要注意的地方

- 元数据的读取和写入之间没有跨标签页的锁，两个标签页恰好同时写仍可能丢一次。要完全避免得加 Web Locks，本卡不做。
- 误清未读只处理成功的回答。失败的回答不一定进入历史，仍按原来的方式核对。
- 升级后，升级前中断的「运行结果续问」和「审查补丁」不能再恢复，会提示范围已变化。普通任务不受影响。
- 英文首屏增加约 440 字节，还剩约 250 字节。开启记忆的用户在首页会另外加载约 545 字节（v0.3.0 验收时的数字），构建检查不统计，相加后会超出约 300 字节，不影响功能和打包。BX 可以单独发布，介意这一点时再先做 BP 的第零步。BP 会新增英文词条，超限会让打包报错，所以第零步在 BP 里必须先做。

### 已经验证的

在副本里应用同一份补丁后：类型检查、lint 通过，1323 项单元测试通过，Node 24.24.0 打包通过。新增的 8 项单元测试在旧代码上全部失败。跨标签页清除 PIN 的浏览器测试，旧代码失败，新代码通过。

全量浏览器测试 536 项，534 项通过。另外 2 项是副本缺少 PDF 资源造成的，补齐后单独重跑通过。重名加序号是全量之后补的，只重跑了相关单元测试。

选区消失的原因靠记录节点变化确认：旧代码 24 轮里失败 12 轮，每次都是整段文字被替换。改后 24 轮全部成功。

---

## BP 图像接口基础与 SVG

**独占路径**　`src/lib/api/{images,tools,client}.ts`、新增 `src/lib/{image-data,image-options,svg,image-canvas}.ts`、`src/lib/types.ts`、`src/lib/files.ts`、`src/features/{export/backup,share/offline,pages/index,usage/store}.ts(x)`、`src/config/site.ts`、`scripts/{probe.mjs,public-env.ts}`、配置示例。

### 第零步：给首屏腾空间

Node 24.24.0 下，应用 BX 后英文首屏为 449746 字节，上限 450000 字节，只剩 254 字节。英文词表整份计入首屏，第四版一加词条就会超限，所以先做这一步。

- 把只被按需模块使用的英文词条移到 `src/i18n/en-more.ts`。按源码引用统计，1060 条中有 652 条属于这一类，单独压缩估算可减少约 14 kB，实际以打包结果为准。另有 14 条没有找到引用，留在原处。
- `index.ts` 的 `apply()` 加载 `en.ts` 后先渲染，再加载 `en-more.ts` 并合并，完成后通知 `listeners`。按需模块在此之前打开时会短暂显示中文。要避免的话，在打开设置、资料库等入口的 `import()` 里一起等待它。
- `scripts/verify-build.ts` 的 `features` 加入 `i18n/en-more.ts`，防止回到首屏。`index.test.ts` 改为合并两份后检查有无遗漏。
- 中文词表不受影响。以后新增词条按使用位置放进对应的文件。

### 第一步：真实渠道验证

`scripts/probe.mjs` 新增 `svg` 动作，由负责人运行。执行者不读 `config.yml`。

1. 沿用现有的登记和 40 次上限，最多发 2 次：生成一张简单图标的 SVG，再以它的 PNG 版本改图并要求输出 SVG。
2. 脚本运行在 Node 中，用已有的开发依赖 `jsdom` 提供 `DOMParser` 和 `XMLSerializer`。
3. 只打印状态码、脱敏后的错误说明、返回内容是否以 `<svg` 或 `<?xml` 开头。
4. 结论写进 `docs/handoff/BP.md`。改图不支持 SVG 时，BR 中改 SVG 只输出 PNG，并在工具说明和界面上写明。

验证未通过也可以继续开发，SVG 的错误会原样显示。

### 第二步：格式与参数

`src/lib/image-options.ts` ✅：

```ts
export const ratios = ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"]
export const resolutions = ["1K", "2K", "4K"]
// 均为 16 的倍数，边长和总像素在官方限制内，比例误差小于 1%。
const landscape: Record<string, string[]> = {
  "1:1": ["1024x1024", "2048x2048", "2880x2880"],
  "3:2": ["1536x1024", "2496x1664", "3520x2352"],
  "4:3": ["1440x1088", "2352x1760", "3312x2480"],
  "16:9": ["1664x928", "2720x1536", "3840x2160"],
  "21:9": ["1920x816", "3120x1344", "3840x1648"],
}

export function sizeOf(ratio: string, resolution = "1K"): string {
  const tier = resolutions.indexOf(resolution)
  if (landscape[ratio]) return landscape[ratio][tier]
  return landscape[ratio.split(":").reverse().join(":")][tier].split("x").reverse().join("x")
}

// 用户选定的比例和清晰度优先。只选清晰度时沿用模型给出的比例。
export function mergeSize(size: string | undefined, choice: { ratio?: string; resolution?: string }) {
  if (!choice.ratio && !choice.resolution) return size
  const own = ratios.flatMap(ratio => resolutions.map(resolution => ({ ratio, resolution })))
    .find(item => sizeOf(item.ratio, item.resolution) === size)
  const ratio = choice.ratio ?? own?.ratio
  return ratio ? sizeOf(ratio, choice.resolution ?? own?.resolution) : size
}

// 模型可能是渠道自定义的别名。认不出版本时允许选 SVG，由接口报错，尺寸和质量只给通用值。
export function imageAbility(model: string) {
  const match = /(?:^|[/_-])gpt-image-(\d+)(?:\.(\d+))?(?=$|[-./_ ])/i.exec(model)
  const version = match ? Number(match[1]) * 100 + Number(match[2] ?? 0) : undefined
  return {
    vector: version === undefined || version >= 206,
    extended: version !== undefined && version >= 205,
    custom: version !== undefined && version >= 200,
  }
}
```

`src/lib/api/images.ts`：

1. `ImageTask` 改为 `{ prompt; images?: string[]; mask?: Blob; size?; quality?; background?; format?; count? }`。`imageEdit` 改名为 `imageTask`，类型同上。
2. `generate_image` 增加 `format`，可选值为 `png`、`jpeg`、`webp`，`vector` 为真时加 `svg`。说明写「仅当用户要求 SVG、矢量图或指定格式时填写」。工具说明再加一句「用户要 SVG 图片时用本工具，不要自己写 SVG 代码」，普通聊天也因此生效（E15）。
3. `size` 的可选值按能力给。`custom` 为真时是 `auto` 加 8 种比例的 1K 和 2K，否则保持现有 4 种。4K 只能由用户在面板里选。
4. 请求体在模型给出格式时才带 `output_format`，否则不带，保证与 v0.3.3 一致。格式为 `svg` 且 `site.svgModel` 非空时带 `svg: { model }`，改图表单用 `svg[model]`。
5. `jpeg` 与 `transparent` 同时出现时按参数错误交回模型。

### 第三步：接收 SVG

`localImage` 按内容判断类型，不按请求的格式判断。识别顺序为 PNG、JPEG、WebP、GIF，最后尝试 SVG。实际类型与请求不同时照常显示图片，并附一条说明「渠道返回了 PNG，未返回 SVG。」。

`src/lib/svg.ts` ✅：

```ts
// 图片只通过 <img> 显示，浏览器本来就不运行其中的脚本。清理是为了下载后单独打开也安全。
const local = "\\s*[\"']?\\s*(?:#|data:image\\/(?:png|jpeg|webp);base64,)"
const external = new RegExp("@import|url\\((?!" + local + ")", "i")
const localHref = new RegExp("^" + local, "i")

export function cleanSvg(text: string) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml")
  const root = doc.documentElement
  if (root.localName !== "svg" || doc.querySelector("parsererror")) throw new Error("图像格式无效。")
  for (const node of [...doc.childNodes]) if (node !== root) node.remove()
  for (const node of [...root.querySelectorAll("*")]) {
    if (/^(?:script|foreignObject|iframe|object|embed)$/i.test(node.localName) ||
        node.localName === "style" && external.test(node.textContent ?? "") ||
        /^(?:set|animate)/i.test(node.localName) && /href|^on/i.test(node.getAttribute("attributeName") ?? "")) node.remove()
  }
  for (const node of [root, ...root.querySelectorAll("*")]) {
    for (const { name, value, localName } of [...node.attributes]) {
      if (/^on/i.test(localName) || external.test(value) || localName === "href" && !localHref.test(value)) node.removeAttribute(name)
    }
  }
  // 缺少宽高时浏览器按 300×150 显示，用 viewBox 补上。
  const box = root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number)
  if (box?.length === 4 && box[2] > 0 && box[3] > 0 &&
      ["width", "height"].some(name => /^(?:|auto|.*%)$/i.test(root.getAttribute(name)?.trim() ?? ""))) {
    root.setAttribute("width", String(box[2]))
    root.setAttribute("height", String(box[3]))
  }
  return new XMLSerializer().serializeToString(root)
}
```

- 接口返回的 Base64 先按 UTF-8 解码，清理后再编码成 `data:image/svg+xml;base64,…`。不能直接把 `atob` 的结果当文字，中文会乱码。
- **始终用 `<img>` 显示**，不要把 SVG 标记插进页面。
- 部署用的 CSP 已允许 `img-src data:`，不用改。

### 第四步：放开只认位图的地方

`src/lib/image-data.ts` 导出两条正则：`rasterImage` 只认 PNG / JPEG / WebP，用于上传和遮罩；`savedImage` 另加 GIF 和 SVG，用于显示和保存。

| 位置 | 改法 |
|---|---|
| `src/runtime/model-adapter.ts:53` | 用 `savedImage` |
| `src/lib/api/images.ts:69`（`branchImage`） | 用 `savedImage` |
| `src/lib/api/images.ts:74`（`editBody`） | 改为接收 `Blob[]`。调用前把 SVG 和 GIF 转成 PNG |
| `src/features/export/backup.ts:48` | 用 `savedImage`。SVG 再过一遍 `cleanSvg`，外部备份不可信。同时按字段校验并保留 `ImageMeta` |
| `src/features/export/backup.ts:263`、`src/lib/files.ts:329` | 类型白名单加 `gif`、`svg+xml` |
| `src/features/share/offline.ts:81` | 用 `savedImage` |
| `src/features/pages/index.tsx:34` | 插入页面时把 SVG 和 GIF 转成 PNG。`pages/store.ts` 不改，DOCX 只收位图 |
| `src/components/assistant-ui/elements/image.tsx` 的 `copyImagePart` | 非 PNG 先转成 PNG 再写剪贴板 |

`image-canvas.ts` 导出 `rasterize(image, { type, side })`：用 `Image` 加载，画到画布后导出。`side` 限制最长边。转 JPEG 时先铺白底。

### 第五步：失败、超时和用量

**失败**　`tools.ts:351` 现在遇到任何错误都设 `imageUnavailable = true`。改为仅在以下情况设置，其他错误只算这一张失败：

- `kind` 为 `quota` 或 `model`；
- 状态码为 404 或 405；
- 连续失败 2 次。

`auth` 仍直接抛出。交给模型的文字改为「这一张未生成。原因：……。可调整提示词后重试一次，或向用户说明。」

`images.test.ts`「兼容接口的编辑失败不重传附件」断言 429 之后不再提供生图工具，这是有意改变的行为，更新断言。其余用例不改。

**超时**　每次图像请求限 10 分钟，在 `requestImage` 内计时，下载图片也算在内。用 `anySignal([signal, timeout])` 合并信号，其中 `timeout = AbortSignal.timeout(600_000)`。不要直接用 `AbortSignal.any`，旧版 iOS 没有。`timeout.aborted` 为真而 `signal.aborted` 为假时，抛 `ApiError("network", "图像生成超过 10 分钟，已停止等待。渠道可能仍会计费。")`。

**用量**　`client.ts` 的 `pending` 和 `usage` 只能记一个请求，并发时会串。图像请求改用独立的表：

```ts
export type ImagePost = (body: object, signal: AbortSignal) => Promise<Response>
export type ImageEndpoints = {
  generate: ImagePost; edit: ImagePost
  finish?(body: object, usage?: Tokens, svg?: { model: string; usage: Tokens }): Promise<void>
}

// client.ts：已发出、还没有记账的图像请求。请求体对象作键。
const sent = new Map<object, string>()
```

- 真正发出请求时 `sent.set(body, model)`，发出前取消的不计。
- `requestImage` 在 `finally` 里调用 `finish(body, …)`，取出并删除后记账，每次请求正好一条。
- 删除历史时 `sent.clear()`。`streamChat` 的 `finally` 把剩下的按无用量记账。
- 图像请求不再改动 `pending` 和 `usage`。
- `svg_usage` 用其中的 `model` 另记一行。`recordUsage` 加参数 `requests = 1`，这里传 0，避免多算一次请求。
- `recordUsage` 在同一个写事务里读取再写入，并发调用不会互相覆盖。

### 第六步：站点配置

新增 `svgModel`，默认空。同步 `src/config/site.ts`、`public/config.json`、`config.example.yml`、`.env.example`、`scripts/public-env.ts`（`CHAT_SVG_MODEL`）和 `docs/DEPLOY.md`。部署指南写明 New API 版本要求和反向代理超时。

### 测试

- `svg.test.ts`：脚本、事件、`javascript:`、外部图片和样式、`foreignObject`、改写 `href` 的动画被去掉；`url(#g)`、`url("#g")`、`url('#g')`、`href="#g"` 和中文保留；非 SVG 和残缺 XML 报错；补宽高。
- `image-options.test.ts`：全部尺寸符合 §0.4 的限制；能力判断覆盖 1.5、2、2.5、2.6、带前缀的 ID、日期后缀和自定义别名；只选清晰度时比例不变。
- `images.test.ts`：两种协议下的 SVG 请求体；`svgModel` 有值和留空；返回 PNG 时有说明；改图表单含 `svg[model]`。
- `tools.test.ts`：第一张 500、第二张成功；额度不足后停止；连续 2 次失败后停止。
- `client.test.ts`：两个图像请求交错完成时，用量各记一条。
- `backup.test.ts`：SVG 往返；恶意 SVG 导入后被清理；没有 `ImageMeta` 的旧备份可导入。
- `images.spec.ts`：说「生成 SVG」，图片显示，下载文件扩展名为 `.svg`，刷新后仍在。

---

## BQ 生图 Agent 模式

**独占路径**　`src/runtime/{model-adapter,context}.ts`、新增 `src/runtime/image-refs.ts`、`src/runtime/tasks/{plan,engine,driver,state,interaction}.ts`、`src/lib/chat-options.tsx`、`src/lib/api/{tools,responses,chat-completions}.ts`、`src/components/assistant-ui/elements/{chat-tools,composer-trigger,thread-list.aui,task-activity,task-recovery}.tsx`、`src/components/layout/{library,use-context-check}.ts(x)`、`src/app/chat-errors.ts`、`src/features/export/{backup,task-record}.ts`。

### 1. 开关

- 状态存在会话元数据 `custom.image: true`，写法与 `custom.mode` 相同，用 `item.updateCustom`。备份的 `conversation()` 白名单加 `image`。
- `chat-options.tsx` 新增 `useImageMode()`，返回 `{ active, available, choose(on) }`。以下四个入口都改为调用它：`ToolItems` 的「创建图像」、侧栏「图像」、`/image` 命令、资料库的「工具」。
- `available` 为假时（站点或用户关闭工作模式），入口仍调用原来的 `choose("image_generation")`。
- 与编程、深度研究互斥，选一个就取消另一个。可以与「搜索网页」同时使用。
- `ComposerMode` 显示「创建图像」标签，点 × 关闭。
- 状态跟着对话走，发送后不清除，刷新和重开后仍然有效（E2）。新对话默认不勾选。

### 2. 每一问怎么判断

`use-context-check.ts:59-76` 的 `research` 布尔值改为 `preset`，优先级为编程、深度研究、生图：

```ts
const preset: Preset | undefined = requested === "code" ? undefined
  : original ? (original.preset === "research" || original.preset === "image" ? original.preset : undefined)
  : draftResearch ? "research" : threadImage && !direct ? "image" : undefined
const selected = preset ? taskMode("work") : requested
```

- 第 128 行写入 `runConfig` 的 `preset: research ? "research" : undefined` 改为直接写入 `preset`。
- 重试和重新生成沿用原回答的 `preset`，不看当前开关。
- `current()` 里加上对 `custom.image` 的比较，等待期间开关变化时放弃发送。
- `model-adapter.ts:87` 同样改为识别两种值。`preset === "image"` 时不往 `required` 里加工具，普通提问才能只回文字。
- 恢复任务的 `runConfig` 不带 `preset`，从 `recovery.state` 读取 `preset` 和 `imageOptions`。

需要识别新值的其他位置：`state.ts:35,45` 的类型和 `task-record.ts:66`。`chat-errors.ts:72` 和 `engine.ts:98` 原样传递，不用改。`thread.aui.tsx:195` 和 `message-queue.tsx:86` 只针对深度研究，不改。生图运行中仍可补充要求。

### 3. 引擎

- `engine.ts` 构造函数：`preset === "image"` 时 `this.agents = false`。
- 工具只提供 `update_plan`、`request_user_input`、生图工具，以及已启用的 `web_run`、`calculate`、`count_text`。不提供文件、运行代码和分工工具，减少输入和误用。
- 提示词为 `workPrompt` 加 `imagePrompt`，不加图表说明。

`plan.ts` 新增：

```ts
export function imagePrompt(options: ImageOptions, target?: string) {
  return [
    "用户开启了创建图像。先判断本次是提问、生成新图还是修改已有图片。提问只用文字回答，不要生成图片。",
    "修改时用 edit_image 并指定编号。用户说「这张」「刚才那张」时指最近一张，无法确定时用 request_user_input 询问。",
    "提示词写完整的画面、风格、构图和文字内容，保留用户原话中的具体要求。修改时写明哪些部分保持不变。",
    "结果不符合明确要求时最多自行重画一次。不要为了更好看而反复生成。失败时说明原因。",
    "图片会自动展示。完成后用一两句话回应，不要输出图片链接或复述提示词。",
    "用户要 SVG 或矢量图时，在生图工具里把 format 设为 svg。不要在回答里自己写 SVG 代码，也不要用文字或代码代替图片。失败时说明原因，不改用其他格式。",
    target ? "用户指定要修改的图片是 " + target + "。" : "",
    options.count ? "用户本次要 " + options.count + " 张新图。" : "",
  ].filter(Boolean).join("\n")
}
```

### 4. 图片编号

`src/runtime/image-refs.ts` 把 `model-adapter.ts` 中的 `editableImages` 搬过来，并返回编号：

```ts
export type ImageRef = { id: string; imageId: string; role: "user" | "assistant"; image: string; meta?: ImageMeta }
/** 按当前分支的出现顺序编号。每次都从完整分支计算，编号不随上下文条数变化。 */
export function imageRefs(messages: readonly ThreadMessage[]): ImageRef[]
```

- `model-adapter.ts:133` 去掉 `selectedMode` 的限制，只有 `runOutput` 仍取最后一条消息。普通工作模式也能改之前的图。
- `ChatRequest.editableImages` 的元素加 `id`，另加 `imageTotal`（完整分支的图片数）。`createToolRun` 用 `ref.id` 建表，新图编号从 `imageTotal + 1` 开始。相关测试的样例补上 `id`。
- 工具说明里只列最近 20 张，编号不变。
- 新图的编号在完成时分配，与写入 `extra` 的顺序相同，下一问重新计算时编号一致。

**让模型知道旧图是什么**　`contextHistory` 把助手消息中的图片换成一行文字：

```text
［已生成 img3：一只橘猫坐在窗台上，水彩风格…］
```

提示词取前 80 个字，旧图没有参数时只写编号。所有模式都这样做，解决只有图片的回答在后续对话中消失的问题。用户上传的图片在消息末尾补一行编号。

### 5. 让模型看到图

`ChatRequest` 加 `viewImages`，仅在 `preset === "image"` 且 `supportsImages(model)` 时为真。

- **新图**　每轮工具执行后，在工具结果后面追加一条用户消息，内容为「img3 的画面，仅供核对。」和图片。位置是 `responses.ts:566` 和 `chat-completions.ts:168` 之后。两种协议都能用。
- **旧图**　新增工具 `view_image({ image_id })`，把指定图片以同样方式放进下一轮。
- 发送前用 `rasterize` 缩到最长边 1024 的 WebP。
- **只发一次**　`store: false` 每轮都重发历史。`tools.replay` 已经会把旧图片换成「［已提供图片］」，只需放行刚生成的那一条：

```ts
let fresh: object | undefined
function replay(messages: object[]) {
  const keep = fresh
  fresh = undefined
  // 其余逻辑不变，遇到 message === keep 时原样返回。
}
```

`view_image` 也要设 `drew = true`。否则这一问没有生图时，`replay` 会直接返回原消息，旧图每轮都重发。

### 6. 空闲超时

`driver.ts` 的 `builtin()` 在执行工具前和每次收到增量后调用 `received(0)`，它会启动 120 秒的计时器。生图工具在这两处之后立即 `clearIdleTimer()`，改由 BP 的 10 分钟限制和任务的 30 分钟总限制控制。不要改 `limits.idleMs`，对话流仍需要它。

### 7. 工具名集中

`image-data.ts` 导出 `imageTools = ["generate_image", "edit_image", "generate_images"]`，替换 `driver.ts:206`、`interaction.ts:110,112`、`engine.ts:194`、`task-activity.tsx:30`、`task-recovery.tsx:26` 里写死的名字。漏掉任何一处，都会出现恢复后重复生图，或「不要生图」的限制失效。BX 在 `driver.ts` 里新增的 `drawn` 判断也要换成它。

### 测试

- `image-refs.test.ts`：多轮、上传与生成混合、切换分支、上下文条数变化时编号不变。
- `model-adapter.test.tsx`：普通提问只有一次对话请求；提示词和工具说明都写明不自己写 SVG；第三问改第一张图时上传的是第一张；恢复后沿用 `preset` 和参数。
- `tools.test.ts`：两种协议下新图只出现在下一次请求；不支持看图时不出现；`view_image` 编号无效时交回错误。
- `driver` 测试：用假计时器让图像请求等待 5 分钟，任务不中断；对话流 120 秒无数据仍中断。
- 新增 `tests/e2e/image-agent.spec.ts`：勾选、连续两次改图、刷新后继续改、关闭开关、关闭工作模式后的旧流程、390 像素。
- 现有 `images.spec.ts`、`composer.spec.ts`、`layout.spec.ts`、`tools.spec.ts`、`workspace.spec.ts` 用到「创建图像」入口，按新行为核对。

---

## BV 图片中继

**独占路径**　`AGENTS.md`（只加两条例外）、`Dockerfile`、`.dockerignore`、`deploy/{serve-config,start}.mjs`、`scripts/{image-relay,public-env}.ts`、`src/config/site.ts`、`src/lib/api/{relay,images,client}.ts`、`src/lib/{image-jobs,storage}.ts`、`src/app/App.tsx`、`tests/e2e/relay.spec.ts`、配置示例、`docs/{DEPLOY,PROJECT}.md`、中英文 README。

中继、默认开启、保留 1 小时以及两条规则例外都已由负责人确认，见 [AGENTS.md](../AGENTS.md)。

### 1. 现成的原型

中继服务、浏览器端、容器入口和配置脚本的改动都已经写好，见 [docs/reference](reference/README.md#图片中继原型)，按表里的位置搬过去 ✅。

- 在 Node 24.24.0 上 21 项测试通过，类型检查和 lint 通过。
- 容器入口配合 `serve@14.2.8`，跑通了静态页面、边画边传、删除和退出。
- 配置脚本跑通了六种情况：默认开启、用变量关闭、同源且没填上游、同源且填了上游、上游填错、开关填错。
- 本机没有 Docker，没有在镜像里运行过，也没有请求过真实渠道。

### 2. 接口

编号是浏览器生成的 UUID。所有请求都带 `Authorization`，响应头 `x-relay` 表示状态。没有这个响应头，说明回答来自静态站点或外层代理。

| 请求 | 结果 |
|---|---|
| `POST /relay/<编号>/v1/images/generations` 或 `/edits` | `202 pending` 已接收，编号重复时不再请求上游。`413`、`503` 加 `refused` 表示没有接收，可以直连 |
| `GET /relay/<编号>?from=<字节数>` | 从已收到的位置接着取，最多等 25 秒。返回的状态见下表 |
| `DELETE /relay/<编号>` | `204 removed`。还在画时一并中断上游请求 |

| `GET` 的 `x-relay` | 含义 |
|---|---|
| `202 pending` | 还没有新内容，继续等 |
| `200 partial` | 到目前为止的完整事件，用于中间预览图。只有上游返回事件流时才会出现 |
| `200 done` | 最后一段内容，图片已画完 |
| `200 refused` | 没能连上 New API，请求没有发出，可以直连 |
| `404 none` | 没有这个编号，或密钥不符 |

原状态码在 `x-relay-status`，原类型在 `x-relay-type`，正文按二进制返回。

| 限制 | 值 |
|---|---|
| 单张生成时限 | 10 分钟 |
| 完成后没人取的保留时间 | 1 小时（E13） |
| 单次请求或结果 | 100 MB |
| 全部暂存 | 200 个任务，内存取 512 MB 和可用内存四分之一中较小的 |
| 同一密钥 | 16 个任务，含等待取走的 |

- **接收前先确认上游可用**。第一次提交时不带密钥查询上游的 `/v1/models`，回答是 JSON 才接收，5 秒没有回答就拒绝，60 秒后再试。容器里的 `localhost` 指向容器自己，地址填错时会查到网页，因此能识别出来。
- 拒绝接收前先读完上传的内容，否则浏览器只会看到网络错误，不知道可以直连。
- 向上游请求用 `node:http` 和 `node:https`，不用自带的 `fetch`。后者默认 5 分钟等不到响应头就断开，慢图会失败。
- 事件流只交出完整的事件。上游中途断开时去掉不完整的部分，补一条带说明的错误事件。
- 只接受两条图像路径，上游地址由部署者写死，浏览器不能指定。

### 3. 配置

| 名称 | 位置 | 说明 |
|---|---|---|
| `CHAT_IMAGE_RELAY` | 环境变量，默认开启 | 填 `false` 关闭 |
| `RELAY_UPSTREAM` | 环境变量，只在服务端使用 | New API 的内网地址。留空时用 `apiBase` |
| `imageRelay` | 公开配置，由容器启动时写入 | 告诉浏览器可以使用中继。不让部署者手填，写了也会被启动脚本覆盖 |

- 用户设置里没有这个开关（E14）。
- `serve-config.mjs` 和 `public-env.ts` 的改动见 [verified-image-relay-deploy.patch](reference/verified-image-relay-deploy.patch) ✅。启用时把 `{ upstream }` 写进系统临时目录的 `relay.json`，不启用时删除旧文件。文件里不含密钥，`RELAY_UPSTREAM` 不会出现在 `config.json` 中。
- `apiBase` 是同源路径又没填 `RELAY_UPSTREAM` 时，中继不启用，日志提示一次，网站照常启动。不能报错退出，否则现有部署一升级就打不开。`RELAY_UPSTREAM` 填了但格式不对时才报错。
- `site.ts` 新增 `imageRelay: config.imageRelay === true`。静态托管和本机开发没有这个字段，浏览器直接连 New API，不会白传一次。
- `Dockerfile` 复制 `scripts/image-relay.ts` 和 `deploy/start.mjs`，`.dockerignore` 同步放行。启动命令改为 ✅：

```sh
node deploy/serve-config.mjs && if [ -f /tmp/relay.json ]; then exec node deploy/start.mjs; else exec serve web -l 3000 -c /tmp/serve.json --no-port-switching --no-request-logging; fi
```

- `.env.example` 加上两个变量并注明默认开启。`docker-compose.yml` 已用 `env_file` 传入，不用改。
- CSP 不用改，中继与页面同源。

### 4. 浏览器端接线

`client.ts` 的图像请求满足以下条件时先调用 `requestViaRelay`，返回 `undefined` 再直连：`site.imageRelay` 为真，且 `session.apiBase === site.apiBase`。

- 每次请求用新的编号。提交后结果不明时，`requestViaRelay` 会先凭原编号查询，不会直接重发。
- 上游返回事件流时，取回的也是事件流，可以直接交给 BT 的解析。
- 错误状态码按直连同样处理：`!response.ok` 时用 `responseError`，401 仍会让登录失效。
- 走中继时不套用 BP 的 10 分钟计时，由中继计时。页面冻结期间浏览器的计时不准，否则回到前台会立即报超时。
- 走中继时任务的 30 分钟总限制仍然有效。
- 只有用户点停止时才让中继删除并中断上游。切换账号、任务到时限或长时间没有数据时保留，回来还能取。原型按中止原因区分，任务层不要把这些原因统一换成 `AbortError`。
- 改图的 `FormData` 不要手动设置 `Content-Type`。

### 5. 本机记录

刷新后要知道去取哪个编号、放回哪条回答。每张图一条记录，键为 `prefixFor(account) + "relay:" + threadId + ":" + 编号`：

```ts
export type ImageJob = {
  id: string; threadId: string; parentId: string; messageId: string; keyId: string; created: number
  callId?: string; index?: number   // 任务中的工具调用，和一次多张时的序号。
  meta: ImageMeta; counted?: boolean
  image?: string                    // 已取回，还没写进对话。
}
```

顺序不能调换：

1. 写入记录，再提交给中继。写入失败时照常提交，只是刷新后无法取回。
2. 取回后把图片写进这条记录，等事务完成。
3. 发送 `DELETE`，中继删除。
4. 对话里已经有这张图后删除记录。用 `providerMetadata.newchat.job` 保存编号来判断。

- 临时聊天不写记录，收到就确认。
- `storage.ts` 删除对话时，按键的范围删除记录，并逐个发送 `DELETE`。清空历史已经按账号前缀删除，只需补发 `DELETE`。
- 用户点停止时删除记录，`requestViaRelay` 会通知中继。其他原因中止时保留记录。
- 中间预览图不写进记录，只有最终图写。

### 6. 刷新后取回

`App.tsx` 在会话加载完成且没有运行时，按需加载 `image-jobs.ts`：

1. 读取这个会话的记录。`keyId` 与当前密钥不同时跳过并保留。
2. 用 Web Locks 锁住 `nwafu:relay:<编号>`，`ifAvailable: true`。拿不到说明另一个标签页正在处理。原页面提交前也要持有同一把锁。不支持 Web Locks 时不自动取回。
3. 没有 `image` 的调用 `collectRelay`，原来的回答下面显示「正在取回图片」。返回的内容和直连相同，可能是 JSON，也可能是事件流，用 `requestImage` 里同一个解析函数处理，因此要把解析部分单独导出。
4. 在一个写事务里把图片放进 `messageId` 对应的回答。**这条回答可能不存在**：`ReplyDraft.update()` 会过滤绘图状态，只画图、还没有文字时不写存档。此时按 `parentId` 新建，写法参照 `withReplyDraft`。
5. 当前没有运行时，用 `thread.import()` 刷新界面，写法参照 `schedule/run.ts`。

任务模式另外更新检查点中的 `data.task`：把对应调用改为 `completed`，`output` 写入图片编号，其他同名调用都已结束时，从 `uncertain` 中去掉这个工具名。`claimRecovery` 会重新读取，用户确认恢复后不会重画。一次多张时，只要取回一张就算这次调用完成，缺少的序号写进 `output`。

取不回时在回答里写明「图片已过期或中继已重启，无法取回。渠道可能已计费。」并删除记录，不自动重画。用量在取回时记一条并设置 `counted`，没有结果的也记一条无用量的请求。

### 7. 部署说明要写的内容

- 中继默认开启。密钥、提示词和参考图会经过聊天服务器，只在内存里停留，图片最多留 1 小时。README 开头的「纯静态站点，没有自己的后端」和隐私一节同步修改，写明如何用 `CHAT_IMAGE_RELAY=false` 关闭。
- 从旧版升级时，New API 与聊天站点同域的部署要填 `RELAY_UPSTREAM`，否则中继不启用。New API 在同一台宿主机上时，不能填 `localhost`，要填容器能访问的地址。
- 外层代理要允许 100 MB 的请求体，`/relay/` 不要记录请求头。
- 令牌设了 IP 白名单时，New API 要信任中继的地址才能看到用户的真实 IP。它默认信任内网地址，设置过 `TRUSTED_PROXIES` 的要把中继加进去。
- 容器至少留出 512 MB 暂存和同样多的余量。内存较小时暂存上限会自动降低，满了就直连。
- 伪造密钥也能占用暂存，直到 New API 拒绝。公开站点建议在外层代理按 IP 限制 `/relay/` 的频率。
- 多实例要按用户固定到同一个实例。更新镜像会丢掉正在画的图。

### 测试

- 中继原有的 21 项。
- `public-env.test.ts`：默认开启；`CHAT_IMAGE_RELAY=false` 时不写 `relay.json` 和 `imageRelay`；同源且没填 `RELAY_UPSTREAM` 时照常启动并提示；上游填错时报错且不带出填写的值；`RELAY_UPSTREAM` 不出现在 `config.json` 中；手填的 `imageRelay` 被覆盖。
- `image-jobs.test.ts`：记录先于提交写入；图片写进本机后才发送 `DELETE`；保存失败时不发送；回答不存在时新建；重复取回不会出现两张图；另一个标签页持锁时跳过；任务中的调用改为完成。
- `client.test.ts`：没有 `imageRelay` 时地址不变；切换账号后中继里的图还在；自定义接口地址不走中继；中继拒绝时直连一次；结果不明时不直连。
- `relay.spec.ts`：用真实的中继和模拟的 New API，覆盖生图途中刷新、断网恢复、切换会话、点停止、换密钥、删除对话，以及预览图边画边显示时断线。每个用例都核对上游只收到一次请求，最后中继没有剩余任务。

---

## BR 多图、多参考图与改图参数

**独占路径**　`src/lib/api/{images,tools}.ts`、`src/runtime/tasks/{plan,state}.ts`。

### 工具

| 工具 | 参数 | 什么时候提供 |
|---|---|---|
| `generate_image` | 现有参数，加 `format` | 总是 |
| `edit_image` | `image_id`、`prompt`，新增 `reference_ids`（最多 15 个）、`size`、`quality`、`background`、`format` | 有可改的图时 |
| `generate_images` | `images: [{ prompt, reference_ids? }]`（2 到 8 项），共用的 `size`、`quality`、`background`、`format` | 仅生图 Agent |
| `view_image` | `image_id` | 仅生图 Agent 且模型支持看图 |

- 保留 `edit_image` 的 `image_id`，它是被修改的图，排在表单第一位。遮罩也作用于第一张。
- 生图 Agent 中的 `generate_image` 去掉 `count`，多张改用 `generate_images`。普通聊天保留 `count`。
- 带 `reference_ids` 的项目走改图接口。只有一张图时字段名用 `image`，多张时用 `image[]`。
- 提示词补一句：「多张互不相关的图一次提交。需要统一风格的成套图，先生成一张基准图，再用 generate_images 并引用它。」

### 为什么用一个工具画多张

任务引擎和普通聊天都逐个执行工具调用，恢复、去重和授权也按调用计算。把并发放在一次调用内部，这些逻辑都不用改。

`tools.ts` 的 `invoke` 遇到 `generate_images` 时，用下面的函数同时进行 3 个请求 ✅：

```ts
async function* pool<T, R>(items: readonly T[], size: number, run: (item: T) => Promise<R>) {
  const running = new Map<number, Promise<{ index: number; value: R }>>()
  let next = 0
  while (next < items.length || running.size) {
    while (next < items.length && running.size < size) {
      const index = next++
      running.set(index, run(items[index]).then(value => ({ index, value })))
    }
    const done = await Promise.race(running.values())
    running.delete(done.index)
    yield done
  }
}
```

- `run` 不能抛错，失败时返回 `{ error }`，否则一张失败会中断其他图。`auth` 错误和取消要先记下，等已发出的请求结束后再抛出。
- 遇到额度不足等会停止生图的错误时，不再发新请求，已发出的照常等待。
- 每完成一张就 `yield { image, imageMeta }`，立即显示。
- 工具结果按提交顺序写明每一项：

```json
[{ "index": 1, "image_id": "img4" }, { "index": 2, "error": "HTTP 429 请求过于频繁" }]
```

- 至少成功一张，本次调用就算完成，恢复时不会整批重做。

### 上限

`state.ts` 的 `limits` 加 `images: 8`、`imageRequests: 12`、`imageParallel: 3`（E8）。失败重画算请求，不算张数。计数放在 `createToolRun` 里，只对生图 Agent 生效。超出时告诉模型「已达到本问上限」，不发请求。原方案在恢复后重新计数。实现中按 E8 将计数存入检查点，恢复同一问时继续累计，以免重载后超出请求上限。

### 参数合并

在 `imageTask` 校验之后、发请求之前合并用户的选择：

- `format`、`quality`：用户选了就用用户的。选了 SVG 时由图像接口生成，对话模型只负责写提示词（E15）。
- `size`：`mergeSize(task.size, options)`。
- 用户选了 JPEG 而模型要透明背景：去掉 `background`。
- 改图时未指定的参数不发送。原图是 SVG 且用户没有要求其他格式时，输出仍用 SVG（以 BP 的验证结论为准）。

### 测试

- `pool`：最多同时 3 个、完成顺序、空列表。
- 5 张中第 2 张失败；中途额度不足；中途停止后不再发请求。
- 编号与消息中的图片顺序一致，下一问仍一致。
- 两张参考图时表单含两个 `image[]`；SVG 参考图上传的是 PNG；一张图时字段名仍为 `image`。
- 用户选择覆盖模型参数的每种组合。

---

## BS 参数面板与图片操作

**独占路径**　新增 `elements/image-options.tsx`、`elements/{chat-tools,image,generated-image}.tsx`、`src/lib/chat-options.tsx`、`src/features/artifacts/grant.ts`、`src/lib/api/client.ts`、`src/runtime/model-adapter.ts`、中英文词表。

### 面板

- 点「创建图像」标签打开，用已有的 `ui/popover.tsx` 和 `ui/select.tsx`，按需加载。手机上同样用弹出框，不加常驻工具栏。
- 标签显示已选的值，如「创建图像 · SVG · 16:9」。全部为自动时只显示「创建图像」。

| 选项 | 可选值 | 显示条件 |
|---|---|---|
| 格式 | 自动、PNG、JPEG、WebP、SVG | SVG 需要 `vector` |
| 比例 | 自动和 8 种比例 | 没有 `custom` 时只有 1:1、3:2、2:3 |
| 清晰度 | 自动、1K、2K、4K | 需要 `custom` |
| 质量 | 自动、低、中、高、极高、最高 | 后两档需要 `extended` |
| 张数 | 自动、1 到 8 | 总是。只影响新图，不影响改图 |

- 按账号保存在 `storageKey("image-options")`，JSON 格式。读取时逐项校验，换模型后不支持的值按自动处理，不删除。
- 发送时写入 `runConfig.custom.imageOptions`，任务状态和回答的元数据也保存一份。重试读取当时的值，不读当前面板。

### 图片操作

直接操作沿用 `grant.ts` 的做法：授权只存在于本次运行的内存中，备份和历史不能触发生图。`grantImageEdit(imageId, mask)` 改为 `grantImage(imageId, { mask?, change? })`。`model-adapter.ts:97-104` 据此组成 `imageTask`，`client.ts:68` 直接请求。

| 操作 | 做法 |
|---|---|
| 继续修改 | 打开生图模式，把 `runConfig.custom.imageTarget` 设为这张图，输入框上方显示缩略图，可移除。发送后清除 |
| 重新生成 | 用 `ImageMeta` 原样再请求一次。原来是改图的，按 `refs` 找回参考图 |
| 换比例 | 同上，替换 `size`。原图没有参考图时，把原图作为参考图，避免画面完全变样 |
| 框选重画 | 保留现有界面。收到结果后用 `keepOutside` 还原选区外的画面，见下文。不支持 GIF。原图是 SVG 时转成 PNG，结果也是 PNG，界面注明 |
| 下载为 | PNG、JPEG、WebP，用 `rasterize`。SVG 另有原格式 |

- 结果作为新的一问一答追加，原图保留。
- 「重新生成」和「换比例」放进图片的更多菜单，只在有 `ImageMeta` 且当前没有运行时显示。
- 参考图已不在当前分支时，按钮停用并说明原因。

**选区外保持原图**　接口会重画整张图，遮罩只是提示，所以选区外也会变色。结果回来后，把原图的选区外部分盖回去。放在 `image-canvas.ts` ✅：

```ts
// 遮罩与 ImageMask 相同：选区外不透明，选区内透明。返回 undefined 时保留接口返回的图。
export async function keepOutside(original: string, edited: string, mask: string) {
  const [before, after, area] = await Promise.all([original, edited, mask].map(async src => {
    const image = new Image()
    image.src = src
    await image.decode()
    return image
  }))
  const { naturalWidth: width, naturalHeight: height } = before
  // 比例不同说明画面被重新构图，盖回去会错位。
  if (Math.abs(after.naturalWidth / after.naturalHeight / (width / height) - 1) > 0.01) return
  const canvas = () => Object.assign(document.createElement("canvas"), { width, height })
  const outside = canvas(), layer = outside.getContext("2d")!
  layer.drawImage(area, 0, 0, width, height)
  layer.globalCompositeOperation = "source-in"
  layer.drawImage(before, 0, 0)
  const result = canvas(), context = result.getContext("2d")!
  context.drawImage(after, 0, 0, width, height)
  // 先清空选区外，避免原图的透明部分露出新图。
  context.globalCompositeOperation = "destination-out"
  context.drawImage(area, 0, 0, width, height)
  context.globalCompositeOperation = "source-over"
  context.drawImage(outside, 0, 0)
  return result.toDataURL("image/png")
}
```

- 在直发路径里收到图片之后、交给界面之前调用。失败或返回 `undefined` 时用接口返回的图，不能丢掉已经付费的结果。
- 结果固定为原图的尺寸和 PNG 格式。渠道返回更大的图时会缩小到原图尺寸。
- 选区边缘是硬边。真实图片上能看出接缝时，再考虑羽化几个像素。
- 只用于框选重画。用文字改图时没有选区，整张图都可能变化。

### 测试

- 面板：按模型显示选项、键盘操作、刷新后保留、切换账号后互不影响。
- 运行中修改面板，当前任务的请求不变。
- 重新生成和换比例只有一次图像请求，没有对话请求。
- 伪造的 `runConfig` 和导入的备份不能触发直发。
- 框选重画：选区外的像素与原图相同，选区内是新图；尺寸不同但比例相同时缩放；比例不同时保留接口的图；原图带透明时不露出新图。放进浏览器测试，jsdom 没有画布。
- 浅色、深色、1280 和 390 像素截图，与示例截图并排核对。

---

## BT 中间预览图与 GIF

**独占路径**　`src/lib/api/{images,image-preview}.ts`、`elements/generated-image.tsx`、`src/config/site.ts`、设置通用页。

### 中间预览图

- 新增功能开关 `imagePreview`，站点默认允许，用户默认打开（E9），在「设置 → 通用」里可以关闭。部署变量为 `CHAT_IMAGE_PREVIEW`。
- 开启且格式不是 SVG 或 GIF 时，请求带 `stream: true` 和 `partial_images: 2`。
- 响应类型是 `text/event-stream` 时用 `sse.ts` 的 `readEvents` 解析，否则按原来的 JSON 处理。不要假定渠道一定返回流。

| 事件 | 处理 |
|---|---|
| `image_generation.partial_image`、`image_edit.partial_image` | 取 `b64_json`，更新预览 |
| `image_generation.completed`、`image_edit.completed` | 取最终图和用量 |
| 含 `error` 的事件 | 按图像失败处理，保留服务端说明 |

- 流结束仍没有最终图时报错，不能把中间图当结果。
- **渠道不支持流式**　因为默认打开，不能让原本能用的渠道出错。返回 400 或 422 时去掉 `stream` 和 `partial_images` 再请求一次，走中继时换一个新编号。成功后在本次登录内记住这个图像模型不支持，后面不再尝试。其他状态码不重试，避免重复计费。重试计入每问 12 次的上限。
- 现有的 `readEvents` 可以直接用。单行 24 MB 的图片数据在本机约 0.6 秒解析完。
- 走中继时写法相同。中继边画边传，断线后从断开的位置接着取，刷新后从头取，因此不会漏掉或重复。
- 预览只放内存，按消息和请求序号存取，可参照 `image-preview.ts`。不要放进消息内容，否则会随检查点写入历史。

### GIF

- `format` 增加 `gif`，面板增加帧数（2 到 16，默认 9）和每帧时长（默认 200 毫秒，步进 10）。
- 能力判断与 SVG 相同。上游还要求账号有 GIF 预览权限，失败时显示原因。
- 改 GIF 时取第一帧作参考图，界面注明。

### 测试

- 正常流、没有最终图的流、中途报错、返回 JSON。
- 第一次返回 400 时去掉流式参数后成功，下一张不再带；返回 500 时不重试；两次都失败时显示第二次的原因。
- 直连和走中继各测一遍，断线后预览和最终图都正确。
- 用户关闭预览后，请求体没有这两个参数。
- 预览不出现在 IndexedDB 和备份中。
- SVG 和 GIF 的请求体没有 `stream` 和 `partial_images`。

---

## BU 第四版联调与发布验收

按计划中的验收项逐条执行。需要更新的文档：

- `docs/PROJECT.md` §2 功能范围、§3.2 接口、§3.3 任务、§5 清单、§8 安全、§9 界面规范。
- `docs/DEPLOY.md`：`svgModel`、`imagePreview`、`CHAT_IMAGE_RELAY`、`RELAY_UPSTREAM`、New API 版本、代理超时、改图可上传多张图。
- `README.md`、`README.en.md` 的功能说明。

若从参考项目拷贝了代码，在 `public/third-party-licenses.txt` 补上 `gpt_image_playground` 和 `Copyright (c) 2026 CookSleep`。本文中的代码是自己写的，不用补。
