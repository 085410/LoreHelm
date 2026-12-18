# LoreHelm RAG Runtime

- Upstream: https://github.com/danny-avila/rag_api.git
- Fixed upstream commit: `f426560c59ace5fedee6c215b27e8515694252cd`
- Previous production image: `registry.librechat.ai/danny-avila/librechat-rag-api-dev-lite:latest`
- Previous image ID: `sha256:f9f34c8ed6884b0ff9b17387e6174fed737dba29f21622ecb75604d82bc47bf8`
- Baseline verified by operator: `app/scope.py`, `app/routes/document_routes.py`, and `app/config.py` SHA256 match the running image.
- LoreHelm divergence: mandatory tenant/purpose/audience JWT contract for persistent routes; authoritative tenant metadata; tenant + owner + file store predicates; request-scoped Dynamic EmbeddingProfile gateway integration with authoritative fingerprint metadata and pre-ranking vector-space filters; disabled debug database router. `/text` remains non-persistent and legacy-compatible.

Upstream LICENSE and copyright notices are retained. Source is vendored without its `.git` directory.

Build with `Dockerfile.lite`. Deploy the rebuilt Node API (JWT audience enabled) together with this runtime; do not deploy either half against the legacy counterpart. No vector data migration is included (operator-confirmed empty baseline).

Targeted verification (no production database/provider):

```sh
python -m pytest tests_lorehelm
```

The standalone JWT/structural checks can also run with `python -m unittest discover -s tests_lorehelm -p test_auth.py` and `-p test_structure.py`. Route/store tests require the existing upstream lite and test requirements; they replace service configuration before importing routes and never run the production lifespan.
