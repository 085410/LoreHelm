# LoreHelm architecture

The current implementation contains these request paths. The Community Edition deployment and integration still have individual acceptance checks.

```mermaid
flowchart LR
  UI["React workspace"] --> API["Node.js API"]
  API --> Access["Session, workspace and role checks"]
  Access --> Agent["Agent execution"]
  Access --> Admin["Administration and resource catalogs"]
  Agent --> Models["Configured model providers"]
  Agent --> Guard["Tool and knowledge access checks"]
  Guard --> MCP["MCP connections"]
  Guard --> Skill["Skill execution"]
  Guard --> Knowledge["Knowledge and source access"]
  Knowledge --> Pier["LorePier REST and MCP endpoints"]
  API --> Mongo["MongoDB"]
  API --> Search["Meilisearch"]
  API --> Ingest["Local document and retrieval service"]
  Ingest --> Vector["PostgreSQL with pgvector"]
```

Look in `api/server/routes` for HTTP entry points and administration. The shared service code in `packages/api/src` implements agents, MCP, remote knowledge, tenancy, and skills. The React client uses the shared workspace packages for API types and UI components.

Workspace provisioning uses its own privileged connection. The knowledge connector checks permissions on ordinary reads and routes source access through the backend. Keep operator credentials on the server and use a distinct, scoped credential for knowledge operations.

## Agent and MCP tool execution

```mermaid
flowchart LR
    User["User request"] --> Auth["Tenant, session, and Agent permissions"]
    Auth --> Binding["Resolve the published Skill revision"]
    Binding --> Plan["Resolve capability-to-tool mappings"]
    Plan --> Check["Check MCP tool access and network policy"]
    Check --> Model["Run the configured chat model"]
    Model --> Call["Execute a requested, authorized MCP tool"]
    Call --> Result["Tool result"]
    Result --> Model
    Model --> Stream["Stream answer and execution trace"]
```

The verified route uses a published Skill bound to the Agent. Discovery and execution check the workspace configuration and access grants. The cross-product path and its authentication are documented in [Connect LoreHelm to LorePier](lorepier.md).
