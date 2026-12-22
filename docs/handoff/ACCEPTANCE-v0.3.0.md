# NwafuChat v0.3.0 验收报告

全程使用 alpha 上的本机生产构建与模拟接口。浏览器用 PW_CHANNEL=chrome 选择本机 Chrome，截图和日志置于忽略目录 test-results/。真实渠道、手机实机、Office 文件在桌面软件中的显示和部署环境另行核对。

## 结论

**自动化全量通过，建议暂缓发布。** 额外实验确认回退到旧版后恢复运行结果续问会扩大工具权限，Markdown 打印可能还原经字符实体表示的凭据，某些文件名会导致整份备份无法导入。跨页清除 PIN、存储写入失败和限定资料后恢复生图也有未解决问题。详见文末两张复核表。各卡「待合并」表示已在本地提交，发布仍需处理风险及实机核对。

| 最后一次完整命令 | 实际结果 | 失败 | 跳过 | 本地输出 |
|---|---|---:|---:|---|
| `npm run check` | 类型检查、lint、Vitest 70/70 文件、1,366/1,366 项及生产构建全部通过。单测 18.77 秒，命令约 22 秒 | 0 | 0 | [r2-check.log](../../test-results/v03/r2-check.log) |
| `npm run test:browser` | 重新构建后运行 530/530，UI 515、内容 15，耗时 13.6 分钟 | 0 | 0 | [final-browser.log](../../test-results/v03/final-browser.log) |

默认首屏 JS gzip 为中文 **426,202 B**、英文 **449,031 B**，上限 450,000 B。已开启记忆的英文首页实测 **449,576 B**。定时调度器及接线 **1,793 B**，上限 2,000 B。完整命令均返回 0。保留先前失败和复跑记录，次数不累加。

## 里程碑一　聊天与工作、右侧栏、提醒

| 卡 | 已核对的行为 | 证据 |
|---|---|---|
| AW | 轻度单次普通请求、两种协议逐字段核对，中强度走工作，Ultra 需勾选，其他档不主动分工，无推理模型、旧模式备份、手动模式、运行中改档和队列 | chat-options.test.ts、plan.test.ts、unified.spec.ts、tasks.spec.ts、interaction.spec.ts、AW/compare-0.png |
| AX | 两路阻塞、分别完成或停止、切换会话与工作区、临时聊天、折叠进度并存、390 宽度保留草稿 | use-thread-summary.test.ts、side-panel.spec.ts、work-example.spec.ts、AX/compare-0.png |
| AY | 切走后同一任务分片写入检查点及完成历史、待答与失败、已读、刷新、拒绝权限、前台与隐藏、通知跳转 | attention/store.test.ts、attention.spec.ts、AY/compare-0.png 和 compare-1.png |

接手时 npm run check 有 7 项已流出正文不可见。修复中断时的显示后，旧断言原样通过。首次 npm run test:browser 共 294 项，289 通过，5 失败，0 跳过。layout.spec.ts 的 390 发送键缩小，tools.spec.ts 两种宽度的勾选数与 AW 不符，work-example.spec.ts 两协议桌面全页统计了 AX 的第二份成果。详见 AY/initial.log、AY/browser.log。

修复后首次全量复跑 303 项通过，用时 6.0 分钟，跳过 0。见 AY/browser-final.log。第二轮追加保护提问编辑、成果草稿、已打开的其他标签页按会话清未读。两次复审记录与限制见 [AY 交接](AY.md)。

| 最终检查 | 结果 | 跳过 | 首屏 JS gzip | 本地日志 |
|---|---|---|---|---|
| npm run check | 类型检查、lint、53 个文件的 1,154 项单测及构建全部通过 | 0 | 408.82 kB | AY/check.log |
| npm run test:browser | 306 项通过，6.1 分钟 | 0 | 408.82 kB | AY/milestone.log |

## 里程碑二　输入与成果

负责人在 BA 期间将全量检查统一移至 BF。以下均为模拟接口的专项结果，完整命令结果见最终联调。

| 卡 | 已核对的行为 | 证据 |
|---|---|---|
| AZ | 资料、选段和命令，运行中补充与排队、用量估算、双协议建议、取消后再发、窄屏布局 | npm run check 1164 项、Chrome 专项 228 项、停止时序复跑 10 项均通过且无跳过。见 AZ/check.log、targeted-revision1.log、repeat-cancel.log、compare-0.png 至 compare-9.png |
| BA | 双协议按需摘要、选区修改、自动预览、HTML 沙箱、打印文档、本机新建与备份往返 | selection.test.ts、artifacts-v3.spec.ts、BA/compare-0.png 至 compare-11.png |

BA 首轮修复后 18 项浏览器用例、112 项单测及末轮局部修订、HTML 与打印 4 项复测通过，无跳过。旧手动打开场景首次 67/68，修复后原失败用例包含在 10/10 的复测中。首屏 JS gzip 417.61 kB。详见 [BA 交接](BA.md) 及 test-results/BA/review-targeted.log。

## 里程碑三　整理、研究、页面和定时检查

按负责人更新的流程，以下均为模拟接口专项，跳过 0。全量检查移至 BF，各轮有重合用例，未合计。

| 卡 | 已核对的行为 | 证据 |
|---|---|---|
| [BB](BB.md) | 置顶归档、锁定、全文检索、本机记忆、双协议用量 | 首轮 Vitest 210 项、Chrome 33 项通过。末轮 Vitest 587 项、Chrome 7 项通过，首屏 JS gzip 421.65 kB。见 BB/{unit,targeted,build}.log |
| [BC](BC.md) | 分章研究、引用和来源、图表、隔离小工具、桌面和手机框选重画 | 末轮 Vitest 785 项、Chrome 64 项通过，首屏 JS gzip 422.64 kB。见 BC/fix2-{unit,targeted,build}.log |
| [BG](BG.md) | 页面编辑、选区改写、备份往返、三处离线 HTML、后台会话追加和定时提醒 | 初轮 Vitest 179 项、Chrome 12 项通过。旧版空侧栏回归 15/16，修复后扩大至 17/17。见 BG/{unit,targeted,integration}.log |

BG 复核后 188 项单测、17 项 Chrome 专项通过。附加回归 17/18，修正等待最终存档的旧提醒测试后原失败项连跑 2 次通过。见 BG/fix-{unit,build,targeted,integration,attention-retry}.log 和 compare-0.png 到 compare-10.png。

跨标签的项目归属和回答分支修复后，Vitest 46 项、Chrome 7 项及 2 项复测通过。最终首屏 JS gzip 425.39 kB，调度器连同会话接线单独转译压缩后 gzip 1708 字节，运行模块按需下载。见 BG/final-{unit,build,targeted,custom,size}.log。

## 里程碑四　本地文件夹与浏览器内运行代码

按负责人更新的流程使用模拟接口专项，完整检查在 BF 统一运行。同一用例的复测不累加。

| 卡 | 已核对的行为 | 证据 |
|---|---|---|
| [BD](BD.md) | 目录授权与忽略、只读降级、冲突保护、逐文件审查和统一差异 | 末轮 194 项 Vitest、23 项 Chrome 专项，均通过且无跳过。另在本机 git apply --check 和实际应用核对 234 个混合样例，见 BD/patch-extended.log 及 BD 交接 |
| [BE](BE.md) | 运行时冷启动、隔离、终止、手动续问和工作或编程主任务双协议回传 | 第一阶段 4 组探针通过，见 BE/feasibility-summary.log。首轮修复后 292 项 Vitest、28 项运行器 Chrome 和 13 项旧功能回归均通过且无跳过。见 BE/fix1-{unit,targeted,regression,assets}.log 与 BE/fix1-compare-0.png 至 7 |

BE 第二轮复核后，22 文件 388 项单测、34 项运行器 Chrome 和 26 项旧功能回归通过，跳过 0。入口 JS gzip 427,144 字节，较 BD 多 103 字节。Pyodide 五个静态资源与 npm 包逐字节一致，不在首屏。详见 BE/fix2-{unit,unit-images,build,assets,targeted,regression}.log 与 [BE 交接](BE.md)。

## 里程碑五　BF 联调和发布验收

### 验收口径

在本机 Chrome 159.0.8154.59 上运行，Node 25.8.1，使用 `PW_CHANNEL=chrome`、项目内 Playwright 夹具和生产构建。UI 矩阵按浅色 Responses、深色 Chat Completions 分配，独立协议用例另验两种请求。模拟的窄屏、隐藏页面、时钟、权限和通道返回只说明对应条件下的行为。未针对每个主题重复运行另一种协议的整组矩阵。

- 体积按每个脚本分别 gzip 后求和，共享依赖只算一次，单位 1 kB = 1,000 B。默认配置下分别核对访客和已登录首页的实际脚本，中文只加载入口，英文另载 22,829 B 的词表。调度器接线按独立转译压缩计算，已包含在入口中。
- BE 接入时相对 BD 的 427,041 B 增加 103 B，未达到该卡“体积不变”的字面条件。最终默认中文入口比 BD 小 839 B。Python、搜索索引、记忆管理、图表、PDF、侧栏、页面编辑器、离线导出及用量面板均分包，定时执行逻辑按需加载。
- 构建有 Vite 的大分块提示和 Shiki 引擎同时静态、动态导入的提示。已验证这些资源不进入默认首屏。旧版和本次测试文件均保留，完整运行未启用重试。

### 各卡验收项和证据

下表的浏览器文件位于 `tests/e2e/`，单测文件位于 `src/` 或 `scripts/`。截图和完整输出保存在当前工作区的 `test-results/`，不进版本库。表中的“通过”指自动化测试在所列条件下通过。

| 任务 | 验收结果 | 直接证据 |
|---|---|---|
| [AW](AW.md) | 两种协议低档各 1 次，默认轻度，旧 auto 读低档。中档启用工作，Ultra 需单独勾选并传 ultra，只有该档允许主动分工。运行中换档影响下一问。 | unified.spec.ts、lib/chat-options.test.ts、runtime/tasks/plan.test.ts |
| AW | 无推理模型不展示和发送强度。编程优先。站点或用户关闭合并后手动选择模式。显式保存的旧模式保留，未记录模式的旧备份只恢复已有数据。 | unified.spec.ts、release.spec.ts、tasks.spec.ts、interaction.spec.ts |
| [AX](AX.md) | 两个子任务同时运行、转为完成、单独停止与切换会话，临时聊天和消息内进度均可用。390 全屏开关保留草稿。 | side-panel.spec.ts、work-example.spec.ts、components/layout/side-panel/use-thread-summary.test.ts |
| [AY](AY.md) | 切走后继续流式接收并落历史。分别标记待答、完成、失败。消息正常落库时打开终态后清未读，拒绝系统权限不再询问，铃铛仍可用。 | attention.spec.ts、features/attention/store.test.ts、schedule.spec.ts |
| [AZ](AZ.md) | 模拟中文选字不误开两个菜单，资料和选段实际进入请求及消息，附件和历史条数改变用量。队列按编辑后内容发送，长问、表情与后项一起预检。 | composer.spec.ts、components/assistant-ui/elements/composer-trigger.test.tsx |
| AZ | 建议关闭时无额外请求，开启后每个成功轮次增加一次。进度询问默认关闭，主动点击才请求，失败保留原任务与队列。 | composer.spec.ts、release.spec.ts |
| [BA](BA.md) | 重复段落只替换选区，保留其余字节。关闭自动预览后保留手动入口。空白成果可编辑、保存、刷新与下载。打印页面使用本地资源。 | artifacts-v3.spec.ts、artifacts.spec.ts、features/artifacts/selection.test.ts |
| [BB](BB.md) | 置顶、归档、锁定在刷新和备份后保持。锁定屏蔽全文检索及项目、记忆上下文。PIN 连错 5 次冷却 30 秒。500 个会话建索引时可输入。 | organize.spec.ts、features/lock/pin.test.ts、features/search/index.test.ts |
| BB | 两种协议按日、模型、对话核对次数和 token。生成与编辑图像按图像模型单独计数。缺失 usage 只记次数。关闭或删除记忆后下一问不再发送，跨页迟到提取不会恢复删除项。备份保留记忆与整理状态并排除凭据。 | images.spec.ts、organize.spec.ts、release.spec.ts、features/usage/store.test.ts、features/export/backup.test.ts |
| [BC](BC.md) | 研究报告验证章节、引用和来源。图表错误回显源码。小工具不能读主站存储或 Cookie，网络探测被拦截。框选编辑提交 mask，保留原图和新图。 | visual.spec.ts、components/assistant-ui/elements/chart-block.test.tsx、runtime/tasks/{plan,engine}.test.ts、lib/api/images.test.ts |
| [BG](BG.md) | 页面刷新和备份往返保留块内容，只改写选区。单次失败保留未保存输入，重试不重复新建或追加。页面、会话、成果的单文件 HTML 在断网和禁用脚本下仍显示，检查凭据及外部加载。 | pages.spec.ts、share.spec.ts、features/pages/{blocks,store}.test.ts、features/share/offline.test.ts |
| BG | 隐藏页面到点写回原对话，关闭后只计错过次数。暂停不触发，同时到期不重复。切换主模型后仍按保存模型和协议发送，打开归档提醒不解除归档。 | schedule.spec.ts、features/schedule/runtime.test.tsx、features/schedule/runner.test.ts |
| [BD](BD.md) | 模拟授权下外部改动拦截写回。只读路径隐藏写回，拒绝路径穿越和越权。补丁解析外另做 234 组本机 Git 检查与实际应用。 | folder.spec.ts、features/workspace-folder/{folder,gitignore}.test.ts、features/artifacts/code/patch.test.ts、BD/patch-extended.log |
| [BE](BE.md) | 本地 Python 和 JavaScript 实际执行，死循环在 30 秒后终止且页面能继续操作。无网络，超限输出截断并注明。禁用不加载运行时，未运行有标识。运行引擎不进首屏，少量接线成本见下。 | runner.spec.ts、features/runner/{run,task}.test.ts、BE/feasibility-summary.log |
| BF | 完整检查、双协议、界面矩阵、隐私隔离、首屏和旧路径回归。 | acceptance-v3.spec.ts、release.spec.ts、verify-build.test.ts、verify-release.test.ts、下列独立验证 |

### 界面矩阵与官方对照

[本机离线图册](../../test-results/BF/index.html) 收录 21 个场景，每组 21 张，桌面和窄屏各 84 张。原图路径为 `test-results/BF/matrix/序号-场景-语言-宽度-主题.png`。对照图左侧是 `@assistant-ui/react@0.15.42` 的 `apps/docs/public/screenshot/examples/chatgpt.png`，右侧是本次运行所截界面。对照图按下表排列，另有 [补充对照](../../test-results/BF/compare-8.png) 记录顶部操作、双协议进度询问、离线文件文字对比度、PIN 保存失败与中断提醒。

| 语言和视口 | 浅色，Responses | 深色，Chat Completions |
|---|---|---|
| 简体中文 1280 × 800 | [0](../../test-results/BF/compare-0.png) | [1](../../test-results/BF/compare-1.png) |
| 简体中文 390 × 844 | [2](../../test-results/BF/compare-2.png) | [3](../../test-results/BF/compare-3.png) |
| 英文 1280 × 800 | [4](../../test-results/BF/compare-4.png) | [5](../../test-results/BF/compare-5.png) |
| 英文 390 × 844 | [6](../../test-results/BF/compare-6.png) | [7](../../test-results/BF/compare-7.png) |

| 序号 | 取证场景 |
|---|---|
| 01–07 | 首页、强度菜单、中档任务运行、Ultra 两路分工、右栏进行中和已完成、铃铛 |
| 08–14 | @ 资料菜单、选段引用、局部修改、搜索、锁定、记忆设置、用量 |
| 15–21 | 研究报告、图表和小工具、页面编辑器、离线文件、定时管理、模拟目录写回、本地 Python |

每组由 `acceptance-v3.spec.ts` 的 7 条用例实际操作。英文版保留中文示例输入、模型正文和文件名。复核首页、右上开关、内联进度、窄屏全页右栏及成果、移动端输入框和菜单。图册在断网且禁用脚本的 Chrome 中以两种宽度打开，223 个路径均有效，168 张原图尺寸正确，页面无横向溢出。 见 `BF/gallery-final.log`。

### 依赖与独立核对

- 版本文件和锁文件均为 0.3.0。49 项直接依赖的固定版本与锁记录及本机包一致。BF 没有新增依赖。与 v0.2 相比，现有间接依赖 `remark-parse@11.0.0`、`unified@11.0.5`（MIT）改为直接声明。BE 增加 `pyodide@314.0.8`（MPL-2.0，npm 解包 13,876,577 B），其余新增传递依赖和许可证见 [BE](BE.md)。另核对上游标签中的 21 个元素、耗时工具和 MIT 声明。
- 本地 Python 运行所用 5 个文件合计 13,530,536 B，与安装包逐字节一致。BE 可行性探针在本机 Chrome 运行，首次可用 834.8–896.9 ms，WebAssembly 线性内存 30 MiB。该指标不等于进程总占用。窄屏由浏览器模拟。见 `BE/feasibility-summary.log`。
- 解包 `AT/files/` 和 `work/files/` 的 2 份 DOCX、2 份 XLSX、1 份 PPTX。39 个 XML 与关系文件解析正常，25 个内部目标均存在，无外部关系。两份表格分别 5 和 4 行，公式单元格为 0。演示稿 3 页，文档共 2 张表、1 处图片。`AU/files/` 两个代码 ZIP 可解压，已接受包只含 layout.css，与完整包里同一文件的字节一致。
- 枚举 6 个 HTML 资源和 404 个 JS 文件，549 处静态引用与 406 处字面值动态引用均未发现外部或缺失目标。另有 2 处动态表达式，不能仅由字面引用扫描证明其运行行为。32 个浏览器测试文件已登记，70 个单测文件，原 v0.2 的 68 个测试文件仍在。见 `v03/final-independent.log`。

### 隐私边界

- 两种协议检查请求目标、授权头、地址、正文、浏览器控制台和未处理错误。聊天密钥只到站点配置的 `apiBase`，OAuth 访问令牌只到指定授权服务。凭据样例来自夹具。
- `release.spec.ts`、`runner.spec.ts` 和 `visual.spec.ts` 覆盖来源链接、历史 Markdown、图片、沙箱、Worker、搜索、记忆、用量、备份、下载和离线文件。外站图标保持关闭。浏览器夹具拦截未声明的请求。
- 代码和原始文件下载按原字节保真，发现凭据时阻止带出并显示原因。文本导出按字段处理，包括 CSV 其他列及 Office 格式化后重新拼合的文本。检测范围见[部署指南](../DEPLOY.md)，不能保证识别任意二进制内嵌、未知格式或重新编码过的凭据。
- 使用 nginx 模板与本机运行容器配置脚本所得响应头，实际执行同站运行器和小工具的隔离用例。没有启动目标容器或生产 nginx。测试使用独立模拟数据，没有向真实 New API 发送请求。

### 旧路径与跨版回退

在项目忽略目录内从 `e3d0d98` 导出仅含构建所需源码的快照，沿用本机已安装依赖。使用同一个浏览器上下文、地址与账号，按请求切换两份实际生产构建，模拟 API 和目录授权，未切换分支。它能检查同源存储读写，不能替代对历史镜像及目标部署的演练。

| 验证方式 | 结果 |
|---|---|
| 旧版 → 新版 → 旧版 → 新版 | 3 次普通提问、3 个请求，重开历史不产生模型请求。见早期独立核对 `v03/rollback.log`。 |
| 两协议的低档普通问答 | v0.2 低、v0.3 轻度、v0.3 全关手动聊天各 1 次。Responses 逐字段相同。Chat Completions 只增加 BB 的 `stream_options.include_usage=true`。 |
| 工作断流、恢复和备份 | 两协议均双向切换。断流时已存的文字进入恢复请求，完成后修改文件，接受值 42，再切版本仍下载 42，备份原件仍为 21。每组 5 次模型请求。 |
| 编程断流 | 先按编号读文件，断流换版后确认继续，接受并下载修改，切回原版本再读。两协议均双向通过，每组 4 次请求。 |
| 选区或本地目录任务中断 | 旧版可显示恢复按钮，点击确认后授权摘要不匹配，展示无法继续且不新增请求。切回新版也不会当普通任务执行。两协议各验证选区 3 次、目录 2 次请求。 |
| 备份模式 | v0.2 实际导出的 JSON 没有 `custom.mode`。旧格式导入不自动授予工作、编程权限。本机原有的显式模式和包含模式的备份仍保留模式。v0.3 关闭全部新开关后另测导回的编程模式、已接受版本和原件关联。 |

最后一轮对照使用 `v03/final-rollback.log` 的 22 组场景。第一次补充回退实验里，测试脚本在对话存入前就取第一条记录，并过早判断旧版没有恢复按钮。已改为等存档和按钮真正出现，再点击确认并核对请求数。前次观测由完整实测取代。

### 全量与增量复核中发现的问题

- 首次 `npm run check` 通过 1,343 项单测。浏览器第一次运行中断，日志 `v03/browser-interrupted.log` 不作全量结果。首次跑完 514 项，511 通过、3 失败、0 跳过，见 `v03/browser.log`。手机引文选区在滚动结束前被清除，另两处是 1280 和 390 宽度的工具菜单仍只期待一个勾选项。已按实际交互和两个功能的名称及默认状态修正。
- 单独的英文窄屏矩阵曾出现关闭侧栏后焦点又回到开关。已增加立即输入的检查及键盘归焦检查。滚动至顶部时复制、编辑与右上角开关的重叠已修复。见 `BF/before-close-panel.png`、`BF/before-quote.png`、`BF/independent-quote.log` 和 `BF/top-controls{,-before}.png`。
- 先前中文入口 427,754 B，加英文词表 22,624 B 为 450,378 B。第一轮加入英文构建门槛后，构建曾以 450,956 B 失败，见 `BF/r1-size-before.log`。把原有登录对话框改为主动打开才加载，访客登录、OAuth、设置和双语布局 97 项通过。
- 核对了跨页记忆删除、旧任务快照、归档任务提醒和定时使用正确的模型。工作状态关闭或恢复、慢读资料时的中文选字和前项改变后后项的队列限制有单独用例。研究按章节使用检索依据，检索失败、重复证据和完成后额外请求均有断言。
- 第一轮全量 `v03/r1-check.log` 为 70 个文件 1,362 项单测通过，首屏中文 426,050 B、英文 448,879 B，调度器及接线 1,793 B。 浏览器 525/525 通过，0 跳过，14.0 分钟，见 `v03/r1-browser.log`。
- 第二轮 `v03/r2-browser.log` 耗时 13.9 分钟，529/530 通过，1 失败，0 跳过。`organize.spec.ts:312` 输入和读取文本后再找「正在建立索引」，此时已显示搜索结果，未见这条短暂提示。现场见 `BF/search-index-r2.md` 与 `BF/search-index-r2.png`。
- 保留原断言，单独运行 `npm run test:ui -- --repeat-each=5 --workers=1 --output=test-results/BF/search-reruns -g '500 个会话分批索引期间可输入'`，5/5 通过，20.9 秒。另记录未加延迟的真实输入事件，输入时已读 16/500 条、提示仍在，随后读完并定位结果。见 `v03/search-original-repeat.log`、`v03/search-input-timing.log`。默认配置全量复跑时这条也通过。原用例在建索引很快时仍可能误报。

### 两轮后的专项复测

- 工作任务消费图像响应的路径与普通对话不同。修复后两种协议均直接按图像请求结算。独立复查的图像调用各 1 次，实际输入 25、输出 40。未返回用量的请求只累加次数。
- 资料范围收窄时保留原始版本和授权边界。分别验证两个协议，恢复后限定范围内的新稿可列出、读出、修到 v2，旧稿不可用。撤销后恢复原授权，再限定时重新划界。
- 批量解锁在已加载会话内覆盖普通、归档、置顶和未发草稿。模拟写入失败时保留原 PIN，可重试。其他标签看到同编号、同为 interrupted 的中间存档时，不会清掉已落库的最终断流结果。
- 写入失败的手稿在其他页面正常操作时保留，另一标签删除该页不会被自动写回。UTF-8 文本即使原来含 U+FFFD 仍检查旧凭据，普通文本与二进制原件字节未变。英语词表的静态依赖纳入按需模块禁入检查。
- 复现和复测分别保存，各次运行不相加。见 `BF/r2-*.log`、`v03/final-regressions.log`、`v03/final-original.log`、`v03/final-independent.log`、`v03/final-rollback.log`。
- 在 `folder.spec.ts` 验证退出编程后导入审查，轻度重生成只发送审查内容。另测解除限定后恢复项目指令。运行器测试覆盖同批权限变化、显式或单次编程时禁用本机工具。搜索与 Markdown 导出保留输出中的文件标记，同时隐藏凭据。
- 队列预检只能估算已知输入，尚未生成的回答长度未知。BG 的自动任务先开始、另一标签随后手动发问仍沿用原手动发送路径，该方向未验证。

### 全版本审查后补做的实验

三个方向分别复核验收证据、隐私与体积、旧版回退。以下使用独立浏览器上下文和项目现有夹具，未改产品代码或已登记用例。日志中的 PASS 表示实验复现了所述行为，可能包含已确认的缺陷。以下实验不计入 530 项。

| 复查项 | 结果与影响 | 证据和建议 |
|---|---|---|
| 运行结果续问的授权 | **回退存在风险。** 在回答代码块运行 JS，切到工作模式，点「交给模型继续」，随后断流。保持 v0.3 刷新后确认恢复，两协议都没有文件工具。改为同源 v0.2 后确认恢复，两协议都获得 `read_file` 和 `write_file`。新版本的 `scopeOf` 未区分 `runOutput`，旧版按普通工作任务授权。 | 只核对工具声明，未调用写入工具。这里的写入是本机成果，未验证或授予操作系统目录写入。回退后不要恢复此类任务。见 `src/runtime/tasks/{files,recovery}.ts`、`v03/final-output-resume.log`、`v03/limit-rollback-output.log`。 |
| Markdown 打印时的二次解析 | **打印隐私检查未通过。** 在同一份 Markdown 编辑稿内放入模拟凭据的明文及字符实体形式。1280 和 390 下，明文已隐藏，后者经 Markdown 解码后能在打印文档中读到。 | `src/features/artifacts/pdf.ts` 在渲染前脱敏。仅检查调用系统打印前的 DOM，无真实凭据或外发请求，未生成实体 PDF。避免打印含敏感内容的文稿。见 `v03/limit-pdf-entities.log`。 |
| 文件名脱敏和整批备份恢复 | **导入失败。** 上传名称匹配凭据规则的 JS 文件，生成编程修改建议。取消包含原件后导出，成果名与扩展名一起被隐藏。导入调用 `fileKind` 时被拒。v0.2 也能复现。v0.3 另加入一条普通对话，导回后仍只有原来的 2 条。普通文件名对照组成功增到 4 条。 | 取消勾选原件无法解决这个文件名问题。清空数据前需验证备份可读，并另存重要内容。见 `src/features/export/{backup,task-record}.ts`、`src/features/artifacts/types.ts`、`v03/limit-backup-name.log`、`v03/limit-backup-mixed.log`。 |
| 启用记忆后的首屏 | **两种语言仍达标。** 已登录且曾主动开启记忆的账号，在欢迎页会额外加载 545 B 的本地记忆读取模块。中文 426,747 B，英文 449,576 B，最少剩 424 B。两个首页均无模型请求。 | 构建的静态图统计不含这次按偏好加载。未开启时不加载，记忆管理面板仍独立分包。见 `v03/final-memory-home.log`。 |
| 混合页面导入 | **独立实测通过。** 常规浏览器用例导入后只数同名页面。另按表格、图片、标题、引用、列表、段落、代码的顺序逐项比对本地存储。7 块及图片字节一致，5 处来源指向导入的助手消息，原页面未改变。 | 本机补验见 `v03/final-page-content.log`。完整的 7 块相等断言未纳入常规浏览器测试。 |

### 第二轮增量复核中仍存在的问题

按负责人要求本卡最多修复两轮。以下额外实验不计入自动化通过总数。建议在发布前优先处理手稿丢失、锁定元数据覆盖和重复生图。

| 场景 | 实测与影响 | 现阶段操作建议及本地日志 |
|---|---|---|
| 旧标签清除 PIN | 另一个标签在前一页加载后新建并锁定的会话可能被漏掉。旧页会移除 PIN，存储里仍有锁定项。另一页后来增加的置顶也可能被旧的会话元数据覆盖，实测置顶从有变为无。 | 先刷新再清除 PIN。已实测刷新、重新设置 PIN 后可打开漏掉的会话。见 `v03/limit-pin-later.log`、`v03/limit-pin-metadata-final.log`。 |
| 已由别页删除的手稿 | A 保存失败，乙页删除 A，甲页新建 B 时仍保留 A。甲页继续编辑 A 时提示已更改，未落库手稿和新输入从列表消失。 | 保存失败时先复制未保存文字，避免同时操作同页。见 `v03/limit-page-deleted.log`。 |
| 两次操作重叠且存储失败 | 在 A 的编辑写入未完成时立即新建 B。模拟 A 写入因配额失败、B 成功后，旧标题取代了未保存的输入，错误提示也消失。 | 遇到存储错误请保留并另存输入，检查空间后再操作。见 `v03/limit-concurrent-page.log`。 |
| 工作任务的远端图片下载不返回 | 图像接口先返回一个 URL，下载期间没有进度。模拟时钟前进 121 秒仍在等待，总任务时限后才被取消。未实测真实外站。 | 卡住时主动停止。见 `v03/limit-image-idle.log`。 |
| 已限定资料的生图恢复 | 选择「只采用附件」后生图成功，正文断流。确认恢复时若模型换编号再发同样生图参数，Responses 模拟图像接口累计收到 2 次请求。未限定时同样流程只收到 1 次。可能额外计费。 | 恢复前检查已有图片，避免再次委托同一操作。见 `v03/limit-image-repeat.log`。 |
| 消息无法落库时另页误清未读 | 在旧标签打开中间存档前让后续消息写入持续失败，未读能写入。执行页收到新正文，旧页重现时只比对到同一份旧存档，未看到的提醒消失。 | 出现存储失败时回到执行页保留结果。见 `v03/limit-unread-stale.log`。 |
| 构建单测的正例夹具 | `scripts/verify-release.test.ts` 两处正例给首屏计算和懒加载检查传入不同模块清单，不能据此独立证明整图有效。 | 另用同一份依赖图证实英语与大模块同包会拒绝，分包通过，3 项间接误载均拒绝。真实构建与浏览器冷启动也单独核对。见 `v03/final-lazy.log`。 |

## 待负责人核对

1. 用真实渠道核对各模型的 `xhigh`、`ultra` 支持与计费，按能力逐档开放。比较轻度和中档实际请求数、费用，确认分工遵从性、深度研究的检索次数与来源质量。
2. 核对 Chat Completions 的 `stream_options.include_usage` 和 Responses 的末尾用量，比较图像生成、遮罩编辑与 New API 控制台。用量页仅表示本机收到的数字。实际渠道兼容性未验证。
3. 在真实手机核对 Python 首次加载、内存与终止，实际中文输入法、通知权限、后台节流和页面冻结。定时检查只在页面开着且浏览器允许执行时运行。
4. 用有备份的测试目录核对 Chrome 和 Edge 的原生授权、冲突和写回，以及其他浏览器的只读路径。写回前有检查，外部程序仍可能在最后一次比较和系统写入之间改动文件。
5. 用桌面 Word、Excel、PowerPoint 打开样例，核对分页、图表、字体、单元格类型和来源。在实际打印对话框保存 PDF 并检查版面。
6. 在目标静态站点和容器核对安全响应头、同站 Pyodide、OAuth 内嵌登录与预览，演练同源回退。PIN 只防旁人翻看，不加密。v0.2 不识别该锁，回退时应保护设备和站点数据。
