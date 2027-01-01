# New API Chat 工作计划

背景、架构、拿什么写什么见 [PROJECT.md](./PROJECT.md)，协作规则见 [../AGENTS.md](../AGENTS.md)。

**第二版 [v0.2.0 开发计划](PLAN-v0.2.0.md)**　纯前端工作与编程模式、子智能体协作、可编辑成果、简体中文和英文界面。版本范围、组件清单和 AM 至 AV 的任务卡见专项计划，领任务仍在下表登记。

**第三版 [v0.3.0 开发计划](PLAN-v0.3.0.md)**　聊天与工作合并、右侧栏、任务提醒、输入与成果体验、整理与记忆、研究与可视化、页面与定时检查、本地文件夹和浏览器内运行代码。实现方案见[开发详细文档](DEV-v0.3.0.md)。AW 至 BG 在下表登记。

**第四版 [v0.4.0 开发计划](PLAN-v0.4.0.md)**　创建图像、SVG 与 GIF、多图并发、多参考图、框选重画和参数面板已接入。Docker 默认开启内存图片中继，结果在浏览器确认后删除，生成后最多暂存 1 小时。见[开发文档](DEV-v0.4.0.md)与[验收报告](handoff/ACCEPTANCE-v0.4.0.md)。

**第五版 [v0.5.0 开发计划](PLAN-v0.5.0.md)**　用 Rust 写的轻后端取代容器里的 Node 和图片中继。关闭网页后继续收完当前这一轮，回来补回原回答，没做完的任务自动接着做。回答加密暂存在 SQLite，浏览器存好即删，长期历史仍在浏览器。见[开发文档](DEV-v0.5.0.md)与[验收报告](handoff/ACCEPTANCE-v0.5.0.md)。

**[v0.5.2 开发计划](PLAN-v0.5.2.md)**　云端不存储聊天记录。需要多设备同步的用户自己配置坚果云、Nextcloud、OpenList 或其他 WebDAV，数据在浏览器里加密后再上传。增加数据保存说明和[用户协议](PLAN-v0.5.2-terms.md)。CP 至 CT 在下表登记。

## 1. 思路

界面和对话能力拿 assistant-ui 现成的。真正要写的只有本站特有的部分：登录、接口、几个小功能，再加中文化和样式调整。所以整个项目按下列任务推进。

```text
T0 起步（1 个 AI，单独先做）
 │  做完就是一个能用的对话页
 ├─ A 接入      登录、接口、模型
 ├─ B 界面      ChatGPT 风格、中文、手机
 ├─ C 内容      高亮、公式、图表、附件
 └─ D 周边      账户、助手、导出
 │  这五项已完成并合并进 main
E 收尾（1 个 AI）  清理、联调、测试、部署
F 通用化（1 个 AI）  站点配置、独立部署、界面和文档
```

## 2. 里程碑

| 里程碑 | 任务 | 完成标志 |
|---|---|---|
| M0 能用 | T0 | 负责人带真实密钥打开页面，能用可用模型流式对话，刷新后记录还在 |
| M1 功能齐全 | A B C D | PROJECT.md §2 的功能全部可用，手机和电脑都正常 |
| M2 上线 | E | 目标站点可用，能从 New API 预设登录 |
| M3 第二版 v0.2.0 | AM 至 AV | 中英界面可切换，浏览器内可分派任务、调整执行、核对并下载成果，保留原有聊天与静态部署 |
| M4 第三版 v0.3.0 | AW 至 BG | 聊天与工作合并，右侧栏、提醒、记忆和浏览器内运行代码可用，仍为静态部署 |
| M5 第四版 v0.4.0 | BP 至 BX | 勾选后由 Agent 连续生图和改图，支持 SVG 与 GIF，中继可在断线后取回已提交的图片。镜像默认带图片中继，静态托管仍可用 |
| M6 第五版 v0.5.0 | CB、CE 至 CL | Rust 后端上线，旧中继删除。关闭网页后由后端收完当前这一轮，回来补回原回答并自动接着做任务。存好即删，1 小时过期 |

## 3. 状态表

领任务和交任务时，只改自己那一行的「负责」和「状态」。状态取值：待领、进行中、待合并、完成。

| 任务 | 名称 | 依赖 | 负责 | 状态 |
|---|---|---|---|---|
| T0 | 起步 | 无 | 界面线 | 完成 |
| A | 接入 | T0 | 功能线 | 完成 |
| B | 界面 | T0 | 界面线 | 完成 |
| C | 内容 | T0 | 界面线 | 完成 |
| D | 周边 | T0 | 功能线 | 完成 |
| E | 收尾 | A B C D | Codex | 完成 |
| F | 通用化 | E | Codex | 完成 |
| G | GitHub Actions 与 Docker 镜像 | F | Codex | 完成 |
| H | 自助设置 API 密钥 | F | Codex | 完成 |
| I | 可选的 New API 授权登录 | H | Codex | 完成 |
| J | 账户设置、模型管理与对话备份 | I | Codex | 完成 |
| K | 账户菜单额度显示 | I | Codex | 完成 |
| L | 外壳与首页 | J K | Codex | 完成 |
| M | 消息与操作 | L | Codex | 完成 |
| N | 登录与授权地址默认值 | M | Codex | 完成 |
| O | OAuth 个人资料与额度展示 | N | Codex | 完成 |
| P | 模型分组与默认过滤 | O | Codex | 完成 |
| Q | Responses 对话、工具与本机项目 | P | Codex | 完成 |
| R | 设置与移动端 | M O P Q | Codex | 待合并 |
| U | 输入框模型选择与站点名称 | R | Claude | 待合并 |
| Y | V1.0 工具调用可靠性 | S V W X | Codex | 待合并 |
| AB | 开发环境、对话布局和站点图标修复 | Z AA | Codex | 待合并 |
| AD | 附件超限提示写明文件名并及时清除 | AC | Claude | 待合并 |
| AF | 聊天预设优先尝试 OAuth 与 Docker 部署 | G I J N O U AB | Codex | 待合并 |
| AG | 简化 Compose 配置与镜像发布流程 | AF | Codex | 待合并 |
| AH | 合并 alpha 登录弹窗与模型分组 | AD AF AG | Codex | 待合并 |
| AI | Compose 直接部署已发布镜像 | AF AG | Codex | 待合并 |
| AJ | OAuth 自动登录链接 | I AF AH | Codex | 待合并 |
| AK | OAuth 多密钥选择与对话共享 | J O AF AJ | Codex | 已合并 |
| AL | v0.2.0 版本规划 | AK | Codex | 已合并 |
| AM | 双语基础与设置入口 | AL | Codex | 已合并 |
| AN | 现有界面中英适配 | AM | Codex | 已合并 |
| AO | 工作模式与任务执行 | AN | Codex | 已合并 |
| AP | 子智能体分工与汇总 | AO | Codex | 已合并 |
| AQ | 任务进度与执行中交互 | AP | Codex | 已合并 |
| AR | 本机恢复、备份和清理 | AQ | Codex | 已合并 |
| AS | 成果编辑与版本管理 | AR | Codex | 已合并 |
| AT | 办公文件生成与下载 | AS | Codex | 已合并 |
| AU | 编程模式与修改审查 | AS | Codex | 已合并 |
| AV | 第二版联调与发布验收 | AT AU | Codex | 已合并 |
| AW | 聊天与工作合并 | AV | Codex | 待合并 |
| AX | 右侧栏 | AW | Codex | 待合并 |
| AY | 任务提醒 | AX | 总控 | 待合并 |
| AZ | 输入与运行中交互 | AW | 总控 | 待合并 |
| BA | 成果体验 | AX | 总控 | 待合并 |
| BB | 整理与个性化 | AY | 总控 | 待合并 |
| BC | 研究、可视化与图像 | AZ BA | 总控 | 待合并 |
| BG | 页面、离线分享与定时检查 | BB BC | 总控 | 待合并 |
| BD | 本地文件夹与补丁 | BG | 总控 | 待合并 |
| BE | 浏览器内运行代码 | BD | 总控 | 待合并 |
| BF | 第三版联调与发布验收 | AW 至 BG | 总控 | 待合并 |
| BH | 生成中断后保留回答、旧版浏览器兼容 | BF | Claude | 待合并 |
| BI | 手机模型选择移到顶部 | BH | Claude | 待合并 |
| BJ | 新建文档、Safari 运行代码与键盘遮挡 | BI | Claude | 待合并 |
| BK | 修复镜像构建的首屏体积超限 | BJ | Claude | 待合并 |
| BL | 去掉输入框的工作模式标签 | BK | Claude | 待合并 |
| BM | 编程模式可直接写新代码及遗留问题 | BL | Claude | 待合并 |
| BN | 整理说明、许可和正式版分支 | BM | Claude | 待合并 |
| BO | 项目改名为 NewChat-ui | BN | Claude | 待合并 |
| BX | 修复已知问题 | BW | Codex | 完成 |
| BP | 图像接口基础与 SVG | BX | Codex | 完成 |
| BQ | 生图 Agent 模式 | BP | Codex | 完成 |
| BV | 图片中继 | BQ，规则文字须先由负责人过目 | Codex | 完成 |
| BR | 多图、多参考图与改图参数 | BQ | Codex | 完成 |
| BS | 参数面板与图片操作 | BR | Codex | 完成 |
| BT | 中间预览图与 GIF | BS | Codex | 完成 |
| BU | 第四版联调与发布验收 | BX、BP 至 BT、BV，只有 GIF 可推迟 | Codex | 完成 |
| BW | 保存对话时申请持久化存储 | BO | Claude | 已合并 |
| CA | 第四版复核与 iPhone 模拟器实测 | BU | Claude | 已合并 |
| CB | 第五版计划、开发文档与 Rust 原型 | CA | Codex、Claude | 完成 |
| CE | 后端工程、配置与静态网页 | CB | Claude | 完成 |
| CF | 任务内核、存储与转发 | CE | Claude | 完成 |
| CG | 镜像、数据卷与发布流程 | CF | Claude | 完成 |
| CH | 浏览器接入，删除旧中继 | CG | Claude | 完成 |
| CI | 取回、合并与图文统一调度 | CH | Claude | 完成 |
| CJ | 工作任务取回与自动接着做 | CI | Claude | 完成 |
| CK | 取回提示、入口整合与可选请求优化 | CJ | Claude | 完成 |
| CL | 第五版联调与发布验收 | CK | Claude | 完成 |
| CM | 压缩长对话 | CL | Claude | 完成 |
| CN | 固定模型接口，登录框默认只留账号登录 | CM | Claude | 完成 |
| CO | 显示思考过程，去掉多余的状态提示 | CN | Claude | 完成 |
| CP | 数据说明、关于页、用户协议和 AI 提示 | CO | Claude | 待合并 |
| CQ | 后端转发网盘请求 | CP | Claude | 待合并 |
| CR | 同步的加密、文件格式与合并 | CQ | Claude | 待合并 |
| CS | 同步设置和自动同步 | CR | Claude | 待合并 |
| CT | v0.5.2 联调与发布 | CS | Claude | 待合并 |

T0 到 Q 已合并进 `main`。

## 4. 任务卡

所有任务都要满足 AGENTS.md 里的通用完成标准。

### CB 至 CL 第五版规划与实现

CB 只修改本表、[第五版计划](PLAN-v0.5.0.md)、[开发文档](DEV-v0.5.0.md)、[交接说明](handoff/CB.md)和[Rust 后端原型](reference/README.md#rust-后端原型)，不改程序、部署配置或版本号。CE 至 CL 按[第五版任务卡](PLAN-v0.5.0.md#任务卡)逐项实施。CK-1 至 CK-3 在 CK 同一行登记，CL 按[验收矩阵](DEV-v0.5.0.md#验收矩阵)核对。编号 CC、CD 曾用于作废的 TypeScript 方案，不再使用。

### T0 起步

目标：把现成的东西装起来，得到一个能用的对话页，并把目录和对接点定好。

- **独占路径**：T0 期间是整个仓库。
- **拿**
  - `npm create vite@latest -- --template react-ts`。仓库目录非空，先建在临时目录再把文件移进来，保留已有的 `docs/`、`AGENTS.md`、`CLAUDE.md`、`README.md`、`.gitattributes`、`.gitignore`。
  - Tailwind v4、`npx shadcn@latest init -d`，`components.json` 加 assistant-ui 的 registry（AGENTS.md 坑 2）。
  - `npx shadcn@latest add @assistant-ui/thread @assistant-ui/thread-list @assistant-ui/threadlist-sidebar @assistant-ui/model-selector`。
  - `docs/reference/verified-skeleton.tsx` 的模型适配器和存储接法，两个测试文件搬进 `src/` 并改名。
- **写**
  1. 按 PROJECT.md §6 建目录，按 §7 写 `src/lib/types.ts`。
  2. `src/lib/storage.ts`：用 `idb-keyval` 实现读写函数，`prefix` 带 `accountId`。
  3. §7 对接点表里的 7 个文件，各放一个能用的简单版本：
     - `auth-store.ts`：读两种 hash 格式、保存、抹掉地址栏；没有密钥时返回空。
     - `client.ts`：`streamChat` 用骨架里的解析逻辑；`listModels` 请求真实接口不做加工；`getBalance` 返回空。
     - `model-picker.tsx`：用现成的 `model-selector` 显示 `listModels` 的结果。
     - `settings.ts` 返回空对象；`assistant-picker.tsx` 不渲染；`account-menu.tsx` 只有退出。
  4. `src/config/site.ts`：`apiBase`、`loginUrl`、`consoleUrl`、`defaultModel`、余额换算参数。
  5. `src/app/`：把运行时组装起来。没有密钥时显示一个「登录」按钮。
  6. 装 Vitest、jsdom、Testing Library。脚本：`dev`、`build`、`lint`、`test`、`check`。所有依赖版本写死。
  7. `THIRD_PARTY_NOTICES.md` 写入 assistant-ui 的 MIT 声明。
- **验收**：`npm run check` 通过。从 New API 聊天预设打开页面后能对话、切换模型，刷新后仍可查看会话。

### A 接入

- **独占路径**：`src/features/auth/`、`src/lib/api/`、`src/runtime/`、`src/features/models/`、`src/config/models.ts`
- **拿**：现成的 `model-selector` 组件；`local-runtime.mdx` 里的适配器写法。
- **写**
  1. 登录：补全 PROJECT.md §3.1 的六步。`url` 校验、草稿保存和恢复、401 后清除、`accountId` 计算。
  2. 接口客户端：流式解析要处理一个数据块被拆成多次到达、`[DONE]`、流中间的 `error` 块；错误按 §3.2 的表归类；模型列表过滤和显示信息规则表；余额查询（结尾斜杠、429 静默、换算）。
  3. 模型适配器：把图片内容块转成 `image_url`；加系统提示词；按上下文条数截断；温度。设置从 `getChatSettings()` 读，模型从 `context.config.modelName` 读。
  4. 模型选择：按厂商分组，记住上次选择，默认模型不在列表里时选第一个；列表为空或拉取失败时给出说明。
- **验收**：单元测试覆盖两种 hash 格式、`url` 不匹配时拒绝、每一类错误、拆包、用户中止、图片消息转换、上下文截断；切换模型后请求里的 `model` 随之变化。全部用模拟接口。

### B 界面

- **独占路径**：`src/components/layout/`、`src/components/assistant-ui/elements/thread.aui.tsx`、`thread-list*`、`threadlist-sidebar*`、`src/styles/`、`src/config/suggestions.ts`
- **拿**：克隆里的 `chatgpt.tsx`、`clone-thread-shell.tsx`、`use-attachment-src.ts`，拷进来改。
- **写**
  1. 用 `clone-thread-shell` 做页面外壳：侧栏、顶栏、手机抽屉。顶栏右侧放 `<AccountMenu />`。
  2. 按 `chatgpt.tsx` 和 PROJECT.md §9 改对话区：欢迎页、示例问题、输入框（左下放 `<ModelPicker />` 和 `<AssistantPicker />`）、消息、操作栏。
  3. 把这些组件里的英文全部换成中文。去掉点赞点踩、语音输入、归档。
  4. 明暗主题，跟随系统并可手动切换。中文字体栈。
  5. 未登录时发送改为触发登录。错误按 `ApiError.kind` 显示对应中文提示和操作按钮。
- **验收**：1280、768、390 三个宽度下布局正常，无横向滚动条；在 iframe 里打开正常；界面上没有残留的英文；每一类错误都有对应提示（测试断言文案）。

### C 内容

- **独占路径**：`src/components/assistant-ui/elements/` 下的 `markdown-text*`、`shiki-highlighter*`、`mermaid-diagram*`、`reasoning*`、`attachment*`，以及 `src/features/attachments/`
- **拿**：`npx shadcn@latest add @assistant-ui/shiki-highlighter @assistant-ui/mermaid-diagram`；`latex.mdx` 的公式接法；`attachments.mdx` 里的 PDF 适配器示例；自带的图片和文本附件适配器。克隆里的 `math-block` 先看能不能直接用。
- **写**
  1. 把代码高亮、公式（`$…$`、`$$…$$`、`\(…\)`、`\[…\]`）、Mermaid 接进 `markdown-text`，三个库都按需加载。
  2. 图片：粘贴和拖拽；发送前压缩（长边不超过 2048）。当前模型不支持图片时禁用并说明。
  3. 文件：PDF（pdfjs-dist）和 docx（mammoth）提取文字的适配器。提取结果设长度上限并提示截断。扫描版 PDF 没有文字时提示改传图片。
- **验收**：测试覆盖四种公式写法、含 `<script>` 的内容不被执行、每种文件类型的提取、超限截断、空 PDF 提示；打包后这些库不在首屏的文件里。

### D 周边

- **独占路径**：`src/features/account/`、`src/features/assistants/`、`src/features/export/`、`src/config/assistants.ts`
- **拿**：shadcn 的下拉菜单、对话框、滑块。克隆里的 `settings-panel`、`prompt-library`、`quota-banner` 先看能不能直接用。
- **写**
  1. 账户菜单：余额（加载时查一次，点击可刷新）、可选的控制台充值入口、主题切换、导出、清空、退出登录（可选是否清除本机记录）。
  2. 助手：四个内置助手的提示词；自定义系统提示词；温度；上下文条数。实现 `getChatSettings()`。
  3. 导出当前对话为 Markdown 文件。清空本机记录带二次确认。
- **验收**：测试断言 菜单链接遵循站点配置、余额接口 429 时不报错、设置能从 `getChatSettings()` 读到、导出的 Markdown 结构正确。

### E 收尾

- **独占路径**：整个仓库。E 开始时只有这一个 AI 在改代码。
- **先做：合并后的清理**
  1. `src/features/attachments/models.ts` 和 `src/components/layout/chat-error.tsx` 用 `import.meta.glob` 探测对方的文件是否存在，那是两条线分开开发时的权宜做法。改成普通 `import`。
  2. 主题逻辑有两份：`src/components/layout/theme.ts` 和 `src/features/account/theme.ts`。合成一份。
  3. 核对站点配置中的服务地址。
  4. `package.json` 加 `engines`：Node `>=22.13`（pdfjs-dist 的要求）。
  5. 现成组件里残留的英文无障碍文字改成中文：`components/ui/` 下的 `sheet.tsx`、`dialog.tsx`、`sidebar.tsx`，`components/assistant-ui/elements/` 下的 `image.tsx`、`media-player.tsx`。
- **再做**
  1. 联调：登录状态变化时重建存储和运行时、登录回来恢复草稿、401 后回到未登录状态。这些各条线都做了并各自测过，这里把整条路径连起来过一遍。
  2. 端到端测试。界面线已经有两套浏览器测试（`npm run test:ui`、`npm run test:content`，共 17 项），在它们的基础上补缺，不要另起一套。要补的场景：从控制台带 hash 进入后完成一次带附件的对话、退出并清空后换另一个账号看不到旧记录、余额不足和模型不可用时的提示与操作。配置文件现在放在 `src/` 里，可以挪到 `tests/e2e/`。
  3. 体积检查：首屏 JS 现在是 437 KB（gzip 后），上限 450 KB。加一个超标就失败的检查并接进 `npm run check`。
  4. `deploy/nginx.conf`：静态资源长缓存、`index.html` 不缓存、SPA 回退、压缩、CSP。`assets/` 里有 PDF 解析用的 `.mjs` 工作线程和 `.bcmap` 字符映射，要配对 MIME 类型，CSP 的 `worker-src` 要放行本站。
  5. 复用原站域名时按需注销旧 Service Worker。
  6. 编写 `docs/DEPLOY.md`，说明静态部署、控制台预设和回退步骤。
- **验收**：`npm run check` 和 `npm run test:browser` 全部通过；负责人用真实密钥把 M1 的功能过一遍。

### F 通用化

- **独占路径**　整个仓库，接续 E 的集成结果。
- **目标**　作为独立的 New API 网页客户端发布。移除特定站点信息、外部客户端集成和推广入口。服务地址、模型和余额参数在部署时配置。
- **验收**　中英文 README、组件、测试、部署说明、参考图保持一致。验证未配置外链、服务切换时令牌和历史隔离、错误配置停止启动。运行 `npm run check` 和 `npm run test:browser`。

### G GitHub Actions 与 Docker 镜像

- **独占路径**　`.github/workflows/`、`Dockerfile`、`.dockerignore`、`docker-compose.yml`、`deploy/` 下的容器配置、本任务卡和 `docs/handoff/G.md`。
- **目标**　推送到 `main` 或提交 PR 时自动检查、测试并构建。按示例配置 Docker Hub 发布流程。容器用 Node.js 和 `serve` 提供静态页面，Compose 默认对外端口为 3000。
- **验收**　校验工作流语法，运行 `npm run check` 和浏览器测试。验证发布流程的标签处理和缺少 `Dockerfile` 时的行为。按用户要求，新增 Docker 配置的构建和测试留待后续。

### H 自助设置 API 密钥

- **独占路径**　`src/features/auth/`、`src/features/account/account-menu.tsx`、`src/lib/api/`、`src/components/layout/` 下的登录入口、`src/components/assistant-ui/elements/thread.aui.tsx`、`tests/e2e/layout.spec.ts`、README、项目书和部署说明中相关段落、本任务卡和 `docs/handoff/H.md`。
- **目标**　访客可以直接填写 API 密钥，已登录用户可以更换密钥。保留控制台登录和现有的本机存储。
- **验收**　密钥仅提交到配置的接口。验证失败或取消时保留原登录。刷新后可恢复，切换密钥后隔离记录和偏好，换回后可继续查看。

### I 可选的 New API 授权登录

- **独占路径**　`.env.example`、`public/config.json`、`scripts/dev-env*`、`src/config/site*`、`src/main.tsx`、`src/app/App.tsx`、`src/features/auth/`、顶栏登录入口、`tests/e2e/layout.spec.ts`、`tests/e2e/mock-api.ts`、相关说明和 `docs/handoff/I.md`。
- **目标**　未启用 OAuth 时前往配置的 New API 主页，启用时通过独立的 OAuth 服务地址获取聊天密钥。保留手动填写和更换入口。
- **验收**　模拟普通跳转、授权回调、取消和无可用密钥等情况。只向已配置的接口提交凭据，授权参数用完清除，恢复草稿且不自动发送。

### J 账户设置、模型管理与对话备份

- **独占路径**　账户设置与登录、模型与附件、对话存储和导出、运行时、顶栏、接口与站点配置、开发配置示例、相关测试和说明、`docs/handoff/J.md`。
- **目标**　集中管理密钥、可选的接口地址、模型、对话备份和清空。按账号缓存模型，支持手动刷新和编辑，默认支持图片。
- **验收**　模拟地址开关与密钥隔离、缓存和手动更新、模型选择与图片能力、导入导出和确认清空。在桌面和手机上核对设置和模型窗口。

### K 账户菜单额度显示

- **独占路径**　`src/lib/types.ts` 中的 `Balance`、`src/lib/api/client.ts` 及其测试、`src/features/account/balance.tsx`、`src/features/account/account-menu.test.tsx`、`tests/e2e/layout.spec.ts`、项目书相关段落、本任务卡和 `docs/handoff/K.md`。
- **目标**　放大账户余额和令牌额度数字。无限额令牌显示「令牌无额度限制」。
- **验收**　模拟无限额、有限额和账户余额同时可查的情况，验证刷新后正确切换，手机宽度下金额清晰且不溢出。

### L 外壳与首页

- **独占路径**　`src/components/layout/` 中的外壳和主题入口、`src/components/assistant-ui/elements/` 中的会话列表、`thread.aui.tsx` 的布局与输入框、`composer-menu.tsx` 和 `attachment*.tsx` 的上传与预览入口、账户菜单和助手设置弹窗、`src/styles/chat.css`、`src/config/suggestions.ts`、相关测试、`AGENTS.md`、`THIRD_PARTY_NOTICES.md`、项目书、参考图、README 和部署指南中入口位置的说明、本任务卡和 [L 交接说明](handoff/L.md)。
- **目标**　沿用官方 ChatGPT 示例的外壳、欢迎页和输入框。桌面侧栏记住宽度状态，手机抽屉选中会话后关闭。账户菜单固定在侧栏底部，模型与访客登录入口浮在内容区。加号菜单收纳上传、助手、自定义提示词和对话设置。保留登录、模型管理、附件解析、存储和消息样式。
- **验收**　用模拟接口验证侧栏和抽屉、账户与模型入口、输入框多行与附件、助手及设置、发送与停止。保留既有测试覆盖，运行 `npm run check` 和 `npm run test:browser`，将 1280 和 390 像素宽的欢迎页截图存到 `test-results/`，并排对照示例，更新项目参考图。

### M 消息与操作

- **独占路径**　`clone-thread-shell.tsx` 和 `src/lib/model-catalog.ts` 的两处 lint 修复、会话切换和输入框、消息、操作、思考过程、错误及附件展示、`src/styles/chat.css`、`src/app/` 的运行时接线、语音适配器接入、`src/config/site.ts`、`public/config.json`、`.env.example`、`scripts/dev-env.ts`、`vite.config.ts` 的环境文件加载、相关测试、第三方声明、部署指南、项目书、本任务卡和 `docs/handoff/M.md`。
- **目标**　先单独提交 lint 和会话切换丢输入的修复。按官方 ChatGPT 示例改消息、编辑、分支、滚动和附件展示，接入已有 Markdown 导出和分类错误操作。增加默认关闭的语音输入、语音模式和朗读开关。保留 L 的外壳与欢迎页，登录、接口和存储逻辑不变。
- **后续调整**　按补充截图调整 `src/features/account/` 的账户菜单和侧栏入口，将主题切换移到设置，在新对话下预留禁用的图像入口。同步更新界面测试、项目书、参考图和交接说明。
- **验收**　在项目根目录运行 `npm run check` 和 `npm run test:browser`。使用模拟接口覆盖切换会话立即发送、消息操作、导出、手机触控、附件和语音开关。在 1280 和 390 像素宽度截取对话页，与官方截图并排核对。
- **结果**　两条命令均通过，217 项单元测试、62 项浏览器测试全部通过。输出末尾、语音配置和截图路径见 [M 交接说明](handoff/M.md)。

### N 登录与授权地址默认值

- **独占路径**　`src/config/site.ts`、`scripts/dev-env.ts` 及其测试、`src/features/auth/auth-store.ts`、`src/features/auth/oauth.test.ts`、`clone-thread-shell.tsx` 的登录跳转判断、`tests/e2e/layout.spec.ts` 的登录测试、`.env.example`、README、部署指南、项目书相关段落、本任务卡和 `docs/handoff/N.md`。
- **目标**　登录页和 OAuth 根地址各自默认使用聊天接口根地址，允许同址和单独指定。
- **验收**　验证开发与部署配置的留空、同址和分址，用模拟接口检查普通登录、OAuth 回调及手动密钥登录。

### O OAuth 个人资料与额度展示

- **独占路径**　`src/features/auth/` 的授权与资料接入、`src/features/account/`、`src/components/layout/settings-dialog.tsx`、额度换算与会话类型、相关模拟测试、项目书、部署指南、本任务卡和 `docs/handoff/O.md`。
- **目标**　OAuth 登录后在账户入口显示用户名和用户余额，个人资料展示用户 ID、用户名和邮箱。令牌额度只在设置的令牌区域显示。保留手动密钥登录、刷新、充值和账号隔离。
- **验收**　模拟完整授权、缺失资料、额度权限、无限额、切换账号和退出，核对桌面和手机界面。在项目根目录通过 `npm run check` 和 `npm run test:browser`。

### P 模型分组与默认过滤

- **独占路径**　`src/config/models.ts` 及其测试、`src/lib/model-catalog.ts`、`src/features/models/`、设置弹窗的模型数量、`tests/e2e/layout.spec.ts` 的模型相关测试、README、项目书和部署说明的模型段落、本任务卡和 `docs/handoff/P.md`。
- **目标**　统一 OpenAI 分组，默认开启常用 GPT 的图片输入，移除模型列表的图片标注。默认隐藏低于 GPT-5.6 和审核、预留模型，允许用户在设置中调整。
- **验收**　验证首次登录、缓存恢复、手动刷新、切换过滤、全部隐藏时一键恢复和模型回退。模拟发送并核对模型 ID，检查手机与桌面布局。

### Q Responses 对话、工具与本机项目

- **独占路径**　对话接口与模型配置、运行时、存储与备份、项目和附件、模型与工具栏、侧栏与首页、账户清空提示、相关测试与样式、参考图、第三方登记、项目书、README、部署指南、本任务卡和交接说明。
- **目标**　默认使用 Responses 接口，提供视觉输入、思考强度、联网、图像和浏览器工具。按截图调整首页和导航，项目、资料与对话按账号保存在本机。
- **验收**　模拟流式请求、工具调用和异常，检查本机项目归属与备份恢复、桌面和手机操作。通过 `npm run check` 和 `npm run test:browser`。

### R 设置与移动端

- **独占路径**　设置与入口、助手和模型管理界面、按需加载、移动端和主题样式、版本号注入、相关测试及文档。补充 [OAuth 余额跨域说明](OAUTH-BALANCE.md) 和登录后仅自动查询一次的模拟验证，服务端由维护者调整。
- **目标**　先单独提交按需加载，首屏 JS gzip 降到 430 kB 以下。整合通用、账户、模型、对话、助手、数据、关于七类设置，模型管理内嵌，手机全屏，保持现有登录、存储、接口和过滤逻辑。
- **验收**　在项目根目录运行 `npm run check` 和 `npm run test:browser`，模拟接口验证各入口、手机触控、键盘与滚动、深浅色。保存 1280 和 390 像素各分类截图以及深色首页、对话和设置，结果见 [R 交接说明](handoff/R.md)。

### AF 聊天预设优先尝试 OAuth 与 Docker 部署

- **独占路径**　`src/features/auth/`、`src/config/site*`、`src/main.tsx`、`scripts/` 中的开发配置、公开配置、构建校验与手动验收配置读取、`vite.config.ts`、两个配置示例、`public/config.json`、Git 和 Docker 忽略规则、Dockerfile、Compose、`deploy/`、YAML 开发依赖及锁文件、相关测试、协作规则中的配置约定、README、项目书、部署指南、本任务卡和 `docs/handoff/AF.md`。
- **目标**　通过默认关闭的开关控制有效聊天预设进入时优先尝试 OAuth，失败自动使用原预设登录。开发只读 `config.yml`，保留本机开发密钥和预设测试入口。`.env` 只用于 Docker Compose，镜像和公开配置不含密钥。
- **验收**　模拟成功、失败、超时、关闭开关、无效链接、刷新和切换账号。验证容器配置与回调路由，按发布要求只检查本次改动，记录镜像构建的实际验证范围。

### AG 简化 Compose 配置与镜像发布流程

- **独占路径**　`docker-compose.yml`、`.github/workflows/`、`scripts/public-env.test.ts`、`package.json` 和锁文件的版本号、README、部署指南、本任务卡和 `docs/handoff/AG.md`。
- **目标**　在同一份 Compose 文件中提供引用部署环境文件和直接填写必要变量两种用法。完整变量见 `.env.example`。GitHub Actions 仅保留 Docker 发布工作流。
- **验收**　用模拟配置分别验证两种写法，不读取本机 `.env`。确认仅保留原有的镜像构建和推送工作流，发布 `v0.1.1`。

### AH 合并 alpha 登录弹窗与模型分组

- **独占路径**　`alpha` 登录弹窗、设置、模型选择、模型分组及其单元和浏览器测试，`src/config/site.ts`、`public/config.json`、`scripts/public-env.ts` 及测试、配置示例、README、项目书、部署指南、本任务卡和 `docs/handoff/AH.md`。
- **目标**　合入登录弹窗、可配置的 New API 登录按钮、按需展开的密钥表单和 GPT 模型分组。保留聊天预设的静默授权和失败回退、本机 YAML 与 Docker 部署配置。
- **验收**　运行 `npm run check` 和浏览器测试。使用模拟接口验证登录、草稿恢复、预设授权与回退、空输入和更换密钥。核对桌面与手机弹窗。

### AI Compose 直接部署已发布镜像

- **独占路径**　`docker-compose.yml`、`.env.example`、`scripts/public-env.test.ts`、README、部署指南、本任务卡和 `docs/handoff/AI.md`。
- **目标**　使用已发布镜像和部署环境变量启动，不依赖源码、Dockerfile 或宿主机配置挂载。同一份 Compose 继续提供两种配置示例。
- **验收**　在独立目录检查两种配置的解析结果、镜像与端口。验证镜像内置配置可被公开变量覆盖，保留手动从源码构建的入口。

### AJ OAuth 自动登录链接

- **独占路径**　`src/main.tsx`、`src/features/auth/auth-store.ts`、`tests/e2e/layout.spec.ts`、README、项目书、部署指南、本任务卡和 `docs/handoff/AJ.md`。
- **目标**　访客访问 `/auto_login` 时，启用 OAuth 的站点自动发起授权。关闭时直接返回首页。保留已有会话。
- **验收**　用模拟接口验证授权成功、取消、发起失败、关闭 OAuth 和已登录场景，确认返回首页后刷新不会重复授权，原有登录入口可用。

### AK OAuth 多密钥选择与对话共享

- **独占路径**　登录授权、账户设置、会话和模型偏好、已验证模型缓存、对话数据迁移、相关测试、README、项目书、部署说明、本任务卡和交接说明。
- **目标**　优先使用仅提供 GPT 对话模型的密钥，支持记住手选密钥和自愿保存全部密钥。同一 OAuth 用户切换密钥后保留聊天记录，更新模型与额度。
- **验收**　模拟多密钥登录、选择优先级、失败和取消、刷新与退出、旧记录迁移、账号隔离，核对桌面和手机设置。运行 `npm run check` 和浏览器测试。

### AL v0.2.0 版本规划

- **独占路径**　`docs/PLAN.md`、`docs/PLAN-v0.2.0.md` 和 `docs/handoff/AL.md`。
- **目标**　拆分纯前端任务协作、中英界面和成果交付的实施步骤，明确现有组件、需开发的功能和浏览器边界。本卡只交付计划。
- **验收**　核对 14 个组件的源码和接入条件，检查 AM 至 AV 的依赖、独占路径、验收场景和版本边界，保留当前应用版本及运行行为。

### AM 至 AV 第二版实现

按 [v0.2.0 任务卡](PLAN-v0.2.0.md#任务卡) 顺序实施。各卡的交接说明写入 `docs/handoff/任务号.md`。

### BH 生成中断后保留回答、旧版浏览器兼容

- **独占路径**　`src/runtime/model-adapter.ts`、`src/runtime/reply-draft.ts`、`src/runtime/tasks/recovery.ts` 的 `saveProgress` 签名、`src/lib/compat.ts`、`URL.canParse` 与 `AbortSignal.any` 的调用处、`.oxlintrc.json`、相关测试、本任务卡和交接说明。
- **目标**　普通对话生成中切后台、断网或页面被系统回收后，重新打开仍能看到已收到的内容和重试入口。iOS 16.4 和 Safari 17.3 以下不再因 `URL.canParse`、`AbortSignal.any` 导致联网搜索、生图、任务和登录失败。
- **验收**　模拟冻结、隐藏、关闭和断流时本机记录保留部分回答；正常完成后不多出消息；卸载后重新挂载可见部分回答和重试；临时聊天不写入；删除会话后不写回。删除两个接口后搜索来源、生图链接、备份导入和信号合并仍可用。通过 `npm run check`。

### BI 手机模型选择移到顶部

- **独占路径**　`src/features/models/model-picker.tsx`、`src/components/assistant-ui/elements/thread.aui.tsx` 的输入框与顶部、`src/components/layout/clone-thread-shell.tsx` 的临时聊天按钮、相关浏览器测试、项目书对应条目、本任务卡和交接说明。
- **目标**　宽度小于 768px 时，模型选择和用量环从输入框移到顶部中间，输入框只留加号和发送。桌面布局不变。负责人已同意手机端不再沿用 U 任务卡「去掉顶部模型按钮」的要求。
- **验收**　390 和 320 像素下顶部各按钮不重叠、模型名不截断，菜单向下展开，切换宽度不丢草稿。通过 `npm run check` 和 `npm run test:browser`。

### BJ 新建文档、Safari 运行代码与键盘遮挡

- **独占路径**　`src/runtime/tasks/agent-tools.ts`、`src/runtime/tasks/files.ts` 的新建分支、`src/features/runner/worker.ts`、`public/runner.html` 及两处部署策略、`src/app/visual-viewport.ts` 及其接线、相关测试、部署指南对应条目、本任务卡和交接说明。
- **目标**　修复 `5bc1ee1` 实测报告中的三项问题：真实模型新建文档被拒绝、Safari 不能运行 Python 和 JavaScript、切回前台后键盘工具条盖住发送按钮。
- **验收**　真实模型用两种协议均能新建文档。iPhone 模拟器的 Safari 能运行两种语言，联网与本机存储仍不可用。键盘展开时切后台再返回，草稿保留，再次输入时发送按钮不被遮挡。通过 `npm run check` 和 `npm run test:browser`。

### BK 修复镜像构建的首屏体积超限

- **独占路径**　`src/features/auth/` 的授权换码与密钥检查、`src/features/attachments/` 的文字解码与图片压缩、`scripts/verify-build.ts`、相关测试、本任务卡和交接说明。
- **目标**　镜像使用的 Node 24 下首屏体积不超过 450 kB，不放宽上限，登录和附件行为不变。
- **验收**　在 Node 24.24.0 下通过 `npm run check`，只用 `Dockerfile` 复制的文件可以构建并启动。

### BL 去掉输入框的工作模式标签

- **独占路径**　`src/lib/chat-options.tsx` 的 `useTaskMode`、`src/components/assistant-ui/elements/chat-tools.tsx` 的 `ComposerMode`、相关浏览器测试、项目书对应条目、本任务卡和交接说明。
- **目标**　由思考强度自动进入工作模式时，输入框不再显示「工作 · 极高」标签和旁边的额度提示。工作模式的执行方式不变。
- **验收**　中及以上强度不显示标签，在模型菜单选轻度可返回聊天。编程、深度研究、必用工具和旧会话的工作标签保留。通过 `npm run check` 和 `npm run test:browser`。

### BM 编程模式可直接写新代码及遗留问题

- **独占路径**　`src/features/artifacts/code/changes.ts` 的 `selectedSources`、`src/runtime/tasks/files.ts`、`src/runtime/tasks/engine.ts` 的询问范围、任务卡片、外壳的 `closeFile`、附件提示、相关测试、项目书对应条目、本任务卡和交接说明。
- **目标**　编程模式没有代码附件时不再报错，可直接写代码、运行和新建文件。修复关闭工作区后焦点被移走、同批附件的超限提示被覆盖。
- **验收**　两种协议下无附件可写代码和建文件，不开放修改建议。有附件或文件夹时仍逐份审查，已截取的代码仍在请求前拦截。通过 `npm run check` 和 `npm run test:browser`。

### BN 整理说明、许可和正式版分支

- **独占路径**　`README.md`、`README.en.md`、`LICENSE`、`public/third-party-licenses.txt`、关于页、`vitest.config.ts`、`scripts/sync-main.mjs`、`docs/design/`、相关文档引用、本任务卡和交接说明。
- **目标**　说明精简，项目按 MIT 协议开源，依赖的许可声明集中到一个文件。`main` 只保留构建和部署需要的文件，`alpha` 保留全部内容。
- **验收**　`alpha` 通过 `npm run check` 和 `npm run test:browser`。`main` 可独立安装、检查类型和构建，文档内链接有效。

### BO 项目改名为 NewChat-ui

- **独占路径**　默认站点名称及其示例、页面标题、说明文档、包名、演示稿主题名、`docs/design/`、相关测试断言、本任务卡和交接说明。
- **目标**　默认名称改为 NewChat-ui，`CHAT_SITE_NAME` 仍可覆盖。
- **验收**　本机存储键、备份格式和文件引用标记不变，旧对话和旧备份可用。通过 `npm run check` 和 `npm run test:browser`。

## 5. 发布前核对

按[部署指南](DEPLOY.md)配置 New API 根地址、聊天预设、可选登录及充值入口。根据实例核对模型权限、图片支持和余额换算。切换站点或 API 前提示用户导出需要保留的记录。

### U 输入框模型选择与站点名称

- **独占路径**　`src/features/models/model-picker.tsx` 及其测试、`src/components/assistant-ui/elements/` 的 `chat-tools.tsx`、`thread.aui.tsx`、`model-selector.aui.tsx`，`src/components/layout/` 的 `clone-thread-shell.tsx`、`login-context.ts`、`about-settings.tsx`，`src/config/` 的 `site.ts`、`models.ts` 及其测试，`src/lib/model-catalog.ts`、`src/main.tsx`、`src/styles/chat.css`、`index.html`、`public/config.json`、`.env.example`、`scripts/dev-env.ts`，受影响的 e2e 测试、README、项目书、部署说明、本任务卡和 `docs/handoff/U.md`。
- **目标**　参照 ChatGPT 截图，去掉顶部模型按钮和输入框下方的快捷入口，模型和思考强度合并到输入框右侧的同一个选择器。默认只显示 GPT-6 及以后的版本，旧版默认值 5.6 自动升级，用户仍可在设置中调低。侧栏标题和回答提示使用可配置的站点名称，默认 NwafuChat。
- **验收**　通过 `npm run check` 和 `npm run test:browser`。核对 1280 和 390 像素下首页、展开的选择器、对话页和访客菜单的截图。
