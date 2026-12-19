# Y · V1.0 动态验收清单

记录按阶段更新。每项的「实际验证结果」保留初始证据，最后一列记录最新结果。发布结论和原始输出见 [Y 交接报告](Y.md)，渠道请求详情见 [探查记录](Y-probe.md)。

下表的 api、models、e2e 分别指 `src/lib/api/`、`src/features/models/`、`tests/e2e/`，其余前端源码以 `src/` 为根。实测编号对应本机 `test-results/probe/` 的脱敏记录。模拟验证与渠道验证分列。

## 阶段记录

- 从本机 main 的 `5e32038` 开出 `task/Y-v1-reliability`。修改业务前先核对 17 项业务要求、9 个渠道场景、10 项回归和通用要求、8 项探查。
- 真实基线用 31 次请求覆盖 P1–P8 和 9 个验收场景。指定联网在第 27 次请求复现误报，其余 8 个场景通过。留 9 次做最终复测，PDF 与第二次追问共用一次请求。
- 探查脚本经独立复核，已限制上游状态输出，并要求实发请求与应用首轮请求一致、纯引用路径实际产出来源。离线对照 7 组请求一致。
- 业务基线 `3d0c34e` 与 `main` 的源码、测试相同。`npm run check` 343/343，首屏 395.55 kB。`npm run test:browser` 129/129。另用脱敏事件结构和模拟请求复现 A1–A3、A5、B2–B5、C1 的原有行为。
- A 组 `40ceebd`。修复前定向测试依次捕获 20、4、2、8 项失败，包含流中扩权、乱序和非字符串参数。修复后定向 74/74，项目 382/382，浏览器 129/129，首屏 395.55 kB。统筹另跑 140 组禁网检查，第二轮独立复核 146 组通过。兼容接口多轮仅模拟验证。

## 工具循环

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| A1 | 前三轮可用工具。P7 通过后第四轮只带历史及函数结果，最多四轮 | 验证通过 | api/tools.ts、responses.ts、chat-completions.ts | api/tools.test.ts「%s 前三轮带工具，第四轮只回放已有调用和结果并正常作答」 | 实测 P7 末轮得到 252 字。修改前模拟四轮，四轮均传 tools | 基线客户端第四轮仍声明工具，收到调用会抛上限错误 | 两个协议共用四轮限制，末轮不附 tools、tool_choice、include，保留历史与已收到的正文 | Responses 和兼容接口都只发四轮，末轮无工具、无选择和搜索附加字段，保留已有调用及结果 |
| A2 | 首次参数无效将错误交回模型，同工具连续两次无效停止，未启用工具立即拒绝 | 验证通过 | api/tools.ts、responses.ts、chat-completions.ts | api/tools.test.ts「%s 参数无效时保留必用要求，允许沿用原编号纠正后再搜索」 | P6 收到新的 web_run。基线模拟坏 JSON，首轮后即停止 | 基线解析参数出错即抛异常 | 整批预检权限和编号，锁定发出时的工具清单。非字符串参数、坏分片和额外字段均视为错误，首错返回可纠正结果，第二次同工具连续无效终止 | 两协议均通过非法值、原编号纠正、未授权和失败计数的验证，未发生额外生图 |
| A3 | 同一提问同批、跨轮的重复调用编号只执行一次并复用结果，新提问独立 | 验证通过 | api/tools.ts | api/tools.test.ts「%s 同批及跨轮重复编号复用首次结果，新提问独立执行」 | 基线模拟同批相同编号，搜索请求 0 次并报编号重复 | 同批重复直接报错，跨轮无结果缓存 | 问内缓存已执行的成功与失败结果，未执行的编号可用于纠正，跨工具冒用会被拒绝 | 同批及跨轮同编号只执行一次。验证了新问题隔离、纠错复用编号和跨工具拒绝 |
| A4 | 停止后不再调用工具或发起续答，保留已输出内容 | 验证通过 | api/tools.ts、responses.ts、chat-completions.ts | api/tools.test.ts「%s 停止后不再执行同批下一项或发起续答」 | 基线部分路径已有取消检查 | 待补同批与续答边界验证 | 保留原中止保护，补同批下一项、搜索完成及续答前停止的验证 | 在第一至第八个工具完成时分别停止，两个协议均未发下一工具或续答请求 |
| A5 | 每轮只执行前八个，超额调用各自收到“超出上限未执行” | 验证通过 | api/tools.ts、responses.ts、chat-completions.ts | api/tools.test.ts「%s 每轮只执行前八个调用，超额逐条回传，下一轮可执行被跳过的编号」 | 基线模拟九个有效搜索，只发 1 次对话、0 次搜索 | 基线超过八个时整批拒绝 | 以协议输出索引为序，前八项可执行，超额按原编号给出指定结果 | 两种协议分别用 1 至 17 项测试，乱序先到的第九个生图调用未执行 |

## 搜索与图像

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| B1 | 搜索偏好按账号和模型隔离，忽略旧键，手动切换仍有效 | 开发中 | lib/chat-options.tsx、runtime/model-adapter.ts、models/model-manager.tsx | e2e/tools.spec.ts | 基线只按账号保存 | 不同模型共享相同偏好键 | — | — |
| B2 | 独立搜索回退时保留必须联网，自动搜索不强制 | 开发中 | api/tools.ts、responses.ts | api/tools.test.ts，e2e/tools.spec.ts | 模拟指定搜索遇 HTTP 500，回退的第二次请求缺少 tool_choice | 基线在发出独立搜索前即清除要求 | — | — |
| B3 | 自带搜索的调用项、事件或有效 url_citation 都能证明联网 | 开发中 | api/responses.ts | P4，api/tools.test.ts、responses.test.ts | 实测 27 及其 21 事件的模拟回放均复现，149 字和 1 个来源仍报未联网 | 仅引用时未清除必须联网标志 | — | — |
| B4 | 两种搜索失败均显示脱敏原因，继续回答并遵守四轮和取消约束 | 开发中 | api/tools.ts、responses.ts、errors.ts | api/tools.test.ts，e2e/tools.spec.ts | 模拟独立 HTTP 500 后自带 HTTP 503 或流内失败，2 次请求后中断且只见第二条错误 | 回退时第一条错误丢失，第二条可中断对话 | — | — |
| B5 | 默认每问仅一张。重复生成返回“本次已生成一张”，明确数量最多四张，改图独立 | 开发中 | api/tools.ts、images.ts | api/images.test.ts，e2e/images.spec.ts | 模拟同问两个不同编号生成，两个图像请求都执行 | 基线同问多次调用没有累计限制 | — | — |
| B6 | 扫描 PDF 页图用于阅读，不能作为 edit_image 原图 | 开发中 | runtime/model-adapter.ts | runtime/model-adapter.test.tsx，e2e/documents.spec.ts | 检查了图像来源 | 基线展开附件时丢失扫描标记 | — | — |
| B7 | 生成后可修改，再修改时使用上一次生成或编辑的正确字节 | 开发中 | runtime/model-adapter.ts、api/tools.ts、images.ts | api/images.test.ts，e2e/images.spec.ts | 已有生成后编辑覆盖 | 待补再编辑的独立回归 | — | — |

## 上下文与模型

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| C1 | 按 P5 识别上下文溢出，HTTP 与流内错误均保留脱敏说明 | 待处理 | lib/types.ts、api/errors.ts、app/chat-errors.ts | P5，api/errors.test.ts、responses.test.ts | 实测 22 及模拟回放均为 HTTP 200 流内 response.failed。基线客户端分类 server | 基线归为 server | — | — |
| C2 | 超限后只保留最近几轮重发，带原输入和附件，不覆盖新草稿 | 待处理 | components/layout/chat-error.tsx、runtime/model-adapter.ts | app/chat-errors.test.tsx，浏览器模拟 | 核对了 assistant-ui 的消息重试与 contextCount | 基线只提供普通重试 | — | — |
| C3 | 按实际文本字符粗估，超阈值须经确认，阈值可按模型保存 | 待处理 | config/models.ts、models/model-manager.tsx、runtime/model-adapter.ts | runtime/model-adapter.test.tsx、模型设置浏览器验证 | 核对了项目资料和附件组装位置 | 基线未在请求前检查 | — | — |
| C4 | 按 P2 证据和用户设置选择温度、思考强度，未验证项保留原行为 | 待处理 | config/models.ts、lib/model-catalog.ts、models/model-manager.tsx、runtime/model-adapter.ts | P2，config/models.test.ts、runtime/model-adapter.test.tsx、模型设置浏览器验证 | 9 次返回重复请求拦截，不能推断能力 | 基线无逐模型温度及强度列表 | — | — |
| C5 | 隐藏 PDF 原件开关，保留配置及两协议文字回退 | 待处理 | models/model-manager.tsx、runtime/convert-messages.ts | e2e/documents.spec.ts、runtime/convert-messages.test.ts | nativeFilesWired=false | 基线界面仍可开启未接通能力 | — | — |

## 真实渠道验收

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| V1 | 主模型普通对话答对短问题 | 待验证 | api/responses.ts | 23，普通对话 | 基线通过。HTTP 200，37 | — | — | — |
| V2 | 主模型自动联网，无强制值，有联网证据和回答 | 待验证 | api/responses.ts、tools.ts | 26，自带搜索自动选择 | 基线通过。HTTP 200，253 字，1 个有效来源 | — | — | — |
| V3 | 主模型指定联网，有联网证据、回答且客户端正常结束 | 验证失败 | api/responses.ts、tools.ts | 27，自带搜索强制调用 | 基线失败。HTTP 200，149 字和 1 个有效来源 | 客户端仍报「渠道未调用搜索工具，无法确认已联网。请换模型或关闭搜索。」 | — | — |
| V4 | 默认模型只生成一张低质量图片并由应用处理 | 待验证 | api/images.ts、tools.ts | 30，createToolRun.execute | 基线通过。HTTP 200，img1，中心 RGB(250,0,0) | — | — | — |
| V5 | 把实际生成图片作为原图编辑并处理返回值 | 待验证 | api/images.ts、tools.ts | 31，createToolRun.execute | 基线通过。HTTP 200，img2，中心 RGB(0,0,251) | — | — | — |
| V6 | 实际提取 62 页夹具文末内容，答对校验值 | 待验证 | tests/e2e/fixtures.ts、api/responses.ts | 25，62 页 PDF 文本 | 基线通过。HTTP 200，正确给出随机末页码 | — | — | — |
| V7 | 在同一对话追问两次，前文信息能被正确引用 | 待验证 | api/responses.ts | 23–25，两次追问 | 基线通过。3 次 HTTP 200，先答 37，再答 42，末次能给出前两次数值及文末码 | — | — | — |
| V8 | 换另一模型后普通对话答对短问题 | 待验证 | api/responses.ts | 28，换模型普通对话 | 基线通过。HTTP 200，37 | — | — | — |
| V9 | 换另一模型后自动联网，有证据和回答 | 待验证 | api/responses.ts、tools.ts | 29，换模型自带搜索自动选择 | 基线通过。HTTP 200，155 字，1 个来源 | — | — | — |

## 已有功能回归和交付要求

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| G1 | 保留生成和编辑端点、单图请求与默认 gpt-image-2.6-flare | 开发中 | api/images.ts、api/client.ts、config/site.ts | api/images.test.ts、e2e/images.spec.ts，实测 V4/V5 | 基线 #30、31 各发 1 次生成和编辑请求，默认图像模型，中心色从红变蓝 | — | — | — |
| G2 | 保持 /v1/alpha/search 的原请求体与结果处理，保留回退及手动切换 | 开发中 | api/search.ts、tools.ts、responses.ts | P6 后独立检索，api/tools.test.ts、e2e/tools.spec.ts | 第 18 次请求 HTTP 200，返回 output、results、encrypted_output | 回退要求和双失败待修 | — | — |
| G3 | HTTP 状态和服务端说明可见并脱敏，401、取消、断流不误续答 | 开发中 | api/errors.ts、tools.ts、app/chat-errors.ts | api/errors.test.ts、tools.test.ts、app/chat-errors.test.tsx，浏览器错误用例 | 核对了分类及渲染 | 原有部分分类会替换服务端说明 | — | — |
| G4 | 项目根目录 npm run check 全通过，无跳过或降低断言 | 待验证 | 项目根目录 | 类型、lint、Vitest、生产构建 | 基线 34 文件、343 项单测全过，退出 0 | — | — | A 组 34 文件、382/382，类型检查、lint、构建通过 |
| G5 | 项目根目录 npm run test:browser 通过，限 G6 例外 | 待验证 | tests/e2e | 完整 Playwright 套件 | 基线 129/129 通过，退出 0，无跳过 | — | — | A 组浏览器 129/129 通过，2.3 分钟 |
| G6 | 仅允许原任务列出的远程预览请求数已知失败，保留测试 | 待验证 | api/images.ts、components/assistant-ui/elements/generated-image.tsx | e2e/images.spec.ts「远程图片下载失败时直接预览，刷新后只保留未保存提示」 | 基线原测试通过。另测 5 种时序，均只发 1 次下载和 1 次预览，刷新后均无额外请求 | 文字后到时可观察到预览节点重挂，但未复现额外网络请求 | 按范围不修改该预览行为或请求数断言 | A 组原预览用例通过 |
| G7 | 首屏 JS gzip 不超过 450 kB，重库保持按需加载 | 待验证 | scripts/verify-build.ts、vite.config.ts | 构建插件和 e2e/content.spec.ts | 基线 395.55 kB，上限 450 kB | — | — | A 组 395.55 kB，构建插件通过 |
| G8 | 仅规定范围和单写入者，不动依赖、首屏上限或已验证协议，界面与示例对照 | 待处理 | git diff main...HEAD | 独立审查、截图、依赖文件对照 | 已从本机 main 开任务分支 | — | — | — |
| G9 | 自动化全模拟。真实请求只经指定脚本及目标，密钥不落盘，不超 40 次 | 待处理 | scripts/probe.mjs、tests/e2e/mock-api.ts | 脱敏账本、脚本和最终差异审查 | 阶段 1 共 31 次，含 9 次网关拒绝和 1 次超限，余 9 次只供最终验收 | — | — | — |
| G10 | 最终代码完整验收，最后一轮独立复核无遗留阻塞 | 待处理 | 最终业务提交及后续差异 | 独立复核、测试记录、最终 git diff | 待业务开发完成 | — | — | — |

## 渠道探查

| 编号 | 验收标准 | 状态 | 对应代码 | 对应测试或证据 | 实际验证结果 | 失败原因 | 修复记录 | 最新复测结果 |
|---|---|---|---|---|---|---|---|---|
| P1 | 模型清单及端点类型 | 验证通过 | scripts/probe.mjs | 01 | HTTP 200，共 18 项，其中 9 个 gpt-6 对话模型 | — | — | — |
| P2 | 逐模型温度及代表模型四档强度 | 外部阻塞 | scripts/probe.mjs | 02–17、19–20、23–29 | 两个代表四档都收到已完成响应。另有 9 个温度对照请求被 HTTP 400 拦截 | 60 秒内相同问题超过 5 次被网关拦截，不能判为能力不支持 | 不从网关拦截推断能力，不重复付费探测 | — |
| P3 | 流式先说话再调用，记录事件、阶段和文字传输方式 | 验证通过 | scripts/probe.mjs | 16、20 | 先收到 commentary，随后 web_run，末轮 final_answer | — | — | — |
| P4 | 自带搜索流事件、输出项和引用位置 | 验证通过 | scripts/probe.mjs | 27，交叉核对 26、29 | 无 web_search_call，注释事件和最终 output 均给出同一有效 url_citation | — | — | — |
| P5 | 一次超长输入，保留原始错误 code 与 message | 验证通过 | scripts/probe.mjs | 22 | HTTP 200，流内 response.failed 和 context_length_exceeded | — | — | — |
| P6 | 交回无效参数后不强制，观察是否重调 | 验证通过 | scripts/probe.mjs | 16–18 | 自发重调 web_run 并返回 open 参数 | — | — | — |
| P7 | 三轮真实函数调用后第四轮无工具续答 | 验证通过 | scripts/probe.mjs | 16–20 | HTTP 200，最终消息 252 字 | — | — | — |
| P8 | 兼容协议接收工具并返回函数参数 | 验证通过 | scripts/probe.mjs | 21 | HTTP 200，tool_calls 和 calculate 参数分片 | — | — | — |
