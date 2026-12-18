# Back up and restore LoreHelm

Use the same Compose project and MongoDB version as your deployment. Keep a private copy of the deployment configuration and protect the encryption keys needed to read stored connection credentials.

```sh
umask 077
docker compose exec -T mongodb mongodump --db LoreHelm --archive --gzip > lorehelm.archive
```

Restore to a separate database first, then confirm the expected tenants and conversations before using it.

```sh
docker compose exec -T mongodb mongorestore --archive --gzip   --nsFrom='LoreHelm.*' --nsTo='lorehelm_restore_check.*' < lorehelm.archive
```

The database archive covers MongoDB. Keep uploads and any local RAG database in their own backups. In the smoke test, a synthetic tenant survived restart and was recovered into the separate MongoDB database.
