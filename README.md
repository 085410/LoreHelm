<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/lorehelm-wordmark-dark.svg">
    <img alt="LoreHelm" width="320" src="docs/assets/logo/lorehelm-wordmark-light.svg">
  </picture>
</div>

# LoreHelm Community Edition

**One workspace. Endless capabilities.**

[English](README.md) · [简体中文](README.zh-CN.md)

**v0.1.0-beta.1** · For community evaluation, research and testing with non-sensitive data. Review the [deployment precautions](SECURITY.md) before use.

LoreHelm is an extensible, self-hosted AI agent workspace for conversations, model configuration, agents, Skills, and controlled MCP access.

LoreHelm runs independently and can call a scoped LorePier MCP endpoint. In development acceptance, a DeepSeek-backed Agent retrieved an indexed passage and cited its document filename.

## Workspace preview

![Nine views of the LoreHelm workspace](docs/assets/screenshots/workspace.png)

[Agent and LorePier in a real test conversation](docs/assets/screenshots/lorepier-retrieval.png)

## Ask an Agent about your documents

Connect LorePier in MCP Center, publish a Skill with the authorized search tool and assign it to an Agent. Inspect the tool call and cited filename in the conversation. Direct navigation to an exact PDF location is still unverified.

## Source installation

Run the installer from the source directory. It creates a private `.env` with fresh credentials on first use, builds the images, and starts the services. LoreHelm listens on `http://127.0.0.1:4580` by default.

```sh
git clone --branch v0.1.0-beta.1 --depth 1 https://github.com/085410/LoreHelm.git lorehelm
cd lorehelm
./scripts/install.sh --build
```

Use `./scripts/install.sh --check` to initialize and validate the Compose configuration without starting services. Create the first tenant and administrator with `docker compose exec api npm run tenant:bootstrap -- --help` as a reference for the bootstrap arguments.

[Architecture](docs/en/architecture.md) · [Backup and restore](docs/en/backup.md) · [Connect LorePier](docs/en/lorepier.md) · [Roadmap](ROADMAP.md) · [Brand assets](docs/en/brand.md)

[Capabilities and validation](docs/en/capabilities.md) · [Reproducible RAG builds](docs/en/reproducible-build.md)

[Release and demo materials](docs/release/launch.md)

[CHANGELOG](CHANGELOG.md) · [CONTRIBUTING](CONTRIBUTING.md) · [LICENSE](LICENSE) · [NOTICE](NOTICE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
