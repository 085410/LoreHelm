# Reproducible RAG builds

The Compose RAG sidecar uses the versions tested together on CPython 3.12 for
Linux x86-64. `services/rag-api/requirements.lite.txt` lists the direct
requirements, and the platform lock records the complete set used by the
container. It records official PyPI artifact URLs and SHA-256 digests,
including for the CUDA wheels used by the existing PyTorch build.

```sh
docker compose build --progress plain rag_api
```

If downloads fail temporarily, rerun the same command on the same BuildKit
builder. BuildKit preserves individually verified files, and the next build
fetches any remaining files concurrently. Installation uses the cached
artifacts offline and verifies the lock again through pip. Compose accepts
the standard proxy environment variables for builds. Keep their values local.

Other architectures resolve `requirements.lite.txt` from the official PyPI
index. The published artifact lock and its acceptance results apply to x86-64.
