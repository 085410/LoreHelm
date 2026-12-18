# LoreHelm capabilities

The workspace shares its configuration, routes, and permissions across the
following areas. Test coverage below identifies what has been exercised
against a deployed Community Edition instance.

| Area | Implementation | Acceptance evidence |
|---|---|---|
| Model services and streaming chat | `api/server/routes`, `api/app/clients` | Live chat and streaming tested with DeepSeek |
| Agents, Agent catalog and access | `api/server/routes/agents`, `packages/api/src/agents` | Created and bound an Agent for live cross-product retrieval |
| MCP services, tools and network policy | `packages/api/src/mcp`, management client | Discovery, allowed private route, scoped endpoint token, recovery after outage |
| Skills and tool capability mappings | Skill administration and Agent-run services | Published and bound a Skill that invoked an MCP retrieval tool |
| Knowledge API and Wiki navigation | `packages/api/src/remoteKnowledge`, `client/src/components/RemoteKnowledge` | Scoped connector regression and live document-name citation; file-position browser check tracked separately |
| Files and local RAG sidecar | `api/server/services/Files`, `services/rag-api` | Independent Docker and local document handling reviewed separately from the remote knowledge path |
| Tenants, users, roles and administration | Tenant routes, auth and management navigation | New local tenant bootstrap, isolated persistence and authorization checks |
| Conversations, files, integrations and account settings | React workspace and typed API | Source and production build coverage; optional provider deployments are individually configured |

[Architecture](architecture.md) · [Connect LorePier](lorepier.md)
