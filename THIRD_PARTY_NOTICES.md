# Third-party notices

* The workspace incorporates modified LibreChat sources. Keep the original
  MIT license and attribution in [LICENSE](LICENSE) and [NOTICE](NOTICE).
* The document service has [its own MIT license](services/rag-api/LICENSE)
  and a [source and modification record](services/rag-api/UPSTREAM.md).
* The Wiki graph layout in [layout.ts](client/src/components/RemoteKnowledge/layout.ts)
  retains its source and license notice.
* External dependencies retain their published names, including
  `@librechat/agents`. Conversation importers recognize third-party export
  formats. An optional legacy admin profile references an external image.
  Those identifiers support compatibility.
* Package locks and Dockerfiles identify the dependencies fetched during a
  local build. Review component licenses before redistributing a built image.
  This source release does not bundle model weights or prebuilt containers.
