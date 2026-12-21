# AW 聊天与工作合并

## 做了什么
新提问用轻度、中、高、极高、Ultra 五档。轻度保持原普通请求，中及以上使用任务工具。Ultra 必须逐模型开启，只有该档提示允许主动分工。显式编程优先，关闭合并恢复三项单选。旧 auto 只在读取时按轻度处理。运行中改档不改变已发送和已排队的请求。编辑与重新生成使用原回答的模式和强度。

## 拿了哪些现成的，自己写了哪些
沿用模型选择器、菜单、偏好、Choice 和 assistant-ui 本地队列。核对标签 @assistant-ui/react@0.15.42 的 useLocalRuntime、local-thread-runtime-core、local-runtime-queue.test.tsx 与已安装声明。运行时由 useState 持有，选项经 __internal_setOptions 更新，关闭只销毁队列。按每个已挂载会话最后一条运行中的任务消息打开队列，保留至排队消息派发完。自行补充按轮判定、提示和显式模式备份白名单。未复制新组件，未加依赖。

## 对外提供什么（导出的函数、组件、怎么用）
chat-options 的 modelEfforts 过滤支持档位，modelEffort 解析实际选择，savedEffort 读取旧偏好，runMode 判定本轮模式。features.unified 与 CHAT_UNIFIED 控制站点合并，用户可在通用设置关闭。

## 和任务卡不一致的地方，以及原因
施工图的 runMode 伪码忽略旧 work，但验收要求带 custom.mode 的老会话保留工作。对这类会话保留显式选择，点标签可取消。新会话按轮工作不写会话模式。原助手消息未自动记下 runConfig，需显式保存模式和强度。旧备份实现实际丢弃模式，现仅接收 work、code。engine.test.ts 原快照用 high，新增浏览器用例在同一无普通工具条件下逐字段核对 low，原 high 断言保留。公开变量映射实际在 public-env.ts，public-config.ts 已通用合并，无须改动。

## 没做完或有疑问的地方
真实渠道的强度、计费、模型遵循分工提示及真机未验证。本地安装锁定依赖时 Node 25.8.1 有 Vitest 和 nanoid 引擎版本提示，类型、测试及构建均正常。浏览器使用本机 Chrome，外部请求由模拟夹具拦截。

## 动了独占路径以外的哪些文件
- src/features/models/model-picker.tsx、src/features/assistants/settings-panel.tsx 是实际显示档位、恢复默认和处理无推理模型的入口。src/app/App.tsx 同时处理持久与临时会话初值。
- src/runtime/model-adapter.ts、src/app/chat-errors.ts、src/runtime/tasks/engine.ts 固定本轮参数、成功和失败时的元数据、按强度拼接提示。src/features/export/backup.ts 补模式往返。
- 按通用约定更新 src/i18n 两份词表、public/config.json、config.example.yml、.env.example、scripts/public-env.ts 和 docs/DEPLOY.md。更新状态表、相邻单测和浏览器注册。
- model-picker.test.tsx 与 settings.spec.ts 的默认按钮从无档名改为带轻度，默认设置从自动改为轻度，只支持低时由自动和低两项变为轻度一项。高被禁用时从不传强度改为传 low。workspace.spec.ts 从选择自动且省略 reasoning 改为选择轻度并精确核对 low。site.test.ts 的完整默认表追加 unified。mock-api.ts 支持站点开关。tasks、interaction、coding、artifacts、work-example、office、recovery、acceptance、release、workspace 以关闭合并的站点验证原手动模式，保留原操作和断言。

## 怎么验证（命令、手动步骤）
- npm run check 通过，51 个文件，1,147 项，跳过 0，首屏 JS gzip 406.49 kB。
- PW_CHANNEL=chrome 下使用 tests/e2e/playwright.config.ts，unified.spec.ts 6 项通过，tasks、interaction、settings、workspace 合计 40 项通过。运行中普通回车保留草稿并换行，排队按中、轻度、高依次发出。
- test-results/AW/compare-0.png 已将 1280 和 390 像素的五档菜单与工作标签同官方截图并排核对，未见横向越界。
