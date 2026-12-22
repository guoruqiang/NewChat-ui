
# NwafuChat v0.3.0 验收报告

全程使用 alpha 上的本机生产构建与模拟接口。浏览器用 PW_CHANNEL=chrome 选择本机 Chrome，截图和日志置于忽略目录 test-results/。真实渠道、手机实机、Office 文件在桌面软件中的显示和部署环境另行核对。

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
