# LoreHelm 系统架构

下图根据迁入后的代码绘制。社区版独立部署和双产品联调分别设有验收步骤。

```mermaid
flowchart LR
  UI["React 智能体工作台"] --> API["Node.js API"]
  API --> Access["会话、工作区与角色校验"]
  Access --> Agent["Agent 执行"]
  Access --> Admin["系统管理与资源目录"]
  Agent --> Models["模型供应商"]
  Agent --> Guard["工具与知识访问校验"]
  Guard --> MCP["MCP 连接"]
  Guard --> Skill["Skill 执行"]
  Guard --> Knowledge["知识接入与原文访问"]
  Knowledge --> Pier["LorePier REST 与 MCP 端点"]
  API --> Mongo["MongoDB"]
  API --> Search["Meilisearch"]
  API --> Ingest["本地文档与检索服务"]
  Ingest --> Vector["PostgreSQL 与 pgvector"]
```

`api/server/routes` 提供 HTTP 路由及管理入口。`packages/api/src` 包含 Agent、MCP、远程知识、租户和 Skill 的共享服务实现。React 界面复用独立工作区中的 API 类型和界面组件。

工作区开通使用单独的高权限连接。日常知识读取经由后端检查权限，原文访问同样经过受控路径。开通凭据保存在服务端，普通检索使用范围明确的独立凭据。

## Agent 和 MCP 工具执行

```mermaid
flowchart LR
    User["用户请求"] --> Auth["租户、会话和 Agent 权限"]
    Auth --> Binding["解析 Skill 发布版本"]
    Binding --> Plan["解析能力包和工具映射"]
    Plan --> Check["检查 MCP 工具权限与网络策略"]
    Check --> Model["运行配置的对话模型"]
    Model --> Call["执行模型请求的已授权 MCP 工具"]
    Call --> Result["工具结果"]
    Result --> Model
    Model --> Stream["输出流式回答和执行记录"]
```

实际验收路径使用绑定到 Agent 的已发布 Skill。工具发现和执行会检查工作区配置与访问权限。双产品链路和认证方式见 [在 LoreHelm 中接入 LorePier](lorepier.md)。
