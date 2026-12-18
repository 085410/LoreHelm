# 在 LoreHelm 中接入 LorePier

分别部署两个应用，各自使用独立数据库和管理员账号。连接远程 LorePier 时使用 HTTPS。通过 Docker 私有网络接入时，在 LoreHelm 的租户 MCP 网络策略中授权 LorePier 服务的具体主机和端口。浏览器访问地址和后端内部地址分别配置。

1. 在 LorePier 中配置 Embedding 模型，创建文档知识库并上传文件。索引完成后，在混合检索中确认能找到相关段落。
2. 用 LorePier 工作区管理员账号创建 MCP 端点，明确限定可访问的知识库并开启 `search_knowledge`。需要浏览知识库或读取文档时，再开启 `list_knowledge_bases` 或 `read_document`。在创建完成时保存端点地址与令牌。
3. 用 LoreHelm 租户管理员账号添加 **Streamable HTTP** MCP 服务。认证选择**管理员提供 API Key**和 **Bearer**，填入 LorePier 签发的端点令牌。通过 MCP Center 连接并同步工具契约。
4. 建立包含已授权检索工具的能力包，将能力包加入 Skill 并发布。把 Skill 绑定到支持工具调用的 Agent，再提出文档能回答的问题，检查工具调用和返回的来源文件名。

```mermaid
sequenceDiagram
  actor User as 用户
  participant Helm as LoreHelm Agent
  participant Model as 对话模型
  participant Pier as LorePier MCP
  participant Index as 授权知识索引
  User->>Helm: 提出知识问题
  Helm->>Model: 传递问题与 Skill 授权工具
  Model->>Helm: 请求 search_knowledge
  Helm->>Pier: Streamable HTTP 与端点 Bearer 令牌
  Pier->>Index: 在授权知识库内执行混合检索
  Index-->>Pier: 相关段落与文档元数据
  Pier-->>Helm: 返回工具结果
  Helm->>Model: 根据证据组织回答
  Model-->>User: 回答及来源文件名
```

实际验收中，无效令牌收到 HTTP 401，限定范围的令牌无法获取范围之外的知识片段。问题缺少相关证据时，Agent 返回了无证据提示。需要进一步查看页码或段落位置时，可以在 LorePier 中打开原文。

## 连接两个 Docker 部署

保留各自的 Compose 项目和环境文件。先创建一次共享网络。

```sh
docker network create --internal lore-mcp
```

分别进入两个项目目录，在已有 Compose 配置上叠加 MCP 配置。

```sh
docker compose -f docker-compose.yml -f compose.mcp.yaml up -d
```

共享网络只连接两个 API 服务，数据库和缓存继续使用各自网络。在 LoreHelm 中为调用租户授权 `lorepier-mcp:8080`，把 `http://lorepier-mcp:8080/mcp/<endpoint-id>` 配置为后端 MCP 地址。用 LorePier 签发的端点 ID 替换 `<endpoint-id>`。如果共享网络改名，则在两套 Compose 环境中设定同一个 `LORE_MCP_NETWORK`。
