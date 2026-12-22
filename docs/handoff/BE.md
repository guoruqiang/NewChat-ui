# BE 浏览器内运行代码

## 做了什么

### 第一步　可行性验证

本次使用 Apple M4、macOS、Node 25.8.1 和本机 Chrome 159.0.8154.59。在开写界面和任务工具之前，用生产构建与本机测试站点分别套用 deploy/nginx.conf 和 deploy/serve-config.mjs 生成的响应头，检查模型代码运行环境。没有发起 New API 请求。390 × 844 使用移动端视口与触控模拟，1280 × 800 使用桌面视口。没有限速或模拟低端 CPU，网络走本机回环。实体手机、外部链路、实际容器和 nginx 进程未验证。

- 本卡负责人确认引入固定版本 pyodide@314.0.8（MPL-2.0），用于在浏览器内运行 Python 3.14.2。npm 包解包 13,876,577 字节，传递依赖 @types/emscripten@1.41.6（MIT，类型，21,057 字节）和 ws@8.23.4（MIT，Node WebSocket 支持，158,616 字节）均未随浏览器发行。
- 生产构建从本地 npm 包复制 pyodide.mjs、pyodide.asm.mjs、pyodide.asm.wasm、python_stdlib.zip、pyodide-lock.json 到 dist/pyodide/，逐文件比对原包一致。原始大小合计 13,530,536 字节。运行时代码和文件不进入主应用模块图。接入之前及首次构建的首屏脚本 gzip 均为 427,041 字节。

| 策略与视口 | 首次加载到可运行 | print(1) | 空闲 WASM 线性内存 |
|---|---:|---:|---:|
| nginx，1280 | 871.4 ms | 1.5 ms | 30 MiB |
| nginx，390 | 865.8 ms | 1.5 ms | 30 MiB |
| 容器，1280 | 896.9 ms | 1.6 ms | 30 MiB |
| 容器，390 | 834.8 ms | 1.6 ms | 30 MiB |

- 每组使用新上下文，首次访问不加载运行时，探针按 no-store 重新下载。第一组测试服务对 JS、JSON 和 WASM 用 gzip 6，ZIP 原样传输，合计正文 6,385,465 字节，含传输开销 6,386,965 字节。第二组不压缩，正文 13,530,536 字节，含开销 13,532,036 字节。内存取初始化完成时 HEAPU8.byteLength（31,457,280 字节），不含浏览器和 JS 堆等其他开销。四组 print 均输出 1，标准错误为空。
- 主站保持 `script-src 'self' 'wasm-unsafe-eval'` 和 `worker-src 'self'`。普通 [Worker 可以使用 IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/WorkerGlobalScope/indexedDB)，故按 D4 增加独立静态中继文档，只给 sandbox 的 allow-scripts。Chrome 在不透明源中拒绝 blob:null 模块 Worker，改用只含固定引导代码的 [data: Worker](https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker)。仅中继页允许 worker-src data:，connect-src 'none'。程序和本地发行文件通过专用消息端口传递，不进入 URL。隔离层和 Worker 均为不透明源，模型代码接触不到主文档。
- 四组均验证主站存储、Cookie、IndexedDB、同站和外站联网不可用，伪造的完成消息无效，无未处理页面错误。Python 和 JS 都在循环内发出信号，主页面仍可绘制 16–17 帧，调用 `worker.terminate()` 终止，再新建后分别输出 42 和 100。此处手动终止，30 秒产品超时留待第二步测试。
- 第一步结论为**可行**。类型检查、lint、生产构建、构建相关 24 项单测和 4 组 Chrome 探针通过，0 跳过。证据在 `test-results/BE/feasibility.json`、`feasibility-summary.log` 和 `feasibility-blob.log`。已在启动第二步前写下本节。

### 第二步　接入运行、展示与任务工具

- 完整回答中的 python、js、javascript 围栏和编程副本中的 .py、.js 单文件可点「运行」。保留代码高亮与复制。运行编程文件时只用当前决定下有效的正文，不自动使用待接受的版本。切文件或改变审查决定时重置该处的运行状态。
- 终端分别展示标准输出和标准错误，显示退出码、用时、截断、超时，支持复制。没有运行过的片段和文件保留提示。程序输出本身不触发模型请求，点击「交给模型继续」才将结果作为下一问独立发送，不消耗已有草稿、附件或一次性工具选择。
- 工作和编程主任务可声明 run_code。只读差异审查、选区修订、只读子任务不声明。结果作为带真实退出状态的结构化记录进入下一次模型请求和折叠进度。导入的记录只作展示，不自动执行。编程任务区与文件区分别显示本次任务和手动运行的状态。准备失败、运行超时、中途停止或待核对时不标成已经跑完。每次创建独立的隔离环境，用户停止、任务取消或到达 30 秒时限时终止并清理。

## 拿了哪些现成的，自己写了哪些

- 从只读克隆标签 @assistant-ui/react@0.15.42 取不带 .radix 的 elements/code-runner.tsx、terminal-block.tsx 及 utils/duration.ts 中的秒与毫秒格式。沿用运行按钮、运行状态和终端结构，复用现有 surfaces、复制钩子、Markdown、Shiki 和审查工作区，省去重复的代码展示。改写双语文字、两路输出、退出状态、截断与主动发送，登记在 THIRD_PARTY_NOTICES.md。
- 复用已有 useFeature、上下文预检、aui.thread.append、任务工具、取消机制、凭据脱敏和网络错误说明。自行接入静态发行文件、沙箱中继、Worker、执行与结果校验，添加受限的 run_code 工具和相关测试。依赖信息见第一步。

## 对外提供什么

- features.runCode 为站点开关，容器对应 CHAT_RUN_CODE，「设置 → 通用 → 在浏览器中运行代码」按账号保存偏好。站点或用户关闭后不提供运行入口和工具，不加载执行资源。
- src/features/runner/run.ts 的 run(language, code, options) 接受 python、javascript、js，默认 30 秒，可传任务的 AbortSignal。返回 stdout、stderr、exitCode、ms 和 truncated，超时为 exitCode=null 且 reason=timeout。两路各按 UTF-8 字节保留最多 64 KiB，不在多字节字符中间截断。任务工具 run_code({ language, code }) 在相同结果中带上语言。

## 和任务卡不一致的地方，以及原因

- 在生产构建时从本地包直接发出 dist/pyodide/ 文件，避免在 public 下再维护一份二进制。开发服务器仅为相同的五个固定资源提供本机路径，单文件编译固定引导脚本以避免开发热更新模块进入不透明来源的 Worker。无新服务或部署步骤。
- 主文档的策略按 D4 扩展。单独的静态 /runner.html 中继负责启动不透明源模块 Worker，原因和验证见第一步。JS 用 Worker 内存中的临时模块运行，支持顶层 await。主文档与中继均不启用 [JavaScript 字符串求值](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)，施工图示意的 new Function 在该策略下不可用。
- 其他任务工具沿用 32000 字符上限。run_code 自身限制两路输出后保留完整 JSON，避免二次裁切使结果失去退出状态。发回结果沿用预检与追加消息，保留显式编程，运行结果在任务内仅作只读分析。用户消息上只保留缩小授权的 runOutput 标记，不重发之前的附件，不重新授权上一次的目录，不从备份恢复运行参数。
- 旧 CSP 断言从 `script-src 'self';` 改为 `script-src 'self' 'wasm-unsafe-eval';`。同步容器脚本、nginx 断言和浏览器夹具，继续检查来源、隔离、静态资源缺失时 404。站点默认开关字典增加 runCode: true，另测站点关闭、错误类型与容器公开变量覆盖。

## 没做完或有疑问的地方

- 首屏 gzip 比上一卡增加 103 字节，来自开关和上下文接线，未做到字节数完全相同。执行模块和 Pyodide 不在首屏，仍符合 450 kB 上限。
- 实体手机上实际内存、冷启动时间、其他浏览器、真实 New API、实际 nginx 和 Docker 部署、OAuth 内嵌站点未验证。用独立测试检查了 Vite 中间件和开发引导脚本，未启动读取私有配置的开发服务。JS 为模块语义，单次只运行选定代码，不能访问本机文件或安装依赖。30 秒时限从请求执行资源开始计算。
- 当前 Node 25.8.1 安装依赖时有已存在工具的 engines 提示，构建有 Shiki 的重复导入和大块提示。未新增第三方网络加载。完整 npm run check 和 npm run test:browser 依负责人最新指示留到 BF。
- 已达本卡两轮修复上限。末次静态复核确认三处交由 BF 联调。① 同批询问前已生成的 run_code 参数如果包含项目原文，用户答复「只采用附件」后，仍能通过打印带回。现有同批测试仅含独立算术。② 仍在显式编程、或草稿有单次编程时关闭模型本机工具，再用文件结果续问，会追加后才提示模型不支持，当前通过用例先点了「返回聊天」。须兼顾 AW 显式模式优先。③ 输出含 :nwafu-file 标签时，全文搜索和导出仍把标签改为 @文件名，和显示、发送不一致。这三种组合在 BE 未作浏览器验证。

## 动了独占路径以外的哪些文件

- package.json、package-lock.json 固定本卡批准的 Pyodide 及其依赖。THIRD_PARTY_NOTICES.md 登记上游代码和运行时。public/runner.html 为独立静态中继，避免给主页面增加执行模型代码的权限。
- .env.example、config.example.yml、public/config.json、scripts/public-env.ts、src/config/site.ts、src/lib/chat-options.tsx、src/components/layout/settings-dialog.tsx、src/i18n/{zh-CN,en}.ts 接站点、容器和账号偏好及双语界面。scripts/public-config.ts 现有合并逻辑已覆盖新字段。
- src/components/assistant-ui/elements/{message-parts,markdown-text,task-activity,task-recovery,quote}.tsx、src/features/artifacts/code/review.tsx、src/components/layout/use-context-check.ts 将运行按钮与终端接入回答、任务进度和编程副本，沿用上下文确认后发送，并翻译待核对结果，保持运行输出中的文件标签原样显示。src/runtime/{context,convert-messages.test,model-adapter}.ts、src/runtime/model-adapter.test.tsx、src/features/export/{backup,backup.test}.ts 在运行结果作为提问及备份往返后继续限定旧附件和旧图像的范围。
- scripts/{verify-build,verify-release,public-env}.test.ts、src/config/site.test.ts、tests/e2e/{runner.spec,playwright.config,mock-api,release.spec,visual.spec}.ts 补构建、权限、CSP 和运行验收，覆盖两种部署策略。docs/PLAN.md 领卡和交回，追加里程碑记录 docs/handoff/ACCEPTANCE-v0.3.0.md。

## 怎么验证

- 第一轮生产 Chrome 11/11。分别在 1280 和 390 宽、两种 CSP、中文与英文、浅深色界面验证。Python 示例输出「小麦 42」及标准错误 warning，JS 输出 coffee 42。Python 死循环保持满 30 秒后 Worker 关闭，能输入草稿和运行下一段，输出 81。两种协议乘以工作、编程两模式，各两次请求，第二次收到真实 stdout、stderr 和退出码。编程两个文件分别输出 101、303，接受修改后第一份是 202。
- 隔离补测首轮 5/6，超长输出时新用例未正确定位警告。改为按上下文过长的 alertdialog 和限额核对，复跑 1/1，核实点击确认前只有一次请求，复制和发送的结果都是完整 UTF-8 字符，并有截断标记。见 test-results/BE/impl-{targeted,isolation,output}.log。
- 初次开发脚本断言用 @vite 误把 @vite-ignore 注释当成页面导入，改查实际模块路径和注入符号。测试中的消息联合类型先按 data 类型收窄。改动相关 19 个文件、256 项单测全过。Chrome 的 runner.spec.ts 19/19，原有编程、只读审查、CSP 与小工具 13/13，均无跳过。首轮输出见 test-results/BE/{types,lint,unit,build,targeted,regression,assets}.log。首屏 gzip 427,067 B（比接入前多 26 B），入口不含运行器、终端、Worker 或 Pyodide。对照图为 compare-0.png 至 compare-5.png。
- 首轮审查中总控以合成数据复现嵌套普通字符串的凭据字段漏检、缺失结束引号漏遮，及 32 KiB 非法 UTF-8 的 0xff 经解码再编码变成 96 KiB 且没有截断标记。静态检查另见文件工作区不在上下文确认范围内、原显式编程转普通聊天会重传早先附件、按签名恢复调用时漏掉对旧权限范围的核对、动态模块请求失败影响渲染、运行状态和恢复提示需区分。
- 修复前追加的 5 条单测、4 条 Chrome 复现用例均失败，见 fix1-before-{unit,chrome}.log。修复后 21 文件 292 项 Vitest 通过。Chrome 运行器 28/28（含两次实际 30 秒的死循环、下载卡住测试）、旧回归 13/13，手机样式调整后复跑 5/5，无跳过。新增初始化失败断言只查真实工具返回值，避免被工具声明中本就存在的 exitCode 字段影响。
- 复核了凭据与解码边界、任务同批和恢复后收窄范围、文件结果两协议预检与草稿、只读备份标记、超时或中断的说明，分包加载中断后能继续查看正文或纯文字结果。npm run typecheck、改动文件 oxlint --deny-warnings、npm run build、git diff --check 通过。首屏 gzip 427,112 B。见 fix1-{unit,types,lint,build,assets,targeted,regression,mobile}.log，与官方示例并排图 fix1-compare-0.png 至 fix1-compare-7.png，包括 390 像素文件副本和任务终端。
- 第二轮先在两协议复现限定「只采用附件」后新结果丢失、输出标签改写、退出编程换成无本机工具的模型后历史文件不能继续提问、终端分包失败丢状态。新测试修前 5 条单测和 8 条 Chrome 失败，另一个单测复现旧图编辑权未清理，见 fix2-before-*.log。新测试原以为关闭本机工具会同时关闭站点联网和生图，中途 7/8 通过。核对模型设置后，改为准确断言只保留 web_run 和 generate_image，排除旧图编辑和任务工具，未放宽旧用例。
- 限定后区分旧调用与本次执行。若同批发生限定，沿用已有的资料裁剪提示，只附新运行结果、编号和成功状态，不带旧参数。限定后独立发起的下一批照常带工具结果。文件标签在发送气泡和后续请求中逐字保留。分包加载失败时以纯文本保留输出、退出码或超时、用时和截断。
- 最终 21 文件 297 项单测及独立 images.test.ts 的 91 项通过。Chrome runner.spec.ts 34/34，既有回归 26/26，均无跳过。类型、改动文件 lint、构建和 git diff --check 通过。总控复测 dist 首屏 JS gzip 427,144 B，五项运行时文件与 npm 包逐字节一致。见 fix2-{types,lint,unit,unit-images,build,assets,targeted,regression}.log 及 fix2-compare-{0,1}.png。
