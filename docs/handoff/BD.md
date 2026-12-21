# BD 本地文件夹与补丁

## 做了什么
- 编程时在「＋」打开本地目录。支持目录句柄时按读写模式选取，不支持时用 webkitdirectory 只读选择。按根目录 .gitignore 的简单规则、固定忽略和 AU 相对路径规则过滤。单个 1 MiB、合计 20 MiB、最多 2000 个文件，超限列名不读正文。根 AGENTS.md 只作本轮编程附加指令。
- 文件夹按本轮授权列出，资料按 F 编号读取。主任务可为代码文件提出完整修改，其他目录文本作为只读资料。子任务只接收点名分配的资料。用户逐文件接受后能导出 changes.patch。仅同账号、会话和副本组中已授权的文件允许写回。刷新后点击写回才重新请求权限，逐个在创建写入流前和提交暂存内容前比较原文，并显示成功或冲突。
- 在编程菜单或 /review 粘贴、上传 .diff 和 .patch。按普通文本附件与审查要求发起编程任务，按文件和行号给文字回答，不开放文件修改工具。保留输入框草稿。取消或关闭时中止尚未完成的预检，预检失败或取消超长发送确认不丢审查草稿。

## 拿了哪些现成的，自己写了哪些
- 核对本机标签 @assistant-ui/react@0.15.42 下的 elements/{file-tree,code-diff,reviewable-diff}.tsx、ChatGPT 示例、composer 附件和命令，以及 node_modules/@assistant-ui 的类型。沿用 AU 已适配的文件树、差异、决定、工作区和下载，AZ 的命令、已有上下文预检、主任务的文件工具、只读分工与 IndexedDB。未新增上游拷贝或依赖。
- 上游无目录选择与写回、忽略规则、补丁生成。自己写这三部分及只读审查入口，复用 diff.ts 的行差异计算，界面仍每页 400 行，下载合并完整差异，以三行上下文分块。旧附件的删除行和上下文也可能带有密钥，生成的补丁含凭据时停止下载并提示。

## 对外提供什么
- workspace-folder/folder 的 readFolder、bindFolder、folderGrant、writable、writeFolder。目录句柄和原文件授权按账号及会话另存，限定任务组、来源编号与相对路径。替换目录不沿用旧授权，删除会话、清空历史清理句柄，备份不含授权。临时会话只保存在内存中。
- code/patch 的 patch(name, before, after) 生成单文件统一差异。缺少一侧表示新建或删除。产品沿用 AU 只修改所选文件的约束，不向模型提供创建和删除本机文件的权限。

## 和任务卡不一致的地方，以及原因
- 目录资料不直接作为 20 MiB 的聊天附件发送，借用本轮上下文和已有 list_files、read_file 提供。AU 对编程组和备份只支持代码类型，沿用该边界。目录授权只限本轮，刷新后已有副本仍可审查，未完成的目录任务需重新选择，不从检查点自动授予文件权限。
- 工具回放最多 32000 字符。文件名不再同时进分工和编程提示，大目录的 list_files 可用 offset 接着返回 files 和 next。小清单沿用数组响应。无代码的目录可按根指令回答。
- 上游和 AU 没有可直接复用的目录授权层。workspace-folder 复用代码副本检查、存储和附件错误提示，代码审查直接接入写回，沿用项目现有跨功能引用方式，未为拆分目录另建存储。
- 浏览器测试的内存句柄由 page.addInitScript 模拟，IndexedDB 读取时恢复模拟对象的原型。产品使用浏览器原生句柄。

## 没做完或有疑问的地方
- 真实 Chrome 和 Edge 的系统目录选择、权限弹窗、实际磁盘写回、其他浏览器的原生只读选择、真实渠道及实体手机未验证。文件比较和系统提交写入之间仍可能有外部程序改动文件，浏览器接口无法把比较与替换合并成一个原子操作。
- 第二轮增量复核后有两条组合路径留 BF，静态确认，浏览器未验证。退出编程再备份并导入，默认轻度重新生成旧审查时会走普通聊天，缺少审查任务的专用提示，上下文中较早的附件也可能随请求发送。带项目指令的会话中，运行时限定仅用附件再撤销，会恢复目录根指令和项目文件读取权限，项目指令仍缺失。

## 动了独占路径以外的哪些文件
- src/features/artifacts/types.ts 提取已有相对路径校验。src/lib/files.ts 与 src/components/layout/clone-thread-shell.tsx 清除目录授权。src/components/layout/use-context-check.ts、src/runtime/context.ts、src/runtime/model-adapter.ts 传递本轮授权和审查附件。
- src/runtime/tasks/{engine,files,interaction,interaction.test,recovery,scheduler,state}.ts 接入目录指令、F 编号、分工和审查权限，避免恢复时重用过期授权，验证解除限定后恢复原范围。
- src/components/assistant-ui/elements/{composer-menu,composer-trigger,thread.aui,context-usage}.tsx 接入编程入口和用量估算。src/components/assistant-ui/elements/canvas-split.tsx 区分保存副本和写回原件。src/features/export/backup.ts 与 backup.test.ts 只保留用户消息上的 reviewDiff 布尔标记，避免恢复只读审查时获得修改工具。src/i18n/{zh-CN,en}.ts 配对词条。tests/e2e/folder.spec.ts 新增专项，playwright.config.ts 注册。docs/PLAN.md 记录状态。

## 怎么验证
- 依负责人最新要求只跑专项。初次 Chrome 3/5，两个审查测试发现 request_user_input 审批枚举仍带 propose_change。移除该审批项，未改期望，复跑 2/2 通过。首次 lint 指出组件与 Hook 拆分问题，已分开。旧测试断言未放宽。
- npm run typecheck、改动文件 oxlint --deny-warnings、npm run build、git diff --check 通过。15 文件 187 项 Vitest 通过。Chrome 的 folder.spec.ts 和 coding.spec.ts 合计 16 项、旧菜单和草稿等联动 6 项通过，均无跳过。初次完成功能时首屏 JS gzip 427017 字节，见 test-results/BD/{types,lint,build,unit,targeted-first,review,targeted,integration}.log。
- patch.test.ts 独立还原差异并比对正文，覆盖多块、长差异、增删、空文件、中文和空格路径、CRLF 与末尾无换行。11 个临时样例另用 git apply --check 和实际应用后逐字节比对通过，见 git-apply.log。
- 首轮审查修复后 15 个文件 192 项单测通过。新增检查覆盖暂存期间原件改变、最后读取时切换会话、2000 个文件分页首尾读取与权限、只含根指令的目录及审查标记备份往返。
- 扩充到混合 42 个文件时，删除空文件紧跟普通修改曾使 git apply --check 报文件名冲突，退出码 128，见 patch-check-first.log。改为每段都写 diff --git 文件头。总控在 test-results/BD/ 临时目录重新做 42 例和扩展到 234 例的混合补丁检查与实际应用。两次命令都返回 0，逐个比对增删、文件名和完整正文均一致，见 patch-check.log 与 patch-extended.log，样例已清理。
- 首轮修复后 npm run typecheck、35 文件 lint、npm run build、git diff --check 通过，首屏 gzip 427028 字节。Chrome 的文件夹与编程 19 项、输入和菜单等联动 9 项通过，均无跳过。日志在 test-results/BD/fix1-*.log，官方和实际界面并排图在 compare-0.png 至 compare-4.png 以及 fix1-compare-0.png 至 fix1-compare-4.png。
- 未改已有测试的断言。本卡新增场景原来在首个请求找目录清单，现在断言首轮不含本地路径，list_files 返回后才有路径、编号与可提改标记。下载内容原来以 --- 开头，现在逐文件核对 diff --git。写回成功原来只读一次原件，现在两次。恢复备份后重新生成不含 propose_change 和 write_file，预检取消不丢稿或误发。
- 第二轮修复保留主任务裁剪前的本轮问题和助手设置，解除只用附件限定后恢复根指令。Chat Completions 与 Responses 各用 6 次模拟请求核对二次限定时不泄露目录内容。最后复读时撤销决定、切换会话、换组均中止暂存流。审查任务改用其他强度后也保留只读限制。
- 最终 npm run typecheck、36 文件 oxlint --deny-warnings、npm run build、git diff --check 通过。15 文件 194 项单测，Chrome 的 folder.spec.ts 和 coding.spec.ts 共 20 项、联动 3 项均通过，无跳过，首屏 gzip 427041 字节。Chrome 核对退出编程后导入备份，使用中强度重新生成审查的请求不含两种写工具，普通下一问重新提供工作工具。见 test-results/BD/fix2-{types,lint,build,unit,targeted,integration,size}.log。各轮有重复用例，完整回归留 BF。
