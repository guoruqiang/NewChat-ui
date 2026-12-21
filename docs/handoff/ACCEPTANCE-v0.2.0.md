# NwafuChat v0.2.0 验收报告

## 结论

**有条件可发布**，工作、编程和普通聊天均已通过模拟验收，发布前仍需负责人核对真实密钥与两种渠道、手机实机、Office 文件及静态和 Docker 部署回退。

验证范围为本地 `alpha`，从 `fdcf6ea` 之后的首个提交 `7adc4ce` 起。所有自动化请求使用模拟接口，浏览器运行本机生产构建。未更改版本号、发布标签或线上环境。测试文件以仓库根目录为起点，截图保存在本地忽略目录 `test-results/`。

### 最后一次全量验证

| 命令 | 结果 | 跳过 | 首屏 JS gzip |
|---|---|---|---|
| `npm run check` | 类型检查、lint、49 个文件的 1,103 项单元测试、生产构建均通过 | 0 | 406.47 kB |
| `npm run test:browser` | 生产构建及 19 个文件的 274 项浏览器测试全部通过，用时 5.5 分钟 | 0 | 406.47 kB |

本机输出在 `test-results/v02/AV-confirmed-{check,browser}.log`。对生成目录独立复算，入口计 406,471 字节，低于上限 43,529 字节。检查 368 个 JavaScript 文件的静态模块引用，缺失和外部导入均为 0。首页引用的 6 个资源均存在。体积复算、下载样例读回及截图核对输出见 `test-results/v02/AV-independent.log`。

[工作示例](#工作模式示例) · [编程示例](#编程模式示例) · [本机截图与样例索引](../../test-results/AV/index.html) · [新增依赖](#新增运行时依赖与加载成本) · [待负责人核对](#待负责人核对)

## 第一步　双语与工作模式

| 完成门槛 | 结果 | 证据 |
|---|---|---|
| 现有界面中英切换 | 通过 | `tests/e2e/language.spec.ts` 覆盖启动、七类设置、登录、OAuth、附件、工具、备份与错误。`interaction.spec.ts` 在等待批准时切换语言，草稿和答复保留，提示与工具说明逐项相同 |
| Responses 完成规划、分工、补充、汇总 | 通过 | `tests/e2e/interaction.spec.ts` 的 responses1280、responses390 在两路子请求阻塞时补充“只采用附件，不再联网”，核对后续主子请求均移除搜索，再拒绝联网、更新计划并汇总 |
| Chat Completions 完成同一流程 | 通过 | 同一文件的 chat1280、chat390 通过模型设置选择兼容接口。两协议均为 4 次主请求、两项分工各 2 次，全部 `store: false` |
| 普通聊天请求体和行为不变 | 通过 | `src/runtime/tasks/engine.test.ts` 对照两协议首轮完整请求、工具和末轮规则。`src/lib/api/tools.test.ts` 保留四轮、声明、去重、权限与回退。`tests/e2e/tasks.spec.ts` 关闭工作后仍能阅读旧记录且只发送一次普通请求 |
| `npm run check` | 通过 | 43 个测试文件、1,042 项测试全部通过，跳过 0。类型、lint、生产构建通过，首屏 JS gzip 404.94 kB。英文分块 gzip 15.19 kB，首次中文不加载 |
| `npm run test:browser` | 通过 | 225 项全部通过，跳过 0，耗时 3.8 分钟。含原有 UI、内容与新增双语、任务回归。两条命令的本地输出在 `test-results/v02/stage1-final-{check,browser}.log` |

第一轮浏览器回归 223 项通过、1 项失败。原 `layout.spec.ts:616` 精确核对加号菜单的命令，新增的“工作”需要有选中状态。AO 修复 `de7a240` 将互斥模式放进单选组，工具继续原来的多选方式。原断言保留，另加键盘切换和勾选状态用例。13 项菜单专项通过后重新执行两条完整命令。

### AM 至 AQ 验收项对照

| 卡 | 验收项 | 结果 | 证据 |
|---|---|---|---|
| AM | 英文浏览器首次中文、刷新保持英文、立即切回中文 | 通过 | `tests/e2e/language.spec.ts` 的“英文浏览器首次中文”4 个主题与宽度组合 |
| AM | 账号、附件、输入、设置和任务不丢失，没有新增模型请求，英文按需加载 | 通过 | 同文件检查接口计数和词表资源。`tests/e2e/interaction.spec.ts` 的“任务等待时更改语言”核对请求和草稿 |
| AM | 缺词、占位参数、禁用存储、无效偏好 | 通过 | `src/i18n/index.test.ts` 的词表逐项比较、偏好回退和禁用存储 |
| AN | 英文启动异常、访客登录、密钥切换 | 通过 | `tests/e2e/language.spec.ts` 的“英文启动配置异常”“英文访客”“英文多密钥” |
| AN | 英文附件超限、工具、导入导出和错误重试 | 通过 | 同文件的“英文附件超限”“英文错误重试”，保留原始文件名、上游原因和用户正文 |
| AN | 中文回归、390 宽度英文标签、键盘、选字回车、浅深主题 | 通过 | 全套浏览器用例及 `test-results/AM/compare-0.png`、`test-results/AN/compare-{0,1}.png` |
| AO | 两种协议规划、计算、修订与总结 | 通过 | `src/runtime/tasks/engine.test.ts` 的“工作按编号计划、计算、核对、汇总”，`test-results/AO/compare-{0,1}.png` |
| AO | 重复编号、无效工具、缺少结果、断流 | 通过 | 同文件的“整批预检”“没有成功结果的步骤”“缺少结束事件” |
| AO | 401、429、额度与上下文不足、无数据超时和预算 | 通过 | 同文件的 HTTP 参数化用例、120 秒无数据、主轮次和输出上限 |
| AO | 聊天不声明工作工具，保留旧行为 | 通过 | 两协议普通聊天回归、`tests/e2e/tasks.spec.ts`“新会话回归聊天” |
| AP | 两路确实在途、反序、去重、失败隔离、单路超时 | 通过 | `src/runtime/tasks/scheduler.test.ts` 的“阻塞两路证明同时在途”及“等待超时”，主任务只收到成功结果和失败原因 |
| AP | 暂停派发、单独或全部取消、排队、累计和共享上限 | 通过 | 同文件的“三路并发上限”“主子任务共享 60 次额度”，`src/runtime/tasks/interaction.test.ts` 暂停屏障 |
| AP | 禁止递归、越权和未授权联网，停止后不发请求，迟到不能覆盖 | 通过 | scheduler 测试绑定 F 编号、独立搜索和取消信号。`test-results/AP/compare-{0,1}.png` 核对额度与独立开关 |
| AQ | 调整后续分工、拒绝后不执行 | 通过 | `src/runtime/tasks/interaction.test.ts` 的“拒绝后同批搜索不执行”，`tests/e2e/interaction.spec.ts` 核对两协议补充后的声明 |
| AQ | 确认、继续、重试连续操作只生效一次 | 通过 | 单测重复决定与恢复，浏览器双击确认和“连续点击重试”核对请求次数 |
| AQ | 取消后队列不自动运行，切会话不串线 | 通过 | 浏览器“排队提前移除”核对只发指定三问，“切换会话不串入等待决定”核对两条历史 |
| AQ | 键盘与手机确认、停止，展开分工与公开子对话 | 通过 | `tests/e2e/interaction.spec.ts` 的 1280、390 确认和单独停止。`test-results/AQ/compare-{0,1}.png` |

## 第二步　恢复与成果

| 完成门槛 | 结果 | 证据 |
|---|---|---|
| 中断后可查看、可确认恢复 | 通过 | `tests/e2e/recovery.spec.ts` 中两个协议、两种宽度均保留最后片段。刷新后仍为 2 次主请求，双击继续后合计 4 次，已完成的检索合计仅 1 次。原消息与恢复消息是同一问题的两个分支 |
| 工作模式示例 | 通过 | `tests/e2e/work-example.spec.ts` 4 个组合均交付报告与对比表，修改后重新打开第 2 版。见下表 |
| 编程模式示例 | 通过 | `tests/e2e/coding.spec.ts` 4 个组合均核对只接受 CSS、静态预览、ZIP 下载和原件。见下表 |
| `npm run check` | 通过 | 47 个文件、1,076 项全部通过，跳过 0。类型、lint、生产打包通过，首屏 JS gzip 406.08 kB |
| `npm run test:browser` | 通过 | 257 项全部通过，跳过 0，耗时 4.8 分钟。输出见 `test-results/v02/stage2-{check,browser}.log` |

### 工作模式示例

`tests/e2e/work-example.spec.ts` 的“工作示例 · 附件分工、中途限制、修改下载和刷新”分别在 1280、390 下使用 Responses 浅色与 Chat Completions 深色。以下 `*` 代表 `{1280,390}-{light,dark}`，对照图在 `test-results/work/compare-{0,1,2,3,4}.png`。

| 步骤 | 结果与实际核对 | 对应截图或文件 |
|---|---|---|
| 1. 上传两份资料，比较滴灌、微喷、沟灌 | 通过。首个主请求列出计划。两路分工同时在途，资料整理仅收到田间调研，数字核对收到调研和报价 | `test-results/work/delegation-*.png` |
| 2. 追加“只采用附件，不再联网” | 通过。两个子任务下一轮和主任务后 4 轮都带上补充要求，撤掉联网工具。合计 5 次主请求、4 次子请求 | `test-results/work/delegation-*.png` |
| 3. 汇总冲突和缺失项 | 通过。指出滴灌 120 与 125 元的差异、三项运费缺失和沟灌节水率空缺，交付报告和对比表 | `test-results/work/result-*.png` |
| 4. 修改结论并下载报告 | 通过。将结论改成先核实滴灌单价与运费，保存为第 2 版。预览和 DOCX 正文均含新结论，文件没有强制分页。Office 的实际页数待核对 | `test-results/work/report-*.png`、`test-results/work/files/灌溉报告.docx` |
| 5. 下载表格 | 通过。4 行含表头，120、125 为数字，运费为空，沟灌节水率为空 | `test-results/work/table-*.png`、`test-results/work/files/方案对比.xlsx` |
| 6. 刷新重开 | 通过。原会话打开第 2 版，编辑内容逐字一致，主请求次数没有增加 | `test-results/work/restored-*.png` |

### 编程模式示例

`tests/e2e/coding.spec.ts` 的“编程示例 · HTML 保持不变、只接受 CSS、预览、下载和刷新”使用相同四组宽度、主题和协议。对照图在 `test-results/AU/compare-{0,1,2,3}.png`。

| 步骤 | 结果与实际核对 | 对应截图或文件 |
|---|---|---|
| 1. 上传 index.html、layout.css，要求修复手机横向溢出 | 通过。主任务共 3 轮，两路子任务分别阅读 HTML 和 CSS，未向另一组发送文件正文，未开放写入或递归分工。界面注明代码和测试均未运行 | `test-results/AU/html-*.png` |
| 2. 审查两个文件，放弃标题改动 | 通过。显示原有标题与建议标题。未接受修改前不能下载“已接受的修改” | `test-results/AU/html-*.png` |
| 3. 接受 CSS，撤销后再接受 | 通过。撤销后回到待审查。预览实际测量原副本滚动宽度大于可见宽度，再接受后显示已接受 1/2 | `test-results/AU/accepted-*.png` |
| 4. 预览 | 通过。保留原标题，采用 border-box 和自适应宽度，页面滚动宽度等于可见宽度，390 下内边距为 16 px | `test-results/AU/preview-*.png` |
| 5. 下载并核对内容 | 通过。单文件为新 CSS，已接受包仅有 layout.css，全部副本包保留原始 HTML 和新 CSS | `test-results/AU/files/已接受的修改.zip`、`test-results/AU/files/代码副本.zip` |
| 6. 刷新并核对原件 | 通过。保留编程模式与两份决定，资料库中 HTML 和 CSS 原件逐字节相同，未新增请求 | `test-results/AU/restored-*.png` |

### AR 至 AU 验收项对照

| 卡 | 验收项 | 结果 | 证据 |
|---|---|---|---|
| AR | 冻结后连接尚在、后台、节流保存片段 | 通过 | `src/runtime/tasks/recovery.test.ts` 的“冻结、进入后台和连续分片”验证同一消息从部分输出到完成 |
| AR | 断网、主动停止、无结束事件、刷新、恢复按钮和请求次数 | 通过 | 同文件的“离线”“主动停止”。`tests/e2e/recovery.spec.ts` 的“无结束事件保留片段”验证搜索仅 1 次，`test-results/AR/resume-*.png` |
| AR | 存储失败、临时会话、双标签页 | 通过 | 写入失败有标记且内存输出仍在，临时聊天不写入。浏览器“等待时刷新不自动重发”验证两页争用仅一次恢复 |
| AR | OAuth 换密钥、绑定和分支、退出、删除及清空 | 通过 | 浏览器“OAuth 同账号切换同模型的另一密钥”仍可阅读，调用总数为 1。单测验证项目、资料、分支、账号和清理 |
| AR | 生图等已完成操作复用，状态不明待核对，备份去凭据 | 通过 | 恢复单测“无结束事件后改用新编号重复生图”“断开时未完成的生图”“导入历史只重建可读内容”。旧备份可读，导入不恢复审批 |
| AS | 原件、初稿、手改、指定版本修订、恢复、另存、刷新和导入 | 通过 | `tests/e2e/artifacts.spec.ts` 的“上传原件、指定版本修订”核对原件、四个版本、另存来源与资料库位置 |
| AS | 版本冲突、重名、路径、跨项目权限和配额 | 通过 | `src/features/artifacts/store.test.ts` 验证事务、防越权和配额。浏览器“模型响应较晚”保留用户稿和模型稿 |
| AS | 临时聊天关闭、草稿、阅读位置和移动端 | 通过 | `artifacts.spec.ts` 的“关闭临时聊天”“长对话”“编辑下载”。`test-results/AS/workspace-*.png` |
| AT | DOCX、XLSX、PPTX 中英文、中文名、长标题、数字、日期、空值和文件结构 | 通过 | `src/features/artifacts/office/office.test.ts` 和 `tests/e2e/office.spec.ts` 检查内部关系、XML、名称、下载和图片。`test-results/AT/{docx,xlsx,pptx}-*.png` |
| AT | 公式按普通文本、无宏和远程资源 | 通过 | 同一单测的“CSV 引号、空值、多行、公式”“纯文本和图片”。openpyxl 读回无公式单元格 |
| AT | 失败重试、超限保留原稿、普通聊天不加载导出器 | 通过 | `office.spec.ts` 的“故障只提示重试”“办公导出单独停用”验证失败下载次数为 0，重试后为 1，停用后可下载原稿 |
| AT | 真实 Office 打开与分页 | 未验证 | `test-results/AT/files/` 中的调查报告.docx、演示提纲.pptx、比较结果.xlsx 已用 python-docx、python-pptx、openpyxl 分别读回 7 段及 1 表 1 图、3 页及 1 表 1 图、5 行 6 列。仍需负责人用 Office 核对 |
| AU | 两文件只接受一个、撤销、打包、刷新保留 | 通过 | 上述编程示例与 `coding.spec.ts` 的“关闭编程模式仍能重开和导入审查结果” |
| AU | 基础版本变化、旧页决定、目录穿越与跨项目 | 通过 | `src/features/artifacts/code/changes.test.ts` 核对新版本未被覆盖，非法路径、未授权编号、其他项目文件均拒绝 |
| AU | 静态预览禁脚本、外链、弹窗和跨域读取 | 通过 | `coding.spec.ts` 的 static、docker 两种 CSP 模拟，页面只保留白名单节点，监测外部请求、弹窗、CSP 错误均为 0 |
| AU | 标明未运行代码与测试，记录未来接入条件 | 通过 | 四个编程示例校验界面提示。`docs/handoff/AU.md` 记录 code-runner、terminal-block 所需的隔离、超时、内存、终止、加载和输出约束 |

## AV　联调与发布验收

### AV 验收项对照

| 验收项 | 结果 | 证据 |
|---|---|---|
| 每卡自查、两次步骤门槛和全量联调，原用例不变 | 通过 | [AM](AM.md)、[AN](AN.md)、[AO](AO.md)、[AP](AP.md)、[AQ](AQ.md)、[AR](AR.md)、[AS](AS.md)、[AT](AT.md)、[AU](AU.md)、[AV](AV.md) 各自记录自查。两阶段结果见上表。与 `fdcf6ea` 比较，原有 48 份单元或浏览器测试文件均未改动，未调整 450,000 字节上限 |
| 普通聊天保留两协议、四轮与工具，无额外模型请求 | 通过 | `src/runtime/tasks/engine.test.ts`、`src/lib/api/tools.test.ts`、`tests/e2e/{tools,tasks,release}.spec.ts`。关闭模式后首个普通问题只发 1 次，仍带原计算工具和 `store: false`，不传工作、分工、代码工具或成果内容 |
| 登录、OAuth、工具、模型与额度、项目、临时聊天、旧备份 | 通过 | `tests/e2e/{layout,settings,tools,workspace,files,language,artifacts,release}.spec.ts` 及 `src/features/export/backup.test.ts`。`files.spec.ts` 中的“旧版备份和无原件历史可打开”导入既有 `new-api-chat/1` 记录。OAuth 密钥、用户资料、账户余额和令牌额度各请求 1 次，不轮询 |
| 中英、浅深、桌面、手机七类界面与编程审查 | 通过 | `tests/e2e/acceptance.spec.ts` 8 组，各完成 7 个状态。`release.spec.ts` 的英文编程 4 组与 `coding.spec.ts` 中文示例另核对审查与预览。截图见下表 |
| 暂停、停止、断流、刷新、确认后从已保存步骤恢复 | 通过 | `interaction.spec.ts`、`recovery.spec.ts` 及 AR 冻结、后台、离线用例。触摸视口可完成确认，桌面键盘可提交。真实设备后台行为另列 |
| 首屏上限与按需加载 | 通过 | `scripts/verify-build.ts` 从生产入口递归统计静态依赖，检查内联及间接打包。`scripts/verify-release.test.ts` 对每个延迟模块模拟误入首屏。浏览器核对首次中文未加载英文词表、任务执行器、工作区或导出器，打开文件后才请求工作区，下载 DOCX 时才请求 JSZip |
| 密钥与 OAuth 访问令牌只出现在各自服务的授权请求头 | 通过 | `release.spec.ts` 的“OAuth、聊天密钥、引用与本机任务记录保持隔离”逐条核对两协议的请求头、URL、正文及调用计数，检查控制台、异常、任务存储和导出。模型请求每组共 4 次，未切换接口 |
| 快照、备份和当前对话导出去凭据，保留状态码及脱敏说明 | 通过 | `src/runtime/tasks/{redact,recovery}.test.ts`、`release.spec.ts` 的 Markdown 与备份下载、`acceptance.spec.ts` 的 `HTTP 429 channel limit [已隐藏]` 和重试。对主动附带的原始文件保留原始字节，导出前仍需用户确认文件自身的内容 |
| 工作与编程示例、独立关闭、已存文件可读 | 通过 | 见上方逐步记录。`release.spec.ts` 在两种协议下停用工作、编程、子智能体和办公导出，刷新后打开并下载旧稿，校验内容一致。`coding.spec.ts` 另核对停用后仍可看旧决定 |
| 静态站点与 Docker 均维持静态分发，回退办法有记录 | 通过 | `scripts/{public-env,verify-release}.test.ts` 核对单个 `new-chat` 服务、固定镜像入口、静态资源 404 和公开配置。`release.spec.ts` 用实际容器启动脚本离线产生配置和安全策略，并和 Nginx 策略分别加载本机构建。`coding.spec.ts` 检验两种框架限制。部署文件未改动。[停用、备份与回退](../DEPLOY.md#6-停用备份与回退) 记录操作次序 |
| 真渠道、真机、Office 与实际部署回退 | 未验证 | 见“待负责人核对”。按本次安排保留应用版本 `0.1.2`、部署示例和现有标签 |

### 联调中修复并复测的问题

- `38c3702` 处理结构化引用、带凭据的链接和分段输出。主任务、子消息、检查点和备份均检查了脱敏结果。
- `f7dc5c8` 在“只采用附件”生效时清除带项目或联网资料的旧回放，拦住旧工具编号重新取回的结果，补齐英文单步进度。22 项浏览器专项通过。
- `d9d0301` 修复普通聊天 Markdown 的旧标题、正文和认证链接遗漏。用下载文件复现后统一处理任务记录、JSON 备份和 Markdown。27 项浏览器专项通过，含原来失败的用例。

AV 首轮全量浏览器回归 273 项通过，1 项失败。连续关闭四个开关时，两个菜单在过渡期间同时存在，页面范围的“停用”匹配了两个选项。`release.spec.ts` 改为逐个按开关名称查找菜单，增加“开启”选中断言，原有关闭、重载、下载和请求次数检查全部保留。两个协议各重复 4 次，8 次均通过。日志见 `test-results/v02/AV-final-browser.log` 和 `test-results/v02/AV-switches.log`。

### 界面矩阵与对照图

本机可用[验收索引](../../test-results/AV/index.html)按场景查看原图、并排对照图和 7 份样例文件。该页与截图一起存放在忽略目录，不随 Git 仓库或静态站点分发。

使用本机 Chrome、1280 × 800 和 390 × 844 视口。工作模式矩阵的 390 宽度启用触摸模拟。两种语言的浅色组合使用 Responses，深色组合使用 Chat Completions。左侧基准取自 `../assistant-ui/apps/docs/public/screenshot/examples/chatgpt.png`，对应提交 `8c72a53f1`。并排检查了首页、输入框、消息栏、菜单位置和内容留白。业务面板按原示例的外壳与间距检查，手机另查横向溢出与关闭后草稿。

下表中 `L` 分别取 `zh-CN` 和 `en`。每个 `*` 都有 `1280-light`、`1280-dark`、`390-light`、`390-dark` 四张。每张对照图把相应的四张截图与官方截图并排。AV 共 64 张原图和 16 张对照图，连同分卡和工作示例共 156 张原图、39 张对照图。

| 场景 | 原图（相对 `test-results/`） | 对照图（同目录） | 结果 |
|---|---|---|---|
| 首页 | `AV/L/home-*.png` | `compare-2.png` | 通过。中部保留标题和输入框，未新增工作卡片 |
| 语言选择 | `AV/L/language-*.png` | `compare-3.png` | 通过。当前选项可见，设置标题即时切换 |
| 运行中分工 | `AV/L/running-*.png` | `compare-5.png` | 通过。展开后可见两项在途分工和暂停入口 |
| 待确认 | `AV/L/approval-*.png` | `compare-0.png` | 通过。桌面用回车、手机视口用触摸确认 |
| 错误与重试 | `AV/L/retry-*.png` | `compare-4.png` | 通过。状态码、服务端说明、保密字段遮盖和重试入口可见 |
| 成果编辑 | `AV/L/workspace-*.png` | `compare-6.png` | 通过。桌面右侧宽 576 像素，手机全屏。关闭保留输入草稿 |
| 文档预览 | `AV/L/document-*.png` | `compare-1.png` | 通过。结果可先预览，下载用户点选的 DOCX |
| 英文代码审查和静态预览 | `AV/code/{diff,result}-*.png` | `compare-{0,1}.png` | 通过。显示决定和未运行提示，预览无横向溢出 |

### 新增运行时依赖与加载成本

本次把两个现有锁定包列为直接运行时依赖。`package-lock.json` 中没有新增包版本或升级已有包。许可和拷贝的 assistant-ui 组件来源详见 [第三方声明](../../THIRD_PARTY_NOTICES.md)。体积按十进制 kB 计。

| 名称 | 版本 | 采用许可 | gzip 体积 | 按需加载及用途 |
|---|---|---|---|---|
| jszip | 3.10.2 | MIT（双许可选 MIT） | 28.46 kB | 是。由开发依赖移入运行时，打包 Office 文件或代码 ZIP。原有 Mammoth 也使用该包 |
| parse5 | 8.1.1 | MIT | 约 28.93 kB，完整静态预览分包 45.41 kB | 是。打开 HTML 静态预览才解析 |
| entities（已有传递依赖） | 9.0.0 | BSD-2-Clause | 约 14.19 kB，计入上述 45.41 kB | 是。随 parse5 解码字符实体 |

完整分包取最终 Vite 构建输出。按库估算时用相同预览入口做一次内存构建，以包目录分组后分别用 `gzipSync` 计量。parse5、entities 和本项目的预览代码在实际交付中合并压缩，不能再把 45.41 kB 重复相加。英文词表 17.87 kB、任务执行器 11.02 kB、工作区 4.62 kB、编程审查 5.21 kB。DOCX、XLSX、PPTX 各自的编写模块为 1.83、1.54、2.45 kB，共用的封装与压缩另外加载。

### 下载样例的独立复核

在浏览器用例外，用 ZIP 与 XML 解析器逐一检查 5 份办公文件。39 个 XML 和关系文件均可解析，25 个内部关系均指向存在的文件，未发现外部关系、宏、重名条目或校验错误。另用 python-docx、python-pptx、openpyxl 读回正文和表格，核对结果见 AT 及工作示例。两个代码 ZIP 通过完整性检查，已接受包内的 CSS 和完整副本包中的 CSS 字节一致。

## 复核修复

| 改动 | 证据 |
|---|---|
| 补充内容只在整句明确时限定资料范围或停用联网。问句、条件句和“不仅附件，还要联网”不加限定。生效的限定显示在任务中，可撤销，撤销后恢复联网声明并通知子智能体 | `src/runtime/tasks/interaction.test.ts`、`tests/e2e/interaction.spec.ts` |
| 站点配置新增 `features.work`、`code`、`agents`、`office`，默认开启。关闭后全站不显示对应入口和设置项，Docker 用 `CHAT_WORK_MODE` 等变量 | `src/config/site.test.ts`、`scripts/public-env.test.ts`、`tests/e2e/release.spec.ts` |
| 模型厂商按 ID 判断，不采用 `owned_by` 渠道名。`gpt-` 归 OpenAI，`gemini-` 归 Gemini，`deepseek` 归 DeepSeek。其他系列（含待适配的 Claude）不显示，手动添加的模型除外 | `src/config/models.test.ts`、`tests/e2e/release.spec.ts`、`tests/e2e/layout.spec.ts` |

`npm run check` 通过，49 个文件 1,136 项单元测试，首屏 JS gzip 406.71 kB。`npm run test:browser` 第一次 276 项通过、1 项失败：`settings.spec.ts` 的长模型名用例使用 `chat-` 开头的 ID，被新规则隐藏，改为 `gpt-` 开头后通过。第二次 275 项通过、2 项失败：`artifacts.spec.ts:180` 返回阅读位置差 437 像素，`workspace.spec.ts:15` 未等到回复。两项与本次改动无关，单独各重复 5 次均通过，按偶发记录，未修改。第三次 277 项全部通过，无跳过。真实密钥未在此次复核中验证。

## 待负责人核对

| 项目 | 结果 | 发布前操作与通过条件 |
|---|---|---|
| 真实密钥、OAuth 和额度 | 未验证 | 在目标站点使用受控测试账号，核对手动与 OAuth 登录、模型列表、切换密钥、额度计量、退出清理。换密钥后同账号可看历史，原任务不可擅自换密钥恢复 |
| Responses 真实渠道 | 未验证 | 用支持工具的模型走完两个示例，核对流结束事件、调用编号、只读分工、用量及拒绝工具时的上游说明。检查不支持工具的渠道能手动回到聊天 |
| Chat Completions 真实渠道 | 未验证 | 在模型设置中显式选择该协议重走两个示例，核对分片参数、结束原因、调用结果和断流恢复。拒绝或报错后确认没有切换渠道或自动重发 |
| 手机实机 | 未验证 | 在 iOS Safari 和 Android Chrome 上检查输入法、键盘弹起、文件选择、草稿、下载、锁屏、切后台、系统回收、断网与重新进入。模拟环境验证了触摸操作和生命周期事件，无法复现各系统的内存回收与连接保活策略 |
| Office 打开 | 未验证 | 逐个打开 `test-results/AT/files/{调查报告.docx,比较结果.xlsx,演示提纲.pptx}` 和 `test-results/work/files/{灌溉报告.docx,方案对比.xlsx}`。确认无修复警告、灌溉报告实际打印为一页、字体与图片正确、演示稿分页正常，日期和数字可计算、缺失项为空、公式样式值是文本 |
| 静态部署和回退 | 未验证 | 保存当前静态目录、配置与对应资源。按[部署指南第 6 节](../DEPLOY.md#6-停用备份与回退)发布和回退一次，核对入口、缺失资源 404、缓存、CSP、登录、普通聊天及备份。保留原站点数据 |
| Docker 部署和回退 | 未验证 | 在目标容器环境记录原镜像摘要与公开设置，用新镜像启动后再切回已保留的固定镜像，确认仅有 `new-chat`、公开配置正确、普通流式对话可用。此次离线执行了配置生成脚本，未做真实容器替换 |

以上核对由负责人记录设备、渠道、日期和结果。确认发布时再统一修改版本号、部署示例并按发布安排打标签。

## 已知问题和下一版建议

1. 执行依赖活动页面和浏览器存储。后台冻结或断网后，最后一次写入以后的内容可能丢失。浏览器缺少 Web Locks 时只允许查看，临时聊天关闭后不会恢复。建议在真机回归后补齐各浏览器的恢复提示。
2. 执行器拦截明确的拒绝，以及整句明确的“只采用附件”和“不再联网”。问句、条件句和“不仅附件，还要联网”等说法只转交模型，不改变权限。识别出的限定在任务中显示，可一键撤销，确认卡上的拒绝不随撤销解除。复核时补充，见 `src/runtime/tasks/interaction.test.ts`。建议根据真渠道结果逐项核对计费与并发上限。
3. 文件版本和办公导出各限 2 MiB，文档结构预览无法确定实际打印页数。建议按真实 Office 结果扩充分页、字体和图表用例。原件按原字节导出，分享前需核对附件和自行编写的文件内容。
4. 代码审查只核对副本和静态预览，不运行脚本、项目测试、终端或真实仓库操作。执行器接入前先验证隔离、资源限额、超时、强制停止和按需加载，条件记录在 [AU](AU.md)。
5. 构建仍提示部分分包压缩前大于 500 kB，Shiki 的 Oniguruma 同时被静态和动态引用。高亮库未进入首屏。下一版可按实际文档与代码使用频次优化首次打开耗时，保留现有体积上限。
