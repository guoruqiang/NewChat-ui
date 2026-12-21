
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
