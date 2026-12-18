# Connect LoreHelm to LorePier

Run each application with its own database and administrator account. From LoreHelm, use an HTTPS URL for a remote LorePier endpoint. On a shared private Docker network, use the internal address of the LorePier service and authorize that specific host and port in the LoreHelm tenant MCP network policy. Keep browser URLs separate from backend service addresses.

1. In LorePier, configure an embedding model, create a document knowledge base, and upload a document. Wait for indexing, then check that hybrid search returns the expected passage.
2. As a LorePier workspace administrator, create an MCP endpoint with an explicit knowledge-base scope and enable `search_knowledge`. Add `list_knowledge_bases` or `read_document` if the Agent needs those tools. Copy the endpoint URL and its token when it is issued.
3. As a LoreHelm tenant administrator, add a **Streamable HTTP** MCP service. Select the administrator-provided API key option with **Bearer** authentication, then enter the LorePier token. This uses the workspace endpoint token. Use the MCP Center to connect and discover the tool contracts.
4. Create a tool capability containing the authorized search tool. Add it to a Skill, publish the Skill, and bind it to an Agent whose chat model supports tool calls. Ask a question covered by the indexed document and check the tool invocation and cited filename.

```mermaid
sequenceDiagram
  actor User
  participant Helm as LoreHelm Agent
  participant Model as Chat model
  participant Pier as LorePier MCP
  participant Index as Scoped knowledge index
  User->>Helm: Ask about a document
  Helm->>Model: Prompt and permitted Skill tools
  Model->>Helm: Request search_knowledge
  Helm->>Pier: Streamable HTTP with endpoint Bearer token
  Pier->>Index: Hybrid search within authorized knowledge bases
  Index-->>Pier: Matching passages and document metadata
  Pier-->>Helm: Tool result
  Helm->>Model: Ground the answer in the returned passages
  Model-->>User: Answer and source filename
```

In the verified path, an invalid token was rejected with HTTP 401. A scoped token could not retrieve passages outside its declared knowledge base. The Agent returned a no-evidence answer for a question unsupported by the synthetic documents. Check the original file in LorePier when page or paragraph precision is required.

## Connect the two Docker deployments

Keep each product’s existing Compose project and environment file. Create the shared network once.

```sh
docker network create --internal lore-mcp
```

From each project directory, apply its MCP overlay to the installed Compose configuration.

```sh
docker compose -f docker-compose.yml -f compose.mcp.yaml up -d
```

Only the two API services use the shared network. Their database and cache services keep their original networks. In LoreHelm, authorize `lorepier-mcp:8080` for the consuming tenant and use `http://lorepier-mcp:8080/mcp/<endpoint-id>` as the backend MCP URL. Replace `<endpoint-id>` with the ID from LorePier. Set `LORE_MCP_NETWORK` in both Compose environments if the network has a different name.
