# LoreHelm 功能与验收

| 功能 | 实现入口 | 验收依据 |
|---|---|---|
| 模型服务、流式对话 | `api/server/routes`、`api/app/clients` | DeepSeek 真实对话通过 |
| Agent、Agent 目录、权限 | Agent 路由及 `packages/api/src/agents` | 创建并绑定 Agent，完成跨产品真实检索 |
| MCP 管理、工具、网络策略 | `packages/api/src/mcp` 与管理界面 | 工具发现、内网授权、端点令牌范围、依赖中断恢复 |
| Skill 和工具能力 | Skill 管理及 Agent 执行服务 | 发布并绑定 Skill，经由 MCP 调用检索 |
| 知识连接器、Wiki 导航 | `packages/api/src/remoteKnowledge` 与知识界面 | 连接器权限回归、真实来源文件名；文件位置跳转单独验收 |
| 文件与本地 RAG | `api/server/services/Files`、`services/rag-api` | 本地文件处理、独立 Docker 路径单独验收 |
| 租户、用户、角色、管理后台 | 租户与认证路由、管理导航 | 新租户开通、隔离持久化、权限检查 |
| 对话与文件管理、集成、账号设置 | React 工作台与类型化 API | 源码与生产构建覆盖，选用的外部服务需单独配置 |

[系统架构](architecture.md) · [连接 LorePier](lorepier.md)
