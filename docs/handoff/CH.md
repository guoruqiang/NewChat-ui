# CH 浏览器接入，删除旧中继

## 做了什么

- 有后端并使用站点地址时，浏览器只访问本站。持久会话的对话和全部生图走 `/backend/jobs/`，临时聊天、模型列表、用量、搜索等走 `/backend/api/`。
- 每一轮请求先在本机记下编号，再提交一次。之后不管断线、代理报错还是回执丢失，都只按原编号查询，不重发。
- 删除 TypeScript 图片中继、开工前的探测、后端拒绝后退回直连。
- 回答达到长度上限或被内容过滤截断时，保留文字并说明，不再显示成正常完成。

## 拿了哪些现成的，自己写了哪些

- 现成的：两个协议解析器、工具、用量和报错代码都没有拆，仍收到一个普通的 `Response`。重试规则沿用旧中继。
- 自己写的：`src/lib/api/backend.ts`、`src/lib/reply-jobs.ts`、测试用的 `src/test/backend.ts`。

## 对外提供什么

- `viaBackend(session)`：请求是否经过后端，全站只有这一处判断。
- `requestJob`、`collectJob`、`dropJob`：提交、续取、删除。
- `trackReply(session, options)`：跟踪一次回答的各轮请求。
- `startBackend()`（测试用）：启动编译好的后端和可控的模拟上游。

## 和任务卡不一致的地方，以及原因

- 锁按回答命名，不按轮次。否则两轮之间会有一瞬间没有锁，其他标签页可能插进来。
- 回答进行到一半时断网，下一轮等联网后再提交，不立刻报错。此时请求还没有发出，等待不会造成重复付费。
- HTTP/1.1 下同时最多读 4 条，给提交和停止留两条连接。

## 没做完或有疑问的地方

真实渠道未验证。

## 动了独占路径以外的哪些文件

`src/lib/api/errors.ts` 增加 `LostReply`，用来原样显示「渠道可能已计费」。

## 怎么验证

`npx vitest run src/lib/api/backend.test.ts src/lib/reply-jobs.test.ts src/lib/image-jobs.test.ts`。连的是编译好的真实后端，不是用 TypeScript 模拟的。
