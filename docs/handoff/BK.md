# BK 修复镜像构建的首屏体积超限

## 做了什么

- `v0.3.0-rc.1` 的镜像构建失败，停在 `npm run build`。镜像使用 Node 24.24.0，本机使用 Node 25.8.1，两者自带的 zlib 不同，同一份代码 gzip 后相差约 1.5 kB。本机为 449829 字节，Node 24 为 451325 字节，超过 450000 字节的上限。
- 没有放宽上限。把只在特定操作时使用的代码移出首屏：
  - `oauth-exchange.ts`：授权换码和资料校验，授权回调后加载。
  - `oauth-probe.ts`：挑选、切换和检查授权密钥，授权登录和打开设置时加载。
  - `attachments/text.ts` 与 `attachments/image.ts`：文字解码和图片压缩，添加附件时加载。
- 代码按原样移动，判断条件和错误提示没有改动。构建检查要求这四个模块不得回到首屏。
- Node 24 下英文首屏为 449156 字节，余量 844 字节。

## 拿了哪些现成的，自己写了哪些

- 沿用现有的按需加载和 `verify-build.ts` 检查，没有新增依赖。

## 对外提供什么

- `fetchOAuthProfile` 改从 `oauth-exchange.ts` 导入。`chooseOAuthKey`、`loadKeySummaries`、`verifyOAuthSwitch` 改从 `oauth-probe.ts` 导入。

## 和任务卡不一致的地方，以及原因

- 负责人要求直接在 `alpha` 上修改，没有新建任务分支。

## 没做完或有疑问的地方

- **未验证**：本机没有 Docker，没有构建真正的镜像。真实的 OAuth 登录也没有测过。
- 发布前应使用 Node 24 运行 `npm run check`，否则可能再次出现本机通过、镜像失败的情况。
- 全量浏览器测试 533 项中有 2 项失败：
  - `acceptance-v3.spec.ts` 的研究报告用例（en-390-light）：BI 交接说明中记录的原有竞态。
  - `workspace.spec.ts` 的「本机项目的指令和文档随提问发送」：刷新后重新打开对话时没等到回答。改动前后各重复 40 次均通过，没有复现，原因未查明。

## 动了独占路径以外的哪些文件

- 无。

## 怎么验证

- Node 24.24.0 下 `npm run check` 通过，1391 个单元测试，无跳过。
- 只取 `Dockerfile` 复制的文件构建成功。按第二阶段的步骤生成配置并用 `serve@14.2.8` 启动，首页、配置、运行页和 Pyodide 返回 200，缺失文件返回 404。
- 浏览器测试使用本机 Chrome，531 项通过，2 项失败，见上。测试之后只改了 `oauth-keys.test.ts` 的等待时机。
