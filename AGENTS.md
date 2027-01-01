# 给 AI 协作者的规则

这个仓库由多个 AI 接力开发。开工前把这一页读完。

## 第一原则：先拿现成的

界面改动优先遵守以下六条原则。

1. 本项目以 assistant-ui 官方 ChatGPT 示例为唯一的界面设计基准。对照 `apps/docs/components/pages/examples/` 下的 `chatgpt.tsx`、`clone-thread-shell.tsx` 和 `apps/docs/public/screenshot/examples/chatgpt.png`。
2. 原样沿用示例的结构、类名、间距、圆角和字号。只做三类改动：文字适配中英文、接上本项目的功能、去掉没有能力支撑的按钮。
3. 新增的业务入口放进已有的菜单、设置弹窗和更多操作里。例外：右侧栏开关放在主区右上角，与临时聊天按钮并排。首页只保留标题和输入框。
4. 不加快捷卡片、装饰图标、宣传文案和常驻工具栏。
5. 调整界面时必须保留已有功能，只换位置。
6. 每次界面改动都和示例截图并排对照。

下文的 `<assistant-ui>` 指本机只读的 assistant-ui 源码目录。界面和对话能力以 assistant-ui 为基础，**有现成的就拿来改，不要重写**。动手做一个功能之前，先按这个顺序找：

1. 本机克隆里的现成组件：`<assistant-ui>/packages/ui/src/components/react/assistant-ui/elements/`
2. ChatGPT 仿制示例：`<assistant-ui>/apps/docs/components/pages/examples/chatgpt.tsx`
3. 包里已经导出的东西：`@assistant-ui/react`、`@assistant-ui/core/react`
4. 文档和示例：`<assistant-ui>/apps/docs/content/docs/`、`<assistant-ui>/examples/`

都没有，才自己写。哪些直接拿、哪些必须自己写，`docs/PROJECT.md` §5 有清单。

## 开工前读什么

1. `docs/PROJECT.md`：做什么、架构、拿什么写什么、模块约定、界面规范。
2. `docs/PLAN.md`：找到你的任务卡，看清独占路径和验收。
3. 你依赖的任务的交接说明：`docs/handoff/任务号.md`。
4. assistant-ui 更新很快，写它的 API 之前看克隆里的源码和文档，不要凭记忆。

## 硬性约束

- **只有一个轻后端**，用 Rust 写，放在 `server/`。它提供网页，把请求转给部署配置中指定的 New API。对话和生图的回答加密暂存在 SQLite，浏览器确认保存后立即删除，生成完成后最长保留 1 小时。其他请求只转发，不保存。后端不解析内容，不执行工具，不存提问、密钥、账号和历史。没有后端的静态站点由浏览器直连。
- **密钥只发往配置里的 `apiBase`**。不写日志，不进 URL 查询参数，不提交到仓库。有后端时，密钥经本站后端转给部署方配置的 New API，不落盘、不记日志。
- **云端不存储用户的记录**。多设备同步只通过用户自己的网盘，内容在浏览器中加密后才离开。网盘账号只发往用户选定的网盘，经后端转发时不落盘、不记日志。同步密码不保存。
- **不要读取 `.env` 或 `config.yml` 的内容**。不要打开、打印、复制或提交这两个本机文件。只看 `.env.example` 和 `config.example.yml`。`.env` 仅供 Docker Compose 配置公开变量。开发使用 `config.yml`，由 `scripts/dev-config.ts` 分离本机测试密钥 `apiKey`。报错和日志只写字段名，不写值。禁止把密钥放入公开配置、`VITE_` 变量或构建产物。
- **测试不碰线上**。自动化测试一律模拟接口。不要向任何人索要真实密钥。
- **不加载第三方脚本、字体、统计**。Markdown 不渲染原始 HTML。
- **只在当前项目目录里创建和修改文件**。不要在它外面新建文件夹、工作目录或临时文件，也不要改别的仓库。需要临时文件就放在项目里被忽略的目录（如 `dist/`、`test-results/`），用完删掉。
- **同一时间只有一个 AI 在这个文件夹里改代码**。
- **只改自己任务的独占路径**。要动别人的文件或加依赖，在交接说明里提出来。
- **依赖版本写死**，不用 `^` 或 `~`。
- **大的库按需加载**：KaTeX、Shiki、Mermaid、pdfjs-dist、mammoth 不能进首屏。
- **界面默认简体中文，可切换英文。新增界面词条同时提供两种语言，用户内容、站点自定义文字、上游说明和发给模型的内容保持原文**。
- **assistant-ui 的代码可以拷**（MIT），新增其他来源的代码时在 `public/third-party-licenses.txt` 补上版权行和许可证。**不要拷贝 AGPL 项目的代码**，只借鉴功能。
- **包从 npm 装**。本机克隆只用来看和拷，不要 `import` 克隆里的路径。
- **不删除正在工作的做法**。要换一种接口或实现时，新旧并存、可切换，等负责人用真实密钥确认新做法可用后再删旧的。模拟接口的测试通过不算确认。
- **接口报错要让用户看得见**。显示状态码和服务端说明（密钥按 `src/lib/api/errors.ts` 的规则隐藏），不要替换成固定文案。

## 工作流程

1. **领任务**：在 `docs/PLAN.md` 状态表里把自己那行的「负责」填上、「状态」改成「进行中」。
2. **开分支**：在项目文件夹里开，`task/任务号-简短英文名`。不要用 `git worktree`，不要把仓库克隆到别处。
3. **实现**：先拿现成的，再改。验收条件要有测试覆盖。
4. **自查**：`npm run check` 必须通过。它依次跑后端检查、类型检查、lint、单元测试、打包。后端检查需要 Rust 1.94 以上。
5. **写交接说明**：`docs/handoff/任务号.md`，内容见下。
6. **提交**：提交说明用中文，一句话说清做了什么。状态表改成「待合并」。不要自己合并到 `main`。

## 分支与发布

- 日常开发都在 `alpha`，包含测试、计划和交接说明。
- `main` 只放构建和部署需要的文件，由 `node scripts/sync-main.mjs` 从 `alpha` 生成，不要直接修改，也不要用 `git merge` 同步。
- 新增只供开发使用的文件时，把路径加进该脚本的 `excluded`。
- 版本标签打在 `main` 上。

## 通用完成标准

- 任务卡里的验收条件全部满足，并且有测试覆盖。
- `npm run check` 通过，没有跳过的测试。
- 没有改动独占路径以外的文件；确实改了的，在交接说明里列出来并说明原因。
- 没有遗留的调试输出和无用代码。

## 交接说明写什么

```md
# 任务号 任务名

## 做了什么
## 拿了哪些现成的，自己写了哪些
## 对外提供什么（导出的函数、组件、怎么用）
## 和任务卡不一致的地方，以及原因
## 没做完或有疑问的地方
## 动了独占路径以外的哪些文件
## 怎么验证（命令、手动步骤）
```

如实写。没验证过的写「未验证」，测试没过的写出来。

## 已知的坑

这些是搭试验工程时实际遇到的。

1. **用 shadcn CLI 加组件，不要用 `npx assistant-ui add`**。后者在 AI 环境里会直接退出。命令是 `npx shadcn@latest add @assistant-ui/<名字>`。
2. **registry 地址要带风格**。`shadcn init -d` 默认风格是 `base-nova`。`components.json` 里必须是 `"@assistant-ui": "https://r.assistant-ui.com/styles/{style}/{name}.json"`，否则拿到另一套组件，编译不过。
3. **聊天记录用自带的 `createLocalStorageAdapter`**，和 `createSimpleTitleAdapter` 一起从 `@assistant-ui/core/react` 导入。不要自己写会话列表和历史适配器。
4. **流式输出要 `yield` 累计内容，不是增量**。每次 `yield` 会替换上一次的内容。
5. **不要 `yield` 空的文字块**。空文字块一出现，前面的思考过程块就被标记为结束。有内容了再加。
6. **jsdom 里要补几个浏览器接口**：`ResizeObserver`、`IntersectionObserver`、`Element.prototype.scrollTo`、`window.matchMedia`。见 `docs/reference/verified-stream-test.tsx`。
7. **路径别名要配三处**：`vite.config.ts`、`tsconfig.json`、`tsconfig.app.json`。配置文件里用 `import.meta.dirname`，不要用 `__dirname`。
8. **Vite 8 要求 Node `^20.19` 或 `>=22.12`**。
9. **`shadcn add` 提示要包一层 `TooltipProvider`，可以忽略**。assistant-ui 的组件自带。
10. **中文输入法回车**：自带的输入框已经处理了选字时的回车，不要自己再监听键盘事件发送。
11. **余额接口路径结尾要带斜杠**：`/api/usage/token/`。不带会被 301 重定向。它有按 IP 的频率限制，不要轮询。
12. **`shadcn init` 引入的 Geist 字体只有拉丁字符**，字体栈里要补中文字体。
13. **官方模板 `templates/default` 不能整个拿**。它是 Next.js，靠服务端路由转发请求，那是一个后端。我们用的界面组件和它完全一样，只是请求由浏览器直接发给 New API。

## 参考资料在哪

| 要找什么 | 位置 |
|---|---|
| 现成组件 | `<assistant-ui>/packages/ui/src/components/react/assistant-ui/elements/` |
| 界面设计基准 | `<assistant-ui>/apps/docs/components/pages/examples/` 下的 `chatgpt.tsx` 和 `clone-thread-shell.tsx` |
| 官方对照截图 | `<assistant-ui>/apps/docs/public/screenshot/examples/chatgpt.png` |
| assistant-ui 文档 | `<assistant-ui>/apps/docs/content/docs/` |
| 跑通过的最小骨架 | `docs/reference/verified-skeleton.tsx` |
| 测试写法 | `docs/reference/verified-stream-test.tsx`、`docs/reference/verified-persist-test.tsx` |
| 本项目界面截图 | `docs/design/desktop.png`、`docs/design/mobile.png` |
| New API 对接约定 | `docs/PROJECT.md` §3、`docs/DEPLOY.md` 和 `public/config.json` |
