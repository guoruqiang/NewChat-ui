# AD 附件超限提示写明文件名并及时清除

## 做了什么

修复 [AC](AC.md)「发现的问题」第 2 条：选择超过单文件上限的文件后，提示「单个文件上限为 20 MB，当前文件大小为 113.44 MB。」没有写明是哪个文件。点「新对话」再加入合规的节选后，这条提示还在，容易误以为新文件也超限。

改后的表现：

- 超限提示前加文件名，例如「整本扫描教材.pdf：单个文件上限为 1 MB，当前文件大小为 2 MB。」。
- 已在新对话时再点「新对话」，提示随输入框一起清除。从其他对话切到新对话时，原本就会清除。
- 超限之后再选文件，新文件加入时提示清除。
- 同一次多选里混有超限文件时，同批其他文件加入后仍保留提示。这个行为与改前相同。

原因有两个：

1. 超限的附件会被自动移除（`attachment.aui.tsx` 的 `rejected`），列表里留不下文件名，提示只剩 `checkSize` 的原文。
2. 改前只要提示含「上限」，任何文件加入时都保留它，没有区分同批和之后再选。此外，已在新对话时点「新对话」只调用 `composer.reset()`，不切换会话，提示组件不重新挂载，也就不会清除。

## 拿了哪些现成的，自己写了哪些

沿用 assistant-ui 的 `composer.attachmentAddError`、`composer.attachmentAdd` 事件和 `__internal_getRuntime` 读取已排队附件的写法（同文件 `useComposerFilePicker` 已在用）。新写的部分：

- 记录超限时已在列表中的附件编号，用来区分同批和之后再选。
- 在 `thread-switch.ts` 加了 `composerResets` 事件，由「新对话」在原地清空时发出。

## 对外提供什么

`thread-switch.ts` 新增导出 `composerResets`（`EventTarget`）。清空输入框而不切换会话时，发出 `reset` 事件，附件提示会随之清除。

## 和任务卡不一致的地方，以及原因

没有任务卡。负责人在对话中要求修复 AC 的这一条并合并到 `main`，已在 `docs/PLAN.md` 补 AD 一行。

## 没做完或有疑问的地方

- 资料库和项目弹窗里的超限提示没有改。它们一次只处理一个文件，提示随弹窗关闭消失，AC 也没有报告这两处。
- 「单次提问的附件合计上限」和「本账号原件存储上限」两种提示走同一条路径，也会加上文件名，规则相同。
- 只用模拟接口和 2 MB 的测试文件验证，没有用 AC 的 113.44 MB 原件复测。

## 动了独占路径以外的哪些文件

- `src/components/assistant-ui/elements/attachment.aui.tsx`
- `src/components/assistant-ui/elements/thread-list.aui.tsx`
- `src/components/assistant-ui/elements/thread-switch.ts`
- `tests/e2e/files.spec.ts`
- `docs/PLAN.md`（新增 AD 一行）

## 怎么验证

1. `npm run check`：35 个文件、932 项单测通过，首屏 JS gzip 后 397.95 kB。
2. `npm run test:browser`：178 项通过（原 177 项加新增 1 项）。
3. 新增用例 `tests/e2e/files.spec.ts`「超限提示写明文件名，切换对话或改选文件后不再残留」：
   - 改前第一步就失败：实际提示里没有文件名。
   - 改后连续 3 次通过。
4. 稳定性：
   - 第一次跑全套时，`workspace.spec.ts`「本机项目的指令和文档随提问发送…」失败了 1 次。这条用例单独跑 4 次、并发重复 10 次都通过，UI 全套重复 2 次（326 项）也全部通过，之后重跑全套 178 项通过。
   - 在 `main` 上 UI 全套重复 2 次（324 项）也全部通过。
   - 失败出在点开项目对话后等回答出现，与本次改动无关，复现率未查明。
5. 手动复现：
   - 把 `config.json` 的 `maxFileMB` 设为 1，选择一个大于 1 MB 的 PDF，提示应带文件名。
   - 点「新对话」，提示应消失。
   - 再选一个小文件，提示不应出现。
