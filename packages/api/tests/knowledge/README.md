# Knowledge base deletion regression tests

These integration tests use the built API and data-schema packages, real MongoDB queries and
tenant isolation. Only external vector and file storage calls are replaced. The temporary
MongoDB process is stopped after the suite, and its listening port is checked for release.

From the repository root, build `@lorehelm/data-schemas` and `@lorehelm/api`, then run with an
existing MongoDB binary (the suite does not need to download a runtime):

```sh
MONGOMS_RUNTIME_DOWNLOAD=false \
MONGOMS_SYSTEM_BINARY=/path/to/mongod \
TENANT_ISOLATION_STRICT=true \
TS_NODE_PROJECT=packages/api/tsconfig.json \
TS_NODE_COMPILER_OPTIONS='{"module":"CommonJS","moduleResolution":"node"}' \
node -r ts-node/register/transpile-only --test packages/api/tests/knowledge/deletion.test.ts
```

To reproduce the missing-filter failure and verify index initialization, revision cleanup and
tenant isolation against real Meilisearch, use the already available local Docker image
`getmeili/meilisearch:v1.35.1` (nothing is downloaded):

```sh
node packages/api/tests/knowledge/fixtures/lexical.cjs
```

This fixture starts an isolated container on a random loopback port, uses no persistent volume,
and stops its container and checks that the test port is released, including on failure.
