# BC 研究、可视化与图像

## 做了什么
- 在加号和 /research 选择当轮深度研究，明确本轮分工检索。点重试、编辑和重新生成沿用本轮研究预设，不读取无关草稿。失败后直接发送恢复的文本，保留原问题和附件，按输入框所示模式与工具执行。编程优先，关掉分工时由主任务分章检索。在执行中的任务旁选择研究会把本次问题排队。进度按章显示，报告通过 write_file 写入 Markdown 成果，来源仍汇总到右侧栏。
- chart 代码块支持多组数据的柱状、折线、饼和散点图。无效数据提示错误并保留原文。用量页复用按天的柱状图，保留按日、模型和会话的数字表格。关闭 widgets 或图表、小工具分包加载失败时，回答按代码显示。
- 已完成的助手正文中，html-widget 可运行、查看源码和重新运行。独立静态页和内层框架均仅允许脚本，禁用同源访问。框架仅接收已脱敏的片段，返回值只取来自指定窗口的有限数值作为高度。
- 放大当前分支的本机生成图片可以框选区域重画，包括从资料库打开。按显示比例换算到原图尺寸，生成选区透明、其他部分不透明的 PNG。发送描述、原图和遮罩，保留原图、回复及未发送草稿。支持键盘框选和调节。关闭图片能力后清除选区，重新打开必须重新框选。按图片模型单独记本次请求。下载或临时预览前排除含当前密钥的地址。

## 拿了哪些现成的，自己写了哪些
- 沿用模型适配器、任务执行器、分工、搜索、计划、成果、侧栏、Image.Zoom、单轮授权和已认证图像请求。按 @assistant-ui/react@0.15.42 的非 .radix 版 research-report.tsx、chart.tsx、web-preview.tsx 适配章节、SVG 和预览工具栏，已登记 THIRD_PARTY_NOTICES.md。
- 自写预设和必搜接线、业务提示、图表校验与多系列几何、沙箱中继、手势和 PNG 遮罩。未加依赖。

## 对外提供什么
- runConfig.custom.preset 为 research，TaskInput 和 TaskState 记住本次任务的预设。ResearchReport 直接消费计划步骤。Chart 接收 type、x、series 和可选 title。
- grantImageEdit 产生带非枚举 imageEdit 的一次性 runConfig。branchImage 以消息编号和图片位置核对当前分支。只向 /v1/images/edits 提交 multipart 的 model、prompt、image、mask，无遮罩编辑仍用前三项。

## 和任务卡不一致的地方，以及原因
- 现有两套部署的主策略都只允许本站脚本。按 [CSP 继承规则](https://www.w3.org/TR/CSP3/#security-inherit-csp)，直接使用 srcdoc 会继承这一限制。增加同站静态 /widget.html，只给这一个文件配置独立的响应头，内部再用指定的 srcdoc。在模型代码之前禁用当前窗口的 RTC 连接构造器，另用 [X-DNS-Prefetch-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-DNS-Prefetch-Control) 限制预解析。主站未开放内联脚本。保持静态部署和原有容器服务，已有代码和成果预览仍禁脚本。
- 原必搜首轮不提供计划工具。此时先查主题，下一轮给出章节计划、分章检索和编号引用。点选「分工检索」表示本轮明确要求分工，保留非 Ultra 的普通分工限制。同批或跨轮分派的并行任务可与多个章节对应，完成仍需核对真实、唯一且成功的调用编号。检查章节计划、检索来源和最后保存的 Markdown，正文编号需能对应实际检索网址。这是结构校验，无法判定论据是否真的支持结论。
- 显式遮罩直接调用图像编辑，省去额外的对话模型选图。只有能在当前分支确定原图、已保存为本机数据的助手图片可编辑。临时返回的网址只供预览。
- tests/e2e/composer.spec.ts 默认命令从 3 项增为 4 项，关闭编程时从 2 项增为 3 项，尾部增加 /research。layout.spec.ts 在上传与搜索间增加研究项。研究项增补勾选语义后，菜单角色同步改为 menuitemcheckbox。site.test.ts 补 widgets 默认允许、关闭和非法值。scripts/public-env.test.ts 和 release.spec.ts 的容器 frame-src 从 none 调整为 self，另查主脚本限制和专用中继。旧静态预览、打印策略和普通图片编辑三字段断言保留。模拟网络夹具仅在指定探测用例捕获指定域名的预期 CSP 拒绝，测试另断言拦截原因与没有实际网络放行。

## 没做完或有疑问的地方
真实模型的检索次数、引用与章节质量、费用、真实渠道遮罩兼容性、实体手机未验证。390 宽度向上滚动到消息操作刚好贴顶时，复制和编辑可能与右上角现有按钮视觉重叠（widget-docker.png），留 BF 一起核对滚动布局。Chrome 使用 nginx 模板和运行容器配置脚本得到的响应头，未启动真实 nginx 或 Docker。DNS 预解析只核对响应头和文首 meta，未测实际 DNS 流量，其他浏览器的隔离效果未验证。

第二轮只读复核还发现三种边界，留 BF 联调。研究计划跨次更新时可省去原已完成章节并重复使用它的分工结果编号。正文有序列表里若先出现普通链接、句尾再标 [1]，可能被当作参考文献。现有流程支持多轮和分章检索，完成时检查引用和来源，未强制每章各自完成额外检索，单次搜索加计算也可能交付报告。

## 动了独占路径以外的哪些文件
- src/components/assistant-ui/elements/ 中 chat-tools、composer-trigger、message-queue、thread.aui、task-activity 接研究入口、排队和进度，deferred-markdown、message-parts 区分助手正文。src/components/layout/{settings-dialog.tsx,use-context-check.ts}、src/lib/chat-options.tsx 处理偏好和发送前检查。
- src/app/chat-errors.ts、src/runtime/model-adapter.ts、src/runtime/tasks/{driver,engine,scheduler,state}.ts、src/lib/api/tools.ts、src/features/export/task-record.ts 传递研究状态、约束首次检索并恢复只读展示。src/features/usage/settings.tsx 接 BB 用量图。
- src/components/layout/{library,chat-error}.tsx、src/features/artifacts/grant.ts、src/lib/{files,types}.ts、src/lib/api/client.ts 处理资料库选图、错误、授权与请求。
- src/config/site.ts、src/i18n/{zh-CN,en}.ts、.env.example、config.example.yml、public/config.json、scripts/public-env.ts、docs/DEPLOY.md 增加开关和说明。public/widget.html、deploy/{nginx.conf,serve-config.mjs} 处理隔离和嵌入，THIRD_PARTY_NOTICES.md 登记来源。docs/PLAN.md 记录进度。
- chart-block.test.tsx、src/features/{usage/store,export/backup}.test.ts、src/config/site.test.ts、src/lib/api/images.test.ts、src/runtime/tasks/engine.test.ts、scripts/public-env.test.ts 及 tests/e2e/{visual,composer,layout,images,organize,release}.spec.ts、tests/e2e/{mock-api,playwright.config}.ts 覆盖验收，复用容器策略生成夹具。

## 怎么验证
- 按负责人要求只跑专项，完整 npm run check 与 npm run test:browser 移至 BF。第一轮类型、改动路径 oxlint --deny-warnings、构建和 git diff --check 均通过。18 个文件 772 项相关单测通过。首屏 gzip 422579 字节。
- Chrome 专项 40 项及追加 4 项通过，含 1 项重复，共 43 个不同用例，无跳过。测试覆盖主任务与两路检索、编号报告、触屏和桌面遮罩像素及 HTTP 422，双策略隔离、重新运行、控制台嵌入与停用。首次浏览器测试把被 CSP 阻断的图片请求事件当成实际发出，随后分开核对失败原因 csp 和实际拦截路由的零请求。编程用例补齐代码附件后通过。记录在 test-results/BC/ 下的 types.log、lint.log、unit.log、build.log、targeted.log、embedded.log。compare-0.png 到 compare-10.png 为中英文、宽窄屏和明暗界面与官方示例并排对照。
- 复核后增加来源和引用验证、并行检索、重试、图片网址与用量、键盘及输入法、图表读屏、小工具隔离和分包失败回退。首次类型检查发现回退组件返回类型不兼容，已修复。首次研究浏览器测试遇到桌面菜单遮挡和相同文字匹配到两处，已确认菜单关闭后再操作，按进度按钮定位。第一轮 test-results/BC/fix-{types,lint,unit,build,targeted}.log 类型和 lint 通过，18 个文件 781 项单测、47 项 Chrome 专项全部通过，均 0 跳过。首屏 JS gzip 422637 字节，compare-0.png 至 compare-11.png 已重新并排检查。
- 第二轮修正输入框直接发送恢复问题、跨轮并行分派、最终报告校验、列表行内引用与中文选字回车验证。两个新增用例最初在同一临时会话写同名文件，改用独立会话。最终 test-results/BC/fix2-{types,lint,unit,build,targeted}.log 中类型、lint、构建通过，18 文件 785/785 项单测和 64/64 项 Chrome 专项通过，均无跳过，首屏 JS gzip 422642 字节。
