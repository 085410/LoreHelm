# Model capability registry

This checked-in MIT-licensed snapshot supplements capability labels for exact known model identities across custom providers. It is available offline and does not make model inference requests.

Sources:

- `https://models.dev/models.json`: canonical native model capabilities.
- `https://models.dev/api.json`: provider model declarations and explicit canonical identity aliases.
- `LICENSE.models.dev`: upstream MIT notice.

Run `node scripts/model-catalog/sync.mjs` from the Plus root to update. The script inherits the current proxy environment, downloads both public catalogs with bounded size/time, validates identities and declared field types, requires a substantial catalog, and atomically replaces the snapshot. Failed downloads or validation preserve the last snapshot. `generatedAt`, source URLs, payload SHA-256 hashes, byte counts, and model/provider counts are retained in `models.json`.

For reproducible offline synchronization, pass `--canonical /path/models.json --providers /path/api.json`; `--output /path/snapshot.json` selects a separate destination.

Matching preserves dated IDs, distilled models, parameter sizes, and other variants. Canonical mappings that would add or discard distilled/size qualifiers are isolated. Ambiguous aliases and opaque Ark `ep-*` IDs remain unconfirmed unless an explicit model identity is configured. Known namespace aliases and an allowlist of aggregator prefixes do not modify the model ID sent to the provider.

The registry supplements tools, reasoning, input modalities, embedding and reranking labels only. It does not transfer upstream capacity limits, request protocols, provider-native web search, pricing, credentials, authorization, or feature activation. A capability label identifies a model catalog declaration, rather than a paid end-to-end compatibility test against every hosting provider. Provider API declarations and verified endpoint profiles remain authoritative; manual settings can correct catalog declarations.
