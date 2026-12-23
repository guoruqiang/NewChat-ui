# BN 整理说明、许可和正式版分支

## 做了什么

- 重写 `README.md`，英文版拆到 `README.en.md`，只保留功能、部署、开发、隐私、致谢和许可。截图换成当前界面，由模拟接口生成。
- 新增 `LICENSE`（MIT）。原 `THIRD_PARTY_NOTICES.md` 去掉逐项改编说明，合并重复的许可全文，移到 `public/third-party-licenses.txt` 随站点发布。
- 关于页改为一句说明和一个链接，不再内嵌许可全文。
- 测试配置从 `vite.config.ts` 拆到 `vitest.config.ts`，构建不再依赖测试框架。
- `scripts/sync-main.mjs` 从 `alpha` 生成 `main`：去掉测试、开发文档、代理规则和测试依赖，独立安装、检查类型和构建通过后才更新本地 `main`，不推送。

## 拿了哪些现成的，自己写了哪些

- 许可文字原样取自原声明文件，没有新增依赖。

## 对外提供什么

- 发布流程：在 `alpha` 提交后运行 `node scripts/sync-main.mjs`，再推送 `main` 和标签。请使用与镜像相同的 Node 24。

## 和任务卡不一致的地方，以及原因

- 第三方许可没有全部删除。随站点分发的 MIT、Apache-2.0、BSD 和 MPL-2.0 代码要求保留版权与许可声明。

## 没做完或有疑问的地方

- `LICENSE` 的版权人写为 GitHub 用户名，待负责人确认。
- 历史提交中仍有被移出 `main` 的文件。

## 动了独占路径以外的哪些文件

- `Dockerfile`、`.dockerignore`：不再复制原声明文件。
- `AGENTS.md`：补充分支与发布规则。

## 怎么验证

- Node 24.24.0 下 `npm run check` 通过，1393 个单元测试，无跳过。英文首屏 449294 字节。
- 浏览器测试分 3 份同时运行，535 项全部通过。
