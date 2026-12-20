# AG 简化 Compose 配置与镜像发布流程

## 做了什么

在同一个 [docker-compose.yml](../../docker-compose.yml) 中保留两种配置示例。移除 `ci.yml`，保留原有的 [Docker 发布工作流](../../.github/workflows/publish-docker.yml)。

## 拿了哪些现成的，自己写了哪些

沿用原来的镜像名、端口、只读挂载和容器配置解析。用现有的 YAML 依赖验证切换注释后的配置。

## 对外提供什么

默认用 `env_file: .env`。需要直接配置时，注释掉这一行，取消下方 `environment` 块的注释，填写接口地址和 OAuth 设置。完整变量见 [环境变量示例](../../.env.example)。环境文件内的所有变量都会传入容器，部署时只放公开设置。

## 和任务卡不一致的地方，以及原因

无。按负责人要求推送 `main` 和 `v0.1.1`。推送主分支和创建 PR 不再触发自动检查，镜像仍按原有标签规则或手动操作发布。

## 没做完或有疑问的地方

镜像发布结果以 [GitHub Actions](https://github.com/guoruqiang/Nwafu-chat/actions/workflows/publish-docker.yml) 中 `v0.1.1` 的记录为准。未读取本机 `.env`。

## 动了独占路径以外的哪些文件

无。

## 怎么验证

- Docker Compose v5.8.1 在隔离目录解析原配置，用模拟环境文件和直接填写的配置分别验证变量、端口、构建参数和只读挂载。
- `npm run test -- scripts/public-env.test.ts` 通过 16 项，改动测试文件的 lint 通过。
- 确认工作流目录只剩 `publish-docker.yml`，内容与修改前一致。
