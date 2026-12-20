# AB 开发环境、对话布局和站点图标修复

分支 `task/AB-alpha-fixes` 从 `main` 的 `900ce54` 开出。图标、测试环境、界面分别提交在 `618d142`、`bd5d3ce`、`41df4ab`。未合并、未推送。

## 做了什么

| 命令 | `main` 基线 `900ce54` | AB 最终结果 | 基线失败用例 | 最终失败用例 |
|---|---|---|---|---|
| `npm run check` | 35 个文件，931 项单测通过 | 35 个文件，932 项单测通过 | 无 | 无 |
| `npm run test:browser` | 174 项通过（UI 159、内容 15） | 177 项通过（UI 162、内容 15） | 无 | 无 |

两轮均为 0 失败、0 跳过。原有 174 个浏览器用例逐名核对全部保留。新增 1 项单测和 3 项浏览器回归，新增失败 0，消失的失败 0。基线在大写盘符下运行，小写盘符的复现单列在第 1 项。

构建检查报告的首屏 JS 经 gzip 压缩后由 397.70 kB 增至 397.82 kB，低于 450 kB 上限。分块超过 500 kB 和 Shiki 引擎同时被静态、动态导入的警告在基线和本次构建中都存在。

### 1. Windows 盘符和重复模块

- 改前在 CMD 从 `d:\myApp\Nwafu-chat` 执行 `npm run check`，35 个测试文件全部在 `src/test/setup.ts:35` 的 `beforeEach` 报 `Vitest failed to find the runner`，0 项执行。记录同一测试进程的模块 URL，看到运行器先从 `file:///d:/…/vitest/dist/chunks/index.D5jWOaqm.js` 加载，测试初始化导入 `vitest` 时又从 `file:///D:/…` 加载了同一文件。两份模块各有自己的运行器状态。
- `vite.config.ts` 只在 Windows 的 `test.alias` 中精确匹配 `vitest`。用 Node 解析包入口，先转为相对工作目录的路径，再还原为绝对路径，沿用当前盘符。复测时同一进程只加载了一份运行器。工作目录、生产构建别名和依赖保持原样。三种目录的检查及预览都通过，已删除 `AGENTS.md` 自查行中的大写盘符限制。
- `scripts/verify-build.ts` 在 `generateBundle` 遍历全部 chunk 的 `moduleIds`。对项目 `src/` 里的路径统一斜杠和大小写后查重，同一文件出现不同写法时报告两条原路径并终止构建。新增 1 条单测，覆盖同一分块、跨分块、完全相同的路径和依赖包内的同名目录。
- 另用临时构建配置让入口再次引用 `src/config/site.ts`，不写入发布目录。同为 `D:` 时模块清单只有一条，构建成功。分别使用 `D:`、`d:` 时清单有两条，构建以状态码 1 退出并显示两条路径。

### 2. 远程图片下载失败后的预览

在 Windows Chrome 单独运行 `tests/e2e/images.spec.ts`，基线和最终构建各 11/11 通过，包括「远程图片下载失败时直接预览，刷新后只保留未保存提示」。保留 `900ce54` 的断言和业务代码。

项目只发出 1 次下载 `fetch`，刷新后不再请求签名地址。对照请求和节点挂载顺序，React DOM 的 `setInitialProperties` 给两个尚未挂载的 `img` 分别设置了 `src`，只有第二个节点挂载，`commitHostMount` 又赋值一次，因此浏览器复用缓存时只有 1 次 `image` 请求，逐次清除缓存后能复现挂载前 2 次、挂载后 1 次。

### 3–7. 首条回答、移动抽屉和滚动按钮

| 项目 | 改动 | Windows Chrome 验证 |
|---|---|---|
| 3 首条回答 | 加载期间按空行分段，用正文同款的 `my-3 leading-relaxed first:mt-0 last:mb-0`，段内软换行按普通空白处理。加载失败仍展示原文 | 拦住 Markdown 脚本，测完占位高度再放行。1280px 下单段自动折行改前 84→88px，改后 88→88px。AA 原例改前 108→100px，改后 100→100px。390px 下原例改后 152→152px。软换行、连续空行和 CRLF 也通过 |
| 4 抽屉 | 仅在宽度小于 `48rem` 时挂载移动抽屉，跨过断点时一并移除遮罩。关闭时选择可见的侧栏按钮恢复焦点，前景设置弹窗保留焦点 | 改前 767→768px 首帧里抽屉、遮罩、侧栏同时可见，焦点未回到侧栏。改后首帧只显示侧栏，焦点在「显示侧栏」或「隐藏侧栏」。再次收窄不会重开抽屉，手机上按 Esc 正常返回触发按钮 |
| 5 滚到底部 | 去掉本站的 `size-9` 覆盖。官方 `chatgpt.tsx` 第 192–201 行沿用 `TooltipIconButton` 的 `size-6`。6 × 0.25rem = 1.5rem，默认 16px 根字号下是 24px，`border-box` 包含 `p-2` 和边框 | 1280px 和 390px 下外框从 36×36px 变为 24×24px，箭头 20×20px，水平居中。上滚可见，点击能回到底部 |
| 6 保留原样 | 侧栏顶栏排布、深色侧栏边框和选中色、展开收起的宽度动画保留 | 核对改动和官方截图，并检查浅色 48px 窄栏、深色 260px 展开栏及手机抽屉 |
| 7 回归测试 | 在 `tests/e2e/layout.spec.ts` 新增 3 条，分别测回答高度、跨断点首帧与焦点、按钮尺寸。调整窗口前先登记首帧回调 | 在保留的 `900ce54` 构建上 3 条均失败，修复后 3 条均通过。再用 2 个并发进程将每条用例重复 5 次，15/15 通过 |

### 8. 图标

原图是负责人提供的 `test-results/logo.png`，180×180 白底。16 和 32 像素分别按像素网格重画，保留尖塔、门窗与两侧麦穗轮廓，去掉字带和密集细线。48、180、192 像素保留完整徽标。每侧按尺寸的 4% 取整。

| 图像 | 每侧留白 | 验证 |
|---|---:|---|
| ICO 16 | 1px | RGBA，最小非零整像素边距为 6.25% |
| ICO 32 和 `favicon-32.png` | 1px | 直接嵌入同一份 PNG，编码字节和解码像素均一致 |
| ICO 48 | 2px | RGBA，完整徽标 |
| `apple-touch-icon.png` 180 | 7px | RGB，不透明白底 |
| `icon-192.png` 192 | 8px | RGBA，完整徽标 |

文件名及 `index.html` 的引用不变。本机保留 [小图标预览](../../test-results/icon/preview.png) 和 [生成及验证脚本](../../test-results/icon/make.py)，两者都在忽略目录。预览上排是最近邻放大图，下排是浅色、深色模拟标签栏上的实际像素大小。

## 拿了哪些现成的，自己写了哪些

沿用 assistant-ui 的 `MessagePartPrimitive.Text`、`TooltipIconButton` 和官方 ChatGPT 示例已有的按钮类名。复用项目已安装的 Base UI `useMediaQuery`、`Sheet` 的 `actionsRef` 和 `finalFocus`，以及 `tests/e2e/mock-api.ts` 的登录与回复。自行补充了占位段落、断点切换与焦点处理、Vitest 入口解析、构建检查和回归测试。图标用本机 Python 和 Pillow 制作，未加依赖。

## 对外提供什么（导出的函数、组件、怎么用）

`scripts/verify-build.ts` 新增 `checkSourceModuleIds(chunks, srcDir)`，接收含 `moduleIds` 的分块数组和项目源码目录绝对路径。构建时自动调用。页面接口、组件调用方式和图标地址不变。

## 和任务卡不一致的地方，以及原因

`docs/PLAN.md` 原先没有 AB 行，按本次任务补入状态表。图片请求的额外次数来自 React 和浏览器，按第 2 项保留原实现。第 3–5 项通过现成组件即可完成，无需改动 `src/styles/chat.css`。

## 没做完或有疑问的地方

- 未直接运行 Linux 无头 Chromium。四次请求的时序在 Windows Chrome 的缓存对照中复现。全程使用模拟接口，未验证真实密钥或线上服务。
- 另有一个在旧构建上也能复现的焦点问题。从手机抽屉打开「设置」后拉宽，焦点会留在设置内。此时再按 Esc 关闭设置，原本要返回的手机账户按钮已卸载，焦点落在 `body`，按 Tab 可进入侧栏按钮。这个步骤涉及设置弹窗和账户入口，未改这些文件。
- 标签栏效果为合成预览，未在浏览器原生标签栏或 iOS 主屏实机核对。

## 动了独占路径以外的哪些文件

按交接流程更新 `docs/PLAN.md` 并新增本文。其余提交都在 A、B、C 各自的指定路径内。未改依赖、`index.html` 或其他仓库。

## 怎么验证（命令、手动步骤）

使用 Windows、Node.js 24.11.1、npm 11.11.1、Chrome 158.0.8127.108。先在 `main` 跑完两条基线命令，再开分支。

1. 在 CMD 分别执行 `cd /d d:\myApp\Nwafu-chat`、`cd /d D:\myApp\Nwafu-chat`，在 Git Bash 执行 `cd /d/myApp/Nwafu-chat`。每次运行 `npm run check`，即类型检查、lint、单测和构建。三次均为 35 个文件、932 项单测通过。Git Bash 里 `pwd` 显示 `/d/myApp/Nwafu-chat`，本机 Node 报告 `D:\myApp\Nwafu-chat`。CMD 小写盘符那次 Node 报告 `d:\myApp\Nwafu-chat`。
2. 每次构建后立即启动 `npm run preview -- --host 127.0.0.1 --port 4193 --strictPort`，用 `tests/e2e/mock-api.ts` 打开访客首页、模拟登录并发送问题。三次都显示欢迎页、模型选择和模拟回答，均未出现「无法读取登录信息」。三份构建的 `index.html` 哈希一致，入口脚本均为 `index-CwmlG_cZ.js`。
3. 在大写盘符目录运行 `npm run test:browser`，通过本机 Chrome 和模拟接口执行全套测试。要单独复核图片和布局，可在已构建的项目目录运行 `npm run test:ui -- images.spec.ts layout.spec.ts`。初次进入不会请求 Markdown 渲染器，脚本加载失败时仍显示原文。对照图见本机 [官方示例与修复后的页面](../../test-results/AB-B/comparison.png)。
4. 在本机运行 `python -B test-results/icon/make.py` 可重新生成图标和预览并检查边距、透明度、ICO 帧和 PNG 一致性。两次生成的文件哈希相同，Pillow 和 Windows System.Drawing 均可解码三帧。Playwright 默认拦截 `/favicon.ico`，因此用模拟夹具从本机预览取回原始响应再交给 Chrome 解码。四个地址均返回 200，解码成功，响应内容与 `public/`、`dist/` 对应文件逐字节相同。
