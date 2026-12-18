<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/lorehelm-wordmark-dark.svg">
    <img alt="LoreHelm" width="320" src="docs/assets/logo/lorehelm-wordmark-light.svg">
  </picture>
</div>

# LoreHelm Community Edition · 知舵

**一个工作台，无限能力。**

[English](README.md) · [简体中文](README.zh-CN.md)

**v0.1.0-beta.1** · 本版供社区体验、技术研究与测试。请使用非敏感数据，先阅读[部署注意事项](SECURITY.md)。

LoreHelm 是开放、可扩展的自托管 AI 智能体工作台，支持对话、模型配置、Agent、Skill 与受权限控制的 MCP 工具。

LoreHelm 可独立运行，也可接入限定知识库范围的 LorePier MCP 端点。开发验收中，使用 DeepSeek 的 Agent 已检索到文档片段，并在回答中给出来源文件名。

## 工作台预览

![LoreHelm 九个真实界面](docs/assets/screenshots/workspace.png)

[Agent 调用 LorePier 的真实问答](docs/assets/screenshots/lorepier-retrieval.png)

## 让智能体查询知识库

在 MCP Center 连接 LorePier，将授权检索工具绑定到 Skill 并发布。将 Skill 分配给 Agent 后，可以在对话中查看实际工具调用和引用文件名。点击引用精确跳到 PDF 原文页的专项验收尚未完成。

## 从源码安装

在源码目录运行安装脚本。首次运行会生成带独立凭据的私有 `.env`、构建镜像并启动服务。默认访问地址为 `http://127.0.0.1:4580`。

```sh
git clone --branch v0.1.0-beta.1 --depth 1 https://github.com/085410/LoreHelm.git lorehelm
cd lorehelm
./scripts/install.sh --build
```

只初始化并验证 Compose 配置时，运行 `./scripts/install.sh --check`。服务启动后，用 `docker compose exec api npm run tenant:bootstrap -- --help` 查看创建首个租户和管理员的参数。

[系统架构](docs/zh-CN/architecture.md) · [备份与恢复](docs/zh-CN/backup.md) · [接入 LorePier](docs/zh-CN/lorepier.md) · [开发路线图](ROADMAP.md) · [品牌资源](docs/zh-CN/brand.md)

[功能与验收](docs/zh-CN/capabilities.md) · [RAG 依赖构建](docs/zh-CN/reproducible-build.md)

[发布与演示素材](docs/release/launch.md)

[CHANGELOG](CHANGELOG.md) · [CONTRIBUTING](CONTRIBUTING.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
