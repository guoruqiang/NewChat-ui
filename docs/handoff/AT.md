# AT 办公文件生成与下载

## 做了什么

Markdown 与纯文本可生成 DOCX 和 PPTX，CSV 可生成 XLSX。工作区先显示结构预览，支持返回编辑、插入本机 PNG 或 JPEG、下载编辑稿和导出失败后重新尝试。设置 → 通用 → 办公文件导出可以独立停用。演示大纲用单独一行 `---` 分页，长内容续页、长表格重复表头。文档和演示稿包含标题、段落、列表、表格、图片与来源。文件由浏览器生成，不向服务端传输。

表格对 ISO 日期、数字、前导零、长编号和空值分别处理。公式样式内容写为普通字符串，CSV 下载对有风险的字段加文本前缀。来源链接以文字呈现，包内不产生宏或外部关系。编辑稿、成品各限 2 MiB，另有页数、图片、单元格和 XML 展开限制。超限或失败保留原稿和下载入口。

## 拿了哪些现成的，自己写了哪些

核对官方 elements、ChatGPT 下载动作、已安装 ActionBarExportMarkdown 和本机文档，复用 AS 工作区、下载函数和已有 JSZip。自行实现三种 OOXML 的必要部件、关系、样式和预览，按格式动态导入。JSZip 3.10.2 的许可选择 MIT，已登记 `THIRD_PARTY_NOTICES.md`，浏览器压缩分包 gzip 28.46 kB。原来在开发依赖中，同时由 Mammoth 间接使用。现在改为固定版本的直接运行时依赖，锁文件只移动顶层声明，没有升级包或应用版本。

## 对外提供什么（导出的函数、组件、怎么用）

`officeFile(format, text, draftName)` 返回 File。`OfficePreview` 提供格式选择、预览与重试。`parseReport`、`parseCsv`、`slides` 供预览和下载共用。按格式选择 .md、.slides.md 或 .csv。`safeCsv` 保护下载的 CSV 文本。

## 和任务卡不一致的地方，以及原因

没有增加三个完整办公套件依赖，沿用已安装的 JSZip 压缩本项目生成的标准 XML。没有引入 Worker，首版通过输入大小和展开规模控制内存。结构预览展示正文与分段，Office 最终换行、换页和字体由实际阅读软件决定。

## 没做完或有疑问的地方

真实 Office 打开、打印布局和实机下载未验证。手动复核文件位于 `test-results/AT/files/` 和 `test-results/work/files/`。首次导出后，压缩器可被打包下载复用。

## 动了独占路径以外的哪些文件

`package.json`、`package-lock.json` 仅变更 JSZip 的依赖类别。`src/lib/chat-options.tsx`、`src/components/layout/settings-dialog.tsx` 增加独立导出开关。`src/runtime/tasks/files.ts` 告知主模型可用的源稿格式和分页方式。`src/test/office.ts` 是共享测试夹具。

## 怎么验证（命令、手动步骤）

- `npm run check` 通过，46 个文件、1068 项通过，0 跳过，首屏 JS gzip 405.85 kB。`src/features/artifacts/office/office.test.ts` 解压核对校验值、内部关系和 XML，检验长标题、中英文、转义、日期、空值、公式文本、图片、来源和上限。
- `node_modules/.bin/playwright test --config tests/e2e/playwright.config.ts office.spec.ts work-example.spec.ts` 两个文件分别通过 6 和 4 项。下载异常可重试，超限可下载编辑稿，普通聊天不载入导出器，关掉办公导出后仍可读和下载原稿。
- `test-results/AT/compare-{0,1,2}.png`、`test-results/work/compare-{0,1,2,3,4}.png` 与官方示例并排检查了 1280、390 和浅深主题。工作示例包括上传两份灌溉资料、两路并行、中途只采用附件、核对矛盾与缺失项、手改结论、下载 DOCX 和 XLSX、刷新重开第 2 版。
- 本机的 python-docx、python-pptx、openpyxl 独立读回浏览器下载文件。样例文档含 7 段、1 表、1 图，演示稿 3 页、1 表、1 图，工作簿 5 行 6 列，公式样式内容为字符串。另核对工作示例的修改后结论、报价 120 和 125、空白运费。
