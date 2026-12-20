# NwafuChat v0.2.0 验收报告

验证范围为本地 `alpha`，从 `fdcf6ea` 之后的首个提交 `7adc4ce` 起。所有自动化请求使用模拟接口，浏览器运行本机生产构建。未更改版本号、发布标签或线上环境。测试文件以仓库根目录为起点，截图保存在本地忽略目录 `test-results/`。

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
