# AM 双语基础与设置入口

## 做了什么

通用设置增加语言选项。中文默认，首次不读取浏览器语言。英文词表只在选择英文或恢复英文偏好时加载。先清除登录链接，再恢复语言并渲染授权或启动提示。按源保存到 `new-api-chat:language`，同源标签页联动，无法存储时仅当前页生效。切换无需重建应用或请求模型。

## 拿了哪些现成的，自己写了哪些

沿用主题的订阅方式和设置单选菜单。核对 assistant-ui 的 settings-panel、ChatGPT 示例和现有包，未提供语言偏好。自行实现词表、占位符和加载逻辑。无新依赖或复制源码。

## 对外提供什么（导出的函数、组件、怎么用）

`useT()` 返回翻译函数，非组件显示用 `translate`，`useLanguage()` 订阅当前语言。`zh-CN.ts` 的原文为类型基准，`en.ts` 一一对应。参数作为对象传入，只替换一次。设置分类使用固定英文编号，翻译只影响显示。

## 和任务卡不一致的地方，以及原因

`index.html` 已有中文 lang。订阅放在显示组件，App、站点配置和运行时无需跟着语言变化。设置之外的现有文案在 AN 接续。

## 没做完或有疑问的地方

工作任务运行中切换语言待 AQ 联调。真机、真实授权未验证。

## 动了独占路径以外的哪些文件

`src/features/account/account-menu.tsx` 和 `src/components/assistant-ui/elements/composer-menu.tsx` 改用分类编号，账户入口跟随语言。`tests/e2e/playwright.config.ts` 注册语言测试。

## 怎么验证（命令、手动步骤）

`npm run check` 通过，40 个文件、1001 项单测、0 跳过，首屏 JS gzip 401.35 kB。`playwright test --config tests/e2e/playwright.config.ts language.spec.ts` 模拟接口 4 项通过。英文浏览器先登录，发送问题、留文字与附件、编辑提示词，来回切换并刷新，接口计数不变。`src/i18n/index.test.ts` 核对缺词、参数、存储异常和跨页同步。已并排核对 `test-results/AM/compare-0.png`，含 1280、390 浅深色。
